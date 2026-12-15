import {
  addCapacityStoriesSchema,
  availabilitySchema,
  averageVelocity,
  calculateCapacity,
  capacitySettingsSchema,
  daysBetween,
  MAX_CAPACITY_DAYS,
  openCapacitySchema,
  trackerNames,
  TRACKERS,
  VELOCITY_SPRINTS,
  workingDaysBetween,
  type CapacityAddResult,
  type CapacityPerson,
  type CapacitySession,
  type CapacitySessionStory,
  type CapacityState,
  type CapacitySummary,
  type CapacityTrackerData,
  type SprintChoice,
  type SprintListing,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  confidenceVoteSummaryLines,
  confidenceVoteSummaryMarkdownLines,
  loadConfidenceVotePreview,
  loadConfidenceVoteSummaryData,
} from './confidence-votes.ts';
import { db } from './db/client.ts';
import {
  capacityAdditions,
  capacityAvailability,
  capacityPlans,
  members,
  planningSessions,
  planningStories,
  teamMembers,
  teams,
  trackerConnections,
  users,
} from './db/schema.ts';
import { fail } from './http.ts';
import type { SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { admitConnection } from './live-limits.ts';
import { attachment } from './pdf.ts';
import { fileNameOf } from './summary.ts';
import {
  capacityAdditionsCodec,
  capacityPlansCodec,
  planningSessionsCodec,
  planningStoriesCodec,
  teamsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { teamTrackerDefault } from './team-settings.ts';
import { connectedTracker, usingTracker } from './trackers/index.ts';

type Plan = typeof capacityPlans.$inferSelect;

const isUuid = (value: string) => z.uuid().safeParse(value).success;

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/** How many planning sessions are offered to add stories from. */
const SESSIONS_LISTED = 50;

/** How many earlier plans are listed on the page. */
const PLANS_LISTED = 10;

/**
 * Whether a connection can change things in the tracker: one with a pasted
 * token can (if the token allows it), one made with OAuth once it was
 * connected with write access. The same rule the tracker routes use.
 */
const canWrite = (connection: { method: 'token' | 'oauth'; oauthWrite: boolean }) =>
  connection.method === 'token' || connection.oauthWrite;

/** The dates of a plan are a real range of days that is not absurdly long. */
function checkDates(startDate: string | null, endDate: string | null) {
  if (!startDate && !endDate) return;
  if (!startDate || !endDate) fail(400, 'Enter both a start and an end date.');
  if (endDate < startDate) fail(400, 'The end date cannot be before the start date.');
  if (daysBetween(startDate, endDate) > MAX_CAPACITY_DAYS) {
    fail(400, `A plan can cover ${MAX_CAPACITY_DAYS} days at the most.`);
  }
}

/** What makes a sprint the same sprint, so that opening it again finds its plan. */
const sprintKeyOf = (sprint: SprintChoice) =>
  sprint.kind === 'dates'
    ? `dates:${sprint.startDate}:${sprint.endDate}`
    : `${sprint.provider}:${sprint.sprintId}`;

/**
 * Capacity planning: how much a team can take on in a sprint, from who is away
 * and what the team got done in its last few sprints. A plan belongs to a team
 * (or to the whole organisation) and one sprint, and the people of the team
 * fill it in together, live.
 */
export const capacityRoutes: FastifyPluginAsync<{ pubsub: PubSub }> = async (app, { pubsub }) => {
  // Everything here needs a signed-in member of an organisation.
  app.addHook('preValidation', app.requireOrg);

  const channelFor = (organizationId: string, planId: string) => `org:${organizationId}:capacity:${planId}`;

  /** The team in this organisation, or a 400. Another organisation's team is never found. */
  async function requireTeam(organizationId: string, teamId: string) {
    const [team] = isUuid(teamId)
      ? await db
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(and(eq(teams.id, teamId), eq(teams.organizationId, organizationId)))
      : [];
    return team ?? fail(400, 'That team does not exist.');
  }

  /** The team a request is about: its id, or null for the whole organisation. */
  async function teamOf(organizationId: string, value: string | undefined) {
    if (!value || value === 'organisation') return null;
    return (await requireTeam(organizationId, value)).id;
  }

  /** The plan, if it is in this organisation. */
  async function findPlan(organizationId: string, id: string) {
    if (!isUuid(id)) return undefined;
    const [plan] = await db
      .select()
      .from(capacityPlans)
      .where(and(eq(capacityPlans.id, id), eq(capacityPlans.organizationId, organizationId)));
    if (!plan) return undefined;
    const orgCrypto = await getOrgCrypto(organizationId);
    return capacityPlansCodec.decrypt(orgCrypto, plan);
  }

  const requirePlan = async (organizationId: string, id: string) =>
    (await findPlan(organizationId, id)) ?? fail(404, 'Plan not found.');

  /** What the viewer is to the plan's team. The whole organisation counts as the team of an organisation-wide plan. */
  async function standing(plan: Plan, userId: string, role: string) {
    const [membership] = plan.teamId
      ? await db
          .select({ role: teamMembers.role })
          .from(teamMembers)
          .where(and(eq(teamMembers.teamId, plan.teamId), eq(teamMembers.userId, userId)))
      : [];
    const inTeam = plan.teamId === null || Boolean(membership);
    return {
      inTeam,
      /** May change every row. */
      editsAll: isAdmin(role) || membership?.role === 'admin',
      /** May change the dates and velocities, and add stories. */
      editsSettings: isAdmin(role) || inTeam,
    };
  }

  /** Whoever the plan is for, by name. */
  async function peopleOf(plan: Plan) {
    const rows = plan.teamId
      ? await db
          .select({ userId: users.id, name: users.name })
          .from(teamMembers)
          .innerJoin(
            members,
            and(eq(members.organizationId, teamMembers.organizationId), eq(members.userId, teamMembers.userId)),
          )
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(eq(teamMembers.teamId, plan.teamId))
          .orderBy(asc(users.name), asc(users.id))
      : await db
          .select({ userId: users.id, name: users.name })
          .from(members)
          .innerJoin(users, eq(users.id, members.userId))
          .where(eq(members.organizationId, plan.organizationId))
          .orderBy(asc(users.name), asc(users.id));
    return rows;
  }

  /** The organisation's connection to the plan's tracker, if there is one. */
  async function connectionFor(plan: Plan) {
    if (!plan.provider) return undefined;
    const [connection] = await db
      .select({ method: trackerConnections.method, oauthWrite: trackerConnections.oauthWrite })
      .from(trackerConnections)
      .where(
        and(eq(trackerConnections.organizationId, plan.organizationId), eq(trackerConnections.provider, plan.provider)),
      );
    return connection;
  }

  /** The plan as one person sees it. */
  async function stateOf(plan: Plan, userId: string, role: string): Promise<CapacityState> {
    const viewer = await standing(plan, userId, role);
    const people = await peopleOf(plan);
    const saved = await db.select().from(capacityAvailability).where(eq(capacityAvailability.planId, plan.id));
    const rows = people.map(
      (person): CapacityPerson => {
        const own = saved.find((row) => row.userId === person.userId);
        return {
          userId: person.userId,
          name: person.name,
          daysAway: own?.daysAway ?? 0,
          percent: own?.percent ?? 100,
          canEdit: viewer.editsAll || person.userId === userId,
        };
      },
    );
    const orgCrypto = await getOrgCrypto(plan.organizationId);
    const [rawTeam] = plan.teamId
      ? await db.select({ name: teams.name }).from(teams).where(eq(teams.id, plan.teamId))
      : [];
    const team = rawTeam ? teamsCodec.decrypt(orgCrypto, rawTeam) : undefined;
    const added = capacityAdditionsCodec.decryptAll(
      orgCrypto,
      await db
        .select()
        .from(capacityAdditions)
        .where(eq(capacityAdditions.planId, plan.id))
        .orderBy(asc(capacityAdditions.addedAt), asc(capacityAdditions.id)),
    );
    const connection = await connectionFor(plan);
    return {
      id: plan.id,
      teamId: plan.teamId,
      teamName: team?.name ?? null,
      kind: plan.kind,
      provider: plan.provider,
      sprintId: plan.sprintId,
      boardId: plan.boardId,
      name: plan.name,
      startDate: plan.startDate,
      endDate: plan.endDate,
      workingDays:
        plan.startDate && plan.endDate ? workingDaysBetween(plan.startDate, plan.endDate) : null,
      people: rows,
      velocityOverrides: plan.velocityOverrides,
      manualVelocity: plan.manualVelocity,
      canEditSettings: viewer.editsSettings,
      canAddStories:
        viewer.editsSettings && plan.kind === 'tracker' && connection !== undefined && canWrite(connection),
      added: added.map((row) => ({
        key: row.externalKey,
        title: row.title,
        estimate: row.estimate,
        addedAt: row.addedAt.toISOString(),
      })),
      confidenceVote: await loadConfidenceVotePreview({ capacityPlanId: plan.id }),
    };
  }

  /** Tells everyone who has the plan open that it changed, and records that it did. */
  async function changed(plan: Plan) {
    await db.update(capacityPlans).set({ updatedAt: new Date() }).where(eq(capacityPlans.id, plan.id));
    pubsub.publish(channelFor(plan.organizationId, plan.id), 'changed');
  }

  // ── Choosing the sprint ───────────────────────────────────────────────────

  /** The trackers a team can read sprints from: those it has a default in and the organisation has connected. */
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

  const providerOf = (value: string | undefined) =>
    TRACKERS.find((provider) => provider === value) ?? fail(400, 'Choose a tracker.');

  // The trackers the team's sprints can come from. None for the whole
  // organisation, which has no tracker default, and for a team with none.
  app.get<{ Querystring: { team?: string } }>('/api/capacity/trackers', async (request) => {
    const { organizationId } = request.org!;
    const teamId = await teamOf(organizationId, request.query.team);
    const found = await trackersOf(organizationId, teamId);
    return found.map(({ provider, projectName }) => ({ provider, name: trackerNames[provider], projectName }));
  });

  // The sprints or cycles to choose from, through the team's tracker default.
  app.get<{ Querystring: { team?: string; provider?: string; board?: string } }>(
    '/api/capacity/sprints',
    async (request): Promise<SprintListing> => {
      const { organizationId } = request.org!;
      const teamId = await teamOf(organizationId, request.query.team);
      const provider = providerOf(request.query.provider);
      const scope = (await trackersOf(organizationId, teamId)).find((entry) => entry.provider === provider);
      if (!scope) fail(400, `This team has no ${trackerNames[provider]} default to read sprints from.`);
      const tracker = await connectedTracker(organizationId, provider);
      if (!tracker) fail(404, `${trackerNames[provider]} is not connected.`);
      return usingTracker(provider, () =>
        tracker.listSprints({ projectId: scope.projectId, boardId: request.query.board || null }),
      );
    },
  );

  // The plans made lately for the team, newest change first.
  app.get<{ Querystring: { team?: string } }>('/api/capacity/plans', async (request) => {
    const { organizationId } = request.org!;
    const teamId = await teamOf(organizationId, request.query.team);
    const [rawRows, orgCrypto] = await Promise.all([
      db
        .select({
          id: capacityPlans.id,
          name: capacityPlans.name,
          startDate: capacityPlans.startDate,
          endDate: capacityPlans.endDate,
          updatedAt: capacityPlans.updatedAt,
        })
        .from(capacityPlans)
        .where(
          and(
            eq(capacityPlans.organizationId, organizationId),
            teamId ? eq(capacityPlans.teamId, teamId) : isNull(capacityPlans.teamId),
          ),
        )
        .orderBy(desc(capacityPlans.updatedAt))
        .limit(PLANS_LISTED),
      getOrgCrypto(organizationId),
    ]);
    return capacityPlansCodec
      .decryptAll(orgCrypto, rawRows)
      .map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
  });

  // Opens the plan for a sprint (or a range of dates), starting it if there is
  // none yet, so reopening a sprint shows the same numbers.
  app.post('/api/capacity/plans', async (request): Promise<CapacityState> => {
    const { user, organizationId, role } = request.org!;
    const body = openCapacitySchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a sprint, or enter a start and an end date.');
    const { teamId, sprint } = body.data;
    if (teamId) await requireTeam(organizationId, teamId);
    checkDates(sprint.startDate, sprint.endDate);

    if (sprint.kind === 'tracker') {
      // Sprints are read through the team's tracker default, so a plan for one needs it.
      if (!teamId || !(await trackersOf(organizationId, teamId)).some((entry) => entry.provider === sprint.provider)) {
        fail(400, `This team has no ${trackerNames[sprint.provider]} default to read sprints from.`);
      }
      // Jira sprints are a board's, and Azure DevOps iterations a team's; Linear, GitHub and GitLab have neither.
      if ((sprint.provider === 'linear' || sprint.provider === 'github' || sprint.provider === 'gitlab') && sprint.boardId) {
        fail(400, `${trackerNames[sprint.provider]} has no boards.`);
      }
    }

    const details =
      sprint.kind === 'dates'
        ? {
            kind: 'dates' as const,
            provider: null,
            sprintId: null,
            boardId: null,
            name: `${sprint.startDate} to ${sprint.endDate}`,
          }
        : {
            kind: 'tracker' as const,
            provider: sprint.provider,
            sprintId: sprint.sprintId,
            boardId: sprint.boardId ?? null,
            name: sprint.name,
          };
    const sprintKey = sprintKeyOf(sprint);
    const where = and(
      eq(capacityPlans.organizationId, organizationId),
      teamId ? eq(capacityPlans.teamId, teamId) : isNull(capacityPlans.teamId),
      eq(capacityPlans.sprintKey, sprintKey),
    );

    const orgCrypto = await getOrgCrypto(organizationId);
    let [plan] = await db.select().from(capacityPlans).where(where);
    if (!plan) {
      // Two people opening the same sprint at once make one plan between them.
      await db
        .insert(capacityPlans)
        .values(
          capacityPlansCodec.encrypt(orgCrypto, {
            organizationId,
            teamId,
            sprintKey,
            ...details,
            startDate: sprint.startDate,
            endDate: sprint.endDate,
          }),
        )
        .onConflictDoNothing();
      [plan] = await db.select().from(capacityPlans).where(where);
    } else if (sprint.kind === 'tracker') {
      // The tracker is the authority on what the sprint is called and, until
      // someone types dates in, on when it runs.
      const [updated] = await db
        .update(capacityPlans)
        .set(
          capacityPlansCodec.encrypt(orgCrypto, {
            name: details.name,
            boardId: details.boardId,
            ...(plan.startDate === null && plan.endDate === null
              ? { startDate: sprint.startDate, endDate: sprint.endDate }
              : {}),
          }),
        )
        .where(eq(capacityPlans.id, plan.id))
        .returning();
      plan = updated;
    }
    if (!plan) fail(500, 'Could not open the plan.');
    return stateOf(capacityPlansCodec.decrypt(orgCrypto, plan), user.id, role);
  });

  // ── One plan ──────────────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>('/api/capacity/plans/:id', async (request) => {
    const { user, organizationId, role } = request.org!;
    return stateOf(await requirePlan(organizationId, request.params.id), user.id, role);
  });

  /** Builds a capacity plan's summary (text, Markdown, and structured data), including its confidence vote. */
  async function loadCapacitySummary(
    plan: Plan,
    userId: string,
    role: string,
    templates: SummaryTemplates,
  ): Promise<CapacitySummary> {
    const state = await stateOf(plan, userId, role);
    const confidenceVote = await loadConfidenceVoteSummaryData({ capacityPlanId: plan.id });
    const velocity = state.manualVelocity ?? averageVelocity(state.velocityOverrides);
    const calculated =
      state.workingDays !== null
        ? calculateCapacity({
            workingDays: state.workingDays,
            people: state.people.map(({ daysAway, percent }) => ({ daysAway, percent })),
            velocity,
          })
        : null;

    const c = templates.capacity;
    const textLines: string[] = [c.title(state.name), ''];
    const mdLines: string[] = [`# ${c.title(state.name)}`, ''];

    textLines.push(c.availabilityHeading);
    mdLines.push(`## ${c.availabilityHeading}`, '');

    if (state.startDate && state.endDate && state.workingDays !== null) {
      const dates = c.dates(state.startDate, state.endDate, state.workingDays);
      textLines.push(`• ${dates}`);
      mdLines.push(`- ${dates}`);
    } else {
      textLines.push(`• ${c.noDates}`);
      mdLines.push(`- ${c.noDates}`);
    }

    if (calculated && calculated.percent !== null) {
      const av = c.availabilityLine(
        templates.number(calculated.availableDays),
        templates.number(calculated.fullDays),
        templates.number(calculated.percent),
      );
      textLines.push(`• ${av}`);
      mdLines.push(`- ${av}`);
    }
    if (velocity !== null) {
      const vel = c.velocityLine(templates.number(velocity));
      textLines.push(`• ${vel}`);
      mdLines.push(`- ${vel}`);
    }
    if (calculated?.points !== null && calculated?.points !== undefined) {
      const pts = c.capacityPointsLine(templates.number(calculated.points));
      textLines.push(`• ${pts}`);
      mdLines.push(`- **${pts}**`);
    }

    if (state.added.length > 0) {
      textLines.push('', c.addedHeading);
      mdLines.push('', `## ${c.addedHeading}`, '');
      for (const story of state.added) {
        const label = story.key ? `${story.key} ${story.title}` : story.title;
        const suffix = story.estimate ? ` · ${story.estimate}` : '';
        textLines.push(`• ${label}${suffix}`);
        mdLines.push(`- ${label}${suffix}`);
      }
    }

    if (
      confidenceVote &&
      (confidenceVote.revealed || confidenceVote.risks.length > 0 || confidenceVote.actions.length > 0)
    ) {
      textLines.push('', ...confidenceVoteSummaryLines(confidenceVote, templates));
      mdLines.push('', ...confidenceVoteSummaryMarkdownLines(confidenceVote, templates));
    }

    return {
      id: state.id,
      name: state.name,
      teamName: state.teamName,
      startDate: state.startDate,
      endDate: state.endDate,
      workingDays: state.workingDays,
      availableDays: calculated?.availableDays ?? null,
      fullDays: calculated?.fullDays ?? null,
      percent: calculated?.percent ?? null,
      velocity,
      capacityPoints: calculated?.points ?? null,
      added: state.added,
      confidenceVote,
      text: textLines.join('\n'),
      markdown: `${mdLines.join('\n')}\n`,
    };
  }

  app.get<{ Params: { id: string } }>('/api/capacity/plans/:id/summary', async (request) => {
    const { user, organizationId, role } = request.org!;
    const plan = await requirePlan(organizationId, request.params.id);
    return loadCapacitySummary(plan, user.id, role, await requestTemplates(request));
  });

  app.get<{ Params: { id: string } }>('/api/capacity/plans/:id/summary.md', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const plan = await requirePlan(organizationId, request.params.id);
    const summary = await loadCapacitySummary(plan, user.id, role, await requestTemplates(request));
    const file = `${fileNameOf(summary.name, 'capacity')}-capacity.md`;
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', attachment(file))
      .send(summary.markdown);
  });

  // Saves one person's days away and share of their time. People change their
  // own row; owners, admins and the team's admins change anyone's.
  app.put<{ Params: { id: string; userId: string } }>(
    '/api/capacity/plans/:id/people/:userId',
    async (request, reply) => {
      const { user, organizationId, role } = request.org!;
      const plan = await requirePlan(organizationId, request.params.id);
      const { userId } = request.params;
      const body = availabilitySchema.safeParse(request.body);
      if (!body.success) fail(400, 'Days away go in half days, and the percentage is from 0 to 100.');
      const viewer = await standing(plan, user.id, role);
      if (!isUuid(userId) || !(await peopleOf(plan)).some((person) => person.userId === userId)) {
        fail(404, 'That person is not in this plan.');
      }
      if (userId !== user.id && !viewer.editsAll) {
        fail(403, 'You can only change your own days away, unless you are an owner, an admin or a team admin.');
      }
      const values = { daysAway: body.data.daysAway, percent: body.data.percent, updatedAt: new Date() };
      await db
        .insert(capacityAvailability)
        .values({ planId: plan.id, userId, organizationId, ...values })
        .onConflictDoUpdate({ target: [capacityAvailability.planId, capacityAvailability.userId], set: values });
      await changed(plan);
      return reply.code(204).send();
    },
  );

  // Saves what is typed in for the plan: dates a tracker sprint lacks, and velocities.
  app.put<{ Params: { id: string } }>('/api/capacity/plans/:id/settings', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const plan = await requirePlan(organizationId, request.params.id);
    const body = capacitySettingsSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Those settings cannot be used. Velocities are numbers of points, or empty.');
    if (!(await standing(plan, user.id, role)).editsSettings) {
      fail(403, 'Only people in this team, owners and admins can change this.');
    }
    const { startDate, endDate, velocityOverrides, manualVelocity } = body.data;
    checkDates(startDate, endDate);
    // The dates of a plan for typed-in dates are what make it that plan.
    if (plan.kind === 'dates' && (startDate !== plan.startDate || endDate !== plan.endDate)) {
      fail(400, 'The dates of this plan cannot change. Open a plan for other dates instead.');
    }
    await db
      .update(capacityPlans)
      .set({ startDate, endDate, velocityOverrides, manualVelocity })
      .where(eq(capacityPlans.id, plan.id));
    await changed(plan);
    return reply.code(204).send();
  });

  // What the tracker says about the sprint: velocity, and what is in it.
  app.get<{ Params: { id: string } }>(
    '/api/capacity/plans/:id/tracker',
    async (request): Promise<CapacityTrackerData> => {
      const { organizationId } = request.org!;
      const plan = await requirePlan(organizationId, request.params.id);
      if (plan.kind !== 'tracker' || !plan.provider || !plan.sprintId) return { closed: [], inSprint: null };
      const { provider, sprintId } = plan;
      const scope = (await trackersOf(organizationId, plan.teamId)).find((entry) => entry.provider === provider);
      if (!scope) fail(400, `This team has no ${trackerNames[provider]} default to read sprints from.`);
      const tracker =
        (await connectedTracker(organizationId, provider)) ?? fail(404, `${trackerNames[provider]} is not connected.`);
      return usingTracker(provider, async () => {
        const [closed, inSprint] = await Promise.all([
          tracker.closedSprintVelocity({ projectId: scope.projectId, boardId: plan.boardId }, VELOCITY_SPRINTS),
          tracker.sprintPoints(sprintId),
        ]);
        return { closed, inSprint };
      });
    },
  );

  // ── From planning poker ───────────────────────────────────────────────────

  /** The planning sessions of the plan's team (or the organisation's own, for an organisation-wide plan). */
  const sessionsOfPlan = (plan: Plan) =>
    and(
      eq(planningSessions.organizationId, plan.organizationId),
      plan.teamId ? eq(planningSessions.teamId, plan.teamId) : isNull(planningSessions.teamId),
    );

  /** Fails unless the viewer may add stories to this plan's sprint, and says why not. */
  async function requireStoryAdding(plan: Plan, userId: string, role: string) {
    if (plan.kind !== 'tracker' || !plan.provider) {
      fail(400, 'Stories can only be added to a sprint or cycle in a tracker.');
    }
    if (!(await standing(plan, userId, role)).editsSettings) {
      fail(403, 'Only people in this team, owners and admins can add stories.');
    }
    const connection = await connectionFor(plan);
    if (!connection) fail(404, `${trackerNames[plan.provider]} is not connected.`);
    if (!canWrite(connection)) {
      fail(
        409,
        `${trackerNames[plan.provider]} was connected without write access. Connect it again with write access to add stories to the sprint.`,
      );
    }
  }

  app.get<{ Params: { id: string } }>(
    '/api/capacity/plans/:id/sessions',
    async (request): Promise<CapacitySession[]> => {
      const { user, organizationId, role } = request.org!;
      const plan = await requirePlan(organizationId, request.params.id);
      await requireStoryAdding(plan, user.id, role);
      const [rows, orgCrypto] = await Promise.all([
        db
          .select({ id: planningSessions.id, name: planningSessions.name, createdAt: planningSessions.createdAt })
          .from(planningSessions)
          .where(sessionsOfPlan(plan))
          .orderBy(desc(planningSessions.createdAt))
          .limit(SESSIONS_LISTED),
        getOrgCrypto(organizationId),
      ]);
      return planningSessionsCodec
        .decryptAll(orgCrypto, rows)
        .map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    },
  );

  /** The stories of a session that can go in the plan's sprint: agreed, and linked to the plan's tracker. */
  async function addableStories(plan: Plan, sessionId: string) {
    if (!isUuid(sessionId)) fail(404, 'Planning session not found.');
    const [session] = await db
      .select({ id: planningSessions.id })
      .from(planningSessions)
      .where(and(eq(planningSessions.id, sessionId), sessionsOfPlan(plan)));
    if (!session) fail(404, 'Planning session not found.');
    const [rawStories, orgCrypto] = await Promise.all([
      db
        .select()
        .from(planningStories)
        .where(eq(planningStories.sessionId, session.id))
        .orderBy(asc(planningStories.position), asc(planningStories.createdAt), asc(planningStories.id)),
      getOrgCrypto(plan.organizationId),
    ]);
    const stories = planningStoriesCodec.decryptAll(orgCrypto, rawStories);
    return stories.filter(
      (story) => story.estimate !== null && story.source === plan.provider && story.externalId !== null,
    );
  }

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/api/capacity/plans/:id/sessions/:sessionId/stories',
    async (request): Promise<CapacitySessionStory[]> => {
      const { user, organizationId, role } = request.org!;
      const plan = await requirePlan(organizationId, request.params.id);
      await requireStoryAdding(plan, user.id, role);
      const stories = await addableStories(plan, request.params.sessionId);
      const already = await db
        .select({ externalId: capacityAdditions.externalId })
        .from(capacityAdditions)
        .where(eq(capacityAdditions.planId, plan.id));
      return stories.map((story) => ({
        id: story.id,
        title: story.title,
        estimate: story.estimate!,
        key: story.externalKey ?? story.externalId!,
        added: already.some((row) => row.externalId === story.externalId),
      }));
    },
  );

  // Puts stories of a planning session in the plan's sprint or cycle. Stories
  // that were put there before are left alone, so doing it twice is harmless.
  app.post<{ Params: { id: string } }>(
    '/api/capacity/plans/:id/stories',
    async (request): Promise<CapacityAddResult> => {
      const { user, organizationId, role } = request.org!;
      const plan = await requirePlan(organizationId, request.params.id);
      const body = addCapacityStoriesSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Choose a planning session and at least one story.');
      await requireStoryAdding(plan, user.id, role);
      const { provider, sprintId } = plan;
      if (!provider || !sprintId) fail(400, 'Stories can only be added to a sprint or cycle in a tracker.');

      const addable = await addableStories(plan, body.data.sessionId);
      const chosen = [...new Set(body.data.storyIds)].map(
        (id) =>
          addable.find((story) => story.id === id) ??
          fail(
            400,
            `Only stories with an agreed estimate that are linked to ${trackerNames[provider]} issues can be added.`,
          ),
      );
      const done = await db
        .select({ externalId: capacityAdditions.externalId })
        .from(capacityAdditions)
        .where(
          and(
            eq(capacityAdditions.planId, plan.id),
            inArray(
              capacityAdditions.externalId,
              chosen.map((story) => story.externalId!),
            ),
          ),
        );
      const already = chosen.filter((story) => done.some((row) => row.externalId === story.externalId));
      // Two stories can be the same issue, and it only goes in once.
      const todo = chosen
        .filter((story) => !already.includes(story))
        .filter((story, index, all) => all.findIndex((other) => other.externalId === story.externalId) === index);

      if (todo.length > 0) {
        const tracker =
          (await connectedTracker(organizationId, provider)) ?? fail(404, `${trackerNames[provider]} is not connected.`);
        await usingTracker(provider, () => tracker.addToSprint(sprintId, todo.map((story) => story.externalId!)));
        // Each gets its own moment, a millisecond apart, so they are listed in the order they were added in.
        const now = Date.now();
        const orgCrypto = await getOrgCrypto(organizationId);
        await db
          .insert(capacityAdditions)
          .values(
            todo.map((story, index) =>
              capacityAdditionsCodec.encrypt(orgCrypto, {
                planId: plan.id,
                organizationId,
                externalId: story.externalId!,
                externalKey: story.externalKey,
                title: story.title,
                estimate: story.estimate,
                addedBy: user.id,
                addedAt: new Date(now + index),
              }),
            ),
          )
          .onConflictDoNothing();
        await changed(plan);
      }
      return { added: todo.map((story) => story.id), already: already.map((story) => story.id) };
    },
  );

  // ── Live ──────────────────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>('/ws/capacity/:id', { websocket: true }, (socket, request) => {
    const { user, organizationId, role } = request.org!;
    const id = request.params.id;
    const channel = channelFor(organizationId, id);
    if (!admitConnection(socket, request, channel, user.id)) return;

    // Sends are queued so that an older snapshot can never arrive after a newer
    // one. The plan is looked up each time, so a person who may not see it, or
    // a plan that is gone, ends the connection at once.
    let queue = Promise.resolve();
    const sendState = () => {
      queue = queue
        .then(async () => {
          const plan = await findPlan(organizationId, id);
          if (!plan) return socket.terminate();
          socket.send(JSON.stringify(await stateOf(plan, user.id, role)));
        })
        .catch(() => socket.terminate());
    };

    // Ping the connection so one that silently died is dropped.
    keepAlive(socket);
    const unsubscribe = pubsub.subscribe(channel, sendState);
    sendState();
    socket.on('close', unsubscribe);
  });
};
