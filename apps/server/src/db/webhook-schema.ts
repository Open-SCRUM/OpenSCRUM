import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { organisations } from './auth-schema.ts';
import { teamChatChannels } from './team-settings-schema.ts';

/** The organisation a webhook belongs to, or null for one of the whole instance's. */
const organizationId = () =>
  uuid('organization_id').references(() => organisations.id, { onDelete: 'cascade' });

/**
 * An address an organisation, or the instance's administrators, asked
 * OpenSCRUM to tell when things happen. An organisation's webhooks hear about
 * its meetings, and deleting the organisation deletes them. The instance's
 * own have no organisation: they hear about new organisations and accounts,
 * and only instance administrators manage them.
 */
export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    url: text('url').notNull(),
    /** The events it receives, such as `meeting.created`. */
    events: text('events').array().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** The signing secret, encrypted: it is needed again to sign every delivery. */
    secret: text('secret').notNull(),
    /** The start of the secret, so that it can be recognised in the list. */
    secretHint: text('secret_hint').notNull(),
    /** When deliveries started failing, if the latest one failed. Cleared by the next success. */
    failingSince: timestamp('failing_since', { withTimezone: true }),
    /** Why OpenSCRUM turned the webhook off, if it did. */
    disabledReason: text('disabled_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('webhooks_organization_idx').on(table.organizationId)],
);

/**
 * One event to send to one webhook, with the webhook's organisation (none for
 * an instance webhook), or one message to a team's Slack or Teams channel.
 * This is the queue the delivery job works through, and also the log people
 * read: a row stays after it was sent.
 */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    /** Also sent as `OpenSCRUM-Delivery`, so that a receiver can spot a repeat. */
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    /** The webhook it is for, or null for a chat message. */
    webhookId: uuid('webhook_id').references(() => webhooks.id, { onDelete: 'cascade' }),
    /** The team's chat channel a chat message is for, or null for a webhook's event. */
    chatChannelId: uuid('chat_channel_id').references(() => teamChatChannels.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    /**
     * What the event is about; the body that is sent wraps it. For a chat
     * message it is the whole body, in the chat's own format.
     */
    payload: jsonb('payload').notNull(),
    /** 'pending' until it is delivered or runs out of attempts, then 'delivered' or 'failed'. */
    status: text('status').notNull().default('pending'),
    /** How many times sending has been tried. */
    attempts: integer('attempts').notNull().default(0),
    /** When the next try is due, while pending. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    /** What the receiver answered the last time, if it answered. */
    responseCode: integer('response_code'),
    /** Why the last try failed, in words. */
    error: text('error'),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('webhook_deliveries_webhook_idx').on(table.webhookId, table.createdAt),
    index('webhook_deliveries_due_idx').on(table.status, table.nextAttemptAt),
    index('webhook_deliveries_organization_idx').on(table.organizationId, table.createdAt),
    index('webhook_deliveries_chat_channel_idx').on(table.chatChannelId, table.createdAt),
    // Each delivery is for a webhook or for a chat channel, never both or neither.
    check('webhook_deliveries_one_target', sql`num_nonnulls(${table.webhookId}, ${table.chatChannelId}) = 1`),
  ],
);

/**
 * The organisations and accounts the instance webhooks have been told about,
 * one row per event and subject, so that each is announced once whatever route
 * made it. Those that existed before instance webhooks did are listed too, so
 * they are never announced.
 */
export const instanceWebhookAnnouncements = pgTable(
  'instance_webhook_announcements',
  {
    /** `organisation.created` or `user.signed_up`. */
    event: text('event').notNull(),
    /** The organisation's or the account's id. */
    subjectId: uuid('subject_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.event, table.subjectId] })],
);
