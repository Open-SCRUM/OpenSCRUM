import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  DEFAULT_STANDUP_QUESTIONS,
  SESSION_DELETED_CLOSE_CODE,
  standupDayLabel,
  standupDayOf,
  standupSpeakingOrder,
  type StandupState,
  type TimerState,
} from '@openscrum/shared';
import {
  activeOrganisation,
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

const { runRetention } = await import('./retention.ts');

const base = '/api/standups';

/** Starts a stand-up and returns its id. */
async function start(call: Visitor, name = 'Daily', body: object = {}) {
  const response = await call('POST', base, { name, ...body });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const stateFor = async (call: Visitor, id: string, day?: string) =>
  (await call('GET', `${base}/${id}${day ? `?day=${day}` : ''}`)).json() as StandupState;

const act = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${base}/${id}/${path}`, body);

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

const names = async (call: Visitor, query = '') =>
  ((await call('GET', `${base}${query}`)).json() as { name: string }[]).map((entry) => entry.name);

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

const today = () => standupDayOf(new Date());

// The server's date is its clock's, so a test moves the clock to change the day.
// It starts just before the next local midnight, and `tomorrow` moves it past.
const nextMidnight = new Date();
nextMidnight.setHours(24, 0, 0, 0);
const beforeMidnight = () => mock.timers.enable({ apis: ['Date'], now: nextMidnight.getTime() - 60_000 });
const tomorrow = () => mock.timers.setTime(nextMidnight.getTime() + 60_000);
const inTwoDays = () => mock.timers.setTime(nextMidnight.getTime() + 24 * 3_600_000 + 60_000);
afterEach(() => mock.timers.reset());

/** What a person has written, as `write` sends it. */
const write = (call: Visitor, id: string, answers: string[], day = today()) =>
  act(call, id, 'answers', { day, answers });

const person = (state: StandupState, name: string) =>
  state.people.find((entry) => entry.name === name)!;

describe('a stand-up', () => {
  test('starts with Yesterday, Today and Blockers, and is listed newest first', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const first = await start(owner, 'Web stand-up');
    await start(member, 'Platform stand-up');

    const state = await stateFor(owner, first);
    assert.deepEqual(state.questions, ['Yesterday', 'Today', 'Blockers']);
    assert.deepEqual(state.questions, [...DEFAULT_STANDUP_QUESTIONS]);
    assert.equal(state.name, 'Web stand-up');
    assert.equal(state.live, false);
    assert.equal(state.facilitated, false);
    assert.equal(state.order, 'alphabetical');
    assert.deepEqual(await names(owner), ['Platform stand-up', 'Web stand-up']);
    assert.deepEqual(await names(owner, '?archived=true'), []);
  });

  test('needs a name, and 2 to 5 questions if it has its own', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    assert.equal((await owner('POST', base, { name: '  ' })).statusCode, 400);
    assert.equal((await owner('POST', base, { name: 'Daily', questions: ['One'] })).statusCode, 400);
    assert.equal(
      (await owner('POST', base, { name: 'Daily', questions: ['1', '2', '3', '4', '5', '6'] })).statusCode,
      400,
    );
    assert.equal((await owner('POST', base, { name: 'Daily', questions: ['One', ' '] })).statusCode, 400);

    const id = await start(owner, 'Daily', { questions: ['Done', 'Doing', 'Stuck', 'Mood'] });
    assert.deepEqual((await stateFor(owner, id)).questions, ['Done', 'Doing', 'Stuck', 'Mood']);
  });

  test('lists everyone in the organisation, alphabetically, with nothing written yet', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await join(owner, 'alice@example.com');
    const state = await stateFor(owner, await start(owner));

    assert.deepEqual(
      state.people.map((entry) => entry.name),
      ['alice', 'member', 'owner'],
    );
    assert.ok(state.people.every((entry) => entry.answers === null && entry.issues.length === 0));
  });
});

describe('the days of a stand-up', () => {
  const dayRows = async () =>
    (await db.execute(sql`select count(*)::int as count from standup_days`))[0]!.count as number;

  test('one link makes one day per calendar day, by the server’s date, on first open', async () => {
    beforeMidnight();
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal(await dayRows(), 0, 'a stand-up with nobody having opened it has no day yet');

    const first = await stateFor(owner, id);
    assert.equal(first.day, today());
    assert.equal(first.day, first.today);
    // Opening it again, or by someone else, or at the same moment, is the same day.
    await stateFor(member, id);
    await Promise.all([1, 2, 3, 4, 5].map(() => stateFor(owner, id)));
    assert.equal(await dayRows(), 1);
    assert.deepEqual(first.days, [first.day]);

    const yesterday = first.day;
    tomorrow();
    const second = await stateFor(owner, id);
    assert.notEqual(second.day, yesterday);
    assert.equal(second.day, today());
    assert.equal(await dayRows(), 2);
    assert.deepEqual(second.days, [second.day, yesterday]);
    await stateFor(member, id);
    assert.equal(await dayRows(), 2);
  });

  test('a past day can be opened by its date, and cannot be changed', async () => {
    beforeMidnight();
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const past = today();
    assert.equal((await write(member, id, ['Wrote tests', 'More tests', ''])).statusCode, 204);
    assert.equal((await act(member, id, 'blockers', { day: past, text: 'Slow CI' })).statusCode, 204);

    tomorrow();
    assert.equal(today() !== past, true);
    const seen = await stateFor(owner, id, past);
    assert.equal(seen.day, past);
    assert.equal(seen.live, false);
    assert.deepEqual(person(seen, 'member').answers, ['Wrote tests', 'More tests', '']);
    assert.equal(seen.blockers[0]!.text, 'Slow CI');
    // Only the people who took part are listed on a past day.
    assert.deepEqual(
      seen.people.map((entry) => entry.name),
      ['member'],
    );
    // Opening a past day makes no day; opening today's does.
    assert.equal(await dayRows(), 1);
    assert.equal((await stateFor(owner, id)).day, today());
    assert.deepEqual(person(await stateFor(owner, id), 'member').answers, null);

    // Everything that changes a day refuses a day that is over.
    assert.equal((await write(member, id, ['New', '', ''], past)).statusCode, 409);
    assert.equal((await act(member, id, 'blockers', { day: past, text: 'Late' })).statusCode, 409);
    assert.equal((await act(owner, id, 'live/start', { day: past })).statusCode, 409);
    const blocker = seen.blockers[0]!;
    assert.equal((await owner('DELETE', `${base}/${id}/blockers/${blocker.id}`)).statusCode, 409);
    assert.equal((await act(owner, id, `blockers/${blocker.id}/action`, {})).statusCode, 409);

    // A day that never happened, and things that are not dates.
    assert.equal((await owner('GET', `${base}/${id}?day=2001-01-01`)).statusCode, 404);
    assert.equal((await owner('GET', `${base}/${id}?day=tomorrow`)).statusCode, 400);
    assert.equal((await owner('GET', `${base}/${id}?day=2025-02-30`)).statusCode, 400);
    assert.equal((await owner('GET', `${base}/${id}/summary?day=2025-13-01`)).statusCode, 400);
  });

  test('a page left open over midnight cannot write into the new day by mistake', async () => {
    beforeMidnight();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const stale = (await stateFor(owner, id)).day;
    tomorrow();
    const response = await write(owner, id, ['Yesterday’s answer', '', ''], stale);
    assert.equal(response.statusCode, 409);
    assert.match(response.json().message, /That day is over/);
    assert.equal(person(await stateFor(owner, id), 'owner').answers, null);
  });

  test('every day is made from the questions of the stand-up at that time', async () => {
    beforeMidnight();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, ['a', 'b', 'c']);
    const past = today();
    assert.equal(
      (await act(owner, id, 'questions', { questions: ['Done', 'Doing', 'Stuck', 'Mood'] })).statusCode,
      204,
    );
    // People have already answered today, so today keeps the questions they answered.
    assert.deepEqual((await stateFor(owner, id)).questions, ['Yesterday', 'Today', 'Blockers']);

    tomorrow();
    assert.deepEqual((await stateFor(owner, id)).questions, ['Done', 'Doing', 'Stuck', 'Mood']);
    assert.deepEqual((await stateFor(owner, id, past)).questions, ['Yesterday', 'Today', 'Blockers']);

    // A new day nobody has answered yet follows the change at once.
    assert.equal((await act(owner, id, 'questions', { questions: ['One', 'Two'] })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).questions, ['One', 'Two']);
  });

  test('an archived stand-up makes no new days', async () => {
    beforeMidnight();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await stateFor(owner, id);
    await act(owner, id, 'archive');
    tomorrow();
    const state = await stateFor(owner, id);
    assert.equal(state.archived, true);
    assert.equal(state.day, today());
    assert.equal(await dayRows(), 1);
    assert.equal((await write(owner, id, ['x', '', ''])).statusCode, 409);
  });

  test('a day tells its date in words', () => {
    assert.equal(standupDayLabel('2025-11-21'), 'Friday 21 November 2025');
    assert.equal(standupDayOf(new Date(2025, 0, 5, 23, 59)), '2025-01-05');
  });
});

describe('the questions', () => {
  test('whoever started it, an owner or admin, and a team admin can change them; others cannot', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const other = await join(owner, 'other@example.com');
    const id = await start(member);

    assert.equal((await stateFor(member, id)).canEditQuestions, true);
    assert.equal((await stateFor(owner, id)).canEditQuestions, true);
    assert.equal((await stateFor(other, id)).canEditQuestions, false);
    const refused = await act(other, id, 'questions', { questions: ['A', 'B'] });
    assert.equal(refused.statusCode, 403);
    assert.equal((await act(member, id, 'questions', { questions: ['A', 'B'] })).statusCode, 204);
    assert.equal((await act(owner, id, 'questions', { questions: ['A', 'B', 'C'] })).statusCode, 204);
    assert.deepEqual((await stateFor(other, id)).questions, ['A', 'B', 'C']);

    // A team admin can, for the stand-up of their team.
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    await owner('PUT', `/api/teams/${team}/members/${await userIdOf(other)}`, { role: 'admin' });
    const inTeam = await start(owner, 'Team daily', { teamId: team });
    assert.equal((await stateFor(other, inTeam)).canEditQuestions, true);
    assert.equal((await act(other, inTeam, 'questions', { questions: ['X', 'Y'] })).statusCode, 204);
    // But not for another one, where they are not a team admin.
    assert.equal((await act(other, id, 'questions', { questions: ['X', 'Y'] })).statusCode, 403);
  });

  test('there are two to five of them', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    for (const questions of [[], ['One'], ['1', '2', '3', '4', '5', '6'], ['One', '']]) {
      assert.equal((await act(owner, id, 'questions', { questions })).statusCode, 400);
    }
    assert.equal((await act(owner, id, 'questions', { questions: ['1', '2', '3', '4', '5'] })).statusCode, 204);
    assert.equal((await act(owner, id, 'questions', { questions: [' Done ', 'Next'] })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).questions, ['Done', 'Next']);
  });
});

describe('answers, written any time that day', () => {
  test('everyone sees the answers so far, and each person writes only their own', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);

    assert.equal((await write(member, id, ['Fixed login', 'Reset page', 'Waiting on design'])).statusCode, 204);
    const seen = await stateFor(owner, id);
    assert.deepEqual(person(seen, 'member').answers, ['Fixed login', 'Reset page', 'Waiting on design']);
    assert.equal(person(seen, 'owner').answers, null);

    // Writing again replaces it. Fewer answers than questions are filled up; extras are dropped.
    await write(member, id, ['Changed']);
    assert.deepEqual(person(await stateFor(owner, id), 'member').answers, ['Changed', '', '']);
    await write(member, id, ['1', '2', '3', '4', '5']);
    assert.deepEqual(person(await stateFor(owner, id), 'member').answers, ['1', '2', '3']);
    // The owner's own answers are separate.
    await write(owner, id, ['Mine', '', '']);
    assert.deepEqual(person(await stateFor(member, id), 'owner').answers, ['Mine', '', '']);
    assert.deepEqual(person(await stateFor(member, id), 'member').answers, ['1', '2', '3']);

    // Nothing at all takes the update away again.
    await write(member, id, ['', ' ', '']);
    assert.equal(person(await stateFor(owner, id), 'member').answers, null);
    const stored = await db.execute(sql`select count(*)::int as count from standup_answers`);
    assert.equal(stored[0]!.count, 1);
  });

  test('answers have limits, and an archived stand-up is read-only until restored', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await write(owner, id, ['x'.repeat(5001), '', ''])).statusCode, 400);
    assert.equal((await act(owner, id, 'answers', { day: 'soon', answers: [] })).statusCode, 400);

    await write(owner, id, ['Before', '', '']);
    await act(owner, id, 'archive');
    assert.equal((await write(owner, id, ['After', '', ''])).statusCode, 409);
    assert.deepEqual(person(await stateFor(owner, id), 'owner').answers, ['Before', '', '']);
    await act(owner, id, 'restore');
    assert.equal((await write(owner, id, ['After', '', ''])).statusCode, 204);
  });
});

describe('blockers and action items', () => {
  test('blockers are listed for everyone, and each can become one action item', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const day = today();
    assert.equal((await act(member, id, 'blockers', { day, text: '  Waiting for keys ' })).statusCode, 204);
    assert.equal((await act(member, id, 'blockers', { day, text: '' })).statusCode, 400);

    const [blocker] = (await stateFor(owner, id)).blockers;
    assert.equal(blocker!.text, 'Waiting for keys');
    assert.equal(blocker!.name, 'member');
    assert.equal(blocker!.actionId, null);

    // An owner for the action item is optional, and has to be in the organisation.
    assert.equal(
      (await act(owner, id, `blockers/${blocker!.id}/action`, { ownerId: crypto.randomUUID() })).statusCode,
      404,
    );
    const ownerId = await userIdOf(owner);
    assert.equal((await act(owner, id, `blockers/${blocker!.id}/action`, { ownerId })).statusCode, 204);
    assert.equal((await act(owner, id, `blockers/${blocker!.id}/action`, {})).statusCode, 409);

    const state = await stateFor(member, id);
    assert.equal(state.blockers[0]!.actionId, state.actions[0]!.id);
    assert.deepEqual(
      state.actions.map(({ title, owner: assigned, done }) => ({ title, owner: assigned?.name, done })),
      [{ title: 'Waiting for keys', owner: 'owner', done: false }],
    );

    // The owner can change, and it can be ticked off.
    const [action] = state.actions;
    assert.equal(
      (await act(member, id, `actions/${action!.id}/owner`, { ownerId: await userIdOf(member) })).statusCode,
      204,
    );
    assert.equal((await act(member, id, `actions/${action!.id}/owner`, { ownerId: null })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).actions[0]!.owner, null);
    assert.equal((await act(member, id, `actions/${action!.id}/done`, { done: true })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).actions[0]!.done, true);
    assert.equal((await act(member, id, `actions/${crypto.randomUUID()}/done`, { done: true })).statusCode, 404);
  });

  test('open action items stay in view on later days; done ones stay on the day they were done', async () => {
    beforeMidnight();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const first = today();
    for (const text of ['Open one', 'Done one']) {
      await act(owner, id, 'blockers', { day: first, text });
    }
    for (const blocker of (await stateFor(owner, id)).blockers) {
      await act(owner, id, `blockers/${blocker.id}/action`, {});
    }
    const done = (await stateFor(owner, id)).actions.find((item) => item.title === 'Done one')!;
    await act(owner, id, `actions/${done.id}/done`, { done: true });

    tomorrow();
    const later = await stateFor(owner, id);
    assert.deepEqual(
      later.actions.map((item) => item.title),
      ['Open one'],
    );
    assert.deepEqual(later.blockers, []);
    assert.deepEqual(
      (await stateFor(owner, id, first)).actions.map((item) => item.title),
      ['Open one', 'Done one'],
    );
    assert.equal(later.actions[0]!.day, first);

    // An action item can also be removed.
    assert.equal((await owner('DELETE', `${base}/${id}/actions/${later.actions[0]!.id}`)).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).actions, []);
  });

  test('whoever raised a blocker, the starter, the facilitator and admins can remove it; others cannot', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const other = await join(owner, 'other@example.com');
    const third = await join(owner, 'third@example.com');
    const id = await start(member);
    const day = today();
    const raise = async (call: Visitor) => {
      await act(call, id, 'blockers', { day, text: 'Stuck' });
      return (await stateFor(owner, id)).blockers.at(-1)!.id;
    };

    const own = await raise(other);
    assert.equal((await third('DELETE', `${base}/${id}/blockers/${own}`)).statusCode, 403);
    assert.equal((await other('DELETE', `${base}/${id}/blockers/${own}`)).statusCode, 204);
    // The person who started the stand-up, and the owner (an admin), can remove anyone's.
    assert.equal((await member('DELETE', `${base}/${id}/blockers/${await raise(other)}`)).statusCode, 204);
    assert.equal((await owner('DELETE', `${base}/${id}/blockers/${await raise(other)}`)).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).blockers, []);
    assert.equal((await owner('DELETE', `${base}/${id}/blockers/nonsense`)).statusCode, 404);
  });

  test('an action item outlives its blocker', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await act(owner, id, 'blockers', { day: today(), text: 'Stuck' });
    const [blocker] = (await stateFor(owner, id)).blockers;
    await act(owner, id, `blockers/${blocker!.id}/action`, {});
    assert.equal((await owner('DELETE', `${base}/${id}/blockers/${blocker!.id}`)).statusCode, 204);
    assert.deepEqual(
      (await stateFor(owner, id)).actions.map((item) => item.title),
      ['Stuck'],
    );
  });
});

describe('the live stand-up', () => {
  test('goes through the people in alphabetical order, and says when everyone has had a turn', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await join(owner, 'alice@example.com');
    const id = await start(owner);
    const day = today();
    const speaker = async () => {
      const state = await stateFor(owner, id);
      return state.people.find((entry) => entry.userId === state.speakerId)?.name ?? null;
    };

    assert.equal((await stateFor(owner, id)).live, false);
    assert.equal((await act(member, id, 'live/next', { day })).statusCode, 409);
    // Anyone can start it, and anyone can move on.
    assert.equal((await act(member, id, 'live/start', { day })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).live, true);
    assert.equal(await speaker(), 'alice');
    assert.equal((await act(owner, id, 'live/next', { day })).statusCode, 204);
    assert.equal(await speaker(), 'member');
    assert.equal((await act(member, id, 'live/next', { day })).statusCode, 204);
    assert.equal(await speaker(), 'owner');
    assert.equal((await act(member, id, 'live/next', { day })).statusCode, 204);
    assert.equal(await speaker(), null);
    assert.equal((await stateFor(owner, id)).live, true);
    assert.equal((await act(member, id, 'live/next', { day })).statusCode, 409);

    // Anybody can be given the turn, but not someone who is not in the stand-up.
    const memberId = await userIdOf(member);
    assert.equal((await act(owner, id, 'live/speaker', { day, userId: memberId })).statusCode, 204);
    assert.equal(await speaker(), 'member');
    assert.equal((await act(owner, id, 'live/speaker', { day, userId: crypto.randomUUID() })).statusCode, 404);
    assert.equal((await act(owner, id, 'live/stop', { day })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).live, false);
    assert.equal(await speaker(), null);
    assert.equal((await act(owner, id, 'live/speaker', { day, userId: memberId })).statusCode, 409);
  });

  test('the order can be shuffled, for everyone the same, and shuffled again', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const email of ['alice@example.com', 'bob@example.com', 'carol@example.com']) {
      await join(owner, email);
    }
    const id = await start(owner);
    const order = async () => (await stateFor(owner, id)).people.map((entry) => entry.name);
    const alphabetical = await order();
    assert.deepEqual(alphabetical, ['alice', 'bob', 'carol', 'member', 'owner']);

    assert.equal((await act(owner, id, 'order', { order: 'shuffled' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).order, 'shuffled');
    const shuffled = await order();
    assert.deepEqual([...shuffled].sort(), alphabetical);
    assert.deepEqual(await order(), shuffled, 'the same each time it is asked');

    // A new shuffle changes it (with five people, to be the same 30 times in a row is not going to happen).
    let changed = false;
    for (let attempt = 0; attempt < 30 && !changed; attempt++) {
      await act(owner, id, 'shuffle', { day: today() });
      changed = (await order()).join() !== shuffled.join();
    }
    assert.ok(changed);
    assert.equal((await act(owner, id, 'order', { order: 'random' })).statusCode, 400);
    assert.equal((await act(owner, id, 'order', { order: 'alphabetical' })).statusCode, 204);
    assert.deepEqual(await order(), alphabetical);
  });

  test('a shuffle depends only on the seed, and does not change when someone joins', () => {
    const people = ['Ada', 'Bo', 'Cy', 'Di', 'Ed'].map((name) => ({ userId: name, name }));
    const once = standupSpeakingOrder(people, 'shuffled', 7).map((entry) => entry.name);
    assert.deepEqual(standupSpeakingOrder(people, 'shuffled', 7).map((entry) => entry.name), once);
    const without = standupSpeakingOrder(people.filter((entry) => entry.name !== 'Cy'), 'shuffled', 7);
    assert.deepEqual(
      without.map((entry) => entry.name),
      once.filter((name) => name !== 'Cy'),
    );
    assert.deepEqual(
      standupSpeakingOrder([...people].reverse(), 'alphabetical', 7).map((entry) => entry.name),
      ['Ada', 'Bo', 'Cy', 'Di', 'Ed'],
    );
  });

  test('in a facilitated stand-up only the facilitator runs it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const day = today();
    assert.equal((await act(owner, id, 'facilitated', { facilitated: true })).statusCode, 204);

    assert.equal((await stateFor(member, id)).canFacilitate, false);
    for (const path of ['live/start', 'live/next', 'live/stop', 'shuffle']) {
      assert.equal((await act(member, id, path, { day })).statusCode, 403, path);
    }
    assert.equal((await act(member, id, 'live/speaker', { day, userId: null })).statusCode, 403);
    assert.equal((await act(member, id, 'order', { order: 'shuffled' })).statusCode, 403);
    assert.equal((await act(owner, id, 'live/start', { day })).statusCode, 204);
    assert.equal((await act(member, id, 'live/next', { day })).statusCode, 403);
    assert.equal((await act(owner, id, 'live/next', { day })).statusCode, 204);
    // Writing is still for everyone.
    assert.equal((await write(member, id, ['Mine', '', ''])).statusCode, 204);
  });

  test('the timer is the meeting timer of the stand-up, and a new day stops yesterday’s', async () => {
    beforeMidnight();
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await stateFor(owner, id);
    const timer = `/api/timers/standup/${id}`;

    assert.equal((await member('POST', timer, { minutes: 2 })).statusCode, 200);
    assert.equal(((await member('GET', timer)).json() as TimerState).timer?.status, 'running');
    // In a facilitated stand-up only the facilitator runs the timer.
    await act(owner, id, 'facilitated', { facilitated: true });
    assert.equal((await member('POST', `${timer}/pause`)).statusCode, 403);
    assert.equal((await owner('POST', `${timer}/pause`)).statusCode, 200);

    tomorrow();
    await stateFor(owner, id);
    assert.equal(((await owner('GET', timer)).json() as TimerState).timer, null);
    assert.equal((await owner('GET', `/api/timers/standup/${crypto.randomUUID()}`)).statusCode, 404);
  });

  test('a new day starts with the live stand-up not started', async () => {
    beforeMidnight();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await act(owner, id, 'live/start', { day: today() });
    assert.equal((await stateFor(owner, id)).live, true);
    tomorrow();
    const state = await stateFor(owner, id);
    assert.equal(state.live, false);
    assert.equal(state.speakerId, null);
  });
});

describe('who is here', () => {
  test('people with the stand-up open are shown, and changes reach them at once', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const socket = await owner.connect<StandupState>(`/ws/standups/${id}`);
    const first = await socket.waitFor((state) => state.participants.length === 1);
    assert.equal(person(first, 'owner').here, true);
    assert.equal(person(first, 'member').here, false);

    const other = await member.connect<StandupState>(`/ws/standups/${id}`);
    await socket.waitFor((state) => person(state, 'member').here);
    await write(member, id, ['Hello', '', '']);
    await socket.waitFor((state) => person(state, 'member').answers?.[0] === 'Hello');
    other.close();
    await socket.waitFor((state) => !person(state, 'member').here);
    socket.close();
  });

  test('a past day can be followed over its own socket, and a deleted stand-up is announced', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const socket = await owner.connect<StandupState>(`/ws/standups/${id}?day=${today()}`);
    await socket.waitFor((state) => state.day === today());
    assert.equal((await owner('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);

    const gone = await owner.connect(`/ws/standups/${crypto.randomUUID()}`);
    await gone.closed;
  });
});

describe('managing stand-ups', () => {
  test('anyone in the organisation can rename a stand-up', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await act(member, id, 'name', { name: 'Morning sync' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).name, 'Morning sync');
    assert.equal((await act(member, id, 'name', { name: '  ' })).statusCode, 400);
  });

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

  test('an archived stand-up leaves the main list and is read-only until restored', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, 'Daily');
    await start(owner, 'Another');
    assert.equal((await act(member, id, 'archive')).statusCode, 204);
    assert.deepEqual(await names(owner), ['Another']);
    assert.deepEqual(await names(owner, '?archived=true'), ['Daily']);

    assert.equal((await stateFor(member, id)).archived, true);
    assert.equal((await act(member, id, 'name', { name: 'Renamed' })).statusCode, 409);
    assert.equal((await act(member, id, 'live/start', { day: today() })).statusCode, 409);
    assert.equal((await act(member, id, 'blockers', { day: today(), text: 'Stuck' })).statusCode, 409);
    assert.equal((await act(owner, id, 'questions', { questions: ['A', 'B'] })).statusCode, 409);

    assert.equal((await act(member, id, 'restore')).statusCode, 204);
    assert.equal((await stateFor(member, id)).archived, false);
    assert.equal((await act(member, id, 'name', { name: 'Renamed' })).statusCode, 204);
  });

  test('only whoever started it, an owner or an admin can delete a stand-up', async () => {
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

  test('deleting takes the days, answers, blockers and action items with it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, ['a', 'b', 'c']);
    await act(owner, id, 'blockers', { day: today(), text: 'Stuck' });
    await act(owner, id, `blockers/${(await stateFor(owner, id)).blockers[0]!.id}/action`, {});
    await owner('DELETE', `${base}/${id}`);
    for (const table of ['standups', 'standup_days', 'standup_answers', 'standup_blockers', 'standup_actions']) {
      const rows = await db.execute(sql.raw(`select count(*)::int as count from ${table}`));
      assert.equal(rows[0]!.count, 0, table);
    }
  });
});

describe('organisations and teams', () => {
  test('a stand-up and everything in it belongs to one organisation', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, ['a', 'b', 'c']);
    await act(owner, id, 'blockers', { day: today(), text: 'Stuck' });
    const blocker = (await stateFor(owner, id)).blockers[0]!;
    await act(owner, id, `blockers/${blocker.id}/action`, {});
    const action = (await stateFor(owner, id)).actions[0]!;

    // Someone from another organisation sees none of it.
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    const theirs = await start(stranger, 'Theirs');
    const day = today();

    assert.deepEqual(await names(stranger), ['Theirs']);
    assert.deepEqual(await names(owner), ['Daily']);
    for (const path of [`${base}/${id}`, `${base}/${id}/issues`, `${base}/${id}/summary`]) {
      assert.equal((await stranger('GET', path)).statusCode, 404, path);
    }
    const attempts: [string, object][] = [
      ['name', { name: 'Mine now' }],
      ['archive', {}],
      ['facilitated', { facilitated: true }],
      ['questions', { questions: ['A', 'B'] }],
      ['order', { order: 'shuffled' }],
      ['shuffle', { day }],
      ['answers', { day, answers: ['x', 'y', 'z'] }],
      ['blockers', { day, text: 'Sneaky' }],
      ['live/start', { day }],
      ['live/next', { day }],
      ['issues', { day, provider: 'linear', issueId: 'x', picked: true }],
      [`blockers/${blocker.id}/action`, {}],
      [`actions/${action.id}/done`, { done: true }],
      [`actions/${action.id}/owner`, { ownerId: null }],
    ];
    for (const [path, body] of attempts) {
      assert.equal((await act(stranger, id, path, body)).statusCode, 404, path);
    }
    assert.equal((await stranger('DELETE', `${base}/${id}`)).statusCode, 404);
    assert.equal((await stranger('DELETE', `${base}/${id}/blockers/${blocker.id}`)).statusCode, 404);
    assert.equal((await stranger('DELETE', `${base}/${id}/actions/${action.id}`)).statusCode, 404);
    assert.equal((await stranger('GET', `/api/timers/standup/${id}`)).statusCode, 404);
    await (await stranger.connect(`/ws/standups/${id}`)).closed;

    // Nor can their own stand-up use this one's blockers or action items.
    await stateFor(stranger, theirs);
    assert.equal((await act(stranger, theirs, `blockers/${blocker.id}/action`, {})).statusCode, 404);
    assert.equal((await act(stranger, theirs, `actions/${action.id}/done`, { done: true })).statusCode, 404);
    // And a person who is not signed in sees nothing.
    assert.equal((await visitor(selfHosted)('GET', base)).statusCode, 401);

    const stored = (await db.execute(
      sql`select organization_id from standup_answers`,
    )) as unknown as { organization_id: string }[];
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.organization_id, await activeOrganisation(owner));
  });

  test('a stand-up for a team is for the people in it, and can be listed and moved by team', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const other = await join(owner, 'other@example.com');
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    const ids = [await userIdOf(owner), await userIdOf(member)];
    for (const userId of ids) await owner('PUT', `/api/teams/${team}/members/${userId}`, { role: 'member' });

    const inTeam = await start(owner, 'Web daily', { teamId: team });
    const everyone = await start(owner, 'Everyone daily');
    assert.deepEqual(
      (await stateFor(owner, inTeam)).people.map((entry) => entry.name),
      ['member', 'owner'],
    );
    assert.deepEqual(
      (await stateFor(owner, everyone)).people.map((entry) => entry.name),
      ['member', 'other', 'owner'],
    );

    // Someone outside the team can still write; they are then listed with it.
    await write(other, inTeam, ['Dropping in', '', '']);
    assert.deepEqual(
      (await stateFor(owner, inTeam)).people.map((entry) => entry.name),
      ['member', 'other', 'owner'],
    );

    assert.deepEqual(await names(owner, `?team=${team}`), ['Web daily']);
    assert.deepEqual(await names(member, '?team=mine'), ['Web daily']);
    assert.deepEqual(await names(other, '?team=mine'), []);
    assert.equal((await act(member, everyone, 'team', { teamId: team })).statusCode, 204);
    assert.deepEqual(await names(owner, `?team=${team}`), ['Everyone daily', 'Web daily']);
    assert.equal((await act(member, everyone, 'team', { teamId: null })).statusCode, 204);
    assert.equal((await stateFor(owner, everyone)).teamId, null);
  });

  test("another organisation's team cannot be used", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    const theirTeam = (await stranger('POST', '/api/teams', { name: 'Theirs' })).json().id as string;

    assert.equal((await owner('POST', base, { name: 'Daily', teamId: theirTeam })).statusCode, 400);
    const id = await start(owner);
    assert.equal((await act(owner, id, 'team', { teamId: theirTeam })).statusCode, 400);
    assert.equal((await owner('GET', `${base}?team=${theirTeam}`)).statusCode, 200);
    assert.deepEqual(await names(owner, `?team=${theirTeam}`), []);
  });
});

describe('the summary of a day', () => {
  test('lists what each person wrote, blockers and action items, as text to copy', async () => {
    beforeMidnight();
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, 'Web daily');
    await write(member, id, ['Fixed login', 'Reset page', ''], today());
    await write(owner, id, ['', '', 'Waiting for keys']);
    await act(member, id, 'blockers', { day: today(), text: 'Staging is down' });
    await act(owner, id, `blockers/${(await stateFor(owner, id)).blockers[0]!.id}/action`, {
      ownerId: await userIdOf(owner),
    });
    await act(owner, id, 'questions', { questions: ['Yesterday', 'Today', 'Blockers'] });

    const summary = (await owner('GET', `${base}/${id}/summary`)).json() as { text: string; day: string };
    assert.equal(summary.day, today());
    assert.equal(
      summary.text,
      [
        `Web daily – stand-up, ${standupDayLabel(today())}`,
        '',
        'member',
        '  Yesterday: Fixed login',
        '  Today: Reset page',
        '',
        'owner',
        '  Blockers: Waiting for keys',
        '',
        'Blockers:',
        '• Staging is down (member)',
        '',
        'Action items:',
        '• Staging is down (not done, owner)',
      ].join('\n'),
    );

    // A person who wrote nothing says so, and an earlier day has its own summary.
    const quiet = await join(owner, 'quiet@example.com');
    assert.ok(quiet);
    const past = today();
    tomorrow();
    const later = (await owner('GET', `${base}/${id}/summary`)).json() as { text: string };
    assert.match(later.text, /quiet\n {2}No update\./);
    assert.match(later.text, /Blockers:\n {2}\(none\)/);
    assert.match(later.text, /Action items:\n• Staging is down \(not done, owner\)/);
    const earlier = (await owner('GET', `${base}/${id}/summary?day=${past}`)).json() as { text: string };
    assert.match(earlier.text, /Yesterday: Fixed login/);
    assert.doesNotMatch(earlier.text, /quiet/);
  });

  test('is written in the language the person chose, the day and built-in questions included', async () => {
    beforeMidnight();
    const { owner, member } = await organisationWithMember(selfHosted);
    await member('POST', '/api/auth/update-user', { locale: 'de' });
    const id = await start(owner, 'Web daily');
    await write(member, id, ['Fixed login', '', 'Waiting for keys'], today());

    const [year, month, date] = today().split('-').map(Number) as [number, number, number];
    const at = new Date(Date.UTC(year, month - 1, date));
    const part = (options: Intl.DateTimeFormatOptions) =>
      at.toLocaleDateString('de', { ...options, timeZone: 'UTC' });
    const summary = (await member('GET', `${base}/${id}/summary`)).json() as { text: string };
    assert.equal(
      summary.text,
      [
        `Web daily – Stand-up, ${part({ weekday: 'long' })}, ${date}. ${part({ month: 'long' })} ${year}`,
        '',
        'member',
        '  Gestern: Fixed login',
        '  Blocker: Waiting for keys',
        '',
        'owner',
        '  Kein Update.',
        '',
        'Blocker:',
        '  (keine)',
        '',
        'Aktionspunkte:',
        '  (keine)',
      ].join('\n'),
    );
  });
});

describe('people who have left', () => {
  test('what they wrote stays, as from a Former member', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(member, id, ['Left me a note', '', '']);
    await act(member, id, 'blockers', { day: today(), text: 'Their blocker' });
    await act(owner, id, `blockers/${(await stateFor(owner, id)).blockers[0]!.id}/action`, {
      ownerId: await userIdOf(member),
    });

    await db.execute(sql`delete from users where id = ${await userIdOf(member)}`);
    const state = await stateFor(owner, id);
    assert.deepEqual(
      state.people.map((entry) => entry.name),
      ['owner', 'Former member'],
    );
    const former = state.people.at(-1)!;
    assert.equal(former.userId, null);
    assert.deepEqual(former.answers, ['Left me a note', '', '']);
    assert.equal(state.blockers[0]!.name, 'Former member');
    assert.equal(state.actions[0]!.owner, null);
    assert.match(
      ((await owner('GET', `${base}/${id}/summary`)).json() as { text: string }).text,
      /Former member\n {2}Yesterday: Left me a note/,
    );
  });

  test('a person’s own answers are in the copy of their data', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, 'Web daily');
    await write(member, id, ['Mine', 'Also mine', '']);
    await write(owner, id, ['Not theirs', '', '']);

    const exported = JSON.parse((await member('GET', '/api/account/export')).body) as {
      standupUpdates: { organisation: string; standup: string; day: string; answers: string[] }[];
    };
    assert.deepEqual(exported.standupUpdates, [
      {
        organisation: 'Acme',
        standup: 'Web daily',
        day: today(),
        questions: ['Yesterday', 'Today', 'Blockers'],
        answers: ['Mine', 'Also mine', ''],
      },
    ]);
  });
});

describe('deleting old stand-up days', () => {
  const count = async (table: string) =>
    (await db.execute(sql.raw(`select count(*)::int as count from ${table}`)))[0]!.count as number;

  async function oldDay(skeleton: boolean) {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(member, id, ['Old news', '', '']);
    await act(member, id, 'blockers', { day: today(), text: 'Old blocker' });
    await act(member, id, 'blockers', { day: today(), text: 'Settled blocker' });
    for (const blocker of (await stateFor(owner, id)).blockers) {
      await act(owner, id, `blockers/${blocker.id}/action`, {});
    }
    const settled = (await stateFor(owner, id)).actions.find((item) => item.title === 'Settled blocker')!;
    await act(owner, id, `actions/${settled.id}/done`, { done: true });

    for (const [table, column] of [
      ['standup_days', 'created_at'],
      ['standup_answers', 'updated_at'],
      ['standup_blockers', 'created_at'],
      ['standup_actions', 'created_at'],
      ['standup_actions', 'done_at'],
    ]) {
      await db.execute(sql.raw(`update ${table} set ${column} = ${column} - interval '100 days'`));
    }
    await owner('PUT', '/api/retention', { enabled: true, days: 90, keepSkeleton: skeleton });
    return { owner, id };
  }

  test('removes the day with what was written on it, but not the stand-up, and keeps what is still to do', async () => {
    const { owner, id } = await oldDay(false);
    await runRetention();
    assert.equal(await count('standups'), 1);
    for (const table of ['standup_days', 'standup_answers', 'standup_blockers']) {
      assert.equal(await count(table), 0, table);
    }
    // The open action item is still to do; the done one has gone.
    assert.deepEqual(
      (await stateFor(owner, id)).actions.map((item) => item.title),
      ['Old blocker'],
    );
    // Opening the stand-up again simply makes today's day.
    assert.equal(await count('standup_days'), 1);
  });

  test('can keep just the date of the day', async () => {
    const { owner, id } = await oldDay(true);
    await runRetention();
    assert.equal(await count('standup_days'), 1);
    for (const table of ['standup_answers', 'standup_blockers', 'standup_issues']) {
      assert.equal(await count(table), 0, table);
    }
    assert.equal((await db.execute(sql`select reduced_at from standup_days`))[0]!.reduced_at !== null, true);
    assert.equal((await stateFor(owner, id, today())).people.every((entry) => entry.answers === null), true);
    assert.equal((await stateFor(owner, id)).actions.length, 1);
    // Running again does nothing more.
    await runRetention();
    assert.equal(await count('standup_days'), 1);
  });

  test('keeps a day that was changed recently, and counts the old ones in the preview', async () => {
    const { owner, id } = await oldDay(false);
    const preview = async () =>
      ((await owner('GET', '/api/retention/preview?days=90&keepSkeleton=false')).json() as { count: number })
        .count;
    assert.equal(await preview(), 1);
    await write(owner, id, ['Fresh', '', '']);
    assert.equal(await preview(), 0);
    await runRetention();
    assert.equal(await count('standup_days'), 1);
    assert.equal(await count('standup_answers'), 2);
  });
});
