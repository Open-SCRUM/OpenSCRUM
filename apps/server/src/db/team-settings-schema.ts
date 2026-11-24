import type { ActionDestination } from '@openscrum/shared';
import { index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { organisations } from './auth-schema.ts';
import { teams } from './team-schema.ts';

/**
 * A team's own settings, which override the organisation's. A column that is
 * null (or a team with no row) uses the organisation's default. Meetings copy
 * what they start with, so changing a setting here never changes a meeting
 * that already exists.
 */
export const teamSettings = pgTable(
  'team_settings',
  {
    teamId: uuid('team_id')
      .primaryKey()
      .references(() => teams.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** The deck new planning sessions start with. */
    cards: text('cards').array(),
    /** A built-in retrospective template. */
    retroTemplate: text('retro_template'),
    retroVotes: integer('retro_votes'),
    /**
     * Where the team imports stories from and sends action items to in the
     * organisation's connection: a Linear team, or a Jira project and issue type.
     */
    linearDestination: jsonb('linear_destination').$type<ActionDestination>(),
    jiraDestination: jsonb('jira_destination').$type<ActionDestination>(),
  },
  (table) => [index('team_settings_organization_id_idx').on(table.organizationId)],
);
