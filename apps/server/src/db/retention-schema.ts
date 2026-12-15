import { boolean, check, integer, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { organisations } from './auth-schema.ts';
import { healthChecks } from './health-check-schema.ts';
import { planningSessions } from './planning-schema.ts';
import { refinements } from './refinement-schema.ts';
import { retrospectives } from './retrospective-schema.ts';
import { sprintReviews } from './sprint-review-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * How long an organisation keeps its meetings. One row per organisation that
 * has ever saved the setting; no row means it is off. Kept in a table of its
 * own rather than on the organisations table.
 */
export const retentionSettings = pgTable('retention_settings', {
  organizationId: organizationId().primaryKey(),
  /** Whether old meetings are deleted at all. Off until an owner or admin turns it on. */
  enabled: boolean('enabled').notNull().default(false),
  /** Meetings not changed for more than this many days are deleted. */
  days: integer('days').notNull().default(90),
  /**
   * Keep each old meeting's name and date, and its stories' agreed estimates,
   * and delete everything else, instead of deleting the meeting.
   */
  keepSkeleton: boolean('keep_skeleton').notNull().default(false),
  /** Optional retention window (in days) for organisation audit log events; null keeps them indefinitely. */
  auditRetentionDays: integer('audit_retention_days'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The meetings that were reduced to a skeleton, so that they are not
 * reduced again on every run. Exactly one of the meeting columns is set, and
 * the row goes when the meeting does.
 */
export const retentionSkeletons = pgTable(
  'retention_skeletons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    planningSessionId: uuid('planning_session_id').references(() => planningSessions.id, {
      onDelete: 'cascade',
    }),
    retrospectiveId: uuid('retrospective_id').references(() => retrospectives.id, {
      onDelete: 'cascade',
    }),
    refinementId: uuid('refinement_id').references(() => refinements.id, { onDelete: 'cascade' }),
    healthCheckId: uuid('health_check_id').references(() => healthChecks.id, { onDelete: 'cascade' }),
    sprintReviewId: uuid('sprint_review_id').references(() => sprintReviews.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('retention_skeletons_planning_unique').on(table.planningSessionId),
    unique('retention_skeletons_retrospective_unique').on(table.retrospectiveId),
    unique('retention_skeletons_refinement_unique').on(table.refinementId),
    unique('retention_skeletons_health_check_unique').on(table.healthCheckId),
    unique('retention_skeletons_sprint_review_unique').on(table.sprintReviewId),
    check(
      'retention_skeletons_one_meeting',
      sql`num_nonnulls(${table.planningSessionId}, ${table.retrospectiveId}, ${table.refinementId}, ${table.healthCheckId}, ${table.sprintReviewId}) = 1`,
    ),
  ],
);
