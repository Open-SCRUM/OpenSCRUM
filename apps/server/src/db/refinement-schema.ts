import {
  boolean,
  check,
  index,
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
import { guestColumns, guestLinkColumns } from './guest-schema.ts';
import { trackerSyncColumns } from './planning-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/** A refinement meeting: a team walks through upcoming stories and decides if they are ready to estimate. */
export const refinements = pgTable(
  'refinements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The story being discussed right now. */
    currentStoryId: uuid('current_story_id').references((): AnyPgColumn => refinementStories.id, {
      onDelete: 'set null',
    }),
    /**
     * Whether only the facilitator can choose the story being discussed and
     * record its outcome. Off unless someone switches it on.
     */
    facilitated: boolean('facilitated').notNull().default(false),
    /** Who facilitates. Whoever starts a meeting is its facilitator. */
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    /** When the meeting was archived: hidden from the main list and read-only. */
    /** The team the meeting belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this meeting is grouped under. */
    sprintId: uuid('sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * For a meeting started with pre-meeting async prep: when prep ends and
     * answers are revealed. Null for a live one. Prep is open while this is
     * set and `asyncRevealedAt` is not.
     */
    asyncEndsAt: timestamp('async_ends_at', { withTimezone: true }),
    /** When async prep was revealed, at the end time or earlier. The meeting is live from then on. */
    asyncRevealedAt: timestamp('async_revealed_at', { withTimezone: true }),
    /** When the reminder email went out, so that it only ever does once. */
    asyncRemindedAt: timestamp('async_reminded_at', { withTimezone: true }),
    ...guestLinkColumns(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('refinements_organization_id_idx').on(table.organizationId),
    index('refinements_sprint_id_idx').on(table.sprintId),
  ],
);

/** Someone who joined a refinement meeting by its guest link (see guest-schema.ts). */
export const refinementGuests = pgTable(
  'refinement_guests',
  {
    ...guestColumns(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => refinements.id, { onDelete: 'cascade' }),
  },
  (table) => [index('refinement_guests_meeting_id_idx').on(table.meetingId)],
);

/**
 * A story in a refinement meeting. The tracker columns work as they do for a
 * planning poker story, and are copied from here when the story is planned.
 */
export const refinementStories = pgTable(
  'refinement_stories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    refinementId: uuid('refinement_id')
      .notNull()
      .references(() => refinements.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    source: text('source'),
    externalId: text('external_id'),
    externalKey: text('external_key'),
    externalUrl: text('external_url'),
    /** Markdown. Copied from the tracker for an imported story. */
    description: text('description'),
    issueType: text('issue_type'),
    status: text('status'),
    labels: text('labels').array().notNull().default(sql`'{}'::text[]`),
    assignee: text('assignee'),
    refreshedAt: timestamp('refreshed_at', { withTimezone: true }),
    ...trackerSyncColumns(),
    /** The acceptance criteria section as it was last written into the issue's description. */
    sentCriteria: text('sent_criteria'),
    /** The team's notes and decisions. */
    notes: text('notes').notNull().default(''),
    /** The comment the notes were posted as on the issue (one per meeting), and the notes it holds. */
    notesCommentId: text('notes_comment_id'),
    sentNotes: text('sent_notes'),
    /** 'ready', 'needs-work' or 'split'; null until the team decides. */
    outcome: text('outcome'),
    /** For a split: the titles of the new stories. */
    splitTitles: text('split_titles').array().notNull().default(sql`'{}'::text[]`),
    /** When the "Do we understand this?" answers were revealed; null while they are secret. */
    revealedAt: timestamp('revealed_at', { withTimezone: true }),
    /** When the story was handed over to planning poker. */
    plannedAt: timestamp('planned_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('refinement_stories_refinement_id_idx').on(table.refinementId),
    // An issue can only be imported into a meeting once.
    uniqueIndex('refinement_stories_external_idx').on(
      table.refinementId,
      table.source,
      table.externalId,
    ),
  ],
);

/**
 * An issue created in a tracker for one of the stories a Split listed, by its
 * title. Each is claimed while it is being created, as a typed-in story is, so
 * it is only ever created once.
 */
export const refinementSplitIssues = pgTable(
  'refinement_split_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => refinementStories.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** Keyed HMAC-SHA256 of the plaintext title (with the org DEK) for deduplication and claiming. */
    titleHash: text('title_hash'),
    /** The tracker, the issue's id, key and link once it exists. */
    source: text('source'),
    externalId: text('external_id'),
    externalKey: text('external_key'),
    externalUrl: text('external_url'),
    createClaimedAt: timestamp('create_claimed_at', { withTimezone: true }),
    /** Why the last attempt to create it failed; null if it did not. */
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('refinement_split_issues_story_title_unique').on(table.storyId, table.title),
    uniqueIndex('refinement_split_issues_story_title_hash_unique')
      .on(table.storyId, table.titleHash)
      .where(sql`${table.titleHash} is not null`),
  ],
);

/** An acceptance criterion on a story: one line of its checklist. */
export const refinementCriteria = pgTable(
  'refinement_criteria',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => refinementStories.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    done: boolean('done').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('refinement_criteria_story_id_idx').on(table.storyId)],
);

/**
 * One person's answer to "Do we understand this?", by a member (`userId`) or
 * a guest (`guestId`). Answering again replaces it.
 */
export const refinementChecks = pgTable(
  'refinement_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => refinementStories.id, { onDelete: 'cascade' }),
    // Null once the person has deleted their account; the answer stays.
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    // A guest's answer goes with them, as a planning guest's vote does.
    guestId: uuid('guest_id').references(() => refinementGuests.id, { onDelete: 'cascade' }),
    value: text('value').notNull(),
  },
  (table) => [
    unique('refinement_checks_story_user_unique').on(table.storyId, table.userId),
    // Nulls are distinct, so each of these only limits one kind of person.
    unique('refinement_checks_story_guest_unique').on(table.storyId, table.guestId),
    // Never both; neither means a member who has since deleted their account.
    check('refinement_checks_one_person', sql`${table.userId} is null or ${table.guestId} is null`),
  ],
);
