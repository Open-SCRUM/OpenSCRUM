import {
  boolean,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organisations } from './auth-schema.ts';
import { standups } from './standup-schema.ts';
import { teams } from './team-schema.ts';

/**
 * A team's optional two-way Slack or Microsoft Teams bot connection. Separate
 * from `team_chat_channels` (one-way incoming webhooks), which continues to
 * work unchanged for teams that do not register a bot app.
 *
 * One bot link per team, and each `(provider, channel_id)` maps unambiguously
 * to one team so slash commands and interactive actions know which team they
 * act for.
 */
export const teamChatBots = pgTable(
  'team_chat_bots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id')
      .notNull()
      .unique()
      .references(() => teams.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** 'slack' or 'teams'. */
    provider: text('provider').notNull(),
    /** Slack workspace/team ID (T…) or Teams tenant ID, when known. */
    externalTeamId: text('external_team_id'),
    /** Slack channel ID (C…/G…) or Teams channel/conversation ID. */
    channelId: text('channel_id').notNull(),
    /** Microsoft Teams Bot Framework serviceUrl (validated HTTPS Connector host). */
    serviceUrl: text('service_url'),
    /** Optional per-team Slack bot token (xoxb-…), encrypted with the organisation DEK. */
    botToken: text('bot_token'),
    /** Last four characters of the per-team bot token, when one is stored. */
    botTokenHint: text('bot_token_hint'),
    /** Language for bot prompts, summaries and reminders. */
    locale: text('locale').notNull().default('en-GB'),
    /** Specific stand-up linked to this bot, or null to use the team's latest active stand-up. */
    standupId: uuid('standup_id').references(() => standups.id, { onDelete: 'set null' }),
    /** Daily stand-up prompt time in 24-hour HH:MM format, or null when scheduled prompts are off. */
    standupPromptTime: text('standup_prompt_time'),
    /** IANA time zone for `standup_prompt_time`, e.g. Europe/Berlin or UTC. */
    standupPromptTimeZone: text('standup_prompt_time_zone').notNull().default('UTC'),
    /** When true, scheduled stand-up prompts only fire Monday to Friday in the configured time zone. */
    standupPromptWeekdaysOnly: boolean('standup_prompt_weekdays_only').notNull().default(true),
    /** Whether submitting a stand-up answer posts/updates the combined summary in the channel. */
    standupPostSummary: boolean('standup_post_summary').notNull().default(true),
    /** Whether targeted closing-soon reminders are sent for the team's async meetings. */
    asyncNudges: boolean('async_nudges').notNull().default(true),
    /** Local date (YYYY-MM-DD) of the last scheduled stand-up prompt sent, to prevent duplicates. */
    lastStandupPromptDay: date('last_standup_prompt_day', { mode: 'string' }),
    /** Stand-up date (YYYY-MM-DD) of the last posted channel summary message. */
    lastSummaryDay: date('last_summary_day', { mode: 'string' }),
    /** Slack message `ts` or Teams activity ID of today's summary message, so updates edit it in place. */
    lastSummaryMessageId: text('last_summary_message_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('team_chat_bots_organization_idx').on(table.organizationId),
    uniqueIndex('team_chat_bots_provider_channel_idx').on(table.provider, table.channelId),
  ],
);
