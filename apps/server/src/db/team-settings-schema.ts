import type { ActionDestination } from '@openscrum/shared';
import {
  boolean,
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
import { teams } from './team-schema.ts';

/**
 * A team's own settings, which override the organisation's. A column that is
 * null (or a team with no row) uses the organisation's default. Meetings copy
 * what they start with, so changing a setting here never changes a meeting
 * that already exists.
 */
export const teamSettings = pgTable(
  'team_settings',
  {
    teamId: uuid('team_id')
      .primaryKey()
      .references(() => teams.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** The deck new planning sessions start with. */
    cards: text('cards').array(),
    /** A built-in retrospective template. */
    retroTemplate: text('retro_template'),
    retroVotes: integer('retro_votes'),
    /** Whether new retrospectives for this team start private to its members by default. */
    privateRetrospectives: boolean('private_retrospectives').notNull().default(false),
    /** Whether new health checks for this team start private to its members by default. */
    privateHealthChecks: boolean('private_health_checks').notNull().default(false),
    /**
     * Where the team imports stories from and sends action items to in the
     * organisation's connection: a Linear team, a Jira project and issue type,
     * a GitHub repository, an Azure DevOps project or one of its teams, or a
     * GitLab project.
     */
    linearDestination: jsonb('linear_destination').$type<ActionDestination>(),
    jiraDestination: jsonb('jira_destination').$type<ActionDestination>(),
    githubDestination: jsonb('github_destination').$type<ActionDestination>(),
    azureDestination: jsonb('azure_destination').$type<ActionDestination>(),
    gitlabDestination: jsonb('gitlab_destination').$type<ActionDestination>(),
  },
  (table) => [index('team_settings_organization_id_idx').on(table.organizationId)],
);

/**
 * The Slack or Microsoft Teams channel a team's meetings are announced in, if
 * it connected one: one per team, by the channel's incoming-webhook address.
 * Deleting the team deletes it. Its messages go through the webhook delivery
 * queue (webhook-schema.ts), and are written in `locale` when they are queued.
 */
export const teamChatChannels = pgTable(
  'team_chat_channels',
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
    /** The incoming-webhook address, encrypted: whoever has it can post in the channel. */
    url: text('url').notNull(),
    /** Enough of the address to recognise it: its host and last characters. */
    urlHint: text('url_hint').notNull(),
    /** The language the messages are written in. */
    locale: text('locale').notNull(),
    /** Which messages the team wants: a meeting started, an async meeting closing soon, a meeting ended. */
    notifyStarted: boolean('notify_started').notNull().default(true),
    notifyClosingSoon: boolean('notify_closing_soon').notNull().default(true),
    notifyEnded: boolean('notify_ended').notNull().default(true),
    /** When messages started failing, if the latest one failed. Cleared by the next success. */
    failingSince: timestamp('failing_since', { withTimezone: true }),
    /** Why the latest message failed, in words. */
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('team_chat_channels_organization_idx').on(table.organizationId)],
);

/**
 * The chat messages that are sent once for a meeting, such as an async meeting
 * closing soon: claiming the row is what lets only one server send it.
 */
export const chatAnnouncements = pgTable(
  'chat_announcements',
  {
    /** What was announced, such as `meeting.closing_soon`. */
    event: text('event').notNull(),
    /** The meeting it was about. */
    meetingId: uuid('meeting_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.event, table.meetingId] })],
);
