import type { SignInProvider } from '@openscrum/shared';
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';

/**
 * An organisation's link to its Microsoft Entra tenant or Google Workspace,
 * made by one of its owners or admins who is also an administrator there. At
 * most one per provider, and a tenant can only be linked to one organisation.
 * No tokens are kept.
 */
export const signInConnections = pgTable(
  'sign_in_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<SignInProvider>().notNull(),
    /** The Entra tenant ID, or the Google Workspace customer ID. */
    tenantId: text('tenant_id').notNull(),
    /** The tenant's or Workspace's name, for display. */
    label: text('label').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('sign_in_connections_organization_provider_idx').on(
      table.organizationId,
      table.provider,
    ),
    uniqueIndex('sign_in_connections_tenant_idx').on(table.provider, table.tenantId),
  ],
);

/**
 * The email domains a connection claims: those the tenant or Workspace has
 * verified with its provider. People with addresses at them must sign in with
 * that provider. A domain belongs to at most one connection.
 */
export const signInDomains = pgTable(
  'sign_in_domains',
  {
    /** Lower case, e.g. example.com. */
    domain: text('domain').primaryKey(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => signInConnections.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
  },
  (table) => [index('sign_in_domains_connection_idx').on(table.connectionId)],
);
