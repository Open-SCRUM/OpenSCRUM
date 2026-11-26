import { count, eq, gt } from 'drizzle-orm';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { errorEvents, members, users } from './db/schema.ts';
import { createSendEmail, linkEmail, savedLocaleOf, type SendEmail } from './email.ts';
import { emailTemplates } from './emails/index.ts';
import { announceErrorSpike } from './instance-webhooks.ts';
import { jobs } from './jobs.ts';

// Tells the operator when the service starts failing, so that they need not be
// looking at the dashboard: when enough errors are recorded within a few
// minutes, the instance webhooks are told and the instance administrators are
// emailed, once. It reads what errors.ts records.

/** After an alert, no other is sent for this long. */
export const QUIET_MS = 60 * 60_000;
const CHECK_EVERY_MS = 60_000;
/** The threshold a hosted service has unless it sets one. A self-hosted install has none. */
const HOSTED_THRESHOLD = 20;
const DEFAULT_WINDOW_MINUTES = 10;
/** A longer window than the quiet period would alert again about the same errors. */
const MAX_WINDOW_MINUTES = QUIET_MS / 60_000;
/** How many of the most frequent messages an alert names, and the longest of each. */
const TOP_ERRORS = 5;
const MESSAGE_LENGTH = 200;

export type ErrorAlertSettings = {
  /** How many errors within the window make a spike. */
  threshold: number;
  windowMinutes: number;
};

function wholeNumber(name: string, value: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `${min} or more` : `from ${min} to ${max}`;
    throw new Error(`${name} must be a whole number, ${range}, not "${value}".`);
  }
  return number;
}

/**
 * Reads ERROR_ALERT_THRESHOLD and ERROR_ALERT_WINDOW_MINUTES, or returns
 * undefined when there are to be no alerts: a threshold of 0, or none on a
 * self-hosted install. An empty value (as Docker Compose passes on) means unset.
 */
export function errorAlertSettings(
  env: Record<string, string | undefined>,
  multiTenant: boolean,
): ErrorAlertSettings | undefined {
  const threshold = env.ERROR_ALERT_THRESHOLD
    ? wholeNumber('ERROR_ALERT_THRESHOLD', env.ERROR_ALERT_THRESHOLD, 0)
    : multiTenant
      ? HOSTED_THRESHOLD
      : 0;
  const windowMinutes = env.ERROR_ALERT_WINDOW_MINUTES
    ? wholeNumber('ERROR_ALERT_WINDOW_MINUTES', env.ERROR_ALERT_WINDOW_MINUTES, 1, MAX_WINDOW_MINUTES)
    : DEFAULT_WINDOW_MINUTES;
  return threshold > 0 ? { threshold, windowMinutes } : undefined;
}

/**
 * An error message as it may leave the instance: its first line only (later
 * ones can hold what a database query was given), without web addresses (which
 * can hold secrets, and a browser's report could say anything) or email
 * addresses, and shortened.
 */
const summarised = (message: string) =>
  message
    .split('\n', 1)[0]!
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+/gi, '[link]')
    .replace(/[^\s@<>()[\]"',;:=]+@[^\s@<>()[\]"',;:=]+/g, '[email]')
    .trim()
    .slice(0, MESSAGE_LENGTH);

/** What an alert says, to the webhooks and in the email. */
async function spikeSince(since: Date) {
  const rows = await db
    .select({ source: errorEvents.source, message: errorEvents.message, count: count() })
    .from(errorEvents)
    .where(gt(errorEvents.occurredAt, since))
    .groupBy(errorEvents.source, errorEvents.message);

  const errors = { total: 0, server: 0, browser: 0 };
  // Messages that differ only in what was taken out are counted together.
  const messages = new Map<string, { source: 'server' | 'browser'; message: string; count: number }>();
  for (const row of rows) {
    const source = row.source === 'browser' ? 'browser' : 'server';
    errors.total += row.count;
    errors[source] += row.count;
    const message = summarised(row.message);
    const key = `${source}\n${message}`;
    messages.set(key, { source, message, count: (messages.get(key)?.count ?? 0) + row.count });
  }
  const topErrors = [...messages.values()].sort((a, b) => b.count - a.count).slice(0, TOP_ERRORS);
  return { errors, topErrors };
}

/**
 * Who to email: everyone in INSTANCE_ADMIN_EMAILS, and with a single
 * organisation its owners, who are the instance administrators (see
 * `isInstanceAdmin`).
 */
async function administratorAddresses() {
  const listed = (config.INSTANCE_ADMIN_EMAILS ?? '').split(',');
  const owners = config.MULTI_TENANT
    ? []
    : await db
        .select({ email: users.email })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(eq(members.role, 'owner'));
  const addresses = [...listed, ...owners.map(({ email }) => email)];
  return [...new Set(addresses.map((address) => address.trim().toLowerCase()).filter(Boolean))];
}

type Alert = Awaited<ReturnType<typeof spikeSince>> & ErrorAlertSettings & { dashboardUrl: string };

/** Emails each administrator in their own language. One that cannot be sent does not stop the others. */
async function emailAdministrators(alert: Alert, sendEmail: SendEmail) {
  for (const to of await administratorAddresses()) {
    try {
      const words = emailTemplates(await savedLocaleOf(to)).errorAlert({
        site: new URL(config.PUBLIC_URL).host,
        ...alert.errors,
        windowMinutes: alert.windowMinutes,
        topErrors: alert.topErrors,
      });
      await sendEmail(linkEmail({ to, url: alert.dashboardUrl, ...words }));
    } catch (error) {
      console.error('The error alert could not be emailed to an administrator:', error);
    }
  }
}

/**
 * Sends an alert if the errors within the window have reached the threshold and
 * none was sent in the last hour, by this server or another on the same
 * database. Resolves with whether it did. `now` and `sendEmail` are parameters
 * for tests; email is left out when the instance has none set up.
 */
export async function checkForErrorSpike(
  settings: ErrorAlertSettings,
  { now = new Date(), sendEmail = createSendEmail() }: { now?: Date; sendEmail?: SendEmail } = {},
) {
  const spike = await spikeSince(new Date(now.getTime() - settings.windowMinutes * 60_000));
  if (spike.errors.total < settings.threshold) return false;

  const alert: Alert = {
    ...spike,
    ...settings,
    dashboardUrl: `${config.PUBLIC_URL.replace(/\/$/, '')}/instance/operator`,
  };
  if (!(await announceErrorSpike(alert, now, QUIET_MS))) return false;

  console.warn(
    `Errors are spiking: ${alert.errors.total} in the last ${settings.windowMinutes} minutes. See ${alert.dashboardUrl}`,
  );
  if (sendEmail) await emailAdministrators(alert, sendEmail);
  return true;
}

const settings = errorAlertSettings(process.env, config.MULTI_TENANT);
if (settings) {
  jobs.register({
    name: 'error-alerts',
    everyMs: CHECK_EVERY_MS,
    run: async () => {
      await checkForErrorSpike(settings);
    },
  });
}
