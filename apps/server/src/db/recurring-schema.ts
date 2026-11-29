import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { RecurringKind, RetroColumn } from '@openscrum/shared';
import { organisations, users } from './auth-schema.ts';
import { teams } from './team-schema.ts';

/** What each meeting of a series starts with, copied from the meeting it was scheduled from. */
export type RecurringSettings =
  | {
      kind: 'retrospective';
      columns: RetroColumn[];
      votesPerPerson: number;
      facilitated: boolean;
      /** Whether each one opens with an icebreaker; a new question is picked each time. */
      icebreaker: boolean;
      /** Whether each one is private to the team's members. */
      isPrivate?: boolean;
    }
  | {
      kind: 'health-check';
      areas: { name: string; green: string; red: string }[];
      facilitated: boolean;
      /** Whether each one is private to the team's members. */
      isPrivate?: boolean;
    };

/**
 * A scheduled meeting that may repeat: a retrospective or health check that a
 * job creates the day before each date (see recurring-meetings.ts), with the
 * same team and settings. A meeting it created points back at it
 * (`series_id`); the meeting it was scheduled from is `scheduled_from`.
 */
export const recurringMeetings = pgTable(
  'recurring_meetings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<RecurringKind>().notNull(),
    /** The team its meetings belong to; null for the whole organisation. A deleted team's series stops. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    settings: jsonb('settings').$type<RecurringSettings>().notNull(),
    /** The first date and time, which the calendar invite starts from. Never changes. */
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** The next date and time a meeting is due. Null once a meeting that does not repeat has been created. */
    nextAt: timestamp('next_at', { withTimezone: true }),
    /** An IANA time zone: later meetings keep the time of day there when the clocks change. */
    timeZone: text('time_zone').notNull(),
    /** How many weeks apart the meetings are; null for one that happens once. */
    repeatWeeks: integer('repeat_weeks'),
    /** While set, no meetings are created. */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    /** Who scheduled it, and so facilitates the meetings. Cleared when their account goes. */
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /**
     * The retrospective or health check it was scheduled from (of its `kind`).
     * Not a foreign key, as it is one of two tables; one series per meeting.
     * That meeting keeps its own `series_id`, the series that created it, if any.
     */
    scheduledFrom: uuid('scheduled_from'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('recurring_meetings_organization_id_idx').on(table.organizationId),
    uniqueIndex('recurring_meetings_scheduled_from_unique').on(table.scheduledFrom),
    index('recurring_meetings_next_at_idx').on(table.nextAt),
    check('recurring_meetings_repeat_weeks', sql`${table.repeatWeeks} between 1 and 4`),
  ],
);
