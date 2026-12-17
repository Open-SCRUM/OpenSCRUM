// Users are global; everything else belongs to an organisation. Every table
// added here must reference `organisations.id` through an `organization_id`
// column (the spelling Better Auth uses for its own tables). A self-hosted
// install simply has a single organisation.
export * from './action-item-schema.ts';
export * from './api-token-schema.ts';
export * from './audit-schema.ts';
export * from './auth-schema.ts';
export * from './capacity-schema.ts';
export * from './chat-bot-schema.ts';
export * from './confidence-vote-schema.ts';
export * from './desktop-auth-schema.ts';
export * from './error-schema.ts';
export * from './health-check-schema.ts';
export * from './instance-settings-schema.ts';
export * from './job-run-schema.ts';
export * from './org-quota-schema.ts';
export * from './planning-schema.ts';
export * from './publishers-schema.ts';
export * from './reference-story-schema.ts';
export * from './realtime-schema.ts';
export * from './recurring-schema.ts';
export * from './refinement-schema.ts';
export * from './retention-schema.ts';
export * from './retrospective-schema.ts';
export * from './sign-in-schema.ts';
export * from './sprint-review-schema.ts';
export * from './sprint-schema.ts';
export * from './standup-schema.ts';
export * from './team-schema.ts';
export * from './team-settings-schema.ts';
export * from './tracker-schema.ts';
export * from './timer-schema.ts';
export * from './webhook-schema.ts';

// The rate limits' counts, shared by every instance so that limits hold across
// copies and restarts (see rate-limits.ts). They belong to the whole instance,
// not to an organisation, and are deleted once their window is over.
import { bigint, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Better Auth's own limits on signing in and inviting (`rateLimit` in auth.ts), keyed by address and route. */
export const rateLimits = pgTable('rate_limits', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  /** When the last request counted was made, in milliseconds since 1970. */
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

/** The server's other limits: how many times something was done since `resets_at` was set. */
export const rateLimitCounters = pgTable(
  'rate_limit_counters',
  {
    /** The limit's name and a keyed hash of what it counts (an address, a person, an organisation), never the thing itself. */
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    /** When the count starts again from nothing. */
    resetsAt: timestamp('resets_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('rate_limit_counters_resets_at_idx').on(table.resetsAt)],
);

// Meeting summaries published to Confluence through the organisation's Jira
// Cloud connection (confluence.ts).
import { uniqueIndex } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';
import { teams } from './team-schema.ts';

/**
 * The Confluence page a meeting's summary was published to, so that publishing
 * it again updates that page. A stand-up has one for each `day`; the other
 * meetings have one, with `day` empty. The meeting is not a foreign key because
 * it is one of five tables; the row only says where the page is.
 */
export const confluencePages = pgTable(
  'confluence_pages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** planning, retrospective, refinement, health-check or standup. */
    meetingType: text('meeting_type').notNull(),
    meetingId: uuid('meeting_id').notNull(),
    day: text('day').notNull().default(''),
    /** The Atlassian site the page is on: its cloud id, or its address for a token connection. */
    site: text('site').notNull(),
    pageId: text('page_id').notNull(),
    spaceId: text('space_id').notNull(),
    url: text('url').notNull(),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('confluence_pages_meeting_idx').on(
      table.organizationId,
      table.meetingType,
      table.meetingId,
      table.day,
    ),
  ],
);

/** Where a team last published a summary in Confluence, offered first the next time. */
export const confluenceTeamTargets = pgTable('confluence_team_targets', {
  teamId: uuid('team_id')
    .primaryKey()
    .references(() => teams.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  site: text('site').notNull(),
  spaceId: text('space_id').notNull(),
  /** The page summaries go under, or null for the top of the space. */
  parentId: text('parent_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
