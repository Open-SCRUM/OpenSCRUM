import {
  cardNumber,
  createSprintSchema,
  isNumeric,
  linkSprintCeremonySchema,
  startSprintCeremonySchema,
  summarizeConfidenceVotes,
  trackerNames,
  updateSprintSchema,
  workingDaysBetween,
  type SprintActionItem,
  type SprintCeremonyKind,
  type SprintDetail,
  type SprintDigest,
  type SprintLinkableMeeting,
  type SprintLinkedCapacity,
  type SprintLinkedConfidenceVote,
  type SprintLinkedHealthCheck,
  type SprintLinkedPlanning,
  type SprintLinkedRefinement,
  type SprintLinkedRetrospective,
  type SprintLinkedReview,
  type SprintLinkedStandup,
  type SprintListing,
  type SprintSummaryRow,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { db } from './db/client.ts';
import {
  capacityAvailability,
  capacityPlans,
  confidenceVoteActions,
  confidenceVoteBallots,
  confidenceVotes,
  healthCheckActions,
  healthCheckAreas,
  healthChecks,
  members,
  planningSessions,
  planningStories,
  refinements,
  refinementStories,
  retrospectiveActions,
  retrospectiveCards,
  retrospectives,
  retrospectiveVotes,
  sprintReviewActions,
  sprintReviewItems,
  sprintReviews,
  sprints,
  standupActionDetails,
  standupActions,
  standupBlockers,
  standupDays,
  standups,
  teamMembers,
  teams,
  trackerConnections,
  users,
} from './db/schema.ts';
import { fail } from './http.ts';
import {
  capacityPlansCodec,
  confidenceVoteActionsCodec,
  confidenceVotesCodec,
  healthCheckActionsCodec,
  healthChecksCodec,
  planningSessionsCodec,
  refinementsCodec,
  retrospectiveActionsCodec,
  retrospectiveCardsCodec,
  retrospectivesCodec,
  sprintReviewActionsCodec,
  sprintReviewsCodec,
  sprintsCodec,
  standupActionsCodec,
  standupsCodec,
  teamsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { summaryTemplates, type SummaryTemplates } from './i18n/index.ts';
import { requestLocale } from './i18n/locale.ts';
import { attachment } from './pdf.ts';
import { fileNameOf } from './summary.ts';
import { teamTrackerDefault } from './team-settings.ts';
import { canAccessPrivateMeeting, chosenTeam, privateMeetingFilter, teamFilter } from './teams.ts';
import { connectedTracker, usingTracker } from './trackers/index.ts';

const ASKER_HEADERS = ['cookie', 'authorization', 'accept-language', 'origin'] as const;
const TRACKERS: readonly TrackerProvider[] = ['jira', 'linear', 'github', 'azure', 'gitlab'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: string) => UUID_RE.test(value);

function requireUuid(value: string) {
  if (!isUuid(value)) fail(404, 'Not found.');
}

function validate<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    fail(400, parsed.error.issues[0]?.message ?? 'Invalid request.');
  }
  return parsed.data;
}

const providerOf = (value: string | undefined): TrackerProvider =>
  TRACKERS.find((provider) => provider === value) ?? fail(400, 'Choose a tracker.');

const isoDate = (date: Date) => date.toISOString().slice(0, 10);

const addDaysIso = (date: Date, days: number) => {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return isoDate(copy);
};

const formatNumber = (value: number, intlLocale: string) =>
  new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(value);

/**
 * Sprint hub routes (OPE-106): lightweight sprint grouping per team (or
 * organisation) that connects capacity plans, planning poker, refinement,
 * daily stand-ups, sprint reviews, retrospectives, health checks and action
 * items, and builds a combined Sprint digest (text, Markdown, PDF, Confluence).
 */
export const sprintRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addHook('preValidation', app.requireOrg);

  /** Connected trackers that have a default project configured for `teamId`. */
  async function trackersOf(organizationId: string, teamId: string | null) {
    if (!teamId) return [];
    const connected = await db
      .select({ provider: trackerConnections.provider })
      .from(trackerConnections)
      .where(eq(trackerConnections.organizationId, organizationId));
    const found: { provider: TrackerProvider; projectId: string; projectName: string }[] = [];
    for (const provider of TRACKERS) {
      const chosen = await teamTrackerDefault(teamId, provider);
      if (chosen && connected.some((entry) => entry.provider === provider)) {
        found.push({ provider, projectId: chosen.projectId, projectName: chosen.projectName });
      }
    }
    return found;
  }

  /** Team id from a query parameter (`team`), verified to belong to this organisation. */
  async function queryTeamOf(organizationId: string, raw: string | undefined) {
    if (!raw || raw === 'all' || raw === 'none' || raw === 'organisation') return null;
    if (!isUuid(raw)) fail(400, 'That team does not exist.');
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, raw), eq(teams.organizationId, organizationId)));
    if (!team) fail(404, 'That team does not exist.');
    return team.id;
  }

  /** Loads one sprint in this organisation, or fails with 404. */
  async function requireSprint(organizationId: string, id: string) {
    requireUuid(id);
    const [row] = await db
      .select({
        sprint: sprints,
        teamName: teams.name,
      })
      .from(sprints)
      .leftJoin(teams, eq(teams.id, sprints.teamId))
      .where(and(eq(sprints.id, id), eq(sprints.organizationId, organizationId)));
    if (!row) fail(404, 'Sprint not found.');
    const orgCrypto = await getOrgCrypto(organizationId);
    return {
      sprint: sprintsCodec.decrypt(orgCrypto, row.sprint),
      teamName: row.teamName !== null ? teamsCodec.decrypt(orgCrypto, { name: row.teamName }).name : null,
    };
  }

  /** Computes the full SprintDetail payload for one sprint, respecting team privacy. */
  async function loadSprintDetail(organizationId: string, userId: string, sprintId: string): Promise<SprintDetail> {
    const { sprint, teamName } = await requireSprint(organizationId, sprintId);
    const orgCrypto = await getOrgCrypto(organizationId);

    const [
      rawCapacityRows,
      rawPlanningRows,
      rawRefinementRows,
      rawStandupRows,
      rawReviewRows,
      rawRetroRows,
      rawHealthRows,
    ] = await Promise.all([
      db
        .select()
        .from(capacityPlans)
        .where(and(eq(capacityPlans.organizationId, organizationId), eq(capacityPlans.hubSprintId, sprintId)))
        .orderBy(desc(capacityPlans.updatedAt)),
      db
        .select()
        .from(planningSessions)
        .where(and(eq(planningSessions.organizationId, organizationId), eq(planningSessions.sprintId, sprintId)))
        .orderBy(desc(planningSessions.createdAt)),
      db
        .select()
        .from(refinements)
        .where(and(eq(refinements.organizationId, organizationId), eq(refinements.sprintId, sprintId)))
        .orderBy(desc(refinements.createdAt)),
      db
        .select()
        .from(standups)
        .where(and(eq(standups.organizationId, organizationId), eq(standups.sprintId, sprintId)))
        .orderBy(desc(standups.createdAt)),
      db
        .select()
        .from(sprintReviews)
        .where(and(eq(sprintReviews.organizationId, organizationId), eq(sprintReviews.hubSprintId, sprintId)))
        .orderBy(desc(sprintReviews.createdAt)),
      db
        .select()
        .from(retrospectives)
        .where(
          and(
            eq(retrospectives.organizationId, organizationId),
            eq(retrospectives.sprintId, sprintId),
            privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, organizationId, userId),
          ),
        )
        .orderBy(desc(retrospectives.createdAt)),
      db
        .select()
        .from(healthChecks)
        .where(
          and(
            eq(healthChecks.organizationId, organizationId),
            eq(healthChecks.sprintId, sprintId),
            privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, organizationId, userId),
          ),
        )
        .orderBy(desc(healthChecks.createdAt)),
    ]);

    const capacityRows = capacityPlansCodec.decryptAll(orgCrypto, rawCapacityRows);
    const planningRows = planningSessionsCodec.decryptAll(orgCrypto, rawPlanningRows);
    const refinementRows = refinementsCodec.decryptAll(orgCrypto, rawRefinementRows);
    const standupRows = standupsCodec.decryptAll(orgCrypto, rawStandupRows);
    const reviewRows = sprintReviewsCodec.decryptAll(orgCrypto, rawReviewRows);
    const retroRows = retrospectivesCodec.decryptAll(orgCrypto, rawRetroRows);
    const healthRows = healthChecksCodec.decryptAll(orgCrypto, rawHealthRows);

    // Capacity plan person-days
    const capacityIds = capacityRows.map((p) => p.id);
    const availabilityByPlan = new Map<string, { userId: string; daysAway: number; percent: number }[]>();
    if (capacityIds.length > 0) {
      const avRows = await db
        .select({
          planId: capacityAvailability.planId,
          userId: capacityAvailability.userId,
          daysAway: capacityAvailability.daysAway,
          percent: capacityAvailability.percent,
        })
        .from(capacityAvailability)
        .where(inArray(capacityAvailability.planId, capacityIds));
      for (const row of avRows) {
        const list = availabilityByPlan.get(row.planId) ?? [];
        list.push(row);
        availabilityByPlan.set(row.planId, list);
      }
    }

    const teamMemberCounts = new Map<string, number>();
    let orgMemberCount: number | null = null;
    for (const plan of capacityRows) {
      if (plan.teamId && !teamMemberCounts.has(plan.teamId)) {
        const [c] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(teamMembers)
          .where(eq(teamMembers.teamId, plan.teamId));
        teamMemberCounts.set(plan.teamId, c?.count ?? 0);
      } else if (!plan.teamId && orgMemberCount === null) {
        const [c] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(members)
          .where(eq(members.organizationId, organizationId));
        orgMemberCount = c?.count ?? 0;
      }
    }

    const linkedCapacity: SprintLinkedCapacity[] = capacityRows.map((plan) => {
      const workingDays = plan.startDate && plan.endDate ? workingDaysBetween(plan.startDate, plan.endDate) : null;
      let availablePersonDays: number | null = null;
      if (workingDays !== null) {
        const totalPeople = plan.teamId ? (teamMemberCounts.get(plan.teamId) ?? 0) : (orgMemberCount ?? 0);
        const rows = availabilityByPlan.get(plan.id) ?? [];
        const covered = rows.length;
        const fromRows = rows.reduce(
          (sum, row) => sum + Math.max(0, workingDays - row.daysAway) * (row.percent / 100),
          0,
        );
        const untouched = Math.max(0, totalPeople - covered) * workingDays;
        availablePersonDays = Number((fromRows + untouched).toFixed(1));
      }
      return {
        id: plan.id,
        name: plan.name,
        kind: plan.kind,
        startDate: plan.startDate,
        endDate: plan.endDate,
        workingDays,
        availablePersonDays,
        manualVelocity: plan.manualVelocity,
        updatedAt: plan.updatedAt.toISOString(),
      };
    });

    // Planning stories
    const planningIds = planningRows.map((p) => p.id);
    const planningStoriesMap = new Map<string, { estimate: string | null }[]>();
    if (planningIds.length > 0) {
      const stories = await db
        .select({ sessionId: planningStories.sessionId, estimate: planningStories.estimate })
        .from(planningStories)
        .where(inArray(planningStories.sessionId, planningIds));
      for (const s of stories) {
        const list = planningStoriesMap.get(s.sessionId) ?? [];
        list.push(s);
        planningStoriesMap.set(s.sessionId, list);
      }
    }
    const linkedPlanning: SprintLinkedPlanning[] = planningRows.map((session) => {
      const stories = planningStoriesMap.get(session.id) ?? [];
      const estimated = stories.filter((s) => s.estimate !== null);
      const numeric = isNumeric(session.cards);
      const totalPoints = numeric
        ? Number(estimated.reduce((sum, s) => sum + (cardNumber(s.estimate!) ?? 0), 0).toFixed(1))
        : null;
      return {
        id: session.id,
        name: session.name,
        storyCount: stories.length,
        estimatedCount: estimated.length,
        totalPoints,
        archivedAt: session.archivedAt ? session.archivedAt.toISOString() : null,
        createdAt: session.createdAt.toISOString(),
      };
    });

    // Refinement stories
    const refinementIds = refinementRows.map((r) => r.id);
    const refinementStoriesMap = new Map<string, { outcome: string | null }[]>();
    if (refinementIds.length > 0) {
      const stories = await db
        .select({ refinementId: refinementStories.refinementId, outcome: refinementStories.outcome })
        .from(refinementStories)
        .where(inArray(refinementStories.refinementId, refinementIds));
      for (const s of stories) {
        const list = refinementStoriesMap.get(s.refinementId) ?? [];
        list.push(s);
        refinementStoriesMap.set(s.refinementId, list);
      }
    }
    const linkedRefinements: SprintLinkedRefinement[] = refinementRows.map((r) => {
      const stories = refinementStoriesMap.get(r.id) ?? [];
      return {
        id: r.id,
        name: r.name,
        storyCount: stories.length,
        readyCount: stories.filter((s) => s.outcome === 'ready').length,
        archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      };
    });

    // Stand-up latest day & blockers on the latest day (excluding blockers turned into done actions)
    const standupIds = standupRows.map((s) => s.id);
    const standupLatestDay = new Map<string, { dayId: string; day: string }>();
    const standupOpenBlockers = new Map<string, number>();
    if (standupIds.length > 0) {
      const dayRows = await db
        .select({ id: standupDays.id, standupId: standupDays.standupId, day: standupDays.day })
        .from(standupDays)
        .where(inArray(standupDays.standupId, standupIds))
        .orderBy(desc(standupDays.day));
      for (const row of dayRows) {
        if (!standupLatestDay.has(row.standupId)) {
          standupLatestDay.set(row.standupId, { dayId: row.id, day: row.day });
        }
      }
      const latestDayIds = [...standupLatestDay.values()].map((d) => d.dayId);
      if (latestDayIds.length > 0) {
        const blockerRows = await db
          .select({ standupId: standupDays.standupId, count: sql<number>`count(*)::int` })
          .from(standupBlockers)
          .innerJoin(standupDays, eq(standupDays.id, standupBlockers.dayId))
          .where(inArray(standupBlockers.dayId, latestDayIds))
          .groupBy(standupDays.standupId);
        for (const row of blockerRows) {
          standupOpenBlockers.set(row.standupId, row.count);
        }
      }
    }
    const linkedStandups: SprintLinkedStandup[] = standupRows.map((s) => ({
      id: s.id,
      name: s.name,
      latestDay: standupLatestDay.get(s.id)?.day ?? null,
      openBlockersCount: standupOpenBlockers.get(s.id) ?? 0,
      archivedAt: s.archivedAt ? s.archivedAt.toISOString() : null,
      createdAt: s.createdAt.toISOString(),
    }));

    // Sprint reviews items
    const reviewIds = reviewRows.map((r) => r.id);
    const reviewItemsMap = new Map<string, { total: number; demoed: number }>();
    if (reviewIds.length > 0) {
      const items = await db
        .select({ sprintReviewId: sprintReviewItems.sprintReviewId, demoedAt: sprintReviewItems.demoedAt })
        .from(sprintReviewItems)
        .where(inArray(sprintReviewItems.sprintReviewId, reviewIds));
      for (const item of items) {
        const entry = reviewItemsMap.get(item.sprintReviewId) ?? { total: 0, demoed: 0 };
        entry.total += 1;
        if (item.demoedAt) entry.demoed += 1;
        reviewItemsMap.set(item.sprintReviewId, entry);
      }
    }
    const linkedReviews: SprintLinkedReview[] = reviewRows.map((r) => {
      const counts = reviewItemsMap.get(r.id) ?? { total: 0, demoed: 0 };
      return {
        id: r.id,
        name: r.name,
        itemCount: counts.total,
        demoedCount: counts.demoed,
        goalOutcome: r.goalOutcome,
        goalNotes: r.goalNotes,
        archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      };
    });

    // Retrospectives cards & actions
    const retroIds = retroRows.map((r) => r.id);
    const retroCardCounts = new Map<string, number>();
    const retroOpenActionCounts = new Map<string, number>();
    if (retroIds.length > 0) {
      const cards = await db
        .select({ retroId: retrospectiveCards.retrospectiveId, count: sql<number>`count(*)::int` })
        .from(retrospectiveCards)
        .where(inArray(retrospectiveCards.retrospectiveId, retroIds))
        .groupBy(retrospectiveCards.retrospectiveId);
      for (const c of cards) retroCardCounts.set(c.retroId, c.count);

      const openActions = await db
        .select({ retroId: retrospectiveActions.retrospectiveId, count: sql<number>`count(*)::int` })
        .from(retrospectiveActions)
        .where(
          and(
            inArray(retrospectiveActions.retrospectiveId, retroIds),
            isNull(retrospectiveActions.doneAt),
            isNull(retrospectiveActions.droppedAt),
          ),
        )
        .groupBy(retrospectiveActions.retrospectiveId);
      for (const a of openActions) retroOpenActionCounts.set(a.retroId, a.count);
    }
    const linkedRetrospectives: SprintLinkedRetrospective[] = retroRows.map((r) => ({
      id: r.id,
      name: r.name,
      cardCount: retroCardCounts.get(r.id) ?? 0,
      openActionsCount: retroOpenActionCounts.get(r.id) ?? 0,
      archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));

    // Health checks areas & actions
    const healthIds = healthRows.map((h) => h.id);
    const healthAreaCounts = new Map<string, number>();
    const healthOpenActionCounts = new Map<string, number>();
    if (healthIds.length > 0) {
      const areas = await db
        .select({ healthId: healthCheckAreas.healthCheckId, count: sql<number>`count(*)::int` })
        .from(healthCheckAreas)
        .where(inArray(healthCheckAreas.healthCheckId, healthIds))
        .groupBy(healthCheckAreas.healthCheckId);
      for (const a of areas) healthAreaCounts.set(a.healthId, a.count);

      const openActions = await db
        .select({ healthId: healthCheckActions.healthCheckId, count: sql<number>`count(*)::int` })
        .from(healthCheckActions)
        .where(
          and(
            inArray(healthCheckActions.healthCheckId, healthIds),
            isNull(healthCheckActions.doneAt),
            isNull(healthCheckActions.droppedAt),
          ),
        )
        .groupBy(healthCheckActions.healthCheckId);
      for (const a of openActions) healthOpenActionCounts.set(a.healthId, a.count);
    }
    const linkedHealthChecks: SprintLinkedHealthCheck[] = healthRows.map((h) => ({
      id: h.id,
      name: h.name,
      areaCount: healthAreaCounts.get(h.id) ?? 0,
      openActionsCount: healthOpenActionCounts.get(h.id) ?? 0,
      archivedAt: h.archivedAt ? h.archivedAt.toISOString() : null,
      createdAt: h.createdAt.toISOString(),
    }));

    // Confidence votes linked directly to this sprint, or attached to a linked planning session / capacity plan
    const confidenceConditions = [
      eq(confidenceVotes.sprintId, sprintId),
      ...(planningIds.length > 0 ? [inArray(confidenceVotes.planningSessionId, planningIds)] : []),
      ...(capacityIds.length > 0 ? [inArray(confidenceVotes.capacityPlanId, capacityIds)] : []),
    ];
    const rawConfidenceRows = await db
      .select()
      .from(confidenceVotes)
      .where(and(eq(confidenceVotes.organizationId, organizationId), or(...confidenceConditions)))
      .orderBy(desc(confidenceVotes.createdAt));
    const confidenceRows = confidenceVotesCodec.decryptAll(orgCrypto, rawConfidenceRows);
    const confidenceIds = confidenceRows.map((cv) => cv.id);
    const confidenceBallotsByVote = new Map<string, number[]>();
    if (confidenceIds.length > 0) {
      const ballots = await db
        .select({ voteId: confidenceVoteBallots.confidenceVoteId, value: confidenceVoteBallots.value })
        .from(confidenceVoteBallots)
        .where(inArray(confidenceVoteBallots.confidenceVoteId, confidenceIds));
      for (const b of ballots) {
        const list = confidenceBallotsByVote.get(b.voteId) ?? [];
        list.push(b.value);
        confidenceBallotsByVote.set(b.voteId, list);
      }
    }
    const linkedConfidenceVotes: SprintLinkedConfidenceVote[] = confidenceRows.map((cv) => {
      const values = confidenceBallotsByVote.get(cv.id) ?? [];
      const revealed = cv.revealedAt !== null;
      const stats = revealed ? summarizeConfidenceVotes(values) : null;
      return {
        id: cv.id,
        name: cv.name,
        round: cv.round,
        revealed,
        voteCount: values.length,
        average: stats?.average ?? null,
        concernCount: stats?.concernCount ?? 0,
        createdAt: cv.createdAt.toISOString(),
      };
    });

    // Combined action items from all linked meetings of this sprint
    const actionItems: SprintActionItem[] = [];
    const retroNameById = new Map(retroRows.map((r) => [r.id, r.name]));
    const reviewNameById = new Map(reviewRows.map((r) => [r.id, r.name]));
    const healthNameById = new Map(healthRows.map((h) => [h.id, h.name]));
    const standupNameById = new Map(standupRows.map((s) => [s.id, s.name]));
    const confidenceNameById = new Map(confidenceRows.map((c) => [c.id, c.name]));

    if (retroIds.length > 0) {
      const rows = retrospectiveActionsCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: retrospectiveActions.id,
            meetingId: retrospectiveActions.retrospectiveId,
            title: retrospectiveActions.title,
            doneAt: retrospectiveActions.doneAt,
            droppedAt: retrospectiveActions.droppedAt,
            dueOn: retrospectiveActions.dueOn,
            ownerName: users.name,
          })
          .from(retrospectiveActions)
          .leftJoin(users, eq(users.id, retrospectiveActions.ownerId))
          .where(inArray(retrospectiveActions.retrospectiveId, retroIds))
          .orderBy(retrospectiveActions.createdAt),
      );
      for (const row of rows) {
        actionItems.push({
          id: row.id,
          kind: 'retrospective',
          meetingId: row.meetingId,
          meetingName: retroNameById.get(row.meetingId) ?? '',
          title: row.title,
          done: row.doneAt !== null,
          dropped: row.droppedAt !== null,
          ownerName: row.ownerName,
          dueDate: row.dueOn,
        });
      }
    }

    if (reviewIds.length > 0) {
      const rows = sprintReviewActionsCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: sprintReviewActions.id,
            meetingId: sprintReviewActions.sprintReviewId,
            title: sprintReviewActions.title,
            doneAt: sprintReviewActions.doneAt,
            droppedAt: sprintReviewActions.droppedAt,
            dueOn: sprintReviewActions.dueOn,
            ownerName: users.name,
          })
          .from(sprintReviewActions)
          .leftJoin(users, eq(users.id, sprintReviewActions.ownerId))
          .where(inArray(sprintReviewActions.sprintReviewId, reviewIds))
          .orderBy(sprintReviewActions.createdAt),
      );
      for (const row of rows) {
        actionItems.push({
          id: row.id,
          kind: 'sprint-review',
          meetingId: row.meetingId,
          meetingName: reviewNameById.get(row.meetingId) ?? '',
          title: row.title,
          done: row.doneAt !== null,
          dropped: row.droppedAt !== null,
          ownerName: row.ownerName,
          dueDate: row.dueOn,
        });
      }
    }

    if (healthIds.length > 0) {
      const rows = healthCheckActionsCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: healthCheckActions.id,
            meetingId: healthCheckActions.healthCheckId,
            title: healthCheckActions.title,
            doneAt: healthCheckActions.doneAt,
            droppedAt: healthCheckActions.droppedAt,
            dueOn: healthCheckActions.dueOn,
            ownerName: users.name,
          })
          .from(healthCheckActions)
          .leftJoin(users, eq(users.id, healthCheckActions.ownerId))
          .where(inArray(healthCheckActions.healthCheckId, healthIds))
          .orderBy(healthCheckActions.createdAt),
      );
      for (const row of rows) {
        actionItems.push({
          id: row.id,
          kind: 'health-check',
          meetingId: row.meetingId,
          meetingName: healthNameById.get(row.meetingId) ?? '',
          title: row.title,
          done: row.doneAt !== null,
          dropped: row.droppedAt !== null,
          ownerName: row.ownerName,
          dueDate: row.dueOn,
        });
      }
    }

    if (standupIds.length > 0) {
      const rows = standupActionsCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: standupActions.id,
            meetingId: standupActions.standupId,
            title: standupActions.title,
            doneAt: standupActions.doneAt,
            droppedAt: standupActionDetails.droppedAt,
            dueOn: standupActionDetails.dueOn,
            ownerName: users.name,
          })
          .from(standupActions)
          .leftJoin(standupActionDetails, eq(standupActionDetails.actionId, standupActions.id))
          .leftJoin(users, eq(users.id, standupActions.ownerId))
          .where(inArray(standupActions.standupId, standupIds))
          .orderBy(standupActions.createdAt),
      );
      for (const row of rows) {
        actionItems.push({
          id: row.id,
          kind: 'standup',
          meetingId: row.meetingId,
          meetingName: standupNameById.get(row.meetingId) ?? '',
          title: row.title,
          done: row.doneAt !== null && row.droppedAt === null,
          dropped: row.droppedAt !== null,
          ownerName: row.ownerName,
          dueDate: row.dueOn,
        });
      }
    }

    if (confidenceIds.length > 0) {
      const rows = confidenceVoteActionsCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: confidenceVoteActions.id,
            meetingId: confidenceVoteActions.confidenceVoteId,
            title: confidenceVoteActions.title,
            doneAt: confidenceVoteActions.doneAt,
            droppedAt: confidenceVoteActions.droppedAt,
            dueOn: confidenceVoteActions.dueOn,
            ownerName: users.name,
          })
          .from(confidenceVoteActions)
          .leftJoin(users, eq(users.id, confidenceVoteActions.ownerId))
          .where(inArray(confidenceVoteActions.confidenceVoteId, confidenceIds))
          .orderBy(confidenceVoteActions.createdAt),
      );
      for (const row of rows) {
        actionItems.push({
          id: row.id,
          kind: 'confidence-vote',
          meetingId: row.meetingId,
          meetingName: confidenceNameById.get(row.meetingId) ?? '',
          title: row.title,
          done: row.doneAt !== null && row.droppedAt === null,
          dropped: row.droppedAt !== null,
          ownerName: row.ownerName,
          dueDate: row.dueOn,
        });
      }
    }

    const rank = (item: SprintActionItem) => (item.dropped ? 2 : item.done ? 1 : 0);
    actionItems.sort((a, b) => rank(a) - rank(b));

    return {
      id: sprint.id,
      name: sprint.name,
      goal: sprint.goal,
      status: sprint.status,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
      teamId: sprint.teamId,
      teamName: teamName ?? null,
      tracker:
        sprint.provider && sprint.externalSprintId
          ? {
              provider: sprint.provider,
              sprintId: sprint.externalSprintId,
              boardId: sprint.boardId,
              name: sprint.externalSprintName ?? sprint.externalSprintId,
            }
          : null,
      archivedAt: sprint.archivedAt ? sprint.archivedAt.toISOString() : null,
      createdAt: sprint.createdAt.toISOString(),
      updatedAt: sprint.updatedAt.toISOString(),
      capacityPlans: linkedCapacity,
      planningSessions: linkedPlanning,
      refinements: linkedRefinements,
      standups: linkedStandups,
      sprintReviews: linkedReviews,
      retrospectives: linkedRetrospectives,
      healthChecks: linkedHealthChecks,
      confidenceVotes: linkedConfidenceVotes,
      actionItems,
    };
  }

  /** Loads revealed top-voted retrospective cards for a sprint's visible retrospectives. */
  async function retroHighlightsFor(organizationId: string, userId: string, sprintId: string) {
    const visibleRetros = await db
      .select({ id: retrospectives.id })
      .from(retrospectives)
      .where(
        and(
          eq(retrospectives.organizationId, organizationId),
          eq(retrospectives.sprintId, sprintId),
          // Never leak unrevealed async retrospective cards.
          sql`(${retrospectives.asyncEndsAt} is null or ${retrospectives.asyncRevealedAt} is not null)`,
          privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, organizationId, userId),
        ),
      );
    const ids = visibleRetros.map((r) => r.id);
    if (ids.length === 0) return new Map<string, { text: string; votes: number }[]>();

    const [rawCards, voteTotals, orgCrypto] = await Promise.all([
      db
        .select({
          id: retrospectiveCards.id,
          retroId: retrospectiveCards.retrospectiveId,
          groupId: retrospectiveCards.groupId,
          text: retrospectiveCards.text,
          createdAt: retrospectiveCards.createdAt,
        })
        .from(retrospectiveCards)
        .where(inArray(retrospectiveCards.retrospectiveId, ids)),
      db
        .select({
          targetId: retrospectiveVotes.targetId,
          votes: sql<number>`coalesce(sum(${retrospectiveVotes.count}), 0)::int`,
        })
        .from(retrospectiveVotes)
        .where(inArray(retrospectiveVotes.retrospectiveId, ids))
        .groupBy(retrospectiveVotes.targetId),
      getOrgCrypto(organizationId),
    ]);
    const cards = retrospectiveCardsCodec.decryptAll(orgCrypto, rawCards);

    const votesByTarget = new Map(voteTotals.map((v) => [v.targetId, v.votes]));
    const scored = cards.map((card) => ({
      retroId: card.retroId,
      text: card.text,
      votes: votesByTarget.get(card.groupId ?? card.id) ?? 0,
      createdAt: card.createdAt.getTime(),
    }));
    scored.sort((a, b) => b.votes - a.votes || a.createdAt - b.createdAt);

    const byRetro = new Map<string, { text: string; votes: number }[]>();
    for (const card of scored) {
      const list = byRetro.get(card.retroId) ?? [];
      if (list.length < 5) list.push({ text: card.text, votes: card.votes });
      byRetro.set(card.retroId, list);
    }
    return byRetro;
  }

  /** Renders the combined Sprint digest as plain text (used for copy, PDF, and Confluence). */
  function buildDigestText(
    detail: SprintDetail,
    highlights: Map<string, { text: string; votes: number }[]>,
    t: SummaryTemplates,
  ) {
    const s = t.sprint;
    const lines: string[] = [s.title(detail.name), ''];

    const meta: string[] = [s.status[detail.status]];
    if (detail.startDate && detail.endDate) meta.push(s.dates(detail.startDate, detail.endDate));
    if (detail.tracker) meta.push(s.tracker(trackerNames[detail.tracker.provider], detail.tracker.name));
    lines.push(meta.join(' · '));

    const reviewWithOutcome = detail.sprintReviews.find((r) => r.goalOutcome !== null);
    if (detail.goal || reviewWithOutcome) {
      lines.push('', s.goalHeading);
      if (detail.goal) lines.push(`• ${detail.goal}`);
      if (reviewWithOutcome?.goalOutcome) {
        lines.push(`• ${t.sprintReview.goalOutcome[reviewWithOutcome.goalOutcome]}`);
        if (reviewWithOutcome.goalNotes.trim()) {
          lines.push(`  ${reviewWithOutcome.goalNotes.trim()}`);
        }
      }
    }

    if (detail.capacityPlans.length > 0) {
      lines.push('', s.capacityHeading);
      for (const plan of detail.capacityPlans) {
        const pd =
          plan.availablePersonDays !== null ? formatNumber(plan.availablePersonDays, t.intlLocale) : '0';
        const vel = plan.manualVelocity !== null ? formatNumber(plan.manualVelocity, t.intlLocale) : null;
        lines.push(`• ${plan.name}: ${s.capacitySummary(pd, plan.workingDays, vel)}`);
      }
    }

    if (detail.planningSessions.length > 0) {
      lines.push('', s.planningHeading);
      for (const session of detail.planningSessions) {
        const pts = session.totalPoints !== null ? formatNumber(session.totalPoints, t.intlLocale) : null;
        lines.push(`• ${s.planningLine(session.name, session.estimatedCount, session.storyCount, pts)}`);
      }
    }

    if (detail.confidenceVotes.length > 0) {
      lines.push('', s.confidenceHeading);
      for (const cv of detail.confidenceVotes) {
        const avg = cv.average !== null ? formatNumber(cv.average, t.intlLocale) : null;
        lines.push(`• ${s.confidenceLine(cv.name, avg, cv.voteCount, cv.concernCount, cv.revealed)}`);
      }
    }

    if (detail.sprintReviews.length > 0) {
      lines.push('', s.reviewHeading);
      for (const review of detail.sprintReviews) {
        const outcome = review.goalOutcome ? t.sprintReview.goalOutcome[review.goalOutcome] : null;
        lines.push(`• ${s.reviewLine(review.name, review.demoedCount, review.itemCount, outcome)}`);
      }
    }

    if (detail.retrospectives.length > 0) {
      lines.push('', s.retroHeading);
      for (const retro of detail.retrospectives) {
        lines.push(`• ${s.retroLine(retro.name, retro.cardCount)}`);
        for (const card of highlights.get(retro.id) ?? []) {
          lines.push(`  – ${card.votes > 0 ? s.retroHighlight(card.text, card.votes) : card.text}`);
        }
      }
    }

    if (detail.healthChecks.length > 0) {
      lines.push('', s.healthHeading);
      for (const hc of detail.healthChecks) {
        lines.push(`• ${s.healthLine(hc.name, hc.areaCount)}`);
      }
    }

    if (detail.standups.length > 0) {
      lines.push('', s.standupHeading);
      for (const su of detail.standups) {
        lines.push(`• ${s.standupLine(su.name, su.openBlockersCount)}`);
      }
    }

    lines.push('', s.actionsHeading);
    if (detail.actionItems.length === 0) {
      lines.push(`  ${s.none}`);
    } else {
      for (const item of detail.actionItems) {
        const status = item.dropped ? s.dropped : item.done ? s.done : s.open;
        lines.push(`• ${item.title} (${s.actionMeta(status, item.ownerName, item.dueDate, item.meetingName)})`);
      }
    }

    return lines.join('\n');
  }

  /** Renders the combined Sprint digest as Markdown. */
  function buildDigestMarkdown(
    detail: SprintDetail,
    highlights: Map<string, { text: string; votes: number }[]>,
    t: SummaryTemplates,
  ) {
    const s = t.sprint;
    const lines: string[] = [`# ${s.title(detail.name)}`, ''];

    const meta: string[] = [`**${s.status[detail.status]}**`];
    if (detail.teamName) meta.push(detail.teamName);
    if (detail.startDate && detail.endDate) meta.push(s.dates(detail.startDate, detail.endDate));
    if (detail.tracker) meta.push(s.tracker(trackerNames[detail.tracker.provider], detail.tracker.name));
    lines.push(meta.join(' · '));

    const reviewWithOutcome = detail.sprintReviews.find((r) => r.goalOutcome !== null);
    if (detail.goal || reviewWithOutcome) {
      lines.push('', `## ${s.goalHeading}`, '');
      if (detail.goal) lines.push(detail.goal);
      if (reviewWithOutcome?.goalOutcome) {
        lines.push('', `**${t.sprintReview.goalOutcome[reviewWithOutcome.goalOutcome]}**`);
        if (reviewWithOutcome.goalNotes.trim()) lines.push('', reviewWithOutcome.goalNotes.trim());
      }
    }

    if (detail.capacityPlans.length > 0) {
      lines.push('', `## ${s.capacityHeading}`, '');
      for (const plan of detail.capacityPlans) {
        const pd =
          plan.availablePersonDays !== null ? formatNumber(plan.availablePersonDays, t.intlLocale) : '0';
        const vel = plan.manualVelocity !== null ? formatNumber(plan.manualVelocity, t.intlLocale) : null;
        lines.push(`- **${plan.name}**: ${s.capacitySummary(pd, plan.workingDays, vel)}`);
      }
    }

    if (detail.planningSessions.length > 0) {
      lines.push('', `## ${s.planningHeading}`, '');
      for (const session of detail.planningSessions) {
        const pts = session.totalPoints !== null ? formatNumber(session.totalPoints, t.intlLocale) : null;
        lines.push(`- ${s.planningLine(session.name, session.estimatedCount, session.storyCount, pts)}`);
      }
    }

    if (detail.confidenceVotes.length > 0) {
      lines.push('', `## ${s.confidenceHeading}`, '');
      for (const cv of detail.confidenceVotes) {
        const avg = cv.average !== null ? formatNumber(cv.average, t.intlLocale) : null;
        lines.push(`- ${s.confidenceLine(cv.name, avg, cv.voteCount, cv.concernCount, cv.revealed)}`);
      }
    }

    if (detail.sprintReviews.length > 0) {
      lines.push('', `## ${s.reviewHeading}`, '');
      for (const review of detail.sprintReviews) {
        const outcome = review.goalOutcome ? t.sprintReview.goalOutcome[review.goalOutcome] : null;
        lines.push(`- ${s.reviewLine(review.name, review.demoedCount, review.itemCount, outcome)}`);
      }
    }

    if (detail.retrospectives.length > 0) {
      lines.push('', `## ${s.retroHeading}`, '');
      for (const retro of detail.retrospectives) {
        lines.push(`- **${s.retroLine(retro.name, retro.cardCount)}**`);
        for (const card of highlights.get(retro.id) ?? []) {
          lines.push(`  - ${card.votes > 0 ? s.retroHighlight(card.text, card.votes) : card.text}`);
        }
      }
    }

    if (detail.healthChecks.length > 0) {
      lines.push('', `## ${s.healthHeading}`, '');
      for (const hc of detail.healthChecks) {
        lines.push(`- ${s.healthLine(hc.name, hc.areaCount)}`);
      }
    }

    if (detail.standups.length > 0) {
      lines.push('', `## ${s.standupHeading}`, '');
      for (const su of detail.standups) {
        lines.push(`- ${s.standupLine(su.name, su.openBlockersCount)}`);
      }
    }

    lines.push('', `## ${s.actionsHeading}`, '');
    if (detail.actionItems.length === 0) {
      lines.push(s.noneMarkdown);
    } else {
      for (const item of detail.actionItems) {
        const status = item.dropped ? s.dropped : item.done ? s.done : s.open;
        const box = item.done ? '[x]' : '[ ]';
        lines.push(`- ${box} ${item.title} _(${s.actionMeta(status, item.ownerName, item.dueDate, item.meetingName)})_`);
      }
    }

    return `${lines.join('\n')}\n`;
  }

  // ── Tracker sprint discovery ──────────────────────────────────────────────

  app.get<{ Querystring: { team?: string } }>('/api/sprints/trackers', async (request) => {
    const { organizationId } = request.org!;
    const teamId = await queryTeamOf(organizationId, request.query.team);
    const found = await trackersOf(organizationId, teamId);
    return found.map(({ provider, projectName }) => ({ provider, name: trackerNames[provider], projectName }));
  });

  app.get<{ Querystring: { team?: string; provider?: string; board?: string } }>(
    '/api/sprints/tracker-sprints',
    async (request): Promise<SprintListing> => {
      const { organizationId } = request.org!;
      const teamId = await queryTeamOf(organizationId, request.query.team);
      const provider = providerOf(request.query.provider);
      const scope = (await trackersOf(organizationId, teamId)).find((entry) => entry.provider === provider);
      if (!scope) fail(400, `This team has no ${trackerNames[provider]} default to read sprints from.`);
      const tracker = await connectedTracker(organizationId, provider);
      if (!tracker) fail(404, `${trackerNames[provider]} is not connected.`);
      return usingTracker(provider, () =>
        tracker.listSprints({ projectId: scope.projectId, boardId: request.query.board || null, includeClosed: true }),
      );
    },
  );

  // ── Sprint CRUD ───────────────────────────────────────────────────────────

  app.get<{ Querystring: { archived?: string; team?: string } }>(
    '/api/sprints',
    async (request): Promise<SprintSummaryRow[]> => {
      const { organizationId, user } = request.org!;
      const archived = request.query.archived === 'true';
      const team = teamFilter(sprints.teamId, organizationId, user.id, request.query.team);

      const [rawRows, orgCrypto] = await Promise.all([
        db
          .select({
            sprint: sprints,
            teamName: teams.name,
          })
          .from(sprints)
          .leftJoin(teams, eq(teams.id, sprints.teamId))
          .where(
            and(
              eq(sprints.organizationId, organizationId),
              archived ? isNotNull(sprints.archivedAt) : isNull(sprints.archivedAt),
              ...(team ? [team] : []),
            ),
          )
          .orderBy(desc(sprints.createdAt)),
        getOrgCrypto(organizationId),
      ]);
      const rows = rawRows.map(({ sprint, teamName }) => ({
        sprint: sprintsCodec.decrypt(orgCrypto, sprint),
        teamName: teamName !== null ? teamsCodec.decrypt(orgCrypto, { name: teamName }).name : null,
      }));

      const sprintIds = rows.map((r) => r.sprint.id);
      if (sprintIds.length === 0) return [];

      const ceremoniesBySprint = new Map<string, number>();
      const bump = (id: string | null, n: number) => {
        if (id) ceremoniesBySprint.set(id, (ceremoniesBySprint.get(id) ?? 0) + n);
      };

      const [capC, planC, refC, suC, revRows, retroRows, hcRows] = await Promise.all([
        db
          .select({ sid: capacityPlans.hubSprintId, count: sql<number>`count(*)::int` })
          .from(capacityPlans)
          .where(inArray(capacityPlans.hubSprintId, sprintIds))
          .groupBy(capacityPlans.hubSprintId),
        db
          .select({ sid: planningSessions.sprintId, count: sql<number>`count(*)::int` })
          .from(planningSessions)
          .where(inArray(planningSessions.sprintId, sprintIds))
          .groupBy(planningSessions.sprintId),
        db
          .select({ sid: refinements.sprintId, count: sql<number>`count(*)::int` })
          .from(refinements)
          .where(inArray(refinements.sprintId, sprintIds))
          .groupBy(refinements.sprintId),
        db
          .select({ sid: standups.sprintId, count: sql<number>`count(*)::int` })
          .from(standups)
          .where(inArray(standups.sprintId, sprintIds))
          .groupBy(standups.sprintId),
        db
          .select({ id: sprintReviews.id, sid: sprintReviews.hubSprintId, goalOutcome: sprintReviews.goalOutcome })
          .from(sprintReviews)
          .where(inArray(sprintReviews.hubSprintId, sprintIds))
          .orderBy(desc(sprintReviews.createdAt)),
        db
          .select({ id: retrospectives.id, sid: retrospectives.sprintId })
          .from(retrospectives)
          .where(
            and(
              inArray(retrospectives.sprintId, sprintIds),
              privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, organizationId, user.id),
            ),
          ),
        db
          .select({ id: healthChecks.id, sid: healthChecks.sprintId })
          .from(healthChecks)
          .where(
            and(
              inArray(healthChecks.sprintId, sprintIds),
              privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, organizationId, user.id),
            ),
          ),
      ]);

      for (const r of capC) bump(r.sid, r.count);
      for (const r of planC) bump(r.sid, r.count);
      for (const r of refC) bump(r.sid, r.count);
      for (const r of suC) bump(r.sid, r.count);
      const outcomeBySprint = new Map<string, (typeof revRows)[number]['goalOutcome']>();
      for (const r of revRows) {
        bump(r.sid, 1);
        if (r.sid && r.goalOutcome && !outcomeBySprint.has(r.sid)) outcomeBySprint.set(r.sid, r.goalOutcome);
      }
      for (const r of retroRows) bump(r.sid, 1);
      for (const r of hcRows) bump(r.sid, 1);

      const openActionsBySprint = new Map<string, number>();
      const bumpActions = (id: string | null, n: number) => {
        if (id) openActionsBySprint.set(id, (openActionsBySprint.get(id) ?? 0) + n);
      };

      const visibleRetroIds = retroRows.map((r) => r.id);
      const visibleHealthIds = hcRows.map((h) => h.id);
      const reviewIds = revRows.map((r) => r.id);

      const [retroAct, revAct, hcAct, suAct] = await Promise.all([
        visibleRetroIds.length > 0
          ? db
              .select({ sid: retrospectives.sprintId, count: sql<number>`count(*)::int` })
              .from(retrospectiveActions)
              .innerJoin(retrospectives, eq(retrospectives.id, retrospectiveActions.retrospectiveId))
              .where(
                and(
                  inArray(retrospectiveActions.retrospectiveId, visibleRetroIds),
                  isNull(retrospectiveActions.doneAt),
                  isNull(retrospectiveActions.droppedAt),
                ),
              )
              .groupBy(retrospectives.sprintId)
          : [],
        reviewIds.length > 0
          ? db
              .select({ sid: sprintReviews.hubSprintId, count: sql<number>`count(*)::int` })
              .from(sprintReviewActions)
              .innerJoin(sprintReviews, eq(sprintReviews.id, sprintReviewActions.sprintReviewId))
              .where(
                and(
                  inArray(sprintReviewActions.sprintReviewId, reviewIds),
                  isNull(sprintReviewActions.doneAt),
                  isNull(sprintReviewActions.droppedAt),
                ),
              )
              .groupBy(sprintReviews.hubSprintId)
          : [],
        visibleHealthIds.length > 0
          ? db
              .select({ sid: healthChecks.sprintId, count: sql<number>`count(*)::int` })
              .from(healthCheckActions)
              .innerJoin(healthChecks, eq(healthChecks.id, healthCheckActions.healthCheckId))
              .where(
                and(
                  inArray(healthCheckActions.healthCheckId, visibleHealthIds),
                  isNull(healthCheckActions.doneAt),
                  isNull(healthCheckActions.droppedAt),
                ),
              )
              .groupBy(healthChecks.sprintId)
          : [],
        db
          .select({ sid: standups.sprintId, count: sql<number>`count(*)::int` })
          .from(standupActions)
          .innerJoin(standups, eq(standups.id, standupActions.standupId))
          .leftJoin(standupActionDetails, eq(standupActionDetails.actionId, standupActions.id))
          .where(
            and(
              inArray(standups.sprintId, sprintIds),
              isNull(standupActions.doneAt),
              isNull(standupActionDetails.droppedAt),
            ),
          )
          .groupBy(standups.sprintId),
      ]);

      for (const a of retroAct) bumpActions(a.sid, a.count);
      for (const a of revAct) bumpActions(a.sid, a.count);
      for (const a of hcAct) bumpActions(a.sid, a.count);
      for (const a of suAct) bumpActions(a.sid, a.count);

      return rows.map(({ sprint, teamName }) => ({
        id: sprint.id,
        name: sprint.name,
        goal: sprint.goal,
        status: sprint.status,
        startDate: sprint.startDate,
        endDate: sprint.endDate,
        teamId: sprint.teamId,
        teamName: teamName ?? null,
        tracker:
          sprint.provider && sprint.externalSprintId
            ? {
                provider: sprint.provider,
                sprintId: sprint.externalSprintId,
                boardId: sprint.boardId,
                name: sprint.externalSprintName ?? sprint.externalSprintId,
              }
            : null,
        goalOutcome: outcomeBySprint.get(sprint.id) ?? null,
        ceremoniesCount: ceremoniesBySprint.get(sprint.id) ?? 0,
        openActionsCount: openActionsBySprint.get(sprint.id) ?? 0,
        archivedAt: sprint.archivedAt ? sprint.archivedAt.toISOString() : null,
        createdAt: sprint.createdAt.toISOString(),
      }));
    },
  );

  app.post('/api/sprints', async (request) => {
    const { organizationId, user } = request.org!;
    const body = validate(createSprintSchema, request.body);
    const teamId = await chosenTeam(organizationId, { teamId: body.teamId });

    const orgCrypto = await getOrgCrypto(organizationId);
    const [created] = await db
      .insert(sprints)
      .values(
        sprintsCodec.encrypt(orgCrypto, {
          organizationId,
          teamId,
          name: body.name,
          goal: body.goal ?? '',
          status: body.status ?? 'active',
          startDate: body.startDate ?? null,
          endDate: body.endDate ?? null,
          provider: body.tracker?.provider ?? null,
          externalSprintId: body.tracker?.sprintId ?? null,
          boardId: body.tracker?.boardId ?? null,
          externalSprintName: body.tracker?.name ?? null,
          createdBy: user.id,
        }),
      )
      .returning({ id: sprints.id });

    if (body.tracker) {
      const sprintKey = `${body.tracker.provider}:${body.tracker.sprintId}`;
      await db
        .update(capacityPlans)
        .set({ hubSprintId: created!.id })
        .where(
          and(
            eq(capacityPlans.organizationId, organizationId),
            teamId ? eq(capacityPlans.teamId, teamId) : isNull(capacityPlans.teamId),
            eq(capacityPlans.sprintKey, sprintKey),
            isNull(capacityPlans.hubSprintId),
          ),
        );
    }

    return { id: created!.id };
  });

  app.get<{ Params: { id: string } }>('/api/sprints/:id', async (request): Promise<SprintDetail> => {
    const { organizationId, user } = request.org!;
    return loadSprintDetail(organizationId, user.id, request.params.id);
  });

  app.put<{ Params: { id: string } }>('/api/sprints/:id', async (request, reply) => {
    const { organizationId } = request.org!;
    const { sprint } = await requireSprint(organizationId, request.params.id);
    if (sprint.archivedAt) fail(409, 'Restore this sprint before editing it.');
    const body = validate(updateSprintSchema, request.body);

    const nextStart = body.startDate !== undefined ? body.startDate : sprint.startDate;
    const nextEnd = body.endDate !== undefined ? body.endDate : sprint.endDate;
    if (nextStart && nextEnd && nextStart > nextEnd) {
      fail(400, 'End date must be on or after the start date.');
    }

    const teamId = body.teamId !== undefined ? await chosenTeam(organizationId, { teamId: body.teamId }) : sprint.teamId;

    const orgCrypto = await getOrgCrypto(organizationId);
    await db
      .update(sprints)
      .set(
        sprintsCodec.encrypt(orgCrypto, {
          ...(body.name !== undefined && { name: body.name }),
          ...(body.goal !== undefined && { goal: body.goal }),
          ...(body.status !== undefined && { status: body.status }),
          ...(body.startDate !== undefined && { startDate: body.startDate }),
          ...(body.endDate !== undefined && { endDate: body.endDate }),
          ...(body.teamId !== undefined && { teamId }),
          ...(body.tracker !== undefined && {
            provider: body.tracker?.provider ?? null,
            externalSprintId: body.tracker?.sprintId ?? null,
            boardId: body.tracker?.boardId ?? null,
            externalSprintName: body.tracker?.name ?? null,
          }),
          updatedAt: new Date(),
        }),
      )
      .where(eq(sprints.id, sprint.id));

    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprints/:id/archive', async (request, reply) => {
    const { organizationId } = request.org!;
    const { sprint } = await requireSprint(organizationId, request.params.id);
    await db
      .update(sprints)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(eq(sprints.id, sprint.id));
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprints/:id/restore', async (request, reply) => {
    const { organizationId } = request.org!;
    const { sprint } = await requireSprint(organizationId, request.params.id);
    await db
      .update(sprints)
      .set({ archivedAt: null, updatedAt: new Date() })
      .where(eq(sprints.id, sprint.id));
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>('/api/sprints/:id', async (request, reply) => {
    const { organizationId } = request.org!;
    const { sprint } = await requireSprint(organizationId, request.params.id);
    await db.delete(sprints).where(eq(sprints.id, sprint.id));
    return reply.code(204).send();
  });

  // ── Start a ceremony directly from a sprint ───────────────────────────────

  app.post<{ Params: { id: string } }>('/api/sprints/:id/ceremonies/start', async (request) => {
    const { organizationId } = request.org!;
    const { sprint } = await requireSprint(organizationId, request.params.id);
    if (sprint.archivedAt) fail(409, 'Restore this sprint before starting a ceremony.');
    const body = validate(startSprintCeremonySchema, request.body);
    const kind: SprintCeremonyKind = body.kind;

    const headers = Object.fromEntries(
      ASKER_HEADERS.flatMap((name) => (request.headers[name] ? [[name, request.headers[name]]] : [])),
    );

    const defaultNames: Record<SprintCeremonyKind, string> = {
      capacity: sprint.name,
      planning: `${sprint.name} – Planning`,
      refinement: `${sprint.name} – Refinement`,
      standup: `${sprint.name} – Stand-up`,
      'sprint-review': `${sprint.name} – Review`,
      retrospective: `${sprint.name} – Retrospective`,
      'health-check': `${sprint.name} – Health check`,
    };
    const name = body.name ?? defaultNames[kind];

    if (kind === 'capacity') {
      const today = new Date();
      const sprintChoice =
        sprint.provider && sprint.externalSprintId && sprint.teamId
          ? {
              kind: 'tracker' as const,
              provider: sprint.provider,
              sprintId: sprint.externalSprintId,
              boardId: sprint.boardId,
              name: sprint.externalSprintName ?? sprint.name,
              startDate: sprint.startDate,
              endDate: sprint.endDate,
            }
          : {
              kind: 'dates' as const,
              name,
              startDate: sprint.startDate ?? isoDate(today),
              endDate: sprint.endDate ?? addDaysIso(today, 13),
            };
      const res = await app.inject({
        method: 'POST',
        url: '/api/capacity/plans',
        headers,
        remoteAddress: request.ip,
        payload: { teamId: sprint.teamId, sprint: sprintChoice },
      });
      const json = res.json() as { id?: string; error?: string; message?: string };
      if (res.statusCode >= 400 || !json.id) {
        fail(res.statusCode, json.message ?? json.error ?? 'Could not create capacity plan.');
      }
      await db
        .update(capacityPlans)
        .set({ hubSprintId: sprint.id })
        .where(and(eq(capacityPlans.id, json.id), eq(capacityPlans.organizationId, organizationId)));
      return { id: json.id, path: `/capacity/${json.id}` };
    }

    const routeMap: Record<Exclude<SprintCeremonyKind, 'capacity'>, { url: string; payload: object; pathPrefix: string }> = {
      planning: {
        url: '/api/planning/sessions',
        payload: { name, teamId: sprint.teamId },
        pathPrefix: '/planning',
      },
      refinement: {
        url: '/api/refinements',
        payload: { name, teamId: sprint.teamId },
        pathPrefix: '/refinement',
      },
      standup: {
        url: '/api/standups',
        payload: { name, teamId: sprint.teamId },
        pathPrefix: '/standups',
      },
      'sprint-review': {
        url: '/api/sprint-reviews',
        payload: {
          name,
          teamId: sprint.teamId,
          sprintGoal: sprint.goal,
          ...(sprint.provider && sprint.externalSprintId
            ? {
                sprint: {
                  provider: sprint.provider,
                  sprintId: sprint.externalSprintId,
                  boardId: sprint.boardId,
                  sprintName: sprint.externalSprintName ?? sprint.name,
                },
              }
            : {}),
        },
        pathPrefix: '/sprint-reviews',
      },
      retrospective: {
        url: '/api/retrospectives',
        payload: { name, teamId: sprint.teamId },
        pathPrefix: '/retrospectives',
      },
      'health-check': {
        url: '/api/health-checks',
        payload: { name, teamId: sprint.teamId },
        pathPrefix: '/health-checks',
      },
    };

    const target = routeMap[kind];
    const res = await app.inject({
      method: 'POST',
      url: target.url,
      headers,
      remoteAddress: request.ip,
      payload: target.payload,
    });
    const json = res.json() as { id?: string; error?: string; message?: string };
    if (res.statusCode >= 400 || !json.id) {
      fail(res.statusCode, json.message ?? json.error ?? 'Could not start ceremony.');
    }

    await setCeremonySprint(organizationId, kind, json.id, sprint.id);
    await db.update(sprints).set({ updatedAt: new Date() }).where(eq(sprints.id, sprint.id));
    return { id: json.id, path: `${target.pathPrefix}/${json.id}` };
  });

  async function setCeremonySprint(
    organizationId: string,
    kind: SprintCeremonyKind,
    meetingId: string,
    sprintId: string | null,
  ) {
    switch (kind) {
      case 'capacity':
        await db
          .update(capacityPlans)
          .set({ hubSprintId: sprintId })
          .where(and(eq(capacityPlans.id, meetingId), eq(capacityPlans.organizationId, organizationId)));
        return;
      case 'planning':
        await db
          .update(planningSessions)
          .set({ sprintId })
          .where(and(eq(planningSessions.id, meetingId), eq(planningSessions.organizationId, organizationId)));
        return;
      case 'refinement':
        await db
          .update(refinements)
          .set({ sprintId })
          .where(and(eq(refinements.id, meetingId), eq(refinements.organizationId, organizationId)));
        return;
      case 'standup':
        await db
          .update(standups)
          .set({ sprintId })
          .where(and(eq(standups.id, meetingId), eq(standups.organizationId, organizationId)));
        return;
      case 'sprint-review':
        await db
          .update(sprintReviews)
          .set({ hubSprintId: sprintId })
          .where(and(eq(sprintReviews.id, meetingId), eq(sprintReviews.organizationId, organizationId)));
        return;
      case 'retrospective':
        await db
          .update(retrospectives)
          .set({ sprintId })
          .where(and(eq(retrospectives.id, meetingId), eq(retrospectives.organizationId, organizationId)));
        return;
      case 'health-check':
        await db
          .update(healthChecks)
          .set({ sprintId })
          .where(and(eq(healthChecks.id, meetingId), eq(healthChecks.organizationId, organizationId)));
        return;
    }
  }

  // ── Link / unlink existing meetings ───────────────────────────────────────

  app.get<{ Params: { id: string }; Querystring: { kind?: string } }>(
    '/api/sprints/:id/linkable',
    async (request): Promise<SprintLinkableMeeting[]> => {
      const { organizationId, user } = request.org!;
      const { sprint } = await requireSprint(organizationId, request.params.id);
      const parsedKind = startSprintCeremonySchema.shape.kind.safeParse(request.query.kind);
      if (!parsedKind.success) fail(400, 'Choose a ceremony type.');
      const kind = parsedKind.data;

      const teamMatch = (col: PgColumn) => (sprint.teamId ? eq(col, sprint.teamId) : isNull(col));

      const loadRows = async () => {
        switch (kind) {
          case 'capacity':
            return db
              .select({
                id: capacityPlans.id,
                name: capacityPlans.name,
                createdAt: capacityPlans.createdAt,
                currentSprintId: capacityPlans.hubSprintId,
                currentSprintName: sprints.name,
              })
              .from(capacityPlans)
              .leftJoin(sprints, eq(sprints.id, capacityPlans.hubSprintId))
              .where(and(eq(capacityPlans.organizationId, organizationId), teamMatch(capacityPlans.teamId)))
              .orderBy(desc(capacityPlans.updatedAt))
              .limit(50);
          case 'planning':
            return db
              .select({
                id: planningSessions.id,
                name: planningSessions.name,
                createdAt: planningSessions.createdAt,
                currentSprintId: planningSessions.sprintId,
                currentSprintName: sprints.name,
              })
              .from(planningSessions)
              .leftJoin(sprints, eq(sprints.id, planningSessions.sprintId))
              .where(and(eq(planningSessions.organizationId, organizationId), teamMatch(planningSessions.teamId)))
              .orderBy(desc(planningSessions.createdAt))
              .limit(50);
          case 'refinement':
            return db
              .select({
                id: refinements.id,
                name: refinements.name,
                createdAt: refinements.createdAt,
                currentSprintId: refinements.sprintId,
                currentSprintName: sprints.name,
              })
              .from(refinements)
              .leftJoin(sprints, eq(sprints.id, refinements.sprintId))
              .where(and(eq(refinements.organizationId, organizationId), teamMatch(refinements.teamId)))
              .orderBy(desc(refinements.createdAt))
              .limit(50);
          case 'standup':
            return db
              .select({
                id: standups.id,
                name: standups.name,
                createdAt: standups.createdAt,
                currentSprintId: standups.sprintId,
                currentSprintName: sprints.name,
              })
              .from(standups)
              .leftJoin(sprints, eq(sprints.id, standups.sprintId))
              .where(and(eq(standups.organizationId, organizationId), teamMatch(standups.teamId)))
              .orderBy(desc(standups.createdAt))
              .limit(50);
          case 'sprint-review':
            return db
              .select({
                id: sprintReviews.id,
                name: sprintReviews.name,
                createdAt: sprintReviews.createdAt,
                currentSprintId: sprintReviews.hubSprintId,
                currentSprintName: sprints.name,
              })
              .from(sprintReviews)
              .leftJoin(sprints, eq(sprints.id, sprintReviews.hubSprintId))
              .where(and(eq(sprintReviews.organizationId, organizationId), teamMatch(sprintReviews.teamId)))
              .orderBy(desc(sprintReviews.createdAt))
              .limit(50);
          case 'retrospective':
            return db
              .select({
                id: retrospectives.id,
                name: retrospectives.name,
                createdAt: retrospectives.createdAt,
                currentSprintId: retrospectives.sprintId,
                currentSprintName: sprints.name,
              })
              .from(retrospectives)
              .leftJoin(sprints, eq(sprints.id, retrospectives.sprintId))
              .where(
                and(
                  eq(retrospectives.organizationId, organizationId),
                  teamMatch(retrospectives.teamId),
                  privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, organizationId, user.id),
                ),
              )
              .orderBy(desc(retrospectives.createdAt))
              .limit(50);
          case 'health-check':
            return db
              .select({
                id: healthChecks.id,
                name: healthChecks.name,
                createdAt: healthChecks.createdAt,
                currentSprintId: healthChecks.sprintId,
                currentSprintName: sprints.name,
              })
              .from(healthChecks)
              .leftJoin(sprints, eq(sprints.id, healthChecks.sprintId))
              .where(
                and(
                  eq(healthChecks.organizationId, organizationId),
                  teamMatch(healthChecks.teamId),
                  privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, organizationId, user.id),
                ),
              )
              .orderBy(desc(healthChecks.createdAt))
              .limit(50);
        }
      };

      const [rows, orgCrypto] = await Promise.all([loadRows(), getOrgCrypto(organizationId)]);
      const kindCodec = {
        capacity: capacityPlansCodec,
        planning: planningSessionsCodec,
        refinement: refinementsCodec,
        standup: standupsCodec,
        'sprint-review': sprintReviewsCodec,
        retrospective: retrospectivesCodec,
        'health-check': healthChecksCodec,
      }[kind];
      return rows
        .filter((row) => row.currentSprintId !== sprint.id)
        .map((row) => ({
          id: row.id,
          name: kindCodec.decrypt(orgCrypto, { name: row.name }).name,
          createdAt: row.createdAt.toISOString(),
          currentSprintId: row.currentSprintId,
          currentSprintName:
            row.currentSprintName !== null
              ? sprintsCodec.decrypt(orgCrypto, { name: row.currentSprintName }).name
              : null,
        }));
    },
  );

  app.post<{ Params: { id: string } }>('/api/sprints/:id/ceremonies/link', async (request, reply) => {
    const { organizationId, user } = request.org!;
    const { sprint } = await requireSprint(organizationId, request.params.id);
    if (sprint.archivedAt) fail(409, 'Restore this sprint before linking meetings.');
    const { kind, meetingId } = validate(linkSprintCeremonySchema, request.body);

    const verify = async (): Promise<boolean> => {
      switch (kind) {
        case 'capacity': {
          const [row] = await db
            .select({ id: capacityPlans.id })
            .from(capacityPlans)
            .where(and(eq(capacityPlans.id, meetingId), eq(capacityPlans.organizationId, organizationId)));
          return Boolean(row);
        }
        case 'planning': {
          const [row] = await db
            .select({ id: planningSessions.id })
            .from(planningSessions)
            .where(and(eq(planningSessions.id, meetingId), eq(planningSessions.organizationId, organizationId)));
          return Boolean(row);
        }
        case 'refinement': {
          const [row] = await db
            .select({ id: refinements.id })
            .from(refinements)
            .where(and(eq(refinements.id, meetingId), eq(refinements.organizationId, organizationId)));
          return Boolean(row);
        }
        case 'standup': {
          const [row] = await db
            .select({ id: standups.id })
            .from(standups)
            .where(and(eq(standups.id, meetingId), eq(standups.organizationId, organizationId)));
          return Boolean(row);
        }
        case 'sprint-review': {
          const [row] = await db
            .select({ id: sprintReviews.id })
            .from(sprintReviews)
            .where(and(eq(sprintReviews.id, meetingId), eq(sprintReviews.organizationId, organizationId)));
          return Boolean(row);
        }
        case 'retrospective': {
          const [row] = await db
            .select({ teamId: retrospectives.teamId, isPrivate: retrospectives.isPrivate })
            .from(retrospectives)
            .where(and(eq(retrospectives.id, meetingId), eq(retrospectives.organizationId, organizationId)));
          if (!row) return false;
          return canAccessPrivateMeeting(organizationId, row, user.id);
        }
        case 'health-check': {
          const [row] = await db
            .select({ teamId: healthChecks.teamId, isPrivate: healthChecks.isPrivate })
            .from(healthChecks)
            .where(and(eq(healthChecks.id, meetingId), eq(healthChecks.organizationId, organizationId)));
          if (!row) return false;
          return canAccessPrivateMeeting(organizationId, row, user.id);
        }
      }
      return false;
    };

    if (!(await verify())) fail(404, 'Meeting not found.');
    await setCeremonySprint(organizationId, kind, meetingId, sprint.id);
    await db.update(sprints).set({ updatedAt: new Date() }).where(eq(sprints.id, sprint.id));
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string; kind: string; meetingId: string } }>(
    '/api/sprints/:id/ceremonies/:kind/:meetingId',
    async (request, reply) => {
      const { organizationId } = request.org!;
      const { sprint } = await requireSprint(organizationId, request.params.id);
      if (sprint.archivedAt) fail(409, 'Restore this sprint before unlinking meetings.');
      const parsedKind = startSprintCeremonySchema.shape.kind.safeParse(request.params.kind);
      if (!parsedKind.success) fail(400, 'Choose a ceremony type.');
      requireUuid(request.params.meetingId);
      await setCeremonySprint(organizationId, parsedKind.data, request.params.meetingId, null);
      await db.update(sprints).set({ updatedAt: new Date() }).where(eq(sprints.id, sprint.id));
      return reply.code(204).send();
    },
  );

  // ── Combined Sprint digest (JSON/text + Markdown; PDF & Confluence auto-wired via summary.ts) ──

  app.get<{ Params: { id: string } }>(
    '/api/sprints/:id/summary',
    async (request: FastifyRequest<{ Params: { id: string } }>): Promise<SprintDigest> => {
      const { organizationId, user } = request.org!;
      const detail = await loadSprintDetail(organizationId, user.id, request.params.id);
      const highlights = await retroHighlightsFor(organizationId, user.id, detail.id);
      const templates = summaryTemplates(await requestLocale(request));
      return {
        id: detail.id,
        name: detail.name,
        text: buildDigestText(detail, highlights, templates),
      };
    },
  );

  app.get<{ Params: { id: string } }>('/api/sprints/:id/summary.md', async (request, reply) => {
    const { organizationId, user } = request.org!;
    const detail = await loadSprintDetail(organizationId, user.id, request.params.id);
    const highlights = await retroHighlightsFor(organizationId, user.id, detail.id);
    const templates = summaryTemplates(await requestLocale(request));
    const markdown = buildDigestMarkdown(detail, highlights, templates);
    const file = `${fileNameOf(detail.name, 'sprint')}-sprint-digest.md`;
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', attachment(file))
      .send(markdown);
  });
};
