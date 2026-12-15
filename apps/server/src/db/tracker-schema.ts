import type {
  ActionDestination,
  AzureEstimateField,
  EstimateWriteBack,
  GitHubEstimateField,
  JiraDeployment,
  TrackerProject,
  TrackerProvider,
} from '@openscrum/shared';
import { boolean, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organisations, users } from './auth-schema.ts';

/** An organisation's connection to an issue tracker. At most one per tracker. */
export const trackerConnections = pgTable(
  'tracker_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<TrackerProvider>().notNull(),
    /** What it is connected to, for display: a Jira site, a Linear workspace, a GitHub account, an Azure DevOps organisation or a GitLab account/host. */
    label: text('label').notNull(),
    /** Jira: the site address. Azure DevOps: the organisation's address. GitLab: the instance base URL (default https://gitlab.com). */
    siteUrl: text('site_url'),
    email: text('email'),
    /** Jira only: Jira Cloud, or Jira Data Center with a personal access token (no email). */
    deployment: text('deployment').$type<JiraDeployment>().notNull().default('cloud'),
    /** Pasted in as a token, or connected through the tracker's consent screen (OAuth). */
    method: text('method').$type<'token' | 'oauth'>().notNull().default('token'),
    /** The API token, or for OAuth the access token, encrypted (see crypto.ts). Never sent to the browser. */
    encryptedToken: text('encrypted_token').notNull(),
    /** OAuth only: what gets a new access token, encrypted. */
    encryptedRefreshToken: text('encrypted_refresh_token'),
    /** OAuth only: when the access token stops working. Null if it does not expire. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** Jira OAuth only: the site's id in Atlassian's gateway (api.atlassian.com/ex/jira/{cloudId}). */
    cloudId: text('cloud_id'),
    /** OAuth only: whether the connection was made asking for the access to change issues. */
    oauthWrite: boolean('oauth_write').notNull().default(false),
    /**
     * Whether agreed estimates are written back to the tracker's issues, and
     * if so whether that happens when they are saved or when someone chooses.
     * Off until an owner or admin turns it on, and never automatic by default.
     */
    estimateWriteBack: text('estimate_write_back').$type<EstimateWriteBack>().notNull().default('off'),
    /** Where retrospective action items are sent in this tracker, once someone has chosen. */
    actionDestination: jsonb('action_destination').$type<ActionDestination>(),
    /**
     * GitHub App only: the installation that was connected. Its access token
     * lasts an hour and is made again from the app's private key, so there is
     * no refresh token.
     */
    installationId: text('installation_id'),
    /** GitHub only: the Projects number field agreed estimates go to; null sends them as an `estimate: N` label. */
    estimateField: jsonb('estimate_field').$type<GitHubEstimateField>(),
    /**
     * Azure DevOps only: the one project the connection is limited to, when
     * whoever connected it administers that project and not the whole
     * organisation. Null: every project the connection can see.
     */
    projectScope: jsonb('project_scope').$type<TrackerProject>(),
    /** Azure DevOps only: the field agreed estimates go to; null writes the one each project's process has. */
    azureEstimateField: jsonb('azure_estimate_field').$type<AzureEstimateField>(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tracker_connections_organization_provider_idx').on(
      table.organizationId,
      table.provider,
    ),
  ],
);
