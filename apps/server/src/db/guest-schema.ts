import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organisations } from './auth-schema.ts';

// Retrospectives, refinement meetings and health checks take guests by link
// as planning poker sessions do (planning-schema.ts). Each keeps its guests in
// a table of its own, next to the meeting, with the meeting in `meeting_id`,
// so that deleting the meeting takes them with it. These are the columns they
// all share.

/**
 * A meeting's guest link: the secret in it, or null while guests cannot join,
 * and when it stops working, if whoever turned it on chose a time. Turning the
 * link off or replacing it, or archiving the meeting, removes the guests who
 * joined by it.
 */
export const guestLinkColumns = () => ({
  guestLink: text('guest_link').unique(),
  guestLinkExpiresAt: timestamp('guest_link_expires_at', { withTimezone: true }),
});

/**
 * Someone who joined a meeting by its guest link. A guest is not a user and
 * not a member of the organisation: they can only reach that one meeting, and
 * only until `expiresAt`. Their cookie holds a secret; only its hash is kept.
 */
export const guestColumns = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
