import dns from 'node:dns/promises';
import net from 'node:net';
import {
  GitbeakerRequestError,
  GitbeakerTimeoutError,
  GroupIterations,
  GroupLabels,
  GroupMilestones,
  Groups,
  IssueNotes,
  Issues,
  ProjectIterations,
  ProjectLabels,
  ProjectMilestones,
  Projects,
  Users,
  type IssueSchema,
  type IterationSchema,
  type MilestoneSchema,
} from '@gitbeaker/rest';

type GitLabResourceOptions = NonNullable<ConstructorParameters<typeof Users<false>>[0]>;
type GitLabRequesterFn = NonNullable<GitLabResourceOptions['requesterFn']>;
import {
  cardNumber,
  isoDateOf,
  type ClosedSprint,
  type SprintIssue,
  type SprintListing,
  type TrackerIssue,
  type TrackerProject,
  type TrackerSprint,
} from '@openscrum/shared';
import { config } from '../config.ts';
import { isPrivateAddress } from '../webhooks.ts';
import { DEFAULT_GITLAB_URL, normaliseGitLabUrl } from './gitlab-url.ts';
import { TrackerError, type TrackedIssue, type Tracker } from './tracker.ts';

export { DEFAULT_GITLAB_URL, normaliseGitLabUrl };

/** Give up on a GitLab request after 15 seconds, matching the other trackers. */
const REQUEST_TIMEOUT_MS = 15_000;

/** The most pages of projects, groups or labels read for one question. */
const MAX_PAGES = 10;

/** The most pages of a milestone's or iteration's issues read for its points: 500 issues. */
const MAX_SPRINT_PAGES = 5;

/** An agreed estimate as a label, used when GitLab's Weight field is unavailable on the tier or cannot store the card. */
const estimateLabel = (card: string) => `estimate: ${card}`;
const isEstimateLabel = (name: string) => /^estimate:\s*/i.test(name);

/** Project-scoped issue identifier stored in OpenSCRUM: `<project_id>:<issue_iid>`. */
const ISSUE_ID = /^(\d+):(\d+)$/;

/** Group scope identifier used when filtering issues across a GitLab group: `group:<group_id>`. */
const GROUP_SCOPE = /^group:(\d+)$/;

const isNumericId = (value: string) => /^\d+$/.test(value);

/** Parses `<project_id>:<iid>` into its numeric project ID and issue IID. */
function parseIssueId(id: string): { projectId: number; iid: number } {
  const match = ISSUE_ID.exec(id);
  if (!match) throw new TrackerError('invalid', 'Unknown GitLab issue.');
  return { projectId: Number(match[1]), iid: Number(match[2]) };
}

/** Parses a project or group scope (`42` or `group:100`). */
function parseScope(scope: string): { kind: 'project' | 'group'; id: number } {
  const group = GROUP_SCOPE.exec(scope);
  if (group) return { kind: 'group', id: Number(group[1]) };
  if (isNumericId(scope)) return { kind: 'project', id: Number(scope) };
  throw new TrackerError('invalid', 'Unknown GitLab project or group.');
}

/** Parses a GitLab sprint identifier (`iteration:<projectId>:<id>` or `milestone:<projectId>:<id>`). */
function parseSprintId(sprintId: string): { kind: 'iteration' | 'milestone'; projectId: number; id: number } {
  const match = /^(iteration|milestone):(\d+):(\d+)$/.exec(sprintId);
  if (!match) throw new TrackerError('invalid', 'Unknown GitLab milestone or iteration.');
  return {
    kind: match[1] as 'iteration' | 'milestone',
    projectId: Number(match[2]),
    id: Number(match[3]),
  };
}

/** DNS lookup function, injectable for tests. */
export type GitLabLookup = (host: string) => Promise<{ address: string; family: number }[]>;

/**
 * Checks that a GitLab base URL is safe to connect to. In self-hosted installs
 * (`MULTI_TENANT=false`) any https address is allowed, matching Jira Data Center.
 * In hosted mode (`MULTI_TENANT=true`), `gitlab.com` is always allowed, while
 * self-managed GitLab URLs are checked against localhost and private/reserved IP
 * ranges (both IP literals and resolved DNS records) to block SSRF.
 */
export async function assertGitLabUrlAllowed(
  siteUrl: string,
  options: { multiTenant?: boolean; lookup?: GitLabLookup } = {},
): Promise<string> {
  const normalised = normaliseGitLabUrl(siteUrl);
  if (!normalised) {
    throw new TrackerError('invalid', 'Enter the https address of your GitLab server, such as https://gitlab.example.com.');
  }
  const multiTenant = options.multiTenant ?? config.MULTI_TENANT;
  if (!multiTenant) return normalised;

  const url = new URL(normalised);
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'gitlab.com') return normalised;

  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new TrackerError('invalid', 'That GitLab address points back at the server, which is not allowed.');
  }
  const ipFamily = net.isIP(host);
  if (ipFamily !== 0) {
    if (isPrivateAddress(host)) {
      throw new TrackerError('invalid', 'That GitLab address points to a private network, which is not allowed.');
    }
    return normalised;
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await (options.lookup ?? ((name) => dns.lookup(name, { all: true })))(host);
  } catch {
    throw new TrackerError('unavailable', 'Could not find a server at that GitLab address.');
  }
  if (addresses.length === 0) {
    throw new TrackerError('unavailable', 'Could not find a server at that GitLab address.');
  }
  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new TrackerError('invalid', 'That GitLab address points to a private network, which is not allowed.');
  }
  return normalised;
}

/** Converts camelCase keys used by @gitbeaker/rest into GitLab's snake_case wire keys. */
const toSnakeCase = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

function decamelizeObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decamelizeObject);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[toSnakeCase(k)] = decamelizeObject(v);
    }
    return out;
  }
  return value;
}

/** Encodes @gitbeaker/rest search parameters (including arrays as `key[]=v` and nested objects as `key[sub]=v`). */
function encodeSearchParams(params?: Record<string, unknown>): string {
  if (!params) return '';
  const parts: string[] = [];
  const append = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) parts.push(`${encodeURIComponent(`${key}[]`)}=${encodeURIComponent(String(item))}`);
    } else if (typeof value === 'object') {
      for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
        if (subVal !== undefined && subVal !== null) {
          parts.push(`${encodeURIComponent(`${key}[${toSnakeCase(subKey)}]`)}=${encodeURIComponent(String(subVal))}`);
        }
      }
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  };
  for (const [rawKey, value] of Object.entries(params)) {
    append(toSnakeCase(rawKey), value);
  }
  return parts.join('&');
}

/**
 * Custom requester for `@gitbeaker/rest` resources: enforces a 15-second
 * timeout, `redirect: 'error'` so tokens are never forwarded to another host,
 * no hidden retry loops on 429/502, and SSRF validation in hosted mode.
 */
function createGitLabRequester(
  siteUrl: string,
  options: { multiTenant?: boolean; lookup?: GitLabLookup } = {},
): GitLabRequesterFn {
  return (resourceOptions) => {
    const send = async (
      method: string,
      endpoint: string,
      requestOptions?: {
        body?: unknown;
        searchParams?: Record<string, unknown>;
        sudo?: string | number;
      },
    ) => {
      await assertGitLabUrlAllowed(siteUrl, options);
      const prefix = resourceOptions.url.endsWith('/') ? resourceOptions.url : `${resourceOptions.url}/`;
      const url = new URL(endpoint, prefix);
      const query = encodeSearchParams(requestOptions?.searchParams);
      if (query) url.search = query;

      const headers: Record<string, string> = { ...resourceOptions.headers };
      if (requestOptions?.sudo) headers.sudo = String(requestOptions.sudo);
      for (const [headerKey, headerFn] of Object.entries(resourceOptions.authHeaders)) {
        headers[headerKey] = await headerFn();
      }

      let body: BodyInit | undefined;
      if (requestOptions?.body !== undefined && requestOptions?.body !== null) {
        if (typeof requestOptions.body === 'string' || requestOptions.body instanceof FormData || requestOptions.body instanceof Blob) {
          body = requestOptions.body;
        } else {
          body = JSON.stringify(decamelizeObject(requestOptions.body));
          headers['content-type'] = 'application/json';
        }
      }

      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers,
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
          throw new GitbeakerTimeoutError('Query timeout was reached');
        }
        throw error;
      }

      const rawHeaders = Object.fromEntries(response.headers.entries());
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        let description = text;
        if (response.headers.get('content-type')?.includes('application/json')) {
          try {
            const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
            const detail = parsed.message ?? parsed.error ?? '';
            description = typeof detail === 'string' ? detail : JSON.stringify(detail);
          } catch {
            // Keep raw text when JSON parsing fails.
          }
        }
        throw new GitbeakerRequestError(description || `GitLab returned ${response.status}`, {
          cause: { description, request: new Request(url, { method }), response },
        });
      }

      let parsedBody: unknown = null;
      if (response.status !== 204) {
        const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim();
        if (contentType === 'application/json') {
          parsedBody = await response.json().catch(() => ({}));
        } else {
          parsedBody = await response.text().catch(() => '');
        }
      }
      return { body: parsedBody, headers: rawHeaders, status: response.status } as never;
    };

    return {
      get: (endpoint, opts) => send('GET', endpoint, opts),
      post: (endpoint, opts) => send('POST', endpoint, opts),
      put: (endpoint, opts) => send('PUT', endpoint, opts),
      patch: (endpoint, opts) => send('PATCH', endpoint, opts),
      delete: (endpoint, opts) => send('DELETE', endpoint, opts),
    };
  };
}

/** Extracts the HTTP status code from a GitbeakerRequestError, if any. */
function statusOf(error: unknown): number | undefined {
  if (error instanceof GitbeakerRequestError) return error.cause?.response?.status;
  return undefined;
}

/** Extracts the human-readable description from a GitbeakerRequestError. */
function descriptionOf(error: GitbeakerRequestError): string {
  return error.cause?.description || error.message;
}

/** Inspects a network / TLS error's code chain (fetch wraps the Node error in `cause`). */
function networkCodeOf(error: unknown): string {
  const err = error as { code?: string; cause?: { code?: string } } | undefined;
  return err?.code ?? err?.cause?.code ?? '';
}

type Wording = {
  notFound?: string;
  forbidden?: string;
  refused?: string;
};

/** Turns what `@gitbeaker/rest` threw into a TrackerError with an actionable message. */
function trackerErrorOf(error: unknown, credential: string, wording: Wording = {}): unknown {
  if (error instanceof TrackerError) return error;
  const refused = wording.refused ?? 'GitLab would not do that';
  if (error instanceof GitbeakerRequestError) {
    const status = statusOf(error);
    const detail = descriptionOf(error);
    if (status === 401) return new TrackerError('rejected', `GitLab did not accept the ${credential}.`);
    if (status === 429) {
      return new TrackerError('unavailable', 'GitLab is limiting how often OpenSCRUM can ask it. Try again in a few minutes.');
    }
    if (status === 403) {
      return new TrackerError('invalid', wording.forbidden ?? `GitLab does not let this connection do that: ${detail}`);
    }
    if (status === 404 || status === 410) {
      return new TrackerError('invalid', wording.notFound ?? 'GitLab could not find that, or this connection cannot see it.');
    }
    if (status === 400 || status === 422) {
      return new TrackerError('invalid', detail ? `${refused}: ${detail}` : `${refused}.`);
    }
    return new TrackerError('unavailable', `GitLab returned an error (${status ?? 'unknown'}).`);
  }
  if (error instanceof GitbeakerTimeoutError) {
    return new TrackerError('unavailable', 'Could not reach GitLab.');
  }
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return new TrackerError('unavailable', 'Could not reach GitLab.');
    }
    const code = networkCodeOf(error);
    if (/CERT|SSL|TLS|SELF_SIGNED|ISSUER|UNABLE_TO_VERIFY/i.test(code)) {
      return new TrackerError('unavailable', 'Could not trust the certificate of the GitLab server.');
    }
    if (code === 'ENOTFOUND') {
      return new TrackerError('unavailable', 'Could not find a server at that GitLab address.');
    }
    if (code || error.name === 'TypeError') {
      return new TrackerError('unavailable', 'Could not reach GitLab.');
    }
  }
  return error;
}

/** Label names as plain strings, whether GitLab returned string[] or expanded label objects. */
function labelNamesOf(labels: IssueSchema['labels'] | undefined): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((each) => (typeof each === 'string' ? each : each?.name))
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

/** Readable key for an issue, such as `web#12`, matching GitHub's format. */
function keyOf(issue: Pick<IssueSchema, 'iid' | 'references' | 'web_url'>): string {
  const fromRef = issue.references?.full && /([^/]+)#(\d+)$/.exec(issue.references.full);
  if (fromRef) return `${fromRef[1]}#${fromRef[2]}`;
  const fromUrl = issue.web_url && /\/([^/]+)\/-\/(?:issues|work_items)\/(\d+)/.exec(issue.web_url);
  if (fromUrl) return `${fromUrl[1]}#${fromUrl[2]}`;
  return `#${issue.iid}`;
}

/** Composite OpenSCRUM id for a GitLab issue: `<project_id>:<iid>`. */
const issueIdOf = (issue: Pick<IssueSchema, 'project_id' | 'iid'>) => `${issue.project_id}:${issue.iid}`;

const asIssue = (issue: IssueSchema): TrackerIssue => ({
  id: issueIdOf(issue),
  key: keyOf(issue),
  title: issue.title,
  url: issue.web_url,
});

/** Points of a GitLab issue: its Weight field if present, else an `estimate: N` label. */
function pointsOf(issue: IssueSchema): number | null {
  if (typeof issue.weight === 'number') return issue.weight;
  const label = labelNamesOf(issue.labels).find(isEstimateLabel);
  return label ? cardNumber(label.replace(/^estimate:\s*/i, '')) : null;
}

/**
 * Scoped workflow/status label (e.g. `workflow::in dev`, `status::in progress`, `state::doing`).
 * When an issue carries a scoped workflow label, stand-ups count it only when that
 * value indicates active work; issues without a scoped workflow label count while open.
 */
const SCOPED_STATUS = /^(?:workflow|status|state)::\s*(.+)$/i;
const IN_PROGRESS_VALUES = new Set([
  'in progress',
  'in dev',
  'in development',
  'doing',
  'active',
  'wip',
  'working',
  'started',
]);

function isIssueInProgress(issue: IssueSchema): boolean {
  const scoped = labelNamesOf(issue.labels)
    .map((name) => SCOPED_STATUS.exec(name)?.[1])
    .filter((value): value is string => Boolean(value));
  if (scoped.length === 0) return true;
  return scoped.some((value) => IN_PROGRESS_VALUES.has(value.toLowerCase().replace(/[\s_-]+/g, ' ').trim()));
}

/** Normalises GitLab's iteration state (numeric 1/2/3 or string upcoming/current/closed). */
function iterationStateOf(state: number | string): 'active' | 'future' | 'closed' {
  if (state === 2 || state === 'current' || state === 'started') return 'active';
  if (state === 3 || state === 'closed') return 'closed';
  return 'future';
}

/** Display name for a GitLab iteration (title if set, otherwise its date span). */
function iterationNameOf(iteration: IterationSchema): string {
  const title = iteration.title?.trim();
  if (title) return title;
  if (iteration.start_date && iteration.due_date) return `${iteration.start_date} – ${iteration.due_date}`;
  return `Iteration #${iteration.iid ?? iteration.id}`;
}

/** Formats GitLab's issue_type / type into a clean display label, omitting generic "ISSUE". */
function issueTypeOf(issue: IssueSchema): string | null {
  const raw = (issue as { issue_type?: string }).issue_type ?? issue.type;
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'issue') return null;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Whether an error from a paid-tier GitLab endpoint (Iterations, or Weight on Free)
 * indicates the feature is unavailable on the instance's licence/tier rather than a
 * broken connection or invalid credentials.
 */
function isFeatureUnavailable(error: unknown): boolean {
  const status = statusOf(error);
  return status === 403 || status === 404;
}

export type GitLabTracker = Tracker & Required<Pick<Tracker, 'listGroups' | 'listMilestones' | 'listIterations'>>;

/**
 * GitLab Issues (GitLab.com and self-managed GitLab), through `@gitbeaker/rest`.
 * `token` is a personal access token, a group access token, or (with `oauth`) an
 * OAuth access token. `siteUrl` defaults to `https://gitlab.com`.
 *
 * A "project" here is a GitLab project (by numeric ID, displayed as `group/project`);
 * issues are known by `<project_id>:<iid>` so every read and write works without
 * admin-only global issue endpoints. Estimates write to GitLab's Weight field when
 * available on the tier and the card is a non-negative integer, falling back cleanly
 * to an `estimate: N` label on GitLab Free or for non-integer cards.
 */
export function gitlabTracker({
  siteUrl = DEFAULT_GITLAB_URL,
  token,
  oauth = false,
  multiTenant,
  lookup,
}: {
  siteUrl?: string;
  token: string;
  oauth?: boolean;
  multiTenant?: boolean;
  lookup?: GitLabLookup;
}): GitLabTracker {
  const host = normaliseGitLabUrl(siteUrl) ?? DEFAULT_GITLAB_URL;
  const requesterFn = createGitLabRequester(host, { multiTenant, lookup });
  const resourceConfig: GitLabResourceOptions = oauth
    ? { host, oauthToken: token, requesterFn }
    : { host, token, requesterFn };

  const usersApi = new Users(resourceConfig);
  const projectsApi = new Projects(resourceConfig);
  const groupsApi = new Groups(resourceConfig);
  const issuesApi = new Issues(resourceConfig);
  const issueNotesApi = new IssueNotes(resourceConfig);
  const projectLabelsApi = new ProjectLabels(resourceConfig);
  const groupLabelsApi = new GroupLabels(resourceConfig);
  const projectMilestonesApi = new ProjectMilestones(resourceConfig);
  const groupMilestonesApi = new GroupMilestones(resourceConfig);
  // Work around @gitbeaker/core 44.x setting ProjectIterations' resource prefix to
  // singular 'project' instead of GitLab's '/api/v4/projects/:id/iterations'.
  const projectIterationsApi = new ProjectIterations({ ...resourceConfig, prefixUrl: 'projects' });
  const groupIterationsApi = new GroupIterations(resourceConfig);

  const credential = oauth ? 'GitLab connection' : 'access token';
  const grantee = oauth ? 'the GitLab connection (reconnect with write access)' : 'the token (api scope)';

  async function run<Result>(request: () => Promise<Result>, wording?: Wording): Promise<Result> {
    try {
      return await request();
    } catch (error) {
      throw trackerErrorOf(error, credential, wording);
    }
  }

  const editWording = (key: string, doing = 'change issues'): Wording => ({
    notFound: `${key} no longer exists in GitLab, or this connection cannot see it.`,
    forbidden: `GitLab does not let this connection ${doing}. Give ${grantee} read and write access.`,
    refused: `GitLab would not save the changes to ${key}`,
  });

  /** All labels available on a project (including ancestor groups) or on a group. */
  async function scopeLabels(scope: string): Promise<string[]> {
    const parsed = parseScope(scope);
    const rows =
      parsed.kind === 'group'
        ? await groupLabelsApi.all(parsed.id, {
            includeAncestorGroups: true,
            perPage: 100,
            maxPages: MAX_PAGES,
          })
        : await projectLabelsApi.all(parsed.id, {
            includeAncestorGroups: true,
            perPage: 100,
            maxPages: MAX_PAGES,
          });
    return [...new Set(rows.map((each) => each.name))];
  }

  /** Matches requested labels against the project's existing labels (case-insensitively). */
  async function knownProjectLabels(projectId: number, names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    const available = await scopeLabels(String(projectId));
    return names.map((name) => {
      const matched =
        available.find((candidate) => candidate === name) ??
        available.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
      if (!matched) {
        throw new TrackerError(
          'invalid',
          `That GitLab project has no label "${name}". Only the project's or group's existing labels can be added.`,
        );
      }
      return matched;
    });
  }

  /** Finds a GitLab user ID by email address (cached per tracker instance for stand-ups). */
  const userIdCache = new Map<string, Promise<number | null>>();
  function userIdForEmail(email: string): Promise<number | null> {
    const key = email.trim().toLowerCase();
    let pending = userIdCache.get(key);
    if (!pending) {
      pending = (async () => {
        const found = await usersApi.all({ search: key, perPage: 10, maxPages: 1 });
        const exact = found.find(
          (user) =>
            (typeof user.email === 'string' && user.email.toLowerCase() === key) ||
            (typeof user.public_email === 'string' && user.public_email.toLowerCase() === key),
        );
        if (exact) return exact.id;
        return found.length === 1 ? found[0]!.id : null;
      })();
      pending.catch(() => userIdCache.delete(key));
      userIdCache.set(key, pending);
    }
    return pending;
  }

  /** Ensures the `estimate: N` label exists in a project, then applies it and removes earlier estimate labels. */
  async function writeEstimateLabel(projectId: number, iid: number, estimate: string, wording: Wording) {
    const name = estimateLabel(estimate);
    if (name.length > 255) throw new TrackerError('invalid', `${estimate} is too long for a GitLab label.`);

    // Ensure the label exists in the project so addLabels attaches it reliably.
    let exists = false;
    try {
      await projectLabelsApi.show(projectId, name);
      exists = true;
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
    if (!exists) {
      try {
        await projectLabelsApi.create(projectId, name, '#ededed', { description: 'Agreed in OpenSCRUM' });
      } catch (creating) {
        // 409 means another request created the label at the same time.
        if (statusOf(creating) !== 409) throw creating;
      }
    }

    const current = await issuesApi.show(iid, { projectId });
    const currentLabels = labelNamesOf(current.labels);
    const earlier = currentLabels.filter((each) => isEstimateLabel(each) && each !== name);
    if (earlier.length === 0 && currentLabels.includes(name)) return;

    await run(
      () =>
        issuesApi.edit(projectId, iid, {
          ...(currentLabels.includes(name) ? {} : { addLabels: name }),
          ...(earlier.length > 0 ? { removeLabels: earlier.join(',') } : {}),
        }),
      wording,
    );
  }

  /** Lists project iterations (including ancestors), returning [] gracefully on GitLab Free. */
  async function safeProjectIterations(
    projectId: number,
    state: 'opened' | 'closed' | 'all',
  ): Promise<IterationSchema[]> {
    try {
      return await projectIterationsApi.all(projectId, {
        includeAncestors: true,
        state,
        perPage: 100,
        maxPages: 1,
      });
    } catch (error) {
      if (isFeatureUnavailable(error)) return [];
      throw error;
    }
  }

  /** Lists project milestones (including ancestor groups). */
  async function projectMilestones(projectId: number, state: 'active' | 'closed'): Promise<MilestoneSchema[]> {
    return projectMilestonesApi.all(projectId, {
      includeParentMilestones: true,
      state,
      perPage: 100,
      maxPages: 1,
    });
  }

  /** Reads all issues in a GitLab iteration or milestone (up to 500). */
  async function sprintIssuesRaw(sprintId: string) {
    const parsed = parseSprintId(sprintId);
    if (parsed.kind === 'iteration') {
      const issues = await issuesApi.all({
        projectId: parsed.projectId,
        iterationId: parsed.id,
        state: 'all',
        perPage: 100,
        maxPages: MAX_SPRINT_PAGES,
      });
      return { ...parsed, issues };
    }

    // Milestone: resolve its title from project + parent milestones (GitLab's issues endpoint filters by milestone title).
    const allMilestones = await projectMilestonesApi.all(parsed.projectId, {
      includeParentMilestones: true,
      perPage: 100,
      maxPages: MAX_PAGES,
    });
    const milestone = allMilestones.find((each) => each.id === parsed.id);
    if (!milestone) {
      throw new TrackerError('invalid', 'That milestone no longer exists in GitLab, or this connection cannot see it.');
    }
    const issues = await issuesApi.all({
      projectId: parsed.projectId,
      milestone: milestone.title,
      state: 'all',
      perPage: 100,
      maxPages: MAX_SPRINT_PAGES,
    });
    return { ...parsed, issues };
  }

  const sprintWording: Wording = {
    notFound: 'That milestone or iteration no longer exists in GitLab, or this connection cannot see it.',
    forbidden: `GitLab does not let this connection read that milestone or iteration.`,
  };

  return {
    verify: () =>
      run(async () => {
        const user = await usersApi.showCurrentUser();
        const hostName = new URL(host).host;
        // Group access tokens authenticate as a bot user (`group_<id>_bot_...`).
        // Showing the group's path makes the connection recognizable in Settings.
        let who = user.username;
        if ((user as { bot?: boolean }).bot || /^group_\d+_bot/.test(user.username)) {
          try {
            const groups = await groupsApi.all({ minAccessLevel: 10, pagination: 'offset', perPage: 2, maxPages: 1 });
            if (groups.length === 1 && groups[0]?.full_path) who = groups[0].full_path;
          } catch {
            // Fall back to the bot username.
          }
        }
        return host === DEFAULT_GITLAB_URL ? who : `${who} (${hostName})`;
      }),

    listProjects: () =>
      run(async () => {
        const projects = await projectsApi.all({
          membership: true,
          archived: false,
          orderBy: 'path',
          sort: 'asc',
          pagination: 'offset',
          perPage: 100,
          maxPages: MAX_PAGES,
        });
        return projects
          .filter((project) => !project.archived && (project as { issues_enabled?: boolean }).issues_enabled !== false)
          .map((project): TrackerProject => ({
            id: String(project.id),
            name: project.path_with_namespace,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }),

    listGroups: () =>
      run(async () => {
        const groups = await groupsApi.all({
          minAccessLevel: 10,
          orderBy: 'path',
          sort: 'asc',
          pagination: 'offset',
          perPage: 100,
          maxPages: MAX_PAGES,
        });
        return groups
          .map((group): TrackerProject => ({
            id: `group:${group.id}`,
            name: group.full_path,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }),

    async listIssues(projectId, { search: text, sprint, status, label, state = 'open', iteration } = {}) {
      const scope = parseScope(projectId);
      if (status) throw new TrackerError('invalid', 'GitLab issues have no statuses to filter by.');
      if (state !== 'open' && state !== 'closed') throw new TrackerError('invalid', 'GitLab issues are open or closed.');
      if (iteration && iteration !== 'backlog' && !isNumericId(iteration)) {
        throw new TrackerError('invalid', 'Unknown GitLab iteration.');
      }

      const gitlabState = state === 'closed' ? 'closed' : 'opened';
      const notFound = { notFound: 'GitLab could not find that project or group, or this connection cannot see it.' };

      const baseQuery: Record<string, unknown> = {
        state: gitlabState,
        orderBy: 'updated_at',
        sort: 'desc',
        perPage: 50,
        maxPages: 1,
        ...(scope.kind === 'group' ? { groupId: scope.id } : { projectId: scope.id }),
        ...(sprint ? { milestone: sprint === 'backlog' ? 'None' : sprint } : {}),
        ...(iteration ? { iterationId: iteration === 'backlog' ? 'None' : Number(iteration) } : {}),
        ...(label ? { labels: label } : {}),
      };

      return run(async () => {
        const listed = (await issuesApi.all({
          ...baseQuery,
          ...(text ? { search: text, in: 'title' } : {}),
        } as Parameters<typeof issuesApi.all>[0])) as IssueSchema[];
        const found = listed.map(asIssue);

        // If the search looks like an issue number or key (`214`, `#214`, `web#214`),
        // also look up that IID directly in the project and put it first.
        const iidMatch = text ? /^(?:[^#\s]+#)?#?(\d+)$/.exec(text.trim()) : null;
        if (iidMatch && scope.kind === 'project') {
          const iid = Number(iidMatch[1]);
          const exact = (await issuesApi.all({
            ...baseQuery,
            iids: [iid],
          } as Parameters<typeof issuesApi.all>[0])) as IssueSchema[];
          for (const issue of exact) {
            const mapped = asIssue(issue);
            if (!found.some((each) => each.id === mapped.id)) found.unshift(mapped);
          }
        }
        return found.slice(0, 50);
      }, notFound);
    },

    listStatuses: async () => [],

    async listMilestones(projectId) {
      const scope = parseScope(projectId);
      return run(async () => {
        const milestones =
          scope.kind === 'group'
            ? await groupMilestonesApi.all(scope.id, {
                state: 'active',
                includeAncestors: true,
                perPage: 100,
                maxPages: 1,
              })
            : await projectMilestones(scope.id, 'active');
        const last = '9999-12-31';
        milestones.sort((a, b) => (a.due_date ?? last).localeCompare(b.due_date ?? last) || a.title.localeCompare(b.title));
        // Deduplicate by title (GitLab's issues endpoint filters by milestone title).
        const seen = new Set<string>();
        return milestones
          .filter((milestone) => {
            if (seen.has(milestone.title)) return false;
            seen.add(milestone.title);
            return true;
          })
          .map((milestone) => ({ id: milestone.title, name: milestone.title }));
      });
    },

    async listIterations(projectId) {
      const scope = parseScope(projectId);
      return run(async () => {
        let iterations: IterationSchema[];
        try {
          iterations =
            scope.kind === 'group'
              ? await groupIterationsApi.all(scope.id, {
                  state: 'opened',
                  includeAncestors: true,
                  perPage: 100,
                  maxPages: 1,
                })
              : await safeProjectIterations(scope.id, 'opened');
        } catch (error) {
          if (isFeatureUnavailable(error)) return [];
          throw error;
        }
        const last = '9999-12-31';
        iterations.sort((a, b) => (a.start_date ?? last).localeCompare(b.start_date ?? last));
        return iterations.map((iteration) => ({ id: String(iteration.id), name: iterationNameOf(iteration) }));
      });
    },

    async getIssues(ids) {
      const parsed = ids.map(parseIssueId);
      if (parsed.length === 0) return [];
      // Group by project so a batch of 50 issues in one project takes one API call.
      const byProject = new Map<number, number[]>();
      for (const { projectId, iid } of parsed) {
        const list = byProject.get(projectId) ?? [];
        list.push(iid);
        byProject.set(projectId, list);
      }

      const found = new Map<string, TrackedIssue>();
      await run(async () => {
        for (const [projectId, iids] of byProject) {
          let rows: IssueSchema[];
          try {
            rows = await issuesApi.all({
              projectId,
              iids,
              state: 'all',
              perPage: 100,
              maxPages: 1,
            });
          } catch (error) {
            // A project that was deleted or is no longer visible leaves its issues out.
            const status = statusOf(error);
            if (status === 404 || status === 403) continue;
            throw error;
          }
          for (const issue of rows) {
            found.set(issueIdOf(issue), {
              id: issueIdOf(issue),
              key: keyOf(issue),
              title: issue.title,
              url: issue.web_url,
              description: issue.description?.trim() || null,
              issueType: issueTypeOf(issue),
              status: issue.state === 'closed' ? 'Closed' : 'Open',
              labels: labelNamesOf(issue.labels).filter((name) => !isEstimateLabel(name)),
              assignee: issue.assignees?.[0] ? (issue.assignees[0].name || issue.assignees[0].username) : null,
              projectId: String(issue.project_id),
              updatedAt: issue.updated_at ?? null,
            });
          }
        }
      });
      return ids.flatMap((id) => {
        const item = found.get(id);
        return item ? [item] : [];
      });
    },

    async updateIssue(issue, changes) {
      const { projectId, iid } = parseIssueId(issue.id);
      await run(async () => {
        const payload: Parameters<typeof issuesApi.edit>[2] = {};
        if (changes.title !== undefined) payload.title = changes.title;
        if (changes.description !== undefined) payload.description = changes.description ?? '';
        const { add = [], remove = [] } = changes.labels ?? {};
        if (add.length > 0) {
          const valid = await knownProjectLabels(projectId, add);
          payload.addLabels = valid.join(',');
        }
        if (remove.length > 0) {
          payload.removeLabels = remove.join(',');
        }
        if (Object.keys(payload).length === 0) return;
        await issuesApi.edit(projectId, iid, payload);
      }, editWording(issue.key));
    },

    async upsertComment(issue, commentId, markdown) {
      const { projectId, iid } = parseIssueId(issue.id);
      return run(async () => {
        if (commentId && isNumericId(commentId)) {
          try {
            const edited = await issueNotesApi.edit(projectId, iid, Number(commentId), { body: markdown });
            return String(edited.id);
          } catch (error) {
            // Note was deleted in GitLab since: create a new one instead.
            if (statusOf(error) !== 404) throw error;
          }
        }
        const created = await issueNotesApi.create(projectId, iid, markdown);
        return String(created.id);
      }, editWording(issue.key, 'comment on issues'));
    },

    async listLabels(projectId) {
      const labels = await run(() => scopeLabels(projectId));
      return {
        labels: labels.filter((name) => !isEstimateLabel(name)).sort((a, b) => a.localeCompare(b)),
        freeText: false,
      };
    },

    async setEstimate(issue, estimate) {
      const { projectId, iid } = parseIssueId(issue.id);
      const wording = editWording(issue.key);
      const numeric = cardNumber(estimate);
      const canUseWeight = numeric !== null && Number.isInteger(numeric) && numeric >= 0;

      await run(async () => {
        if (canUseWeight) {
          try {
            const updated = await issuesApi.edit(projectId, iid, { weight: numeric });
            if (updated.weight === numeric) return;
            // GitLab Free silently ignores the weight field (returning null/undefined):
            // fall through to the `estimate: N` label fallback.
          } catch (error) {
            // If GitLab rejected weight specifically (400/422) or denied the paid feature (403),
            // fall through to the label fallback; a genuinely read-only token will fail there
            // with a clear permission error.
            const status = statusOf(error);
            if (status !== 400 && status !== 403 && status !== 422) throw error;
          }
        }
        await writeEstimateLabel(projectId, iid, estimate, wording);
      }, wording);
    },

    async createIssue({ projectId, title, retrospective, description, labels = [], assigneeEmail }) {
      if (!isNumericId(projectId)) {
        throw new TrackerError('invalid', 'Choose a GitLab project to create the issue in.');
      }
      const numericProjectId = Number(projectId);
      return run(async () => {
        const chosen = await knownProjectLabels(numericProjectId, labels);
        let assigneeId: number | null = null;
        if (assigneeEmail) {
          try {
            assigneeId = await userIdForEmail(assigneeEmail);
          } catch {
            assigneeId = null;
          }
        }
        const retroName = retrospective?.name.replace(/[[\]]/g, '');
        const body = retrospective ? `From the retrospective [${retroName}](${retrospective.url}).` : (description ?? undefined);
        const created = await issuesApi.create(numericProjectId, title, {
          ...(body && { description: body }),
          ...(chosen.length > 0 && { labels: chosen.join(',') }),
          ...(assigneeId !== null && { assigneeIds: [assigneeId] }),
        });
        return asIssue(created);
      }, {
        notFound: 'GitLab could not find that project, or this connection cannot see it.',
        forbidden: `GitLab does not let this connection create issues in that project. Give ${grantee} read and write access.`,
        refused: 'GitLab would not create the issue',
      });
    },

    listIssueTypes: async () => [],

    async listInProgressFor(email, scope) {
      const parsedScope = scope ? parseScope(scope) : null;
      return run(async () => {
        const userId = await userIdForEmail(email);
        if (userId === null) return [];
        const issues = (await issuesApi.all({
          state: 'opened',
          assigneeId: userId,
          orderBy: 'updated_at',
          sort: 'desc',
          perPage: 50,
          maxPages: 1,
          ...(parsedScope
            ? parsedScope.kind === 'group'
              ? { groupId: parsedScope.id }
              : { projectId: parsedScope.id }
            : { scope: 'all' }),
        } as Parameters<typeof issuesApi.all>[0])) as IssueSchema[];
        return issues.filter(isIssueInProgress).slice(0, 50).map(asIssue);
      });
    },

    listSprints: ({ projectId, includeClosed }): Promise<SprintListing> => {
      if (!isNumericId(projectId)) {
        return Promise.reject(new TrackerError('invalid', 'Unknown GitLab project.'));
      }
      const numericProjectId = Number(projectId);
      return run(async () => {
        // Prefer Iterations when available (GitLab Premium/Ultimate); fall back to Milestones on Free
        // or when no iterations exist for the project's group.
        const iterations = await safeProjectIterations(numericProjectId, includeClosed ? 'all' : 'opened');
        if (iterations.length > 0) {
          const mapped: TrackerSprint[] = iterations.map((iteration) => ({
            id: `iteration:${numericProjectId}:${iteration.id}`,
            name: iterationNameOf(iteration),
            state: iterationStateOf(iteration.state),
            startDate: iteration.start_date || null,
            endDate: iteration.due_date || null,
          }));
          const active = mapped.filter((each) => each.state === 'active');
          const closed = mapped
            .filter((each) => each.state === 'closed')
            .sort((a, b) => (b.endDate ?? '').localeCompare(a.endDate ?? ''))
            .slice(0, 10);
          const future = mapped
            .filter((each) => each.state === 'future')
            .sort((a, b) => (a.startDate ?? '9999-12-31').localeCompare(b.startDate ?? '9999-12-31'));
          return {
            kind: 'sprints',
            provider: 'gitlab',
            boardId: null,
            sprints: [...active, ...closed, ...future],
          };
        }

        const open = await projectMilestones(numericProjectId, 'active');
        const last = '9999-12-31';
        open.sort((a, b) => (a.due_date ?? last).localeCompare(b.due_date ?? last) || a.title.localeCompare(b.title));
        const today = isoDateOf(new Date());
        const anyDatedActive = open.some((m) => m.start_date && m.start_date <= today && (!m.due_date || m.due_date >= today));
        const openSprints: TrackerSprint[] = open.map((milestone, index) => {
          let state: 'active' | 'future';
          if (milestone.start_date && milestone.start_date > today) state = 'future';
          else if (anyDatedActive) state = milestone.start_date && milestone.start_date <= today ? 'active' : 'future';
          else state = index === 0 ? 'active' : 'future';
          return {
            id: `milestone:${numericProjectId}:${milestone.id}`,
            name: milestone.title,
            state,
            startDate: milestone.start_date || null,
            endDate: milestone.due_date || null,
          };
        });
        const closedRaw = includeClosed ? await projectMilestones(numericProjectId, 'closed') : [];
        closedRaw.sort((a, b) => (b.due_date ?? b.updated_at).localeCompare(a.due_date ?? a.updated_at));
        const closedSprints: TrackerSprint[] = closedRaw.slice(0, 10).map((milestone) => ({
          id: `milestone:${numericProjectId}:${milestone.id}`,
          name: milestone.title,
          state: 'closed',
          startDate: milestone.start_date || null,
          endDate: milestone.due_date || null,
        }));
        const active = openSprints.filter((each) => each.state === 'active');
        const future = openSprints.filter((each) => each.state === 'future');
        return {
          kind: 'sprints',
          provider: 'gitlab',
          boardId: null,
          sprints: [...active, ...closedSprints, ...future],
        };
      });
    },

    listSprintIssues: (sprintId): Promise<SprintIssue[]> =>
      run(async () => {
        const { issues } = await sprintIssuesRaw(sprintId);
        return issues.map((issue) => ({
          ...asIssue(issue),
          status: issue.state === 'closed' ? 'Closed' : 'Open',
          completed: issue.state === 'closed',
        }));
      }, sprintWording),

    sprintPoints: (sprintId) =>
      run(async () => {
        const { issues } = await sprintIssuesRaw(sprintId);
        const scored = issues.map((issue) => pointsOf(issue));
        return {
          points: scored.reduce<number>((sum, value) => sum + (value ?? 0), 0),
          issues: issues.length,
          unestimated: scored.filter((value) => value === null).length,
        };
      }, sprintWording),

    closedSprintVelocity: ({ projectId }, count): Promise<ClosedSprint[]> => {
      if (!isNumericId(projectId)) {
        return Promise.reject(new TrackerError('invalid', 'Unknown GitLab project.'));
      }
      const numericProjectId = Number(projectId);
      return run(async () => {
        const closedIterations = await safeProjectIterations(numericProjectId, 'closed');
        if (closedIterations.length > 0) {
          closedIterations.sort((a, b) => (b.due_date ?? b.updated_at).localeCompare(a.due_date ?? a.updated_at));
          const velocity: ClosedSprint[] = [];
          for (const iteration of closedIterations.slice(0, count)) {
            const issues = await issuesApi.all({
              projectId: numericProjectId,
              iterationId: iteration.id,
              state: 'closed',
              perPage: 100,
              maxPages: MAX_SPRINT_PAGES,
            });
            velocity.push({
              id: `iteration:${numericProjectId}:${iteration.id}`,
              name: iterationNameOf(iteration),
              points: issues.reduce((sum, issue) => sum + (pointsOf(issue) ?? 0), 0),
            });
          }
          return velocity;
        }

        const closedMilestones = await projectMilestones(numericProjectId, 'closed');
        closedMilestones.sort((a, b) => (b.due_date ?? b.updated_at).localeCompare(a.due_date ?? a.updated_at));
        const velocity: ClosedSprint[] = [];
        for (const milestone of closedMilestones.slice(0, count)) {
          const issues = await issuesApi.all({
            projectId: numericProjectId,
            milestone: milestone.title,
            state: 'closed',
            perPage: 100,
            maxPages: MAX_SPRINT_PAGES,
          });
          velocity.push({
            id: `milestone:${numericProjectId}:${milestone.id}`,
            name: milestone.title,
            points: issues.reduce((sum, issue) => sum + (pointsOf(issue) ?? 0), 0),
          });
        }
        return velocity;
      }, sprintWording);
    },

    async addToSprint(sprintId, issueIds) {
      const sprint = parseSprintId(sprintId);
      const parsedIssues = issueIds.map(parseIssueId);
      await run(async () => {
        const { issues: existing } = await sprintIssuesRaw(sprintId);
        const already = new Set(existing.map(issueIdOf));
        for (const { projectId, iid } of parsedIssues) {
          const id = `${projectId}:${iid}`;
          if (already.has(id)) continue;
          if (projectId !== sprint.projectId) {
            throw new TrackerError('invalid', `Issue #${iid} belongs to a different GitLab project and cannot be added to this sprint.`);
          }
          if (sprint.kind === 'milestone') {
            await issuesApi.edit(projectId, iid, { milestoneId: sprint.id });
          } else {
            // GitLab's REST API assigns iterations via the `/iteration` quick action on a note.
            await issueNotesApi.create(projectId, iid, `/iteration *iteration:${sprint.id}`);
          }
        }
      }, {
        notFound: 'An issue or sprint no longer exists in GitLab, or this connection cannot see it.',
        forbidden: `GitLab does not let this connection change issues. Give ${grantee} read and write access.`,
        refused: 'GitLab would not put the issues in the sprint',
      });
    },
  };
}
