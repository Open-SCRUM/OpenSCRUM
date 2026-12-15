import {
  addHealthActionSchema,
  asyncModeSchema,
  asyncStartSchema,
  createHealthCheckSchema,
  DEFAULT_HEALTH_AREAS,
  facilitatedSchema,
  facilitatorSchema,
  guestLinkSchema,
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
  meetingPrivacySchema,
  meetingTeamSchema,
  orderHealthAreas,
  selectHealthAreaSchema,
  sendRetroActionSchema,
  SESSION_DELETED_CLOSE_CODE,
  type HealthActionState,
  type HealthAreaDefinition,
  type HealthAreaResult,
  type HealthAreaState,
  type HealthCheckAsyncState,
  type HealthCheckPhase,
  type HealthCheckState,
  type HealthHistory,
  type HealthRating,
  type HealthTrend,
  type MeetingActionsState,
  type MeetingGuestState,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  changeActionItem,
  chooseActionDestination,
  chooseDestinationSchema,
  findActionItem,
  meetingActions,
  publishActionChange,
  requireOwner,
  sendActionItem,
  sendOpenActionItems,
  sendTarget,
  teamActionsChannel,
} from './action-items.ts';
import {
  announceReveal,
  endTimeFrom,
  healthCheckProgress,
  isAsyncOpen,
  onReveal,
  revealHealthCheck,
} from './async-meetings.ts';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import {
  admitGuests,
  guestReaches,
  guestStateOf,
  meetingChannel,
  removeMeetingGuests,
  turnOffGuestLink,
  turnOnGuestLink,
  viewerOf,
  type GuestsConfig,
  type Viewer,
} from './guests.ts';
import { fail } from './http.ts';
import { checkMeetingQuota } from './quotas.ts';
import { areaName, english, type SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { meetingDefaults } from './team-settings.ts';
import {
  canAccessPrivateMeeting,
  canChangeMeetingPrivacy,
  chosenTeam,
  isTeamMember,
  privateMeetingFilter,
  teamFilter,
} from './teams.ts';
import { actionItemPayload, emit, meetingPayload } from './webhooks.ts';
import {
  healthCheckActions,
  healthCheckAreas,
  healthChecks,
  healthCheckVotes,
  members,
  users,
} from './db/schema.ts';
import { escapeMarkdown, seriesShownFor } from './retrospectives.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import {
  healthCheckActionsCodec,
  healthCheckAreasCodec,
  healthChecksCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { actionTargets } from './trackers/index.ts';

type HealthCheck = typeof healthChecks.$inferSelect;

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** A new action item, which can be given a due day as it is added. */
const addActionSchema = addHealthActionSchema.extend({ dueOn: z.iso.date().nullable().optional() });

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

/** What a new health check starts with. */
export type NewHealthCheck = {
  organizationId: string;
  name: string;
  teamId: string | null;
  /** Whether only members of `teamId` (and invited guests) can see and join it. */
  isPrivate?: boolean;
  /** Who started it, and facilitates it; null when nobody did, as for a scheduled one whose scheduler has gone. */
  createdBy: string | null;
  facilitated?: boolean;
  /** The areas to rate, in order. */
  areas: readonly HealthAreaDefinition[];
  /** For one a recurring series creates: the series, and the date it is for. */
  seriesId?: string;
  scheduledFor?: Date;
  /** For an async health check: when voting closes and results reveal automatically. */
  asyncEndsAt?: Date | null;
  /** Starting phase: 'setup' for live health checks, 'voting' when started as async. */
  phase?: HealthCheckPhase;
};

/**
 * Adds a health check with its areas, and resolves with its id. Run it in a
 * transaction, so that it is never left without its areas. A series' meeting
 * for a date that already has one is not added again: it resolves with
 * undefined instead. Webhooks are the caller's to send.
 */
export async function insertHealthCheck(
  { areas, ...values }: NewHealthCheck,
  tx: Pick<typeof db, 'insert'>,
): Promise<string | undefined> {
  const orgCrypto = await getOrgCrypto(values.organizationId);
  const [healthCheck] = await tx
    .insert(healthChecks)
    .values(healthChecksCodec.encrypt(orgCrypto, { ...values, facilitatorId: values.createdBy }))
    .onConflictDoNothing()
    .returning({ id: healthChecks.id });
  if (!healthCheck) return undefined;
  if (areas.length > 0) {
    await tx.insert(healthCheckAreas).values(
      areas.map((area, position) =>
        healthCheckAreasCodec.encrypt(orgCrypto, {
          organizationId: values.organizationId,
          healthCheckId: healthCheck.id,
          name: area.name,
          greenText: area.green,
          redText: area.red,
          position,
        }),
      ),
    );
  }
  return healthCheck.id;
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
  // Everything here needs a signed-in member of an organisation, except the
  // few routes marked `guestsAllowed`, which a guest of the health check may
  // use too: seeing it, rating the areas, and writing the notes.
  admitGuests(app, 'health-check');

  const channelFor = (organizationId: string, healthCheckId: string) =>
    meetingChannel('health-check', organizationId, healthCheckId);

  // The end-time job reveals async health checks by itself, so it tells everyone who has one open.
  const stopListening = onReveal((reveal) => {
    if (reveal.kind === 'health_check') {
      pubsub.publish(channelFor(reveal.organizationId, reveal.id), 'changed');
    }
  });
  app.addHook('onClose', async () => stopListening());

  /** The health check and the user's role, if it is in this organisation and the user may see it. */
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
    if (!row) return undefined;
    if (!(await canAccessPrivateMeeting(organizationId, row.healthCheck, userId))) return undefined;
    const orgCrypto = await getOrgCrypto(organizationId);
    return { ...row, healthCheck: healthChecksCodec.decrypt(orgCrypto, row.healthCheck) };
  }

  /**
   * The health check, if the viewer may see it. A guest sees only the health
   * check they joined, and only while they are still allowed in it. A guest
   * has no role.
   */
  async function findHealthCheckFor(viewer: Viewer, id: string) {
    if (viewer.guestOf === null) return findHealthCheck(viewer.organizationId, id, viewer.id);
    if (!(await guestReaches('health-check', viewer, id))) return undefined;
    const [healthCheck] = await db
      .select()
      .from(healthChecks)
      .where(and(eq(healthChecks.id, id), eq(healthChecks.organizationId, viewer.organizationId)));
    if (!healthCheck) return undefined;
    const orgCrypto = await getOrgCrypto(viewer.organizationId);
    return { healthCheck: healthChecksCodec.decrypt(orgCrypto, healthCheck), role: '' };
  }

  const areasOf = async (healthCheckId: string) => {
    const rows = await db
      .select()
      .from(healthCheckAreas)
      .where(eq(healthCheckAreas.healthCheckId, healthCheckId))
      .orderBy(asc(healthCheckAreas.position), asc(healthCheckAreas.id));
    if (rows.length === 0) return rows;
    const orgCrypto = await getOrgCrypto(rows[0]!.organizationId);
    return healthCheckAreasCodec.decryptAll(orgCrypto, rows);
  };

  /** The action items, each with its owner's name; "Former member" if the owner has left. */
  async function actionsOf(organizationId: string, healthCheckId: string) {
    const [rows, orgCrypto] = await Promise.all([
      db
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
        .orderBy(asc(healthCheckActions.createdAt), asc(healthCheckActions.id)),
      getOrgCrypto(organizationId),
    ]);
    return healthCheckActionsCodec.decryptAll(orgCrypto, rows).map(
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
  async function previousOf(healthCheck: HealthCheck, userId: string) {
    const [previous] = await db
      .select()
      .from(healthChecks)
      .where(
        and(
          eq(healthChecks.organizationId, healthCheck.organizationId),
          healthCheck.teamId
            ? eq(healthChecks.teamId, healthCheck.teamId)
            : isNull(healthChecks.teamId),
          privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, healthCheck.organizationId, userId),
          eq(healthChecks.phase, 'discuss'),
          lt(healthChecks.createdAt, healthCheck.createdAt),
        ),
      )
      .orderBy(desc(healthChecks.createdAt), desc(healthChecks.id))
      .limit(1);
    if (!previous) return undefined;
    const orgCrypto = await getOrgCrypto(healthCheck.organizationId);
    return healthChecksCodec.decrypt(orgCrypto, previous);
  }

  /**
   * What the viewer may see of a health check started as async, or null for a
   * live one. Preserves strict anonymity: only the viewer's own progress and
   * aggregate completion counts are ever returned — `people` is always null.
   */
  async function asyncStateOf(
    healthCheck: HealthCheck,
    viewerId: string,
    guest: boolean,
    facilitates: boolean,
  ): Promise<HealthCheckAsyncState | null> {
    if (!healthCheck.asyncEndsAt) return null;
    const open = isAsyncOpen(healthCheck);
    const state: HealthCheckAsyncState = {
      endsAt: healthCheck.asyncEndsAt.toISOString(),
      revealedAt: healthCheck.asyncRevealedAt?.toISOString() ?? null,
      open,
      mine: null,
      // Strict anonymity: never list who has voted or finished on a health check.
      people: null,
      canSwitchToLive: open && facilitates,
      completedCount: 0,
      expectedCount: 0,
    };
    if (!open) return state;
    const progress = await healthCheckProgress(healthCheck);
    if (!guest) {
      const own = progress.find((person) => person.userId === viewerId);
      state.mine = own ? { done: own.done, total: own.total, finished: own.finished } : null;
    }
    state.completedCount = progress.filter((person) => person.finished).length;
    state.expectedCount = progress.length;
    return state;
  }

  /**
   * What the viewer is allowed to see of the health check right now. A guest
   * sees what a member does of this one health check, and nothing of the
   * team's earlier ones, its other action items, or where items can be sent.
   */
  async function loadState(
    viewer: Viewer,
    id: string,
  ): Promise<(HealthCheckState & MeetingGuestState & MeetingActionsState) | undefined> {
    const found = await findHealthCheckFor(viewer, id);
    if (!found) return undefined;
    const { healthCheck, role } = found;
    const { organizationId, id: viewerId } = viewer;
    const guest = viewer.guestOf !== null;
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
        and(
          eq(healthCheckVotes.healthCheckId, healthCheck.id),
          eq(guest ? healthCheckVotes.guestId : healthCheckVotes.userId, viewerId),
        ),
      );
    // How many have voted, members and guests, and never who.
    const [{ voters = 0 } = {}] = await db
      .select({
        voters: sql<number>`(count(distinct ${healthCheckVotes.userId}) + count(distinct ${healthCheckVotes.guestId}))::int`,
      })
      .from(healthCheckVotes)
      .where(eq(healthCheckVotes.healthCheckId, healthCheck.id));

    const previousCheck = revealed && !guest ? await previousOf(healthCheck, viewerId) : undefined;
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

    const participants = presence.list(channelFor(organizationId, healthCheck.id));
    const facilitates = !guest && canFacilitate(healthCheck, viewerId);
    const canChangePrivacy =
      !guest && (await canChangeMeetingPrivacy(organizationId, healthCheck, viewerId, role));
    return {
      id: healthCheck.id,
      name: healthCheck.name,
      // `teamId` comes with the action items below.
      archived: healthCheck.archivedAt !== null,
      canDelete: !guest && canDelete(healthCheck, viewerId, role),
      facilitated: healthCheck.facilitated,
      facilitatorId: healthCheck.facilitatorId,
      // A guest runs nothing: setting up, revealing, and the link are for members.
      canFacilitate: facilitates,
      canTakeOver: isAdmin(role) && healthCheck.facilitatorId !== viewerId,
      canSetUp: !guest && canSetUp(healthCheck, viewerId, role),
      participants,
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
      actions: await actionsOf(organizationId, healthCheck.id),
      // The series is the members' to see and change.
      seriesId: guest ? null : await seriesShownFor(healthCheck),
      isPrivate: Boolean(healthCheck.isPrivate && healthCheck.teamId),
      canChangePrivacy,
      async: await asyncStateOf(healthCheck, viewerId, guest, facilitates),
      ...(await meetingActions('health-check', healthCheck, guest, guest ? undefined : viewerId)),
      sendTo: guest ? [] : await actionTargets(organizationId, healthCheck.teamId),
      ...(await guestStateOf(
        'health-check',
        healthCheck,
        viewer,
        !guest && canDelete(healthCheck, viewerId, role),
        participants.map((person) => person.userId),
      )),
    };
  }

  // The health checks in use, newest first, or with `?archived=true` the archived ones.
  // `?team=` limits them to one team's, or with `mine` to those of the person's teams.
  app.get<{ Querystring: { archived?: string; team?: string } }>('/api/health-checks', async (request) => {
    const [rows, orgCrypto] = await Promise.all([
      db
        .select({
          id: healthChecks.id,
          name: healthChecks.name,
          createdAt: healthChecks.createdAt,
          archivedAt: healthChecks.archivedAt,
          teamId: healthChecks.teamId,
          isPrivate: healthChecks.isPrivate,
          asyncEndsAt: healthChecks.asyncEndsAt,
          asyncRevealedAt: healthChecks.asyncRevealedAt,
        })
        .from(healthChecks)
        .where(
          and(
            eq(healthChecks.organizationId, request.org!.organizationId),
            request.query.archived === 'true'
              ? isNotNull(healthChecks.archivedAt)
              : isNull(healthChecks.archivedAt),
            privateMeetingFilter(
              healthChecks.teamId,
              healthChecks.isPrivate,
              request.org!.organizationId,
              request.org!.user.id,
            ),
            teamFilter(
              healthChecks.teamId,
              request.org!.organizationId,
              request.org!.user.id,
              request.query.team,
            ),
          ),
        )
        .orderBy(desc(healthChecks.archivedAt), desc(healthChecks.createdAt), desc(healthChecks.id)),
      getOrgCrypto(request.org!.organizationId),
    ]);
    return healthChecksCodec.decryptAll(orgCrypto, rows);
  });

  app.get<{ Querystring: { team?: string } }>('/api/health-checks/start-defaults', async (request) => {
    const { organizationId } = request.org!;
    const teamId = request.query.team ? await chosenTeam(organizationId, { teamId: request.query.team }) : null;
    const defaults = await meetingDefaults(organizationId, teamId);
    return { isPrivate: defaults.privateHealthChecks };
  });

  app.post('/api/health-checks', async (request) => {
    const body = createHealthCheckSchema.safeParse(request.body);
    if (!body.success) fail(400, 'A health check needs a name.');
    const { user, organizationId } = request.org!;
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const teamId = await chosenTeam(organizationId, request.body);
    const asyncEndsAt = endTimeFrom(request.body);
    const defaults = await meetingDefaults(organizationId, teamId);
    const isPrivate = body.data.isPrivate ?? (teamId ? defaults.privateHealthChecks : false);
    if (isPrivate && !teamId) {
      fail(400, 'Choose a team to start a private health check.');
    }
    if (isPrivate && teamId && !(await isTeamMember(organizationId, teamId, user.id))) {
      fail(403, 'Only members of the team can start a private health check for it.');
    }
    const id = await db.transaction((tx) =>
      insertHealthCheck(
        {
          organizationId,
          name: body.data.name,
          teamId,
          isPrivate,
          createdBy: user.id,
          areas: DEFAULT_HEALTH_AREAS,
          asyncEndsAt,
          // Async health checks open straight into voting so everyone can submit in their own time.
          phase: asyncEndsAt ? 'voting' : 'setup',
        },
        tx,
      ),
    );
    if (!isPrivate) {
      await emit(organizationId, 'meeting.created', () => meetingPayload(organizationId, 'health_check', id!));
    }
    return { id };
  });

  /**
   * How one area went in each of a team's past health checks, oldest first.
   * `?team=` is a team's id; without it, the organisation-wide health checks.
   * Only revealed health checks count, and only their totals are sent.
   */
  app.get<{ Querystring: { team?: string } }>('/api/health-checks/history', async (request) => {
    const { organizationId, user } = request.org!;
    const teamId = await chosenTeam(organizationId, { teamId: request.query.team ?? null });
    const orgCrypto = await getOrgCrypto(organizationId);
    const checks = healthChecksCodec.decryptAll(
      orgCrypto,
      (
        await db
          .select({ id: healthChecks.id, name: healthChecks.name, createdAt: healthChecks.createdAt })
          .from(healthChecks)
          .where(
            and(
              eq(healthChecks.organizationId, organizationId),
              teamId ? eq(healthChecks.teamId, teamId) : isNull(healthChecks.teamId),
              privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, organizationId, user.id),
              eq(healthChecks.phase, 'discuss'),
            ),
          )
          .orderBy(desc(healthChecks.createdAt), desc(healthChecks.id))
          .limit(12)
      ).reverse(),
    );

    const ids = checks.map((check) => check.id);
    const areas = ids.length
      ? healthCheckAreasCodec.decryptAll(
          orgCrypto,
          await db
            .select()
            .from(healthCheckAreas)
            .where(inArray(healthCheckAreas.healthCheckId, ids))
            .orderBy(asc(healthCheckAreas.position)),
        )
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

  app.get<{ Params: { id: string } }>(
    '/api/health-checks/:id',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request) =>
      (await loadState(viewerOf(request), request.params.id)) ?? fail(404, 'Health check not found.'),
  );

  /**
   * Registers something people can do in a health check. It checks the health
   * check and the request body, runs `handler`, then tells everyone who has it
   * open that it changed. If `handler` resolves with something, that is the
   * response. An archived health check is read-only, so actions are refused on
   * it unless they are marked `whileArchived`. In a facilitated one, actions
   * marked `facilitatorOnly` are refused for everyone but the facilitator.
   * Only actions marked `guestsAllowed` can be used by a guest of the health check.
   */
  function action<Body>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<Body>,
    handler: (context: {
      healthCheck: HealthCheck;
      body: Body;
      /** The member's user id, or for a guest their guest id. */
      userId: string;
      /** Whether the person is a guest of the health check rather than a member. */
      guest: boolean;
      role: string;
      itemId: string | undefined;
    }) => Promise<unknown>,
    { whileArchived = false, facilitatorOnly = false, guestsAllowed = false } = {},
  ) {
    app.route<{ Params: { id: string; itemId?: string } }>({
      method,
      url: `/api/health-checks/:id${path}`,
      config: { guestsAllowed } satisfies GuestsConfig,
      async handler(request, reply) {
        const viewer = viewerOf(request);
        const { healthCheck, role } =
          (await findHealthCheckFor(viewer, request.params.id)) ?? fail(404, 'Health check not found.');
        if (healthCheck.archivedAt && !whileArchived) {
          fail(409, 'This health check is archived. Restore it to make changes.');
        }
        if (facilitatorOnly && !canFacilitate(healthCheck, viewer.id)) {
          fail(403, 'Only the host can do that.');
        }
        const body = schema.safeParse(request.body ?? {});
        if (!body.success) fail(400, body.error.issues[0]?.message ?? 'Invalid request.');

        const result = await handler({
          healthCheck,
          body: body.data,
          userId: viewer.id,
          guest: viewer.guestOf !== null,
          role,
          itemId: request.params.itemId,
        });
        pubsub.publish(channelFor(viewer.organizationId, healthCheck.id), 'changed');
        return result === undefined ? reply.code(204).send() : result;
      },
    });
  }

  const nothing = z.object({});

  action('POST', '/name', createHealthCheckSchema, async ({ healthCheck, body }) => {
    const orgCrypto = await getOrgCrypto(healthCheck.organizationId);
    await db
      .update(healthChecks)
      .set(healthChecksCodec.encrypt(orgCrypto, { name: body.name }))
      .where(eq(healthChecks.id, healthCheck.id));
  });

  // Anyone who can rename a health check can move it to another team, or to the whole organisation.
  // Its action items move to the other team's list with it.
  action('POST', '/team', meetingTeamSchema, async ({ healthCheck, body, userId }) => {
    const teamId = await chosenTeam(healthCheck.organizationId, body);
    if (healthCheck.isPrivate && teamId && !(await isTeamMember(healthCheck.organizationId, teamId, userId))) {
      fail(403, 'You must be a member of that team to move a private health check to it.');
    }
    await db
      .update(healthChecks)
      .set({ teamId, ...(teamId === null && { isPrivate: false }) })
      .where(eq(healthChecks.id, healthCheck.id));
    pubsub.publish(teamActionsChannel(healthCheck.organizationId, healthCheck.teamId), 'changed');
    pubsub.publish(teamActionsChannel(healthCheck.organizationId, teamId), 'changed');
  });

  // Turns team-only privacy on or off. Only a team's health check can be private,
  // and only someone in the team who created it, hosts it, or administers the team or organisation.
  action('POST', '/privacy', meetingPrivacySchema, async ({ healthCheck, body, userId, role }) => {
    if (!healthCheck.teamId) fail(400, 'Only a team’s health check can be private.');
    if (!(await canChangeMeetingPrivacy(healthCheck.organizationId, healthCheck, userId, role))) {
      fail(403, 'Only whoever started the health check, the host, a team admin, an owner or an admin in the team can do that.');
    }
    await db
      .update(healthChecks)
      .set({ isPrivate: body.isPrivate })
      .where(eq(healthChecks.id, healthCheck.id));
    pubsub.publish(teamActionsChannel(healthCheck.organizationId, healthCheck.teamId), 'changed');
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

  // An archived health check is read-only, so its guests have nothing left to
  // do: they are removed, and the link opens nothing until it is restored.
  // Votes they cast before the reveal go with them; revealed ones stay, with
  // nobody's name on them (see removeMeetingGuests).
  action('POST', '/archive', nothing, async ({ healthCheck }) => {
    await db
      .update(healthChecks)
      .set({ archivedAt: new Date() })
      .where(eq(healthChecks.id, healthCheck.id));
    await removeMeetingGuests('health-check', healthCheck.id);
    if (!healthCheck.isPrivate) {
      await emit(healthCheck.organizationId, 'meeting.archived', () =>
        meetingPayload(healthCheck.organizationId, 'health_check', healthCheck.id),
      );
    }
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
    // Its action items are gone from the team's list too.
    pubsub.publish(teamActionsChannel(organizationId, healthCheck.teamId), 'changed');
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'meeting.deleted',
      targetType: 'meeting',
      targetId: healthCheck.id,
      metadata: { meetingType: 'health-check', name: healthCheck.name, teamId: healthCheck.teamId },
    });
    return reply.code(204).send();
  });

  // The guest link, as planning poker's. Whoever started the health check, an
  // owner or an admin can turn it on, replace it or turn it off. Replacing or
  // turning it off removes the guests who joined by it, and the change tells
  // their connections to close.
  const requireGuestManager = (healthCheck: HealthCheck, userId: string, role: string) => {
    if (!canDelete(healthCheck, userId, role)) {
      fail(403, 'Only whoever started the health check, an owner or an admin can do that.');
    }
  };

  action('POST', '/guest-link', guestLinkSchema, async ({ healthCheck, body, userId, role }) => {
    requireGuestManager(healthCheck, userId, role);
    if (isAsyncOpen(healthCheck)) fail(409, 'Guests cannot join while a health check is async.');
    await turnOnGuestLink('health-check', healthCheck, body.expiresInDays);
  });

  action(
    'DELETE',
    '/guest-link',
    nothing,
    async ({ healthCheck, userId, role }) => {
      requireGuestManager(healthCheck, userId, role);
      await turnOffGuestLink('health-check', healthCheck.id);
    },
    { whileArchived: true },
  );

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
    if (!area) fail(404, 'Area not found.');
    const orgCrypto = await getOrgCrypto(healthCheck.organizationId);
    return healthCheckAreasCodec.decrypt(orgCrypto, area);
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
    const orgCrypto = await getOrgCrypto(healthCheck.organizationId);
    await db.insert(healthCheckAreas).values(
      healthCheckAreasCodec.encrypt(orgCrypto, {
        organizationId: healthCheck.organizationId,
        healthCheckId: healthCheck.id,
        name: body.name,
        greenText: body.green,
        redText: body.red,
        position: Math.max(-1, ...areas.map((area) => area.position)) + 1,
      }),
    );
  });

  action('DELETE', '/areas/:itemId', nothing, async ({ healthCheck, itemId, userId, role }) => {
    requireSetUp(healthCheck, userId, role);
    requirePhase(healthCheck, 'setup', 'Areas can only be changed before voting starts.');
    const area = await areaIn(healthCheck, itemId);
    await db.delete(healthCheckAreas).where(eq(healthCheckAreas.id, area.id));
  });

  action('POST', '/start', asyncStartSchema, async ({ healthCheck, body, userId, role }) => {
    requireSetUp(healthCheck, userId, role);
    requirePhase(healthCheck, 'setup', 'Voting has already started.');
    if ((await areasOf(healthCheck.id)).length === 0) fail(409, 'Add at least one area to vote on.');
    const asyncEndsAt = endTimeFrom(body);
    await db
      .update(healthChecks)
      .set({ phase: 'voting', ...(asyncEndsAt ? { asyncEndsAt } : {}) })
      .where(eq(healthChecks.id, healthCheck.id));
  });

  // A guest votes as a member does, and as secretly.
  action(
    'POST',
    '/votes',
    healthVoteSchema,
    async ({ healthCheck, body, userId, guest }) => {
      requirePhase(healthCheck, 'voting', 'Votes can only be cast while voting is open.');
      if (isAsyncOpen(healthCheck) && healthCheck.asyncEndsAt!.getTime() <= Date.now()) {
        fail(409, 'Voting on this health check has ended.');
      }
      const area = await areaIn(healthCheck, body.areaId);
      await db
        .insert(healthCheckVotes)
        .values({
          organizationId: healthCheck.organizationId,
          healthCheckId: healthCheck.id,
          areaId: area.id,
          ...(guest ? { guestId: userId } : { userId }),
          rating: body.rating,
          trend: body.trend ?? null,
        })
        .onConflictDoUpdate({
          target: guest
            ? [healthCheckVotes.areaId, healthCheckVotes.guestId]
            : [healthCheckVotes.areaId, healthCheckVotes.userId],
          set: { rating: body.rating, trend: body.trend ?? null },
        });
    },
    { guestsAllowed: true },
  );

  // Anyone can reveal the votes, or only the facilitator in a facilitated
  // health check. The areas then start from the one that most needs discussing.
  action(
    'POST',
    '/reveal',
    nothing,
    async ({ healthCheck }) => {
      requirePhase(healthCheck, 'voting', 'The votes can only be revealed while voting is open.');
      if (isAsyncOpen(healthCheck)) {
        if (await revealHealthCheck(healthCheck.id)) {
          if (!healthCheck.isPrivate) {
            await announceReveal('health_check', healthCheck.organizationId, healthCheck.id);
          }
        }
        return;
      }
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

  // Switches an async health check to live now: anonymous vote totals are
  // revealed and the health check moves to live discussion. Asking when it is
  // already revealed does nothing, so two clicks at once agree.
  action(
    'POST',
    '/mode',
    asyncModeSchema,
    async ({ healthCheck, body }) => {
      if (body.mode === 'async') {
        fail(409, 'A health check can only be started as async. It cannot be switched to async.');
      }
      if (!isAsyncOpen(healthCheck)) return;
      if (await revealHealthCheck(healthCheck.id)) {
        if (!healthCheck.isPrivate) {
          await announceReveal('health_check', healthCheck.organizationId, healthCheck.id);
        }
      }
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

  action(
    'POST',
    '/areas/:itemId/notes',
    healthNotesSchema,
    async ({ healthCheck, itemId, body }) => {
      requirePhase(healthCheck, 'discuss', 'Notes can be written once the votes are revealed.');
      const area = await areaIn(healthCheck, itemId);
      const orgCrypto = await getOrgCrypto(healthCheck.organizationId);
      await db
        .update(healthCheckAreas)
        .set(healthCheckAreasCodec.encrypt(orgCrypto, { notes: body.notes }))
        .where(eq(healthCheckAreas.id, area.id));
    },
    { guestsAllowed: true },
  );

  // Anyone in the health check can add an action item, a guest too. An item
  // a guest adds has no owner: owners are the team's members, whom a guest
  // does not see. The item goes on the team's action list.
  action(
    'POST',
    '/areas/:itemId/actions',
    addActionSchema,
    async ({ healthCheck, itemId, body, guest }) => {
      requirePhase(healthCheck, 'discuss', 'Action items can be added once the votes are revealed.');
      const area = await areaIn(healthCheck, itemId);
      if (body.ownerId) {
        if (guest) fail(403, 'Only members can choose who owns an action item.');
        await requireOwner(healthCheck.organizationId, healthCheck.teamId, body.ownerId);
      }
      const orgCrypto = await getOrgCrypto(healthCheck.organizationId);
      const [created] = await db
        .insert(healthCheckActions)
        .values(
          healthCheckActionsCodec.encrypt(orgCrypto, {
            organizationId: healthCheck.organizationId,
            healthCheckId: healthCheck.id,
            areaId: area.id,
            title: body.title,
            ownerId: body.ownerId ?? null,
            dueOn: body.dueOn ?? null,
          }),
        )
        .returning({ id: healthCheckActions.id });
      pubsub.publish(teamActionsChannel(healthCheck.organizationId, healthCheck.teamId), 'changed');
      if (!healthCheck.isPrivate) {
        await emit(healthCheck.organizationId, 'action_item.created', () =>
          actionItemPayload(healthCheck.organizationId, 'health_check', created!.id),
        );
      }
    },
    { guestsAllowed: true },
  );

  /** An action item of the health check, or a 404. */
  async function actionIn(healthCheck: HealthCheck, actionId = '') {
    const item = await findActionItem(healthCheck.organizationId, 'health-check', actionId);
    return item?.meeting.id === healthCheck.id ? item : fail(404, 'Action item not found.');
  }

  action(
    'POST',
    '/actions/:itemId/owner',
    healthActionOwnerSchema,
    async ({ healthCheck, itemId, body }) => {
      const item = await actionIn(healthCheck, itemId);
      await changeActionItem(item, { ownerId: body.ownerId });
      publishActionChange(pubsub, item);
    },
  );

  action(
    'POST',
    '/actions/:itemId/done',
    healthActionDoneSchema,
    async ({ healthCheck, itemId, body }) => {
      const item = await actionIn(healthCheck, itemId);
      await changeActionItem(item, { status: body.done ? 'done' : 'open' });
      publishActionChange(pubsub, item);
    },
  );

  action('DELETE', '/actions/:itemId', nothing, async ({ healthCheck, itemId }) => {
    const item = await actionIn(healthCheck, itemId);
    await db.delete(healthCheckActions).where(eq(healthCheckActions.id, item.id));
    publishActionChange(pubsub, item);
  });

  // Sending action items to Jira or Linear works as a retrospective's does,
  // and goes to the same place in the tracker.
  action('POST', '/send-destination', chooseDestinationSchema, async ({ healthCheck, body }) => {
    await chooseActionDestination(healthCheck.organizationId, body);
  });

  action(
    'POST',
    '/actions/:itemId/send',
    sendRetroActionSchema,
    async ({ healthCheck, body, itemId }) => {
      const item = await actionIn(healthCheck, itemId);
      const target = await sendTarget(healthCheck.organizationId, body.provider, healthCheck.teamId);
      await sendActionItem('health-check', healthCheck.organizationId, item.id, body.provider, target);
      publishActionChange(pubsub, item);
    },
  );

  // Sends every open action item of this health check that has not been sent.
  action('POST', '/send-all', sendRetroActionSchema, async ({ healthCheck, body }) => {
    const target = await sendTarget(healthCheck.organizationId, body.provider, healthCheck.teamId);
    await sendOpenActionItems('health-check', healthCheck, body.provider, target);
    pubsub.publish(teamActionsChannel(healthCheck.organizationId, healthCheck.teamId), 'changed');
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
    const state = (await loadState({ id: userId, name: '', organizationId, guestOf: null }, id))!;
    const input: HealthSummaryInput = {
      name: state.name,
      previousName: state.previousCheck?.name ?? null,
      areas: state.areas.map((area) => ({
        name: area.name,
        result: area.result ?? noResult(),
        previous: area.previous,
        notes: area.notes,
      })),
      // A dropped item is no longer something the team agreed to do, so it is left out.
      actions: state.actions
        .filter((item) => state.actionItems.find((entry) => entry.id === item.id)?.status !== 'dropped')
        .map((item) => ({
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
    { websocket: true, config: { guestsAllowed: true } satisfies GuestsConfig },
    (socket, request) => {
      const viewer = viewerOf(request);
      const { organizationId } = viewer;
      const id = request.params.id;
      // A guest never joins the channel of any health check but their own.
      if (viewer.guestOf !== null && viewer.guestOf !== id) {
        setImmediate(() => socket.terminate());
        return;
      }
      const channel = channelFor(organizationId, id);
      if (!admitConnection(socket, request, channel, viewer.id)) return;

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
            const state = await loadState(viewer, id);
            if (state) socket.send(JSON.stringify(state));
            else socket.terminate();
          })
          .catch(() => socket.terminate());
      };

      let closed = false;
      let joined = false;
      let unsubscribe = () => {};
      let unsubscribeTeam = () => {};
      let leave = () => {};
      let expiry: ReturnType<typeof setTimeout> | undefined;

      socket.on('close', () => {
        closed = true;
        clearTimeout(expiry);
        unsubscribe();
        unsubscribeTeam();
        leave();
        if (joined) presenceChanged(pubsub, channel);
      });

      void findHealthCheckFor(viewer, id).then(
        (found) => {
          if (closed || socket.readyState !== socket.OPEN) return;
          if (!found) {
            socket.terminate();
            return;
          }
          // Ping the connection so one that silently died is dropped from presence.
          keepAlive(socket);
          unsubscribe = pubsub.subscribe(channel, sendState);
          // A member also sees the team's open action items, which change from its other meetings and its list.
          if (viewer.guestOf === null) {
            unsubscribeTeam = pubsub.subscribe(
              teamActionsChannel(organizationId, found.healthCheck.teamId),
              sendState,
            );
          }
          leave = presence.join(channel, { userId: viewer.id, name: viewer.name });
          joined = true;
          // A guest's time is up when their identity expires, even if nothing is sent.
          expiry = request.meetingGuest
            ? setTimeout(() => socket.terminate(), request.meetingGuest.expiresAt.getTime() - Date.now())
            : undefined;
          // Reaches this connection too, which gives it its first snapshot.
          presenceChanged(pubsub, channel);
        },
        () => socket.terminate(),
      );
    },
  );
};
