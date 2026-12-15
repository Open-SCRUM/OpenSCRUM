import type { PublisherAvailability, PublishResult, SummaryPublisher } from '@openscrum/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pageTitle } from '../confluence.ts';
import { db } from '../db/client.ts';
import { confluenceTeamTargets, publishedSummaries, publisherTeamTargets } from '../db/schema.ts';
import { getOrgCrypto } from '../org-crypto.ts';
import { MEETING_PATHS, type LoadedSummary, type MeetingType } from '../summary.ts';
import { summaryDocumentToMarkdown } from './markdown.ts';

/**
 * Meeting types that expose a dedicated `/summary.md` endpoint with richer
 * Markdown (e.g. health-check tables, retrospective action checkboxes, and
 * linked tracker keys). Other meeting types fall back to `summaryDocumentToMarkdown`.
 */
const MARKDOWN_MEETING_TYPES = new Set<MeetingType>([
  'planning',
  'capacity',
  'confidence-vote',
  'sprint-review',
  'retrospective',
  'health-check',
  'sprint',
]);

const ASKER_HEADERS = ['cookie', 'authorization', 'accept-language'] as const;

/** The published page/document title, matching Confluence's convention (includes meeting date unless stand-up). */
export const summaryTitle = pageTitle;

/**
 * Loads the Markdown body of a meeting summary for publishing to Notion or
 * Linear Documents. Uses the meeting's `/summary.md` route when available
 * (stripping the leading `# Title` since the target page/document carries the
 * title, and prepending the team/date/participants metadata line), otherwise
 * renders the `LoadedSummary` sections as Markdown.
 */
export async function loadSummaryMarkdown(
  app: FastifyInstance,
  request: FastifyRequest,
  type: MeetingType,
  id: string,
  summary: LoadedSummary,
): Promise<string> {
  if (MARKDOWN_MEETING_TYPES.has(type)) {
    const headers = Object.fromEntries(
      ASKER_HEADERS.flatMap((name) => (request.headers[name] ? [[name, request.headers[name]]] : [])),
    );
    const path = MEETING_PATHS[type].replace(':id', encodeURIComponent(id));
    const response = await app.inject({
      method: 'GET',
      url: `${path}/summary.md`,
      headers,
      remoteAddress: request.ip,
    });
    if (response.statusCode === 200 && response.body.trim()) {
      // Strip the top-level H1 heading because Notion/Linear display the title separately.
      const bodyWithoutTitle = response.body.replace(/^\uFEFF?# [^\n]+\r?\n(?:\r?\n)?/, '').trim();
      const meta = summary.details.length > 0 ? `*${summary.details.join(' · ')}*\n\n` : '';
      return `${meta}${bodyWithoutTitle}`.trim();
    }
  }
  return summaryDocumentToMarkdown(summary);
}

/** A publisher's readiness result for an organisation. */
export type PublisherCheck<Access> =
  | { state: 'ready'; access: Access }
  | { state: 'reconnect'; message: string }
  | { state: 'unavailable' };

/** Resolved destination to create a new page/document under. */
export type ResolvedTarget<TargetType extends string> = {
  targetType: TargetType;
  targetId: string | null;
};

/**
 * Adapter implemented by each non-Confluence summary publisher (Notion, Linear
 * Documents) so they share advisory locking, duplicate prevention, encrypted
 * URL persistence, and per-team target memory.
 */
export type SummaryPublisherAdapter<
  Provider extends 'notion' | 'linear',
  Access extends { workspace: string },
  TargetType extends string,
> = {
  readonly provider: Provider;
  checkReady: (organizationId: string) => Promise<PublisherCheck<Access>>;
  /** Returns whether the previously published page/document still exists and is not trashed/archived. */
  exists: (access: Access, externalId: string) => Promise<boolean>;
  /** Validates/resolves the destination for creating a new page/document. */
  resolveCreateTarget: (
    requested: Partial<ResolvedTarget<TargetType>>,
    fallback: ResolvedTarget<TargetType> | null,
  ) => ResolvedTarget<TargetType>;
  create: (
    access: Access,
    input: { title: string; markdown: string; targetType: TargetType; targetId: string | null },
  ) => Promise<{ externalId: string; url: string; targetType: TargetType; targetId: string | null }>;
  update: (
    access: Access,
    input: { externalId: string; title: string; markdown: string },
  ) => Promise<{ externalId: string; url: string }>;
};

export const isOrgAdmin = (role: string) => role === 'owner' || role === 'admin';

/**
 * Reads a meeting summary's publishing state for a given adapter: availability,
 * link to an existing remote page/document (verified live), and remembered
 * team target (or previous target if the remote page was deleted).
 */
export async function readPublisherSummaryState<
  Provider extends 'notion' | 'linear',
  Access extends { workspace: string },
  TargetType extends string,
>(
  adapter: SummaryPublisherAdapter<Provider, Access, TargetType>,
  where: {
    organizationId: string;
    role: string;
    type: MeetingType;
    meetingId: string;
    day: string;
    teamId: string | null;
  },
): Promise<{
  state: PublisherAvailability;
  published: { url: string } | null;
  target: { targetType: TargetType; targetId: string | null } | null;
}> {
  const found = await adapter.checkReady(where.organizationId);
  if (found.state !== 'ready') {
    const state: PublisherAvailability =
      found.state === 'reconnect' && isOrgAdmin(where.role) ? 'reconnect' : 'unavailable';
    return { state, published: null, target: null };
  }

  const [stored] = await db
    .select({
      url: publishedSummaries.url,
      externalId: publishedSummaries.externalId,
      targetType: publishedSummaries.targetType,
      targetId: publishedSummaries.targetId,
    })
    .from(publishedSummaries)
    .where(
      and(
        eq(publishedSummaries.organizationId, where.organizationId),
        eq(publishedSummaries.provider, adapter.provider),
        eq(publishedSummaries.meetingType, where.type),
        eq(publishedSummaries.meetingId, where.meetingId),
        eq(publishedSummaries.day, where.day),
        eq(publishedSummaries.workspace, found.access.workspace),
      ),
    );

  const [remembered] = where.teamId
    ? await db
        .select({
          targetType: publisherTeamTargets.targetType,
          targetId: publisherTeamTargets.targetId,
        })
        .from(publisherTeamTargets)
        .where(
          and(
            eq(publisherTeamTargets.teamId, where.teamId),
            eq(publisherTeamTargets.provider, adapter.provider),
            eq(publisherTeamTargets.workspace, found.access.workspace),
          ),
        )
    : [];

  const orgCrypto = stored ? await getOrgCrypto(where.organizationId) : undefined;
  const stillThere = stored ? await adapter.exists(found.access, stored.externalId) : false;
  const published = stored && stillThere ? { url: orgCrypto!.decrypt('published_summaries.url', stored.url) } : null;
  const target = remembered
    ? { targetType: remembered.targetType as TargetType, targetId: remembered.targetId }
    : stored && !stillThere
      ? { targetType: stored.targetType as TargetType, targetId: stored.targetId }
      : null;

  return { state: 'ready', published, target };
}

/**
 * Publishes or updates a meeting summary using the given adapter. Serialises
 * concurrent publishes for the same `(org, provider, meeting, day)` with a
 * PostgreSQL transaction advisory lock so concurrent clicks never create
 * duplicate pages or documents.
 */
export async function publishSummaryWithLock<
  Provider extends 'notion' | 'linear',
  Access extends { workspace: string },
  TargetType extends string,
>(
  adapter: SummaryPublisherAdapter<Provider, Access, TargetType>,
  access: Access,
  where: { organizationId: string; userId: string; type: MeetingType; meetingId: string },
  summary: LoadedSummary,
  markdown: string,
  requestedTarget: Partial<ResolvedTarget<TargetType>>,
): Promise<PublishResult> {
  const title = summaryTitle(summary);
  const lockKey = `publisher:${adapter.provider}:${where.organizationId}:${where.type}:${where.meetingId}:${summary.day}`;

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const [stored] = await tx
      .select()
      .from(publishedSummaries)
      .where(
        and(
          eq(publishedSummaries.organizationId, where.organizationId),
          eq(publishedSummaries.provider, adapter.provider),
          eq(publishedSummaries.meetingType, where.type),
          eq(publishedSummaries.meetingId, where.meetingId),
          eq(publishedSummaries.day, summary.day),
          eq(publishedSummaries.workspace, access.workspace),
        ),
      );

    const existing = stored && (await adapter.exists(access, stored.externalId)) ? stored : undefined;

    let externalId: string;
    let url: string;
    let targetType: TargetType;
    let targetId: string | null;

    if (existing) {
      const updated = await adapter.update(access, {
        externalId: existing.externalId,
        title,
        markdown,
      });
      externalId = updated.externalId;
      url = updated.url;
      targetType = existing.targetType as TargetType;
      targetId = existing.targetId;
    } else {
      // If the remote page/document was deleted after the summary page opened,
      // fall back to the team's remembered target (or the deleted page's target).
      let fallback: ResolvedTarget<TargetType> | null = null;
      if (stored) {
        const [remembered] = summary.teamId
          ? await tx
              .select({
                targetType: publisherTeamTargets.targetType,
                targetId: publisherTeamTargets.targetId,
              })
              .from(publisherTeamTargets)
              .where(
                and(
                  eq(publisherTeamTargets.teamId, summary.teamId),
                  eq(publisherTeamTargets.provider, adapter.provider),
                  eq(publisherTeamTargets.workspace, access.workspace),
                ),
              )
          : [];
        fallback = remembered
          ? { targetType: remembered.targetType as TargetType, targetId: remembered.targetId }
          : { targetType: stored.targetType as TargetType, targetId: stored.targetId };
      }

      const resolved = adapter.resolveCreateTarget(requestedTarget, fallback);
      const created = await adapter.create(access, {
        title,
        markdown,
        targetType: resolved.targetType,
        targetId: resolved.targetId,
      });
      externalId = created.externalId;
      url = created.url;
      targetType = created.targetType;
      targetId = created.targetId;

      if (summary.teamId) {
        const teamRow = {
          workspace: access.workspace,
          targetType,
          targetId,
          updatedAt: new Date(),
        };
        await tx
          .insert(publisherTeamTargets)
          .values({
            teamId: summary.teamId,
            organizationId: where.organizationId,
            provider: adapter.provider,
            ...teamRow,
          })
          .onConflictDoUpdate({
            target: [publisherTeamTargets.teamId, publisherTeamTargets.provider],
            set: teamRow,
          });
      }
    }

    const orgCrypto = await getOrgCrypto(where.organizationId);
    const row = {
      workspace: access.workspace,
      externalId,
      targetType,
      targetId,
      url: orgCrypto.encrypt('published_summaries.url', url),
      publishedBy: where.userId,
      publishedAt: new Date(),
    };

    await tx
      .insert(publishedSummaries)
      .values({
        organizationId: where.organizationId,
        provider: adapter.provider,
        meetingType: where.type,
        meetingId: where.meetingId,
        day: summary.day,
        ...row,
      })
      .onConflictDoUpdate({
        target: [
          publishedSummaries.organizationId,
          publishedSummaries.provider,
          publishedSummaries.meetingType,
          publishedSummaries.meetingId,
          publishedSummaries.day,
        ],
        set: row,
      });

    return { url, updated: Boolean(existing) };
  });
}

/**
 * Returns the publisher a team used most recently across Confluence, Notion,
 * and Linear Documents, so the export menu can offer the team's preferred
 * destination first.
 */
export async function preferredPublisherForTeam(teamId: string | null): Promise<SummaryPublisher | null> {
  if (!teamId) return null;
  const [[confluence], [other]] = await Promise.all([
    db
      .select({ updatedAt: confluenceTeamTargets.updatedAt })
      .from(confluenceTeamTargets)
      .where(eq(confluenceTeamTargets.teamId, teamId))
      .limit(1),
    db
      .select({ provider: publisherTeamTargets.provider, updatedAt: publisherTeamTargets.updatedAt })
      .from(publisherTeamTargets)
      .where(eq(publisherTeamTargets.teamId, teamId))
      .orderBy(desc(publisherTeamTargets.updatedAt))
      .limit(1),
  ]);
  if (!confluence && !other) return null;
  if (confluence && !other) return 'confluence';
  if (!confluence && other) return other.provider;
  return confluence!.updatedAt.getTime() >= other!.updatedAt.getTime() ? 'confluence' : other!.provider;
}
