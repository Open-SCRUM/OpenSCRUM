// On a real PostgreSQL server: two servers seeing the same spike at once need
// two database connections, which the in-memory database does not have.
import { createOrganisation, db, organisationWithMember, selfHosted, signUp, sql, visitor } from './testing-postgres.ts';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import type { Email } from './email.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { errorEvents, users, webhookDeliveries, webhooks } = await import('./db/schema.ts');
const { config } = await import('./config.ts');
const { checkForErrorSpike, errorAlertSettings, QUIET_MS } = await import('./error-alerts.ts');
const { recordingsSettled } = await import('./errors.ts');

const MINUTE_MS = 60_000;
const SETTINGS = { threshold: 5, windowMinutes: 10 };

/** The emails the checks below send, which the apps in testing.ts never do. */
let emails: Email[] = [];
const sendEmail = async (email: Email) => void emails.push(email);
const check = (now = new Date()) => checkForErrorSpike(SETTINGS, { now, sendEmail });

const record = (
  count: number,
  { message = 'The database went away', source = 'server', occurredAt = new Date() } = {},
) =>
  db
    .insert(errorEvents)
    .values(Array.from({ length: count }, () => ({ source, message, occurredAt, release: 'test' })));

/** The organisation's owner, who runs a self-hosted install, with an instance webhook for spikes. */
async function ownerWithWebhook() {
  const owner = visitor(selfHosted);
  await signUp(owner, 'owner@example.com');
  await createOrganisation(owner, 'Acme');
  const made = await owner('POST', '/api/instance/webhooks', {
    url: 'https://example.com/hook',
    events: ['errors.spike'],
    enabled: true,
  });
  assert.equal(made.statusCode, 200);
  return owner;
}

const queued = () => db.select().from(webhookDeliveries);

beforeEach(async () => {
  await db.execute(sql`delete from error_events`);
  await db.execute(sql`delete from instance_webhook_announcements`);
  // The instance's webhooks belong to no organisation, so emptying those leaves them.
  await db.delete(webhooks);
  emails = [];
});

describe('error alerts', () => {
  test('fewer errors than the threshold send nothing', async () => {
    await ownerWithWebhook();
    await record(SETTINGS.threshold - 1);
    // Older than the window, so not counted.
    await record(20, { occurredAt: new Date(Date.now() - 11 * MINUTE_MS) });

    assert.equal(await check(), false);
    assert.deepEqual(await queued(), []);
    assert.deepEqual(emails, []);
  });

  test('a burst of recorded errors sends one alert, and no other until an hour has passed', async () => {
    await ownerWithWebhook();
    const browser = visitor(selfHosted);
    for (let report = 0; report < 8; report++) {
      assert.equal((await browser('POST', '/api/client-errors', { message: 'It broke' })).statusCode, 204);
    }
    await recordingsSettled();

    const start = new Date();
    assert.equal(await check(start), true);
    await record(10);
    assert.equal(await check(new Date(start.getTime() + MINUTE_MS)), false);
    await record(10, { occurredAt: new Date(start.getTime() + QUIET_MS - 2 * MINUTE_MS) });
    assert.equal(await check(new Date(start.getTime() + QUIET_MS - MINUTE_MS)), false);
    assert.equal((await queued()).length, 1);
    assert.equal(emails.length, 1);

    // Still failing after the hour.
    await record(10, { occurredAt: new Date(start.getTime() + QUIET_MS) });
    assert.equal(await check(new Date(start.getTime() + QUIET_MS + MINUTE_MS)), true);
    assert.equal((await queued()).length, 2);
    assert.equal(emails.length, 2);
  });

  test('two servers that see the same spike at once send one alert between them', async () => {
    await ownerWithWebhook();
    await record(SETTINGS.threshold);

    const sent = await Promise.all([check(), check(), check(), check()]);

    assert.equal(sent.filter(Boolean).length, 1);
    assert.equal((await queued()).length, 1);
    assert.equal(emails.length, 1);
  });

  test('says how many errors, the most frequent without addresses, and where the dashboard is', async () => {
    await ownerWithWebhook();
    await record(4, { message: 'Failed query: insert into "users" values ($1)\nparams: Secret story' });
    await record(2, { message: 'No mailbox for ann@example.com' });
    await record(1, { message: 'No mailbox for bob@example.com' });
    await record(2, { message: 'Could not load https://scrum.example.com/join/secret-token', source: 'browser' });
    for (const [index, message] of ['a', 'b', 'c', 'd'].entries()) await record(1, { message: `${message}${index}` });

    await check();

    const [delivery] = await queued();
    assert.equal(delivery!.event, 'errors.spike');
    assert.equal(delivery!.organizationId, null);
    const dashboardUrl = `${config.PUBLIC_URL.replace(/\/$/, '')}/instance/operator`;
    const payload = delivery!.payload as { topErrors: object[] };
    assert.deepEqual(
      { ...payload, topErrors: payload.topErrors.slice(0, 3) },
      {
        errors: { total: 13, server: 11, browser: 2 },
        threshold: 5,
        windowMinutes: 10,
        dashboardUrl,
        topErrors: [
          { source: 'server', message: 'Failed query: insert into "users" values ($1)', count: 4 },
          { source: 'server', message: 'No mailbox for [email]', count: 3 },
          { source: 'browser', message: 'Could not load [link]', count: 2 },
        ],
      },
    );
    assert.equal(payload.topErrors.length, 5);
    assert.doesNotMatch(JSON.stringify(payload), /Secret story|ann@|secret-token/);

    const [email] = emails;
    assert.match(email!.subject, /13 errors in the last 10 minutes$/);
    assert.match(email!.text, /11 on the server and 2 in browsers/);
    assert.match(email!.text, /3 × Server: No mailbox for \[email\]/);
    assert.ok(email!.text.includes(dashboardUrl));
    assert.doesNotMatch(email!.text + email!.html, /Secret story|ann@|secret-token/);
  });

  test('emails the owners and the listed addresses, each in their language, and no one else', async () => {
    await organisationWithMember(selfHosted);
    await db.update(users).set({ locale: 'de' }).where(sql`email = 'owner@example.com'`);
    await record(SETTINGS.threshold);
    const listed = config.INSTANCE_ADMIN_EMAILS;
    config.INSTANCE_ADMIN_EMAILS = 'Ops@example.com, owner@example.com';
    try {
      await check();
    } finally {
      config.INSTANCE_ADMIN_EMAILS = listed;
    }

    assert.deepEqual(emails.map(({ to }) => to).sort(), ['ops@example.com', 'owner@example.com']);
    const subjectTo = (address: string) => emails.find(({ to }) => to === address)!.subject;
    assert.match(subjectTo('ops@example.com'), /errors in the last 10 minutes/);
    assert.match(subjectTo('owner@example.com'), /Fehler in den letzten 10 Minuten/);
  });

  test('an email that cannot be sent does not stop the others, or the webhook', async (t) => {
    await ownerWithWebhook();
    await record(SETTINGS.threshold);
    const logged = t.mock.method(console, 'error', () => {});
    const listed = config.INSTANCE_ADMIN_EMAILS;
    config.INSTANCE_ADMIN_EMAILS = 'refused@example.com';
    try {
      const sent = await checkForErrorSpike(SETTINGS, {
        sendEmail: async (email) => {
          if (email.to === 'refused@example.com') throw new Error('Refused');
          await sendEmail(email);
        },
      });
      assert.equal(sent, true);
    } finally {
      config.INSTANCE_ADMIN_EMAILS = listed;
    }

    assert.deepEqual(emails.map(({ to }) => to), ['owner@example.com']);
    assert.equal(logged.mock.callCount(), 1);
    assert.equal((await queued()).length, 1);
  });

  test('is on for a hosted service and off for a self-hosted install unless a threshold is set', () => {
    assert.deepEqual(errorAlertSettings({}, true), { threshold: 20, windowMinutes: 10 });
    assert.equal(errorAlertSettings({}, false), undefined);
    // As Docker Compose passes on what is not set.
    const empty = { ERROR_ALERT_THRESHOLD: '', ERROR_ALERT_WINDOW_MINUTES: '' };
    assert.equal(errorAlertSettings(empty, false), undefined);
    assert.equal(errorAlertSettings({ ERROR_ALERT_THRESHOLD: '0' }, true), undefined);
    assert.deepEqual(errorAlertSettings({ ERROR_ALERT_THRESHOLD: '3', ERROR_ALERT_WINDOW_MINUTES: '5' }, false), {
      threshold: 3,
      windowMinutes: 5,
    });
    for (const [name, value] of [
      ['ERROR_ALERT_THRESHOLD', 'many'],
      ['ERROR_ALERT_THRESHOLD', '-1'],
      ['ERROR_ALERT_WINDOW_MINUTES', '0'],
      ['ERROR_ALERT_WINDOW_MINUTES', '90'],
    ] as const) {
      assert.throws(() => errorAlertSettings({ [name]: value }, true), new RegExp(name));
    }
  });
});
