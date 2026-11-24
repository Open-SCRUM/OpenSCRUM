import { index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Who is connected to a meeting, when the server runs as more than one
 * instance (REALTIME=postgres). Each instance keeps its own rows fresh and
 * removes them when it stops; rows from an instance that went quiet are
 * ignored and deleted once they are old (see realtime/postgres.ts). Nothing
 * here needs keeping, and the ids are not foreign keys: a guest is not a user.
 */
export const realtimePresence = pgTable(
  'realtime_presence',
  {
    channel: text('channel').notNull(),
    userId: text('user_id').notNull(),
    /** The server instance the person is connected to. */
    instanceId: text('instance_id').notNull(),
    name: text('name').notNull(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.channel, table.userId, table.instanceId] }),
    index('realtime_presence_last_seen_idx').on(table.lastSeen),
  ],
);
