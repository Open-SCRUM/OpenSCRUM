import { randomBytes } from 'node:crypto';
import {
  type ActionDestination,
  type AzureDevOpsChoices,
  type AzureEstimateField,
  azureEstimateFieldSchema,
  type RetroSendTarget,
  chooseAzureDevOpsSchema,
  chooseJiraSiteSchema,
  connectAzureDevOpsSchema,
  connectGitHubSchema,
  connectGitLabSchema,
  connectJiraSchema,
  connectLinearSchema,
  estimateWriteBackSchema,
  githubEstimateFieldSchema,
  type EstimateWriteBack,
  type GitHubEstimateField,
  type JiraDeployment,
  type JiraSite,
  TRACKERS,
  startOAuthSchema,
  trackerNames,
  type TrackerConnection,
  type TrackerIssueFilterOptions,
  type TrackerOAuthOutcome,
  type TrackerOptions,
  type TrackerProject,
  type TrackerProvider,
  type TrackerWriteBack,
} from '@openscrum/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { recordAuditEvent } from '../audit-log.ts';
import { gitlabOAuthBaseUrl } from '../instance-settings.ts';
import { getOrgCrypto, type OrgCrypto } from '../org-crypto.ts';
import { db } from '../db/client.ts';
import { planningSessions, refinements, trackerConnections, verifications } from '../db/schema.ts';
import { fail } from '../http.ts';
import { clearTrackerRejection, noteTrackerRejection } from '../operator-dashboard.ts';
import { enforce } from '../rate-limits.ts';
import { teamTrackerDefault } from '../team-settings.ts';
import {
  jiraDataCenterTracker,
  jiraTracker,
  normaliseJiraDataCenterUrl,
  normaliseJiraSite,
} from './jira.ts';
import {
  azureAdministered,
  azureDevOpsTracker,
  azureOrganizations,
  normaliseAzureOrganization,
} from './azure-devops.ts';
import { azureAuthorizeUrl, azureExchangeCode, azureProofKey } from './azure-devops-oauth.ts';
import { githubTracker } from './github.ts';
import { githubInstallations, githubInstallUrl, githubSignInUrl, installationToken } from './github-app.ts';
import { assertGitLabUrlAllowed, DEFAULT_GITLAB_URL, gitlabTracker, normaliseGitLabUrl } from './gitlab.ts';
import { linearTracker } from './linear.ts';
import {
  authorizeUrl,
  exchangeCode,
  jiraSites,
  refreshTokens,
  revokeGrant,
  trackerOAuthApp,
  trackerRedirectUri,
  type OAuthTokens,
} from './oauth.ts';
import { TrackerError, type Tracker } from './tracker.ts';

const reconnectMessage = (provider: TrackerProvider) =>
  `${trackerNames[provider]} no longer accepts the saved details. An owner or admin needs to connect it again.`;

/** Runs a request to a connected tracker, turning its failures into error responses. */
export async function usingTracker<Result>(
  provider: TrackerProvider,
  request: () => Promise<Result>,
): Promise<Result> {
  try {
    return await request();
  } catch (error) {
    if (!(error instanceof TrackerError)) throw error;
    if (error.kind === 'rejected') fail(409, reconnectMessage(provider));
    fail(error.kind === 'invalid' ? 400 : 502, error.message);
  }
}

type Connection = typeof trackerConnections.$inferSelect;

/** An access token is renewed once it has less than this long left. */
const RENEW_BEFORE_MS = 5 * 60_000;

const expiresSoon = (connection: Connection) =>
  connection.expiresAt !== null && connection.expiresAt.getTime() - Date.now() < RENEW_BEFORE_MS;

/** Whether a new access token can be had: with a refresh token, or for a GitHub App installation from the app's key. */
const renewable = (connection: Connection) =>
  connection.encryptedRefreshToken !== null || connection.installationId !== null;

/**
 * The token to use for a connection. One made with OAuth gets a new access
 * token first if the current one is about to expire. The row is locked while
 * that happens, so requests made together renew it once: Atlassian gives out a
 * new refresh token each time, and the old one stops working.
 */
async function currentToken(
  connection: Connection,
  token: string,
  orgCrypto: OrgCrypto,
): Promise<string> {
  if (!renewable(connection) || !expiresSoon(connection)) return token;

  const { provider } = connection;
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(trackerConnections)
      .where(eq(trackerConnections.id, connection.id))
      .for('update');
    // It was disconnected while we waited.
    if (!locked || !renewable(locked)) return token;
    if (!expiresSoon(locked)) {
      return orgCrypto.decryptSecret('tracker_connections.encrypted_token', locked.encryptedToken);
    }

    let renewed: OAuthTokens;
    try {
      renewed = locked.installationId
        ? await installationToken(locked.installationId)
        : await refreshTokens(
            provider,
            orgCrypto.decryptSecret('tracker_connections.encrypted_refresh_token', locked.encryptedRefreshToken!),
            locked.siteUrl ?? undefined,
          );
    } catch (error) {
      if (!(error instanceof TrackerError)) throw error;
      if (error.kind === 'rejected') fail(409, reconnectMessage(provider));
      fail(502, error.message);
    }
    await tx
      .update(trackerConnections)
      .set(storedTokens(renewed, orgCrypto))
      .where(eq(trackerConnections.id, locked.id));
    return renewed.accessToken;
  });
}

/** Reads back tokens put aside while a site is chosen. */
function readTokens(stored: string, orgCrypto: OrgCrypto): OAuthTokens {
  const tokens = JSON.parse(
    orgCrypto.decryptSecret('tracker_oauth.pending_tokens', stored),
  ) as Omit<OAuthTokens, 'expiresAt'> & {
    expiresAt: string | null;
  };
  return { ...tokens, expiresAt: tokens.expiresAt ? new Date(tokens.expiresAt) : null };
}

/** How OAuth tokens are kept: encrypted with the organisation's DEK, with when the access token runs out. */
const storedTokens = (tokens: OAuthTokens, orgCrypto: OrgCrypto) => ({
  encryptedToken: orgCrypto.encryptSecret('tracker_connections.encrypted_token', tokens.accessToken),
  encryptedRefreshToken: tokens.refreshToken
    ? orgCrypto.encryptSecret('tracker_connections.encrypted_refresh_token', tokens.refreshToken)
    : null,
  expiresAt: tokens.expiresAt,
});

/** The organisation's connection to a tracker, ready to use, or undefined if it has none. */
export async function connectedTracker(
  organizationId: string,
  provider: TrackerProvider,
): Promise<Tracker | undefined> {
  const [connection] = await db
    .select()
    .from(trackerConnections)
    .where(
      and(
        eq(trackerConnections.organizationId, organizationId),
        eq(trackerConnections.provider, provider),
      ),
    );
  if (!connection) return undefined;

  const orgCrypto = await getOrgCrypto(organizationId);
  let token: string;
  try {
    token = orgCrypto.decryptSecret('tracker_connections.encrypted_token', connection.encryptedToken);
  } catch {
    // Master key has changed since the token was stored, so it cannot be read.
    await noteTrackerRejection(connection.id);
    fail(409, reconnectMessage(provider));
  }
  try {
    token = await currentToken(connection, token, orgCrypto);
  } catch (error) {
    // Only a refused refresh token answers 409 here.
    if ((error as { statusCode?: number }).statusCode === 409) await noteTrackerRejection(connection.id);
    throw error;
  }
  const oauth = connection.method === 'oauth';
  let tracker: Tracker;
  if (provider === 'github') {
    tracker = githubTracker({
      token,
      installation: connection.installationId !== null,
      estimateField: connection.estimateField,
    });
  } else if (provider === 'azure') {
    tracker = azureDevOpsTracker({
      organizationUrl: connection.siteUrl!,
      token,
      oauth,
      project: connection.projectScope,
      estimateField: connection.azureEstimateField,
    });
  } else if (provider === 'gitlab') {
    tracker = gitlabTracker({
      siteUrl: connection.siteUrl ?? DEFAULT_GITLAB_URL,
      token,
      oauth,
    });
  } else if (provider === 'linear') tracker = linearTracker({ token, oauth });
  else if (oauth) {
    tracker = jiraTracker({
      siteUrl: connection.siteUrl!,
      cloudId: connection.cloudId!,
      accessToken: token,
    });
  } else {
    // Connections made before Data Center was supported are Jira Cloud.
    tracker =
      connection.deployment === 'datacenter'
        ? jiraDataCenterTracker({ siteUrl: connection.siteUrl!, token })
        : jiraTracker({ siteUrl: connection.siteUrl!, email: connection.email!, token });
  }
  return notingRejections(tracker, connection.id);
}

/**
 * The tracker, except that when it refuses the connection's saved details the
 * operator dashboard is told, so that it can count connections to connect again.
 */
function notingRejections(tracker: Tracker, connectionId: string): Tracker {
  return new Proxy(tracker, {
    get(target, property) {
      const value = Reflect.get(target, property);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        try {
          return await value.apply(target, args);
        } catch (error) {
          if (error instanceof TrackerError && error.kind === 'rejected') {
            await noteTrackerRejection(connectionId).catch(() => {});
          }
          throw error;
        }
      };
    },
  });
}

/** How each connected tracker of an organisation is set to receive estimates. */
export async function estimateWriteBackModes(
  organizationId: string,
): Promise<Partial<Record<TrackerProvider, EstimateWriteBack>>> {
  const rows = await db
    .select({ provider: trackerConnections.provider, mode: trackerConnections.estimateWriteBack })
    .from(trackerConnections)
    .where(eq(trackerConnections.organizationId, organizationId));
  return Object.fromEntries(rows.map((row) => [row.provider, row.mode]));
}

/**
 * Whether a connection can be used to change things in the tracker. A token
 * connection can (it only works if the token has write access); one made with
 * OAuth can once it was connected with write access.
 */
const canWrite = (connection: Pick<Connection, 'method' | 'oauthWrite'>) =>
  connection.method === 'token' || connection.oauthWrite;

/**
 * The organisation's connection to a tracker, ready to change issues with:
 * undefined if it has none, and 'read-only' if it was connected (with OAuth)
 * without write access, as estimates and action items need too.
 */
export async function writableTracker(
  organizationId: string,
  provider: TrackerProvider,
): Promise<Tracker | 'read-only' | undefined> {
  const [connection] = await db
    .select({ method: trackerConnections.method, oauthWrite: trackerConnections.oauthWrite })
    .from(trackerConnections)
    .where(
      and(eq(trackerConnections.organizationId, organizationId), eq(trackerConnections.provider, provider)),
    );
  if (!connection) return undefined;
  if (!canWrite(connection)) return 'read-only';
  return connectedTracker(organizationId, provider);
}

/**
 * Whether a destination chosen for a team can be used to send: a Jira one
 * needs its issue type as well. (The organisation's is always complete.)
 */
const sendable = (provider: TrackerProvider, destination: ActionDestination | null) =>
  destination && (provider !== 'jira' || destination.issueTypeId) ? destination : null;

/**
 * The trackers an organisation can send retrospective action items to: those
 * connected with write access, and where in each the issues go (null until
 * chosen). For a retrospective of a team, where the team has chosen if it
 * has, otherwise the organisation's.
 */
export async function actionTargets(
  organizationId: string,
  teamId: string | null = null,
): Promise<RetroSendTarget[]> {
  const rows = await db
    .select()
    .from(trackerConnections)
    .where(eq(trackerConnections.organizationId, organizationId))
    .orderBy(asc(trackerConnections.provider));
  return Promise.all(
    rows.filter(canWrite).map(async (row) => ({
      provider: row.provider,
      destination:
        sendable(row.provider, await teamTrackerDefault(teamId, row.provider)) ??
        row.actionDestination,
    })),
  );
}

/**
 * Whether a Linear team or Jira project is still there for the connection to
 * see. A tracker that cannot be reached is not taken to mean it is gone.
 */
export async function projectExists(tracker: Tracker, projectId: string) {
  try {
    return (await tracker.listProjects()).some((project) => project.id === projectId);
  } catch {
    return true;
  }
}

/**
 * The organisation's connection to a tracker, ready to create issues, and where
 * they go; undefined if it cannot. A retrospective's team (`teamId`) sends to
 * its own choice, unless that no longer exists in the tracker: then it is the
 * organisation's, as if the team had not chosen.
 */
export async function actionTracker(
  organizationId: string,
  provider: TrackerProvider,
  teamId: string | null = null,
): Promise<{ tracker: Tracker; destination: ActionDestination | null } | undefined> {
  const target = (await actionTargets(organizationId)).find((entry) => entry.provider === provider);
  if (!target) return undefined;
  const tracker = await connectedTracker(organizationId, provider);
  if (!tracker) return undefined;
  const own = sendable(provider, await teamTrackerDefault(teamId, provider));
  if (own && (await projectExists(tracker, own.projectId))) return { tracker, destination: own };
  return { tracker, destination: target.destination };
}

/**
 * A hosted (multi-tenant) server only reaches Atlassian's own addresses. Data
 * Center can be anywhere, so it is only for self-hosted installs.
 */
const jiraDataCenterAllowed = () => !config.MULTI_TENANT;

/** What is said to someone who enters an address that is not Azure DevOps Services. */
const AZURE_SERVICES_ONLY =
  'Enter an Azure DevOps Services organisation, such as dev.azure.com/yourcompany. Azure DevOps Server, on your own servers, is not supported yet.';

/**
 * What of an organisation someone may connect, from what Azure DevOps says
 * they administer there: all of it (null) when no project is chosen, which
 * takes a Project Collection Administrator, or the project chosen (by id or
 * name), which takes one of its Project Administrators.
 */
function azureScopeFor(
  organization: string,
  administered: AzureDevOpsChoices,
  choice: string | null | undefined,
): TrackerProject | null {
  if (!administered.all && administered.projects.length === 0) {
    fail(403, `You do not administer ${organization} or any of its projects in Azure DevOps, so you cannot connect it.`);
  }
  if (!choice?.trim()) {
    if (!administered.all) {
      fail(403, `Only a Project Collection Administrator can connect all of ${organization}. Choose a project you administer instead.`);
    }
    return null;
  }
  const wanted = choice.trim().toLowerCase();
  return (
    administered.projects.find((project) => project.id === wanted || project.name.toLowerCase() === wanted) ??
    fail(403, `You do not administer a project called ${choice.trim()} in ${organization}, so you cannot connect it.`)
  );
}

/** How long someone has to finish at the tracker's consent screen, or to pick a site afterwards. */
const CONSENT_MINUTES = 10;

/** What is remembered about a sign-in that has been sent to a tracker. */
type PendingConsent = {
  organizationId: string;
  userId: string;
  provider: TrackerProvider;
  /** Whether the admin is agreeing to OpenSCRUM changing issues (to send estimates), not only reading them. */
  write?: boolean;
  /** GitHub only: the installation GitHub said was just made, while the admin is sent to sign in to the app. */
  installationId?: string;
  /** GitHub only: the admin was sent to install the app, so is not sent there again. */
  installing?: boolean;
  /** Azure DevOps only: the proof key's verifier, which Microsoft wants with the code. */
  codeVerifier?: string;
  /** GitLab only: the instance base URL the OAuth flow started against. */
  siteUrl?: string;
};

/**
 * What is remembered between agreeing at Atlassian and choosing which site,
 * for GitHub between signing in and choosing which installation (each a
 * "site", by the account it is on), or for Azure DevOps between signing in
 * and choosing which organisation (and project). Jira's and Azure DevOps'
 * tokens are kept meanwhile; GitHub makes an installation's tokens when it
 * is chosen. Left out, it is Jira, as before GitHub could be connected.
 */
type PendingSite = Omit<PendingConsent, 'provider'> & {
  provider?: 'jira' | 'github' | 'azure';
  tokens?: string;
  sites: JiraSite[];
};

export const trackerRoutes: FastifyPluginAsync = async (app) => {
  // Everything here needs a signed-in member of an organisation.
  app.addHook('preValidation', app.requireOrg);

  const providerOf = (value: string) =>
    TRACKERS.find((provider) => provider === value) ?? fail(404, 'Unknown tracker.');

  const requireAdmin = (request: FastifyRequest) => {
    if (request.org!.role !== 'owner' && request.org!.role !== 'admin') {
      fail(403, 'Only an owner or admin can change tracker connections.');
    }
  };

  // Each of the routes that use it asks the tracker itself, with the
  // organisation's connection, so they have a tighter limit per person: the
  // tracker limits the connection too, and would lock the whole organisation out.
  const requireTracker = async (request: FastifyRequest, provider: TrackerProvider) => {
    await enforce(app.limits.trackerRequests, request.org!.user.id);
    return (
      (await connectedTracker(request.org!.organizationId, provider)) ??
      fail(404, `${trackerNames[provider]} is not connected.`)
    );
  };

  // What the connect forms may offer.
  app.get('/api/trackers/options', (): TrackerOptions => ({
    jiraDataCenter: jiraDataCenterAllowed(),
    // Only the trackers the operator has registered an OAuth app for.
    oauth: TRACKERS.filter((provider) => trackerOAuthApp(provider)),
  }));

  // How each connected tracker is set to receive agreed estimates.
  app.get('/api/trackers/write-back', async (request): Promise<TrackerWriteBack[]> => {
    requireAdmin(request);
    const rows = await db
      .select()
      .from(trackerConnections)
      .where(eq(trackerConnections.organizationId, request.org!.organizationId))
      .orderBy(asc(trackerConnections.provider));
    return rows.map((row) => ({
      provider: row.provider,
      method: row.method,
      mode: row.estimateWriteBack,
      canWrite: canWrite(row),
      ...(row.provider === 'github' && { estimateField: row.estimateField }),
      ...(row.provider === 'azure' && { azureEstimateField: row.azureEstimateField }),
    }));
  });

  // Azure DevOps only: the number fields estimates can be written to instead of the process's own.
  app.get('/api/trackers/azure/estimate-fields', async (request): Promise<AzureEstimateField[]> => {
    requireAdmin(request);
    const tracker = await requireTracker(request, 'azure');
    return usingTracker('azure', () => tracker.listNumberFields!());
  });

  // Azure DevOps only: chooses the field estimates go to, or (null) the one
  // each project's process has. A field is checked against Azure DevOps first.
  app.put('/api/trackers/azure/estimate-field', async (request) => {
    requireAdmin(request);
    const body = azureEstimateFieldSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a number field, or the one each process has.');
    let azureEstimateField: AzureEstimateField | null = null;
    if (body.data.field) {
      const tracker = await requireTracker(request, 'azure');
      const fields = await usingTracker('azure', () => tracker.listNumberFields!());
      azureEstimateField =
        fields.find((field) => field.referenceName === body.data.field) ??
        fail(400, 'That is not a number field of work items in this Azure DevOps organisation.');
    }
    const [updated] = await db
      .update(trackerConnections)
      .set({ azureEstimateField })
      .where(
        and(
          eq(trackerConnections.organizationId, request.org!.organizationId),
          eq(trackerConnections.provider, 'azure'),
        ),
      )
      .returning({ id: trackerConnections.id });
    if (!updated) fail(404, 'Azure DevOps is not connected.');
    return { azureEstimateField };
  });

  // GitHub only: the number fields of projects that agreed estimates can be written to.
  app.get('/api/trackers/github/estimate-fields', async (request): Promise<GitHubEstimateField[]> => {
    requireAdmin(request);
    const tracker = await requireTracker(request, 'github');
    return usingTracker('github', () => tracker.listEstimateFields!());
  });

  // GitHub only: chooses the project's number field estimates go to, or
  // (null) an `estimate: N` label. A field is checked against GitHub first.
  app.put('/api/trackers/github/estimate-field', async (request) => {
    requireAdmin(request);
    const body = githubEstimateFieldSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a project and its number field, or a label.');
    const chosen = body.data.field;
    let estimateField: GitHubEstimateField | null = null;
    if (chosen) {
      const tracker = await requireTracker(request, 'github');
      const fields = await usingTracker('github', () => tracker.listEstimateFields!());
      estimateField =
        fields.find((field) => field.projectId === chosen.projectId && field.fieldId === chosen.fieldId) ??
        fail(400, 'That number field is not in a GitHub project this connection can see.');
    }
    const [updated] = await db
      .update(trackerConnections)
      .set({ estimateField })
      .where(
        and(
          eq(trackerConnections.organizationId, request.org!.organizationId),
          eq(trackerConnections.provider, 'github'),
        ),
      )
      .returning({ id: trackerConnections.id });
    if (!updated) fail(404, 'GitHub is not connected.');
    return { estimateField };
  });

  // Chooses whether agreed estimates are written back to the tracker, and
  // whether that happens when they are saved or when someone chooses to.
  app.put<{ Params: { provider: string } }>('/api/trackers/:provider/write-back', async (request) => {
    const provider = providerOf(request.params.provider);
    requireAdmin(request);
    const body = estimateWriteBackSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose whether estimates are sent.');
    const { organizationId } = request.org!;
    const [connection] = await db
      .select()
      .from(trackerConnections)
      .where(
        and(
          eq(trackerConnections.organizationId, organizationId),
          eq(trackerConnections.provider, provider),
        ),
      );
    if (!connection) fail(404, `${trackerNames[provider]} is not connected.`);
    if (body.data.mode !== 'off' && connection.method === 'oauth' && !connection.oauthWrite) {
      fail(
        409,
        `${trackerNames[provider]} was connected without write access. Connect it again with write access to send estimates.`,
      );
    }
    await db
      .update(trackerConnections)
      .set({ estimateWriteBack: body.data.mode })
      .where(eq(trackerConnections.id, connection.id));
    return { provider, mode: body.data.mode };
  });

  // Which trackers are connected. The tokens themselves are never returned.
  app.get('/api/trackers', (request): Promise<TrackerConnection[]> =>
    db
      .select({ provider: trackerConnections.provider, label: trackerConnections.label })
      .from(trackerConnections)
      .where(eq(trackerConnections.organizationId, request.org!.organizationId))
      .orderBy(asc(trackerConnections.provider)),
  );

  // Connects a tracker, replacing any existing connection to it. The details
  // are checked against the tracker before anything is saved.
  app.put<{ Params: { provider: string } }>('/api/trackers/:provider', async (request) => {
    const provider = providerOf(request.params.provider);
    requireAdmin(request);
    const { user, organizationId } = request.org!;

    let details: {
      siteUrl: string | null;
      email: string | null;
      token: string;
      deployment: JiraDeployment;
    };
    let tracker: Tracker;
    /** Azure DevOps only: the one project connected, or null for the whole organisation. */
    let projectScope: TrackerProject | null = null;
    if (provider === 'jira') {
      const body = connectJiraSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Enter your Jira address and access token.');
      const { deployment, token } = body.data;
      if (deployment === 'datacenter') {
        if (!jiraDataCenterAllowed()) {
          fail(400, 'Jira Data Center can only be connected when you host OpenSCRUM yourself.');
        }
        const siteUrl =
          normaliseJiraDataCenterUrl(body.data.siteUrl) ??
          fail(400, 'Enter the https address of your Jira server, such as https://jira.example.com.');
        details = { siteUrl, email: null, token, deployment };
        tracker = jiraDataCenterTracker({ siteUrl, token });
      } else {
        const { email } = body.data;
        if (!email) fail(400, 'Enter your Jira address, email address and API token.');
        const siteUrl =
          normaliseJiraSite(body.data.siteUrl) ??
          fail(400, 'Enter a Jira Cloud address, such as yourcompany.atlassian.net.');
        details = { siteUrl, email, token, deployment };
        tracker = jiraTracker({ siteUrl, email, token });
      }
    } else if (provider === 'github') {
      const body = connectGitHubSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Enter a GitHub personal access token.');
      details = { siteUrl: null, email: null, token: body.data.token, deployment: 'cloud' };
      tracker = githubTracker({ token: body.data.token });
    } else if (provider === 'gitlab') {
      const body = connectGitLabSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Enter a GitLab personal or group access token.');
      const rawSiteUrl = normaliseGitLabUrl(body.data.siteUrl);
      if (!rawSiteUrl) {
        fail(400, 'Enter the https address of your GitLab server, such as https://gitlab.example.com.');
      }
      let siteUrl: string;
      try {
        siteUrl = await assertGitLabUrlAllowed(rawSiteUrl);
      } catch (error) {
        if (!(error instanceof TrackerError)) throw error;
        fail(error.kind === 'unavailable' ? 502 : 400, error.message);
      }
      details = { siteUrl, email: null, token: body.data.token, deployment: 'cloud' };
      tracker = gitlabTracker({ siteUrl, token: body.data.token });
    } else if (provider === 'azure') {
      const body = connectAzureDevOpsSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Enter your Azure DevOps organisation and a personal access token.');
      const { token } = body.data;
      const organization = normaliseAzureOrganization(body.data.organization) ?? fail(400, AZURE_SERVICES_ONLY);
      // Only what the token's owner administers, as Azure DevOps tells them,
      // which takes several requests, so it counts towards the limit.
      await enforce(app.limits.trackerRequests, user.id);
      let administered: AzureDevOpsChoices;
      try {
        administered = await azureAdministered({ organizationUrl: organization.url, token, oauth: false });
      } catch (error) {
        if (!(error instanceof TrackerError)) throw error;
        fail(error.kind === 'unavailable' ? 502 : 400, error.message);
      }
      projectScope = azureScopeFor(organization.name, administered, body.data.project);
      details = { siteUrl: organization.url, email: null, token, deployment: 'cloud' };
      tracker = azureDevOpsTracker({ organizationUrl: organization.url, token, project: projectScope });
    } else {
      const body = connectLinearSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Enter your Linear API key.');
      details = { siteUrl: null, email: null, token: body.data.token, deployment: 'cloud' };
      tracker = linearTracker({ token: body.data.token });
    }

    let label: string;
    try {
      label = await tracker.verify();
    } catch (error) {
      if (!(error instanceof TrackerError)) throw error;
      fail(error.kind === 'unavailable' ? 502 : 400, error.message);
    }

    const orgCrypto = await getOrgCrypto(organizationId);
    await saveConnection({
      organizationId,
      provider,
      label,
      siteUrl: details.siteUrl,
      email: details.email,
      deployment: details.deployment,
      method: 'token',
      encryptedToken: orgCrypto.encryptSecret('tracker_connections.encrypted_token', details.token),
      encryptedRefreshToken: null,
      expiresAt: null,
      cloudId: null,
      installationId: null,
      projectScope,
      oauthWrite: false,
      createdBy: user.id,
    });
    return { provider, label } satisfies TrackerConnection;
  });

  app.delete<{ Params: { provider: string } }>(
    '/api/trackers/:provider',
    async (request, reply) => {
      const provider = providerOf(request.params.provider);
      requireAdmin(request);
      const [removed] = await db
        .delete(trackerConnections)
        .where(
          and(
            eq(trackerConnections.organizationId, request.org!.organizationId),
            eq(trackerConnections.provider, provider),
          ),
        )
        .returning();
      if (removed) {
        await revokeStored(removed);
        await recordAuditEvent({
          organizationId: request.org!.organizationId,
          actor: request.org!.user,
          action: 'tracker.disconnected',
          targetType: 'tracker',
          targetId: provider,
          metadata: {
            provider,
            label: removed.label,
            method: removed.method,
          },
        });
      }
      return reply.code(204).send();
    },
  );

  /** Saves a connection, replacing the organisation's existing one to the tracker. */
  async function saveConnection(connecting: typeof trackerConnections.$inferInsert) {
    const [previous] = await db
      .select()
      .from(trackerConnections)
      .where(
        and(
          eq(trackerConnections.organizationId, connecting.organizationId),
          eq(trackerConnections.provider, connecting.provider),
        ),
      );
    // The GitHub project estimates went to belongs to the account connected
    // before, and the Azure DevOps field and the project action items went
    // to belong to the organisation, so connecting another account or
    // organisation asks for them to be chosen again. Connecting only one
    // project of the same organisation asks again where action items go,
    // as the place chosen may be outside it.
    const narrowed =
      connecting.provider === 'azure' &&
      Boolean(connecting.projectScope) &&
      previous?.projectScope?.id !== connecting.projectScope?.id;
    const values =
      previous && connecting.provider === 'github' && previous.label !== connecting.label
        ? { ...connecting, estimateField: null }
        : previous && connecting.provider === 'azure' && previous.siteUrl !== connecting.siteUrl
          ? { ...connecting, azureEstimateField: null, actionDestination: null }
          : previous && connecting.provider === 'gitlab' && previous.siteUrl !== connecting.siteUrl
            ? { ...connecting, actionDestination: null }
            : previous && narrowed
              ? { ...connecting, actionDestination: null }
              : connecting;
    await db
      .insert(trackerConnections)
      .values(values)
      .onConflictDoUpdate({
        target: [trackerConnections.organizationId, trackerConnections.provider],
        set: values,
      });
    // What the tracker refused before was the old details.
    if (previous) await clearTrackerRejection(previous.id);
    // The access that was given before is no longer used, so take it back.
    if (previous && previous.encryptedToken !== values.encryptedToken) await revokeStored(previous);
    await recordAuditEvent({
      organizationId: connecting.organizationId,
      actor: connecting.createdBy ? { id: connecting.createdBy } : null,
      action: 'tracker.connected',
      targetType: 'tracker',
      targetId: connecting.provider,
      metadata: {
        provider: connecting.provider,
        label: connecting.label,
        method: connecting.method,
        deployment: connecting.deployment ?? 'cloud',
      },
    });
  }

  /** Revokes the access a stored OAuth connection was given, where the tracker allows. */
  async function revokeStored(connection: Connection) {
    if (connection.method !== 'oauth') return;
    try {
      const orgCrypto = await getOrgCrypto(connection.organizationId);
      await revokeGrant(connection.provider, {
        accessToken: orgCrypto.decryptSecret('tracker_connections.encrypted_token', connection.encryptedToken),
        refreshToken: connection.encryptedRefreshToken
          ? orgCrypto.decryptSecret('tracker_connections.encrypted_refresh_token', connection.encryptedRefreshToken)
          : null,
        siteUrl: connection.siteUrl,
      });
    } catch {
      // It cannot be read any more (master key changed), so it cannot be revoked.
    }
  }

  /** The tracker's OAuth app, or a 404 if the operator has not set one up. */
  const oauthApp = (provider: TrackerProvider) =>
    trackerOAuthApp(provider) ?? fail(404, `${trackerNames[provider]} cannot be connected this way here.`);

  /** Remembers something about a sign-in under a one-time key, for a few minutes. */
  async function remember(kind: string, value: object) {
    const key = randomBytes(32).toString('base64url');
    await db.insert(verifications).values({
      identifier: `${kind}:${key}`,
      value: JSON.stringify(value),
      expiresAt: new Date(Date.now() + CONSENT_MINUTES * 60_000),
    });
    return key;
  }

  /** Reads what `remember` stored, and (unless it is `keep`) uses it up. */
  async function recall<Value>(kind: string, key: string | undefined, keep = false) {
    const identifier = `${kind}:${key ?? ''}`;
    const [stored] = keep
      ? await db.select().from(verifications).where(eq(verifications.identifier, identifier))
      : await db.delete(verifications).where(eq(verifications.identifier, identifier)).returning();
    return stored && stored.expiresAt >= new Date() ? (JSON.parse(stored.value) as Value) : undefined;
  }

  // Starts connecting with OAuth: where to send the admin to agree.
  app.post<{ Params: { provider: string } }>('/api/trackers/:provider/oauth', async (request) => {
    const provider = providerOf(request.params.provider);
    requireAdmin(request);
    oauthApp(provider);
    const body = startOAuthSchema.safeParse(request.body ?? {});
    if (!body.success) fail(400, 'Invalid request.');
    const pending: PendingConsent = {
      organizationId: request.org!.organizationId,
      userId: request.org!.user.id,
      provider,
      write: body.data.write === true,
    };
    if (provider === 'azure') {
      // Microsoft signs in with a proof key, whose verifier is kept with the state.
      const { verifier, challenge } = await azureProofKey();
      const state = await remember('tracker-oauth', { ...pending, codeVerifier: verifier } satisfies PendingConsent);
      return { url: await azureAuthorizeUrl(state, trackerRedirectUri('azure'), challenge) };
    }
    if (provider === 'gitlab') {
      let siteUrl: string;
      try {
        siteUrl = await assertGitLabUrlAllowed(gitlabOAuthBaseUrl());
      } catch (error) {
        if (!(error instanceof TrackerError)) throw error;
        fail(error.kind === 'unavailable' ? 502 : 400, error.message);
      }
      const state = await remember('tracker-oauth', { ...pending, siteUrl } satisfies PendingConsent);
      return { url: authorizeUrl(provider, state, pending.write) };
    }
    // The state ties the way back to this organisation and this person.
    const state = await remember('tracker-oauth', pending);
    return { url: authorizeUrl(provider, state, pending.write) };
  });

  // GitHub only: starts installing the app on an account, such as another
  // organisation, rather than signing in to connect where it is installed.
  app.post('/api/trackers/github/install', async (request) => {
    requireAdmin(request);
    oauthApp('github');
    const pending: PendingConsent = {
      organizationId: request.org!.organizationId,
      userId: request.org!.user.id,
      provider: 'github',
      installing: true,
    };
    return { url: githubInstallUrl(await remember('tracker-oauth', pending)) };
  });

  // Where the tracker sends the admin back to. Saves the connection, or says
  // what is left to do, and returns them to Settings with how it went.
  app.get<{
    Params: { provider: string };
    Querystring: {
      code?: string;
      state?: string;
      error?: string;
      /** GitHub only: the installation just made or changed, and whether it was installed or only requested. */
      installation_id?: string;
      setup_action?: string;
    };
  }>('/api/trackers/:provider/oauth/callback', async (request, reply) => {
    const provider = providerOf(request.params.provider);
    oauthApp(provider);
    const back = (outcome: TrackerOAuthOutcome, extra: Record<string, string> = {}) =>
      reply.redirect(`/settings?${new URLSearchParams({ tracker: outcome, provider, ...extra })}`);

    // The state is used up whatever happens, so a link cannot be replayed.
    const pending = await recall<PendingConsent>('tracker-oauth', request.query.state);
    const { organizationId, user } = request.org!;
    // GitHub may send someone back from installing the app without the state.
    // Nothing is connected without it, but they are told that the app is
    // installed, and that connecting again (which signs in) connects it.
    if (provider === 'github' && !pending && request.query.installation_id && request.query.setup_action !== 'request') {
      return back('github_installed');
    }
    if (
      !pending ||
      pending.provider !== provider ||
      pending.userId !== user.id ||
      pending.organizationId !== organizationId
    ) {
      return back('failed');
    }
    if (request.org!.role !== 'owner' && request.org!.role !== 'admin') return back('not_admin');

    if (provider === 'github') {
      const { code, installation_id: installationId, setup_action: setupAction } = request.query;
      // Someone who cannot install apps on the organisation only asked its owners to.
      if (setupAction === 'request') return back('install_requested');
      if (request.query.error) return back('cancelled');
      try {
        if (!code) {
          // Installed, but the app is not set to have people sign in while
          // installing. Signing in is what proves they can reach the
          // installation, so that comes next, with a new state.
          const again = await remember('tracker-oauth', { ...pending, installationId } satisfies PendingConsent);
          return reply.redirect(githubSignInUrl(again));
        }
        // Only installations on an account this person owns: seeing one is not enough.
        const { owned, refused } = await githubInstallations(code);
        // The installation GitHub said was made, if it did; else any this person owns.
        const wanted = installationId ?? pending.installationId;
        const sites = wanted ? owned.filter((site) => site.id === wanted) : owned;
        if (sites.length === 0) {
          if (wanted ? refused.includes(wanted) : refused.length > 0) return back('not_github_owner');
          if (wanted) return back('failed');
          // Signed in, and the app is on no account of theirs yet: install it
          // next, once. Coming back from installing never sends them again.
          if (pending.installing) return back('no_site');
          const installing = await remember('tracker-oauth', { ...pending, installing: true } satisfies PendingConsent);
          return reply.redirect(githubInstallUrl(installing));
        }
        if (sites.length === 1) {
          await connectGitHub({ organizationId, userId: user.id, installation: sites[0]! });
          return back('connected');
        }
        const waiting: PendingSite = { organizationId, userId: user.id, provider: 'github', sites };
        return back('choose_site', { pending: await remember('tracker-oauth-site', waiting) });
      } catch (error) {
        request.log.warn({ err: error, provider }, 'Could not connect GitHub with its app');
        return back('failed');
      }
    }

    if (request.query.error || !request.query.code) return back('cancelled');

    if (provider === 'azure') {
      try {
        const tokens = await azureExchangeCode(request.query.code, pending.codeVerifier ?? '', trackerRedirectUri('azure'));
        const sites = await azureOrganizations(tokens.accessToken);
        if (sites.length === 0) return back('no_site');
        const orgCrypto = await getOrgCrypto(organizationId);
        // Always a choice, even of one organisation: of all of it, or which project.
        const waiting: PendingSite = {
          organizationId,
          userId: user.id,
          provider: 'azure',
          tokens: orgCrypto.encryptSecret('tracker_oauth.pending_tokens', JSON.stringify(tokens)),
          sites,
        };
        return back('choose_site', { pending: await remember('tracker-oauth-site', waiting) });
      } catch (error) {
        request.log.warn({ err: error, provider }, 'Could not connect Azure DevOps with a Microsoft sign-in');
        return back('failed');
      }
    }

    try {
      const tokens = await exchangeCode(provider, request.query.code, pending.siteUrl);
      if (provider === 'linear' || provider === 'gitlab') {
        await connectWithOAuth({
          organizationId,
          userId: user.id,
          provider,
          tokens,
          ...(provider === 'gitlab' ? { siteUrl: pending.siteUrl ?? gitlabOAuthBaseUrl() } : {}),
          write: pending.write === true,
        });
        return back('connected');
      }
      const sites = await jiraSites(tokens.accessToken);
      if (sites.length === 0) return back('no_site');
      if (sites.length === 1) {
        await connectWithOAuth({
          organizationId,
          userId: user.id,
          provider,
          tokens,
          site: sites[0],
          write: pending.write === true,
        });
        return back('connected');
      }
      // Several sites: the admin says which one.
      const orgCrypto = await getOrgCrypto(organizationId);
      const waiting: PendingSite = {
        organizationId,
        userId: user.id,
        write: pending.write === true,
        tokens: orgCrypto.encryptSecret('tracker_oauth.pending_tokens', JSON.stringify(tokens)),
        sites,
      };
      return back('choose_site', { pending: await remember('tracker-oauth-site', waiting) });
    } catch (error) {
      request.log.warn({ err: error, provider }, 'Could not connect the tracker with OAuth');
      return back('failed');
    }
  });

  /**
   * The trackers whose sign-in can reach several places to choose between:
   * Jira sites, GitHub installations, Azure DevOps organisations.
   */
  const choosingProvider = (value: string) =>
    value === 'jira' || value === 'github' || value === 'azure' ? value : fail(404, 'Unknown tracker.');

  /** The sign-in the admin is choosing a Jira site, GitHub installation or Azure DevOps organisation for, if it is theirs and has not run out. */
  async function waitingSites(request: FastifyRequest, provider: 'jira' | 'github' | 'azure', pending: string | undefined) {
    requireAdmin(request);
    const waiting = await recall<PendingSite>('tracker-oauth-site', pending, true);
    if (
      !waiting ||
      (waiting.provider ?? 'jira') !== provider ||
      waiting.userId !== request.org!.user.id ||
      waiting.organizationId !== request.org!.organizationId
    ) {
      fail(404, `That sign-in has run out. Connect ${trackerNames[provider]} again.`);
    }
    return waiting;
  }

  // The sites (GitHub: installations) an admin can choose between after agreeing.
  app.get<{ Params: { provider: string }; Querystring: { pending?: string } }>(
    '/api/trackers/:provider/oauth/sites',
    async (request): Promise<JiraSite[]> =>
      (await waitingSites(request, choosingProvider(request.params.provider), request.query.pending)).sites,
  );

  /** The Azure DevOps sign-in waiting to be finished, the organisation chosen in it, and what its tokens are. */
  async function waitingOrganization(request: FastifyRequest, pending: string | undefined, organization: string | undefined) {
    const waiting = await waitingSites(request, 'azure', pending);
    const site = waiting.sites.find((entry) => entry.id === organization) ?? fail(400, 'Choose an Azure DevOps organisation.');
    const orgCrypto = await getOrgCrypto(waiting.organizationId);
    return { waiting, site, tokens: readTokens(waiting.tokens!, orgCrypto) };
  }

  // Azure DevOps only: what the admin may connect in the organisation chosen
  // after signing in, as Azure DevOps says they administer it.
  app.get<{ Querystring: { pending?: string; organization?: string } }>(
    '/api/trackers/azure/oauth/projects',
    async (request): Promise<AzureDevOpsChoices> => {
      const { site, tokens } = await waitingOrganization(request, request.query.pending, request.query.organization);
      await enforce(app.limits.trackerRequests, request.org!.user.id);
      const administered = await usingTracker('azure', () =>
        azureAdministered({ organizationUrl: site.url, token: tokens.accessToken, oauth: true }),
      );
      if (!administered.all && administered.projects.length === 0) azureScopeFor(site.name, administered, null);
      return administered;
    },
  );

  // Finishes connecting with the site (GitHub: installation) the admin chose.
  app.post<{ Params: { provider: string } }>(
    '/api/trackers/:provider/oauth/site',
    async (request): Promise<TrackerConnection> => {
      const provider = choosingProvider(request.params.provider);
      if (provider === 'azure') {
        const body = chooseAzureDevOpsSchema.safeParse(request.body);
        if (!body.success) fail(400, 'Choose an Azure DevOps organisation, and a project or all of them.');
        const { waiting, site, tokens } = await waitingOrganization(request, body.data.pending, body.data.organization);
        // Checked again, with the person's own sign-in: only what they administer.
        await enforce(app.limits.trackerRequests, request.org!.user.id);
        const administered = await usingTracker('azure', () =>
          azureAdministered({ organizationUrl: site.url, token: tokens.accessToken, oauth: true }),
        );
        const projectScope = azureScopeFor(site.name, administered, body.data.projectId);
        // A sign-in can only be finished once.
        if (!(await recall('tracker-oauth-site', body.data.pending))) {
          fail(404, 'That sign-in has run out. Connect Azure DevOps again.');
        }
        return usingTracker('azure', () =>
          connectAzureDevOps({
            organizationId: waiting.organizationId,
            userId: waiting.userId,
            organizationUrl: site.url,
            tokens,
            projectScope,
          }),
        );
      }
      const choose = provider === 'jira' ? 'Choose a Jira site.' : 'Choose a GitHub account.';
      const body = chooseJiraSiteSchema.safeParse(request.body);
      if (!body.success) fail(400, choose);
      const waiting = await waitingSites(request, provider, body.data.pending);
      const site = waiting.sites.find((entry) => entry.id === body.data.cloudId);
      if (!site) fail(400, choose);
      // A sign-in can only be finished once.
      if (!(await recall('tracker-oauth-site', body.data.pending))) {
        fail(404, `That sign-in has run out. Connect ${trackerNames[provider]} again.`);
      }
      if (provider === 'github') {
        return usingTracker('github', () =>
          connectGitHub({ organizationId: waiting.organizationId, userId: waiting.userId, installation: site }),
        );
      }
      const orgCrypto = await getOrgCrypto(waiting.organizationId);
      return connectWithOAuth({
        organizationId: waiting.organizationId,
        userId: waiting.userId,
        provider: 'jira',
        tokens: readTokens(waiting.tokens!, orgCrypto),
        site,
        write: waiting.write === true,
      });
    },
  );

  /**
   * Connects a GitHub App installation that the admin was shown to reach.
   * Its access token is made now, checked against GitHub, and made again
   * before it runs out. What the connection may change is the app's own
   * permissions, so it can always be told to write.
   */
  async function connectGitHub(details: { organizationId: string; userId: string; installation: JiraSite }) {
    const { organizationId, userId, installation } = details;
    const tokens = await installationToken(installation.id);
    await githubTracker({ token: tokens.accessToken, installation: true }).verify();
    const orgCrypto = await getOrgCrypto(organizationId);
    await saveConnection({
      organizationId,
      provider: 'github',
      label: installation.name,
      siteUrl: null,
      email: null,
      deployment: 'cloud',
      method: 'oauth',
      cloudId: null,
      installationId: installation.id,
      oauthWrite: true,
      createdBy: userId,
      ...storedTokens(tokens, orgCrypto),
    });
    return { provider: 'github' as const, label: installation.name };
  }

  /**
   * Connects an Azure DevOps organisation (or one project of it) with the
   * tokens of a Microsoft sign-in, checked against Azure DevOps first. The
   * sign-in acts as the person, so what it may change is what they may: it
   * can always be told to write.
   */
  async function connectAzureDevOps(details: {
    organizationId: string;
    userId: string;
    organizationUrl: string;
    tokens: OAuthTokens;
    projectScope: TrackerProject | null;
  }): Promise<TrackerConnection> {
    const { organizationId, userId, organizationUrl, tokens, projectScope } = details;
    const label = await azureDevOpsTracker({
      organizationUrl,
      token: tokens.accessToken,
      oauth: true,
      project: projectScope,
    }).verify();
    const orgCrypto = await getOrgCrypto(organizationId);
    await saveConnection({
      organizationId,
      provider: 'azure',
      label,
      siteUrl: organizationUrl,
      email: null,
      deployment: 'cloud',
      method: 'oauth',
      cloudId: null,
      installationId: null,
      projectScope,
      oauthWrite: true,
      createdBy: userId,
      ...storedTokens(tokens, orgCrypto),
    });
    return { provider: 'azure', label };
  }

  /** Checks tokens from a consent screen against the tracker, and saves them as the connection. */
  async function connectWithOAuth(details: {
    organizationId: string;
    userId: string;
    provider: TrackerProvider;
    tokens: OAuthTokens;
    /** Jira only: the site that was chosen. */
    site?: JiraSite;
    /** GitLab only: the instance base URL. */
    siteUrl?: string;
    /** Whether the admin agreed to OpenSCRUM changing issues, not only reading them. */
    write: boolean;
  }): Promise<TrackerConnection> {
    const { organizationId, userId, provider, tokens, site, siteUrl, write } = details;
    const tracker =
      provider === 'linear'
        ? linearTracker({ token: tokens.accessToken, oauth: true })
        : provider === 'gitlab'
          ? gitlabTracker({ siteUrl: siteUrl ?? DEFAULT_GITLAB_URL, token: tokens.accessToken, oauth: true })
          : jiraTracker({ siteUrl: site!.url, cloudId: site!.id, accessToken: tokens.accessToken });
    const label = await tracker.verify();
    const orgCrypto = await getOrgCrypto(organizationId);
    await saveConnection({
      organizationId,
      provider,
      label,
      siteUrl: provider === 'gitlab' ? (siteUrl ?? DEFAULT_GITLAB_URL) : (site?.url ?? null),
      email: null,
      deployment: 'cloud',
      method: 'oauth',
      cloudId: site?.id ?? null,
      oauthWrite: write,
      // Connecting again without write access takes back the access estimates were sent with.
      ...(write ? {} : { estimateWriteBack: 'off' as const }),
      createdBy: userId,
      ...storedTokens(tokens, orgCrypto),
    });
    return { provider, label };
  }

  /**
   * The Linear team or Jira project the team of a meeting has chosen to import
   * from, or null. `meeting` is the address stories are imported to, such as
   * /api/planning/sessions/{id}/import. The page checks it against the
   * projects the tracker lists, which is how it notices one that is gone.
   */
  app.get<{ Params: { provider: string }; Querystring: { meeting?: string } }>(
    '/api/trackers/:provider/team-default',
    async (request): Promise<{ projectId: string; projectName: string } | null> => {
      const provider = providerOf(request.params.provider);
      const { organizationId } = request.org!;
      const match = /^\/api\/(planning\/sessions|refinements)\/([0-9a-f-]{36})\/import$/.exec(
        request.query.meeting ?? '',
      );
      if (!match) return null;
      const table = match[1] === 'refinements' ? refinements : planningSessions;
      const [meeting] = await db
        .select({ teamId: table.teamId })
        .from(table)
        .where(and(eq(table.id, match[2]!), eq(table.organizationId, organizationId)));
      const chosen = await teamTrackerDefault(meeting?.teamId ?? null, provider);
      return chosen && { projectId: chosen.projectId, projectName: chosen.projectName };
    },
  );

  app.get<{ Params: { provider: string } }>('/api/trackers/:provider/projects', async (request) => {
    const provider = providerOf(request.params.provider);
    const tracker = await requireTracker(request, provider);
    return usingTracker(provider, () => tracker.listProjects());
  });

  // GitLab only: the groups the connection can see, to filter issues by group.
  app.get('/api/trackers/gitlab/groups', async (request): Promise<TrackerProject[]> => {
    const tracker = await requireTracker(request, 'gitlab');
    return usingTracker('gitlab', () => tracker.listGroups!());
  });

  app.get<{
    Params: { provider: string };
    Querystring: {
      project?: string;
      search?: string;
      sprint?: string;
      status?: string;
      jql?: string;
      label?: string;
      state?: string;
      iteration?: string;
      area?: string;
      wiql?: string;
    };
  }>('/api/trackers/:provider/issues', async (request) => {
    const provider = providerOf(request.params.provider);
    const tracker = await requireTracker(request, provider);
    const {
      project = '',
      search = '',
      sprint = '',
      status = '',
      jql = '',
      label = '',
      state = '',
      iteration = '',
      area = '',
      wiql = '',
    } = request.query;
    // Only Jira has JQL, only GitHub and GitLab filter by label and open or closed here,
    // only GitLab filters by iteration, and only Azure DevOps by area path and WIQL.
    if (provider !== 'jira' && jql.trim()) fail(400, `${trackerNames[provider]} has no JQL.`);
    if (provider !== 'github' && provider !== 'gitlab' && (label.trim() || state.trim())) {
      fail(400, `${trackerNames[provider]} issues are not filtered by label or state here.`);
    }
    if (provider !== 'gitlab' && iteration.trim()) {
      fail(400, `${trackerNames[provider]} issues are not filtered by iteration here.`);
    }
    if (provider !== 'azure' && (area.trim() || wiql.trim())) {
      fail(400, `${trackerNames[provider]} issues are not filtered by area path or WIQL.`);
    }
    if (state.trim() && state.trim() !== 'open' && state.trim() !== 'closed') {
      fail(400, `${trackerNames[provider]} issues are open or closed.`);
    }
    return usingTracker(provider, () =>
      tracker.listIssues(project, {
        search: search.trim().slice(0, 100) || undefined,
        sprint: sprint.trim().slice(0, 100) || undefined,
        status: status.trim().slice(0, 100) || undefined,
        jql: jql.trim().slice(0, 2000) || undefined,
        label: label.trim().slice(0, 100) || undefined,
        state: state.trim() === 'closed' ? 'closed' : undefined,
        iteration: iteration.trim().slice(0, 100) || undefined,
        area: area.trim().slice(0, 500) || undefined,
        wiql: wiql.trim().slice(0, 2000) || undefined,
      }),
    );
  });

  // What the issues of a project or team can be filtered by: its current and
  // next sprint or cycle, and its statuses.
  app.get<{ Params: { provider: string }; Querystring: { project?: string } }>(
    '/api/trackers/:provider/issue-filters',
    async (request): Promise<TrackerIssueFilterOptions> => {
      const provider = providerOf(request.params.provider);
      const tracker = await requireTracker(request, provider);
      const { project = '' } = request.query;
      return usingTracker(provider, async () => {
        // GitHub and GitLab have milestones (and GitLab has iterations on paid tiers) and labels.
        if (tracker.listMilestones) {
          const [statuses, milestones, labels, iterations] = await Promise.all([
            tracker.listStatuses(project),
            tracker.listMilestones(project),
            tracker.listLabels(project),
            tracker.listIterations ? tracker.listIterations(project) : Promise.resolve(undefined),
          ]);
          return {
            sprints: null,
            statuses,
            milestones,
            labels: labels.labels,
            ...(iterations && { iterations }),
          };
        }
        // The same lookup as capacity planning. A Jira project with several
        // scrum boards has the sprints of them all; one with none has none.
        const listing = await tracker.listSprints({ projectId: project });
        const listings =
          listing.kind === 'choose-board'
            ? await Promise.all(
                listing.boards.slice(0, 5).map((board) => tracker.listSprints({ projectId: project, boardId: board.id })),
              )
            : [listing];
        const sprints = listings.flatMap((each) => (each.kind === 'sprints' ? each.sprints : []));
        const choice = (state: 'active' | 'future') => {
          const sprint = sprints.find((each) => each.state === state);
          return sprint ? { id: sprint.id, name: sprint.name } : null;
        };
        const current = choice('active');
        const next = choice('future');
        return {
          sprints: current || next ? { current, next } : null,
          statuses: await tracker.listStatuses(project),
          // Azure DevOps also has area paths.
          ...(tracker.listAreas && { areas: await tracker.listAreas(project) }),
        };
      });
    },
  );
};
