import { z } from 'zod';

/** An optional setting, where an empty value (as Docker Compose passes on) means unset. */
const optional = <T extends z.ZodType>(type: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), type.optional());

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
  // The address people open in their browser, e.g. https://scrum.example.com
  PUBLIC_URL: z.url(),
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
  // Optional "Connect with" buttons for the issue trackers, instead of pasting
  // a token. Each needs both its client ID and its secret, from an OAuth app
  // registered with that tracker. Without them people paste a token.
  LINEAR_CLIENT_ID: optional(z.string()),
  LINEAR_CLIENT_SECRET: optional(z.string()),
  JIRA_CLIENT_ID: optional(z.string()),
  JIRA_CLIENT_SECRET: optional(z.string()),
});

export const config = schema
  .superRefine((value, ctx) => {
    const providers = [value.RESEND_API_KEY, value.SMTP_URL].filter(Boolean).length;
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
    for (const provider of ['MICROSOFT', 'GOOGLE', 'LINEAR', 'JIRA'] as const) {
      if (Boolean(value[`${provider}_CLIENT_ID`]) !== Boolean(value[`${provider}_CLIENT_SECRET`])) {
        ctx.addIssue({
          code: 'custom',
          message: `Set both ${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET, or neither.`,
        });
      }
    }
  })
  .parse(process.env);
