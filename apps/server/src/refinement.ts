import {
  addCriterionSchema,
  addRefinementStorySchema,
  asyncModeSchema,
  asyncUnderstandingSchema,
  createInTrackerSchema,
  createRefinementSchema,
  meetingTeamSchema,
  DEFAULT_CARDS,
  describeStorySchema,
  facilitatedSchema,
  facilitatorSchema,
  guestLinkSchema,
  importStoriesSchema,
  orderRefinementStories,
  refinementNotesSchema,
  refinementOutcomeNames,
  refinementOutcomeSchema,
  renameStorySchema,
  selectRefinementStorySchema,
  SESSION_DELETED_CLOSE_CODE,
  storyLabelsSchema,
  tickCriterionSchema,
  TRACKERS,
  trackerNames,
  understandingSchema,
  type MeetingGuestState,
  type RefinementAsyncState,
  type RefinementOutcome,
  type RefinementState,
  type RefinementStoryAsyncDetails,
  type RefreshResult,
  type SplitIssue,
  type StoryLabelChoices,
  type StorySync,
  type TrackerProvider,
  type Understanding,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  announceReveal,
  endTimeFrom,
  isAsyncOpen,
  onReveal,
  refinementProgress,
  revealRefinement,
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
import { checkMeetingQuota, checkStoryQuota } from './quotas.ts';
import { enforce } from './rate-limits.ts';
import { english, type SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { chosenTeam, teamFilter } from './teams.ts';
import { emit, meetingPayload, outcomePayload } from './webhooks.ts';
import { actionTargets, connectedTracker, usingTracker } from './trackers/index.ts';
import {
  claimsBefore,
  cleanLabels,
  createStoryIssue,
  creationTarget,
  failureMessage,
  labelChoices,
  pending,
  postNotes,
  readBack,
  refreshedColumns,
  seenColumns,
  sendingTracker,
  sendStory,
  type RefinementExtras,
  type Sent,
} from './trackers/story-sync.ts';
import type { TrackedIssue } from './trackers/tracker.ts';
import {
  members,
  organisations,
  planningSessions,
  planningStories,
  refinementChecks,
  refinementCriteria,
  refinementGuests,
  refinements,
  refinementSplitIssues,
  refinementStories,
  users,
} from './db/schema.ts';
import { csvField } from './summary.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import {
  planningSessionsCodec,
  planningStoriesCodec,
  refinementCriteriaCodec,
  refinementGuestsCodec,
  refinementsCodec,
  refinementSplitIssuesCodec,
  refinementStoriesCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';

type Refinement = typeof refinements.$inferSelect;
type Story = typeof refinementStories.$inferSelect;

/** The columns a story copies from its tracker issue, on import and on every refresh. */
const fromIssue = (issue: TrackedIssue) => ({
  title: issue.title,
  externalKey: issue.key,
  externalUrl: issue.url.startsWith('https://') ? issue.url : null,
  description: issue.description,
  issueType: issue.issueType,
  status: issue.status,
  labels: issue.labels,
  assignee: issue.assignee,
  refreshedAt: new Date(),
  // What the tracker has, so that edits made here can be told apart and sent back.
  ...seenColumns(issue),
  syncedDescription: issue.description,
});

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** One story as the summary of a meeting shows it. */
export type RefinementSummaryRow = {
  title: string;
  source: TrackerProvider | null;
  key: string | null;
  url: string | null;
  outcome: RefinementOutcome | null;
  notes: string;
  criteria: { text: string; done: boolean }[];
  splitTitles: string[];
};

/** A criterion as one line: "[x] Done" or "[ ] Still to do". */
const criterionLine = (criterion: { text: string; done: boolean }) =>
  `${criterion.done ? '[x]' : '[ ]'} ${criterion.text}`;

/**
 * The summary as plain text for pasting into Slack, Teams or a tracker
 * comment. Like planning poker's, it uses no markup: bullets are the •
 * character and links are written out in full. It is written in the language
 * of `templates`.
 */
export function refinementSummaryText(
  name: string,
  rows: readonly RefinementSummaryRow[],
  templates: SummaryTemplates = english,
) {
  const t = templates.refinement;
  const lines = [t.title(name), ''];
  for (const row of rows) {
    const label = row.key ? `${row.key} ${row.title}` : row.title;
    lines.push(`• ${label}: ${row.outcome ? t.outcomes[row.outcome] : t.notDecided}`);
    if (row.url) lines.push(`  ${row.url}`);
    if (row.splitTitles.length > 0) lines.push(`  ${t.splitInto(row.splitTitles.join('; '))}`);
    if (row.notes) lines.push(`  ${t.notes(row.notes.replaceAll('\n', '\n  '))}`);
    if (row.criteria.length > 0) {
      lines.push(`  ${t.criteria}`, ...row.criteria.map((c) => `    ${criterionLine(c)}`));
    }
  }
  lines.push('');
  const count = (outcome: RefinementOutcome) => rows.filter((row) => row.outcome === outcome).length;
  lines.push(
    t.decided({
      decided: rows.filter((row) => row.outcome).length,
      stories: rows.length,
      ready: count('ready'),
      needsWork: count('needs-work'),
      split: count('split'),
    }),
  );
  return lines.join('\n');
}

/** The CSV's header row in British English. */
export const REFINEMENT_CSV_HEADER = english.refinement.csvHeader;

/**
 * The summary as a CSV file, one row per story, made safe for spreadsheets by
 * the same helper planning poker's export uses. It starts with a byte order
 * mark, which is how Excel knows the file is UTF-8, and its lines end with CRLF.
 * Only the header row is in the language of `templates`: the columns, and what
 * is in them (the outcome too, so that a spreadsheet can filter on it), are the
 * same in every language.
 */
export function refinementSummaryCsv(
  rows: readonly RefinementSummaryRow[],
  templates: SummaryTemplates = english,
) {
  const lines = [
    templates.refinement.csvHeader,
    ...rows.map((row) => [
      row.title,
      row.source ? trackerNames[row.source] : '',
      row.key ?? '',
      row.url ?? '',
      row.outcome ? refinementOutcomeNames[row.outcome] : '',
      row.splitTitles.join('\n'),
      row.notes,
      row.criteria.map(criterionLine).join('\n'),
    ]),
  ];
  return `\uFEFF${lines.map((line) => line.map(csvField).join(',')).join('\r\n')}\r\n`;
}

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/** Whoever started a meeting can delete it, and so can owners and admins. */
const canDelete = (refinement: Refinement, userId: string, role: string) =>
  refinement.createdBy === userId || isAdmin(role);

/**
 * Whether `userId` may choose the story being discussed and record its
 * outcome. In a meeting that is not facilitated, anyone can. This is the one
 * place the rule lives.
 */
const canFacilitate = (refinement: Refinement, userId: string) =>
  !refinement.facilitated || refinement.facilitatorId === userId;

/**
 * Refinement meetings, the third kind of live meeting. They work like planning
 * poker: changes are made through ordinary requests, and the WebSocket only
 * pushes the latest state to everyone who has the meeting open.
 */
export const refinementRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> = async (
  app,
  { pubsub, presence },
) => {
  // Everything here needs a signed-in member of an organisation, except the
  // few routes marked `guestsAllowed`, which a guest of the meeting may use
  // too: seeing it, answering "Do we understand this?", and writing the notes
  // and acceptance criteria.
  admitGuests(app, 'refinement');

  const channelFor = (organizationId: string, refinementId: string) =>
    meetingChannel('refinement', organizationId, refinementId);

  // The end-time job reveals async refinement prep by itself, so it tells everyone who has it open.
  const stopListening = onReveal((reveal) => {
    if (reveal.kind === 'refinement') {
      pubsub.publish(channelFor(reveal.organizationId, reveal.id), 'changed');
    }
  });
  app.addHook('onClose', async () => stopListening());

  /** The meeting and the user's role, if it is in this organisation and the user is still a member of it. */
  async function findRefinement(organizationId: string, id: string, userId: string) {
    if (!isUuid(id)) return undefined;
    const [row] = await db
      .select({ refinement: refinements, role: members.role })
      .from(refinements)
      .innerJoin(
        members,
        and(eq(members.organizationId, refinements.organizationId), eq(members.userId, userId)),
      )
      .where(and(eq(refinements.id, id), eq(refinements.organizationId, organizationId)));
    if (!row) return undefined;
    const orgCrypto = await getOrgCrypto(organizationId);
    return { ...row, refinement: refinementsCodec.decrypt(orgCrypto, row.refinement) };
  }

  /**
   * The meeting, if the viewer may see it. A guest sees only the meeting they
   * joined, and only while they are still allowed in it. A guest has no role.
   */
  async function findRefinementFor(viewer: Viewer, id: string) {
    if (viewer.guestOf === null) return findRefinement(viewer.organizationId, id, viewer.id);
    if (!(await guestReaches('refinement', viewer, id))) return undefined;
    const [refinement] = await db
      .select()
      .from(refinements)
      .where(and(eq(refinements.id, id), eq(refinements.organizationId, viewer.organizationId)));
    if (!refinement) return undefined;
    const orgCrypto = await getOrgCrypto(viewer.organizationId);
    return { refinement: refinementsCodec.decrypt(orgCrypto, refinement), role: '' };
  }

  const storiesOf = async (refinementId: string) => {
    const rows = await db
      .select()
      .from(refinementStories)
      .where(eq(refinementStories.refinementId, refinementId))
      .orderBy(asc(refinementStories.createdAt), asc(refinementStories.id));
    if (rows.length === 0) return rows;
    const orgCrypto = await getOrgCrypto(rows[0]!.organizationId);
    return refinementStoriesCodec.decryptAll(orgCrypto, rows);
  };

  /**
   * What the viewer may see of a refinement meeting started with pre-meeting
   * async prep, or null for a live one. While prep is open, each person sees
   * only their own checks and progress; facilitators, owners and admins see
   * who has finished, never anyone's answers. Once revealed, every story's
   * revealed checks are included so low-understanding stories can be highlighted.
   */
  async function asyncStateOf(
    viewer: Viewer,
    refinement: Refinement,
    role: string,
    stories: readonly Story[],
    facilitates: boolean,
  ): Promise<RefinementAsyncState | null> {
    if (!refinement.asyncEndsAt) return null;
    const open = isAsyncOpen(refinement);
    const guest = viewer.guestOf !== null;
    const state: RefinementAsyncState = {
      endsAt: refinement.asyncEndsAt.toISOString(),
      revealedAt: refinement.asyncRevealedAt?.toISOString() ?? null,
      open,
      mine: null,
      people: null,
      canSwitchToLive: open && facilitates,
      myChecks: {},
      nextStoryId: null,
      results: {},
    };
    if (open) {
      if (!guest) {
        const ownChecks = await db
          .select({ storyId: refinementChecks.storyId, value: refinementChecks.value })
          .from(refinementChecks)
          .innerJoin(refinementStories, eq(refinementStories.id, refinementChecks.storyId))
          .where(
            and(
              eq(refinementStories.refinementId, refinement.id),
              eq(refinementChecks.userId, viewer.id),
            ),
          );
        for (const row of ownChecks) state.myChecks[row.storyId] = row.value as Understanding;
        state.nextStoryId = stories.find((story) => !(story.id in state.myChecks))?.id ?? null;
        const progress = await refinementProgress(refinement);
        const own = progress.find((person) => person.userId === viewer.id);
        state.mine = own ? { done: own.done, total: own.total, finished: own.finished } : null;
        if (refinement.facilitatorId === viewer.id || isAdmin(role)) {
          state.people = progress.map(({ userId, name, done, total, finished }) => ({
            userId,
            name,
            done,
            total,
            finished,
          }));
        }
      }
      return state;
    }

    const revealedStories = stories.filter((story) => story.revealedAt !== null);
    if (revealedStories.length === 0) return state;
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    const rawCast = await db
      .select({
        storyId: refinementChecks.storyId,
        userId: sql<string | null>`coalesce(${refinementChecks.userId}, ${refinementChecks.guestId})`,
        userName: users.name,
        guestName: refinementGuests.name,
        value: refinementChecks.value,
      })
      .from(refinementChecks)
      .leftJoin(users, eq(users.id, refinementChecks.userId))
      .leftJoin(refinementGuests, eq(refinementGuests.id, refinementChecks.guestId))
      .where(
        inArray(
          refinementChecks.storyId,
          revealedStories.map((story) => story.id),
        ),
      );
    const cast = rawCast
      .map((answer) => ({
        storyId: answer.storyId,
        userId: answer.userId,
        name:
          answer.userName ??
          (answer.guestName !== null
            ? refinementGuestsCodec.decrypt(orgCrypto, { name: answer.guestName }).name
            : null) ??
          'Former member',
        value: answer.value as Understanding,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const [index, answer] of cast.entries()) {
      (state.results[answer.storyId] ??= []).push({
        userId: answer.userId ?? `former-member-${index}`,
        name: answer.name,
        value: answer.value,
      });
    }
    return state;
  }

  /** What the viewer is allowed to see of the meeting right now. A guest sees what a member does. */
  async function loadState(viewer: Viewer, id: string): Promise<(RefinementState & MeetingGuestState) | undefined> {
    const found = await findRefinementFor(viewer, id);
    if (!found) return undefined;
    const { refinement, role } = found;
    const { organizationId, id: viewerId } = viewer;
    const guest = viewer.guestOf !== null;
    const participants = presence.list(channelFor(organizationId, refinement.id));
    // A guest runs nothing: the story, its outcome and the link are for members.
    const facilitates = !guest && canFacilitate(refinement, viewerId);

    const rawStories = await storiesOf(refinement.id);
    const asyncOpen = isAsyncOpen(refinement);
    const asyncState = await asyncStateOf(viewer, refinement, role, rawStories, facilitates);
    // Once async prep is revealed, prioritize stories with low understanding first.
    // Never reorder while prep is still open, or story order would leak secret checks.
    const stories =
      refinement.asyncRevealedAt !== null && asyncState
        ? orderRefinementStories(rawStories, (story) =>
            (asyncState.results[story.id] ?? []).map((entry) => entry.value),
          )
        : rawStories;
    const current = stories.find((story) => story.id === refinement.currentStoryId);
    const revealed = !asyncOpen && Boolean(current?.revealedAt);
    const listed = asyncOpen ? undefined : current;

    const orgCrypto = await getOrgCrypto(organizationId);
    const criteria = current
      ? refinementCriteriaCodec.decryptAll(
          orgCrypto,
          await db
            .select({
              id: refinementCriteria.id,
              text: refinementCriteria.text,
              done: refinementCriteria.done,
            })
            .from(refinementCriteria)
            .where(eq(refinementCriteria.storyId, current.id))
            .orderBy(asc(refinementCriteria.createdAt), asc(refinementCriteria.id)),
        )
      : [];
    // A guest's id stands in for a user id in the answers, as in planning poker's votes.
    // While async prep is open, nobody sees anyone else's checks, or even who has answered.
    const rawAnswers = listed
      ? await db
          .select({
            userId: sql<string | null>`coalesce(${refinementChecks.userId}, ${refinementChecks.guestId})`,
            userName: users.name,
            guestName: refinementGuests.name,
            value: refinementChecks.value,
          })
          .from(refinementChecks)
          .leftJoin(users, eq(users.id, refinementChecks.userId))
          .leftJoin(refinementGuests, eq(refinementGuests.id, refinementChecks.guestId))
          .where(eq(refinementChecks.storyId, listed.id))
      : [];
    const answers = rawAnswers
      .map((answer) => ({
        userId: answer.userId,
        name:
          answer.userName ??
          (answer.guestName !== null
            ? refinementGuestsCodec.decrypt(orgCrypto, { name: answer.guestName }).name
            : null) ??
          'Former member',
        value: answer.value,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      id: refinement.id,
      name: refinement.name,
      archived: refinement.archivedAt !== null,
      canDelete: !guest && canDelete(refinement, viewerId, role),
      facilitated: refinement.facilitated,
      facilitatorId: refinement.facilitatorId,
      canFacilitate: facilitates,
      canTakeOver: isAdmin(role) && refinement.facilitatorId !== viewerId,
      participants,
      async: asyncState,
      stories: stories.map((story) => ({
        id: story.id,
        title: story.title,
        outcome: story.outcome as RefinementOutcome | null,
        planned: story.plannedAt !== null,
        hasNotes: story.notes.trim().length > 0,
        source: story.source as TrackerProvider | null,
        externalKey: story.externalKey,
        externalUrl: story.externalUrl,
      })),
      readyToPlan: stories.filter((story) => story.outcome === 'ready' && !story.plannedAt).length,
      currentStoryId: current?.id ?? null,
      currentStoryDetails: current
        ? {
            description: current.description,
            issueType: current.issueType,
            status: current.status,
            labels: current.labels,
            assignee: current.assignee,
            refreshedAt: current.refreshedAt?.toISOString() ?? null,
          }
        : null,
      notes: current?.notes ?? '',
      criteria,
      splitTitles: current?.splitTitles ?? [],
      revealed,
      // Answers stay secret until revealed, except that you can see your own.
      // They are filtered here, so a hidden answer never leaves the server.
      understanding: answers.map((answer, index) => ({
        // No user means someone who has since deleted their account.
        userId: answer.userId ?? `former-member-${index}`,
        name: answer.name,
        value: revealed || answer.userId === viewerId ? (answer.value as Understanding) : null,
      })),
      ...(await guestStateOf(
        'refinement',
        refinement,
        viewer,
        !guest && canDelete(refinement, viewerId, role),
        [...participants.map((person) => person.userId), ...answers.flatMap((answer) => answer.userId ?? [])],
      )),
    };
  }

  // The meetings in use, newest first, or with `?archived=true` the archived ones.
  // `?team=` limits them to one team's, or with `mine` to those of the person's teams.
  app.get<{ Querystring: { archived?: string; team?: string } }>('/api/refinements', async (request) => {
    const [rows, orgCrypto] = await Promise.all([
      db
        .select({
          id: refinements.id,
          name: refinements.name,
          createdAt: refinements.createdAt,
          archivedAt: refinements.archivedAt,
          teamId: refinements.teamId,
          asyncEndsAt: refinements.asyncEndsAt,
          asyncRevealedAt: refinements.asyncRevealedAt,
        })
        .from(refinements)
        .where(
          and(
            eq(refinements.organizationId, request.org!.organizationId),
            request.query.archived === 'true'
              ? isNotNull(refinements.archivedAt)
              : isNull(refinements.archivedAt),
            teamFilter(
              refinements.teamId,
              request.org!.organizationId,
              request.org!.user.id,
              request.query.team,
            ),
          ),
        )
        .orderBy(desc(refinements.archivedAt), desc(refinements.createdAt), desc(refinements.id)),
      getOrgCrypto(request.org!.organizationId),
    ]);
    return refinementsCodec.decryptAll(orgCrypto, rows);
  });

  app.post('/api/refinements', async (request) => {
    const body = createRefinementSchema.safeParse(request.body);
    if (!body.success) fail(400, 'A refinement meeting needs a name.');
    const { user, organizationId } = request.org!;
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const asyncEndsAt = endTimeFrom(request.body);
    const orgCrypto = await getOrgCrypto(organizationId);
    const [refinement] = await db
      .insert(refinements)
      .values(
        refinementsCodec.encrypt(orgCrypto, {
          organizationId,
          name: body.data.name,
          teamId: await chosenTeam(organizationId, request.body),
          createdBy: user.id,
          facilitatorId: user.id,
          asyncEndsAt,
        }),
      )
      .returning({ id: refinements.id });
    await emit(organizationId, 'meeting.created', () =>
      meetingPayload(organizationId, 'refinement', refinement!.id),
    );
    return refinement;
  });

  app.get<{ Params: { id: string } }>(
    '/api/refinements/:id',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request) =>
      (await loadState(viewerOf(request), request.params.id)) ?? fail(404, 'Refinement meeting not found.'),
  );

  /**
   * Registers something people can do in a meeting. It checks the meeting and
   * the request body, runs `handler`, then tells everyone who has the meeting
   * open that it changed. If `handler` resolves with something, that is the
   * response. An archived meeting is read-only, so actions are refused on it
   * unless they are marked `whileArchived`. In a facilitated meeting, actions
   * marked `facilitatorOnly` are refused for everyone but the facilitator.
   * Only actions marked `guestsAllowed` can be used by a guest of the meeting.
   */
  function action<Body>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<Body>,
    handler: (context: {
      refinement: Refinement;
      body: Body;
      /** The member's user id, or for a guest their guest id. */
      userId: string;
      /** Whether the person is a guest of the meeting rather than a member. */
      guest: boolean;
      role: string;
      itemId: string | undefined;
    }) => Promise<unknown>,
    { whileArchived = false, facilitatorOnly = false, guestsAllowed = false } = {},
  ) {
    app.route<{ Params: { id: string; itemId?: string } }>({
      method,
      url: `/api/refinements/:id${path}`,
      config: { guestsAllowed } satisfies GuestsConfig,
      async handler(request, reply) {
        const viewer = viewerOf(request);
        const { refinement, role } =
          (await findRefinementFor(viewer, request.params.id)) ?? fail(404, 'Refinement meeting not found.');
        if (refinement.archivedAt && !whileArchived) {
          fail(409, 'This meeting is archived. Restore it to make changes.');
        }
        if (facilitatorOnly && !canFacilitate(refinement, viewer.id)) {
          fail(403, 'Only the host can do that.');
        }
        const body = schema.safeParse(request.body ?? {});
        if (!body.success) fail(400, body.error.issues[0]?.message ?? 'Invalid request.');

        const result = await handler({
          refinement,
          body: body.data,
          userId: viewer.id,
          guest: viewer.guestOf !== null,
          role,
          itemId: request.params.itemId,
        });
        pubsub.publish(channelFor(viewer.organizationId, refinement.id), 'changed');
        return result === undefined ? reply.code(204).send() : result;
      },
    });
  }

  const nothing = z.object({});

  action('POST', '/name', createRefinementSchema, async ({ refinement, body }) => {
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    await db
      .update(refinements)
      .set(refinementsCodec.encrypt(orgCrypto, { name: body.name }))
      .where(eq(refinements.id, refinement.id));
  });

  // Anyone who can rename a meeting can move it to another team, or to the whole organisation.
  action('POST', '/team', meetingTeamSchema, async ({ refinement, body }) => {
    await db
      .update(refinements)
      .set({ teamId: await chosenTeam(refinement.organizationId, body) })
      .where(eq(refinements.id, refinement.id));
  });

  // The facilitator or an owner or admin can turn facilitation on or off.
  action('POST', '/facilitated', facilitatedSchema, async ({ refinement, body, userId, role }) => {
    if (refinement.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    await db
      .update(refinements)
      .set({ facilitated: body.facilitated })
      .where(eq(refinements.id, refinement.id));
  });

  // Hands the role to someone else in the organisation. An owner or admin can
  // do this too, which is how they take it over when the facilitator has left.
  action('POST', '/facilitator', facilitatorSchema, async ({ refinement, body, userId, role }) => {
    if (refinement.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    const [person] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(
        and(eq(members.organizationId, refinement.organizationId), eq(members.userId, body.userId)),
      );
    if (!person) fail(404, 'That person is not in this organisation.');
    await db
      .update(refinements)
      .set({ facilitatorId: person.userId })
      .where(eq(refinements.id, refinement.id));
  });

  // An archived meeting is read-only, so its guests have nothing left to do:
  // they are removed, and the link opens nothing until it is restored.
  action('POST', '/archive', nothing, async ({ refinement }) => {
    await db
      .update(refinements)
      .set({ archivedAt: new Date() })
      .where(eq(refinements.id, refinement.id));
    await removeMeetingGuests('refinement', refinement.id);
    await emit(refinement.organizationId, 'meeting.archived', () =>
      meetingPayload(refinement.organizationId, 'refinement', refinement.id),
    );
  });

  action(
    'POST',
    '/restore',
    nothing,
    async ({ refinement }) => {
      await db
        .update(refinements)
        .set({ archivedAt: null })
        .where(eq(refinements.id, refinement.id));
    },
    { whileArchived: true },
  );

  // Deleting takes the meeting's stories, notes and answers with it. Everyone
  // who has it open is told, so their page can say so.
  app.delete<{ Params: { id: string } }>('/api/refinements/:id', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { refinement } =
      (await findRefinement(organizationId, request.params.id, user.id)) ??
      fail(404, 'Refinement meeting not found.');
    if (!canDelete(refinement, user.id, role)) {
      fail(403, 'Only whoever started the meeting, an owner or an admin can delete it.');
    }
    await db.delete(refinements).where(eq(refinements.id, refinement.id));
    pubsub.publish(channelFor(organizationId, refinement.id), 'deleted');
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'meeting.deleted',
      targetType: 'meeting',
      targetId: refinement.id,
      metadata: { meetingType: 'refinement', name: refinement.name, teamId: refinement.teamId },
    });
    return reply.code(204).send();
  });

  // The guest link, as planning poker's. Whoever started the meeting, an owner
  // or an admin can turn it on, replace it or turn it off. Replacing or turning
  // it off removes the guests who joined by it, and the change tells their
  // connections to close.
  const requireGuestManager = (refinement: Refinement, userId: string, role: string) => {
    if (!canDelete(refinement, userId, role)) {
      fail(403, 'Only whoever started the meeting, an owner or an admin can do that.');
    }
  };

  action('POST', '/guest-link', guestLinkSchema, async ({ refinement, body, userId, role }) => {
    requireGuestManager(refinement, userId, role);
    if (isAsyncOpen(refinement)) {
      fail(409, 'Guests cannot join while a refinement meeting is async.');
    }
    await turnOnGuestLink('refinement', refinement, body.expiresInDays);
  });

  action(
    'DELETE',
    '/guest-link',
    nothing,
    async ({ refinement, userId, role }) => {
      requireGuestManager(refinement, userId, role);
      await turnOffGuestLink('refinement', refinement.id);
    },
    { whileArchived: true },
  );

  /** A story in the meeting, or a 404. */
  async function storyIn(refinement: Refinement, storyId = '') {
    if (!isUuid(storyId)) fail(404, 'Story not found.');
    const [story] = await db
      .select()
      .from(refinementStories)
      .where(
        and(eq(refinementStories.id, storyId), eq(refinementStories.refinementId, refinement.id)),
      );
    if (!story) fail(404, 'Story not found.');
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    return refinementStoriesCodec.decrypt(orgCrypto, story);
  }

  /** Makes the first story without an outcome the current one, if there is one. */
  async function moveToNextStory(refinementId: string) {
    const next = (await storiesOf(refinementId)).find((story) => story.outcome === null);
    await db
      .update(refinements)
      .set({ currentStoryId: next?.id ?? null })
      .where(eq(refinements.id, refinementId));
  }

  /** The id of the story being discussed, or a 409 if there is none. */
  const currentStoryId = (refinement: Refinement) =>
    refinement.currentStoryId ?? fail(409, 'No story is being discussed.');

  action('POST', '/stories', addRefinementStorySchema, async ({ refinement, body }) => {
    await checkStoryQuota(refinement.organizationId, app.limits.storiesPerOrganisation);
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    await db.insert(refinementStories).values(
      refinementStoriesCodec.encrypt(orgCrypto, {
        organizationId: refinement.organizationId,
        refinementId: refinement.id,
        title: body.title,
        description: body.description || null,
      }),
    );
    // Start on it straight away if nothing else is being discussed.
    if (!refinement.currentStoryId) await moveToNextStory(refinement.id);
  });

  // Adds issues from a connected tracker as stories. Only the ids come from
  // the browser; titles and links are fetched from the tracker itself, so a
  // story marked as imported always shows what the tracker really says.
  action('POST', '/import', importStoriesSchema, async ({ refinement, body, userId }) => {
    // Asks the tracker, as its routes do (see trackers/index.ts).
    await enforce(app.limits.trackerRequests, userId);
    const tracker =
      (await connectedTracker(refinement.organizationId, body.provider)) ??
      fail(409, 'That tracker is not connected.');
    const issues = await usingTracker(body.provider, () => tracker.getIssues(body.issueIds));
    if (issues.length === 0) fail(404, 'Those issues could not be found.');
    await checkStoryQuota(refinement.organizationId, app.limits.storiesPerOrganisation, issues.length);
    // Keep the order they were asked for in. Stories are listed by creation
    // time, so each is stamped a millisecond after the one before.
    issues.sort((a, b) => body.issueIds.indexOf(a.id) - body.issueIds.indexOf(b.id));
    const now = Date.now();
    const orgCrypto = await getOrgCrypto(refinement.organizationId);

    await db
      .insert(refinementStories)
      .values(
        issues.map((issue, index) =>
          refinementStoriesCodec.encrypt(orgCrypto, {
            ...fromIssue(issue),
            createdAt: new Date(now + index),
            organizationId: refinement.organizationId,
            refinementId: refinement.id,
            source: body.provider,
            externalId: issue.id,
          }),
        ),
      )
      // Issues that are already in the meeting are left as they are.
      .onConflictDoNothing();
    if (!refinement.currentStoryId) await moveToNextStory(refinement.id);
  });

  // Fixes a story's title. An imported story keeps the change until it is
  // sent to its issue (see /send), or the tracker changes it too.
  action('POST', '/stories/:itemId/title', renameStorySchema, async ({ refinement, itemId, body }) => {
    const story = await storyIn(refinement, itemId);
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    await db
      .update(refinementStories)
      .set(refinementStoriesCodec.encrypt(orgCrypto, { title: body.title }))
      .where(eq(refinementStories.id, story.id));
  });

  // Changes a story's description, which an imported story keeps as the title does.
  action(
    'POST',
    '/stories/:itemId/description',
    describeStorySchema,
    async ({ refinement, itemId, body }) => {
      const story = await storyIn(refinement, itemId);
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      await db
        .update(refinementStories)
        .set(refinementStoriesCodec.encrypt(orgCrypto, { description: body.description || null }))
        .where(eq(refinementStories.id, story.id));
    },
  );

  // Changes a story's labels, the whole list at once. A Linear story's have to
  // be its team's, which sending checks; GET .../labels lists them.
  action('POST', '/stories/:itemId/labels', storyLabelsSchema, async ({ refinement, itemId, body }) => {
    const story = await storyIn(refinement, itemId);
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    await db
      .update(refinementStories)
      .set(refinementStoriesCodec.encrypt(orgCrypto, { labels: cleanLabels(body.labels) }))
      .where(eq(refinementStories.id, story.id));
  });

  /**
   * Fetches the latest title and details of imported stories from their
   * trackers. A tracker that fails is reported in the result rather than
   * failing the whole refresh.
   */
  async function refresh(refinement: Refinement, stories: Story[]): Promise<RefreshResult> {
    const result: RefreshResult = { updated: 0, missing: [], failed: [] };
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    for (const provider of TRACKERS) {
      const imported = stories.filter((story) => story.source === provider && story.externalId);
      if (imported.length === 0) continue;
      try {
        const tracker = await connectedTracker(refinement.organizationId, provider);
        if (!tracker) {
          result.failed.push({ provider, message: `${trackerNames[provider]} is not connected.` });
          continue;
        }
        for (let start = 0; start < imported.length; start += 50) {
          const batch = imported.slice(start, start + 50);
          const issues = await usingTracker(provider, () =>
            tracker.getIssues(batch.map((story) => story.externalId!)),
          );
          for (const story of batch) {
            const issue = issues.find((candidate) => candidate.id === story.externalId);
            if (!issue) {
              result.missing.push(story.externalKey ?? story.title);
              continue;
            }
            // Edits not sent yet are kept, unless the tracker changed the same thing.
            await db
              .update(refinementStories)
              .set(
                refinementStoriesCodec.encrypt(orgCrypto, {
                  ...fromIssue(issue),
                  ...refreshedColumns(story, issue),
                }),
              )
              .where(eq(refinementStories.id, story.id));
            result.updated++;
          }
        }
      } catch (error) {
        // `usingTracker` and `connectedTracker` turn a tracker that refused,
        // failed or can no longer be read into an error with a status code.
        if (!(error instanceof Error) || !('statusCode' in error)) throw error;
        result.failed.push({ provider, message: error.message });
      }
    }
    return result;
  }

  /** The criteria and notes of a story, and what was last sent of them, for sending it. */
  async function extrasOf(refinement: Refinement, story: Story): Promise<RefinementExtras> {
    const [rawCriteria, orgCrypto] = await Promise.all([
      db
        .select({ text: refinementCriteria.text, done: refinementCriteria.done })
        .from(refinementCriteria)
        .where(eq(refinementCriteria.storyId, story.id))
        .orderBy(asc(refinementCriteria.createdAt), asc(refinementCriteria.id)),
      getOrgCrypto(refinement.organizationId),
    ]);
    const criteria = refinementCriteriaCodec.decryptAll(orgCrypto, rawCriteria);
    return {
      criteria,
      sentCriteria: story.sentCriteria,
      notes: story.notes,
      sentNotes: story.sentNotes,
      notesCommentId: story.notesCommentId,
      meetingName: refinement.name,
    };
  }

  /** Where a story stands with its tracker, for `viewerId`, with the issues of its Split. */
  async function syncOf(refinement: Refinement, story: Story, viewerId: string): Promise<StorySync> {
    const claimed = (at: Date | null) => at !== null && at > claimsBefore();
    const orgCrypto = await getOrgCrypto(refinement.organizationId);
    const made = story.splitTitles.length
      ? refinementSplitIssuesCodec.decryptAll(
          orgCrypto,
          await db.select().from(refinementSplitIssues).where(eq(refinementSplitIssues.storyId, story.id)),
        )
      : [];
    const splits = story.splitTitles.map((title): SplitIssue => {
      const row = made.find((entry) => entry.title === title);
      return {
        title,
        source: (row?.source as TrackerProvider | null) ?? null,
        externalKey: row?.externalKey ?? null,
        externalUrl: row?.externalUrl ?? null,
        error: row?.error ?? null,
        creating: claimed(row?.createClaimedAt ?? null),
      };
    });
    return {
      source: story.source as TrackerProvider | null,
      externalKey: story.externalKey,
      externalUrl: story.externalUrl,
      unsent: story.source ? pending(story, await extrasOf(refinement, story)).unsent : [],
      sentAt: story.trackerSentAt?.toISOString() ?? null,
      error: story.trackerError,
      busy: claimed(story.trackerClaimedAt),
      canSend: canFacilitate(refinement, viewerId),
      targets: await actionTargets(refinement.organizationId, refinement.teamId),
      splits,
    };
  }

  /**
   * Claims a story to send it or create its issue, so that two requests at
   * once do it once. Resolves with the story as it is now, or undefined if
   * someone else is already on it (or, for `typedIn`, it is no longer typed in).
   */
  async function claim(story: Story, typedIn = false) {
    const [claimed] = await db
      .update(refinementStories)
      .set({ trackerClaimedAt: new Date() })
      .where(
        and(
          eq(refinementStories.id, story.id),
          typedIn ? isNull(refinementStories.source) : undefined,
          or(isNull(refinementStories.trackerClaimedAt), lt(refinementStories.trackerClaimedAt, claimsBefore())),
        ),
      )
      .returning();
    if (!claimed) return undefined;
    const orgCrypto = await getOrgCrypto(claimed.organizationId);
    return refinementStoriesCodec.decrypt(orgCrypto, claimed);
  }

  /** What to keep when a send or create went wrong, with the reason. Unexpected failures are logged. */
  const failed = (provider: TrackerProvider, failure: unknown, doing: string) => {
    const message = failureMessage(provider, failure);
    if (message !== null) return message;
    app.log.warn({ err: failure, provider }, `Could not ${doing}`);
    return `Could not ${doing} in ${trackerNames[provider]}.`;
  };

  /** The columns recording a send that worked: the issue as it is now, and what was sent. */
  const sentColumns = (sent: Sent | null) =>
    sent
      ? {
          ...(sent.seen ?? {}),
          syncedDescription: sent.syncedDescription,
          ...(sent.sentCriteria !== undefined && { sentCriteria: sent.sentCriteria }),
          ...(sent.sentNotes !== undefined && { sentNotes: sent.sentNotes, notesCommentId: sent.notesCommentId }),
          trackerSentAt: new Date(),
          trackerError: null,
        }
      : // Nothing had changed, so nothing was sent.
        { trackerError: null };

  // Where a story stands with its tracker: what would be sent, how the last
  // send went, where a typed-in story would be created, and its Split's issues.
  app.get<{ Params: { id: string; itemId: string } }>(
    '/api/refinements/:id/stories/:itemId/tracker',
    async (request): Promise<StorySync> => {
      const { user, organizationId } = request.org!;
      const { refinement } =
        (await findRefinement(organizationId, request.params.id, user.id)) ??
        fail(404, 'Refinement meeting not found.');
      return syncOf(refinement, await storyIn(refinement, request.params.itemId), user.id);
    },
  );

  // The labels the story can be given, for the label picker, as planning poker's.
  app.get<{ Params: { id: string; itemId: string }; Querystring: { provider?: string; project?: string } }>(
    '/api/refinements/:id/stories/:itemId/labels',
    async (request): Promise<StoryLabelChoices> => {
      const { user, organizationId } = request.org!;
      const { refinement } =
        (await findRefinement(organizationId, request.params.id, user.id)) ??
        fail(404, 'Refinement meeting not found.');
      const story = await storyIn(refinement, request.params.itemId);
      return labelChoices(organizationId, refinement.teamId, story, request.query);
    },
  );

  // Sends what was changed about an imported story to its issue: its title,
  // description and labels, the acceptance criteria as a checklist section of
  // the description, and the notes as one comment of this meeting's, changed
  // in place when sent again. Only what changed, and only on request. The
  // issue is read again first; if it changed in the tracker since it was last
  // read here, nothing is written and the story says what changed.
  action(
    'POST',
    '/stories/:itemId/send',
    nothing,
    async ({ refinement, itemId, userId }) => {
      const story = await storyIn(refinement, itemId);
      const provider = TRACKERS.find((candidate) => candidate === story.source);
      if (!provider || !story.externalId) fail(409, 'Only a story linked to an issue can be sent to it.');
      const tracker = await sendingTracker(refinement.organizationId, provider);
      const claimed = await claim(story);
      // Someone else is sending it right now.
      if (!claimed) return syncOf(refinement, await storyIn(refinement, story.id), userId);
      let columns;
      try {
        columns = sentColumns(await sendStory(tracker, provider, claimed, await extrasOf(refinement, claimed)));
      } catch (failure) {
        columns = { trackerError: failed(provider, failure, 'send the story') };
      }
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      const [after] = await db
        .update(refinementStories)
        .set(refinementStoriesCodec.encrypt(orgCrypto, { ...columns, trackerClaimedAt: null }))
        .where(eq(refinementStories.id, story.id))
        .returning();
      return syncOf(refinement, after ? refinementStoriesCodec.decrypt(orgCrypto, after) : claimed, userId);
    },
    { facilitatorOnly: true },
  );

  // Creates a typed-in story in a tracker, with its description, acceptance
  // criteria and labels, then posts its notes, and links the story to the new
  // issue as if it had been imported. Where it goes is the request's, or the
  // team's or organisation's default. The story is claimed first, so two
  // requests at once create one issue.
  action(
    'POST',
    '/stories/:itemId/create-issue',
    createInTrackerSchema,
    async ({ refinement, itemId, body, userId }) => {
      const story = await storyIn(refinement, itemId);
      if (story.source) fail(409, 'This story is already linked to an issue.');
      const { provider } = body;
      const { tracker, destination } = await creationTarget(refinement.organizationId, refinement.teamId, body);
      const claimed = await claim(story, true);
      if (!claimed) return syncOf(refinement, await storyIn(refinement, story.id), userId);
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      let columns: Partial<typeof refinementStories.$inferInsert> = {};
      try {
        const extras = await extrasOf(refinement, claimed);
        const { created, section } = await createStoryIssue(tracker, destination, claimed, extras);
        // Linked straight away, so that whatever happens next it is never created again.
        await db
          .update(refinementStories)
          .set(
            refinementStoriesCodec.encrypt(orgCrypto, {
              source: provider,
              externalId: created.id,
              externalKey: created.key,
              externalUrl: created.url.startsWith('https://') ? created.url : null,
              sentCriteria: section,
              trackerSentAt: new Date(),
              trackerError: null,
            }),
          )
          .where(eq(refinementStories.id, story.id));
        const notes = await postNotes(tracker, { id: created.id, key: created.key }, extras);
        if (notes) {
          await db
            .update(refinementStories)
            .set(refinementStoriesCodec.encrypt(orgCrypto, notes))
            .where(eq(refinementStories.id, story.id));
        }
        const issue = await readBack(tracker, created.id);
        if (issue) {
          columns = { ...seenColumns(issue), syncedDescription: claimed.description, refreshedAt: new Date() };
        }
      } catch (failure) {
        columns = { trackerError: failed(provider, failure, 'create the story') };
      }
      const [after] = await db
        .update(refinementStories)
        .set(refinementStoriesCodec.encrypt(orgCrypto, { ...columns, trackerClaimedAt: null }))
        .where(eq(refinementStories.id, story.id))
        .returning();
      return syncOf(refinement, after ? refinementStoriesCodec.decrypt(orgCrypto, after) : claimed, userId);
    },
    { facilitatorOnly: true },
  );

  // Creates the stories a Split listed as issues in a tracker, each once: one
  // is claimed before it is created, so two requests at once make one issue
  // for it, and those already created are left alone. Each links back to the
  // story it was split from, when that one is in a tracker.
  action(
    'POST',
    '/stories/:itemId/split-issues',
    createInTrackerSchema,
    async ({ refinement, itemId, body, userId }) => {
      const story = await storyIn(refinement, itemId);
      if (story.outcome !== 'split' || story.splitTitles.length === 0) {
        fail(409, 'Only a story that was split has new stories to create.');
      }
      const { provider } = body;
      const { tracker, destination } = await creationTarget(refinement.organizationId, refinement.teamId, body);
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      const existingSplits = refinementSplitIssuesCodec.decryptAll(
        orgCrypto,
        await db.select().from(refinementSplitIssues).where(eq(refinementSplitIssues.storyId, story.id)),
      );
      const existingTitles = new Set(existingSplits.map((row) => row.title));
      const missingSplits = story.splitTitles.filter((title) => !existingTitles.has(title));
      if (missingSplits.length > 0) {
        await db
          .insert(refinementSplitIssues)
          .values(
            missingSplits.map((title) => ({
              organizationId: refinement.organizationId,
              storyId: story.id,
              ...refinementSplitIssuesCodec.encrypt(orgCrypto, { title }),
              titleHash: orgCrypto.hmacIndex('refinement_split_issues.title', title),
            })),
          )
          .onConflictDoNothing();
      }
      const from =
        story.externalKey && story.externalUrl
          ? `Split from [${story.externalKey.replace(/[\\[\]]/g, '\\$&')}](${story.externalUrl}).`
          : null;
      for (const title of story.splitTitles) {
        const titleHash = orgCrypto.hmacIndex('refinement_split_issues.title', title);
        const [claimed] = await db
          .update(refinementSplitIssues)
          .set({ createClaimedAt: new Date(), error: null })
          .where(
            and(
              eq(refinementSplitIssues.storyId, story.id),
              or(eq(refinementSplitIssues.titleHash, titleHash), eq(refinementSplitIssues.title, title)),
              isNull(refinementSplitIssues.externalId),
              or(isNull(refinementSplitIssues.createClaimedAt), lt(refinementSplitIssues.createClaimedAt, claimsBefore())),
            ),
          )
          .returning();
        if (!claimed) continue;
        let columns: Partial<typeof refinementSplitIssues.$inferInsert>;
        try {
          const created = await tracker.createIssue({
            projectId: destination.projectId,
            issueTypeId: destination.issueTypeId,
            title,
            description: from,
            assigneeEmail: null,
          });
          columns = {
            source: provider,
            externalId: created.id,
            externalKey: created.key,
            externalUrl: created.url.startsWith('https://') ? created.url : null,
            error: null,
          };
        } catch (failure) {
          columns = { error: failed(provider, failure, 'create the story') };
        }
        await db
          .update(refinementSplitIssues)
          .set(refinementSplitIssuesCodec.encrypt(orgCrypto, { ...columns, createClaimedAt: null }))
          .where(eq(refinementSplitIssues.id, claimed.id));
      }
      return syncOf(refinement, story, userId);
    },
    { facilitatorOnly: true },
  );

  action('POST', '/stories/:itemId/refresh', nothing, async ({ refinement, itemId }) => {
    const story = await storyIn(refinement, itemId);
    if (!story.source) fail(409, 'Only a story imported from a tracker can be refreshed.');
    return refresh(refinement, [story]);
  });

  action('DELETE', '/stories/:itemId', nothing, async ({ refinement, itemId = '' }) => {
    if (!isUuid(itemId)) fail(404, 'Story not found.');
    await db
      .delete(refinementStories)
      .where(
        and(eq(refinementStories.id, itemId), eq(refinementStories.refinementId, refinement.id)),
      );
    if (refinement.currentStoryId === itemId) await moveToNextStory(refinement.id);
  });

  // What an async prep reader needs for a story besides its title: details,
  // pre-meeting notes and acceptance criteria. Never returns anyone's checks.
  app.get<{ Params: { id: string; storyId: string } }>(
    '/api/refinements/:id/stories/:storyId/details',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request): Promise<RefinementStoryAsyncDetails> => {
      const { refinement } =
        (await findRefinementFor(viewerOf(request), request.params.id)) ??
        fail(404, 'Refinement meeting not found.');
      const story = await storyIn(refinement, request.params.storyId);
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      const criteria = refinementCriteriaCodec.decryptAll(
        orgCrypto,
        await db
          .select({
            id: refinementCriteria.id,
            text: refinementCriteria.text,
            done: refinementCriteria.done,
          })
          .from(refinementCriteria)
          .where(eq(refinementCriteria.storyId, story.id))
          .orderBy(asc(refinementCriteria.createdAt), asc(refinementCriteria.id)),
      );
      return {
        details: {
          description: story.description,
          issueType: story.issueType,
          status: story.status,
          labels: story.labels,
          assignee: story.assignee,
          refreshedAt: story.refreshedAt?.toISOString() ?? null,
        },
        notes: story.notes,
        criteria,
      };
    },
  );

  action(
    'POST',
    '/current-story',
    selectRefinementStorySchema,
    async ({ refinement, body }) => {
      if (isAsyncOpen(refinement)) {
        fail(409, 'Everyone reads stories in their own order while async prep is open.');
      }
      const story = await storyIn(refinement, body.storyId);
      await db
        .update(refinements)
        .set({ currentStoryId: story.id })
        .where(eq(refinements.id, refinement.id));
    },
    { facilitatorOnly: true },
  );

  // Notes, criteria and the outcome are kept against the story they were
  // written on, which may not be the one being discussed by the time they arrive.
  // A guest takes part in the notes and criteria as anyone else does.
  action(
    'POST',
    '/stories/:itemId/notes',
    refinementNotesSchema,
    async ({ refinement, itemId, body }) => {
      const story = await storyIn(refinement, itemId);
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      await db
        .update(refinementStories)
        .set(refinementStoriesCodec.encrypt(orgCrypto, { notes: body.notes }))
        .where(eq(refinementStories.id, story.id));
    },
    { guestsAllowed: true },
  );

  action(
    'POST',
    '/stories/:itemId/outcome',
    refinementOutcomeSchema,
    async ({ refinement, itemId, body }) => {
      const story = await storyIn(refinement, itemId);
      if (story.plannedAt) fail(409, 'This story has already been handed over to planning.');
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      await db
        .update(refinementStories)
        .set(
          refinementStoriesCodec.encrypt(orgCrypto, {
            outcome: body.outcome,
            splitTitles: body.outcome === 'split' ? (body.splitTitles ?? []) : [],
          }),
        )
        .where(eq(refinementStories.id, story.id));
      if (body.outcome) {
        await emit(refinement.organizationId, 'refinement.outcome_recorded', () =>
          outcomePayload(refinement.organizationId, story.id),
        );
      }
    },
    { facilitatorOnly: true },
  );

  action(
    'POST',
    '/stories/:itemId/criteria',
    addCriterionSchema,
    async ({ refinement, itemId, body }) => {
      const story = await storyIn(refinement, itemId);
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      await db.insert(refinementCriteria).values(
        refinementCriteriaCodec.encrypt(orgCrypto, {
          organizationId: refinement.organizationId,
          storyId: story.id,
          text: body.text,
        }),
      );
    },
    { guestsAllowed: true },
  );

  /** A criterion on a story in the meeting, or a 404. */
  async function criterionIn(refinement: Refinement, criterionId = '') {
    if (!isUuid(criterionId)) fail(404, 'Criterion not found.');
    const [found] = await db
      .select({ id: refinementCriteria.id })
      .from(refinementCriteria)
      .innerJoin(refinementStories, eq(refinementStories.id, refinementCriteria.storyId))
      .where(
        and(
          eq(refinementCriteria.id, criterionId),
          eq(refinementStories.refinementId, refinement.id),
        ),
      );
    return found ?? fail(404, 'Criterion not found.');
  }

  action(
    'POST',
    '/criteria/:itemId/done',
    tickCriterionSchema,
    async ({ refinement, itemId, body }) => {
      const criterion = await criterionIn(refinement, itemId);
      await db
        .update(refinementCriteria)
        .set({ done: body.done })
        .where(eq(refinementCriteria.id, criterion.id));
    },
    { guestsAllowed: true },
  );

  action(
    'DELETE',
    '/criteria/:itemId',
    nothing,
    async ({ refinement, itemId }) => {
      const criterion = await criterionIn(refinement, itemId);
      await db.delete(refinementCriteria).where(eq(refinementCriteria.id, criterion.id));
    },
    { guestsAllowed: true },
  );

  // A guest answers as a member does; revealing and asking again are the host's.
  action(
    'POST',
    '/understanding',
    understandingSchema,
    async ({ refinement, body, userId, guest }) => {
      if (isAsyncOpen(refinement)) {
        fail(409, 'Use the async prep view to check each story while async prep is open.');
      }
      const storyId = currentStoryId(refinement);
      const [story] = await db
        .select({ revealedAt: refinementStories.revealedAt })
        .from(refinementStories)
        .where(eq(refinementStories.id, storyId));
      if (story?.revealedAt) fail(409, 'The answers have already been revealed.');
      await db
        .insert(refinementChecks)
        .values({
          organizationId: refinement.organizationId,
          storyId,
          ...(guest ? { guestId: userId } : { userId }),
          value: body.value,
        })
        .onConflictDoUpdate({
          target: guest
            ? [refinementChecks.storyId, refinementChecks.guestId]
            : [refinementChecks.storyId, refinementChecks.userId],
          set: { value: body.value },
        });
    },
    { guestsAllowed: true },
  );

  // A secret "Do we understand this?" check during async prep, on any story, until the deadline.
  action('POST', '/async/understanding', asyncUnderstandingSchema, async ({ refinement, body, userId }) => {
    if (!isAsyncOpen(refinement)) fail(409, 'This meeting is not taking async checks.');
    if (refinement.asyncEndsAt!.getTime() <= Date.now()) {
      fail(409, 'Async prep for this meeting has ended.');
    }
    const story = await storyIn(refinement, body.storyId);
    await db
      .insert(refinementChecks)
      .values({
        organizationId: refinement.organizationId,
        storyId: story.id,
        userId,
        value: body.value,
      })
      .onConflictDoUpdate({
        target: [refinementChecks.storyId, refinementChecks.userId],
        set: { value: body.value },
      });
  });

  // Switches an async refinement meeting to live walkthrough now: every story's
  // checks are revealed and low-understanding stories are prioritized first.
  action(
    'POST',
    '/mode',
    asyncModeSchema,
    async ({ refinement, body }) => {
      if (body.mode === 'async') {
        fail(409, 'A refinement meeting can only be started as async. It cannot be switched to async.');
      }
      if (!isAsyncOpen(refinement)) return;
      if (await revealRefinement(refinement.id)) {
        await announceReveal('refinement', refinement.organizationId, refinement.id);
      }
    },
    { facilitatorOnly: true },
  );

  action('POST', '/reveal', nothing, async ({ refinement }) => {
    if (isAsyncOpen(refinement)) fail(409, 'Reveal the whole async prep instead of one story.');
    await db
      .update(refinementStories)
      .set({ revealedAt: new Date() })
      .where(eq(refinementStories.id, currentStoryId(refinement)));
  });

  // Clears the answers so the team can be asked again.
  action('POST', '/reset', nothing, async ({ refinement }) => {
    if (isAsyncOpen(refinement)) fail(409, 'Wait for the meeting to go live before asking again.');
    const storyId = currentStoryId(refinement);
    await db.delete(refinementChecks).where(eq(refinementChecks.storyId, storyId));
    await db
      .update(refinementStories)
      .set({ revealedAt: null })
      .where(eq(refinementStories.id, storyId));
  });

  // Hands the Ready stories over to a new planning poker session, with their
  // tracker links and details. Each story is only handed over once, so
  // pressing this twice does not plan the same stories twice.
  action('POST', '/plan', nothing, async ({ refinement, userId }) => {
    await checkMeetingQuota(refinement.organizationId, app.limits.meetingsPerOrganisation);
    const sessionId = await db.transaction(async (tx) => {
      // Two requests at once would both see the same stories as waiting.
      await tx
        .select({ id: refinements.id })
        .from(refinements)
        .where(eq(refinements.id, refinement.id))
        .for('update');
      const orgCrypto = await getOrgCrypto(refinement.organizationId);
      const ready = refinementStoriesCodec.decryptAll(
        orgCrypto,
        await tx
          .select()
          .from(refinementStories)
          .where(
            and(
              eq(refinementStories.refinementId, refinement.id),
              eq(refinementStories.outcome, 'ready'),
              isNull(refinementStories.plannedAt),
            ),
          )
          .orderBy(asc(refinementStories.createdAt), asc(refinementStories.id)),
      );
      if (ready.length === 0) fail(409, 'No story is ready to plan.');
      await checkStoryQuota(refinement.organizationId, app.limits.storiesPerOrganisation, ready.length, tx);

      const [organisation] = await tx
        .select({ cards: organisations.defaultCards })
        .from(organisations)
        .where(eq(organisations.id, refinement.organizationId));
      const [session] = await tx
        .insert(planningSessions)
        .values(
          planningSessionsCodec.encrypt(orgCrypto, {
            organizationId: refinement.organizationId,
            name: `Planning: ${refinement.name}`.slice(0, 100),
            cards: organisation?.cards ?? [...DEFAULT_CARDS],
            createdBy: userId,
          }),
        )
        .returning({ id: planningSessions.id });

      // Planning poker lists stories by creation time, so each is stamped a
      // millisecond after the one before to keep the order they were refined in.
      const now = Date.now();
      const planned = await tx
        .insert(planningStories)
        .values(
          ready.map((story, index) =>
            planningStoriesCodec.encrypt(orgCrypto, {
              organizationId: refinement.organizationId,
              sessionId: session!.id,
              title: story.title,
              source: story.source,
              externalId: story.externalId,
              externalKey: story.externalKey,
              externalUrl: story.externalUrl,
              description: story.description,
              issueType: story.issueType,
              status: story.status,
              labels: story.labels,
              assignee: story.assignee,
              refreshedAt: story.refreshedAt,
              // What is known of the issue, so edits not sent yet can still be sent from planning.
              trackerTitle: story.trackerTitle,
              trackerDescription: story.trackerDescription,
              trackerLabels: story.trackerLabels,
              trackerUpdatedAt: story.trackerUpdatedAt,
              syncedDescription: story.syncedDescription,
              createdAt: new Date(now + index),
            }),
          ),
        )
        .returning({ id: planningStories.id, createdAt: planningStories.createdAt });
      // Estimating starts with the first story.
      const first = [...planned].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      )[0]!;
      await tx
        .update(planningSessions)
        .set({ currentStoryId: first.id })
        .where(eq(planningSessions.id, session!.id));

      await tx
        .update(refinementStories)
        .set({ plannedAt: new Date() })
        .where(
          and(
            eq(refinementStories.refinementId, refinement.id),
            eq(refinementStories.outcome, 'ready'),
            isNull(refinementStories.plannedAt),
          ),
        );
      return session!.id;
    });
    await emit(refinement.organizationId, 'meeting.created', () =>
      meetingPayload(refinement.organizationId, 'planning', sessionId),
    );
    return { sessionId };
  });

  /** The summary of a meeting, for anyone who may see it. */
  async function loadSummary(
    organizationId: string,
    id: string,
    userId: string,
    templates: SummaryTemplates,
  ) {
    const { refinement } =
      (await findRefinement(organizationId, id, userId)) ??
      fail(404, 'Refinement meeting not found.');
    const stories = await storiesOf(refinement.id);
    const orgCrypto = await getOrgCrypto(organizationId);
    const criteria = refinementCriteriaCodec.decryptAll(
      orgCrypto,
      await db
        .select({
          storyId: refinementCriteria.storyId,
          text: refinementCriteria.text,
          done: refinementCriteria.done,
        })
        .from(refinementCriteria)
        .innerJoin(refinementStories, eq(refinementStories.id, refinementCriteria.storyId))
        .where(eq(refinementStories.refinementId, refinement.id))
        .orderBy(asc(refinementCriteria.createdAt), asc(refinementCriteria.id)),
    );
    const rows: RefinementSummaryRow[] = stories.map((story) => ({
      title: story.title,
      source: story.source as TrackerProvider | null,
      key: story.externalKey,
      url: story.externalUrl,
      outcome: story.outcome as RefinementOutcome | null,
      notes: story.notes,
      criteria: criteria
        .filter((criterion) => criterion.storyId === story.id)
        .map(({ text, done }) => ({ text, done })),
      splitTitles: story.splitTitles,
    }));
    return { name: refinement.name, rows, text: refinementSummaryText(refinement.name, rows, templates) };
  }

  app.get<{ Params: { id: string } }>('/api/refinements/:id/summary', async (request) => {
    const { user, organizationId } = request.org!;
    return loadSummary(organizationId, request.params.id, user.id, await requestTemplates(request));
  });

  app.get<{ Params: { id: string } }>(
    '/api/refinements/:id/summary.csv',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const templates = await requestTemplates(request);
      const summary = await loadSummary(organizationId, request.params.id, user.id, templates);
      // The file name is the meeting's name with anything odd taken out.
      const file =
        summary.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'refinement';
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file}-refinement.csv"`)
        .send(refinementSummaryCsv(summary.rows, templates));
    },
  );

  app.get<{ Params: { id: string } }>(
    '/ws/refinements/:id',
    { websocket: true, config: { guestsAllowed: true } satisfies GuestsConfig },
    (socket, request) => {
      const viewer = viewerOf(request);
      const { organizationId } = viewer;
      const id = request.params.id;
      // A guest never joins the channel of any meeting but their own.
      if (viewer.guestOf !== null && viewer.guestOf !== id) {
        setImmediate(() => socket.terminate());
        return;
      }
      const channel = channelFor(organizationId, id);
      if (!admitConnection(socket, request, channel, viewer.id)) return;

      // Sends are queued so that an older snapshot can never arrive after a
      // newer one. The state is loaded per person because each sees their own
      // answer, and membership is re-checked on every load. If the meeting
      // does not exist or the person may not see it, the connection is dropped
      // at once.
      let queue = Promise.resolve();
      const sendState = (message: string) => {
        queue = queue
          .then(async () => {
            if (message === 'deleted') {
              socket.close(SESSION_DELETED_CLOSE_CODE, 'The meeting was deleted.');
              return;
            }
            const state = await loadState(viewer, id);
            if (state) socket.send(JSON.stringify(state));
            else socket.terminate();
          })
          .catch(() => socket.terminate());
      };

      // Ping the connection so one that silently died is dropped from presence.
      keepAlive(socket);
      const unsubscribe = pubsub.subscribe(channel, sendState);
      const leave = presence.join(channel, { userId: viewer.id, name: viewer.name });
      // A guest's time is up when their identity expires, even if nothing is sent.
      const expiry = request.meetingGuest
        ? setTimeout(() => socket.terminate(), request.meetingGuest.expiresAt.getTime() - Date.now())
        : undefined;
      // Reaches this connection too, which gives it its first snapshot.
      presenceChanged(pubsub, channel);

      socket.on('close', () => {
        clearTimeout(expiry);
        unsubscribe();
        leave();
        presenceChanged(pubsub, channel);
      });
    },
  );
};
