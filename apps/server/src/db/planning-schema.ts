import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { organisations, users } from './auth-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * How a story stands with the issue it is linked to, for sending what was
 * changed in a meeting back to it. Planning poker and refinement stories both
 * have these.
 */
export const trackerSyncColumns = () => ({
  /**
   * What the tracker had when the issue was last read (imported, refreshed
   * or sent to): to tell what was edited here, and whether the issue changed
   * there since. `trackerLabels` is null for a story read before these were
   * kept, which has to be refreshed before it can be sent.
   */
  trackerTitle: text('tracker_title'),
  trackerDescription: text('tracker_description'),
  trackerLabels: text('tracker_labels').array(),
  /** The issue's own last-updated stamp, as the tracker gives it. */
  trackerUpdatedAt: text('tracker_updated_at'),
  /** The story's description as it was when last in step with the issue, to tell whether it has been edited. */
  syncedDescription: text('synced_description'),
  /** When changes last reached the tracker, or the issue was created there. */
  trackerSentAt: timestamp('tracker_sent_at', { withTimezone: true }),
  /** Why the last attempt to send changes or create the issue failed; null if it did not. */
  trackerError: text('tracker_error'),
  /**
   * Set while the story is being sent to its issue or its issue created, so
   * that two requests at once (two clicks, or two servers) do it once: an
   * issue is never created twice, nor a notes comment posted twice. A claim
   * older than a few minutes is from a request that died, and is taken over.
   */
  trackerClaimedAt: timestamp('tracker_claimed_at', { withTimezone: true }),
});

/** A planning poker session: a list of stories a team estimates together. */
export const planningSessions = pgTable(
  'planning_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The story being estimated right now. */
    currentStoryId: uuid('current_story_id').references((): AnyPgColumn => planningStories.id, {
      onDelete: 'set null',
    }),
    /**
     * The cards people vote with, besides ? and the break card. Sessions from
     * before cards could be chosen have the Fibonacci ones.
     */
    cards: text('cards').array().notNull().default(sql`'{0,1,2,3,5,8,13,21}'::text[]`),
    /**
     * Whether only the facilitator can reveal votes, vote again, save an
     * estimate, choose the next story and remove stories. When off, anyone can.
     */
    facilitated: boolean('facilitated').notNull().default(false),
    /** Who runs the session: whoever started it, until they hand the role on. */
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    /** Whether a facilitator of a facilitated session votes too. */
    facilitatorVotes: boolean('facilitator_votes').notNull().default(true),
    /**
     * The secret in the session's guest link, or null while guests cannot join.
     * Turning the link off or replacing it removes the guests who joined by it.
     */
    guestLink: text('guest_link').unique(),
    /**
     * When the guest link stops working, if whoever turned it on chose a time:
     * from then on nobody can join by it, and the guests who did are out.
     */
    guestLinkExpiresAt: timestamp('guest_link_expires_at', { withTimezone: true }),
    /** When the session was archived: hidden from the main list and read-only. */
    /** The team the meeting belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this session is grouped under. */
    sprintId: uuid('sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * For a session started as async: when voting ends, and everyone's votes
     * are revealed. Null for a live session. A session is async while this is
     * set and `asyncRevealedAt` is not.
     */
    asyncEndsAt: timestamp('async_ends_at', { withTimezone: true }),
    /** When the votes were revealed, at the end time or earlier. The session is live from then on. */
    asyncRevealedAt: timestamp('async_revealed_at', { withTimezone: true }),
    /** When the reminder email went out, so that it only ever does once. */
    asyncRemindedAt: timestamp('async_reminded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('planning_sessions_organization_id_idx').on(table.organizationId),
    index('planning_sessions_sprint_id_idx').on(table.sprintId),
  ],
);

export const planningStories = pgTable(
  'planning_stories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => planningSessions.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /**
     * Where the story sits in the session's list, counting from 0. Stories that
     * share a position (such as those made together by a refinement) are listed
     * by when they were created.
     */
    position: integer('position').notNull().default(0),
    /** The estimate the team agreed on, once there is one. */
    estimate: text('estimate'),
    /**
     * For a story imported from a tracker: which one ('jira' or 'linear'), the
     * issue's id there, its key (e.g. WEB-12) and a link to it. All null for a
     * story that was typed in.
     */
    source: text('source'),
    externalId: text('external_id'),
    externalKey: text('external_key'),
    externalUrl: text('external_url'),
    /** When the estimate was written to the issue in the tracker; null while it has not been. */
    estimateSentAt: timestamp('estimate_sent_at', { withTimezone: true }),
    /** Why the last attempt to write the estimate to the tracker failed; null if it did not. */
    estimateError: text('estimate_error'),
    /**
     * Markdown. For an imported story, this and the fields after it are copied
     * from the tracker, and replaced whenever the story is refreshed.
     */
    description: text('description'),
    issueType: text('issue_type'),
    status: text('status'),
    labels: text('labels').array().notNull().default(sql`'{}'::text[]`),
    assignee: text('assignee'),
    /** When the details above were last fetched from the tracker. */
    refreshedAt: timestamp('refreshed_at', { withTimezone: true }),
    ...trackerSyncColumns(),
    /** When the votes were revealed; null while voting is still secret. */
    revealedAt: timestamp('revealed_at', { withTimezone: true }),
    /** How many times "Vote again" was used, so the summary can say how many rounds it took. */
    revotes: integer('revotes').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('planning_stories_session_id_idx').on(table.sessionId),
    // An issue can only be imported into a session once.
    uniqueIndex('planning_stories_external_idx').on(
      table.sessionId,
      table.source,
      table.externalId,
    ),
  ],
);

/**
 * Someone who joined a session by its guest link. A guest is not a user and
 * not a member of the organisation: they can only reach this one session, and
 * only until `expiresAt`. The cookie holds a secret; only its hash is stored.
 */
export const planningGuests = pgTable(
  'planning_guests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => planningSessions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('planning_guests_session_id_idx').on(table.sessionId)],
);

/**
 * Someone who watches a session without voting, a member (`userId`) or a
 * guest (`guestId`): they are not waited for and cannot vote. Everyone else in
 * the session votes. Kept per session, so that leaving and coming back keeps it.
 */
export const planningObservers = pgTable(
  'planning_observers',
  {
    organizationId: organizationId(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => planningSessions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    guestId: uuid('guest_id').references(() => planningGuests.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Nulls are distinct, so each of these only limits one kind of person.
    unique('planning_observers_session_user_unique').on(table.sessionId, table.userId),
    unique('planning_observers_session_guest_unique').on(table.sessionId, table.guestId),
    // Always exactly one of them.
    check(
      'planning_observers_one_person',
      sql`(${table.userId} is null) <> (${table.guestId} is null)`,
    ),
  ],
);

/**
 * One person's vote on a story, by a member (`userId`) or a guest (`guestId`).
 * Voting again replaces it.
 */
export const planningVotes = pgTable(
  'planning_votes',
  {
    organizationId: organizationId(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => planningStories.id, { onDelete: 'cascade' }),
    // Set to null when the member deletes their account: the vote stays, so
    // past results do not change, but it no longer names anyone.
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    guestId: uuid('guest_id').references(() => planningGuests.id, { onDelete: 'cascade' }),
    value: text('value').notNull(),
  },
  (table) => [
    // Nulls are distinct, so each of these only limits one kind of voter.
    unique('planning_votes_story_user_unique').on(table.storyId, table.userId),
    unique('planning_votes_story_guest_unique').on(table.storyId, table.guestId),
    // Never both; neither means a member who has since deleted their account.
    check('planning_votes_one_voter', sql`${table.userId} is null or ${table.guestId} is null`),
  ],
);
