import { z } from 'zod';
import { parseAllowedDomains, validateOidcIssuerUrl } from './sign-in/oidc.ts';
import { normaliseGitLabUrl } from './trackers/gitlab-url.ts';
import { DEFAULT_TRUSTED_PROXIES, parseTrustedProxies } from './trusted-proxies.ts';

/** An optional setting, where an empty value (as Docker Compose passes on) means unset. */
const optional = <T extends z.ZodType>(type: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), type.optional());

/** An optional boolean string ('true' or 'false'), kept as a string so it matches instance settings. */
const optionalBoolString = () =>
  z.preprocess(
    (value) => {
      if (typeof value !== 'string') return value;
      const trimmed = value.trim().toLowerCase();
      return trimmed === '' ? undefined : trimmed;
    },
    z.enum(['true', 'false']).optional(),
  );

// All configuration comes from environment variables so the server stays
// stateless and can run as one instance (self-hosted) or many (hosted).
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().default(3000),
  // Directory of the built web app. When set, the server also serves the UI.
  WEB_DIST: z.string().optional(),
  // Signs session cookies. Generate with: openssl rand -base64 32
  AUTH_SECRET: z.string().min(32),
  // Optional master key for encrypting stored secrets and organisation data at
  // rest. Falls back to AUTH_SECRET when unset. Generate with: openssl rand -base64 32
  ENCRYPTION_KEY: optional(z.string().min(32)),
  // Previous master key, accepted for decryption while rotating ENCRYPTION_KEY.
  ENCRYPTION_KEY_PREVIOUS: optional(z.string().min(32)),
  // The address people open in their browser, e.g. https://scrum.example.com
  PUBLIC_URL: z.url(),
  // The proxies allowed to say, in X-Forwarded-For, which address a request
  // came from: addresses and CIDR ranges, separated by commas. From anyone
  // else the address that connected counts. By default this machine and the
  // private ranges a Docker Compose network uses. See trusted-proxies.ts.
  TRUSTED_PROXIES: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().default(DEFAULT_TRUSTED_PROXIES),
  ),
  // How server instances share who is in a meeting and what changes in it.
  // memory (default): not at all, for a single instance. postgres: through the
  // database, so more than one instance can run. See docs/self-hosting/scaling.md.
  REALTIME: z.enum(['memory', 'postgres']).default('memory'),
  // How many seconds a stopping server waits for requests still under way
  // before it cuts them. See docs/self-hosting/configuration.md.
  SHUTDOWN_TIMEOUT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().min(0).default(10),
  ),
  // false (default): a single organisation. The first person to sign up
  //   creates it and everyone else joins by invitation. For self-hosting.
  // true: anyone may sign up and create their own organisation. For running
  //   OpenSCRUM as a hosted service.
  MULTI_TENANT: z.stringbool().default(false),
  // When true on a MULTI_TENANT=true instance, public sign-up is closed and
  // new accounts require a pending invitation link (existing accounts can
  // still sign in and create organisations).
  INVITE_ONLY: z.stringbool().default(false),
  // Who may change the instance's settings in the app, as email addresses
  // separated by commas. With a single organisation its owners always may; for
  // a hosted service this is how the operator is marked.
  INSTANCE_ADMIN_EMAILS: optional(z.string()),
  // Optional links for a hosted service: its terms and privacy policy, shown
  // where people create an account and in the account menu, and an address
  // people can write to for support. Without them, nothing is shown.
  TERMS_URL: optional(z.url()),
  PRIVACY_URL: optional(z.url()),
  SUPPORT_EMAIL: optional(z.email()),
  // Optional external operator / plan-management integration (MULTI_TENANT=true
  // only). Authenticates internal per-organisation quota updates and signs
  // short-lived handoff tokens to an external plan portal.
  QUOTA_API_SECRET: optional(z.string().min(32)),
  BILLING_URL: optional(z.url()),
  BILLING_EVENTS_URL: optional(z.url()),
  // Everything from here to the end can also be set by an instance administrator
  // in the app (see instance-settings.ts), where the environment wins if both set it.
  // Email is optional. Without it there is no address verification or
  // password reset. With it, both are switched on. Set EMAIL_FROM and one of
  // RESEND_API_KEY or SMTP_URL.
  // The sender, e.g. OpenSCRUM <noreply@scrum.example.com>
  EMAIL_FROM: optional(z.string()),
  // An API key from resend.com, for sending through Resend.
  RESEND_API_KEY: optional(z.string()),
  // An SMTP server, e.g. smtps://user:password@smtp.example.com:465
  SMTP_URL: optional(z.url()),
  // Optional sign-in with Microsoft (work and school accounts, through
  // Microsoft Entra ID) and with Google. Each needs both its client ID and its
  // secret, from an app registered with that provider.
  MICROSOFT_CLIENT_ID: optional(z.string()),
  MICROSOFT_CLIENT_SECRET: optional(z.string()),
  GOOGLE_CLIENT_ID: optional(z.string()),
  GOOGLE_CLIENT_SECRET: optional(z.string()),
  // Optional generic OpenID Connect (OIDC) sign-in (Keycloak, Authentik, Okta
  // and custom providers). Needs issuer URL, client ID and client secret.
  OIDC_ISSUER_URL: optional(z.string()),
  OIDC_CLIENT_ID: optional(z.string()),
  OIDC_CLIENT_SECRET: optional(z.string()),
  OIDC_DISPLAY_NAME: optional(z.string()),
  OIDC_SCOPES: optional(z.string()),
  OIDC_ALLOWED_DOMAINS: optional(z.string()),
  // Set to 'true' to disable email/password sign-in once SSO is configured, or
  // 'false' to force password sign-in on (overriding a saved instance setting).
  DISABLE_PASSWORD_SIGN_IN: optionalBoolString(),
  // Optional "Connect with" buttons for the issue trackers, instead of pasting
  // a token. Each needs both its client ID and its secret, from an OAuth app
  // registered with that tracker. Without them people paste a token.
  LINEAR_CLIENT_ID: optional(z.string()),
  LINEAR_CLIENT_SECRET: optional(z.string()),
  JIRA_CLIENT_ID: optional(z.string()),
  JIRA_CLIENT_SECRET: optional(z.string()),
  // GitHub connects through a GitHub App: its ID, its slug (the name in its
  // github.com/apps/ address), its private key and its client ID and secret.
  GITHUB_APP_ID: optional(z.string()),
  GITHUB_APP_SLUG: optional(z.string()),
  GITHUB_APP_PRIVATE_KEY: optional(z.string()),
  GITHUB_CLIENT_ID: optional(z.string()),
  GITHUB_CLIENT_SECRET: optional(z.string()),
  // Optional GitLab OAuth application (for GitLab.com, or a self-managed
  // instance when GITLAB_BASE_URL is set).
  GITLAB_BASE_URL: optional(z.string()),
  GITLAB_CLIENT_ID: optional(z.string()),
  GITLAB_CLIENT_SECRET: optional(z.string()),
  // Optional "Connect with Notion" button for publishing meeting summaries to Notion.
  NOTION_CLIENT_ID: optional(z.string()),
  NOTION_CLIENT_SECRET: optional(z.string()),
  // Optional two-way Slack and Microsoft Teams bot apps for stand-ups,
  // slash commands and targeted async reminders.
  SLACK_SIGNING_SECRET: optional(z.string()),
  SLACK_BOT_TOKEN: optional(z.string()),
  TEAMS_BOT_APP_ID: optional(z.string()),
  TEAMS_BOT_APP_PASSWORD: optional(z.string()),
  TEAMS_BOT_TENANT_ID: optional(z.string()),
});

/** Reads the configuration from these environment variables, refusing settings that do not work together. */
export const parseConfig = (env: Record<string, string | undefined>) =>
  schema
    .superRefine((value, ctx) => {
      const invalidProxies = parseTrustedProxies(value.TRUSTED_PROXIES).invalid;
      if (invalidProxies.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: `TRUSTED_PROXIES takes addresses and CIDR ranges separated by commas, not: ${invalidProxies.join(', ')}.`,
        });
      }
      const providers = [value.RESEND_API_KEY, value.SMTP_URL].filter(Boolean).length;
      // Without email no address is verified, so anyone could sign up with an
      // address in INSTANCE_ADMIN_EMAILS before the operator does and run the
      // instance. A hosted service has open sign-up, so it must send email.
      if (value.MULTI_TENANT && providers === 0) {
        ctx.addIssue({
          code: 'custom',
          message:
            'MULTI_TENANT=true needs email, so that addresses are verified: set EMAIL_FROM and either RESEND_API_KEY or SMTP_URL.',
        });
      }
      if (providers > 1) {
        ctx.addIssue({ code: 'custom', message: 'Set RESEND_API_KEY or SMTP_URL, not both.' });
      }
      if (providers > 0 && !value.EMAIL_FROM) {
        ctx.addIssue({ code: 'custom', message: 'Set EMAIL_FROM to send email.' });
      }
      if (providers === 0 && value.EMAIL_FROM) {
        ctx.addIssue({ code: 'custom', message: 'EMAIL_FROM needs RESEND_API_KEY or SMTP_URL.' });
      }
      if (Boolean(value.TERMS_URL) !== Boolean(value.PRIVACY_URL)) {
        ctx.addIssue({ code: 'custom', message: 'Set both TERMS_URL and PRIVACY_URL, or neither.' });
      }
      const hasQuotaHooks = Boolean(value.QUOTA_API_SECRET || value.BILLING_URL || value.BILLING_EVENTS_URL);
      if (hasQuotaHooks && !value.MULTI_TENANT) {
        ctx.addIssue({
          code: 'custom',
          message: 'QUOTA_API_SECRET, BILLING_URL and BILLING_EVENTS_URL are only supported when MULTI_TENANT=true.',
        });
      }
      if ((value.BILLING_URL || value.BILLING_EVENTS_URL) && !value.QUOTA_API_SECRET) {
        ctx.addIssue({
          code: 'custom',
          message: 'Set QUOTA_API_SECRET alongside BILLING_URL or BILLING_EVENTS_URL.',
        });
      }
      for (const provider of ['MICROSOFT', 'GOOGLE', 'LINEAR', 'JIRA', 'GITLAB', 'NOTION'] as const) {
        if (Boolean(value[`${provider}_CLIENT_ID`]) !== Boolean(value[`${provider}_CLIENT_SECRET`])) {
          ctx.addIssue({
            code: 'custom',
            message: `Set both ${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET, or neither.`,
          });
        }
      }
      if (value.GITLAB_BASE_URL && !normaliseGitLabUrl(value.GITLAB_BASE_URL)) {
        ctx.addIssue({
          code: 'custom',
          message: 'GITLAB_BASE_URL must be an https address such as https://gitlab.example.com.',
        });
      }
      if (value.SLACK_BOT_TOKEN && !value.SLACK_SIGNING_SECRET) {
        ctx.addIssue({
          code: 'custom',
          message: 'Set SLACK_SIGNING_SECRET alongside SLACK_BOT_TOKEN to verify Slack bot requests.',
        });
      }
      if (Boolean(value.TEAMS_BOT_APP_ID) !== Boolean(value.TEAMS_BOT_APP_PASSWORD)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Set both TEAMS_BOT_APP_ID and TEAMS_BOT_APP_PASSWORD, or neither.',
        });
      }
      if (value.TEAMS_BOT_TENANT_ID && (!value.TEAMS_BOT_APP_ID || !value.TEAMS_BOT_APP_PASSWORD)) {
        ctx.addIssue({
          code: 'custom',
          message: 'TEAMS_BOT_TENANT_ID needs TEAMS_BOT_APP_ID and TEAMS_BOT_APP_PASSWORD.',
        });
      }
      const oidcCore = [value.OIDC_ISSUER_URL, value.OIDC_CLIENT_ID, value.OIDC_CLIENT_SECRET].filter(Boolean).length;
      const oidcExtras = [value.OIDC_DISPLAY_NAME, value.OIDC_SCOPES, value.OIDC_ALLOWED_DOMAINS].some(Boolean);
      if ((oidcCore > 0 && oidcCore < 3) || (oidcCore === 0 && oidcExtras)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Set OIDC_ISSUER_URL, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET together, or leave all OIDC settings empty.',
        });
      }
      if (value.OIDC_ISSUER_URL) {
        const issuerProblem = validateOidcIssuerUrl(value.OIDC_ISSUER_URL);
        if (issuerProblem) ctx.addIssue({ code: 'custom', message: issuerProblem });
      }
      if (value.OIDC_ALLOWED_DOMAINS) {
        const { invalid } = parseAllowedDomains(value.OIDC_ALLOWED_DOMAINS);
        if (invalid.length > 0) {
          ctx.addIssue({
            code: 'custom',
            message: `OIDC_ALLOWED_DOMAINS takes domain names separated by commas, not: ${invalid.join(', ')}.`,
          });
        }
      }
    })
    .parse(env);

export const config = parseConfig(process.env);

/** Whether this address may say where a request came from (see trusted-proxies.ts). */
export const isTrustedProxy = parseTrustedProxies(config.TRUSTED_PROXIES).trusts;

/** The database password in docker-compose.yml, which anyone can read there. */
const DEFAULT_DATABASE_PASSWORD = 'openscrum';

/** Whether the database is reached with the password everyone knows. */
export function usesDefaultDatabasePassword(databaseUrl: string) {
  try {
    return decodeURIComponent(new URL(databaseUrl).password) === DEFAULT_DATABASE_PASSWORD;
  } catch {
    return false;
  }
}
