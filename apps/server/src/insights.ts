import {
  ACTION_ITEM_KINDS,
  averageOf,
  averageVelocity,
  calculateCapacity,
  cardNumber,
  HEALTH_RATINGS,
  HEALTH_TRENDS,
  isFirstRevealAgreement,
  isNumeric,
  medianOf,
  parseInsightsWindow,
  roundOneDecimal,
  summarizeConfidenceVotes,
  summarizeHealthHistory,
  utcWeekStart,
  weeklyBucketsForWindow,
  workingDaysBetween,
  type ActionItemKind,
  type ActionItemsBySource,
  type ActionItemsInsights,
  type ActionItemsWeeklyBucket,
  type CapacityVelocityInsights,
  type CapacityVelocityPoint,
  type EstimationAlignmentInsights,
  type EstimationDisagreementItem,
  type EstimationWeeklyBucket,
  type HealthAreaResult,
  type HealthCheckInsights,
  type HealthHistory,
  type HealthRating,
  type HealthTrend,
  type SprintGoalOutcome,
  type TeamInsights,
} from '@openscrum/shared';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { db } from './db/client.ts';
import {
  capacityAdditions,
  capacityAvailability,
  capacityPlans,
  confidenceVoteActions,
  confidenceVoteBallots,
  confidenceVotes,
  healthCheckActions,
  healthCheckAreas,
  healthChecks,
  healthCheckVotes,
  members,
  planningSessions,
  planningStories,
  planningVotes,
  retrospectiveActions,
  retrospectives,
  sprintReviewActions,
  sprintReviews,
  sprints,
  standupActionDetails,
  standupActions,
  standups,
  teamMembers,
  teams,
} from './db/schema.ts';
import { fail } from './http.ts';
import {
  capacityPlansCodec,
  healthCheckAreasCodec,
  healthChecksCodec,
  planningStoriesCodec,
  sprintsCodec,
  teamsCodec,
} from './org-codecs.ts';
import { getOrgCrypto, type OrgCrypto } from './org-crypto.ts';
import { privateMeetingFilter } from './teams.ts';

const DAY_MS = 86_400_000;
const MAX_DISAGREEMENT_ITEMS = 10;
const MAX_CAPACITY_SPRINTS = 16;
const MAX_HEALTH_CHECKS = 12;

const isUuid = (value: string) => z.uuid().safeParse(value).success;

const teamScope = (column: PgColumn, teamId: string | null) =>
  teamId === null ? isNull(column) : eq(column, teamId);

type DisagreementAccumulator = {
  name: string;
  stories: number;
  agreedFirstReveal: number;
  split: number;
  totalRevotes: number;
};

function recordDisagreement(
  map: Map<string, DisagreementAccumulator>,
  rawName: string,
  agreed: boolean,
  revotes: number,
) {
  const trimmed = rawName.trim();
  if (!trimmed) return;
  const key = trimmed.toLowerCase();
  const entry = map.get(key) ?? {
    name: trimmed,
    stories: 0,
    agreedFirstReveal: 0,
    split: 0,
    totalRevotes: 0,
  };
  entry.stories += 1;
  if (agreed) entry.agreedFirstReveal += 1;
  else entry.split += 1;
  entry.totalRevotes += revotes;
  map.set(key, entry);
}

function rankDisagreements(map: Map<string, DisagreementAccumulator>): EstimationDisagreementItem[] {
  return [...map.values()]
    .map(
      (entry): EstimationDisagreementItem => ({
        name: entry.name,
        stories: entry.stories,
        agreedFirstReveal: entry.agreedFirstReveal,
        split: entry.split,
        splitRate: roundOneDecimal((entry.split / entry.stories) * 100),
        avgRevotes: roundOneDecimal(entry.totalRevotes / entry.stories),
      }),
    )
    .sort(
      (a, b) =>
        b.splitRate - a.splitRate ||
        b.split - a.split ||
        b.stories - a.stories ||
        a.name.localeCompare(b.name),
    )
    .slice(0, MAX_DISAGREEMENT_ITEMS);
}

/**
 * Loads strictly team-level estimation alignment from revealed planning stories
 * (never unrevealed or open async voting sessions). Decrypts encrypted story
 * labels through `planningStoriesCodec` before aggregating disagreement.
 */
async function loadEstimationInsights(
  organizationId: string,
  teamId: string | null,
  since: Date,
  now: Date,
  weeks: readonly string[],
  orgCrypto: OrgCrypto,
): Promise<EstimationAlignmentInsights> {
  const weeklyMap = new Map<string, EstimationWeeklyBucket>(
    weeks.map((weekStart) => [weekStart, { weekStart, stories: 0, agreedFirstReveal: 0, split: 0 }]),
  );

  const rawStories = await db
    .select({
      storyId: planningStories.id,
      sessionCards: planningSessions.cards,
      revealedAt: planningStories.revealedAt,
      revotes: planningStories.revotes,
      issueType: planningStories.issueType,
      labels: planningStories.labels,
    })
    .from(planningStories)
    .innerJoin(planningSessions, eq(planningSessions.id, planningStories.sessionId))
    .where(
      and(
        eq(planningSessions.organizationId, organizationId),
        eq(planningStories.organizationId, organizationId),
        teamScope(planningSessions.teamId, teamId),
        isNotNull(planningStories.revealedAt),
        gte(planningStories.revealedAt, since),
        lte(planningStories.revealedAt, now),
        // Never include an async session whose voting is still open.
        or(isNull(planningSessions.asyncEndsAt), isNotNull(planningSessions.asyncRevealedAt)),
      ),
    );

  if (rawStories.length === 0) {
    return {
      storiesCount: 0,
      agreedFirstRevealCount: 0,
      splitCount: 0,
      firstRevealAgreementRate: null,
      revotedCount: 0,
      weekly: [...weeklyMap.values()],
      disagreementByLabel: [],
      disagreementByType: [],
    };
  }

  const storyIds = rawStories.map((row) => row.storyId);
  // Only read vote values, never voter IDs or guest IDs.
  const voteRows = await db
    .select({
      storyId: planningVotes.storyId,
      value: planningVotes.value,
    })
    .from(planningVotes)
    .where(
      and(eq(planningVotes.organizationId, organizationId), inArray(planningVotes.storyId, storyIds)),
    );

  const votesByStory = new Map<string, string[]>();
  for (const row of voteRows) {
    const list = votesByStory.get(row.storyId) ?? [];
    list.push(row.value);
    votesByStory.set(row.storyId, list);
  }

  let storiesCount = 0;
  let agreedFirstRevealCount = 0;
  let splitCount = 0;
  let revotedCount = 0;
  const labelMap = new Map<string, DisagreementAccumulator>();
  const typeMap = new Map<string, DisagreementAccumulator>();

  for (const raw of rawStories) {
    const votes = votesByStory.get(raw.storyId) ?? [];
    if (votes.length < 2 || raw.revealedAt === null) continue;

    const agreed = isFirstRevealAgreement(votes, raw.sessionCards, raw.revotes);
    storiesCount += 1;
    if (agreed) agreedFirstRevealCount += 1;
    else splitCount += 1;
    if (raw.revotes > 0) revotedCount += 1;

    const weekBucket = weeklyMap.get(utcWeekStart(raw.revealedAt));
    if (weekBucket) {
      weekBucket.stories += 1;
      if (agreed) weekBucket.agreedFirstReveal += 1;
      else weekBucket.split += 1;
    }

    const decryptedLabels = planningStoriesCodec.decrypt(orgCrypto, { labels: raw.labels }).labels;
    const seenLabels = new Set<string>();
    for (const label of decryptedLabels) {
      const normalized = label.trim().toLowerCase();
      if (!normalized || seenLabels.has(normalized)) continue;
      seenLabels.add(normalized);
      recordDisagreement(labelMap, label, agreed, raw.revotes);
    }

    if (raw.issueType) {
      recordDisagreement(typeMap, raw.issueType, agreed, raw.revotes);
    }
  }

  return {
    storiesCount,
    agreedFirstRevealCount,
    splitCount,
    firstRevealAgreementRate:
      storiesCount > 0 ? roundOneDecimal((agreedFirstRevealCount / storiesCount) * 100) : null,
    revotedCount,
    weekly: [...weeklyMap.values()],
    disagreementByLabel: rankDisagreements(labelMap),
    disagreementByType: rankDisagreements(typeMap),
  };
}

type ActionTimingRow = {
  source: ActionItemKind;
  createdAt: Date;
  doneAt: Date | null;
  droppedAt: Date | null;
};

/**
 * Loads aggregate action-item lifecycle timings across all five ceremony types,
 * strictly excluding private retrospectives and private health checks the viewer
 * is not a member of. Never selects owner IDs, titles, or user records.
 */
async function loadActionItemsInsights(
  organizationId: string,
  teamId: string | null,
  userId: string,
  since: Date,
  now: Date,
  weeks: readonly string[],
): Promise<ActionItemsInsights> {
  const [retroRows, healthRows, standupRows, reviewRows, confidenceRows] = await Promise.all([
    db
      .select({
        createdAt: retrospectiveActions.createdAt,
        doneAt: retrospectiveActions.doneAt,
        droppedAt: retrospectiveActions.droppedAt,
      })
      .from(retrospectiveActions)
      .innerJoin(retrospectives, eq(retrospectives.id, retrospectiveActions.retrospectiveId))
      .where(
        and(
          eq(retrospectiveActions.organizationId, organizationId),
          teamScope(retrospectives.teamId, teamId),
          privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, organizationId, userId),
        ),
      ),
    db
      .select({
        createdAt: healthCheckActions.createdAt,
        doneAt: healthCheckActions.doneAt,
        droppedAt: healthCheckActions.droppedAt,
      })
      .from(healthCheckActions)
      .innerJoin(healthChecks, eq(healthChecks.id, healthCheckActions.healthCheckId))
      .where(
        and(
          eq(healthCheckActions.organizationId, organizationId),
          teamScope(healthChecks.teamId, teamId),
          privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, organizationId, userId),
        ),
      ),
    db
      .select({
        createdAt: standupActions.createdAt,
        doneAt: standupActions.doneAt,
        droppedAt: standupActionDetails.droppedAt,
      })
      .from(standupActions)
      .innerJoin(standups, eq(standups.id, standupActions.standupId))
      .leftJoin(standupActionDetails, eq(standupActionDetails.actionId, standupActions.id))
      .where(
        and(eq(standupActions.organizationId, organizationId), teamScope(standups.teamId, teamId)),
      ),
    db
      .select({
        createdAt: sprintReviewActions.createdAt,
        doneAt: sprintReviewActions.doneAt,
        droppedAt: sprintReviewActions.droppedAt,
      })
      .from(sprintReviewActions)
      .innerJoin(sprintReviews, eq(sprintReviews.id, sprintReviewActions.sprintReviewId))
      .where(
        and(
          eq(sprintReviewActions.organizationId, organizationId),
          teamScope(sprintReviews.teamId, teamId),
        ),
      ),
    db
      .select({
        createdAt: confidenceVoteActions.createdAt,
        doneAt: confidenceVoteActions.doneAt,
        droppedAt: confidenceVoteActions.droppedAt,
      })
      .from(confidenceVoteActions)
      .innerJoin(confidenceVotes, eq(confidenceVotes.id, confidenceVoteActions.confidenceVoteId))
      .where(
        and(
          eq(confidenceVoteActions.organizationId, organizationId),
          teamScope(confidenceVotes.teamId, teamId),
        ),
      ),
  ]);

  const all: ActionTimingRow[] = [
    ...retroRows.map((row) => ({ ...row, source: 'retrospective' as const })),
    ...healthRows.map((row) => ({ ...row, source: 'health-check' as const })),
    ...standupRows.map((row) => ({ ...row, source: 'standup' as const })),
    ...reviewRows.map((row) => ({ ...row, source: 'sprint-review' as const })),
    ...confidenceRows.map((row) => ({ ...row, source: 'confidence-vote' as const })),
  ];

  const weeklyMap = new Map<string, ActionItemsWeeklyBucket>(
    weeks.map((weekStart) => [weekStart, { weekStart, opened: 0, completed: 0, dropped: 0 }]),
  );
  const bySourceMap = new Map<ActionItemKind, ActionItemsBySource>(
    ACTION_ITEM_KINDS.map((source) => [source, { source, opened: 0, completed: 0, dropped: 0 }]),
  );

  let openedCount = 0;
  let completedCount = 0;
  let droppedCount = 0;
  let currentlyOpenCount = 0;
  const closeDurationsDays: number[] = [];

  for (const item of all) {
    const sourceEntry = bySourceMap.get(item.source)!;
    if (item.doneAt === null && item.droppedAt === null) {
      currentlyOpenCount += 1;
    }

    if (item.createdAt >= since && item.createdAt <= now) {
      openedCount += 1;
      sourceEntry.opened += 1;
      const bucket = weeklyMap.get(utcWeekStart(item.createdAt));
      if (bucket) bucket.opened += 1;
    }

    if (item.droppedAt !== null) {
      const droppedTime = item.droppedAt;
      if (droppedTime >= since && droppedTime <= now) {
        droppedCount += 1;
        sourceEntry.dropped += 1;
        const bucket = weeklyMap.get(utcWeekStart(droppedTime));
        if (bucket) bucket.dropped += 1;
      }
    } else if (item.doneAt !== null) {
      if (item.doneAt >= since && item.doneAt <= now) {
        completedCount += 1;
        sourceEntry.completed += 1;
        const bucket = weeklyMap.get(utcWeekStart(item.doneAt));
        if (bucket) bucket.completed += 1;
        const days = Math.max(0, (item.doneAt.getTime() - item.createdAt.getTime()) / DAY_MS);
        closeDurationsDays.push(days);
      }
    }
  }

  const closedTotal = completedCount + droppedCount;
  return {
    openedCount,
    completedCount,
    droppedCount,
    currentlyOpenCount,
    completionRate: closedTotal > 0 ? roundOneDecimal((completedCount / closedTotal) * 100) : null,
    medianDaysToClose: medianOf(closeDurationsDays),
    weekly: [...weeklyMap.values()],
    bySource: [...bySourceMap.values()],
  };
}

/**
 * Loads planned capacity, recorded velocity, estimated/committed points, and
 * revealed sprint confidence votes across sprints and capacity plans.
 */
async function loadCapacityVelocityInsights(
  organizationId: string,
  teamId: string | null,
  since: Date,
  now: Date,
  orgCrypto: OrgCrypto,
): Promise<CapacityVelocityInsights> {
  const sinceIso = since.toISOString().slice(0, 10);

  const [rawPlans, rawSprints, memberCountRow, revealedConfidenceRows] = await Promise.all([
    db
      .select({
        id: capacityPlans.id,
        hubSprintId: capacityPlans.hubSprintId,
        name: capacityPlans.name,
        startDate: capacityPlans.startDate,
        endDate: capacityPlans.endDate,
        velocityOverrides: capacityPlans.velocityOverrides,
        manualVelocity: capacityPlans.manualVelocity,
        createdAt: capacityPlans.createdAt,
        updatedAt: capacityPlans.updatedAt,
      })
      .from(capacityPlans)
      .where(
        and(eq(capacityPlans.organizationId, organizationId), teamScope(capacityPlans.teamId, teamId)),
      )
      .orderBy(asc(capacityPlans.createdAt), asc(capacityPlans.id)),
    db
      .select({
        id: sprints.id,
        name: sprints.name,
        startDate: sprints.startDate,
        endDate: sprints.endDate,
        createdAt: sprints.createdAt,
      })
      .from(sprints)
      .where(and(eq(sprints.organizationId, organizationId), teamScope(sprints.teamId, teamId)))
      .orderBy(asc(sprints.createdAt), asc(sprints.id)),
    teamId !== null
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(teamMembers)
          .innerJoin(
            members,
            and(
              eq(members.organizationId, teamMembers.organizationId),
              eq(members.userId, teamMembers.userId),
            ),
          )
          .where(and(eq(teamMembers.organizationId, organizationId), eq(teamMembers.teamId, teamId)))
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(members)
          .where(eq(members.organizationId, organizationId)),
    db
      .select({
        id: confidenceVotes.id,
        sprintId: confidenceVotes.sprintId,
        capacityPlanId: confidenceVotes.capacityPlanId,
        planningSessionId: confidenceVotes.planningSessionId,
        revealedAt: confidenceVotes.revealedAt,
      })
      .from(confidenceVotes)
      .where(
        and(
          eq(confidenceVotes.organizationId, organizationId),
          teamScope(confidenceVotes.teamId, teamId),
          isNotNull(confidenceVotes.revealedAt),
        ),
      ),
  ]);

  const totalPeople = memberCountRow[0]?.count ?? 0;
  const plans = capacityPlansCodec.decryptAll(orgCrypto, rawPlans);
  const sprintRows = sprintsCodec.decryptAll(orgCrypto, rawSprints);

  // Filter plans & sprints to the lookback window based on their end/start/created date.
  const effectiveEndDate = (item: {
    startDate: string | null;
    endDate: string | null;
    createdAt: Date;
  }) => item.endDate ?? item.startDate ?? item.createdAt.toISOString().slice(0, 10);

  const effectiveOrderDate = (item: {
    startDate: string | null;
    endDate: string | null;
    createdAt: Date;
  }) => item.startDate ?? item.endDate ?? item.createdAt.toISOString().slice(0, 10);

  const plansInWindow = plans.filter((plan) => effectiveEndDate(plan) >= sinceIso);
  const sprintsInWindow = sprintRows.filter((sprint) => effectiveEndDate(sprint) >= sinceIso);

  const planBySprintId = new Map<string, (typeof plans)[number]>();
  for (const plan of plans) {
    if (!plan.hubSprintId) continue;
    const existing = planBySprintId.get(plan.hubSprintId);
    if (!existing || plan.updatedAt.getTime() > existing.updatedAt.getTime()) {
      planBySprintId.set(plan.hubSprintId, plan);
    }
  }

  const includedSprintIds = new Set(sprintsInWindow.map((sprint) => sprint.id));
  const standalonePlans = plansInWindow.filter(
    (plan) => !plan.hubSprintId || !includedSprintIds.has(plan.hubSprintId),
  );

  const relevantPlanIds = [
    ...new Set([
      ...standalonePlans.map((plan) => plan.id),
      ...sprintsInWindow.flatMap((sprint) => {
        const linked = planBySprintId.get(sprint.id);
        return linked ? [linked.id] : [];
      }),
    ]),
  ];
  const relevantSprintIds = sprintsInWindow.map((sprint) => sprint.id);

  const [availabilityRows, additionRows, sprintPlanningSessions, sprintReviewRows, ballotRows] =
    await Promise.all([
      relevantPlanIds.length > 0
        ? db
            .select({
              planId: capacityAvailability.planId,
              daysAway: capacityAvailability.daysAway,
              percent: capacityAvailability.percent,
            })
            .from(capacityAvailability)
            .where(
              and(
                eq(capacityAvailability.organizationId, organizationId),
                inArray(capacityAvailability.planId, relevantPlanIds),
              ),
            )
        : [],
      relevantPlanIds.length > 0
        ? db
            .select({
              planId: capacityAdditions.planId,
              estimate: capacityAdditions.estimate,
            })
            .from(capacityAdditions)
            .where(
              and(
                eq(capacityAdditions.organizationId, organizationId),
                inArray(capacityAdditions.planId, relevantPlanIds),
              ),
            )
        : [],
      relevantSprintIds.length > 0
        ? db
            .select({
              id: planningSessions.id,
              sprintId: planningSessions.sprintId,
              cards: planningSessions.cards,
            })
            .from(planningSessions)
            .where(
              and(
                eq(planningSessions.organizationId, organizationId),
                inArray(planningSessions.sprintId, relevantSprintIds),
              ),
            )
        : [],
      relevantSprintIds.length > 0
        ? db
            .select({
              hubSprintId: sprintReviews.hubSprintId,
              goalOutcome: sprintReviews.goalOutcome,
              createdAt: sprintReviews.createdAt,
            })
            .from(sprintReviews)
            .where(
              and(
                eq(sprintReviews.organizationId, organizationId),
                inArray(sprintReviews.hubSprintId, relevantSprintIds),
                isNotNull(sprintReviews.goalOutcome),
              ),
            )
            .orderBy(desc(sprintReviews.createdAt))
        : [],
      revealedConfidenceRows.length > 0
        ? db
            .select({
              confidenceVoteId: confidenceVoteBallots.confidenceVoteId,
              value: confidenceVoteBallots.value,
            })
            .from(confidenceVoteBallots)
            .where(
              and(
                eq(confidenceVoteBallots.organizationId, organizationId),
                inArray(
                  confidenceVoteBallots.confidenceVoteId,
                  revealedConfidenceRows.map((row) => row.id),
                ),
              ),
            )
        : [],
    ]);

  // Planning stories agreed estimates for sprints in the window
  const planningSessionIds = sprintPlanningSessions.map((session) => session.id);
  const sprintEstimatedPoints = new Map<string, number>();
  const planningSessionToSprint = new Map<string, string>();
  for (const session of sprintPlanningSessions) {
    if (session.sprintId) planningSessionToSprint.set(session.id, session.sprintId);
  }
  if (planningSessionIds.length > 0) {
    const storyEstimates = await db
      .select({
        sessionId: planningStories.sessionId,
        estimate: planningStories.estimate,
      })
      .from(planningStories)
      .where(
        and(
          eq(planningStories.organizationId, organizationId),
          inArray(planningStories.sessionId, planningSessionIds),
          isNotNull(planningStories.estimate),
        ),
      );
    const numericSessions = new Set(
      sprintPlanningSessions.filter((session) => isNumeric(session.cards)).map((session) => session.id),
    );
    for (const story of storyEstimates) {
      if (!numericSessions.has(story.sessionId) || story.estimate === null) continue;
      const numeric = cardNumber(story.estimate);
      const sprintId = planningSessionToSprint.get(story.sessionId);
      if (numeric !== null && sprintId) {
        sprintEstimatedPoints.set(sprintId, (sprintEstimatedPoints.get(sprintId) ?? 0) + numeric);
      }
    }
  }

  // Group availability and additions by planId
  const availabilityByPlan = new Map<string, { daysAway: number; percent: number }[]>();
  for (const row of availabilityRows) {
    const list = availabilityByPlan.get(row.planId) ?? [];
    list.push({ daysAway: row.daysAway, percent: row.percent });
    availabilityByPlan.set(row.planId, list);
  }

  const addedPointsByPlan = new Map<string, number>();
  for (const row of additionRows) {
    if (row.estimate === null) continue;
    const numeric = cardNumber(row.estimate);
    if (numeric !== null) {
      addedPointsByPlan.set(row.planId, (addedPointsByPlan.get(row.planId) ?? 0) + numeric);
    }
  }

  const outcomeBySprint = new Map<string, SprintGoalOutcome>();
  for (const row of sprintReviewRows) {
    if (row.hubSprintId && row.goalOutcome && !outcomeBySprint.has(row.hubSprintId)) {
      outcomeBySprint.set(row.hubSprintId, row.goalOutcome);
    }
  }

  // Group revealed confidence ballots by confidenceVoteId
  const ballotsByConfidenceId = new Map<string, number[]>();
  for (const row of ballotRows) {
    const list = ballotsByConfidenceId.get(row.confidenceVoteId) ?? [];
    list.push(row.value);
    ballotsByConfidenceId.set(row.confidenceVoteId, list);
  }

  // Overall revealed confidence votes in the selected window
  const windowConfidenceAverages: number[] = [];
  const ballotsBySprintId = new Map<string, number[]>();
  const ballotsByPlanId = new Map<string, number[]>();
  for (const vote of revealedConfidenceRows) {
    const ballots = ballotsByConfidenceId.get(vote.id) ?? [];
    if (ballots.length === 0) continue;

    if (vote.revealedAt && vote.revealedAt >= since && vote.revealedAt <= now) {
      const stats = summarizeConfidenceVotes(ballots);
      if (stats.average !== null) windowConfidenceAverages.push(stats.average);
    }

    const linkedSprintId =
      vote.sprintId ??
      (vote.planningSessionId ? planningSessionToSprint.get(vote.planningSessionId) ?? null : null);
    if (linkedSprintId) {
      const list = ballotsBySprintId.get(linkedSprintId) ?? [];
      list.push(...ballots);
      ballotsBySprintId.set(linkedSprintId, list);
    }
    if (vote.capacityPlanId) {
      const list = ballotsByPlanId.get(vote.capacityPlanId) ?? [];
      list.push(...ballots);
      ballotsByPlanId.set(vote.capacityPlanId, list);
    }
  }

  const computePlanMetrics = (plan: (typeof plans)[number] | undefined) => {
    if (!plan) {
      return {
        plannedCapacityPoints: null,
        velocityPoints: null,
        availablePercent: null,
        addedPoints: null,
      };
    }
    const velocity = plan.manualVelocity ?? averageVelocity(plan.velocityOverrides);
    const workingDays =
      plan.startDate && plan.endDate ? workingDaysBetween(plan.startDate, plan.endDate) : null;
    let plannedCapacityPoints: number | null = null;
    let availablePercent: number | null = null;
    if (workingDays !== null) {
      const saved = availabilityByPlan.get(plan.id) ?? [];
      const untouchedCount = Math.max(0, totalPeople - saved.length);
      const people = [
        ...saved,
        ...Array.from({ length: untouchedCount }, () => ({ daysAway: 0, percent: 100 })),
      ];
      const calculated = calculateCapacity({ workingDays, people, velocity });
      plannedCapacityPoints = calculated.points;
      availablePercent = calculated.percent;
    }
    const addedPoints = addedPointsByPlan.has(plan.id)
      ? roundOneDecimal(addedPointsByPlan.get(plan.id)!)
      : null;
    return {
      plannedCapacityPoints,
      velocityPoints: velocity !== null ? roundOneDecimal(velocity) : null,
      availablePercent,
      addedPoints,
    };
  };

  const points: CapacityVelocityPoint[] = [];

  for (const sprint of sprintsInWindow) {
    const plan = planBySprintId.get(sprint.id);
    const planMetrics = computePlanMetrics(plan);
    const estimated =
      planMetrics.addedPoints ??
      (sprintEstimatedPoints.has(sprint.id)
        ? roundOneDecimal(sprintEstimatedPoints.get(sprint.id)!)
        : null);

    // Combine confidence ballots from sprint hub, linked planning sessions, and linked capacity plan without double counting.
    const confidenceValues: number[] = [];
    const seenVoteIds = new Set<string>();
    for (const vote of revealedConfidenceRows) {
      const matchesSprint =
        vote.sprintId === sprint.id ||
        (plan !== undefined && vote.capacityPlanId === plan.id) ||
        (vote.planningSessionId !== null &&
          planningSessionToSprint.get(vote.planningSessionId) === sprint.id);
      if (!matchesSprint || seenVoteIds.has(vote.id)) continue;
      seenVoteIds.add(vote.id);
      confidenceValues.push(...(ballotsByConfidenceId.get(vote.id) ?? []));
    }
    const confidenceStats =
      confidenceValues.length > 0 ? summarizeConfidenceVotes(confidenceValues) : null;

    // Only include sprints that carry at least one measurable capacity, velocity, estimation or confidence signal.
    if (
      planMetrics.plannedCapacityPoints === null &&
      planMetrics.velocityPoints === null &&
      estimated === null &&
      planMetrics.availablePercent === null &&
      confidenceStats === null
    ) {
      continue;
    }

    points.push({
      label: sprint.name,
      date: effectiveOrderDate({
        startDate: sprint.startDate ?? plan?.startDate ?? null,
        endDate: sprint.endDate ?? plan?.endDate ?? null,
        createdAt: sprint.createdAt,
      }),
      startDate: sprint.startDate ?? plan?.startDate ?? null,
      endDate: sprint.endDate ?? plan?.endDate ?? null,
      sprintId: sprint.id,
      capacityPlanId: plan?.id ?? null,
      plannedCapacityPoints: planMetrics.plannedCapacityPoints,
      velocityPoints: planMetrics.velocityPoints,
      estimatedPoints: estimated,
      availablePercent: planMetrics.availablePercent,
      confidenceAverage: confidenceStats?.average ?? null,
      confidenceVotesCount: confidenceStats?.count ?? 0,
      goalOutcome: outcomeBySprint.get(sprint.id) ?? null,
    });
  }

  for (const plan of standalonePlans) {
    const planMetrics = computePlanMetrics(plan);
    const confidenceValues = ballotsByPlanId.get(plan.id) ?? [];
    const confidenceStats =
      confidenceValues.length > 0 ? summarizeConfidenceVotes(confidenceValues) : null;

    if (
      planMetrics.plannedCapacityPoints === null &&
      planMetrics.velocityPoints === null &&
      planMetrics.addedPoints === null &&
      planMetrics.availablePercent === null &&
      confidenceStats === null
    ) {
      continue;
    }

    points.push({
      label: plan.name,
      date: effectiveOrderDate(plan),
      startDate: plan.startDate,
      endDate: plan.endDate,
      sprintId: null,
      capacityPlanId: plan.id,
      plannedCapacityPoints: planMetrics.plannedCapacityPoints,
      velocityPoints: planMetrics.velocityPoints,
      estimatedPoints: planMetrics.addedPoints,
      availablePercent: planMetrics.availablePercent,
      confidenceAverage: confidenceStats?.average ?? null,
      confidenceVotesCount: confidenceStats?.count ?? 0,
      goalOutcome: null,
    });
  }

  // Chronological (oldest first), keeping the most recent entries when there are many.
  points.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
  const recentPoints =
    points.length > MAX_CAPACITY_SPRINTS ? points.slice(-MAX_CAPACITY_SPRINTS) : points;

  return {
    sprintCount: recentPoints.length,
    averagePlannedCapacity: averageOf(
      recentPoints.flatMap((point) =>
        point.plannedCapacityPoints !== null ? [point.plannedCapacityPoints] : [],
      ),
    ),
    averageVelocity: averageOf(
      recentPoints.flatMap((point) => (point.velocityPoints !== null ? [point.velocityPoints] : [])),
    ),
    averageAvailabilityPercent: averageOf(
      recentPoints.flatMap((point) =>
        point.availablePercent !== null ? [point.availablePercent] : [],
      ),
    ),
    averageConfidence: averageOf(windowConfidenceAverages),
    confidenceCheckCount: windowConfidenceAverages.length,
    sprints: recentPoints,
  };
}

const emptyAreaResult = (): HealthAreaResult => ({
  ratings: { green: 0, amber: 0, red: 0 },
  trends: { better: 0, same: 0, worse: 0 },
  votes: 0,
});

/**
 * Loads the team's revealed health-check history within the window, respecting
 * team-only private health checks and decrypting check and area names. Never
 * selects voter IDs or guest IDs.
 */
async function loadHealthCheckInsights(
  organizationId: string,
  teamId: string | null,
  userId: string,
  since: Date,
  now: Date,
  orgCrypto: OrgCrypto,
): Promise<HealthCheckInsights> {
  const checks = healthChecksCodec.decryptAll(
    orgCrypto,
    (
      await db
        .select({
          id: healthChecks.id,
          name: healthChecks.name,
          createdAt: healthChecks.createdAt,
        })
        .from(healthChecks)
        .where(
          and(
            eq(healthChecks.organizationId, organizationId),
            teamScope(healthChecks.teamId, teamId),
            privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, organizationId, userId),
            eq(healthChecks.phase, 'discuss'),
            gte(healthChecks.createdAt, since),
            lte(healthChecks.createdAt, now),
          ),
        )
        .orderBy(desc(healthChecks.createdAt), desc(healthChecks.id))
        .limit(MAX_HEALTH_CHECKS)
    ).reverse(),
  );

  const ids = checks.map((check) => check.id);
  const [areas, voteRows] =
    ids.length > 0
      ? await Promise.all([
          db
            .select({
              id: healthCheckAreas.id,
              healthCheckId: healthCheckAreas.healthCheckId,
              name: healthCheckAreas.name,
              position: healthCheckAreas.position,
            })
            .from(healthCheckAreas)
            .where(inArray(healthCheckAreas.healthCheckId, ids))
            .orderBy(asc(healthCheckAreas.position), asc(healthCheckAreas.id))
            .then((rows) => healthCheckAreasCodec.decryptAll(orgCrypto, rows)),
          db
            .select({
              areaId: healthCheckVotes.areaId,
              rating: healthCheckVotes.rating,
              trend: healthCheckVotes.trend,
            })
            .from(healthCheckVotes)
            .where(inArray(healthCheckVotes.healthCheckId, ids)),
        ])
      : [[], []];

  const results = new Map<string, HealthAreaResult>();
  for (const row of voteRows) {
    const result = results.get(row.areaId) ?? emptyAreaResult();
    results.set(row.areaId, result);
    if ((HEALTH_RATINGS as readonly string[]).includes(row.rating)) {
      result.ratings[row.rating as HealthRating] += 1;
      result.votes += 1;
    }
    if (row.trend && (HEALTH_TRENDS as readonly string[]).includes(row.trend)) {
      result.trends[row.trend as HealthTrend] += 1;
    }
  }

  const names: string[] = [];
  for (const check of [...checks].reverse()) {
    for (const area of areas.filter((entry) => entry.healthCheckId === check.id)) {
      if (!names.some((name) => name.toLowerCase() === area.name.toLowerCase())) {
        names.push(area.name);
      }
    }
  }

  const history: HealthHistory = {
    checks: checks.map((check) => ({
      id: check.id,
      name: check.name,
      createdAt: check.createdAt.toISOString(),
    })),
    areas: names.map((name) => ({
      name,
      results: checks.map((check) => {
        const area = areas.find(
          (entry) =>
            entry.healthCheckId === check.id && entry.name.toLowerCase() === name.toLowerCase(),
        );
        return area ? (results.get(area.id) ?? emptyAreaResult()) : null;
      }),
    })),
  };

  return summarizeHealthHistory(history);
}

/**
 * Privacy-preserving team insights routes (OPE-113): strictly team-level
 * aggregate trends for estimation alignment, action-item follow-through,
 * capacity & velocity, and health checks. Never exposes per-person metrics,
 * individual votes, voter identities, or retrospective card authorship.
 */
export const insightsRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preValidation', app.requireOrg);

  app.get<{ Querystring: { team?: string; window?: string } }>(
    '/api/insights',
    async (request): Promise<TeamInsights> => {
      const { user, organizationId } = request.org!;
      const windowDays = parseInsightsWindow(request.query.window);
      if (windowDays === null) {
        fail(400, 'Choose a time window of 30, 90 or 180 days.');
      }

      const orgCrypto = await getOrgCrypto(organizationId);
      const rawTeam = request.query.team;
      let teamId: string | null = null;
      let teamName: string | null = null;
      if (rawTeam && rawTeam !== 'organisation') {
        if (!isUuid(rawTeam)) fail(400, 'That team does not exist.');
        const [team] = await db
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(and(eq(teams.id, rawTeam), eq(teams.organizationId, organizationId)));
        if (!team) fail(400, 'That team does not exist.');
        teamId = team.id;
        teamName = teamsCodec.decrypt(orgCrypto, team).name;
      }

      const now = new Date();
      const since = new Date(now.getTime() - windowDays * DAY_MS);
      const weeks = weeklyBucketsForWindow(since, now);

      const [estimation, actionItems, capacityVelocity, healthChecksData] = await Promise.all([
        loadEstimationInsights(organizationId, teamId, since, now, weeks, orgCrypto),
        loadActionItemsInsights(organizationId, teamId, user.id, since, now, weeks),
        loadCapacityVelocityInsights(organizationId, teamId, since, now, orgCrypto),
        loadHealthCheckInsights(organizationId, teamId, user.id, since, now, orgCrypto),
      ]);

      return {
        teamId,
        teamName,
        windowDays,
        since: since.toISOString(),
        generatedAt: now.toISOString(),
        estimation,
        actionItems,
        capacityVelocity,
        healthChecks: healthChecksData,
      };
    },
  );
};
