import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  SESSION_DELETED_CLOSE_CODE,
  type ActionItemList,
  type GuestLinkInfo,
  type HomeInfo,
  type SprintIssue,
  type SprintListing,
  type SprintReviewState,
  type SprintReviewSummary,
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

const { countOldMeetings, runRetention } = await import('./retention.ts');

const base = '/api/sprint-reviews';

afterEach(() => mock.restoreAll());

async function start(call: Visitor, body: object = { name: 'Sprint 42 review' }) {
  const response = await call('POST', base, body);
  assert.equal(response.statusCode, 200);
  return response.json().id as string;
}

const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as SprintReviewState;

const act = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${base}/${id}/${path}`, body);

async function addItem(call: Visitor, id: string, title: string, description?: string) {
  const response = await act(call, id, 'items', { title, description });
  assert.equal(response.statusCode, 201);
  return response.json().id as string;
}

async function outsider() {
  const call = visitor(hosted);
  await signUp(call, 'outsider@example.com');
  await createOrganisation(call, 'Other Org');
  return call;
}

/** A pretend Jira Cloud server with one scrum board, active + closed sprints, completed + open issues, and issue creation. */
function pretendJira() {
  const created: { project: string; issuetype: string; summary: string; description: unknown }[] = [];
  const sprintIssues = [
    {
      id: '10001',
      key: 'WEB-1',
      fields: {
        summary: 'Self-serve billing checkout',
        description: null,
        issuetype: { name: 'Story' },
        status: { name: 'Done', statusCategory: { key: 'done' } },
        labels: ['billing'],
        assignee: { displayName: 'Alice' },
      },
    },
    {
      id: '10002',
      key: 'WEB-2',
      fields: {
        summary: 'Invoice PDF download',
        description: null,
        issuetype: { name: 'Story' },
        status: { name: 'Done', statusCategory: { key: 'done' } },
        labels: [],
        assignee: null,
      },
    },
    {
      id: '10003',
      key: 'WEB-3',
      fields: {
        summary: 'Retry failed webhooks',
        description: null,
        issuetype: { name: 'Story' },
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        labels: [],
        assignee: null,
      },
    },
  ];

  mock.method(globalThis, 'fetch', (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname !== 'acme.atlassian.net') return new Response('', { status: 404 });
    if (url.pathname === '/rest/api/3/myself') return Response.json({ displayName: 'Owner' });
    if (url.pathname === '/rest/api/3/project/search') {
      return Response.json({
        values: [{ id: '100', key: 'WEB', name: 'Web' }],
        startAt: 0,
        maxResults: 50,
        total: 1,
        isLast: true,
      });
    }
    if (url.pathname === '/rest/agile/1.0/board') {
      return Response.json({
        values: [{ id: 7, name: 'Web Scrum', type: 'scrum' }],
        startAt: 0,
        maxResults: 50,
        total: 1,
        isLast: true,
      });
    }
    if (url.pathname === '/rest/agile/1.0/board/7/sprint') {
      return Response.json({
        values: [
          { id: 42, name: 'Sprint 42', state: 'active', startDate: '2026-11-10T00:00:00Z', endDate: '2026-11-24T00:00:00Z' },
          { id: 41, name: 'Sprint 41', state: 'closed', startDate: '2026-10-27T00:00:00Z', endDate: '2026-11-10T00:00:00Z', completeDate: '2026-11-10T12:00:00Z' },
        ],
        startAt: 0,
        maxResults: 50,
        isLast: true,
      });
    }
    if (url.pathname === '/rest/software/1.0/sprint/42/issue') {
      return Response.json({ issues: sprintIssues, isLast: true });
    }
    if (url.pathname === '/rest/api/3/search/jql') {
      const ids = url.searchParams.get('jql')!.match(/^id in \((.*)\)$/)?.[1]?.split(',') ?? [];
      return Response.json({ issues: sprintIssues.filter((candidate) => ids.includes(candidate.id)) });
    }
    if (url.pathname === '/rest/api/3/issue' && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body)) as {
        fields: { project: { id: string }; issuetype: { id: string }; summary: string; description: unknown };
      };
      created.push({
        project: payload.fields.project.id,
        issuetype: payload.fields.issuetype.id,
        summary: payload.fields.summary,
        description: payload.fields.description,
      });
      return Response.json({ id: '20001', key: `WEB-${100 + created.length}` });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch);

  return { created };
}

describe('Sprint review meetings', () => {
  test('lifecycle: create, list, rename, archive, restore, delete, and organisation isolation', async () => {
    const { owner, member } = await organisationWithMember(hosted);
    const other = await outsider();

    const id = await start(owner, { name: 'Sprint 42 review', sprintGoal: 'Ship billing v1' });

    const listed = (await owner('GET', base)).json() as SprintReviewSummary[];
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.name, 'Sprint 42 review');

    // Outsider cannot see or change it.
    assert.equal((await other('GET', `${base}/${id}`)).statusCode, 404);
    assert.equal((await other('POST', `${base}/${id}/rename`, { name: 'Hacked' })).statusCode, 404);

    // Rename
    assert.equal((await act(member, id, 'rename', { name: 'Sprint 42 demo' })).statusCode, 204);
    assert.equal((await stateFor(owner, id)).name, 'Sprint 42 demo');

    // Archive makes it read-only and moves it to archived list.
    assert.equal((await act(member, id, 'archive')).statusCode, 403);
    assert.equal((await act(owner, id, 'archive')).statusCode, 204);
    assert.equal((await owner('GET', base)).json().length, 0);
    assert.equal((await owner('GET', `${base}?archived=true`)).json().length, 1);
    assert.equal((await act(owner, id, 'items', { title: 'Blocked' })).statusCode, 409);

    // Restore makes it editable again.
    assert.equal((await act(owner, id, 'restore')).statusCode, 204);
    assert.equal((await act(owner, id, 'items', { title: 'Billing flow' })).statusCode, 201);

    // Only starter / owner / admin can delete.
    assert.equal((await member('DELETE', `${base}/${id}`)).statusCode, 403);
    assert.equal((await owner('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal((await owner('GET', `${base}/${id}`)).statusCode, 404);
  });

  test('demo agenda: add, reorder, assign presenter, mark demoed, next item, and sprint goal outcome', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'Sprint 10 review', sprintGoal: 'Launch notifications' });

    const first = await addItem(owner, id, 'Slack alerts', 'Notify channel on start');
    const second = await addItem(owner, id, 'Email digests');
    const third = await addItem(owner, id, 'Webhook retries');

    let state = await stateFor(owner, id);
    assert.equal(state.currentItemId, first);
    assert.deepEqual(
      state.items.map((item) => item.id),
      [first, second, third],
    );

    // Reorder: move third up to second position, then move first to end.
    assert.equal((await act(owner, id, `items/${third}/move`, { direction: 'up' })).statusCode, 204);
    state = await stateFor(owner, id);
    assert.deepEqual(
      state.items.map((item) => item.id),
      [first, third, second],
    );
    assert.equal((await act(owner, id, `items/${first}/move`, { beforeId: null })).statusCode, 204);
    state = await stateFor(owner, id);
    assert.deepEqual(
      state.items.map((item) => item.id),
      [third, second, first],
    );

    // Assign presenter
    const memberId = state.presenters.find((person) => person.name !== 'Owner')!.userId;
    assert.equal((await act(owner, id, `items/${third}/presenter`, { presenterId: memberId })).statusCode, 204);
    state = await stateFor(owner, id);
    assert.equal(state.items[0]!.presenter?.userId, memberId);

    // Select third and advance with next-item (marks third demoed and moves to second).
    assert.equal((await act(owner, id, 'current-item', { itemId: third })).statusCode, 204);
    assert.equal((await act(owner, id, 'next-item')).statusCode, 204);
    state = await stateFor(owner, id);
    assert.equal(state.items.find((item) => item.id === third)!.demoed, true);
    assert.equal(state.currentItemId, second);

    // Record sprint goal outcome and notes
    assert.equal(
      (
        await act(member, id, 'goal', {
          sprintGoal: 'Launch notifications',
          goalOutcome: 'partially-met',
          goalNotes: 'Email digests slipped to next sprint.',
        })
      ).statusCode,
      204,
    );
    state = await stateFor(owner, id);
    assert.equal(state.goalOutcome, 'partially-met');
    assert.equal(state.goalNotes, 'Email digests slipped to next sprint.');
  });

  test('tracker integration: list active/closed sprints, fetch completed issues, import and deduplicate, promote feedback to tracker issue', async () => {
    const jira = pretendJira();
    const { owner } = await organisationWithMember(selfHosted);

    // Connect Jira Cloud
    const connect = await owner('PUT', '/api/trackers/jira', {
      siteUrl: 'acme.atlassian.net',
      email: 'owner@acme.test',
      token: 'secret-token',
    });
    assert.equal(connect.statusCode, 200);

    // Create a team and set its Jira default project
    const teamRes = await owner('POST', '/api/teams', { name: 'Billing' });
    assert.equal(teamRes.statusCode, 200);
    const teamId = teamRes.json().id as string;
    const settingsRes = await owner('PUT', `/api/teams/${teamId}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: { projectId: '100', projectName: 'Web', issueTypeId: '10001', issueTypeName: 'Story' },
      github: null,
      azure: null,
    });
    assert.equal(settingsRes.statusCode, 204);

    // Discover sprints (active + closed)
    const sprintsRes = await owner('GET', `${base}/sprints?team=${teamId}&provider=jira`);
    assert.equal(sprintsRes.statusCode, 200);
    const listing = sprintsRes.json() as SprintListing;
    assert.equal(listing.kind, 'sprints');
    assert.equal(listing.sprints.length, 2);
    assert.deepEqual(
      listing.sprints.map((s) => s.state),
      ['active', 'closed'],
    );

    // Fetch issues in Sprint 42 and confirm completed flag
    const issuesRes = await owner('GET', `${base}/sprint-issues?provider=jira&sprintId=42`);
    assert.equal(issuesRes.statusCode, 200);
    const issues = issuesRes.json() as SprintIssue[];
    assert.equal(issues.length, 3);
    assert.deepEqual(
      issues.filter((issue) => issue.completed).map((issue) => issue.key),
      ['WEB-1', 'WEB-2'],
    );

    // Create Sprint review linked to Sprint 42 and import completed issues
    const id = await start(owner, {
      name: 'Sprint 42 review',
      teamId,
      sprint: { provider: 'jira', sprintId: '42', boardId: '7', sprintName: 'Sprint 42' },
    });
    const imported = await act(owner, id, 'items/import', { provider: 'jira', ids: ['10001', '10002'] });
    assert.equal(imported.statusCode, 200);
    assert.deepEqual(imported.json(), { imported: 2, skipped: 0 });

    // Importing the same issues again skips duplicates
    const again = await act(owner, id, 'items/import', { provider: 'jira', ids: ['10001', '10002'] });
    assert.equal(again.statusCode, 200);
    assert.deepEqual(again.json(), { imported: 0, skipped: 2 });

    const state = await stateFor(owner, id);
    assert.equal(state.sprint?.name, 'Sprint 42');
    assert.deepEqual(
      state.items.map((item) => item.externalKey),
      ['WEB-1', 'WEB-2'],
    );

    // Leave feedback and promote directly to a Jira issue
    const fbRes = await act(owner, id, `items/${state.items[0]!.id}/feedback`, {
      text: 'Add VAT number field on checkout receipt',
    });
    assert.equal(fbRes.statusCode, 201);
    const feedbackId = fbRes.json().id as string;

    const createIssue = await act(owner, id, `feedback/${feedbackId}/create-issue`, {
      provider: 'jira',
      projectId: '100',
      issueTypeId: '10001',
    });
    assert.equal(createIssue.statusCode, 200);
    assert.equal(createIssue.json().key, 'WEB-101');
    assert.equal(jira.created.length, 1);
    assert.equal(jira.created[0]!.summary, 'Add VAT number field on checkout receipt');

    const after = await stateFor(owner, id);
    assert.equal(after.feedback[0]!.sent?.key, 'WEB-101');
  });

  test('stakeholder guests: join by link, react, post and delete own feedback, blocked from host controls, and promote feedback to team actions', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const teamRes = await owner('POST', '/api/teams', { name: 'Core' });
    const teamId = teamRes.json().id as string;
    const id = await start(owner, { name: 'Sprint 9 review', teamId });
    const itemId = await addItem(owner, id, 'Dark mode polish');

    // Enable host mode and turn on guest link
    assert.equal((await act(owner, id, 'facilitated', { facilitated: true })).statusCode, 204);
    assert.equal((await act(owner, id, 'guest-link', { expiresInDays: 7 })).statusCode, 204);
    const { guestLink } = await stateFor(owner, id);
    assert.ok(guestLink);

    // Non-host member cannot change agenda or goal outcome when host mode is on
    assert.equal((await act(member, id, 'items', { title: 'Sneaky item' })).statusCode, 403);
    assert.equal((await act(member, id, 'goal', { goalOutcome: 'met' })).statusCode, 403);

    // Stakeholder guest opens the link and joins without an account
    const stakeholder = visitor(selfHosted);
    const infoRes = await stakeholder('GET', `/api/guest/links/${guestLink}`);
    assert.equal(infoRes.statusCode, 200);
    const info = infoRes.json() as GuestLinkInfo;
    assert.equal(info.kind, 'sprint-review');
    assert.equal(info.sessionName, 'Sprint 9 review');

    const joinRes = await stakeholder('POST', `/api/guest/links/${guestLink}/join`, { name: 'Maya (Stakeholder)' });
    assert.equal(joinRes.statusCode, 200);

    // Guest reads live state, reacts, and posts feedback
    let guestState = await stateFor(stakeholder, id);
    assert.equal(guestState.viewerIsGuest, true);
    assert.equal(guestState.guestLink, null);

    assert.equal((await act(stakeholder, id, `items/${itemId}/reactions`, { reaction: 'celebrate' })).statusCode, 204);
    const fbRes = await act(stakeholder, id, `items/${itemId}/feedback`, {
      text: 'Could we export receipts as CSV too?',
    });
    assert.equal(fbRes.statusCode, 201);
    const feedbackId = fbRes.json().id as string;

    // Guest cannot promote feedback or modify agenda or control timer
    assert.equal((await act(stakeholder, id, `feedback/${feedbackId}/promote-action`, {})).statusCode, 401);
    assert.equal((await act(stakeholder, id, 'items', { title: 'No' })).statusCode, 401);
    assert.equal((await stakeholder('POST', `/api/timers/sprint-review/${id}`, { minutes: 5 })).statusCode, 401);
    // Guest CAN read the shared timer
    assert.equal((await stakeholder('GET', `/api/timers/sprint-review/${id}`)).statusCode, 200);

    // Toggle reaction off works
    guestState = await stateFor(stakeholder, id);
    assert.equal(guestState.items[0]!.reactions.find((r) => r.reaction === 'celebrate')!.count, 1);
    assert.equal((await act(stakeholder, id, `items/${itemId}/reactions`, { reaction: 'celebrate' })).statusCode, 204);
    guestState = await stateFor(stakeholder, id);
    assert.equal(guestState.items[0]!.reactions.find((r) => r.reaction === 'celebrate')!.count, 0);

    // Member promotes stakeholder feedback to a team action item
    const promoteRes = await act(member, id, `feedback/${feedbackId}/promote-action`, {});
    assert.equal(promoteRes.statusCode, 201);
    const actionId = promoteRes.json().id as string;
    // Duplicate promotion is rejected
    assert.equal((await act(member, id, `feedback/${feedbackId}/promote-action`, {})).statusCode, 409);

    // Action item shows up on the team's Action items list!
    const teamActions = (await owner('GET', `/api/action-items?team=${teamId}`)).json() as ActionItemList;
    assert.equal(teamActions.items.length, 1);
    assert.equal(teamActions.items[0]!.id, actionId);
    assert.equal(teamActions.items[0]!.kind, 'sprint-review');
    assert.equal(teamActions.items[0]!.title, 'Could we export receipts as CSV too?');

    // Guest can post and delete their own feedback, but not a member's feedback
    const memberFb = await act(member, id, `items/${itemId}/feedback`, { text: 'Internal note' });
    assert.equal((await stakeholder('DELETE', `${base}/${id}/feedback/${memberFb.json().id}`)).statusCode, 403);
    const secondGuestFb = await act(stakeholder, id, `items/${itemId}/feedback`, { text: 'Typo' });
    assert.equal((await stakeholder('DELETE', `${base}/${id}/feedback/${secondGuestFb.json().id}`)).statusCode, 204);

    // Turning off guest link revokes guest access
    assert.equal((await owner('DELETE', `${base}/${id}/guest-link`)).statusCode, 204);
    assert.equal((await stakeholder('GET', `${base}/${id}`)).statusCode, 401);
  });

  test('summaries, Markdown, PDF, live WebSocket, Home page, and data retention', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const orgId = await activeOrganisation(owner);
    const id = await start(owner, { name: 'Sprint 12 review', sprintGoal: 'Zero P1 bugs' });
    const itemId = await addItem(owner, id, 'Fix login timeout');
    assert.equal((await act(owner, id, `items/${itemId}/demoed`, { demoed: true })).statusCode, 204);
    assert.equal((await act(owner, id, `items/${itemId}/reactions`, { reaction: 'thumbs-up' })).statusCode, 204);
    assert.equal((await act(owner, id, `items/${itemId}/feedback`, { text: 'Looks super smooth!' })).statusCode, 201);
    assert.equal((await act(owner, id, 'actions', { title: 'Publish release notes' })).statusCode, 201);
    assert.equal(
      (await act(owner, id, 'goal', { sprintGoal: 'Zero P1 bugs', goalOutcome: 'met', goalNotes: 'All fixed!' }))
        .statusCode,
      204,
    );

    // JSON summary (English & German)
    const enSummary = (await owner('GET', `${base}/${id}/summary`)).json();
    assert.match(enSummary.text, /Sprint 12 review/);
    assert.match(enSummary.text, /Met/);
    assert.match(enSummary.text, /Fix login timeout/);
    assert.match(enSummary.text, /Looks super smooth!/);
    assert.match(enSummary.text, /Publish release notes/);

    assert.equal((await member('POST', '/api/auth/update-user', { locale: 'de' })).statusCode, 200);
    const deSummary = (await member('GET', `${base}/${id}/summary`)).json();
    assert.match(deSummary.text, /Erreicht/);
    assert.match(deSummary.text, /Aktionspunkte/);

    // Markdown download
    const mdRes = await owner('GET', `${base}/${id}/summary.md`);
    assert.equal(mdRes.statusCode, 200);
    assert.match(String(mdRes.headers['content-type']), /text\/markdown/);
    assert.match(mdRes.body, /## Sprint goal/);
    assert.match(mdRes.body, /\*\*Met\*\*/);
    assert.match(mdRes.body, /- \[ \] Publish release notes/);

    // PDF download
    const pdfRes = await owner('GET', `${base}/${id}/summary.pdf`);
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.equal(pdfRes.rawPayload.subarray(0, 5).toString('ascii'), '%PDF-');

    // Home page lists it under recent
    const home = (await owner('GET', '/api/home')).json() as HomeInfo;
    assert.ok(home.recent.some((entry) => entry.type === 'sprint-review' && entry.id === id));

    // WebSocket receives live state
    const socket = await owner.connect<SprintReviewState>(`/ws/sprint-reviews/${id}`);
    const wsState = await socket.waitFor((state) => state.id === id && state.goalOutcome === 'met');
    assert.equal(wsState.id, id);
    socket.close();

    // Retention: age the review by 40 days. Because it has an open action item,
    // retention keeps the review and its open action item while trimming items/feedback/reactions.
    await db.execute(sql`update sprint_reviews set created_at = now() - interval '40 days' where id = ${id}::uuid`);
    await db.execute(sql`update sprint_review_items set created_at = now() - interval '40 days', demoed_at = now() - interval '40 days' where sprint_review_id = ${id}::uuid`);
    await db.execute(sql`update sprint_review_feedback set created_at = now() - interval '40 days' where sprint_review_id = ${id}::uuid`);
    await db.execute(sql`update sprint_review_reactions set created_at = now() - interval '40 days' where sprint_review_id = ${id}::uuid`);
    await db.execute(sql`update sprint_review_actions set created_at = now() - interval '40 days' where sprint_review_id = ${id}::uuid`);

    assert.equal(await countOldMeetings(orgId, 30, false), 1);
    assert.equal((await owner('PUT', '/api/retention', { enabled: true, days: 30, keepSkeleton: false })).statusCode, 204);
    await runRetention();

    // Open action item kept the review alive, while agenda items and feedback were trimmed
    const afterRetention = await stateFor(owner, id);
    assert.equal(afterRetention.items.length, 0);
    assert.equal(afterRetention.feedback.length, 0);
    assert.equal(afterRetention.actionItems.length, 1);

    // Close the action item, age its done_at, and retention deletes the review completely
    const actionId = afterRetention.actionItems[0]!.id;
    assert.equal((await act(owner, id, `actions/${actionId}`, { done: true })).statusCode, 204);
    await db.execute(sql`update sprint_review_actions set done_at = now() - interval '40 days' where id = ${actionId}::uuid`);
    await runRetention();
    assert.equal((await owner('GET', `${base}/${id}`)).statusCode, 404);
  });

  test('WebSocket closes with SESSION_DELETED_CLOSE_CODE when Sprint review is deleted', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = await start(owner, { name: 'To delete' });
    const socket = await owner.connect<SprintReviewState>(`/ws/sprint-reviews/${id}`);
    await socket.waitFor((state) => state.id === id);
    assert.equal((await owner('DELETE', `${base}/${id}`)).statusCode, 204);
    assert.equal(await socket.closed, SESSION_DELETED_CLOSE_CODE);
  });
});
