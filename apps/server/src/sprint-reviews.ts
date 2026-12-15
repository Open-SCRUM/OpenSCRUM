import {
  addSprintReviewActionSchema,
  addSprintReviewItemSchema,
  createSprintReviewSchema,
  describeStorySchema,
  facilitatedSchema,
  facilitatorSchema,
  guestLinkSchema,
  importSprintReviewItemsSchema,
  markSprintReviewActionSchema,
  meetingTeamSchema,
  moveSprintReviewItemSchema,
  promoteFeedbackToActionSchema,
  promoteFeedbackToTrackerSchema,
  renameSessionSchema,
  renameStorySchema,
  selectSprintReviewItemSchema,
  sendRetroActionSchema,
  SESSION_DELETED_CLOSE_CODE,
  setSprintReviewSprintSchema,
  SPRINT_REVIEW_REACTIONS,
  sprintReviewDemoedSchema,
  sprintReviewFeedbackSchema,
  sprintReviewGoalSchema,
  sprintReviewPresenterSchema,
  sprintReviewReactionSchema,
  TRACKERS,
  trackerNames,
  type SprintGoalOutcome,
  type SprintIssue,
  type SprintListing,
  type SprintReviewAgendaItem,
  type SprintReviewFeedbackItem,
  type SprintReviewReaction,
  type SprintReviewState,
  type SprintReviewSummary,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, asc, desc, eq, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  actionOwnersOf,
  chooseActionDestination,
  chooseDestinationSchema,
  meetingActions,
  publishActionChange,
  requireOwner,
  sendActionItem,
  sendOpenActionItems,
  sendTarget,
  statusChange,
  teamActionsChannel,
  writableTracker,
} from './action-items.ts';
import { config } from './config.ts';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import {
  members,
  sprintReviewActions,
  sprintReviewFeedback,
  sprintReviewGuests,
  sprintReviewItems,
  sprintReviewReactions,
  sprintReviews,
  teams,
  trackerConnections,
  users,
} from './db/schema.ts';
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
import { english, type SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import {
  sprintReviewActionsCodec,
  sprintReviewFeedbackCodec,
  sprintReviewItemsCodec,
  sprintReviewsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { attachment } from './pdf.ts';
import { checkMeetingQuota } from './quotas.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { fileNameOf } from './summary.ts';
import { teamTrackerDefault } from './team-settings.ts';
import { chosenTeam, teamFilter } from './teams.ts';
import { actionTargets, connectedTracker, usingTracker } from './trackers/index.ts';
import { TrackerError } from './trackers/tracker.ts';
import { actionItemPayload, emit, meetingPayload } from './webhooks.ts';

type SprintReview = typeof sprintReviews.$inferSelect;
type AgendaItemRow = typeof sprintReviewItems.$inferSelect;

const isUuid = (value: string) => z.uuid().safeParse(value).success;
const isAdmin = (role: string) => role === 'owner' || role === 'admin';
const canDelete = (review: SprintReview, userId: string, role: string) =>
  review.createdBy === userId || isAdmin(role);
const canFacilitate = (review: SprintReview, userId: string) =>
  !review.facilitated || review.facilitatorId === userId;

const MAX_ITEMS = 100;
const MAX_FEEDBACK = 500;
const MAX_ACTIONS = 100;
const CLAIM_MINUTES = 5;

const safeUrl = (url: string | null | undefined) => (url && url.startsWith('https://') ? url : null);

/** Structured summary of a Sprint review, used by the summary view, Markdown, PDF and Confluence. */
export type SprintReviewSummaryItem = {
  title: string;
  source: TrackerProvider | null;
  key: string | null;
  url: string | null;
  presenter: string | null;
  demoed: boolean;
  reactions: { reaction: SprintReviewReaction; count: number }[];
  feedback: {
    authorName: string;
    isGuest: boolean;
    text: string;
    promotedToAction: boolean;
    sent: { provider: TrackerProvider; key: string; url: string } | null;
  }[];
};

export type SprintReviewSummaryAction = {
  title: string;
  owner: string | null;
  done: boolean;
  sent: { provider: TrackerProvider; key: string; url: string } | null;
};

export type SprintReviewSummaryData = {
  name: string;
  sprintName: string | null;
  sprintGoal: string;
  goalOutcome: SprintGoalOutcome | null;
  goalNotes: string;
  items: SprintReviewSummaryItem[];
  actions: SprintReviewSummaryAction[];
  text: string;
  markdown: string;
};

/**
 * Plain-text summary formatted with the shared section layout (title, blank
 * line, then heading + bullet/indented blocks) so PDF and Confluence exports
 * parse it cleanly via `summarySections`.
 */
export function sprintReviewSummaryText(
  data: Omit<SprintReviewSummaryData, 'text' | 'markdown'>,
  templates: SummaryTemplates = english,
) {
  const t = templates.sprintReview;
  const lines: string[] = [t.title(data.name), ''];

  if (data.sprintName) {
    lines.push(t.sprint(data.sprintName), '');
  }

  // Sprint goal & outcome
  lines.push(t.goalHeading);
  if (data.sprintGoal) lines.push(`• ${data.sprintGoal}`);
  lines.push(`• ${data.goalOutcome ? t.goalOutcome[data.goalOutcome] : t.goalNotRecorded}`);
  if (data.goalNotes) {
    for (const noteLine of data.goalNotes.split('\n')) {
      if (noteLine.trim()) lines.push(`  ${noteLine}`);
    }
  }

  // Demo agenda
  lines.push('', t.demoedHeading);
  if (data.items.length === 0) {
    lines.push(`• ${t.noItems}`);
  } else {
    for (const item of data.items) {
      const label = item.key ? `${item.key} ${item.title}` : item.title;
      const meta = [
        item.demoed ? t.demoed : t.notDemoed,
        ...(item.presenter ? [t.presenter(item.presenter)] : []),
      ];
      lines.push(`• ${label} (${meta.join(' · ')})`);
      if (item.url) lines.push(`  ${item.url}`);
      const activeReactions = item.reactions.filter((entry) => entry.count > 0);
      if (activeReactions.length > 0) {
        lines.push(
          `  ${activeReactions.map((entry) => `${t.reactions[entry.reaction]}: ${entry.count}`).join(', ')}`,
        );
      }
      for (const note of item.feedback) {
        const suffix: string[] = [];
        if (note.promotedToAction) suffix.push(t.promotedToAction);
        if (note.sent) suffix.push(t.promotedToIssue(trackerNames[note.sent.provider], note.sent.key));
        const tail = suffix.length > 0 ? ` (${suffix.join('; ')})` : '';
        lines.push(`  – ${note.authorName}: ${note.text}${tail}`);
        if (note.sent?.url) lines.push(`    ${note.sent.url}`);
      }
    }
  }

  // Action items
  lines.push('', t.actionItemsHeading);
  if (data.actions.length === 0) {
    lines.push(`• ${t.none}`);
  } else {
    for (const action of data.actions) {
      const base = action.done ? t.done : t.open;
      const status = action.sent
        ? t.sentTo(base, trackerNames[action.sent.provider], action.sent.key)
        : base;
      const owner = action.owner ? ` — ${action.owner}` : '';
      lines.push(`• ${action.title}${owner} (${status})`);
      if (action.sent?.url) lines.push(`  ${action.sent.url}`);
    }
  }

  return lines.join('\n');
}

/** Markdown export of a Sprint review summary. */
export function sprintReviewSummaryMarkdown(
  data: Omit<SprintReviewSummaryData, 'text' | 'markdown'>,
  templates: SummaryTemplates = english,
) {
  const t = templates.sprintReview;
  const lines: string[] = [`# ${t.title(data.name)}`, ''];
  if (data.sprintName) lines.push(`**${t.sprint(data.sprintName)}**`, '');

  lines.push(`## ${t.goalHeading}`, '');
  if (data.sprintGoal) lines.push(data.sprintGoal, '');
  lines.push(`**${data.goalOutcome ? t.goalOutcome[data.goalOutcome] : t.goalNotRecorded}**`);
  if (data.goalNotes) lines.push('', data.goalNotes);

  lines.push('', `## ${t.demoedHeading}`, '');
  if (data.items.length === 0) {
    lines.push(t.noItemsMarkdown);
  } else {
    for (const item of data.items) {
      const label = item.key
        ? item.url
          ? `[${item.key}](${item.url}) ${item.title}`
          : `${item.key} ${item.title}`
        : item.title;
      const meta = [
        item.demoed ? t.demoed : t.notDemoed,
        ...(item.presenter ? [t.presenter(item.presenter)] : []),
      ];
      lines.push(`- **${label}** _(${meta.join(' · ')})_`);
      const activeReactions = item.reactions.filter((entry) => entry.count > 0);
      if (activeReactions.length > 0) {
        lines.push(
          `  - ${activeReactions.map((entry) => `${t.reactions[entry.reaction]}: ${entry.count}`).join(' · ')}`,
        );
      }
      for (const note of item.feedback) {
        const suffix: string[] = [];
        if (note.promotedToAction) suffix.push(t.promotedToAction);
        if (note.sent) {
          suffix.push(
            `[${note.sent.key}](${note.sent.url})`,
          );
        }
        const tail = suffix.length > 0 ? ` _(${suffix.join('; ')})_` : '';
        lines.push(`  - **${note.authorName}:** ${note.text}${tail}`);
      }
    }
  }

  lines.push('', `## ${t.actionItemsHeading}`, '');
  if (data.actions.length === 0) {
    lines.push(t.noneMarkdown);
  } else {
    for (const action of data.actions) {
      const box = action.done ? '[x]' : '[ ]';
      const owner = action.owner ? ` — ${action.owner}` : '';
      const link = action.sent ? ` ([${action.sent.key}](${action.sent.url}))` : '';
      lines.push(`- ${box} ${action.title}${owner}${link}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Sprint review meetings: live demo agenda imported from a sprint/cycle/milestone/iteration,
 * presenters, shared timer, host mode, guest links for stakeholders, per-story reactions and
 * feedback, promotion to team action items or tracker issues, sprint goal outcome, and exports.
 */
export const sprintReviewRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> = async (
  app,
  { pubsub, presence },
) => {
  admitGuests(app, 'sprint-review');

  const channelFor = (organizationId: string, reviewId: string) =>
    meetingChannel('sprint-review', organizationId, reviewId);

  async function findReview(organizationId: string, id: string, userId: string) {
    if (!isUuid(id)) return undefined;
    const [row] = await db
      .select({ review: sprintReviews, role: members.role })
      .from(sprintReviews)
      .innerJoin(
        members,
        and(eq(members.organizationId, sprintReviews.organizationId), eq(members.userId, userId)),
      )
      .where(and(eq(sprintReviews.id, id), eq(sprintReviews.organizationId, organizationId)));
    if (!row) return undefined;
    const orgCrypto = await getOrgCrypto(organizationId);
    return { ...row, review: sprintReviewsCodec.decrypt(orgCrypto, row.review) };
  }

  async function findReviewFor(viewer: Viewer, id: string) {
    if (!isUuid(id)) return undefined;
    if (viewer.guestOf !== null) {
      if (!(await guestReaches('sprint-review', viewer, id))) return undefined;
      const [review] = await db
        .select()
        .from(sprintReviews)
        .where(and(eq(sprintReviews.id, id), eq(sprintReviews.organizationId, viewer.organizationId)));
      if (!review) return undefined;
      const orgCrypto = await getOrgCrypto(viewer.organizationId);
      return { review: sprintReviewsCodec.decrypt(orgCrypto, review), role: null };
    }
    return findReview(viewer.organizationId, id, viewer.id);
  }

  async function requireReview(organizationId: string, id: string, userId: string) {
    return (await findReview(organizationId, id, userId)) ?? fail(404, 'Sprint review not found.');
  }

  async function requireReviewFor(viewer: Viewer, id: string) {
    return (await findReviewFor(viewer, id)) ?? fail(404, 'Sprint review not found.');
  }

  async function requireActive(organizationId: string, id: string, userId: string) {
    const found = await requireReview(organizationId, id, userId);
    if (found.review.archivedAt) fail(409, 'This Sprint review is archived. Restore it to make changes.');
    return found;
  }

  async function requireActiveFor(viewer: Viewer, id: string) {
    const found = await requireReviewFor(viewer, id);
    if (found.review.archivedAt) fail(409, 'This Sprint review is archived. Restore it to make changes.');
    return found;
  }

  function requireHost(review: SprintReview, userId: string) {
    if (!canFacilitate(review, userId)) fail(403, 'Only the host can do that.');
  }

  async function requireItem(review: SprintReview, itemId: string): Promise<AgendaItemRow> {
    if (!isUuid(itemId)) fail(404, 'Demo item not found.');
    const [item] = await db
      .select()
      .from(sprintReviewItems)
      .where(and(eq(sprintReviewItems.id, itemId), eq(sprintReviewItems.sprintReviewId, review.id)));
    if (!item) fail(404, 'Demo item not found.');
    const orgCrypto = await getOrgCrypto(review.organizationId);
    return sprintReviewItemsCodec.decrypt(orgCrypto, item);
  }

  const changed = (review: Pick<SprintReview, 'id' | 'organizationId'>) =>
    pubsub.publish(channelFor(review.organizationId, review.id), 'changed');

  /** Trackers a team can read sprints from (those it has a default project/team in, and the org connected). */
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

  async function teamOf(organizationId: string, value: string | undefined) {
    if (!value || value === 'organisation') return null;
    if (!isUuid(value)) fail(400, 'That team does not exist.');
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, value), eq(teams.organizationId, organizationId)));
    return team ? team.id : fail(400, 'That team does not exist.');
  }

  const providerOf = (value: string | undefined) =>
    TRACKERS.find((provider) => provider === value) ?? fail(400, 'Choose a tracker.');

  async function stateOf(review: SprintReview, viewer: Viewer, role: string | null): Promise<SprintReviewState> {
    const isGuest = viewer.guestOf !== null;
    const orgCrypto = await getOrgCrypto(review.organizationId);
    const rawItemRows = await db
      .select({
        item: sprintReviewItems,
        presenterName: users.name,
      })
      .from(sprintReviewItems)
      .leftJoin(users, eq(users.id, sprintReviewItems.presenterId))
      .where(eq(sprintReviewItems.sprintReviewId, review.id))
      .orderBy(asc(sprintReviewItems.position), asc(sprintReviewItems.createdAt), asc(sprintReviewItems.id));
    const itemRows = rawItemRows.map(({ item, presenterName }) => ({
      item: sprintReviewItemsCodec.decrypt(orgCrypto, item),
      presenterName,
    }));

    const feedbackRows = sprintReviewFeedbackCodec.decryptAll(
      orgCrypto,
      await db
        .select()
        .from(sprintReviewFeedback)
        .where(eq(sprintReviewFeedback.sprintReviewId, review.id))
        .orderBy(asc(sprintReviewFeedback.createdAt), asc(sprintReviewFeedback.id)),
    );

    const reactionRows = await db
      .select()
      .from(sprintReviewReactions)
      .where(eq(sprintReviewReactions.sprintReviewId, review.id));

    const participants = await presence.list(channelFor(review.organizationId, review.id));
    const canManage = !isGuest && role !== null && canDelete(review, viewer.id, role);
    const guestIdsInput = [
      ...participants.map((p) => p.userId),
      ...feedbackRows.flatMap((row) => (row.guestAuthorId ? [row.guestAuthorId] : [])),
    ];

    const host = !isGuest && canFacilitate(review, viewer.id);
    const admin = !isGuest && role !== null && isAdmin(role);

    const feedback: SprintReviewFeedbackItem[] = feedbackRows.map((row) => {
      const own = isGuest ? row.guestAuthorId === viewer.id : row.authorId === viewer.id;
      return {
        id: row.id,
        itemId: row.itemId,
        authorId: row.authorId ?? row.guestAuthorId,
        authorName: row.authorName,
        isGuest: row.guestAuthorId !== null,
        canDelete: !review.archivedAt && (own || host || admin),
        text: row.text,
        actionId: row.actionId,
        sent:
          row.sentProvider && row.sentIssueKey && row.sentIssueUrl
            ? { provider: row.sentProvider, key: row.sentIssueKey, url: row.sentIssueUrl }
            : null,
        sendError: row.sendError,
        createdAt: row.createdAt.toISOString(),
      };
    });

    const items: SprintReviewAgendaItem[] = itemRows.map(({ item, presenterName }) => {
      const itemReactions = reactionRows.filter((row) => row.itemId === item.id);
      return {
        id: item.id,
        position: item.position,
        title: item.title,
        description: item.description,
        source: item.source,
        externalKey: item.externalKey,
        externalUrl: item.externalUrl,
        issueType: item.issueType,
        status: item.status,
        labels: item.labels,
        assignee: item.assignee,
        presenter:
          item.presenterId && presenterName !== null ? { userId: item.presenterId, name: presenterName } : null,
        demoed: item.demoedAt !== null,
        reactions: SPRINT_REVIEW_REACTIONS.map((reaction) => {
          const matching = itemReactions.filter((row) => row.reaction === reaction);
          const reacted = matching.some((row) =>
            isGuest ? row.guestId === viewer.id : row.userId === viewer.id,
          );
          return { reaction, count: matching.length, reacted };
        }),
        feedbackCount: feedback.filter((entry) => entry.itemId === item.id).length,
      };
    });

    const [guests, actions, sendTo, presenters] = await Promise.all([
      guestStateOf('sprint-review', review, viewer, canManage, guestIdsInput),
      meetingActions('sprint-review', review, isGuest, isGuest ? undefined : viewer.id),
      isGuest ? Promise.resolve([]) : actionTargets(review.organizationId, review.teamId),
      isGuest ? Promise.resolve([]) : actionOwnersOf(review.organizationId, review.teamId),
    ]);

    return {
      id: review.id,
      name: review.name,
      archived: review.archivedAt !== null,
      canDelete: canManage,
      facilitated: review.facilitated,
      facilitatorId: review.facilitatorId,
      canFacilitate: host,
      canTakeOver: !isGuest && review.facilitated && admin && review.facilitatorId !== viewer.id,
      sprint:
        review.provider && review.sprintId && review.sprintName
          ? {
              provider: review.provider,
              sprintId: review.sprintId,
              boardId: review.boardId,
              name: review.sprintName,
            }
          : null,
      sprintGoal: review.sprintGoal,
      goalOutcome: review.goalOutcome,
      goalNotes: review.goalNotes,
      participants,
      presenters,
      items,
      currentItemId: review.currentItemId,
      feedback,
      ...guests,
      ...actions,
      sendTo,
    };
  }

  async function buildSummary(review: SprintReview, templates: SummaryTemplates): Promise<SprintReviewSummaryData> {
    const orgCrypto = await getOrgCrypto(review.organizationId);
    const rawItemRows = await db
      .select({ item: sprintReviewItems, presenterName: users.name })
      .from(sprintReviewItems)
      .leftJoin(users, eq(users.id, sprintReviewItems.presenterId))
      .where(eq(sprintReviewItems.sprintReviewId, review.id))
      .orderBy(asc(sprintReviewItems.position), asc(sprintReviewItems.createdAt), asc(sprintReviewItems.id));
    const itemRows = rawItemRows.map(({ item, presenterName }) => ({
      item: sprintReviewItemsCodec.decrypt(orgCrypto, item),
      presenterName,
    }));

    const feedbackRows = sprintReviewFeedbackCodec.decryptAll(
      orgCrypto,
      await db
        .select()
        .from(sprintReviewFeedback)
        .where(eq(sprintReviewFeedback.sprintReviewId, review.id))
        .orderBy(asc(sprintReviewFeedback.createdAt), asc(sprintReviewFeedback.id)),
    );

    const reactionRows = await db
      .select()
      .from(sprintReviewReactions)
      .where(eq(sprintReviewReactions.sprintReviewId, review.id));

    const rawActionRows = await db
      .select({ action: sprintReviewActions, ownerName: users.name })
      .from(sprintReviewActions)
      .leftJoin(users, eq(users.id, sprintReviewActions.ownerId))
      .where(eq(sprintReviewActions.sprintReviewId, review.id))
      .orderBy(asc(sprintReviewActions.createdAt), asc(sprintReviewActions.id));
    const actionRows = rawActionRows.map(({ action, ownerName }) => ({
      action: sprintReviewActionsCodec.decrypt(orgCrypto, action),
      ownerName,
    }));

    const items: SprintReviewSummaryItem[] = itemRows.map(({ item, presenterName }) => {
      const itemReactions = reactionRows.filter((row) => row.itemId === item.id);
      return {
        title: item.title,
        source: item.source,
        key: item.externalKey,
        url: item.externalUrl,
        presenter: presenterName ?? null,
        demoed: item.demoedAt !== null,
        reactions: SPRINT_REVIEW_REACTIONS.map((reaction) => ({
          reaction,
          count: itemReactions.filter((row) => row.reaction === reaction).length,
        })).filter((entry) => entry.count > 0),
        feedback: feedbackRows
          .filter((row) => row.itemId === item.id)
          .map((row) => ({
            authorName: row.authorName,
            isGuest: row.guestAuthorId !== null,
            text: row.text,
            promotedToAction: row.actionId !== null,
            sent:
              row.sentProvider && row.sentIssueKey && row.sentIssueUrl
                ? { provider: row.sentProvider, key: row.sentIssueKey, url: row.sentIssueUrl }
                : null,
          })),
      };
    });

    const actions: SprintReviewSummaryAction[] = actionRows.map(({ action, ownerName }) => ({
      title: action.title,
      owner: ownerName ?? null,
      done: action.doneAt !== null,
      sent:
        action.sentProvider && action.sentIssueKey && action.sentIssueUrl
          ? { provider: action.sentProvider, key: action.sentIssueKey, url: action.sentIssueUrl }
          : null,
    }));

    const base = {
      name: review.name,
      sprintName: review.sprintName,
      sprintGoal: review.sprintGoal,
      goalOutcome: review.goalOutcome,
      goalNotes: review.goalNotes,
      items,
      actions,
    };
    return {
      ...base,
      text: sprintReviewSummaryText(base, templates),
      markdown: sprintReviewSummaryMarkdown(base, templates),
    };
  }

  // ── Tracker sprint discovery & completed sprint issues ────────────────────

  app.get<{ Querystring: { team?: string } }>('/api/sprint-reviews/trackers', async (request) => {
    const { organizationId } = request.org!;
    const teamId = await teamOf(organizationId, request.query.team);
    const found = await trackersOf(organizationId, teamId);
    return found.map(({ provider, projectName }) => ({ provider, name: trackerNames[provider], projectName }));
  });

  app.get<{ Querystring: { team?: string; provider?: string; board?: string } }>(
    '/api/sprint-reviews/sprints',
    async (request): Promise<SprintListing> => {
      const { organizationId } = request.org!;
      const teamId = await teamOf(organizationId, request.query.team);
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

  app.get<{ Querystring: { provider?: string; sprintId?: string } }>(
    '/api/sprint-reviews/sprint-issues',
    async (request): Promise<SprintIssue[]> => {
      const { organizationId } = request.org!;
      const provider = providerOf(request.query.provider);
      const sprintId = request.query.sprintId?.trim();
      if (!sprintId) fail(400, 'Choose a sprint first.');
      const tracker = await connectedTracker(organizationId, provider);
      if (!tracker) fail(404, `${trackerNames[provider]} is not connected.`);
      return usingTracker(provider, () => tracker.listSprintIssues(sprintId));
    },
  );

  // ── List & create Sprint reviews ──────────────────────────────────────────

  app.get<{ Querystring: { archived?: string; team?: string } }>('/api/sprint-reviews', async (request) => {
    const { organizationId, user } = request.org!;
    const archived = request.query.archived === 'true';
    const team = teamFilter(sprintReviews.teamId, organizationId, user.id, request.query.team);
    const [rawRows, orgCrypto] = await Promise.all([
      db
        .select({
          id: sprintReviews.id,
          name: sprintReviews.name,
          teamId: sprintReviews.teamId,
          sprintName: sprintReviews.sprintName,
          goalOutcome: sprintReviews.goalOutcome,
          createdAt: sprintReviews.createdAt,
          archivedAt: sprintReviews.archivedAt,
        })
        .from(sprintReviews)
        .where(
          and(
            eq(sprintReviews.organizationId, organizationId),
            archived ? isNotNull(sprintReviews.archivedAt) : isNull(sprintReviews.archivedAt),
            team,
          ),
        )
        .orderBy(desc(sprintReviews.createdAt), desc(sprintReviews.id)),
      getOrgCrypto(organizationId),
    ]);
    const rows = sprintReviewsCodec.decryptAll(orgCrypto, rawRows);
    return rows.map(
      (row): SprintReviewSummary => ({
        id: row.id,
        name: row.name,
        teamId: row.teamId,
        sprintName: row.sprintName,
        goalOutcome: row.goalOutcome,
        createdAt: row.createdAt.toISOString(),
        archivedAt: row.archivedAt?.toISOString() ?? null,
      }),
    );
  });

  app.post('/api/sprint-reviews', async (request) => {
    const { user, organizationId } = request.org!;
    const body = createSprintReviewSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter a name for the Sprint review.');
    const teamId = await chosenTeam(organizationId, request.body);
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const { name, sprintGoal = '', sprint } = body.data;
    const orgCrypto = await getOrgCrypto(organizationId);
    const [review] = await db
      .insert(sprintReviews)
      .values(
        sprintReviewsCodec.encrypt(orgCrypto, {
          organizationId,
          name,
          createdBy: user.id,
          facilitatorId: user.id,
          teamId,
          sprintGoal,
          provider: sprint?.provider ?? null,
          sprintId: sprint?.sprintId ?? null,
          boardId: sprint?.boardId ?? null,
          sprintName: sprint?.sprintName ?? null,
        }),
      )
      .returning({ id: sprintReviews.id });
    await emit(organizationId, 'meeting.created', () => meetingPayload(organizationId, 'sprint_review', review!.id));
    return { id: review!.id };
  });

  // ── One Sprint review ─────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>(
    '/api/sprint-reviews/:id',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request) => {
      const viewer = viewerOf(request);
      const { review, role } = await requireReviewFor(viewer, request.params.id);
      return stateOf(review, viewer, role);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/sprint-reviews/:id', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { review } = await requireReview(organizationId, request.params.id, user.id);
    if (!canDelete(review, user.id, role)) {
      fail(403, 'Only whoever started this Sprint review, an owner or an admin can delete it.');
    }
    await db.delete(sprintReviews).where(eq(sprintReviews.id, review.id));
    changed(review);
    pubsub.publish(teamActionsChannel(organizationId, review.teamId), 'changed');
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'meeting.deleted',
      targetType: 'meeting',
      targetId: review.id,
      metadata: { meetingType: 'sprint-review', name: review.name, teamId: review.teamId },
    });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/rename', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = renameSessionSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter a name for the Sprint review.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    const orgCrypto = await getOrgCrypto(organizationId);
    await db
      .update(sprintReviews)
      .set(sprintReviewsCodec.encrypt(orgCrypto, { name: body.data.name }))
      .where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/team', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const parsed = meetingTeamSchema.safeParse(request.body);
    if (!parsed.success) fail(400, 'Choose a team.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    if (!canDelete(review, user.id, role)) {
      fail(403, 'Only whoever started this Sprint review, an owner or an admin can move it.');
    }
    const teamId = await chosenTeam(organizationId, request.body);
    const previous = review.teamId;
    await db.update(sprintReviews).set({ teamId }).where(eq(sprintReviews.id, review.id));
    changed(review);
    pubsub.publish(teamActionsChannel(organizationId, previous), 'changed');
    pubsub.publish(teamActionsChannel(organizationId, teamId), 'changed');
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/sprint', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = setSprintReviewSprintSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a sprint to link.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    const { sprint } = body.data;
    const orgCrypto = await getOrgCrypto(organizationId);
    await db
      .update(sprintReviews)
      .set(
        sprintReviewsCodec.encrypt(orgCrypto, {
          provider: sprint?.provider ?? null,
          sprintId: sprint?.sprintId ?? null,
          boardId: sprint?.boardId ?? null,
          sprintName: sprint?.sprintName ?? null,
        }),
      )
      .where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/archive', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { review } = await requireReview(organizationId, request.params.id, user.id);
    if (!canDelete(review, user.id, role)) {
      fail(403, 'Only whoever started this Sprint review, an owner or an admin can archive it.');
    }
    if (!review.archivedAt) {
      await db.update(sprintReviews).set({ archivedAt: new Date() }).where(eq(sprintReviews.id, review.id));
      await removeMeetingGuests('sprint-review', review.id);
      changed(review);
      await emit(organizationId, 'meeting.archived', () => meetingPayload(organizationId, 'sprint_review', review.id));
    }
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/restore', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { review } = await requireReview(organizationId, request.params.id, user.id);
    if (!canDelete(review, user.id, role)) {
      fail(403, 'Only whoever started this Sprint review, an owner or an admin can restore it.');
    }
    await db.update(sprintReviews).set({ archivedAt: null }).where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  // ── Host mode ─────────────────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/facilitated', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const body = facilitatedSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Say whether host mode should be on or off.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    if (review.facilitated && review.facilitatorId !== user.id && !isAdmin(role)) {
      fail(403, 'Only the host can turn host mode off.');
    }
    await db
      .update(sprintReviews)
      .set({
        facilitated: body.data.facilitated,
        ...(body.data.facilitated && !review.facilitated ? { facilitatorId: user.id } : {}),
      })
      .where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/facilitator', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const body = facilitatorSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose who should host.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    if (review.facilitatorId !== user.id && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can hand over hosting.');
    }
    const [target] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, organizationId), eq(members.userId, body.data.userId)));
    if (!target) fail(400, 'That person is not in this organisation.');
    await db.update(sprintReviews).set({ facilitatorId: body.data.userId }).where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  // ── Guest link ────────────────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/guest-link', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const body = guestLinkSchema.safeParse(request.body ?? {});
    if (!body.success) fail(400, 'Choose how long the guest link should work for.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    if (!canDelete(review, user.id, role)) {
      fail(403, 'Only whoever started this Sprint review, an owner or an admin can manage its guest link.');
    }
    await turnOnGuestLink('sprint-review', review, body.data.expiresInDays);
    changed(review);
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>('/api/sprint-reviews/:id/guest-link', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { review } = await requireReview(organizationId, request.params.id, user.id);
    if (!canDelete(review, user.id, role)) {
      fail(403, 'Only whoever started this Sprint review, an owner or an admin can manage its guest link.');
    }
    await turnOffGuestLink('sprint-review', review.id);
    changed(review);
    return reply.code(204).send();
  });

  // ── Demo agenda items ─────────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/items', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = addSprintReviewItemSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter a title for the demo item.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    if (body.data.presenterId) {
      await requireOwner(organizationId, review.teamId, body.data.presenterId);
    }
    const existing = await db
      .select({ id: sprintReviewItems.id, position: sprintReviewItems.position })
      .from(sprintReviewItems)
      .where(eq(sprintReviewItems.sprintReviewId, review.id))
      .orderBy(desc(sprintReviewItems.position));
    if (existing.length >= MAX_ITEMS) fail(409, `A Sprint review can hold at most ${MAX_ITEMS} demo items.`);
    const nextPosition = existing.length === 0 ? 0 : existing[0]!.position + 1;
    const orgCrypto = await getOrgCrypto(organizationId);
    const [item] = await db
      .insert(sprintReviewItems)
      .values(
        sprintReviewItemsCodec.encrypt(orgCrypto, {
          organizationId,
          sprintReviewId: review.id,
          position: nextPosition,
          title: body.data.title,
          description: body.data.description || null,
          presenterId: body.data.presenterId ?? null,
        }),
      )
      .returning({ id: sprintReviewItems.id });
    if (!review.currentItemId) {
      await db.update(sprintReviews).set({ currentItemId: item!.id }).where(eq(sprintReviews.id, review.id));
    }
    changed(review);
    return reply.code(201).send({ id: item!.id });
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/items/import', async (request) => {
    const { user, organizationId } = request.org!;
    const body = importSprintReviewItemsSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose at least one issue to import.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    const { provider, ids } = body.data;
    const tracker = await connectedTracker(organizationId, provider);
    if (!tracker) fail(404, `${trackerNames[provider]} is not connected.`);
    const fetched = await usingTracker(provider, () => tracker.getIssues(ids));

    const existing = await db
      .select({ id: sprintReviewItems.id, position: sprintReviewItems.position, externalId: sprintReviewItems.externalId, source: sprintReviewItems.source })
      .from(sprintReviewItems)
      .where(eq(sprintReviewItems.sprintReviewId, review.id))
      .orderBy(desc(sprintReviewItems.position));
    const already = new Set(existing.filter((e) => e.source === provider && e.externalId).map((e) => e.externalId!));
    const toInsert = fetched.filter((issue) => !already.has(issue.id));
    if (existing.length + toInsert.length > MAX_ITEMS) {
      fail(409, `A Sprint review can hold at most ${MAX_ITEMS} demo items.`);
    }

    let pos = existing.length === 0 ? 0 : existing[0]!.position + 1;
    let firstInsertedId: string | null = null;
    let imported = 0;
    const orgCrypto = await getOrgCrypto(organizationId);
    for (const issue of toInsert) {
      const [inserted] = await db
        .insert(sprintReviewItems)
        .values(
          sprintReviewItemsCodec.encrypt(orgCrypto, {
            organizationId,
            sprintReviewId: review.id,
            position: pos++,
            title: issue.title,
            description: issue.description,
            source: provider,
            externalId: issue.id,
            externalKey: issue.key,
            externalUrl: safeUrl(issue.url),
            issueType: issue.issueType,
            status: issue.status,
            labels: issue.labels,
            assignee: issue.assignee,
          }),
        )
        .onConflictDoNothing()
        .returning({ id: sprintReviewItems.id });
      if (inserted) {
        imported++;
        firstInsertedId ??= inserted.id;
      }
    }
    if (!review.currentItemId && firstInsertedId) {
      await db.update(sprintReviews).set({ currentItemId: firstInsertedId }).where(eq(sprintReviews.id, review.id));
    }
    changed(review);
    return { imported, skipped: ids.length - imported };
  });

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/move',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = moveSprintReviewItemSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Choose where to move the demo item.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      requireHost(review, user.id);
      const target = await requireItem(review, request.params.itemId);

      const ordered = await db
        .select({ id: sprintReviewItems.id })
        .from(sprintReviewItems)
        .where(eq(sprintReviewItems.sprintReviewId, review.id))
        .orderBy(asc(sprintReviewItems.position), asc(sprintReviewItems.createdAt), asc(sprintReviewItems.id));
      const ids = ordered.map((row) => row.id);
      const from = ids.indexOf(target.id);
      if (from === -1) fail(404, 'Demo item not found.');

      const move = body.data;
      let to: number;
      if ('direction' in move) {
        to = move.direction === 'up' ? Math.max(0, from - 1) : Math.min(ids.length - 1, from + 1);
      } else if (move.beforeId === null) {
        to = ids.length - 1;
      } else {
        const before = ids.indexOf(move.beforeId);
        if (before === -1) fail(404, 'Demo item not found.');
        to = from < before ? before - 1 : before;
      }

      if (from !== to) {
        ids.splice(from, 1);
        ids.splice(to, 0, target.id);
        await db.transaction(async (tx) => {
          for (const [index, id] of ids.entries()) {
            await tx.update(sprintReviewItems).set({ position: index }).where(eq(sprintReviewItems.id, id));
          }
        });
        changed(review);
      }
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/presenter',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = sprintReviewPresenterSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Choose a presenter.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      requireHost(review, user.id);
      const item = await requireItem(review, request.params.itemId);
      if (body.data.presenterId) {
        await requireOwner(organizationId, review.teamId, body.data.presenterId);
      }
      await db
        .update(sprintReviewItems)
        .set({ presenterId: body.data.presenterId })
        .where(eq(sprintReviewItems.id, item.id));
      changed(review);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/title',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = renameStorySchema.safeParse(request.body);
      if (!body.success) fail(400, 'Enter a title for the demo item.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      requireHost(review, user.id);
      const item = await requireItem(review, request.params.itemId);
      const orgCrypto = await getOrgCrypto(organizationId);
      await db
        .update(sprintReviewItems)
        .set(sprintReviewItemsCodec.encrypt(orgCrypto, { title: body.data.title }))
        .where(eq(sprintReviewItems.id, item.id));
      changed(review);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/description',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = describeStorySchema.safeParse(request.body);
      if (!body.success) fail(400, 'Description is too long.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      requireHost(review, user.id);
      const item = await requireItem(review, request.params.itemId);
      const orgCrypto = await getOrgCrypto(organizationId);
      await db
        .update(sprintReviewItems)
        .set(sprintReviewItemsCodec.encrypt(orgCrypto, { description: body.data.description || null }))
        .where(eq(sprintReviewItems.id, item.id));
      changed(review);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/demoed',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = sprintReviewDemoedSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Say whether the item has been demoed.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      requireHost(review, user.id);
      const item = await requireItem(review, request.params.itemId);
      await db
        .update(sprintReviewItems)
        .set({ demoedAt: body.data.demoed ? new Date() : null })
        .where(eq(sprintReviewItems.id, item.id));
      changed(review);
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      requireHost(review, user.id);
      const item = await requireItem(review, request.params.itemId);
      await db.delete(sprintReviewItems).where(eq(sprintReviewItems.id, item.id));
      if (review.currentItemId === item.id) {
        const [next] = await db
          .select({ id: sprintReviewItems.id })
          .from(sprintReviewItems)
          .where(eq(sprintReviewItems.sprintReviewId, review.id))
          .orderBy(asc(sprintReviewItems.position), asc(sprintReviewItems.createdAt), asc(sprintReviewItems.id))
          .limit(1);
        await db
          .update(sprintReviews)
          .set({ currentItemId: next?.id ?? null })
          .where(eq(sprintReviews.id, review.id));
      }
      changed(review);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/current-item', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = selectSprintReviewItemSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a demo item.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    const item = await requireItem(review, body.data.itemId);
    await db.update(sprintReviews).set({ currentItemId: item.id }).where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/next-item', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    const items = await db
      .select({ id: sprintReviewItems.id, demoedAt: sprintReviewItems.demoedAt })
      .from(sprintReviewItems)
      .where(eq(sprintReviewItems.sprintReviewId, review.id))
      .orderBy(asc(sprintReviewItems.position), asc(sprintReviewItems.createdAt), asc(sprintReviewItems.id));
    if (items.length === 0) return reply.code(204).send();

    const currentIndex = review.currentItemId ? items.findIndex((entry) => entry.id === review.currentItemId) : -1;
    // Mark current item as demoed when advancing to the next one.
    if (currentIndex !== -1 && items[currentIndex]!.demoedAt === null) {
      await db
        .update(sprintReviewItems)
        .set({ demoedAt: new Date() })
        .where(eq(sprintReviewItems.id, items[currentIndex]!.id));
    }
    const after = items.slice(currentIndex + 1).find((entry) => entry.demoedAt === null);
    const fallback = items.find((entry) => entry.id !== review.currentItemId && entry.demoedAt === null);
    const next = after ?? fallback ?? items[Math.min(currentIndex + 1, items.length - 1)]!;
    await db.update(sprintReviews).set({ currentItemId: next.id }).where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  // ── Stakeholder feedback & reactions (members and guests) ─────────────────

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/feedback',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request, reply) => {
      const viewer = viewerOf(request);
      const body = sprintReviewFeedbackSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Write your feedback before posting.');
      const { review } = await requireActiveFor(viewer, request.params.id);
      const item = await requireItem(review, request.params.itemId);
      const count = await db.$count(sprintReviewFeedback, eq(sprintReviewFeedback.sprintReviewId, review.id));
      if (count >= MAX_FEEDBACK) fail(409, `A Sprint review can hold at most ${MAX_FEEDBACK} feedback notes.`);

      const isGuest = viewer.guestOf !== null;
      const orgCrypto = await getOrgCrypto(review.organizationId);
      const [created] = await db
        .insert(sprintReviewFeedback)
        .values(
          sprintReviewFeedbackCodec.encrypt(orgCrypto, {
            organizationId: review.organizationId,
            sprintReviewId: review.id,
            itemId: item.id,
            authorId: isGuest ? null : viewer.id,
            guestAuthorId: isGuest ? viewer.id : null,
            authorName: viewer.name,
            text: body.data.text,
          }),
        )
        .returning({ id: sprintReviewFeedback.id });
      changed(review);
      return reply.code(201).send({ id: created!.id });
    },
  );

  app.delete<{ Params: { id: string; feedbackId: string } }>(
    '/api/sprint-reviews/:id/feedback/:feedbackId',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request, reply) => {
      const viewer = viewerOf(request);
      const { review, role } = await requireActiveFor(viewer, request.params.id);
      if (!isUuid(request.params.feedbackId)) fail(404, 'Feedback not found.');
      const [entry] = await db
        .select()
        .from(sprintReviewFeedback)
        .where(
          and(
            eq(sprintReviewFeedback.id, request.params.feedbackId),
            eq(sprintReviewFeedback.sprintReviewId, review.id),
          ),
        );
      if (!entry) fail(404, 'Feedback not found.');
      const isGuest = viewer.guestOf !== null;
      const own = isGuest ? entry.guestAuthorId === viewer.id : entry.authorId === viewer.id;
      const privileged = !isGuest && (canFacilitate(review, viewer.id) || (role !== null && isAdmin(role)));
      if (!own && !privileged) fail(403, 'You can only delete your own feedback.');
      await db.delete(sprintReviewFeedback).where(eq(sprintReviewFeedback.id, entry.id));
      changed(review);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; itemId: string } }>(
    '/api/sprint-reviews/:id/items/:itemId/reactions',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request, reply) => {
      const viewer = viewerOf(request);
      const body = sprintReviewReactionSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Choose a valid reaction.');
      const { review } = await requireActiveFor(viewer, request.params.id);
      const item = await requireItem(review, request.params.itemId);
      const isGuest = viewer.guestOf !== null;
      const where = and(
        eq(sprintReviewReactions.itemId, item.id),
        eq(sprintReviewReactions.reaction, body.data.reaction),
        isGuest ? eq(sprintReviewReactions.guestId, viewer.id) : eq(sprintReviewReactions.userId, viewer.id),
      );
      const [existing] = await db.select({ id: sprintReviewReactions.id }).from(sprintReviewReactions).where(where);
      if (existing) {
        await db.delete(sprintReviewReactions).where(eq(sprintReviewReactions.id, existing.id));
      } else {
        await db
          .insert(sprintReviewReactions)
          .values({
            organizationId: review.organizationId,
            sprintReviewId: review.id,
            itemId: item.id,
            userId: isGuest ? null : viewer.id,
            guestId: isGuest ? viewer.id : null,
            reaction: body.data.reaction,
          })
          .onConflictDoNothing();
      }
      changed(review);
      return reply.code(204).send();
    },
  );

  // ── Promote stakeholder feedback to team action item or tracker issue ──────

  app.post<{ Params: { id: string; feedbackId: string } }>(
    '/api/sprint-reviews/:id/feedback/:feedbackId/promote-action',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = promoteFeedbackToActionSchema.safeParse(request.body ?? {});
      if (!body.success) fail(400, 'Enter an action item title.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      if (!isUuid(request.params.feedbackId)) fail(404, 'Feedback not found.');
      const [entry] = await db
        .select()
        .from(sprintReviewFeedback)
        .where(
          and(
            eq(sprintReviewFeedback.id, request.params.feedbackId),
            eq(sprintReviewFeedback.sprintReviewId, review.id),
          ),
        );
      if (!entry) fail(404, 'Feedback not found.');
      if (entry.actionId) fail(409, 'This feedback has already been added to action items.');

      const count = await db.$count(sprintReviewActions, eq(sprintReviewActions.sprintReviewId, review.id));
      if (count >= MAX_ACTIONS) fail(409, `A Sprint review can hold at most ${MAX_ACTIONS} action items.`);

      const ownerId = body.data.ownerId ?? null;
      if (ownerId) await requireOwner(organizationId, review.teamId, ownerId);

      const orgCrypto = await getOrgCrypto(organizationId);
      const decryptedEntry = sprintReviewFeedbackCodec.decrypt(orgCrypto, entry);
      const title = (body.data.title ?? decryptedEntry.text).slice(0, 300);
      const [action] = await db
        .insert(sprintReviewActions)
        .values(
          sprintReviewActionsCodec.encrypt(orgCrypto, {
            organizationId,
            sprintReviewId: review.id,
            title,
            ownerId,
          }),
        )
        .returning({ id: sprintReviewActions.id });
      await db
        .update(sprintReviewFeedback)
        .set({ actionId: action!.id })
        .where(eq(sprintReviewFeedback.id, entry.id));

      changed(review);
      pubsub.publish(teamActionsChannel(organizationId, review.teamId), 'changed');
      await emit(organizationId, 'action_item.created', () =>
        actionItemPayload(organizationId, 'sprint_review', action!.id),
      );
      return reply.code(201).send({ id: action!.id });
    },
  );

  app.post<{ Params: { id: string; feedbackId: string } }>(
    '/api/sprint-reviews/:id/feedback/:feedbackId/create-issue',
    async (request) => {
      const { user, organizationId } = request.org!;
      const body = promoteFeedbackToTrackerSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Choose where to create the issue.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      if (!isUuid(request.params.feedbackId)) fail(404, 'Feedback not found.');
      const [entry] = await db
        .select()
        .from(sprintReviewFeedback)
        .where(
          and(
            eq(sprintReviewFeedback.id, request.params.feedbackId),
            eq(sprintReviewFeedback.sprintReviewId, review.id),
          ),
        );
      if (!entry) fail(404, 'Feedback not found.');
      const orgCrypto = await getOrgCrypto(organizationId);
      const decryptedEntry = sprintReviewFeedbackCodec.decrypt(orgCrypto, entry);
      if (decryptedEntry.sentIssueKey && decryptedEntry.sentProvider && decryptedEntry.sentIssueUrl) {
        return {
          provider: decryptedEntry.sentProvider,
          key: decryptedEntry.sentIssueKey,
          url: decryptedEntry.sentIssueUrl,
        };
      }

      const { provider, projectId, issueTypeId, title } = body.data;
      if (provider === 'jira' && !issueTypeId) fail(400, 'Choose which type of issue to create in Jira.');
      const { tracker } = await writableTracker(organizationId, provider, review.teamId);

      const claimedBefore = new Date(Date.now() - CLAIM_MINUTES * 60_000);
      const [rawClaimed] = await db
        .update(sprintReviewFeedback)
        .set({ sendClaimedAt: new Date(), sendError: null })
        .where(
          and(
            eq(sprintReviewFeedback.id, entry.id),
            eq(sprintReviewFeedback.organizationId, organizationId),
            isNull(sprintReviewFeedback.sentIssueKey),
            or(isNull(sprintReviewFeedback.sendClaimedAt), lt(sprintReviewFeedback.sendClaimedAt, claimedBefore)),
          ),
        )
        .returning();
      if (!rawClaimed) fail(409, 'This feedback is already being sent to the tracker.');
      const claimed = sprintReviewFeedbackCodec.decrypt(orgCrypto, rawClaimed);

      const release = (error: string) =>
        db
          .update(sprintReviewFeedback)
          .set(sprintReviewFeedbackCodec.encrypt(orgCrypto, { sendClaimedAt: null, sendError: error }))
          .where(eq(sprintReviewFeedback.id, claimed.id));

      const [rawItem] = await db
        .select({ title: sprintReviewItems.title, externalKey: sprintReviewItems.externalKey })
        .from(sprintReviewItems)
        .where(eq(sprintReviewItems.id, claimed.itemId));
      const item = rawItem ? sprintReviewItemsCodec.decrypt(orgCrypto, rawItem) : undefined;
      const reviewUrl = new URL(`/sprint-reviews/${review.id}`, config.PUBLIC_URL).href;
      const storyRef = item ? (item.externalKey ? `${item.externalKey} ${item.title}` : item.title) : null;
      const description = [
        `Stakeholder feedback from [${review.name.replace(/[[\]]/g, '')}](${reviewUrl})`,
        storyRef ? `Story: ${storyRef}` : null,
        `Author: ${claimed.authorName}`,
        '',
        claimed.text,
      ]
        .filter((line) => line !== null)
        .join('\n');

      try {
        const issue = await tracker.createIssue({
          projectId,
          issueTypeId,
          title: (title ?? claimed.text).slice(0, 200),
          description,
          assigneeEmail: null,
        });
        await db
          .update(sprintReviewFeedback)
          .set(
            sprintReviewFeedbackCodec.encrypt(orgCrypto, {
              sentProvider: provider,
              sentIssueKey: issue.key,
              sentIssueUrl: issue.url,
              sendError: null,
            }),
          )
          .where(eq(sprintReviewFeedback.id, claimed.id));
        changed(review);
        return { provider, key: issue.key, url: issue.url };
      } catch (error) {
        if (error instanceof TrackerError) {
          await release(error.message);
          changed(review);
          fail(error.kind === 'invalid' ? 400 : 502, error.message);
        }
        await release('Could not create the issue. Try again.');
        changed(review);
        throw error;
      }
    },
  );

  // ── Sprint goal outcome & notes ───────────────────────────────────────────

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/goal', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = sprintReviewGoalSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a valid sprint goal outcome.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    requireHost(review, user.id);
    const orgCrypto = await getOrgCrypto(organizationId);
    await db
      .update(sprintReviews)
      .set(
        sprintReviewsCodec.encrypt(orgCrypto, {
          ...(body.data.sprintGoal !== undefined && { sprintGoal: body.data.sprintGoal }),
          goalOutcome: body.data.goalOutcome,
          ...(body.data.goalNotes !== undefined && { goalNotes: body.data.goalNotes }),
        }),
      )
      .where(eq(sprintReviews.id, review.id));
    changed(review);
    return reply.code(204).send();
  });

  // ── Action items ──────────────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/actions', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = addSprintReviewActionSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter what needs to happen.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    const count = await db.$count(sprintReviewActions, eq(sprintReviewActions.sprintReviewId, review.id));
    if (count >= MAX_ACTIONS) fail(409, `A Sprint review can hold at most ${MAX_ACTIONS} action items.`);
    const ownerId = body.data.ownerId ?? null;
    if (ownerId) await requireOwner(organizationId, review.teamId, ownerId);
    const orgCrypto = await getOrgCrypto(organizationId);
    const [action] = await db
      .insert(sprintReviewActions)
      .values(
        sprintReviewActionsCodec.encrypt(orgCrypto, {
          organizationId,
          sprintReviewId: review.id,
          title: body.data.title,
          ownerId,
        }),
      )
      .returning({ id: sprintReviewActions.id });
    changed(review);
    pubsub.publish(teamActionsChannel(organizationId, review.teamId), 'changed');
    await emit(organizationId, 'action_item.created', () =>
      actionItemPayload(organizationId, 'sprint_review', action!.id),
    );
    return reply.code(201).send({ id: action!.id });
  });

  app.post<{ Params: { id: string; actionId: string } }>(
    '/api/sprint-reviews/:id/actions/:actionId',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = markSprintReviewActionSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Say whether the action item is done.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      if (!isUuid(request.params.actionId)) fail(404, 'Action item not found.');
      const [updated] = await db
        .update(sprintReviewActions)
        .set(statusChange(body.data.done ? 'done' : 'open'))
        .where(
          and(
            eq(sprintReviewActions.id, request.params.actionId),
            eq(sprintReviewActions.sprintReviewId, review.id),
          ),
        )
        .returning({ id: sprintReviewActions.id });
      if (!updated) fail(404, 'Action item not found.');
      publishActionChange(pubsub, {
        kind: 'sprint-review',
        organizationId,
        teamId: review.teamId,
        meeting: { id: review.id },
      });
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: string; actionId: string } }>(
    '/api/sprint-reviews/:id/actions/:actionId',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      if (!isUuid(request.params.actionId)) fail(404, 'Action item not found.');
      const [deleted] = await db
        .delete(sprintReviewActions)
        .where(
          and(
            eq(sprintReviewActions.id, request.params.actionId),
            eq(sprintReviewActions.sprintReviewId, review.id),
          ),
        )
        .returning({ id: sprintReviewActions.id });
      if (!deleted) fail(404, 'Action item not found.');
      publishActionChange(pubsub, {
        kind: 'sprint-review',
        organizationId,
        teamId: review.teamId,
        meeting: { id: review.id },
      });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; actionId: string } }>(
    '/api/sprint-reviews/:id/actions/:actionId/send',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const body = sendRetroActionSchema.safeParse(request.body);
      if (!body.success) fail(400, 'Choose a tracker.');
      const { review } = await requireActive(organizationId, request.params.id, user.id);
      if (!isUuid(request.params.actionId)) fail(404, 'Action item not found.');
      const target = await sendTarget(organizationId, body.data.provider, review.teamId);
      await sendActionItem('sprint-review', organizationId, request.params.actionId, body.data.provider, target);
      publishActionChange(pubsub, {
        kind: 'sprint-review',
        organizationId,
        teamId: review.teamId,
        meeting: { id: review.id },
      });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/actions/send', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = sendRetroActionSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose a tracker.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    const target = await sendTarget(organizationId, body.data.provider, review.teamId);
    await sendOpenActionItems('sprint-review', review, body.data.provider, target);
    publishActionChange(pubsub, {
      kind: 'sprint-review',
      organizationId,
      teamId: review.teamId,
      meeting: { id: review.id },
    });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/sprint-reviews/:id/send-destination', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const body = chooseDestinationSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose where action items should go.');
    const { review } = await requireActive(organizationId, request.params.id, user.id);
    await chooseActionDestination(organizationId, body.data);
    changed(review);
    return reply.code(204).send();
  });

  // ── Summaries & exports ───────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>('/api/sprint-reviews/:id/summary', async (request) => {
    const { user, organizationId } = request.org!;
    const { review } = await requireReview(organizationId, request.params.id, user.id);
    return buildSummary(review, await requestTemplates(request));
  });

  app.get<{ Params: { id: string } }>('/api/sprint-reviews/:id/summary.md', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const { review } = await requireReview(organizationId, request.params.id, user.id);
    const summary = await buildSummary(review, await requestTemplates(request));
    const file = `${fileNameOf(review.name, 'sprint-review')}-sprint-review.md`;
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', attachment(file))
      .send(summary.markdown);
  });

  // ── Live WebSocket ────────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>(
    '/ws/sprint-reviews/:id',
    { websocket: true, config: { guestsAllowed: true } satisfies GuestsConfig },
    (socket, request) => {
      const viewer = viewerOf(request);
      const { id } = request.params;
      const channel = channelFor(viewer.organizationId, id);
      if (!admitConnection(socket, request, channel, viewer.id)) return;

      let queue = Promise.resolve();
      let opened = false;
      let teamChannel: string | null = null;
      let unsubscribeTeam: (() => void) | null = null;

      const send = () => {
        queue = queue
          .then(async () => {
            const found = await findReviewFor(viewer, id);
            if (!found) {
              if (opened) socket.close(SESSION_DELETED_CLOSE_CODE, 'The Sprint review is gone.');
              else socket.terminate();
              return;
            }
            const nextTeamChannel =
              viewer.guestOf === null ? teamActionsChannel(viewer.organizationId, found.review.teamId) : null;
            if (nextTeamChannel !== teamChannel) {
              unsubscribeTeam?.();
              teamChannel = nextTeamChannel;
              unsubscribeTeam = teamChannel ? pubsub.subscribe(teamChannel, send) : null;
            }
            opened = true;
            socket.send(JSON.stringify(await stateOf(found.review, viewer, found.role)));
          })
          .catch(() => socket.terminate());
      };

      keepAlive(socket);
      const unsubscribe = pubsub.subscribe(channel, send);
      const leave = presence.join(channel, { userId: viewer.id, name: viewer.name });
      const until = request.meetingGuest?.expiresAt;
      const expiry = until ? setTimeout(() => socket.terminate(), until.getTime() - Date.now()) : undefined;
      presenceChanged(pubsub, channel);
      socket.on('close', () => {
        clearTimeout(expiry);
        unsubscribe();
        unsubscribeTeam?.();
        leave();
        presenceChanged(pubsub, channel);
      });
    },
  );
};
