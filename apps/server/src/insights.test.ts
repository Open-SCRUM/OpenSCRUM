import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { HealthCheckState, TeamInsights } from '@openscrum/shared';
import { eq } from 'drizzle-orm';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';
import {
  confidenceVoteActions,
  healthCheckActions,
  healthChecks,
  planningStories,
  retrospectiveActions,
  sprintReviewActions,
  standupActions,
} from './db/schema.ts';
import { planningStoriesCodec } from './org-codecs.ts';

const { getOrgCrypto, isEncryptedValue } = await import('./org-crypto.ts');

const DAY_MS = 86_400_000;

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

const orgIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().session.activeOrganizationId as string;

async function join(owner: Visitor, email: string, name: string, role: 'member' | 'admin' = 'member') {
  const invitation = (
    await owner('POST', '/api/auth/organization/invite-member', { email, role })
  ).json();
  const person = visitor(selfHosted);
  await signUp(person, email, { name, invitationId: invitation.id });
  await person('POST', '/api/auth/organization/accept-invitation', { invitationId: invitation.id });
  return person;
}

async function createTeam(owner: Visitor, name: string) {
  const res = await owner('POST', '/api/teams', { name });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().id as string;
}

const addToTeam = (owner: Visitor, teamId: string, userId: string) =>
  owner('PUT', `/api/teams/${teamId}/members/${userId}`, { role: 'member' });

/** Recursively collects every object key name in a JSON structure. */
function collectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      out.add(key);
      collectKeys(nested, out);
    }
  }
  return out;
}

describe('privacy-preserving team insights (OPE-113)', () => {
  test('estimation alignment tracks first-reveal agreement vs splits, excludes unrevealed & open async votes, and decrypts encrypted labels', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const bob = await join(owner, 'bob@example.com', 'Bob Voter');
    const teamId = await createTeam(owner, 'Platform');
    const orgId = await orgIdOf(owner);

    // Live planning session with 5 stories:
    // 1) Agreed on first reveal (5, 5), labels ['auth', 'payments'], issueType 'Story'
    // 2) Split on first reveal (2, 8), labels ['payments', 'billing'], issueType 'Bug'
    // 3) Re-voted then agreed (revotes = 1), labels ['payments'], issueType 'Bug'
    // 4) Revealed with only 1 vote -> excluded from alignment count
    // 5) Unrevealed (2 votes cast, not revealed) -> strictly excluded
    const session = (
      await owner('POST', '/api/planning/sessions', { name: 'Sprint 10 Planning', teamId })
    ).json() as { id: string };

    const addStory = async (sessionId: string, title: string) => {
      const res = await owner('POST', `/api/planning/sessions/${sessionId}/stories`, { title });
      assert.equal(res.statusCode, 204, res.body);
      const state = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as {
        stories: { id: string; title: string }[];
      };
      const found = state.stories.find((story) => story.title === title);
      assert.ok(found, `story "${title}" created`);
      return found.id;
    };

    const s1 = await addStory(session.id, 'Agreed story');
    const s2 = await addStory(session.id, 'Split story');
    const s3 = await addStory(session.id, 'Revoted story');
    const s4 = await addStory(session.id, 'Single voter story');
    const s5 = await addStory(session.id, 'Unrevealed secret story');

    // Store encrypted labels + issue types directly through the org codec to verify decryption at rest.
    const orgCrypto = await getOrgCrypto(orgId);
    const setMeta = async (storyId: string, labels: string[], issueType: string) => {
      await db
        .update(planningStories)
        .set({
          ...planningStoriesCodec.encrypt(orgCrypto, { labels }),
          issueType,
        })
        .where(eq(planningStories.id, storyId));
    };
    await setMeta(s1, ['auth', 'payments'], 'Story');
    await setMeta(s2, ['payments', 'billing'], 'Bug');
    await setMeta(s3, ['payments'], 'Bug');
    await setMeta(s4, ['solo'], 'Task');
    await setMeta(s5, ['secret-unrevealed-label'], 'Epic');

    // Verify labels really are stored encrypted at rest in PostgreSQL.
    const [storedS2] = await db
      .select({ labels: planningStories.labels })
      .from(planningStories)
      .where(eq(planningStories.id, s2));
    assert.ok(storedS2 && storedS2.labels.length === 2);
    assert.ok(storedS2.labels.every((val) => isEncryptedValue(val)), 'labels are encrypted in DB');

    const vote = async (who: Visitor, sessionId: string, value: string) => {
      const r = await who('POST', `/api/planning/sessions/${sessionId}/vote`, { value });
      assert.equal(r.statusCode, 204, r.body);
    };

    // Story 1: Alice & Bob both vote 5 -> reveal (agreed on first reveal)
    await owner('POST', `/api/planning/sessions/${session.id}/current-story`, { storyId: s1 });
    await vote(alice, session.id, '5');
    await vote(bob, session.id, '5');
    await owner('POST', `/api/planning/sessions/${session.id}/reveal`);

    // Story 2: Alice votes 2, Bob votes 8 -> reveal (split)
    await owner('POST', `/api/planning/sessions/${session.id}/current-story`, { storyId: s2 });
    await vote(alice, session.id, '2');
    await vote(bob, session.id, '8');
    await owner('POST', `/api/planning/sessions/${session.id}/reveal`);

    // Story 3: Alice & Bob disagree, reveal, click vote again, then agree -> still counts as split & revoted
    await owner('POST', `/api/planning/sessions/${session.id}/current-story`, { storyId: s3 });
    await vote(alice, session.id, '3');
    await vote(bob, session.id, '13');
    await owner('POST', `/api/planning/sessions/${session.id}/reveal`);
    await owner('POST', `/api/planning/sessions/${session.id}/reset`);
    await vote(alice, session.id, '8');
    await vote(bob, session.id, '8');
    await owner('POST', `/api/planning/sessions/${session.id}/reveal`);

    // Story 4: Single vote only -> reveal (excluded from 2+ voter alignment)
    await owner('POST', `/api/planning/sessions/${session.id}/current-story`, { storyId: s4 });
    await vote(alice, session.id, '3');
    await owner('POST', `/api/planning/sessions/${session.id}/reveal`);

    // Story 5: Votes cast but NOT revealed -> excluded
    await owner('POST', `/api/planning/sessions/${session.id}/current-story`, { storyId: s5 });
    await vote(alice, session.id, '1');
    await vote(bob, session.id, '21');

    // Open async planning session: votes cast before reveal must NEVER appear in insights.
    const asyncSession = (
      await owner('POST', '/api/planning/sessions', {
        name: 'Async Planning',
        teamId,
        async: { endsAt: new Date(Date.now() + 24 * 3_600_000).toISOString() },
      })
    ).json() as { id: string };
    const asyncStoryId = await addStory(asyncSession.id, 'Secret async story');
    await setMeta(asyncStoryId, ['async-secret-label'], 'AsyncType');
    assert.equal(
      (
        await alice('POST', `/api/planning/sessions/${asyncSession.id}/async/vote`, {
          storyId: asyncStoryId,
          value: '2',
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (
        await bob('POST', `/api/planning/sessions/${asyncSession.id}/async/vote`, {
          storyId: asyncStoryId,
          value: '13',
        })
      ).statusCode,
      204,
    );

    const res = await owner('GET', `/api/insights?team=${teamId}&window=90`);
    assert.equal(res.statusCode, 200, res.body);
    const data = res.json() as TeamInsights;

    assert.equal(data.teamId, teamId);
    assert.equal(data.teamName, 'Platform');
    assert.equal(data.windowDays, 90);

    // Only s1, s2, s3 count: 1 agreed on first reveal, 2 split (s2 + s3), 1 revoted (s3).
    assert.equal(data.estimation.storiesCount, 3);
    assert.equal(data.estimation.agreedFirstRevealCount, 1);
    assert.equal(data.estimation.splitCount, 2);
    assert.equal(data.estimation.firstRevealAgreementRate, 33.3);
    assert.equal(data.estimation.revotedCount, 1);

    // Weekly sums match totals.
    const weeklyStories = data.estimation.weekly.reduce((sum, b) => sum + b.stories, 0);
    const weeklyAgreed = data.estimation.weekly.reduce((sum, b) => sum + b.agreedFirstReveal, 0);
    const weeklySplit = data.estimation.weekly.reduce((sum, b) => sum + b.split, 0);
    assert.equal(weeklyStories, 3);
    assert.equal(weeklyAgreed, 1);
    assert.equal(weeklySplit, 2);

    // Encrypted labels decrypted & ranked by highest split rate:
    // billing: 1/1 (100%), payments: 2/3 (66.7%, avgRevotes 0.3), auth: 0/1 (0%)
    // secret-unrevealed-label, async-secret-label, solo must NOT appear.
    assert.deepEqual(
      data.estimation.disagreementByLabel.map((item) => ({
        name: item.name,
        stories: item.stories,
        split: item.split,
        splitRate: item.splitRate,
      })),
      [
        { name: 'billing', stories: 1, split: 1, splitRate: 100 },
        { name: 'payments', stories: 3, split: 2, splitRate: 66.7 },
        { name: 'auth', stories: 1, split: 0, splitRate: 0 },
      ],
    );
    assert.deepEqual(
      data.estimation.disagreementByType.map((item) => ({
        name: item.name,
        stories: item.stories,
        split: item.split,
        splitRate: item.splitRate,
      })),
      [
        { name: 'Bug', stories: 2, split: 2, splitRate: 100 },
        { name: 'Story', stories: 1, split: 0, splitRate: 0 },
      ],
    );
  });

  test('action-item follow-through aggregates across all 5 ceremony kinds with median time to close', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const teamId = await createTeam(owner, 'Delivery');

    // 1) Retrospective action -> completed in 2 days
    const retro = (await owner('POST', '/api/retrospectives', { name: 'Retro 1', teamId })).json() as {
      id: string;
    };
    await owner('POST', `/api/retrospectives/${retro.id}/next`, { from: 'write' });
    await owner('POST', `/api/retrospectives/${retro.id}/next`, { from: 'group' });
    await owner('POST', `/api/retrospectives/${retro.id}/next`, { from: 'vote' });
    await owner('POST', `/api/retrospectives/${retro.id}/actions`, { title: 'Retro done item' });
    const [retroAction] = await db
      .select({ id: retrospectiveActions.id })
      .from(retrospectiveActions)
      .where(eq(retrospectiveActions.retrospectiveId, retro.id));
    const now = Date.now();
    await db
      .update(retrospectiveActions)
      .set({
        createdAt: new Date(now - 5 * DAY_MS),
        doneAt: new Date(now - 3 * DAY_MS), // 2 days
      })
      .where(eq(retrospectiveActions.id, retroAction!.id));

    // 2) Health-check action -> completed in 6 days
    const hc = (await owner('POST', '/api/health-checks', { name: 'HC 1', teamId })).json() as {
      id: string;
    };
    await owner('POST', `/api/health-checks/${hc.id}/start`);
    const hcState = (await owner('GET', `/api/health-checks/${hc.id}`)).json() as HealthCheckState;
    await owner('POST', `/api/health-checks/${hc.id}/reveal`);
    const hcActRes = await owner(
      'POST',
      `/api/health-checks/${hc.id}/areas/${hcState.areas[0]!.id}/actions`,
      { title: 'HC done item' },
    );
    assert.equal(hcActRes.statusCode, 204, hcActRes.body);
    const [hcAction] = await db
      .select({ id: healthCheckActions.id })
      .from(healthCheckActions)
      .where(eq(healthCheckActions.healthCheckId, hc.id));
    await db
      .update(healthCheckActions)
      .set({
        createdAt: new Date(now - 10 * DAY_MS),
        doneAt: new Date(now - 4 * DAY_MS), // 6 days
      })
      .where(eq(healthCheckActions.id, hcAction!.id));

    // 3) Stand-up action -> dropped (created from a stand-up blocker)
    const standup = (await owner('POST', '/api/standups', { name: 'Daily', teamId })).json() as {
      id: string;
    };
    const standupDay = (await owner('GET', `/api/standups/${standup.id}`)).json() as {
      day: string;
    };
    const blockerRes = await owner('POST', `/api/standups/${standup.id}/blockers`, {
      day: standupDay.day,
      text: 'Standup dropped item',
    });
    assert.equal(blockerRes.statusCode, 204, blockerRes.body);
    const standupWithBlocker = (await owner('GET', `/api/standups/${standup.id}`)).json() as {
      blockers: { id: string }[];
    };
    const promoteRes = await owner(
      'POST',
      `/api/standups/${standup.id}/blockers/${standupWithBlocker.blockers[0]!.id}/action`,
      {},
    );
    assert.equal(promoteRes.statusCode, 204, promoteRes.body);
    const [standupAction] = await db
      .select({ id: standupActions.id })
      .from(standupActions)
      .where(eq(standupActions.standupId, standup.id));
    await owner('POST', `/api/action-items/standup/${standupAction!.id}`, { status: 'dropped' });

    // 4) Sprint review action -> completed in 10 days (median of [2, 6, 10] = 6.0 days)
    const review = (await owner('POST', '/api/sprint-reviews', { name: 'Review 1', teamId })).json() as {
      id: string;
    };
    await owner('POST', `/api/sprint-reviews/${review.id}/actions`, { title: 'Review done item' });
    const [reviewAction] = await db
      .select({ id: sprintReviewActions.id })
      .from(sprintReviewActions)
      .where(eq(sprintReviewActions.sprintReviewId, review.id));
    await db
      .update(sprintReviewActions)
      .set({
        createdAt: new Date(now - 12 * DAY_MS),
        doneAt: new Date(now - 2 * DAY_MS), // 10 days
      })
      .where(eq(sprintReviewActions.id, reviewAction!.id));

    // 5) Confidence vote action -> remains open
    const cv = (await owner('POST', '/api/confidence-votes', { name: 'CV 1', teamId })).json() as {
      id: string;
    };
    await owner('POST', `/api/confidence-votes/${cv.id}/actions`, { title: 'CV open item' });
    const [cvAction] = await db
      .select({ id: confidenceVoteActions.id })
      .from(confidenceVoteActions)
      .where(eq(confidenceVoteActions.confidenceVoteId, cv.id));
    assert.ok(cvAction);

    const insights = (await owner('GET', `/api/insights?team=${teamId}&window=30`)).json() as TeamInsights;

    assert.equal(insights.actionItems.openedCount, 5);
    assert.equal(insights.actionItems.completedCount, 3);
    assert.equal(insights.actionItems.droppedCount, 1);
    assert.equal(insights.actionItems.currentlyOpenCount, 1);
    assert.equal(insights.actionItems.completionRate, 75); // 3 / (3 + 1)
    assert.equal(insights.actionItems.medianDaysToClose, 6);

    const bySource = new Map(insights.actionItems.bySource.map((s) => [s.source, s]));
    assert.equal(bySource.get('retrospective')?.completed, 1);
    assert.equal(bySource.get('health-check')?.completed, 1);
    assert.equal(bySource.get('standup')?.dropped, 1);
    assert.equal(bySource.get('sprint-review')?.completed, 1);
    assert.equal(bySource.get('confidence-vote')?.opened, 1);
  });

  test('capacity & velocity trend aggregates planned capacity, velocity, estimates, goal outcome and revealed confidence only', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const teamId = await createTeam(owner, 'Checkout');
    const ownerId = await userIdOf(owner);
    const aliceId = await userIdOf(alice);
    await addToTeam(owner, teamId, ownerId);
    await addToTeam(owner, teamId, aliceId);

    // Sprint 1: Sprint hub + linked capacity plan (10 working days, 2 people = 20 full days,
    // Alice away 2 days -> 18/20 = 90% availability, velocity 30 -> planned capacity 27.0)
    // + linked planning session with agreed estimate 21 + revealed confidence vote (4 & 5 -> avg 4.5)
    // + linked sprint review with goalOutcome 'met'.
    const today = new Date();
    const iso = (offsetDays: number) =>
      new Date(today.getTime() + offsetDays * DAY_MS).toISOString().slice(0, 10);

    const start1 = iso(-28);
    const end1 = iso(-15);
    const sprint1 = (
      await owner('POST', '/api/sprints', {
        name: 'Sprint 1',
        teamId,
        status: 'completed',
        startDate: start1,
        endDate: end1,
      })
    ).json() as { id: string };

    const capStart = (
      await owner('POST', `/api/sprints/${sprint1.id}/ceremonies/start`, {
        kind: 'capacity',
      })
    ).json() as { id: string };
    await owner('PUT', `/api/capacity/plans/${capStart.id}/settings`, {
      startDate: start1,
      endDate: end1,
      velocityOverrides: [],
      manualVelocity: 30,
    });
    await owner('PUT', `/api/capacity/plans/${capStart.id}/people/${aliceId}`, {
      daysAway: 2,
      percent: 100,
    });

    // Linked planning session with agreed estimate 21
    const planStart = (
      await owner('POST', `/api/sprints/${sprint1.id}/ceremonies/start`, {
        kind: 'planning',
        name: 'Sprint 1 Planning',
      })
    ).json() as { id: string };
    await owner('POST', `/api/planning/sessions/${planStart.id}/stories`, { title: 'Checkout flow' });
    const planState = (await owner('GET', `/api/planning/sessions/${planStart.id}`)).json() as {
      stories: { id: string }[];
    };
    await owner('POST', `/api/planning/sessions/${planStart.id}/current-story`, {
      storyId: planState.stories[0]!.id,
    });
    await owner('POST', `/api/planning/sessions/${planStart.id}/estimate`, { value: '21' });

    // Linked sprint review with goalOutcome 'met'
    const revStart = (
      await owner('POST', `/api/sprints/${sprint1.id}/ceremonies/start`, {
        kind: 'sprint-review',
        name: 'Sprint 1 Review',
      })
    ).json() as { id: string };
    await owner('POST', `/api/sprint-reviews/${revStart.id}/goal`, {
      sprintGoal: 'Ship checkout',
      goalOutcome: 'met',
      goalNotes: 'All done',
    });

    // Revealed confidence vote attached to capacity plan: owner votes 5, alice votes 4 -> avg 4.5
    const cv1 = (
      await owner('POST', `/api/capacity/plans/${capStart.id}/confidence-vote`, {})
    ).json() as { id: string };
    await owner('POST', `/api/confidence-votes/${cv1.id}/vote`, { value: 5 });
    await alice('POST', `/api/confidence-votes/${cv1.id}/vote`, { value: 4 });
    await owner('POST', `/api/confidence-votes/${cv1.id}/reveal`);

    // Unrevealed standalone confidence vote (score 1) must NEVER affect averages!
    const cvHidden = (
      await owner('POST', '/api/confidence-votes', { name: 'Secret Draft CV', teamId })
    ).json() as { id: string };
    await owner('POST', `/api/confidence-votes/${cvHidden.id}/vote`, { value: 1 });
    await alice('POST', `/api/confidence-votes/${cvHidden.id}/vote`, { value: 1 });

    // Standalone capacity plan 2 (no sprint hub): velocityOverrides [40, 36] -> avg velocity 38
    const start2 = iso(-14);
    const end2 = iso(-1);
    const plan2 = (
      await owner('POST', '/api/capacity/plans', {
        teamId,
        sprint: { kind: 'dates', startDate: start2, endDate: end2 },
      })
    ).json() as { id: string };
    await owner('PUT', `/api/capacity/plans/${plan2.id}/settings`, {
      startDate: start2,
      endDate: end2,
      velocityOverrides: [40, 36],
      manualVelocity: null,
    });

    const insights = (await owner('GET', `/api/insights?team=${teamId}&window=90`)).json() as TeamInsights;

    assert.equal(insights.capacityVelocity.sprintCount, 2);
    assert.equal(insights.capacityVelocity.averageVelocity, 34); // avg(30, 38)
    assert.equal(insights.capacityVelocity.averageConfidence, 4.5);
    assert.equal(insights.capacityVelocity.confidenceCheckCount, 1);

    const first = insights.capacityVelocity.sprints[0]!;
    assert.equal(first.label, 'Sprint 1');
    assert.equal(first.sprintId, sprint1.id);
    assert.equal(first.capacityPlanId, capStart.id);
    assert.equal(first.velocityPoints, 30);
    assert.equal(first.estimatedPoints, 21);
    assert.equal(first.confidenceAverage, 4.5);
    assert.equal(first.confidenceVotesCount, 2);
    assert.equal(first.goalOutcome, 'met');
    assert.ok(first.plannedCapacityPoints !== null && first.plannedCapacityPoints < 30);

    const second = insights.capacityVelocity.sprints[1]!;
    assert.equal(second.capacityPlanId, plan2.id);
    assert.equal(second.velocityPoints, 38);
    assert.equal(second.availablePercent, 100);
    assert.equal(second.plannedCapacityPoints, 38);
  });

  test('health-check summary respects private team meetings and excludes unrevealed checks', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const outsider = await join(owner, 'outsider@example.com', 'Outsider User');
    const teamId = await createTeam(owner, 'Security');
    const aliceId = await userIdOf(alice);
    await addToTeam(owner, teamId, aliceId);

    // Public revealed health check 1 (older)
    const publicHc = (
      await alice('POST', '/api/health-checks', { name: 'Public HC 1', teamId, isPrivate: false })
    ).json() as { id: string };
    await alice('POST', `/api/health-checks/${publicHc.id}/start`);
    const pubState = (await alice('GET', `/api/health-checks/${publicHc.id}`)).json() as HealthCheckState;
    await alice('POST', `/api/health-checks/${publicHc.id}/votes`, {
      areaId: pubState.areas[0]!.id,
      rating: 'red',
    });
    await alice('POST', `/api/health-checks/${publicHc.id}/reveal`);

    // Private revealed health check 2 (newer): area 0 improved red -> green, plus private action item
    const privateHc = (
      await alice('POST', '/api/health-checks', { name: 'Private HC 2', teamId, isPrivate: true })
    ).json() as { id: string };
    await alice('POST', `/api/health-checks/${privateHc.id}/start`);
    const privState = (await alice('GET', `/api/health-checks/${privateHc.id}`)).json() as HealthCheckState;
    await alice('POST', `/api/health-checks/${privateHc.id}/votes`, {
      areaId: privState.areas[0]!.id,
      rating: 'green',
    });
    await alice('POST', `/api/health-checks/${privateHc.id}/reveal`);
    const privActRes = await alice(
      'POST',
      `/api/health-checks/${privateHc.id}/areas/${privState.areas[0]!.id}/actions`,
      { title: 'Private HC action' },
    );
    assert.equal(privActRes.statusCode, 204, privActRes.body);

    // Private retrospective with an action item
    const privateRetro = (
      await alice('POST', '/api/retrospectives', { name: 'Private Retro', teamId, isPrivate: true })
    ).json() as { id: string };
    await alice('POST', `/api/retrospectives/${privateRetro.id}/cards`, {
      column: 'went-well',
      text: 'TOP_SECRET_RETRO_CARD_TEXT',
    });
    await alice('POST', `/api/retrospectives/${privateRetro.id}/next`, { from: 'write' });
    await alice('POST', `/api/retrospectives/${privateRetro.id}/next`, { from: 'group' });
    await alice('POST', `/api/retrospectives/${privateRetro.id}/next`, { from: 'vote' });
    await alice('POST', `/api/retrospectives/${privateRetro.id}/actions`, {
      title: 'Private retro action',
    });

    // Unrevealed health check (still in voting phase) -> excluded for everyone
    const draftHc = (
      await alice('POST', '/api/health-checks', { name: 'Draft HC', teamId })
    ).json() as { id: string };
    await alice('POST', `/api/health-checks/${draftHc.id}/start`);

    // Team member Alice sees both revealed health checks (1 improving area) and both private actions.
    const aliceInsights = (
      await alice('GET', `/api/insights?team=${teamId}&window=90`)
    ).json() as TeamInsights;
    assert.equal(aliceInsights.healthChecks.checkCount, 2);
    assert.deepEqual(
      aliceInsights.healthChecks.history.checks.map((c) => c.name),
      ['Public HC 1', 'Private HC 2'],
    );
    assert.equal(aliceInsights.healthChecks.improvingAreas, 1);
    assert.equal(aliceInsights.healthChecks.decliningAreas, 0);
    assert.equal(aliceInsights.healthChecks.latestCounts?.green, 1);
    assert.equal(aliceInsights.actionItems.openedCount, 2);

    // Outsider AND org owner (not in Security team) see ONLY the public health check and 0 private actions!
    for (const nonMember of [outsider, owner]) {
      const nonMemberInsights = (
        await nonMember('GET', `/api/insights?team=${teamId}&window=90`)
      ).json() as TeamInsights;
      assert.equal(nonMemberInsights.healthChecks.checkCount, 1);
      assert.deepEqual(
        nonMemberInsights.healthChecks.history.checks.map((c) => c.name),
        ['Public HC 1'],
      );
      assert.equal(nonMemberInsights.healthChecks.improvingAreas, null);
      assert.equal(nonMemberInsights.actionItems.openedCount, 0);
    }
  });

  test('selectable time windows, team scoping, validation, org isolation, and strict privacy invariants', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const bob = await join(owner, 'bob-privacy@example.com', 'Bob SecretName');
    const teamA = await createTeam(owner, 'Alpha');
    const teamB = await createTeam(owner, 'Beta');
    const ownerId = await userIdOf(owner);
    const aliceId = await userIdOf(alice);
    const bobId = await userIdOf(bob);

    // Planning session in Team A with 2 stories: one revealed 10 days ago, one revealed 60 days ago
    const sessionA = (
      await owner('POST', '/api/planning/sessions', { name: 'Alpha Plan', teamId: teamA })
    ).json() as { id: string };
    await owner('POST', `/api/planning/sessions/${sessionA.id}/stories`, { title: 'Recent story' });
    await owner('POST', `/api/planning/sessions/${sessionA.id}/stories`, { title: 'Older story' });
    const sessionAState = (await owner('GET', `/api/planning/sessions/${sessionA.id}`)).json() as {
      stories: { id: string; title: string }[];
    };
    const recentStory = sessionAState.stories.find((s) => s.title === 'Recent story')!.id;
    const olderStory = sessionAState.stories.find((s) => s.title === 'Older story')!.id;

    for (const storyId of [recentStory, olderStory]) {
      await owner('POST', `/api/planning/sessions/${sessionA.id}/current-story`, { storyId });
      assert.equal(
        (await alice('POST', `/api/planning/sessions/${sessionA.id}/vote`, { value: '5' })).statusCode,
        204,
      );
      assert.equal(
        (await bob('POST', `/api/planning/sessions/${sessionA.id}/vote`, { value: '5' })).statusCode,
        204,
      );
      await owner('POST', `/api/planning/sessions/${sessionA.id}/reveal`);
    }

    const now = Date.now();
    await db
      .update(planningStories)
      .set({ revealedAt: new Date(now - 10 * DAY_MS) })
      .where(eq(planningStories.id, recentStory));
    await db
      .update(planningStories)
      .set({ revealedAt: new Date(now - 60 * DAY_MS) })
      .where(eq(planningStories.id, olderStory));

    // Health check in Team A backdated 120 days ago
    const oldHc = (
      await owner('POST', '/api/health-checks', { name: 'Old HC', teamId: teamA })
    ).json() as { id: string };
    await owner('POST', `/api/health-checks/${oldHc.id}/start`);
    await owner('POST', `/api/health-checks/${oldHc.id}/reveal`);
    await db
      .update(healthChecks)
      .set({ createdAt: new Date(now - 120 * DAY_MS) })
      .where(eq(healthChecks.id, oldHc.id));

    // 30d window: only recentStory (1), 0 health checks
    const w30 = (await owner('GET', `/api/insights?team=${teamA}&window=30`)).json() as TeamInsights;
    assert.equal(w30.windowDays, 30);
    assert.equal(w30.estimation.storiesCount, 1);
    assert.equal(w30.healthChecks.checkCount, 0);

    // 90d window: recentStory + olderStory (2), 0 health checks
    const w90 = (await owner('GET', `/api/insights?team=${teamA}&window=90`)).json() as TeamInsights;
    assert.equal(w90.windowDays, 90);
    assert.equal(w90.estimation.storiesCount, 2);
    assert.equal(w90.healthChecks.checkCount, 0);

    // 180d window: recentStory + olderStory (2), 1 health check
    const w180 = (await owner('GET', `/api/insights?team=${teamA}&window=180`)).json() as TeamInsights;
    assert.equal(w180.windowDays, 180);
    assert.equal(w180.estimation.storiesCount, 2);
    assert.equal(w180.healthChecks.checkCount, 1);

    // Team B and organisation-wide see 0 stories from Team A
    const teamBInsights = (
      await owner('GET', `/api/insights?team=${teamB}&window=180`)
    ).json() as TeamInsights;
    assert.equal(teamBInsights.estimation.storiesCount, 0);
    assert.equal(teamBInsights.healthChecks.checkCount, 0);

    const orgWideInsights = (await owner('GET', '/api/insights?window=180')).json() as TeamInsights;
    assert.equal(orgWideInsights.teamId, null);
    assert.equal(orgWideInsights.estimation.storiesCount, 0);

    // Validation errors
    assert.equal((await owner('GET', `/api/insights?team=${teamA}&window=45`)).statusCode, 400);
    assert.equal((await owner('GET', '/api/insights?team=not-a-uuid')).statusCode, 400);

    // Strict privacy invariant checks across the entire serialized API payload:
    const rawPayload = JSON.stringify(w180);
    const keys = collectKeys(w180);
    for (const forbiddenKey of [
      'userId',
      'ownerId',
      'authorId',
      'guestId',
      'createdBy',
      'facilitatorId',
      'email',
      'voters',
      'ballots',
      'cards',
      'owner',
      'authorName',
      'participants',
    ]) {
      assert.equal(keys.has(forbiddenKey), false, `Payload must never contain key "${forbiddenKey}"`);
    }
    for (const sensitiveValue of [
      ownerId,
      aliceId,
      bobId,
      'bob-privacy@example.com',
      'Bob SecretName',
      'TOP_SECRET_RETRO_CARD_TEXT',
    ]) {
      assert.equal(
        rawPayload.includes(sensitiveValue),
        false,
        `Payload must never contain personal value "${sensitiveValue}"`,
      );
    }

    // Multi-tenant organisation isolation: Org 2 cannot query Org 1's team
    const org2 = visitor(hosted);
    await signUp(org2, 'org2-owner@example.com', { name: 'Org2 Owner' });
    await createOrganisation(org2, 'Other Org');
    const crossOrgRes = await org2('GET', `/api/insights?team=${teamA}&window=90`);
    assert.equal(crossOrgRes.statusCode, 400);
  });
});
