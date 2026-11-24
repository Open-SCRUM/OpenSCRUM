import { index, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';

/**
 * A SCRUM team inside an organisation. Meetings can belong to one (their
 * `team_id` column), and deleting the team sets that back to null, so the
 * meetings become organisation-wide. Teams group and default things; they do
 * not restrict who can see a meeting. Settings of a team's own (deck,
 * template, tracker defaults) will be columns or tables that reference `id`.
 */
export const teams = pgTable(
  'teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** A short code such as WEB: 2 to 10 capital letters or digits. Null if the team has none. */
    key: text('key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('teams_organization_id_idx').on(table.organizationId),
    // Null keys never clash with each other in PostgreSQL.
    unique('teams_organization_id_key_unique').on(table.organizationId, table.key),
  ],
);

/** Who is in a team. A person can be in any number of teams. */
export const teamMembers = pgTable(
  'team_members',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** 'admin' can manage the team's membership; 'member' cannot. */
    role: text('role').notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId] }),
    index('team_members_user_id_idx').on(table.userId),
    index('team_members_organization_id_idx').on(table.organizationId),
  ],
);
