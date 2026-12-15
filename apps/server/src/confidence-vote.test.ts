import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
  ActionItemList,
  CapacitySummary,
  ConfidenceVoteListItem,
  ConfidenceVoteState,
  ConfidenceVoteSummary,
  PlanningState,
  SprintDetail,
  SprintDigest,
} from '@openscrum/shared';
import { eq } from 'drizzle-orm';
import {
  createOrganisation,
  db,
  hosted,
  listMembers,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';
import {
  confidenceVoteActions,
  confidenceVoteRisks,
  confidenceVotes,
} from './db/schema.ts';

const post = async <T = unknown>(call: Visitor, path: string, body?: object): Promise<T> => {
  const res = await call('POST', path, body);
  assert.ok(res.statusCode < 300, `POST ${path} -> ${res.statusCode}: ${res.body}`);
  return (res.statusCode === 204 ? undefined : res.json()) as T;
};

const put = async (call: Visitor, path: string, body?: object) => {
  const res = await call('PUT', path, body);
  assert.ok(res.statusCode < 300, `PUT ${path} -> ${res.statusCode}: ${res.body}`);
};

const get = async <T = unknown>(call: Visitor, path: string): Promise<T> => {
  const res = await call('GET', path);
  assert.equal(res.statusCode, 200, `GET ${path} -> ${res.statusCode}: ${res.body}`);
  return res.json() as T;
};

async function userIds(owner: Visitor) {
  const members = await listMembers(owner);
  const of = (email: string) => members.find((entry) => entry.user.email === email)!.userId;
  return { ownerUserId: of('owner@example.com'), memberUserId: of('member@example.com') };
}

describe('sprint confidence vote (Fist of Five)', () => {
  test('planning session: secret voting before reveal, spread & concerns on reveal, re-vote, risks, and action promotion', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { ownerUserId, memberUserId } = await userIds(owner);
    const { id: teamId } = await post<{ id: string }>(owner, '/api/teams', { name: 'Core' });
    await put(owner, `/api/teams/${teamId}/members/${ownerUserId}`, {});
    await put(owner, `/api/teams/${teamId}/members/${memberUserId}`, {});

    const { id: sessionId } = await post<{ id: string }>(owner, '/api/planning/sessions', {
      name: 'Sprint 14 planning',
      teamId,
    });
    const sessionBase = `/api/planning/sessions/${sessionId}`;
    await post(owner, `${sessionBase}/stories`, { title: 'Checkout flow' });
    await post(owner, `${sessionBase}/vote`, { value: '5' });
    await post(member, `${sessionBase}/vote`, { value: '5' });
    await post(owner, `${sessionBase}/reveal`);
    await post(owner, `${sessionBase}/estimate`, { value: '5' });

    // Start confidence vote attached to the planning session.
    const { id: voteId } = await post<{ id: string }>(owner, `${sessionBase}/confidence-vote`, {});
    // Calling start again returns the same id cleanly (idempotent).
    const second = await post<{ id: string }>(member, `${sessionBase}/confidence-vote`, {});
    assert.equal(second.id, voteId);

    const voteBase = `/api/confidence-votes/${voteId}`;

    // Cast secret votes: owner votes 5, member votes 2 (a concern!).
    await post(owner, `${voteBase}/vote`, { value: 5 });
    await post(member, `${voteBase}/vote`, { value: 2 });

    // SECRECY CHECK: neither voter sees the other's vote or stats before reveal.
    const ownerBefore = await get<ConfidenceVoteState>(owner, voteBase);
    assert.equal(ownerBefore.revealed, false);
    assert.equal(ownerBefore.stats, null);
    assert.equal(ownerBefore.votes.length, 2);
    assert.equal(ownerBefore.votes.find((v) => v.userId === ownerUserId)?.value, 5);
    assert.equal(ownerBefore.votes.find((v) => v.userId === memberUserId)?.value, null);

    const memberBefore = await get<ConfidenceVoteState>(member, voteBase);
    assert.equal(memberBefore.revealed, false);
    assert.equal(memberBefore.stats, null);
    assert.equal(memberBefore.votes.find((v) => v.userId === memberUserId)?.value, 2);
    assert.equal(memberBefore.votes.find((v) => v.userId === ownerUserId)?.value, null);

    // Planning state preview also never leaks unrevealed average or concern count.
    const planningBefore = await get<PlanningState>(owner, sessionBase);
    assert.deepEqual(planningBefore.confidenceVote, {
      id: voteId,
      round: 1,
      revealed: false,
      voteCount: 2,
      average: null,
      concernCount: 0,
    });

    // Planning summary never leaks unrevealed confidence scores.
    const summaryBefore = await get<{ text: string; confidenceVote?: { revealed: boolean; stats: unknown } }>(
      owner,
      `${sessionBase}/summary`,
    );
    assert.equal(summaryBefore.confidenceVote?.revealed, false);
    assert.equal(summaryBefore.confidenceVote?.stats, null);
    assert.ok(!summaryBefore.text.includes('3.5'), summaryBefore.text);

    // Reveal votes.
    await post(owner, `${voteBase}/reveal`);

    const revealed = await get<ConfidenceVoteState>(owner, voteBase);
    assert.equal(revealed.revealed, true);
    assert.equal(revealed.round, 1);
    assert.deepEqual(revealed.stats, {
      count: 2,
      average: 3.5,
      lowest: 2,
      highest: 5,
      spread: { 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 },
      concernCount: 1,
    });
    assert.equal(revealed.votes.find((v) => v.userId === memberUserId)?.value, 2);
    assert.equal(revealed.votes.find((v) => v.userId === ownerUserId)?.value, 5);

    // Voting after reveal is refused until re-vote.
    const lateVote = await member('POST', `${voteBase}/vote`, { value: 4 });
    assert.equal(lateVote.statusCode, 409);

    // Record a brief risk note and promote it directly to a team action item.
    const { id: riskId } = await post<{ id: string }>(member, `${voteBase}/risks`, {
      text: 'Payment sandbox credentials still pending',
    });
    const { actionId } = await post<{ actionId: string }>(owner, `${voteBase}/risks/${riskId}/promote`, {
      ownerId: ownerUserId,
      dueOn: '2026-12-20',
    });
    assert.ok(actionId);

    // Double promotion is rejected with 409.
    const doublePromote = await owner('POST', `${voteBase}/risks/${riskId}/promote`, {});
    assert.equal(doublePromote.statusCode, 409);

    // Promoted action item appears on the team's action list and can be updated.
    const teamActions = await get<ActionItemList>(owner, `/api/action-items?team=${teamId}`);
    const promotedItem = teamActions.items.find((item) => item.id === actionId);
    assert.ok(promotedItem, 'promoted action item is on team action list');
    assert.equal(promotedItem.kind, 'confidence-vote');
    assert.equal(promotedItem.title, 'Payment sandbox credentials still pending');
    assert.equal(promotedItem.owner?.userId, ownerUserId);
    assert.equal(promotedItem.dueOn, '2026-12-20');

    // Update status via shared action-items endpoint.
    await post(owner, `/api/action-items/confidence-vote/${actionId}`, { status: 'done' });
    const doneActions = await get<ActionItemList>(owner, `/api/action-items?team=${teamId}&status=done`);
    assert.ok(doneActions.items.some((item) => item.id === actionId && item.status === 'done'));

    // Re-vote after discussing risks: clears ballots, increments round, preserves risks & action items.
    await post(owner, `${voteBase}/revote`);
    const round2 = await get<ConfidenceVoteState>(owner, voteBase);
    assert.equal(round2.round, 2);
    assert.equal(round2.revealed, false);
    assert.equal(round2.stats, null);
    assert.equal(round2.votes.length, 0);
    assert.equal(round2.risks.length, 1);
    assert.equal(round2.actionItems.length, 1);

    // Round 2 votes & reveal.
    await post(owner, `${voteBase}/vote`, { value: 5 });
    await post(member, `${voteBase}/vote`, { value: 4 });
    await post(owner, `${voteBase}/reveal`);

    // Planning summary (JSON, Markdown, PDF) includes round 2 confidence vote, risk note, and action item.
    const planningSummary = await get<{ text: string; confidenceVote?: { round: number; stats: { average: number } } }>(
      owner,
      `${sessionBase}/summary`,
    );
    assert.equal(planningSummary.confidenceVote?.round, 2);
    assert.equal(planningSummary.confidenceVote?.stats.average, 4.5);
    assert.ok(planningSummary.text.includes('Confidence vote'), planningSummary.text);
    assert.ok(planningSummary.text.includes('Average 4.5/5 (2 votes · round 2)'), planningSummary.text);
    assert.ok(planningSummary.text.includes('Payment sandbox credentials still pending'), planningSummary.text);

    const mdRes = await owner('GET', `${sessionBase}/summary.md`);
    assert.equal(mdRes.statusCode, 200);
    assert.ok(mdRes.body.includes('## Confidence vote'), mdRes.body);
    assert.ok(mdRes.body.includes('4.5/5'), mdRes.body);

    const pdfRes = await owner('GET', `${sessionBase}/summary.pdf`);
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.ok(pdfRes.rawPayload.toString('latin1').startsWith('%PDF-'));

    // Encryption at rest: raw DB rows do not contain plaintext risk or action text.
    const [rawVote] = await db.select().from(confidenceVotes).where(eq(confidenceVotes.id, voteId));
    assert.ok(rawVote && !rawVote.name.includes('Sprint 14 planning'), 'confidence_votes.name is encrypted');
    const [rawRisk] = await db.select().from(confidenceVoteRisks).where(eq(confidenceVoteRisks.id, riskId));
    assert.ok(rawRisk && !rawRisk.text.includes('Payment sandbox'), 'confidence_vote_risks.text is encrypted');
    const [rawAction] = await db.select().from(confidenceVoteActions).where(eq(confidenceVoteActions.id, actionId));
    assert.ok(rawAction && !rawAction.title.includes('Payment sandbox'), 'confidence_vote_actions.title is encrypted');
  });

  test('respects planning session host mode, observers, and guest links', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { memberUserId } = await userIds(owner);
    const { id: sessionId } = await post<{ id: string }>(owner, '/api/planning/sessions', {
      name: 'Hosted Sprint 15',
    });
    const sessionBase = `/api/planning/sessions/${sessionId}`;

    // Turn on host mode and guest link on the planning session.
    await post(owner, `${sessionBase}/facilitated`, { facilitated: true });
    await post(owner, `${sessionBase}/guest-link`, {});
    const sessionState = await get<PlanningState>(owner, sessionBase);
    assert.ok(sessionState.guestLink);

    // Non-host cannot start the confidence vote in a hosted session.
    const memberStart = await member('POST', `${sessionBase}/confidence-vote`, {});
    assert.equal(memberStart.statusCode, 403);

    // Host starts it.
    const { id: voteId } = await post<{ id: string }>(owner, `${sessionBase}/confidence-vote`, {});
    const voteBase = `/api/confidence-votes/${voteId}`;

    // Guest joins via the planning session guest link.
    const guest = visitor(selfHosted);
    const joinRes = await guest('POST', `/api/guest/links/${sessionState.guestLink}/join`, { name: 'Dana Guest' });
    assert.equal(joinRes.statusCode, 200);

    // Guest can view the planning session's confidence vote and cast a secret vote.
    await post(owner, `${voteBase}/vote`, { value: 4 });
    await post(member, `${voteBase}/vote`, { value: 3 });
    await post(guest, `${voteBase}/vote`, { value: 2 });

    // Guest sees their own vote, never others' votes before reveal.
    const guestStateBefore = await get<ConfidenceVoteState>(guest, voteBase);
    assert.equal(guestStateBefore.viewerIsGuest, true);
    assert.equal(guestStateBefore.stats, null);
    assert.equal(guestStateBefore.votes.find((v) => v.guest)?.value, 2);
    assert.equal(
      guestStateBefore.votes.filter((v) => !v.guest).every((v) => v.value === null),
      true,
    );

    // Non-host and guest cannot reveal votes.
    assert.equal((await member('POST', `${voteBase}/reveal`)).statusCode, 403);
    assert.equal((await guest('POST', `${voteBase}/reveal`)).statusCode, 401);

    // Member switches to observer on the planning session -> unrevealed confidence ballot is taken back!
    await post(member, `${sessionBase}/role`, { role: 'observer' });
    const afterObserver = await get<ConfidenceVoteState>(owner, voteBase);
    assert.ok(afterObserver.observers.includes(memberUserId));
    assert.equal(afterObserver.votes.some((v) => v.userId === memberUserId), false);

    // Observer cannot cast a confidence vote.
    const obsVote = await member('POST', `${voteBase}/vote`, { value: 5 });
    assert.equal(obsVote.statusCode, 403);

    // Guest can add a risk note, but cannot promote it to a team action item.
    const { id: guestRiskId } = await post<{ id: string }>(guest, `${voteBase}/risks`, {
      text: 'External vendor latency risk',
    });
    const guestPromote = await guest('POST', `${voteBase}/risks/${guestRiskId}/promote`, {});
    assert.equal(guestPromote.statusCode, 401);

    // Host reveals -> sees owner (4) and guest (2) only (observer excluded), with 1 concern.
    await post(owner, `${voteBase}/reveal`);
    const revealed = await get<ConfidenceVoteState>(guest, voteBase);
    assert.equal(revealed.revealed, true);
    assert.equal(revealed.stats?.count, 2);
    assert.equal(revealed.stats?.average, 3);
    assert.equal(revealed.stats?.concernCount, 1);

    // Non-host cannot re-vote in hosted mode.
    assert.equal((await member('POST', `${voteBase}/revote`)).statusCode, 403);
  });

  test('capacity plan: confidence vote and exports (text, Markdown, PDF)', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { ownerUserId, memberUserId } = await userIds(owner);
    const { id: teamId } = await post<{ id: string }>(owner, '/api/teams', { name: 'Platform' });
    await put(owner, `/api/teams/${teamId}/members/${ownerUserId}`, {});
    await put(owner, `/api/teams/${teamId}/members/${memberUserId}`, {});

    const plan = await post<{ id: string }>(owner, '/api/capacity/plans', {
      teamId,
      sprint: { kind: 'dates', startDate: '2026-12-07', endDate: '2026-12-18' },
    });
    const planBase = `/api/capacity/plans/${plan.id}`;
    const putSettings = await owner('PUT', `${planBase}/settings`, {
      startDate: '2026-12-07',
      endDate: '2026-12-18',
      velocityOverrides: [],
      manualVelocity: 30,
    });
    assert.equal(putSettings.statusCode, 204);

    // Start confidence vote on capacity plan.
    const { id: voteId } = await post<{ id: string }>(owner, `${planBase}/confidence-vote`, {});
    const voteBase = `/api/confidence-votes/${voteId}`;
    await post(owner, `${voteBase}/vote`, { value: 4 });
    await post(member, `${voteBase}/vote`, { value: 1 });
    await post(owner, `${voteBase}/reveal`);
    await post(member, `${voteBase}/risks`, { text: 'Two people on-call next week' });

    // Capacity plan summary includes capacity figures AND confidence vote with concerns & risks.
    const summary = await get<CapacitySummary>(owner, `${planBase}/summary`);
    assert.equal(summary.capacityPoints, 30);
    assert.equal(summary.confidenceVote?.stats?.average, 2.5);
    assert.equal(summary.confidenceVote?.concerns.length, 1);
    assert.equal(summary.confidenceVote?.concerns[0]?.value, 1);
    assert.ok(summary.text.includes('Planned capacity: 30 points'), summary.text);
    assert.ok(summary.text.includes('Average 2.5/5 (2 votes)'), summary.text);
    assert.ok(summary.text.includes('Concerns (votes 1–2)'), summary.text);
    assert.ok(summary.text.includes('Two people on-call next week'), summary.text);

    // Markdown & PDF exports succeed.
    const mdRes = await owner('GET', `${planBase}/summary.md`);
    assert.equal(mdRes.statusCode, 200);
    assert.ok(mdRes.body.includes('## Confidence vote'), mdRes.body);

    const pdfRes = await owner('GET', `${planBase}/summary.pdf`);
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.ok(pdfRes.rawPayload.toString('latin1').startsWith('%PDF-'));
  });

  test('standalone confidence vote: guest link, observers, host mode, Sprint hub digest, and German exports', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { ownerUserId, memberUserId } = await userIds(owner);
    const { id: teamId } = await post<{ id: string }>(owner, '/api/teams', { name: 'Mobile' });
    await put(owner, `/api/teams/${teamId}/members/${ownerUserId}`, {});
    await put(owner, `/api/teams/${teamId}/members/${memberUserId}`, {});

    // Create a Sprint hub.
    const sprint = await post<{ id: string }>(owner, '/api/sprints', {
      name: 'Sprint 22',
      teamId,
      startDate: '2026-12-07',
      endDate: '2026-12-18',
    });

    // Create standalone confidence vote linked to team & sprint, with host mode.
    const { id: voteId } = await post<{ id: string }>(owner, '/api/confidence-votes', {
      name: 'Sprint 22 check',
      prompt: 'Are we confident in shipping iOS & Android together?',
      teamId,
      sprintId: sprint.id,
      facilitated: true,
    });
    const voteBase = `/api/confidence-votes/${voteId}`;

    // Turn on standalone guest link.
    await post(owner, `${voteBase}/guest-link`, {});
    const stateWithLink = await get<ConfidenceVoteState>(owner, voteBase);
    assert.ok(stateWithLink.guestLink);

    // Guest joins standalone confidence vote.
    const guest = visitor(selfHosted);
    const linkInfo = await get<{ kind: string; sessionName: string }>(
      guest,
      `/api/guest/links/${stateWithLink.guestLink}`,
    );
    assert.equal(linkInfo.kind, 'confidence-vote');
    assert.equal(linkInfo.sessionName, 'Sprint 22 check');
    await post(guest, `/api/guest/links/${stateWithLink.guestLink}/join`, { name: 'Sam Guest' });

    // Guest votes 2, owner votes 4, member switches to observer.
    await post(owner, `${voteBase}/vote`, { value: 4 });
    await post(guest, `${voteBase}/vote`, { value: 2 });
    await post(member, `${voteBase}/role`, { role: 'observer' });
    assert.equal((await member('POST', `${voteBase}/vote`, { value: 5 })).statusCode, 403);

    // List endpoint hides average & concernCount before reveal.
    const listBefore = await get<ConfidenceVoteListItem[]>(owner, '/api/confidence-votes');
    const rowBefore = listBefore.find((r) => r.id === voteId);
    assert.ok(rowBefore);
    assert.equal(rowBefore.revealed, false);
    assert.equal(rowBefore.average, null);
    assert.equal(rowBefore.concernCount, 0);

    // Turning off guest link before reveal removes unrevealed guest ballot.
    const deleteLink = await owner('DELETE', `${voteBase}/guest-link`);
    assert.equal(deleteLink.statusCode, 204);
    const afterOff = await get<ConfidenceVoteState>(owner, voteBase);
    assert.equal(afterOff.votes.length, 1);

    // Reveal with owner's vote (4).
    await post(owner, `${voteBase}/reveal`);

    // Add direct action item from confidence vote.
    await post(owner, `${voteBase}/actions`, { title: 'Confirm App Store review window' });

    // Sprint Hub detail & Sprint Digest (English) include the confidence vote and its action item.
    const sprintDetail = await get<SprintDetail>(owner, `/api/sprints/${sprint.id}`);
    assert.equal(sprintDetail.confidenceVotes.length, 1);
    assert.equal(sprintDetail.confidenceVotes[0]?.average, 4);
    assert.ok(
      sprintDetail.actionItems.some(
        (a) => a.kind === 'confidence-vote' && a.title === 'Confirm App Store review window',
      ),
    );

    const digest = await get<SprintDigest>(owner, `/api/sprints/${sprint.id}/summary`);
    assert.ok(digest.text.includes('Confidence vote'), digest.text);
    assert.ok(digest.text.includes('average 4/5'), digest.text);
    assert.ok(digest.text.includes('Confirm App Store review window'), digest.text);

    // Standalone summary in German.
    await owner('POST', '/api/auth/update-user', { locale: 'de' });
    const deSummary = await get<ConfidenceVoteSummary>(owner, `${voteBase}/summary`);
    assert.ok(deSummary.text.includes('Sprint 22 check – Zuversichts-Abstimmung'), deSummary.text);
    assert.ok(deSummary.text.includes('Durchschnitt 4/5 (1 Stimme)'), deSummary.text);
    assert.ok(deSummary.markdown.includes('## Zuversichts-Abstimmung'), deSummary.markdown);

    // Cross-organisation isolation: stranger in another org cannot view or vote.
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger-cv@example.com');
    await createOrganisation(stranger, 'Other Org');
    assert.equal((await stranger('GET', voteBase)).statusCode, 404);
  });

  test('WebSocket broadcasts secret vote status and live reveal without leaking unrevealed scores', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id: voteId } = await post<{ id: string }>(owner, '/api/confidence-votes', {
      name: 'Live WS check',
    });

    const socket = await member.connect<ConfidenceVoteState>(`/ws/confidence-votes/${voteId}`);
    try {
      const first = await socket.waitFor((s) => s.id === voteId);
      assert.equal(first.revealed, false);

      // Owner votes 1 -> member receives update over WS, seeing owner voted with value === null!
      await post(owner, `/api/confidence-votes/${voteId}/vote`, { value: 1 });
      const afterVote = await socket.waitFor((s) => s.votes.length === 1);
      assert.equal(afterVote.votes[0]?.value, null);
      assert.equal(afterVote.stats, null);

      // Owner reveals -> member receives update with revealed value 1 and concernCount 1!
      await post(owner, `/api/confidence-votes/${voteId}/reveal`);
      const afterReveal = await socket.waitFor((s) => s.revealed);
      assert.equal(afterReveal.votes[0]?.value, 1);
      assert.equal(afterReveal.stats?.concernCount, 1);
    } finally {
      socket.close();
    }
  });
});
