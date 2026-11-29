import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';
import { teams } from './team-schema.ts';

/**
 * Benchmark ("anchor") stories pinned per card value to keep planning poker
 * estimates calibrated over time. Scoped to an organisation and optionally a
 * team (`team_id = null` for organisation-wide references). Values are
 * snapshotted rather than linked to a planning session so archiving or data
 * retention cleanup never breaks them.
 */
export const referenceStories = pgTable(
  'reference_stories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** The team this reference belongs to; null for organisation-wide references. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    /** The card value this story exemplifies, e.g. "3", "5", "M". */
    cardValue: text('card_value').notNull(),
    /** Snapshot of the story title. */
    title: text('title').notNull(),
    /** Short summary of why this story is a good benchmark for `cardValue`. */
    notes: text('notes').notNull().default(''),
    /** Optional tracker issue key, e.g. "WEB-42". */
    issueKey: text('issue_key'),
    /** Optional tracker issue URL. */
    issueUrl: text('issue_url'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('reference_stories_org_team_idx').on(table.organizationId, table.teamId),
  ],
);
