import { pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';
import { teams } from './team-schema.ts';

/**
 * An organisation's connection to a summary publishing service that is not an
 * issue tracker (currently Notion). Tokens are encrypted at rest with the
 * organisation's DEK (org-crypto.ts) and never sent to the browser.
 */
export const publisherConnections = pgTable(
  'publisher_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** Currently 'notion'. */
    provider: text('provider').$type<'notion'>().notNull(),
    /** Display label: Notion workspace or integration name. */
    label: text('label').notNull(),
    /** Stable workspace identifier so reconnecting to a different workspace does not collide with old pages. */
    workspaceId: text('workspace_id').notNull(),
    /** Pasted internal integration token, or connected through OAuth. */
    method: text('method').$type<'token' | 'oauth'>().notNull().default('token'),
    /** Access token / integration secret, encrypted with the organisation's DEK. */
    encryptedToken: text('encrypted_token').notNull(),
    /** OAuth refresh token if issued, encrypted with the organisation's DEK. */
    encryptedRefreshToken: text('encrypted_refresh_token'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('publisher_connections_organization_provider_idx').on(
      table.organizationId,
      table.provider,
    ),
  ],
);

/**
 * A Notion page or Linear Document that a meeting summary was published to, so
 * publishing again updates that page/document rather than creating a duplicate.
 * Stand-ups have one row per `day`; other meetings have `day = ''`.
 */
export const publishedSummaries = pgTable(
  'published_summaries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'notion' | 'linear'>().notNull(),
    meetingType: text('meeting_type').notNull(),
    meetingId: uuid('meeting_id').notNull(),
    day: text('day').notNull().default(''),
    /** Notion workspace id or Linear workspace label. */
    workspace: text('workspace').notNull(),
    /** Notion page ID or Linear Document ID. */
    externalId: text('external_id').notNull(),
    /** Notion: 'page' | 'database' | 'data_source'; Linear: 'project' | 'workspace'. */
    targetType: text('target_type').notNull(),
    /** Notion parent ID, or Linear project ID (null for workspace-level). */
    targetId: text('target_id'),
    /** Link to the published page/document, encrypted with the organisation's DEK. */
    url: text('url').notNull(),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('published_summaries_meeting_provider_idx').on(
      table.organizationId,
      table.provider,
      table.meetingType,
      table.meetingId,
      table.day,
    ),
  ],
);

/**
 * Where a team last published a summary for a given publisher (Notion or
 * Linear), offered first the next time. Comparing `updated_at` alongside
 * `confluence_team_targets.updated_at` also tells which publisher the team
 * used most recently.
 */
export const publisherTeamTargets = pgTable(
  'publisher_team_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'notion' | 'linear'>().notNull(),
    workspace: text('workspace').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('publisher_team_targets_team_provider_idx').on(table.teamId, table.provider),
  ],
);
