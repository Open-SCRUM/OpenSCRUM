import type { TrackerProvider } from '@openscrum/shared';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { organisations, users } from './auth-schema.ts';
import { capacityPlans } from './capacity-schema.ts';
import { guestColumns, guestLinkColumns } from './guest-schema.ts';
import { planningGuests, planningSessions } from './planning-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * A Fist of Five (1–5) sprint confidence vote, attached to a planning poker
 * session, attached to a capacity plan, or run as a quick standalone check.
 *
 * When attached to a planning session (`planningSessionId`), host mode,
 * observers, and guest links are inherited from that session so there is a
 * single source of truth. Otherwise the vote uses its own host mode,
 * observers, and guest link columns.
 */
export const confidenceVotes = pgTable(
  'confidence_votes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    /** Optional custom prompt; empty string falls back to the localized default question. */
    prompt: text('prompt').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The team this check belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this check is grouped under. */
    sprintId: uuid('sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    /** Set when run at the end of a planning poker session. */
    planningSessionId: uuid('planning_session_id').references(() => planningSessions.id, {
      onDelete: 'cascade',
    }),
    /** Set when run at the end of a capacity plan. */
    capacityPlanId: uuid('capacity_plan_id').references(() => capacityPlans.id, {
      onDelete: 'cascade',
    }),
    /** Host mode for standalone or capacity-attached confidence votes. */
    facilitated: boolean('facilitated').notNull().default(false),
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    facilitatorVotes: boolean('facilitator_votes').notNull().default(true),
    /** Current voting round (starts at 1, increments on each re-vote). */
    round: integer('round').notNull().default(1),
    /** When the current round's votes were revealed; null while voting is secret. */
    revealedAt: timestamp('revealed_at', { withTimezone: true }),
    /** When a standalone confidence vote was archived (read-only). */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...guestLinkColumns(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('confidence_votes_organization_id_idx').on(table.organizationId),
    index('confidence_votes_team_id_idx').on(table.teamId),
    index('confidence_votes_sprint_id_idx').on(table.sprintId),
    uniqueIndex('confidence_votes_planning_session_id_idx')
      .on(table.planningSessionId)
      .where(sql`${table.planningSessionId} is not null`),
    uniqueIndex('confidence_votes_capacity_plan_id_idx')
      .on(table.capacityPlanId)
      .where(sql`${table.capacityPlanId} is not null`),
    check(
      'confidence_votes_at_most_one_parent',
      sql`${table.planningSessionId} is null or ${table.capacityPlanId} is null`,
    ),
  ],
);

/** Someone who joined a standalone or capacity confidence vote via its guest link. */
export const confidenceVoteGuests = pgTable(
  'confidence_vote_guests',
  {
    ...guestColumns(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => confidenceVotes.id, { onDelete: 'cascade' }),
  },
  (table) => [index('confidence_vote_guests_meeting_id_idx').on(table.meetingId)],
);

/** Observers for a standalone or capacity confidence vote (planning-attached votes use `planning_observers`). */
export const confidenceVoteObservers = pgTable(
  'confidence_vote_observers',
  {
    organizationId: organizationId(),
    confidenceVoteId: uuid('confidence_vote_id')
      .notNull()
      .references(() => confidenceVotes.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    guestId: uuid('guest_id').references(() => confidenceVoteGuests.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('confidence_vote_observers_vote_user_unique').on(table.confidenceVoteId, table.userId),
    unique('confidence_vote_observers_vote_guest_unique').on(table.confidenceVoteId, table.guestId),
    check(
      'confidence_vote_observers_one_person',
      sql`(${table.userId} is null) <> (${table.guestId} is null)`,
    ),
  ],
);

/**
 * One person's secret 1–5 vote in the current round, by an organisation member,
 * a confidence-vote guest, or a planning poker guest.
 */
export const confidenceVoteBallots = pgTable(
  'confidence_vote_ballots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    confidenceVoteId: uuid('confidence_vote_id')
      .notNull()
      .references(() => confidenceVotes.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    guestId: uuid('guest_id').references(() => confidenceVoteGuests.id, { onDelete: 'set null' }),
    planningGuestId: uuid('planning_guest_id').references(() => planningGuests.id, {
      onDelete: 'cascade',
    }),
    /** Fist of Five score: integer 1 through 5. */
    value: integer('value').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('confidence_vote_ballots_vote_id_idx').on(table.confidenceVoteId),
    unique('confidence_vote_ballots_vote_user_unique').on(table.confidenceVoteId, table.userId),
    unique('confidence_vote_ballots_vote_guest_unique').on(table.confidenceVoteId, table.guestId),
    unique('confidence_vote_ballots_vote_planning_guest_unique').on(
      table.confidenceVoteId,
      table.planningGuestId,
    ),
    check('confidence_vote_ballots_value_range', sql`${table.value} >= 1 and ${table.value} <= 5`),
    check(
      'confidence_vote_ballots_one_voter',
      sql`((case when ${table.userId} is not null then 1 else 0 end) + (case when ${table.guestId} is not null then 1 else 0 end) + (case when ${table.planningGuestId} is not null then 1 else 0 end)) <= 1`,
    ),
  ],
);

/**
 * An action item promoted from a confidence vote risk or concern.
 * Appears on the team's action list (see action-items.ts) and can be sent to trackers.
 */
export const confidenceVoteActions = pgTable(
  'confidence_vote_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    confidenceVoteId: uuid('confidence_vote_id')
      .notNull()
      .references(() => confidenceVotes.id, { onDelete: 'cascade' }),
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
  (table) => [index('confidence_vote_actions_vote_id_idx').on(table.confidenceVoteId)],
);

/** A brief risk note raised during a confidence vote; can be promoted to a team action item. */
export const confidenceVoteRisks = pgTable(
  'confidence_vote_risks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    confidenceVoteId: uuid('confidence_vote_id')
      .notNull()
      .references(() => confidenceVotes.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    guestAuthorId: uuid('guest_author_id').references(() => confidenceVoteGuests.id, {
      onDelete: 'set null',
    }),
    planningGuestAuthorId: uuid('planning_guest_author_id').references(() => planningGuests.id, {
      onDelete: 'set null',
    }),
    /** Kept as written so names remain in exported summaries after guest expiry. */
    authorName: text('author_name').notNull(),
    text: text('text').notNull(),
    /** Set when promoted to a team action item. */
    actionId: uuid('action_id').references(() => confidenceVoteActions.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('confidence_vote_risks_vote_id_idx').on(table.confidenceVoteId)],
);
