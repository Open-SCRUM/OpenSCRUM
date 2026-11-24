import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth-schema.ts';

/**
 * What an instance administrator has set in the app instead of in the server's
 * environment: one row per setting, named like its environment variable. This
 * belongs to the whole instance, not to an organisation.
 */
export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  /** The value, or for a secret the encrypted value (see `crypto.ts`). */
  value: text('value').notNull(),
  secret: boolean('secret').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
