import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';

/**
 * Personal API tokens. A token acts as the person who made it, in the
 * organisation they made it in. Only the SHA-256 hash of the secret is kept, so
 * the token can be shown once and never again. Revoking a token deletes its row,
 * and so does deleting the person's account or the organisation.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** 'read' tokens may only make GET requests; 'write' tokens may do anything their owner can. */
    scope: text('scope').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    /** The start of the token, shown in lists so that a token can be recognised. */
    hint: text('hint').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('api_tokens_organization_idx').on(table.organizationId),
    index('api_tokens_user_idx').on(table.userId),
  ],
);
