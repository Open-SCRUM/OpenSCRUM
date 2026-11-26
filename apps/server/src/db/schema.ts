// Users are global; everything else belongs to an organisation. Every table
// added here must reference `organisations.id` through an `organization_id`
// column (the spelling Better Auth uses for its own tables). A self-hosted
// install simply has a single organisation.
export * from './action-item-schema.ts';
export * from './api-token-schema.ts';
export * from './auth-schema.ts';
export * from './capacity-schema.ts';
export * from './error-schema.ts';
export * from './health-check-schema.ts';
export * from './instance-settings-schema.ts';
export * from './job-run-schema.ts';
export * from './planning-schema.ts';
export * from './realtime-schema.ts';
export * from './recurring-schema.ts';
export * from './refinement-schema.ts';
export * from './retention-schema.ts';
export * from './retrospective-schema.ts';
export * from './sign-in-schema.ts';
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
