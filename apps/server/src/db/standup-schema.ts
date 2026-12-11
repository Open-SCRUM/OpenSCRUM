import type { StandupOrder, TrackerProvider } from '@openscrum/shared';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * A daily stand-up. It is one recurring meeting with one stable link: each
 * calendar day is a separate row in `standup_days`, made the first time the
 * stand-up is opened that day.
 */
export const standups = pgTable(
  'standups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    /** What each day asks. A day copies these when it is made. */
    questions: jsonb('questions').$type<string[]>().notNull(),
    /** The order people speak in during the live stand-up. */
    speakingOrder: text('speaking_order').$type<StandupOrder>().notNull().default('alphabetical'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Whether only the facilitator can start the live stand-up and move to the next person. */
    facilitated: boolean('facilitated').notNull().default(false),
    facilitatorId: uuid('facilitator_id').references(() => users.id, { onDelete: 'set null' }),
    /** The team the stand-up belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Optional Sprint hub this stand-up is grouped under. */
    sprintId: uuid('sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    /** When it was archived: hidden from the main list and read-only. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('standups_organization_id_idx').on(table.organizationId),
    index('standups_team_id_idx').on(table.teamId),
    index('standups_sprint_id_idx').on(table.sprintId),
  ],
);

/** One calendar day of a stand-up, by the server's date. */
export const standupDays = pgTable(
  'standup_days',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    standupId: uuid('standup_id')
      .notNull()
      .references(() => standups.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    /** The questions as they were when the day was made, so that later changes do not rewrite it. */
    questions: jsonb('questions').$type<string[]>().notNull(),
    /** Decides the order when it is shuffled. */
    shuffleSeed: integer('shuffle_seed').notNull(),
    /** Whether the live stand-up has been started, and whose turn it is. */
    live: boolean('live').notNull().default(false),
    speakerId: uuid('speaker_id').references(() => users.id, { onDelete: 'set null' }),
    /** Set when data retention has cleared what people wrote on the day and kept only the day itself. */
    reducedAt: timestamp('reduced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('standup_days_standup_day_unique').on(table.standupId, table.day),
    index('standup_days_organization_id_idx').on(table.organizationId),
  ],
);

/**
 * What one person wrote on one day, one answer per question. Null once the
 * person has deleted their account: the answers stay and show as from a
 * former member.
 */
export const standupAnswers = pgTable(
  'standup_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    dayId: uuid('day_id')
      .notNull()
      .references(() => standupDays.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    answers: jsonb('answers').$type<string[]>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('standup_answers_day_user_unique').on(table.dayId, table.userId),
    index('standup_answers_organization_id_idx').on(table.organizationId),
  ],
);

/**
 * A tracker issue someone ticked to mention. The issue's key, title and link
 * are copied, so the day reads the same later even if the issue changes or
 * the tracker is not reachable.
 */
export const standupIssues = pgTable(
  'standup_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    dayId: uuid('day_id')
      .notNull()
      .references(() => standupDays.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    provider: text('provider').$type<TrackerProvider>().notNull(),
    issueId: text('issue_id').notNull(),
    key: text('key').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('standup_issues_day_user_issue_unique').on(
      table.dayId,
      table.userId,
      table.provider,
      table.issueId,
    ),
    index('standup_issues_day_id_idx').on(table.dayId),
  ],
);

/** Something in someone's way, raised on a day. It can be turned into an action item. */
export const standupBlockers = pgTable(
  'standup_blockers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    dayId: uuid('day_id')
      .notNull()
      .references(() => standupDays.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    text: text('text').notNull(),
    /** The ticked issue it is about. */
    issueId: uuid('issue_id').references((): AnyPgColumn => standupIssues.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('standup_blockers_day_id_idx').on(table.dayId)],
);

/**
 * An action item, usually made from a blocker. It belongs to the stand-up, so
 * it stays in view on every day until it is done, even once the day it came
 * from has been removed.
 */
export const standupActions = pgTable(
  'standup_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    standupId: uuid('standup_id')
      .notNull()
      .references(() => standups.id, { onDelete: 'cascade' }),
    dayId: uuid('day_id').references(() => standupDays.id, { onDelete: 'set null' }),
    blockerId: uuid('blocker_id')
      .unique()
      .references(() => standupBlockers.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    doneAt: timestamp('done_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('standup_actions_standup_id_idx').on(table.standupId)],
);
