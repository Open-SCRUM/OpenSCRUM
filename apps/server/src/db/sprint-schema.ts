import { date, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { SprintStatus, TrackerProvider } from '@openscrum/shared';
import { organisations, users } from './auth-schema.ts';
import { teams } from './team-schema.ts';

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' });

/**
 * A lightweight Sprint hub grouping per team (or organisation): links a sprint's
 * capacity plan, planning poker sessions, refinement meetings, daily stand-ups,
 * sprint reviews, retrospectives, health checks and action items in one place.
 * Optionally linked to a Jira sprint, Linear cycle, GitHub milestone or Azure
 * DevOps iteration, or created with custom dates.
 */
export const sprints = pgTable(
  'sprints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    /** The team the sprint belongs to; null for the whole organisation. */
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    goal: text('goal').notNull().default(''),
    /** 'planned', 'active' or 'completed'. */
    status: text('status').$type<SprintStatus>().notNull().default('active'),
    startDate: date('start_date', { mode: 'string' }),
    endDate: date('end_date', { mode: 'string' }),
    /** Optional external tracker sprint / cycle / milestone / iteration reference. */
    provider: text('provider').$type<TrackerProvider>(),
    externalSprintId: text('external_sprint_id'),
    boardId: text('board_id'),
    externalSprintName: text('external_sprint_name'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sprints_organization_id_idx').on(table.organizationId),
    index('sprints_team_id_idx').on(table.teamId),
  ],
);
