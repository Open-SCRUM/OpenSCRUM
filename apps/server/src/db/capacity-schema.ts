import { sql } from 'drizzle-orm';
import {
  date,
  index,
  integer,
  jsonb,
  pgTable,
  doublePrecision,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { TrackerProvider } from '@openscrum/shared';
import { organisations, users } from './auth-schema.ts';
import { sprints } from './sprint-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * A team's plan for one sprint (or one range of dates): who is away, and the
 * velocities that were typed in. A team, or the whole organisation (no team),
 * has at most one plan for each sprint, so opening it again later shows the
 * same numbers. Deleting the team deletes its plans.
 */
export const capacityPlans = pgTable(
  'capacity_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    /** The team the plan is for; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    /** Optional Sprint hub this plan is grouped under. */
    hubSprintId: uuid('hub_sprint_id').references(() => sprints.id, { onDelete: 'set null' }),
    /** What makes the sprint this one: `jira:123`, `linear:<cycle id>` or `dates:2025-11-03:2025-11-14`. */
    sprintKey: text('sprint_key').notNull(),
    /** Where the sprint comes from: 'tracker' for a Jira sprint or Linear cycle, 'dates' for typed-in dates. */
    kind: text('kind').$type<'dates' | 'tracker'>().notNull(),
    provider: text('provider').$type<TrackerProvider>(),
    /** The sprint's or cycle's id in the tracker. */
    sprintId: text('sprint_id'),
    /** Jira only: the scrum board the sprint is on, which velocity is read from. */
    boardId: text('board_id'),
    name: text('name').notNull(),
    /** Null while a tracker sprint has no dates and nobody has typed any. */
    startDate: date('start_date', { mode: 'string' }),
    endDate: date('end_date', { mode: 'string' }),
    /** Typed-in velocities for the closed sprints the tracker lists, most recent first; null keeps the tracker's. */
    velocityOverrides: jsonb('velocity_overrides').$type<(number | null)[]>().notNull().default(sql`'[]'::jsonb`),
    /** For a team without a tracker, or a tracker with no closed sprints yet. */
    manualVelocity: doublePrecision('manual_velocity'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** When anything in the plan last changed, which is what data retention goes by. */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('capacity_plans_organization_id_idx').on(table.organizationId),
    index('capacity_plans_hub_sprint_id_idx').on(table.hubSprintId),
    // Null teams never clash with each other in PostgreSQL, so each case has its own index.
    uniqueIndex('capacity_plans_team_sprint_idx')
      .on(table.teamId, table.sprintKey)
      .where(sql`${table.teamId} is not null`),
    uniqueIndex('capacity_plans_organisation_sprint_idx')
      .on(table.organizationId, table.sprintKey)
      .where(sql`${table.teamId} is null`),
  ],
);

/** How much of a sprint each person is available: days away, and the part of their time that is on this team. */
export const capacityAvailability = pgTable(
  'capacity_availability',
  {
    planId: uuid('plan_id')
      .notNull()
      .references(() => capacityPlans.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: organizationId(),
    /** In half days. */
    daysAway: doublePrecision('days_away').notNull().default(0),
    percent: integer('percent').notNull().default(100),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.planId, table.userId] }),
    index('capacity_availability_user_id_idx').on(table.userId),
    index('capacity_availability_organization_id_idx').on(table.organizationId),
  ],
);

/**
 * The tracker issues that were put in a plan's sprint from a planning session,
 * so that doing it again adds nothing and the page can show them as added.
 */
export const capacityAdditions = pgTable(
  'capacity_additions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => capacityPlans.id, { onDelete: 'cascade' }),
    organizationId: organizationId(),
    /** The issue's id in the tracker, which is what makes it the same issue. */
    externalId: text('external_id').notNull(),
    externalKey: text('external_key'),
    title: text('title').notNull(),
    /** The estimate the team agreed on, as the planning session had it. */
    estimate: text('estimate'),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('capacity_additions_plan_issue_unique').on(table.planId, table.externalId),
    index('capacity_additions_organization_id_idx').on(table.organizationId),
  ],
);
