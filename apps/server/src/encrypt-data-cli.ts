// Encrypts existing plaintext organisation data at rest (`--backfill`) and/or
// rotates the master encryption key (`--rotate-master-key`):
//   pnpm --filter @openscrum/server encrypt-data --backfill
//   pnpm --filter @openscrum/server encrypt-data --rotate-master-key
// Or in the Docker image:
//   docker compose exec app node apps/server/src/encrypt-data-cli.ts --backfill
//   docker compose exec app node apps/server/src/encrypt-data-cli.ts --rotate-master-key
// Both operations are idempotent and safe to run while the server is serving.
import { eq, isNull } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { decrypt, encrypt, reencryptInstanceSecret } from './crypto.ts';
import { db } from './db/client.ts';
import {
  apiTokens,
  capacityAdditions,
  capacityPlans,
  confidenceVoteActions,
  confidenceVoteGuests,
  confidenceVoteRisks,
  confidenceVotes,
  confluencePages,
  healthCheckActions,
  healthCheckAreas,
  healthCheckGuests,
  healthChecks,
  instanceSettings,
  organisations,
  planningGuests,
  planningSessions,
  planningStories,
  publishedSummaries,
  publisherConnections,
  recurringMeetings,
  referenceStories,
  refinementCriteria,
  refinementGuests,
  refinements,
  refinementSplitIssues,
  refinementStories,
  retrospectiveActions,
  retrospectiveCards,
  retrospectiveGroups,
  retrospectiveGuests,
  retrospectives,
  sprintReviewActions,
  sprintReviewFeedback,
  sprintReviewGuests,
  sprintReviewItems,
  sprintReviews,
  sprints,
  standupActions,
  standupAnswers,
  standupBlockers,
  standupDays,
  standupIssues,
  standups,
  teamChatChannels,
  teams,
  trackerConnections,
  webhookDeliveries,
  webhooks,
} from './db/schema.ts';
import {
  capacityAdditionsCodec,
  capacityPlansCodec,
  confidenceVoteActionsCodec,
  confidenceVoteGuestsCodec,
  confidenceVoteRisksCodec,
  confidenceVotesCodec,
  healthCheckActionsCodec,
  healthCheckAreasCodec,
  healthCheckGuestsCodec,
  healthChecksCodec,
  planningGuestsCodec,
  planningSessionsCodec,
  planningStoriesCodec,
  recurringMeetingsCodec,
  referenceStoriesCodec,
  refinementCriteriaCodec,
  refinementGuestsCodec,
  refinementsCodec,
  refinementSplitIssuesCodec,
  refinementStoriesCodec,
  retrospectiveActionsCodec,
  retrospectiveCardsCodec,
  retrospectiveGroupsCodec,
  retrospectiveGuestsCodec,
  retrospectivesCodec,
  sprintReviewActionsCodec,
  sprintReviewFeedbackCodec,
  sprintReviewGuestsCodec,
  sprintReviewItemsCodec,
  sprintReviewsCodec,
  sprintsCodec,
  standupActionsCodec,
  standupAnswersCodec,
  standupBlockersCodec,
  standupDaysCodec,
  standupIssuesCodec,
  standupsCodec,
  teamsCodec,
  type TableCodec,
} from './org-codecs.ts';
import {
  ensureOrgKey,
  getOrgCrypto,
  isEncryptedJson,
  isEncryptedValue,
  rewrapOrgDek,
  type OrgCrypto,
} from './org-crypto.ts';

type OrgTableEntry = {
  table: PgTable & { id: PgColumn; organizationId: PgColumn };
  codec: TableCodec<Record<string, 'text' | 'nullableText' | 'textArray' | 'nullableTextArray' | 'json'>>;
};

/** Every organisation content table covered by `org-codecs.ts`. */
const CODEC_TABLES: readonly OrgTableEntry[] = [
  { table: planningSessions, codec: planningSessionsCodec },
  { table: planningStories, codec: planningStoriesCodec },
  { table: planningGuests, codec: planningGuestsCodec },
  { table: retrospectives, codec: retrospectivesCodec },
  { table: retrospectiveGroups, codec: retrospectiveGroupsCodec },
  { table: retrospectiveCards, codec: retrospectiveCardsCodec },
  { table: retrospectiveActions, codec: retrospectiveActionsCodec },
  { table: retrospectiveGuests, codec: retrospectiveGuestsCodec },
  { table: refinements, codec: refinementsCodec },
  { table: refinementStories, codec: refinementStoriesCodec },
  { table: refinementCriteria, codec: refinementCriteriaCodec },
  { table: refinementSplitIssues, codec: refinementSplitIssuesCodec },
  { table: refinementGuests, codec: refinementGuestsCodec },
  { table: standups, codec: standupsCodec },
  { table: standupDays, codec: standupDaysCodec },
  { table: standupAnswers, codec: standupAnswersCodec },
  { table: standupIssues, codec: standupIssuesCodec },
  { table: standupBlockers, codec: standupBlockersCodec },
  { table: standupActions, codec: standupActionsCodec },
  { table: sprintReviews, codec: sprintReviewsCodec },
  { table: sprintReviewItems, codec: sprintReviewItemsCodec },
  { table: sprintReviewActions, codec: sprintReviewActionsCodec },
  { table: sprintReviewFeedback, codec: sprintReviewFeedbackCodec },
  { table: sprintReviewGuests, codec: sprintReviewGuestsCodec },
  { table: healthChecks, codec: healthChecksCodec },
  { table: healthCheckAreas, codec: healthCheckAreasCodec },
  { table: healthCheckActions, codec: healthCheckActionsCodec },
  { table: healthCheckGuests, codec: healthCheckGuestsCodec },
  { table: sprints, codec: sprintsCodec },
  { table: capacityPlans, codec: capacityPlansCodec },
  { table: capacityAdditions, codec: capacityAdditionsCodec },
  { table: referenceStories, codec: referenceStoriesCodec },
  { table: recurringMeetings, codec: recurringMeetingsCodec },
  { table: teams, codec: teamsCodec },
  { table: confidenceVotes, codec: confidenceVotesCodec },
  { table: confidenceVoteGuests, codec: confidenceVoteGuestsCodec },
  { table: confidenceVoteRisks, codec: confidenceVoteRisksCodec },
  { table: confidenceVoteActions, codec: confidenceVoteActionsCodec },
];

export type BackfillSummary = {
  organisations: number;
  rowsUpdated: number;
};

export type RotateSummary = {
  organisationsRewrapped: number;
  instanceSecretsReencrypted: number;
  instanceWebhooksReencrypted: number;
};

/** Picks only the codec's columns from a database row so unrelated columns are untouched. */
function pickCodecFields(
  row: Record<string, unknown>,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of Object.keys(fields)) {
    if (key in row) picked[key] = row[key];
  }
  return picked;
}

async function backfillCodecTable(
  entry: OrgTableEntry,
  organizationId: string,
  orgCrypto: OrgCrypto,
): Promise<number> {
  const rows = (await db
    .select()
    .from(entry.table)
    .where(eq(entry.table.organizationId, organizationId))) as Record<string, unknown>[];
  let updated = 0;
  for (const row of rows) {
    const needsSplitHash = entry.table === refinementSplitIssues && row.titleHash === null;
    if (!entry.codec.needsBackfill(row) && !needsSplitHash) continue;
    // Decrypt first so any column that is already encrypted is never double-encrypted.
    const plain = entry.codec.decrypt(orgCrypto, pickCodecFields(row, entry.codec.fields));
    const encrypted = entry.codec.encrypt(orgCrypto, plain);
    const set: Record<string, unknown> = { ...encrypted };
    if (needsSplitHash) {
      set.titleHash = orgCrypto.hmacIndex('refinement_split_issues.title', plain.title as string);
    }
    await db
      .update(entry.table)
      .set(set)
      .where(eq(entry.table.id, row.id as string));
    updated++;
  }
  return updated;
}

async function backfillOrgSecretsAndMetadata(organizationId: string, orgCrypto: OrgCrypto): Promise<number> {
  let updated = 0;

  for (const row of await db.select().from(apiTokens).where(eq(apiTokens.organizationId, organizationId))) {
    if (isEncryptedValue(row.name)) continue;
    await db
      .update(apiTokens)
      .set({ name: orgCrypto.encrypt('api_tokens.name', row.name) })
      .where(eq(apiTokens.id, row.id));
    updated++;
  }

  for (const row of await db
    .select()
    .from(confluencePages)
    .where(eq(confluencePages.organizationId, organizationId))) {
    if (isEncryptedValue(row.url)) continue;
    await db
      .update(confluencePages)
      .set({ url: orgCrypto.encrypt('confluence_pages.url', row.url) })
      .where(eq(confluencePages.id, row.id));
    updated++;
  }

  for (const row of await db
    .select()
    .from(publishedSummaries)
    .where(eq(publishedSummaries.organizationId, organizationId))) {
    if (isEncryptedValue(row.url)) continue;
    await db
      .update(publishedSummaries)
      .set({ url: orgCrypto.encrypt('published_summaries.url', row.url) })
      .where(eq(publishedSummaries.id, row.id));
    updated++;
  }

  for (const row of await db
    .select()
    .from(publisherConnections)
    .where(eq(publisherConnections.organizationId, organizationId))) {
    const needsToken = !isEncryptedValue(row.encryptedToken);
    const needsRefresh = row.encryptedRefreshToken !== null && !isEncryptedValue(row.encryptedRefreshToken);
    if (!needsToken && !needsRefresh) continue;
    const set: Partial<typeof publisherConnections.$inferInsert> = {};
    if (needsToken) {
      const plain = orgCrypto.decryptSecret('publisher_connections.encrypted_token', row.encryptedToken);
      set.encryptedToken = orgCrypto.encryptSecret('publisher_connections.encrypted_token', plain);
    }
    if (needsRefresh && row.encryptedRefreshToken !== null) {
      const plain = orgCrypto.decryptSecret(
        'publisher_connections.encrypted_refresh_token',
        row.encryptedRefreshToken,
      );
      set.encryptedRefreshToken = orgCrypto.encryptSecret('publisher_connections.encrypted_refresh_token', plain);
    }
    await db.update(publisherConnections).set(set).where(eq(publisherConnections.id, row.id));
    updated++;
  }

  for (const row of await db
    .select()
    .from(trackerConnections)
    .where(eq(trackerConnections.organizationId, organizationId))) {
    const needsToken = !isEncryptedValue(row.encryptedToken);
    const needsRefresh = row.encryptedRefreshToken !== null && !isEncryptedValue(row.encryptedRefreshToken);
    if (!needsToken && !needsRefresh) continue;
    const set: Partial<typeof trackerConnections.$inferInsert> = {};
    if (needsToken) {
      const plain = orgCrypto.decryptSecret('tracker_connections.encrypted_token', row.encryptedToken);
      set.encryptedToken = orgCrypto.encryptSecret('tracker_connections.encrypted_token', plain);
    }
    if (needsRefresh && row.encryptedRefreshToken !== null) {
      const plain = orgCrypto.decryptSecret(
        'tracker_connections.encrypted_refresh_token',
        row.encryptedRefreshToken,
      );
      set.encryptedRefreshToken = orgCrypto.encryptSecret('tracker_connections.encrypted_refresh_token', plain);
    }
    await db.update(trackerConnections).set(set).where(eq(trackerConnections.id, row.id));
    updated++;
  }

  for (const row of await db.select().from(webhooks).where(eq(webhooks.organizationId, organizationId))) {
    const needsUrl = !isEncryptedValue(row.url);
    const needsSecret = !isEncryptedValue(row.secret);
    if (!needsUrl && !needsSecret) continue;
    const set: Partial<typeof webhooks.$inferInsert> = {};
    if (needsUrl) set.url = orgCrypto.encrypt('webhooks.url', row.url);
    if (needsSecret) {
      const plain = orgCrypto.decryptSecret('webhooks.secret', row.secret);
      set.secret = orgCrypto.encryptSecret('webhooks.secret', plain);
    }
    await db.update(webhooks).set(set).where(eq(webhooks.id, row.id));
    updated++;
  }

  for (const row of await db
    .select()
    .from(teamChatChannels)
    .where(eq(teamChatChannels.organizationId, organizationId))) {
    if (isEncryptedValue(row.url)) continue;
    const plain = orgCrypto.decryptSecret('team_chat_channels.url', row.url);
    await db
      .update(teamChatChannels)
      .set({ url: orgCrypto.encryptSecret('team_chat_channels.url', plain) })
      .where(eq(teamChatChannels.id, row.id));
    updated++;
  }

  for (const row of await db
    .select({ id: webhookDeliveries.id, payload: webhookDeliveries.payload })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.organizationId, organizationId))) {
    if (isEncryptedJson(row.payload)) continue;
    await db
      .update(webhookDeliveries)
      .set({ payload: orgCrypto.encryptJson('webhook_deliveries.payload', row.payload) })
      .where(eq(webhookDeliveries.id, row.id));
    updated++;
  }

  return updated;
}

/**
 * Provisions a per-organisation encryption salt and DEK for every organisation
 * that does not yet have one, encrypts all remaining plaintext organisation
 * rows, populates missing `refinement_split_issues.title_hash` values, and
 * upgrades legacy global-key org credentials to per-organisation DEKs.
 */
export async function backfillEncryptedData({
  print = () => {},
}: { print?: (line: string) => void } = {}): Promise<BackfillSummary> {
  const orgs = await db.select({ id: organisations.id }).from(organisations);
  let rowsUpdated = 0;

  for (const org of orgs) {
    await ensureOrgKey(org.id);
    const orgCrypto = await getOrgCrypto(org.id);
    for (const entry of CODEC_TABLES) {
      rowsUpdated += await backfillCodecTable(entry, org.id, orgCrypto);
    }
    rowsUpdated += await backfillOrgSecretsAndMetadata(org.id, orgCrypto);
  }

  print(`Backfill complete: ${orgs.length} organisation(s) checked, ${rowsUpdated} row(s) encrypted.`);
  return { organisations: orgs.length, rowsUpdated };
}

/**
 * Re-wraps every organisation's DEK under the current primary master key
 * (`ENCRYPTION_KEY`, or `AUTH_SECRET` when unset) and re-encrypts instance-wide
 * secrets (`instance_settings` where `secret = true`, and instance webhooks).
 * Set `ENCRYPTION_KEY_PREVIOUS` to the previous key before running this command,
 * then remove `ENCRYPTION_KEY_PREVIOUS` after it completes.
 */
export async function rotateMasterKey({
  force = false,
  print = () => {},
}: { force?: boolean; print?: (line: string) => void } = {}): Promise<RotateSummary> {
  const orgs = await db.select({ id: organisations.id }).from(organisations);
  let organisationsRewrapped = 0;
  for (const org of orgs) {
    if (await rewrapOrgDek(org.id, { force })) {
      organisationsRewrapped++;
    }
  }

  let instanceSecretsReencrypted = 0;
  for (const row of await db.select().from(instanceSettings).where(eq(instanceSettings.secret, true))) {
    const nextValue = force ? encrypt(decrypt(row.value)) : reencryptInstanceSecret(row.value);
    if (nextValue === null) continue;
    await db
      .update(instanceSettings)
      .set({ value: nextValue, updatedAt: new Date() })
      .where(eq(instanceSettings.key, row.key));
    instanceSecretsReencrypted++;
  }

  let instanceWebhooksReencrypted = 0;
  for (const row of await db
    .select({ id: webhooks.id, secret: webhooks.secret })
    .from(webhooks)
    .where(isNull(webhooks.organizationId))) {
    const nextSecret = force ? encrypt(decrypt(row.secret)) : reencryptInstanceSecret(row.secret);
    if (nextSecret === null) continue;
    await db.update(webhooks).set({ secret: nextSecret }).where(eq(webhooks.id, row.id));
    instanceWebhooksReencrypted++;
  }

  print(
    `Master key rotation complete: ${organisationsRewrapped} organisation DEK(s) re-wrapped, ` +
      `${instanceSecretsReencrypted} instance secret(s) and ${instanceWebhooksReencrypted} instance webhook(s) re-encrypted.`,
  );
  return { organisationsRewrapped, instanceSecretsReencrypted, instanceWebhooksReencrypted };
}

const USAGE =
  'Usage: node apps/server/src/encrypt-data-cli.ts [--backfill] [--rotate-master-key]';

/** Runs the command with these CLI arguments, writing to `print` and `complain`. Returns the exit code. */
export async function encryptDataFromCommandLine(
  args: string[],
  {
    print = console.log,
    complain = console.error,
  }: { print?: (line: string) => void; complain?: (line: string) => void } = {},
): Promise<number> {
  const allowed = new Set(['--backfill', '--rotate-master-key']);
  if (args.length === 0 || args.some((arg) => !allowed.has(arg))) {
    complain(USAGE);
    return 1;
  }
  if (args.includes('--backfill')) {
    await backfillEncryptedData({ print });
  }
  if (args.includes('--rotate-master-key')) {
    await rotateMasterKey({ print });
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await encryptDataFromCommandLine(process.argv.slice(2));
  } catch (error) {
    console.error('Encryption maintenance command failed:', error);
    process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}
