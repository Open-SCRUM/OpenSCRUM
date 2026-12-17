import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organisations } from './auth-schema.ts';

/**
 * Optional per-organisation quota overrides and display metadata, managed via
 * the internal operator quota API. Null numeric fields inherit the instance's
 * configured defaults; 0 means unlimited.
 */
export const organisationQuotas = pgTable('organisation_quotas', {
  organizationId: uuid('organization_id')
    .primaryKey()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  planLabel: text('plan_label'),
  billingStatus: text('billing_status'),
  billingSummary: text('billing_summary'),
  maxTeams: integer('max_teams'),
  maxMembers: integer('max_members'),
  maxMeetings: integer('max_meetings'),
  maxStories: integer('max_stories'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
