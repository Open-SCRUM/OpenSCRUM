import { date, pgTable, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';
import { standupActions } from './standup-schema.ts';

// A team's action list is the open action items of its retrospectives, health
// checks and stand-ups (see action-items.ts). Each item stays in its meeting's
// table; these hold what the list adds that those tables do not have.

/**
 * What the team's action list adds to a stand-up's action item: its due day,
 * whether it was dropped, and the last due day its owner was reminded of. The
 * columns match those of `retrospectiveActions`. A row is made the first time
 * one of them is set, and goes with the item.
 */
export const standupActionDetails = pgTable('standup_action_details', {
  actionId: uuid('action_id')
    .primaryKey()
    .references(() => standupActions.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  /** When it was dropped rather than done. The item's `doneAt` is set too, so the stand-up sees it as closed. */
  droppedAt: timestamp('dropped_at', { withTimezone: true }),
  dueOn: date('due_on', { mode: 'string' }),
  remindedOn: date('reminded_on', { mode: 'string' }),
});

/**
 * The people who have turned off the email on the day their action items are
 * due, in one organisation. Everyone else gets it.
 */
export const actionReminderOptOuts = pgTable(
  'action_reminder_opt_outs',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.userId] })],
);
