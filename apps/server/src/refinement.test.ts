import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  SESSION_DELETED_CLOSE_CODE,
  type GuestLinkInfo,
  type MeetingGuestState,
  type PlanningState,
  type RefinementState,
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
const { webhookDeliveries } = await import('./db/schema.ts');
const { eq } = await import('drizzle-orm');
const { getOrgCrypto } = await import('./org-crypto.ts');

const base = '/api/refinements';

afterEach(() => mock.restoreAll());

/** Starts a meeting and returns its id. */
async function start(call: Visitor, name = 'Backlog refinement') {
  const response = await call('POST', base, { name });
  assert.equal(response.statusCode, 200);
  return response.json().id as string;
}

const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as RefinementState;

const act = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${base}/${id}/${path}`, body);

/** Adds a typed-in story and returns its id. */
async function addStory(call: Visitor, id: string, title: string, description?: string) {
  assert.equal((await act(call, id, 'stories', { title, description })).statusCode, 204);
  const { stories } = await stateFor(call, id);
  return stories.find((story) => story.title === title)!.id;
}

/** Someone signed in to an organisation of their own. */
async function outsider() {
  const call = visitor(hosted);
  await signUp(call, 'outsider@example.com');
  await createOrganisation(call, 'Other');
  return call;
}

/** A pretend Jira with two issues, reached through `fetch` as the real one would be. */
function pretendJira() {
  const issue = (id: string, key: string, summary: string) => ({
    id,
    key,
    fields: {
      summary,
      description: null,
      issuetype: { name: 'Story' },
      status: { name: 'To Do' },
      labels: ['auth'],
      assignee: null,
    },
  });
  const issues = [issue('10001', 'WEB-1', 'Login page'), issue('10002', 'WEB-2', 'Password reset')];
  mock.method(globalThis, 'fetch', (async (input: URL | string) => {
    const url = new URL(input);
    if (url.hostname !== 'acme.atlassian.net') return new Response('', { status: 404 });
    if (url.pathname === '/rest/api/3/myself') return Response.json({ displayName: 'Owner' });
    if (url.pathname === '/rest/api/3/search/jql') {
      const ids = url.searchParams.get('jql')!.match(/^id in \((.*)\)$/)?.[1]?.split(',') ?? [];
      return Response.json({ issues: issues.filter((candidate) => ids.includes(candidate.id)) });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch);
}

describe('refinement', () => {
  test('a new meeting is listed newest first and starts empty', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await start(owner, 'Sprint 11 refinement');
    const id = await start(member, 'Sprint 12 refinement');

    const state = await stateFor(owner, id);
    assert.equal(state.name, 'Sprint 12 refinement');
    assert.deepEqual(state.stories, []);
    assert.equal(state.currentStoryId, null);
    assert.equal(state.readyToPlan, 0);

    const listed = (await owner('GET', base)).json();
    assert.deepEqual(
      listed.map((meeting: { name: string }) => meeting.name),
      ['Sprint 12 refinement', 'Sprint 11 refinement'],
    );
    assert.equal((await owner('POST', base, { name: ' ' })).statusCode, 400);
  });

  test('everyone sees the story being discussed and can move between stories', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const first = await addStory(owner, id, 'Sign in', 'Users sign in with email.');
    const second = await addStory(member, id, 'Reset password');

    // The first story is discussed at once, and its details reach everyone.
    for (const call of [owner, member]) {
      const state = await stateFor(call, id);
      assert.deepEqual(
        state.stories.map((story) => story.title),
        ['Sign in', 'Reset password'],
      );
      assert.equal(state.currentStoryId, first);
      assert.equal(state.currentStoryDetails?.description, 'Users sign in with email.');
    }

    assert.equal((await act(member, id, 'current-story', { storyId: second })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).currentStoryId, second);
    assert.equal((await act(owner, id, 'current-story', { storyId: crypto.randomUUID() })).statusCode, 404);

    // A typed-in story's description can be written; removing a story moves on.
    assert.equal(
      (await act(owner, id, `stories/${second}/description`, { description: 'Email a link.' })).statusCode,
      204,
    );
    assert.equal((await stateFor(member, id)).currentStoryDetails?.description, 'Email a link.');
    assert.equal((await owner('DELETE', `${base}/${id}/stories/${second}`)).statusCode, 204);
    assert.equal((await stateFor(owner, id)).currentStoryId, first);
  });

  test('changes reach everyone who has the meeting open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const socket = await member.connect<RefinementState>(`/ws/refinements/${id}`);
    await socket.waitFor((state) => state.participants.length === 1);

    await addStory(owner, id, 'Sign in');
    const state = await socket.waitFor((message) => message.stories.length === 1);
    assert.equal(state.currentStoryId, state.stories[0]!.id);
    socket.close();
  });

  test('notes, criteria and the outcome are saved against each story', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const first = await addStory(owner, id, 'Sign in');
    const second = await addStory(owner, id, 'Reset password');

    assert.equal((await act(owner, id, `stories/${first}/notes`, { notes: 'Use email only.' })).statusCode, 204);
    assert.equal((await act(member, id, `stories/${first}/criteria`, { text: 'Wrong password shows an error' })).statusCode, 204);
    assert.equal((await act(member, id, `stories/${first}/criteria`, { text: 'Locked after five tries' })).statusCode, 204);
    assert.equal((await act(owner, id, `stories/${second}/notes`, { notes: 'Needs design.' })).statusCode, 204);

    let state = await stateFor(member, id);
    assert.equal(state.notes, 'Use email only.');
    assert.deepEqual(
      state.criteria.map((criterion) => [criterion.text, criterion.done]),
      [
        ['Wrong password shows an error', false],
        ['Locked after five tries', false],
      ],
    );

    const criterionId = state.criteria[0]!.id;
    assert.equal((await act(owner, id, `criteria/${criterionId}/done`, { done: true })).statusCode, 204);
    assert.equal((await owner('DELETE', `${base}/${id}/criteria/${state.criteria[1]!.id}`)).statusCode, 204);
    state = await stateFor(owner, id);
    assert.deepEqual(
      state.criteria.map((criterion) => [criterion.text, criterion.done]),
      [['Wrong password shows an error', true]],
    );

    // Each story keeps its own.
    await act(owner, id, 'current-story', { storyId: second });
    state = await stateFor(owner, id);
    assert.equal(state.notes, 'Needs design.');
    assert.deepEqual(state.criteria, []);

    // The outcome: Ready, Needs work, or Split with the new stories' titles.
    assert.equal((await act(owner, id, `stories/${first}/outcome`, { outcome: 'ready' })).statusCode, 204);
    assert.equal((await act(owner, id, `stories/${second}/outcome`, { outcome: 'split' })).statusCode, 400);
    assert.equal(
      (await act(owner, id, `stories/${second}/outcome`, { outcome: 'split', splitTitles: ['Email link', 'Reset form'] })).statusCode,
      204,
    );
    state = await stateFor(member, id);
    assert.deepEqual(
      state.stories.map((story) => story.outcome),
      ['ready', 'split'],
    );
    assert.deepEqual(state.splitTitles, ['Email link', 'Reset form']);

    // Changing your mind clears what the old outcome carried.
    await act(owner, id, `stories/${second}/outcome`, { outcome: 'needs-work' });
    assert.deepEqual((await stateFor(owner, id)).splitTitles, []);
    assert.equal((await act(owner, id, `stories/${second}/outcome`, { outcome: 'done' })).statusCode, 400);
  });

  test('"Do we understand this?" is secret until revealed', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await addStory(owner, id, 'Sign in');

    assert.equal((await act(owner, id, 'understanding', { value: 'up' })).statusCode, 204);
    assert.equal((await act(member, id, 'understanding', { value: 'down' })).statusCode, 204);
    assert.equal((await act(member, id, 'understanding', { value: 'maybe' })).statusCode, 400);

    // Before the reveal each person sees who has answered, but only their own answer.
    const ownersView = await stateFor(owner, id);
    assert.equal(ownersView.revealed, false);
    assert.deepEqual(
      ownersView.understanding.map((answer) => [answer.name, answer.value]),
      [
        ['member', null],
        ['owner', 'up'],
      ],
    );
    // The hidden answer is nowhere in what the server sends, over HTTP or the WebSocket.
    assert.ok(!JSON.stringify(ownersView).includes('down'));
    const socket = await owner.connect<RefinementState>(`/ws/refinements/${id}`);
    const pushed = await socket.waitFor((state) => state.understanding.length === 2);
    assert.ok(!JSON.stringify(pushed).includes('down'));
    socket.close();

    // Anyone can reveal. Afterwards answers are fixed and everyone sees them all.
    assert.equal((await act(member, id, 'reveal')).statusCode, 204);
    for (const call of [owner, member]) {
      assert.deepEqual(
        (await stateFor(call, id)).understanding.map((answer) => [answer.name, answer.value]),
        [
          ['member', 'down'],
          ['owner', 'up'],
        ],
      );
    }
    assert.equal((await act(owner, id, 'understanding', { value: 'sideways' })).statusCode, 409);

    // Asking again clears the answers and hides them once more.
    assert.equal((await act(owner, id, 'reset')).statusCode, 204);
    const again = await stateFor(owner, id);
    assert.equal(again.revealed, false);
    assert.deepEqual(again.understanding, []);
  });

  test('planning the ready stories creates a planning poker session with them', async () => {
    pretendJira();
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.equal(
      (await owner('PUT', '/api/trackers/jira', {
        siteUrl: 'acme.atlassian.net',
        email: 'owner@example.com',
        token: 'good-jira-token',
      })).statusCode,
      200,
    );
    const id = await start(owner, 'Sprint 13 refinement');
    assert.equal((await act(member, id, 'import', { provider: 'jira', issueIds: ['10001', '10002'] })).statusCode, 204);
    const typed = await addStory(owner, id, 'Typed in story', 'Written by the team.');
    const imported = (await stateFor(owner, id)).stories;
    assert.deepEqual(
      imported.map((story) => story.externalKey),
      ['WEB-1', 'WEB-2', null],
    );

    // Nothing is ready yet.
    assert.equal((await act(owner, id, 'plan')).statusCode, 409);

    // Ready: the typed-in story and WEB-1. Not ready: WEB-2.
    await act(owner, id, `stories/${typed}/outcome`, { outcome: 'ready' });
    await act(owner, id, `stories/${imported[0]!.id}/outcome`, { outcome: 'ready' });
    await act(owner, id, `stories/${imported[1]!.id}/outcome`, { outcome: 'needs-work' });
    assert.equal((await stateFor(owner, id)).readyToPlan, 2);

    const response = await act(member, id, 'plan');
    assert.equal(response.statusCode, 200);
    const { sessionId } = response.json() as { sessionId: string };

    const session = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    assert.equal(session.name, 'Planning: Sprint 13 refinement');
    assert.deepEqual(
      session.stories.map(({ title, externalKey, externalUrl, estimate }) => ({ title, externalKey, externalUrl, estimate })),
      [
        { title: 'Login page', externalKey: 'WEB-1', externalUrl: 'https://acme.atlassian.net/browse/WEB-1', estimate: null },
        { title: 'Typed in story', externalKey: null, externalUrl: null, estimate: null },
      ],
    );
    // Estimating starts at once, with the tracker's details and the typed-in description kept.
    assert.equal(session.currentStoryId, session.stories[0]!.id);
    assert.equal(session.currentStoryDetails?.status, 'To Do');
    assert.deepEqual(session.currentStoryDetails?.labels, ['auth']);
    await owner('POST', `/api/planning/sessions/${sessionId}/current-story`, { storyId: session.stories[1]!.id });
    const typedSession = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    assert.equal(typedSession.currentStoryDetails?.description, 'Written by the team.');

    // Handed-over stories are marked and are not planned twice.
    const after = await stateFor(owner, id);
    assert.equal(after.readyToPlan, 0);
    assert.deepEqual(
      after.stories.map((story) => story.planned),
      [true, false, true],
    );
    assert.equal((await act(owner, id, 'plan')).statusCode, 409);
    assert.equal((await act(owner, id, `stories/${typed}/outcome`, { outcome: 'needs-work' })).statusCode, 409);

    // The new session is in the list of planning sessions.
    const listed = (await member('GET', '/api/planning/sessions')).json();
    assert.deepEqual(
      listed.map((entry: { id: string }) => entry.id),
      [sessionId],
    );
  });

  test('a story imported twice is not duplicated, and the import needs a connected tracker', async () => {
    pretendJira();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await act(owner, id, 'import', { provider: 'jira', issueIds: ['10001'] })).statusCode, 409);

    await owner('PUT', '/api/trackers/jira', {
      siteUrl: 'acme.atlassian.net',
      email: 'owner@example.com',
      token: 'good-jira-token',
    });
    await act(owner, id, 'import', { provider: 'jira', issueIds: ['10001'] });
    await act(owner, id, 'import', { provider: 'jira', issueIds: ['10001', '10002'] });
    assert.deepEqual(
      (await stateFor(owner, id)).stories.map((story) => story.externalKey),
      ['WEB-1', 'WEB-2'],
    );
    assert.equal((await act(owner, id, 'import', { provider: 'jira', issueIds: ['99999'] })).statusCode, 404);
  });

  test("an imported story's title, description and labels can be changed, and planning keeps the edits to send", async () => {
    pretendJira();
    const { owner, member } = await organisationWithMember(selfHosted);
    await owner('PUT', '/api/trackers/jira', {
      siteUrl: 'acme.atlassian.net',
      email: 'owner@example.com',
      token: 'good-jira-token',
    });
    const id = await start(owner);
    await act(owner, id, 'import', { provider: 'jira', issueIds: ['10001'] });
    const story = (await stateFor(owner, id)).stories[0]!.id;
    const tracker = async (path: string) => (await owner('GET', path)).json().unsent as string[];

    assert.deepEqual(await tracker(`${base}/${id}/stories/${story}/tracker`), []);
    assert.equal((await act(member, id, `stories/${story}/title`, { title: '  Sign-in page ' })).statusCode, 204);
    assert.equal((await act(member, id, `stories/${story}/description`, { description: 'With *passkeys*.' })).statusCode, 204);
    assert.equal((await act(member, id, `stories/${story}/labels`, { labels: ['auth', 'web'] })).statusCode, 204);
    assert.equal((await act(member, id, `stories/${story}/title`, { title: ' ' })).statusCode, 400);
    const state = await stateFor(owner, id);
    assert.equal(state.stories[0]!.title, 'Sign-in page');
    assert.equal(state.stories[0]!.externalKey, 'WEB-1');
    assert.equal(state.currentStoryDetails!.description, 'With *passkeys*.');
    assert.deepEqual(state.currentStoryDetails!.labels, ['auth', 'web']);
    assert.deepEqual(await tracker(`${base}/${id}/stories/${story}/tracker`), ['title', 'description', 'labels']);

    // Handed over to planning, the edits can still be sent from there.
    await act(owner, id, `stories/${story}/outcome`, { outcome: 'ready' });
    const { sessionId } = (await act(owner, id, 'plan')).json();
    const planned = ((await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState).stories[0]!;
    assert.equal(planned.title, 'Sign-in page');
    assert.deepEqual(
      await tracker(`/api/planning/sessions/${sessionId}/stories/${planned.id}/tracker`),
      ['title', 'description', 'labels'],
    );
  });

  test('another organisation cannot see or change a meeting', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const story = await addStory(owner, id, 'Sign in');
    const stranger = await outsider();

    assert.equal((await stranger('GET', `${base}/${id}`)).statusCode, 404);
    assert.deepEqual((await stranger('GET', base)).json(), []);
    for (const [path, body] of [
      ['stories', { title: 'Sneaky' }],
      ['current-story', { storyId: story }],
      [`stories/${story}/notes`, { notes: 'hi' }],
      [`stories/${story}/outcome`, { outcome: 'ready' }],
      [`stories/${story}/criteria`, { text: 'hi' }],
      [`stories/${story}/title`, { title: 'hi' }],
      [`stories/${story}/labels`, { labels: ['hi'] }],
      [`stories/${story}/send`, {}],
      [`stories/${story}/create-issue`, { provider: 'jira' }],
      [`stories/${story}/split-issues`, { provider: 'jira' }],
      ['understanding', { value: 'up' }],
      ['reveal', {}],
      ['plan', {}],
    ] as const) {
      assert.equal((await act(stranger, id, path, body)).statusCode, 404, path);
    }
    assert.equal((await stranger('DELETE', `${base}/${id}/stories/${story}`)).statusCode, 404);
    await (await stranger.connect<RefinementState>(`/ws/refinements/${id}`)).closed;

    // A story or criterion id from one meeting does not work in another of the same organisation.
    const other = await start(owner, 'Another');
    assert.equal((await act(owner, other, 'current-story', { storyId: story })).statusCode, 404);
    assert.equal((await act(owner, other, `stories/${story}/notes`, { notes: 'x' })).statusCode, 404);

    // Nothing changed.
    const state = await stateFor(owner, id);
    assert.equal(state.stories.length, 1);
    assert.equal(state.notes, '');
    assert.ok(await activeOrganisation(owner));
  });

  test('someone who has left the organisation loses access', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    assert.equal((await member('GET', `${base}/${id}`)).statusCode, 200);
    await owner('POST', '/api/auth/organization/remove-member', { memberIdOrEmail: memberId });
    assert.notEqual((await member('GET', `${base}/${id}`)).statusCode, 200);
  });
});

describe('managing refinement meetings', () => {
  const names = async (call: Visitor, query = '') =>
    (await call('GET', `${base}${query}`)).json().map((meeting: { name: string }) => meeting.name);

  test('anyone in the organisation can rename a meeting, live', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const socket = await owner.connect<RefinementState>(`/ws/refinements/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await act(member, id, 'name', { name: '  Backlog, 24 Nov  ' })).statusCode, 204);
    await socket.waitFor((state) => state.name === 'Backlog, 24 Nov');
    assert.deepEqual(await names(owner), ['Backlog, 24 Nov']);
    assert.equal((await act(member, id, 'name', { name: '' })).statusCode, 400);
    socket.close();
  });

  test('an archived meeting leaves the main list and is read-only until restored', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const story = await addStory(owner, id, 'Sign in');
    await start(owner, 'Another');

    assert.equal((await act(member, id, 'archive')).statusCode, 204);
    assert.deepEqual(await names(owner), ['Another']);
    assert.deepEqual(await names(owner, '?archived=true'), ['Backlog refinement']);
    assert.ok((await owner('GET', `${base}?archived=true`)).json()[0].archivedAt);

    // It can still be opened, but nothing in it can change.
    const state = await stateFor(member, id);
    assert.equal(state.archived, true);
    assert.equal(state.stories.length, 1);
    assert.equal((await act(member, id, 'understanding', { value: 'up' })).statusCode, 409);
    assert.equal((await act(member, id, 'stories', { title: 'More' })).statusCode, 409);
    assert.equal((await act(member, id, 'name', { name: 'Renamed' })).statusCode, 409);
    assert.equal((await act(member, id, `stories/${story}/notes`, { notes: 'x' })).statusCode, 409);
    assert.equal((await act(member, id, 'current-story', { storyId: story })).statusCode, 409);
    assert.equal((await member('DELETE', `${base}/${id}/stories/${story}`)).statusCode, 409);

    assert.equal((await act(member, id, 'restore')).statusCode, 204);
    assert.equal((await stateFor(member, id)).archived, false);
    assert.deepEqual(await names(owner, '?archived=true'), []);
    assert.equal((await act(member, id, 'understanding', { value: 'up' })).statusCode, 204);
  });

  test('only whoever started a meeting, an owner or an admin can delete it', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const ownersMeeting = await start(owner, 'Owners');
    const membersMeeting = await start(member, 'Members');

    assert.equal((await stateFor(member, ownersMeeting)).canDelete, false);
    assert.equal((await stateFor(member, membersMeeting)).canDelete, true);
    assert.equal((await stateFor(owner, membersMeeting)).canDelete, true);
    assert.equal((await member('DELETE', `${base}/${ownersMeeting}`)).statusCode, 403);
    assert.equal((await owner('GET', `${base}/${ownersMeeting}`)).statusCode, 200);

    // An admin can delete anyone's meeting.
    await owner('POST', '/api/auth/organization/update-member-role', { memberId, role: 'admin' });
    assert.equal((await stateFor(member, ownersMeeting)).canDelete, true);
    assert.equal((await member('DELETE', `${base}/${ownersMeeting}`)).statusCode, 204);
    assert.equal((await owner('DELETE', `${base}/${membersMeeting}`)).statusCode, 204);
    assert.deepEqual(await names(owner), []);
  });

  test('deleting a meeting removes its stories and tells everyone who has it open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await addStory(owner, id, 'Sign in');
    const socket = await member.connect<RefinementState>(`/ws/refinements/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await owner('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);
    assert.equal((await member('GET', `${base}/${id}`)).statusCode, 404);
    const [left] = await db.execute<{ stories: number }>(
      sql`select count(*)::int as stories from refinement_stories where refinement_id = ${id}`,
    );
    assert.equal(left!.stories, 0);
  });

  test('another organisation cannot rename, archive, restore or delete a meeting', async () => {
    const stranger = await outsider();
    const first = visitor(hosted);
    await signUp(first, 'refinement-manage@example.com');
    await createOrganisation(first, 'Acme');
    const id = await start(first);

    assert.equal((await act(stranger, id, 'name', { name: 'Mine' })).statusCode, 404);
    assert.equal((await act(stranger, id, 'archive')).statusCode, 404);
    assert.equal((await act(stranger, id, 'restore')).statusCode, 404);
    assert.equal((await stranger('DELETE', `${base}/${id}`)).statusCode, 404);
    assert.equal((await stranger('GET', `${base}?archived=true`)).json().length, 0);
    assert.equal((await stateFor(first, id)).archived, false);
  });
});

describe('facilitating a refinement meeting', () => {
  const userId = async (call: Visitor) =>
    (await call('GET', '/api/auth/get-session')).json().user.id as string;

  /** Starts a meeting with two stories, and turns facilitation on if asked. */
  async function meetingBy(call: Visitor, facilitated: boolean) {
    const id = await start(call);
    await addStory(call, id, 'Sign in');
    await addStory(call, id, 'Reset password');
    if (facilitated) {
      assert.equal((await act(call, id, 'facilitated', { facilitated: true })).statusCode, 204);
    }
    return id;
  }

  /** Tries one of the actions only the facilitator can do, and returns the status code. */
  type Restricted = (call: Visitor, id: string) => Promise<number>;
  const secondStory = async (call: Visitor, id: string) => (await stateFor(call, id)).stories[1]!.id;
  const restricted: Record<string, Restricted> = {
    'choosing a story': async (call, id) =>
      (await act(call, id, 'current-story', { storyId: await secondStory(call, id) })).statusCode,
    'recording the outcome': async (call, id) =>
      (await act(call, id, `stories/${await secondStory(call, id)}/outcome`, { outcome: 'ready' }))
        .statusCode,
  };

  test('whoever starts a meeting is its facilitator, and it is not facilitated by default', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(member);

    const state = await stateFor(owner, id);
    assert.equal(state.facilitated, false);
    assert.equal(state.canFacilitate, true);
    assert.equal(state.facilitatorId, await userId(member));
    assert.equal(state.canTakeOver, true); // the owner is an admin
    assert.equal((await stateFor(member, id)).canTakeOver, false);
  });

  for (const [name, run] of Object.entries(restricted)) {
    test(`${name}: facilitator, participant and admin`, async () => {
      const { owner, member } = await organisationWithMember(selfHosted);

      // The owner facilitates; the member is an ordinary participant.
      const ownersMeeting = await meetingBy(owner, true);
      assert.equal(await run(member, ownersMeeting), 403);
      assert.equal((await stateFor(member, ownersMeeting)).canFacilitate, false);
      assert.equal(await run(owner, ownersMeeting), 204);

      // The member facilitates; the owner is an admin but not the facilitator.
      const membersMeeting = await meetingBy(member, true);
      assert.equal(await run(owner, membersMeeting), 403);
      assert.equal((await stateFor(owner, membersMeeting)).canFacilitate, false);
      assert.equal(await run(member, membersMeeting), 204);

      // Taking over gives the admin the controls and takes them from the member.
      const another = await meetingBy(member, true);
      await act(owner, another, 'facilitator', { userId: await userId(owner) });
      assert.equal(await run(member, another), 403);
      assert.equal(await run(owner, another), 204);
    });

    test(`${name}: anyone, while the meeting is not facilitated`, async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const id = await meetingBy(owner, false);
      assert.equal(await run(member, id), 204);
    });
  }

  test('notes, criteria and the thumbs vote stay open to everyone', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await meetingBy(owner, true);
    const story = (await stateFor(owner, id)).currentStoryId!;

    assert.equal((await act(member, id, `stories/${story}/notes`, { notes: 'Agreed.' })).statusCode, 204);
    assert.equal((await act(member, id, `stories/${story}/criteria`, { text: 'Works' })).statusCode, 204);
    assert.equal((await act(member, id, 'understanding', { value: 'up' })).statusCode, 204);
    assert.equal((await act(member, id, 'stories', { title: 'Another' })).statusCode, 204);
  });

  test('only the facilitator, an owner or an admin can switch facilitation', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const membersMeeting = await meetingBy(member, false);

    // The owner is an admin, so can switch it on; the facilitator can switch it off.
    assert.equal((await act(owner, membersMeeting, 'facilitated', { facilitated: true })).statusCode, 204);
    assert.equal((await stateFor(owner, membersMeeting)).facilitated, true);
    assert.equal((await act(member, membersMeeting, 'facilitated', { facilitated: false })).statusCode, 204);

    // A participant who is not an admin cannot.
    const ownersMeeting = await meetingBy(owner, false);
    assert.equal((await act(member, ownersMeeting, 'facilitated', { facilitated: true })).statusCode, 403);
    assert.equal((await act(owner, ownersMeeting, 'facilitated', { facilitated: 'yes' })).statusCode, 400);
    assert.equal((await stateFor(owner, ownersMeeting)).facilitated, false);
  });

  test('the role can be handed to someone in the organisation, and only by those allowed to', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await meetingBy(owner, true);
    const memberId = await userId(member);

    assert.equal((await act(member, id, 'facilitator', { userId: memberId })).statusCode, 403);
    assert.equal((await act(owner, id, 'facilitator', { userId: crypto.randomUUID() })).statusCode, 404);
    assert.equal((await act(owner, id, 'facilitator', { userId: 'nobody' })).statusCode, 400);

    assert.equal((await act(owner, id, 'facilitator', { userId: memberId })).statusCode, 204);
    assert.equal((await stateFor(member, id)).canFacilitate, true);
    assert.equal((await stateFor(owner, id)).canFacilitate, false);
    assert.equal((await stateFor(owner, id)).canTakeOver, true);

    // The owner is an admin, so can take it back.
    assert.equal((await act(owner, id, 'facilitator', { userId: await userId(owner) })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).canFacilitate, true);
  });
});

describe('the summary of a refinement meeting', () => {
  type Summary = {
    name: string;
    rows: {
      title: string;
      outcome: string | null;
      notes: string;
      criteria: { text: string; done: boolean }[];
      splitTitles: string[];
    }[];
    text: string;
  };
  const summaryOf = async (call: Visitor, id: string) =>
    (await call('GET', `${base}/${id}/summary`)).json() as Summary;

  test('lists each story with its outcome, notes, criteria and split titles', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const ready = await addStory(owner, id, 'Sign in');
    const split = await addStory(owner, id, 'Reset password');
    await addStory(owner, id, 'Undecided');
    await act(owner, id, `stories/${ready}/outcome`, { outcome: 'ready' });
    await act(owner, id, `stories/${ready}/notes`, { notes: 'Use email.\nNo SSO.' });
    await act(owner, id, `stories/${ready}/criteria`, { text: 'Wrong password shows an error' });
    await act(owner, id, `stories/${split}/outcome`, {
      outcome: 'split',
      splitTitles: ['Request link', 'Choose password'],
    });

    const summary = await summaryOf(member, id);
    assert.equal(summary.name, 'Backlog refinement');
    assert.deepEqual(
      summary.rows.map((row) => [row.title, row.outcome]),
      [
        ['Sign in', 'ready'],
        ['Reset password', 'split'],
        ['Undecided', null],
      ],
    );
    assert.equal(summary.rows[0]!.notes, 'Use email.\nNo SSO.');
    assert.deepEqual(summary.rows[0]!.criteria, [{ text: 'Wrong password shows an error', done: false }]);
    assert.deepEqual(summary.rows[1]!.splitTitles, ['Request link', 'Choose password']);
    assert.equal(
      summary.text,
      [
        'Backlog refinement – refinement',
        '',
        '• Sign in: Ready',
        '  Notes: Use email.',
        '  No SSO.',
        '  Acceptance criteria:',
        '    [ ] Wrong password shows an error',
        '• Reset password: Split',
        '  Split into: Request link; Choose password',
        '• Undecided: Not decided',
        '',
        '2 of 3 stories decided: 1 ready, 0 need work, 1 split',
      ].join('\n'),
    );
  });

  test('exports a CSV that opens in a spreadsheet', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    const story = await addStory(owner, id, '=1+1, "quoted"');
    await act(owner, id, `stories/${story}/notes`, { notes: '@SUM(A1)' });
    await act(owner, id, `stories/${story}/outcome`, { outcome: 'needs-work' });

    const response = await owner('GET', `${base}/${id}/summary.csv`);
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /^text\/csv; charset=utf-8/);
    assert.match(
      String(response.headers['content-disposition']),
      /^attachment; filename="Backlog-refinement-refinement\.csv"$/,
    );
    assert.equal(
      response.body,
      '﻿Title,Tracker,Key,URL,Outcome,Split into,Notes,Acceptance criteria\r\n' +
        '"\'=1+1, ""quoted""",,,,Needs work,,\'@SUM(A1),\r\n',
    );
  });

  test('is written in the language the person chose, and only the CSV header changes', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await member('POST', '/api/auth/update-user', { locale: 'de' });
    const id = await start(owner);
    const story = await addStory(owner, id, 'Sign in');
    await act(owner, id, `stories/${story}/outcome`, { outcome: 'needs-work' });
    await act(owner, id, `stories/${story}/criteria`, { text: 'Wrong password shows an error' });

    assert.equal(
      (await summaryOf(member, id)).text,
      [
        'Backlog refinement – Refinement',
        '',
        '• Sign in: Überarbeitung nötig',
        '  Akzeptanzkriterien:',
        '    [ ] Wrong password shows an error',
        '',
        '1 von 1 Story entschieden: 0 bereit, 1 mit Überarbeitungsbedarf, 0 aufgeteilt',
      ].join('\n'),
    );

    // The outcome in the CSV stays as it is, so that a spreadsheet can filter on it in any language.
    const english = (await owner('GET', `${base}/${id}/summary.csv`)).body.split('\r\n');
    const german = (await member('GET', `${base}/${id}/summary.csv`)).body.split('\r\n');
    assert.equal(german[0], '﻿Titel,Tracker,Schlüssel,URL,Ergebnis,Aufgeteilt in,Notizen,Akzeptanzkriterien');
    assert.deepEqual(german.slice(1), english.slice(1));
  });

  test('anyone in the organisation can open it; nobody outside it can', async () => {
    const stranger = await outsider();
    const first = visitor(hosted);
    await signUp(first, 'refinement-summary@example.com');
    await createOrganisation(first, 'Acme');
    const id = await start(first);
    for (const path of ['summary', 'summary.csv']) {
      assert.equal((await first('GET', `${base}/${id}/${path}`)).statusCode, 200);
    }

    const nobody = visitor(hosted);
    for (const path of ['summary', 'summary.csv']) {
      assert.equal((await stranger('GET', `${base}/${id}/${path}`)).statusCode, 404);
      assert.equal((await nobody('GET', `${base}/${id}/${path}`)).statusCode, 401);
    }
  });
});

// ── Guests ──────────────────────────────────────────────────────────────────

type GuestView = RefinementState & MeetingGuestState;

const guestViewOf = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as GuestView;

const joinLink = (call: Visitor, link: string, name = 'Gwen') =>
  call('POST', `/api/guest/links/${link}/join`, { name });

const guestRows = async () =>
  (await db.execute(sql`select count(*)::int as count from refinement_guests`))[0]!.count as number;

/** An owner, a member and a guest who has joined the owner's meeting, which has a story to discuss. */
async function guestInRefinement() {
  const { owner, member } = await organisationWithMember(selfHosted);
  const id = await start(owner);
  const story = await addStory(owner, id, 'Login page', 'Users sign in with their email.');
  assert.equal((await act(owner, id, 'guest-link')).statusCode, 204);
  const link = (await guestViewOf(owner, id)).guestLink!;
  const guest = visitor(selfHosted);
  assert.equal((await joinLink(guest, link)).statusCode, 200);
  return { owner, member, guest, id, story, link };
}

describe('guests in a refinement meeting', () => {
  test('someone with the link joins with a name and takes part', async () => {
    const { owner, member, guest, id, story, link } = await guestInRefinement();
    const info = (await visitor(selfHosted)('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo;
    assert.deepEqual(info, {
      kind: 'refinement',
      sessionName: 'Backlog refinement',
      organisationName: 'Acme',
      joined: null,
    });
    assert.deepEqual((await guest('GET', `/api/guest/links/${link}`)).json().joined, { sessionId: id });

    const seen = await guestViewOf(guest, id);
    assert.equal(seen.viewerIsGuest, true);
    assert.equal(seen.canFacilitate, false);
    assert.equal(seen.canDelete, false);
    assert.equal(seen.canManageGuests, false);
    assert.equal(seen.guestLink, null);
    // The story being discussed is what any member sees.
    assert.equal(seen.stories[0]!.title, 'Login page');
    assert.equal(seen.currentStoryDetails?.description, 'Users sign in with their email.');

    // "Do we understand this?": secret until revealed, except to whoever answered.
    assert.equal((await act(guest, id, 'understanding', { value: 'down' })).statusCode, 204);
    await act(member, id, 'understanding', { value: 'up' });
    const answers = (state: GuestView) =>
      state.understanding.map(({ name, value, userId }) => [name, value, state.guestIds.includes(userId)]);
    assert.deepEqual(answers(await guestViewOf(guest, id)), [
      ['Gwen', 'down', true],
      ['member', null, false],
    ]);
    assert.deepEqual(answers(await guestViewOf(owner, id)), [
      ['Gwen', null, true],
      ['member', null, false],
    ]);
    // Answering again replaces the answer.
    await act(guest, id, 'understanding', { value: 'sideways' });
    await act(owner, id, 'reveal');
    assert.deepEqual(answers(await guestViewOf(owner, id)), [
      ['Gwen', 'sideways', true],
      ['member', 'up', false],
    ]);
    assert.equal((await act(guest, id, 'understanding', { value: 'up' })).statusCode, 409);

    // Notes and acceptance criteria are everyone's.
    assert.equal((await act(guest, id, `stories/${story}/notes`, { notes: 'Ask about SSO.' })).statusCode, 204);
    assert.equal((await act(guest, id, `stories/${story}/criteria`, { text: 'Shows an error' })).statusCode, 204);
    const [criterion] = (await guestViewOf(owner, id)).criteria;
    assert.equal(criterion!.text, 'Shows an error');
    assert.equal((await act(guest, id, `criteria/${criterion!.id}/done`, { done: true })).statusCode, 204);
    assert.equal((await guestViewOf(owner, id)).criteria[0]!.done, true);
    assert.equal((await guest('DELETE', `${base}/${id}/criteria/${criterion!.id}`)).statusCode, 204);
    const after = await guestViewOf(owner, id);
    assert.equal(after.notes, 'Ask about SSO.');
    assert.deepEqual(after.criteria, []);
  });

  test('a guest’s answers count once, however they leave and come back', async () => {
    const { owner, member, guest, id, link } = await guestInRefinement();
    await act(guest, id, 'understanding', { value: 'down' });

    // Their time runs out, and they come back by the same link: a guest anew,
    // with no answer of their own, so the old one goes.
    await db.execute(sql`update refinement_guests set expires_at = now() - interval '1 second'`);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(guest, link)).statusCode, 200);
    assert.deepEqual((await guestViewOf(guest, id)).understanding, []);
    await act(guest, id, 'understanding', { value: 'up' });
    await act(member, id, 'understanding', { value: 'sideways' });

    // Someone else joins and answers, then the link is replaced: both guests
    // are out, with their answers, and the first comes back by the new link.
    const other = visitor(selfHosted);
    await joinLink(other, link, 'Otto');
    await act(other, id, 'understanding', { value: 'down' });
    await act(owner, id, 'guest-link');
    await joinLink(guest, (await guestViewOf(owner, id)).guestLink!);
    await act(guest, id, 'understanding', { value: 'up' });

    await act(owner, id, 'reveal');
    const answers = (await guestViewOf(owner, id)).understanding;
    assert.deepEqual(
      answers.map(({ name, value }) => [name, value]),
      [
        ['Gwen', 'up'],
        ['member', 'sideways'],
      ],
    );
  });

  test('guests are marked as guests among the people here, and hear every change', async () => {
    const { owner, guest, id } = await guestInRefinement();
    const ownerSocket = await owner.connect<GuestView>(`/ws/refinements/${id}`);
    const guestSocket = await guest.connect<GuestView>(`/ws/refinements/${id}`);
    const state = await ownerSocket.waitFor((state) => state.participants.length === 2);
    assert.deepEqual(
      state.participants.map(({ name, userId }) => [name, state.guestIds.includes(userId)]).sort(),
      [
        ['Gwen', true],
        ['owner', false],
      ],
    );
    await addStory(owner, id, 'Password reset');
    await guestSocket.waitFor((state) => state.stories.length === 2);
    ownerSocket.close();
    guestSocket.close();
  });

  test('a guest does nothing the host does, and reaches nothing but their one meeting', async () => {
    const { owner, guest, id, story } = await guestInRefinement();
    const other = await start(owner, 'Secret refinement');
    await act(owner, id, `stories/${story}/criteria`, { text: 'Works on a phone' });
    const criterion = (await stateFor(owner, id)).criteria[0]!.id;

    assert.equal((await guest('GET', `${base}/${other}`)).statusCode, 404);
    assert.equal((await act(guest, other, 'understanding', { value: 'up' })).statusCode, 404);
    await (await guest.connect(`/ws/refinements/${other}`)).closed;

    const refused: [string, string, object?][] = [
      ['GET', base],
      ['POST', base, { name: 'Mine' }],
      ['GET', `${base}/${id}/summary`],
      ['GET', `${base}/${id}/summary.csv`],
      ['POST', `${base}/${id}/name`, { name: 'Mine now' }],
      ['POST', `${base}/${id}/team`, { teamId: null }],
      ['POST', `${base}/${id}/facilitated`, { facilitated: true }],
      ['POST', `${base}/${id}/facilitator`, { userId: crypto.randomUUID() }],
      ['POST', `${base}/${id}/archive`],
      ['POST', `${base}/${id}/restore`],
      ['DELETE', `${base}/${id}`],
      ['POST', `${base}/${id}/stories`, { title: 'Sneaky' }],
      ['POST', `${base}/${id}/import`, { provider: 'jira', issueIds: ['1'] }],
      ['POST', `${base}/${id}/stories/${story}/title`, { title: 'Renamed' }],
      ['POST', `${base}/${id}/stories/${story}/description`, { description: 'x' }],
      ['POST', `${base}/${id}/stories/${story}/labels`, { labels: ['x'] }],
      ['GET', `${base}/${id}/stories/${story}/tracker`],
      ['GET', `${base}/${id}/stories/${story}/labels`],
      ['POST', `${base}/${id}/stories/${story}/send`],
      ['POST', `${base}/${id}/stories/${story}/create-issue`, { provider: 'jira' }],
      ['POST', `${base}/${id}/stories/${story}/split-issues`, { provider: 'jira' }],
      ['POST', `${base}/${id}/stories/${story}/refresh`],
      ['POST', `${base}/${id}/stories/${story}/outcome`, { outcome: 'ready' }],
      ['DELETE', `${base}/${id}/stories/${story}`],
      ['POST', `${base}/${id}/current-story`, { storyId: story }],
      ['POST', `${base}/${id}/reveal`],
      ['POST', `${base}/${id}/reset`],
      ['POST', `${base}/${id}/plan`],
      ['POST', `${base}/${id}/guest-link`],
      ['DELETE', `${base}/${id}/guest-link`],
      ['GET', '/api/planning/sessions'],
      ['GET', '/api/retrospectives'],
      ['GET', `/api/retrospectives/${id}`],
      ['GET', `/api/health-checks/${id}`],
      ['GET', '/api/trackers'],
      ['GET', '/api/auth/organization/list-members'],
    ];
    for (const [method, path, body] of refused) {
      const response = await guest(method as 'GET', path, body);
      assert.ok(
        response.statusCode === 401 || response.statusCode === 404,
        `${method} ${path} answered a guest with ${response.statusCode}`,
      );
      assert.doesNotMatch(response.body, /Secret refinement|member@example\.com/);
    }

    // None of it changed anything.
    const state = await guestViewOf(owner, id);
    assert.equal(state.name, 'Backlog refinement');
    assert.equal(state.stories.length, 1);
    assert.equal(state.stories[0]!.title, 'Login page');
    assert.equal(state.stories[0]!.outcome, null);
    assert.equal(state.revealed, false);
    assert.equal(state.archived, false);
    assert.equal(state.criteria[0]!.id, criterion);
    assert.ok(state.guestLink);
  });

  test('turning the link off removes the guests, their answers and their connections', async () => {
    const { owner, guest, id, link } = await guestInRefinement();
    await act(guest, id, 'understanding', { value: 'up' });
    const socket = await guest.connect<GuestView>(`/ws/refinements/${id}`);
    await socket.waitFor(() => true);

    assert.equal((await owner('DELETE', `${base}/${id}/guest-link`)).statusCode, 204);
    await socket.closed;
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await act(guest, id, 'understanding', { value: 'down' })).statusCode, 401);
    await assert.rejects(guest.connect(`/ws/refinements/${id}`));
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404);
    assert.equal(await guestRows(), 0);
    // The answer went with the guest, as a planning guest's vote does.
    assert.deepEqual((await stateFor(owner, id)).understanding, []);
  });

  test('archiving removes the guests, and the link opens nothing until it is restored', async () => {
    const { owner, guest, id, link } = await guestInRefinement();
    const socket = await guest.connect<GuestView>(`/ws/refinements/${id}`);
    await socket.waitFor(() => true);
    assert.equal((await act(owner, id, 'archive')).statusCode, 204);
    await socket.closed;
    assert.equal(await guestRows(), 0);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404);
    await act(owner, id, 'restore');
    assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 200);
  });

  test('once the link has expired, it says so, nobody can join by it, and its guests are out', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner);
    await addStory(owner, id, 'Login page');
    await act(owner, id, 'guest-link', { expiresInDays: 7 });
    const state = await guestViewOf(owner, id);
    const left = (new Date(state.guestLinkExpiresAt!).getTime() - Date.now()) / 86_400_000;
    assert.ok(left > 6.99 && left <= 7, `${left} days left`);
    const guest = visitor(selfHosted);
    assert.equal((await joinLink(guest, state.guestLink!)).statusCode, 200);

    await db.execute(sql`update refinements set guest_link_expires_at = now() - interval '1 second'`);
    await db.execute(sql`update refinement_guests set expires_at = now() - interval '1 second'`);
    const opened = await visitor(selfHosted)('GET', `/api/guest/links/${state.guestLink}`);
    assert.equal(opened.statusCode, 410);
    assert.equal(opened.json().message, LINK_EXPIRED);
    assert.equal((await joinLink(visitor(selfHosted), state.guestLink!)).statusCode, 410);
    assert.equal((await guest('GET', `${base}/${id}`)).statusCode, 401);
    assert.equal((await act(guest, id, 'understanding', { value: 'up' })).statusCode, 401);
    await assert.rejects(guest.connect(`/ws/refinements/${id}`));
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

describe('pre-meeting async refinement', () => {
  const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  test('supports async prep with secret checks, pre-meeting notes, progress, and low-understanding prioritization on reveal', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const started = await owner('POST', base, {
      name: 'Sprint 20 prep',
      async: { endsAt: hoursFromNow(12) },
    });
    assert.equal(started.statusCode, 200, started.body);
    const id = started.json().id as string;

    // Listed with asyncEndsAt, and shown on the home page with its async deadline.
    const listed = (await owner('GET', base)).json() as { id: string; asyncEndsAt: string | null }[];
    assert.ok(listed.find((entry) => entry.id === id)?.asyncEndsAt);
    const home = (await owner('GET', '/api/home')).json() as {
      recent: { id: string; type: string; asyncEndsAt: string | null }[];
    };
    assert.ok(home.recent.find((entry) => entry.id === id && entry.type === 'refinement')?.asyncEndsAt);

    const clearStory = await addStory(owner, id, 'Clear button colour', 'Update primary CTA.');
    const partialStory = await addStory(owner, id, 'Export retries', 'Retry failed exports.');
    const unclearStory = await addStory(owner, id, 'SSO federation', 'Support SAML & OIDC.');

    // Live-only endpoints and guest links are refused during async prep.
    assert.equal((await act(owner, id, 'guest-link')).statusCode, 409);
    assert.equal((await act(owner, id, 'understanding', { value: 'up' })).statusCode, 409);
    assert.equal((await act(owner, id, 'reveal')).statusCode, 409);
    assert.equal((await act(owner, id, 'reset')).statusCode, 409);
    assert.equal((await act(owner, id, 'current-story', { storyId: unclearStory })).statusCode, 409);

    // Members read story details, leave pre-meeting questions/notes, and cast secret checks.
    assert.equal(
      (await act(member, id, `stories/${unclearStory}/notes`, { notes: 'Which IdP first?' })).statusCode,
      204,
    );
    const detailsResponse = await member('GET', `${base}/${id}/stories/${unclearStory}/details`);
    assert.equal(detailsResponse.statusCode, 200);
    const details = detailsResponse.json();
    assert.equal(details.details.description, 'Support SAML & OIDC.');
    assert.equal(details.notes, 'Which IdP first?');
    assert.equal('understanding' in details, false);

    // Cast checks: clearStory = up/up, partialStory = sideways/up, unclearStory = down/sideways.
    assert.equal((await act(owner, id, 'async/understanding', { storyId: clearStory, value: 'up' })).statusCode, 204);
    assert.equal((await act(owner, id, 'async/understanding', { storyId: partialStory, value: 'up' })).statusCode, 204);
    assert.equal((await act(owner, id, 'async/understanding', { storyId: unclearStory, value: 'sideways' })).statusCode, 204);
    assert.equal((await act(member, id, 'async/understanding', { storyId: clearStory, value: 'up' })).statusCode, 204);
    assert.equal((await act(member, id, 'async/understanding', { storyId: partialStory, value: 'sideways' })).statusCode, 204);
    assert.equal((await act(member, id, 'async/understanding', { storyId: unclearStory, value: 'down' })).statusCode, 204);

    // Server-side secrecy while prep is open: nobody sees others' answers, and story order is NOT changed yet.
    const ownerOpen = await stateFor(owner, id);
    const memberOpen = await stateFor(member, id);
    assert.equal(ownerOpen.revealed, false);
    assert.deepEqual(ownerOpen.understanding, []);
    assert.deepEqual(ownerOpen.async!.results, {});
    assert.deepEqual(ownerOpen.async!.myChecks, {
      [clearStory]: 'up',
      [partialStory]: 'up',
      [unclearStory]: 'sideways',
    });
    assert.deepEqual(memberOpen.async!.myChecks, {
      [clearStory]: 'up',
      [partialStory]: 'sideways',
      [unclearStory]: 'down',
    });
    // Original creation order preserved before reveal so order leaks nothing.
    assert.deepEqual(
      memberOpen.stories.map((story) => story.id),
      [clearStory, partialStory, unclearStory],
    );
    assert.equal(memberOpen.stories.find((story) => story.id === unclearStory)!.hasNotes, true);
    assert.equal(memberOpen.stories.find((story) => story.id === clearStory)!.hasNotes, false);

    // Progress: facilitator/owner sees who finished (no answers); non-facilitator member sees only their own.
    assert.equal(memberOpen.async!.people, null);
    assert.deepEqual(ownerOpen.async!.mine, { done: 3, total: 3, finished: true });
    assert.deepEqual(
      ownerOpen.async!.people!.map((person) => [person.done, person.total, person.finished]),
      [
        [3, 3, true],
        [3, 3, true],
      ],
    );

    // Checks past deadline are refused.
    await db.execute(sql`update refinements set async_ends_at = now() - interval '1 minute' where id = ${id}`);
    assert.equal((await act(member, id, 'async/understanding', { storyId: clearStory, value: 'down' })).statusCode, 409);

    // Start live walkthrough via /mode (facilitated enforces host-only).
    await act(owner, id, 'facilitated', { facilitated: true });
    assert.equal((await act(member, id, 'mode', { mode: 'live' })).statusCode, 403);
    assert.equal((await act(owner, id, 'mode', { mode: 'async' })).statusCode, 409);
    assert.equal((await act(owner, id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await act(owner, id, 'mode', { mode: 'live' })).statusCode, 204);

    const live = await stateFor(member, id);
    assert.equal(live.async!.open, false);
    assert.ok(live.async!.revealedAt);
    assert.equal(live.revealed, true);
    // Low-understanding stories come FIRST: unclearStory (down+sideways), partialStory (sideways+up), clearStory (up+up).
    assert.deepEqual(
      live.stories.map((story) => story.id),
      [unclearStory, partialStory, clearStory],
    );
    assert.equal(live.currentStoryId, unclearStory);
    assert.equal(live.notes, 'Which IdP first?');
    assert.equal(live.async!.results[unclearStory]!.length, 2);
    assert.equal(live.async!.results[clearStory]!.length, 2);
  });

  test('auto-reveals at deadline via job, prioritizes low-understanding stories, pushes over WebSocket, and emails reminders once', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const sendEmail = async (email: (typeof outbox)[number]) => void outbox.push(email);
    const made = await owner('POST', '/api/webhooks', {
      url: 'https://hooks.example.com/hook',
      events: ['meeting.revealed'],
    });
    assert.equal(made.statusCode, 200, made.body);
    const webhookId = made.json().id as string;

    const started = await owner('POST', base, { name: 'Sprint 21 Prep', async: {} });
    assert.equal(started.statusCode, 200, started.body);
    const id = started.json().id as string;
    const clear = await addStory(owner, id, 'Copy fix');
    const unclear = await addStory(owner, id, 'OAuth migration');

    await act(owner, id, 'async/understanding', { storyId: clear, value: 'up' });
    await act(owner, id, 'async/understanding', { storyId: unclear, value: 'down' });
    await act(member, id, 'async/understanding', { storyId: clear, value: 'up' });

    // Reminder sent once only to member (who checked 1 of 2 stories).
    await db.execute(sql`
      update refinements
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);
    await runAsyncMeetings(undefined);
    assert.equal(outbox.length, 0);
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to), ['member@example.com']);
    assert.match(outbox[0]!.text, new RegExp(`/refinement/${id}`));
    assert.match(outbox[0]!.text, /You have checked 1 of 2 stories/);
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 1);

    // Auto-reveal at deadline pushes over WebSocket, orders low-understanding story first, and emits webhook once.
    const socket = await member.connect<RefinementState>(`/ws/refinements/${id}`);
    try {
      await socket.waitFor((state) => state.async?.open === true);
      await db.execute(sql`update refinements set async_ends_at = now() - interval '1 minute' where id = ${id}`);
      await runAsyncMeetings(undefined);
      const revealed = await socket.waitFor((state) => state.async?.open === false);
      assert.equal(revealed.revealed, true);
      assert.equal(revealed.currentStoryId, unclear);
      assert.deepEqual(
        revealed.stories.map((story) => story.id),
        [unclear, clear],
      );
    } finally {
      socket.close();
    }

    await runAsyncMeetings(undefined);
    const rows = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId));
    assert.equal(rows.length, 1);
    const payload = (await getOrgCrypto(rows[0]!.organizationId!)).decryptJson<unknown>(
      'webhook_deliveries.payload',
      rows[0]!.payload,
    ) as { meeting: { id: string; type: string } };
    assert.equal(payload.meeting.id, id);
    assert.equal(payload.meeting.type, 'refinement');
  });
});
