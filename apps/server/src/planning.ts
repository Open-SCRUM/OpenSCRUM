import {
  addStoriesSchema,
  addStorySchema,
  asyncModeSchema,
  asyncVoteSchema,
  changeCardsSchema,
  createInTrackerSchema,
  createSessionSchema,
  describeStorySchema,
  estimateSchema,
  EXTRA_CARDS,
  facilitatedSchema,
  facilitatorSchema,
  facilitatorVotesSchema,
  guestLinkSchema,
  guestLinksAllowedSchema,
  importStoriesSchema,
  meetingTeamSchema,
  MAX_BULK_STORIES,
  moveStorySchema,
  pinReferenceStorySchema,
  planningRoleSchema,
  renameSessionSchema,
  renameStorySchema,
  selectStorySchema,
  SESSION_DELETED_CLOSE_CODE,
  storyLabelsSchema,
  TRACKERS,
  voteSchema,
  trackerNames,
  type PlanningAsyncState,
  type PlanningState,
  type ReferenceStoriesInfo,
  type ReferenceStory,
  type RefreshResult,
  type SendEstimatesResult,
  type StoryDetails,
  type StoryLabelChoices,
  type StorySync,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  agreedCard,
  announceReveal,
  endTimeFrom,
  isAsyncOpen,
  onReveal,
  planningProgress,
  revealPlanning,
} from './async-meetings.ts';
import {
  deleteUnrevealedConfidenceBallotsForPlanningPerson,
  loadConfidenceVotePreview,
  loadConfidenceVoteSummaryData,
  syncConfidenceVoteTeamForPlanning,
} from './confidence-votes.ts';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import { findGuest, guestOf, type Guest, newSecret, removeGuests } from './guests.ts';
import { fail } from './http.ts';
import { checkMeetingQuota, checkStoryQuota } from './quotas.ts';
import { enforce } from './rate-limits.ts';
import type { SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { actionTargets, connectedTracker, estimateWriteBackModes, usingTracker } from './trackers/index.ts';
import {
  claimsBefore,
  cleanLabels,
  createStoryIssue,
  creationTarget,
  failureMessage,
  labelChoices,
  pending,
  readBack,
  refreshedColumns,
  seenColumns,
  sendingTracker,
  sendStory,
  type Sent,
} from './trackers/story-sync.ts';
import { TrackerError, type TrackedIssue } from './trackers/tracker.ts';
import {
  members,
  organisations,
  planningGuests,
  planningObservers,
  planningSessions,
  planningStories,
  planningVotes,
  users,
} from './db/schema.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import { planningGuestsCodec, planningSessionsCodec, planningStoriesCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { attachment } from './pdf.ts';
import { summarise, summaryCsv, summaryMarkdown } from './summary.ts';
import {
  canManageReferenceStories,
  insertReferenceStory,
  listReferenceStories,
} from './reference-stories.ts';
import { meetingDefaults } from './team-settings.ts';
import { chosenTeam, teamFilter } from './teams.ts';
import { emit, estimatePayload, meetingPayload } from './webhooks.ts';
import { turnOffMeetingGuestLinks } from './guests.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set instead of `org` when a guest of a session is making the request. */
    guest: Guest | null;
  }
}

/** Marks a route that a guest of the session may use as well as a member. */
type GuestsConfig = { guestsAllowed?: boolean };

type Session = typeof planningSessions.$inferSelect;
type Story = typeof planningStories.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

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

/**
 * Planning poker. Changes are made through ordinary requests; the WebSocket
 * only pushes the latest state to everyone who has the session open.
 */
export const planningRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> = async (
  app,
  { pubsub, presence },
) => {
  // Everything here needs a signed-in member of an organisation, except the
  // few routes marked `config: { guestsAllowed: true }`, which a guest of the
  // session may use too. A guest has no sign-in, so every route that is not
  // marked refuses them without any further check.
  app.decorateRequest('guest', null);
  app.addHook('preValidation', async (request, reply) => {
    if (!(request.routeOptions.config as GuestsConfig).guestsAllowed) {
      return app.requireOrg(request, reply);
    }
    request.org = await app.findOrg(request);
    if (request.org) return;
    request.guest = (await guestOf(request)) ?? null;
    if (!request.guest) return reply.code(401).send({ error: 'Not signed in to an organisation' });
  });

  /** Who is making a request: a member of the organisation, or a guest of one session. */
  type Viewer = {
    id: string;
    name: string;
    organizationId: string;
    /** 'owner', 'admin' or 'member'; empty for a guest. */
    role: string;
    /** For a guest, the one session they can reach. */
    guestSession: string | null;
  };

  const viewerOf = (request: FastifyRequest): Viewer =>
    request.org
      ? {
          id: request.org.user.id,
          name: request.org.user.name,
          organizationId: request.org.organizationId,
          role: request.org.role,
          guestSession: null,
        }
      : {
          id: request.guest!.id,
          name: request.guest!.name,
          organizationId: request.guest!.organizationId,
          role: '',
          guestSession: request.guest!.sessionId,
        };

  const channelFor = (organizationId: string, sessionId: string) =>
    `org:${organizationId}:planning:${sessionId}`;

  // The end-time job reveals sessions on its own, so it tells everyone who has one open.
  const stopListening = onReveal((reveal) => {
    if (reveal.kind === 'planning') {
      pubsub.publish(channelFor(reveal.organizationId, reveal.id), 'changed');
    }
  });
  app.addHook('onClose', async () => stopListening());

  /**
   * The session and the user's role in its organisation, if the session is in
   * this organisation and the user is still a member of it.
   */
  async function findSession(organizationId: string, sessionId: string, userId: string) {
    if (!isUuid(sessionId)) return undefined;
    const [row] = await db
      .select({ session: planningSessions, role: members.role })
      .from(planningSessions)
      .innerJoin(
        members,
        and(
          eq(members.organizationId, planningSessions.organizationId),
          eq(members.userId, userId),
        ),
      )
      .where(
        and(
          eq(planningSessions.id, sessionId),
          eq(planningSessions.organizationId, organizationId),
        ),
      );
    if (!row) return undefined;
    const orgCrypto = await getOrgCrypto(organizationId);
    return { ...row, session: planningSessionsCodec.decrypt(orgCrypto, row.session) };
  }

  /**
   * The session, if the viewer may see it. A guest sees only the session they
   * joined, and only while they are still allowed in it.
   */
  async function findSessionFor(viewer: Viewer, sessionId: string) {
    if (viewer.guestSession === null) {
      return findSession(viewer.organizationId, sessionId, viewer.id);
    }
    if (sessionId !== viewer.guestSession || !(await findGuest({ id: viewer.id }))) {
      return undefined;
    }
    const [session] = await db
      .select()
      .from(planningSessions)
      .where(
        and(
          eq(planningSessions.id, sessionId),
          eq(planningSessions.organizationId, viewer.organizationId),
        ),
      );
    if (!session) return undefined;
    const orgCrypto = await getOrgCrypto(viewer.organizationId);
    return { session: planningSessionsCodec.decrypt(orgCrypto, session), role: viewer.role };
  }

  /** Whoever started a session can delete it, and so can owners and admins. */
  const canDelete = (session: Session, userId: string, role: string) =>
    session.createdBy === userId || role === 'owner' || role === 'admin';

  const isAdmin = (role: string) => role === 'owner' || role === 'admin';

  /**
   * Whether `userId` may reveal votes, vote again, save an estimate, choose
   * the next story and remove stories. In a session that is not facilitated,
   * anyone can. This is the one place the rule lives, so that other meetings
   * can use it later.
   */
  const canFacilitate = (session: Session, userId: string) =>
    !session.facilitated || session.facilitatorId === userId;

  const storiesOf = async (sessionId: string) => {
    const rows = await db
      .select()
      .from(planningStories)
      .where(eq(planningStories.sessionId, sessionId))
      .orderBy(asc(planningStories.position), asc(planningStories.createdAt), asc(planningStories.id));
    if (rows.length === 0) return rows;
    const orgCrypto = await getOrgCrypto(rows[0]!.organizationId);
    return planningStoriesCodec.decryptAll(orgCrypto, rows);
  };

  /** Whether the facilitator of a facilitated session chose not to vote, the way it was done before observers. */
  const facilitatorSitsOut = (session: Session) => session.facilitated && !session.facilitatorVotes;

  /**
   * Who in the session watches without voting, by member or guest id: those
   * who chose to, and a host who chose not to vote. Everyone else votes.
   */
  async function observersOf(session: Session) {
    const rows = await db
      .select({ userId: planningObservers.userId, guestId: planningObservers.guestId })
      .from(planningObservers)
      .where(eq(planningObservers.sessionId, session.id));
    const ids = new Set(rows.flatMap((row) => row.userId ?? row.guestId ?? []));
    if (facilitatorSitsOut(session) && session.facilitatorId) ids.add(session.facilitatorId);
    return ids;
  }

  /** Who `personId` is in the session: a member of its organisation or one of its guests. */
  async function personIn(
    session: Session,
    personId: string,
  ): Promise<{ userId: string } | { guestId: string }> {
    const [guest] = await db
      .select({ id: planningGuests.id })
      .from(planningGuests)
      .where(and(eq(planningGuests.id, personId), eq(planningGuests.sessionId, session.id)));
    if (guest) return { guestId: guest.id };
    const [member] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, session.organizationId), eq(members.userId, personId)));
    return member ? { userId: member.userId } : fail(404, 'That person is not in this session.');
  }

  /**
   * Takes back the votes someone has cast who no longer votes: theirs on
   * every story of the session not yet revealed, whether it is the current
   * one, one the session moved away from before revealing it, or, while it is
   * async, any of its stories. A vote already revealed stays, as votes cannot
   * be changed after the reveal: it is part of that round's result.
   */
  async function takeBackVotes(session: Session, person: { userId: string } | { guestId: string }) {
    await db.delete(planningVotes).where(
      and(
        'userId' in person
          ? eq(planningVotes.userId, person.userId)
          : eq(planningVotes.guestId, person.guestId),
        inArray(
          planningVotes.storyId,
          db
            .select({ id: planningStories.id })
            .from(planningStories)
            .where(and(eq(planningStories.sessionId, session.id), isNull(planningStories.revealedAt))),
        ),
      ),
    );
    await deleteUnrevealedConfidenceBallotsForPlanningPerson(session.id, person);
  }

  /**
   * What the viewer may see of a session that was started as async, or null for
   * a live one. While it is open that is their own votes and progress, and for
   * those who run the session how far each person has got, never their votes.
   * Once revealed, it is every story's votes, for the spread of each.
   */
  async function asyncStateOf(
    viewer: Viewer,
    session: Session,
    role: string,
    stories: Story[],
  ): Promise<PlanningAsyncState | null> {
    if (!session.asyncEndsAt) return null;
    const open = isAsyncOpen(session);
    const guest = viewer.guestSession !== null;
    const runs = !guest && canFacilitate(session, viewer.id);
    const state: PlanningAsyncState = {
      endsAt: session.asyncEndsAt.toISOString(),
      revealedAt: session.asyncRevealedAt?.toISOString() ?? null,
      open,
      mine: null,
      people: null,
      canSwitchToLive: open && runs,
      myVotes: {},
      nextStoryId: null,
      results: {},
      agreed: 0,
    };

    if (open) {
      const mine = guest
        ? []
        : await db
            .select({ storyId: planningVotes.storyId, value: planningVotes.value })
            .from(planningVotes)
            .innerJoin(planningStories, eq(planningStories.id, planningVotes.storyId))
            .where(
              and(eq(planningStories.sessionId, session.id), eq(planningVotes.userId, viewer.id)),
            );
      state.myVotes = Object.fromEntries(mine.map((vote) => [vote.storyId, vote.value]));
      state.nextStoryId = stories.find((story) => !(story.id in state.myVotes))?.id ?? null;
      if (!guest) {
        const progress = await planningProgress(session);
        const own = progress.find((person) => person.userId === viewer.id);
        state.mine = own ? { done: own.done, total: own.total, finished: own.finished } : null;
        if (session.facilitatorId === viewer.id || isAdmin(role)) {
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

    const revealedStories = stories.filter((story) => story.revealedAt);
    if (revealedStories.length === 0) return state;
    const orgCrypto = await getOrgCrypto(session.organizationId);
    const rawCast = await db
      .select({
        storyId: planningVotes.storyId,
        userId: planningVotes.userId,
        guestId: planningVotes.guestId,
        userName: users.name,
        guestName: planningGuests.name,
        value: planningVotes.value,
      })
      .from(planningVotes)
      .leftJoin(users, eq(users.id, planningVotes.userId))
      .leftJoin(planningGuests, eq(planningGuests.id, planningVotes.guestId))
      .where(
        inArray(
          planningVotes.storyId,
          revealedStories.map((story) => story.id),
        ),
      );
    const cast = rawCast
      .map((vote) => ({
        storyId: vote.storyId,
        userId: vote.userId,
        guestId: vote.guestId,
        name:
          vote.userName ??
          (vote.guestName !== null ? planningGuestsCodec.decrypt(orgCrypto, { name: vote.guestName }).name : null) ??
          'Former member',
        value: vote.value,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const [index, vote] of cast.entries()) {
      (state.results[vote.storyId] ??= []).push({
        userId: vote.userId ?? vote.guestId ?? `former-member-${index}`,
        name: vote.name,
        guest: vote.guestId !== null,
        value: vote.value,
      });
    }
    if (runs) {
      state.agreed = stories.filter(
        (story) =>
          story.estimate === null &&
          agreedCard(
            (state.results[story.id] ?? []).map((vote) => vote.value),
            session.cards,
          ) !== null,
      ).length;
    }
    return state;
  }

  /** What `viewerId` is allowed to see of the session right now. */
  async function loadState(viewer: Viewer, sessionId: string): Promise<PlanningState | undefined> {
    const found = await findSessionFor(viewer, sessionId);
    if (!found) return undefined;
    const { session, role } = found;
    const { organizationId, id: viewerId } = viewer;
    const guest = viewer.guestSession !== null;
    // Only those who may manage the link are given its secret.
    const canManageGuests = !guest && canDelete(session, viewerId, role);
    const [organisation] = await db
      .select({ guestLinksAllowed: organisations.guestLinksAllowed })
      .from(organisations)
      .where(eq(organisations.id, organizationId));

    const stories = await storiesOf(session.id);
    const observers = await observersOf(session);
    const writeBack = await estimateWriteBackModes(organizationId);
    const current = stories.find((story) => story.id === session.currentStoryId);
    const revealed = Boolean(current?.revealedAt);
    // While a session is async, each person votes on their own and nobody sees
    // anyone else's vote, or even who has voted, so there is nothing to list here.
    const asyncOpen = isAsyncOpen(session);
    const listed = asyncOpen ? undefined : current;
    const orgCrypto = await getOrgCrypto(organizationId);
    const rawVotes = listed
      ? await db
          .select({
            userId: planningVotes.userId,
            guestId: planningVotes.guestId,
            userName: users.name,
            guestName: planningGuests.name,
            value: planningVotes.value,
          })
          .from(planningVotes)
          .leftJoin(users, eq(users.id, planningVotes.userId))
          .leftJoin(planningGuests, eq(planningGuests.id, planningVotes.guestId))
          .where(eq(planningVotes.storyId, listed.id))
      : [];
    const votes = rawVotes
      .map((vote) => ({
        userId: vote.userId,
        guestId: vote.guestId,
        name:
          vote.userName ??
          (vote.guestName !== null ? planningGuestsCodec.decrypt(orgCrypto, { name: vote.guestName }).name : null) ??
          'Former member',
        value: vote.value,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // A guest's id stands in for a user id in what people see; `guest` tells them apart.
    const here = presence.list(channelFor(organizationId, session.id));
    const guestIds = new Set(
      here.length === 0
        ? []
        : (
            await db
              .select({ id: planningGuests.id })
              .from(planningGuests)
              .where(
                inArray(
                  planningGuests.id,
                  here.map((person) => person.userId),
                ),
              )
          ).map((row) => row.id),
    );

    return {
      id: session.id,
      name: session.name,
      archived: session.archivedAt !== null,
      async: await asyncStateOf(viewer, session, role, stories),
      viewerId,
      viewerIsGuest: guest,
      canDelete: !guest && canDelete(session, viewerId, role),
      canManageGuests,
      guestLinksAllowed: organisation?.guestLinksAllowed ?? true,
      guestLink: canManageGuests ? session.guestLink : null,
      guestLinkExpiresAt:
        canManageGuests && session.guestLink ? (session.guestLinkExpiresAt?.toISOString() ?? null) : null,
      cards: session.cards,
      facilitated: session.facilitated,
      facilitatorId: session.facilitatorId,
      // A facilitator who chose to watch does not vote either way.
      facilitatorVotes: session.facilitatorVotes && !(session.facilitatorId && observers.has(session.facilitatorId)),
      canFacilitate: !guest && canFacilitate(session, viewerId),
      canTakeOver: isAdmin(role) && session.facilitatorId !== viewerId,
      participants: here.map((person) => ({ ...person, guest: guestIds.has(person.userId) })),
      observers: [...observers],
      estimateWriteBack: Object.fromEntries(
        TRACKERS.flatMap((provider) => {
          const mode = writeBack[provider];
          return mode && mode !== 'off' ? [[provider, mode]] : [];
        }),
      ),
      canSendEstimates: !guest && canFacilitate(session, viewerId),
      stories: stories.map(
        ({ id, title, estimate, source, externalKey, externalUrl, estimateSentAt, estimateError }) => ({
          id,
          title,
          estimate,
          source: source as TrackerProvider | null,
          externalKey,
          externalUrl,
          estimateSentAt: estimateSentAt?.toISOString() ?? null,
          estimateError,
        }),
      ),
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
      revealed,
      // A vote with neither is from someone who has since deleted their account.
      votes: votes.map(({ userId, guestId, name, value }, index) => ({
        userId: userId ?? guestId ?? `former-member-${index}`,
        name,
        guest: guestId !== null,
        // Votes stay secret until revealed, except that you can see your own.
        value: revealed || (userId ?? guestId) === viewerId ? value : null,
      })),
      confidenceVote: await loadConfidenceVotePreview({ planningSessionId: session.id }),
    };
  }

  /**
   * Runs `work` while holding the session's row, so that people adding or
   * moving stories at the same moment take turns and each change is made to
   * the list as the one before left it.
   */
  const withStoryLock = <T>(sessionId: string, work: (tx: Tx) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx
        .select({ id: planningSessions.id })
        .from(planningSessions)
        .where(eq(planningSessions.id, sessionId))
        .for('update');
      return work(tx);
    });

  /** The position that puts a story after all those already in the session. */
  async function nextPosition(tx: Tx, sessionId: string) {
    const [last] = await tx
      .select({ position: sql<number>`coalesce(max(${planningStories.position}), -1)` })
      .from(planningStories)
      .where(eq(planningStories.sessionId, sessionId));
    return Number(last?.position ?? -1) + 1;
  }

  /** Makes the first story without an estimate the current one, if there is one. */
  async function moveToNextStory(sessionId: string) {
    const next = (await storiesOf(sessionId)).find((story) => story.estimate === null);
    await db
      .update(planningSessions)
      .set({ currentStoryId: next?.id ?? null })
      .where(eq(planningSessions.id, sessionId));
  }

  /** The id of the story being estimated, or a 409 if there is none. */
  const currentStoryId = (session: Session) =>
    session.currentStoryId ?? fail(409, 'No story is being estimated.');

  // The sessions in use, or with `?archived=true` the archived ones.
  // `?team=` limits them to one team's, or with `mine` to those of the person's teams.
  app.get<{ Querystring: { archived?: string; team?: string } }>('/api/planning/sessions', async (request) => {
    const [rows, orgCrypto] = await Promise.all([
      db
        .select({
          id: planningSessions.id,
          name: planningSessions.name,
          createdAt: planningSessions.createdAt,
          archivedAt: planningSessions.archivedAt,
          teamId: planningSessions.teamId,
          asyncEndsAt: planningSessions.asyncEndsAt,
          asyncRevealedAt: planningSessions.asyncRevealedAt,
        })
        .from(planningSessions)
        .where(
          and(
            eq(planningSessions.organizationId, request.org!.organizationId),
            request.query.archived === 'true'
              ? isNotNull(planningSessions.archivedAt)
              : isNull(planningSessions.archivedAt),
            teamFilter(
              planningSessions.teamId,
              request.org!.organizationId,
              request.org!.user.id,
              request.query.team,
            ),
          ),
        )
        .orderBy(desc(planningSessions.archivedAt), desc(planningSessions.createdAt)),
      getOrgCrypto(request.org!.organizationId),
    ]);
    return planningSessionsCodec.decryptAll(orgCrypto, rows);
  });

  // The cards new sessions start with: the organisation's, or those of the team named by `?team=`.
  app.get<{ Querystring: { team?: string } }>('/api/planning/default-cards', async (request) => {
    const { organizationId } = request.org!;
    const teamId = request.query.team ? await chosenTeam(organizationId, { teamId: request.query.team }) : null;
    return { cards: (await meetingDefaults(organizationId, teamId)).cards };
  });

  app.put('/api/planning/default-cards', async (request, reply) => {
    const { organizationId, role } = request.org!;
    if (role !== 'owner' && role !== 'admin') {
      fail(403, 'Only an owner or admin can choose the cards new sessions start with.');
    }
    const body = changeCardsSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Those cards cannot be used.');
    await db
      .update(organisations)
      .set({ defaultCards: body.data.cards })
      .where(eq(organisations.id, organizationId));
    return reply.code(204).send();
  });

  app.post('/api/planning/sessions', async (request) => {
    const body = createSessionSchema.safeParse(request.body);
    if (!body.success) fail(400, 'A session needs a name.');
    const { user, organizationId } = request.org!;
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const teamId = await chosenTeam(organizationId, request.body);
    const asyncEndsAt = endTimeFrom(request.body);
    const orgCrypto = await getOrgCrypto(organizationId);
    const [session] = await db
      .insert(planningSessions)
      .values(
        planningSessionsCodec.encrypt(orgCrypto, {
          organizationId,
          name: body.data.name,
          asyncEndsAt,
          cards: body.data.cards ?? (await meetingDefaults(organizationId, teamId)).cards,
          teamId,
          createdBy: user.id,
          facilitatorId: user.id,
        }),
      )
      .returning({ id: planningSessions.id });
    await emit(organizationId, 'meeting.created', () =>
      meetingPayload(organizationId, 'planning', session!.id),
    );
    return session;
  });

  app.get<{ Params: { id: string } }>(
    '/api/planning/sessions/:id',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request) =>
      (await loadState(viewerOf(request), request.params.id)) ?? fail(404, 'Session not found.'),
  );

  /**
   * The summary of a session, for anyone who may see the session. The votes
   * shown are the revealed ones of each story's final round, which stay in
   * place until the story is voted on again.
   */
  async function loadSummary(
    organizationId: string,
    sessionId: string,
    userId: string,
    templates: SummaryTemplates,
  ) {
    const { session } =
      (await findSession(organizationId, sessionId, userId)) ?? fail(404, 'Session not found.');
    const [stories, votes, confidenceVote] = await Promise.all([
      storiesOf(session.id),
      db
        .select({ storyId: planningVotes.storyId, value: planningVotes.value })
        .from(planningVotes)
        .innerJoin(planningStories, eq(planningStories.id, planningVotes.storyId))
        .where(eq(planningStories.sessionId, session.id)),
      loadConfidenceVoteSummaryData({ planningSessionId: session.id }),
    ]);
    return summarise(
      session.name,
      session.cards,
      stories.map((story) => ({
        title: story.title,
        source: story.source as TrackerProvider | null,
        key: story.externalKey,
        url: story.externalUrl,
        estimate: story.estimate,
        revotes: story.revotes,
        revealed: story.revealedAt !== null,
        votes:
          story.revealedAt === null
            ? []
            : votes.filter((vote) => vote.storyId === story.id).map((vote) => vote.value),
      })),
      templates,
      confidenceVote,
    );
  }

  app.get<{ Params: { id: string } }>('/api/planning/sessions/:id/summary', async (request) => {
    const { user, organizationId } = request.org!;
    return loadSummary(organizationId, request.params.id, user.id, await requestTemplates(request));
  });

  app.get<{ Params: { id: string } }>('/api/planning/sessions/:id/summary.md', async (request, reply) => {
    const { user, organizationId } = request.org!;
    const templates = await requestTemplates(request);
    const summary = await loadSummary(organizationId, request.params.id, user.id, templates);
    const file =
      summary.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'session';
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', attachment(`${file}-estimates.md`))
      .send(summaryMarkdown(summary.name, summary.rows, summary.total, templates, summary.confidenceVote ?? null));
  });

  app.get<{ Params: { id: string } }>(
    '/api/planning/sessions/:id/summary.csv',
    async (request, reply) => {
      const { user, organizationId } = request.org!;
      const templates = await requestTemplates(request);
      const summary = await loadSummary(organizationId, request.params.id, user.id, templates);
      // The file name is the session's name with anything odd taken out.
      const file =
        summary.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'session';
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file}-estimates.csv"`)
        .send(summaryCsv(summary.rows, templates));
    },
  );

  /**
   * Registers something people can do in a session. It checks the session and
   * the request body, runs `handler`, then tells everyone who has the session
   * open that it changed. If `handler` resolves with something, that is the
   * response. An archived session is read-only, so actions are refused on it
   * unless they are marked `whileArchived`. In a facilitated session, actions
   * marked `facilitatorOnly` are refused for everyone but the facilitator.
   * Only actions marked `guestsAllowed` can be used by a guest of the session.
   */
  function action<Body>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<Body>,
    handler: (context: {
      session: Session;
      body: Body;
      /** The member's user id, or for a guest their guest id. */
      userId: string;
      /** Whether the person is a guest of the session rather than a member. */
      guest: boolean;
      role: string;
      storyId: string | undefined;
    }) => Promise<unknown>,
    { whileArchived = false, facilitatorOnly = false, guestsAllowed = false } = {},
  ) {
    app.route<{ Params: { id: string; storyId?: string } }>({
      method,
      url: `/api/planning/sessions/:id${path}`,
      config: { guestsAllowed } satisfies GuestsConfig,
      async handler(request, reply) {
        const viewer = viewerOf(request);
        const { session, role } =
          (await findSessionFor(viewer, request.params.id)) ?? fail(404, 'Session not found.');
        if (session.archivedAt && !whileArchived) {
          fail(409, 'This session is archived. Restore it to make changes.');
        }
        if (facilitatorOnly && !canFacilitate(session, viewer.id)) {
          fail(403, 'Only the host can do that.');
        }
        const body = schema.safeParse(request.body ?? {});
        if (!body.success) fail(400, 'Invalid request.');

        const result = await handler({
          session,
          body: body.data,
          userId: viewer.id,
          guest: viewer.guestSession !== null,
          role,
          storyId: request.params.storyId,
        });
        pubsub.publish(channelFor(viewer.organizationId, session.id), 'changed');
        return result === undefined ? reply.code(204).send() : result;
      },
    });
  }

  const nothing = z.object({});

  action('POST', '/name', renameSessionSchema, async ({ session, body }) => {
    const orgCrypto = await getOrgCrypto(session.organizationId);
    await db
      .update(planningSessions)
      .set(planningSessionsCodec.encrypt(orgCrypto, { name: body.name }))
      .where(eq(planningSessions.id, session.id));
  });

  // Anyone who can rename a session can move it to another team, or to the whole organisation.
  action('POST', '/team', meetingTeamSchema, async ({ session, body }) => {
    const teamId = await chosenTeam(session.organizationId, body);
    await db
      .update(planningSessions)
      .set({ teamId })
      .where(eq(planningSessions.id, session.id));
    await syncConfidenceVoteTeamForPlanning(session.id, teamId);
  });

  // Changing the cards mid-vote would leave votes that are not on them, so it
  // is only allowed before anyone has voted on the story being estimated.
  action('POST', '/cards', changeCardsSchema, async ({ session, body }) => {
    if (isAsyncOpen(session)) {
      const voted = await db.$count(
        planningVotes,
        inArray(
          planningVotes.storyId,
          db.select({ id: planningStories.id }).from(planningStories).where(eq(planningStories.sessionId, session.id)),
        ),
      );
      if (voted > 0) fail(409, 'The cards can only be changed before anyone votes.');
    } else if (session.currentStoryId) {
      const voted = await db.$count(
        planningVotes,
        eq(planningVotes.storyId, session.currentStoryId),
      );
      if (voted > 0) {
        fail(409, 'The cards can only be changed before anyone votes on the current story.');
      }
    }
    await db
      .update(planningSessions)
      .set({ cards: body.cards })
      .where(eq(planningSessions.id, session.id));
  });

  // The facilitator or an owner or admin can turn facilitation on or off.
  action('POST', '/facilitated', facilitatedSchema, async ({ session, body, userId, role }) => {
    if (session.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    await db
      .update(planningSessions)
      .set({ facilitated: body.facilitated })
      .where(eq(planningSessions.id, session.id));
  });

  // Hands the role to someone else in the organisation. An owner or admin can
  // do this too, which is how they take it over when the facilitator has left.
  // The new facilitator chooses afresh whether they vote.
  action('POST', '/facilitator', facilitatorSchema, async ({ session, body, userId, role }) => {
    if (session.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    const [person] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(
        and(
          eq(members.organizationId, session.organizationId),
          eq(members.userId, body.userId),
        ),
      );
    if (!person) fail(404, 'That person is not in this organisation.');
    await db
      .update(planningSessions)
      .set({ facilitatorId: person.userId, facilitatorVotes: true })
      .where(eq(planningSessions.id, session.id));
  });

  // Whether the facilitator votes too. Choosing not to takes back a vote
  // they have already cast on the current story. It is the host's own way to
  // be an observer, so choosing to vote also ends watching by role.
  action(
    'POST',
    '/facilitator-votes',
    facilitatorVotesSchema,
    async ({ session, body, userId }) => {
      if (session.facilitatorId !== userId) fail(403, 'Only the host can do that.');
      await db
        .update(planningSessions)
        .set({ facilitatorVotes: body.votes })
        .where(eq(planningSessions.id, session.id));
      if (body.votes) {
        await db
          .delete(planningObservers)
          .where(and(eq(planningObservers.sessionId, session.id), eq(planningObservers.userId, userId)));
      } else {
        await takeBackVotes(session, { userId });
      }
    },
  );

  // Whether someone votes or only watches. Anyone in the session, guests too,
  // chooses for themselves; whoever runs the session can choose for anyone in
  // it. Watching takes back the votes they have cast, as the host's not voting does.
  action(
    'POST',
    '/role',
    planningRoleSchema,
    async ({ session, body, userId, guest }) => {
      const personId = body.personId ?? userId;
      if (personId !== userId && (guest || !canFacilitate(session, userId))) {
        fail(403, 'Only the host can do that.');
      }
      const person = await personIn(session, personId);
      if (body.role === 'observer') {
        await db
          .insert(planningObservers)
          .values({ organizationId: session.organizationId, sessionId: session.id, ...person })
          .onConflictDoNothing();
        await takeBackVotes(session, person);
        return;
      }
      await db
        .delete(planningObservers)
        .where(
          and(
            eq(planningObservers.sessionId, session.id),
            'userId' in person
              ? eq(planningObservers.userId, person.userId)
              : eq(planningObservers.guestId, person.guestId),
          ),
        );
      // A host who chose not to vote votes again too: there is one way to be an observer.
      if ('userId' in person && session.facilitatorId === person.userId && !session.facilitatorVotes) {
        await db
          .update(planningSessions)
          .set({ facilitatorVotes: true })
          .where(eq(planningSessions.id, session.id));
      }
    },
    { guestsAllowed: true },
  );

  action('POST', '/archive', nothing, async ({ session }) => {
    await db
      .update(planningSessions)
      .set({ archivedAt: new Date() })
      .where(eq(planningSessions.id, session.id));
    await emit(session.organizationId, 'meeting.archived', () =>
      meetingPayload(session.organizationId, 'planning', session.id),
    );
  });

  action(
    'POST',
    '/restore',
    nothing,
    async ({ session }) => {
      await db
        .update(planningSessions)
        .set({ archivedAt: null })
        .where(eq(planningSessions.id, session.id));
    },
    { whileArchived: true },
  );

  // Deleting takes the session's stories and votes with it. Everyone who has
  // it open is told, so their page can say so.
  app.delete<{ Params: { id: string } }>('/api/planning/sessions/:id', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { session } =
      (await findSession(organizationId, request.params.id, user.id)) ??
      fail(404, 'Session not found.');
    if (!canDelete(session, user.id, role)) {
      fail(403, 'Only whoever started the session, an owner or an admin can delete it.');
    }
    await db.delete(planningSessions).where(eq(planningSessions.id, session.id));
    pubsub.publish(channelFor(organizationId, session.id), 'deleted');
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'meeting.deleted',
      targetType: 'meeting',
      targetId: session.id,
      metadata: { meetingType: 'planning', name: session.name, teamId: session.teamId },
    });
    return reply.code(204).send();
  });

  action('POST', '/stories', addStorySchema, async ({ session, body }) => {
    await checkStoryQuota(session.organizationId, app.limits.storiesPerOrganisation);
    const orgCrypto = await getOrgCrypto(session.organizationId);
    await withStoryLock(session.id, async (tx) => {
      await tx.insert(planningStories).values(
        planningStoriesCodec.encrypt(orgCrypto, {
          organizationId: session.organizationId,
          sessionId: session.id,
          title: body.title,
          description: body.description || null,
          position: await nextPosition(tx, session.id),
        }),
      );
    });
    // Start estimating straight away if nothing else is in progress.
    if (!session.currentStoryId) await moveToNextStory(session.id);
  });

  // Adds a list of stories at once, in the order given. Blank titles are skipped.
  action('POST', '/stories/bulk', addStoriesSchema, async ({ session, body }) => {
    const titles = body.titles.map((title) => title.trim()).filter(Boolean);
    if (titles.length === 0) fail(400, 'Add at least one story title.');
    if (titles.length > MAX_BULK_STORIES) {
      fail(400, `Add at most ${MAX_BULK_STORIES} stories at a time.`);
    }
    if (titles.some((title) => [...title].length > 200)) {
      fail(400, 'Keep each story title to 200 characters or fewer.');
    }
    await checkStoryQuota(session.organizationId, app.limits.storiesPerOrganisation, titles.length);
    const orgCrypto = await getOrgCrypto(session.organizationId);
    await withStoryLock(session.id, async (tx) => {
      const first = await nextPosition(tx, session.id);
      await tx.insert(planningStories).values(
        titles.map((title, index) =>
          planningStoriesCodec.encrypt(orgCrypto, {
            organizationId: session.organizationId,
            sessionId: session.id,
            title,
            position: first + index,
          }),
        ),
      );
    });
    if (!session.currentStoryId) await moveToNextStory(session.id);
  });

  // Adds issues from a connected tracker as stories. Only the ids come from
  // the browser; titles and links are fetched from the tracker itself, so a
  // story marked as imported always shows what the tracker really says.
  action('POST', '/import', importStoriesSchema, async ({ session, body, userId }) => {
    // Asks the tracker, as its routes do (see trackers/index.ts).
    await enforce(app.limits.trackerRequests, userId);
    const tracker =
      (await connectedTracker(session.organizationId, body.provider)) ??
      fail(409, 'That tracker is not connected.');
    const issues = await usingTracker(body.provider, () => tracker.getIssues(body.issueIds));
    if (issues.length === 0) fail(404, 'Those issues could not be found.');
    await checkStoryQuota(session.organizationId, app.limits.storiesPerOrganisation, issues.length);
    // Keep the order they were asked for in, after the stories already there.
    issues.sort((a, b) => body.issueIds.indexOf(a.id) - body.issueIds.indexOf(b.id));

    const orgCrypto = await getOrgCrypto(session.organizationId);
    await withStoryLock(session.id, async (tx) => {
      const first = await nextPosition(tx, session.id);
      await tx
        .insert(planningStories)
        .values(
          issues.map((issue, index) =>
            planningStoriesCodec.encrypt(orgCrypto, {
              ...fromIssue(issue),
              position: first + index,
              organizationId: session.organizationId,
              sessionId: session.id,
              source: body.provider,
              externalId: issue.id,
            }),
          ),
        )
        // Issues that are already in the session are left as they are.
        .onConflictDoNothing();
    });
    if (!session.currentStoryId) await moveToNextStory(session.id);
  });

  /** A story in the session, or a 404. */
  async function storyIn(session: Session, storyId = '') {
    if (!isUuid(storyId)) fail(404, 'Story not found.');
    const [story] = await db
      .select()
      .from(planningStories)
      .where(and(eq(planningStories.id, storyId), eq(planningStories.sessionId, session.id)));
    if (!story) fail(404, 'Story not found.');
    const orgCrypto = await getOrgCrypto(session.organizationId);
    return planningStoriesCodec.decrypt(orgCrypto, story);
  }

  // Fixes a story's title. An imported story keeps its link to the tracker, and
  // its title is replaced again by the next refresh, as it always was.
  action(
    'POST',
    '/stories/:storyId/title',
    renameStorySchema,
    async ({ session, storyId, body }) => {
      const story = await storyIn(session, storyId);
      const orgCrypto = await getOrgCrypto(session.organizationId);
      await db
        .update(planningStories)
        .set(planningStoriesCodec.encrypt(orgCrypto, { title: body.title }))
        .where(eq(planningStories.id, story.id));
    },
    { facilitatorOnly: true },
  );

  // Lists the reference (anchor) stories relevant to this planning session:
  // the session's team's references, falling back to the organisation's.
  // Guests in the session can read them while voting too.
  app.get<{ Params: { id: string } }>(
    '/api/planning/sessions/:id/reference-stories',
    { config: { guestsAllowed: true } satisfies GuestsConfig },
    async (request): Promise<ReferenceStoriesInfo> => {
      const viewer = viewerOf(request);
      const found =
        (await findSessionFor(viewer, request.params.id)) ?? fail(404, 'Session not found.');
      const { session, role } = found;
      const { stories, inherited } = await listReferenceStories(
        session.organizationId,
        session.teamId,
        { fallback: true },
      );
      const canManage =
        viewer.guestSession === null &&
        (await canManageReferenceStories(session.organizationId, session.teamId, viewer.id, role));
      return { stories, canManage, inherited };
    },
  );

  // Pins an already-estimated story from this session as a reference story for
  // its team (or for the organisation if the session has no team).
  app.post<{ Params: { id: string; storyId: string } }>(
    '/api/planning/sessions/:id/stories/:storyId/pin-reference',
    async (request): Promise<ReferenceStory> => {
      const { user, organizationId, role } = request.org!;
      const found =
        (await findSession(organizationId, request.params.id, user.id)) ??
        fail(404, 'Session not found.');
      const { session } = found;
      if (!(await canManageReferenceStories(organizationId, session.teamId, user.id, role))) {
        fail(403, 'Only an owner, an admin or a team admin can pin reference stories.');
      }
      const story = await storyIn(session, request.params.storyId);
      if (!story.estimate) {
        fail(409, 'Agree an estimate for this story before pinning it as a reference.');
      }
      const parsed = pinReferenceStorySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        fail(400, parsed.error.issues[0]?.message ?? 'Invalid request.');
      }
      const created = await insertReferenceStory({
        organizationId,
        teamId: session.teamId,
        cardValue: story.estimate,
        title: story.title,
        notes: parsed.data.notes ?? '',
        issueKey: story.externalKey,
        issueUrl: story.externalUrl,
        createdBy: user.id,
      });
      pubsub.publish(channelFor(organizationId, session.id), 'changed');
      return created;
    },
  );

  // Moves a story up or down a place, or in front of another story. The move
  // is worked out on the list as it is when the request is handled, so two
  // people moving stories at once both get what they asked for, one after the
  // other. The whole list is then numbered afresh, which also settles stories
  // that shared a position.
  action(
    'POST',
    '/stories/:storyId/move',
    moveStorySchema,
    async ({ session, storyId, body }) => {
      const moving = (await storyIn(session, storyId)).id;
      await withStoryLock(session.id, async (tx) => {
        const ids = (
          await tx
            .select({ id: planningStories.id })
            .from(planningStories)
            .where(eq(planningStories.sessionId, session.id))
            .orderBy(
              asc(planningStories.position),
              asc(planningStories.createdAt),
              asc(planningStories.id),
            )
        ).map((story) => story.id);
        const from = ids.indexOf(moving);
        // Removed by someone else a moment ago.
        if (from === -1) fail(404, 'Story not found.');
        ids.splice(from, 1);
        if ('direction' in body) {
          const to = from + (body.direction === 'up' ? -1 : 1);
          ids.splice(Math.max(0, Math.min(ids.length, to)), 0, moving);
        } else if (body.beforeId === null) {
          ids.push(moving);
        } else {
          // In front of itself is where it already is.
          const before = body.beforeId === moving ? from : ids.indexOf(body.beforeId);
          if (before === -1) fail(404, 'Story not found.');
          ids.splice(before, 0, moving);
        }
        for (const [position, id] of ids.entries()) {
          await tx
            .update(planningStories)
            .set({ position })
            .where(and(eq(planningStories.id, id), ne(planningStories.position, position)));
        }
      });
    },
    { facilitatorOnly: true },
  );

  // Moves on to the next story without an estimate after the current one,
  // starting again from the top of the list when there are none after it.
  action(
    'POST',
    '/next-story',
    nothing,
    async ({ session }) => {
      const stories = await storiesOf(session.id);
      const at = stories.findIndex((story) => story.id === session.currentStoryId);
      const next = [...stories.slice(at + 1), ...stories.slice(0, Math.max(at, 0))].find(
        (story) => story.estimate === null && story.id !== session.currentStoryId,
      );
      if (!next) fail(409, 'There is no other story without an estimate.');
      await db
        .update(planningSessions)
        .set({ currentStoryId: next.id })
        .where(eq(planningSessions.id, session.id));
    },
    { facilitatorOnly: true },
  );

  // Changes a story's description. An imported story keeps the change until
  // it is sent to its issue (see /send), or the tracker changes it too.
  action(
    'POST',
    '/stories/:storyId/description',
    describeStorySchema,
    async ({ session, storyId, body }) => {
      const story = await storyIn(session, storyId);
      const orgCrypto = await getOrgCrypto(session.organizationId);
      await db
        .update(planningStories)
        .set(planningStoriesCodec.encrypt(orgCrypto, { description: body.description || null }))
        .where(eq(planningStories.id, story.id));
    },
  );

  // Changes a story's labels, the whole list at once. A Linear story's have to
  // be its team's, which sending checks; GET .../labels lists them.
  action(
    'POST',
    '/stories/:storyId/labels',
    storyLabelsSchema,
    async ({ session, storyId, body }) => {
      const story = await storyIn(session, storyId);
      const orgCrypto = await getOrgCrypto(session.organizationId);
      await db
        .update(planningStories)
        .set(planningStoriesCodec.encrypt(orgCrypto, { labels: cleanLabels(body.labels) }))
        .where(eq(planningStories.id, story.id));
    },
  );

  /**
   * Fetches the latest title and details of imported stories from their
   * trackers. Estimates and votes are never touched. A tracker that fails is
   * reported in the result rather than failing the whole refresh.
   */
  async function refresh(session: Session, stories: Story[]): Promise<RefreshResult> {
    const result: RefreshResult = { updated: 0, missing: [], failed: [] };
    const orgCrypto = await getOrgCrypto(session.organizationId);
    for (const provider of TRACKERS) {
      const imported = stories.filter((story) => story.source === provider && story.externalId);
      if (imported.length === 0) continue;
      try {
        const tracker = await connectedTracker(session.organizationId, provider);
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
              .update(planningStories)
              .set(planningStoriesCodec.encrypt(orgCrypto, { ...fromIssue(issue), ...refreshedColumns(story, issue) }))
              .where(eq(planningStories.id, story.id));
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

  /**
   * Writes the agreed estimates of imported stories onto their issues. Each
   * story records how it went (sent, or what the tracker said), and a failure
   * never touches the estimate itself. Stories whose tracker is not set to
   * receive estimates, typed-in stories and stories without an estimate are
   * left alone.
   */
  async function sendEstimates(session: Session, stories: Story[]): Promise<SendEstimatesResult> {
    const result: SendEstimatesResult = { sent: 0, failed: 0 };
    const { organizationId } = session;
    const modes = await estimateWriteBackModes(organizationId);
    const trackers = new Map<TrackerProvider, Awaited<ReturnType<typeof connectedTracker>>>();
    for (const story of stories) {
      const { estimate, externalId } = story;
      const provider = TRACKERS.find((candidate) => candidate === story.source);
      if (!provider || estimate === null || !externalId) continue;
      if ((modes[provider] ?? 'off') === 'off') continue;

      let error: string | null = null;
      try {
        if (!trackers.has(provider)) {
          trackers.set(provider, await connectedTracker(organizationId, provider));
        }
        const tracker = trackers.get(provider);
        if (!tracker) throw new TrackerError('invalid', `${trackerNames[provider]} is not connected.`);
        await tracker.setEstimate(
          { id: externalId, key: story.externalKey ?? story.title },
          estimate,
        );
      } catch (failure) {
        if (failure instanceof TrackerError) {
          error =
            failure.kind === 'rejected'
              ? `${trackerNames[provider]} would not let OpenSCRUM change the issue. Check that the connection has write access, or connect it again.`
              : failure.message;
        } else if (failure instanceof Error && 'statusCode' in failure) {
          // `connectedTracker` could not use the saved details.
          error = failure.message;
        } else {
          app.log.warn({ err: failure, provider }, 'Could not send an estimate to the tracker');
          error = `Could not send the estimate to ${trackerNames[provider]}.`;
        }
      }
      // Only if the estimate is still the one that was sent: it may have been changed meanwhile.
      const orgCrypto = await getOrgCrypto(organizationId);
      await db
        .update(planningStories)
        .set(planningStoriesCodec.encrypt(orgCrypto, { estimateSentAt: error ? null : new Date(), estimateError: error }))
        .where(and(eq(planningStories.id, story.id), eq(planningStories.estimate, estimate)));
      if (error) result.failed++;
      else result.sent++;
    }
    return result;
  }

  // Sends every estimate that has not reached its tracker yet, including
  // those that failed before. Whoever may save estimates may send them.
  action(
    'POST',
    '/estimates/send',
    nothing,
    async ({ session }) =>
      sendEstimates(
        session,
        (await storiesOf(session.id)).filter(
          (story) => story.source && story.estimate !== null && !story.estimateSentAt,
        ),
      ),
    { facilitatorOnly: true },
  );

  /** Where a story stands with its tracker, for `viewerId`. */
  async function syncOf(session: Session, story: Story, viewerId: string): Promise<StorySync> {
    const claimed = story.trackerClaimedAt !== null && story.trackerClaimedAt > claimsBefore();
    return {
      source: story.source as TrackerProvider | null,
      externalKey: story.externalKey,
      externalUrl: story.externalUrl,
      unsent: story.source ? pending(story).unsent : [],
      sentAt: story.trackerSentAt?.toISOString() ?? null,
      error: story.trackerError,
      busy: claimed,
      canSend: canFacilitate(session, viewerId),
      targets: await actionTargets(session.organizationId, session.teamId),
      splits: [],
    };
  }

  /**
   * Claims a story to send it or create its issue, so that two requests at
   * once do it once. Resolves with the story as it is now, or undefined if
   * someone else is already on it (or, for `typedIn`, it is no longer typed in).
   */
  async function claim(story: Story, typedIn = false) {
    const [claimed] = await db
      .update(planningStories)
      .set({ trackerClaimedAt: new Date() })
      .where(
        and(
          eq(planningStories.id, story.id),
          typedIn ? isNull(planningStories.source) : undefined,
          or(isNull(planningStories.trackerClaimedAt), lt(planningStories.trackerClaimedAt, claimsBefore())),
        ),
      )
      .returning();
    if (!claimed) return undefined;
    const orgCrypto = await getOrgCrypto(claimed.organizationId);
    return planningStoriesCodec.decrypt(orgCrypto, claimed);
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
          trackerSentAt: new Date(),
          trackerError: null,
        }
      : // Nothing had changed, so nothing was sent.
        { trackerError: null };

  // Where a story stands with its tracker: what would be sent, how the last
  // send went, and where a typed-in story would be created.
  app.get<{ Params: { id: string; storyId: string } }>(
    '/api/planning/sessions/:id/stories/:storyId/tracker',
    async (request): Promise<StorySync> => {
      const viewer = viewerOf(request);
      const { session } = (await findSessionFor(viewer, request.params.id)) ?? fail(404, 'Session not found.');
      return syncOf(session, await storyIn(session, request.params.storyId), viewer.id);
    },
  );

  // The labels the story can be given, for the label picker: those of the
  // issue's Linear team, or Jira's. A typed-in story's come from where it would
  // be created: ?provider= and ?project=, or the default.
  app.get<{ Params: { id: string; storyId: string }; Querystring: { provider?: string; project?: string } }>(
    '/api/planning/sessions/:id/stories/:storyId/labels',
    async (request): Promise<StoryLabelChoices> => {
      const { session } = (await findSessionFor(viewerOf(request), request.params.id)) ?? fail(404, 'Session not found.');
      const story = await storyIn(session, request.params.storyId);
      return labelChoices(session.organizationId, session.teamId, story, request.query);
    },
  );

  // Sends what was changed about an imported story to its issue: its title,
  // description and labels, only those that changed, and only on request. The
  // issue is read again first; if it changed in the tracker since it was last
  // read here, nothing is written and the story says what changed. Whoever
  // may save estimates may send.
  action(
    'POST',
    '/stories/:storyId/send',
    nothing,
    async ({ session, storyId, userId }) => {
      const story = await storyIn(session, storyId);
      const provider = TRACKERS.find((candidate) => candidate === story.source);
      if (!provider || !story.externalId) fail(409, 'Only a story linked to an issue can be sent to it.');
      const tracker = await sendingTracker(session.organizationId, provider);
      const claimed = await claim(story);
      // Someone else is sending it right now.
      if (!claimed) return syncOf(session, await storyIn(session, story.id), userId);
      let columns;
      try {
        columns = sentColumns(await sendStory(tracker, provider, claimed));
      } catch (failure) {
        columns = { trackerError: failed(provider, failure, 'send the story') };
      }
      const orgCrypto = await getOrgCrypto(session.organizationId);
      const [after] = await db
        .update(planningStories)
        .set(planningStoriesCodec.encrypt(orgCrypto, { ...columns, trackerClaimedAt: null }))
        .where(eq(planningStories.id, story.id))
        .returning();
      return syncOf(session, after ? planningStoriesCodec.decrypt(orgCrypto, after) : claimed, userId);
    },
    { facilitatorOnly: true },
  );

  // Creates a typed-in story in a tracker, with its description and labels,
  // and links the story to the new issue as if it had been imported. Where it
  // goes is the request's, or the team's or organisation's default. The story
  // is claimed first, so two requests at once create one issue.
  action(
    'POST',
    '/stories/:storyId/create-issue',
    createInTrackerSchema,
    async ({ session, storyId, body, userId }) => {
      const story = await storyIn(session, storyId);
      if (story.source) fail(409, 'This story is already linked to an issue.');
      const { provider } = body;
      const { tracker, destination } = await creationTarget(session.organizationId, session.teamId, body);
      const claimed = await claim(story, true);
      if (!claimed) return syncOf(session, await storyIn(session, story.id), userId);
      const orgCrypto = await getOrgCrypto(session.organizationId);
      let columns: Partial<typeof planningStories.$inferInsert> = {};
      try {
        const { created } = await createStoryIssue(tracker, destination, claimed);
        // Linked straight away, so that whatever happens next it is never created again.
        await db
          .update(planningStories)
          .set(
            planningStoriesCodec.encrypt(orgCrypto, {
              source: provider,
              externalId: created.id,
              externalKey: created.key,
              externalUrl: created.url.startsWith('https://') ? created.url : null,
              trackerSentAt: new Date(),
              trackerError: null,
            }),
          )
          .where(eq(planningStories.id, story.id));
        const issue = await readBack(tracker, created.id);
        if (issue) {
          columns = { ...seenColumns(issue), syncedDescription: claimed.description, refreshedAt: new Date() };
        }
      } catch (failure) {
        columns = { trackerError: failed(provider, failure, 'create the story') };
      }
      const [after] = await db
        .update(planningStories)
        .set(planningStoriesCodec.encrypt(orgCrypto, { ...columns, trackerClaimedAt: null }))
        .where(eq(planningStories.id, story.id))
        .returning();
      return syncOf(session, after ? planningStoriesCodec.decrypt(orgCrypto, after) : claimed, userId);
    },
    { facilitatorOnly: true },
  );

  action('POST', '/refresh', nothing, async ({ session }) =>
    refresh(session, await storiesOf(session.id)),
  );

  action('POST', '/stories/:storyId/refresh', nothing, async ({ session, storyId }) => {
    const story = await storyIn(session, storyId);
    if (!story.source) fail(409, 'Only a story imported from a tracker can be refreshed.');
    return refresh(session, [story]);
  });

  action(
    'DELETE',
    '/stories/:storyId',
    nothing,
    async ({ session, storyId = '' }) => {
      if (!isUuid(storyId)) fail(404, 'Story not found.');
      await db
        .delete(planningStories)
        .where(and(eq(planningStories.id, storyId), eq(planningStories.sessionId, session.id)));
      if (session.currentStoryId === storyId) await moveToNextStory(session.id);
    },
    { facilitatorOnly: true },
  );

  action(
    'POST',
    '/current-story',
    selectStorySchema,
    async ({ session, body }) => {
      const [story] = await db
        .select({ id: planningStories.id })
        .from(planningStories)
        .where(
          and(eq(planningStories.id, body.storyId), eq(planningStories.sessionId, session.id)),
        );
      if (!story) fail(404, 'Story not found.');
      await db
        .update(planningSessions)
        .set({ currentStoryId: story.id })
        .where(eq(planningSessions.id, session.id));
    },
    { facilitatorOnly: true },
  );

  /** Refuses what only makes sense once a session is live: while it is async, it is done at the end time. */
  const requireLive = (session: Session) => {
    if (isAsyncOpen(session)) {
      fail(409, 'This session is async until its end time. Switch it to live to do that.');
    }
  };

  /** Refuses a vote from someone who watches the session without voting. */
  async function refuseObserver(session: Session, personId: string) {
    if (session.facilitated && session.facilitatorId === personId && !session.facilitatorVotes) {
      fail(409, 'You are facilitating without voting.');
    }
    const watching = await db.$count(
      planningObservers,
      and(
        eq(planningObservers.sessionId, session.id),
        or(eq(planningObservers.userId, personId), eq(planningObservers.guestId, personId)),
      ),
    );
    if (watching > 0) fail(409, 'You are watching without voting.');
  }

  /** Refuses a card the session does not have. */
  const requireCard = (cards: readonly string[], value: string) => {
    if (!cards.includes(value)) fail(400, 'This session does not have that card.');
  };

  // The one thing a guest can do besides watch.
  action(
    'POST',
    '/vote',
    voteSchema,
    async ({ session, body, userId, guest }) => {
    requireLive(session);
    requireCard([...session.cards, ...EXTRA_CARDS], body.value);
    await refuseObserver(session, userId);
    const storyId = currentStoryId(session);
    const [story] = await db
      .select({ revealedAt: planningStories.revealedAt })
      .from(planningStories)
      .where(eq(planningStories.id, storyId));
    if (story?.revealedAt) fail(409, 'The votes have already been revealed.');
    await db
      .insert(planningVotes)
      .values({
        organizationId: session.organizationId,
        storyId,
        ...(guest ? { guestId: userId } : { userId }),
        value: body.value,
      })
      .onConflictDoUpdate({
        target: guest
          ? [planningVotes.storyId, planningVotes.guestId]
          : [planningVotes.storyId, planningVotes.userId],
        set: { value: body.value },
      });
    },
    { guestsAllowed: true },
  );

  // The guest link. Whoever started the session, an owner or an admin can turn
  // it on, replace it or turn it off. Replacing or turning it off removes the
  // guests who joined by it, and the change tells their connections to close.
  // Turning it on or replacing it may give it a number of days to work for;
  // when they are over, nobody can join by it and its guests are out too.
  const requireGuestManager = (session: Session, userId: string, role: string) => {
    if (!canDelete(session, userId, role)) {
      fail(403, 'Only whoever started the session, an owner or an admin can do that.');
    }
  };

  action('POST', '/guest-link', guestLinkSchema, async ({ session, body, userId, role }) => {
    requireGuestManager(session, userId, role);
    if (isAsyncOpen(session)) fail(409, 'Guests cannot join while a session is async.');
    const [organisation] = await db
      .select({ allowed: organisations.guestLinksAllowed })
      .from(organisations)
      .where(eq(organisations.id, session.organizationId));
    if (!organisation?.allowed) fail(409, 'Guest links are turned off for this organisation.');
    await removeGuests(session.id);
    const { expiresInDays } = body;
    await db
      .update(planningSessions)
      .set({
        guestLink: newSecret(),
        guestLinkExpiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000) : null,
      })
      .where(eq(planningSessions.id, session.id));
  });

  action(
    'DELETE',
    '/guest-link',
    nothing,
    async ({ session, userId, role }) => {
      requireGuestManager(session, userId, role);
      await db
        .update(planningSessions)
        .set({ guestLink: null, guestLinkExpiresAt: null })
        .where(eq(planningSessions.id, session.id));
      await removeGuests(session.id);
    },
    { whileArchived: true },
  );

  app.get('/api/planning/guest-links-allowed', async (request) => {
    const [organisation] = await db
      .select({ allowed: organisations.guestLinksAllowed })
      .from(organisations)
      .where(eq(organisations.id, request.org!.organizationId));
    return { allowed: organisation?.allowed ?? true };
  });

  // Turning guest links off for the organisation switches off every link in
  // it and removes every guest, so turning them on again starts from none.
  app.put('/api/planning/guest-links-allowed', async (request, reply) => {
    const { organizationId, role } = request.org!;
    if (!isAdmin(role)) fail(403, 'Only an owner or admin can change this.');
    const body = guestLinksAllowedSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose whether guest links are allowed.');
    await db
      .update(organisations)
      .set({ guestLinksAllowed: body.data.allowed })
      .where(eq(organisations.id, organizationId));
    if (!body.data.allowed) {
      const linked = await db
        .update(planningSessions)
        .set({ guestLink: null, guestLinkExpiresAt: null })
        .where(
          and(eq(planningSessions.organizationId, organizationId), isNotNull(planningSessions.guestLink)),
        )
        .returning({ id: planningSessions.id });
      await db.delete(planningGuests).where(eq(planningGuests.organizationId, organizationId));
      for (const { id } of linked) pubsub.publish(channelFor(organizationId, id), 'changed');
      await turnOffMeetingGuestLinks(organizationId, pubsub);
    }
    return reply.code(204).send();
  });

  action(
    'POST',
    '/reveal',
    nothing,
    async ({ session }) => {
      requireLive(session);
      await db
        .update(planningStories)
        .set({ revealedAt: new Date() })
        .where(eq(planningStories.id, currentStoryId(session)));
    },
    { facilitatorOnly: true },
  );

  // Clears the votes so the team can vote on the current story again.
  action(
    'POST',
    '/reset',
    nothing,
    async ({ session }) => {
      requireLive(session);
      const storyId = currentStoryId(session);
      await db.delete(planningVotes).where(eq(planningVotes.storyId, storyId));
      await db
        .update(planningStories)
        .set({ revealedAt: null, revotes: sql`${planningStories.revotes} + 1` })
        .where(eq(planningStories.id, storyId));
    },
    { facilitatorOnly: true },
  );

  // Records the agreed estimate and moves on to the next story.
  action(
    'POST',
    '/estimate',
    estimateSchema,
    async ({ session, body }) => {
      requireLive(session);
      requireCard(session.cards, body.value);
      const [rawStory] = await db
        .update(planningStories)
        // A new estimate has not been sent yet, whatever happened to the last one.
        .set({ estimate: body.value, estimateSentAt: null, estimateError: null })
        .where(eq(planningStories.id, currentStoryId(session)))
        .returning();
      const orgCrypto = await getOrgCrypto(session.organizationId);
      const story = rawStory ? planningStoriesCodec.decrypt(orgCrypto, rawStory) : undefined;
      await moveToNextStory(session.id);
      if (story) {
        await emit(session.organizationId, 'estimate.agreed', () =>
          estimatePayload(session.organizationId, story.id),
        );
      }
      // Sent as soon as it is saved if the organisation chose that. A failure
      // is kept on the story and never stops the estimate being saved.
      if (story?.source) {
        const modes = await estimateWriteBackModes(session.organizationId);
        if (modes[story.source as TrackerProvider] === 'automatic') await sendEstimates(session, [story]);
      }
    },
    { facilitatorOnly: true },
  );

  // What an async session's vote on each story needs besides its title: the
  // story's details, fetched when someone opens it, as the session is not on
  // one story for everyone. Whoever can see the session can see them.
  app.get<{ Params: { id: string; storyId: string } }>(
    '/api/planning/sessions/:id/stories/:storyId/details',
    async (request) => {
      const { session } =
        (await findSessionFor(viewerOf(request), request.params.id)) ??
        fail(404, 'Session not found.');
      const story = await storyIn(session, request.params.storyId);
      return {
        description: story.description,
        issueType: story.issueType,
        status: story.status,
        labels: story.labels,
        assignee: story.assignee,
        refreshedAt: story.refreshedAt?.toISOString() ?? null,
      } satisfies StoryDetails;
    },
  );

  // A vote in an async session, on any story in it, until the end time.
  action('POST', '/async/vote', asyncVoteSchema, async ({ session, body, userId }) => {
    if (!isAsyncOpen(session)) fail(409, 'This session is not taking votes this way.');
    if (session.asyncEndsAt!.getTime() <= Date.now()) fail(409, 'Voting on this session has ended.');
    requireCard([...session.cards, ...EXTRA_CARDS], body.value);
    await refuseObserver(session, userId);
    const story = await storyIn(session, body.storyId);
    await db
      .insert(planningVotes)
      .values({
        organizationId: session.organizationId,
        storyId: story.id,
        userId,
        value: body.value,
      })
      .onConflictDoUpdate({
        target: [planningVotes.storyId, planningVotes.userId],
        set: { value: body.value },
      });
  });

  // Switches an async session to live now: everyone's votes are revealed, and the
  // session carries on as a live one. It only goes that way. Asking to go live
  // when it already is does nothing, so two people who both press the button agree.
  action(
    'POST',
    '/mode',
    asyncModeSchema,
    async ({ session, body }) => {
      if (body.mode === 'async') {
        fail(409, 'A session can only be started as async. It cannot be switched to async.');
      }
      if (!isAsyncOpen(session)) return;
      if (await revealPlanning(session.id)) {
        await announceReveal('planning', session.organizationId, session.id);
      }
    },
    { facilitatorOnly: true },
  );

  // Saves the card that every story's votes agree on, in one step, for stories
  // without an estimate. It does what saving each estimate would: the same
  // webhook event, and sending to the tracker when the organisation chose
  // that. The stories whose votes differ are left to be discussed live.
  action(
    'POST',
    '/async/accept-agreed',
    nothing,
    async ({ session }) => {
      if (session.asyncEndsAt === null) fail(409, 'Only a session that started as async can do that.');
      requireLive(session);
      const stories = (await storiesOf(session.id)).filter(
        (story) => story.estimate === null && story.revealedAt,
      );
      const cast = stories.length
        ? await db
            .select({ storyId: planningVotes.storyId, value: planningVotes.value })
            .from(planningVotes)
            .where(
              inArray(
                planningVotes.storyId,
                stories.map((story) => story.id),
              ),
            )
        : [];
      const orgCrypto = await getOrgCrypto(session.organizationId);
      const saved: Story[] = [];
      for (const story of stories) {
        const card = agreedCard(
          cast.filter((vote) => vote.storyId === story.id).map((vote) => vote.value),
          session.cards,
        );
        if (card === null) continue;
        // Only if it still has none, so that someone saving one by hand meanwhile is not overwritten.
        const [updated] = await db
          .update(planningStories)
          .set({ estimate: card, estimateSentAt: null, estimateError: null })
          .where(and(eq(planningStories.id, story.id), isNull(planningStories.estimate)))
          .returning();
        if (updated) saved.push(planningStoriesCodec.decrypt(orgCrypto, updated));
      }
      if (saved.length > 0) await moveToNextStory(session.id);
      for (const story of saved) {
        await emit(session.organizationId, 'estimate.agreed', () =>
          estimatePayload(session.organizationId, story.id),
        );
      }
      const modes = await estimateWriteBackModes(session.organizationId);
      await sendEstimates(
        session,
        saved.filter((story) => story.source && modes[story.source as TrackerProvider] === 'automatic'),
      );
      return { saved: saved.length };
    },
    { facilitatorOnly: true },
  );

  app.get<{ Params: { id: string } }>(
    '/ws/planning/:id',
    { websocket: true, config: { guestsAllowed: true } satisfies GuestsConfig },
    (socket, request) => {
      const viewer = viewerOf(request);
      const { organizationId } = viewer;
      const sessionId = request.params.id;
      // A guest never joins the channel of any session but their own.
      if (viewer.guestSession !== null && viewer.guestSession !== sessionId) {
        setImmediate(() => socket.terminate());
        return;
      }
      const channel = channelFor(organizationId, sessionId);
      if (!admitConnection(socket, request, channel, viewer.id)) return;

      // Sends are queued so that an older snapshot can never arrive after a
      // newer one. The state is loaded per person because each sees their own
      // vote, and membership is re-checked on every load.
      // If the session is gone or the person may no longer see it, the
      // connection is dropped at once rather than with a closing handshake.
      let queue = Promise.resolve();
      const sendState = (message: string) => {
        queue = queue
          .then(async () => {
            if (message === 'deleted') {
              socket.close(SESSION_DELETED_CLOSE_CODE, 'The session was deleted.');
              return;
            }
            const state = await loadState(viewer, sessionId);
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
      const expiry = request.guest
        ? setTimeout(() => socket.terminate(), request.guest.expiresAt.getTime() - Date.now())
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
