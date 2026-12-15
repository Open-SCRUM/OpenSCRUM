import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth-schema.ts';

/**
 * Short-lived, single-use handoff codes used to sign the desktop app into an
 * OpenSCRUM server after authenticating in the system browser (see
 * `desktop-auth.ts`). Only the SHA-256 hash of each code is stored, and every
 * row is atomically deleted when exchanged or once its TTL elapses.
 */
export const desktopAuthCodes = pgTable(
  'desktop_auth_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    codeHash: text('code_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Active organisation in the browser session at handoff time, if any. */
    activeOrganizationId: text('active_organization_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('desktop_auth_codes_expires_at_idx').on(table.expiresAt),
    index('desktop_auth_codes_user_id_idx').on(table.userId),
  ],
);
