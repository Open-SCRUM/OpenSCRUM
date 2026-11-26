// Runs on a real PostgreSQL server (testing-postgres.ts): instances share real
// time through notifications (LISTEN/NOTIFY) on connections of their own, one of
// them from a child process. PGlite, held inside this process, takes neither.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, describe, test } from 'node:test';
import type { HealthCheckState, PlanningState, TimerState } from '@openscrum/shared';
import { PRESENCE_BATCH_MS, presenceChanged } from './live-limits.ts';
import { broadcast, onBroadcast } from './realtime/index.ts';
import { createPostgresRealtime } from './realtime/postgres.ts';
import { activeOrganisation, db, organisationWithMember, sql, visitor } from './testing-postgres.ts';

// Imported once testing.ts has switched to the test database (see its header).
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');

// Short intervals, so a test does not wait the half a minute a real instance would.
const timing = { url: config.DATABASE_URL, refreshMs: 100, expiryMs: 1_000 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `check` holds, or fails after `ms`. */
async function until(check: () => boolean, ms = 5_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail('Gave up waiting');
    await wait(25);
  }
}

const closers: Array<() => Promise<unknown>> = [];
after(async () => {
  for (const close of closers) await close();
});

/** Two instances of the app on the one database, each with its own real time. */
async function twoInstances() {
  const instances = await Promise.all(
    [1, 2].map(async () => {
      const realtime = createPostgresRealtime(timing);
      const app = await buildApp(createAuth({ multiTenant: false }), { logger: false, realtime });
      closers.push(() => app.close());
      return app;
    }),
  );
  return instances as [(typeof instances)[0], (typeof instances)[0]];
}

describe('real time shared through PostgreSQL', () => {
  test('people on different instances see each other and each other\'s changes', async () => {
    const [first, second] = await twoInstances();
    const { owner, member } = await organisationWithMember(first);
    // The member is on the other instance. Signing in there gives a second session.
    const onSecond = visitor(second);
    await onSecond('POST', '/api/auth/sign-in/email', {
      email: 'member@example.com',
      password: 'correct horse battery',
    });
    await onSecond('POST', '/api/auth/organization/set-active', {
      organizationId: await activeOrganisation(member),
    });

    const { id } = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json();
    const ownerSocket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
    const memberSocket = await onSecond.connect<PlanningState>(`/ws/planning/${id}`);

    const names = (state: PlanningState) => state.participants.map((person) => person.name).sort();
    assert.deepEqual(names(await ownerSocket.waitFor((state) => state.participants.length === 2)), [
      'member',
      'owner',
    ]);
    assert.deepEqual(names(await memberSocket.waitFor((state) => state.participants.length === 2)), [
      'member',
      'owner',
    ]);

    // A change made through one instance reaches the person on the other.
    await owner('POST', `/api/planning/sessions/${id}/stories`, { title: 'Sign in' });
    await memberSocket.waitFor((state) => state.stories.length === 1);

    // Leaving is seen too.
    memberSocket.close();
    await ownerSocket.waitFor((state) => state.participants.length === 1);
    ownerSocket.close();
  });

  test('timers and health checks are shared between instances too', async () => {
    const [first, second] = await twoInstances();
    const { owner, member } = await organisationWithMember(first);
    const onSecond = visitor(second);
    await onSecond('POST', '/api/auth/sign-in/email', {
      email: 'member@example.com',
      password: 'correct horse battery',
    });
    await onSecond('POST', '/api/auth/organization/set-active', {
      organizationId: await activeOrganisation(member),
    });

    // A timer started on one instance counts down on the other.
    const { id: sessionId } = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json();
    const timerSocket = await onSecond.connect<TimerState>(`/ws/timers/planning/${sessionId}`);
    await owner('POST', `/api/timers/planning/${sessionId}`, { minutes: 5 });
    assert.equal((await timerSocket.waitFor((state) => state.timer !== null)).timer!.status, 'running');
    timerSocket.close();

    // A health check has its own channel, with people and votes on both.
    const { id } = (await owner('POST', '/api/health-checks', { name: 'Team health' })).json();
    const ownerSocket = await owner.connect<HealthCheckState>(`/ws/health-checks/${id}`);
    const memberSocket = await onSecond.connect<HealthCheckState>(`/ws/health-checks/${id}`);
    await ownerSocket.waitFor((state) => state.participants.length === 2);
    await memberSocket.waitFor((state) => state.participants.length === 2);
    memberSocket.close();
    await ownerSocket.waitFor((state) => state.participants.length === 1);
    ownerSocket.close();
  });

  test('someone connected to an instance that is killed leaves presence soon after', async () => {
    const realtime = createPostgresRealtime(timing);
    closers.push(() => realtime.close());
    const channel = `test:${crypto.randomUUID()}`;
    const here = () => realtime.presence.list(channel).map((person) => person.userId);

    const child = spawn(
      process.execPath,
      ['src/realtime-postgres.child.ts', channel, 'ghost', 'Ghost'],
      { stdio: 'inherit', env: process.env },
    );
    await until(() => here().includes('ghost'));

    // Killed outright: it never gets to remove its own entries.
    const killedAt = Date.now();
    child.kill('SIGKILL');
    await until(() => !here().includes('ghost'));
    assert.ok(Date.now() - killedAt >= 500, 'The entry should have been kept until it expired');
  });

  test('a clean shutdown removes the instance\'s people at once', async () => {
    const stays = createPostgresRealtime(timing);
    const leaves = createPostgresRealtime(timing);
    closers.push(() => stays.close());
    const channel = `test:${crypto.randomUUID()}`;
    leaves.presence.join(channel, { userId: 'a', name: 'A' });
    stays.presence.join(channel, { userId: 'b', name: 'B' });
    await until(() => stays.presence.list(channel).length === 2);

    await leaves.close();
    await until(() => stays.presence.list(channel).length === 1);
  });

  test('a message too big to send tells the others to reload instead', async () => {
    const sender = createPostgresRealtime(timing);
    const receiver = createPostgresRealtime(timing);
    closers.push(() => sender.close(), () => receiver.close());
    const channel = `test:${crypto.randomUUID()}`;
    const heard: string[] = [];
    receiver.pubsub.subscribe(channel, (message) => heard.push(message));
    await wait(300);

    sender.pubsub.publish(channel, 'hello');
    sender.pubsub.publish(channel, 'x'.repeat(20_000));
    await until(() => heard.length === 2);
    assert.deepEqual(heard, ['hello', 'changed']);
  });

  test('a burst of joins on one instance reaches the others as one reload', async () => {
    const sender = createPostgresRealtime(timing);
    const receiver = createPostgresRealtime(timing);
    closers.push(() => sender.close(), () => receiver.close());
    const channel = `test:${crypto.randomUUID()}`;
    const heard: string[] = [];
    receiver.pubsub.subscribe(channel, (message) => heard.push(message));
    await wait(300);

    for (let i = 0; i < 20; i++) presenceChanged(sender.pubsub, channel);
    await until(() => heard.length === 1);
    await wait(PRESENCE_BATCH_MS * 3);
    assert.deepEqual(heard, ['changed']);
  });

  test('an announcement reaches the other instances', async () => {
    const [announcer, listener] = [createPostgresRealtime(timing), createPostgresRealtime(timing)];
    closers.push(() => announcer.close(), () => listener.close());
    await wait(300);
    let heard = 0;
    onBroadcast('test-topic', () => heard++);

    // Nothing is heard until another instance announces it.
    assert.equal(heard, 0);
    broadcast('test-topic');
    await until(() => heard > 0);
  });

  test('keeps working after the connection to PostgreSQL is lost', async () => {
    const logged: string[] = [];
    const sender = createPostgresRealtime(timing);
    const receiver = createPostgresRealtime({ ...timing, log: (message) => logged.push(message) });
    closers.push(() => sender.close(), () => receiver.close());
    const channel = `test:${crypto.randomUUID()}`;
    const heard: string[] = [];
    receiver.pubsub.subscribe(channel, (message) => heard.push(message));
    await wait(300);

    // Cut every listening connection, as a database restart would.
    await db.execute(
      sql`select pg_terminate_backend(pid) from pg_stat_activity
          where datname = current_database() and query ilike 'listen%'`,
    );
    // Hearing again after the gap tells everyone to reload.
    await until(() => heard.includes('changed'));
    assert.ok(logged.some((message) => message.includes('listening to PostgreSQL again')));

    sender.pubsub.publish(channel, 'after');
    await until(() => heard.includes('after'));
  });
});
