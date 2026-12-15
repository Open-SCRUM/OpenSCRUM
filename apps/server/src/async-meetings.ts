import {
  ASYNC_DEFAULT_HOURS,
  ASYNC_MAX_DAYS,
  ASYNC_REMINDER_HOURS,
  asyncStartSchema,
  HEALTH_RATINGS,
  HEALTH_TRENDS,
  orderHealthAreas,
  orderRefinementStories,
  type AsyncProgress,
  type HealthAreaResult,
  type HealthRating,
  type HealthTrend,
  type Understanding,
  type WebhookMeetingType,
} from '@openscrum/shared';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { sendAsyncChatNudges } from './chat-bots.ts';
import { announceClosingSoon } from './chat-notifications.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import {
  healthCheckAreas,
  healthChecks,
  healthCheckVotes,
  members,
  planningObservers,
  planningSessions,
  planningStories,
  planningVotes,
  refinementChecks,
  refinements,
  refinementStories,
  retrospectiveCards,
  retrospectives,
  teamMembers,
  users,
} from './db/schema.ts';
import { createSendEmail, linkEmail, type SendEmail } from './email.ts';
import { emailTemplates, type ReminderProgress } from './emails/index.ts';
import { fail } from './http.ts';
import { jobs, type Job } from './jobs.ts';
import {
  healthChecksCodec,
  planningSessionsCodec,
  refinementsCodec,
  retrospectivesCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { emit, meetingPayload } from './webhooks.ts';

/** The meetings that can be async. */
export type AsyncKind = Extract<
  WebhookMeetingType,
  'planning' | 'retrospective' | 'health_check' | 'refinement'
>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The columns of a meeting that say whether it is, or was, async. */
type AsyncColumns = { asyncEndsAt: Date | null; asyncRevealedAt: Date | null };

/** Whether the meeting was started as async and is still waiting for its end time. */
export const isAsyncOpen = (meeting: AsyncColumns) =>
  meeting.asyncEndsAt !== null && meeting.asyncRevealedAt === null;

/**
 * The end time asked for when starting a meeting, or null for a live one. An
 * end time is an instant, so it means the same wherever the person is; the
 * browser turns "tomorrow at 10:00" into one. Without one, it ends in 24 hours.
 */
export function endTimeFrom(body: unknown, now = new Date()): Date | null {
  const parsed = asyncStartSchema.safeParse(body ?? {});
  if (!parsed.success) fail(400, 'That end time cannot be used.');
  const asked = parsed.data.async;
  if (!asked) return null;
  const endsAt = asked.endsAt
    ? new Date(asked.endsAt)
    : new Date(now.getTime() + ASYNC_DEFAULT_HOURS * HOUR_MS);
  if (endsAt <= now) fail(400, 'Choose an end time in the future.');
  if (endsAt.getTime() > now.getTime() + ASYNC_MAX_DAYS * DAY_MS) {
    fail(400, `Choose an end time within ${ASYNC_MAX_DAYS} days.`);
  }
  return endsAt;
}

// ── Who it is waiting for ───────────────────────────────────────────────────

/** Someone an async meeting is waiting for, and how far they have got. */
export type AsyncPerson = AsyncProgress & {
  userId: string;
  name: string;
  email: string;
  /** The language saved on their account, which reminders are written in. */
  locale: string | null;
};

/**
 * The people an async meeting is waiting for: the members of its team, or of
 * the organisation when it has none, and anyone else who has taken part. Only
 * people who are still members are listed.
 */
async function waitingFor(organizationId: string, teamId: string | null, takingPart: string[]) {
  const member = (userIds: ReturnType<typeof inArray>) =>
    db
      .select({ userId: users.id, name: users.name, email: users.email, locale: users.locale })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, organizationId), userIds))
      .orderBy(users.name, users.id);
  if (!teamId) return member(sql`true`);
  const team = await member(
    inArray(
      users.id,
      db.select({ id: teamMembers.userId }).from(teamMembers).where(eq(teamMembers.teamId, teamId)),
    ),
  );
  const others = takingPart.filter((id) => !team.some((person) => person.userId === id));
  return [...team, ...(others.length > 0 ? await member(inArray(users.id, others)) : [])];
}

/**
 * Each person's progress in an async planning poker session: how many of its
 * stories they have voted on. A facilitator who does not vote, and anyone
 * watching without voting, is not waited for.
 */
export async function planningProgress(session: typeof planningSessions.$inferSelect) {
  const total = await db.$count(planningStories, eq(planningStories.sessionId, session.id));
  const voted = await db
    .select({ userId: planningVotes.userId, done: count() })
    .from(planningVotes)
    .innerJoin(planningStories, eq(planningStories.id, planningVotes.storyId))
    .where(and(eq(planningStories.sessionId, session.id), isNotNull(planningVotes.userId)))
    .groupBy(planningVotes.userId);
  const done = new Map(voted.map((row) => [row.userId, row.done]));
  const notVoting = session.facilitated && !session.facilitatorVotes ? session.facilitatorId : null;
  const watching = new Set(
    (
      await db
        .select({ userId: planningObservers.userId })
        .from(planningObservers)
        .where(and(eq(planningObservers.sessionId, session.id), isNotNull(planningObservers.userId)))
    ).map((row) => row.userId),
  );
  const people = await waitingFor(
    session.organizationId,
    session.teamId,
    voted.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  return people
    .filter((person) => person.userId !== notVoting && !watching.has(person.userId))
    .map<AsyncPerson>((person) => {
      const votes = done.get(person.userId) ?? 0;
      return { ...person, done: votes, total, finished: total > 0 && votes >= total };
    });
}

/**
 * Each person's progress in an async retrospective: how many cards they have
 * written, and whether they have said they are finished.
 */
export async function retrospectiveProgress(retrospective: typeof retrospectives.$inferSelect) {
  const written = await db
    .select({ userId: retrospectiveCards.authorId, done: count() })
    .from(retrospectiveCards)
    .where(
      and(
        eq(retrospectiveCards.retrospectiveId, retrospective.id),
        isNotNull(retrospectiveCards.authorId),
      ),
    )
    .groupBy(retrospectiveCards.authorId);
  const cards = new Map(written.map((row) => [row.userId, row.done]));
  const people = await waitingFor(
    retrospective.organizationId,
    retrospective.teamId,
    retrospective.isPrivate && retrospective.teamId
      ? []
      : [...cards.keys(), ...retrospective.asyncFinishedBy].flatMap((id) => (id ? [id] : [])),
  );
  return people.map<AsyncPerson>((person) => ({
    ...person,
    done: cards.get(person.userId) ?? 0,
    total: null,
    finished: retrospective.asyncFinishedBy.includes(person.userId),
  }));
}

/**
 * Each person's progress in an async health check: how many of its areas they
 * have rated. Used only on the server for personal reminder emails and
 * anonymous completion counts — NEVER sent to any client, webhook, or summary.
 */
export async function healthCheckProgress(healthCheck: typeof healthChecks.$inferSelect) {
  const total = await db.$count(healthCheckAreas, eq(healthCheckAreas.healthCheckId, healthCheck.id));
  const voted = await db
    .select({ userId: healthCheckVotes.userId, done: count() })
    .from(healthCheckVotes)
    .where(
      and(eq(healthCheckVotes.healthCheckId, healthCheck.id), isNotNull(healthCheckVotes.userId)),
    )
    .groupBy(healthCheckVotes.userId);
  const done = new Map(voted.map((row) => [row.userId, row.done]));
  const people = await waitingFor(
    healthCheck.organizationId,
    healthCheck.teamId,
    healthCheck.isPrivate && healthCheck.teamId
      ? []
      : voted.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  return people.map<AsyncPerson>((person) => {
    const ratings = done.get(person.userId) ?? 0;
    return { ...person, done: ratings, total, finished: total > 0 && ratings >= total };
  });
}

/**
 * Each person's progress in an async refinement prep phase: how many of its
 * stories they have cast a "Do we understand this?" check on.
 */
export async function refinementProgress(refinement: typeof refinements.$inferSelect) {
  const total = await db.$count(
    refinementStories,
    eq(refinementStories.refinementId, refinement.id),
  );
  const checked = await db
    .select({ userId: refinementChecks.userId, done: count() })
    .from(refinementChecks)
    .innerJoin(refinementStories, eq(refinementStories.id, refinementChecks.storyId))
    .where(
      and(eq(refinementStories.refinementId, refinement.id), isNotNull(refinementChecks.userId)),
    )
    .groupBy(refinementChecks.userId);
  const done = new Map(checked.map((row) => [row.userId, row.done]));
  const people = await waitingFor(
    refinement.organizationId,
    refinement.teamId,
    checked.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  return people.map<AsyncPerson>((person) => {
    const checks = done.get(person.userId) ?? 0;
    return { ...person, done: checks, total, finished: total > 0 && checks >= total };
  });
}

/**
 * The card a story's votes agree on: at least two people voted, and all chose
 * the same card of the deck. Not ? or the break card, which are no estimate.
 */
export function agreedCard(votes: readonly string[], cards: readonly string[]) {
  const [first] = votes;
  return first !== undefined && votes.length >= 2 && votes.every((vote) => vote === first) && cards.includes(first)
    ? first
    : null;
}

// ── Revealing ───────────────────────────────────────────────────────────────

type Reveal = { kind: AsyncKind; organizationId: string; id: string };
type RevealListener = (reveal: Reveal) => void;
const revealListeners = new Set<RevealListener>();

/**
 * Calls `listener` when the end-time job reveals a meeting, so that whoever
 * has it open is sent the change. Each server's routes listen, because they
 * hold the connections; with REALTIME=postgres the change reaches the other
 * servers' connections from there. Returns a function that stops listening.
 */
export function onReveal(listener: RevealListener) {
  revealListeners.add(listener);
  return () => void revealListeners.delete(listener);
}

/**
 * Reveals an async planning poker session: every story's votes can be seen
 * from now on, and the session carries on as a live one. Only the call that
 * finds the session still waiting does anything, so it happens once however
 * many servers or people ask at the same moment. Resolves with whether this
 * call was the one that revealed it.
 */
export function revealPlanning(sessionId: string) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [revealed] = await tx
      .update(planningSessions)
      .set({ asyncRevealedAt: now })
      .where(
        and(
          eq(planningSessions.id, sessionId),
          isNotNull(planningSessions.asyncEndsAt),
          isNull(planningSessions.asyncRevealedAt),
        ),
      )
      .returning({ id: planningSessions.id });
    if (!revealed) return false;
    await tx
      .update(planningStories)
      .set({ revealedAt: now })
      .where(and(eq(planningStories.sessionId, sessionId), isNull(planningStories.revealedAt)));
    return true;
  });
}

/**
 * Reveals an async retrospective: the cards can be seen, and the board moves
 * on from writing to grouping. Like `revealPlanning`, it happens once.
 */
export async function revealRetrospective(retrospectiveId: string) {
  const [revealed] = await db
    .update(retrospectives)
    .set({
      asyncRevealedAt: new Date(),
      phase: sql`case when ${retrospectives.phase} = 'write' then 'group' else ${retrospectives.phase} end`,
    })
    .where(
      and(
        eq(retrospectives.id, retrospectiveId),
        isNotNull(retrospectives.asyncEndsAt),
        isNull(retrospectives.asyncRevealedAt),
      ),
    )
    .returning({ id: retrospectives.id });
  return revealed !== undefined;
}

/**
 * Reveals an async health check: votes become visible as anonymous totals, the
 * phase moves to discuss, and the area that most needs discussing is selected
 * first. Happens once however many servers or people ask at the same moment.
 */
export function revealHealthCheck(healthCheckId: string) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [revealed] = await tx
      .update(healthChecks)
      .set({ phase: 'discuss', revealedAt: now, asyncRevealedAt: now })
      .where(
        and(
          eq(healthChecks.id, healthCheckId),
          isNotNull(healthChecks.asyncEndsAt),
          isNull(healthChecks.asyncRevealedAt),
        ),
      )
      .returning({ id: healthChecks.id });
    if (!revealed) return false;
    const areas = await tx
      .select({ id: healthCheckAreas.id })
      .from(healthCheckAreas)
      .where(eq(healthCheckAreas.healthCheckId, healthCheckId))
      .orderBy(asc(healthCheckAreas.position), asc(healthCheckAreas.id));
    const votes = await tx
      .select({
        areaId: healthCheckVotes.areaId,
        rating: healthCheckVotes.rating,
        trend: healthCheckVotes.trend,
      })
      .from(healthCheckVotes)
      .where(eq(healthCheckVotes.healthCheckId, healthCheckId));
    const results = new Map<string, HealthAreaResult>();
    for (const vote of votes) {
      const result = results.get(vote.areaId) ?? {
        ratings: { green: 0, amber: 0, red: 0 },
        trends: { better: 0, same: 0, worse: 0 },
        votes: 0,
      };
      results.set(vote.areaId, result);
      if ((HEALTH_RATINGS as readonly string[]).includes(vote.rating)) {
        result.ratings[vote.rating as HealthRating]++;
        result.votes++;
      }
      if (vote.trend && (HEALTH_TRENDS as readonly string[]).includes(vote.trend)) {
        result.trends[vote.trend as HealthTrend]++;
      }
    }
    const [first] = orderHealthAreas(
      areas.map((area) => ({
        id: area.id,
        result: results.get(area.id) ?? {
          ratings: { green: 0, amber: 0, red: 0 },
          trends: { better: 0, same: 0, worse: 0 },
          votes: 0,
        },
      })),
    );
    await tx
      .update(healthChecks)
      .set({ currentAreaId: first?.id ?? null })
      .where(eq(healthChecks.id, healthCheckId));
    return true;
  });
}

/**
 * Reveals an async refinement prep phase: every story's "Do we understand
 * this?" checks become visible, and the walkthrough starts on the story with
 * the lowest understanding. Happens once.
 */
export function revealRefinement(refinementId: string) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [revealed] = await tx
      .update(refinements)
      .set({ asyncRevealedAt: now })
      .where(
        and(
          eq(refinements.id, refinementId),
          isNotNull(refinements.asyncEndsAt),
          isNull(refinements.asyncRevealedAt),
        ),
      )
      .returning({ id: refinements.id });
    if (!revealed) return false;
    await tx
      .update(refinementStories)
      .set({ revealedAt: now })
      .where(and(eq(refinementStories.refinementId, refinementId), isNull(refinementStories.revealedAt)));
    const stories = await tx
      .select({ id: refinementStories.id })
      .from(refinementStories)
      .where(eq(refinementStories.refinementId, refinementId))
      .orderBy(asc(refinementStories.createdAt), asc(refinementStories.id));
    if (stories.length > 0) {
      const checks = await tx
        .select({ storyId: refinementChecks.storyId, value: refinementChecks.value })
        .from(refinementChecks)
        .innerJoin(refinementStories, eq(refinementStories.id, refinementChecks.storyId))
        .where(eq(refinementStories.refinementId, refinementId));
      const byStory = new Map<string, Understanding[]>();
      for (const check of checks) {
        const list = byStory.get(check.storyId) ?? [];
        list.push(check.value as Understanding);
        byStory.set(check.storyId, list);
      }
      const [first] = orderRefinementStories(stories, (story) => byStory.get(story.id) ?? []);
      await tx
        .update(refinements)
        .set({ currentStoryId: first?.id ?? null })
        .where(eq(refinements.id, refinementId));
    }
    return true;
  });
}

/** Tells the organisation's webhooks that an async meeting was revealed. */
export const announceReveal = (kind: AsyncKind, organizationId: string, id: string) =>
  emit(organizationId, 'meeting.revealed', () => meetingPayload(organizationId, kind, id));

// ── The job ─────────────────────────────────────────────────────────────────

const meetingPaths: Record<AsyncKind, string> = {
  planning: '/planning',
  retrospective: '/retrospectives',
  health_check: '/health-checks',
  refinement: '/refinement',
};

/**
 * Emails the people who have not finished, once, a few hours before an async
 * meeting ends. A meeting started with less time than that left has no
 * reminder: everyone has only just been told about it. Nothing is claimed
 * without a way to send email, so setting it up later still sends it.
 */
async function sendReminders(sendEmail: SendEmail | undefined) {
  if (!sendEmail) return;
  const now = new Date();
  const remindFrom = new Date(now.getTime() + ASYNC_REMINDER_HOURS * HOUR_MS);

  const sessions = await db
    .select()
    .from(planningSessions)
    .where(
      and(
        isNotNull(planningSessions.asyncEndsAt),
        isNull(planningSessions.asyncRevealedAt),
        isNull(planningSessions.asyncRemindedAt),
        isNull(planningSessions.archivedAt),
        gt(planningSessions.asyncEndsAt, now),
        lte(planningSessions.asyncEndsAt, remindFrom),
        lt(planningSessions.createdAt, sql`${planningSessions.asyncEndsAt} - make_interval(hours => ${ASYNC_REMINDER_HOURS})`),
      ),
    );
  for (const session of sessions) {
    // The one update that can win, so two servers never both send it.
    const [claimed] = await db
      .update(planningSessions)
      .set({ asyncRemindedAt: now })
      .where(and(eq(planningSessions.id, session.id), isNull(planningSessions.asyncRemindedAt)))
      .returning({ id: planningSessions.id });
    if (!claimed) continue;
    const sessionName = planningSessionsCodec.decrypt(await getOrgCrypto(session.organizationId), { name: session.name }).name;
    for (const person of (await planningProgress(session)).filter((entry) => !entry.finished)) {
      await remind(sendEmail, person, {
        kind: 'planning',
        id: session.id,
        name: sessionName,
        endsAt: session.asyncEndsAt!,
        progress: { kind: 'voted', done: person.done, total: person.total ?? 0 },
        // Nobody is waited for until there is something to vote on.
        skip: person.total === 0,
      });
    }
  }

  const boards = await db
    .select()
    .from(retrospectives)
    .where(
      and(
        isNotNull(retrospectives.asyncEndsAt),
        isNull(retrospectives.asyncRevealedAt),
        isNull(retrospectives.asyncRemindedAt),
        isNull(retrospectives.archivedAt),
        gt(retrospectives.asyncEndsAt, now),
        lte(retrospectives.asyncEndsAt, remindFrom),
        lt(retrospectives.createdAt, sql`${retrospectives.asyncEndsAt} - make_interval(hours => ${ASYNC_REMINDER_HOURS})`),
      ),
    );
  for (const board of boards) {
    const [claimed] = await db
      .update(retrospectives)
      .set({ asyncRemindedAt: now })
      .where(and(eq(retrospectives.id, board.id), isNull(retrospectives.asyncRemindedAt)))
      .returning({ id: retrospectives.id });
    if (!claimed) continue;
    const boardName = retrospectivesCodec.decrypt(await getOrgCrypto(board.organizationId), { name: board.name }).name;
    for (const person of (await retrospectiveProgress(board)).filter((entry) => !entry.finished)) {
      await remind(sendEmail, person, {
        kind: 'retrospective',
        id: board.id,
        name: boardName,
        endsAt: board.asyncEndsAt!,
        progress: { kind: 'written', done: person.done },
        skip: false,
      });
    }
  }

  const checks = await db
    .select()
    .from(healthChecks)
    .where(
      and(
        isNotNull(healthChecks.asyncEndsAt),
        isNull(healthChecks.asyncRevealedAt),
        isNull(healthChecks.asyncRemindedAt),
        isNull(healthChecks.archivedAt),
        gt(healthChecks.asyncEndsAt, now),
        lte(healthChecks.asyncEndsAt, remindFrom),
        lt(
          healthChecks.createdAt,
          sql`${healthChecks.asyncEndsAt} - make_interval(hours => ${ASYNC_REMINDER_HOURS})`,
        ),
      ),
    );
  for (const check of checks) {
    const [claimed] = await db
      .update(healthChecks)
      .set({ asyncRemindedAt: now })
      .where(and(eq(healthChecks.id, check.id), isNull(healthChecks.asyncRemindedAt)))
      .returning({ id: healthChecks.id });
    if (!claimed) continue;
    const checkName = healthChecksCodec.decrypt(await getOrgCrypto(check.organizationId), {
      name: check.name,
    }).name;
    // Each unfinished person gets only their own progress; no votes or other people are ever named.
    for (const person of (await healthCheckProgress(check)).filter((entry) => !entry.finished)) {
      await remind(sendEmail, person, {
        kind: 'health_check',
        id: check.id,
        name: checkName,
        endsAt: check.asyncEndsAt!,
        progress: { kind: 'rated', done: person.done, total: person.total ?? 0 },
        skip: person.total === 0,
      });
    }
  }

  const refinementMeetings = await db
    .select()
    .from(refinements)
    .where(
      and(
        isNotNull(refinements.asyncEndsAt),
        isNull(refinements.asyncRevealedAt),
        isNull(refinements.asyncRemindedAt),
        isNull(refinements.archivedAt),
        gt(refinements.asyncEndsAt, now),
        lte(refinements.asyncEndsAt, remindFrom),
        lt(
          refinements.createdAt,
          sql`${refinements.asyncEndsAt} - make_interval(hours => ${ASYNC_REMINDER_HOURS})`,
        ),
      ),
    );
  for (const meeting of refinementMeetings) {
    const [claimed] = await db
      .update(refinements)
      .set({ asyncRemindedAt: now })
      .where(and(eq(refinements.id, meeting.id), isNull(refinements.asyncRemindedAt)))
      .returning({ id: refinements.id });
    if (!claimed) continue;
    const meetingName = refinementsCodec.decrypt(await getOrgCrypto(meeting.organizationId), {
      name: meeting.name,
    }).name;
    for (const person of (await refinementProgress(meeting)).filter((entry) => !entry.finished)) {
      await remind(sendEmail, person, {
        kind: 'refinement',
        id: meeting.id,
        name: meetingName,
        endsAt: meeting.asyncEndsAt!,
        progress: { kind: 'checked', done: person.done, total: person.total ?? 0 },
        // Nobody is waited for until there is a story to check.
        skip: person.total === 0,
      });
    }
  }
}

/** Sends one reminder. One that cannot be sent is logged and does not stop the others. */
async function remind(
  sendEmail: SendEmail,
  person: AsyncPerson,
  meeting: {
    kind: AsyncKind;
    id: string;
    name: string;
    endsAt: Date;
    progress: ReminderProgress;
    skip: boolean;
  },
) {
  if (meeting.skip) return;
  try {
    await sendEmail(
      linkEmail({
        to: person.email,
        url: new URL(`${meetingPaths[meeting.kind]}/${meeting.id}`, config.PUBLIC_URL).href,
        // The end time can only be given in UTC, which the template says.
        ...emailTemplates(person.locale).reminder({
          person: person.name,
          meeting: meeting.name,
          kind: meeting.kind,
          hours: ASYNC_REMINDER_HOURS,
          endsAt: meeting.endsAt,
          progress: meeting.progress,
        }),
      }),
    );
  } catch (error) {
    console.error(`Could not send an async meeting reminder to ${person.email}:`, error);
  }
}

/**
 * Reveals the async meetings whose end time has passed, tells everyone who
 * has them open and the organisation's webhooks, then sends the reminders
 * that are due and tells the teams' chat channels which close soon. Running it again straight away does nothing, and a run that
 * stopped part way is finished by the next.
 */
export async function runAsyncMeetings(sendEmail: SendEmail | undefined) {
  const now = new Date();
  const ended = {
    planning: await db
      .select({ id: planningSessions.id, organizationId: planningSessions.organizationId })
      .from(planningSessions)
      .where(
        and(
          isNotNull(planningSessions.asyncEndsAt),
          isNull(planningSessions.asyncRevealedAt),
          lte(planningSessions.asyncEndsAt, now),
        ),
      ),
    retrospective: await db
      .select({
        id: retrospectives.id,
        organizationId: retrospectives.organizationId,
        isPrivate: retrospectives.isPrivate,
      })
      .from(retrospectives)
      .where(
        and(
          isNotNull(retrospectives.asyncEndsAt),
          isNull(retrospectives.asyncRevealedAt),
          lte(retrospectives.asyncEndsAt, now),
        ),
      ),
    health_check: await db
      .select({
        id: healthChecks.id,
        organizationId: healthChecks.organizationId,
        isPrivate: healthChecks.isPrivate,
      })
      .from(healthChecks)
      .where(
        and(
          isNotNull(healthChecks.asyncEndsAt),
          isNull(healthChecks.asyncRevealedAt),
          lte(healthChecks.asyncEndsAt, now),
        ),
      ),
    refinement: await db
      .select({ id: refinements.id, organizationId: refinements.organizationId })
      .from(refinements)
      .where(
        and(
          isNotNull(refinements.asyncEndsAt),
          isNull(refinements.asyncRevealedAt),
          lte(refinements.asyncEndsAt, now),
        ),
      ),
  };
  const revealers: Record<AsyncKind, (id: string) => Promise<boolean>> = {
    planning: revealPlanning,
    retrospective: revealRetrospective,
    health_check: revealHealthCheck,
    refinement: revealRefinement,
  };
  for (const kind of ['planning', 'retrospective', 'health_check', 'refinement'] as const) {
    for (const meeting of ended[kind]) {
      const { id, organizationId } = meeting;
      const revealed = await revealers[kind](id);
      if (!revealed) continue;
      if (!('isPrivate' in meeting && meeting.isPrivate)) {
        await announceReveal(kind, organizationId, id);
      }
      for (const listener of revealListeners) listener({ kind, organizationId, id });
    }
  }
  await sendReminders(sendEmail);
  await announceClosingSoon(now);
  await sendAsyncChatNudges(now);
}

/** Reveals async meetings when they end, and reminds people, every minute. Registered below, so that it runs wherever the server does. */
export const asyncMeetingsJob: Job = {
  name: 'async-meetings',
  everyMs: 60_000,
  run: () => runAsyncMeetings(createSendEmail()),
};
jobs.register(asyncMeetingsJob);
