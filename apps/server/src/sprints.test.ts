import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import type {
  SprintDetail,
  SprintDigest,
  SprintLinkableMeeting,
  SprintListing,
  SprintSummaryRow,
} from '@openscrum/shared';
import {
  createOrganisation,
  hosted,
  listMembers,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';

const base = '/api/sprints';

afterEach(() => mock.restoreAll());

async function createSprint(call: Visitor, body: object) {
  const res = await call('POST', base, body);
  assert.equal(res.statusCode, 200, res.body);
  return res.json().id as string;
}

async function advanceRetroToDiscuss(call: Visitor, retroId: string) {
  for (const from of ['write', 'group', 'vote']) {
    assert.equal((await call('POST', `/api/retrospectives/${retroId}/next`, { from })).statusCode, 204);
  }
}

async function outsider() {
  const call = visitor(hosted);
  await signUp(call, 'outsider@example.com');
  await createOrganisation(call, 'Other Org');
  return call;
}

function pretendJira() {
  mock.method(globalThis, 'fetch', (async (input: URL | string) => {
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
          {
            id: 42,
            name: 'Sprint 42',
            state: 'active',
            startDate: '2026-11-10T00:00:00Z',
            endDate: '2026-11-24T00:00:00Z',
          },
          {
            id: 41,
            name: 'Sprint 41',
            state: 'closed',
            startDate: '2026-10-27T00:00:00Z',
            endDate: '2026-11-10T00:00:00Z',
            completeDate: '2026-11-10T12:00:00Z',
          },
        ],
        startAt: 0,
        maxResults: 50,
        isLast: true,
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch);
}

describe('Sprint hub (OPE-106)', () => {
  test('CRUD lifecycle, archive/restore, delete preserves linked ceremonies, and organisation isolation', async () => {
    const { owner, member } = await organisationWithMember(hosted);
    const other = await outsider();

    const sprintId = await createSprint(owner, {
      name: 'Sprint 42',
      goal: 'Ship self-serve billing',
      status: 'active',
      startDate: '2026-11-02',
      endDate: '2026-11-13',
    });

    // Rejects invalid date range
    assert.equal(
      (
        await owner('POST', base, {
          name: 'Backwards',
          startDate: '2026-11-20',
          endDate: '2026-11-10',
        })
      ).statusCode,
      400,
    );

    const listed = (await member('GET', base)).json() as SprintSummaryRow[];
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.name, 'Sprint 42');
    assert.equal(listed[0]!.goal, 'Ship self-serve billing');
    assert.equal(listed[0]!.status, 'active');

    // Another organisation cannot see or modify this sprint
    assert.equal((await other('GET', base)).json().length, 0);
    assert.equal((await other('GET', `${base}/${sprintId}`)).statusCode, 404);
    assert.equal((await other('PUT', `${base}/${sprintId}`, { name: 'Stolen' })).statusCode, 404);
    assert.equal((await other('DELETE', `${base}/${sprintId}`)).statusCode, 404);

    // Update name, status, goal
    assert.equal(
      (await member('PUT', `${base}/${sprintId}`, { name: 'Sprint 42 – Billing', status: 'completed' })).statusCode,
      204,
    );
    const updated = (await owner('GET', `${base}/${sprintId}`)).json() as SprintDetail;
    assert.equal(updated.name, 'Sprint 42 – Billing');
    assert.equal(updated.status, 'completed');

    // Start a planning session directly from the sprint
    const started = await owner('POST', `${base}/${sprintId}/ceremonies/start`, { kind: 'planning' });
    assert.equal(started.statusCode, 200, started.body);
    const planningId = started.json().id as string;

    // Archive & restore
    assert.equal((await owner('POST', `${base}/${sprintId}/archive`)).statusCode, 204);
    assert.equal((await owner('GET', base)).json().length, 0);
    assert.equal((await owner('GET', `${base}?archived=true`)).json().length, 1);
    assert.equal((await owner('PUT', `${base}/${sprintId}`, { name: 'Blocked' })).statusCode, 409);

    assert.equal((await owner('POST', `${base}/${sprintId}/restore`)).statusCode, 204);
    assert.equal((await owner('GET', base)).json().length, 1);

    // Deleting the sprint leaves the linked planning session intact as a standalone meeting
    assert.equal((await owner('DELETE', `${base}/${sprintId}`)).statusCode, 204);
    assert.equal((await owner('GET', `${base}/${sprintId}`)).statusCode, 404);
    assert.equal((await owner('GET', `/api/planning/sessions/${planningId}`)).statusCode, 200);
  });

  test('starting ceremonies directly from a sprint, linking/unlinking existing meetings, and aggregating actions', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const teamRes = await owner('POST', '/api/teams', { name: 'Checkout' });
    const teamId = teamRes.json().id as string;

    const sprintId = await createSprint(owner, {
      name: 'Sprint 14',
      goal: 'Cut checkout latency in half',
      startDate: '2026-11-02',
      endDate: '2026-11-13',
      teamId,
    });

    // Start every ceremony kind from the sprint
    const capRes = await owner('POST', `${base}/${sprintId}/ceremonies/start`, { kind: 'capacity' });
    assert.equal(capRes.statusCode, 200, capRes.body);
    assert.match(capRes.json().path, /^\/capacity\//);

    const planRes = await owner('POST', `${base}/${sprintId}/ceremonies/start`, { kind: 'planning' });
    assert.equal(planRes.statusCode, 200, planRes.body);
    const planningId = planRes.json().id as string;
    assert.equal((await owner('POST', `/api/planning/sessions/${planningId}/stories`, { title: 'Cache tax rates' })).statusCode, 204);
    assert.equal((await owner('POST', `/api/planning/sessions/${planningId}/estimate`, { value: '5' })).statusCode, 204);

    const revRes = await owner('POST', `${base}/${sprintId}/ceremonies/start`, { kind: 'sprint-review' });
    assert.equal(revRes.statusCode, 200, revRes.body);
    const reviewId = revRes.json().id as string;
    const itemRes = await owner('POST', `/api/sprint-reviews/${reviewId}/items`, { title: 'Faster checkout API' });
    assert.equal(itemRes.statusCode, 201);
    assert.equal((await owner('POST', `/api/sprint-reviews/${reviewId}/items/${itemRes.json().id}/demoed`, { demoed: true })).statusCode, 204);
    assert.equal(
      (
        await owner('POST', `/api/sprint-reviews/${reviewId}/goal`, {
          sprintGoal: 'Cut checkout latency in half',
          goalOutcome: 'met',
          goalNotes: 'P95 dropped from 600ms to 210ms.',
        })
      ).statusCode,
      204,
    );
    assert.equal((await owner('POST', `/api/sprint-reviews/${reviewId}/actions`, { title: 'Monitor P99 next week' })).statusCode, 201);

    // Create a standalone retrospective, add a card + action item, then link it to the sprint
    const retroRes = await owner('POST', '/api/retrospectives', { name: 'Standalone retro', teamId });
    assert.equal(retroRes.statusCode, 200);
    const retroId = retroRes.json().id as string;
    assert.equal((await owner('POST', `/api/retrospectives/${retroId}/cards`, { column: 'went-well', text: 'Zero-downtime deploy worked smoothly' })).statusCode, 204);
    await advanceRetroToDiscuss(owner, retroId);
    assert.equal((await owner('POST', `/api/retrospectives/${retroId}/actions`, { title: 'Document load test script' })).statusCode, 204);

    // Linkable list offers the standalone retro
    const linkable = (await owner('GET', `${base}/${sprintId}/linkable?kind=retrospective`)).json() as SprintLinkableMeeting[];
    assert.ok(linkable.some((m) => m.id === retroId));

    // Link it
    assert.equal((await owner('POST', `${base}/${sprintId}/ceremonies/link`, { kind: 'retrospective', meetingId: retroId })).statusCode, 204);

    // Verify full Sprint hub view
    const detail = (await owner('GET', `${base}/${sprintId}`)).json() as SprintDetail;
    assert.equal(detail.capacityPlans.length, 1);
    assert.equal(detail.capacityPlans[0]!.workingDays, 10);
    assert.equal(detail.planningSessions.length, 1);
    assert.equal(detail.planningSessions[0]!.estimatedCount, 1);
    assert.equal(detail.planningSessions[0]!.totalPoints, 5);
    assert.equal(detail.sprintReviews.length, 1);
    assert.equal(detail.sprintReviews[0]!.demoedCount, 1);
    assert.equal(detail.sprintReviews[0]!.goalOutcome, 'met');
    assert.equal(detail.retrospectives.length, 1);
    assert.equal(detail.retrospectives[0]!.cardCount, 1);
    assert.equal(detail.actionItems.length, 2);

    // Summary list shows aggregated ceremony count, goal outcome, and open actions
    const rows = (await owner('GET', `${base}?team=${teamId}`)).json() as SprintSummaryRow[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.ceremoniesCount, 4);
    assert.equal(rows[0]!.openActionsCount, 2);
    assert.equal(rows[0]!.goalOutcome, 'met');

    // Combined Sprint digest: EN text, DE text, Markdown, and PDF
    const enDigest = (await owner('GET', `${base}/${sprintId}/summary`)).json() as SprintDigest;
    assert.match(enDigest.text, /Sprint 14/);
    assert.match(enDigest.text, /Cut checkout latency in half/);
    assert.match(enDigest.text, /Met/);
    assert.match(enDigest.text, /5 pts/);
    assert.match(enDigest.text, /Zero-downtime deploy worked smoothly/);
    assert.match(enDigest.text, /Monitor P99 next week/);
    assert.match(enDigest.text, /Document load test script/);

    assert.equal((await owner('POST', '/api/auth/update-user', { locale: 'de' })).statusCode, 200);
    const deDigest = (await owner('GET', `${base}/${sprintId}/summary`)).json() as SprintDigest;
    assert.match(deDigest.text, /Sprint-Zusammenfassung/);
    assert.match(deDigest.text, /Erreicht/);
    assert.match(deDigest.text, /Aktionspunkte/);
    assert.equal((await owner('POST', '/api/auth/update-user', { locale: 'en-GB' })).statusCode, 200);

    const mdRes = await owner('GET', `${base}/${sprintId}/summary.md`);
    assert.equal(mdRes.statusCode, 200);
    assert.match(String(mdRes.headers['content-type']), /text\/markdown/);
    assert.match(mdRes.body, /## Planned capacity/);
    assert.match(mdRes.body, /## Estimated stories/);
    assert.match(mdRes.body, /## Retrospective highlights/);
    assert.match(mdRes.body, /- \[ \] Monitor P99 next week/);

    const pdfRes = await owner('GET', `${base}/${sprintId}/summary.pdf`);
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.equal(pdfRes.rawPayload.subarray(0, 5).toString('ascii'), '%PDF-');

    // Unlink retro removes it from sprint without deleting it
    assert.equal((await owner('DELETE', `${base}/${sprintId}/ceremonies/retrospective/${retroId}`)).statusCode, 204);
    const afterUnlink = (await owner('GET', `${base}/${sprintId}`)).json() as SprintDetail;
    assert.equal(afterUnlink.retrospectives.length, 0);
    assert.equal((await owner('GET', `/api/retrospectives/${retroId}`)).statusCode, 200);
  });

  test('tracker sprint discovery and auto-linking existing capacity plans', async () => {
    pretendJira();
    const { owner } = await organisationWithMember(selfHosted);
    assert.equal(
      (
        await owner('PUT', '/api/trackers/jira', {
          siteUrl: 'acme.atlassian.net',
          email: 'owner@acme.test',
          token: 'secret',
        })
      ).statusCode,
      200,
    );

    const teamRes = await owner('POST', '/api/teams', { name: 'Web' });
    const teamId = teamRes.json().id as string;
    assert.equal(
      (
        await owner('PUT', `/api/teams/${teamId}/settings`, {
          cards: null,
          retroTemplate: null,
          retroVotes: null,
          linear: null,
          jira: { projectId: '100', projectName: 'Web', issueTypeId: '10001', issueTypeName: 'Story' },
          github: null,
          azure: null,
        })
      ).statusCode,
      204,
    );

    const trackers = (await owner('GET', `${base}/trackers?team=${teamId}`)).json();
    assert.equal(trackers.length, 1);
    assert.equal(trackers[0].provider, 'jira');

    const listing = (await owner('GET', `${base}/tracker-sprints?team=${teamId}&provider=jira`)).json() as SprintListing;
    assert.equal(listing.kind, 'sprints');
    assert.equal(listing.sprints.length, 2);

    // Create a capacity plan for Jira sprint 42 first, then create the Sprint hub linked to Jira sprint 42
    const planRes = await owner('POST', '/api/capacity/plans', {
      teamId,
      sprint: {
        kind: 'tracker',
        provider: 'jira',
        sprintId: '42',
        boardId: '7',
        name: 'Sprint 42',
        startDate: '2026-11-10',
        endDate: '2026-11-24',
      },
    });
    assert.equal(planRes.statusCode, 200, planRes.body);

    const sprintId = await createSprint(owner, {
      name: 'Sprint 42',
      teamId,
      startDate: '2026-11-10',
      endDate: '2026-11-24',
      tracker: { provider: 'jira', sprintId: '42', boardId: '7', name: 'Sprint 42' },
    });

    // Existing capacity plan was auto-linked
    const detail = (await owner('GET', `${base}/${sprintId}`)).json() as SprintDetail;
    assert.equal(detail.tracker?.provider, 'jira');
    assert.equal(detail.capacityPlans.length, 1);
    assert.equal(detail.capacityPlans[0]!.id, planRes.json().id);
  });

  test('respects team-private meetings and unrevealed async retrospectives in hub and digest', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const teamRes = await owner('POST', '/api/teams', { name: 'Secret Squad' });
    const teamId = teamRes.json().id as string;
    // Add only member (not owner) to the team? Wait: owner created the team; let's check team membership:
    // Put member in the team, keep owner OUT of the team so owner cannot see member's private retro.
    const membersList = await listMembers(owner);
    const memberUser = membersList.find((m) => m.user.email.startsWith('member'))!;
    assert.equal((await owner('PUT', `/api/teams/${teamId}/members/${memberUser.userId}`, { role: 'member' })).statusCode, 204);

    const sprintId = await createSprint(member, { name: 'Sprint Private', teamId });

    // Member creates a private retro with a secret card and action item, and links it
    const privateRetro = await member('POST', '/api/retrospectives', {
      name: 'Private retro',
      teamId,
      isPrivate: true,
    });
    assert.equal(privateRetro.statusCode, 200);
    const privateRetroId = privateRetro.json().id as string;
    assert.equal((await member('POST', `/api/retrospectives/${privateRetroId}/cards`, { column: 'went-well', text: 'Confidential insight' })).statusCode, 204);
    await advanceRetroToDiscuss(member, privateRetroId);
    assert.equal((await member('POST', `/api/retrospectives/${privateRetroId}/actions`, { title: 'Confidential action' })).statusCode, 204);
    assert.equal((await member('POST', `${base}/${sprintId}/ceremonies/link`, { kind: 'retrospective', meetingId: privateRetroId })).statusCode, 204);

    // Member (in the team) sees the private retro and its action item
    const memberView = (await member('GET', `${base}/${sprintId}`)).json() as SprintDetail;
    assert.equal(memberView.retrospectives.length, 1);
    assert.equal(memberView.actionItems.length, 1);

    // Owner (not a member of Secret Squad) sees NEITHER the private retro NOR its highlights/actions
    const ownerView = (await owner('GET', `${base}/${sprintId}`)).json() as SprintDetail;
    assert.equal(ownerView.retrospectives.length, 0);
    assert.equal(ownerView.actionItems.length, 0);
    const ownerDigest = (await owner('GET', `${base}/${sprintId}/summary`)).json() as SprintDigest;
    assert.ok(!ownerDigest.text.includes('Confidential insight'));
    assert.ok(!ownerDigest.text.includes('Confidential action'));
  });
});
