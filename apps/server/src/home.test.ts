// Runs on a real PostgreSQL server (testing-postgres.ts), so that the home
// page is checked with both real-time backends: presence held in this process
// (REALTIME=memory, the apps in testing.ts) and presence shared between
// instances through notifications (REALTIME=postgres), which PGlite cannot take.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import type { HomeInfo, PlanningState } from '@openscrum/shared';
import { createPostgresRealtime } from './realtime/postgres.ts';
import {
  activeOrganisation,
  createOrganisation,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing-postgres.ts';

// Imported once testing-postgres.ts has switched to the test database.
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `check` holds, or fails after `ms`. */
async function until(check: () => Promise<boolean>, ms = 5_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) assert.fail('Gave up waiting');
    await wait(25);
  }
}

const closers: Array<() => Promise<unknown>> = [];
after(async () => {
  for (const close of closers) await close();
});

const home = async (call: Visitor) => {
  const response = await call('GET', '/api/home');
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as HomeInfo;
};

const names = (meetings: { name: string }[]) => meetings.map((meeting) => meeting.name);

/** Starts a meeting at `path` and returns its id. */
async function start(call: Visitor, path: string, name: string, teamId?: string) {
  const response = await call('POST', path, { name, ...(teamId && { teamId }) });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

async function createTeam(call: Visitor, name: string) {
  const response = await call('POST', '/api/teams', { name });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

/** Opens a planning session as `call`, and resolves once they are in it. */
async function enter(call: Visitor, id: string) {
  const socket = await call.connect<PlanningState>(`/ws/planning/${id}`);
  await socket.waitFor(() => true);
  return socket;
}

describe('home', () => {
  test('needs someone signed in to an organisation', async () => {
    assert.equal((await visitor(selfHosted)('GET', '/api/home')).statusCode, 401);
  });

  test('lists the latest meetings of every kind, newest first', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const standup = await start(owner, '/api/standups', 'Daily');
    await start(owner, '/api/planning/sessions', 'Sprint 12 planning');
    await start(owner, '/api/refinements', 'Backlog refinement');
    await start(owner, '/api/retrospectives', 'Sprint 12 retro');
    await start(owner, '/api/health-checks', 'Team health');
    const archived = await start(owner, '/api/refinements', 'Old refinement');
    await owner('POST', `/api/refinements/${archived}/archive`);

    const before = await home(owner);
    assert.deepEqual(before.live, []);
    assert.deepEqual(before.teamIds, []);
    // Archived meetings are put away, so they are left out.
    assert.deepEqual(names(before.recent), [
      'Team health',
      'Sprint 12 retro',
      'Backlog refinement',
      'Sprint 12 planning',
      'Daily',
    ]);
    assert.deepEqual(
      before.recent.map((meeting) => meeting.type),
      ['health-check', 'retrospective', 'refinement', 'planning', 'standup'],
    );
    const retro = before.recent.find((meeting) => meeting.type === 'retrospective')!;
    assert.equal(retro.phase, 'write');
    assert.equal(before.recent.find((meeting) => meeting.type === 'planning')!.phase, null);

    // A stand-up runs for many days: it counts as started on the day it was last opened.
    assert.equal((await owner('GET', `/api/standups/${standup}`)).statusCode, 200);
    assert.equal(names((await home(owner)).recent)[0], 'Daily');
  });

  test('shows only the meetings of the viewer\'s teams and the whole organisation\'s', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    const api = await createTeam(owner, 'API');
    const put = await owner('PUT', `/api/teams/${web}/members/${await userIdOf(member)}`, {});
    assert.equal(put.statusCode < 300, true, put.body);

    await start(owner, '/api/planning/sessions', 'Web planning', web);
    await start(owner, '/api/retrospectives', 'API retro', api);
    await start(owner, '/api/standups', 'Everyone', undefined);

    const forMember = await home(member);
    assert.deepEqual(forMember.teamIds, [web]);
    assert.deepEqual(names(forMember.recent).sort(), ['Everyone', 'Web planning']);

    // The owner is in no team, so sees every meeting.
    assert.deepEqual(names((await home(owner)).recent).sort(), ['API retro', 'Everyone', 'Web planning']);
  });

  test('a meeting someone has open is live, with who is in it and since when', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, '/api/planning/sessions', 'Sprint 12 planning');
    await start(owner, '/api/refinements', 'Backlog refinement');

    const before = Date.now();
    const ownerSocket = await enter(owner, id);
    const memberSocket = await enter(member, id);
    const live = await home(member);
    assert.deepEqual(names(live.live), ['Sprint 12 planning']);
    const [meeting] = live.live;
    assert.equal(meeting!.type, 'planning');
    assert.equal(meeting!.id, id);
    assert.deepEqual(meeting!.participants.map((person) => person.name), ['member', 'owner']);
    const since = new Date(meeting!.liveSince).getTime();
    assert.ok(since >= before - 1_000 && since <= Date.now(), meeting!.liveSince);
    // It is at the top already, so Recent leaves it out.
    assert.deepEqual(names(live.recent), ['Backlog refinement']);

    // Two tabs of one person count once, and it stays live until the last one goes.
    const secondTab = await enter(member, id);
    assert.equal((await home(owner)).live[0]!.participants.length, 2);
    memberSocket.close();
    secondTab.close();
    await until(async () => (await home(owner)).live[0]?.participants.length === 1);
    ownerSocket.close();
    await until(async () => (await home(owner)).live.length === 0);
    assert.deepEqual(names((await home(owner)).recent), ['Backlog refinement', 'Sprint 12 planning']);
  });

  test('a live meeting of another team is not shown', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    const api = await createTeam(owner, 'API');
    await owner('PUT', `/api/teams/${web}/members/${await userIdOf(member)}`, {});
    const theirs = await start(owner, '/api/planning/sessions', 'API planning', api);
    const everyone = await start(owner, '/api/planning/sessions', 'All hands', undefined);

    const sockets = [await enter(owner, theirs), await enter(owner, everyone)];
    assert.deepEqual(names((await home(member)).live), ['All hands']);
    assert.deepEqual(names((await home(owner)).live).sort(), ['API planning', 'All hands']);
    for (const socket of sockets) socket.close();
  });

  test('never shows another organisation\'s meetings', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'First');
    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Second');

    const theirs = await start(first, '/api/planning/sessions', 'First planning');
    await start(second, '/api/planning/sessions', 'Second planning');
    const socket = await enter(first, theirs);

    const forSecond = await home(second);
    assert.deepEqual(forSecond.live, []);
    assert.deepEqual(names(forSecond.recent), ['Second planning']);
    assert.deepEqual(names((await home(first)).live), ['First planning']);
    socket.close();
  });

  test('with presence shared through PostgreSQL, a meeting open on another instance is live', async () => {
    // Short intervals, so the test does not wait the half a minute a real instance would.
    const timing = { url: config.DATABASE_URL, refreshMs: 100, expiryMs: 1_000 };
    const [first, second] = await Promise.all(
      [1, 2].map(async () => {
        const app = await buildApp(createAuth({ multiTenant: false }), {
          logger: false,
          realtime: createPostgresRealtime(timing),
        });
        closers.push(() => app.close());
        return app;
      }),
    );
    const { owner, member } = await organisationWithMember(first!);
    // The member is on the other instance. Signing in there gives a second session.
    const onSecond = visitor(second!);
    await onSecond('POST', '/api/auth/sign-in/email', {
      email: 'member@example.com',
      password: 'correct horse battery',
    });
    await onSecond('POST', '/api/auth/organization/set-active', {
      organizationId: await activeOrganisation(member),
    });

    const id = await start(owner, '/api/planning/sessions', 'Sprint 12 planning');
    const before = Date.now();
    const socket = await enter(onSecond, id);
    await until(async () => (await home(owner)).live.length === 1);
    const [meeting] = (await home(owner)).live;
    assert.deepEqual(meeting!.participants.map((person) => person.name), ['member']);
    const since = new Date(meeting!.liveSince).getTime();
    assert.ok(since >= before - 1_000 && since <= Date.now(), meeting!.liveSince);
    // Each instance answers the same.
    assert.deepEqual(names((await home(onSecond)).live), ['Sprint 12 planning']);

    socket.close();
    await until(async () => (await home(owner)).live.length === 0);
  });
});
