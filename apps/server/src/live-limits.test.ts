import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import {
  clientAddress,
  CONNECTIONS_PER_PERSON,
  ConnectionLimiter,
  MAX_MESSAGE_BYTES,
  PRESENCE_BATCH_MS,
  presenceChanged,
  TOO_MANY_CONNECTIONS_CLOSE_CODE,
} from './live-limits.ts';
import { InMemoryPubSub } from './realtime/pubsub.ts';
import { organisationWithMember, selfHosted, type Visitor } from './testing.ts';

// Read after the testing module, as the other test files do.
const { isTrustedProxy } = await import('./config.ts');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The app, as seen through a stand-in that keeps the browser's end of every
 * meeting connection opened through it, so a test can send on it or count
 * what arrives.
 */
function recording(app: FastifyInstance) {
  const sockets: WebSocket[] = [];
  const proxy = new Proxy(app, {
    get(target, property) {
      if (property === 'injectWS') {
        return async (...args: Parameters<FastifyInstance['injectWS']>) => {
          const socket = await target.injectWS(...args);
          sockets.push(socket);
          return socket;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { app: proxy, sockets };
}

async function planningSession(owner: Visitor) {
  const { id } = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json();
  return id as string;
}

describe('connection limits', () => {
  test('a person may have only so many connections to one meeting', () => {
    const limits = new ConnectionLimiter(2, 10);
    const first = limits.admit('meeting', 'ann', 'a');
    const second = limits.admit('meeting', 'ann', 'b');
    assert.ok(first && second);
    assert.equal(limits.admit('meeting', 'ann', 'c'), null);
    // Others, and the same person in another meeting, are not held up.
    assert.ok(limits.admit('meeting', 'bob', 'a'));
    assert.ok(limits.admit('other meeting', 'ann', 'a'));

    first();
    first(); // Closing twice frees only the one place.
    assert.ok(limits.admit('meeting', 'ann', 'c'));
    assert.equal(limits.admit('meeting', 'ann', 'd'), null);
  });

  test('an address may have only so many connections in all', () => {
    const limits = new ConnectionLimiter(10, 3);
    const opened = ['ann', 'bob', 'cat'].map((person, index) =>
      limits.admit(`meeting ${index}`, person, '203.0.113.9'),
    );
    assert.ok(opened.every(Boolean));
    assert.equal(limits.admit('meeting 4', 'dan', '203.0.113.9'), null);
    assert.ok(limits.admit('meeting 4', 'dan', '198.51.100.1'));

    opened[0]!();
    assert.ok(limits.admit('meeting 4', 'dan', '203.0.113.9'));
  });

  test('the address counted is the real client, not what it claims in X-Forwarded-For', async () => {
    const app = Fastify({ trustProxy: isTrustedProxy });
    app.get('/address', async (request) => clientAddress(request));
    const seen = async (remoteAddress: string, forwarded: string) =>
      (await app.inject({ url: '/address', remoteAddress, headers: { 'x-forwarded-for': forwarded } })).body;
    // Connecting directly, a client cannot pass itself off as another address.
    assert.equal(await seen('203.0.113.9', '198.51.100.1'), '203.0.113.9');
    // Through a proxy on the Compose network, the address the proxy added counts.
    assert.equal(await seen('172.18.0.2', '198.51.100.1, 192.0.2.5'), '192.0.2.5');
    await app.close();
  });

  test('connections over the cap are refused with a reason', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await planningSession(owner);

    const open = [];
    for (let i = 0; i < CONNECTIONS_PER_PERSON; i++) {
      const socket = await owner.connect(`/ws/planning/${id}`);
      await socket.waitFor(() => true);
      open.push(socket);
    }
    const refused = await owner.connect(`/ws/planning/${id}`);
    assert.equal(await refused.closed, TOO_MANY_CONNECTIONS_CLOSE_CODE);

    // Closing one makes room for another.
    open.pop()!.close();
    await wait(50);
    const again = await owner.connect(`/ws/planning/${id}`);
    await again.waitFor(() => true);
    for (const socket of [...open, again]) socket.close();
  });
});

describe('message size', () => {
  test('a message over the limit closes the connection', async () => {
    const { app, sockets } = recording(selfHosted);
    const { owner } = await organisationWithMember(app);
    const id = await planningSession(owner);

    const small = await owner.connect(`/ws/planning/${id}`);
    await small.waitFor(() => true);
    sockets.at(-1)!.send('x'.repeat(100));

    const big = await owner.connect(`/ws/planning/${id}`);
    await big.waitFor(() => true);
    sockets.at(-1)!.send('x'.repeat(MAX_MESSAGE_BYTES + 1));
    // 1009: "message too big".
    assert.equal(await big.closed, 1009);

    // The small one is still open and live.
    await owner('POST', `/api/planning/sessions/${id}/stories`, { title: 'Login page' });
    await small.waitFor((state) => (state as { stories: unknown[] }).stories.length === 1);
    small.close();
  });
});

describe('batched reloads', () => {
  test('joins and leaves close together are sent as one change', async () => {
    const pubsub = new InMemoryPubSub();
    const heard: string[] = [];
    pubsub.subscribe('meeting', (message) => heard.push(message));

    for (let i = 0; i < 50; i++) presenceChanged(pubsub, 'meeting');
    assert.deepEqual(heard, []);
    await wait(PRESENCE_BATCH_MS + 50);
    assert.deepEqual(heard, ['changed']);

    // A later one is sent in its own batch.
    presenceChanged(pubsub, 'meeting');
    await wait(PRESENCE_BATCH_MS + 50);
    assert.deepEqual(heard, ['changed', 'changed']);
  });

  test('a burst of joins reloads each person in the meeting a bounded number of times', async () => {
    const { app, sockets } = recording(selfHosted);
    const { owner, member } = await organisationWithMember(app);
    const id = await planningSession(owner);

    const watcher = await owner.connect(`/ws/planning/${id}`);
    await watcher.waitFor(() => true);
    let reloads = 0;
    sockets.at(-1)!.on('message', () => reloads++);

    // Nine joins at once: as many as the caps let the owner and the member open.
    const joining = [
      ...Array.from({ length: CONNECTIONS_PER_PERSON - 1 }, () => owner),
      ...Array.from({ length: CONNECTIONS_PER_PERSON }, () => member),
    ];
    const started = Date.now();
    const joined = await Promise.all(joining.map((call) => call.connect(`/ws/planning/${id}`)));
    const took = Date.now() - started;
    await Promise.all(joined.map((socket) => socket.waitFor(() => true)));
    await wait(PRESENCE_BATCH_MS * 2);

    // One reload per batch the joins were spread over, not one per join.
    const batches = Math.ceil(took / PRESENCE_BATCH_MS) + 1;
    assert.ok(reloads <= batches, `${reloads} reloads for ${joining.length} joins in ${took} ms`);

    // And as many leaves together are one more.
    reloads = 0;
    for (const socket of joined) socket.close();
    await wait(PRESENCE_BATCH_MS * 3);
    assert.equal(reloads, 1);
    watcher.close();
  });
});
