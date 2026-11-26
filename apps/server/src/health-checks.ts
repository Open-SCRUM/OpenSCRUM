import {
  addHealthActionSchema,
  createHealthCheckSchema,
  DEFAULT_HEALTH_AREAS,
  facilitatedSchema,
  facilitatorSchema,
  HEALTH_RATINGS,
  HEALTH_TRENDS,
  healthActionDoneSchema,
  healthActionOwnerSchema,
  healthAreaSchema,
  healthNotesSchema,
  healthTrendVerdict,
  healthVerdict,
  healthVoteSchema,
  MAX_HEALTH_AREAS,
  meetingTeamSchema,
  orderHealthAreas,
  selectHealthAreaSchema,
  SESSION_DELETED_CLOSE_CODE,
  type HealthActionState,
  type HealthAreaResult,
  type HealthAreaState,
  type HealthCheckPhase,
  type HealthCheckState,
  type HealthHistory,
  type HealthRating,
  type HealthTrend,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { db } from './db/client.ts';
import { fail } from './http.ts';
import { checkMeetingQuota } from './quotas.ts';
import { areaName, english, type SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { chosenTeam, teamFilter } from './teams.ts';
import { actionItemPayload, emit, meetingPayload } from './webhooks.ts';
import {
  healthCheckActions,
  healthCheckAreas,
  healthChecks,
  healthCheckVotes,
  members,
  users,
} from './db/schema.ts';
import { escapeMarkdown } from './retrospectives.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';

type HealthCheck = typeof healthChecks.$inferSelect;

const isUuid = (value: string) => z.uuid().safeParse(value).success;

const noResult = (): HealthAreaResult => ({
  ratings: { green: 0, amber: 0, red: 0 },
  trends: { better: 0, same: 0, worse: 0 },
  votes: 0,
});

/**
 * Adds votes up per area. The rows carry no user, so what comes out cannot say
 * who voted what.
 */
function tally(rows: readonly { areaId: string; rating: string; trend: string | null }[]) {
  const results = new Map<string, HealthAreaResult>();
  for (const row of rows) {
    const result = results.get(row.areaId) ?? noResult();
    results.set(row.areaId, result);
    if ((HEALTH_RATINGS as readonly string[]).includes(row.rating)) {
      result.ratings[row.rating as HealthRating]++;
      result.votes++;
    }
    if (row.trend && (HEALTH_TRENDS as readonly string[]).includes(row.trend)) {
      result.trends[row.trend as HealthTrend]++;
    }
  }
  return results;
}

/** The votes of these health checks added up per area, without a word on who cast them. */
async function resultsOf(healthCheckIds: string[]) {
  if (healthCheckIds.length === 0) return new Map<string, HealthAreaResult>();
  const rows = await db
    .select({
      areaId: healthCheckVotes.areaId,
      rating: healthCheckVotes.rating,
      trend: healthCheckVotes.trend,
    })
    .from(healthCheckVotes)
    .where(inArray(healthCheckVotes.healthCheckId, healthCheckIds));
  return tally(rows);
}

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/** Whoever started a health check can delete it, and so can owners and admins. */
const canDelete = (healthCheck: HealthCheck, userId: string, role: string) =>
  healthCheck.createdBy === userId || isAdmin(role);

/**
 * Whether `userId` may reveal the votes and choose the area being discussed.
 * Anyone can, unless the health check is facilitated. This is the one place
 * the rule lives.
 */
const canFacilitate = (healthCheck: HealthCheck, userId: string) =>
  !healthCheck.facilitated || healthCheck.facilitatorId === userId;

/** Who may choose the areas and start the voting. */
const canSetUp = (healthCheck: HealthCheck, userId: string, role: string) =>
  healthCheck.createdBy === userId || healthCheck.facilitatorId === userId || isAdmin(role);

/** What the summary of a health check is made from. It holds counts, never votes by person. */
export type HealthSummaryInput = {
  name: string;
  previousName: string | null;
  areas: {
    name: string;
    result: HealthAreaResult;
    previous: HealthAreaResult | null;
    notes: string;
  }[];
  actions: { title: string; area: string | null; owner: string | null; done: boolean }[];
};

const verdictName = (result: HealthAreaResult | null, t: SummaryTemplates['healthCheck']) => {
  const verdict = result && healthVerdict(result.ratings);
  return verdict ? t.ratings[verdict] : t.noVotes;
};

/** The trend people chose, as words, or null if there is no clear one. */
const trendName = (result: HealthAreaResult, t: SummaryTemplates['healthCheck']) => {
  const trend = healthTrendVerdict(result.trends);
  return trend ? t.trends[trend] : null;
};

/** A result as the verdict and the votes: "Red (1 green, 1 amber, 3 red)". */
const resultName = (result: HealthAreaResult, t: SummaryTemplates['healthCheck']) =>
  `${verdictName(result, t)} (${t.resultLine(result.ratings)})`;

/** One area as a line: "Speed: Red (1 green, 1 amber, 3 red), getting worse". */
function areaLine(area: HealthSummaryInput['areas'][number], t: SummaryTemplates['healthCheck']) {
  const trend = trendName(area.result, t);
  return `${resultName(area.result, t)}${trend ? `, ${trend}` : ''}`;
}

const actionStatus = (action: HealthSummaryInput['actions'][number], t: SummaryTemplates['healthCheck']) =>
  action.done ? t.done : t.notDone;

/**
 * The summary as plain text for pasting into Slack, Teams or a tracker comment.
 * Like the other meetings', it uses no markup: bullets are the • character.
 * It is written in the language of `templates`, built-in areas included.
 */
export function healthCheckSummaryText(input: HealthSummaryInput, templates: SummaryTemplates = english) {
  const t = templates.healthCheck;
  const lines = [t.title(input.name), ''];
  for (const area of input.areas) {
    lines.push(`• ${areaName(area.name, templates)}: ${areaLine(area, t)}`);
    if (area.previous) lines.push(`  ${t.lastTime(resultName(area.previous, t))}`);
    if (area.notes) lines.push(`  ${t.notes(area.notes.replaceAll('\n', '\n  '))}`);
  }
  lines.push('', t.actionItems);
  if (input.actions.length === 0) lines.push(`  ${t.none}`);
  for (const action of input.actions) {
    const where = action.area ? ` [${areaName(action.area, templates)}]` : '';
    const owner = action.owner ? `, ${action.owner}` : '';
    lines.push(`• ${action.title}${where} (${actionStatus(action, t)}${owner})`);
  }
  return lines.join('\n');
}

/** The summary as a Markdown document, to download, in the language of `templates`. */
export function healthCheckSummaryMarkdown(input: HealthSummaryInput, templates: SummaryTemplates = english) {
  const t = templates.healthCheck;
  const lines = [`# ${t.title(escapeMarkdown(input.name))}`, ''];
  lines.push(`| ${t.tableHeader.join(' | ')} |`, '| --- | --- | --- |');
  for (const area of input.areas) {
    const before = area.previous ? resultName(area.previous, t) : '–';
    lines.push(`| ${escapeMarkdown(areaName(area.name, templates))} | ${areaLine(area, t)} | ${before} |`);
  }
  lines.push('');
  const noted = input.areas.filter((area) => area.notes);
  if (noted.length > 0) {
    lines.push(`## ${t.notesHeading}`, '');
    for (const area of noted) {
      lines.push(`### ${escapeMarkdown(areaName(area.name, templates))}`, '', escapeMarkdown(area.notes), '');
    }
  }
  lines.push(`## ${t.actionItemsHeading}`, '');
  if (input.actions.length === 0) lines.push(t.noneMarkdown);
  for (const action of input.actions) {
    const where = action.area ? `${escapeMarkdown(areaName(action.area, templates))}: ` : '';
    const owner = action.owner ? `, ${escapeMarkdown(action.owner)}` : '';
    lines.push(`- ${where}${escapeMarkdown(action.title)} (${actionStatus(action, t)}${owner})`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Team health checks, the fourth kind of live meeting. They work like
 * refinement: changes are made through ordinary requests, and the WebSocket
 * only pushes the latest state to everyone who has the health check open.
 */
export const healthCheckRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> = async (
  app,
  { pubsub, presence },
) => {
  // Everything here needs a signed-in member of an organisation.
  app.addHook('preValidation', app.requireOrg);

  const channelFor = (organizationId: string, healthCheckId: string) =>
    `org:${organizationId}:health-check:${healthCheckId}`;

  /** The health check and the user's role, if it is in this organisation and the user is still a member of it. */
  async function findHealthCheck(organizationId: string, id: string, userId: string) {
    if (!isUuid(id)) return undefined;
    const [row] = await db
      .select({ healthCheck: healthChecks, role: members.role })
      .from(healthChecks)
      .innerJoin(
        members,
        and(eq(members.organizationId, healthChecks.organizationId), eq(members.userId, userId)),
      )
      .where(and(eq(healthChecks.id, id), eq(healthChecks.organizationId, organizationId)));
    return row;
  }

  const areasOf = (healthCheckId: string) =>
    db
      .select()
      .from(healthCheckAreas)
      .where(eq(healthCheckAreas.healthCheckId, healthCheckId))
      .orderBy(asc(healthCheckAreas.position), asc(healthCheckAreas.id));

  /** The action items, each with its owner's name; "Former member" if the owner has left. */
  async function actionsOf(healthCheckId: string) {
    const rows = await db
      .select({
        id: healthCheckActions.id,
        areaId: healthCheckActions.areaId,
        title: healthCheckActions.title,
        ownerId: healthCheckActions.ownerId,
        ownerName: users.name,
        doneAt: healthCheckActions.doneAt,
      })
      .from(healthCheckActions)
      .leftJoin(users, eq(users.id, healthCheckActions.ownerId))
      .where(eq(healthCheckActions.healthCheckId, healthCheckId))
      .orderBy(asc(healthCheckActions.createdAt), asc(healthCheckActions.id));
    return rows.map(
      (row): HealthActionState => ({
        id: row.id,
        areaId: row.areaId,
        title: row.title,
        owner: row.ownerId ? { userId: row.ownerId, name: row.ownerName ?? 'Former member' } : null,
        done: row.doneAt !== null,
      }),
    );
  }

  /**
   * The team's most recent earlier health check whose votes were revealed. It
   * is the one before this one among the same team's (or among the
   * organisation-wide ones), as retrospectives find theirs.
   */
  async function previousOf(healthCheck: HealthCheck) {
    const [previous] = await db
      .select()
      .from(healthChecks)
      .where(
        and(
          eq(healthChecks.organizationId, healthCheck.organizationId),
          healthCheck.teamId
            ? eq(healthChecks.teamId, healthCheck.teamId)
            : isNull(healthChecks.teamId),
          eq(healthChecks.phase, 'discuss'),
          lt(healthChecks.createdAt, healthCheck.createdAt),
        ),
      )
      .orderBy(desc(healthChecks.createdAt), desc(healthChecks.id))
      .limit(1);
    return previous;
  }

  /** What `viewerId` is allowed to see of the health check right now. */
  async function loadState(
    organizationId: string,
    id: string,
    viewerId: string,
  ): Promise<HealthCheckState | undefined> {
    const found = await findHealthCheck(organizationId, id, viewerId);
    if (!found) return undefined;
    const { healthCheck, role } = found;
    const phase = healthCheck.phase as HealthCheckPhase;
    const revealed = phase === 'discuss';

    const areas = await areasOf(healthCheck.id);
    // Your own votes are the only ones that leave the server before the reveal.
    const mine = await db
      .select({
        areaId: healthCheckVotes.areaId,
        rating: healthCheckVotes.rating,
        trend: healthCheckVotes.trend,
      })
      .from(healthCheckVotes)
      .where(
        and(eq(healthCheckVotes.healthCheckId, healthCheck.id), eq(healthCheckVotes.userId, viewerId)),
      );
    const [{ voters = 0 } = {}] = await db
      .select({ voters: sql<number>`count(distinct ${healthCheckVotes.userId})::int` })
      .from(healthCheckVotes)
      .where(eq(healthCheckVotes.healthCheckId, healthCheck.id));

    const previousCheck = revealed ? await previousOf(healthCheck) : undefined;
    const results = revealed
      ? await resultsOf(previousCheck ? [healthCheck.id, previousCheck.id] : [healthCheck.id])
      : new Map<string, HealthAreaResult>();
    const previousAreas = previousCheck ? await areasOf(previousCheck.id) : [];

    const states = areas.map((area): HealthAreaState => {
      const vote = mine.find((entry) => entry.areaId === area.id);
      const before = previousAreas.find(
        (candidate) => candidate.name.toLowerCase() === area.name.toLowerCase(),
      );
      return {
        id: area.id,
        name: area.name,
        green: area.greenText,
        red: area.redText,
        myRating: (vote?.rating as HealthRating | undefined) ?? null,
        myTrend: (vote?.trend as HealthTrend | null | undefined) ?? null,
        // Hidden until revealed: the server never sends the votes early.
        result: revealed ? (results.get(area.id) ?? noResult()) : null,
        previous: before ? (results.get(before.id) ?? noResult()) : null,
        notes: area.notes,
      };
    });

    return {
      id: healthCheck.id,
      name: healthCheck.name,
      teamId: healthCheck.teamId,
      archived: healthCheck.archivedAt !== null,
      canDelete: canDelete(healthCheck, viewerId, role),
      facilitated: healthCheck.facilitated,
      facilitatorId: healthCheck.facilitatorId,
      canFacilitate: canFacilitate(healthCheck, viewerId),
      canTakeOver: isAdmin(role) && healthCheck.facilitatorId !== viewerId,
      canSetUp: canSetUp(healthCheck, viewerId, role),
      participants: presence.list(channelFor(organizationId, healthCheck.id)),
      phase,
      voters,
      areas: revealed ? orderHealthAreas(states) : states,
      previousCheck: previousCheck
        ? {
            id: previousCheck.id,
            name: previousCheck.name,
            createdAt: previousCheck.createdAt.toISOString(),
          }
        : null,
      currentAreaId: healthCheck.currentAreaId,
      actions: await actionsOf(healthCheck.id),
    };
  }

  // The health checks in use, newest first, or with `?archived=true` the archived ones.
  // `?team=` limits them to one team's, or with `mine` to those of the person's teams.
  app.get<{ Querystring: { archived?: string; team?: string } }>('/api/health-checks', (request) =>
    db
      .select({
        id: healthChecks.id,
        name: healthChecks.name,
        createdAt: healthChecks.createdAt,
        archivedAt: healthChecks.archivedAt,
        teamId: healthChecks.teamId,
      })
      .from(healthChecks)
      .where(
        and(
          eq(healthChecks.organizationId, request.org!.organizationId),
          request.query.archived === 'true'
            ? isNotNull(healthChecks.archivedAt)
            : isNull(healthChecks.archivedAt),
          teamFilter(
            healthChecks.teamId,
            request.org!.organizationId,
            request.org!.user.id,
            request.query.team,
          ),
        ),
      )
      .orderBy(desc(healthChecks.archivedAt), desc(healthChecks.createdAt), desc(healthChecks.id)),
  );

  app.post('/api/health-checks', async (request) => {
    const body = createHealthCheckSchema.safeParse(request.body);
    if (!body.success) fail(400, 'A health check needs a name.');
    const { user, organizationId } = request.org!;
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const teamId = await chosenTeam(organizationId, request.body);
    const created = await db.transaction(async (tx) => {
      const [healthCheck] = await tx
        .insert(healthChecks)
        .values({
          organizationId,
          name: body.data.name,
          teamId,
          createdBy: user.id,
          facilitatorId: user.id,
        })
        .returning({ id: healthChecks.id });
      await tx.insert(healthCheckAreas).values(
        DEFAULT_HEALTH_AREAS.map((area, position) => ({
          organizationId,
          healthCheckId: healthCheck!.id,
          name: area.name,
          greenText: area.green,
          redText: area.red,
          position,
        })),
      );
      return healthCheck!;
    });
    await emit(organizationId, 'meeting.created', () =>
      meetingPayload(organizationId, 'health_check', created.id),
    );
    return created;
  });

  /**
   * How one area went in each of a team's past health checks, oldest first.
   * `?team=` is a team's id; without it, the organisation-wide health checks.
   * Only revealed health checks count, and only their totals are sent.
   */
  app.get<{ Querystring: { team?: string } }>('/api/health-checks/history', async (request) => {
    const { organizationId } = request.org!;
    const teamId = await chosenTeam(organizationId, { teamId: request.query.team ?? null });
    const checks = (
      await db
        .select({ id: healthChecks.id, name: healthChecks.name, createdAt: healthChecks.createdAt })
        .from(healthChecks)
        .where(
          and(
            eq(healthChecks.organizationId, organizationId),
            teamId ? eq(healthChecks.teamId, teamId) : isNull(healthChecks.teamId),
            eq(healthChecks.phase, 'discuss'),
          ),
        )
        .orderBy(desc(healthChecks.createdAt), desc(healthChecks.id))
        .limit(12)
    ).reverse();

    const ids = checks.map((check) => check.id);
    const areas = ids.length
      ? await db
          .select()
          .from(healthCheckAreas)
          .where(inArray(healthCheckAreas.healthCheckId, ids))
          .orderBy(asc(healthCheckAreas.position))
      : [];
    const results = await resultsOf(ids);

    // Areas are matched by name, listed as the newest health check lists them
    // and then those only older ones had.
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
          return area ? (results.get(area.id) ?? noResult()) : null;
        }),
      })),
    };
    return history;
  });

  app.get<{ Params: { id: string } }>('/api/health-checks/:id', async (request) => {
    const { user, organizationId } = request.org!;
    return (
      (await loadState(organizationId, request.params.id, user.id)) ??
      fail(404, 'Health check not found.')
    );
  });

  /**
   * Registers something people can do in a health check. It checks the health
   * check and the request body, runs `handler`, then tells everyone who has it
   * open that it changed. If `handler` resolves with something, that is the
   * response. An archived health check is read-only, so actions are refused on
   * it unless they are marked `whileArchived`. In a facilitated one, actions
   * marked `facilitatorOnly` are refused for everyone but the facilitator.
   */
  function action<Body>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<Body>,
    handler: (context: {
      healthCheck: HealthCheck;
      body: Body;
      userId: string;
      role: string;
      itemId: string | undefined;
    }) => Promise<unknown>,
    { whileArchived = false, facilitatorOnly = false } = {},
  ) {
    app.route<{ Params: { id: string; itemId?: string } }>({
      method,
      url: `/api/health-checks/:id${path}`,
      async handler(request, reply) {
        const { user, organizationId } = request.org!;
        const { healthCheck, role } =
          (await findHealthCheck(organizationId, request.params.id, user.id)) ??
          fail(404, 'Health check not found.');
        if (healthCheck.archivedAt && !whileArchived) {
          fail(409, 'This health check is archived. Restore it to make changes.');
        }
        if (facilitatorOnly && !canFacilitate(healthCheck, user.id)) {
          fail(403, 'Only the host can do that.');
        }
        const body = schema.safeParse(request.body ?? {});
        if (!body.success) fail(400, body.error.issues[0]?.message ?? 'Invalid request.');

        const result = await handler({
          healthCheck,
          body: body.data,
          userId: user.id,
          role,
          itemId: request.params.itemId,
        });
        pubsub.publish(channelFor(organizationId, healthCheck.id), 'changed');
        return result === undefined ? reply.code(204).send() : result;
      },
    });
  }

  const nothing = z.object({});

  action('POST', '/name', createHealthCheckSchema, async ({ healthCheck, body }) => {
    await db.update(healthChecks).set({ name: body.name }).where(eq(healthChecks.id, healthCheck.id));
  });

  // Anyone who can rename a health check can move it to another team, or to the whole organisation.
  action('POST', '/team', meetingTeamSchema, async ({ healthCheck, body }) => {
    await db
      .update(healthChecks)
      .set({ teamId: await chosenTeam(healthCheck.organizationId, body) })
      .where(eq(healthChecks.id, healthCheck.id));
  });

  // The facilitator or an owner or admin can turn facilitation on or off.
  action('POST', '/facilitated', facilitatedSchema, async ({ healthCheck, body, userId, role }) => {
    if (healthCheck.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    await db
      .update(healthChecks)
      .set({ facilitated: body.facilitated })
      .where(eq(healthChecks.id, healthCheck.id));
  });

  // Hands the role to someone else in the organisation. An owner or admin can
  // do this too, which is how they take it over when the facilitator has left.
  action('POST', '/facilitator', facilitatorSchema, async ({ healthCheck, body, userId, role }) => {
    if (healthCheck.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    const [person] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(
        and(eq(members.organizationId, healthCheck.organizationId), eq(members.userId, body.userId)),
      );
    if (!person) fail(404, 'That person is not in this organisation.');
    await db
      .update(healthChecks)
      .set({ facilitatorId: person.userId })
      .where(eq(healthChecks.id, healthCheck.id));
  });

  action('POST', '/archive', nothing, async ({ healthCheck }) => {
    await db
      .update(healthChecks)
      .set({ archivedAt: new Date() })
      .where(eq(healthChecks.id, healthCheck.id));
    await emit(healthCheck.organizationId, 'meeting.archived', () =>
      meetingPayload(healthCheck.organizationId, 'health_check', healthCheck.id),
    );
  });

  action(
    'POST',
    '/restore',
    nothing,
    async ({ healthCheck }) => {
      await db
        .update(healthChecks)
        .set({ archivedAt: null })
        .where(eq(healthChecks.id, healthCheck.id));
    },
    { whileArchived: true },
  );

  // Deleting takes the health check's areas, votes, notes and action items with
  // it. Everyone who has it open is told, so their page can say so.
  app.delete<{ Params: { id: string } }>('/api/health-checks/:id', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { healthCheck } =
      (await findHealthCheck(organizationId, request.params.id, user.id)) ??
      fail(404, 'Health check not found.');
    if (!canDelete(healthCheck, user.id, role)) {
      fail(403, 'Only whoever started the health check, an owner or an admin can delete it.');
    }
    await db.delete(healthChecks).where(eq(healthChecks.id, healthCheck.id));
    pubsub.publish(channelFor(organizationId, healthCheck.id), 'deleted');
    return reply.code(204).send();
  });

  /** The health check must be in this step to do what is asked. */
  function requirePhase(healthCheck: HealthCheck, phase: HealthCheckPhase, message: string) {
    if (healthCheck.phase !== phase) fail(409, message);
  }

  /** An area of the health check, or a 404. */
  async function areaIn(healthCheck: HealthCheck, areaId = '') {
    if (!isUuid(areaId)) fail(404, 'Area not found.');
    const [area] = await db
      .select()
      .from(healthCheckAreas)
      .where(
        and(eq(healthCheckAreas.id, areaId), eq(healthCheckAreas.healthCheckId, healthCheck.id)),
      );
    return area ?? fail(404, 'Area not found.');
  }

  /** Whoever may set a health check up is checked here, once, for the steps that only they take. */
  function requireSetUp(healthCheck: HealthCheck, userId: string, role: string) {
    if (!canSetUp(healthCheck, userId, role)) {
      fail(403, 'Only whoever started the health check, the host, an owner or an admin can do that.');
    }
  }

  action('POST', '/areas', healthAreaSchema, async ({ healthCheck, body, userId, role }) => {
    requireSetUp(healthCheck, userId, role);
    requirePhase(healthCheck, 'setup', 'Areas can only be changed before voting starts.');
    const areas = await areasOf(healthCheck.id);
    if (areas.length >= MAX_HEALTH_AREAS) {
      fail(409, `A health check can have at most ${MAX_HEALTH_AREAS} areas.`);
    }
    if (areas.some((area) => area.name.toLowerCase() === body.name.toLowerCase())) {
      fail(409, 'There is already an area with that name.');
    }
    await db.insert(healthCheckAreas).values({
      organizationId: healthCheck.organizationId,
      healthCheckId: healthCheck.id,
      name: body.name,
      greenText: body.green,
      redText: body.red,
      position: Math.max(-1, ...areas.map((area) => area.position)) + 1,
    });
  });

  action('DELETE', '/areas/:itemId', nothing, async ({ healthCheck, itemId, userId, role }) => {
    requireSetUp(healthCheck, userId, role);
    requirePhase(healthCheck, 'setup', 'Areas can only be changed before voting starts.');
    const area = await areaIn(healthCheck, itemId);
    await db.delete(healthCheckAreas).where(eq(healthCheckAreas.id, area.id));
  });

  action('POST', '/start', nothing, async ({ healthCheck, userId, role }) => {
    requireSetUp(healthCheck, userId, role);
    requirePhase(healthCheck, 'setup', 'Voting has already started.');
    if ((await areasOf(healthCheck.id)).length === 0) fail(409, 'Add at least one area to vote on.');
    await db.update(healthChecks).set({ phase: 'voting' }).where(eq(healthChecks.id, healthCheck.id));
  });

  action('POST', '/votes', healthVoteSchema, async ({ healthCheck, body, userId }) => {
    requirePhase(healthCheck, 'voting', 'Votes can only be cast while voting is open.');
    const area = await areaIn(healthCheck, body.areaId);
    await db
      .insert(healthCheckVotes)
      .values({
        organizationId: healthCheck.organizationId,
        healthCheckId: healthCheck.id,
        areaId: area.id,
        userId,
        rating: body.rating,
        trend: body.trend ?? null,
      })
      .onConflictDoUpdate({
        target: [healthCheckVotes.areaId, healthCheckVotes.userId],
        set: { rating: body.rating, trend: body.trend ?? null },
      });
  });

  // Anyone can reveal the votes, or only the facilitator in a facilitated
  // health check. The areas then start from the one that most needs discussing.
  action(
    'POST',
    '/reveal',
    nothing,
    async ({ healthCheck }) => {
      requirePhase(healthCheck, 'voting', 'The votes can only be revealed while voting is open.');
      const areas = await areasOf(healthCheck.id);
      const results = await resultsOf([healthCheck.id]);
      const [first] = orderHealthAreas(
        areas.map((area) => ({ id: area.id, result: results.get(area.id) ?? noResult() })),
      );
      await db
        .update(healthChecks)
        .set({ phase: 'discuss', revealedAt: new Date(), currentAreaId: first?.id ?? null })
        .where(eq(healthChecks.id, healthCheck.id));
    },
    { facilitatorOnly: true },
  );

  action(
    'POST',
    '/current-area',
    selectHealthAreaSchema,
    async ({ healthCheck, body }) => {
      requirePhase(healthCheck, 'discuss', 'Areas can be discussed once the votes are revealed.');
      const area = await areaIn(healthCheck, body.areaId);
      await db
        .update(healthChecks)
        .set({ currentAreaId: area.id })
        .where(eq(healthChecks.id, healthCheck.id));
    },
    { facilitatorOnly: true },
  );

  action('POST', '/areas/:itemId/notes', healthNotesSchema, async ({ healthCheck, itemId, body }) => {
    requirePhase(healthCheck, 'discuss', 'Notes can be written once the votes are revealed.');
    const area = await areaIn(healthCheck, itemId);
    await db
      .update(healthCheckAreas)
      .set({ notes: body.notes })
      .where(eq(healthCheckAreas.id, area.id));
  });

  /** The person must be in the organisation to own an action item. */
  async function requireMember(organizationId: string, userId: string) {
    const [person] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, organizationId), eq(members.userId, userId)));
    if (!person) fail(404, 'That person is not in this organisation.');
  }

  action(
    'POST',
    '/areas/:itemId/actions',
    addHealthActionSchema,
    async ({ healthCheck, itemId, body }) => {
      requirePhase(healthCheck, 'discuss', 'Action items can be added once the votes are revealed.');
      const area = await areaIn(healthCheck, itemId);
      if (body.ownerId) await requireMember(healthCheck.organizationId, body.ownerId);
      const [created] = await db
        .insert(healthCheckActions)
        .values({
          organizationId: healthCheck.organizationId,
          healthCheckId: healthCheck.id,
          areaId: area.id,
          title: body.title,
          ownerId: body.ownerId ?? null,
        })
        .returning({ id: healthCheckActions.id });
      await emit(healthCheck.organizationId, 'action_item.created', () =>
        actionItemPayload(healthCheck.organizationId, 'health_check', created!.id),
      );
    },
  );

  /** An action item of the health check, or a 404. */
  async function actionIn(healthCheck: HealthCheck, actionId = '') {
    if (!isUuid(actionId)) fail(404, 'Action item not found.');
    const [found] = await db
      .select({ id: healthCheckActions.id })
      .from(healthCheckActions)
      .where(
        and(
          eq(healthCheckActions.id, actionId),
          eq(healthCheckActions.healthCheckId, healthCheck.id),
        ),
      );
    return found ?? fail(404, 'Action item not found.');
  }

  action(
    'POST',
    '/actions/:itemId/owner',
    healthActionOwnerSchema,
    async ({ healthCheck, itemId, body }) => {
      const item = await actionIn(healthCheck, itemId);
      if (body.ownerId) await requireMember(healthCheck.organizationId, body.ownerId);
      await db
        .update(healthCheckActions)
        .set({ ownerId: body.ownerId })
        .where(eq(healthCheckActions.id, item.id));
    },
  );

  action(
    'POST',
    '/actions/:itemId/done',
    healthActionDoneSchema,
    async ({ healthCheck, itemId, body }) => {
      const item = await actionIn(healthCheck, itemId);
      await db
        .update(healthCheckActions)
        .set({ doneAt: body.done ? new Date() : null })
        .where(eq(healthCheckActions.id, item.id));
    },
  );

  action('DELETE', '/actions/:itemId', nothing, async ({ healthCheck, itemId }) => {
    const item = await actionIn(healthCheck, itemId);
    await db.delete(healthCheckActions).where(eq(healthCheckActions.id, item.id));
  });

  /**
   * The summary of a health check, for anyone who may see it. It is only made
   * once the votes are revealed, and holds totals only: nothing in it says who
   * voted what.
   */
  async function loadSummary(
    organizationId: string,
    id: string,
    userId: string,
    templates: SummaryTemplates,
  ) {
    const { healthCheck } =
      (await findHealthCheck(organizationId, id, userId)) ?? fail(404, 'Health check not found.');
    if (healthCheck.phase !== 'discuss') {
      fail(409, 'The summary is available once the votes are revealed.');
    }
    const state = (await loadState(organizationId, id, userId))!;
    const input: HealthSummaryInput = {
      name: state.name,
      previousName: state.previousCheck?.name ?? null,
      areas: state.areas.map((area) => ({
        name: area.name,
        result: area.result ?? noResult(),
        previous: area.previous,
        notes: area.notes,
      })),
      actions: state.actions.map((item) => ({
        title: item.title,
        area: state.areas.find((area) => area.id === item.areaId)?.name ?? null,
        owner: item.owner?.name ?? null,
        done: item.done,
      })),
    };
    return { name: state.name, text: healthCheckSummaryText(input, templates), input };
  }

  app.get<{ Params: { id: string } }>('/api/health-checks/:id/summary', async (request) => {
    const { user, organizationId } = request.org!;
    const { name, text, input } = await loadSummary(
      organizationId,
      request.params.id,
      user.id,
      await requestTemplates(request),
    );
    return { name, text, areas: input.areas, actions: input.actions };
  });

  app.get<{ Params: { id: string } }>(
    '/api/health-checks/:id/summary.md',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const templates = await requestTemplates(request);
      const summary = await loadSummary(organizationId, request.params.id, user.id, templates);
      // The file name is the health check's name with anything odd taken out.
      const file =
        summary.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'health-check';
      return reply
        .header('content-type', 'text/markdown; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file}-health-check.md"`)
        .send(healthCheckSummaryMarkdown(summary.input, templates));
    },
  );

  app.get<{ Params: { id: string } }>(
    '/ws/health-checks/:id',
    { websocket: true },
    (socket, request) => {
      const { user, organizationId } = request.org!;
      const id = request.params.id;
      const channel = channelFor(organizationId, id);
      if (!admitConnection(socket, request, channel, user.id)) return;

      // Sends are queued so that an older snapshot can never arrive after a
      // newer one. The state is loaded per person because each sees their own
      // votes, and membership is re-checked on every load. If the health check
      // does not exist or the person may not see it, the connection is dropped
      // at once.
      let queue = Promise.resolve();
      const sendState = (message: string) => {
        queue = queue
          .then(async () => {
            if (message === 'deleted') {
              socket.close(SESSION_DELETED_CLOSE_CODE, 'The health check was deleted.');
              return;
            }
            const state = await loadState(organizationId, id, user.id);
            if (state) socket.send(JSON.stringify(state));
            else socket.terminate();
          })
          .catch(() => socket.terminate());
      };

      // Ping the connection so one that silently died is dropped from presence.
      keepAlive(socket);
      const unsubscribe = pubsub.subscribe(channel, sendState);
      const leave = presence.join(channel, { userId: user.id, name: user.name });
      // Reaches this connection too, which gives it its first snapshot.
      presenceChanged(pubsub, channel);

      socket.on('close', () => {
        unsubscribe();
        leave();
        presenceChanged(pubsub, channel);
      });
    },
  );
};
