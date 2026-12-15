import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';

/**
 * Append-only record of security and administrative changes across each
 * organisation (`organization_id` set) and the whole instance
 * (`organization_id` null). Deleting an actor sets `actor_user_id` to null so
 * the audit record remains intact.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').references(() => organisations.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Snapshot of the actor's display name / email at event time, encrypted at rest. */
    actorLabel: text('actor_label'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    /** Strictly sanitised event details, encrypted at rest. Never stores secrets, tokens, passwords, votes or retro authors. */
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_events_org_created_idx').on(table.organizationId, table.createdAt),
    index('audit_events_action_idx').on(table.action),
    index('audit_events_actor_idx').on(table.actorUserId),
  ],
);
