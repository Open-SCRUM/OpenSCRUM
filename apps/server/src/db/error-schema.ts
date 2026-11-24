import { index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth-schema.ts';

/**
 * Errors the server answered with (status 500 and above) and errors browsers
 * reported, for the operator dashboard (see `errors.ts`). Kept for 30 days. This
 * belongs to the whole instance, not to an organisation. It never holds an IP
 * address, a raw URL, a query string or anything from the page.
 */
export const errorEvents = pgTable(
  'error_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    /** 'server' or 'browser'. */
    source: text('source').notNull(),
    message: text('message').notNull(),
    /** Shortened to about 4 KB. */
    stack: text('stack'),
    /** The route's pattern, such as /api/retrospectives/:id, never the URL that was asked for. */
    route: text('route'),
    /** Server errors only. */
    method: text('method'),
    status: integer('status'),
    /** Who was signed in, for server errors. Forgotten when their account is deleted. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Browser errors only. */
    userAgent: text('user_agent'),
    /** The release (commit) the server was running. */
    release: text('release').notNull(),
  },
  (table) => [index('error_events_occurred_idx').on(table.occurredAt)],
);
