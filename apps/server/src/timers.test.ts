import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  clockOffset,
  timerRemaining,
  type MeetingTimer,
  type TimerKind,
  type TimerState,
} from '@openscrum/shared';
import type { FastifyInstance } from 'fastify';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

/** Where each kind of meeting is started, and where it is deleted. */
const meetings: Record<TimerKind, string> = {
  planning: '/api/planning/sessions',
  retrospective: '/api/retrospectives',
  refinement: '/api/refinements',
  standup: '/api/standups',
  'sprint-review': '/api/sprint-reviews',
};
const kinds = Object.keys(meetings) as TimerKind[];

async function start(call: Visitor, kind: TimerKind) {
  const response = await call('POST', meetings[kind], { name: 'Meeting' });
  assert.equal(response.statusCode, 200);
  return response.json().id as string;
}

const timerPath = (kind: TimerKind, id: string, action = '') => `/api/timers/${kind}/${id}${action}`;

const timerOf = async (call: Visitor, kind: TimerKind, id: string) =>
  (await call('GET', timerPath(kind, id))).json() as TimerState;

const timerRows = async () =>
  (await db.execute(sql`select count(*)::int as count from meeting_timers`))[0]!.count as number;

const minutes = (ms: number | null) => Math.round((ms ?? 0) / 60_000);

describe('the timer maths', () => {
  const running = (endsAt: number): MeetingTimer => ({
    status: 'running',
    endsAt,
    remainingMs: null,
    startedBy: null,
  });

  test('two clients whose clocks are a minute apart show the same time', () => {
    const serverNow = 1_000_000_000_000;
    const timer = running(serverNow + 5 * 60_000);
    // One client is a minute fast, the other a minute slow, and each learns the
    // server's time when a message arrives.
    const fast = serverNow + 60_000;
    const slow = serverNow - 60_000;
    const fastOffset = clockOffset(serverNow, fast);
    const slowOffset = clockOffset(serverNow, slow);
    for (const elapsed of [0, 1_000, 90_000]) {
      const first = timerRemaining(timer, fastOffset, fast + elapsed);
      const second = timerRemaining(timer, slowOffset, slow + elapsed);
      assert.ok(Math.abs(first - second) <= 1000);
      assert.equal(first, 5 * 60_000 - elapsed);
    }
  });

  test('a timer never goes below zero, and a paused one does not move', () => {
    assert.equal(timerRemaining(running(1000), 0, 5000), 0);
    const paused: MeetingTimer = { status: 'paused', endsAt: null, remainingMs: 42_000, startedBy: null };
    assert.equal(timerRemaining(paused, 0, 1), 42_000);
    assert.equal(timerRemaining(paused, 0, 999_999), 42_000);
  });
});

for (const [edition, app] of [
  ['self-hosted', selfHosted],
  ['hosted', hosted],
] satisfies [string, FastifyInstance][]) {
  for (const kind of kinds) {
    describe(`the ${kind} timer (${edition})`, () => {
      test('there is none until someone starts one, and starting it counts down on the server clock', async () => {
        const { owner, member } = await organisationWithMember(app);
        const id = await start(owner, kind);
        const before = await timerOf(member, kind, id);
        assert.equal(before.timer, null);

        const sent = Date.now();
        const started = await member('POST', timerPath(kind, id), { minutes: 5 });
        assert.equal(started.statusCode, 200);
        const { timer, now } = started.json() as TimerState;
        assert.equal(timer!.status, 'running');
        assert.equal(timer!.remainingMs, null);
        assert.ok(Math.abs(timer!.endsAt! - now - 5 * 60_000) < 2000);
        assert.ok(Math.abs(now - sent) < 5000);
        assert.equal(timer!.startedBy, 'member');

        // Reloading shows the same end, and someone else sees it too.
        const reloaded = await timerOf(owner, kind, id);
        assert.equal(reloaded.timer!.endsAt, timer!.endsAt);
      });

      test('pause keeps what was left, resume counts down again, and add a minute works in both states', async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        await owner('POST', timerPath(kind, id), { minutes: 3 });

        const paused = (await owner('POST', timerPath(kind, id, '/pause'))).json() as TimerState;
        assert.equal(paused.timer!.status, 'paused');
        assert.equal(paused.timer!.endsAt, null);
        assert.equal(minutes(paused.timer!.remainingMs), 3);
        const left = paused.timer!.remainingMs!;
        assert.ok(left <= 3 * 60_000);

        // Nothing moves while it is paused.
        const again = await timerOf(owner, kind, id);
        assert.equal(again.timer!.remainingMs, left);
        assert.equal((await owner('POST', timerPath(kind, id, '/pause'))).statusCode, 409);

        const longer = (await owner('POST', timerPath(kind, id, '/add-minute'))).json() as TimerState;
        assert.equal(longer.timer!.status, 'paused');
        assert.equal(longer.timer!.remainingMs, left + 60_000);

        const resumed = (await owner('POST', timerPath(kind, id, '/resume'))).json() as TimerState;
        assert.equal(resumed.timer!.status, 'running');
        assert.equal(resumed.timer!.remainingMs, null);
        assert.ok(Math.abs(resumed.timer!.endsAt! - resumed.now - (left + 60_000)) < 2000);
        assert.equal((await owner('POST', timerPath(kind, id, '/resume'))).statusCode, 409);

        const more = (await owner('POST', timerPath(kind, id, '/add-minute'))).json() as TimerState;
        assert.equal(more.timer!.endsAt, resumed.timer!.endsAt! + 60_000);
      });

      test('add a minute needs a timer, and stop removes it', async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        assert.equal((await owner('POST', timerPath(kind, id, '/add-minute'))).statusCode, 409);
        assert.equal((await owner('POST', timerPath(kind, id, '/pause'))).statusCode, 409);

        await owner('POST', timerPath(kind, id), { minutes: 1 });
        const stopped = (await owner('DELETE', timerPath(kind, id))).json() as TimerState;
        assert.equal(stopped.timer, null);
        assert.equal((await timerOf(owner, kind, id)).timer, null);
        assert.equal(await timerRows(), 0);
        // Stopping with none running is fine.
        assert.equal((await owner('DELETE', timerPath(kind, id))).statusCode, 200);
      });

      test('starting again replaces the timer, and only 1 to 60 whole minutes are accepted', async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        for (const bad of [0, 61, 2.5, -1, '5', null]) {
          assert.equal((await owner('POST', timerPath(kind, id), { minutes: bad })).statusCode, 400);
        }
        assert.equal((await owner('POST', timerPath(kind, id))).statusCode, 400);
        await owner('POST', timerPath(kind, id), { minutes: 60 });
        const replaced = (await owner('POST', timerPath(kind, id), { minutes: 2 })).json() as TimerState;
        assert.equal(minutes(replaced.timer!.endsAt! - replaced.now), 2);
        assert.equal(await timerRows(), 1);

        // A minute cannot be added beyond an hour.
        await owner('POST', timerPath(kind, id), { minutes: 60 });
        const capped = (await owner('POST', timerPath(kind, id, '/add-minute'))).json() as TimerState;
        assert.ok(capped.timer!.endsAt! - capped.now <= 60 * 60_000);
      });

      test('in a facilitated meeting only the facilitator controls it, but everyone sees it', async () => {
        const { owner, member } = await organisationWithMember(app);
        const id = await start(owner, kind);
        // Anyone may use it until facilitation is turned on.
        assert.equal((await member('POST', timerPath(kind, id), { minutes: 1 })).statusCode, 200);
        assert.equal((await owner('POST', `${meetings[kind]}/${id}/facilitated`, { facilitated: true })).statusCode, 204);

        for (const [method, path, body] of [
          ['POST', '', { minutes: 5 }],
          ['POST', '/add-minute', undefined],
          ['POST', '/pause', undefined],
          ['POST', '/resume', undefined],
          ['DELETE', '', undefined],
        ] as const) {
          const refused = await member(method, timerPath(kind, id, path), body);
          assert.equal(refused.statusCode, 403, `${method} ${path}`);
        }
        assert.equal((await timerOf(member, kind, id)).timer!.status, 'running');
        assert.equal((await owner('POST', timerPath(kind, id, '/pause'))).statusCode, 200);
      });

      test('an archived meeting cannot have its timer changed', async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        await owner('POST', timerPath(kind, id), { minutes: 1 });
        assert.equal((await owner('POST', `${meetings[kind]}/${id}/archive`)).statusCode, 204);
        assert.equal((await owner('POST', timerPath(kind, id, '/add-minute'))).statusCode, 409);
        assert.equal((await owner('DELETE', timerPath(kind, id))).statusCode, 409);
        assert.equal((await timerOf(owner, kind, id)).timer!.status, 'running');
      });

      test('another organisation, someone signed out and a made-up meeting get nothing', async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        await owner('POST', timerPath(kind, id), { minutes: 5 });

        const stranger = visitor(hosted);
        await signUp(stranger, 'stranger@example.com');
        await createOrganisation(stranger, 'Other');
        const nowhere = '00000000-0000-4000-8000-000000000000';
        // Hosted strangers are in an organisation of their own; self-hosted ones are signed out.
        const outsider = app === hosted ? stranger : visitor(app);
        const expected = app === hosted ? 404 : 401;
        assert.equal((await outsider('GET', timerPath(kind, id))).statusCode, expected);
        assert.equal((await outsider('POST', timerPath(kind, id), { minutes: 1 })).statusCode, expected);
        assert.equal((await outsider('DELETE', timerPath(kind, id))).statusCode, expected);
        assert.equal((await owner('GET', timerPath(kind, nowhere))).statusCode, 404);
        assert.equal((await owner('GET', timerPath(kind, 'nonsense'))).statusCode, 404);
        assert.equal((await owner('GET', `/api/timers/other/${id}`)).statusCode, 404);
        // A timer is for its own kind of meeting only.
        const other = kinds.find((candidate) => candidate !== kind)!;
        assert.equal((await owner('GET', timerPath(other, id))).statusCode, 404);
        // Signed out, the connection is refused; in another organisation it is dropped at once.
        if (app === hosted) await (await outsider.connect(`/ws/timers/${kind}/${id}`)).closed;
        else await assert.rejects(outsider.connect(`/ws/timers/${kind}/${id}`));
      });

      test('everyone with the meeting open is sent each change, and a new connection gets the current timer', async () => {
        const { owner, member } = await organisationWithMember(app);
        const id = await start(owner, kind);
        const socket = await member.connect<TimerState>(`/ws/timers/${kind}/${id}`);
        await socket.waitFor((state) => state.timer === null);

        await owner('POST', timerPath(kind, id), { minutes: 10 });
        const running = await socket.waitFor((state) => state.timer?.status === 'running');
        assert.equal(minutes(running.timer!.endsAt! - running.now), 10);
        await owner('POST', timerPath(kind, id, '/pause'));
        await socket.waitFor((state) => state.timer?.status === 'paused');
        await owner('POST', timerPath(kind, id, '/add-minute'));
        const longer = await socket.waitFor((state) => minutes(state.timer?.remainingMs ?? 0) === 11);
        assert.equal(longer.timer!.status, 'paused');

        // Someone who joins late, or reconnects, is told what it is now.
        const late = await owner.connect<TimerState>(`/ws/timers/${kind}/${id}`);
        assert.equal((await late.waitFor((state) => state.timer !== null)).timer!.status, 'paused');

        await owner('DELETE', timerPath(kind, id));
        await socket.waitFor((state) => state.timer === null);
        socket.close();
        late.close();
      });

      test('deleting the meeting leaves no timer behind', async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        await owner('POST', timerPath(kind, id), { minutes: 5 });
        const kept = await start(owner, kind);
        await owner('POST', timerPath(kind, kept), { minutes: 5 });
        assert.equal(await timerRows(), 2);

        const socket = await owner.connect<TimerState>(`/ws/timers/${kind}/${id}`);
        assert.equal((await owner('DELETE', `${meetings[kind]}/${id}`)).statusCode, 204);
        assert.equal(await timerRows(), 1);
        assert.equal((await owner('GET', timerPath(kind, id))).statusCode, 404);
        assert.equal((await timerOf(owner, kind, kept)).timer!.status, 'running');
        socket.close();

        // Deleting rows some other way, as retention does, cleans up too.
        await db.execute(sql`delete from planning_sessions`);
        await db.execute(sql`delete from retrospectives`);
        await db.execute(sql`delete from refinements`);
        await db.execute(sql`delete from standups`);
        await db.execute(sql`delete from sprint_reviews`);
        assert.equal(await timerRows(), 0);
      });
    });
  }

  describe(`timers and organisations (${edition})`, () => {
    test('removing an organisation removes its timers', async () => {
      const { owner } = await organisationWithMember(app);
      const id = await start(owner, 'planning');
      await owner('POST', timerPath('planning', id), { minutes: 5 });
      assert.equal(await timerRows(), 1);
      await db.execute(sql`delete from organisations`);
      assert.equal(await timerRows(), 0);
    });

    test('a guest of a planning session sees its timer and cannot change it', async () => {
      const { owner } = await organisationWithMember(app);
      const id = await start(owner, 'planning');
      await owner('POST', `${meetings.planning}/${id}/guest-link`);
      const state = (await owner('GET', `${meetings.planning}/${id}`)).json();
      const guest = visitor(app);
      assert.equal((await guest('POST', `/api/guest/links/${state.guestLink}/join`, { name: 'Gwen' })).statusCode, 200);
      await owner('POST', timerPath('planning', id), { minutes: 5 });

      const seen = await timerOf(guest, 'planning', id);
      assert.equal(seen.timer!.status, 'running');
      const socket = await guest.connect<TimerState>(`/ws/timers/planning/${id}`);
      await socket.waitFor((message) => message.timer?.status === 'running');
      await owner('POST', timerPath('planning', id, '/pause'));
      await socket.waitFor((message) => message.timer?.status === 'paused');
      socket.close();

      for (const [method, path, body] of [
        ['POST', '', { minutes: 1 }],
        ['POST', '/add-minute', undefined],
        ['POST', '/pause', undefined],
        ['POST', '/resume', undefined],
        ['DELETE', '', undefined],
      ] as const) {
        const refused = await guest(method, timerPath('planning', id, path), body);
        assert.ok([401, 403].includes(refused.statusCode), `${method} ${path}`);
      }
      assert.equal((await timerOf(owner, 'planning', id)).timer!.status, 'paused');

      // Guests have no way into other meetings' timers, nor another session's.
      const otherSession = await start(owner, 'planning');
      assert.equal((await guest('GET', timerPath('planning', otherSession))).statusCode, 404);
      const retrospective = await start(owner, 'retrospective');
      assert.equal((await guest('GET', timerPath('retrospective', retrospective))).statusCode, 404);
    });

    for (const kind of ['retrospective', 'refinement'] as const) {
      test(`a guest of a ${kind} sees its timer and cannot change it`, async () => {
        const { owner } = await organisationWithMember(app);
        const id = await start(owner, kind);
        await owner('POST', `${meetings[kind]}/${id}/guest-link`);
        const state = (await owner('GET', `${meetings[kind]}/${id}`)).json();
        const guest = visitor(app);
        assert.equal((await guest('POST', `/api/guest/links/${state.guestLink}/join`, { name: 'Gwen' })).statusCode, 200);
        await owner('POST', timerPath(kind, id), { minutes: 5 });

        assert.equal((await timerOf(guest, kind, id)).timer!.status, 'running');
        const socket = await guest.connect<TimerState>(`/ws/timers/${kind}/${id}`);
        await socket.waitFor((message) => message.timer?.status === 'running');
        await owner('POST', timerPath(kind, id, '/pause'));
        await socket.waitFor((message) => message.timer?.status === 'paused');

        // Even when the meeting is not facilitated, and any member could.
        for (const [method, path, body] of [
          ['POST', '', { minutes: 1 }],
          ['POST', '/add-minute', undefined],
          ['POST', '/pause', undefined],
          ['POST', '/resume', undefined],
          ['DELETE', '', undefined],
        ] as const) {
          const refused = await guest(method, timerPath(kind, id, path), body);
          assert.ok([401, 403].includes(refused.statusCode), `${method} ${path}`);
        }
        assert.equal((await timerOf(owner, kind, id)).timer!.status, 'paused');

        // Turning the link off closes the timer to them too: the next change
        // does not reach them, and ends their connection.
        await owner('DELETE', `${meetings[kind]}/${id}/guest-link`);
        assert.equal((await guest('GET', timerPath(kind, id))).statusCode, 401);
        await owner('POST', timerPath(kind, id, '/resume'));
        await socket.closed;
        await assert.rejects(socket.waitFor((message) => message.timer?.status === 'running'));

        // Nor do they reach another meeting's timer, of their kind or any other.
        const other = await start(owner, kind);
        await owner('POST', `${meetings[kind]}/${other}/guest-link`);
        const otherLink = (await owner('GET', `${meetings[kind]}/${other}`)).json().guestLink;
        await guest('POST', `/api/guest/links/${otherLink}/join`, { name: 'Gwen' });
        assert.equal((await guest('GET', timerPath(kind, id))).statusCode, 404);
        for (const elsewhere of kinds.filter((entry) => entry !== kind)) {
          const meeting = await start(owner, elsewhere);
          assert.ok([401, 404].includes((await guest('GET', timerPath(elsewhere, meeting))).statusCode), elsewhere);
        }
      });
    }
  });
}
