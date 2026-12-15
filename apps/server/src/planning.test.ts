import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DECKS,
  DEFAULT_CARDS,
  SESSION_DELETED_CLOSE_CODE,
  suggestEstimate,
  type Deck,
  type PlanningState,
} from '@openscrum/shared';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  outbox,
  removeMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

// Server modules are imported only after the testing module has switched to the test database.
const { runAsyncMeetings } = await import('./async-meetings.ts');

const sessions = '/api/planning/sessions';

/** Creates a session containing the given stories and returns its id. */
async function sessionWith(call: Visitor, ...titles: string[]) {
  const { id } = (await call('POST', sessions, { name: 'Sprint 12' })).json();
  for (const title of titles) await call('POST', `${sessions}/${id}/stories`, { title });
  return id as string;
}

const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${sessions}/${id}`)).json() as PlanningState;

const act = (call: Visitor, id: string, action: string, body?: object) =>
  call('POST', `${sessions}/${id}/${action}`, body);

/** The current story's votes as { name: value }. */
const votes = async (call: Visitor, id: string) =>
  Object.fromEntries((await stateFor(call, id)).votes.map((vote) => [vote.name, vote.value]));

describe('planning poker', () => {
  test('a new session starts on its first story', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page', 'Password reset');

    const state = await stateFor(owner, id);
    assert.equal(state.name, 'Sprint 12');
    assert.deepEqual(
      state.stories.map((story) => [story.title, story.estimate]),
      [
        ['Login page', null],
        ['Password reset', null],
      ],
    );
    assert.equal(state.currentStoryId, state.stories[0]!.id);
    assert.equal(state.revealed, false);
    assert.deepEqual(state.votes, []);

    const listed = (await owner('GET', sessions)).json();
    assert.deepEqual(
      listed.map((session: { name: string }) => session.name),
      ['Sprint 12'],
    );
  });

  test('votes are secret until they are revealed', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');

    await act(owner, id, 'vote', { value: '3' });
    await act(owner, id, 'vote', { value: '5' }); // changing your mind replaces the vote
    await act(member, id, 'vote', { value: '8' });

    // Each person sees their own vote, and only that the other has voted.
    assert.deepEqual(await votes(owner, id), { owner: '5', member: null });
    assert.deepEqual(await votes(member, id), { owner: null, member: '8' });

    assert.equal((await act(member, id, 'reveal')).statusCode, 204);
    assert.deepEqual(await votes(owner, id), { owner: '5', member: '8' });
    assert.deepEqual(await votes(member, id), { owner: '5', member: '8' });

    // Nobody can change their vote after seeing everyone else's.
    assert.equal((await act(owner, id, 'vote', { value: '8' })).statusCode, 409);
  });

  test('voting again clears the votes and hides them', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(owner, id, 'vote', { value: '3' });
    await act(owner, id, 'reveal');

    assert.equal((await act(member, id, 'reset')).statusCode, 204);
    const state = await stateFor(owner, id);
    assert.equal(state.revealed, false);
    assert.deepEqual(state.votes, []);
    assert.equal((await act(owner, id, 'vote', { value: '5' })).statusCode, 204);
  });

  test('saving an estimate moves on to the next story', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page', 'Password reset');

    await act(owner, id, 'estimate', { value: '5' });
    let state = await stateFor(owner, id);
    assert.equal(state.stories[0]!.estimate, '5');
    assert.equal(state.currentStoryId, state.stories[1]!.id);

    // Once every story has an estimate, nothing is left to estimate.
    await act(owner, id, 'estimate', { value: '8' });
    state = await stateFor(owner, id);
    assert.equal(state.stories[1]!.estimate, '8');
    assert.equal(state.currentStoryId, null);

    // An earlier story can be picked again to re-estimate it.
    await act(owner, id, 'current-story', { storyId: state.stories[0]!.id });
    assert.equal((await stateFor(owner, id)).currentStoryId, state.stories[0]!.id);
  });

  test('removing the current story moves on to the next one', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page', 'Password reset');
    const [first, second] = (await stateFor(owner, id)).stories;

    const removed = await owner('DELETE', `${sessions}/${id}/stories/${first!.id}`);
    assert.equal(removed.statusCode, 204);
    const state = await stateFor(owner, id);
    assert.deepEqual(
      state.stories.map((story) => story.title),
      ['Password reset'],
    );
    assert.equal(state.currentStoryId, second!.id);
  });

  test('invalid requests are refused', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const empty = await sessionWith(owner);
    const id = await sessionWith(owner, 'Login page');

    assert.equal((await owner('POST', sessions, { name: ' ' })).statusCode, 400);
    assert.equal((await act(owner, id, 'stories', { title: '' })).statusCode, 400);
    assert.equal((await act(owner, id, 'vote', { value: '4' })).statusCode, 400);
    assert.equal((await act(owner, id, 'estimate', { value: '?' })).statusCode, 400);
    assert.equal((await act(owner, empty, 'vote', { value: '3' })).statusCode, 409);
    assert.equal((await act(owner, empty, 'reveal')).statusCode, 409);
    assert.equal((await act(owner, 'not-a-session', 'reveal')).statusCode, 404);
    assert.equal((await owner('GET', `${sessions}/not-a-session`)).statusCode, 404);
  });

  test('signed-out visitors are refused', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const stranger = visitor(selfHosted);

    assert.equal((await stranger('GET', sessions)).statusCode, 401);
    assert.equal((await stranger('GET', `${sessions}/${id}`)).statusCode, 401);
    assert.equal((await act(stranger, id, 'vote', { value: '3' })).statusCode, 401);
    await assert.rejects(stranger.connect(`/ws/planning/${id}`));
  });

  test('another organisation cannot see or change a session', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    const id = await sessionWith(first, 'Login page');

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');

    assert.deepEqual((await second('GET', sessions)).json(), []);
    assert.equal((await second('GET', `${sessions}/${id}`)).statusCode, 404);
    assert.equal((await act(second, id, 'vote', { value: '3' })).statusCode, 404);
    assert.equal((await act(second, id, 'stories', { title: 'Sneaky' })).statusCode, 404);
    // The connection is accepted (they are signed in) but closed without any data.
    await (await second.connect<PlanningState>(`/ws/planning/${id}`)).closed;

    assert.deepEqual(await votes(first, id), {});
    assert.equal((await stateFor(first, id)).stories.length, 1);
  });

  test('everyone with the session open sees changes as they happen', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const names = (state: PlanningState) => state.participants.map((person) => person.name);

    const ownerSocket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
    assert.deepEqual(names(await ownerSocket.waitFor(() => true)), ['owner']);

    const memberSocket = await member.connect<PlanningState>(`/ws/planning/${id}`);
    await ownerSocket.waitFor((state) => names(state).length === 2);

    // The owner is told the member has voted, but not what they voted.
    await act(member, id, 'vote', { value: '8' });
    const afterVote = await ownerSocket.waitFor((state) => state.votes.length === 1);
    assert.deepEqual(afterVote.votes, [
      { userId: afterVote.votes[0]!.userId, name: 'member', guest: false, value: null },
    ]);
    const memberView = await memberSocket.waitFor((state) => state.votes.length === 1);
    assert.equal(memberView.votes[0]!.value, '8');

    await act(owner, id, 'reveal');
    assert.equal((await ownerSocket.waitFor((state) => state.revealed)).votes[0]!.value, '8');

    memberSocket.close();
    await ownerSocket.waitFor((state) => names(state).length === 1);
    ownerSocket.close();
  });

  test('a removed member stops receiving updates', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const memberSocket = await member.connect<PlanningState>(`/ws/planning/${id}`);
    await memberSocket.waitFor(() => true);

    await removeMember(owner, memberId);
    await act(owner, id, 'stories', { title: 'Secret plans' });

    // The open connection is closed at the next change, and new ones are refused.
    await memberSocket.closed;
    await assert.rejects(member.connect(`/ws/planning/${id}`));
    assert.equal((await member('GET', `${sessions}/${id}`)).statusCode, 401);
  });
});

describe('managing sessions', () => {
  const names = async (call: Visitor, query = '') =>
    (await call('GET', `${sessions}${query}`)).json().map((session: { name: string }) => session.name);

  test('anyone in the organisation can rename a session, live', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const socket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await act(member, id, 'name', { name: '  Sprint 13  ' })).statusCode, 204);
    assert.equal((await socket.waitFor((state) => state.name === 'Sprint 13')).name, 'Sprint 13');
    assert.deepEqual(await names(owner), ['Sprint 13']);
    assert.equal((await act(member, id, 'name', { name: '' })).statusCode, 400);
    socket.close();
  });

  test('an archived session leaves the main list and is read-only until restored', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await sessionWith(owner);

    assert.equal((await act(member, id, 'archive')).statusCode, 204);
    assert.deepEqual(await names(owner), ['Sprint 12']);
    assert.deepEqual(await names(owner, '?archived=true'), ['Sprint 12']);
    const listed = (await owner('GET', `${sessions}?archived=true`)).json();
    assert.ok(listed[0].archivedAt);

    // It can still be opened, but nothing in it can change.
    const state = await stateFor(member, id);
    assert.equal(state.archived, true);
    assert.equal(state.stories.length, 1);
    assert.equal((await act(member, id, 'vote', { value: '3' })).statusCode, 409);
    assert.equal((await act(member, id, 'stories', { title: 'More' })).statusCode, 409);
    assert.equal((await act(member, id, 'name', { name: 'Renamed' })).statusCode, 409);
    assert.equal((await member('DELETE', `${sessions}/${id}/stories/${state.stories[0]!.id}`)).statusCode, 409);

    assert.equal((await act(member, id, 'restore')).statusCode, 204);
    assert.equal((await stateFor(member, id)).archived, false);
    assert.deepEqual(await names(owner, '?archived=true'), []);
    assert.equal((await act(member, id, 'vote', { value: '3' })).statusCode, 204);
  });

  test('only whoever started a session, an owner or an admin can delete it', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const ownersSession = await sessionWith(owner, 'Login page');
    const membersSession = await sessionWith(member, 'Password reset');

    assert.equal((await stateFor(member, ownersSession)).canDelete, false);
    assert.equal((await stateFor(member, membersSession)).canDelete, true);
    assert.equal((await stateFor(owner, membersSession)).canDelete, true);
    assert.equal((await member('DELETE', `${sessions}/${ownersSession}`)).statusCode, 403);
    assert.equal((await stateFor(owner, ownersSession)).stories.length, 1);

    // An admin can delete anyone's session.
    await owner('POST', '/api/auth/organization/update-member-role', { memberId, role: 'admin' });
    assert.equal((await stateFor(member, ownersSession)).canDelete, true);
    assert.equal((await member('DELETE', `${sessions}/${ownersSession}`)).statusCode, 204);
    assert.equal((await owner('DELETE', `${sessions}/${membersSession}`)).statusCode, 204);
    assert.deepEqual(await names(owner), []);
  });

  test('deleting a session removes its stories and votes and tells everyone who has it open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(member, id, 'vote', { value: '5' });
    const socket = await member.connect<PlanningState>(`/ws/planning/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await owner('DELETE', `${sessions}/${id}`)).statusCode, 204);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);
    assert.equal((await member('GET', `${sessions}/${id}`)).statusCode, 404);
    const [left] = await db.execute<{ stories: number; votes: number }>(sql`
      select (select count(*)::int from planning_stories where session_id = ${id}) as stories,
             (select count(*)::int from planning_votes) as votes`);
    assert.deepEqual({ ...left }, { stories: 0, votes: 0 });
  });

  test('another organisation cannot rename, archive or delete a session', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    const id = await sessionWith(first, 'Login page');

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');

    assert.equal((await act(second, id, 'name', { name: 'Mine now' })).statusCode, 404);
    assert.equal((await act(second, id, 'archive')).statusCode, 404);
    assert.equal((await second('DELETE', `${sessions}/${id}`)).statusCode, 404);
    assert.equal((await second('GET', `${sessions}?archived=true`)).json().length, 0);
    const state = await stateFor(first, id);
    assert.equal(state.name, 'Sprint 12');
    assert.equal(state.archived, false);
  });
});

describe('planning poker cards', () => {
  const deck = (name: Deck) => [...DECKS[name].cards];

  test('a session starts with the Fibonacci cards unless others are chosen', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    assert.deepEqual((await stateFor(owner, id)).cards, [...DEFAULT_CARDS]);

    const { id: sized } = (
      await owner('POST', sessions, { name: 'Sizing', cards: deck('t-shirt') })
    ).json();
    assert.deepEqual((await stateFor(owner, sized)).cards, ['XS', 'S', 'M', 'L', 'XL', 'XXL']);
  });

  test('sessions from before cards could be chosen have the Fibonacci ones', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner);
    // A row written the way it was before the column existed.
    const [found] = await db.execute<{ organization_id: string }>(
      sql`select organization_id from planning_sessions where id = ${id}`,
    );
    const [old] = await db.execute<{ id: string }>(sql`
      insert into planning_sessions (organization_id, name)
      values (${found!.organization_id}, 'Old') returning id`);
    assert.deepEqual((await stateFor(owner, old!.id)).cards, [...DEFAULT_CARDS]);
  });

  for (const name of Object.keys(DECKS) as Deck[]) {
    test(`voting and estimating with the ${DECKS[name].name} cards`, async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const cards = deck(name);
      const { id } = (await owner('POST', sessions, { name: 'Sprint 12', cards })).json();
      await act(owner, id, 'stories', { title: 'Login page' });

      // Every card can be voted with, plus ? and the break card.
      for (const value of [...cards, '?', '☕']) {
        assert.equal((await act(owner, id, 'vote', { value })).statusCode, 204, value);
      }
      const other = name === 't-shirt' ? '21' : 'XL';
      assert.equal((await act(member, id, 'vote', { value: other })).statusCode, 400);

      await act(owner, id, 'reveal');
      assert.equal((await act(owner, id, 'estimate', { value: '?' })).statusCode, 400);
      assert.equal((await act(owner, id, 'estimate', { value: other })).statusCode, 400);
      const last = cards[cards.length - 1]!;
      assert.equal((await act(owner, id, 'estimate', { value: last })).statusCode, 204);
      assert.equal((await stateFor(owner, id)).stories[0]!.estimate, last);
    });
  }

  test('a custom set of cards', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const cards = ['1', '1.5', 'Big', 'Huge'];
    const { id } = (await owner('POST', sessions, { name: 'Sprint 12', cards })).json();
    await act(owner, id, 'stories', { title: 'Login page' });

    assert.deepEqual((await stateFor(owner, id)).cards, cards);
    assert.equal((await act(owner, id, 'vote', { value: '1.5' })).statusCode, 204);
    assert.equal((await act(owner, id, 'vote', { value: '2' })).statusCode, 400);
    assert.equal((await act(owner, id, 'estimate', { value: 'Huge' })).statusCode, 204);
  });

  test('cards that cannot be used are refused', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const cards of [
      ['1'], // too few
      ['1', '1'], // repeated
      ['1', '?'], // ? is added for you
      ['1', 'Enormous'], // too long for a card
      ['1', ' 2'],
      ['1', '2,3'],
      Array.from({ length: 21 }, (_, index) => String(index)),
    ]) {
      const response = await owner('POST', sessions, { name: 'Sprint 12', cards });
      assert.equal(response.statusCode, 400, JSON.stringify(cards));
    }
  });

  test('the cards can be changed until someone votes on the current story', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');

    assert.equal((await act(member, id, 'cards', { cards: deck('t-shirt') })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).cards, deck('t-shirt'));
    assert.equal((await act(owner, id, 'vote', { value: 'M' })).statusCode, 204);

    const refused = await act(member, id, 'cards', { cards: deck('fibonacci') });
    assert.equal(refused.statusCode, 409);
    assert.deepEqual((await stateFor(owner, id)).cards, deck('t-shirt'));

    // Voting again clears the votes, so the cards can be changed again.
    await act(owner, id, 'reveal');
    await act(owner, id, 'reset');
    assert.equal((await act(member, id, 'cards', { cards: deck('fibonacci') })).statusCode, 204);
    assert.equal((await act(owner, id, 'cards', { cards: ['1'] })).statusCode, 400);
  });

  test('the cards of an archived session cannot be changed', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(owner, id, 'archive');
    assert.equal((await act(owner, id, 'cards', { cards: deck('t-shirt') })).statusCode, 409);
  });

  test("an owner or admin chooses the cards the organisation's sessions start with", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const defaults = '/api/planning/default-cards';
    assert.deepEqual((await member('GET', defaults)).json(), { cards: [...DEFAULT_CARDS] });

    assert.equal((await member('PUT', defaults, { cards: deck('t-shirt') })).statusCode, 403);
    assert.equal((await owner('PUT', defaults, { cards: ['1'] })).statusCode, 400);
    assert.equal((await owner('PUT', defaults, { cards: deck('t-shirt') })).statusCode, 204);
    assert.deepEqual((await member('GET', defaults)).json(), { cards: deck('t-shirt') });

    // New sessions start with them; whoever starts one can still choose others.
    const id = await sessionWith(member, 'Login page');
    assert.deepEqual((await stateFor(member, id)).cards, deck('t-shirt'));
    const { id: other } = (
      await member('POST', sessions, { name: 'Other', cards: deck('powers-of-two') })
    ).json();
    assert.deepEqual((await stateFor(member, other)).cards, deck('powers-of-two'));
  });

  test("another organisation's default cards are its own", async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    await first('PUT', '/api/planning/default-cards', { cards: deck('t-shirt') });

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');
    const id = await sessionWith(second, 'Login page');
    assert.deepEqual((await stateFor(second, id)).cards, [...DEFAULT_CARDS]);
  });
});
describe('facilitating a session', () => {
  /** Tries one of the actions only the facilitator can do, and returns the status code. */
  type Restricted = (call: Visitor, id: string) => Promise<number>;
  const secondStory = async (call: Visitor, id: string) =>
    (await stateFor(call, id)).stories[1]!.id;
  const restricted: Record<string, Restricted> = {
    'revealing the votes': async (call, id) => (await act(call, id, 'reveal')).statusCode,
    'voting again': async (call, id) => (await act(call, id, 'reset')).statusCode,
    'saving an estimate': async (call, id) =>
      (await act(call, id, 'estimate', { value: '5' })).statusCode,
    'choosing a story': async (call, id) =>
      (await act(call, id, 'current-story', { storyId: await secondStory(call, id) })).statusCode,
    'removing a story': async (call, id) =>
      (await call('DELETE', `${sessions}/${id}/stories/${await secondStory(call, id)}`)).statusCode,
  };

  const userId = async (call: Visitor) =>
    (await call('GET', '/api/auth/get-session')).json().user.id as string;

  /** Starts a session with two stories and turns facilitation on. */
  async function facilitatedBy(call: Visitor) {
    const id = await sessionWith(call, 'Login page', 'Password reset');
    assert.equal((await act(call, id, 'facilitated', { facilitated: true })).statusCode, 204);
    return id;
  }

  test('whoever starts a session is its facilitator, and it is not facilitated by default', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(member, 'Login page');

    const state = await stateFor(owner, id);
    assert.equal(state.facilitated, false);
    assert.equal(state.facilitatorVotes, true);
    assert.equal(state.canFacilitate, true);
    assert.equal(state.facilitatorId, await userId(member));
    assert.equal(state.canTakeOver, true); // the owner is an admin
    assert.equal((await stateFor(member, id)).canTakeOver, false);
  });

  for (const [name, run] of Object.entries(restricted)) {
    test(`${name}: facilitator, participant and admin`, async () => {
      const { owner, member } = await organisationWithMember(selfHosted);

      // The owner facilitates; the member is an ordinary participant.
      const ownersSession = await facilitatedBy(owner);
      assert.equal(await run(member, ownersSession), 403);
      assert.equal((await stateFor(member, ownersSession)).canFacilitate, false);
      assert.equal(await run(owner, ownersSession), 204);

      // The member facilitates; the owner is an admin but not the facilitator.
      const membersSession = await facilitatedBy(member);
      assert.equal(await run(owner, membersSession), 403);
      assert.equal((await stateFor(owner, membersSession)).canFacilitate, false);
      assert.equal(await run(member, membersSession), 204);

      // Taking over gives the admin the controls and takes them from the member.
      const another = await facilitatedBy(member);
      await act(owner, another, 'facilitator', { userId: await userId(owner) });
      assert.equal(await run(member, another), 403);
      assert.equal(await run(owner, another), 204);
    });

    test(`${name}: anyone, while the session is not facilitated`, async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const id = await sessionWith(owner, 'Login page', 'Password reset');
      assert.equal(await run(member, id), 204);
    });
  }

  test('everyone can still vote and add stories in a facilitated session', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await facilitatedBy(owner);
    assert.equal((await act(member, id, 'vote', { value: '5' })).statusCode, 204);
    assert.equal((await act(member, id, 'stories', { title: 'Logout' })).statusCode, 204);
  });

  test('only the facilitator, an owner or an admin can switch facilitation', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);

    // An admin who did not start the session can switch it on and off.
    const membersSession = await sessionWith(member, 'Login page');
    assert.equal(
      (await act(owner, membersSession, 'facilitated', { facilitated: true })).statusCode,
      204,
    );
    assert.equal((await stateFor(owner, membersSession)).facilitated, true);
    assert.equal(
      (await act(member, membersSession, 'facilitated', { facilitated: false })).statusCode,
      204,
    );

    // A participant who is neither is refused.
    const ownersSession = await sessionWith(owner, 'Login page');
    assert.equal(
      (await act(member, ownersSession, 'facilitated', { facilitated: true })).statusCode,
      403,
    );
    assert.equal(
      (await act(owner, ownersSession, 'facilitated', { facilitated: 'yes' })).statusCode,
      400,
    );
    assert.equal((await stateFor(owner, ownersSession)).facilitated, false);
  });

  test('handing over and taking over the role are seen live by everyone', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await facilitatedBy(owner);
    const ownerId = await userId(owner);
    const memberId = await userId(member);
    const ownerSocket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
    const memberSocket = await member.connect<PlanningState>(`/ws/planning/${id}`);
    await memberSocket.waitFor((state) => state.participants.length === 2);

    // A participant cannot take the role. Nor can it go to a stranger.
    assert.equal((await act(member, id, 'facilitator', { userId: memberId })).statusCode, 403);
    assert.equal(
      (await act(owner, id, 'facilitator', { userId: crypto.randomUUID() })).statusCode,
      404,
    );
    assert.equal((await act(owner, id, 'facilitator', { userId: 'nobody' })).statusCode, 400);

    // The facilitator hands it over.
    assert.equal((await act(owner, id, 'facilitator', { userId: memberId })).statusCode, 204);
    assert.equal(
      (await memberSocket.waitFor((state) => state.facilitatorId === memberId)).canFacilitate,
      true,
    );
    assert.equal(
      (await ownerSocket.waitFor((state) => state.facilitatorId === memberId)).canFacilitate,
      false,
    );

    // The owner is an admin, so can take it back, for when the facilitator has left.
    memberSocket.close();
    assert.equal((await act(owner, id, 'facilitator', { userId: ownerId })).statusCode, 204);
    const taken = await ownerSocket.waitFor((state) => state.facilitatorId === ownerId);
    assert.equal(taken.canFacilitate, true);
    assert.equal(taken.canTakeOver, false);
    ownerSocket.close();
  });

  test('the role cannot go to someone outside the organisation', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await facilitatedBy(owner);
    const outsider = visitor(hosted);
    await signUp(outsider, 'outsider@example.com');
    const response = await act(owner, id, 'facilitator', { userId: await userId(outsider) });
    assert.equal(response.statusCode, 404);
    assert.equal((await stateFor(owner, id)).facilitatorId, await userId(owner));
  });

  test('the facilitator chooses whether they vote', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await facilitatedBy(owner);
    await act(owner, id, 'vote', { value: '5' });

    // Only the facilitator can choose.
    assert.equal((await act(member, id, 'facilitator-votes', { votes: false })).statusCode, 403);
    assert.equal((await act(owner, id, 'facilitator-votes', { votes: false })).statusCode, 204);

    // A vote already cast is taken back, and no more can be cast.
    const state = await stateFor(owner, id);
    assert.equal(state.facilitatorVotes, false);
    assert.deepEqual(state.votes, []);
    assert.equal((await act(owner, id, 'vote', { value: '3' })).statusCode, 409);
    assert.equal((await act(member, id, 'vote', { value: '3' })).statusCode, 204);

    assert.equal((await act(owner, id, 'facilitator-votes', { votes: true })).statusCode, 204);
    assert.equal((await act(owner, id, 'vote', { value: '3' })).statusCode, 204);
  });

  test('not voting only applies while the session is facilitated', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await facilitatedBy(owner);
    await act(owner, id, 'facilitator-votes', { votes: false });
    await act(owner, id, 'facilitated', { facilitated: false });
    assert.equal((await act(owner, id, 'vote', { value: '3' })).statusCode, 204);
  });

  test('a new facilitator chooses afresh whether they vote', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await facilitatedBy(owner);
    await act(owner, id, 'facilitator-votes', { votes: false });

    await act(owner, id, 'facilitator', { userId: await userId(member) });
    assert.equal((await stateFor(member, id)).facilitatorVotes, true);
    assert.equal((await act(member, id, 'vote', { value: '3' })).statusCode, 204);
  });
});

describe('the session summary', () => {
  const summaryOf = async (call: Visitor, id: string) =>
    (await call('GET', `${sessions}/${id}/summary`)).json();

  test('counts the rounds and keeps the final round of votes', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page', 'Password reset');

    // First round: split. Vote again. Second round: agreed.
    await act(owner, id, 'vote', { value: '3' });
    await act(member, id, 'vote', { value: '13' });
    await act(owner, id, 'reveal');
    await act(owner, id, 'reset');
    await act(owner, id, 'vote', { value: '5' });
    await act(member, id, 'vote', { value: '8' });
    await act(owner, id, 'reveal');
    await act(owner, id, 'estimate', { value: '5' });

    const summary = await summaryOf(member, id);
    assert.deepEqual(
      summary.rows.map((row: { title: string; rounds: number; lowest: string | null }) => [
        row.title,
        row.rounds,
        row.lowest,
      ]),
      [
        ['Login page', 2, '5'],
        ['Password reset', 0, null],
      ],
    );
    assert.deepEqual(summary.rows[0].votes, ['5', '8']);
    assert.equal(summary.rows[0].highest, '8');
    assert.equal(summary.total, 5);
    assert.deepEqual(summary.unestimated, ['Password reset']);
    assert.match(summary.text, /Login page: 5 · votes 5–8 · 2 rounds/);
  });

  test('votes that were never revealed are not in it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(owner, id, 'vote', { value: '5' });

    assert.deepEqual((await summaryOf(owner, id)).rows[0].votes, []);
  });

  test('exports a CSV that opens in a spreadsheet', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, '=1+1, "quoted"');

    const response = await owner('GET', `${sessions}/${id}/summary.csv`);
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /^text\/csv; charset=utf-8/);
    assert.match(
      String(response.headers['content-disposition']),
      /^attachment; filename="Sprint-12-estimates\.csv"$/,
    );
    assert.equal(
      response.body,
      '\uFEFFTitle,Tracker,Key,URL,Estimate,Rounds,Votes\r\n"\'=1+1, ""quoted""",,,,,0,\r\n',
    );
  });

  test('is written in the language the person chose, and only the CSV header changes', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await member('POST', '/api/auth/update-user', { locale: 'de' });
    const id = await sessionWith(owner, 'Login page', 'Password reset');
    await act(owner, id, 'vote', { value: '3' });
    await act(member, id, 'vote', { value: '5' });
    await act(owner, id, 'reveal');
    await act(owner, id, 'estimate', { value: '5' });

    assert.equal(
      (await summaryOf(member, id)).text,
      [
        'Sprint 12 \u2013 Sch\u00E4tzungen',
        '',
        '\u2022 Login page: 5 \u00B7 Stimmen 3\u20135 \u00B7 1 Runde',
        '\u2022 Password reset: keine Sch\u00E4tzung',
        '',
        '1 von 2 Stories gesch\u00E4tzt',
        'Summe: 5',
        'Noch ohne Sch\u00E4tzung: Password reset',
      ].join('\n'),
    );
    // The owner has chosen no language, so theirs is in English.
    assert.match((await summaryOf(owner, id)).text, /^Sprint 12 \u2013 estimates\n/);

    const english = (await owner('GET', `${sessions}/${id}/summary.csv`)).body.split('\r\n');
    const german = (await member('GET', `${sessions}/${id}/summary.csv`)).body.split('\r\n');
    assert.equal(english[0], '\uFEFFTitle,Tracker,Key,URL,Estimate,Rounds,Votes');
    assert.equal(german[0], '\uFEFFTitel,Tracker,Schl\u00FCssel,URL,Sch\u00E4tzung,Runden,Stimmen');
    assert.deepEqual(german.slice(1), english.slice(1));
  });

  test('anyone in the organisation can open it; nobody outside it can', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    for (const path of ['summary', 'summary.csv']) {
      assert.equal((await member('GET', `${sessions}/${id}/${path}`)).statusCode, 200);
    }

    const first = visitor(hosted);
    await signUp(first, 'summary-first@example.com');
    await createOrganisation(first, 'Acme');
    const hostedId = await sessionWith(first, 'Login page');
    const second = visitor(hosted);
    await signUp(second, 'summary-second@example.com');
    await createOrganisation(second, 'Globex');
    const nobody = visitor(hosted);

    for (const path of ['summary', 'summary.csv']) {
      assert.equal((await second('GET', `${sessions}/${hostedId}/${path}`)).statusCode, 404);
      assert.equal((await nobody('GET', `${sessions}/${hostedId}/${path}`)).statusCode, 401);
    }
  });
});

describe('adding, editing and ordering stories', () => {
  const titlesOf = async (call: Visitor, id: string) =>
    (await stateFor(call, id)).stories.map((story) => story.title);

  const move = (call: Visitor, id: string, storyId: string, body: object) =>
    call('POST', `${sessions}/${id}/stories/${storyId}/move`, body);

  /** The stored places and titles of a session's stories, in place order. */
  const stored = async (id: string) => {
    const rows = (await db.execute(
      sql`select organization_id, title, position from planning_stories where session_id = ${id} order by position, created_at, id`,
    )) as unknown as { organization_id: string; title: string; position: number }[];
    const { getOrgCrypto, isEncryptedValue } = await import('./org-crypto.ts');
    const { planningStoriesCodec } = await import('./org-codecs.ts');
    return Promise.all(
      rows.map(async (row) => {
        assert.equal(isEncryptedValue(row.title), true);
        const orgCrypto = await getOrgCrypto(row.organization_id);
        return {
          title: planningStoriesCodec.decrypt(orgCrypto, { title: row.title }).title,
          position: row.position,
        };
      }),
    );
  };

  test('a pasted list of 50 lines adds 50 stories in one request, skipping blank lines', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
    const lines = Array.from({ length: 50 }, (_, index) => `  Story ${index + 1}  `);
    lines.splice(10, 0, '', '   ');

    const response = await owner('POST', `${sessions}/${id}/stories/bulk`, { titles: lines });
    assert.equal(response.statusCode, 204);
    const state = await stateFor(owner, id);
    assert.deepEqual(
      state.stories.map((story) => story.title),
      Array.from({ length: 50 }, (_, index) => `Story ${index + 1}`),
    );
    // Estimating starts with the first one.
    assert.equal(state.currentStoryId, state.stories[0]!.id);

    // More are added after those already there.
    await owner('POST', `${sessions}/${id}/stories/bulk`, { titles: ['Last'] });
    assert.equal((await titlesOf(owner, id)).at(-1), 'Last');
  });

  test('a list needs a title, at most 100 of them, each of a sensible length', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'One');
    const bulk = (titles: string[]) => owner('POST', `${sessions}/${id}/stories/bulk`, { titles });

    assert.equal((await bulk(['', '  '])).statusCode, 400);
    assert.equal((await bulk(Array.from({ length: 101 }, (_, i) => `S${i}`))).statusCode, 400);
    assert.equal((await bulk(['x'.repeat(201)])).statusCode, 400);
    assert.equal((await bulk(Array.from({ length: 100 }, (_, i) => `S${i}`))).statusCode, 204);
    assert.equal((await titlesOf(owner, id)).length, 101);
  });

  test('a title can be fixed, and an imported story keeps its link', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Logn page');
    const [story] = (await stateFor(owner, id)).stories;
    const rename = (call: Visitor, title: string) =>
      call('POST', `${sessions}/${id}/stories/${story!.id}/title`, { title });

    assert.equal((await rename(member, '  Login page ')).statusCode, 204);
    assert.deepEqual(await titlesOf(owner, id), ['Login page']);
    assert.equal((await rename(owner, '   ')).statusCode, 400);

    await db.execute(
      sql`update planning_stories set source = 'jira', external_id = '1', external_key = 'WEB-1', external_url = 'https://example.atlassian.net/browse/WEB-1' where id = ${story!.id}`,
    );
    assert.equal((await rename(owner, 'Sign in')).statusCode, 204);
    const [renamed] = (await stateFor(owner, id)).stories;
    assert.equal(renamed!.title, 'Sign in');
    assert.equal(renamed!.externalKey, 'WEB-1');
    assert.equal(renamed!.externalUrl, 'https://example.atlassian.net/browse/WEB-1');
    const missing = await owner('POST', `${sessions}/${id}/stories/not-a-story/title`, { title: 'x' });
    assert.equal(missing.statusCode, 404);
  });

  test('labels can be given to a story, each once, and a typed-in story has nothing to send', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const [story] = (await stateFor(owner, id)).stories;
    const path = `${sessions}/${id}/stories/${story!.id}`;
    const label = (labels: unknown) => member('POST', `${path}/labels`, { labels });

    assert.equal((await label([' auth ', 'web', 'auth'])).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).currentStoryDetails!.labels, ['auth', 'web']);
    assert.equal((await label(['   '])).statusCode, 400);
    assert.equal((await label(Array.from({ length: 51 }, (_, index) => `label-${index}`))).statusCode, 400);

    // Not linked to an issue, with no tracker to create it in.
    const sync = (await owner('GET', `${path}/tracker`)).json();
    assert.deepEqual(
      { source: sync.source, unsent: sync.unsent, error: sync.error, busy: sync.busy, canSend: sync.canSend, targets: sync.targets },
      { source: null, unsent: [], error: null, busy: false, canSend: true, targets: [] },
    );
    assert.equal((await owner('POST', `${path}/send`)).statusCode, 409);
    const nowhere = await owner('POST', `${path}/create-issue`, { provider: 'linear' });
    assert.equal(nowhere.statusCode, 404);
    assert.match(nowhere.json().message, /Linear is not connected/);
  });

  test('another organisation cannot change a story or send it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const path = `${sessions}/${id}/stories/${(await stateFor(owner, id)).stories[0]!.id}`;
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');

    assert.equal((await stranger('POST', `${path}/labels`, { labels: ['x'] })).statusCode, 404);
    assert.equal((await stranger('GET', `${path}/tracker`)).statusCode, 404);
    assert.equal((await stranger('GET', `${path}/labels`)).statusCode, 404);
    assert.equal((await stranger('POST', `${path}/send`)).statusCode, 404);
    assert.equal((await stranger('POST', `${path}/create-issue`, { provider: 'jira' })).statusCode, 404);
    assert.deepEqual((await stateFor(owner, id)).currentStoryDetails!.labels, []);
  });

  test('stories move up and down, or in front of another, and the order is shared', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'A', 'B', 'C', 'D');
    const ids = Object.fromEntries(
      (await stateFor(owner, id)).stories.map((story) => [story.title, story.id]),
    ) as Record<string, string>;

    assert.equal((await move(member, id, ids.C!, { direction: 'up' })).statusCode, 204);
    assert.deepEqual(await titlesOf(owner, id), ['A', 'C', 'B', 'D']);
    await move(owner, id, ids.A!, { direction: 'up' }); // already first: nothing changes
    await move(owner, id, ids.D!, { direction: 'down' }); // already last: nothing changes
    assert.deepEqual(await titlesOf(owner, id), ['A', 'C', 'B', 'D']);
    await move(owner, id, ids.D!, { beforeId: ids.C! });
    assert.deepEqual(await titlesOf(member, id), ['A', 'D', 'C', 'B']);
    await move(owner, id, ids.A!, { beforeId: null });
    assert.deepEqual(await titlesOf(member, id), ['D', 'C', 'B', 'A']);

    // Not a story of this session, and a story that is gone.
    assert.equal((await move(owner, id, ids.A!, { beforeId: crypto.randomUUID() })).statusCode, 404);
    assert.equal((await move(owner, id, crypto.randomUUID(), { direction: 'up' })).statusCode, 404);
    assert.equal((await move(owner, id, ids.A!, { direction: 'sideways' })).statusCode, 400);
    const other = await sessionWith(owner, 'Elsewhere');
    const [elsewhere] = (await stateFor(owner, other)).stories;
    assert.equal((await move(owner, id, ids.A!, { beforeId: elsewhere!.id })).statusCode, 404);
    assert.deepEqual(await titlesOf(owner, id), ['D', 'C', 'B', 'A']);

    // The summary lists the stories in the same order.
    const summary = (await owner('GET', `${sessions}/${id}/summary`)).json();
    assert.deepEqual(
      summary.rows.map((row: { title: string }) => row.title),
      ['D', 'C', 'B', 'A'],
    );
  });

  test('two people moving stories at the same moment both get their move', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const titles = ['1', '2', '3', '4', '5', '6'];
    const moveTo = (list: string[], title: string, to: (without: string[]) => number) => {
      const without = list.filter((item) => item !== title);
      without.splice(to(without), 0, title);
      return without;
    };
    // What each of the three requests below does to a list.
    const changes = [
      (list: string[]) => moveTo(list, '1', () => list.indexOf('1') + 1),
      (list: string[]) => moveTo(list, '4', () => list.indexOf('4') - 1),
      (list: string[]) => moveTo(list, '6', (without) => without.indexOf('2')),
    ];
    const orders = (items: typeof changes): (typeof changes)[] =>
      items.length <= 1
        ? [items]
        : items.flatMap((item, index) =>
            orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
          );
    // The lists that doing them one after the other, in any order, can end with.
    const possible = new Set(
      orders(changes).map((order) => order.reduce((list, change) => change(list), titles).join()),
    );

    for (let round = 0; round < 5; round++) {
      const id = await sessionWith(owner, ...titles);
      const ids = Object.fromEntries(
        (await stateFor(owner, id)).stories.map((story) => [story.title, story.id]),
      ) as Record<string, string>;

      const responses = await Promise.all([
        move(owner, id, ids['1']!, { direction: 'down' }),
        move(member, id, ids['4']!, { direction: 'up' }),
        move(owner, id, ids['6']!, { beforeId: ids['2']! }),
      ]);
      assert.deepEqual(
        responses.map((response) => response.statusCode),
        [204, 204, 204],
      );

      // Nothing lost or doubled, and the places are 0 to 5 with no two alike.
      const rows = await stored(id);
      assert.deepEqual(
        rows.map((row) => row.position),
        [0, 1, 2, 3, 4, 5],
      );
      assert.deepEqual([...rows.map((row) => row.title)].sort(), titles);
      assert.deepEqual(
        await titlesOf(owner, id),
        rows.map((row) => row.title),
      );
      assert.ok(possible.has(rows.map((row) => row.title).join()), rows.map((row) => row.title).join());
    }
  });

  test('stories added at the same moment each get a place of their own', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
    await Promise.all([
      owner('POST', `${sessions}/${id}/stories/bulk`, { titles: ['a1', 'a2', 'a3'] }),
      member('POST', `${sessions}/${id}/stories/bulk`, { titles: ['b1', 'b2', 'b3'] }),
      owner('POST', `${sessions}/${id}/stories`, { title: 'c1' }),
    ]);
    assert.deepEqual(
      (await stored(id)).map((row) => row.position),
      [0, 1, 2, 3, 4, 5, 6],
    );
  });

  test('stories sharing a place are listed by when they were made, and a move settles them', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Newest', 'Oldest', 'Middle');
    const ids = Object.fromEntries((await stateFor(owner, id)).stories.map((story) => [story.title, story.id])) as Record<
      string,
      string
    >;
    // Stories made before places existed, or together by a refinement, all share one.
    await db.execute(
      sql`update planning_stories set position = 0, created_at = case id when ${ids.Oldest}::uuid then now() - interval '2 days' when ${ids.Middle}::uuid then now() - interval '1 day' else now() end where session_id = ${id}`,
    );
    assert.deepEqual(await titlesOf(owner, id), ['Oldest', 'Middle', 'Newest']);

    const [oldest] = (await stateFor(owner, id)).stories;
    await move(owner, id, oldest!.id, { direction: 'down' });
    assert.deepEqual(await titlesOf(owner, id), ['Middle', 'Oldest', 'Newest']);
    assert.deepEqual(
      (await stored(id)).map((row) => row.position),
      [0, 1, 2],
    );
  });

  test('the migration gives existing stories the places of the order they were listed in', async () => {
    // The statement the migration ends with, run on stories that all start at 0.
    const migration = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../drizzle/0020_brave_dragon_lord.sql', import.meta.url), 'utf8'),
    );
    const backfill = migration.split('--> statement-breakpoint').at(-1)!.trim();
    assert.match(backfill, /UPDATE "planning_stories"/);

    const { owner } = await organisationWithMember(selfHosted);
    const first = await sessionWith(owner, 'C', 'A', 'B');
    const second = await sessionWith(owner, 'Z', 'Y');
    const ids = Object.fromEntries(
      [...(await stateFor(owner, first)).stories, ...(await stateFor(owner, second)).stories].map((story) => [
        story.title,
        story.id,
      ]),
    ) as Record<string, string>;
    await db.execute(
      sql`update planning_stories set position = 0, created_at = case id when ${ids.A}::uuid then now() - interval '3 days' when ${ids.B}::uuid then now() - interval '2 days' when ${ids.C}::uuid then now() - interval '1 day' when ${ids.Y}::uuid then now() - interval '1 day' else now() end`,
    );
    await db.execute(sql.raw(backfill));
    assert.deepEqual(
      (await stored(first)).map((row) => [row.title, row.position]),
      [['A', 0], ['B', 1], ['C', 2]],
    );
    assert.deepEqual(
      (await stored(second)).map((row) => [row.title, row.position]),
      [['Y', 0], ['Z', 1]],
    );
  });

  test('only the facilitator of a facilitated session can rename, move or skip ahead', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'A', 'B', 'C');
    await act(owner, id, 'facilitated', { facilitated: true });
    const [a, , c] = (await stateFor(owner, id)).stories;
    const rename = (call: Visitor, title: string) =>
      call('POST', `${sessions}/${id}/stories/${a!.id}/title`, { title });

    assert.equal((await rename(member, 'x')).statusCode, 403);
    assert.equal((await move(member, id, a!.id, { direction: 'down' })).statusCode, 403);
    assert.equal((await act(member, id, 'next-story')).statusCode, 403);
    assert.deepEqual(await titlesOf(owner, id), ['A', 'B', 'C']);
    assert.equal((await stateFor(owner, id)).currentStoryId, a!.id);

    assert.equal((await rename(owner, 'Alpha')).statusCode, 204);
    assert.equal((await move(owner, id, a!.id, { direction: 'down' })).statusCode, 204);
    assert.equal((await act(owner, id, 'next-story')).statusCode, 204);
    // The current story, A, now sits second, so C comes next.
    assert.equal((await stateFor(member, id)).currentStoryId, c!.id);
    assert.deepEqual(await titlesOf(member, id), ['B', 'Alpha', 'C']);

    // Anyone may add stories, as before.
    const added = await member('POST', `${sessions}/${id}/stories/bulk`, { titles: ['D'] });
    assert.equal(added.statusCode, 204);
  });

  test('next story skips those with an estimate and starts again from the top', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'A', 'B', 'C');
    const [a, b, c] = (await stateFor(owner, id)).stories;
    const current = async () => (await stateFor(owner, id)).currentStoryId;

    await act(owner, id, 'next-story');
    assert.equal(await current(), b!.id);
    await db.execute(sql`update planning_stories set estimate = '3' where id = ${c!.id}`);
    await act(owner, id, 'next-story'); // C has an estimate, so back to A
    assert.equal(await current(), a!.id);

    await db.execute(
      sql`update planning_stories set estimate = '3' where id in (${a!.id}, ${b!.id})`,
    );
    assert.equal((await act(owner, id, 'next-story')).statusCode, 409);
    assert.equal(await current(), a!.id);
  });

  test('an archived session cannot be changed', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'A', 'B');
    const [a] = (await stateFor(owner, id)).stories;
    await act(owner, id, 'archive');
    assert.equal((await move(owner, id, a!.id, { direction: 'down' })).statusCode, 409);
    const added = await owner('POST', `${sessions}/${id}/stories/bulk`, { titles: ['C'] });
    assert.equal(added.statusCode, 409);
    assert.equal((await act(owner, id, 'next-story')).statusCode, 409);
  });
});

describe('suggesting an estimate', () => {
  const fibonacci = [...DECKS.fibonacci.cards];
  const powers = [...DECKS['powers-of-two'].cards];
  const tShirt = [...DECKS['t-shirt'].cards];

  test('Fibonacci: the card nearest the median, and the higher one halfway between', () => {
    assert.equal(suggestEstimate(['5', '5', '5'], fibonacci), '5');
    assert.equal(suggestEstimate(['3', '5', '8'], fibonacci), '5');
    assert.equal(suggestEstimate(['2', '3', '13'], fibonacci), '3');
    assert.equal(suggestEstimate(['3', '5'], fibonacci), '5'); // 4 is halfway
    assert.equal(suggestEstimate(['8', '13'], fibonacci), '13'); // 10.5 is halfway: the higher
    assert.equal(suggestEstimate(['1', '2', '8', '13'], fibonacci), '5'); // median 5
    assert.equal(suggestEstimate(['0'], fibonacci), '0');
  });

  test('powers of two: the median can sit between cards', () => {
    assert.equal(suggestEstimate(['4', '4', '16'], powers), '4');
    assert.equal(suggestEstimate(['2', '8'], powers), '4'); // 5 is nearer 4
    assert.equal(suggestEstimate(['1', '4'], powers), '2'); // 2.5 is nearer 2
    assert.equal(suggestEstimate(['8', '16'], powers), '16'); // 12 is halfway
    assert.equal(suggestEstimate(['0', '1', '32'], powers), '1');
  });

  test('? and the break card are ignored', () => {
    assert.equal(suggestEstimate(['?', '?', '?', '5', '8'], fibonacci), '8');
    assert.equal(suggestEstimate(['☕', '3'], fibonacci), '3');
    assert.equal(suggestEstimate(['?', '☕'], fibonacci), null);
    assert.equal(suggestEstimate([], fibonacci), null);
  });

  test('T-shirt sizes use the order of the deck', () => {
    assert.equal(suggestEstimate(['M', 'M', 'XXL'], tShirt), 'M');
    assert.equal(suggestEstimate(['S', 'L', 'XL'], tShirt), 'L');
    assert.equal(suggestEstimate(['XS', 'XXL'], tShirt), 'L'); // places 0 and 5: 2.5, the higher is L
    assert.equal(suggestEstimate(['S', 'M'], tShirt), 'M');
    assert.equal(suggestEstimate(['?', 'XL'], tShirt), 'XL');
  });

  test('custom decks: numbers by value, anything else by place', () => {
    assert.equal(suggestEstimate(['1', '1.5', '10'], ['1', '1.5', '2', '10']), '1.5');
    assert.equal(suggestEstimate(['½', '5'], ['½', '1', '5']), '1'); // 2.75 is nearer 1 than 5
    // A deck that is not in order is still read by value.
    assert.equal(suggestEstimate(['8', '3', '5'], ['8', '5', '3']), '5');
    // A deck with a word in it has no numbers, so its order is used.
    assert.equal(suggestEstimate(['Small', 'Big', 'Big'], ['Tiny', 'Small', 'Big', 'Huge']), 'Big');
    assert.equal(suggestEstimate(['1', '2', 'Many'], ['1', '2', 'Many']), '2');
  });
});

describe('observers', () => {
  const role = (call: Visitor, id: string, body: { role: 'voter' | 'observer'; personId?: string }) =>
    act(call, id, 'role', body);
  const idOf = async (call: Visitor, id: string) => (await stateFor(call, id)).viewerId;

  /** Turns the session's guest link on and has a guest join by it. */
  async function guestOf(owner: Visitor, id: string) {
    await act(owner, id, 'guest-link');
    const link = (await stateFor(owner, id)).guestLink!;
    const guest = visitor(selfHosted);
    const joined = await guest('POST', `/api/guest/links/${link}/join`, { name: 'Gwen' });
    assert.equal(joined.statusCode, 200);
    return guest;
  }

  test('a session with observers reveals when every voter has voted', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const guest = await guestOf(owner, id);
    assert.equal((await role(member, id, { role: 'observer' })).statusCode, 204);

    const sockets = await Promise.all(
      [owner, member, guest].map((call) => call.connect<PlanningState>(`/ws/planning/${id}`)),
    );
    const everyone = await sockets[0]!.waitFor((state) => state.participants.length === 3);
    const voters = everyone.participants.filter((person) => !everyone.observers.includes(person.userId));
    assert.deepEqual(everyone.observers, [await idOf(member, id)]);
    assert.deepEqual(voters.map((person) => person.name).sort(), ['Gwen', 'owner']);

    // Every voter has voted once the two of them have; the observer is not waited for.
    await act(owner, id, 'vote', { value: '3' });
    await act(guest, id, 'vote', { value: '5' });
    const voted = await sockets[0]!.waitFor((state) => state.votes.length === 2);
    assert.deepEqual(
      voted.votes.map((vote) => vote.userId).sort(),
      voters.map((person) => person.userId).sort(),
    );

    assert.equal((await act(owner, id, 'reveal')).statusCode, 204);
    const revealed = await sockets[1]!.waitFor((state) => state.revealed);
    assert.deepEqual(Object.fromEntries(revealed.votes.map((vote) => [vote.name, vote.value])), {
      Gwen: '5',
      owner: '3',
    });
    for (const socket of sockets) socket.close();
  });

  test('observers cannot vote, watching takes back their vote, and the role is kept', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(member, id, 'vote', { value: '5' });

    assert.equal((await role(member, id, { role: 'observer' })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).votes, []);
    assert.equal((await act(member, id, 'vote', { value: '8' })).statusCode, 409);

    // Coming back to the session later, they are still watching.
    const socket = await member.connect<PlanningState>(`/ws/planning/${id}`);
    assert.deepEqual((await socket.waitFor(() => true)).observers, [await idOf(member, id)]);
    socket.close();
    assert.equal((await act(member, id, 'vote', { value: '8' })).statusCode, 409);

    // They can go back to voting.
    assert.equal((await role(member, id, { role: 'voter' })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).observers, []);
    assert.equal((await act(member, id, 'vote', { value: '8' })).statusCode, 204);
  });

  test('the host can change anyone’s role, and nobody else can change someone else’s', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(owner, id, 'facilitated', { facilitated: true });
    const guest = await guestOf(owner, id);
    const [ownerId, memberId, guestId] = await Promise.all(
      [owner, member, guest].map((call) => idOf(call, id)),
    );

    assert.equal((await role(member, id, { role: 'observer', personId: ownerId })).statusCode, 403);
    assert.equal((await role(guest, id, { role: 'observer', personId: memberId })).statusCode, 403);
    assert.deepEqual((await stateFor(owner, id)).observers, []);

    assert.equal((await role(owner, id, { role: 'observer', personId: memberId })).statusCode, 204);
    assert.equal((await role(owner, id, { role: 'observer', personId: guestId })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).observers.sort(), [memberId, guestId].sort());
    assert.equal((await act(member, id, 'vote', { value: '3' })).statusCode, 409);
    assert.equal((await act(guest, id, 'vote', { value: '3' })).statusCode, 409);

    assert.equal((await role(owner, id, { role: 'voter', personId: memberId })).statusCode, 204);
    assert.equal((await act(member, id, 'vote', { value: '3' })).statusCode, 204);

    // Only people in the session can be given a role.
    const elsewhere = await sessionWith(owner, 'Elsewhere');
    const otherGuest = await idOf(await guestOf(owner, elsewhere), elsewhere);
    assert.equal((await role(owner, id, { role: 'observer', personId: otherGuest })).statusCode, 404);
    assert.equal(
      (await role(owner, id, { role: 'observer', personId: crypto.randomUUID() })).statusCode,
      404,
    );
  });

  test('a guest can be an observer', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    const guest = await guestOf(owner, id);
    const guestId = await idOf(guest, id);

    assert.equal((await role(guest, id, { role: 'observer' })).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).observers, [guestId]);
    assert.deepEqual((await stateFor(guest, id)).observers, [guestId]);
    assert.equal((await act(guest, id, 'vote', { value: '3' })).statusCode, 409);

    assert.equal((await role(guest, id, { role: 'voter' })).statusCode, 204);
    assert.equal((await act(guest, id, 'vote', { value: '3' })).statusCode, 204);
  });

  test('a host who does not vote is an observer, and either way back to voting works', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(owner, id, 'facilitated', { facilitated: true });
    const ownerId = await idOf(owner, id);

    await act(owner, id, 'facilitator-votes', { votes: false });
    assert.deepEqual((await stateFor(owner, id)).observers, [ownerId]);
    assert.equal((await role(owner, id, { role: 'voter' })).statusCode, 204);
    let state = await stateFor(owner, id);
    assert.deepEqual([state.observers, state.facilitatorVotes], [[], true]);

    // Watching by role reads as not voting to the host's own switch, and that switch ends it.
    await role(owner, id, { role: 'observer' });
    state = await stateFor(owner, id);
    assert.deepEqual([state.observers, state.facilitatorVotes], [[ownerId], false]);
    assert.equal((await act(owner, id, 'vote', { value: '3' })).statusCode, 409);
    await act(owner, id, 'facilitator-votes', { votes: true });
    assert.deepEqual((await stateFor(owner, id)).observers, []);
    assert.equal((await act(owner, id, 'vote', { value: '3' })).statusCode, 204);
  });

  test('observers are not waited for in an async session, nor reminded', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id } = (await owner('POST', sessions, { name: 'Sprint 12', async: {} })).json();
    await act(owner, id, 'stories', { title: 'Login page' });
    const storyId = (await stateFor(owner, id)).stories[0]!.id;
    await act(member, id, 'async/vote', { storyId, value: '5' });

    await role(member, id, { role: 'observer' });
    assert.equal((await act(member, id, 'async/vote', { storyId, value: '5' })).statusCode, 409);
    const state = await stateFor(owner, id);
    assert.deepEqual(
      state.async!.people!.map((person) => person.name),
      ['owner'],
    );
    assert.equal((await stateFor(member, id)).async!.mine, null);

    // The reminder near the end time goes to the voter who has not finished, not to the observer.
    await db.execute(sql`
      update planning_sessions
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);
    await runAsyncMeetings(async (email) => void outbox.push(email));
    assert.deepEqual(
      outbox.map((email) => email.to),
      ['owner@example.com'],
    );
  });

  test('watching takes back votes on stories left before their reveal too', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page', 'Password reset');
    const [first, second] = (await stateFor(owner, id)).stories;
    await act(owner, id, 'vote', { value: '3' });
    await act(member, id, 'vote', { value: '5' });
    await act(owner, id, 'current-story', { storyId: second!.id });

    await role(member, id, { role: 'observer' });
    await act(owner, id, 'current-story', { storyId: first!.id });
    assert.equal((await act(owner, id, 'reveal')).statusCode, 204);
    assert.deepEqual(await votes(owner, id), { owner: '3' });
  });

  test('a vote already revealed stays when its voter starts watching', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await sessionWith(owner, 'Login page');
    await act(owner, id, 'vote', { value: '3' });
    await act(member, id, 'vote', { value: '5' });
    await act(owner, id, 'reveal');

    assert.equal((await role(member, id, { role: 'observer' })).statusCode, 204);
    assert.deepEqual(await votes(owner, id), { member: '5', owner: '3' });

    // The next round goes on without them.
    await act(owner, id, 'reset');
    assert.equal((await act(member, id, 'vote', { value: '5' })).statusCode, 409);
  });
});
