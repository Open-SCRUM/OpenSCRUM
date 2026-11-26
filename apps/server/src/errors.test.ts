import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import Fastify from 'fastify';
import { db, selfHosted, signUp, sql, visitor } from './testing.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { errorEvents } = await import('./db/schema.ts');
const { config } = await import('./config.ts');
const { createAuth } = await import('./auth.ts');
const { deleteOldErrors, KEPT_DAYS, recordingsSettled, recordServerErrors, RELEASE } = await import('./errors.ts');
const { fail } = await import('./http.ts');

// Routes that fail, added before the app first answers anything.
selfHosted.get('/api/testing/broken/:secret', async () => {
  const error = new Error('Kaboom');
  error.stack = `Error: Kaboom\n${'    at somewhere (file.ts:1:1)\n'.repeat(500)}`;
  throw error;
});
selfHosted.get('/api/testing/refused', async () => fail(400, 'Bad request'));
selfHosted.get('/api/testing/missing', async () => fail(404, 'Not here'));
selfHosted.get('/api/testing/unavailable', async (_request, reply) => reply.code(503).send({ status: 'down' }));

const recorded = async () => {
  await recordingsSettled();
  return db.select().from(errorEvents).orderBy(errorEvents.occurredAt);
};

beforeEach(async () => {
  await db.execute(sql`delete from error_events`);
});

describe('server errors', () => {
  test('a response of 500 records one event, with the route pattern and not the URL', async () => {
    const response = await visitor(selfHosted)('GET', '/api/testing/broken/inv-123?token=secret-token#part');
    assert.equal(response.statusCode, 500);

    const [event, ...others] = await recorded();
    assert.equal(others.length, 0);
    assert.equal(event!.source, 'server');
    assert.equal(event!.message, 'Kaboom');
    assert.equal(event!.route, '/api/testing/broken/:secret');
    assert.equal(event!.method, 'GET');
    assert.equal(event!.status, 500);
    assert.equal(event!.userId, null);
    assert.equal(event!.release, RELEASE);
    assert.ok(Date.now() - event!.occurredAt.getTime() < 10_000);
    // The stack is kept, shortened, and nothing of the URL is anywhere.
    assert.match(event!.stack!, /^Error: Kaboom\n/);
    assert.ok(event!.stack!.length <= 4096);
    assert.doesNotMatch(JSON.stringify(event), /inv-123|secret-token|part/);
  });

  test('notes who was signed in', async () => {
    const call = visitor(selfHosted);
    await signUp(call, 'someone@example.com');
    const { user } = (await call('GET', '/api/auth/get-session')).json();

    await call('GET', '/api/testing/broken/x');

    const [event] = await recorded();
    assert.equal(event!.userId, user.id);
  });

  test('a response of 500 or more without an error is recorded with its status', async () => {
    await visitor(selfHosted)('GET', '/api/testing/unavailable');
    const [event] = await recorded();
    assert.equal(event!.status, 503);
    assert.equal(event!.message, 'Answered with status 503');
    assert.equal(event!.stack, null);
  });

  test('the 503 of a health check while the server stops is not recorded, but a failing health check is', async () => {
    // A server of its own, since stopping one for real would stop the app the other tests use.
    const app = Fastify({ logger: false });
    recordServerErrors(app, createAuth({ multiTenant: false }));
    let draining = true;
    app.get('/api/health', async (_request, reply) => {
      // As in app.ts: 503 while draining; the database query throwing otherwise.
      if (draining) return reply.code(503).send({ status: 'draining' });
      throw new Error('The database does not answer');
    });
    try {
      assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 503);
      assert.deepEqual(await recorded(), []);

      draining = false;
      assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 500);
      const [event, ...others] = await recorded();
      assert.equal(others.length, 0);
      assert.equal(event!.route, '/api/health');
      assert.equal(event!.message, 'The database does not answer');
    } finally {
      await app.close();
    }
  });

  test('a 400 or a 404 records nothing', async () => {
    const call = visitor(selfHosted);
    assert.equal((await call('GET', '/api/testing/refused')).statusCode, 400);
    assert.equal((await call('GET', '/api/testing/missing')).statusCode, 404);
    assert.equal((await call('GET', '/api/no-such-route')).statusCode, 404);
    assert.deepEqual(await recorded(), []);
  });
});

describe('browser reports', () => {
  /**
   * Reports an error as a browser on this site would, from its own address
   * (`from`), through a proxy on this machine (`via`) that forwards it.
   */
  const report = (
    body: unknown,
    { from = '203.0.113.1', origin = config.PUBLIC_URL, via = '127.0.0.1' } = {},
  ) =>
    selfHosted.inject({
      method: 'POST',
      url: '/api/client-errors',
      remoteAddress: via,
      headers: { 'x-forwarded-for': from, ...(origin && { origin }) },
      payload: body as object,
    });

  test('are stored, signed out, without the query string, the fragment or the address', async () => {
    const response = await report(
      { message: 'TypeError: x is undefined', stack: 'at page.tsx:1', route: '/retrospectives/:id?invite=abc#top', userAgent: 'Firefox' },
      { from: '203.0.113.9' },
    );
    assert.equal(response.statusCode, 204);

    const [event, ...others] = await recorded();
    assert.equal(others.length, 0);
    assert.equal(event!.source, 'browser');
    assert.equal(event!.message, 'TypeError: x is undefined');
    assert.equal(event!.stack, 'at page.tsx:1');
    assert.equal(event!.route, '/retrospectives/:id');
    assert.equal(event!.userAgent, 'Firefox');
    assert.equal(event!.method, null);
    assert.equal(event!.status, null);
    assert.equal(event!.userId, null);
    assert.doesNotMatch(JSON.stringify(event), /203\.0\.113|127\.0\.0\.1|invite=/);
  });

  test('are shortened, and too large a report is refused', async () => {
    const long = await report(
      { message: 'm'.repeat(3000), route: `/${'r'.repeat(1000)}`, userAgent: 'u'.repeat(1000) },
      { from: '203.0.113.2' },
    );
    assert.equal(long.statusCode, 204);
    const longStack = await report({ message: 'With a stack', stack: 's'.repeat(6000) }, { from: '203.0.113.2' });
    assert.equal(longStack.statusCode, 204);
    const [event, withStack] = await recorded();
    assert.equal(event!.message.length, 1000);
    assert.equal(event!.route!.length, 300);
    assert.equal(event!.userAgent!.length, 500);
    assert.equal(withStack!.stack!.length, 4096);

    const huge = await report({ message: 'x', stack: 's'.repeat(9000) }, { from: '203.0.113.2' });
    assert.equal(huge.statusCode, 413);
    assert.equal((await recorded()).length, 2);
  });

  test('need a message', async () => {
    assert.equal((await report({ stack: 'at x' }, { from: '203.0.113.3' })).statusCode, 400);
    assert.equal((await report({ message: '' }, { from: '203.0.113.3' })).statusCode, 400);
    assert.deepEqual(await recorded(), []);
  });

  test('are limited to 10 a minute from one address', async () => {
    for (let index = 0; index < 10; index++) {
      assert.equal((await report({ message: `Error ${index}` }, { from: '203.0.113.4' })).statusCode, 204);
    }
    assert.equal((await report({ message: 'One too many' }, { from: '203.0.113.4' })).statusCode, 429);
    // Another address has its own allowance.
    assert.equal((await report({ message: 'Elsewhere' }, { from: '203.0.113.5' })).statusCode, 204);
    assert.equal((await recorded()).length, 11);
  });

  test('from a client that connects directly, are limited by its own address, whatever it forwards', async () => {
    const direct = '192.0.2.10';
    for (let index = 0; index < 10; index++) {
      const response = await report({ message: `Error ${index}` }, { from: `198.51.100.${index}`, via: direct });
      assert.equal(response.statusCode, 204);
    }
    const madeUp = await report({ message: 'One too many' }, { from: '198.51.100.99', via: direct });
    assert.equal(madeUp.statusCode, 429);
  });

  test('through a proxy on the Compose network, are limited by the address it forwards', async () => {
    const caddy = '172.18.0.2';
    // The proxy adds the address it saw to whatever the client sent, and only
    // what the proxy added counts.
    for (let index = 0; index < 10; index++) {
      const from = `198.51.100.${index}, 192.0.2.20`;
      assert.equal((await report({ message: `Error ${index}` }, { from, via: caddy })).statusCode, 204);
    }
    const madeUp = await report({ message: 'One too many' }, { from: '198.51.100.99, 192.0.2.20', via: caddy });
    assert.equal(madeUp.statusCode, 429);
    // Another client behind the same proxy has its own allowance.
    assert.equal((await report({ message: 'Elsewhere' }, { from: '192.0.2.21', via: caddy })).statusCode, 204);
  });

  test('are refused from another site, or with no sign of where they came from', async () => {
    const elsewhere = await report({ message: 'x' }, { from: '203.0.113.6', origin: 'https://evil.example' });
    assert.equal(elsewhere.statusCode, 403);
    // An empty origin means none is sent.
    const unknown = await report({ message: 'x' }, { from: '203.0.113.6', origin: '' });
    assert.equal(unknown.statusCode, 403);
    assert.deepEqual(await recorded(), []);

    // A browser that sends no Origin still says the request is from the same site.
    const sameSite = await selfHosted.inject({
      method: 'POST',
      url: '/api/client-errors',
      headers: { 'x-forwarded-for': '203.0.113.6', 'sec-fetch-site': 'same-origin' },
      payload: { message: 'x' },
    });
    assert.equal(sameSite.statusCode, 204);
  });
});

describe('clean-up', () => {
  test('deletes the errors older than 30 days', async () => {
    const now = new Date();
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
    await db.insert(errorEvents).values(
      [KEPT_DAYS + 1, KEPT_DAYS - 1, 0].map((days) => ({
        occurredAt: daysAgo(days),
        source: 'server',
        message: `${days} days ago`,
        release: 'dev',
      })),
    );

    await deleteOldErrors(now);

    const kept = await recorded();
    assert.deepEqual(
      kept.map((event) => event.message),
      [`${KEPT_DAYS - 1} days ago`, '0 days ago'],
    );
  });
});
