import { createPrivateKey } from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import {
  INSTANCE_SETTINGS,
  type InstanceSettingKey,
  type InstanceSettingsView,
  type InstanceSettingState,
  type SignInProvider,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent } from './audit-log.ts';
import type { Auth } from './auth.ts';
import { config } from './config.ts';
import { decrypt, encrypt } from './crypto.ts';
import { db } from './db/client.ts';
import { instanceSettings, members } from './db/schema.ts';
import { describeEmailFailure, sendTestEmail } from './email.ts';
import { fail } from './http.ts';
import { broadcast, onBroadcast } from './realtime/index.ts';
import {
  DEFAULT_OIDC_DISPLAY_NAME,
  normalizeDiscoveryUrl,
  OIDC_PROVIDER_ID,
  oidcRedirectUri,
  parseAllowedDomains,
  parseOidcScopes,
  validateOidcIssuerUrl,
  type OidcProviderConfig,
} from './sign-in/oidc.ts';
import { DEFAULT_GITLAB_URL, normaliseGitLabUrl } from './trackers/gitlab-url.ts';
import { trackerRedirectUri } from './trackers/oauth.ts';

// What an instance administrator can set in the app, on top of the server's
// environment (see config.ts). The environment wins: a setting it has is shown
// but cannot be changed here. Everything else comes from the database, read
// into memory once, so reading a setting is as quick as reading `config`.

const KEYS = Object.keys(INSTANCE_SETTINGS) as [InstanceSettingKey, ...InstanceSettingKey[]];
const isKey = (key: string): key is InstanceSettingKey => key in INSTANCE_SETTINGS;

/** What each setting is called to the person changing it. */
const LABELS: Record<InstanceSettingKey, string> = {
  EMAIL_FROM: 'The sender address',
  RESEND_API_KEY: 'The Resend API key',
  SMTP_URL: 'The SMTP server address',
  MICROSOFT_CLIENT_ID: 'The Microsoft client ID',
  MICROSOFT_CLIENT_SECRET: 'The Microsoft client secret',
  GOOGLE_CLIENT_ID: 'The Google client ID',
  GOOGLE_CLIENT_SECRET: 'The Google client secret',
  OIDC_ISSUER_URL: 'The OIDC issuer URL',
  OIDC_CLIENT_ID: 'The OIDC client ID',
  OIDC_CLIENT_SECRET: 'The OIDC client secret',
  OIDC_DISPLAY_NAME: 'The OIDC display name',
  OIDC_SCOPES: 'The OIDC scopes',
  OIDC_ALLOWED_DOMAINS: 'The OIDC allowed domains',
  DISABLE_PASSWORD_SIGN_IN: 'Disabling email and password sign-in',
  LINEAR_CLIENT_ID: 'The Linear client ID',
  LINEAR_CLIENT_SECRET: 'The Linear client secret',
  JIRA_CLIENT_ID: 'The Jira client ID',
  JIRA_CLIENT_SECRET: 'The Jira client secret',
  GITHUB_APP_ID: 'The GitHub App ID',
  GITHUB_APP_SLUG: "The GitHub App's name in its address",
  GITHUB_APP_PRIVATE_KEY: "The GitHub App's private key",
  GITHUB_CLIENT_ID: 'The GitHub client ID',
  GITHUB_CLIENT_SECRET: 'The GitHub client secret',
  GITLAB_BASE_URL: 'The GitLab base URL',
  GITLAB_CLIENT_ID: 'The GitLab client ID',
  GITLAB_CLIENT_SECRET: 'The GitLab client secret',
  NOTION_CLIENT_ID: 'The Notion client ID',
  NOTION_CLIENT_SECRET: 'The Notion client secret',
  SLACK_SIGNING_SECRET: 'The Slack signing secret',
  SLACK_BOT_TOKEN: 'The Slack bot token',
  TEAMS_BOT_APP_ID: 'The Microsoft Teams bot app ID',
  TEAMS_BOT_APP_PASSWORD: 'The Microsoft Teams bot app password',
  TEAMS_BOT_TENANT_ID: 'The Microsoft Teams bot tenant ID',
};

/** What a GitHub App needs, all together. */
const GITHUB_APP_KEYS = [
  'GITHUB_APP_ID',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
] as const satisfies InstanceSettingKey[];

/**
 * A private key as GitHub hands it out (a .pem file), however it arrived: with
 * its line breaks, with them written as \n (as an environment variable often
 * has them), or with none at all, as a one-line field leaves it.
 */
export function pemOf(value: string) {
  const text = value.trim().replace(/\\n/g, '\n');
  const parts = /^(-----BEGIN [A-Z ]+-----)\s*([A-Za-z0-9+/=\s]+?)\s*(-----END [A-Z ]+-----)$/.exec(text);
  if (!parts) return text;
  const body = parts[2]!.replace(/\s+/g, '').match(/.{1,64}/g)!.join('\n');
  return `${parts[1]}\n${body}\n${parts[3]}\n`;
}

/** Whether this is a private key Node can read. */
const readableKey = (value: string) => {
  try {
    createPrivateKey(pemOf(value));
    return true;
  } catch {
    return false;
  }
};

/** The values saved in the app, decrypted. */
let saved = new Map<InstanceSettingKey, string>();

/** Goes up whenever the settings change, so what was built from them can tell it is out of date. */
let version = 0;

/** Reads the saved settings from the database. Call it once the migrations have run, and after any change. */
export async function loadInstanceSettings() {
  const loaded = new Map<InstanceSettingKey, string>();
  for (const row of await db.select().from(instanceSettings)) {
    if (!isKey(row.key)) continue;
    try {
      loaded.set(row.key, row.secret ? decrypt(row.value) : row.value);
    } catch {
      // Changing AUTH_SECRET makes stored secrets unreadable (see crypto.ts).
      console.error(`The saved setting ${row.key} could not be read, so it is ignored. Enter it again.`);
    }
  }
  saved = loaded;
  version++;
}

/**
 * Called once a setting has been saved. This is the one place that has to
 * reach every running instance: it reloads here and announces the change, and
 * the other instances reload when they hear it (see realtime/).
 */
export const settingsChanged = async () => {
  await loadInstanceSettings();
  broadcast('instance-settings');
};
onBroadcast('instance-settings', () => void loadInstanceSettings());

/** The value in use for a setting: the environment's, otherwise the one saved in the app. */
export const instanceSetting = (key: InstanceSettingKey): string | undefined =>
  config[key] ?? saved.get(key);

const sourceOf = (key: InstanceSettingKey): InstanceSettingState['source'] =>
  config[key] ? 'environment' : saved.has(key) ? 'app' : null;

/** The app registered with a provider, or undefined if the instance has none. */
const appFor = (clientIdKey: InstanceSettingKey, clientSecretKey: InstanceSettingKey) => {
  const clientId = instanceSetting(clientIdKey);
  const clientSecret = instanceSetting(clientSecretKey);
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
};

/** The apps registered with each sign-in provider. A new object whenever it is asked for. */
export const signInProviderApps = (): Partial<
  Record<SignInProvider, { clientId: string; clientSecret: string }>
> => ({
  microsoft: appFor('MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'),
  google: appFor('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'),
});

/** The generic OpenID Connect (OIDC) provider configured for this instance, or undefined if none is set. */
export function oidcProviderConfig(): OidcProviderConfig | undefined {
  const issuerUrl = instanceSetting('OIDC_ISSUER_URL');
  const clientId = instanceSetting('OIDC_CLIENT_ID');
  const clientSecret = instanceSetting('OIDC_CLIENT_SECRET');
  if (!issuerUrl || !clientId || !clientSecret) return undefined;
  if (validateOidcIssuerUrl(issuerUrl)) return undefined;
  const { domains, invalid } = parseAllowedDomains(instanceSetting('OIDC_ALLOWED_DOMAINS'));
  if (invalid.length > 0) return undefined;
  return {
    id: OIDC_PROVIDER_ID,
    protocol: 'oidc',
    name: instanceSetting('OIDC_DISPLAY_NAME') || DEFAULT_OIDC_DISPLAY_NAME,
    issuerUrl,
    discoveryUrl: normalizeDiscoveryUrl(issuerUrl),
    clientId,
    clientSecret,
    scopes: parseOidcScopes(instanceSetting('OIDC_SCOPES')),
    allowedDomains: domains,
  };
}

/** Whether email and password sign-in is configured to be disabled on this instance. */
export const passwordSignInDisabled = (): boolean => instanceSetting('DISABLE_PASSWORD_SIGN_IN') === 'true';

/** The GitHub App the instance has, or undefined until every part of it is set. */
export function githubAppSettings() {
  const [appId, slug, privateKey, clientId, clientSecret] = GITHUB_APP_KEYS.map(instanceSetting);
  if (!appId || !slug || !privateKey || !clientId || !clientSecret) return undefined;
  return { appId, slug, privateKey: pemOf(privateKey), clientId, clientSecret };
}

/** The base URL of the GitLab instance the OAuth app is registered on (defaults to https://gitlab.com). */
export const gitlabOAuthBaseUrl = (): string =>
  normaliseGitLabUrl(instanceSetting('GITLAB_BASE_URL')) ?? DEFAULT_GITLAB_URL;

/** The Notion OAuth app configured for this instance, or undefined if none is set. */
export const notionOAuthApp = (): { clientId: string; clientSecret: string } | undefined =>
  appFor('NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET');

/** Where Notion sends people back after agreeing to connect a workspace. */
export const notionRedirectUri = (): string =>
  `${config.PUBLIC_URL}/api/publishers/notion/oauth/callback`;

/** Instance-level Slack bot credentials, or undefined when Slack signing secret is not set. */
export function slackBotSettings(): { signingSecret: string; botToken: string | undefined } | undefined {
  const signingSecret = instanceSetting('SLACK_SIGNING_SECRET');
  if (!signingSecret) return undefined;
  return { signingSecret, botToken: instanceSetting('SLACK_BOT_TOKEN') };
}

/** Instance-level Microsoft Teams bot credentials, or undefined until both app ID and password are set. */
export function teamsBotSettings():
  | { appId: string; appPassword: string; tenantId: string }
  | undefined {
  const appId = instanceSetting('TEAMS_BOT_APP_ID');
  const appPassword = instanceSetting('TEAMS_BOT_APP_PASSWORD');
  if (!appId || !appPassword) return undefined;
  return { appId, appPassword, tenantId: instanceSetting('TEAMS_BOT_TENANT_ID') || 'botframework.com' };
}

/**
 * The OAuth app registered with an issue tracker, or undefined if the
 * instance has none. GitHub's is its GitHub App; Azure DevOps signs in with
 * Microsoft Entra ID, through the app people sign in to OpenSCRUM with.
 */
export const trackerApp = (provider: TrackerProvider): { clientId: string; clientSecret: string } | undefined =>
  provider === 'github'
    ? githubAppSettings()
    : provider === 'azure'
      ? appFor('MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET')
      : provider === 'gitlab'
        ? appFor('GITLAB_CLIENT_ID', 'GITLAB_CLIENT_SECRET')
        : provider === 'linear'
          ? appFor('LINEAR_CLIENT_ID', 'LINEAR_CLIENT_SECRET')
          : appFor('JIRA_CLIENT_ID', 'JIRA_CLIENT_SECRET');

/**
 * Something built from the settings that cannot change once built, such as
 * the sign-in providers Better Auth is given when it starts. This looks like
 * the thing itself, but builds it again the next time it is used after the
 * settings have changed, so a change applies without a restart.
 */
export function followSettings<T extends object>(build: () => T): T {
  let current: T | undefined;
  let builtFor = -1;
  const latest = () => {
    if (!current || builtFor !== version) {
      builtFor = version;
      current = build();
    }
    return current;
  };
  return new Proxy({} as T, {
    get(_, property) {
      const target = latest();
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    has: (_, property) => property in latest(),
  });
}

/** What is wrong with a combination of settings, in plain words. Empty if all is well. */
function problemsWith(value: (key: InstanceSettingKey) => string | undefined): string[] {
  const problems: string[] = [];
  const providers = [value('RESEND_API_KEY'), value('SMTP_URL')].filter(Boolean).length;
  if (providers > 1) problems.push('Send email with Resend or with an SMTP server, not both.');
  if (providers > 0 && !value('EMAIL_FROM')) problems.push('Enter the address to send email from.');
  if (providers === 0 && value('EMAIL_FROM')) {
    problems.push('Choose how to send email: enter a Resend API key or an SMTP server address.');
  }
  const smtpUrl = value('SMTP_URL');
  if (smtpUrl && !z.url().safeParse(smtpUrl).success) {
    problems.push('The SMTP server address must look like smtps://user:password@smtp.example.com:465.');
  }
  const apps = [
    ['MICROSOFT', 'Microsoft'],
    ['GOOGLE', 'Google'],
    ['LINEAR', 'Linear'],
    ['JIRA', 'Jira'],
    ['GITLAB', 'GitLab'],
    ['NOTION', 'Notion'],
  ] as const;
  for (const [prefix, name] of apps) {
    if (Boolean(value(`${prefix}_CLIENT_ID`)) !== Boolean(value(`${prefix}_CLIENT_SECRET`))) {
      problems.push(`Enter both the client ID and the client secret for ${name}, or leave both empty.`);
    }
  }
  const gitlabBaseUrl = value('GITLAB_BASE_URL');
  if (gitlabBaseUrl && !normaliseGitLabUrl(gitlabBaseUrl)) {
    problems.push('The GitLab base URL must be an https address such as https://gitlab.example.com.');
  }
  if (value('SLACK_BOT_TOKEN') && !value('SLACK_SIGNING_SECRET')) {
    problems.push('Enter the Slack signing secret alongside the Slack bot token.');
  }
  if (Boolean(value('TEAMS_BOT_APP_ID')) !== Boolean(value('TEAMS_BOT_APP_PASSWORD'))) {
    problems.push('Enter both the app ID and the app password for the Microsoft Teams bot, or leave both empty.');
  }
  if (value('TEAMS_BOT_TENANT_ID') && (!value('TEAMS_BOT_APP_ID') || !value('TEAMS_BOT_APP_PASSWORD'))) {
    problems.push('Enter the Microsoft Teams bot app ID and app password before setting a tenant ID.');
  }
  const github = GITHUB_APP_KEYS.filter((key) => value(key)).length;
  if (github > 0 && github < GITHUB_APP_KEYS.length) {
    problems.push(
      "Enter all of the GitHub App's details: its ID, its name in its address, its private key, and its client ID and secret. Or leave them all empty.",
    );
  }
  const appId = value('GITHUB_APP_ID');
  if (appId && !/^\d+$/.test(appId)) problems.push('The GitHub App ID is a number, such as 123456.');
  const slug = value('GITHUB_APP_SLUG');
  if (slug && !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    problems.push("The GitHub App's name in its address is the part after github.com/apps/, such as openscrum.");
  }
  const privateKey = value('GITHUB_APP_PRIVATE_KEY');
  if (privateKey && !readableKey(privateKey)) {
    problems.push("The GitHub App's private key must be the whole of the .pem file GitHub gave you.");
  }
  const oidcCore = [value('OIDC_ISSUER_URL'), value('OIDC_CLIENT_ID'), value('OIDC_CLIENT_SECRET')].filter(Boolean).length;
  const oidcExtras = [value('OIDC_DISPLAY_NAME'), value('OIDC_SCOPES'), value('OIDC_ALLOWED_DOMAINS')].some(Boolean);
  if ((oidcCore > 0 && oidcCore < 3) || (oidcCore === 0 && oidcExtras)) {
    problems.push(
      'Enter the OIDC issuer URL, client ID and client secret together, or leave all OpenID Connect settings empty.',
    );
  }
  const oidcIssuer = value('OIDC_ISSUER_URL');
  if (oidcIssuer) {
    const issuerProblem = validateOidcIssuerUrl(oidcIssuer);
    if (issuerProblem) problems.push(issuerProblem);
  }
  const oidcDomains = value('OIDC_ALLOWED_DOMAINS');
  if (oidcDomains) {
    const { invalid } = parseAllowedDomains(oidcDomains);
    if (invalid.length > 0) {
      problems.push(`Allowed domains must be domain names separated by commas, not: ${invalid.join(', ')}.`);
    }
  }
  const disablePassword = value('DISABLE_PASSWORD_SIGN_IN');
  if (disablePassword && disablePassword !== 'true' && disablePassword !== 'false') {
    problems.push('Disable email and password sign-in must be true or false.');
  }
  if (disablePassword === 'true') {
    const hasMicrosoft = Boolean(value('MICROSOFT_CLIENT_ID') && value('MICROSOFT_CLIENT_SECRET'));
    const hasGoogle = Boolean(value('GOOGLE_CLIENT_ID') && value('GOOGLE_CLIENT_SECRET'));
    const hasOidc = oidcCore === 3;
    if (!hasMicrosoft && !hasGoogle && !hasOidc) {
      problems.push(
        'Set up at least one sign-in provider (Microsoft, Google or OpenID Connect) before disabling email and password sign-in.',
      );
    }
  }
  return problems;
}

/**
 * Saves changes to the settings: a value sets one, null clears it, and a
 * setting that is not mentioned stays as it is. Nothing is saved if a setting
 * comes from the environment or the settings would not work together.
 */
export async function saveInstanceSettings(
  changes: Partial<Record<InstanceSettingKey, string | null>>,
  userId: string,
) {
  const next = new Map(saved);
  const changed = Object.keys(changes) as InstanceSettingKey[];
  for (const key of changed) {
    if (config[key]) {
      fail(400, `${LABELS[key]} is set by the server's environment, so it cannot be changed here.`);
    }
    const trimmed = changes[key]?.trim();
    if (trimmed) next.set(key, trimmed);
    else next.delete(key);
  }
  const problems = problemsWith((key) => config[key] ?? next.get(key));
  if (problems.length > 0) fail(400, problems.join(' '));

  await db.transaction(async (tx) => {
    const removed = changed.filter((key) => !next.has(key));
    if (removed.length > 0) await tx.delete(instanceSettings).where(inArray(instanceSettings.key, removed));
    for (const key of changed) {
      const value = next.get(key);
      if (value === undefined) continue;
      const secret = INSTANCE_SETTINGS[key].secret;
      const row = {
        key,
        value: secret ? encrypt(value) : value,
        secret,
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await tx.insert(instanceSettings).values(row).onConflictDoUpdate({
        target: instanceSettings.key,
        set: row,
      });
    }
  });
  await settingsChanged();
}

/** The settings as an instance administrator sees them. Secrets are never included, only that they are set. */
export function viewInstanceSettings(): InstanceSettingsView {
  const settings = {} as Record<InstanceSettingKey, InstanceSettingState>;
  for (const key of KEYS) {
    const value = instanceSetting(key);
    const state: InstanceSettingState = { source: sourceOf(key) };
    if (value && INSTANCE_SETTINGS[key].secret) {
      // Only said for a secret long enough that four characters give nothing away.
      if (value.length >= 12) state.last4 = value.slice(-4);
    } else if (value) {
      state.value = value;
    }
    settings[key] = state;
  }
  const signInUrls = (provider: SignInProvider) => [
    `${config.PUBLIC_URL}/api/auth/callback/${provider}`,
    `${config.PUBLIC_URL}/api/sign-in-connections/${provider}/callback`,
  ];
  const base = config.PUBLIC_URL.replace(/\/+$/, '');
  return {
    settings,
    publicUrl: config.PUBLIC_URL,
    redirectUrls: {
      microsoft: signInUrls('microsoft'),
      google: signInUrls('google'),
      oidc: [oidcRedirectUri(config.PUBLIC_URL)],
      linear: [trackerRedirectUri('linear')],
      jira: [trackerRedirectUri('jira')],
      github: [trackerRedirectUri('github')],
      azure: [trackerRedirectUri('azure')],
      gitlab: [trackerRedirectUri('gitlab')],
      notion: [notionRedirectUri()],
    },
    botEndpoints: {
      slackCommands: `${base}/api/chat-bots/slack/commands`,
      slackInteractions: `${base}/api/chat-bots/slack/interactions`,
      teamsMessages: `${base}/api/chat-bots/teams/messages`,
    },
  };
}

/** Whether this address is listed in INSTANCE_ADMIN_EMAILS. */
export const isListedAdmin = (email: string) =>
  (config.INSTANCE_ADMIN_EMAILS ?? '')
    .split(',')
    .map((address) => address.trim().toLowerCase())
    .includes(email.toLowerCase());

/**
 * Whether this person may change the instance's settings. With a single
 * organisation that is its owners. A hosted service has many organisations
 * whose owners have no say over the instance, so there it is only the
 * operator's own accounts. Either way, anyone listed in INSTANCE_ADMIN_EMAILS.
 */
export async function isInstanceAdmin(
  user: { id: string; email: string; emailVerified: boolean },
  auth: Auth,
) {
  const listed = isListedAdmin(user.email);
  // Where addresses are verified, an unverified one proves nothing: someone
  // else could have signed up with the operator's address first.
  if (listed && (user.emailVerified || !auth.sendsEmail)) return true;
  if (auth.multiTenant) return false;
  const [owner] = await db
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.userId, user.id), eq(members.role, 'owner')))
    .limit(1);
  return Boolean(owner);
}

const changesSchema = z.object({
  values: z.partialRecord(z.enum(KEYS), z.string().nullable()),
});

/** What instance administrators use to see and change the instance's settings. */
export const instanceSettingsRoutes: FastifyPluginAsync<{ auth: Auth }> = async (app, { auth }) => {
  async function requireUser(request: FastifyRequest) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    return session?.user ?? fail(401, 'Not signed in');
  }

  async function requireAdmin(request: FastifyRequest) {
    const user = await requireUser(request);
    if (!(await isInstanceAdmin(user, auth))) fail(403, 'Only instance administrators can do this.');
    return user;
  }

  // Whether to offer the person the instance settings page.
  app.get('/api/instance/admin', async (request) => ({
    admin: await isInstanceAdmin(await requireUser(request), auth),
  }));

  app.get('/api/instance/settings', async (request) => {
    await requireAdmin(request);
    return viewInstanceSettings();
  });

  app.put('/api/instance/settings', async (request) => {
    const user = await requireAdmin(request);
    const body = changesSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Those are not settings that can be changed here.');
    const values = body.data.values as Partial<Record<InstanceSettingKey, string | null>>;
    await saveInstanceSettings(values, user.id);
    const changedEntries = Object.entries(values) as [InstanceSettingKey, string | null | undefined][];
    const updatedKeys = changedEntries
      .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
      .map(([key]) => key);
    const removedKeys = changedEntries
      .filter(([, val]) => val === null || (typeof val === 'string' && val.trim().length === 0))
      .map(([key]) => key);
    if (updatedKeys.length > 0 || removedKeys.length > 0) {
      await recordAuditEvent({
        organizationId: null,
        actor: { id: user.id, name: user.name, email: user.email },
        action: 'instance.settings_updated',
        targetType: 'instance_settings',
        targetId: null,
        // Log only key names, never values or secrets.
        metadata: {
          updatedKeys,
          removedKeys,
        },
      });
    }
    return viewInstanceSettings();
  });

  // Sends to the administrator's own address, so a mistake reaches no one else.
  app.post('/api/instance/settings/test-email', async (request) => {
    const user = await requireAdmin(request);
    try {
      await sendTestEmail(user.email);
    } catch (error) {
      fail(502, `The test email to ${user.email} was not sent. ${describeEmailFailure(error)}`);
    }
    return { sentTo: user.email };
  });
};
