import {
  createStandupSchema,
  DEFAULT_STANDUP_QUESTIONS,
  facilitatedSchema,
  facilitatorSchema,
  meetingTeamSchema,
  renameStandupSchema,
  SESSION_DELETED_CLOSE_CODE,
  standupActionDoneSchema,
  standupActionFromBlockerSchema,
  standupActionOwnerSchema,
  standupAnswersSchema,
  standupBlockerSchema,
  standupDayOf,
  standupDaySchema,
  standupIssueSchema,
  standupOrderSchema,
  standupQuestionsSchema,
  standupSpeakingOrder,
  standupSpeakerSchema,
  trackerNames,
  type StandupAction,
  type StandupBlocker,
  type StandupIssue,
  type StandupIssuesState,
  type StandupPerson,
  type StandupPick,
  type StandupState,
  type TrackerProvider,
} from '@openscrum/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import {
  accounts,
  meetingTimers,
  members,
  standupActions,
  standupAnswers,
  standupBlockers,
  standupDays,
  standupIssues,
  standups,
  teamMembers,
  trackerConnections,
  users,
} from './db/schema.ts';
import { fail } from './http.ts';
import { checkMeetingQuota } from './quotas.ts';
import { dayLabel, english, questionText, type SummaryTemplates } from './i18n/index.ts';
import { requestTemplates } from './i18n/locale.ts';
import { admitConnection, presenceChanged } from './live-limits.ts';
import {
  standupActionsCodec,
  standupAnswersCodec,
  standupBlockersCodec,
  standupDaysCodec,
  standupIssuesCodec,
  standupsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { Presence } from './realtime/presence.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { teamTrackerDefault } from './team-settings.ts';
import { chosenTeam, teamFilter } from './teams.ts';
import { connectedTracker } from './trackers/index.ts';
import { TrackerError, type Tracker } from './trackers/tracker.ts';

type Standup = typeof standups.$inferSelect;
type Day = typeof standupDays.$inferSelect;

const isUuid = (value: string) => z.uuid().safeParse(value).success;
const isDay = (value: unknown): value is string =>
  typeof value === 'string' && standupDaySchema.safeParse({ day: value }).success;

/** The server's calendar date. A stand-up has one day for each of these. */
export const standupToday = () => standupDayOf(new Date());
const today = standupToday;

/** The pubsub channel for live updates to a stand-up. */
export const standupChannelFor = (organizationId: string, standupId: string) =>
  `org:${organizationId}:standup:${standupId}`;

/** A day of the stand-up that exists, if it does (decrypted). */
async function loadExistingDay(standupId: string, day: string) {
  const [row] = await db
    .select()
    .from(standupDays)
    .where(and(eq(standupDays.standupId, standupId), eq(standupDays.day, day)));
  if (!row) return undefined;
  const orgCrypto = await getOrgCrypto(row.organizationId);
  return standupDaysCodec.decrypt(orgCrypto, row);
}

/**
 * Today's day of the stand-up, made now if this is the first time it is
 * opened today. Two people opening it at once still make one day. A new day
 * ends whatever timer was left running on the one before.
 */
export async function ensureTodaysStandupDay(standup: Standup) {
  const day = today();
  const existing = await loadExistingDay(standup.id, day);
  if (existing) return existing;
  const orgCrypto = await getOrgCrypto(standup.organizationId);
  const [created] = await db
    .insert(standupDays)
    .values(
      standupDaysCodec.encrypt(orgCrypto, {
        organizationId: standup.organizationId,
        standupId: standup.id,
        day,
        questions: standup.questions,
        shuffleSeed: Math.floor(Math.random() * 2 ** 31),
      }),
    )
    .onConflictDoNothing()
    .returning();
  if (!created) return (await loadExistingDay(standup.id, day))!;
  await db
    .delete(meetingTimers)
    .where(and(eq(meetingTimers.kind, 'standup'), eq(meetingTimers.meetingId, standup.id)));
  return standupDaysCodec.decrypt(orgCrypto, created);
}

/**
 * Writes one member's answers for today's stand-up (used by the web routes and
 * by the Slack/Teams bots) and notifies live viewers over pubsub.
 */
export async function saveStandupAnswersForUser(
  standup: Standup,
  userId: string,
  rawAnswers: readonly string[],
  pubsub?: PubSub,
) {
  const day = await ensureTodaysStandupDay(standup);
  const answers = day.questions.map((_, index) => (rawAnswers[index] ?? '').slice(0, 2000));
  if (answers.every((answer) => !answer.trim())) {
    await db
      .delete(standupAnswers)
      .where(and(eq(standupAnswers.dayId, day.id), eq(standupAnswers.userId, userId)));
  } else {
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    const encryptedAnswers = standupAnswersCodec.encrypt(orgCrypto, { answers }).answers;
    await db
      .insert(standupAnswers)
      .values({ organizationId: standup.organizationId, dayId: day.id, userId, answers: encryptedAnswers })
      .onConflictDoUpdate({
        target: [standupAnswers.dayId, standupAnswers.userId],
        set: { answers: encryptedAnswers, updatedAt: new Date() },
      });
  }
  pubsub?.publish(standupChannelFor(standup.organizationId, standup.id), 'changed');
  return { day, answers };
}

/**
 * Loads the combined summary input for a stand-up day (people, answers, issues,
 * blockers and actions) without requiring a browser session, for posting in chat.
 */
export async function loadStandupDaySummary(
  standup: Standup,
  requestedDay = today(),
): Promise<{ day: Day; input: StandupSummaryInput } | undefined> {
  const isToday = requestedDay === today();
  const day = isToday && !standup.archivedAt
    ? await ensureTodaysStandupDay(standup)
    : await loadExistingDay(standup.id, requestedDay);
  if (!day) return undefined;

  const rosterColumns = { userId: users.id, name: users.name };
  const roster = standup.teamId
    ? await db
        .select(rosterColumns)
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(and(eq(teamMembers.teamId, standup.teamId), eq(teamMembers.organizationId, standup.organizationId)))
    : await db
        .select(rosterColumns)
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(eq(members.organizationId, standup.organizationId));

  const peopleMap = new Map<string, StandupPerson>();
  const former: StandupPerson[] = [];
  const personFor = (userId: string, name: string | null) => {
    let person = peopleMap.get(userId);
    if (!person) {
      person = { userId, name: name ?? 'Former member', here: false, answers: null, issues: [] };
      peopleMap.set(userId, person);
    }
    return person;
  };
  if (isToday) for (const person of roster) personFor(person.userId, person.name);

  const orgCrypto = await getOrgCrypto(standup.organizationId);
  const questionCount = day.questions.length;
  const written = standupAnswersCodec.decryptAll(
    orgCrypto,
    await db
      .select({ id: standupAnswers.id, userId: standupAnswers.userId, answers: standupAnswers.answers, name: users.name })
      .from(standupAnswers)
      .leftJoin(users, eq(users.id, standupAnswers.userId))
      .where(eq(standupAnswers.dayId, day.id))
      .orderBy(asc(standupAnswers.updatedAt), asc(standupAnswers.id)),
  );
  for (const row of written) {
    const answers = Array.from({ length: questionCount }, (_, index) => row.answers[index] ?? '');
    if (row.userId) personFor(row.userId, row.name).answers = answers;
    else former.push({ userId: null, name: 'Former member', here: false, answers, issues: [] });
  }
  const picks = await db
    .select({ pick: standupIssues, name: users.name })
    .from(standupIssues)
    .leftJoin(users, eq(users.id, standupIssues.userId))
    .where(eq(standupIssues.dayId, day.id))
    .orderBy(asc(standupIssues.createdAt), asc(standupIssues.id));
  for (const { pick, name } of picks) {
    if (pick.userId) {
      const dec = standupIssuesCodec.decrypt(orgCrypto, pick);
      personFor(pick.userId, name).issues.push({
        pickId: dec.id,
        provider: dec.provider,
        id: dec.issueId,
        key: dec.key,
        title: dec.title,
        url: dec.url,
      });
    }
  }
  const ordered = standupSpeakingOrder([...peopleMap.values()], standup.speakingOrder, day.shuffleSeed);
  const people = [...ordered, ...former];

  const blockerRows = await db
    .select({ blocker: standupBlockers, name: users.name, pick: standupIssues })
    .from(standupBlockers)
    .leftJoin(users, eq(users.id, standupBlockers.userId))
    .leftJoin(standupIssues, eq(standupIssues.id, standupBlockers.issueId))
    .where(eq(standupBlockers.dayId, day.id))
    .orderBy(asc(standupBlockers.createdAt), asc(standupBlockers.id));
  const blockers = blockerRows.map((row) => {
    const blocker = standupBlockersCodec.decrypt(orgCrypto, row.blocker);
    const pick = row.pick ? standupIssuesCodec.decrypt(orgCrypto, row.pick) : null;
    return { text: blocker.text, name: row.name ?? 'Former member', issue: pick?.key ?? null };
  });

  const actionRows = await db
    .select({ action: standupActions, ownerName: users.name })
    .from(standupActions)
    .leftJoin(users, eq(users.id, standupActions.ownerId))
    .where(and(eq(standupActions.standupId, standup.id), or(isNull(standupActions.doneAt), eq(standupActions.dayId, day.id))))
    .orderBy(asc(standupActions.createdAt), asc(standupActions.id));
  const actions = actionRows.map((row) => {
    const action = standupActionsCodec.decrypt(orgCrypto, row.action);
    return {
      title: action.title,
      owner: action.ownerId ? (row.ownerName ?? 'Former member') : null,
      done: action.doneAt !== null,
    };
  });

  return {
    day,
    input: {
      name: standup.name,
      day: day.day,
      questions: day.questions,
      people: people.map((person) => ({ name: person.name, answers: person.answers, issues: person.issues })),
      blockers,
      actions,
    },
  };
}

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/** Whoever started a stand-up can delete it, and so can owners and admins. */
const canDelete = (standup: Standup, userId: string, role: string) =>
  standup.createdBy === userId || isAdmin(role);

/**
 * Whether `userId` may start the live stand-up and choose who speaks. Anyone
 * can, unless the stand-up is facilitated. This is the one place the rule lives.
 */
const canFacilitate = (standup: Standup, userId: string) =>
  !standup.facilitated || standup.facilitatorId === userId;

/** The most days offered to look back on. */
const DAYS_LISTED = 90;

// ── Each person's issues in the tracker ─────────────────────────────────────

/** How long what a tracker said about someone is reused, so that ten people do not mean ten requests every time. */
const ISSUES_CACHE_MS = 60_000;
/** How many people are asked about at once. */
const LOOKUPS_AT_ONCE = 5;

const issueCache = new Map<string, { expires: number; issues: Promise<StandupIssue[]> }>();

/**
 * The person's issues in progress, from the cache if they were looked up in
 * the last minute. Problems are not cached, and a lookup already under way is
 * shared by whoever asks for the same person meanwhile.
 */
function inProgressFor(
  { connectionId, provider, tracker }: ConnectedTracker,
  organizationId: string,
  email: string,
  scope: string | null,
  githubUserId: string | null = null,
) {
  // The connection is part of the key, so connecting a tracker again starts afresh.
  const key = JSON.stringify([organizationId, connectionId, email.toLowerCase(), scope, githubUserId]);
  const now = Date.now();
  const cached = issueCache.get(key);
  if (cached && cached.expires > now) return cached.issues;

  // Old entries are dropped as new ones are made, so the cache stays small.
  if (issueCache.size > 500) {
    for (const [oldKey, entry] of issueCache) if (entry.expires <= now) issueCache.delete(oldKey);
  }
  const issues = tracker
    .listInProgressFor(email, scope, githubUserId)
    .then((found) => found.map((issue): StandupIssue => ({ provider, ...issue })));
  issueCache.set(key, { expires: now + ISSUES_CACHE_MS, issues });
  issues.catch(() => issueCache.delete(key));
  return issues;
}

type ConnectedTracker = { connectionId: string; provider: TrackerProvider; tracker: Tracker };

/**
 * The GitHub accounts these people's own accounts are linked to, by GitHub's
 * user id, for finding them in GitHub before (or without) a public address.
 */
async function githubAccountsOf(userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ userId: accounts.userId, accountId: accounts.accountId })
    .from(accounts)
    .where(and(eq(accounts.providerId, 'github'), inArray(accounts.userId, userIds)));
  return new Map(rows.map((row) => [row.userId, row.accountId]));
}

/**
 * The trackers an organisation is connected to (or just one of them), each
 * ready to use, or what is wrong with it.
 */
async function trackersOf(organizationId: string, only?: TrackerProvider) {
  const rows = await db
    .select({ id: trackerConnections.id, provider: trackerConnections.provider })
    .from(trackerConnections)
    .where(
      and(
        eq(trackerConnections.organizationId, organizationId),
        only ? eq(trackerConnections.provider, only) : undefined,
      ),
    )
    .orderBy(asc(trackerConnections.provider));
  return Promise.all(
    rows.map(
      async ({
        id: connectionId,
        provider,
      }): Promise<{ provider: TrackerProvider; connected?: ConnectedTracker; problem?: string }> => {
        try {
          const tracker = await connectedTracker(organizationId, provider);
          return tracker ? { provider, connected: { connectionId, provider, tracker } } : { provider };
        } catch (error) {
          return { provider, problem: (error as Error).message };
        }
      },
    ),
  );
}

const problemWith = (provider: TrackerProvider, error: unknown) =>
  error instanceof TrackerError && error.kind === 'rejected'
    ? `${trackerNames[provider]} no longer accepts the saved details. An owner or admin needs to connect it again.`
    : `${trackerNames[provider]} could not be asked for issues just now.`;

/**
 * The issues in progress of these people, matched by email address, from each
 * tracker the organisation is connected to. A team's own tracker default
 * limits them to its Linear team or Jira project. Somebody the tracker does
 * not know has no issues, which is not an error; a tracker that cannot be
 * reached is reported once in `problems`, and the others still answer.
 */
async function issuesOf(
  organizationId: string,
  teamId: string | null,
  people: { userId: string; email: string }[],
): Promise<StandupIssuesState> {
  const connections = await trackersOf(organizationId);
  const byPerson = new Map<string, StandupIssue[]>(people.map((person) => [person.userId, []]));
  const problems: string[] = [];
  const githubAccounts = connections.some((connection) => connection.provider === 'github')
    ? await githubAccountsOf(people.map((person) => person.userId))
    : new Map<string, string>();

  for (const connection of connections) {
    const { provider, connected } = connection;
    if (!connected) {
      if (connection.problem) problems.push(connection.problem);
      continue;
    }
    const scope = (await teamTrackerDefault(teamId, provider))?.projectId ?? null;
    let failed = false;
    for (let start = 0; start < people.length && !failed; start += LOOKUPS_AT_ONCE) {
      await Promise.all(
        people.slice(start, start + LOOKUPS_AT_ONCE).map(async (person) => {
          try {
            const found = await inProgressFor(
              connected,
              organizationId,
              person.email,
              scope,
              provider === 'github' ? (githubAccounts.get(person.userId) ?? null) : null,
            );
            byPerson.get(person.userId)!.push(...found);
          } catch (error) {
            // One message for the tracker, however many people it failed for.
            if (!failed) problems.push(problemWith(provider, error));
            failed = true;
          }
        }),
      );
    }
  }

  return {
    connected: connections.length > 0,
    people: people.map((person) => ({ userId: person.userId, issues: byPerson.get(person.userId)! })),
    problems,
  };
}

// ── The summary ─────────────────────────────────────────────────────────────

/** What the summary of a day is made from. */
export type StandupSummaryInput = {
  name: string;
  day: string;
  questions: string[];
  people: { name: string; answers: string[] | null; issues: { key: string; title: string; url: string }[] }[];
  blockers: { text: string; name: string; issue: string | null }[];
  actions: { title: string; owner: string | null; done: boolean }[];
};

/**
 * The summary of a day as plain text for pasting into Slack, Teams or a
 * tracker comment. Like the other meetings', it uses no markup: bullets are
 * the • character. It is written in the language of `templates`, the day and
 * the built-in questions included.
 */
export function standupSummaryText(input: StandupSummaryInput, templates: SummaryTemplates = english) {
  const t = templates.standup;
  const lines = [t.title(input.name, dayLabel(input.day, templates)), ''];
  for (const person of input.people) {
    lines.push(person.name);
    const written = person.answers?.some((answer) => answer.trim()) ?? false;
    if (!written) lines.push(`  ${t.noUpdate}`);
    else {
      for (const [index, question] of input.questions.entries()) {
        const answer = person.answers?.[index]?.trim();
        if (answer) lines.push(`  ${questionText(question, templates)}: ${answer.replaceAll('\n', '\n    ')}`);
      }
    }
    for (const issue of person.issues) lines.push(`  • ${issue.key} ${issue.title} (${issue.url})`);
    lines.push('');
  }
  lines.push(t.blockers);
  if (input.blockers.length === 0) lines.push(`  ${t.none}`);
  for (const blocker of input.blockers) {
    const about = blocker.issue ? `, ${blocker.issue}` : '';
    lines.push(`• ${blocker.text} (${blocker.name}${about})`);
  }
  lines.push('', t.actionItems);
  if (input.actions.length === 0) lines.push(`  ${t.none}`);
  for (const action of input.actions) {
    const owner = action.owner ? `, ${action.owner}` : '';
    lines.push(`• ${action.title} (${action.done ? t.done : t.notDone}${owner})`);
  }
  return lines.join('\n');
}

/**
 * Daily stand-ups, the fifth kind of live meeting. They work like health
 * checks: changes are made through ordinary requests, and the WebSocket only
 * pushes the latest state to everyone who has the stand-up open.
 *
 * A stand-up is one meeting with one link. It has a "day" for each calendar
 * date, by the server's clock, made the first time the stand-up is opened that
 * day. Only today's day can be changed.
 */
export const standupRoutes: FastifyPluginAsync<{ pubsub: PubSub; presence: Presence }> = async (
  app,
  { pubsub, presence },
) => {
  // Everything here needs a signed-in member of an organisation.
  app.addHook('preValidation', app.requireOrg);

  const channelFor = standupChannelFor;

  /** The stand-up and the user's role, if it is in this organisation and the user is still a member of it. */
  async function findStandup(organizationId: string, id: string, userId: string) {
    if (!isUuid(id)) return undefined;
    const [row] = await db
      .select({ standup: standups, role: members.role })
      .from(standups)
      .innerJoin(
        members,
        and(eq(members.organizationId, standups.organizationId), eq(members.userId, userId)),
      )
      .where(and(eq(standups.id, id), eq(standups.organizationId, organizationId)));
    if (!row) return undefined;
    const orgCrypto = await getOrgCrypto(organizationId);
    return { ...row, standup: standupsCodec.decrypt(orgCrypto, row.standup) };
  }

  /** Whether the person is a team admin of the stand-up's team. */
  async function isTeamAdmin(standup: Standup, userId: string) {
    if (!standup.teamId) return false;
    const [row] = await db
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, standup.teamId), eq(teamMembers.userId, userId)));
    return row?.role === 'admin';
  }

  const canEditQuestions = async (standup: Standup, userId: string, role: string) =>
    standup.createdBy === userId || isAdmin(role) || (await isTeamAdmin(standup, userId));

  /** A day of the stand-up that exists, if it does. */
  const existingDay = loadExistingDay;

  /**
   * Today's day of the stand-up, made now if this is the first time it is
   * opened today. Two people opening it at once still make one day. A new day
   * ends whatever timer was left running on the one before.
   */
  const todaysDay = ensureTodaysStandupDay;

  /** The people a stand-up is for: its team, or everyone in the organisation. */
  function rosterOf(standup: Standup) {
    const columns = { userId: users.id, name: users.name, email: users.email };
    return standup.teamId
      ? db
          .select(columns)
          .from(teamMembers)
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(
            and(
              eq(teamMembers.teamId, standup.teamId),
              eq(teamMembers.organizationId, standup.organizationId),
            ),
          )
      : db
          .select(columns)
          .from(members)
          .innerJoin(users, eq(users.id, members.userId))
          .where(eq(members.organizationId, standup.organizationId));
  }

  const toPick = (row: typeof standupIssues.$inferSelect): StandupPick => ({
    pickId: row.id,
    provider: row.provider,
    id: row.issueId,
    key: row.key,
    title: row.title,
    url: row.url,
  });

  /** The people of a day, in the order they speak in. Past days only list who took part. */
  async function peopleOf(standup: Standup, day: Day | undefined, isToday: boolean) {
    const people = new Map<string, StandupPerson>();
    const former: StandupPerson[] = [];
    const personFor = (userId: string, name: string | null) => {
      let person = people.get(userId);
      if (!person) {
        person = { userId, name: name ?? 'Former member', here: false, answers: null, issues: [] };
        people.set(userId, person);
      }
      return person;
    };
    if (isToday) for (const person of await rosterOf(standup)) personFor(person.userId, person.name);

    const questionCount = (day?.questions ?? standup.questions).length;
    if (day) {
      const orgCrypto = await getOrgCrypto(standup.organizationId);
      const written = standupAnswersCodec.decryptAll(
        orgCrypto,
        await db
          .select({ id: standupAnswers.id, userId: standupAnswers.userId, answers: standupAnswers.answers, name: users.name })
          .from(standupAnswers)
          .leftJoin(users, eq(users.id, standupAnswers.userId))
          .where(eq(standupAnswers.dayId, day.id))
          .orderBy(asc(standupAnswers.updatedAt), asc(standupAnswers.id)),
      );
      for (const row of written) {
        const answers = Array.from({ length: questionCount }, (_, index) => row.answers[index] ?? '');
        if (row.userId) personFor(row.userId, row.name).answers = answers;
        else former.push({ userId: null, name: 'Former member', here: false, answers, issues: [] });
      }
      const picks = await db
        .select({ pick: standupIssues, name: users.name })
        .from(standupIssues)
        .leftJoin(users, eq(users.id, standupIssues.userId))
        .where(eq(standupIssues.dayId, day.id))
        .orderBy(asc(standupIssues.createdAt), asc(standupIssues.id));
      for (const { pick, name } of picks) {
        if (pick.userId) personFor(pick.userId, name).issues.push(toPick(standupIssuesCodec.decrypt(orgCrypto, pick)));
      }
    }
    const ordered = standupSpeakingOrder([...people.values()], standup.speakingOrder, day?.shuffleSeed ?? 0);
    return [...ordered, ...former];
  }

  /** What `viewerId` is allowed to see of the stand-up for a day right now. */
  async function loadState(
    organizationId: string,
    id: string,
    viewerId: string,
    requestedDay?: string,
  ): Promise<StandupState | undefined> {
    if (requestedDay !== undefined && !isDay(requestedDay)) return undefined;
    const found = await findStandup(organizationId, id, viewerId);
    if (!found) return undefined;
    const { standup, role } = found;

    const currentDay = today();
    const dayShown = requestedDay ?? currentDay;
    const isToday = dayShown === currentDay;
    // An archived stand-up is read-only, so it makes no new days.
    const day = isToday && !standup.archivedAt ? await todaysDay(standup) : await existingDay(standup.id, dayShown);
    if (!day && !isToday) return undefined;

    const participants = presence.list(channelFor(organizationId, standup.id));
    const here = new Set(participants.map((person) => person.userId));
    const people = (await peopleOf(standup, day, isToday)).map((person) => ({
      ...person,
      here: person.userId !== null && here.has(person.userId),
    }));

    const orgCrypto = await getOrgCrypto(organizationId);
    const blockers: StandupBlocker[] = [];
    const actions: StandupAction[] = [];
    if (day) {
      const rows = await db
        .select({ blocker: standupBlockers, name: users.name, pick: standupIssues, actionId: standupActions.id })
        .from(standupBlockers)
        .leftJoin(users, eq(users.id, standupBlockers.userId))
        .leftJoin(standupIssues, eq(standupIssues.id, standupBlockers.issueId))
        .leftJoin(standupActions, eq(standupActions.blockerId, standupBlockers.id))
        .where(eq(standupBlockers.dayId, day.id))
        .orderBy(asc(standupBlockers.createdAt), asc(standupBlockers.id));
      for (const row of rows) {
        const blocker = standupBlockersCodec.decrypt(orgCrypto, row.blocker);
        blockers.push({
          id: blocker.id,
          userId: blocker.userId,
          name: row.name ?? 'Former member',
          text: blocker.text,
          issue: row.pick ? toPick(standupIssuesCodec.decrypt(orgCrypto, row.pick)) : null,
          actionId: row.actionId,
        });
      }
    }
    // Open action items stay in view on every day until they are done.
    const actionRows = await db
      .select({
        action: standupActions,
        ownerName: users.name,
        day: standupDays.day,
      })
      .from(standupActions)
      .leftJoin(users, eq(users.id, standupActions.ownerId))
      .leftJoin(standupDays, eq(standupDays.id, standupActions.dayId))
      .where(
        and(
          eq(standupActions.standupId, standup.id),
          day
            ? or(isNull(standupActions.doneAt), eq(standupActions.dayId, day.id))
            : isNull(standupActions.doneAt),
        ),
      )
      .orderBy(asc(standupActions.createdAt), asc(standupActions.id));
    for (const row of actionRows) {
      const action = standupActionsCodec.decrypt(orgCrypto, row.action);
      actions.push({
        id: action.id,
        title: action.title,
        owner: action.ownerId
          ? { userId: action.ownerId, name: row.ownerName ?? 'Former member' }
          : null,
        done: action.doneAt !== null,
        day: row.day,
      });
    }

    const days = await db
      .select({ day: standupDays.day })
      .from(standupDays)
      .where(eq(standupDays.standupId, standup.id))
      .orderBy(desc(standupDays.day))
      .limit(DAYS_LISTED);

    return {
      id: standup.id,
      name: standup.name,
      teamId: standup.teamId,
      archived: standup.archivedAt !== null,
      canDelete: canDelete(standup, viewerId, role),
      facilitated: standup.facilitated,
      facilitatorId: standup.facilitatorId,
      canFacilitate: canFacilitate(standup, viewerId),
      canTakeOver: isAdmin(role) && standup.facilitatorId !== viewerId,
      canEditQuestions: await canEditQuestions(standup, viewerId, role),
      participants,
      order: standup.speakingOrder,
      questions: day?.questions ?? standup.questions,
      day: dayShown,
      today: currentDay,
      days: days.map((row) => row.day),
      live: isToday && (day?.live ?? false),
      speakerId: isToday ? (day?.speakerId ?? null) : null,
      people,
      blockers,
      actions,
    };
  }

  // The stand-ups in use, newest first, or with `?archived=true` the archived ones.
  // `?team=` limits them to one team's, or with `mine` to those of the person's teams.
  app.get<{ Querystring: { archived?: string; team?: string } }>('/api/standups', async (request) => {
    const [rows, orgCrypto] = await Promise.all([
      db
        .select({
          id: standups.id,
          name: standups.name,
          createdAt: standups.createdAt,
          archivedAt: standups.archivedAt,
          teamId: standups.teamId,
        })
        .from(standups)
        .where(
          and(
            eq(standups.organizationId, request.org!.organizationId),
            request.query.archived === 'true'
              ? isNotNull(standups.archivedAt)
              : isNull(standups.archivedAt),
            teamFilter(
              standups.teamId,
              request.org!.organizationId,
              request.org!.user.id,
              request.query.team,
            ),
          ),
        )
        .orderBy(desc(standups.archivedAt), desc(standups.createdAt), desc(standups.id)),
      getOrgCrypto(request.org!.organizationId),
    ]);
    return standupsCodec.decryptAll(orgCrypto, rows);
  });

  app.post('/api/standups', async (request) => {
    const body = createStandupSchema.safeParse(request.body);
    if (!body.success) fail(400, body.error.issues[0]?.message ?? 'A stand-up needs a name.');
    const { user, organizationId } = request.org!;
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    const teamId = await chosenTeam(organizationId, request.body);
    const orgCrypto = await getOrgCrypto(organizationId);
    const [standup] = await db
      .insert(standups)
      .values(
        standupsCodec.encrypt(orgCrypto, {
          organizationId,
          name: body.data.name,
          questions: body.data.questions ?? [...DEFAULT_STANDUP_QUESTIONS],
          teamId,
          createdBy: user.id,
          facilitatorId: user.id,
        }),
      )
      .returning({ id: standups.id });
    return standup!;
  });

  /** The day a request asks for: `?day=`, or today when it is left out. */
  const dayQuery = (request: { query: unknown }) => {
    const day = (request.query as { day?: string }).day;
    if (day !== undefined && !isDay(day)) fail(400, 'That is not a date.');
    return day;
  };

  app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
    '/api/standups/:id',
    async (request) => {
      const { user, organizationId } = request.org!;
      const day = dayQuery(request);
      if (!(await findStandup(organizationId, request.params.id, user.id))) {
        fail(404, 'Stand-up not found.');
      }
      return (
        (await loadState(organizationId, request.params.id, user.id, day)) ??
        fail(404, 'There is no stand-up for that day.')
      );
    },
  );

  // Each person's issues in progress in the tracker. They are kept apart from the
  // stand-up's own state because asking a tracker can be slow, or fail, and the
  // stand-up must not wait for it.
  app.get<{ Params: { id: string } }>('/api/standups/:id/issues', async (request) => {
    const { user, organizationId } = request.org!;
    const { standup } =
      (await findStandup(organizationId, request.params.id, user.id)) ??
      fail(404, 'Stand-up not found.');
    return issuesOf(organizationId, standup.teamId, await rosterOf(standup));
  });

  /**
   * Registers something people can do in a stand-up. It checks the stand-up
   * and the request body, runs `handler`, then tells everyone who has it open
   * that it changed. If `handler` resolves with something, that is the
   * response. An archived stand-up is read-only, so actions are refused on it
   * unless they are marked `whileArchived`. In a facilitated one, actions marked
   * `facilitatorOnly` are refused for everyone but the facilitator.
   */
  function action<Body>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<Body>,
    handler: (context: {
      standup: Standup;
      body: Body;
      userId: string;
      role: string;
      itemId: string | undefined;
    }) => Promise<unknown>,
    { whileArchived = false, facilitatorOnly = false } = {},
  ) {
    app.route<{ Params: { id: string; itemId?: string } }>({
      method,
      url: `/api/standups/:id${path}`,
      async handler(request, reply) {
        const { user, organizationId } = request.org!;
        const { standup, role } =
          (await findStandup(organizationId, request.params.id, user.id)) ??
          fail(404, 'Stand-up not found.');
        if (standup.archivedAt && !whileArchived) {
          fail(409, 'This stand-up is archived. Restore it to make changes.');
        }
        if (facilitatorOnly && !canFacilitate(standup, user.id)) {
          fail(403, 'Only the host can do that.');
        }
        const body = schema.safeParse(request.body ?? {});
        if (!body.success) fail(400, body.error.issues[0]?.message ?? 'Invalid request.');

        const result = await handler({
          standup,
          body: body.data,
          userId: user.id,
          role,
          itemId: request.params.itemId,
        });
        pubsub.publish(channelFor(organizationId, standup.id), 'changed');
        return result === undefined ? reply.code(204).send() : result;
      },
    });
  }

  const nothing = z.object({});

  /** Today's day, for something that changes it. A day that is over is read-only. */
  async function openDay(standup: Standup, day: string) {
    if (day !== today()) {
      fail(409, 'That day is over. Open today’s stand-up to make changes.');
    }
    return todaysDay(standup);
  }

  action('POST', '/name', renameStandupSchema, async ({ standup, body }) => {
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    await db
      .update(standups)
      .set(standupsCodec.encrypt(orgCrypto, { name: body.name }))
      .where(eq(standups.id, standup.id));
  });

  // Anyone who can rename a stand-up can move it to another team, or to the whole organisation.
  action('POST', '/team', meetingTeamSchema, async ({ standup, body }) => {
    await db
      .update(standups)
      .set({ teamId: await chosenTeam(standup.organizationId, body) })
      .where(eq(standups.id, standup.id));
  });

  // The facilitator or an owner or admin can turn facilitation on or off.
  action('POST', '/facilitated', facilitatedSchema, async ({ standup, body, userId, role }) => {
    if (standup.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    await db.update(standups).set({ facilitated: body.facilitated }).where(eq(standups.id, standup.id));
  });

  // Hands the role to someone else in the organisation. An owner or admin can
  // do this too, which is how they take it over when the facilitator has left.
  action('POST', '/facilitator', facilitatorSchema, async ({ standup, body, userId, role }) => {
    if (standup.facilitatorId !== userId && !isAdmin(role)) {
      fail(403, 'Only the host, an owner or an admin can do that.');
    }
    await requireMember(standup.organizationId, body.userId);
    await db.update(standups).set({ facilitatorId: body.userId }).where(eq(standups.id, standup.id));
  });

  action('POST', '/archive', nothing, async ({ standup }) => {
    await db.update(standups).set({ archivedAt: new Date() }).where(eq(standups.id, standup.id));
  });

  action(
    'POST',
    '/restore',
    nothing,
    async ({ standup }) => {
      await db.update(standups).set({ archivedAt: null }).where(eq(standups.id, standup.id));
    },
    { whileArchived: true },
  );

  // Deleting takes the stand-up's days, answers and action items with it.
  // Everyone who has it open is told, so their page can say so.
  app.delete<{ Params: { id: string } }>('/api/standups/:id', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    const { standup } =
      (await findStandup(organizationId, request.params.id, user.id)) ??
      fail(404, 'Stand-up not found.');
    if (!canDelete(standup, user.id, role)) {
      fail(403, 'Only whoever started the stand-up, an owner or an admin can delete it.');
    }
    await db.delete(standups).where(eq(standups.id, standup.id));
    pubsub.publish(channelFor(organizationId, standup.id), 'deleted');
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'meeting.deleted',
      targetType: 'meeting',
      targetId: standup.id,
      metadata: { meetingType: 'standup', name: standup.name, teamId: standup.teamId },
    });
    return reply.code(204).send();
  });

  /** The person must be in the organisation to own an action item or be the facilitator. */
  async function requireMember(organizationId: string, userId: string) {
    const [person] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, organizationId), eq(members.userId, userId)));
    if (!person) fail(404, 'That person is not in this organisation.');
  }

  // Changes what the stand-up asks. Today's day follows, unless people have
  // already answered the old questions; earlier days never change.
  action('POST', '/questions', standupQuestionsSchema, async ({ standup, body, userId, role }) => {
    if (!(await canEditQuestions(standup, userId, role))) {
      fail(403, 'Only whoever started the stand-up, a team admin, an owner or an admin can change the questions.');
    }
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    await db
      .update(standups)
      .set(standupsCodec.encrypt(orgCrypto, { questions: body.questions }))
      .where(eq(standups.id, standup.id));
    const day = await existingDay(standup.id, today());
    if (!day) return;
    const [answered] = await db
      .select({ id: standupAnswers.id })
      .from(standupAnswers)
      .where(eq(standupAnswers.dayId, day.id))
      .limit(1);
    if (!answered) {
      await db
        .update(standupDays)
        .set(standupDaysCodec.encrypt(orgCrypto, { questions: body.questions }))
        .where(eq(standupDays.id, day.id));
    }
  });

  action('POST', '/order', standupOrderSchema, async ({ standup, body }) => {
    await db.update(standups).set({ speakingOrder: body.order }).where(eq(standups.id, standup.id));
  }, { facilitatorOnly: true });

  // A new shuffle for today, for when the first one is not what the team wants.
  action('POST', '/shuffle', standupDaySchema, async ({ standup, body }) => {
    const day = await openDay(standup, body.day);
    await db
      .update(standupDays)
      .set({ shuffleSeed: Math.floor(Math.random() * 2 ** 31) })
      .where(eq(standupDays.id, day.id));
  }, { facilitatorOnly: true });

  // ── Live mode ─────────────────────────────────────────────────────────────

  /** The ids of the people in speaking order, as everyone sees them. */
  async function speakingOrderOf(standup: Standup, day: Day) {
    const people = await peopleOf(standup, day, true);
    return people.flatMap((person) => (person.userId ? [person.userId] : []));
  }

  action('POST', '/live/start', standupDaySchema, async ({ standup, body }) => {
    const day = await openDay(standup, body.day);
    const [first] = await speakingOrderOf(standup, day);
    if (!first) fail(409, 'There is nobody to take a turn.');
    await db
      .update(standupDays)
      .set({ live: true, speakerId: first })
      .where(eq(standupDays.id, day.id));
  }, { facilitatorOnly: true });

  action('POST', '/live/stop', standupDaySchema, async ({ standup, body }) => {
    const day = await openDay(standup, body.day);
    await db
      .update(standupDays)
      .set({ live: false, speakerId: null })
      .where(eq(standupDays.id, day.id));
  }, { facilitatorOnly: true });

  // Anyone, or in a facilitated stand-up only the facilitator, moves to the next
  // person. After the last one nobody is speaking, and the stand-up says so.
  action('POST', '/live/next', standupDaySchema, async ({ standup, body }) => {
    const day = await openDay(standup, body.day);
    if (!day.live) fail(409, 'The live stand-up has not started.');
    if (!day.speakerId) fail(409, 'Everyone has had their turn.');
    const order = await speakingOrderOf(standup, day);
    const position = order.indexOf(day.speakerId);
    // Someone who is no longer in the list: carry on from the start.
    const next = position === -1 ? order[0] : order[position + 1];
    await db
      .update(standupDays)
      .set({ speakerId: next ?? null })
      .where(eq(standupDays.id, day.id));
  }, { facilitatorOnly: true });

  // Gives the turn to someone in particular, or to nobody.
  action('POST', '/live/speaker', standupSpeakerSchema, async ({ standup, body }) => {
    const day = await openDay(standup, body.day);
    if (!day.live) fail(409, 'The live stand-up has not started.');
    if (body.userId && !(await speakingOrderOf(standup, day)).includes(body.userId)) {
      fail(404, 'That person is not in this stand-up.');
    }
    await db
      .update(standupDays)
      .set({ speakerId: body.userId })
      .where(eq(standupDays.id, day.id));
  }, { facilitatorOnly: true });

  // ── What people write ─────────────────────────────────────────────────────

  // Your own answers for today, written any time that day. Writing nothing at
  // all takes your update away again.
  action('POST', '/answers', standupAnswersSchema, async ({ standup, body, userId }) => {
    const day = await openDay(standup, body.day);
    const answers = day.questions.map((_, index) => body.answers[index] ?? '');
    if (answers.every((answer) => !answer.trim())) {
      await db
        .delete(standupAnswers)
        .where(and(eq(standupAnswers.dayId, day.id), eq(standupAnswers.userId, userId)));
      return;
    }
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    const encryptedAnswers = standupAnswersCodec.encrypt(orgCrypto, { answers }).answers;
    await db
      .insert(standupAnswers)
      .values({ organizationId: standup.organizationId, dayId: day.id, userId, answers: encryptedAnswers })
      .onConflictDoUpdate({
        target: [standupAnswers.dayId, standupAnswers.userId],
        set: { answers: encryptedAnswers, updatedAt: new Date() },
      });
  });

  // Ticks one of your own issues in progress to mention, or unticks it. Only an
  // issue the tracker lists for you right now can be ticked, so nobody can add
  // an issue (or a link) of their own.
  action('POST', '/issues', standupIssueSchema, async ({ standup, body, userId }) => {
    const day = await openDay(standup, body.day);
    const mine = and(
      eq(standupIssues.dayId, day.id),
      eq(standupIssues.userId, userId),
      eq(standupIssues.provider, body.provider),
      eq(standupIssues.issueId, body.issueId),
    );
    if (!body.picked) {
      await db.delete(standupIssues).where(mine);
      return;
    }

    const [person] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    const [connection] = await trackersOf(standup.organizationId, body.provider);
    if (connection?.problem) fail(409, connection.problem);
    if (!person || !connection?.connected) fail(404, `${trackerNames[body.provider]} is not connected.`);
    const scope = (await teamTrackerDefault(standup.teamId, body.provider))?.projectId ?? null;
    const githubUserId =
      body.provider === 'github' ? ((await githubAccountsOf([userId])).get(userId) ?? null) : null;
    let issues: StandupIssue[];
    try {
      issues = await inProgressFor(connection.connected, standup.organizationId, person.email, scope, githubUserId);
    } catch (error) {
      fail(502, problemWith(body.provider, error));
    }
    const issue = issues.find((candidate) => candidate.id === body.issueId);
    if (!issue) fail(404, 'That is not one of your issues in progress.');
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    await db
      .insert(standupIssues)
      .values(
        standupIssuesCodec.encrypt(orgCrypto, {
          organizationId: standup.organizationId,
          dayId: day.id,
          userId,
          provider: issue.provider,
          issueId: issue.id,
          key: issue.key,
          title: issue.title,
          url: issue.url,
        }),
      )
      .onConflictDoNothing();
  });

  // ── Blockers and action items ─────────────────────────────────────────────

  action('POST', '/blockers', standupBlockerSchema, async ({ standup, body, userId }) => {
    const day = await openDay(standup, body.day);
    if (body.pickId) {
      const [pick] = await db
        .select({ id: standupIssues.id })
        .from(standupIssues)
        .where(
          and(
            eq(standupIssues.id, body.pickId),
            eq(standupIssues.dayId, day.id),
            eq(standupIssues.userId, userId),
          ),
        );
      if (!pick) fail(404, 'Tick the issue you mean first.');
    }
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    await db.insert(standupBlockers).values(
      standupBlockersCodec.encrypt(orgCrypto, {
        organizationId: standup.organizationId,
        dayId: day.id,
        userId,
        text: body.text,
        issueId: body.pickId ?? null,
      }),
    );
  });

  /** A blocker of today's day, or a 404. Blockers of days that are over are read-only. */
  async function blockerIn(standup: Standup, blockerId = '') {
    if (!isUuid(blockerId)) fail(404, 'Blocker not found.');
    const [found] = await db
      .select({ blocker: standupBlockers, day: standupDays.day })
      .from(standupBlockers)
      .innerJoin(standupDays, eq(standupDays.id, standupBlockers.dayId))
      .where(and(eq(standupBlockers.id, blockerId), eq(standupDays.standupId, standup.id)));
    if (!found) fail(404, 'Blocker not found.');
    if (found.day !== today()) fail(409, 'That day is over, so its blockers can no longer change.');
    const orgCrypto = await getOrgCrypto(standup.organizationId);
    return standupBlockersCodec.decrypt(orgCrypto, found.blocker);
  }

  // Whoever raised a blocker can take it away, and so can the person who
  // started the stand-up, the facilitator, an owner and an admin.
  action('DELETE', '/blockers/:itemId', nothing, async ({ standup, itemId, userId, role }) => {
    const blocker = await blockerIn(standup, itemId);
    if (
      blocker.userId !== userId &&
      standup.createdBy !== userId &&
      standup.facilitatorId !== userId &&
      !isAdmin(role)
    ) {
      fail(403, 'Only whoever raised the blocker, the host, an owner or an admin can remove it.');
    }
    await db.delete(standupBlockers).where(eq(standupBlockers.id, blocker.id));
  });

  // Anyone can turn a blocker into an action item, with an owner if they know
  // who should pick it up. A blocker becomes one action item, once.
  action(
    'POST',
    '/blockers/:itemId/action',
    standupActionFromBlockerSchema,
    async ({ standup, itemId, body }) => {
      const blocker = await blockerIn(standup, itemId);
      const [existing] = await db
        .select({ id: standupActions.id })
        .from(standupActions)
        .where(eq(standupActions.blockerId, blocker.id));
      if (existing) fail(409, 'This blocker is already an action item.');
      if (body.ownerId) await requireMember(standup.organizationId, body.ownerId);
      const orgCrypto = await getOrgCrypto(standup.organizationId);
      await db.insert(standupActions).values(
        standupActionsCodec.encrypt(orgCrypto, {
          organizationId: standup.organizationId,
          standupId: standup.id,
          dayId: blocker.dayId,
          blockerId: blocker.id,
          title: blocker.text,
          ownerId: body.ownerId ?? null,
        }),
      );
    },
  );

  /** An action item of the stand-up, or a 404. */
  async function actionIn(standup: Standup, actionId = '') {
    if (!isUuid(actionId)) fail(404, 'Action item not found.');
    const [found] = await db
      .select({ id: standupActions.id })
      .from(standupActions)
      .where(and(eq(standupActions.id, actionId), eq(standupActions.standupId, standup.id)));
    return found ?? fail(404, 'Action item not found.');
  }

  action(
    'POST',
    '/actions/:itemId/owner',
    standupActionOwnerSchema,
    async ({ standup, itemId, body }) => {
      const item = await actionIn(standup, itemId);
      if (body.ownerId) await requireMember(standup.organizationId, body.ownerId);
      await db.update(standupActions).set({ ownerId: body.ownerId }).where(eq(standupActions.id, item.id));
    },
  );

  action(
    'POST',
    '/actions/:itemId/done',
    standupActionDoneSchema,
    async ({ standup, itemId, body }) => {
      const item = await actionIn(standup, itemId);
      await db
        .update(standupActions)
        .set({ doneAt: body.done ? new Date() : null })
        .where(eq(standupActions.id, item.id));
    },
  );

  action('DELETE', '/actions/:itemId', nothing, async ({ standup, itemId }) => {
    const item = await actionIn(standup, itemId);
    await db.delete(standupActions).where(eq(standupActions.id, item.id));
  });

  // ── The summary ───────────────────────────────────────────────────────────

  // The summary of a day, as text to copy. Without `?day=` it is today's.
  app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
    '/api/standups/:id/summary',
    async (request) => {
      const { user, organizationId } = request.org!;
      const state =
        (await loadState(organizationId, request.params.id, user.id, dayQuery(request))) ??
        fail(404, 'Stand-up not found.');
      const input: StandupSummaryInput = {
        name: state.name,
        day: state.day,
        questions: state.questions,
        people: state.people.map((person) => ({
          name: person.name,
          answers: person.answers,
          issues: person.issues,
        })),
        blockers: state.blockers.map((blocker) => ({
          text: blocker.text,
          name: blocker.name,
          issue: blocker.issue?.key ?? null,
        })),
        actions: state.actions.map((item) => ({
          title: item.title,
          owner: item.owner?.name ?? null,
          done: item.done,
        })),
      };
      return {
        name: state.name,
        day: state.day,
        text: standupSummaryText(input, await requestTemplates(request)),
      };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
    '/ws/standups/:id',
    { websocket: true },
    (socket, request) => {
      const { user, organizationId } = request.org!;
      const id = request.params.id;
      const day = request.query.day;
      const channel = channelFor(organizationId, id);
      if (!admitConnection(socket, request, channel, user.id)) return;

      // Sends are queued so that an older snapshot can never arrive after a
      // newer one. Membership is re-checked on every load. If the stand-up
      // does not exist or the person may not see it, the connection is dropped
      // at once.
      let queue = Promise.resolve();
      const sendState = (message: string) => {
        queue = queue
          .then(async () => {
            if (message === 'deleted') {
              socket.close(SESSION_DELETED_CLOSE_CODE, 'The stand-up was deleted.');
              return;
            }
            const state = await loadState(organizationId, id, user.id, day);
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
