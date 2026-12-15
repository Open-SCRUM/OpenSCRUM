import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DEFAULT_HEALTH_AREAS,
  SESSION_DELETED_CLOSE_CODE,
  type GuestLinkInfo,
  type HealthCheckState,
  type HealthHistory,
  type HealthRating,
  type HealthTrend,
  type MeetingActionsState,
  type MeetingGuestState,
} from '@openscrum/shared';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  outbox,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const { LINK_EXPIRED } = await import('./guests.ts');
const { runAsyncMeetings } = await import('./async-meetings.ts');
const { runRetention } = await import('./retention.ts');
const { webhookDeliveries } = await import('./db/schema.ts');
const { eq } = await import('drizzle-orm');
const { getOrgCrypto } = await import('./org-crypto.ts');

const base = '/api/health-checks';

/** Starts a health check and returns its id. */
async function start(call: Visitor, name = 'Team health check', body: object = {}) {
  const response = await call('POST', base, { name, ...body });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as HealthCheckState & MeetingActionsState;

const act = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${base}/${id}/${path}`, body);

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

/** Someone who joins the organisation of `owner` by invitation. */
async function join(owner: Visitor, email: string) {
  const invitation = (
    await owner('POST', '/api/auth/organization/invite-member', { email, role: 'member' })
  ).json();
  const person = visitor(selfHosted);
  await signUp(person, email, { invitationId: invitation.id });
  await person('POST', '/api/auth/organization/accept-invitation', { invitationId: invitation.id });
  return person;
}

/** Starts voting on a health check made of the default areas. */
async function startVoting(call: Visitor, name?: string, body?: object) {
  const id = await start(call, name, body);
  assert.equal((await act(call, id, 'start')).statusCode, 204);
  return id;
}

type Ballot = Record<string, [HealthRating, HealthTrend?]>;

/** Votes on areas, given by name. */
async function vote(call: Visitor, id: string, ballot: Ballot) {
  const state = await stateFor(call, id);
  for (const [name, [rating, trend]] of Object.entries(ballot)) {
    const area = state.areas.find((entry) => entry.name === name)!;
    const response = await act(call, id, 'votes', { areaId: area.id, rating, trend });
    assert.equal(response.statusCode, 204, response.body);
  }
}

const areaNamed = (state: HealthCheckState, name: string) =>
  state.areas.find((area) => area.name === name)!;

describe('a health check', () => {
  test('starts with the eleven default areas, in setup, and is listed newest first', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await start(owner, 'Q1');
    const id = await start(member, 'Q2');

    const state = await stateFor(owner, id);
    assert.equal(state.phase, 'setup');
    assert.deepEqual(
      state.areas.map((area) => area.name),
      DEFAULT_HEALTH_AREAS.map((area) => area.name),
    );
    assert.equal(state.areas.length, 11);
    assert.ok(state.areas.every((area) => area.green && area.red));
    assert.ok(state.areas.every((area) => area.result === null && area.myRating === null));

    const listed = (await owner('GET', base)).json();
    assert.deepEqual(
      listed.map((entry: { name: string }) => entry.name),
      ['Q2', 'Q1'],
    );
    assert.equal((await owner('POST', base, { name: ' ' })).statusCode, 400);
  });

  test('the creator can remove areas and add their own before voting starts, and nobody else can', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(member);
    const state = await stateFor(member, id);
    assert.equal(state.canSetUp, true);
    assert.equal((await stateFor(owner, id)).canSetUp, true); // an owner is an admin

    const other = await join(owner, 'other@example.com');
    assert.equal((await stateFor(other, id)).canSetUp, false);
    assert.equal((await act(other, id, 'areas', { name: 'Morale' })).statusCode, 403);
    assert.equal((await other('DELETE', `${base}/${id}/areas/${state.areas[0]!.id}`)).statusCode, 403);
    assert.equal((await act(other, id, 'start')).statusCode, 403);

    assert.equal((await member('DELETE', `${base}/${id}/areas/${state.areas[0]!.id}`)).statusCode, 204);
    assert.equal(
      (
        await act(member, id, 'areas', {
          name: 'Morale',
          green: 'We feel great.',
          red: 'We feel awful.',
        })
      ).statusCode,
      204,
    );
    assert.equal((await act(member, id, 'areas', { name: 'morale' })).statusCode, 409);
    assert.equal((await act(member, id, 'areas', { name: '' })).statusCode, 400);

    const changed = await stateFor(other, id);
    assert.equal(changed.areas.length, 11);
    assert.equal(changed.areas.at(-1)!.name, 'Morale');
    assert.equal(changed.areas.at(-1)!.green, 'We feel great.');
    assert.ok(!changed.areas.some((area) => area.name === 'Delivering value'));

    // Once voting has started the areas are fixed.
    assert.equal((await act(member, id, 'start')).statusCode, 204);
    assert.equal((await act(member, id, 'areas', { name: 'Late' })).statusCode, 409);
    assert.equal((await member('DELETE', `${base}/${id}/areas/${changed.areas[0]!.id}`)).statusCode, 409);
    assert.equal((await act(member, id, 'start')).statusCode, 409);
  });

  test('voting cannot start without areas, and votes need voting to be open', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const state = await stateFor(owner, id);
    assert.equal(
      (await act(owner, id, 'votes', { areaId: state.areas[0]!.id, rating: 'red' })).statusCode,
      409,
    );
    for (const area of state.areas) await owner('DELETE', `${base}/${id}/areas/${area.id}`);
    assert.equal((await act(owner, id, 'start')).statusCode, 409);
  });
});

describe('voting and revealing', () => {
  test('votes stay secret until revealed: the server never sends them early', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    await vote(owner, id, { Speed: ['red', 'worse'], Fun: ['green', 'better'] });
    await vote(member, id, { Speed: ['amber'], Fun: ['green'] });

    const memberSocket = await member.connect<HealthCheckState>(`/ws/health-checks/${id}`);
    const early = await memberSocket.waitFor((state) => state.voters === 2);

    for (const view of [await stateFor(owner, id), await stateFor(member, id), early]) {
      assert.equal(view.phase, 'voting');
      assert.equal(view.voters, 2);
      assert.ok(view.areas.every((area) => area.result === null && area.previous === null));
    }
    // You see your own votes, and only yours.
    assert.equal(areaNamed(await stateFor(owner, id), 'Speed').myRating, 'red');
    assert.equal(areaNamed(await stateFor(owner, id), 'Speed').myTrend, 'worse');
    assert.equal(areaNamed(await stateFor(member, id), 'Speed').myRating, 'amber');
    assert.equal(areaNamed(await stateFor(member, id), 'Speed').myTrend, null);
    assert.equal(areaNamed(await stateFor(member, id), 'Teamwork').myRating, null);
    // The summary does not exist yet either.
    assert.equal((await owner('GET', `${base}/${id}/summary`)).statusCode, 409);
    assert.equal((await owner('GET', `${base}/${id}/summary.md`)).statusCode, 409);
    memberSocket.close();
  });

  test('a vote can be changed until the reveal, and not afterwards', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    await vote(owner, id, { Speed: ['red', 'worse'] });
    await vote(owner, id, { Speed: ['green'] });
    const speed = areaNamed(await stateFor(owner, id), 'Speed');
    assert.equal(speed.myRating, 'green');
    assert.equal(speed.myTrend, null);

    assert.equal((await act(owner, id, 'votes', { areaId: speed.id, rating: 'purple' })).statusCode, 400);
    assert.equal(
      (await act(owner, id, 'votes', { areaId: crypto.randomUUID(), rating: 'red' })).statusCode,
      404,
    );
    assert.equal((await act(owner, id, 'reveal')).statusCode, 204);
    assert.equal((await act(owner, id, 'votes', { areaId: speed.id, rating: 'red' })).statusCode, 409);
    assert.equal((await act(owner, id, 'reveal')).statusCode, 409);
  });

  test('revealing shows the spread per area, with the reddest and most disputed areas first', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const third = await join(owner, 'third@example.com');
    const id = await startVoting(owner);
    await vote(owner, id, {
      Speed: ['red', 'worse'],
      Fun: ['green', 'better'],
      Mission: ['green'],
      Support: ['red'],
      Teamwork: ['green'],
    });
    await vote(member, id, {
      Speed: ['red', 'worse'],
      Fun: ['red', 'worse'],
      Mission: ['green'],
      Support: ['amber'],
      Teamwork: ['amber'],
    });
    await vote(third, id, {
      Speed: ['amber', 'worse'],
      Fun: ['green', 'better'],
      Mission: ['green'],
      Support: ['amber'],
      Teamwork: ['green'],
    });

    assert.equal((await act(third, id, 'reveal')).statusCode, 204);
    const state = await stateFor(member, id);
    assert.equal(state.phase, 'discuss');

    const speed = areaNamed(state, 'Speed').result!;
    assert.deepEqual(speed.ratings, { green: 0, amber: 1, red: 2 });
    assert.deepEqual(speed.trends, { better: 0, same: 0, worse: 3 });
    assert.equal(speed.votes, 3);
    // Areas nobody voted on are shown as having no votes.
    assert.equal(areaNamed(state, 'Learning').result!.votes, 0);

    // Most red first (Speed 2, then Fun 1 and Support 1), then the widest
    // disagreement (Fun: green, green, red), then areas with split votes
    // (Teamwork) before those nobody voted on.
    assert.deepEqual(
      state.areas.slice(0, 4).map((area) => area.name),
      ['Speed', 'Fun', 'Support', 'Teamwork'],
    );
    // The first area is the one being discussed.
    assert.equal(state.currentAreaId, state.areas[0]!.id);
  });

  test('no response says who voted what, before or after the reveal', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const ownerId = await userIdOf(owner);
    const memberId = await userIdOf(member);
    const id = await startVoting(owner);
    await vote(owner, id, { Speed: ['red', 'worse'] });
    await vote(member, id, { Speed: ['green', 'better'] });

    const everything = async () => {
      const views = [];
      for (const call of [owner, member]) {
        views.push((await call('GET', `${base}/${id}`)).body);
        const socket = await call.connect<HealthCheckState>(`/ws/health-checks/${id}`);
        views.push(JSON.stringify(await socket.waitFor(() => true)));
        socket.close();
      }
      return views;
    };

    const checkNoVoterIsNamed = async () => {
      for (const body of await everything()) {
        const state = JSON.parse(body) as HealthCheckState;
        // People appear as participants, as the facilitator and among those who
        // can own action items, and nowhere next to a vote.
        const withoutPeople = JSON.stringify({ ...state, participants: [], facilitatorId: null, actionOwners: [] });
        assert.ok(!withoutPeople.includes(ownerId));
        assert.ok(!withoutPeople.includes(memberId));
        assert.ok(!withoutPeople.includes('owner@example.com'));
        assert.ok(!withoutPeople.includes('member@example.com'));
        for (const area of state.areas) {
          assert.deepEqual(
            Object.keys(area).sort(),
            ['green', 'id', 'myRating', 'myTrend', 'name', 'notes', 'previous', 'red', 'result'],
          );
        }
      }
    };
    await checkNoVoterIsNamed();
    await act(owner, id, 'reveal');
    await checkNoVoterIsNamed();

    // Nor does the summary, as text, as the Markdown file or as data.
    await act(owner, id, `areas/${areaNamed(await stateFor(owner, id), 'Speed').id}/notes`, {
      notes: 'Reviews take days.',
    });
    const exports = [
      (await owner('GET', `${base}/${id}/summary`)).body,
      (await owner('GET', `${base}/${id}/summary.md`)).body,
    ];
    for (const body of exports) {
      for (const secret of [ownerId, memberId, 'owner@example.com', 'member@example.com']) {
        assert.ok(!body.includes(secret));
      }
    }
    assert.ok(exports[1]!.includes('Speed'));
  });

  test("a person's votes are kept as totals if they delete their account", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const memberId = await userIdOf(member);
    const id = await startVoting(owner);
    await vote(owner, id, { Speed: ['green'] });
    await vote(member, id, { Speed: ['red'] });

    await db.execute(sql`delete from users where id = ${memberId}`);
    await act(owner, id, 'reveal');
    const speed = areaNamed(await stateFor(owner, id), 'Speed').result!;
    assert.deepEqual(speed.ratings, { green: 1, amber: 0, red: 1 });
  });

  test('changes reach everyone who has the health check open, and the deletion is announced', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const socket = await member.connect<HealthCheckState>(`/ws/health-checks/${id}`);
    await socket.waitFor((state) => state.participants.length === 1);

    await act(owner, id, 'start');
    await socket.waitFor((state) => state.phase === 'voting');
    assert.equal((await owner('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);
  });
});

describe('discussing the areas', () => {
  /** A health check that has been revealed. */
  async function revealed(call: Visitor, body?: object) {
    const id = await startVoting(call, 'Check', body);
    await vote(call, id, { Speed: ['red'] });
    assert.equal((await act(call, id, 'reveal')).statusCode, 204);
    return id;
  }

  test('anyone can choose the area, write notes and add action items', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await revealed(owner);
    const state = await stateFor(member, id);
    const learning = areaNamed(state, 'Learning');

    assert.equal((await act(member, id, 'current-area', { areaId: learning.id })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).currentAreaId, learning.id);
    assert.equal(
      (await act(owner, id, 'current-area', { areaId: crypto.randomUUID() })).statusCode,
      404,
    );

    assert.equal(
      (await act(member, id, `areas/${learning.id}/notes`, { notes: '  Pair more.  ' })).statusCode,
      204,
    );
    assert.equal(areaNamed(await stateFor(owner, id), 'Learning').notes, 'Pair more.');

    const memberId = await userIdOf(member);
    assert.equal(
      (await act(owner, id, `areas/${learning.id}/actions`, { title: 'Book a workshop', ownerId: memberId }))
        .statusCode,
      204,
    );
    assert.equal((await act(owner, id, `areas/${learning.id}/actions`, { title: 'Read a book' })).statusCode, 204);
    assert.equal((await act(owner, id, `areas/${learning.id}/actions`, { title: '' })).statusCode, 400);
    assert.equal(
      (await act(owner, id, `areas/${learning.id}/actions`, { title: 'Bad', ownerId: crypto.randomUUID() }))
        .statusCode,
      400,
    );

    const [workshop, book] = (await stateFor(owner, id)).actions;
    assert.deepEqual(
      [workshop!.title, workshop!.owner?.name, workshop!.done, workshop!.areaId],
      ['Book a workshop', 'member', false, learning.id],
    );
    assert.equal(book!.owner, null);

    assert.equal((await act(member, id, `actions/${book!.id}/owner`, { ownerId: memberId })).statusCode, 204);
    assert.equal((await act(member, id, `actions/${book!.id}/done`, { done: true })).statusCode, 204);
    const after = (await stateFor(owner, id)).actions;
    assert.equal(after[1]!.owner?.name, 'member');
    assert.equal(after[1]!.done, true);
    assert.equal((await act(member, id, `actions/${book!.id}/done`, { done: false })).statusCode, 204);
    assert.equal((await owner('DELETE', `${base}/${id}/actions/${workshop!.id}`)).statusCode, 204);
    assert.equal((await stateFor(owner, id)).actions.length, 1);
    assert.equal((await owner('DELETE', `${base}/${id}/actions/${crypto.randomUUID()}`)).statusCode, 404);
  });

  test('notes and action items wait for the reveal', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    const area = (await stateFor(owner, id)).areas[0]!;
    assert.equal((await act(owner, id, `areas/${area.id}/notes`, { notes: 'x' })).statusCode, 409);
    assert.equal((await act(owner, id, `areas/${area.id}/actions`, { title: 'x' })).statusCode, 409);
    assert.equal((await act(owner, id, 'current-area', { areaId: area.id })).statusCode, 409);
  });

  test('an action item whose owner has gone has no owner, and the vote is not lost', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await revealed(owner);
    const area = (await stateFor(owner, id)).areas[0]!;
    await act(owner, id, `areas/${area.id}/actions`, { title: 'Fix it', ownerId: await userIdOf(member) });
    await db.execute(sql`delete from users where id = ${await userIdOf(member)}`);
    const [item] = (await stateFor(owner, id)).actions;
    assert.equal(item!.title, 'Fix it');
    assert.equal(item!.owner, null);
  });
});

describe('facilitating a health check', () => {
  test('whoever starts it is its facilitator, and it is not facilitated by default', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(member);
    const state = await stateFor(owner, id);
    assert.equal(state.facilitated, false);
    assert.equal(state.canFacilitate, true);
    assert.equal(state.facilitatorId, await userIdOf(member));
    assert.equal(state.canTakeOver, true);
    assert.equal((await stateFor(member, id)).canTakeOver, false);
  });

  test('in a facilitated health check only the facilitator reveals and chooses the area', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await act(owner, id, 'facilitated', { facilitated: true })).statusCode, 204);
    await act(owner, id, 'start');
    await vote(member, id, { Speed: ['red'] });

    // The member votes like everyone, but cannot reveal.
    assert.equal((await stateFor(member, id)).canFacilitate, false);
    assert.equal((await act(member, id, 'reveal')).statusCode, 403);
    assert.equal((await stateFor(member, id)).phase, 'voting');
    assert.equal((await act(owner, id, 'reveal')).statusCode, 204);

    const area = (await stateFor(owner, id)).areas[3]!;
    assert.equal((await act(member, id, 'current-area', { areaId: area.id })).statusCode, 403);
    assert.equal((await act(owner, id, 'current-area', { areaId: area.id })).statusCode, 204);
    // Notes and action items stay open to everyone.
    assert.equal((await act(member, id, `areas/${area.id}/notes`, { notes: 'Hello' })).statusCode, 204);
  });

  test('the facilitator can hand over; an admin can take over; others cannot', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const other = await join(owner, 'other@example.com');
    const id = await start(member);
    await act(member, id, 'facilitated', { facilitated: true });

    assert.equal((await act(other, id, 'facilitated', { facilitated: false })).statusCode, 403);
    assert.equal((await act(other, id, 'facilitator', { userId: await userIdOf(other) })).statusCode, 403);
    assert.equal((await act(member, id, 'facilitator', { userId: crypto.randomUUID() })).statusCode, 404);
    assert.equal((await act(member, id, 'facilitator', { userId: await userIdOf(other) })).statusCode, 204);
    assert.equal((await stateFor(other, id)).canFacilitate, true);
    assert.equal((await stateFor(member, id)).canFacilitate, false);

    assert.equal((await act(owner, id, 'facilitator', { userId: await userIdOf(owner) })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).facilitatorId, await userIdOf(owner));
    assert.equal((await act(owner, id, 'facilitated', { facilitated: false })).statusCode, 204);
  });
});

describe('managing health checks', () => {
  const names = async (call: Visitor, query = '') =>
    (await call('GET', `${base}${query}`)).json().map((entry: { name: string }) => entry.name);

  test('anyone in the organisation can rename a health check', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await act(member, id, 'name', { name: '  Q4 check  ' })).statusCode, 204);
    assert.deepEqual(await names(owner), ['Q4 check']);
    assert.equal((await act(member, id, 'name', { name: '' })).statusCode, 400);
  });

  test('an archived health check leaves the main list and is read-only until restored', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    await start(owner, 'Another');

    assert.equal((await act(member, id, 'archive')).statusCode, 204);
    assert.deepEqual(await names(owner), ['Another']);
    assert.deepEqual(await names(owner, '?archived=true'), ['Team health check']);

    const state = await stateFor(member, id);
    assert.equal(state.archived, true);
    const area = state.areas[0]!;
    assert.equal((await act(member, id, 'votes', { areaId: area.id, rating: 'red' })).statusCode, 409);
    assert.equal((await act(member, id, 'name', { name: 'Renamed' })).statusCode, 409);
    assert.equal((await act(member, id, 'reveal')).statusCode, 409);

    assert.equal((await act(member, id, 'restore')).statusCode, 204);
    assert.equal((await stateFor(member, id)).archived, false);
    assert.equal((await act(member, id, 'votes', { areaId: area.id, rating: 'red' })).statusCode, 204);
  });

  test('only whoever started it, an owner or an admin can delete a health check', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const other = await join(owner, 'other@example.com');
    const id = await start(member);

    assert.equal((await stateFor(member, id)).canDelete, true);
    assert.equal((await stateFor(other, id)).canDelete, false);
    assert.equal((await other('DELETE', `${base}/${id}`)).statusCode, 403);
    assert.equal((await member('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal((await member('GET', `${base}/${id}`)).statusCode, 404);

    const second = await start(member);
    assert.equal((await owner('DELETE', `${base}/${second}`)).statusCode, 204);
    assert.deepEqual(await names(owner), []);
    assert.equal((await owner('DELETE', `${base}/${crypto.randomUUID()}`)).statusCode, 404);
  });

  test('a health check and everything in it belongs to one organisation', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    const area = (await stateFor(owner, id)).areas[0]!;
    await vote(owner, id, { Speed: ['red'] });

    // Someone from another organisation sees none of it.
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    const strangersCheck = await start(stranger, 'Theirs');

    assert.deepEqual(await names(stranger), ['Theirs']);
    assert.deepEqual(await names(owner), ['Team health check']);
    assert.equal((await stranger('GET', `${base}/${id}`)).statusCode, 404);
    assert.equal((await stranger('GET', `${base}/${id}/summary`)).statusCode, 404);
    assert.equal((await stranger('GET', `${base}/${id}/summary.md`)).statusCode, 404);
    assert.equal((await act(stranger, id, 'name', { name: 'Mine now' })).statusCode, 404);
    assert.equal((await act(stranger, id, 'votes', { areaId: area.id, rating: 'red' })).statusCode, 404);
    assert.equal((await act(stranger, id, 'reveal')).statusCode, 404);
    assert.equal((await act(stranger, id, 'archive')).statusCode, 404);
    assert.equal((await stranger('DELETE', `${base}/${id}`)).statusCode, 404);
    const socket = await stranger.connect(`/ws/health-checks/${id}`);
    await socket.closed;
    // Nor can their own health check use this one's areas.
    await act(stranger, strangersCheck, 'start');
    assert.equal(
      (await act(stranger, strangersCheck, 'votes', { areaId: area.id, rating: 'red' })).statusCode,
      404,
    );
    // And a person who is not signed in sees nothing.
    assert.equal((await visitor(selfHosted)('GET', base)).statusCode, 401);

    const stored = (await db.execute(
      sql`select organization_id from health_check_votes`,
    )) as unknown as { organization_id: string }[];
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.organization_id, await activeOrganisation(owner));
  });
});

describe('teams, trends and history', () => {
  const createTeam = async (call: Visitor, name: string) => {
    const response = await call('POST', '/api/teams', { name });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().id as string;
  };

  /** Runs a whole health check for a team: everyone votes the same, and it is revealed. */
  async function held(call: Visitor, name: string, teamId: string | null, ballot: Ballot) {
    const id = await startVoting(call, name, teamId ? { teamId } : {});
    await vote(call, id, ballot);
    assert.equal((await act(call, id, 'reveal')).statusCode, 204);
    return id;
  }

  test('a health check is started in a team, listed by team, and moved between teams', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    const api = await createTeam(owner, 'API');
    await start(member, 'Web check', { teamId: web });
    await start(member, 'API check', { teamId: api });
    const everyone = await start(member, 'Everyone');

    const names = async (query: string) =>
      (await owner('GET', `${base}?${query}`)).json().map((entry: { name: string }) => entry.name);
    assert.deepEqual(await names(`team=${web}`), ['Web check']);
    assert.deepEqual((await names('')).sort(), ['API check', 'Everyone', 'Web check']);
    assert.equal((await stateFor(owner, everyone)).teamId, null);

    assert.equal((await act(member, everyone, 'team', { teamId: api })).statusCode, 204);
    assert.deepEqual((await names(`team=${api}`)).sort(), ['API check', 'Everyone']);
    assert.equal((await act(member, everyone, 'team', { teamId: null })).statusCode, 204);
    assert.equal((await act(member, everyone, 'team', { teamId: crypto.randomUUID() })).statusCode, 400);
    assert.equal(
      (await owner('POST', base, { name: 'Bad', teamId: crypto.randomUUID() })).statusCode,
      400,
    );
  });

  test("a health check shows the previous one of the same team next to this one's result", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    const api = await createTeam(owner, 'API');

    // Web's earlier health check, an API one in between, and one for everyone.
    await held(owner, 'Web, March', web, { Speed: ['red'], Fun: ['green'] });
    await held(owner, 'API, April', api, { Speed: ['green'], Fun: ['green'] });
    await held(owner, 'Everyone, May', null, { Speed: ['amber'], Fun: ['amber'] });
    // One that was never revealed does not count.
    const unfinished = await startVoting(owner, 'Web, abandoned', { teamId: web });
    await vote(owner, unfinished, { Speed: ['green'] });

    const current = await held(owner, 'Web, June', web, { Speed: ['amber'], Fun: ['green'] });
    const state = await stateFor(owner, current);

    assert.equal(state.previousCheck?.name, 'Web, March');
    assert.deepEqual(areaNamed(state, 'Speed').previous?.ratings, { green: 0, amber: 0, red: 1 });
    assert.deepEqual(areaNamed(state, 'Speed').result?.ratings, { green: 0, amber: 1, red: 0 });
    assert.deepEqual(areaNamed(state, 'Fun').previous?.ratings, { green: 1, amber: 0, red: 0 });

    // The organisation-wide health check looks back at the earlier organisation-wide one only.
    const wide = await held(owner, 'Everyone, July', null, { Speed: ['green'] });
    const wideState = await stateFor(owner, wide);
    assert.equal(wideState.previousCheck?.name, 'Everyone, May');
    assert.deepEqual(areaNamed(wideState, 'Speed').previous?.ratings, { green: 0, amber: 1, red: 0 });

    // The team's first one has nothing to compare with.
    const first = (await owner('GET', `${base}?team=${web}`)).json().find(
      (entry: { name: string }) => entry.name === 'Web, March',
    ).id;
    const firstState = await stateFor(owner, first);
    assert.equal(firstState.previousCheck, null);
    assert.ok(firstState.areas.every((area) => area.previous === null));
  });

  test('an area added to one health check is compared by name, and missing from the other it has no previous', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    const earlier = await start(owner, 'Earlier', { teamId: web });
    await act(owner, earlier, 'areas', { name: 'Morale' });
    await act(owner, earlier, 'start');
    await vote(owner, earlier, { Morale: ['red'], Speed: ['red'] });
    await act(owner, earlier, 'reveal');

    const later = await start(owner, 'Later', { teamId: web });
    await act(owner, later, 'areas', { name: 'Culture' });
    await act(owner, later, 'start');
    await vote(owner, later, { Culture: ['green'], Speed: ['green'] });
    await act(owner, later, 'reveal');

    const state = await stateFor(owner, later);
    assert.deepEqual(areaNamed(state, 'Speed').previous?.ratings, { green: 0, amber: 0, red: 1 });
    assert.equal(areaNamed(state, 'Culture').previous, null);
    assert.equal(state.areas.some((area) => area.name === 'Morale'), false);
  });

  test("the history shows each area over a team's revealed health checks, oldest first", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    await held(owner, 'March', web, { Speed: ['red', 'worse'] });
    await held(owner, 'April', web, { Speed: ['amber'] });
    await held(owner, 'Other team', await createTeam(owner, 'API'), { Speed: ['green'] });
    await startVoting(owner, 'Not revealed', { teamId: web });
    await held(owner, 'May', web, { Speed: ['green', 'better'] });

    const history = (await owner('GET', `${base}/history?team=${web}`)).json() as HealthHistory;
    assert.deepEqual(
      history.checks.map((check) => check.name),
      ['March', 'April', 'May'],
    );
    const speed = history.areas.find((area) => area.name === 'Speed')!;
    assert.deepEqual(
      speed.results.map((result) => result && Object.entries(result.ratings).find(([, n]) => n)?.[0]),
      ['red', 'amber', 'green'],
    );
    assert.equal(history.areas.length, 11);

    // Without a team it is the organisation-wide health checks, and none here.
    assert.deepEqual(((await owner('GET', `${base}/history`)).json() as HealthHistory).checks, []);
    assert.equal((await owner('GET', `${base}/history?team=${crypto.randomUUID()}`)).statusCode, 400);
    assert.equal((await visitor(selfHosted)('GET', `${base}/history`)).statusCode, 401);
  });

  test("another organisation's team cannot be asked about", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    const theirs = await createTeam(stranger, 'Theirs');
    await held(stranger, 'Their check', theirs, { Speed: ['red'] });

    assert.equal((await owner('GET', `${base}/history?team=${theirs}`)).statusCode, 400);
    assert.equal((await owner('POST', base, { name: 'x', teamId: theirs })).statusCode, 400);
    assert.equal((await owner('GET', `${base}?team=${theirs}`)).json().length, 0);
  });
});

describe('the summary of a health check', () => {
  test('lists each area with its result, last time, notes and the action items, as text and Markdown', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const web = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    // An action item's owner is someone in its team.
    await owner('PUT', `/api/teams/${web}/members/${await userIdOf(owner)}`, {});

    const before = await startVoting(owner, 'March', { teamId: web });
    await vote(owner, before, { Speed: ['red'] });
    await act(owner, before, 'reveal');

    const id = await startVoting(owner, 'April *check*', { teamId: web });
    await vote(owner, id, { Speed: ['amber', 'worse'], Fun: ['green'] });
    await act(owner, id, 'reveal');
    const speed = areaNamed(await stateFor(owner, id), 'Speed');
    await act(owner, id, `areas/${speed.id}/notes`, { notes: 'Reviews take days.' });
    await act(owner, id, `areas/${speed.id}/actions`, {
      title: 'Review within a day',
      ownerId: await userIdOf(owner),
    });

    const summary = (await owner('GET', `${base}/${id}/summary`)).json();
    assert.equal(summary.name, 'April *check*');
    assert.match(summary.text, /^April \*check\* – team health check\n/);
    assert.match(summary.text, /• Speed: Amber \(0 green, 1 amber, 0 red\), getting worse/);
    assert.match(summary.text, /Last time: Red \(0 green, 0 amber, 1 red\)/);
    assert.match(summary.text, /Notes: Reviews take days\./);
    assert.match(summary.text, /• Review within a day \[Speed\] \(not done, owner\)/);

    const file = await owner('GET', `${base}/${id}/summary.md`);
    assert.equal(file.statusCode, 200);
    assert.match(file.headers['content-type'] as string, /text\/markdown/);
    assert.match(file.headers['content-disposition'] as string, /attachment; filename="April-check-health-check\.md"/);
    assert.match(file.body, /^# April \\\*check\\\* – team health check/);
    assert.match(file.body, /\| Speed \| Amber \(0 green, 1 amber, 0 red\), getting worse \| Red \(0 green, 0 amber, 1 red\) \|/);
    assert.match(file.body, /## Action items\n\n- Speed: Review within a day \(not done, owner\)/);
  });

  test('is written in the language the person chose, built-in areas included', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await member('POST', '/api/auth/update-user', { locale: 'de' });
    const id = await startVoting(owner, 'April');
    await vote(owner, id, { Speed: ['amber', 'worse'] });
    await act(owner, id, 'reveal');
    const speed = areaNamed(await stateFor(owner, id), 'Speed');
    await act(owner, id, `areas/${speed.id}/actions`, { title: 'Review within a day' });

    const summary = (await member('GET', `${base}/${id}/summary`)).json();
    assert.match(summary.text, /^April – Team-Health-Check\n/);
    assert.match(summary.text, /• Geschwindigkeit: Gelb \(0 grün, 1 gelb, 0 rot\), wird schlechter/);
    assert.match(summary.text, /• Spaß: Keine Stimmen \(0 grün, 0 gelb, 0 rot\)/);
    assert.match(summary.text, /Aktionspunkte:\n• Review within a day \[Geschwindigkeit\] \(nicht erledigt\)/);
    // The data stays as it is stored, for the web app to translate itself.
    assert.ok(summary.areas.some((area: { name: string }) => area.name === 'Speed'));

    const file = (await member('GET', `${base}/${id}/summary.md`)).body;
    assert.match(file, /^# April – Team-Health-Check\n\n\| Bereich \| Ergebnis \| Letztes Mal \|\n/);
    assert.match(file, /\| Geschwindigkeit \| Gelb \(0 grün, 1 gelb, 0 rot\), wird schlechter \| – \|/);
    assert.match(file, /## Aktionspunkte\n\n- Geschwindigkeit: Review within a day \(nicht erledigt\)/);
  });
});

describe('deleting old health checks', () => {
  const count = async (table: string) =>
    (await db.execute(sql.raw(`select count(*)::int as count from ${table}`)))[0]!.count as number;

  async function oldHealthCheck(skeleton: boolean) {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    await vote(owner, id, { Speed: ['red'] });
    await act(owner, id, 'reveal');
    const area = areaNamed(await stateFor(owner, id), 'Speed');
    await act(owner, id, `areas/${area.id}/actions`, { title: 'Fix' });
    // Done: an open one would be kept for the team's action list (see retention.test.ts).
    const [fix] = (await stateFor(owner, id)).actions;
    await act(owner, id, `actions/${fix!.id}/done`, { done: true });
    await db.execute(sql`update health_checks set created_at = created_at - interval '100 days',
      revealed_at = revealed_at - interval '100 days'`);
    await db.execute(sql`update health_check_actions set created_at = created_at - interval '100 days',
      done_at = done_at - interval '100 days'`);
    await owner('PUT', '/api/retention', { enabled: true, days: 90, keepSkeleton: skeleton });
    return { owner, id };
  }

  test('removes the health check with its areas, votes and action items', async () => {
    const { owner } = await oldHealthCheck(false);
    await runRetention();
    for (const table of ['health_checks', 'health_check_areas', 'health_check_votes', 'health_check_actions']) {
      assert.equal(await count(table), 0, table);
    }
    assert.deepEqual((await owner('GET', base)).json(), []);
  });

  test('can keep just the name and date', async () => {
    const { owner, id } = await oldHealthCheck(true);
    await runRetention();
    assert.equal(await count('health_checks'), 1);
    for (const table of ['health_check_areas', 'health_check_votes', 'health_check_actions']) {
      assert.equal(await count(table), 0, table);
    }
    assert.equal(await count('retention_skeletons'), 1);
    assert.equal((await stateFor(owner, id)).areas.length, 0);
  });

  test('keeps one that was changed recently', async () => {
    const { owner } = await oldHealthCheck(false);
    await start(owner, 'New one');
    await runRetention();
    assert.equal(await count('health_checks'), 1);
  });
});

// ── Guests ──────────────────────────────────────────────────────────────────

type GuestView = HealthCheckState & MeetingGuestState;

const guestViewOf = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as GuestView;

const joinLink = (call: Visitor, link: string, name = 'Gwen') =>
  call('POST', `/api/guest/links/${link}/join`, { name });

const guestRows = async () =>
  (await db.execute(sql`select count(*)::int as count from health_check_guests`))[0]!.count as number;

/** An owner, a member and a guest who has joined the owner's health check, which is open for voting. */
async function guestInHealthCheck(name?: string) {
  const { owner, member } = await organisationWithMember(selfHosted);
  const id = await startVoting(owner, name);
  assert.equal((await act(owner, id, 'guest-link')).statusCode, 204);
  const link = (await guestViewOf(owner, id)).guestLink!;
  const guest = visitor(selfHosted);
  assert.equal((await joinLink(guest, link)).statusCode, 200);
  return { owner, member, guest, id, link };
}

describe('guests in a health check', () => {
  test('someone with the link joins with a name and votes, as secretly as anyone', async () => {
    const { owner, member, guest, id, link } = await guestInHealthCheck();
    const info = (await visitor(selfHosted)('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo;
    assert.deepEqual(info, {
      kind: 'health-check',
      sessionName: 'Team health check',
      organisationName: 'Acme',
      joined: null,
    });

    const seen = await guestViewOf(guest, id);
    assert.equal(seen.viewerIsGuest, true);
    assert.equal(seen.canFacilitate, false);
    assert.equal(seen.canSetUp, false);
    assert.equal(seen.canDelete, false);
    assert.equal(seen.canManageGuests, false);
    assert.equal(seen.guestLink, null);
    const [speed, fun] = [DEFAULT_HEALTH_AREAS[0]!.name, DEFAULT_HEALTH_AREAS[1]!.name];

    await vote(guest, id, { [speed]: ['red', 'worse'], [fun]: ['green'] });
    await vote(member, id, { [speed]: ['green'] });
    // Voting again replaces the vote.
    await vote(guest, id, { [speed]: ['amber', 'worse'] });
    const mine = (await guestViewOf(guest, id)).areas.find((area) => area.name === speed)!;
    assert.equal(mine.myRating, 'amber');
    assert.equal(mine.myTrend, 'worse');
    // Before the reveal, nobody sees anyone else's vote, only how many have voted.
    const before = await guestViewOf(owner, id);
    assert.equal(before.voters, 2);
    assert.ok(before.areas.every((area) => area.result === null && area.myRating === null));
    assert.ok((await guestViewOf(guest, id)).areas.every((area) => area.result === null));

    await act(owner, id, 'reveal');
    // The results count the guest's vote, and say nothing of who cast which.
    for (const call of [owner, member, guest]) {
      const area = (await guestViewOf(call, id)).areas.find((entry) => entry.name === speed)!;
      assert.deepEqual(area.result, {
        ratings: { green: 1, amber: 1, red: 0 },
        trends: { better: 0, same: 0, worse: 1 },
        votes: 2,
      });
    }
    // The guest's votes are kept as theirs, so that voting again replaces them,
    // but nothing anyone is sent carries who they are.
    const votes = await db.execute(sql`select guest_id from health_check_votes where guest_id is not null`);
    assert.equal(votes.length, 2);
    for (const call of [owner, member, guest]) {
      const state = (await call('GET', `${base}/${id}`)).json() as GuestView;
      // The guest is told their own id, as `guestId`, and it is nowhere else.
      assert.equal(state.guestId, call === guest ? votes[0]!.guest_id : null);
      assert.ok(!JSON.stringify({ ...state, guestId: null }).includes(String(votes[0]!.guest_id)));
    }
    assert.doesNotMatch((await owner('GET', `${base}/${id}/summary`)).body, /Gwen/);
  });

  test('a guest’s votes are never tied to them, even while they are here', async () => {
    const { owner, guest, id } = await guestInHealthCheck();
    const ownerSocket = await owner.connect<GuestView>(`/ws/health-checks/${id}`);
    const guestSocket = await guest.connect<GuestView>(`/ws/health-checks/${id}`);
    const here = await ownerSocket.waitFor((state) => state.participants.length === 2);
    const guestId = here.participants.find((person) => person.name === 'Gwen')!.userId;
    // Guests are marked as guests among the people here.
    assert.deepEqual(here.guestIds, [guestId]);

    await vote(guest, id, { [DEFAULT_HEALTH_AREAS[0]!.name]: ['red'] });
    await act(owner, id, 'reveal');
    const revealed = await ownerSocket.waitFor((state) => state.phase === 'discuss');
    // The guest's id is only ever among the people here: no vote carries it.
    const withoutPeople = { ...revealed, participants: [], guestIds: [] };
    assert.ok(!JSON.stringify(withoutPeople).includes(guestId));
    await guestSocket.waitFor((state) => state.phase === 'discuss');
    ownerSocket.close();
    guestSocket.close();
  });

  test('a guest’s secret votes count once, however they leave and come back', async () => {
    const { owner, member, guest, id, link } = await guestInHealthCheck();
    const speed = DEFAULT_HEALTH_AREAS[0]!.name;
    await vote(guest, id, { [speed]: ['red'] });

    // Their time runs out mid-vote, and they come back by the same link: a
    // guest anew, with no votes of their own, so the old one goes.
    await db.execute(sql`update health_check_guests set expires_at = now() - interval '1 second'`);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(guest, link)).statusCode, 200);
    assert.equal((await guestViewOf(guest, id)).areas.find((area) => area.name === speed)!.myRating, null);
    await vote(guest, id, { [speed]: ['amber'] });
    await vote(member, id, { [speed]: ['green'] });
    assert.equal((await stateFor(owner, id)).voters, 2);

    // Someone else joins and votes, then the link is replaced: both guests are
    // out, with their votes, and the first comes back by the new link.
    const other = visitor(selfHosted);
    await joinLink(other, link);
    await vote(other, id, { [speed]: ['red'] });
    assert.equal((await stateFor(owner, id)).voters, 3);
    await act(owner, id, 'guest-link');
    assert.equal((await stateFor(owner, id)).voters, 1);
    await joinLink(guest, (await guestViewOf(owner, id)).guestLink!);
    await vote(guest, id, { [speed]: ['amber'] });
    assert.equal((await stateFor(owner, id)).voters, 2);

    // Revealed: the member's vote and the guest's last one, and no one's name on either.
    await act(owner, id, 'reveal');
    const area = (await stateFor(owner, id)).areas.find((entry) => entry.name === speed)!;
    assert.deepEqual(area.result!.ratings, { green: 1, amber: 1, red: 0 });
    assert.equal(area.result!.votes, 2);
  });

  test('a guest writes the notes, and does nothing the host does', async () => {
    const { owner, guest, id } = await guestInHealthCheck();
    const other = await start(owner, 'Secret health check');
    const area = (await stateFor(owner, id)).areas[0]!.id;

    // Notes are for once the votes are revealed, for guests as for everyone.
    assert.equal((await act(guest, id, `areas/${area}/notes`, { notes: 'Too early' })).statusCode, 409);
    await act(owner, id, 'reveal');
    assert.equal((await act(guest, id, `areas/${area}/notes`, { notes: 'Builds are slow.' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).areas.find((entry) => entry.id === area)!.notes, 'Builds are slow.');

    assert.equal((await guest('GET', `${base}/${other}`)).statusCode, 404);
    await (await guest.connect(`/ws/health-checks/${other}`)).closed;
    const refused: [string, string, object?][] = [
      ['GET', base],
      ['POST', base, { name: 'Mine' }],
      ['GET', `${base}/history`],
      ['GET', `${base}/${id}/summary`],
      ['GET', `${base}/${id}/summary.md`],
      ['POST', `${base}/${id}/name`, { name: 'Mine now' }],
      ['POST', `${base}/${id}/team`, { teamId: null }],
      ['POST', `${base}/${id}/facilitated`, { facilitated: true }],
      ['POST', `${base}/${id}/facilitator`, { userId: crypto.randomUUID() }],
      ['POST', `${base}/${id}/archive`],
      ['POST', `${base}/${id}/restore`],
      ['DELETE', `${base}/${id}`],
      ['POST', `${base}/${id}/areas`, { name: 'Sneaky', green: '', red: '' }],
      ['DELETE', `${base}/${id}/areas/${area}`],
      ['POST', `${base}/${id}/start`],
      ['POST', `${base}/${id}/reveal`],
      ['POST', `${base}/${id}/current-area`, { areaId: area }],
      ['POST', `${base}/${id}/actions/${area}/owner`, { ownerId: null }],
      ['POST', `${base}/${id}/actions/${area}/done`, { done: true }],
      ['POST', `${base}/${id}/actions/${area}/send`, { provider: 'linear' }],
      ['POST', `${base}/${id}/send-all`, { provider: 'linear' }],
      ['POST', `${base}/${id}/send-destination`, { provider: 'linear', destination: { projectId: 'x', projectName: 'x' } }],
      ['DELETE', `${base}/${id}/actions/${area}`],
      // The team's action list is the members'.
      ['GET', '/api/action-items'],
      ['GET', `/api/action-items?kind=health-check&meeting=${id}`],
      ['POST', `/api/action-items/health-check/${area}`, { status: 'done' }],
      ['POST', `${base}/${id}/guest-link`],
      ['DELETE', `${base}/${id}/guest-link`],
      ['GET', '/api/planning/sessions'],
      ['GET', `/api/retrospectives/${id}`],
      ['GET', `/api/refinements/${id}`],
      ['GET', '/api/auth/organization/list-members'],
    ];
    for (const [method, path, body] of refused) {
      const response = await guest(method as 'GET', path, body);
      assert.ok(
        response.statusCode === 401 || response.statusCode === 404,
        `${method} ${path} answered a guest with ${response.statusCode}`,
      );
      assert.doesNotMatch(response.body, /Secret health check|member@example\.com/);
    }
    const state = await guestViewOf(owner, id);
    assert.equal(state.name, 'Team health check');
    assert.equal(state.areas.length, DEFAULT_HEALTH_AREAS.length);
    assert.deepEqual(state.actions, []);
    assert.equal(state.archived, false);
    assert.ok(state.guestLink);

    // A guest can add an action item, which nobody owns until a member says who does.
    assert.equal((await act(guest, id, `areas/${area}/actions`, { title: 'Speed up the build' })).statusCode, 204);
    const memberId = (await stateFor(owner, id)).actionOwners[0]!.userId;
    assert.equal(
      (await act(guest, id, `areas/${area}/actions`, { title: 'Theirs', ownerId: memberId })).statusCode,
      403,
    );
    const added = (await guestViewOf(guest, id)) as GuestView & MeetingActionsState;
    assert.deepEqual(
      added.actionItems.map((item) => [item.title, item.owner]),
      [['Speed up the build', null]],
    );
    // A guest sees no one to give it to, and none of the team's other items.
    assert.deepEqual([added.actionOwners, added.teamActions, added.sendTo], [[], [], []]);
  });

  test('a guest sees nothing of the team’s earlier health checks', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const earlier = await startVoting(owner, 'Last quarter');
    await vote(owner, earlier, { [DEFAULT_HEALTH_AREAS[0]!.name]: ['red'] });
    await act(owner, earlier, 'reveal');
    const id = await startVoting(owner, 'This quarter');
    await act(owner, id, 'guest-link');
    const guest = visitor(selfHosted);
    await joinLink(guest, (await guestViewOf(owner, id)).guestLink!);
    await act(owner, id, 'reveal');

    assert.equal((await stateFor(owner, id)).previousCheck?.name, 'Last quarter');
    const seen = await guestViewOf(guest, id);
    assert.equal(seen.previousCheck, null);
    assert.ok(seen.areas.every((area) => area.previous === null));
    assert.doesNotMatch(JSON.stringify(seen), /Last quarter/);
  });

  test('turning the link off or archiving removes the guests; revealed votes stay, with no one’s name on them', async () => {
    const { owner, member, guest, id, link } = await guestInHealthCheck();
    const speedOf = async () =>
      (await stateFor(owner, id)).areas.find((area) => area.name === DEFAULT_HEALTH_AREAS[0]!.name)!;
    await vote(guest, id, { [DEFAULT_HEALTH_AREAS[0]!.name]: ['red'] });
    await vote(member, id, { [DEFAULT_HEALTH_AREAS[0]!.name]: ['green'] });
    const socket = await guest.connect<GuestView>(`/ws/health-checks/${id}`);
    await socket.waitFor(() => true);

    // Turned off while voting is open: the guest is out, and so is their
    // vote, so that joining again by a new link does not count it twice.
    assert.equal((await owner('DELETE', `${base}/${id}/guest-link`)).statusCode, 204);
    await socket.closed;
    assert.equal(await guestRows(), 0);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404);
    assert.equal((await stateFor(owner, id)).voters, 1);

    // A guest who votes and is still there at the reveal is in the results,
    // and stays in them when the link is replaced afterwards.
    await act(owner, id, 'guest-link');
    const later = visitor(selfHosted);
    await joinLink(later, (await guestViewOf(owner, id)).guestLink!);
    await vote(later, id, { [DEFAULT_HEALTH_AREAS[0]!.name]: ['red'] });
    await act(owner, id, 'reveal');
    assert.deepEqual((await speedOf()).result!.ratings, { green: 1, amber: 0, red: 1 });
    await act(owner, id, 'guest-link');
    assert.deepEqual((await speedOf()).result!.ratings, { green: 1, amber: 0, red: 1 });

    // Archiving removes the guests of a link that is on.
    const again = visitor(selfHosted);
    const newLink = (await guestViewOf(owner, id)).guestLink!;
    await joinLink(again, newLink);
    assert.equal(await guestRows(), 1);
    assert.equal((await act(owner, id, 'archive')).statusCode, 204);
    assert.equal(await guestRows(), 0);
    assert.equal((await again('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(visitor(selfHosted), newLink)).statusCode, 404);
  });

  test('once the link has expired, it says so, nobody can join by it, and its guests are out', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await startVoting(owner);
    await act(owner, id, 'guest-link', { expiresInDays: 30 });
    const link = (await guestViewOf(owner, id)).guestLink!;
    const guest = visitor(selfHosted);
    assert.equal((await joinLink(guest, link)).statusCode, 200);

    await db.execute(sql`update health_checks set guest_link_expires_at = now() - interval '1 second'`);
    await db.execute(sql`update health_check_guests set expires_at = now() - interval '1 second'`);
    const opened = await visitor(selfHosted)('GET', `/api/guest/links/${link}`);
    assert.equal(opened.statusCode, 410);
    assert.equal(opened.json().message, LINK_EXPIRED);
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 410);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    const area = (await stateFor(owner, id)).areas[0]!.id;
    assert.equal((await act(guest, id, 'votes', { areaId: area, rating: 'green' })).statusCode, 401);
    await assert.rejects(guest.connect(`/ws/health-checks/${id}`));
  });

  test('only whoever started it, an owner or an admin manages the link', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const owners = await start(owner, 'Owners');
    assert.equal((await act(member, owners, 'guest-link')).statusCode, 403);
    assert.equal((await member('DELETE', `${base}/${owners}/guest-link`)).statusCode, 403);
    const id = await start(member, 'Members');
    assert.equal((await act(member, id, 'guest-link')).statusCode, 204);
    assert.equal((await guestViewOf(owner, id)).guestLink, (await guestViewOf(member, id)).guestLink);
    await act(owner, owners, 'guest-link');
    assert.equal((await guestViewOf(member, owners)).guestLink, null);
  });
});

describe('async health checks', () => {
  const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  test('starts straight in voting, keeps strict anonymity and secrecy until reveal, and tracks completion counts', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, 'Async Q4', { async: { endsAt: hoursFromNow(12) } });

    const listed = (await owner('GET', base)).json() as { id: string; asyncEndsAt: string | null }[];
    assert.ok(listed.find((entry) => entry.id === id)?.asyncEndsAt);
    const home = (await owner('GET', '/api/home')).json() as {
      recent: { id: string; type: string; asyncEndsAt: string | null }[];
    };
    assert.ok(home.recent.find((entry) => entry.id === id && entry.type === 'health-check')?.asyncEndsAt);

    const ownerState = await stateFor(owner, id);
    assert.equal(ownerState.phase, 'voting');
    assert.ok(ownerState.async);
    assert.equal(ownerState.async.open, true);
    assert.equal(ownerState.async.people, null, 'strict anonymity: never expose per-person list');
    assert.equal(ownerState.async.completedCount, 0);
    assert.equal(ownerState.async.expectedCount, 2);
    assert.deepEqual(ownerState.async.mine, { done: 0, total: 11, finished: false });
    assert.equal((await act(owner, id, 'guest-link')).statusCode, 409);

    // Owner rates every area; member rates one area.
    const fullBallot: Ballot = Object.fromEntries(
      DEFAULT_HEALTH_AREAS.map((area) => [
        area.name,
        area.name === 'Speed' ? (['red', 'worse'] as const) : (['green', 'better'] as const),
      ]),
    );
    await vote(owner, id, fullBallot);
    await vote(member, id, { Speed: ['red', 'worse'] });

    // Server-side secrecy and strict anonymity while open: neither owner nor member sees results or who voted.
    for (const call of [owner, member]) {
      const seen = await stateFor(call, id);
      assert.equal(seen.phase, 'voting');
      assert.equal(seen.voters, 2);
      assert.equal(seen.async!.people, null);
      assert.equal(seen.async!.completedCount, 1);
      assert.equal(seen.async!.expectedCount, 2);
      assert.ok(seen.areas.every((area) => area.result === null));
      assert.equal((await call('GET', `${base}/${id}/summary`)).statusCode, 409);
      assert.equal((await call('GET', `${base}/${id}/summary.md`)).statusCode, 409);
    }
    assert.deepEqual((await stateFor(owner, id)).async!.mine, { done: 11, total: 11, finished: true });
    assert.deepEqual((await stateFor(member, id)).async!.mine, { done: 1, total: 11, finished: false });

    // Voting is refused once the deadline has passed, even before reveal.
    await db.execute(sql`update health_checks set async_ends_at = now() - interval '1 minute' where id = ${id}`);
    const speedId = areaNamed(await stateFor(member, id), 'Speed').id;
    assert.equal((await act(member, id, 'votes', { areaId: speedId, rating: 'amber' })).statusCode, 409);

    // Reveal early via /mode (facilitated enforces host-only).
    await act(owner, id, 'facilitated', { facilitated: true });
    assert.equal((await act(member, id, 'mode', { mode: 'live' })).statusCode, 403);
    assert.equal((await act(owner, id, 'mode', { mode: 'async' })).statusCode, 409);
    assert.equal((await act(owner, id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await act(owner, id, 'mode', { mode: 'live' })).statusCode, 204);

    const revealed = await stateFor(member, id);
    assert.equal(revealed.phase, 'discuss');
    assert.equal(revealed.async!.open, false);
    assert.ok(revealed.async!.revealedAt);
    assert.equal(revealed.async!.people, null);
    // Most red area comes first and is selected for discussion.
    assert.equal(revealed.areas[0]!.name, 'Speed');
    assert.equal(revealed.currentAreaId, revealed.areas[0]!.id);
    assert.deepEqual(revealed.areas[0]!.result!.ratings, { green: 0, amber: 0, red: 2 });
    // Strict anonymity after reveal: no user IDs or names appear in area results or summary.
    const ownerId = await userIdOf(owner);
    const memberId = await userIdOf(member);
    const serialized = JSON.stringify(revealed.areas);
    assert.ok(!serialized.includes(ownerId));
    assert.ok(!serialized.includes(memberId));
    assert.equal((await member('GET', `${base}/${id}/summary`)).statusCode, 200);
  });

  test('can customize areas in setup and then open async voting via /start', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner, 'Custom async');
    assert.equal((await stateFor(owner, id)).phase, 'setup');
    assert.equal((await stateFor(owner, id)).async, null);

    // Remove all default areas except one, add a custom area, then start async voting.
    const initial = await stateFor(owner, id);
    for (const area of initial.areas.slice(1)) {
      assert.equal((await owner('DELETE', `${base}/${id}/areas/${area.id}`)).statusCode, 204);
    }
    assert.equal(
      (await act(owner, id, 'areas', { name: 'On-call load', green: 'Quiet', red: 'Exhausting' })).statusCode,
      204,
    );
    assert.equal((await act(owner, id, 'start', { async: { endsAt: hoursFromNow(8) } })).statusCode, 204);

    const after = await stateFor(owner, id);
    assert.equal(after.phase, 'voting');
    assert.equal(after.areas.length, 2);
    assert.equal(after.async!.open, true);
    assert.equal(after.async!.people, null);
  });

  test('auto-reveals at deadline via job, pushes over WebSocket, emits webhook without votes, and emails reminders once', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const sendEmail = async (email: (typeof outbox)[number]) => void outbox.push(email);
    const made = await owner('POST', '/api/webhooks', {
      url: 'https://hooks.example.com/hook',
      events: ['meeting.revealed'],
    });
    assert.equal(made.statusCode, 200, made.body);
    const webhookId = made.json().id as string;

    // 1. Reminder emails sent once only to unfinished people, in their chosen locale, without leaking votes or names.
    assert.equal((await member('POST', '/api/auth/update-user', { locale: 'de' })).statusCode, 200);
    const id = await start(owner, 'Distributed Q4', { async: {} });
    const initial = await stateFor(owner, id);
    const fullBallot: Ballot = Object.fromEntries(
      DEFAULT_HEALTH_AREAS.map((area) => [
        area.name,
        area.name === 'Speed' ? (['red', 'worse'] as const) : (['green', 'better'] as const),
      ]),
    );
    await vote(owner, id, fullBallot);
    await db.execute(sql`
      update health_checks
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);

    await runAsyncMeetings(undefined);
    assert.equal(outbox.length, 0);
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to), ['member@example.com']);
    assert.match(outbox[0]!.text, new RegExp(`/health-checks/${id}`));
    assert.match(outbox[0]!.text, /Der asynchrone Health-Check/);
    assert.ok(!outbox[0]!.text.includes('owner'), 'reminder must not name anyone else');
    assert.ok(!outbox[0]!.text.includes('green') && !outbox[0]!.text.includes('red'));
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 1);

    // 2. Auto-reveal at deadline pushes over WebSocket and queues one anonymous webhook.
    const speed = initial.areas.find((area) => area.name === 'Speed')!;
    const socket = await member.connect<HealthCheckState>(`/ws/health-checks/${id}`);
    try {
      await socket.waitFor((state) => state.phase === 'voting' && state.async?.open === true);
      await db.execute(sql`update health_checks set async_ends_at = now() - interval '1 minute' where id = ${id}`);
      await runAsyncMeetings(undefined);
      const revealed = await socket.waitFor((state) => state.phase === 'discuss');
      assert.equal(revealed.async!.open, false);
      assert.equal(revealed.async!.people, null);
      assert.equal(revealed.areas[0]!.name, 'Speed');
      assert.equal(revealed.currentAreaId, speed.id);
    } finally {
      socket.close();
    }

    await runAsyncMeetings(undefined);
    const rows = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId));
    assert.equal(rows.length, 1);
    const payload = (await getOrgCrypto(rows[0]!.organizationId!)).decryptJson<unknown>(
      'webhook_deliveries.payload',
      rows[0]!.payload,
    ) as { meeting: { id: string; type: string; name: string } };
    assert.equal(payload.meeting.id, id);
    assert.equal(payload.meeting.type, 'health_check');
    assert.ok(!JSON.stringify(payload).includes('red'));

    // 3. Private async health check reveals without emitting a webhook.
    const team = (await owner('POST', '/api/teams', { name: 'Core' })).json().id as string;
    assert.equal((await owner('PUT', `/api/teams/${team}/members/${await userIdOf(owner)}`, {})).statusCode, 204);
    const priv = await start(owner, 'Private Async', { teamId: team, isPrivate: true, async: {} });
    await db.execute(sql`update health_checks set async_ends_at = now() - interval '1 minute' where id = ${priv}`);
    await runAsyncMeetings(undefined);
    assert.equal((await stateFor(owner, priv)).phase, 'discuss');
    assert.equal(
      (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId))).length,
      1,
    );
  });
});
