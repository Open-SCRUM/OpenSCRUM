import {
  addConfidenceActionSchema,
  addConfidenceRiskSchema,
  confidenceBallotSchema,
  confidenceVotePromptSchema,
  createConfidenceVoteSchema,
  facilitatedSchema,
  facilitatorSchema,
  facilitatorVotesSchema,
  guestLinkSchema,
  isConfidenceConcern,
  meetingTeamSchema,
  planningRoleSchema,
  promoteConfidenceRiskSchema,
  renameSessionSchema,
  sendRetroActionSchema,
  SESSION_DELETED_CLOSE_CODE,
  startContextConfidenceVoteSchema,
  summarizeConfidenceVotes,
  type ConfidenceValue,
  type ConfidenceVoteBallot,
  type ConfidenceVoteContext,
  type ConfidenceVoteListItem,
  type ConfidenceVotePreview,
  type ConfidenceVoteState,
  type ConfidenceVoteSummary,
  type ConfidenceVoteSummaryData,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  actionOwnersOf,
  listActionItems,
  publishActionChange,
  requireOwner,
  sendActionItem,
  sendTarget,
} from './action-items.ts';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import {
  capacityPlans,
  confidenceVoteActions,
  confidenceVoteBallots,
  confidenceVoteGuests,
  confidenceVoteObservers,
  confidenceVoteRisks,
  confidenceVotes,
  members,
  organisations,
  planningGuests,
  planningObservers,
  planningSessions,
  sprints,
  teamMembers,
  users,
} from './db/schema.ts';
import {
  findGuest,
  findMeetingGuest,
  guestOf,
  meetingGuestOf,
  turnOffGuestLink,
  turnOnGuestLink,
  type Guest,
  type MeetingGuest,
} from './guests.ts';
import { fail } from './http.ts';
import { english, type SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import {
  capacityPlansCodec,
  confidenceVoteActionsCodec,
  confidenceVoteGuestsCodec,
  confidenceVoteRisksCodec,
  confidenceVotesCodec,
  planningGuestsCodec,
  planningSessionsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { attachment } from './pdf.ts';
import { checkMeetingQuota } from './quotas.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { fileNameOf } from './summary.ts';
import { chosenTeam, teamFilter } from './teams.ts';
import { actionTargets } from './trackers/index.ts';

type ConfidenceVoteRow = typeof confidenceVotes.$inferSelect;
type PlanningSessionRow = typeof planningSessions.$inferSelect;

type ConfidenceGuestsConfig = { guestsAllowed?: boolean };

/** Who is viewing/acting on a confidence vote: a member, a standalone guest, or a planning session guest. */
type ConfidenceViewer = {
  id: string;
  name: string;
  organizationId: string;
  role: string;
  kind: 'member' | 'guest' | 'planning-guest';
  /** For `guest`: the confidence vote id. For `planning-guest`: the planning session id. */
  scopeId: string | null;
};

declare module 'fastify' {
  interface FastifyRequest {
    confidenceGuest: MeetingGuest | null;
    confidencePlanningGuest: Guest | null;
  }
}

const isUuid = (value: string) => z.uuid().safeParse(value).success;
const isAdmin = (role: string) => role === 'owner' || role === 'admin';

export const confidenceVoteChannel = (organizationId: string, voteId: string) =>
  `org:${organizationId}:confidence-vote:${voteId}`;

const planningChannel = (organizationId: string, sessionId: string) =>
  `org:${organizationId}:planning:${sessionId}`;

const capacityChannel = (organizationId: string, planId: string) =>
  `org:${organizationId}:capacity:${planId}`;

const contextOf = (vote: Pick<ConfidenceVoteRow, 'planningSessionId' | 'capacityPlanId'>): ConfidenceVoteContext =>
  vote.planningSessionId ? 'planning' : vote.capacityPlanId ? 'capacity' : 'standalone';

// ── Shared helpers exported for planning, capacity, sprints & summaries ─────

/** Deletes any unrevealed confidence vote ballot cast by a planning participant who became an observer. */
export async function deleteUnrevealedConfidenceBallotsForPlanningPerson(
  sessionId: string,
  person: { userId: string } | { guestId: string },
) {
  const [vote] = await db
    .select({ id: confidenceVotes.id, revealedAt: confidenceVotes.revealedAt })
    .from(confidenceVotes)
    .where(eq(confidenceVotes.planningSessionId, sessionId));
  if (!vote || vote.revealedAt !== null) return;
  await db
    .delete(confidenceVoteBallots)
    .where(
      and(
        eq(confidenceVoteBallots.confidenceVoteId, vote.id),
        'userId' in person
          ? eq(confidenceVoteBallots.userId, person.userId)
          : eq(confidenceVoteBallots.planningGuestId, person.guestId),
      ),
    );
}

/** Keeps an attached planning confidence vote's team in sync when its planning session moves teams. */
export async function syncConfidenceVoteTeamForPlanning(sessionId: string, teamId: string | null) {
  await db
    .update(confidenceVotes)
    .set({ teamId, updatedAt: new Date() })
    .where(eq(confidenceVotes.planningSessionId, sessionId));
}

/** Lightweight preview for a planning session or capacity plan. Never leaks scores before reveal. */
export async function loadConfidenceVotePreview(
  by: { planningSessionId: string } | { capacityPlanId: string },
): Promise<ConfidenceVotePreview | null> {
  const [vote] = await db
    .select({
      id: confidenceVotes.id,
      round: confidenceVotes.round,
      revealedAt: confidenceVotes.revealedAt,
    })
    .from(confidenceVotes)
    .where(
      'planningSessionId' in by
        ? eq(confidenceVotes.planningSessionId, by.planningSessionId)
        : eq(confidenceVotes.capacityPlanId, by.capacityPlanId),
    );
  if (!vote) return null;
  const ballots = await db
    .select({ value: confidenceVoteBallots.value })
    .from(confidenceVoteBallots)
    .where(eq(confidenceVoteBallots.confidenceVoteId, vote.id));
  const revealed = vote.revealedAt !== null;
  if (!revealed) {
    return {
      id: vote.id,
      round: vote.round,
      revealed: false,
      voteCount: ballots.length,
      average: null,
      concernCount: 0,
    };
  }
  const stats = summarizeConfidenceVotes(ballots.map((b) => b.value));
  return {
    id: vote.id,
    round: vote.round,
    revealed: true,
    voteCount: stats.count,
    average: stats.average,
    concernCount: stats.concernCount,
  };
}

/**
 * Loads decrypted summary data for a confidence vote (by its own id, or by its
 * parent planning session / capacity plan). Never returns stats or individual
 * concerns before the votes are revealed.
 */
export async function loadConfidenceVoteSummaryData(
  by: { id: string } | { planningSessionId: string } | { capacityPlanId: string },
): Promise<ConfidenceVoteSummaryData | null> {
  const [raw] = await db
    .select()
    .from(confidenceVotes)
    .where(
      'id' in by
        ? eq(confidenceVotes.id, by.id)
        : 'planningSessionId' in by
          ? eq(confidenceVotes.planningSessionId, by.planningSessionId)
          : eq(confidenceVotes.capacityPlanId, by.capacityPlanId),
    );
  if (!raw) return null;
  const orgCrypto = await getOrgCrypto(raw.organizationId);
  const vote = confidenceVotesCodec.decrypt(orgCrypto, raw);
  const revealed = vote.revealedAt !== null;

  const [rawBallots, rawRisks, rawActions] = await Promise.all([
    revealed
      ? db
          .select({
            value: confidenceVoteBallots.value,
            userName: users.name,
            guestName: confidenceVoteGuests.name,
            planningGuestName: planningGuests.name,
          })
          .from(confidenceVoteBallots)
          .leftJoin(users, eq(users.id, confidenceVoteBallots.userId))
          .leftJoin(confidenceVoteGuests, eq(confidenceVoteGuests.id, confidenceVoteBallots.guestId))
          .leftJoin(planningGuests, eq(planningGuests.id, confidenceVoteBallots.planningGuestId))
          .where(eq(confidenceVoteBallots.confidenceVoteId, vote.id))
      : [],
    db
      .select()
      .from(confidenceVoteRisks)
      .where(eq(confidenceVoteRisks.confidenceVoteId, vote.id))
      .orderBy(asc(confidenceVoteRisks.createdAt), asc(confidenceVoteRisks.id)),
    db
      .select({
        title: confidenceVoteActions.title,
        doneAt: confidenceVoteActions.doneAt,
        droppedAt: confidenceVoteActions.droppedAt,
        ownerName: users.name,
      })
      .from(confidenceVoteActions)
      .leftJoin(users, eq(users.id, confidenceVoteActions.ownerId))
      .where(eq(confidenceVoteActions.confidenceVoteId, vote.id))
      .orderBy(asc(confidenceVoteActions.createdAt), asc(confidenceVoteActions.id)),
  ]);

  const stats = revealed ? summarizeConfidenceVotes(rawBallots.map((b) => b.value)) : null;
  const concerns = revealed
    ? rawBallots
        .filter((b) => isConfidenceConcern(b.value))
        .map((b) => ({
          name:
            b.userName ??
            (b.guestName !== null
              ? confidenceVoteGuestsCodec.decrypt(orgCrypto, { name: b.guestName }).name
              : null) ??
            (b.planningGuestName !== null
              ? planningGuestsCodec.decrypt(orgCrypto, { name: b.planningGuestName }).name
              : null) ??
            'Former member',
          value: b.value as ConfidenceValue,
        }))
        .sort((a, b) => a.value - b.value || a.name.localeCompare(b.name))
    : [];

  const risks = confidenceVoteRisksCodec.decryptAll(orgCrypto, rawRisks).map((r) => ({
    text: r.text,
    authorName: r.authorName,
    promoted: r.actionId !== null,
  }));

  const actions = rawActions.map((a) => ({
    title: confidenceVoteActionsCodec.decrypt(orgCrypto, { title: a.title }).title,
    owner: a.ownerName,
    status: (a.doneAt === null ? 'open' : a.droppedAt !== null ? 'dropped' : 'done') as 'open' | 'done' | 'dropped',
  }));

  return {
    id: vote.id,
    name: vote.name,
    prompt: vote.prompt,
    round: vote.round,
    revealed,
    stats,
    concerns,
    risks,
    actions,
  };
}

/**
 * Plain-text section lines for an embedded or standalone confidence vote summary.
 * Formatted to parse cleanly through `summarySections()` for PDF and Confluence exports.
 */
export function confidenceVoteSummaryLines(
  data: ConfidenceVoteSummaryData,
  templates: SummaryTemplates = english,
  { includeHeading = true } = {},
): string[] {
  const c = templates.confidenceVote;
  const lines: string[] = [];
  if (includeHeading) lines.push(c.sectionHeading);
  const prompt = data.prompt.trim() || c.defaultPrompt;
  lines.push(`• ${prompt}`);

  if (!data.revealed || !data.stats) {
    lines.push(`• ${c.notRevealed}`);
  } else if (data.stats.average !== null) {
    lines.push(`• ${c.averageLine(templates.number(data.stats.average), data.stats.count, data.round)}`);
    const spreadParts = ([5, 4, 3, 2, 1] as const)
      .filter((score) => data.stats!.spread[score] > 0)
      .map((score) => c.spreadEntry(score, data.stats!.spread[score]))
      .join(' · ');
    if (spreadParts) lines.push(`• ${c.spreadLine(spreadParts)}`);
    if (data.concerns.length > 0) {
      lines.push(`• ${c.concernsHeading}: ${data.concerns.map((item) => c.concernEntry(item.name, item.value)).join(', ')}`);
    } else {
      lines.push(`• ${c.noConcerns}`);
    }
  }

  if (data.risks.length > 0) {
    lines.push('', c.risksHeading);
    for (const risk of data.risks) {
      lines.push(`• ${c.riskEntry(risk.text, risk.authorName, risk.promoted)}`);
    }
  }

  if (data.actions.length > 0) {
    lines.push('', c.actionsHeading);
    for (const action of data.actions) {
      const status = action.status === 'done' ? c.done : action.status === 'dropped' ? c.dropped : c.open;
      const meta = [status, action.owner].filter(Boolean).join(', ');
      lines.push(`• ${action.title} (${meta})`);
    }
  }

  return lines;
}

/** Standalone confidence vote plain-text summary (used by PDF & Confluence too). */
export function confidenceVoteSummaryText(
  data: ConfidenceVoteSummaryData,
  templates: SummaryTemplates = english,
): string {
  const lines = [templates.confidenceVote.title(data.name), ''];
  lines.push(...confidenceVoteSummaryLines(data, templates, { includeHeading: true }));
  return lines.join('\n');
}

/** Markdown section lines for an embedded or standalone confidence vote summary. */
export function confidenceVoteSummaryMarkdownLines(
  data: ConfidenceVoteSummaryData,
  templates: SummaryTemplates = english,
): string[] {
  const c = templates.confidenceVote;
  const lines: string[] = [`## ${c.sectionHeading}`, ''];
  const prompt = data.prompt.trim() || c.defaultPrompt;
  lines.push(`_${prompt}_`, '');

  if (!data.revealed || !data.stats) {
    lines.push(`- ${c.notRevealed}`);
  } else if (data.stats.average !== null) {
    lines.push(`- **${c.averageLine(templates.number(data.stats.average), data.stats.count, data.round)}**`);
    const spreadParts = ([5, 4, 3, 2, 1] as const)
      .filter((score) => data.stats!.spread[score] > 0)
      .map((score) => c.spreadEntry(score, data.stats!.spread[score]))
      .join(' · ');
    if (spreadParts) lines.push(`- ${c.spreadLine(spreadParts)}`);
    if (data.concerns.length > 0) {
      lines.push(
        `- **${c.concernsHeading}:** ${data.concerns.map((item) => c.concernEntry(item.name, item.value)).join(', ')}`,
      );
    } else {
      lines.push(`- ${c.noConcerns}`);
    }
  }

  if (data.risks.length > 0) {
    lines.push('', `### ${c.risksHeading}`, '');
    for (const risk of data.risks) {
      lines.push(`- ${c.riskEntry(risk.text, risk.authorName, risk.promoted)}`);
    }
  }

  if (data.actions.length > 0) {
    lines.push('', `### ${c.actionsHeading}`, '');
    for (const action of data.actions) {
      const box = action.status === 'done' ? '[x]' : '[ ]';
      const status = action.status === 'done' ? c.done : action.status === 'dropped' ? c.dropped : c.open;
      const meta = [status, action.owner].filter(Boolean).join(', ');
      lines.push(`- ${box} ${action.title} _(${meta})_`);
    }
  }

  return lines;
}

/** Standalone confidence vote Markdown export. */
export function confidenceVoteSummaryMarkdown(
  data: ConfidenceVoteSummaryData,
  templates: SummaryTemplates = english,
): string {
  const lines = [`# ${templates.confidenceVote.title(data.name)}`, ''];
  lines.push(...confidenceVoteSummaryMarkdownLines(data, templates));
  return `${lines.join('\n')}\n`;
}

// ── Routes ──────────────────────────────────────────────────────────────────

export const confidenceVoteRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> = async (
  app,
  { pubsub, presence },
) => {
  app.decorateRequest('confidenceGuest', null);
  app.decorateRequest('confidencePlanningGuest', null);

  app.addHook('preValidation', async (request, reply) => {
    if (!(request.routeOptions.config as ConfidenceGuestsConfig).guestsAllowed) {
      return app.requireOrg(request, reply);
    }
    request.org = await app.findOrg(request);
    if (request.org) return;
    request.confidenceGuest = (await meetingGuestOf(request, 'confidence-vote')) ?? null;
    if (request.confidenceGuest) return;
    request.confidencePlanningGuest = (await guestOf(request)) ?? null;
    if (request.confidencePlanningGuest) return;
    return reply.code(401).send({ error: 'Not signed in to an organisation' });
  });

  const viewerOf = (request: FastifyRequest): ConfidenceViewer => {
    if (request.org) {
      return {
        id: request.org.user.id,
        name: request.org.user.name,
        organizationId: request.org.organizationId,
        role: request.org.role,
        kind: 'member',
        scopeId: null,
      };
    }
    if (request.confidenceGuest) {
      return {
        id: request.confidenceGuest.id,
        name: request.confidenceGuest.name,
        organizationId: request.confidenceGuest.organizationId,
        role: '',
        kind: 'guest',
        scopeId: request.confidenceGuest.meetingId,
      };
    }
    return {
      id: request.confidencePlanningGuest!.id,
      name: request.confidencePlanningGuest!.name,
      organizationId: request.confidencePlanningGuest!.organizationId,
      role: '',
      kind: 'planning-guest',
      scopeId: request.confidencePlanningGuest!.sessionId,
    };
  };

  /** Loads the confidence vote and (if attached) its parent planning session, checking viewer access. */
  async function findVoteFor(
    viewer: ConfidenceViewer,
    voteId: string,
  ): Promise<{ vote: ConfidenceVoteRow; parentSession: PlanningSessionRow | null; role: string } | undefined> {
    if (!isUuid(voteId)) return undefined;
    if (viewer.kind === 'member') {
      const [row] = await db
        .select({ vote: confidenceVotes, role: members.role })
        .from(confidenceVotes)
        .innerJoin(
          members,
          and(eq(members.organizationId, confidenceVotes.organizationId), eq(members.userId, viewer.id)),
        )
        .where(
          and(eq(confidenceVotes.id, voteId), eq(confidenceVotes.organizationId, viewer.organizationId)),
        );
      if (!row) return undefined;
      const orgCrypto = await getOrgCrypto(viewer.organizationId);
      const vote = confidenceVotesCodec.decrypt(orgCrypto, row.vote);
      const [rawParent] = vote.planningSessionId
        ? await db.select().from(planningSessions).where(eq(planningSessions.id, vote.planningSessionId))
        : [];
      const parentSession = rawParent ? planningSessionsCodec.decrypt(orgCrypto, rawParent) : null;
      return { vote, parentSession, role: row.role };
    }

    if (viewer.kind === 'guest') {
      if (viewer.scopeId !== voteId || !(await findMeetingGuest('confidence-vote', { id: viewer.id }))) {
        return undefined;
      }
      const [raw] = await db
        .select()
        .from(confidenceVotes)
        .where(and(eq(confidenceVotes.id, voteId), eq(confidenceVotes.organizationId, viewer.organizationId)));
      if (!raw) return undefined;
      const orgCrypto = await getOrgCrypto(viewer.organizationId);
      return { vote: confidenceVotesCodec.decrypt(orgCrypto, raw), parentSession: null, role: '' };
    }

    // Planning poker guest: only permitted on the confidence vote attached to their planning session.
    if (!viewer.scopeId || !(await findGuest({ id: viewer.id }))) return undefined;
    const [raw] = await db
      .select()
      .from(confidenceVotes)
      .where(
        and(
          eq(confidenceVotes.id, voteId),
          eq(confidenceVotes.organizationId, viewer.organizationId),
          eq(confidenceVotes.planningSessionId, viewer.scopeId),
        ),
      );
    if (!raw) return undefined;
    const [rawParent] = await db
      .select()
      .from(planningSessions)
      .where(eq(planningSessions.id, viewer.scopeId));
    if (!rawParent) return undefined;
    const orgCrypto = await getOrgCrypto(viewer.organizationId);
    return {
      vote: confidenceVotesCodec.decrypt(orgCrypto, raw),
      parentSession: planningSessionsCodec.decrypt(orgCrypto, rawParent),
      role: '',
    };
  }

  /** Effective host / archive / guest-link settings (inherited from planning session if attached). */
  function effectiveHost(vote: ConfidenceVoteRow, parentSession: PlanningSessionRow | null) {
    if (parentSession) {
      return {
        archived: vote.archivedAt !== null || parentSession.archivedAt !== null,
        facilitated: parentSession.facilitated,
        facilitatorId: parentSession.facilitatorId,
        facilitatorVotes: parentSession.facilitatorVotes,
        createdBy: parentSession.createdBy,
        guestLink: parentSession.guestLink,
        guestLinkExpiresAt: parentSession.guestLinkExpiresAt,
        inheritsHostSettings: true,
      };
    }
    return {
      archived: vote.archivedAt !== null,
      facilitated: vote.facilitated,
      facilitatorId: vote.facilitatorId,
      facilitatorVotes: vote.facilitatorVotes,
      createdBy: vote.createdBy,
      guestLink: vote.guestLink,
      guestLinkExpiresAt: vote.guestLinkExpiresAt,
      inheritsHostSettings: false,
    };
  }

  const canFacilitate = (host: ReturnType<typeof effectiveHost>, viewer: ConfidenceViewer) =>
    viewer.kind === 'member' && (!host.facilitated || host.facilitatorId === viewer.id);

  const canManage = (host: ReturnType<typeof effectiveHost>, viewer: ConfidenceViewer, role: string) =>
    viewer.kind === 'member' && (host.createdBy === viewer.id || isAdmin(role));

  async function observersOf(vote: ConfidenceVoteRow, parentSession: PlanningSessionRow | null) {
    const host = effectiveHost(vote, parentSession);
    const ids = new Set<string>();
    if (parentSession) {
      const rows = await db
        .select({ userId: planningObservers.userId, guestId: planningObservers.guestId })
        .from(planningObservers)
        .where(eq(planningObservers.sessionId, parentSession.id));
      for (const row of rows) {
        if (row.userId) ids.add(row.userId);
        if (row.guestId) ids.add(row.guestId);
      }
    } else {
      const rows = await db
        .select({ userId: confidenceVoteObservers.userId, guestId: confidenceVoteObservers.guestId })
        .from(confidenceVoteObservers)
        .where(eq(confidenceVoteObservers.confidenceVoteId, vote.id));
      for (const row of rows) {
        if (row.userId) ids.add(row.userId);
        if (row.guestId) ids.add(row.guestId);
      }
    }
    if (host.facilitated && !host.facilitatorVotes && host.facilitatorId) {
      ids.add(host.facilitatorId);
    }
    return ids;
  }

  /** Notifies the confidence vote's own channel and its parent planning/capacity channel. */
  async function publishChanged(vote: Pick<ConfidenceVoteRow, 'id' | 'organizationId' | 'planningSessionId' | 'capacityPlanId'>) {
    await db.update(confidenceVotes).set({ updatedAt: new Date() }).where(eq(confidenceVotes.id, vote.id));
    pubsub.publish(confidenceVoteChannel(vote.organizationId, vote.id), 'changed');
    if (vote.planningSessionId) {
      pubsub.publish(planningChannel(vote.organizationId, vote.planningSessionId), 'changed');
    }
    if (vote.capacityPlanId) {
      await db.update(capacityPlans).set({ updatedAt: new Date() }).where(eq(capacityPlans.id, vote.capacityPlanId));
      pubsub.publish(capacityChannel(vote.organizationId, vote.capacityPlanId), 'changed');
    }
  }

  /** Loads the full live state for one viewer. Never leaks unrevealed votes or stats. */
  async function loadState(viewer: ConfidenceViewer, voteId: string): Promise<ConfidenceVoteState | undefined> {
    const found = await findVoteFor(viewer, voteId);
    if (!found) return undefined;
    const { vote, parentSession, role } = found;
    const host = effectiveHost(vote, parentSession);
    const guest = viewer.kind !== 'member';
    const revealed = vote.revealedAt !== null;
    const orgCrypto = await getOrgCrypto(vote.organizationId);

    const [organisation, observers, rawBallots, rawRisks, actionItems, actionOwners, sendTo] = await Promise.all([
      db
        .select({ guestLinksAllowed: organisations.guestLinksAllowed })
        .from(organisations)
        .where(eq(organisations.id, vote.organizationId))
        .then((rows) => rows[0]),
      observersOf(vote, parentSession),
      db
        .select({
          userId: confidenceVoteBallots.userId,
          guestId: confidenceVoteBallots.guestId,
          planningGuestId: confidenceVoteBallots.planningGuestId,
          userName: users.name,
          guestName: confidenceVoteGuests.name,
          planningGuestName: planningGuests.name,
          value: confidenceVoteBallots.value,
        })
        .from(confidenceVoteBallots)
        .leftJoin(users, eq(users.id, confidenceVoteBallots.userId))
        .leftJoin(confidenceVoteGuests, eq(confidenceVoteGuests.id, confidenceVoteBallots.guestId))
        .leftJoin(planningGuests, eq(planningGuests.id, confidenceVoteBallots.planningGuestId))
        .where(eq(confidenceVoteBallots.confidenceVoteId, vote.id)),
      db
        .select()
        .from(confidenceVoteRisks)
        .where(eq(confidenceVoteRisks.confidenceVoteId, vote.id))
        .orderBy(asc(confidenceVoteRisks.createdAt), asc(confidenceVoteRisks.id)),
      listActionItems({ organizationId: vote.organizationId, meetingId: vote.id }, ['confidence-vote']),
      guest ? [] : actionOwnersOf(vote.organizationId, vote.teamId),
      guest ? [] : actionTargets(vote.organizationId, vote.teamId),
    ]);

    // Merge presence from confidence channel + parent planning channel (when attached) so everyone in the room shows up.
    const hereMap = new Map<string, { userId: string; name: string }>();
    for (const p of presence.list(confidenceVoteChannel(vote.organizationId, vote.id))) {
      hereMap.set(p.userId, p);
    }
    if (parentSession) {
      for (const p of presence.list(planningChannel(vote.organizationId, parentSession.id))) {
        if (!hereMap.has(p.userId)) hereMap.set(p.userId, p);
      }
    }
    const here = [...hereMap.values()].sort((a, b) => a.name.localeCompare(b.name));
    const hereIds = here.map((p) => p.userId).filter(isUuid);

    const guestIds = new Set<string>();
    if (hereIds.length > 0) {
      if (parentSession) {
        const rows = await db
          .select({ id: planningGuests.id })
          .from(planningGuests)
          .where(and(eq(planningGuests.sessionId, parentSession.id), inArray(planningGuests.id, hereIds)));
        for (const r of rows) guestIds.add(r.id);
      } else {
        const rows = await db
          .select({ id: confidenceVoteGuests.id })
          .from(confidenceVoteGuests)
          .where(and(eq(confidenceVoteGuests.meetingId, vote.id), inArray(confidenceVoteGuests.id, hereIds)));
        for (const r of rows) guestIds.add(r.id);
      }
    }

    const ballots: ConfidenceVoteBallot[] = rawBallots
      .map((row, index) => {
        const voterId = row.userId ?? row.guestId ?? row.planningGuestId ?? `former-member-${index}`;
        const isGuest = row.guestId !== null || row.planningGuestId !== null;
        const name =
          row.userName ??
          (row.guestName !== null
            ? confidenceVoteGuestsCodec.decrypt(orgCrypto, { name: row.guestName }).name
            : null) ??
          (row.planningGuestName !== null
            ? planningGuestsCodec.decrypt(orgCrypto, { name: row.planningGuestName }).name
            : null) ??
          'Former member';
        // CRITICAL: Never send another person's vote before reveal.
        const value = revealed || voterId === viewer.id ? (row.value as ConfidenceValue) : null;
        return { userId: voterId, name, guest: isGuest, value };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    // CRITICAL: Stats are strictly null until revealed.
    const stats = revealed ? summarizeConfidenceVotes(rawBallots.map((b) => b.value)) : null;

    const facilitator = canFacilitate(host, viewer);
    const manager = canManage(host, viewer, role);
    const risks = confidenceVoteRisksCodec.decryptAll(orgCrypto, rawRisks).map((row) => {
      const authorId = row.authorId ?? row.guestAuthorId ?? row.planningGuestAuthorId;
      return {
        id: row.id,
        text: row.text,
        authorName: row.authorName,
        authorIsGuest: row.guestAuthorId !== null || row.planningGuestAuthorId !== null,
        canDelete: !host.archived && (authorId === viewer.id || facilitator || isAdmin(role)),
        actionId: row.actionId,
        createdAt: row.createdAt.toISOString(),
      };
    });

    return {
      id: vote.id,
      name: vote.name,
      prompt: vote.prompt,
      context: contextOf(vote),
      planningSessionId: vote.planningSessionId,
      capacityPlanId: vote.capacityPlanId,
      teamId: vote.teamId,
      sprintId: vote.sprintId,
      archived: host.archived,
      round: vote.round,
      revealed,
      revealedAt: vote.revealedAt?.toISOString() ?? null,
      inheritsHostSettings: host.inheritsHostSettings,
      facilitated: host.facilitated,
      facilitatorId: host.facilitatorId,
      facilitatorVotes: host.facilitatorVotes && !(host.facilitatorId && observers.has(host.facilitatorId)),
      canFacilitate: facilitator,
      canTakeOver: viewer.kind === 'member' && isAdmin(role) && host.facilitatorId !== viewer.id,
      canDelete: !parentSession && !vote.capacityPlanId && manager,
      viewerId: viewer.id,
      viewerIsGuest: guest,
      canManageGuests: !host.inheritsHostSettings && manager,
      guestLinksAllowed: organisation?.guestLinksAllowed ?? true,
      guestLink: !host.inheritsHostSettings && manager ? host.guestLink : null,
      guestLinkExpiresAt:
        !host.inheritsHostSettings && manager && host.guestLink
          ? (host.guestLinkExpiresAt?.toISOString() ?? null)
          : null,
      participants: here.map((p) => ({ ...p, guest: guestIds.has(p.userId) })),
      observers: [...observers],
      votes: ballots,
      stats,
      risks,
      actionItems,
      actionOwners,
      sendTo,
    };
  }

  /** Helper for mutating confidence vote endpoints with standard auth, archive, facilitator, and pubsub handling. */
  function action<Body>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<Body>,
    handler: (context: {
      vote: ConfidenceVoteRow;
      parentSession: PlanningSessionRow | null;
      host: ReturnType<typeof effectiveHost>;
      viewer: ConfidenceViewer;
      role: string;
      body: Body;
      params: Record<string, string | undefined>;
    }) => Promise<unknown>,
    { whileArchived = false, facilitatorOnly = false, guestsAllowed = false } = {},
  ) {
    app.route<{ Params: Record<string, string | undefined> }>({
      method,
      url: `/api/confidence-votes/:id${path}`,
      config: { guestsAllowed } satisfies ConfidenceGuestsConfig,
      async handler(request, reply) {
        const viewer = viewerOf(request);
        const found = (await findVoteFor(viewer, request.params.id ?? '')) ?? fail(404, 'Confidence vote not found.');
        const host = effectiveHost(found.vote, found.parentSession);
        if (host.archived && !whileArchived) {
          fail(409, 'This confidence vote is archived.');
        }
        if (facilitatorOnly && !canFacilitate(host, viewer)) {
          fail(403, 'Only the host can do that.');
        }
        const parsed = schema.safeParse(request.body ?? {});
        if (!parsed.success) fail(400, parsed.error.issues[0]?.message ?? 'Invalid request.');
        const result = await handler({
          vote: found.vote,
          parentSession: found.parentSession,
          host,
          viewer,
          role: found.role,
          body: parsed.data,
          params: request.params,
        });
        await publishChanged(found.vote);
        return result === undefined ? reply.code(204).send() : result;
      },
    });
  }

  const nothing = z.object({});

  // ── Listing & Creating ────────────────────────────────────────────────────

  // Lists standalone confidence votes (or all with `?context=all`).
  app.get<{ Querystring: { archived?: string; team?: string; context?: string } }>(
    '/api/confidence-votes',
    async (request): Promise<ConfidenceVoteListItem[]> => {
      const { organizationId, user } = request.org!;
      const includeAllContexts = request.query.context === 'all';
      const [rawRows, orgCrypto] = await Promise.all([
        db
          .select()
          .from(confidenceVotes)
          .where(
            and(
              eq(confidenceVotes.organizationId, organizationId),
              request.query.archived === 'true'
                ? isNotNull(confidenceVotes.archivedAt)
                : isNull(confidenceVotes.archivedAt),
              includeAllContexts
                ? undefined
                : and(isNull(confidenceVotes.planningSessionId), isNull(confidenceVotes.capacityPlanId)),
              teamFilter(confidenceVotes.teamId, organizationId, user.id, request.query.team),
            ),
          )
          .orderBy(desc(confidenceVotes.createdAt)),
        getOrgCrypto(organizationId),
      ]);
      const rows = confidenceVotesCodec.decryptAll(orgCrypto, rawRows);
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.id);
      const allBallots = await db
        .select({ confidenceVoteId: confidenceVoteBallots.confidenceVoteId, value: confidenceVoteBallots.value })
        .from(confidenceVoteBallots)
        .where(inArray(confidenceVoteBallots.confidenceVoteId, ids));
      const ballotsByVote = new Map<string, number[]>();
      for (const b of allBallots) {
        const list = ballotsByVote.get(b.confidenceVoteId) ?? [];
        list.push(b.value);
        ballotsByVote.set(b.confidenceVoteId, list);
      }
      return rows.map((row): ConfidenceVoteListItem => {
        const values = ballotsByVote.get(row.id) ?? [];
        const revealed = row.revealedAt !== null;
        const stats = revealed ? summarizeConfidenceVotes(values) : null;
        return {
          id: row.id,
          name: row.name,
          context: contextOf(row),
          planningSessionId: row.planningSessionId,
          capacityPlanId: row.capacityPlanId,
          teamId: row.teamId,
          sprintId: row.sprintId,
          round: row.round,
          revealed,
          voteCount: values.length,
          // Never leak average or concernCount before reveal.
          average: stats?.average ?? null,
          concernCount: stats?.concernCount ?? 0,
          archivedAt: row.archivedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        };
      });
    },
  );

  // Creates a standalone confidence vote check.
  app.post('/api/confidence-votes', async (request) => {
    const { user, organizationId } = request.org!;
    const body = createConfidenceVoteSchema.safeParse(request.body);
    if (!body.success) fail(400, body.error.issues[0]?.message ?? 'A confidence vote needs a name.');
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const teamId = await chosenTeam(organizationId, body.data);
    let sprintId: string | null = null;
    if (body.data.sprintId) {
      const [sprint] = await db
        .select({ id: sprints.id })
        .from(sprints)
        .where(and(eq(sprints.id, body.data.sprintId), eq(sprints.organizationId, organizationId)));
      if (!sprint) fail(404, 'Sprint not found.');
      sprintId = sprint.id;
    }
    const orgCrypto = await getOrgCrypto(organizationId);
    const [created] = await db
      .insert(confidenceVotes)
      .values(
        confidenceVotesCodec.encrypt(orgCrypto, {
          organizationId,
          name: body.data.name,
          prompt: body.data.prompt ?? '',
          createdBy: user.id,
          teamId,
          sprintId,
          facilitated: body.data.facilitated ?? false,
          facilitatorId: user.id,
        }),
      )
      .returning({ id: confidenceVotes.id });
    return created;
  });

  // Starts (or returns existing) confidence vote at the end of a planning poker session.
  app.post<{ Params: { id: string } }>('/api/planning/sessions/:id/confidence-vote', async (request) => {
    const { user, organizationId } = request.org!;
    if (!isUuid(request.params.id)) fail(404, 'Session not found.');
    const [rawSession] = await db
      .select()
      .from(planningSessions)
      .where(and(eq(planningSessions.id, request.params.id), eq(planningSessions.organizationId, organizationId)));
    if (!rawSession) fail(404, 'Session not found.');
    const orgCrypto = await getOrgCrypto(organizationId);
    const session = planningSessionsCodec.decrypt(orgCrypto, rawSession);

    const [existing] = await db
      .select({ id: confidenceVotes.id })
      .from(confidenceVotes)
      .where(eq(confidenceVotes.planningSessionId, session.id));
    if (existing) return existing;

    if (session.archivedAt) fail(409, 'This session is archived. Restore it to make changes.');
    if (session.facilitated && session.facilitatorId !== user.id) {
      fail(403, 'Only the host can do that.');
    }
    const parsed = startContextConfidenceVoteSchema.safeParse(request.body ?? {});
    if (!parsed.success) fail(400, 'Invalid request.');

    await db
      .insert(confidenceVotes)
      .values(
        confidenceVotesCodec.encrypt(orgCrypto, {
          organizationId,
          name: session.name,
          prompt: parsed.data.prompt ?? '',
          createdBy: user.id,
          teamId: session.teamId,
          sprintId: session.sprintId,
          planningSessionId: session.id,
          facilitated: session.facilitated,
          facilitatorId: session.facilitatorId,
          facilitatorVotes: session.facilitatorVotes,
        }),
      )
      .onConflictDoNothing();

    const [vote] = await db
      .select({ id: confidenceVotes.id })
      .from(confidenceVotes)
      .where(eq(confidenceVotes.planningSessionId, session.id));
    if (!vote) fail(500, 'Could not start the confidence vote.');
    pubsub.publish(planningChannel(organizationId, session.id), 'changed');
    return vote;
  });

  // Starts (or returns existing) confidence vote at the end of a capacity plan.
  app.post<{ Params: { id: string } }>('/api/capacity/plans/:id/confidence-vote', async (request) => {
    const { user, organizationId, role } = request.org!;
    if (!isUuid(request.params.id)) fail(404, 'Plan not found.');
    const [rawPlan] = await db
      .select()
      .from(capacityPlans)
      .where(and(eq(capacityPlans.id, request.params.id), eq(capacityPlans.organizationId, organizationId)));
    if (!rawPlan) fail(404, 'Plan not found.');
    const orgCrypto = await getOrgCrypto(organizationId);
    const plan = capacityPlansCodec.decrypt(orgCrypto, rawPlan);

    const [existing] = await db
      .select({ id: confidenceVotes.id })
      .from(confidenceVotes)
      .where(eq(confidenceVotes.capacityPlanId, plan.id));
    if (existing) return existing;

    // Must be in the plan's team or an org owner/admin (same rule as editing capacity settings).
    if (plan.teamId && !isAdmin(role)) {
      const [membership] = await db
        .select({ userId: teamMembers.userId })
        .from(teamMembers)
        .where(and(eq(teamMembers.teamId, plan.teamId), eq(teamMembers.userId, user.id)));
      if (!membership) fail(403, 'Only people in this team, owners and admins can do that.');
    }

    const parsed = startContextConfidenceVoteSchema.safeParse(request.body ?? {});
    if (!parsed.success) fail(400, 'Invalid request.');

    await db
      .insert(confidenceVotes)
      .values(
        confidenceVotesCodec.encrypt(orgCrypto, {
          organizationId,
          name: plan.name,
          prompt: parsed.data.prompt ?? '',
          createdBy: user.id,
          teamId: plan.teamId,
          sprintId: plan.hubSprintId,
          capacityPlanId: plan.id,
          facilitated: false,
          facilitatorId: user.id,
          facilitatorVotes: true,
        }),
      )
      .onConflictDoNothing();

    const [vote] = await db
      .select({ id: confidenceVotes.id })
      .from(confidenceVotes)
      .where(eq(confidenceVotes.capacityPlanId, plan.id));
    if (!vote) fail(500, 'Could not start the confidence vote.');
    await db.update(capacityPlans).set({ updatedAt: new Date() }).where(eq(capacityPlans.id, plan.id));
    pubsub.publish(capacityChannel(organizationId, plan.id), 'changed');
    return vote;
  });

  // ── Reading & Summary ─────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>(
    '/api/confidence-votes/:id',
    { config: { guestsAllowed: true } satisfies ConfidenceGuestsConfig },
    async (request) =>
      (await loadState(viewerOf(request), request.params.id)) ?? fail(404, 'Confidence vote not found.'),
  );

  app.get<{ Params: { id: string } }>('/api/confidence-votes/:id/summary', async (request): Promise<ConfidenceVoteSummary> => {
    const { organizationId, user } = request.org!;
    const viewer: ConfidenceViewer = {
      id: user.id,
      name: user.name,
      organizationId,
      role: request.org!.role,
      kind: 'member',
      scopeId: null,
    };
    const found = (await findVoteFor(viewer, request.params.id)) ?? fail(404, 'Confidence vote not found.');
    const data = (await loadConfidenceVoteSummaryData({ id: found.vote.id })) ?? fail(404, 'Confidence vote not found.');
    const templates = await requestTemplates(request);
    return {
      ...data,
      text: confidenceVoteSummaryText(data, templates),
      markdown: confidenceVoteSummaryMarkdown(data, templates),
    };
  });

  app.get<{ Params: { id: string } }>('/api/confidence-votes/:id/summary.md', async (request, reply) => {
    const { organizationId, user } = request.org!;
    const viewer: ConfidenceViewer = {
      id: user.id,
      name: user.name,
      organizationId,
      role: request.org!.role,
      kind: 'member',
      scopeId: null,
    };
    const found = (await findVoteFor(viewer, request.params.id)) ?? fail(404, 'Confidence vote not found.');
    const data = (await loadConfidenceVoteSummaryData({ id: found.vote.id })) ?? fail(404, 'Confidence vote not found.');
    const templates = await requestTemplates(request);
    const file = `${fileNameOf(data.name, 'confidence-vote')}-confidence-vote.md`;
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', attachment(file))
      .send(confidenceVoteSummaryMarkdown(data, templates));
  });

  // ── Voting, Reveal, Re-vote ───────────────────────────────────────────────

  action(
    'POST',
    '/vote',
    confidenceBallotSchema,
    async ({ vote, parentSession, viewer, body }) => {
      if (vote.revealedAt !== null) {
        fail(409, 'Votes have already been revealed. Start a new round to vote again.');
      }
      const observers = await observersOf(vote, parentSession);
      if (observers.has(viewer.id)) {
        fail(403, 'Observers cannot vote.');
      }
      const target =
        viewer.kind === 'member'
          ? [confidenceVoteBallots.confidenceVoteId, confidenceVoteBallots.userId]
          : viewer.kind === 'guest'
            ? [confidenceVoteBallots.confidenceVoteId, confidenceVoteBallots.guestId]
            : [confidenceVoteBallots.confidenceVoteId, confidenceVoteBallots.planningGuestId];
      await db
        .insert(confidenceVoteBallots)
        .values({
          organizationId: vote.organizationId,
          confidenceVoteId: vote.id,
          ...(viewer.kind === 'member'
            ? { userId: viewer.id }
            : viewer.kind === 'guest'
              ? { guestId: viewer.id }
              : { planningGuestId: viewer.id }),
          value: body.value,
        })
        .onConflictDoUpdate({
          target,
          set: { value: body.value },
        });
    },
    { guestsAllowed: true },
  );

  action(
    'POST',
    '/reveal',
    nothing,
    async ({ vote }) => {
      if (vote.revealedAt !== null) return;
      await db
        .update(confidenceVotes)
        .set({ revealedAt: new Date() })
        .where(eq(confidenceVotes.id, vote.id));
    },
    { facilitatorOnly: true },
  );

  action(
    'POST',
    '/revote',
    nothing,
    async ({ vote }) => {
      await db.delete(confidenceVoteBallots).where(eq(confidenceVoteBallots.confidenceVoteId, vote.id));
      await db
        .update(confidenceVotes)
        .set({ revealedAt: null, round: sql`${confidenceVotes.round} + 1` })
        .where(eq(confidenceVotes.id, vote.id));
    },
    { facilitatorOnly: true },
  );

  // ── Prompt, Name, Team, Host mode, Observers, Guests ──────────────────────

  action(
    'POST',
    '/prompt',
    confidenceVotePromptSchema,
    async ({ vote, body }) => {
      const orgCrypto = await getOrgCrypto(vote.organizationId);
      await db
        .update(confidenceVotes)
        .set(confidenceVotesCodec.encrypt(orgCrypto, { prompt: body.prompt }))
        .where(eq(confidenceVotes.id, vote.id));
    },
    { facilitatorOnly: true },
  );

  action('POST', '/name', renameSessionSchema, async ({ vote, body }) => {
    const orgCrypto = await getOrgCrypto(vote.organizationId);
    await db
      .update(confidenceVotes)
      .set(confidenceVotesCodec.encrypt(orgCrypto, { name: body.name }))
      .where(eq(confidenceVotes.id, vote.id));
  });

  action('POST', '/team', meetingTeamSchema, async ({ vote, body }) => {
    if (vote.planningSessionId || vote.capacityPlanId) {
      fail(409, 'Change the team on the linked planning session or capacity plan instead.');
    }
    await db
      .update(confidenceVotes)
      .set({ teamId: await chosenTeam(vote.organizationId, body) })
      .where(eq(confidenceVotes.id, vote.id));
  });

  action('POST', '/facilitated', facilitatedSchema, async ({ vote, host, viewer, role, body }) => {
    if (host.inheritsHostSettings) {
      fail(409, 'Host mode is managed on the planning session.');
    }
    if (host.facilitatorId !== viewer.id && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    await db
      .update(confidenceVotes)
      .set({ facilitated: body.facilitated })
      .where(eq(confidenceVotes.id, vote.id));
  });

  action('POST', '/facilitator', facilitatorSchema, async ({ vote, host, viewer, role, body }) => {
    if (host.inheritsHostSettings) {
      fail(409, 'Host mode is managed on the planning session.');
    }
    if (host.facilitatorId !== viewer.id && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    const [person] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, vote.organizationId), eq(members.userId, body.userId)));
    if (!person) fail(404, 'That person is not in this organisation.');
    await db
      .update(confidenceVotes)
      .set({ facilitatorId: person.userId, facilitatorVotes: true })
      .where(eq(confidenceVotes.id, vote.id));
  });

  action('POST', '/facilitator-votes', facilitatorVotesSchema, async ({ vote, host, viewer, body }) => {
    if (host.inheritsHostSettings) {
      fail(409, 'Host mode is managed on the planning session.');
    }
    if (!host.facilitated) fail(409, 'Turn host mode on first.');
    if (host.facilitatorId !== viewer.id) fail(403, 'Only the host can do that.');
    await db
      .update(confidenceVotes)
      .set({ facilitatorVotes: body.votes })
      .where(eq(confidenceVotes.id, vote.id));
    if (!body.votes && vote.revealedAt === null) {
      await db
        .delete(confidenceVoteBallots)
        .where(
          and(
            eq(confidenceVoteBallots.confidenceVoteId, vote.id),
            eq(confidenceVoteBallots.userId, viewer.id),
          ),
        );
    }
  });

  // Switches a person between voter and observer. Takes back unrevealed votes when becoming an observer.
  action(
    'POST',
    '/role',
    planningRoleSchema,
    async ({ vote, parentSession, host, viewer, body }) => {
      const targetId = body.personId ?? viewer.id;
      const own = targetId === viewer.id;
      if (!own && !canFacilitate(host, viewer)) {
        fail(403, 'Only the host can change someone else’s role.');
      }

      if (parentSession) {
        // Delegate to planning_observers so planning poker and confidence vote stay in sync.
        let person: { userId: string } | { guestId: string };
        if (own) {
          person = viewer.kind === 'member' ? { userId: viewer.id } : { guestId: viewer.id };
        } else {
          const [g] = await db
            .select({ id: planningGuests.id })
            .from(planningGuests)
            .where(and(eq(planningGuests.id, targetId), eq(planningGuests.sessionId, parentSession.id)));
          if (g) {
            person = { guestId: g.id };
          } else {
            const [m] = await db
              .select({ userId: members.userId })
              .from(members)
              .where(and(eq(members.organizationId, vote.organizationId), eq(members.userId, targetId)));
            if (!m) fail(404, 'That person is not in this session.');
            person = { userId: m.userId };
          }
        }
        if (body.role === 'observer') {
          await db
            .insert(planningObservers)
            .values({ organizationId: vote.organizationId, sessionId: parentSession.id, ...person })
            .onConflictDoNothing();
          await deleteUnrevealedConfidenceBallotsForPlanningPerson(parentSession.id, person);
        } else {
          await db
            .delete(planningObservers)
            .where(
              and(
                eq(planningObservers.sessionId, parentSession.id),
                'userId' in person
                  ? eq(planningObservers.userId, person.userId)
                  : eq(planningObservers.guestId, person.guestId),
              ),
            );
          if ('userId' in person && parentSession.facilitatorId === person.userId && !parentSession.facilitatorVotes) {
            await db
              .update(planningSessions)
              .set({ facilitatorVotes: true })
              .where(eq(planningSessions.id, parentSession.id));
          }
        }
        return;
      }

      // Standalone or capacity confidence vote.
      let person: { userId: string } | { guestId: string };
      if (own) {
        person = viewer.kind === 'member' ? { userId: viewer.id } : { guestId: viewer.id };
      } else {
        const [g] = await db
          .select({ id: confidenceVoteGuests.id })
          .from(confidenceVoteGuests)
          .where(and(eq(confidenceVoteGuests.id, targetId), eq(confidenceVoteGuests.meetingId, vote.id)));
        if (g) {
          person = { guestId: g.id };
        } else {
          const [m] = await db
            .select({ userId: members.userId })
            .from(members)
            .where(and(eq(members.organizationId, vote.organizationId), eq(members.userId, targetId)));
          if (!m) fail(404, 'That person is not in this confidence vote.');
          person = { userId: m.userId };
        }
      }

      if (body.role === 'observer') {
        await db
          .insert(confidenceVoteObservers)
          .values({ organizationId: vote.organizationId, confidenceVoteId: vote.id, ...person })
          .onConflictDoNothing();
        if (vote.revealedAt === null) {
          await db
            .delete(confidenceVoteBallots)
            .where(
              and(
                eq(confidenceVoteBallots.confidenceVoteId, vote.id),
                'userId' in person
                  ? eq(confidenceVoteBallots.userId, person.userId)
                  : eq(confidenceVoteBallots.guestId, person.guestId),
              ),
            );
        }
      } else {
        await db
          .delete(confidenceVoteObservers)
          .where(
            and(
              eq(confidenceVoteObservers.confidenceVoteId, vote.id),
              'userId' in person
                ? eq(confidenceVoteObservers.userId, person.userId)
                : eq(confidenceVoteObservers.guestId, person.guestId),
            ),
          );
        if ('userId' in person && vote.facilitatorId === person.userId && !vote.facilitatorVotes) {
          await db
            .update(confidenceVotes)
            .set({ facilitatorVotes: true })
            .where(eq(confidenceVotes.id, vote.id));
        }
      }
    },
    { guestsAllowed: true },
  );

  // Guest link management for standalone and capacity confidence votes.
  action('POST', '/guest-link', guestLinkSchema, async ({ vote, host, viewer, role, body }) => {
    if (host.inheritsHostSettings) {
      fail(409, 'Guest links are managed on the planning session.');
    }
    if (!canManage(host, viewer, role)) {
      fail(403, 'Only whoever started the confidence vote, an owner or an admin can do that.');
    }
    await turnOnGuestLink('confidence-vote', vote, body.expiresInDays);
  });

  action(
    'DELETE',
    '/guest-link',
    nothing,
    async ({ vote, host, viewer, role }) => {
      if (host.inheritsHostSettings) {
        fail(409, 'Guest links are managed on the planning session.');
      }
      if (!canManage(host, viewer, role)) {
        fail(403, 'Only whoever started the confidence vote, an owner or an admin can do that.');
      }
      await turnOffGuestLink('confidence-vote', vote.id);
    },
    { whileArchived: true },
  );

  // Archive, restore, delete (standalone only).
  action('POST', '/archive', nothing, async ({ vote, host, viewer, role }) => {
    if (vote.planningSessionId || vote.capacityPlanId) {
      fail(409, 'Only standalone confidence votes can be archived directly.');
    }
    if (!canManage(host, viewer, role)) {
      fail(403, 'Only whoever started the confidence vote, an owner or an admin can do that.');
    }
    await db
      .update(confidenceVotes)
      .set({ archivedAt: new Date() })
      .where(eq(confidenceVotes.id, vote.id));
    await turnOffGuestLink('confidence-vote', vote.id);
  });

  action(
    'POST',
    '/restore',
    nothing,
    async ({ vote, host, viewer, role }) => {
      if (vote.planningSessionId || vote.capacityPlanId) {
        fail(409, 'Only standalone confidence votes can be restored directly.');
      }
      if (!canManage(host, viewer, role)) {
        fail(403, 'Only whoever started the confidence vote, an owner or an admin can do that.');
      }
      await db
        .update(confidenceVotes)
        .set({ archivedAt: null })
        .where(eq(confidenceVotes.id, vote.id));
    },
    { whileArchived: true },
  );

  app.delete<{ Params: { id: string } }>('/api/confidence-votes/:id', async (request, reply) => {
    const viewer = viewerOf(request);
    const found = (await findVoteFor(viewer, request.params.id)) ?? fail(404, 'Confidence vote not found.');
    const host = effectiveHost(found.vote, found.parentSession);
    if (found.vote.planningSessionId || found.vote.capacityPlanId) {
      fail(409, 'Only standalone confidence votes can be deleted directly.');
    }
    if (!canManage(host, viewer, found.role)) {
      fail(403, 'Only whoever started the confidence vote, an owner or an admin can do that.');
    }
    await db.delete(confidenceVotes).where(eq(confidenceVotes.id, found.vote.id));
    pubsub.publish(confidenceVoteChannel(viewer.organizationId, found.vote.id), 'deleted');
    await recordAuditEvent({
      organizationId: viewer.organizationId,
      actor: viewer.kind === 'member' ? { id: viewer.id, name: viewer.name } : null,
      action: 'meeting.deleted',
      targetType: 'meeting',
      targetId: found.vote.id,
      metadata: { meetingType: 'confidence-vote', name: found.vote.name, teamId: found.vote.teamId },
    });
    return reply.code(204).send();
  });

  // ── Risk notes & Promoting concerns to team action items ──────────────────

  action(
    'POST',
    '/risks',
    addConfidenceRiskSchema,
    async ({ vote, viewer, body }) => {
      const orgCrypto = await getOrgCrypto(vote.organizationId);
      const [inserted] = await db
        .insert(confidenceVoteRisks)
        .values(
          confidenceVoteRisksCodec.encrypt(orgCrypto, {
            organizationId: vote.organizationId,
            confidenceVoteId: vote.id,
            ...(viewer.kind === 'member'
              ? { authorId: viewer.id }
              : viewer.kind === 'guest'
                ? { guestAuthorId: viewer.id }
                : { planningGuestAuthorId: viewer.id }),
            authorName: viewer.name,
            text: body.text,
          }),
        )
        .returning({ id: confidenceVoteRisks.id });
      return inserted;
    },
    { guestsAllowed: true },
  );

  action(
    'DELETE',
    '/risks/:riskId',
    nothing,
    async ({ vote, host, viewer, role, params }) => {
      const riskId = params.riskId ?? '';
      if (!isUuid(riskId)) fail(404, 'Risk note not found.');
      const [risk] = await db
        .select()
        .from(confidenceVoteRisks)
        .where(and(eq(confidenceVoteRisks.id, riskId), eq(confidenceVoteRisks.confidenceVoteId, vote.id)));
      if (!risk) fail(404, 'Risk note not found.');
      const authorId = risk.authorId ?? risk.guestAuthorId ?? risk.planningGuestAuthorId;
      if (authorId !== viewer.id && !canFacilitate(host, viewer) && !isAdmin(role)) {
        fail(403, 'Only the author, host, owner or admin can remove this risk note.');
      }
      await db.delete(confidenceVoteRisks).where(eq(confidenceVoteRisks.id, risk.id));
    },
    { guestsAllowed: true },
  );

  // Promotes a risk note directly to a team action item (members only).
  action('POST', '/risks/:riskId/promote', promoteConfidenceRiskSchema, async ({ vote, body, params }) => {
    const riskId = params.riskId ?? '';
    if (!isUuid(riskId)) fail(404, 'Risk note not found.');
    const [rawRisk] = await db
      .select()
      .from(confidenceVoteRisks)
      .where(and(eq(confidenceVoteRisks.id, riskId), eq(confidenceVoteRisks.confidenceVoteId, vote.id)));
    if (!rawRisk) fail(404, 'Risk note not found.');
    if (rawRisk.actionId) fail(409, 'This risk note has already been promoted to an action item.');
    if (body.ownerId) await requireOwner(vote.organizationId, vote.teamId, body.ownerId);

    const orgCrypto = await getOrgCrypto(vote.organizationId);
    const risk = confidenceVoteRisksCodec.decrypt(orgCrypto, rawRisk);
    const title = (body.title ?? risk.text).slice(0, 200);

    const [created] = await db
      .insert(confidenceVoteActions)
      .values(
        confidenceVoteActionsCodec.encrypt(orgCrypto, {
          organizationId: vote.organizationId,
          confidenceVoteId: vote.id,
          title,
          ownerId: body.ownerId ?? null,
          dueOn: body.dueOn ?? null,
        }),
      )
      .returning({ id: confidenceVoteActions.id });

    await db
      .update(confidenceVoteRisks)
      .set({ actionId: created!.id })
      .where(eq(confidenceVoteRisks.id, risk.id));

    publishActionChange(pubsub, {
      kind: 'confidence-vote',
      organizationId: vote.organizationId,
      teamId: vote.teamId,
      meeting: { id: vote.id },
    });
    return { actionId: created!.id };
  });

  // Adds a team action item directly from a confidence vote / concern (members only).
  action('POST', '/actions', addConfidenceActionSchema, async ({ vote, body }) => {
    if (body.ownerId) await requireOwner(vote.organizationId, vote.teamId, body.ownerId);
    const orgCrypto = await getOrgCrypto(vote.organizationId);
    const [created] = await db
      .insert(confidenceVoteActions)
      .values(
        confidenceVoteActionsCodec.encrypt(orgCrypto, {
          organizationId: vote.organizationId,
          confidenceVoteId: vote.id,
          title: body.title,
          ownerId: body.ownerId ?? null,
          dueOn: body.dueOn ?? null,
        }),
      )
      .returning({ id: confidenceVoteActions.id });

    publishActionChange(pubsub, {
      kind: 'confidence-vote',
      organizationId: vote.organizationId,
      teamId: vote.teamId,
      meeting: { id: vote.id },
    });
    return created;
  });

  // Sends a confidence vote action item to a connected issue tracker.
  action('POST', '/actions/:actionId/send', sendRetroActionSchema, async ({ vote, body, params }) => {
    const actionId = params.actionId ?? '';
    if (!isUuid(actionId)) fail(404, 'Action item not found.');
    const target = await sendTarget(vote.organizationId, body.provider, vote.teamId);
    await sendActionItem('confidence-vote', vote.organizationId, actionId, body.provider, target);
    publishActionChange(pubsub, {
      kind: 'confidence-vote',
      organizationId: vote.organizationId,
      teamId: vote.teamId,
      meeting: { id: vote.id },
    });
  });

  // ── Live WebSocket ────────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>(
    '/ws/confidence-votes/:id',
    { websocket: true, config: { guestsAllowed: true } satisfies ConfidenceGuestsConfig },
    async (socket, request) => {
      const viewer = viewerOf(request);
      const voteId = request.params.id;
      const found = await findVoteFor(viewer, voteId);
      if (!found) {
        setImmediate(() => socket.terminate());
        return;
      }
      const { vote, parentSession } = found;
      const channel = confidenceVoteChannel(viewer.organizationId, vote.id);
      if (!admitConnection(socket, request, channel, viewer.id)) return;

      let queue = Promise.resolve();
      const sendState = (message: string) => {
        queue = queue
          .then(async () => {
            if (message === 'deleted') {
              socket.close(SESSION_DELETED_CLOSE_CODE, 'The confidence vote was deleted.');
              return;
            }
            const state = await loadState(viewer, vote.id);
            if (state) socket.send(JSON.stringify(state));
            else socket.terminate();
          })
          .catch(() => socket.terminate());
      };

      keepAlive(socket);
      const unsubOwn = pubsub.subscribe(channel, sendState);
      const unsubParent = parentSession
        ? pubsub.subscribe(planningChannel(viewer.organizationId, parentSession.id), () => sendState('changed'))
        : undefined;
      const leave = presence.join(channel, { userId: viewer.id, name: viewer.name });

      const guestExpiresAt =
        request.confidenceGuest?.expiresAt ?? request.confidencePlanningGuest?.expiresAt;
      const expiry = guestExpiresAt
        ? setTimeout(() => socket.terminate(), Math.max(0, guestExpiresAt.getTime() - Date.now()))
        : undefined;

      presenceChanged(pubsub, channel);

      socket.on('close', () => {
        clearTimeout(expiry);
        unsubOwn();
        unsubParent?.();
        leave();
        presenceChanged(pubsub, channel);
      });
    },
  );
};
