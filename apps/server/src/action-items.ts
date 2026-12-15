import {
  ACTION_ITEM_KINDS,
  ACTION_ITEM_STATUSES,
  actionDestinationSchema,
  actionRemindersSchema,
  sendRetroActionSchema,
  standupDayOf,
  trackerNames,
  TRACKERS,
  updateActionItemSchema,
  type ActionItem,
  type ActionItemKind,
  type ActionItemList,
  type ActionItemStatus,
  type ActionOwner,
  type ActionReminders,
  type TrackerProvider,
  type UpdateActionItem,
} from '@openscrum/shared';
import { and, asc, eq, exists, isNotNull, isNull, lt, ne, notExists, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { db } from './db/client.ts';
import {
  actionReminderOptOuts,
  confidenceVoteActions,
  confidenceVotes,
  healthCheckActions,
  healthChecks,
  members,
  retrospectiveActions,
  retrospectives,
  sprintReviewActions,
  sprintReviews,
  standupActionDetails,
  standupActions,
  standups,
  teamMembers,
  teams,
  trackerConnections,
  users,
} from './db/schema.ts';
import { createSendEmail, linkEmail, type SendEmail } from './email.ts';
import { emailTemplates } from './emails/index.ts';
import { fail } from './http.ts';
import { jobs, type Job } from './jobs.ts';
import {
  confidenceVoteActionsCodec,
  confidenceVotesCodec,
  healthCheckActionsCodec,
  healthChecksCodec,
  retrospectiveActionsCodec,
  retrospectivesCodec,
  sprintReviewActionsCodec,
  sprintReviewsCodec,
  standupActionsCodec,
  standupsCodec,
  teamsCodec,
} from './org-codecs.ts';
import { getOrgCrypto, getOrgCryptoMap } from './org-crypto.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { canAccessPrivateMeeting, chosenTeam, privateMeetingFilter } from './teams.ts';
import { actionTracker } from './trackers/index.ts';
import { TrackerError } from './trackers/tracker.ts';

// A team's action list: every action item of its retrospectives, health checks
// and stand-ups, in one place. Each item stays in its meeting's table, which is
// what the meetings, webhooks and chat messages read; the list reads all three.
// A meeting's team says whose list its items are on, and a meeting with no
// team puts them on the organisation-wide list.
//
// An item is open while `done_at` is null. Done and dropped both close it, so
// `done_at` is when it was closed, and `dropped_at` is set as well for one
// that was dropped. Anything that takes `done_at is null` to mean open, the
// stand-up's own list and retention among them, sees a dropped item as closed.

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** Where an item's meeting is in the web app. */
const meetingPaths: Record<ActionItemKind, string> = {
  retrospective: '/retrospectives',
  'health-check': '/health-checks',
  standup: '/standups',
  'sprint-review': '/sprint-reviews',
  'confidence-vote': '/confidence-votes',
};

/** The live channel of a meeting, as each meeting's own routes name it. */
export const meetingActionsChannel = (kind: ActionItemKind, organizationId: string, meetingId: string) =>
  `org:${organizationId}:${kind}:${meetingId}`;

/**
 * The live channel of a team's action list (or the organisation-wide one).
 * Retrospectives and health checks listen on it, because they show the team's
 * open items, and it is told whenever one of them changes.
 */
export const teamActionsChannel = (organizationId: string, teamId: string | null) =>
  `org:${organizationId}:actions:${teamId ?? 'organisation'}`;

// ── Reading ─────────────────────────────────────────────────────────────────

/** Which items to read. Every part left out matches everything. */
type Filter = {
  organizationId: string;
  /** The list of a team, or with null the organisation-wide list. */
  teamId?: string | null;
  /** One meeting's items, or everything but one meeting's. */
  meetingId?: string;
  exceptMeetingId?: string;
  itemId?: string;
  status?: ActionItemStatus;
  /** A person's items, or with null those nobody owns. */
  ownerId?: string | null;
  /** When set, items from private team meetings are excluded unless this user is in that team. */
  viewerId?: string;
};

/** The columns a filter is applied to, which each kind of meeting has under its own names. */
type FilterColumns = {
  organizationId: PgColumn;
  itemId: PgColumn;
  meetingId: PgColumn;
  teamId: PgColumn;
  ownerId: PgColumn;
  doneAt: PgColumn;
  droppedAt: PgColumn;
};

function conditions(filter: Filter, columns: FilterColumns): SQL | undefined {
  const status: Record<ActionItemStatus, SQL | undefined> = {
    open: isNull(columns.doneAt),
    done: and(isNotNull(columns.doneAt), isNull(columns.droppedAt)),
    dropped: and(isNotNull(columns.doneAt), isNotNull(columns.droppedAt)),
  };
  return and(
    eq(columns.organizationId, filter.organizationId),
    filter.teamId === undefined
      ? undefined
      : filter.teamId === null
        ? isNull(columns.teamId)
        : eq(columns.teamId, filter.teamId),
    filter.meetingId === undefined ? undefined : eq(columns.meetingId, filter.meetingId),
    filter.exceptMeetingId === undefined ? undefined : ne(columns.meetingId, filter.exceptMeetingId),
    filter.itemId === undefined ? undefined : eq(columns.itemId, filter.itemId),
    filter.status === undefined ? undefined : status[filter.status],
    filter.ownerId === undefined
      ? undefined
      : filter.ownerId === null
        ? isNull(columns.ownerId)
        : eq(columns.ownerId, filter.ownerId),
  );
}

const noSend = {
  sentProvider: sql<TrackerProvider | null>`null`,
  sentIssueKey: sql<string | null>`null`,
  sentIssueUrl: sql<string | null>`null`,
  sendError: sql<string | null>`null`,
};

/** One kind of meeting's items that match, with what the list shows of each and the team they are in. */
async function rowsOf(kind: ActionItemKind, filter: Filter) {
  const orgCrypto = await getOrgCrypto(filter.organizationId);
  if (kind === 'retrospective') {
    const rows = await db
      .select({
        id: retrospectiveActions.id,
        title: retrospectiveActions.title,
        ownerId: retrospectiveActions.ownerId,
        ownerName: users.name,
        doneAt: retrospectiveActions.doneAt,
        droppedAt: retrospectiveActions.droppedAt,
        dueOn: retrospectiveActions.dueOn,
        createdAt: retrospectiveActions.createdAt,
        meetingId: retrospectives.id,
        meetingName: retrospectives.name,
        meetingCreatedAt: retrospectives.createdAt,
        teamId: retrospectives.teamId,
        sentProvider: retrospectiveActions.sentProvider,
        sentIssueKey: retrospectiveActions.sentIssueKey,
        sentIssueUrl: retrospectiveActions.sentIssueUrl,
        sendError: retrospectiveActions.sendError,
      })
      .from(retrospectiveActions)
      .innerJoin(retrospectives, eq(retrospectives.id, retrospectiveActions.retrospectiveId))
      .leftJoin(users, eq(users.id, retrospectiveActions.ownerId))
      .where(
        and(
          conditions(filter, {
            organizationId: retrospectiveActions.organizationId,
            itemId: retrospectiveActions.id,
            meetingId: retrospectiveActions.retrospectiveId,
            teamId: retrospectives.teamId,
            ownerId: retrospectiveActions.ownerId,
            doneAt: retrospectiveActions.doneAt,
            droppedAt: retrospectiveActions.droppedAt,
          }),
          filter.viewerId
            ? privateMeetingFilter(retrospectives.teamId, retrospectives.isPrivate, filter.organizationId, filter.viewerId)
            : undefined,
        ),
      );
    return rows.map((row) => ({
      ...retrospectiveActionsCodec.decrypt(orgCrypto, row),
      meetingName: retrospectivesCodec.decrypt(orgCrypto, { name: row.meetingName }).name,
    }));
  }
  if (kind === 'health-check') {
    const rows = await db
      .select({
        id: healthCheckActions.id,
        title: healthCheckActions.title,
        ownerId: healthCheckActions.ownerId,
        ownerName: users.name,
        doneAt: healthCheckActions.doneAt,
        droppedAt: healthCheckActions.droppedAt,
        dueOn: healthCheckActions.dueOn,
        createdAt: healthCheckActions.createdAt,
        meetingId: healthChecks.id,
        meetingName: healthChecks.name,
        meetingCreatedAt: healthChecks.createdAt,
        teamId: healthChecks.teamId,
        sentProvider: healthCheckActions.sentProvider,
        sentIssueKey: healthCheckActions.sentIssueKey,
        sentIssueUrl: healthCheckActions.sentIssueUrl,
        sendError: healthCheckActions.sendError,
      })
      .from(healthCheckActions)
      .innerJoin(healthChecks, eq(healthChecks.id, healthCheckActions.healthCheckId))
      .leftJoin(users, eq(users.id, healthCheckActions.ownerId))
      .where(
        and(
          conditions(filter, {
            organizationId: healthCheckActions.organizationId,
            itemId: healthCheckActions.id,
            meetingId: healthCheckActions.healthCheckId,
            teamId: healthChecks.teamId,
            ownerId: healthCheckActions.ownerId,
            doneAt: healthCheckActions.doneAt,
            droppedAt: healthCheckActions.droppedAt,
          }),
          filter.viewerId
            ? privateMeetingFilter(healthChecks.teamId, healthChecks.isPrivate, filter.organizationId, filter.viewerId)
            : undefined,
        ),
      );
    return rows.map((row) => ({
      ...healthCheckActionsCodec.decrypt(orgCrypto, row),
      meetingName: healthChecksCodec.decrypt(orgCrypto, { name: row.meetingName }).name,
    }));
  }
  if (kind === 'sprint-review') {
    const rows = await db
      .select({
        id: sprintReviewActions.id,
        title: sprintReviewActions.title,
        ownerId: sprintReviewActions.ownerId,
        ownerName: users.name,
        doneAt: sprintReviewActions.doneAt,
        droppedAt: sprintReviewActions.droppedAt,
        dueOn: sprintReviewActions.dueOn,
        createdAt: sprintReviewActions.createdAt,
        meetingId: sprintReviews.id,
        meetingName: sprintReviews.name,
        meetingCreatedAt: sprintReviews.createdAt,
        teamId: sprintReviews.teamId,
        sentProvider: sprintReviewActions.sentProvider,
        sentIssueKey: sprintReviewActions.sentIssueKey,
        sentIssueUrl: sprintReviewActions.sentIssueUrl,
        sendError: sprintReviewActions.sendError,
      })
      .from(sprintReviewActions)
      .innerJoin(sprintReviews, eq(sprintReviews.id, sprintReviewActions.sprintReviewId))
      .leftJoin(users, eq(users.id, sprintReviewActions.ownerId))
      .where(
        conditions(filter, {
          organizationId: sprintReviewActions.organizationId,
          itemId: sprintReviewActions.id,
          meetingId: sprintReviewActions.sprintReviewId,
          teamId: sprintReviews.teamId,
          ownerId: sprintReviewActions.ownerId,
          doneAt: sprintReviewActions.doneAt,
          droppedAt: sprintReviewActions.droppedAt,
        }),
      );
    return rows.map((row) => ({
      ...sprintReviewActionsCodec.decrypt(orgCrypto, row),
      meetingName: sprintReviewsCodec.decrypt(orgCrypto, { name: row.meetingName }).name,
    }));
  }
  if (kind === 'confidence-vote') {
    const rows = await db
      .select({
        id: confidenceVoteActions.id,
        title: confidenceVoteActions.title,
        ownerId: confidenceVoteActions.ownerId,
        ownerName: users.name,
        doneAt: confidenceVoteActions.doneAt,
        droppedAt: confidenceVoteActions.droppedAt,
        dueOn: confidenceVoteActions.dueOn,
        createdAt: confidenceVoteActions.createdAt,
        meetingId: confidenceVotes.id,
        meetingName: confidenceVotes.name,
        meetingCreatedAt: confidenceVotes.createdAt,
        teamId: confidenceVotes.teamId,
        sentProvider: confidenceVoteActions.sentProvider,
        sentIssueKey: confidenceVoteActions.sentIssueKey,
        sentIssueUrl: confidenceVoteActions.sentIssueUrl,
        sendError: confidenceVoteActions.sendError,
      })
      .from(confidenceVoteActions)
      .innerJoin(confidenceVotes, eq(confidenceVotes.id, confidenceVoteActions.confidenceVoteId))
      .leftJoin(users, eq(users.id, confidenceVoteActions.ownerId))
      .where(
        conditions(filter, {
          organizationId: confidenceVoteActions.organizationId,
          itemId: confidenceVoteActions.id,
          meetingId: confidenceVoteActions.confidenceVoteId,
          teamId: confidenceVotes.teamId,
          ownerId: confidenceVoteActions.ownerId,
          doneAt: confidenceVoteActions.doneAt,
          droppedAt: confidenceVoteActions.droppedAt,
        }),
      );
    return rows.map((row) => ({
      ...confidenceVoteActionsCodec.decrypt(orgCrypto, row),
      meetingName: confidenceVotesCodec.decrypt(orgCrypto, { name: row.meetingName }).name,
    }));
  }
  const rows = await db
    .select({
      id: standupActions.id,
      title: standupActions.title,
      ownerId: standupActions.ownerId,
      ownerName: users.name,
      doneAt: standupActions.doneAt,
      droppedAt: standupActionDetails.droppedAt,
      dueOn: standupActionDetails.dueOn,
      createdAt: standupActions.createdAt,
      meetingId: standups.id,
      meetingName: standups.name,
      meetingCreatedAt: standups.createdAt,
      teamId: standups.teamId,
      ...noSend,
    })
    .from(standupActions)
    .innerJoin(standups, eq(standups.id, standupActions.standupId))
    .leftJoin(standupActionDetails, eq(standupActionDetails.actionId, standupActions.id))
    .leftJoin(users, eq(users.id, standupActions.ownerId))
    .where(
      conditions(filter, {
        organizationId: standupActions.organizationId,
        itemId: standupActions.id,
        meetingId: standupActions.standupId,
        teamId: standups.teamId,
        ownerId: standupActions.ownerId,
        doneAt: standupActions.doneAt,
        droppedAt: standupActionDetails.droppedAt,
      }),
    );
  return rows.map((row) => ({
    ...standupActionsCodec.decrypt(orgCrypto, row),
    meetingName: standupsCodec.decrypt(orgCrypto, { name: row.meetingName }).name,
  }));
}

type Row = Awaited<ReturnType<typeof rowsOf>>[number];

const statusOf = (row: Pick<Row, 'doneAt' | 'droppedAt'>): ActionItemStatus =>
  row.doneAt === null ? 'open' : row.droppedAt ? 'dropped' : 'done';

const toItem = (kind: ActionItemKind, row: Row): ActionItem => ({
  id: row.id,
  kind,
  title: row.title,
  owner: row.ownerId && row.ownerName !== null ? { userId: row.ownerId, name: row.ownerName } : null,
  dueOn: row.dueOn,
  status: statusOf(row),
  meeting: { id: row.meetingId, name: row.meetingName, createdAt: row.meetingCreatedAt.toISOString() },
  sent:
    row.sentProvider && row.sentIssueKey && row.sentIssueUrl
      ? { provider: row.sentProvider, key: row.sentIssueKey, url: row.sentIssueUrl }
      : null,
  sendError: row.sendError,
});

/**
 * The items that match, from every kind of meeting (or only `kinds`): those
 * with a due day first, soonest first, then the rest, oldest first.
 */
export async function listActionItems(filter: Filter, kinds: readonly ActionItemKind[] = ACTION_ITEM_KINDS) {
  const items: (ActionItem & { createdAt: Date })[] = [];
  for (const kind of kinds) {
    for (const row of await rowsOf(kind, filter)) items.push({ ...toItem(kind, row), createdAt: row.createdAt });
  }
  items.sort(
    (a, b) =>
      (a.dueOn ?? '9999-12-31').localeCompare(b.dueOn ?? '9999-12-31') ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return items.map(({ createdAt: _, ...item }): ActionItem => item);
}

/**
 * What a meeting shows of action items: its own, the other open items on its
 * team's list, and who can own them. A guest sees the meeting's own only.
 */
export async function meetingActions(
  kind: ActionItemKind,
  meeting: { id: string; organizationId: string; teamId: string | null },
  guest: boolean,
  viewerId?: string,
) {
  const { organizationId, teamId } = meeting;
  return {
    teamId,
    actionItems: await listActionItems({ organizationId, meetingId: meeting.id }, [kind]),
    teamActions: guest
      ? []
      : await listActionItems({ organizationId, teamId, exceptMeetingId: meeting.id, status: 'open', viewerId }),
    actionOwners: guest ? [] : await actionOwnersOf(organizationId, teamId),
  };
}

/** An item of the organisation, with the team whose list it is on, or undefined. */
export async function findActionItem(
  organizationId: string,
  kind: ActionItemKind,
  id: string,
  viewerId?: string,
) {
  if (!isUuid(id)) return undefined;
  const [row] = await rowsOf(kind, { organizationId, itemId: id, viewerId });
  return row && { ...toItem(kind, row), organizationId, teamId: row.teamId };
}

export type FoundActionItem = NonNullable<Awaited<ReturnType<typeof findActionItem>>>;

/**
 * Who can own a team's items: its members who are still in the organisation.
 * For the organisation-wide list, everyone in the organisation.
 */
export async function actionOwnersOf(organizationId: string, teamId: string | null): Promise<ActionOwner[]> {
  const inOrganisation = and(eq(members.organizationId, organizationId), eq(members.userId, users.id));
  const query = db.select({ userId: users.id, name: users.name }).from(users).innerJoin(members, inOrganisation);
  const rows = teamId
    ? await query.innerJoin(
        teamMembers,
        and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, users.id)),
      )
    : await query;
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}

/** Refuses an owner who is not in the team, or for an organisation-wide item, in the organisation. */
export async function requireOwner(organizationId: string, teamId: string | null, userId: string) {
  const [person] = await db
    .select({ userId: members.userId })
    .from(members)
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.userId, userId),
        teamId
          ? exists(
              db
                .select({ userId: teamMembers.userId })
                .from(teamMembers)
                .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId))),
            )
          : undefined,
      ),
    );
  if (!person) {
    fail(400, teamId ? 'The owner must be someone in the team.' : 'The owner must be someone in the organisation.');
  }
}

// ── Changing ────────────────────────────────────────────────────────────────

/** What closing or opening an item sets: when it was closed, and whether it was dropped. */
export const statusChange = (status: ActionItemStatus, now = new Date()) => ({
  doneAt: status === 'open' ? null : now,
  droppedAt: status === 'dropped' ? now : null,
});

/**
 * Changes an item's status, owner or due day, from the team's list or from a
 * meeting. A status it already has is left as it is, so its time stays.
 */
export async function changeActionItem(item: FoundActionItem, change: UpdateActionItem) {
  if (change.ownerId) await requireOwner(item.organizationId, item.teamId, change.ownerId);
  const status = change.status !== undefined && change.status !== item.status ? statusChange(change.status) : undefined;
  // What the item's own row holds, and what the team's list adds.
  const own: { doneAt?: Date | null; ownerId?: string | null } = {};
  const details: { droppedAt?: Date | null; dueOn?: string | null } = {};
  if (status) {
    own.doneAt = status.doneAt;
    details.droppedAt = status.droppedAt;
  }
  if (change.ownerId !== undefined) own.ownerId = change.ownerId;
  if (change.dueOn !== undefined) details.dueOn = change.dueOn;
  const set = { ...own, ...details };
  if (Object.keys(set).length === 0) return;

  if (item.kind === 'retrospective') {
    await db.update(retrospectiveActions).set(set).where(eq(retrospectiveActions.id, item.id));
    return;
  }
  if (item.kind === 'health-check') {
    await db.update(healthCheckActions).set(set).where(eq(healthCheckActions.id, item.id));
    return;
  }
  if (item.kind === 'sprint-review') {
    await db.update(sprintReviewActions).set(set).where(eq(sprintReviewActions.id, item.id));
    return;
  }
  if (item.kind === 'confidence-vote') {
    await db.update(confidenceVoteActions).set(set).where(eq(confidenceVoteActions.id, item.id));
    return;
  }
  // A stand-up's item keeps when it was closed and its owner itself, and the rest alongside.
  if (Object.keys(own).length > 0) {
    await db.update(standupActions).set(own).where(eq(standupActions.id, item.id));
  }
  if (Object.keys(details).length > 0) {
    await db
      .insert(standupActionDetails)
      .values({ actionId: item.id, organizationId: item.organizationId, ...details })
      .onConflictDoUpdate({ target: standupActionDetails.actionId, set: details });
  }
}

/** Tells everyone who has the item's meeting open, and every meeting showing its team's list, that it changed. */
export function publishActionChange(
  pubsub: PubSub,
  item: { kind: ActionItemKind; organizationId: string; teamId: string | null; meeting: { id: string } },
) {
  pubsub.publish(meetingActionsChannel(item.kind, item.organizationId, item.meeting.id), 'changed');
  pubsub.publish(teamActionsChannel(item.organizationId, item.teamId), 'changed');
}

// ── Sending to a tracker ────────────────────────────────────────────────────

/**
 * How long a claim on an action item holds while it is being sent. A request
 * that dies without finishing leaves its claim behind; after this long the
 * item can be sent again. It is well over what the slowest send can take.
 */
const CLAIM_MINUTES = 5;

/** The kinds of meeting whose items can be sent to a tracker. */
export type SendableKind = Exclude<ActionItemKind, 'standup'>;

export const trackerProviderOf = (value: string): TrackerProvider =>
  TRACKERS.find((provider) => provider === value) ?? fail(404, 'Unknown tracker.');

/** The connection to create issues through, if the organisation has one with write access. */
export async function writableTracker(organizationId: string, provider: TrackerProvider, teamId: string | null = null) {
  return (
    (await actionTracker(organizationId, provider, teamId)) ??
    fail(404, `${trackerNames[provider]} is not connected with access to create issues.`)
  );
}

/** The connection to send action items through, and where they go, or why they cannot be sent. */
export async function sendTarget(organizationId: string, provider: TrackerProvider, teamId: string | null) {
  const found = await writableTracker(organizationId, provider, teamId);
  if (!found.destination) fail(409, `Choose where in ${trackerNames[provider]} action items go first.`);
  return { tracker: found.tracker, destination: found.destination };
}

/** What choosing where action items go in a tracker sends. */
export const chooseDestinationSchema = z.object({
  provider: sendRetroActionSchema.shape.provider,
  destination: actionDestinationSchema,
});

/** Chooses where an organisation's action items go in a tracker, for everyone to use from now on. */
export async function chooseActionDestination(
  organizationId: string,
  { provider, destination }: z.infer<typeof chooseDestinationSchema>,
) {
  await writableTracker(organizationId, provider);
  if (provider === 'jira' && !destination.issueTypeId) fail(400, 'Choose which type of issue to create in Jira.');
  const { projectId, projectName, issueTypeId, issueTypeName } = destination;
  await db
    .update(trackerConnections)
    .set({
      actionDestination:
        provider === 'jira' ? { projectId, projectName, issueTypeId, issueTypeName } : { projectId, projectName },
    })
    .where(and(eq(trackerConnections.organizationId, organizationId), eq(trackerConnections.provider, provider)));
}

/** The table of a kind of meeting whose items can be sent, and its meetings. */
const sendable = {
  retrospective: {
    items: retrospectiveActions,
    meetings: retrospectives,
    meetingId: retrospectiveActions.retrospectiveId,
    itemCodec: retrospectiveActionsCodec,
    meetingCodec: retrospectivesCodec,
  },
  'health-check': {
    items: healthCheckActions,
    meetings: healthChecks,
    meetingId: healthCheckActions.healthCheckId,
    itemCodec: healthCheckActionsCodec,
    meetingCodec: healthChecksCodec,
  },
  'sprint-review': {
    items: sprintReviewActions,
    meetings: sprintReviews,
    meetingId: sprintReviewActions.sprintReviewId,
    itemCodec: sprintReviewActionsCodec,
    meetingCodec: sprintReviewsCodec,
  },
  'confidence-vote': {
    items: confidenceVoteActions,
    meetings: confidenceVotes,
    meetingId: confidenceVoteActions.confidenceVoteId,
    itemCodec: confidenceVoteActionsCodec,
    meetingCodec: confidenceVotesCodec,
  },
};

/**
 * Creates the issue for one action item. The item is claimed first, with a
 * single update that only one request can win, so two requests at once
 * create one issue; the other finds it claimed (or sent) and does nothing.
 * The tracker's answer is kept on the item: the issue, or what went wrong.
 */
export async function sendActionItem(
  kind: SendableKind,
  organizationId: string,
  actionId: string,
  provider: TrackerProvider,
  { tracker, destination }: Awaited<ReturnType<typeof sendTarget>>,
) {
  const { items, meetings, meetingId, itemCodec, meetingCodec } = sendable[kind];
  const claimedBefore = new Date(Date.now() - CLAIM_MINUTES * 60_000);
  const [claimed] = await db
    .update(items)
    .set({ sendClaimedAt: new Date(), sendError: null })
    .where(
      and(
        eq(items.id, actionId),
        eq(items.organizationId, organizationId),
        isNull(items.sentIssueKey),
        or(isNull(items.sendClaimedAt), lt(items.sendClaimedAt, claimedBefore)),
      ),
    )
    .returning({ id: items.id, title: items.title, ownerId: items.ownerId, meetingId });
  if (!claimed) return;

  const orgCrypto = await getOrgCrypto(organizationId);
  const title = itemCodec.decrypt(orgCrypto, { title: claimed.title }).title;
  const release = (error: string) =>
    db
      .update(items)
      .set({ sendClaimedAt: null, ...itemCodec.encrypt(orgCrypto, { sendError: error }) })
      .where(eq(items.id, claimed.id));
  try {
    const [owner] = claimed.ownerId
      ? await db.select({ email: users.email }).from(users).where(eq(users.id, claimed.ownerId))
      : [];
    const [rawSource] = await db.select({ name: meetings.name }).from(meetings).where(eq(meetings.id, claimed.meetingId));
    const sourceName = rawSource ? meetingCodec.decrypt(orgCrypto, rawSource).name : undefined;
    const url = new URL(`${meetingPaths[kind]}/${claimed.meetingId}`, config.PUBLIC_URL).href;
    const issue = await tracker.createIssue({
      projectId: destination.projectId,
      issueTypeId: destination.issueTypeId,
      title,
      actionItem: true,
      // A retrospective has a description of the trackers' own; health checks
      // and sprint reviews are linked to in Markdown, which each tracker turns into its own format.
      ...(kind === 'retrospective'
        ? { retrospective: { name: sourceName ?? 'Retrospective', url } }
        : kind === 'sprint-review'
          ? { description: `From the sprint review [${(sourceName ?? 'Sprint review').replace(/[[\]]/g, '')}](${url}).` }
          : kind === 'confidence-vote'
            ? { description: `From the confidence vote [${(sourceName ?? 'Confidence vote').replace(/[[\]]/g, '')}](${url}).` }
            : { description: `From the health check [${(sourceName ?? 'Health check').replace(/[[\]]/g, '')}](${url}).` }),
      assigneeEmail: owner?.email ?? null,
    });
    await db
      .update(items)
      .set({
        sentProvider: provider,
        sentIssueKey: issue.key,
        ...itemCodec.encrypt(orgCrypto, { sentIssueUrl: issue.url }),
        sendError: null,
      })
      .where(eq(items.id, claimed.id));
  } catch (error) {
    if (error instanceof TrackerError) {
      // Whatever the tracker said is shown on the action item.
      await release(error.message);
      return;
    }
    await release('Could not send this action item. Try again.');
    throw error;
  }
}

/** Sends every open item of one meeting that has not been sent yet, oldest first. */
export async function sendOpenActionItems(
  kind: SendableKind,
  meeting: { id: string; organizationId: string },
  provider: TrackerProvider,
  target: Awaited<ReturnType<typeof sendTarget>>,
) {
  const { items, meetingId } = sendable[kind];
  const open = await db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(meetingId, meeting.id),
        eq(items.organizationId, meeting.organizationId),
        isNull(items.doneAt),
        isNull(items.sentIssueKey),
      ),
    )
    .orderBy(asc(items.createdAt), asc(items.id));
  for (const item of open) await sendActionItem(kind, meeting.organizationId, item.id, provider, target);
}

// ── Reminders ───────────────────────────────────────────────────────────────

/**
 * The open items due on `day` whose owner has not been reminded of that day,
 * is still in the organisation, and has not turned reminders off there.
 */
async function dueOn(kind: ActionItemKind, day: string) {
  const owned = (columns: { organizationId: PgColumn; ownerId: PgColumn; doneAt: PgColumn; dueOn: PgColumn; remindedOn: PgColumn }) =>
    and(
      isNull(columns.doneAt),
      eq(columns.dueOn, day),
      or(isNull(columns.remindedOn), ne(columns.remindedOn, day)),
      exists(
        db
          .select({ id: members.id })
          .from(members)
          .where(and(eq(members.organizationId, columns.organizationId), eq(members.userId, columns.ownerId))),
      ),
      notExists(
        db
          .select({ userId: actionReminderOptOuts.userId })
          .from(actionReminderOptOuts)
          .where(
            and(
              eq(actionReminderOptOuts.organizationId, columns.organizationId),
              eq(actionReminderOptOuts.userId, columns.ownerId),
            ),
          ),
      ),
    );
  const person = { ownerId: users.id, name: users.name, email: users.email, locale: users.locale };
  const rows =
    kind === 'retrospective'
      ? await db
          .select({
            id: retrospectiveActions.id,
            organizationId: retrospectiveActions.organizationId,
            title: retrospectiveActions.title,
            meeting: retrospectives.name,
            teamId: retrospectives.teamId,
            ...person,
          })
          .from(retrospectiveActions)
          .innerJoin(retrospectives, eq(retrospectives.id, retrospectiveActions.retrospectiveId))
          .innerJoin(users, eq(users.id, retrospectiveActions.ownerId))
          .where(owned(retrospectiveActions))
      : kind === 'health-check'
        ? await db
            .select({
              id: healthCheckActions.id,
              organizationId: healthCheckActions.organizationId,
              title: healthCheckActions.title,
              meeting: healthChecks.name,
              teamId: healthChecks.teamId,
              ...person,
            })
            .from(healthCheckActions)
            .innerJoin(healthChecks, eq(healthChecks.id, healthCheckActions.healthCheckId))
            .innerJoin(users, eq(users.id, healthCheckActions.ownerId))
            .where(owned(healthCheckActions))
        : kind === 'sprint-review'
          ? await db
              .select({
                id: sprintReviewActions.id,
                organizationId: sprintReviewActions.organizationId,
                title: sprintReviewActions.title,
                meeting: sprintReviews.name,
                teamId: sprintReviews.teamId,
                ...person,
              })
              .from(sprintReviewActions)
              .innerJoin(sprintReviews, eq(sprintReviews.id, sprintReviewActions.sprintReviewId))
              .innerJoin(users, eq(users.id, sprintReviewActions.ownerId))
              .where(owned(sprintReviewActions))
          : kind === 'confidence-vote'
            ? await db
                .select({
                  id: confidenceVoteActions.id,
                  organizationId: confidenceVoteActions.organizationId,
                  title: confidenceVoteActions.title,
                  meeting: confidenceVotes.name,
                  teamId: confidenceVotes.teamId,
                  ...person,
                })
                .from(confidenceVoteActions)
                .innerJoin(confidenceVotes, eq(confidenceVotes.id, confidenceVoteActions.confidenceVoteId))
                .innerJoin(users, eq(users.id, confidenceVoteActions.ownerId))
                .where(owned(confidenceVoteActions))
            : await db
              .select({
                id: standupActions.id,
                organizationId: standupActions.organizationId,
                title: standupActions.title,
                meeting: standups.name,
                teamId: standups.teamId,
                ...person,
              })
              .from(standupActions)
              .innerJoin(standups, eq(standups.id, standupActions.standupId))
              .innerJoin(standupActionDetails, eq(standupActionDetails.actionId, standupActions.id))
              .innerJoin(users, eq(users.id, standupActions.ownerId))
              .where(
                owned({
                  organizationId: standupActions.organizationId,
                  ownerId: standupActions.ownerId,
                  doneAt: standupActions.doneAt,
                  dueOn: standupActionDetails.dueOn,
                  remindedOn: standupActionDetails.remindedOn,
                }),
              );
  const orgCryptoMap = await getOrgCryptoMap(rows.map((row) => row.organizationId));
  const actionCodec =
    kind === 'retrospective'
      ? retrospectiveActionsCodec
      : kind === 'health-check'
        ? healthCheckActionsCodec
        : kind === 'sprint-review'
          ? sprintReviewActionsCodec
          : kind === 'confidence-vote'
            ? confidenceVoteActionsCodec
            : standupActionsCodec;
  const meetingCodec =
    kind === 'retrospective'
      ? retrospectivesCodec
      : kind === 'health-check'
        ? healthChecksCodec
        : kind === 'sprint-review'
          ? sprintReviewsCodec
          : kind === 'confidence-vote'
            ? confidenceVotesCodec
            : standupsCodec;
  return rows.map((row) => {
    const orgCrypto = orgCryptoMap.get(row.organizationId)!;
    return {
      ...row,
      title: actionCodec.decrypt(orgCrypto, { title: row.title }).title,
      meeting: meetingCodec.decrypt(orgCrypto, { name: row.meeting }).name,
    };
  });
}

/** Marks an item reminded of `day`, if nothing else has: the one update that can win, so two servers never both send it. */
async function claimReminder(kind: ActionItemKind, id: string, day: string) {
  const unreminded = (column: PgColumn) => or(isNull(column), ne(column, day));
  const claimed =
    kind === 'retrospective'
      ? await db
          .update(retrospectiveActions)
          .set({ remindedOn: day })
          .where(and(eq(retrospectiveActions.id, id), unreminded(retrospectiveActions.remindedOn)))
          .returning({ id: retrospectiveActions.id })
      : kind === 'health-check'
        ? await db
            .update(healthCheckActions)
            .set({ remindedOn: day })
            .where(and(eq(healthCheckActions.id, id), unreminded(healthCheckActions.remindedOn)))
            .returning({ id: healthCheckActions.id })
        : kind === 'sprint-review'
          ? await db
              .update(sprintReviewActions)
              .set({ remindedOn: day })
              .where(and(eq(sprintReviewActions.id, id), unreminded(sprintReviewActions.remindedOn)))
              .returning({ id: sprintReviewActions.id })
          : kind === 'confidence-vote'
            ? await db
                .update(confidenceVoteActions)
                .set({ remindedOn: day })
                .where(and(eq(confidenceVoteActions.id, id), unreminded(confidenceVoteActions.remindedOn)))
                .returning({ id: confidenceVoteActions.id })
            : await db
              .update(standupActionDetails)
              .set({ remindedOn: day })
              .where(and(eq(standupActionDetails.actionId, id), unreminded(standupActionDetails.remindedOn)))
              .returning({ id: standupActionDetails.actionId });
  return claimed.length > 0;
}

/**
 * Emails each owner, once, on the day their open action items are due: one
 * email for each of their teams' lists, naming the items. Nobody who has
 * turned it off is sent it, and nothing is claimed without a way to send
 * email, so setting that up later still sends the day's reminders. The day
 * is the server's, as a stand-up's is.
 */
export async function sendActionReminders(sendEmail: SendEmail | undefined, now = new Date()) {
  if (!sendEmail) return;
  const day = standupDayOf(now);
  const emails = new Map<string, { to: Awaited<ReturnType<typeof dueOn>>[number]; items: { title: string; meeting: string }[] }>();
  for (const kind of ACTION_ITEM_KINDS) {
    for (const item of await dueOn(kind, day)) {
      if (!(await claimReminder(kind, item.id, day))) continue;
      const key = `${item.ownerId}:${item.organizationId}:${item.teamId ?? ''}`;
      const email = emails.get(key) ?? { to: item, items: [] };
      email.items.push({ title: item.title, meeting: item.meeting });
      emails.set(key, email);
    }
  }
  for (const { to, items } of emails.values()) {
    const [rawTeam] = to.teamId ? await db.select({ name: teams.name }).from(teams).where(eq(teams.id, to.teamId)) : [];
    const teamName = rawTeam ? teamsCodec.decrypt(await getOrgCrypto(to.organizationId), rawTeam).name : null;
    const url = new URL('/actions', config.PUBLIC_URL);
    if (to.teamId) url.searchParams.set('team', to.teamId);
    url.searchParams.set('owner', to.ownerId);
    try {
      await sendEmail(
        linkEmail({
          to: to.email,
          url: url.href,
          ...emailTemplates(to.locale).actionsDue({ person: to.name, team: teamName, items }),
        }),
      );
    } catch (error) {
      // One that cannot be sent does not stop the others.
      console.error(`Could not send an action item reminder to ${to.email}:`, error);
    }
  }
}

/** Sends the day's action item reminders. Registered below, so that it runs wherever the server does. */
export const actionRemindersJob: Job = {
  name: 'action-reminders',
  everyMs: 15 * 60_000,
  run: () => sendActionReminders(createSendEmail()),
};
jobs.register(actionRemindersJob);

// ── Routes ──────────────────────────────────────────────────────────────────

/** The team of a meeting of the organisation (null for an organisation-wide one), or a 404. */
async function meetingTeam(kind: ActionItemKind, organizationId: string, id: string, userId: string) {
  if (kind === 'retrospective') {
    const [meeting] = await db
      .select({ teamId: retrospectives.teamId, isPrivate: retrospectives.isPrivate })
      .from(retrospectives)
      .where(and(eq(retrospectives.id, id), eq(retrospectives.organizationId, organizationId)));
    if (!meeting || !(await canAccessPrivateMeeting(organizationId, meeting, userId))) {
      fail(404, 'Meeting not found.');
    }
    return meeting.teamId;
  }
  if (kind === 'health-check') {
    const [meeting] = await db
      .select({ teamId: healthChecks.teamId, isPrivate: healthChecks.isPrivate })
      .from(healthChecks)
      .where(and(eq(healthChecks.id, id), eq(healthChecks.organizationId, organizationId)));
    if (!meeting || !(await canAccessPrivateMeeting(organizationId, meeting, userId))) {
      fail(404, 'Meeting not found.');
    }
    return meeting.teamId;
  }
  if (kind === 'sprint-review') {
    const [meeting] = await db
      .select({ teamId: sprintReviews.teamId })
      .from(sprintReviews)
      .where(and(eq(sprintReviews.id, id), eq(sprintReviews.organizationId, organizationId)));
    return meeting ? meeting.teamId : fail(404, 'Meeting not found.');
  }
  if (kind === 'confidence-vote') {
    const [meeting] = await db
      .select({ teamId: confidenceVotes.teamId })
      .from(confidenceVotes)
      .where(and(eq(confidenceVotes.id, id), eq(confidenceVotes.organizationId, organizationId)));
    return meeting ? meeting.teamId : fail(404, 'Meeting not found.');
  }
  const [meeting] = await db
    .select({ teamId: standups.teamId })
    .from(standups)
    .where(and(eq(standups.id, id), eq(standups.organizationId, organizationId)));
  return meeting ? meeting.teamId : fail(404, 'Meeting not found.');
}

const kindOf = (value: string): ActionItemKind =>
  ACTION_ITEM_KINDS.find((kind) => kind === value) ?? fail(404, 'Action item not found.');

const listQuerySchema = z.object({
  /** A team's list; left out, the organisation-wide one. */
  team: z.uuid().optional(),
  /** Someone's items, or `none` for those nobody owns. */
  owner: z.union([z.uuid(), z.literal('none')]).optional(),
  /** Which items: the open ones unless said otherwise. */
  status: z.enum([...ACTION_ITEM_STATUSES, 'all']).default('open'),
  /** One meeting's items instead of a list, whatever team it is in. */
  kind: z.enum(ACTION_ITEM_KINDS).optional(),
  meeting: z.uuid().optional(),
});

/**
 * The team action lists. They are for the members of the organisation, as
 * meetings are: a team groups meetings and does not restrict who can see them.
 * A guest only ever sees the items of the meeting they joined, through that
 * meeting, and has nothing here.
 */
export const actionItemRoutes: FastifyPluginAsync<{ pubsub: PubSub }> = async (app, { pubsub }) => {
  app.addHook('preValidation', app.requireOrg);

  // A team's list, or the organisation-wide one, filtered by owner and status,
  // with who can own its items. `?kind=&meeting=` gives one meeting's items.
  app.get('/api/action-items', async (request): Promise<ActionItemList> => {
    const { organizationId, user } = request.org!;
    const query = listQuerySchema.safeParse(request.query);
    if (!query.success) fail(400, 'Invalid request.');
    const { team, owner, status, kind, meeting } = query.data;
    const filter: Filter = {
      organizationId,
      viewerId: user.id,
      status: status === 'all' ? undefined : status,
      ownerId: owner === undefined ? undefined : owner === 'none' ? null : owner,
    };
    if (kind && meeting) {
      const teamId = await meetingTeam(kind, organizationId, meeting, user.id);
      return {
        items: await listActionItems({ ...filter, meetingId: meeting }, [kind]),
        owners: await actionOwnersOf(organizationId, teamId),
      };
    }
    const teamId = await chosenTeam(organizationId, { teamId: team });
    return {
      items: await listActionItems({ ...filter, teamId }),
      owners: await actionOwnersOf(organizationId, teamId),
    };
  });

  // Changes an item's status, owner or due day, wherever it came from.
  app.post<{ Params: { kind: string; id: string } }>('/api/action-items/:kind/:id', async (request, reply) => {
    const { organizationId, user } = request.org!;
    const item =
      (await findActionItem(organizationId, kindOf(request.params.kind), request.params.id, user.id)) ??
      fail(404, 'Action item not found.');
    const change = updateActionItemSchema.safeParse(request.body ?? {});
    if (!change.success) fail(400, 'Invalid request.');
    await changeActionItem(item, change.data);
    publishActionChange(pubsub, item);
    return reply.code(204).send();
  });

  // Whether the viewer is emailed on the day their items are due, in this organisation.
  app.get('/api/action-items/reminders', async (request): Promise<ActionReminders> => {
    const { organizationId, user } = request.org!;
    const [optedOut] = await db
      .select({ userId: actionReminderOptOuts.userId })
      .from(actionReminderOptOuts)
      .where(and(eq(actionReminderOptOuts.organizationId, organizationId), eq(actionReminderOptOuts.userId, user.id)));
    return { on: !optedOut };
  });

  app.put('/api/action-items/reminders', async (request, reply) => {
    const { organizationId, user } = request.org!;
    const body = actionRemindersSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Invalid request.');
    if (body.data.on) {
      await db
        .delete(actionReminderOptOuts)
        .where(and(eq(actionReminderOptOuts.organizationId, organizationId), eq(actionReminderOptOuts.userId, user.id)));
    } else {
      await db.insert(actionReminderOptOuts).values({ organizationId, userId: user.id }).onConflictDoNothing();
    }
    return reply.code(204).send();
  });
};
