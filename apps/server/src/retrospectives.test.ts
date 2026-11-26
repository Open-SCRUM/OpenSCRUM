import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  ICEBREAKER_COUNT,
  pickIcebreaker,
  RETRO_TEMPLATES,
  SESSION_DELETED_CLOSE_CODE,
  type GuestLinkInfo,
  type MeetingGuestState,
  type RetroColumn,
  type RetrospectiveState,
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

const { LINK_EXPIRED } = await import('./guests.ts');

const base = '/api/retrospectives';

/** One of the web app's message files. */
const webMessages = (locale: string, namespace: string) =>
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, `../../web/src/locales/${locale}/${namespace}.json`), 'utf8'),
  );

/** Starts a retrospective and returns its id. */
async function start(call: Visitor, body: object = { name: 'Sprint 12' }) {
  const response = await call('POST', base, body);
  assert.equal(response.statusCode, 200);
  return response.json().id as string;
}

const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as RetrospectiveState;

const act = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${base}/${id}/${path}`, body);

const write = (call: Visitor, id: string, text: string, column = 'went-well') =>
  act(call, id, 'cards', { column, text });

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

/** Moves a retrospective on to `phase`, one step at a time. */
async function moveTo(call: Visitor, id: string, phase: 'group' | 'vote' | 'discuss') {
  const steps = ['write', 'group', 'vote', 'discuss'];
  const current = (await stateFor(call, id)).phase;
  for (const from of steps.slice(steps.indexOf(current), steps.indexOf(phase))) {
    assert.equal((await act(call, id, 'next', { from })).statusCode, 204);
  }
}

/** Someone signed in to an organisation of their own. */
async function outsider() {
  const call = visitor(hosted);
  await signUp(call, 'outsider@example.com');
  await createOrganisation(call, 'Other');
  return call;
}

describe('retrospectives', () => {
  test('a new retrospective starts with writing and is listed newest first', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await start(owner, { name: 'Sprint 11' });
    const id = await start(member, { name: 'Sprint 12' });

    const state = await stateFor(owner, id);
    assert.equal(state.name, 'Sprint 12');
    assert.equal(state.phase, 'write');
    assert.equal(state.votesPerPerson, 3);
    assert.equal(state.votesLeft, 3);
    assert.deepEqual(state.cards, []);

    const listed = (await owner('GET', base)).json();
    assert.deepEqual(
      listed.map((retrospective: { name: string }) => retrospective.name),
      ['Sprint 12', 'Sprint 11'],
    );
    assert.equal((await owner('POST', base, { name: ' ' })).statusCode, 400);
  });

  test('cards are hidden from everyone else until they are revealed', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'Standups were short');
    await write(member, id, 'Too many meetings', 'to-improve');

    // Each person sees only their own cards, and only a count of the others'.
    const ownersView = await stateFor(owner, id);
    assert.deepEqual(
      ownersView.cards.map((card) => [card.text, card.mine]),
      [['Standups were short', true]],
    );
    assert.equal(ownersView.hiddenCards, 1);
    // The hidden card's text is nowhere in what the server sends.
    assert.ok(!JSON.stringify(ownersView).includes('Too many meetings'));
    const membersView = await stateFor(member, id);
    assert.deepEqual(
      membersView.cards.map((card) => card.text),
      ['Too many meetings'],
    );

    // A card has to be for one of the board's columns.
    assert.equal((await write(owner, id, 'Hm', 'nope')).statusCode, 400);

    // Anyone can reveal. Afterwards everyone sees every card but not who wrote it.
    assert.equal((await act(member, id, 'next', { from: 'write' })).statusCode, 204);
    for (const call of [owner, member]) {
      const state = await stateFor(call, id);
      assert.equal(state.phase, 'group');
      assert.equal(state.hiddenCards, 0);
      assert.deepEqual(state.cards.map((card) => card.text).sort(), [
        'Standups were short',
        'Too many meetings',
      ]);
      assert.ok(!JSON.stringify(state).includes('authorId'));
      assert.equal(state.cards.filter((card) => card.mine).length, 1);
    }

    // No more cards once they are revealed.
    assert.equal((await write(owner, id, 'Late')).statusCode, 409);
  });

  test('you can take back your own card, and only yours, while writing', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'Mine');
    const [card] = (await stateFor(owner, id)).cards;

    await member('DELETE', `${base}/${id}/cards/${card!.id}`);
    assert.equal((await stateFor(owner, id)).cards.length, 1);
    await owner('DELETE', `${base}/${id}/cards/${card!.id}`);
    assert.equal((await stateFor(owner, id)).cards.length, 0);
  });

  test('a step is not skipped when two people move on at once', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await act(owner, id, 'next', { from: 'write' });
    await act(member, id, 'next', { from: 'write' });
    assert.equal((await stateFor(owner, id)).phase, 'group');

    await moveTo(owner, id, 'discuss');
    assert.equal((await act(owner, id, 'next', { from: 'discuss' })).statusCode, 409);
  });

  test('cards are grouped, and a group can be titled', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'Slow builds');
    await write(member, id, 'CI is flaky');
    await write(member, id, 'Lunch', 'ideas');

    // Grouping waits until the cards are revealed.
    const [first] = (await stateFor(owner, id)).cards;
    assert.equal((await act(owner, id, 'groups', { cardId: first!.id })).statusCode, 409);
    await moveTo(owner, id, 'group');

    const cards = (await stateFor(owner, id)).cards;
    const idOf = (text: string) => cards.find((card) => card.text === text)!.id;
    assert.equal((await act(owner, id, 'groups', { cardId: idOf('Slow builds') })).statusCode, 204);
    const [group] = (await stateFor(member, id)).groups;
    assert.equal(
      (await act(member, id, `cards/${idOf('CI is flaky')}/group`, { groupId: group!.id }))
        .statusCode,
      204,
    );
    assert.equal(
      (await act(member, id, `groups/${group!.id}/title`, { title: 'Builds' })).statusCode,
      204,
    );

    let state = await stateFor(owner, id);
    assert.deepEqual(state.groups, [{ id: group!.id, title: 'Builds' }]);
    assert.deepEqual(
      state.cards
        .filter((card) => card.groupId === group!.id)
        .map((card) => card.text)
        .sort(),
      ['CI is flaky', 'Slow builds'],
    );

    // A group nobody is in any more goes away.
    await act(owner, id, `cards/${idOf('Slow builds')}/group`, { groupId: null });
    await act(owner, id, `cards/${idOf('CI is flaky')}/group`, { groupId: null });
    state = await stateFor(owner, id);
    assert.deepEqual(state.groups, []);
  });

  describe('voting', () => {
    /** A retrospective in its voting step with ungrouped cards A and B and a group of C and D. */
    async function readyToVote(call: Visitor) {
      const id = await start(call, { name: 'Sprint 12', votesPerPerson: 3 });
      for (const text of ['A', 'B', 'C', 'D']) await write(call, id, text);
      await moveTo(call, id, 'group');
      const cards = (await stateFor(call, id)).cards;
      const idOf = (text: string) => cards.find((card) => card.text === text)!.id;
      await act(call, id, 'groups', { cardId: idOf('C') });
      const [group] = (await stateFor(call, id)).groups;
      await act(call, id, `cards/${idOf('D')}/group`, { groupId: group!.id });
      await moveTo(call, id, 'vote');
      return { id, a: idOf('A'), b: idOf('B'), c: idOf('C'), group: group!.id };
    }

    const vote = (call: Visitor, id: string, targetId: string, count: number) =>
      act(call, id, 'vote', { targetId, count });

    test('you can spend only the votes you have, and change them until voting ends', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const { id, a, b, group } = await readyToVote(owner);

      assert.equal((await vote(owner, id, a, 2)).statusCode, 204);
      assert.equal((await vote(owner, id, group, 1)).statusCode, 204);
      assert.equal((await stateFor(owner, id)).votesLeft, 0);

      // A fourth vote is refused, on a new target or by adding to an old one.
      assert.equal((await vote(owner, id, b, 1)).statusCode, 409);
      assert.equal((await vote(owner, id, a, 3)).statusCode, 409);
      assert.deepEqual((await stateFor(owner, id)).myVotes, { [a]: 2, [group]: 1 });

      // Changing your mind frees votes to spend elsewhere.
      assert.equal((await vote(owner, id, a, 0)).statusCode, 204);
      assert.equal((await vote(owner, id, b, 2)).statusCode, 204);
      const state = await stateFor(owner, id);
      assert.deepEqual(state.myVotes, { [b]: 2, [group]: 1 });
      assert.equal(state.votesLeft, 0);

      // Not a count the schema allows, or something that is not there to vote on.
      assert.equal((await vote(owner, id, b, -1)).statusCode, 400);
      assert.equal((await vote(owner, id, crypto.randomUUID(), 1)).statusCode, 404);
    });

    test('a card in a group is voted on through the group', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const { id, c } = await readyToVote(owner);
      assert.equal((await vote(owner, id, c, 1)).statusCode, 404);
    });

    test('votes are secret until it is time to discuss', async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const { id, a, b } = await readyToVote(owner);
      await vote(owner, id, a, 2);
      await vote(member, id, a, 1);
      await vote(member, id, b, 2);

      // Each person sees only their own votes.
      for (const [call, mine] of [
        [owner, { [a]: 2 }],
        [member, { [a]: 1, [b]: 2 }],
      ] as const) {
        const state = await stateFor(call, id);
        assert.deepEqual(state.myVotes, mine);
        assert.equal(state.totals, null);
      }

      await moveTo(owner, id, 'discuss');
      assert.deepEqual((await stateFor(owner, id)).totals, { [a]: 3, [b]: 2 });
      assert.deepEqual((await stateFor(member, id)).totals, { [a]: 3, [b]: 2 });

      // Voting is over.
      assert.equal((await vote(owner, id, b, 1)).statusCode, 409);
    });

    test('voting at the same moment cannot spend more votes than you have', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const { id, a, b } = await readyToVote(owner);
      const results = await Promise.all([
        vote(owner, id, a, 3),
        vote(owner, id, b, 3),
        vote(owner, id, a, 2),
        vote(owner, id, b, 2),
      ]);
      assert.ok(results.some((result) => result.statusCode === 204));
      const spent = Object.values((await stateFor(owner, id)).myVotes).reduce(
        (sum, count) => sum + count,
        0,
      );
      assert.ok(spent <= 3, `spent ${spent} votes`);
    });
  });

  test('action items have an optional owner from the organisation and can be marked done', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await act(owner, id, 'actions', { title: 'Too early' })).statusCode, 409);
    await moveTo(owner, id, 'discuss');

    const memberUserId = await userIdOf(member);
    assert.equal(
      (await act(owner, id, 'actions', { title: 'Fix the build', ownerId: memberUserId }))
        .statusCode,
      204,
    );
    assert.equal((await act(owner, id, 'actions', { title: 'Book a room' })).statusCode, 204);
    // Someone who is not in the organisation cannot own one.
    const stranger = await userIdOf(await outsider());
    assert.equal(
      (await act(owner, id, 'actions', { title: 'x', ownerId: stranger })).statusCode,
      400,
    );

    let state = await stateFor(member, id);
    assert.deepEqual(
      state.actions.map((item) => [item.title, item.owner?.userId ?? null, item.done]),
      [
        ['Fix the build', memberUserId, false],
        ['Book a room', null, false],
      ],
    );

    const [fix] = state.actions;
    assert.equal(
      (await act(member, id, `actions/${fix!.id}/done`, { done: true })).statusCode,
      204,
    );
    state = await stateFor(owner, id);
    assert.equal(state.actions[0]!.done, true);
  });

  test('a new retrospective shows the open action items of the one before', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const before = await start(owner, { name: 'Sprint 11' });
    await moveTo(owner, before, 'discuss');
    await act(owner, before, 'actions', { title: 'Fix the build' });
    await act(owner, before, 'actions', { title: 'Book a room' });
    const [fix] = (await stateFor(owner, before)).actions;
    await act(owner, before, `actions/${fix!.id}/done`, { done: true });

    const id = await start(member, { name: 'Sprint 12' });
    let state = await stateFor(owner, id);
    assert.equal(state.previous?.name, 'Sprint 11');
    assert.deepEqual(
      state.previous?.actions.map((item) => item.title),
      ['Book a room'],
    );

    // They can be ticked off from the new one.
    const [open] = state.previous!.actions;
    assert.equal(
      (await act(member, id, `actions/${open!.id}/done`, { done: true })).statusCode,
      204,
    );
    state = await stateFor(owner, id);
    assert.deepEqual(state.previous?.actions, []);

    // The very first retrospective has nothing before it.
    assert.equal((await stateFor(owner, before)).previous, null);
  });

  describe('templates and custom columns', () => {
    const keysOf = (state: RetrospectiveState) => state.columns.map((column) => column.key);

    test('the original board is the default', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const id = await start(owner);
      assert.deepEqual((await stateFor(owner, id)).columns, RETRO_TEMPLATES[0].columns);
    });

    for (const template of RETRO_TEMPLATES) {
      test(`starts from the ${template.id} template`, async () => {
        const { owner } = await organisationWithMember(selfHosted);
        const id = await start(owner, { name: 'Sprint 12', template: template.id });
        assert.deepEqual((await stateFor(owner, id)).columns, template.columns);

        // Cards go in the template's columns, and nowhere else.
        const column = template.columns.at(-1)!.key;
        assert.equal((await write(owner, id, 'A card', column)).statusCode, 204);
        assert.equal((await write(owner, id, 'Elsewhere', 'nope')).statusCode, 400);
        assert.equal((await stateFor(owner, id)).cards[0]?.column, column);
      });
    }

    test('are 21 well-known boards, each with 2 to 6 columns of different names and keys', () => {
      assert.equal(RETRO_TEMPLATES.length, 21);
      assert.equal(new Set(RETRO_TEMPLATES.map((template) => template.id)).size, RETRO_TEMPLATES.length);
      const seen = new Set<string>();
      for (const template of RETRO_TEMPLATES) {
        const columns = template.columns as readonly RetroColumn[];
        assert.ok(columns.length >= 2 && columns.length <= 6, template.id);
        assert.equal(new Set(columns.map((column) => column.name)).size, columns.length, template.id);
        // Each column's key is its own, so that each template's words can be its own in every language.
        for (const column of columns) {
          assert.equal(seen.has(column.key), false, `${template.id}: ${column.key}`);
          seen.add(column.key);
        }
      }
    });

    test('are complete in English and German: names, when to use them, columns and prompts', () => {
      for (const locale of ['en-GB', 'de']) {
        const messages = webMessages(locale, 'retrospectives');
        const settings = webMessages(locale, 'settings');
        for (const template of RETRO_TEMPLATES) {
          assert.ok(messages.templates[template.id], `${locale}: name of ${template.id}`);
          assert.ok(messages.templateHints[template.id], `${locale}: when to use ${template.id}`);
          assert.ok(settings.retroTemplates[template.id], `${locale}: settings name of ${template.id}`);
          for (const column of template.columns as readonly RetroColumn[]) {
            const words = messages.columns[column.key];
            assert.ok(words?.name, `${locale}: column ${column.key}`);
            assert.equal(Boolean(words.prompt), Boolean(column.prompt), `${locale}: prompt of ${column.key}`);
            // The English is the words the column is stored with.
            if (locale === 'en-GB') {
              assert.equal(words.name, column.name);
              assert.equal(words.prompt, column.prompt);
            }
          }
        }
        // And every icebreaker question.
        for (let number = 1; number <= ICEBREAKER_COUNT; number++) {
          assert.ok(messages.icebreakers[`q${number}`], `${locale}: icebreaker ${number}`);
        }
        assert.equal(Object.keys(messages.icebreakers).length, ICEBREAKER_COUNT, locale);
      }
    });

    test('starts from custom columns, with optional prompts', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const id = await start(owner, {
        name: 'Custom',
        template: 'custom',
        columns: [
          { name: ' Keep ', prompt: 'What should stay?' },
          { name: 'Drop' },
          { name: 'Try', prompt: '' },
        ],
      });
      assert.deepEqual((await stateFor(owner, id)).columns, [
        { key: 'column-1', name: 'Keep', prompt: 'What should stay?' },
        { key: 'column-2', name: 'Drop' },
        { key: 'column-3', name: 'Try' },
      ]);
      assert.equal((await write(owner, id, 'Pairing', 'column-1')).statusCode, 204);
      assert.equal((await write(owner, id, 'Old column', 'ideas')).statusCode, 400);
    });

    test('custom columns are checked', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const named = (...names: string[]) => names.map((name) => ({ name }));
      const status = async (columns?: object[], template = 'custom') =>
        (await owner('POST', base, { name: 'Bad', template, columns })).statusCode;

      assert.equal(await status(), 400);
      assert.equal(await status(named('Only one')), 400);
      assert.equal(await status(named('1', '2', '3', '4', '5', '6', '7')), 400);
      assert.equal(await status(named('Same', 'same')), 400);
      assert.equal(await status(named('Fine', ' ')), 400);
      assert.equal(await status(named('Fine', 'x'.repeat(41))), 400);
      assert.equal(await status([{ name: 'Fine' }, { name: 'Ok', prompt: 'x'.repeat(121) }]), 400);
      assert.equal(await status(named('a', 'b'), 'unknown'), 400);

      // The limits themselves are fine.
      assert.equal(await status(named('1', '2', '3', '4', '5', '6')), 200);
      assert.equal(
        await status([{ name: 'x'.repeat(40), prompt: 'y'.repeat(120) }, { name: 'b' }]),
        200,
      );
    });

    test('retrospectives from before templates keep their three columns and cards', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const organizationId = await activeOrganisation(owner);
      // Rows as they were before the migration: with no columns of their own.
      // The column's default is what the migration backfills them with.
      const [old] = await db.execute<{ id: string }>(sql`
        insert into retrospectives (organization_id, name)
        values (${organizationId}, 'Old') returning id`);
      await db.execute(sql`
        insert into retrospective_cards (organization_id, retrospective_id, "column", text)
        values (${organizationId}, ${old!.id}, 'to-improve', 'Kept')`);

      const state = await stateFor(owner, old!.id);
      assert.deepEqual(keysOf(state), ['went-well', 'to-improve', 'ideas']);
      assert.deepEqual(
        state.columns.map((column) => column.name),
        ['Went well', 'To improve', 'Ideas'],
      );
      // Its card is still there, in the column it was written in.
      await moveTo(owner, old!.id, 'group');
      const [card] = (await stateFor(owner, old!.id)).cards;
      assert.equal(card?.text, 'Kept');
      assert.equal(card?.column, 'to-improve');
    });

    test("an owner or admin chooses the organisation's template", async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const url = `${base}/default-template`;
      assert.deepEqual((await member('GET', url)).json(), { template: 'went-well' });

      assert.equal((await member('PUT', url, { template: 'mad-sad-glad' })).statusCode, 403);
      assert.equal((await owner('PUT', url, { template: 'custom' })).statusCode, 400);
      assert.equal((await owner('PUT', url, { template: 'mad-sad-glad' })).statusCode, 204);
      assert.deepEqual((await member('GET', url)).json(), { template: 'mad-sad-glad' });

      // New retrospectives start with it, unless another is chosen.
      const first = await start(member);
      assert.deepEqual(keysOf(await stateFor(member, first)), ['mad', 'sad', 'glad']);
      const other = await start(member, { name: 'Other', template: 'start-stop-continue' });
      assert.deepEqual(keysOf(await stateFor(member, other)), ['start', 'stop', 'continue']);

      // Changing it never alters a board that was already started.
      await owner('PUT', url, { template: 'sailboat' });
      assert.deepEqual(keysOf(await stateFor(member, first)), ['mad', 'sad', 'glad']);
    });

    test("another organisation's default template is its own", async () => {
      const { owner } = await organisationWithMember(selfHosted);
      await owner('PUT', `${base}/default-template`, { template: '4ls' });
      const other = await outsider();
      assert.deepEqual((await other('GET', `${base}/default-template`)).json(), {
        template: 'went-well',
      });
    });

    test('hiding, voting and discussing work on a board of two columns', async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const id = await start(owner, {
        name: 'Two',
        template: 'custom',
        columns: [{ name: 'Good' }, { name: 'Bad' }],
      });
      await write(owner, id, 'A', 'column-1');
      await write(member, id, 'B', 'column-2');
      let state = await stateFor(owner, id);
      assert.equal(state.hiddenCards, 1);
      assert.deepEqual(
        state.cards.map((card) => card.text),
        ['A'],
      );

      await moveTo(owner, id, 'vote');
      state = await stateFor(member, id);
      assert.equal(state.cards.length, 2);
      assert.ok(state.cards.every((card) => !('authorId' in card)));
      const target = state.cards[0]!.id;
      assert.equal((await act(member, id, 'vote', { targetId: target, count: 2 })).statusCode, 204);
      await moveTo(owner, id, 'discuss');
      assert.equal((await stateFor(owner, id)).totals?.[target], 2);
    });
  });

  describe('organisations', () => {
    test('another organisation cannot see or change a retrospective', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const id = await start(owner);
      await write(owner, id, 'Secret');
      const [card] = (await stateFor(owner, id)).cards;
      const other = await outsider();

      assert.equal((await other('GET', `${base}/${id}`)).statusCode, 404);
      assert.equal((await write(other, id, 'Hi', 'ideas')).statusCode, 404);
      assert.equal((await act(other, id, 'next', { from: 'write' })).statusCode, 404);
      assert.equal((await other('DELETE', `${base}/${id}/cards/${card!.id}`)).statusCode, 404);
      assert.deepEqual((await other('GET', base)).json(), []);
      const state = await stateFor(owner, id);
      assert.equal(state.phase, 'write');
      assert.equal(state.cards.length, 1);
    });

    test('someone who is not in an organisation is turned away', async () => {
      const stranger = visitor(selfHosted);
      assert.equal((await stranger('GET', base)).statusCode, 401);
      await signUp(stranger, 'stranger@example.com');
      assert.equal((await stranger('POST', base, { name: 'Sprint 12' })).statusCode, 401);
    });

    test('the previous retrospective is always from the same organisation', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      await start(owner, { name: 'Ours' });
      const other = await outsider();
      const id = await start(other, { name: 'Theirs' });
      assert.equal((await stateFor(other, id)).previous, null);
    });

    test('the live connection is refused for another organisation', async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const id = await start(owner);
      const other = await outsider();
      const socket = await other.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);
      await socket.closed;
    });
  });

  test('everyone sees changes live, and who has it open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const watching = await owner.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);
    const joined = await member.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);

    const state = await watching.waitFor((message) => message.participants.length === 2);
    assert.deepEqual(state.participants.map((person) => person.name).sort(), ['member', 'owner']);

    await write(member, id, 'Visible only to me');
    await watching.waitFor((message) => message.hiddenCards === 1);
    await act(owner, id, 'next', { from: 'write' });
    const revealed = await watching.waitFor((message) => message.phase === 'group');
    assert.deepEqual(
      revealed.cards.map((card) => card.text),
      ['Visible only to me'],
    );
    await joined.waitFor((message) => message.phase === 'group');

    watching.close();
    joined.close();
  });
});

/** Gives the member the admin role, so they can do what owners and admins can. */
const makeAdmin = (owner: Visitor, memberId: string) =>
  owner('POST', '/api/auth/organization/update-member-role', { memberId, role: 'admin' });

const names = async (call: Visitor, query = '') =>
  ((await call('GET', `${base}${query}`)).json() as { name: string }[]).map((entry) => entry.name);

describe('renaming, archiving and deleting', () => {
  test('anyone in a retrospective can rename it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await act(member, id, 'name', { name: ' Sprint 13 ' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).name, 'Sprint 13');
    assert.equal((await act(member, id, 'name', { name: ' ' })).statusCode, 400);
    const other = await outsider();
    assert.equal((await act(other, id, 'name', { name: 'Mine' })).statusCode, 404);
  });

  test('an archived retrospective is hidden, read-only, and still opens by link', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'Old' });
    await start(owner, { name: 'Current' });
    await write(owner, id, 'A card');

    assert.equal((await act(member, id, 'archive')).statusCode, 204);
    assert.deepEqual(await names(owner), ['Current']);
    assert.deepEqual(await names(owner, '?archived=true'), ['Old']);

    const state = await stateFor(owner, id);
    assert.equal(state.archived, true);
    assert.equal(state.cards.length, 1);
    // Nothing can be changed until it is restored.
    assert.equal((await write(owner, id, 'More')).statusCode, 409);
    assert.equal((await act(owner, id, 'next', { from: 'write' })).statusCode, 409);
    assert.equal((await act(owner, id, 'name', { name: 'New' })).statusCode, 409);

    assert.equal((await act(member, id, 'restore')).statusCode, 204);
    assert.deepEqual((await names(owner)).sort(), ['Current', 'Old']);
    assert.deepEqual(await names(owner, '?archived=true'), []);
    assert.equal((await write(owner, id, 'More')).statusCode, 204);
  });

  test('only whoever started it, an owner or an admin can delete it', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const ownersId = await start(owner, { name: 'Owners' });
    const membersId = await start(member, { name: 'Members' });

    assert.equal((await stateFor(member, ownersId)).canDelete, false);
    assert.equal((await stateFor(member, membersId)).canDelete, true);
    assert.equal((await stateFor(owner, membersId)).canDelete, true);
    assert.equal((await member('DELETE', `${base}/${ownersId}`)).statusCode, 403);
    assert.equal((await owner('GET', `${base}/${ownersId}`)).statusCode, 200);

    await makeAdmin(owner, memberId);
    assert.equal((await stateFor(member, ownersId)).canDelete, true);
    assert.equal((await member('DELETE', `${base}/${ownersId}`)).statusCode, 204);
    assert.equal((await owner('DELETE', `${base}/${membersId}`)).statusCode, 204);
    assert.deepEqual(await names(owner), []);
    assert.equal((await owner('DELETE', `${base}/${membersId}`)).statusCode, 404);
  });

  test('deleting tells everyone who has it open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(member, id, 'Gone soon');
    const socket = await member.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);
    await socket.waitFor((message) => message.cards.length === 1);

    assert.equal((await owner('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);
    assert.equal((await member('GET', `${base}/${id}`)).statusCode, 404);
  });
});

describe('the facilitator of a retrospective', () => {
  /** Starts a retrospective by `call`, facilitated or not. */
  async function meetingBy(call: Visitor, facilitated: boolean) {
    const id = await start(call);
    if (facilitated) assert.equal((await act(call, id, 'facilitated', { facilitated: true })).statusCode, 204);
    return id;
  }

  test('the creator is the facilitator, and an owner or admin can take over', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(member);
    const state = await stateFor(owner, id);
    assert.equal(state.facilitated, false);
    assert.equal(state.canFacilitate, true);
    assert.equal(state.facilitatorId, await userIdOf(member));
    assert.equal(state.canTakeOver, true);
    assert.equal((await stateFor(member, id)).canTakeOver, false);
  });

  test('only the facilitator can reveal, move on and go back: facilitator, participant and admin', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);

    // The owner facilitates; the member is an ordinary participant.
    const ownersId = await meetingBy(owner, true);
    assert.equal((await act(member, ownersId, 'next', { from: 'write' })).statusCode, 403);
    assert.equal((await stateFor(member, ownersId)).canFacilitate, false);
    assert.equal((await act(owner, ownersId, 'next', { from: 'write' })).statusCode, 204);
    assert.equal((await act(member, ownersId, 'back', { from: 'group' })).statusCode, 403);
    assert.equal((await stateFor(owner, ownersId)).phase, 'group');
    assert.equal((await act(owner, ownersId, 'back', { from: 'group' })).statusCode, 204);

    // The member facilitates; the owner is an admin but not the facilitator.
    const membersId = await meetingBy(member, true);
    assert.equal((await act(owner, membersId, 'next', { from: 'write' })).statusCode, 403);
    assert.equal((await stateFor(owner, membersId)).canFacilitate, false);
    assert.equal((await act(member, membersId, 'next', { from: 'write' })).statusCode, 204);

    // Taking over gives the admin the controls and takes them from the member.
    const taken = await meetingBy(member, true);
    await act(owner, taken, 'facilitator', { userId: await userIdOf(owner) });
    assert.equal((await act(member, taken, 'next', { from: 'write' })).statusCode, 403);
    assert.equal((await act(owner, taken, 'next', { from: 'write' })).statusCode, 204);
    assert.equal((await stateFor(owner, taken)).phase, 'group');
  });

  test('writing, grouping, voting and action items stay open to everyone', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await meetingBy(owner, true);
    assert.equal((await write(member, id, 'Mine')).statusCode, 204);
    await act(owner, id, 'next', { from: 'write' });
    const [card] = (await stateFor(member, id)).cards;
    assert.equal((await act(member, id, 'groups', { cardId: card!.id })).statusCode, 204);
    const [group] = (await stateFor(member, id)).groups;
    assert.equal((await act(member, id, `groups/${group!.id}/title`, { title: 'Named' })).statusCode, 204);
    await act(owner, id, 'next', { from: 'group' });
    assert.equal((await act(member, id, 'vote', { targetId: group!.id, count: 1 })).statusCode, 204);
    await act(owner, id, 'next', { from: 'vote' });
    assert.equal((await act(member, id, 'actions', { title: 'Do it' })).statusCode, 204);
  });

  test('anyone can move or go back while it is not facilitated', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await meetingBy(owner, false);
    assert.equal((await act(member, id, 'next', { from: 'write' })).statusCode, 204);
    assert.equal((await act(member, id, 'back', { from: 'group' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).phase, 'write');
  });

  test('only the facilitator, an owner or an admin can switch facilitation or hand it over', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const membersId = await meetingBy(member, false);
    assert.equal((await act(owner, membersId, 'facilitated', { facilitated: true })).statusCode, 204);
    assert.equal((await act(member, membersId, 'facilitated', { facilitated: false })).statusCode, 204);

    const ownersId = await meetingBy(owner, true);
    assert.equal((await act(member, ownersId, 'facilitated', { facilitated: false })).statusCode, 403);
    assert.equal((await act(member, ownersId, 'facilitator', { userId: await userIdOf(member) })).statusCode, 403);
    assert.equal((await act(owner, ownersId, 'facilitator', { userId: crypto.randomUUID() })).statusCode, 404);
    assert.equal((await act(owner, ownersId, 'facilitator', { userId: await userIdOf(member) })).statusCode, 204);
    assert.equal((await stateFor(member, ownersId)).canFacilitate, true);
  });
});

describe('going back a step', () => {
  test('going back from voting keeps the votes, and from grouping keeps the groups', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    for (const text of ['A', 'B', 'C']) await write(owner, id, text);
    await moveTo(owner, id, 'group');
    const cards = (await stateFor(owner, id)).cards;
    const idOf = (text: string) => cards.find((card) => card.text === text)!.id;
    await act(owner, id, 'groups', { cardId: idOf('A') });
    const [group] = (await stateFor(owner, id)).groups;
    await act(owner, id, `cards/${idOf('B')}/group`, { groupId: group!.id });
    await act(owner, id, `groups/${group!.id}/title`, { title: 'Builds' });
    await moveTo(owner, id, 'vote');
    await act(owner, id, 'vote', { targetId: group!.id, count: 2 });
    await act(owner, id, 'vote', { targetId: idOf('C'), count: 1 });

    // Voting back to grouping: the votes are still there when voting starts again.
    assert.equal((await act(owner, id, 'back', { from: 'vote' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).phase, 'group');
    await moveTo(owner, id, 'vote');
    assert.deepEqual((await stateFor(owner, id)).myVotes, { [group!.id]: 2, [idOf('C')]: 1 });

    // Grouping back to writing: the groups are still there when the cards come back.
    await act(owner, id, 'back', { from: 'vote' });
    assert.equal((await act(owner, id, 'back', { from: 'group' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).phase, 'write');
    await act(owner, id, 'next', { from: 'write' });
    const again = await stateFor(owner, id);
    assert.deepEqual(again.groups, [{ id: group!.id, title: 'Builds' }]);
    assert.equal(again.cards.filter((card) => card.groupId === group!.id).length, 2);
  });

  test('votes on a card that was grouped meanwhile are dropped when voting starts again', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    for (const text of ['A', 'B']) await write(owner, id, text);
    await moveTo(owner, id, 'vote');
    const [a, b] = (await stateFor(owner, id)).cards;
    await act(owner, id, 'vote', { targetId: a!.id, count: 1 });
    await act(owner, id, 'vote', { targetId: b!.id, count: 1 });
    await act(owner, id, 'back', { from: 'vote' });
    await act(owner, id, 'groups', { cardId: a!.id });
    await moveTo(owner, id, 'vote');
    const state = await stateFor(owner, id);
    assert.deepEqual(state.myVotes, { [b!.id]: 1 });
    assert.equal(state.votesLeft, 2);
  });

  test('going back from discussing hides the totals again, and there is no step before writing', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'A');
    await moveTo(owner, id, 'discuss');
    assert.notEqual((await stateFor(owner, id)).totals, null);
    assert.equal((await act(owner, id, 'back', { from: 'discuss' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).totals, null);

    // Asking to leave a step it has already left does nothing.
    assert.equal((await act(owner, id, 'back', { from: 'discuss' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).phase, 'vote');

    const fresh = await start(owner);
    assert.equal((await act(owner, fresh, 'back', { from: 'write' })).statusCode, 409);
  });

  test('a group left empty by deleting its card after going back to writing is removed', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'A');
    await moveTo(owner, id, 'group');
    const [card] = (await stateFor(owner, id)).cards;
    await act(owner, id, 'groups', { cardId: card!.id });
    await act(owner, id, 'back', { from: 'group' });
    assert.equal((await owner('DELETE', `${base}/${id}/cards/${card!.id}`)).statusCode, 204);
    await act(owner, id, 'next', { from: 'write' });
    assert.deepEqual((await stateFor(owner, id)).groups, []);
  });
});

describe('the icebreaker', () => {
  test('a reroll always picks another of the built-in questions', () => {
    for (const current of [null, 1, 2, 25, ICEBREAKER_COUNT - 1, ICEBREAKER_COUNT]) {
      // The lowest and highest the random number can be, and some in between.
      for (const random of [0, 0.25, 0.5, 0.999999]) {
        const picked = pickIcebreaker(current, () => random);
        assert.ok(Number.isInteger(picked) && picked >= 1 && picked <= ICEBREAKER_COUNT, `${current}, ${random}`);
        assert.notEqual(picked, current);
      }
    }
    // Every question can come up.
    const all = new Set(
      Array.from({ length: ICEBREAKER_COUNT }, (_, index) =>
        pickIcebreaker(null, () => (index + 0.5) / ICEBREAKER_COUNT),
      ),
    );
    assert.equal(all.size, ICEBREAKER_COUNT);
  });

  test('is none unless chosen when the retrospective is started', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    assert.equal((await stateFor(owner, await start(owner))).icebreaker, null);
    const id = await start(owner, { name: 'Sprint 13', icebreaker: true });
    const { icebreaker } = await stateFor(owner, id);
    assert.ok(icebreaker !== null && icebreaker >= 1 && icebreaker <= ICEBREAKER_COUNT);
  });

  test('the host rerolls it or skips it, and everyone sees it at once', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'Sprint 14', icebreaker: true });
    assert.equal((await act(owner, id, 'facilitated', { facilitated: true })).statusCode, 204);
    const socket = await member.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);
    const first = (await stateFor(owner, id)).icebreaker;

    assert.equal((await act(owner, id, 'icebreaker', {})).statusCode, 204);
    const rerolled = await socket.waitFor((state) => state.icebreaker !== first);
    assert.notEqual(rerolled.icebreaker, null);

    // Only the host can change it.
    assert.equal((await act(member, id, 'icebreaker', {})).statusCode, 403);

    assert.equal((await act(owner, id, 'icebreaker', { skip: true })).statusCode, 204);
    await socket.waitFor((state) => state.icebreaker === null);
    // Skipped, the host can still add one.
    assert.equal((await act(owner, id, 'icebreaker', {})).statusCode, 204);
    assert.notEqual((await stateFor(member, id)).icebreaker, null);
    socket.close();
  });
});

describe('editing a card', () => {
  test('its author can change it while writing, and nobody else', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'Typo');
    const [card] = (await stateFor(owner, id)).cards;
    const edit = (call: Visitor, text: string) => act(call, id, `cards/${card!.id}/text`, { text });

    assert.equal((await edit(member, 'Hijacked')).statusCode, 404);
    assert.equal((await edit(owner, '  ')).statusCode, 400);
    assert.equal((await edit(owner, ' Fixed ')).statusCode, 204);
    assert.equal((await stateFor(owner, id)).cards[0]!.text, 'Fixed');

    // Once the cards are revealed the text can no longer change.
    await act(owner, id, 'next', { from: 'write' });
    assert.equal((await edit(owner, 'Too late')).statusCode, 409);
    assert.equal((await stateFor(member, id)).cards[0]!.text, 'Fixed');
  });

  test('an archived retrospective cannot have cards edited', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'Typo');
    const [card] = (await stateFor(owner, id)).cards;
    await act(owner, id, 'archive');
    assert.equal((await act(owner, id, `cards/${card!.id}/text`, { text: 'Fixed' })).statusCode, 409);
  });
});

describe('who has not written yet', () => {
  test('only a count of the people here without a card is sent', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const watching = await owner.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);
    const joined = await member.connect<RetrospectiveState>(`/ws/retrospectives/${id}`);
    await watching.waitFor((message) => message.participants.length === 2 && message.waitingToWrite === 2);

    await write(owner, id, 'One');
    await watching.waitFor((message) => message.waitingToWrite === 1);
    await write(member, id, 'Two');
    await watching.waitFor((message) => message.waitingToWrite === 0);

    watching.close();
    joined.close();
  });
});

describe('the summary of a retrospective', () => {
  type Summary = { name: string; text: string };
  const summaryOf = async (call: Visitor, id: string) =>
    (await call('GET', `${base}/${id}/summary`)).json() as Summary;

  /** A retrospective in its discuss step with a group, a single card, votes and action items. */
  async function discussed(owner: Visitor, member: Visitor) {
    const id = await start(owner, { name: 'Sprint 12' });
    await write(owner, id, 'Deploys were slow', 'to-improve');
    await write(member, id, 'Builds were slow', 'to-improve');
    await write(member, id, 'Pairing helped');
    await moveTo(owner, id, 'group');
    const cards = (await stateFor(owner, id)).cards;
    const idOf = (text: string) => cards.find((card) => card.text === text)!.id;
    await act(owner, id, 'groups', { cardId: idOf('Deploys were slow') });
    const [group] = (await stateFor(owner, id)).groups;
    await act(owner, id, `cards/${idOf('Builds were slow')}/group`, { groupId: group!.id });
    await act(owner, id, `groups/${group!.id}/title`, { title: 'Slow pipeline' });
    await moveTo(owner, id, 'vote');
    await act(owner, id, 'vote', { targetId: group!.id, count: 2 });
    await act(member, id, 'vote', { targetId: idOf('Pairing helped'), count: 1 });
    await moveTo(owner, id, 'discuss');
    await act(owner, id, 'actions', { title: 'Speed up CI', ownerId: await userIdOf(member) });
    await act(owner, id, 'actions', { title: 'Write it up' });
    return id;
  }

  test('lists each column with groups, vote counts and action items', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await discussed(owner, member);
    const summary = await summaryOf(member, id);
    assert.equal(summary.name, 'Sprint 12');
    const lines = summary.text.split('\n');
    assert.deepEqual(lines.slice(0, 7), [
      'Sprint 12 – retrospective',
      '',
      'Went well',
      '• Pairing helped (1 vote)',
      '',
      'To improve',
      '• Slow pipeline (2 votes)',
    ]);
    // The cards of a group, then the column without cards and the action items.
    assert.deepEqual(lines.slice(7).filter((line) => line.startsWith('    – ')).sort(), [
      '    – Builds were slow',
      '    – Deploys were slow',
    ]);
    assert.deepEqual(lines.slice(-6), [
      'Ideas',
      '  (no cards)',
      '',
      'Action items',
      '• Speed up CI (open, member)',
      '• Write it up (open)',
    ]);
  });

  test('is written in the language the person chose, built-in columns included', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await member('POST', '/api/auth/update-user', { locale: 'de' });
    const id = await discussed(owner, member);

    const lines = (await summaryOf(member, id)).text.split('\n');
    assert.deepEqual(lines.slice(0, 7), [
      'Sprint 12 – Retrospektive',
      '',
      'Lief gut',
      '• Pairing helped (1 Stimme)',
      '',
      'Zu verbessern',
      '• Slow pipeline (2 Stimmen)',
    ]);
    assert.deepEqual(lines.slice(-6), [
      'Ideen',
      '  (keine Karten)',
      '',
      'Aktionspunkte',
      '• Speed up CI (offen, member)',
      '• Write it up (offen)',
    ]);

    const markdown = (await member('GET', `${base}/${id}/summary.md`)).body.split('\n');
    assert.equal(markdown[0], '# Sprint 12 – Retrospektive');
    for (const heading of ['## Lief gut', '## Zu verbessern', '## Ideen', '## Aktionspunkte']) {
      assert.ok(markdown.includes(heading), heading);
    }
    assert.ok(markdown.includes('- **Slow pipeline** (2 Stimmen)'));
    assert.ok(markdown.includes('- Write it up (offen)'));
    // The owner has chosen no language, so theirs is in English.
    assert.equal((await summaryOf(owner, id)).text.split('\n')[0], 'Sprint 12 – retrospective');
  });

  test('the title does not repeat "retrospective" when the name already ends in it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'A-Sprint 47 Retrospective' });
    await moveTo(owner, id, 'discuss');
    assert.equal((await summaryOf(owner, id)).text.split('\n')[0], 'A-Sprint 47 Retrospective');
    const markdown = await owner('GET', `${base}/${id}/summary.md`);
    assert.equal(markdown.body.split('\n')[0], '# A-Sprint 47 Retrospective');
  });

  test('the Markdown download is escaped, and says nothing of who wrote what', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'Sprint *12*' });
    await write(member, id, '# Heading\n- [click](https://evil.example) <b>bold</b>');
    await write(owner, id, '1. not a list | not a table');
    await moveTo(owner, id, 'discuss');
    await act(owner, id, 'actions', { title: '- fix `things`' });

    const response = await member('GET', `${base}/${id}/summary.md`);
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /text\/markdown/);
    assert.match(String(response.headers['content-disposition']), /Sprint-12-retrospective\.md/);
    const lines = response.body.split('\n');
    assert.equal(lines[0], '# Sprint \\*12\\* – retrospective');
    // Every card is exactly one list item, and nothing in it can start a heading, link or tag.
    assert.ok(lines.includes('- \\# Heading - \\[click\\](https://evil.example) \\<b\\>bold\\</b\\> (0 votes)'));
    assert.ok(lines.includes('- 1\\. not a list \\| not a table (0 votes)'));
    assert.ok(lines.includes('- \\- fix \\`things\\` (open)'));
    // Only the title and the three columns and action items headings start a line with #.
    assert.equal(lines.filter((line) => line.startsWith('#')).length, 5);
  });

  test('never reveals who wrote a card', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await discussed(owner, member);
    const authors = [await userIdOf(owner), await userIdOf(member)];
    for (const path of ['summary', 'summary.md']) {
      const body = (await member('GET', `${base}/${id}/${path}`)).body;
      for (const author of authors) assert.ok(!body.includes(author));
      assert.ok(!body.includes('owner@example.com'));
      assert.ok(!body.includes('member@example.com'));
    }
    // The card lines carry nothing but the card and its votes.
    const text = (await summaryOf(owner, id)).text;
    assert.ok(text.includes('    – Deploys were slow\n') || text.includes('    – Deploys were slow'));
    assert.ok(!/Deploys were slow \(/.test(text));
    assert.ok(!/Builds were slow \(/.test(text));
    assert.ok(!/Pairing helped \((owner|member)/.test(text));
  });

  test('is only made once it is time to discuss, for people in the organisation', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await write(owner, id, 'Secret');
    assert.equal((await owner('GET', `${base}/${id}/summary`)).statusCode, 409);
    assert.equal((await owner('GET', `${base}/${id}/summary.md`)).statusCode, 409);
    await moveTo(owner, id, 'discuss');
    const other = await outsider();
    assert.equal((await other('GET', `${base}/${id}/summary`)).statusCode, 404);
    assert.equal((await other('GET', `${base}/${id}/summary.md`)).statusCode, 404);
  });

  test('shows the issue an action item was sent to', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await moveTo(owner, id, 'discuss');
    await act(owner, id, 'actions', { title: 'Sent one' });
    await db.execute(
      sql`update retrospective_actions set sent_provider = 'jira', sent_issue_key = 'WEB-12', sent_issue_url = 'https://example.atlassian.net/browse/WEB-12' where retrospective_id = ${id}`,
    );
    const { text } = await summaryOf(owner, id);
    assert.ok(text.includes('• Sent one (open, sent to Jira as WEB-12)'));
    assert.ok(text.includes('  https://example.atlassian.net/browse/WEB-12'));
    const markdown = (await owner('GET', `${base}/${id}/summary.md`)).body;
    assert.ok(markdown.includes('- Sent one (open, sent to Jira as WEB-12)'));
  });
});

// ── Guests ──────────────────────────────────────────────────────────────────

type GuestView = RetrospectiveState & MeetingGuestState;

const guestViewOf = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as GuestView;

const joinLink = (call: Visitor, link: string, name = 'Gwen') =>
  call('POST', `/api/guest/links/${link}/join`, { name });

const guestRows = async () =>
  (await db.execute(sql`select count(*)::int as count from retrospective_guests`))[0]!.count as number;

/** An owner, a member and a guest who has joined the owner's retrospective by its link. */
async function guestInRetrospective(app: typeof selfHosted = selfHosted) {
  const { owner, member } = await organisationWithMember(app);
  const id = await start(owner);
  assert.equal((await act(owner, id, 'guest-link')).statusCode, 204);
  const link = (await guestViewOf(owner, id)).guestLink!;
  const guest = visitor(app);
  assert.equal((await joinLink(guest, link)).statusCode, 200);
  return { owner, member, guest, id, link };
}

describe('guests in a retrospective', () => {
  test('someone with the link joins with a name, writes, groups and votes', async () => {
    const { owner, id, link } = await guestInRetrospective();
    const stranger = visitor(selfHosted);
    const info = (await stranger('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo;
    assert.deepEqual(info, { kind: 'retrospective', sessionName: 'Sprint 12', organisationName: 'Acme', joined: null });

    const guest = visitor(selfHosted);
    const joined = await joinLink(guest, link, 'Gwen');
    assert.deepEqual(joined.json(), { sessionId: id, kind: 'retrospective' });
    // Coming back to the link in the same browser goes straight in.
    assert.deepEqual(((await guest('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo).joined, {
      sessionId: id,
    });

    const seen = await guestViewOf(guest, id);
    assert.equal(seen.viewerIsGuest, true);
    assert.equal(seen.canFacilitate, false);
    assert.equal(seen.canDelete, false);
    assert.equal(seen.canTakeOver, false);
    assert.equal(seen.canManageGuests, false);
    assert.equal(seen.guestLink, null);
    assert.deepEqual(seen.sendTo, []);

    // Writing: the guest's cards are theirs, and hidden from everyone else.
    assert.equal((await write(guest, id, 'Pairing helped')).statusCode, 204);
    await write(owner, id, 'Standups ran long', 'to-improve');
    const mine = (await stateFor(guest, id)).cards;
    assert.deepEqual(
      mine.map(({ text, mine }) => [text, mine]),
      [['Pairing helped', true]],
    );
    assert.equal((await stateFor(guest, id)).hiddenCards, 1);
    assert.equal((await stateFor(owner, id)).hiddenCards, 1);
    assert.equal((await act(guest, id, `cards/${mine[0]!.id}/text`, { text: 'Pairing helped a lot' })).statusCode, 204);
    // Nobody else's card can be changed or taken back.
    const ownersCard = (await stateFor(owner, id)).cards[0]!.id;
    assert.equal((await act(guest, id, `cards/${ownersCard}/text`, { text: 'Mine now' })).statusCode, 404);
    await guest('DELETE', `${base}/${id}/cards/${ownersCard}`);
    assert.equal((await stateFor(owner, id)).cards.length, 1);

    // Grouping is everyone's.
    await moveTo(owner, id, 'group');
    const cards = (await stateFor(guest, id)).cards;
    assert.deepEqual(cards.map((card) => card.text).sort(), ['Pairing helped a lot', 'Standups ran long']);
    assert.equal((await act(guest, id, 'groups', { cardId: cards[0]!.id })).statusCode, 204);
    const { groups } = await stateFor(owner, id);
    assert.equal(groups.length, 1);
    assert.equal(
      (await act(guest, id, `cards/${cards[1]!.id}/group`, { groupId: groups[0]!.id })).statusCode,
      204,
    );
    assert.equal((await act(guest, id, `groups/${groups[0]!.id}/title`, { title: 'Working together' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).groups[0]!.title, 'Working together');

    // A guest has as many votes as a member, and they are as secret.
    await moveTo(owner, id, 'vote');
    assert.equal((await act(guest, id, 'vote', { targetId: groups[0]!.id, count: 3 })).statusCode, 204);
    assert.equal((await act(guest, id, 'vote', { targetId: groups[0]!.id, count: 4 })).statusCode, 409);
    const voting = await stateFor(guest, id);
    assert.equal(voting.votesLeft, 0);
    assert.deepEqual(voting.myVotes, { [groups[0]!.id]: 3 });
    assert.equal((await stateFor(owner, id)).totals, null);
    assert.deepEqual((await stateFor(owner, id)).myVotes, {});

    await moveTo(owner, id, 'discuss');
    assert.deepEqual((await stateFor(owner, id)).totals, { [groups[0]!.id]: 3 });
  });

  test('who wrote a card stays hidden, a guest’s cards and everyone else’s', async () => {
    const { owner, member, guest, id } = await guestInRetrospective();
    await write(owner, id, 'Card one');
    await write(member, id, 'Card two');
    await write(guest, id, 'Card three');
    await moveTo(owner, id, 'group');

    for (const call of [owner, member, guest]) {
      const state = await stateFor(call, id);
      assert.equal(state.cards.length, 3);
      // Each card says only whether it is the viewer's own: never who wrote it.
      for (const card of state.cards) {
        assert.deepEqual(Object.keys(card).sort(), ['column', 'groupId', 'id', 'mine', 'text']);
      }
      assert.equal(state.cards.filter((card) => card.mine).length, 1);
    }
    assert.equal((await stateFor(guest, id)).cards.find((card) => card.mine)!.text, 'Card three');
    assert.equal((await stateFor(owner, id)).cards.find((card) => card.mine)!.text, 'Card one');
    // Revealed cards come in an order that says nothing of who wrote them, the guest's included.
    const ids = (await stateFor(guest, id)).cards.map((card) => card.id);
    assert.deepEqual(ids, [...ids].sort());

    await moveTo(owner, id, 'discuss');
    const summary = (await owner('GET', `${base}/${id}/summary`)).json().text as string;
    assert.ok(summary.includes('Card three'));
    assert.doesNotMatch(summary, /Gwen|owner|member/);
  });

  test('guests are marked as guests among the people here, and hear every change', async () => {
    const { owner, guest, id } = await guestInRetrospective();
    const ownerSocket = await owner.connect<GuestView>(`/ws/retrospectives/${id}`);
    const guestSocket = await guest.connect<GuestView>(`/ws/retrospectives/${id}`);
    const state = await ownerSocket.waitFor((state) => state.participants.length === 2);
    const marked = state.participants.map(({ name, userId }) => [name, state.guestIds.includes(userId)]);
    assert.deepEqual(marked.sort(), [
      ['Gwen', true],
      ['owner', false],
    ]);
    await act(owner, id, 'name', { name: 'Sprint 12 retro' });
    await guestSocket.waitFor((state) => state.name === 'Sprint 12 retro');
    ownerSocket.close();
    guestSocket.close();
  });

  test('a guest can reach nothing but their one retrospective', async () => {
    const { owner, guest, id } = await guestInRetrospective();
    const other = await start(owner, { name: 'Secret retrospective' });
    await write(owner, id, 'A card');
    const card = (await stateFor(owner, id)).cards[0]!.id;
    const earlier = await start(owner, { name: 'Earlier' });

    // Another retrospective in the same organisation does not exist for them.
    assert.equal((await guest('GET', `${base}/${other}`)).statusCode, 404);
    assert.equal((await write(guest, other, 'Sneaky')).statusCode, 404);
    const ownerSocket = await owner.connect<GuestView>(`/ws/retrospectives/${other}`);
    await ownerSocket.waitFor((state) => state.participants.length === 1);
    await (await guest.connect(`/ws/retrospectives/${other}`)).closed;
    assert.equal((await stateFor(owner, other)).participants.length, 1);
    ownerSocket.close();

    // Everything else needs a member, so it answers a guest as it answers a stranger.
    const refused: [string, string, object?][] = [
      ['GET', base],
      ['GET', `${base}?archived=true`],
      ['POST', base, { name: 'Mine' }],
      ['GET', `${base}/default-template`],
      ['PUT', `${base}/default-template`, { template: 'start-stop-continue' }],
      ['GET', `${base}/start-defaults`],
      ['GET', `${base}/${id}/summary`],
      ['GET', `${base}/${id}/summary.md`],
      ['POST', `${base}/${id}/name`, { name: 'Mine now' }],
      ['POST', `${base}/${id}/team`, { teamId: null }],
      ['POST', `${base}/${id}/facilitated`, { facilitated: true }],
      ['POST', `${base}/${id}/facilitator`, { userId: crypto.randomUUID() }],
      ['POST', `${base}/${id}/archive`],
      ['POST', `${base}/${id}/restore`],
      ['DELETE', `${base}/${id}`],
      ['POST', `${base}/${id}/next`, { from: 'write' }],
      ['POST', `${base}/${id}/back`, { from: 'group' }],
      ['POST', `${base}/${id}/mode`, { mode: 'live' }],
      ['POST', `${base}/${id}/async/finished`, { finished: true }],
      // A guest can add an action item (see action-items.test.ts), and do nothing else with them.
      ['POST', `${base}/${id}/actions/${card}/done`, { done: true }],
      ['DELETE', `${base}/${id}/actions/${card}`],
      ['POST', `${base}/${id}/actions/${card}/send`, { provider: 'jira' }],
      ['POST', `${base}/${id}/send-all`, { provider: 'jira' }],
      ['POST', `${base}/${id}/send-destination`, { provider: 'jira', destination: {} }],
      ['POST', `${base}/${id}/guest-link`],
      ['DELETE', `${base}/${id}/guest-link`],
      ['GET', `${base}/send/jira/projects`],
      ['GET', `${base}/${earlier}`],
      // Nor are the other meetings, or anything else in the organisation.
      ['GET', '/api/planning/sessions'],
      ['GET', `/api/planning/sessions/${id}`],
      ['GET', '/api/refinements'],
      ['GET', `/api/refinements/${id}`],
      ['GET', '/api/health-checks'],
      ['GET', `/api/health-checks/${id}`],
      ['GET', '/api/standups'],
      ['GET', '/api/home'],
      ['GET', '/api/teams'],
      ['GET', '/api/trackers'],
      ['GET', '/api/action-items'],
      ['GET', `/api/action-items?kind=retrospective&meeting=${id}`],
      ['GET', '/api/action-items/reminders'],
      ['POST', `/api/action-items/retrospective/${card}`, { status: 'done' }],
      ['GET', '/api/auth/organization/list-members'],
      ['GET', '/api/auth/organization/get-full-organization'],
    ];
    for (const [method, path, body] of refused) {
      const response = await guest(method as 'GET', path, body);
      assert.ok(
        response.statusCode === 401 || response.statusCode === 404,
        `${method} ${path} answered a guest with ${response.statusCode}`,
      );
      assert.doesNotMatch(response.body, /Secret retrospective|Earlier|member@example\.com/);
    }
    // To Better Auth a guest is nobody: there is no sign-in to find.
    assert.equal((await guest('GET', '/api/auth/get-session')).json(), null);

    // None of it changed anything.
    const state = await guestViewOf(owner, id);
    assert.equal(state.name, 'Sprint 12');
    assert.equal(state.phase, 'write');
    assert.equal(state.archived, false);
    assert.equal(state.facilitated, false);
    assert.ok(state.guestLink);
    assert.deepEqual(state.actions, []);
  });

  test('a guest sees no action items from the retrospective before', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const earlier = await start(owner, { name: 'Sprint 11' });
    await moveTo(owner, earlier, 'discuss');
    await act(owner, earlier, 'actions', { title: 'Fix the build' });
    const id = await start(owner);
    assert.equal((await stateFor(owner, id)).previous!.actions.length, 1);

    await act(owner, id, 'guest-link');
    const guest = visitor(selfHosted);
    await joinLink(guest, (await guestViewOf(owner, id)).guestLink!);
    const seen = await stateFor(guest, id);
    assert.equal(seen.previous, null);
    assert.doesNotMatch(JSON.stringify(seen), /Fix the build|Sprint 11/);
  });

  test('only whoever started it, an owner or an admin manages the link', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const owners = await start(owner, { name: 'Owners' });
    assert.equal((await act(member, owners, 'guest-link')).statusCode, 403);
    assert.equal((await member('DELETE', `${base}/${owners}/guest-link`)).statusCode, 403);

    const id = await start(member, { name: 'Members' });
    assert.equal((await act(member, id, 'guest-link')).statusCode, 204);
    const mine = await guestViewOf(member, id);
    assert.equal(mine.canManageGuests, true);
    assert.ok(mine.guestLink);
    assert.equal((await guestViewOf(owner, id)).guestLink, mine.guestLink);
    // Someone who cannot manage it is not given it.
    await act(owner, owners, 'guest-link');
    const theirs = await guestViewOf(member, owners);
    assert.equal(theirs.canManageGuests, false);
    assert.equal(theirs.guestLink, null);
    assert.equal(theirs.guestLinkExpiresAt, null);
  });

  test('a link can be made to work for 1, 7 or 30 days, and replaced', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    for (const days of [1, 7, 30]) {
      assert.equal((await act(owner, id, 'guest-link', { expiresInDays: days })).statusCode, 204);
      const left = (new Date((await guestViewOf(owner, id)).guestLinkExpiresAt!).getTime() - Date.now()) / 86_400_000;
      assert.ok(left > days - 0.01 && left <= days, `${days} days: ${left} left`);
    }
    for (const expiresInDays of [2, '7', 0, -1]) {
      assert.equal((await act(owner, id, 'guest-link', { expiresInDays })).statusCode, 400);
    }
    const { guestLink } = await guestViewOf(owner, id);
    assert.equal((await act(owner, id, 'guest-link', {})).statusCode, 204);
    const replaced = await guestViewOf(owner, id);
    assert.notEqual(replaced.guestLink, guestLink);
    assert.equal(replaced.guestLinkExpiresAt, null);
  });

  test('turning the link off removes the guests and closes their connections; their cards stay', async () => {
    const { owner, guest, id, link } = await guestInRetrospective();
    await write(guest, id, 'Written by a guest');
    const socket = await guest.connect<GuestView>(`/ws/retrospectives/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await owner('DELETE', `${base}/${id}/guest-link`)).statusCode, 204);
    await socket.closed;
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await write(guest, id, 'Again')).statusCode, 401);
    await assert.rejects(guest.connect(`/ws/retrospectives/${id}`));
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404);
    assert.equal(await guestRows(), 0);
    // The card is the team's: it stays, written by nobody.
    assert.equal((await stateFor(owner, id)).hiddenCards, 1);
    const [card] = await db.execute(sql`select author_id, guest_author_id from retrospective_cards`);
    assert.deepEqual(card, { author_id: null, guest_author_id: null });
  });

  test('a guest’s votes go with them while they are secret, and stay once the totals are shown', async () => {
    const { owner, member, guest, id } = await guestInRetrospective();
    await write(member, id, 'A card');
    await moveTo(owner, id, 'vote');
    const [card] = (await stateFor(owner, id)).cards;
    await act(guest, id, 'vote', { targetId: card!.id, count: 3 });
    await act(member, id, 'vote', { targetId: card!.id, count: 1 });

    // Replaced mid-vote: the guest is out, and so are their votes, so that
    // joining again by the new link does not count them twice.
    await act(owner, id, 'guest-link');
    const again = visitor(selfHosted);
    await joinLink(again, (await guestViewOf(owner, id)).guestLink!);
    await act(again, id, 'vote', { targetId: card!.id, count: 3 });
    await moveTo(owner, id, 'discuss');
    assert.deepEqual((await stateFor(owner, id)).totals, { [card!.id]: 4 });

    // Once the totals are shown, turning the link off keeps them.
    await owner('DELETE', `${base}/${id}/guest-link`);
    assert.deepEqual((await stateFor(owner, id)).totals, { [card!.id]: 4 });
  });

  test('a guest’s secret votes count once, however they leave and come back', async () => {
    const { owner, member, guest, id, link } = await guestInRetrospective();
    await write(guest, id, 'A card');
    await moveTo(owner, id, 'vote');
    const [card] = (await stateFor(owner, id)).cards;
    assert.equal((await act(guest, id, 'vote', { targetId: card!.id, count: 3 })).statusCode, 204);

    // Their time runs out mid-vote, and they come back by the same link:
    // a guest anew, with a fresh set of votes, so the old ones go.
    await db.execute(sql`update retrospective_guests set expires_at = now() - interval '1 second'`);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(guest, link)).statusCode, 200);
    assert.equal((await stateFor(guest, id)).votesLeft, 3);
    await act(guest, id, 'vote', { targetId: card!.id, count: 2 });
    await act(member, id, 'vote', { targetId: card!.id, count: 1 });

    // Someone else joins and votes, then the link is replaced: both guests are
    // out, with their votes, and the first comes back by the new link.
    const other = visitor(selfHosted);
    await joinLink(other, link);
    await act(other, id, 'vote', { targetId: card!.id, count: 3 });
    await act(owner, id, 'guest-link');
    await joinLink(guest, (await guestViewOf(owner, id)).guestLink!);
    await act(guest, id, 'vote', { targetId: card!.id, count: 1 });

    // Revealed: the member's vote and the guest's last one.
    await moveTo(owner, id, 'discuss');
    assert.deepEqual((await stateFor(owner, id)).totals, { [card!.id]: 2 });
    // Nothing says who cast which.
    const rows = await db.execute(sql`select count(*)::int as count from retrospective_votes where guest_id is null and user_id is null`);
    assert.equal(rows[0]!.count, 0);
  });

  test('replacing the link removes the guests, and the new link works', async () => {
    const { owner, guest, id, link } = await guestInRetrospective();
    const socket = await guest.connect<GuestView>(`/ws/retrospectives/${id}`);
    await socket.waitFor(() => true);
    assert.equal((await act(owner, id, 'guest-link')).statusCode, 204);
    await socket.closed;
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404);
    const replacement = (await guestViewOf(owner, id)).guestLink!;
    assert.equal((await joinLink(guest, replacement)).statusCode, 200);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 200);
  });

  test('archiving removes the guests, keeps what they voted, and the link opens nothing until it is restored', async () => {
    const { owner, guest, id, link } = await guestInRetrospective();
    await write(guest, id, 'A guest’s card');
    await moveTo(owner, id, 'vote');
    const [target] = (await stateFor(guest, id)).cards;
    await act(guest, id, 'vote', { targetId: target!.id, count: 2 });
    await moveTo(owner, id, 'discuss');
    const socket = await guest.connect<GuestView>(`/ws/retrospectives/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await act(owner, id, 'archive')).statusCode, 204);
    await socket.closed;
    assert.equal(await guestRows(), 0);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404);
    // The totals, and the summary, are as they were.
    assert.deepEqual((await stateFor(owner, id)).totals, { [target!.id]: 2 });
    assert.match((await owner('GET', `${base}/${id}/summary`)).json().text, /A guest’s card \(2 votes\)/);
    // The link cannot be turned on while it is archived, but can be turned off.
    assert.equal((await act(owner, id, 'guest-link')).statusCode, 409);

    await act(owner, id, 'restore');
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 200);
  });

  test('once the link has expired, it says so, nobody can join by it, and its guests are out', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await act(owner, id, 'guest-link', { expiresInDays: 1 });
    const link = (await guestViewOf(owner, id)).guestLink!;
    const guest = visitor(selfHosted);
    const joined = await joinLink(guest, link);
    // A guest's time ends with the link, when that is sooner than 24 hours.
    const maxAge = Number(String(joined.headers['set-cookie']).match(/Max-Age=(\d+)/)![1]);
    assert.ok(maxAge > 86_000 && maxAge <= 86_400, `Max-Age=${maxAge}`);
    const socket = await guest.connect<GuestView>(`/ws/retrospectives/${id}`);
    await socket.waitFor(() => true);

    await db.execute(sql`update retrospectives set guest_link_expires_at = now() - interval '1 second'`);
    await db.execute(sql`update retrospective_guests set expires_at = now() - interval '1 second'`);
    for (const call of [visitor(selfHosted), guest]) {
      const opened = await call('GET', `/api/guest/links/${link}`);
      assert.equal(opened.statusCode, 410);
      assert.equal(opened.json().message, LINK_EXPIRED);
      assert.equal((await joinLink(call, link)).statusCode, 410);
    }
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await write(guest, id, 'Late')).statusCode, 401);
    await assert.rejects(guest.connect(`/ws/retrospectives/${id}`));
    socket.close();
  });

  test('guests cannot join while a retrospective is async', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'Async', async: {} });
    assert.equal((await act(owner, id, 'guest-link')).statusCode, 409);
    assert.equal((await guestViewOf(owner, id)).guestLink, null);
  });

  test('deleting the retrospective removes its guests', async () => {
    const { owner, guest, id } = await guestInRetrospective();
    const socket = await guest.connect<GuestView>(`/ws/retrospectives/${id}`);
    await socket.waitFor(() => true);
    await owner('DELETE', `${base}/${id}`);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);
    assert.equal(await guestRows(), 0);
  });

  test('a member who also opened the guest link is still a member', async () => {
    const { member, id, link } = await guestInRetrospective();
    await joinLink(member, link, 'Mel as guest');
    const state = await guestViewOf(member, id);
    assert.equal(state.viewerIsGuest, false);
    assert.equal((await member('GET', base)).statusCode, 200);
  });

  test('a guest link of one organisation does not reach another', async () => {
    const { guest } = await guestInRetrospective(hosted);
    const other = visitor(hosted);
    await signUp(other, 'other@example.com');
    await createOrganisation(other, 'Globex');
    const theirs = await start(other, { name: 'Theirs' });
    assert.equal((await guest('GET', `${base}/${theirs}`)).statusCode, 404);
  });
});
