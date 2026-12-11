import type { SprintGoalOutcome, SprintReviewReaction, TrackerProvider } from '@openscrum/shared';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { organisations, users } from './auth-schema.ts';
import { guestColumns, guestLinkColumns } from './guest-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * A Sprint review meeting: a team demos completed work from a sprint, captures
 * stakeholder feedback and reactions, records the sprint goal outcome, and
 * promotes follow-ups to team action items or tracker issues.
 */
export const sprintReviews = pgTable(
  'sprint_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The team the meeting belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this meeting is grouped under. */
    hubSprintId: uuid('hub_sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    /** Optional linked sprint, cycle, milestone or iteration in a connected tracker. */
    provider: text('provider').$type<TrackerProvider>(),
    sprintId: text('sprint_id'),
    boardId: text('board_id'),
    sprintName: text('sprint_name'),
    /** The sprint goal being reviewed. */
    sprintGoal: text('sprint_goal').notNull().default(''),
    /** 'met', 'partially-met' or 'missed'; null until recorded. */
    goalOutcome: text('goal_outcome').$type<SprintGoalOutcome>(),
    /** Outcome notes recorded during or after the review. */
    goalNotes: text('goal_notes').notNull().default(''),
    /** The agenda item currently being demoed. */
    currentItemId: uuid('current_item_id').references((): AnyPgColumn => sprintReviewItems.id, {
      onDelete: 'set null',
    }),
    /** Whether only the host can switch demo items, manage the agenda and record the goal outcome. */
    facilitated: boolean('facilitated').notNull().default(false),
    /** Who facilitates. Whoever starts a meeting is its facilitator. */
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    /** When the meeting was archived: hidden from the main list and read-only. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...guestLinkColumns(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sprint_reviews_organization_id_idx').on(table.organizationId),
    index('sprint_reviews_hub_sprint_id_idx').on(table.hubSprintId),
  ],
);

/** A stakeholder who joined a Sprint review meeting by its guest link (see guest-schema.ts). */
export const sprintReviewGuests = pgTable(
  'sprint_review_guests',
  {
    ...guestColumns(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => sprintReviews.id, { onDelete: 'cascade' }),
  },
  (table) => [index('sprint_review_guests_meeting_id_idx').on(table.meetingId)],
);

const sprintReviewId = () =>
  uuid('sprint_review_id')
    .notNull()
    .references(() => sprintReviews.id, { onDelete: 'cascade' });

/** One story or item on the live demo agenda of a Sprint review. */
export const sprintReviewItems = pgTable(
  'sprint_review_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    sprintReviewId: sprintReviewId(),
    position: integer('position').notNull().default(0),
    title: text('title').notNull(),
    /** Markdown description, copied from the tracker for imported items or typed in. */
    description: text('description'),
    source: text('source').$type<TrackerProvider>(),
    externalId: text('external_id'),
    externalKey: text('external_key'),
    externalUrl: text('external_url'),
    issueType: text('issue_type'),
    status: text('status'),
    labels: text('labels').array().notNull().default(sql`'{}'::text[]`),
    assignee: text('assignee'),
    /** Team or organisation member assigned to demo this item. */
    presenterId: uuid('presenter_id').references(() => users.id, { onDelete: 'set null' }),
    /** When the item was marked as demoed; null until demoed. */
    demoedAt: timestamp('demoed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sprint_review_items_review_id_idx').on(table.sprintReviewId),
    // An issue can only be imported into a review once.
    uniqueIndex('sprint_review_items_external_idx').on(
      table.sprintReviewId,
      table.source,
      table.externalId,
    ),
  ],
);

/**
 * An action item agreed during a Sprint review (standalone or promoted from
 * stakeholder feedback). Appears on the team's action list (see action-items.ts).
 */
export const sprintReviewActions = pgTable(
  'sprint_review_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    sprintReviewId: sprintReviewId(),
    title: text('title').notNull(),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    doneAt: timestamp('done_at', { withTimezone: true }),
    droppedAt: timestamp('dropped_at', { withTimezone: true }),
    dueOn: date('due_on', { mode: 'string' }),
    remindedOn: date('reminded_on', { mode: 'string' }),
    sendClaimedAt: timestamp('send_claimed_at', { withTimezone: true }),
    sentProvider: text('sent_provider').$type<TrackerProvider>(),
    sentIssueKey: text('sent_issue_key'),
    sentIssueUrl: text('sent_issue_url'),
    sendError: text('send_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('sprint_review_actions_review_id_idx').on(table.sprintReviewId)],
);

/**
 * Feedback left on a demoed item by a member or a stakeholder guest.
 * Can be promoted into a team action item or a new issue in a connected tracker.
 */
export const sprintReviewFeedback = pgTable(
  'sprint_review_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    sprintReviewId: sprintReviewId(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => sprintReviewItems.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    guestAuthorId: uuid('guest_author_id').references(() => sprintReviewGuests.id, { onDelete: 'set null' }),
    /** Kept as written so stakeholder names stay in the summary after their guest session expires. */
    authorName: text('author_name').notNull(),
    text: text('text').notNull(),
    /** Set when promoted to a team action item in this review. */
    actionId: uuid('action_id').references(() => sprintReviewActions.id, { onDelete: 'set null' }),
    /** Set when promoted directly to a new issue in a connected tracker. */
    sendClaimedAt: timestamp('send_claimed_at', { withTimezone: true }),
    sentProvider: text('sent_provider').$type<TrackerProvider>(),
    sentIssueKey: text('sent_issue_key'),
    sentIssueUrl: text('sent_issue_url'),
    sendError: text('send_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sprint_review_feedback_review_id_idx').on(table.sprintReviewId),
    index('sprint_review_feedback_item_id_idx').on(table.itemId),
    check('sprint_review_feedback_one_author', sql`${table.authorId} is null or ${table.guestAuthorId} is null`),
  ],
);

/** One person's reaction on a demoed item, by a member or a stakeholder guest. */
export const sprintReviewReactions = pgTable(
  'sprint_review_reactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    sprintReviewId: sprintReviewId(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => sprintReviewItems.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    guestId: uuid('guest_id').references(() => sprintReviewGuests.id, { onDelete: 'cascade' }),
    reaction: text('reaction').$type<SprintReviewReaction>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sprint_review_reactions_review_id_idx').on(table.sprintReviewId),
    uniqueIndex('sprint_review_reactions_user_unique').on(table.itemId, table.userId, table.reaction),
    uniqueIndex('sprint_review_reactions_guest_unique').on(table.itemId, table.guestId, table.reaction),
    check('sprint_review_reactions_one_person', sql`${table.userId} is null or ${table.guestId} is null`),
  ],
);
