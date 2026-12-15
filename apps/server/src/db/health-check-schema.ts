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
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { TrackerProvider } from '@openscrum/shared';
import { organisations, users } from './auth-schema.ts';
import { guestColumns, guestLinkColumns } from './guest-schema.ts';
import { recurringMeetings } from './recurring-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * A team health check: the team rates a set of areas green, amber or red in
 * secret, then discusses the ones that stand out.
 */
export const healthChecks = pgTable(
  'health_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** 'setup' while the areas are chosen, 'voting' while votes are secret, then 'discuss'. */
    phase: text('phase').notNull().default('setup'),
    /** The area being discussed right now. */
    currentAreaId: uuid('current_area_id').references((): AnyPgColumn => healthCheckAreas.id, {
      onDelete: 'set null',
    }),
    /** Whether only the facilitator can reveal the votes and choose the area being discussed. */
    facilitated: boolean('facilitated').notNull().default(false),
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    /** The team the health check belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this health check is grouped under. */
    sprintId: uuid('sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    /** Whether only members of `teamId` (and invited guests) can see and join it. */
    isPrivate: boolean('is_private').notNull().default(false),
    /** When it was archived: hidden from the main list and read-only. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** When the votes were revealed; null until then. */
    revealedAt: timestamp('revealed_at', { withTimezone: true }),
    /**
     * For a health check started as async: when voting ends and votes are
     * revealed. Null for a live one. It is async while this is set and
     * `asyncRevealedAt` is not.
     */
    asyncEndsAt: timestamp('async_ends_at', { withTimezone: true }),
    /** When the async health check was revealed, at the end time or earlier. It is live from then on. */
    asyncRevealedAt: timestamp('async_revealed_at', { withTimezone: true }),
    /** When the reminder email went out, so that it only ever does once. */
    asyncRemindedAt: timestamp('async_reminded_at', { withTimezone: true }),
    /** The recurring series that created it. One scheduled from it names it as `scheduled_from`. */
    seriesId: uuid('series_id').references(() => recurringMeetings.id, { onDelete: 'set null' }),
    /** For one the series created: the date and time it was scheduled for. One meeting per date. */
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
    ...guestLinkColumns(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('health_checks_organization_id_idx').on(table.organizationId),
    index('health_checks_team_id_idx').on(table.teamId),
    index('health_checks_sprint_id_idx').on(table.sprintId),
    unique('health_checks_series_date_unique').on(table.seriesId, table.scheduledFor),
  ],
);

/** Someone who joined a health check by its guest link (see guest-schema.ts). */
export const healthCheckGuests = pgTable(
  'health_check_guests',
  {
    ...guestColumns(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => healthChecks.id, { onDelete: 'cascade' }),
  },
  (table) => [index('health_check_guests_meeting_id_idx').on(table.meetingId)],
);

/**
 * An area the team rates. Each health check has its own copy, so adding or
 * removing one never changes an earlier health check. Areas of different
 * health checks are matched by name when results are compared.
 */
export const healthCheckAreas = pgTable(
  'health_check_areas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    healthCheckId: uuid('health_check_id')
      .notNull()
      .references(() => healthChecks.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** What green and red look like for this area. */
    greenText: text('green_text').notNull().default(''),
    redText: text('red_text').notNull().default(''),
    position: integer('position').notNull(),
    /** The team's notes on the area. */
    notes: text('notes').notNull().default(''),
  },
  (table) => [index('health_check_areas_health_check_id_idx').on(table.healthCheckId)],
);

/**
 * One person's vote on one area. The person is only kept so that voting again
 * replaces the vote and you can see your own: no response ever says who voted
 * what. Null once the person has deleted their account; the vote stays.
 */
export const healthCheckVotes = pgTable(
  'health_check_votes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    healthCheckId: uuid('health_check_id')
      .notNull()
      .references(() => healthChecks.id, { onDelete: 'cascade' }),
    areaId: uuid('area_id')
      .notNull()
      .references(() => healthCheckAreas.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    // Or a guest of the health check. The vote stays when the guest is
    // removed, so that the results do not change.
    guestId: uuid('guest_id').references(() => healthCheckGuests.id, { onDelete: 'set null' }),
    /** 'green', 'amber' or 'red'. */
    rating: text('rating').notNull(),
    /** 'better', 'same' or 'worse'; null if the person gave no trend. */
    trend: text('trend'),
  },
  (table) => [
    unique('health_check_votes_area_user_unique').on(table.areaId, table.userId),
    // Nulls are distinct, so each of these only limits one kind of voter.
    unique('health_check_votes_area_guest_unique').on(table.areaId, table.guestId),
    // Never both; neither means someone who has since gone.
    check('health_check_votes_one_voter', sql`${table.userId} is null or ${table.guestId} is null`),
    index('health_check_votes_health_check_id_idx').on(table.healthCheckId),
  ],
);

/** An action item agreed in a health check, optionally about one area. */
export const healthCheckActions = pgTable(
  'health_check_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    healthCheckId: uuid('health_check_id')
      .notNull()
      .references(() => healthChecks.id, { onDelete: 'cascade' }),
    areaId: uuid('area_id').references(() => healthCheckAreas.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    /** Who owns it; see `retrospectiveActions`, which these columns match. */
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /** When it was closed, done or dropped: null while it is open. */
    doneAt: timestamp('done_at', { withTimezone: true }),
    /** When it was dropped rather than done. `doneAt` is set too. */
    droppedAt: timestamp('dropped_at', { withTimezone: true }),
    dueOn: date('due_on', { mode: 'string' }),
    /** The due day the owner was last reminded of. */
    remindedOn: date('reminded_on', { mode: 'string' }),
    /** Sending to a tracker, as for `retrospectiveActions`. */
    sendClaimedAt: timestamp('send_claimed_at', { withTimezone: true }),
    sentProvider: text('sent_provider').$type<TrackerProvider>(),
    sentIssueKey: text('sent_issue_key'),
    sentIssueUrl: text('sent_issue_url'),
    sendError: text('send_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('health_check_actions_health_check_id_idx').on(table.healthCheckId)],
);
