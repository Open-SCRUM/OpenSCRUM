import { check, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { organisations, users } from './auth-schema.ts';

/**
 * The shared timer of a planning session, retrospective or refinement meeting.
 * A meeting has at most one; stopping it deletes the row. The meeting is not a
 * foreign key because it may be in any of three tables, so a trigger (see the
 * migration that created this table) deletes the timer when its meeting goes.
 */
export const meetingTimers = pgTable(
  'meeting_timers',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** 'planning', 'retrospective', 'refinement', 'standup' or 'sprint-review'. */
    kind: text('kind').notNull(),
    meetingId: uuid('meeting_id').notNull(),
    /** When a running timer ends. Null while it is paused. */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    /** What a paused timer has left. Null while it is running. */
    remainingMs: integer('remaining_ms'),
    startedBy: uuid('started_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.kind, table.meetingId] }),
    check(
      'meeting_timers_kind_check',
      sql`${table.kind} in ('planning', 'retrospective', 'refinement', 'standup', 'sprint-review')`,
    ),
    // Running (ends_at) or paused (remaining_ms), never both or neither.
    check('meeting_timers_state_check', sql`(${table.endsAt} is null) <> (${table.remainingMs} is null)`),
  ],
);
