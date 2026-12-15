import {
  addRetroActionSchema,
  addRetroCardSchema,
  asyncFinishedSchema,
  asyncModeSchema,
  createRetrospectiveSchema,
  changeRetroTemplateSchema,
  createRetroGroupSchema,
  editRetroCardSchema,
  facilitatedSchema,
  facilitatorSchema,
  guestLinkSchema,
  keyCustomColumns,
  markRetroActionSchema,
  meetingPrivacySchema,
  meetingTeamSchema,
  moveRetroCardSchema,
  pickIcebreaker,
  RETRO_PHASES,
  RETRO_TEMPLATES,
  retroBackSchema,
  retroIcebreakerSchema,
  retroVoteSchema,
  SESSION_DELETED_CLOSE_CODE,
  sendRetroActionSchema,
  trackerNames,
  titleRetroGroupSchema,
  type AsyncMeetingState,
  type AsyncRetrospectiveState,
  type MeetingActionsState,
  type MeetingGuestState,
  type RetroAction,
  type RetroColumn,
  type RetroPhase,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  changeActionItem,
  chooseActionDestination,
  chooseDestinationSchema,
  findActionItem,
  listActionItems,
  meetingActions,
  publishActionChange,
  requireOwner,
  sendActionItem,
  sendOpenActionItems,
  sendTarget,
  teamActionsChannel,
  trackerProviderOf,
  writableTracker,
} from './action-items.ts';
import {
  announceReveal,
  endTimeFrom,
  isAsyncOpen,
  onReveal,
  retrospectiveProgress,
  revealRetrospective,
} from './async-meetings.ts';
import { config } from './config.ts';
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
import { columnName, english, type SummaryTemplates } from './i18n/index.ts';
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
  members,
  organisations,
  recurringMeetings,
  retrospectiveActions,
  retrospectiveCards,
  retrospectiveGroups,
  retrospectives,
  retrospectiveVotes,
  users,
} from './db/schema.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import {
  retrospectiveActionsCodec,
  retrospectiveCardsCodec,
  retrospectiveGroupsCodec,
  retrospectivesCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { actionTargets, usingTracker } from './trackers/index.ts';

type Retrospective = typeof retrospectives.$inferSelect;

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** A new action item, which can be given a due day as it is added. */
const addActionSchema = addRetroActionSchema.extend({ dueOn: z.iso.date().nullable().optional() });

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/** Whoever started a retrospective can delete it, and so can owners and admins. */
const canDelete = (retrospective: Retrospective, userId: string, role: string) =>
  retrospective.createdBy === userId || isAdmin(role);

/**
 * Whether `userId` may reveal the cards and move between steps. In a
 * retrospective that is not facilitated, anyone can. This is the one place the
 * rule lives.
 */
const canFacilitate = (retrospective: Retrospective, userId: string) =>
  !retrospective.facilitated || retrospective.facilitatorId === userId;

/** What a new retrospective starts with. */
export type NewRetrospective = {
  organizationId: string;
  name: string;
  votesPerPerson: number;
  columns: RetroColumn[];
  teamId: string | null;
  /** Whether only members of `teamId` (and invited guests) can see and join it. */
  isPrivate?: boolean;
  /** Who started it, and facilitates it; null when nobody did, as for a scheduled one whose scheduler has gone. */
  createdBy: string | null;
  facilitated?: boolean;
  asyncEndsAt?: Date | null;
  /** Whether it opens with an icebreaker question. */
  icebreaker?: boolean;
  /** For one a recurring series creates: the series, and the date it is for. */
  seriesId?: string;
  scheduledFor?: Date;
};

/**
 * Adds a retrospective, and resolves with its id. A series' meeting for a date
 * that already has one is not added again: it resolves with undefined instead.
 * Webhooks are the caller's to send, once the transaction it may be part of is done.
 */
export async function insertRetrospective(
  values: NewRetrospective,
  executor: Pick<typeof db, 'insert'> = db,
): Promise<string | undefined> {
  const { icebreaker, ...rest } = values;
  const orgCrypto = await getOrgCrypto(values.organizationId);
  const [retrospective] = await executor
    .insert(retrospectives)
    .values(
      retrospectivesCodec.encrypt(orgCrypto, {
        ...rest,
        facilitatorId: values.createdBy,
        icebreaker: icebreaker ? pickIcebreaker(null) : null,
      }),
    )
    .onConflictDoNothing()
    .returning({ id: retrospectives.id });
  return retrospective?.id;
}

/**
 * The series a retrospective or health check shows at its end: the one
 * scheduled from it, or else the series that created it while that has
 * meetings still to come. Null when there is neither, as after a series that
 * happened once: then the next one can be scheduled from it.
 */
export async function seriesShownFor(meeting: { id: string; seriesId: string | null }) {
  const [scheduled] = await db
    .select({ id: recurringMeetings.id })
    .from(recurringMeetings)
    .where(eq(recurringMeetings.scheduledFrom, meeting.id));
  if (scheduled) return scheduled.id;
  if (!meeting.seriesId) return null;
  const [own] = await db
    .select({ id: recurringMeetings.id })
    .from(recurringMeetings)
    .where(and(eq(recurringMeetings.id, meeting.seriesId), isNotNull(recurringMeetings.nextAt)));
  return own?.id ?? null;
}

/** What the summary of a retrospective is made from. No card has an author. */
export type RetroSummaryInput = {
  name: string;
  columns: readonly RetroColumn[];
  cards: readonly { id: string; column: string; text: string; groupId: string | null }[];
  groups: readonly { id: string; title: string }[];
  totals: Readonly<Record<string, number>>;
  actions: readonly {
    title: string;
    owner: string | null;
    done: boolean;
    sent: { provider: TrackerProvider; key: string; url: string } | null;
  }[];
};

/** One thing the team voted on: a group with its cards, or a card on its own. */
type SummaryEntry = {
  /** The group's title, or null for a card on its own. */
  title: string | null;
  votes: number;
  /** The cards, each with the name of its column if it is not the one the entry is listed under. */
  cards: { text: string; elsewhere: string | null }[];
};

/**
 * The cards of each column as the things voted on. A group is listed under the
 * first column that has one of its cards, with the column named on the cards
 * from other columns. Within a column the most voted come first; ties keep the
 * order of the card ids, which says nothing about who wrote what.
 */
function summaryColumns(input: RetroSummaryInput, t: SummaryTemplates) {
  const columns = input.columns.map((column) => ({
    name: columnName(column, t),
    entries: [] as SummaryEntry[],
  }));
  const placed = new Set<string>();
  const cards = [...input.cards].sort((a, b) => a.id.localeCompare(b.id));
  const indexOf = (key: string) => input.columns.findIndex((column) => column.key === key);

  for (const card of cards) {
    const home = indexOf(card.column);
    if (home < 0) continue;
    if (!card.groupId) {
      columns[home]!.entries.push({
        title: null,
        votes: input.totals[card.id] ?? 0,
        cards: [{ text: card.text, elsewhere: null }],
      });
      continue;
    }
    if (placed.has(card.groupId)) continue;
    placed.add(card.groupId);
    const members = cards.filter((entry) => entry.groupId === card.groupId);
    const first = Math.min(...members.map((entry) => indexOf(entry.column)).filter((at) => at >= 0));
    const number = input.groups.findIndex((group) => group.id === card.groupId) + 1;
    columns[first]!.entries.push({
      title: input.groups.find((group) => group.id === card.groupId)?.title || t.retrospective.group(number),
      votes: input.totals[card.groupId] ?? 0,
      cards: members.map((entry) => ({
        text: entry.text,
        elsewhere: indexOf(entry.column) === first ? null : (columns[indexOf(entry.column)]?.name ?? null),
      })),
    });
  }
  // Array.prototype.sort is stable, so ties stay in card id order.
  for (const column of columns) column.entries.sort((a, b) => b.votes - a.votes);
  return columns;
}

/** An action item's status as one phrase: "open", "done", "open, sent to Jira as WEB-12". */
function actionStatus(action: RetroSummaryInput['actions'][number], t: SummaryTemplates['retrospective']) {
  const status = action.done ? t.done : t.open;
  return action.sent ? t.sentTo(status, trackerNames[action.sent.provider], action.sent.key) : status;
}

/** The summary's title: the name, with "retrospective" added unless the name already ends in it. */
export function summaryTitle(name: string, templates: SummaryTemplates = english) {
  return templates.retrospective.title(name);
}

/**
 * The summary as plain text for pasting into Slack, Teams or a tracker
 * comment. Like the other meetings', it uses no markup: bullets are the •
 * character. It is written in the language of `templates`.
 */
export function retrospectiveSummaryText(input: RetroSummaryInput, templates: SummaryTemplates = english) {
  const t = templates.retrospective;
  const lines = [summaryTitle(input.name, templates), ''];
  for (const column of summaryColumns(input, templates)) {
    lines.push(column.name);
    if (column.entries.length === 0) lines.push(`  ${t.noCards}`);
    for (const entry of column.entries) {
      if (entry.title === null) {
        lines.push(`• ${entry.cards[0]!.text.replaceAll('\n', '\n  ')} (${t.votes(entry.votes)})`);
        continue;
      }
      lines.push(`• ${entry.title} (${t.votes(entry.votes)})`);
      for (const card of entry.cards) {
        const text = card.elsewhere ? `${card.text} (${card.elsewhere})` : card.text;
        lines.push(`    – ${text.replaceAll('\n', '\n      ')}`);
      }
    }
    lines.push('');
  }
  lines.push(t.actionItems);
  if (input.actions.length === 0) lines.push(`  ${t.none}`);
  for (const action of input.actions) {
    const owner = action.owner ? `, ${action.owner}` : '';
    lines.push(`• ${action.title} (${actionStatus(action, t)}${owner})`);
    if (action.sent) lines.push(`  ${action.sent.url}`);
  }
  return lines.join('\n');
}

/**
 * Makes text safe to put in one line of Markdown, so that a card cannot start
 * a heading, a list or a link, add HTML, or break the structure around it.
 * Line breaks become spaces, because a card is one list item.
 */
export function escapeMarkdown(text: string) {
  return text
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>#|~!&]/g, '\\$&')
    .replace(/^([-+])/, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

/** The summary as a Markdown document, to download, in the language of `templates`. */
export function retrospectiveSummaryMarkdown(input: RetroSummaryInput, templates: SummaryTemplates = english) {
  const t = templates.retrospective;
  const lines = [`# ${escapeMarkdown(summaryTitle(input.name, templates))}`, ''];
  for (const column of summaryColumns(input, templates)) {
    lines.push(`## ${escapeMarkdown(column.name)}`, '');
    if (column.entries.length === 0) lines.push(t.noCardsMarkdown, '');
    for (const entry of column.entries) {
      if (entry.title === null) {
        lines.push(`- ${escapeMarkdown(entry.cards[0]!.text)} (${t.votes(entry.votes)})`);
        continue;
      }
      lines.push(`- **${escapeMarkdown(entry.title)}** (${t.votes(entry.votes)})`);
      for (const card of entry.cards) {
        const where = card.elsewhere ? ` (${escapeMarkdown(card.elsewhere)})` : '';
        lines.push(`  - ${escapeMarkdown(card.text)}${where}`);
      }
    }
    if (column.entries.length > 0) lines.push('');
  }
  lines.push(`## ${t.actionItems}`, '');
  if (input.actions.length === 0) lines.push(t.noneMarkdown);
  for (const action of input.actions) {
    const owner = action.owner ? `, ${escapeMarkdown(action.owner)}` : '';
    lines.push(`- ${escapeMarkdown(action.title)} (${actionStatus(action, t)}${owner})`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Retrospectives, the second kind of live meeting. They work like planning
 * poker: changes are made through ordinary requests, and the WebSocket only
 * pushes the latest state to everyone who has the retrospective open.
 */
export const retrospectiveRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> =
  async (app, { pubsub, presence }) => {
    // Everything here needs a signed-in member of an organisation, except the
    // few routes marked `guestsAllowed`, which a guest of the retrospective may
    // use too: seeing it, and writing, grouping and voting on cards.
    admitGuests(app, 'retrospective');

    const channelFor = (organizationId: string, retrospectiveId: string) =>
      meetingChannel('retrospective', organizationId, retrospectiveId);

    // The end-time job moves retrospectives on by itself, so it tells everyone who has one open.
    const stopListening = onReveal((reveal) => {
      if (reveal.kind === 'retrospective') {
        pubsub.publish(channelFor(reveal.organizationId, reveal.id), 'changed');
      }
    });
    app.addHook('onClose', async () => stopListening());

    /** The retrospective and the user's role, if it is in this organisation and the user may see it. */
    async function findRetrospective(organizationId: string, id: string, userId: string) {
      if (!isUuid(id)) return undefined;
      const [row] = await db
        .select({ retrospective: retrospectives, role: members.role })
        .from(retrospectives)
        .innerJoin(
          members,
          and(
            eq(members.organizationId, retrospectives.organizationId),
            eq(members.userId, userId),
          ),
        )
        .where(and(eq(retrospectives.id, id), eq(retrospectives.organizationId, organizationId)));
      if (!row) return undefined;
      if (!(await canAccessPrivateMeeting(organizationId, row.retrospective, userId))) return undefined;
      const orgCrypto = await getOrgCrypto(organizationId);
      return { ...row, retrospective: retrospectivesCodec.decrypt(orgCrypto, row.retrospective) };
    }

    /**
     * The retrospective, if the viewer may see it. A guest sees only the
     * retrospective they joined, and only while they are still allowed in it.
     * A guest has no role.
     */
    async function findRetrospectiveFor(viewer: Viewer, id: string) {
      if (viewer.guestOf === null) return findRetrospective(viewer.organizationId, id, viewer.id);
      if (!(await guestReaches('retrospective', viewer, id))) return undefined;
      const [retrospective] = await db
        .select()
        .from(retrospectives)
        .where(and(eq(retrospectives.id, id), eq(retrospectives.organizationId, viewer.organizationId)));
      if (!retrospective) return undefined;
      const orgCrypto = await getOrgCrypto(viewer.organizationId);
      return { retrospective: retrospectivesCodec.decrypt(orgCrypto, retrospective), role: '' };
    }

    /** The actions of the given retrospectives, with their owners' names. */
    async function actionsOf(organizationId: string, ...retrospectiveIds: string[]) {
      const [rows, orgCrypto] = await Promise.all([
        db
          .select({
            id: retrospectiveActions.id,
            retrospectiveId: retrospectiveActions.retrospectiveId,
            title: retrospectiveActions.title,
            ownerId: retrospectiveActions.ownerId,
            ownerName: users.name,
            doneAt: retrospectiveActions.doneAt,
            sentProvider: retrospectiveActions.sentProvider,
            sentIssueKey: retrospectiveActions.sentIssueKey,
            sentIssueUrl: retrospectiveActions.sentIssueUrl,
            sendError: retrospectiveActions.sendError,
          })
          .from(retrospectiveActions)
          .leftJoin(users, eq(users.id, retrospectiveActions.ownerId))
          .where(inArray(retrospectiveActions.retrospectiveId, retrospectiveIds))
          .orderBy(asc(retrospectiveActions.createdAt), asc(retrospectiveActions.id)),
        getOrgCrypto(organizationId),
      ]);
      return retrospectiveActionsCodec.decryptAll(orgCrypto, rows).map(
        ({ retrospectiveId, ownerId, ownerName, doneAt, sentProvider, sentIssueKey, sentIssueUrl, ...action }) => ({
          retrospectiveId,
          action: {
            ...action,
            owner: ownerId && ownerName ? { userId: ownerId, name: ownerName } : null,
            done: doneAt !== null,
            sent:
              sentProvider && sentIssueKey && sentIssueUrl
                ? { provider: sentProvider, key: sentIssueKey, url: sentIssueUrl }
                : null,
          } satisfies RetroAction,
        }),
      );
    }

    /**
     * The retrospective started just before this one in the same organisation
     * and the same team (for an organisation-wide one, the previous
     * organisation-wide one).
     */
    async function previousOf(retrospective: Retrospective, userId: string) {
      const [previous] = await db
        .select()
        .from(retrospectives)
        .where(
          and(
            eq(retrospectives.organizationId, retrospective.organizationId),
            retrospective.teamId
              ? eq(retrospectives.teamId, retrospective.teamId)
              : isNull(retrospectives.teamId),
            privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, retrospective.organizationId, userId),
            lt(retrospectives.createdAt, retrospective.createdAt),
            ne(retrospectives.id, retrospective.id),
          ),
        )
        .orderBy(desc(retrospectives.createdAt))
        .limit(1);
      if (!previous) return undefined;
      const orgCrypto = await getOrgCrypto(retrospective.organizationId);
      return retrospectivesCodec.decrypt(orgCrypto, previous);
    }

    /**
     * What the viewer may see of a retrospective that was started as async, or
     * null for a live one. While it is open that is their own progress and, for
     * those who run it, how far each person has got: the number of cards each
     * has written and whether they are finished, never the cards.
     */
    async function asyncStateOf(
      retrospective: Retrospective,
      viewerId: string,
      role: string,
      facilitates: boolean,
    ): Promise<AsyncMeetingState | null> {
      if (!retrospective.asyncEndsAt) return null;
      const open = isAsyncOpen(retrospective);
      const state: AsyncMeetingState = {
        endsAt: retrospective.asyncEndsAt.toISOString(),
        revealedAt: retrospective.asyncRevealedAt?.toISOString() ?? null,
        open,
        mine: null,
        people: null,
        canSwitchToLive: open && facilitates,
      };
      if (!open) return state;
      const progress = await retrospectiveProgress(retrospective);
      const own = progress.find((person) => person.userId === viewerId);
      state.mine = own ? { done: own.done, total: own.total, finished: own.finished } : null;
      if (retrospective.facilitatorId === viewerId || isAdmin(role)) {
        state.people = progress.map(({ userId, name, done, total, finished }) => ({
          userId,
          name,
          done,
          total,
          finished,
        }));
      }
      return state;
    }

    /**
     * What the viewer is allowed to see of the retrospective right now. A
     * guest sees what a member does of this one retrospective, and nothing
     * from outside it: not the team's other action items, nor where action
     * items can be sent, nor who in the organisation can own them.
     */
    async function loadState(
      viewer: Viewer,
      id: string,
    ): Promise<(AsyncRetrospectiveState & MeetingGuestState & MeetingActionsState) | undefined> {
      const found = await findRetrospectiveFor(viewer, id);
      if (!found) return undefined;
      const { retrospective, role } = found;
      const { organizationId, id: viewerId } = viewer;
      const guest = viewer.guestOf !== null;
      const phase = retrospective.phase as RetroPhase;
      const writing = phase === 'write';

      // Cards are hidden from everyone else until the retrospective moves on
      // from writing. They are filtered here, so a hidden card never leaves the
      // server, and the author, a member or a guest, is only ever used to tell
      // you which are yours.
      const orgCrypto = await getOrgCrypto(organizationId);
      const written = retrospectiveCardsCodec.decryptAll(
        orgCrypto,
        await db
          .select()
          .from(retrospectiveCards)
          .where(eq(retrospectiveCards.retrospectiveId, retrospective.id))
          // Once revealed, cards are in no particular order, so that the order
          // gives nothing away about who wrote what.
          .orderBy(writing ? asc(retrospectiveCards.createdAt) : asc(retrospectiveCards.id)),
      );
      const isMine = (card: (typeof written)[number]) =>
        (guest ? card.guestAuthorId : card.authorId) === viewerId;
      const seen = writing ? written.filter(isMine) : written;
      const participants = presence.list(channelFor(organizationId, retrospective.id));
      // Only a count is sent: who has not written yet is not for anyone to see.
      // While it is async people write at different times, so presence says nothing.
      const authors = new Set(written.map((card) => card.authorId ?? card.guestAuthorId));
      const waitingToWrite =
        writing && !isAsyncOpen(retrospective)
          ? participants.filter((person) => !authors.has(person.userId)).length
          : 0;

      const groups = writing
        ? []
        : retrospectiveGroupsCodec.decryptAll(
            orgCrypto,
            await db
              .select({ id: retrospectiveGroups.id, title: retrospectiveGroups.title })
              .from(retrospectiveGroups)
              .where(eq(retrospectiveGroups.retrospectiveId, retrospective.id))
              .orderBy(asc(retrospectiveGroups.createdAt), asc(retrospectiveGroups.id)),
          );

      const votes = await db
        .select({
          userId: retrospectiveVotes.userId,
          guestId: retrospectiveVotes.guestId,
          targetId: retrospectiveVotes.targetId,
          count: retrospectiveVotes.count,
        })
        .from(retrospectiveVotes)
        .where(eq(retrospectiveVotes.retrospectiveId, retrospective.id));
      // Votes are secret until it is time to discuss, except that you can see your own.
      const myVotes: Record<string, number> = {};
      const totals: Record<string, number> = {};
      for (const vote of votes) {
        if ((guest ? vote.guestId : vote.userId) === viewerId) myVotes[vote.targetId] = vote.count;
        totals[vote.targetId] = (totals[vote.targetId] ?? 0) + vote.count;
      }
      const spent = Object.values(myVotes).reduce((sum, count) => sum + count, 0);

      const previous = guest ? undefined : await previousOf(retrospective, viewerId);
      const actions = await actionsOf(
        organizationId,
        ...(previous ? [retrospective.id, previous.id] : [retrospective.id]),
      );
      // A guest runs nothing: the board moves on, and the link is managed, by members.
      const facilitates = !guest && canFacilitate(retrospective, viewerId);
      const canChangePrivacy =
        !guest && (await canChangeMeetingPrivacy(organizationId, retrospective, viewerId, role));

      return {
        id: retrospective.id,
        name: retrospective.name,
        async: await asyncStateOf(retrospective, viewerId, role, facilitates),
        archived: retrospective.archivedAt !== null,
        canDelete: !guest && canDelete(retrospective, viewerId, role),
        facilitated: retrospective.facilitated,
        facilitatorId: retrospective.facilitatorId,
        canFacilitate: facilitates,
        canTakeOver: isAdmin(role) && retrospective.facilitatorId !== viewerId,
        phase,
        waitingToWrite,
        votesPerPerson: retrospective.votesPerPerson,
        columns: retrospective.columns,
        votesLeft: retrospective.votesPerPerson - spent,
        participants,
        cards: seen.map((card) => ({
          id: card.id,
          column: card.column,
          text: card.text,
          groupId: card.groupId,
          mine: isMine(card),
        })),
        hiddenCards: written.length - seen.length,
        groups,
        myVotes,
        totals: phase === 'discuss' ? totals : null,
        actions: actions.filter((entry) => entry.retrospectiveId === retrospective.id).map((entry) => entry.action),
        sendTo: guest ? [] : await actionTargets(organizationId, retrospective.teamId),
        // Kept for those who read it; the team's open items (`teamActions`) include these.
        previous: previous
          ? {
              name: previous.name,
              actions: actions
                .filter((entry) => entry.retrospectiveId === previous.id && !entry.action.done)
                .map((entry) => entry.action),
            }
          : null,
        icebreaker: retrospective.icebreaker,
        // The series is the members' to see and change.
        seriesId: guest ? null : await seriesShownFor(retrospective),
        isPrivate: Boolean(retrospective.isPrivate && retrospective.teamId),
        canChangePrivacy,
        ...(await meetingActions('retrospective', retrospective, guest, guest ? undefined : viewerId)),
        ...(await guestStateOf(
          'retrospective',
          retrospective,
          viewer,
          !guest && canDelete(retrospective, viewerId, role),
          participants.map((person) => person.userId),
        )),
      };
    }

    // The retrospectives in use, newest first, or with `?archived=true` the archived ones.
    // `?team=` limits them to one team's, or with `mine` to those of the person's teams.
    app.get<{ Querystring: { archived?: string; team?: string } }>('/api/retrospectives', async (request) => {
      const [rows, orgCrypto] = await Promise.all([
        db
          .select({
            id: retrospectives.id,
            name: retrospectives.name,
            phase: retrospectives.phase,
            createdAt: retrospectives.createdAt,
            archivedAt: retrospectives.archivedAt,
            teamId: retrospectives.teamId,
            isPrivate: retrospectives.isPrivate,
            asyncEndsAt: retrospectives.asyncEndsAt,
            asyncRevealedAt: retrospectives.asyncRevealedAt,
          })
          .from(retrospectives)
          .where(
            and(
              eq(retrospectives.organizationId, request.org!.organizationId),
              request.query.archived === 'true'
                ? isNotNull(retrospectives.archivedAt)
                : isNull(retrospectives.archivedAt),
              privateMeetingFilter(
                retrospectives.teamId,
                retrospectives.isPrivate,
                request.org!.organizationId,
                request.org!.user.id,
              ),
              teamFilter(
                retrospectives.teamId,
                request.org!.organizationId,
                request.org!.user.id,
                request.query.team,
              ),
            ),
          )
          .orderBy(
            desc(retrospectives.archivedAt),
            desc(retrospectives.createdAt),
            desc(retrospectives.id),
          ),
        getOrgCrypto(request.org!.organizationId),
      ]);
      return retrospectivesCodec.decryptAll(orgCrypto, rows);
    });

    /** What a new retrospective starts with: the team's (named by `?team=`) where it has its own, otherwise the organisation's. */
    async function startDefaults(request: FastifyRequest<{ Querystring: { team?: string } }>) {
      const { organizationId } = request.org!;
      const teamId = request.query.team ? await chosenTeam(organizationId, { teamId: request.query.team }) : null;
      return meetingDefaults(organizationId, teamId);
    }

    app.get<{ Querystring: { team?: string } }>('/api/retrospectives/default-template', async (request) => ({
      template: (await startDefaults(request)).retroTemplate,
    }));

    app.get<{ Querystring: { team?: string } }>('/api/retrospectives/start-defaults', async (request) => {
      const defaults = await startDefaults(request);
      return {
        template: defaults.retroTemplate,
        votes: defaults.retroVotes,
        isPrivate: defaults.privateRetrospectives,
      };
    });

    app.put('/api/retrospectives/default-template', async (request, reply) => {
      const { organizationId, role } = request.org!;
      if (role !== 'owner' && role !== 'admin') {
        fail(403, 'Only an owner or admin can choose the template new retrospectives start with.');
      }
      const body = changeRetroTemplateSchema.safeParse(request.body);
      if (!body.success) fail(400, 'That template cannot be used.');
      await db
        .update(organisations)
        .set({ defaultRetroTemplate: body.data.template })
        .where(eq(organisations.id, organizationId));
      return reply.code(204).send();
    });

    app.post('/api/retrospectives', async (request) => {
      const body = createRetrospectiveSchema.safeParse(request.body);
      if (!body.success) {
        const columnsWrong = body.error.issues.some((issue) => issue.path[0] === 'columns');
        fail(
          400,
          columnsWrong
            ? 'A custom board needs 2 to 6 columns with different names of up to 40 characters, and prompts of up to 120.'
            : 'A retrospective needs a name.',
        );
      }
      const { user, organizationId } = request.org!;
      await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
      const teamId = await chosenTeam(organizationId, request.body);
      const defaults = await meetingDefaults(organizationId, teamId);
      const asyncEndsAt = endTimeFrom(request.body);
      const templateId = body.data.template ?? defaults.retroTemplate;
      let columns: RetroColumn[];
      if (templateId === 'custom') {
        if (!body.data.columns) fail(400, 'A custom board needs its columns.');
        columns = keyCustomColumns(body.data.columns);
      } else {
        columns = RETRO_TEMPLATES.find((template) => template.id === templateId)!.columns.map(
          (column) => ({ ...column }),
        );
      }
      const isPrivate = body.data.isPrivate ?? (teamId ? defaults.privateRetrospectives : false);
      if (isPrivate && !teamId) {
        fail(400, 'Choose a team to start a private retrospective.');
      }
      if (isPrivate && teamId && !(await isTeamMember(organizationId, teamId, user.id))) {
        fail(403, 'Only members of the team can start a private retrospective for it.');
      }
      const id = await insertRetrospective({
        organizationId,
        name: body.data.name,
        votesPerPerson: body.data.votesPerPerson ?? defaults.retroVotes,
        columns,
        teamId,
        isPrivate,
        asyncEndsAt,
        createdBy: user.id,
        icebreaker: body.data.icebreaker ?? false,
      });
      if (!isPrivate) {
        await emit(organizationId, 'meeting.created', () =>
          meetingPayload(organizationId, 'retrospective', id!),
        );
      }
      return { id };
    });

    app.get<{ Params: { id: string } }>(
      '/api/retrospectives/:id',
      { config: { guestsAllowed: true } satisfies GuestsConfig },
      async (request) =>
        (await loadState(viewerOf(request), request.params.id)) ?? fail(404, 'Retrospective not found.'),
    );

    /**
     * Registers something people can do in a retrospective. It checks the
     * retrospective and the request body, runs `handler`, then tells everyone
     * who has the retrospective open that it changed. An archived
     * retrospective is read-only, so actions are refused on it unless they are
     * marked `whileArchived`. In a facilitated one, actions marked
     * `facilitatorOnly` are refused for everyone but the facilitator. Only
     * actions marked `guestsAllowed` can be used by a guest of the retrospective.
     */
    function action<Body>(
      method: 'POST' | 'DELETE',
      path: string,
      schema: z.ZodType<Body>,
      handler: (context: {
        retrospective: Retrospective;
        body: Body;
        /** The member's user id, or for a guest their guest id. */
        userId: string;
        /** Whether the person is a guest of the retrospective rather than a member. */
        guest: boolean;
        role: string;
        itemId: string;
      }) => Promise<unknown>,
      { whileArchived = false, facilitatorOnly = false, guestsAllowed = false } = {},
    ) {
      app.route<{ Params: { id: string; itemId?: string } }>({
        method,
        url: `/api/retrospectives/:id${path}`,
        config: { guestsAllowed } satisfies GuestsConfig,
        async handler(request, reply) {
          const viewer = viewerOf(request);
          const { retrospective, role } =
            (await findRetrospectiveFor(viewer, request.params.id)) ?? fail(404, 'Retrospective not found.');
          if (retrospective.archivedAt && !whileArchived) {
            fail(409, 'This retrospective is archived. Restore it to make changes.');
          }
          if (facilitatorOnly && !canFacilitate(retrospective, viewer.id)) {
            fail(403, 'Only the host can do that.');
          }
          const body = schema.safeParse(request.body ?? {});
          if (!body.success) fail(400, 'Invalid request.');

          await handler({
            retrospective,
            body: body.data,
            userId: viewer.id,
            guest: viewer.guestOf !== null,
            role,
            itemId: request.params.itemId ?? '',
          });
          pubsub.publish(channelFor(viewer.organizationId, retrospective.id), 'changed');
          return reply.code(204).send();
        },
      });
    }

    const nothing = z.object({});

    /** Refuses a request that only makes sense in one of the steps. */
    const requirePhase = (retrospective: Retrospective, ...phases: RetroPhase[]) => {
      if (!phases.includes(retrospective.phase as RetroPhase)) {
        fail(409, 'That cannot be done at this step of the retrospective.');
      }
    };

    /** Refuses writing after the end time of an async retrospective, in the moments before the board moves on. */
    const requireWriting = (retrospective: Retrospective) => {
      if (isAsyncOpen(retrospective) && retrospective.asyncEndsAt!.getTime() <= Date.now()) {
        fail(409, 'Writing on this retrospective has ended.');
      }
    };

    action('POST', '/name', createRetrospectiveSchema.pick({ name: true }), async ({ retrospective, body }) => {
      const orgCrypto = await getOrgCrypto(retrospective.organizationId);
      await db
        .update(retrospectives)
        .set(retrospectivesCodec.encrypt(orgCrypto, { name: body.name }))
        .where(eq(retrospectives.id, retrospective.id));
    });

    // Anyone who can rename a retrospective can move it to another team, or to the whole organisation.
    // Its action items move to the other team's list with it.
    action('POST', '/team', meetingTeamSchema, async ({ retrospective, body, userId }) => {
      const teamId = await chosenTeam(retrospective.organizationId, body);
      if (retrospective.isPrivate && teamId && !(await isTeamMember(retrospective.organizationId, teamId, userId))) {
        fail(403, 'You must be a member of that team to move a private retrospective to it.');
      }
      await db
        .update(retrospectives)
        .set({ teamId, ...(teamId === null && { isPrivate: false }) })
        .where(eq(retrospectives.id, retrospective.id));
      pubsub.publish(teamActionsChannel(retrospective.organizationId, retrospective.teamId), 'changed');
      pubsub.publish(teamActionsChannel(retrospective.organizationId, teamId), 'changed');
    });

    // Turns team-only privacy on or off. Only a team's retrospective can be private,
    // and only someone in the team who created it, hosts it, or administers the team or organisation.
    action('POST', '/privacy', meetingPrivacySchema, async ({ retrospective, body, userId, role }) => {
      if (!retrospective.teamId) fail(400, 'Only a team’s retrospective can be private.');
      if (!(await canChangeMeetingPrivacy(retrospective.organizationId, retrospective, userId, role))) {
        fail(403, 'Only whoever started the retrospective, the host, a team admin, an owner or an admin in the team can do that.');
      }
      await db
        .update(retrospectives)
        .set({ isPrivate: body.isPrivate })
        .where(eq(retrospectives.id, retrospective.id));
      pubsub.publish(teamActionsChannel(retrospective.organizationId, retrospective.teamId), 'changed');
    });

    // The facilitator or an owner or admin can turn facilitation on or off.
    action('POST', '/facilitated', facilitatedSchema, async ({ retrospective, body, userId, role }) => {
      if (retrospective.facilitatorId !== userId && !isAdmin(role)) {
        fail(403, 'Only the host, an owner or an admin can do that.');
      }
      await db
        .update(retrospectives)
        .set({ facilitated: body.facilitated })
        .where(eq(retrospectives.id, retrospective.id));
    });

    // Hands the role to someone else in the organisation. An owner or admin can
    // do this too, which is how they take it over when the facilitator has left.
    action('POST', '/facilitator', facilitatorSchema, async ({ retrospective, body, userId, role }) => {
      if (retrospective.facilitatorId !== userId && !isAdmin(role)) {
        fail(403, 'Only the host, an owner or an admin can do that.');
      }
      const [person] = await db
        .select({ userId: members.userId })
        .from(members)
        .where(
          and(
            eq(members.organizationId, retrospective.organizationId),
            eq(members.userId, body.userId),
          ),
        );
      if (!person) fail(404, 'That person is not in this organisation.');
      await db
        .update(retrospectives)
        .set({ facilitatorId: person.userId })
        .where(eq(retrospectives.id, retrospective.id));
    });

    // The host shows another icebreaker question, or none. Everyone who has
    // the retrospective open sees the change at once.
    action(
      'POST',
      '/icebreaker',
      retroIcebreakerSchema,
      async ({ retrospective, body }) => {
        await db
          .update(retrospectives)
          .set({ icebreaker: body.skip ? null : pickIcebreaker(retrospective.icebreaker) })
          .where(eq(retrospectives.id, retrospective.id));
      },
      { facilitatorOnly: true },
    );

    // An archived retrospective is read-only, so its guests have nothing left
    // to do: they are removed, and the link opens nothing until it is restored.
    // Their cards stay, and so do their votes once the totals are shown.
    action('POST', '/archive', nothing, async ({ retrospective }) => {
      await db
        .update(retrospectives)
        .set({ archivedAt: new Date() })
        .where(eq(retrospectives.id, retrospective.id));
      await removeMeetingGuests('retrospective', retrospective.id);
      if (!retrospective.isPrivate) {
        await emit(retrospective.organizationId, 'meeting.archived', () =>
          meetingPayload(retrospective.organizationId, 'retrospective', retrospective.id),
        );
      }
    });

    action(
      'POST',
      '/restore',
      nothing,
      async ({ retrospective }) => {
        await db
          .update(retrospectives)
          .set({ archivedAt: null })
          .where(eq(retrospectives.id, retrospective.id));
      },
      { whileArchived: true },
    );

    // Deleting takes the cards, groups, votes and action items with it. Everyone
    // who has it open is told, so their page can say so.
    app.delete<{ Params: { id: string } }>('/api/retrospectives/:id', async (request, reply) => {
      const { user, organizationId, role } = request.org!;
      const { retrospective } =
        (await findRetrospective(organizationId, request.params.id, user.id)) ??
        fail(404, 'Retrospective not found.');
      if (!canDelete(retrospective, user.id, role)) {
        fail(403, 'Only whoever started the retrospective, an owner or an admin can delete it.');
      }
      await db.delete(retrospectives).where(eq(retrospectives.id, retrospective.id));
      pubsub.publish(channelFor(organizationId, retrospective.id), 'deleted');
      // Its action items are gone from the team's list too.
      pubsub.publish(teamActionsChannel(organizationId, retrospective.teamId), 'changed');
      await recordAuditEvent({
        organizationId,
        actor: user,
        action: 'meeting.deleted',
        targetType: 'meeting',
        targetId: retrospective.id,
        metadata: { meetingType: 'retrospective', name: retrospective.name, teamId: retrospective.teamId },
      });
      return reply.code(204).send();
    });

    // The guest link, as planning poker's. Whoever started the retrospective,
    // an owner or an admin can turn it on, replace it or turn it off.
    // Replacing or turning it off removes the guests who joined by it, and the
    // change tells their connections to close. Guests write when everyone else
    // does, so there is no link while the retrospective is async.
    const requireGuestManager = (retrospective: Retrospective, userId: string, role: string) => {
      if (!canDelete(retrospective, userId, role)) {
        fail(403, 'Only whoever started the retrospective, an owner or an admin can do that.');
      }
    };

    action('POST', '/guest-link', guestLinkSchema, async ({ retrospective, body, userId, role }) => {
      requireGuestManager(retrospective, userId, role);
      if (isAsyncOpen(retrospective)) fail(409, 'Guests cannot join while a retrospective is async.');
      await turnOnGuestLink('retrospective', retrospective, body.expiresInDays);
    });

    action(
      'DELETE',
      '/guest-link',
      nothing,
      async ({ retrospective, userId, role }) => {
        requireGuestManager(retrospective, userId, role);
        await turnOffGuestLink('retrospective', retrospective.id);
      },
      { whileArchived: true },
    );

    /**
     * Votes on something that is no longer there: a group that was emptied, or a
     * card that has since been put in a group. Going back to grouping keeps
     * every vote, so these are cleared when voting starts again.
     */
    async function dropStaleVotes(retrospective: Retrospective) {
      const groups = await db
        .select({ id: retrospectiveGroups.id })
        .from(retrospectiveGroups)
        .where(eq(retrospectiveGroups.retrospectiveId, retrospective.id));
      const loose = await db
        .select({ id: retrospectiveCards.id })
        .from(retrospectiveCards)
        .where(
          and(
            eq(retrospectiveCards.retrospectiveId, retrospective.id),
            isNull(retrospectiveCards.groupId),
          ),
        );
      const live = [...groups, ...loose].map((target) => target.id);
      await db
        .delete(retrospectiveVotes)
        .where(
          and(
            eq(retrospectiveVotes.retrospectiveId, retrospective.id),
            live.length > 0 ? notInArray(retrospectiveVotes.targetId, live) : undefined,
          ),
        );
    }

    // Moves on to the next step. Revealing the cards is the move out of writing.
    // Asking for the step it is already on does nothing, so two people who both
    // press the button do not skip a step.
    action(
      'POST',
      '/next',
      z.object({ from: z.enum(RETRO_PHASES) }),
      async ({ retrospective, body }) => {
        const next = RETRO_PHASES[RETRO_PHASES.indexOf(retrospective.phase as RetroPhase) + 1];
        if (!next) fail(409, 'This is the last step.');
        if (body.from !== retrospective.phase) return;
        // Moving on from writing is the early end of an async retrospective.
        if (isAsyncOpen(retrospective)) {
          if (await revealRetrospective(retrospective.id)) {
            if (!retrospective.isPrivate) {
              await announceReveal('retrospective', retrospective.organizationId, retrospective.id);
            }
          }
          return;
        }
        if (next === 'vote') await dropStaleVotes(retrospective);
        await db
          .update(retrospectives)
          .set({ phase: next })
          .where(eq(retrospectives.id, retrospective.id));
      },
      { facilitatorOnly: true },
    );

    // Goes back one step. Nothing is taken away: votes stay when going back to
    // grouping, and groups when going back to writing. Like moving on, asking
    // to leave a step it has already left does nothing.
    action(
      'POST',
      '/back',
      retroBackSchema,
      async ({ retrospective, body }) => {
        const before = RETRO_PHASES[RETRO_PHASES.indexOf(retrospective.phase as RetroPhase) - 1];
        if (!before) fail(409, 'This is the first step.');
        if (body.from !== retrospective.phase) return;
        await db
          .update(retrospectives)
          .set({ phase: before })
          .where(eq(retrospectives.id, retrospective.id));
      },
      { facilitatorOnly: true },
    );

    // Switches an async retrospective to live now: the cards are revealed and
    // the board moves on to grouping. It only goes that way. Asking to go live
    // when it already is does nothing, so two people who both press the button agree.
    action(
      'POST',
      '/mode',
      asyncModeSchema,
      async ({ retrospective, body }) => {
        if (body.mode === 'async') {
          fail(409, 'A retrospective can only be started as async. It cannot be switched to async.');
        }
        if (!isAsyncOpen(retrospective)) return;
        if (await revealRetrospective(retrospective.id)) {
          if (!retrospective.isPrivate) {
            await announceReveal('retrospective', retrospective.organizationId, retrospective.id);
          }
        }
      },
      { facilitatorOnly: true },
    );

    // Says that you have finished writing, or that you have not after all. It is
    // only for the progress that the facilitator sees and the reminder email.
    action('POST', '/async/finished', asyncFinishedSchema, async ({ retrospective, body, userId }) => {
      if (!isAsyncOpen(retrospective)) fail(409, 'This retrospective is not waiting for people to finish.');
      await db
        .update(retrospectives)
        .set({
          asyncFinishedBy: body.finished
            ? sql`array_append(array_remove(${retrospectives.asyncFinishedBy}, ${userId}::uuid), ${userId}::uuid)`
            : sql`array_remove(${retrospectives.asyncFinishedBy}, ${userId}::uuid)`,
        })
        .where(eq(retrospectives.id, retrospective.id));
    });

    /** The cards written by this person: a member, or a guest. */
    const writtenBy = (userId: string, guest: boolean) =>
      guest ? eq(retrospectiveCards.guestAuthorId, userId) : eq(retrospectiveCards.authorId, userId);

    action(
      'POST',
      '/cards',
      addRetroCardSchema,
      async ({ retrospective, body, userId, guest }) => {
        requirePhase(retrospective, 'write');
        requireWriting(retrospective);
        if (!retrospective.columns.some((column) => column.key === body.column)) {
          fail(400, 'That column is not on this retrospective.');
        }
        const orgCrypto = await getOrgCrypto(retrospective.organizationId);
        await db.insert(retrospectiveCards).values(
          retrospectiveCardsCodec.encrypt(orgCrypto, {
            organizationId: retrospective.organizationId,
            retrospectiveId: retrospective.id,
            column: body.column,
            text: body.text,
            ...(guest ? { guestAuthorId: userId } : { authorId: userId }),
          }),
        );
      },
      { guestsAllowed: true },
    );

    // You can take back your own cards while writing, and nobody else's.
    action(
      'DELETE',
      '/cards/:itemId',
      nothing,
      async ({ retrospective, itemId, userId, guest }) => {
        requirePhase(retrospective, 'write');
        requireWriting(retrospective);
        if (!isUuid(itemId)) fail(404, 'Card not found.');
        await db
          .delete(retrospectiveCards)
          .where(
            and(
              eq(retrospectiveCards.id, itemId),
              eq(retrospectiveCards.retrospectiveId, retrospective.id),
              writtenBy(userId, guest),
            ),
          );
        // After going back to writing, the card may have been the last in its group.
        await dropEmptyGroups(retrospective);
      },
      { guestsAllowed: true },
    );

    // You can change the text of your own cards while writing, and nobody else's.
    action(
      'POST',
      '/cards/:itemId/text',
      editRetroCardSchema,
      async ({ retrospective, body, itemId, userId, guest }) => {
        requirePhase(retrospective, 'write');
        requireWriting(retrospective);
        if (!isUuid(itemId)) fail(404, 'Card not found.');
        const orgCrypto = await getOrgCrypto(retrospective.organizationId);
        const [edited] = await db
          .update(retrospectiveCards)
          .set(retrospectiveCardsCodec.encrypt(orgCrypto, { text: body.text }))
          .where(
            and(
              eq(retrospectiveCards.id, itemId),
              eq(retrospectiveCards.retrospectiveId, retrospective.id),
              writtenBy(userId, guest),
            ),
          )
          .returning({ id: retrospectiveCards.id });
        if (!edited) fail(404, 'Card not found.');
      },
      { guestsAllowed: true },
    );

    /** A card in the retrospective, or a 404. */
    async function cardIn(retrospective: Retrospective, cardId: string) {
      if (!isUuid(cardId)) fail(404, 'Card not found.');
      const [card] = await db
        .select()
        .from(retrospectiveCards)
        .where(
          and(
            eq(retrospectiveCards.id, cardId),
            eq(retrospectiveCards.retrospectiveId, retrospective.id),
          ),
        );
      return card ?? fail(404, 'Card not found.');
    }

    /** A group in the retrospective, or a 404. */
    async function groupIn(retrospective: Retrospective, groupId: string) {
      if (!isUuid(groupId)) fail(404, 'Group not found.');
      const [group] = await db
        .select()
        .from(retrospectiveGroups)
        .where(
          and(
            eq(retrospectiveGroups.id, groupId),
            eq(retrospectiveGroups.retrospectiveId, retrospective.id),
          ),
        );
      return group ?? fail(404, 'Group not found.');
    }

    /** Removes groups that no card is in any more. */
    async function dropEmptyGroups(retrospective: Retrospective) {
      const used = await db
        .selectDistinct({ id: retrospectiveCards.groupId })
        .from(retrospectiveCards)
        .where(eq(retrospectiveCards.retrospectiveId, retrospective.id));
      const usedIds = used.flatMap((row) => (row.id ? [row.id] : []));
      const groups = await db
        .select({ id: retrospectiveGroups.id })
        .from(retrospectiveGroups)
        .where(eq(retrospectiveGroups.retrospectiveId, retrospective.id));
      const empty = groups.map((group) => group.id).filter((id) => !usedIds.includes(id));
      if (empty.length > 0) {
        await db.delete(retrospectiveGroups).where(inArray(retrospectiveGroups.id, empty));
      }
    }

    // Starts a group with a card in it. The card's move is the only way into a
    // group, so a group is never empty for longer than it takes to move out of it.
    // Grouping is everyone's, guests' too.
    action(
      'POST',
      '/groups',
      createRetroGroupSchema,
      async ({ retrospective, body }) => {
        requirePhase(retrospective, 'group');
        const card = await cardIn(retrospective, body.cardId);
        const [group] = await db
          .insert(retrospectiveGroups)
          .values({ organizationId: retrospective.organizationId, retrospectiveId: retrospective.id })
          .returning({ id: retrospectiveGroups.id });
        await db
          .update(retrospectiveCards)
          .set({ groupId: group!.id })
          .where(eq(retrospectiveCards.id, card.id));
        await dropEmptyGroups(retrospective);
      },
      { guestsAllowed: true },
    );

    action(
      'POST',
      '/cards/:itemId/group',
      moveRetroCardSchema,
      async ({ retrospective, body, itemId }) => {
        requirePhase(retrospective, 'group');
        const card = await cardIn(retrospective, itemId);
        if (body.groupId) await groupIn(retrospective, body.groupId);
        await db
          .update(retrospectiveCards)
          .set({ groupId: body.groupId })
          .where(eq(retrospectiveCards.id, card.id));
        await dropEmptyGroups(retrospective);
      },
      { guestsAllowed: true },
    );

    // A group can be given a title (or have it cleared) from the moment the cards are revealed.
    action(
      'POST',
      '/groups/:itemId/title',
      titleRetroGroupSchema,
      async ({ retrospective, body, itemId }) => {
        requirePhase(retrospective, 'group', 'vote', 'discuss');
        const group = await groupIn(retrospective, itemId);
        const orgCrypto = await getOrgCrypto(retrospective.organizationId);
        await db
          .update(retrospectiveGroups)
          .set(retrospectiveGroupsCodec.encrypt(orgCrypto, { title: body.title }))
          .where(eq(retrospectiveGroups.id, group.id));
      },
      { guestsAllowed: true },
    );

    // Sets how many of your votes are on a card or group. Cards inside a group
    // are voted on through the group. Your votes are counted under a lock on
    // the retrospective, so two requests at once cannot spend more than you have.
    // A guest has as many votes as a member.
    action(
      'POST',
      '/vote',
      retroVoteSchema,
      async ({ retrospective, body, userId, guest }) => {
        const voter = guest ? retrospectiveVotes.guestId : retrospectiveVotes.userId;
        requirePhase(retrospective, 'vote');
        await db.transaction(async (tx) => {
          await tx
            .select({ id: retrospectives.id })
            .from(retrospectives)
            .where(eq(retrospectives.id, retrospective.id))
            .for('update');

          const [group] = await tx
            .select({ id: retrospectiveGroups.id })
            .from(retrospectiveGroups)
            .where(
              and(
                eq(retrospectiveGroups.id, body.targetId),
                eq(retrospectiveGroups.retrospectiveId, retrospective.id),
              ),
            );
          if (!group) {
            const [card] = await tx
              .select({ id: retrospectiveCards.id })
              .from(retrospectiveCards)
              .where(
                and(
                  eq(retrospectiveCards.id, body.targetId),
                  eq(retrospectiveCards.retrospectiveId, retrospective.id),
                  isNull(retrospectiveCards.groupId),
                ),
              );
            if (!card) fail(404, 'There is nothing to vote on there.');
          }

          const mine = await tx
            .select({ targetId: retrospectiveVotes.targetId, count: retrospectiveVotes.count })
            .from(retrospectiveVotes)
            .where(and(eq(retrospectiveVotes.retrospectiveId, retrospective.id), eq(voter, userId)));
          const elsewhere = mine
            .filter((vote) => vote.targetId !== body.targetId)
            .reduce((sum, vote) => sum + vote.count, 0);
          if (elsewhere + body.count > retrospective.votesPerPerson) {
            fail(409, `You only have ${retrospective.votesPerPerson} votes.`);
          }

          const same = and(
            eq(retrospectiveVotes.retrospectiveId, retrospective.id),
            eq(voter, userId),
            eq(retrospectiveVotes.targetId, body.targetId),
          );
          if (body.count === 0) await tx.delete(retrospectiveVotes).where(same);
          else if (mine.some((vote) => vote.targetId === body.targetId)) {
            await tx.update(retrospectiveVotes).set({ count: body.count }).where(same);
          } else {
            await tx.insert(retrospectiveVotes).values({
              organizationId: retrospective.organizationId,
              retrospectiveId: retrospective.id,
              ...(guest ? { guestId: userId } : { userId }),
              targetId: body.targetId,
              count: body.count,
            });
          }
        });
      },
      { guestsAllowed: true },
    );

    // Anyone in the meeting can add an action item, a guest too. An item a
    // guest adds has no owner: owners are the team's members, whom a guest
    // does not see. The item goes on the team's action list.
    action(
      'POST',
      '/actions',
      addActionSchema,
      async ({ retrospective, body, guest }) => {
        requirePhase(retrospective, 'discuss');
        if (body.ownerId) {
          if (guest) fail(403, 'Only members can choose who owns an action item.');
          await requireOwner(retrospective.organizationId, retrospective.teamId, body.ownerId);
        }
        const orgCrypto = await getOrgCrypto(retrospective.organizationId);
        const [created] = await db
          .insert(retrospectiveActions)
          .values(
            retrospectiveActionsCodec.encrypt(orgCrypto, {
              organizationId: retrospective.organizationId,
              retrospectiveId: retrospective.id,
              title: body.title,
              ownerId: body.ownerId ?? null,
              dueOn: body.dueOn ?? null,
            }),
          )
          .returning({ id: retrospectiveActions.id });
        pubsub.publish(teamActionsChannel(retrospective.organizationId, retrospective.teamId), 'changed');
        if (!retrospective.isPrivate) {
          await emit(retrospective.organizationId, 'action_item.created', () =>
            actionItemPayload(retrospective.organizationId, 'retrospective', created!.id),
          );
        }
      },
      { guestsAllowed: true },
    );

    /**
     * An action item of this retrospective, or with `teamWide` an open one of
     * another retrospective on the same team's list, which this one shows so
     * that it can be ticked off and sent from here.
     */
    async function actionIn(
      retrospective: Retrospective,
      actionId: string,
      viewerId: string,
      { teamWide = false } = {},
    ) {
      const item = await findActionItem(retrospective.organizationId, 'retrospective', actionId, viewerId);
      const reachable =
        item &&
        (item.meeting.id === retrospective.id ||
          (teamWide && item.status === 'open' && item.teamId === retrospective.teamId));
      return reachable ? item : fail(404, 'Action item not found.');
    }

    action(
      'POST',
      '/actions/:itemId/done',
      markRetroActionSchema,
      async ({ retrospective, body, itemId, userId }) => {
        const item = await actionIn(retrospective, itemId, userId, { teamWide: true });
        await changeActionItem(item, { status: body.done ? 'done' : 'open' });
        publishActionChange(pubsub, item);
      },
    );

    action('DELETE', '/actions/:itemId', nothing, async ({ retrospective, itemId, userId }) => {
      const item = await actionIn(retrospective, itemId, userId);
      await db.delete(retrospectiveActions).where(eq(retrospectiveActions.id, item.id));
      publishActionChange(pubsub, item);
    });

    // The places action items can go: Jira projects or Linear teams. Health
    // checks' items go to the same places, so their pages ask here too.
    app.get<{ Params: { provider: string } }>('/api/retrospectives/send/:provider/projects', async (request) => {
      const provider = trackerProviderOf(request.params.provider);
      const found = await writableTracker(request.org!.organizationId, provider);
      return usingTracker(provider, () => found.tracker.listProjects());
    });

    // The kinds of issue a Jira project can create.
    app.get<{ Params: { provider: string; projectId: string } }>(
      '/api/retrospectives/send/:provider/projects/:projectId/issue-types',
      async (request) => {
        const provider = trackerProviderOf(request.params.provider);
        const found = await writableTracker(request.org!.organizationId, provider);
        return usingTracker(provider, () => found.tracker.listIssueTypes(request.params.projectId));
      },
    );

    // Chooses where an organisation's action items go in a tracker, for everyone to use from now on.
    action('POST', '/send-destination', chooseDestinationSchema, async ({ retrospective, body }) => {
      await chooseActionDestination(retrospective.organizationId, body);
    });

    // Sends one action item to a tracker as an issue: one of this
    // retrospective's, or another open one of the team's retrospectives.
    action(
      'POST',
      '/actions/:itemId/send',
      sendRetroActionSchema,
      async ({ retrospective, body, itemId, userId }) => {
        const item = await actionIn(retrospective, itemId, userId, { teamWide: true });
        const target = await sendTarget(retrospective.organizationId, body.provider, retrospective.teamId);
        await sendActionItem('retrospective', retrospective.organizationId, item.id, body.provider, target);
        publishActionChange(pubsub, item);
      },
    );

    // Sends every open action item of this retrospective that has not been sent.
    action('POST', '/send-all', sendRetroActionSchema, async ({ retrospective, body }) => {
      const target = await sendTarget(retrospective.organizationId, body.provider, retrospective.teamId);
      await sendOpenActionItems('retrospective', retrospective, body.provider, target);
      pubsub.publish(teamActionsChannel(retrospective.organizationId, retrospective.teamId), 'changed');
    });

    /**
     * The summary of a retrospective, for anyone who may see it. It is only
     * made once it is time to discuss: before then cards are hidden and votes
     * are secret. Cards are listed without their authors, which are not read.
     */
    async function loadSummary(
      organizationId: string,
      id: string,
      userId: string,
      templates: SummaryTemplates,
    ) {
      const { retrospective } =
        (await findRetrospective(organizationId, id, userId)) ??
        fail(404, 'Retrospective not found.');
      if (retrospective.phase !== 'discuss') {
        fail(409, 'The summary is available once voting has ended.');
      }
      const orgCrypto = await getOrgCrypto(organizationId);
      const cards = retrospectiveCardsCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: retrospectiveCards.id,
            column: retrospectiveCards.column,
            text: retrospectiveCards.text,
            groupId: retrospectiveCards.groupId,
          })
          .from(retrospectiveCards)
          .where(eq(retrospectiveCards.retrospectiveId, retrospective.id)),
      );
      const groups = retrospectiveGroupsCodec.decryptAll(
        orgCrypto,
        await db
          .select({ id: retrospectiveGroups.id, title: retrospectiveGroups.title })
          .from(retrospectiveGroups)
          .where(eq(retrospectiveGroups.retrospectiveId, retrospective.id))
          .orderBy(asc(retrospectiveGroups.createdAt), asc(retrospectiveGroups.id)),
      );
      const totals: Record<string, number> = {};
      const votes = await db
        .select({ targetId: retrospectiveVotes.targetId, count: retrospectiveVotes.count })
        .from(retrospectiveVotes)
        .where(eq(retrospectiveVotes.retrospectiveId, retrospective.id));
      for (const vote of votes) totals[vote.targetId] = (totals[vote.targetId] ?? 0) + vote.count;
      // A dropped item is no longer something the team agreed to do, so it is left out.
      const actions = (await listActionItems({ organizationId, meetingId: retrospective.id }, ['retrospective']))
        .filter((item) => item.status !== 'dropped')
        .map((item) => ({
          title: item.title,
          owner: item.owner?.name ?? null,
          done: item.status === 'done',
          sent: item.sent,
        }));
      const input: RetroSummaryInput = {
        name: retrospective.name,
        columns: retrospective.columns,
        cards,
        groups,
        totals,
        actions,
      };
      return { name: retrospective.name, text: retrospectiveSummaryText(input, templates), input };
    }

    app.get<{ Params: { id: string } }>('/api/retrospectives/:id/summary', async (request) => {
      const { user, organizationId } = request.org!;
      const { name, text } = await loadSummary(
        organizationId,
        request.params.id,
        user.id,
        await requestTemplates(request),
      );
      return { name, text };
    });

    app.get<{ Params: { id: string } }>(
      '/api/retrospectives/:id/summary.md',
      async (request, reply) => {
        const { user, organizationId } = request.org!;
        const templates = await requestTemplates(request);
        const summary = await loadSummary(organizationId, request.params.id, user.id, templates);
        // The file name is the retrospective's name with anything odd taken out.
        const file =
          summary.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'retrospective';
        return reply
          .header('content-type', 'text/markdown; charset=utf-8')
          .header('content-disposition', `attachment; filename="${file}-retrospective.md"`)
          .send(retrospectiveSummaryMarkdown(summary.input, templates));
      },
    );

    app.get<{ Params: { id: string } }>(
      '/ws/retrospectives/:id',
      { websocket: true, config: { guestsAllowed: true } satisfies GuestsConfig },
      (socket, request) => {
        const viewer = viewerOf(request);
        const { organizationId } = viewer;
        const id = request.params.id;
        // A guest never joins the channel of any retrospective but their own.
        if (viewer.guestOf !== null && viewer.guestOf !== id) {
          setImmediate(() => socket.terminate());
          return;
        }
        const channel = channelFor(organizationId, id);
        if (!admitConnection(socket, request, channel, viewer.id)) return;

        // Sends are queued so that an older snapshot can never arrive after a
        // newer one. The state is loaded per person because each sees their own
        // cards and votes, and membership is re-checked on every load. If the
        // retrospective does not exist or the person may not see it, the
        // connection is dropped at once.
        let queue = Promise.resolve();
        const sendState = (message: string) => {
          queue = queue
            .then(async () => {
              if (message === 'deleted') {
                socket.close(SESSION_DELETED_CLOSE_CODE, 'The retrospective was deleted.');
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

        void findRetrospectiveFor(viewer, id).then(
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
                teamActionsChannel(organizationId, found.retrospective.teamId),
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
