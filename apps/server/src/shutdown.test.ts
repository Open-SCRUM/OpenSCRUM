// Runs on a real PostgreSQL server (testing-postgres.ts): the shared presence
// a stopping server clears opens connections of its own to the database, which
// PGlite, held inside this process, does not take.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { PlanningState } from '@openscrum/shared';
import { realtimePresence } from './db/realtime-schema.ts';
import type { Realtime } from './realtime/index.ts';
import { createShutdown, shutDownOnSignals } from './shutdown.ts';
import { createOrganisation, db, signUp, visitor } from './testing-postgres.ts';

// Imported once testing.ts has switched to the test database (see its header).
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { createPostgresRealtime } = await import('./realtime/postgres.ts');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An app that is really listening, on a port of the system's choosing, with a route that takes `ms` to answer. */
async function listeningApp(timeoutMs: number, realtime?: Realtime) {
  const app = await buildApp(createAuth({ multiTenant: false }), { logger: false, realtime });
  app.get('/test/slow', async (request) => {
    await wait(Number((request.query as { ms: string }).ms));
    return { done: true };
  });
  const shutdown = createShutdown(app, { timeoutMs });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as { port: number };
  return { app, shutdown, url: `http://127.0.0.1:${port}` };
}

/** Someone signed in to a planning session on `app`, connected to it by WebSocket. */
async function connectedMember(app: FastifyInstance) {
  const owner = visitor(app);
  await signUp(owner, 'owner@example.com');
  await createOrganisation(owner, 'Acme');
  const { id } = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json();
  const socket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
  await socket.waitFor((state) => state.participants.length === 1);
  return socket;
}

describe('graceful shutdown', () => {
  test('tells browsers to reconnect, finishes requests in flight and answers the health check with 503 meanwhile', async () => {
    const { app, shutdown, url } = await listeningApp(5_000);
    assert.equal((await fetch(`${url}/api/health`)).status, 200);
    const socket = await connectedMember(app);

    const slow = fetch(`${url}/test/slow?ms=700`);
    await wait(100);
    const stopped = shutdown();

    // The browser is told it is a restart (1012), not that the server went away.
    assert.equal(await socket.closed, 1012);
    // The proxy is told to stop sending anything new while the slow request carries on.
    const health = await fetch(`${url}/api/health`);
    assert.equal(health.status, 503);
    assert.deepEqual(await health.json(), { status: 'draining' });

    const finished = await slow;
    assert.equal(finished.status, 200);
    assert.deepEqual(await finished.json(), { done: true });

    await stopped;
    assert.equal(app.server.listening, false);
  });

  test('asking again does not shut down twice', async () => {
    const { app, shutdown } = await listeningApp(1_000);
    assert.equal(shutdown(), shutdown());
    await shutdown();
    assert.equal(app.server.listening, false);
  });

  test('cuts a request that outlasts the timeout, and still stops', async () => {
    const { app, shutdown, url } = await listeningApp(200);
    const slow = fetch(`${url}/test/slow?ms=10000`).then(
      () => 'finished',
      () => 'cut',
    );
    await wait(100);

    const startedAt = Date.now();
    await shutdown();
    assert.ok(Date.now() - startedAt < 3_000, 'Shutting down should not wait for the slow request');
    assert.equal(await slow, 'cut');
    assert.equal(app.server.listening, false);
  });

  test('removes the instance\'s people from the shared presence', async () => {
    const realtime = createPostgresRealtime({ url: config.DATABASE_URL, refreshMs: 100, expiryMs: 1_000 });
    const { shutdown } = await listeningApp(1_000, realtime);
    const channel = `test:${crypto.randomUUID()}`;
    realtime.presence.join(channel, { userId: 'a', name: 'A' });
    const rows = () => db.select().from(realtimePresence).where(eq(realtimePresence.channel, channel));
    for (let waited = 0; (await rows()).length === 0; waited += 25) {
      if (waited > 5_000) assert.fail('The presence was never recorded');
      await wait(25);
    }

    await shutdown();
    assert.deepEqual(await rows(), []);
  });
});

describe('signals', () => {
  /** Stands in for `process`, recording how it exits. */
  function fakeProcess(shutdown: () => Promise<void>) {
    const source = new EventEmitter();
    const exits: number[] = [];
    shutDownOnSignals(shutdown, { source, exit: (code) => exits.push(code), log: () => {} });
    return { source, exits };
  }

  test('shut down on SIGTERM, then exit cleanly', async () => {
    let calls = 0;
    const { source, exits } = fakeProcess(async () => {
      calls++;
    });
    source.emit('SIGTERM');
    await wait(10);
    assert.equal(calls, 1);
    assert.deepEqual(exits, [0]);
  });

  test('shut down on SIGINT too', async () => {
    const { source, exits } = fakeProcess(async () => {});
    source.emit('SIGINT');
    await wait(10);
    assert.deepEqual(exits, [0]);
  });

  test('a second signal exits at once, without waiting for the shutdown', async () => {
    const { source, exits } = fakeProcess(() => new Promise(() => {}));
    source.emit('SIGTERM');
    assert.deepEqual(exits, []);
    source.emit('SIGINT');
    assert.deepEqual(exits, [1]);
  });

  test('a shutdown that fails exits with an error', async () => {
    const { source, exits } = fakeProcess(async () => {
      throw new Error('The database would not close');
    });
    source.emit('SIGTERM');
    await wait(10);
    assert.deepEqual(exits, [1]);
  });
});
