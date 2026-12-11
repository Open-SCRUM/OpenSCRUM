import {
  boolean,
  check,
  date,
  index,
  jsonb,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { RETRO_COLUMNS, type RetroColumn, type TrackerProvider } from '@openscrum/shared';
import { organisations, users } from './auth-schema.ts';
import { guestColumns, guestLinkColumns } from './guest-schema.ts';
import { recurringMeetings } from './recurring-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

const retrospectiveId = () =>
  uuid('retrospective_id')
    .notNull()
    .references(() => retrospectives.id, { onDelete: 'cascade' });

/** A retrospective: a team writes, groups and votes on cards, then agrees action items. */
export const retrospectives = pgTable(
  'retrospectives',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The step it is on: write, group, vote or discuss. */
    phase: text('phase').notNull().default('write'),
    votesPerPerson: integer('votes_per_person').notNull().default(3),
    /**
     * The board's columns, copied here when it is started so that a later change
     * to a template never alters it. Retrospectives from before templates got
     * the original three through this default.
     */
    columns: jsonb('columns').$type<RetroColumn[]>().notNull().default(RETRO_COLUMNS),
    /**
     * Whether only the facilitator reveals the cards and moves between steps.
     * Writing, voting and action items stay open to everyone either way.
     */
    facilitated: boolean('facilitated').notNull().default(false),
    /** Who facilitates. Whoever starts a retrospective is its facilitator. */
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    /** When it was archived: hidden from the main list and read-only. */
    /** The team the meeting belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this retrospective is grouped under. */
    sprintId: uuid('sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    /** Whether only members of `teamId` (and invited guests) can see and join it. */
    isPrivate: boolean('is_private').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * For a retrospective started as async: when writing ends and the board
     * moves on. Null for a live one. It is async while this is set and
     * `asyncRevealedAt` is not.
     */
    asyncEndsAt: timestamp('async_ends_at', { withTimezone: true }),
    /** When the cards were revealed, at the end time or earlier. It is live from then on. */
    asyncRevealedAt: timestamp('async_revealed_at', { withTimezone: true }),
    /** When the reminder email went out, so that it only ever does once. */
    asyncRemindedAt: timestamp('async_reminded_at', { withTimezone: true }),
    /** Who has said they have finished writing. Only used for the progress the facilitator sees. */
    asyncFinishedBy: uuid('async_finished_by').array().notNull().default(sql`'{}'::uuid[]`),
    /** The icebreaker question shown, by its number (see ICEBREAKER_COUNT); null for none. */
    icebreaker: integer('icebreaker'),
    /** The recurring series that created it. One scheduled from it names it as `scheduled_from`. */
    seriesId: uuid('series_id').references(() => recurringMeetings.id, { onDelete: 'set null' }),
    /** For one the series created: the date and time it was scheduled for. One meeting per date. */
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
    ...guestLinkColumns(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('retrospectives_organization_id_idx').on(table.organizationId),
    index('retrospectives_sprint_id_idx').on(table.sprintId),
    uniqueIndex('retrospectives_series_date_unique').on(table.seriesId, table.scheduledFor),
  ],
);

/** Someone who joined a retrospective by its guest link (see guest-schema.ts). */
export const retrospectiveGuests = pgTable(
  'retrospective_guests',
  {
    ...guestColumns(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => retrospectives.id, { onDelete: 'cascade' }),
  },
  (table) => [index('retrospective_guests_meeting_id_idx').on(table.meetingId)],
);

export const retrospectiveGroups = pgTable('retrospective_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: organizationId(),
  retrospectiveId: retrospectiveId(),
  title: text('title').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const retrospectiveCards = pgTable(
  'retrospective_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    retrospectiveId: retrospectiveId(),
    /** The key of one of the retrospective's columns, such as went-well. */
    column: text('column').notNull(),
    text: text('text').notNull(),
    /** Who wrote it. Only used to hide the card from others; never sent to anyone. */
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    /**
     * The guest who wrote it, for a card written by one, used as `authorId`
     * is. When the guest is removed the card stays, written by nobody.
     */
    guestAuthorId: uuid('guest_author_id').references(() => retrospectiveGuests.id, {
      onDelete: 'set null',
    }),
    groupId: uuid('group_id').references(() => retrospectiveGroups.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('retrospective_cards_retrospective_id_idx').on(table.retrospectiveId)],
);

/**
 * How many votes a person has put on a card or group. The target is not a
 * foreign key because it is one of two tables; cards and groups do not change
 * once voting starts, and the votes go with the retrospective.
 */
export const retrospectiveVotes = pgTable(
  'retrospective_votes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    retrospectiveId: retrospectiveId(),
    // Null once the person has deleted their account; the votes stay.
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    // Or a guest of the retrospective. Their votes stay when the guest is
    // removed, so that the totals do not change.
    guestId: uuid('guest_id').references(() => retrospectiveGuests.id, { onDelete: 'set null' }),
    targetId: uuid('target_id').notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    uniqueIndex('retrospective_votes_unique').on(
      table.retrospectiveId,
      table.userId,
      table.targetId,
    ),
    // Nulls are distinct, so each of these only limits one kind of voter.
    uniqueIndex('retrospective_votes_guest_unique').on(
      table.retrospectiveId,
      table.guestId,
      table.targetId,
    ),
    // Never both; neither means someone who has since gone.
    check('retrospective_votes_one_voter', sql`${table.userId} is null or ${table.guestId} is null`),
  ],
);

export const retrospectiveActions = pgTable(
  'retrospective_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    retrospectiveId: retrospectiveId(),
    title: text('title').notNull(),
    /**
     * Who owns it. Cleared when they leave the team or the organisation (see
     * the migration's triggers), or delete their account; the item stays.
     */
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /**
     * When it was closed, done or dropped: null while it is open and on the
     * team's action list (see action-items.ts).
     */
    doneAt: timestamp('done_at', { withTimezone: true }),
    /** When it was dropped rather than done. `doneAt` is set too. */
    droppedAt: timestamp('dropped_at', { withTimezone: true }),
    /** The day it is due, if it has one. */
    dueOn: date('due_on', { mode: 'string' }),
    /** The due day the owner was last reminded of, so that each reminder goes once. */
    remindedOn: date('reminded_on', { mode: 'string' }),
    /**
     * Sending to a tracker: the row is claimed first (`sendClaimedAt`), so two
     * requests at once create one issue, and the issue is recorded once it
     * exists. A failed attempt releases the claim and keeps what went wrong.
     */
    sendClaimedAt: timestamp('send_claimed_at', { withTimezone: true }),
    sentProvider: text('sent_provider').$type<TrackerProvider>(),
    sentIssueKey: text('sent_issue_key'),
    sentIssueUrl: text('sent_issue_url'),
    sendError: text('send_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('retrospective_actions_retrospective_id_idx').on(table.retrospectiveId)],
);
