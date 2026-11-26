// Runs on a real PostgreSQL server (testing-postgres.ts): the limits must hold
// for requests that arrive at the same moment, which only a server with
// connections of its own runs side by side. PGlite runs one query at a time.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, beforeEach, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { LimitSettings } from './rate-limits.ts';
import { activeOrganisation, createOrganisation, db, sql, signUp, visitor } from './testing-postgres.ts';

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { invitations, rateLimitCounters, rateLimits, sessions } = await import('./db/schema.ts');
const { countOf, countOne, limitsFor, waitFor } = await import('./rate-limits.ts');

const apps: FastifyInstance[] = [];
after(async () => {
  await Promise.all(apps.map((app) => app.close()));
});

// The counts are kept apart from the accounts testing.ts clears, so each test
// starts them again itself.
beforeEach(async () => {
  await db.delete(rateLimitCounters);
  await db.delete(rateLimits);
});

/** A hosted app with the per-minute limits on, as in production, and `limits` in place of the defaults. */
async function limitedApp(limits: LimitSettings = {}, multiTenant = true) {
  const app = await buildApp(createAuth({ multiTenant, limits: { rateLimits: true, ...limits } }), {
    logger: false,
  });
  apps.push(app);
  return app;
}

/** A request from somewhere other than the address the visitors in testing.ts come from. */
const from = (app: FastifyInstance, remoteAddress: string, url: string) =>
  app.inject({ method: 'GET', url, remoteAddress });

/** Someone signed up with an organisation of their own. */
async function signedIn(app: FastifyInstance, email: string) {
  const call = visitor(app);
  await signUp(call, email);
  await createOrganisation(call, email.split('@')[0]!);
  return call;
}

const retryAfter = (response: { headers: Record<string, unknown> }) => Number(response.headers['retry-after']);

/** Forgets what signing up and setting up counted, so that a test counts only its own requests. */
const startCounting = () => db.delete(rateLimitCounters);

describe('the limits an instance runs with', () => {
  test('per minute, are on in production and otherwise off, unless RATE_LIMITS says', () => {
    // The tests run with NODE_ENV=test (see testing.ts).
    const off = limitsFor(true);
    assert.equal(off.rateLimits, false);
    assert.equal(off.perAddress.max, 0);
    assert.equal(off.signIn.max, 0);
    // The daily caps and the quotas apply all the same.
    assert.equal(off.invitationsPerUser.max, 50);
    assert.equal(off.meetingsPerOrganisation, 5000);

    const on = limitsFor(true, { rateLimits: true });
    assert.deepEqual(
      [on.perAddress.max, on.perUser.max, on.signIn.max, on.signInFailures.max, on.guestsPerAddress.max],
      [600, 300, 5, 5, 20],
    );
    assert.equal(on.perAddress.windowSeconds, 60);
    assert.equal(limitsFor(true, { rateLimits: true, perUser: 7 }).perUser.max, 7);
  });

  test('a self-hosted install has no daily caps on invitations, and no quotas, unless set', () => {
    const selfHosted = limitsFor(false, { rateLimits: true });
    assert.equal(selfHosted.invitationsPerUser.max, 0);
    assert.equal(selfHosted.invitationsPerOrganisation.max, 0);
    assert.equal(selfHosted.meetingsPerOrganisation, 0);
    assert.equal(selfHosted.storiesPerOrganisation, 0);
    // The per-minute limits are the same as the hosted service's.
    assert.equal(selfHosted.perAddress.max, 600);
    const hosted = limitsFor(true);
    assert.deepEqual(
      [hosted.invitationsPerUser.max, hosted.invitationsPerOrganisation.max, hosted.organisationsPerUser.max],
      [50, 200, 5],
    );
    assert.equal(hosted.storiesPerOrganisation, 50000);
  });

  // The environment is read once, when the server starts, so another process is started with it.
  const startWith = (environment: Record<string, string>, show = 'perAddress.max') => {
    const module = pathToFileURL(path.join(import.meta.dirname, 'rate-limits.ts')).href;
    return spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { limitsFor } = await import(${JSON.stringify(module)}); console.log(limitsFor(true).${show});`,
      ],
      { env: { ...process.env, ...environment }, encoding: 'utf8' },
    );
  };

  test('are read from the environment', () => {
    const started = startWith({ RATE_LIMITS: 'on', RATE_LIMIT_PER_ADDRESS: '7' });
    assert.equal(started.status, 0, started.stderr);
    assert.equal(started.stdout.trim(), '7');
    const capped = startWith({ STORIES_PER_ORGANISATION: '0' }, 'storiesPerOrganisation');
    assert.equal(capped.stdout.trim(), '0', capped.stderr);
  });

  test('a mistake in the environment stops the server, saying what is wrong', () => {
    const started = startWith({ RATE_LIMIT_PER_ADDRESS: 'lots' });
    assert.notEqual(started.status, 0);
    assert.match(started.stderr, /RATE_LIMIT_PER_ADDRESS must be a whole number of 0 or more \(0 for no limit\), not "lots"/);
    assert.match(startWith({ RATE_LIMITS: 'maybe' }).stderr, /RATE_LIMITS must be on or off, not "maybe"/);
  });
});

describe('every API request', () => {
  test('is limited per address, with a 429 that says how long to wait', async () => {
    const app = await limitedApp({ perAddress: 3 });
    const call = visitor(app);
    for (let request = 1; request <= 3; request++) {
      assert.equal((await call('GET', '/api/instance')).statusCode, 200);
    }
    const refused = await call('GET', '/api/instance');
    assert.equal(refused.statusCode, 429);
    assert.match(refused.json().message, /^Too many requests from your network\. Wait (a minute|\d+ seconds) and try again\.$/);
    assert.ok(retryAfter(refused) > 0 && retryAfter(refused) <= 60, `Retry-After: ${retryAfter(refused)}`);
    // Signing in is an API request like any other.
    assert.equal((await call('POST', '/api/auth/sign-in/email', {})).statusCode, 429);

    // Another address has its own count, and a proxy's health check is never refused.
    assert.equal((await from(app, '198.51.100.7', '/api/instance')).statusCode, 200);
    assert.equal((await call('GET', '/api/health')).statusCode, 200);
  });

  test('is limited per signed-in person too', async () => {
    const app = await limitedApp({ perUser: 3 });
    const ada = await signedIn(app, 'ada@example.com');
    const bob = await signedIn(app, 'bob@example.com');
    await startCounting();
    for (let request = 1; request <= 3; request++) {
      assert.equal((await ada('GET', '/api/planning/sessions')).statusCode, 200);
    }
    const refused = await ada('GET', '/api/planning/sessions');
    assert.equal(refused.statusCode, 429);
    assert.match(refused.json().message, /^Too many requests\. Wait (a minute|\d+ seconds) and try again\.$/);
    // Someone else at the same address is not held back by it.
    assert.equal((await bob('GET', '/api/planning/sessions')).statusCode, 200);
  });

  test('per person reaches the routes that find who is asking in a hook of their own', async () => {
    const app = await limitedApp({ perUser: 3 });
    const ada = await signedIn(app, 'ada@example.com');
    await startCounting();
    // The webhook routes find the member in a preHandler hook (see webhooks.ts).
    for (let request = 1; request <= 3; request++) {
      assert.equal((await ada('GET', '/api/webhooks')).statusCode, 200);
    }
    assert.equal((await ada('GET', '/api/webhooks')).statusCode, 429);
    assert.equal((await ada('GET', '/api/retention')).statusCode, 429);
  });

  test('per person reaches the routes that only need a session, and people with no organisation', async () => {
    const app = await limitedApp({ perUser: 3 });
    const cy = visitor(app);
    await signUp(cy, 'cy@example.com');
    await startCounting();
    assert.equal((await cy('GET', '/api/account')).statusCode, 200);
    assert.equal((await cy('GET', '/api/auth/get-session')).statusCode, 200);
    assert.equal((await cy('GET', '/api/account')).statusCode, 200);
    const refused = await cy('GET', '/api/account');
    assert.equal(refused.statusCode, 429);
    assert.match(refused.json().message, /^Too many requests\./);
    // Signed out, the same address goes on, counted per address only.
    assert.equal((await visitor(app)('GET', '/api/instance')).statusCode, 200);
  });

  test('per person leaves the session to be renewed as usual', async () => {
    const app = await limitedApp({ perUser: 100 });
    const cy = visitor(app);
    await signUp(cy, 'cy@example.com');
    // A session two days old, which Better Auth renews (after a day) on the next look at it.
    const aged = new Date(Date.now() + 5 * 24 * 3600 * 1000);
    await db.update(sessions).set({ expiresAt: aged });
    const response = await cy('GET', '/api/auth/get-session');
    assert.equal(response.statusCode, 200);
    const cookies = [response.headers['set-cookie'] ?? []].flat();
    const renewed = cookies.find((cookie) => cookie.includes('session_token='));
    assert.ok(renewed, `no renewed session cookie in ${JSON.stringify(cookies)}`);
    assert.match(renewed, /Max-Age=604800/);
    const [session] = await db.select({ expiresAt: sessions.expiresAt }).from(sessions);
    assert.ok(session!.expiresAt > aged, 'the session was renewed in the database');
  });

  test('cannot be got round by writing the path another way', async () => {
    const app = await limitedApp({ perAddress: 2 });
    const call = visitor(app);
    // The router decodes the path, so these reach the API as plainly as /api/instance.
    for (const path of ['/%61pi/instance', '/a%70i/instance']) {
      const response = await call('GET', path);
      assert.equal(response.statusCode, 200);
      assert.equal(typeof response.json().signUpOpen, 'boolean');
    }
    assert.equal((await call('GET', '/%61pi/instance')).statusCode, 429);
    assert.equal((await call('GET', '/api/%69nstance')).statusCode, 429);
    // A path that matches no route is counted too. One that cannot be decoded
    // is refused by the router at once, before anything is done with it.
    assert.equal((await call('GET', '/%61pi/nothing-here')).statusCode, 429);
    assert.equal((await call('GET', '/api/%E0%A4%A')).statusCode, 400);
  });

  test('with an API token has the token’s own limit rather than its owner’s', async () => {
    const app = await limitedApp({ perUser: 2 });
    const ada = await signedIn(app, 'ada@example.com');
    const { token } = (await ada('POST', '/api/api-tokens', { name: 'CI', scope: 'read' })).json();
    await startCounting();
    for (let request = 1; request <= 3; request++) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/planning/sessions',
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.statusCode, 200);
    }
    assert.equal((await ada('GET', '/api/planning/sessions')).statusCode, 200);
    assert.equal((await ada('GET', '/api/planning/sessions')).statusCode, 200);
    assert.equal((await ada('GET', '/api/planning/sessions')).statusCode, 429);
  });

  test('is counted in the database: two instances share the count, and a restart keeps it', async () => {
    const settings = { perAddress: 4 };
    const firstApp = await limitedApp(settings);
    const first = visitor(firstApp);
    const second = visitor(await limitedApp(settings));
    for (const call of [first, second, first, second]) {
      assert.equal((await call('GET', '/api/instance')).statusCode, 200);
    }
    assert.equal((await first('GET', '/api/instance')).statusCode, 429);
    assert.equal((await second('GET', '/api/instance')).statusCode, 429);

    // The first instance stops, and starts again.
    apps.splice(apps.indexOf(firstApp), 1);
    await firstApp.close();
    assert.equal((await visitor(await limitedApp(settings))('GET', '/api/instance')).statusCode, 429);

    // The count is the database's: without it, the next request goes through.
    const rows = await db.select().from(rateLimitCounters);
    assert.deepEqual(
      rows.map((row) => [row.key.split(':')[0], row.count]),
      [['perAddress', 7]],
    );
    // Only a hash of the address is kept.
    assert.ok(!rows[0]!.key.includes('127.0.0.1'));
    await db.delete(rateLimitCounters);
    assert.equal((await second('GET', '/api/instance')).statusCode, 200);
  });

  test('starts counting again once its window is over', async () => {
    const rule = { name: 'window-test', windowSeconds: 60 };
    const start = new Date('2026-11-26T09:00:00Z');
    const later = (seconds: number) => new Date(start.getTime() + seconds * 1000);
    assert.deepEqual(await countOne(rule, 'someone', start), { count: 1, retryAfter: 60 });
    assert.deepEqual(await countOne(rule, 'someone', later(45)), { count: 2, retryAfter: 15 });
    assert.deepEqual(await countOne(rule, 'someone else', later(45)), { count: 1, retryAfter: 60 });
    assert.deepEqual(await countOne(rule, 'someone', later(60)), { count: 1, retryAfter: 60 });
  });

  test('says how long to wait in words people use', () => {
    assert.equal(waitFor(1), 'Wait a second and try again.');
    assert.equal(waitFor(40), 'Wait 40 seconds and try again.');
    assert.equal(waitFor(60), 'Wait a minute and try again.');
    assert.equal(waitFor(61), 'Wait 2 minutes and try again.');
    assert.equal(waitFor(3600), 'Try again in an hour.');
    assert.equal(waitFor(5 * 3600 + 1), 'Try again in 6 hours.');
  });
});

describe('Better Auth’s own limits', () => {
  const signIn = (call: ReturnType<typeof visitor>, email: string) =>
    call('POST', '/api/auth/sign-in/email', { email, password: 'not the password' });

  test('password sign-ins from one address are limited, in the database, with Retry-After', async () => {
    // Different addresses each time, so that only the limit per network applies.
    const app = await limitedApp({ signIn: 2 });
    const call = visitor(app);
    assert.equal((await signIn(call, 'one@example.com')).statusCode, 401);
    assert.equal((await signIn(call, 'two@example.com')).statusCode, 401);
    const refused = await signIn(call, 'three@example.com');
    assert.equal(refused.statusCode, 429);
    assert.match(
      refused.json().message,
      /^Too many sign-in attempts from your network\. Wait (a minute|\d+ seconds) and try again\.$/,
    );
    assert.equal(refused.json().code, 'TOO_MANY_REQUESTS');
    assert.ok(retryAfter(refused) > 0 && retryAfter(refused) <= 60, `Retry-After: ${retryAfter(refused)}`);

    // Another instance on the same database refuses too.
    assert.equal((await signIn(visitor(await limitedApp({ signIn: 2 })), 'four@example.com')).statusCode, 429);
    // The count is Better Auth's row in rate_limits: without it, the next try goes through.
    assert.equal(await db.$count(rateLimits), 1);
    await db.delete(rateLimits);
    assert.equal((await signIn(call, 'five@example.com')).statusCode, 401);
  });

  test('do not count asking who is signed in, which every page does', async () => {
    const app = await limitedApp();
    const call = visitor(app);
    for (let request = 1; request <= 5; request++) {
      assert.equal((await call('GET', '/api/auth/get-session')).statusCode, 200);
    }
    assert.equal(await db.$count(rateLimits), 0);
  });

  test('are off with the other per-minute limits', async () => {
    const app = await limitedApp({ rateLimits: false, signIn: 1 });
    const call = visitor(app);
    for (let request = 1; request <= 3; request++) {
      assert.equal((await signIn(call, `person${request}@example.com`)).statusCode, 401);
    }
    assert.equal(await db.$count(rateLimits), 0);
    assert.equal(await db.$count(rateLimitCounters), 0);
  });
});

describe('the routes with tighter limits', () => {
  test('asking how an address signs in is limited per address', async () => {
    const app = await limitedApp({ signInMethod: 2 });
    const call = visitor(app);
    const ask = () => call('POST', '/api/sign-in/method', { email: 'ada@example.com' });
    assert.equal((await ask()).statusCode, 200);
    assert.equal((await ask()).statusCode, 200);
    const refused = await ask();
    assert.equal(refused.statusCode, 429);
    assert.match(refused.json().message, /^Too many sign-in attempts from your network\. Wait/);
    assert.ok(retryAfter(refused) > 0);
  });

  test('asking a tracker, or importing from one, is limited per person', async () => {
    const app = await limitedApp({ trackerRequests: 3 });
    const ada = await signedIn(app, 'ada@example.com');
    const bob = await signedIn(app, 'bob@example.com');
    const { id } = (await ada('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json();
    // Nothing is connected, so each is a 404 or 409, but each still counts.
    assert.equal((await ada('GET', '/api/trackers/linear/projects')).statusCode, 404);
    assert.equal((await ada('GET', '/api/trackers/jira/issues?project=OPS')).statusCode, 404);
    assert.equal(
      (await ada('POST', `/api/planning/sessions/${id}/import`, { provider: 'linear', issueIds: ['1'] })).statusCode,
      409,
    );
    const refused = await ada('GET', '/api/trackers/linear/issue-filters?project=1');
    assert.equal(refused.statusCode, 429);
    assert.match(refused.json().message, /^Too many requests to the tracker\. Wait/);
    const { id: refinementId } = (await ada('POST', '/api/refinements', { name: 'Backlog' })).json();
    assert.equal(
      (await ada('POST', `/api/refinements/${refinementId}/import`, { provider: 'linear', issueIds: ['1'] }))
        .statusCode,
      429,
    );
    // The routes that do not reach the tracker are not held back, nor is anyone else.
    assert.equal((await ada('GET', '/api/trackers/options')).statusCode, 200);
    assert.equal((await bob('GET', '/api/trackers/linear/projects')).statusCode, 404);
  });
});

describe('requests at the same moment', () => {
  const statusesOf = async (requests: Promise<{ statusCode: number }>[]) =>
    (await Promise.all(requests)).map((response) => response.statusCode).sort();

  test('cannot slip past a limit together', async () => {
    const app = await limitedApp({ perAddress: 5 });
    const call = visitor(app);
    const statuses = await statusesOf(Array.from({ length: 12 }, () => call('GET', '/api/instance')));
    assert.deepEqual(statuses, [...Array(5).fill(200), ...Array(7).fill(429)]);
  });

  test('cannot send more invitations than the daily cap', async () => {
    const app = await limitedApp({ rateLimits: false, invitationsPerUser: 3 });
    const ada = await signedIn(app, 'ada@example.com');
    const organizationId = await activeOrganisation(ada);
    const statuses = await statusesOf(
      Array.from({ length: 8 }, (_, index) =>
        ada('POST', '/api/auth/organization/invite-member', { email: `person${index}@example.com`, role: 'member' }),
      ),
    );
    assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429, 429, 429]);
    assert.equal(await db.$count(invitations), 3);
    // Those refused gave back what they counted against the organisation's cap.
    assert.equal((await countOf(limitsFor(true).invitationsPerOrganisation, organizationId)).count, 3);
  });
});

describe('the counts', () => {
  test('that are over are deleted as new ones are made', async () => {
    await db.execute(
      sql`insert into rate_limit_counters (key, count, resets_at) values ('old:x', 3, now() - interval '1 hour')`,
    );
    // At most once a minute, so a time far ahead is given.
    await countOne({ name: 'new', windowSeconds: 60 }, 'x', new Date(Date.now() + 365 * 24 * 3600 * 1000));
    const keys = (await db.select({ key: rateLimitCounters.key }).from(rateLimitCounters)).map((row) => row.key);
    assert.deepEqual(keys.map((key) => key.split(':')[0]), ['new']);
  });
});
