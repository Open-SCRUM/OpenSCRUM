import { randomBytes } from 'node:crypto';
import {
  connectNotionSchema,
  publishLinearDocumentSchema,
  publishNotionSchema,
  type LinearDocumentProject,
  type LinearDocumentSummaryState,
  type MeetingPublishersState,
  type NotionConnectionView,
  type NotionSummaryState,
  type NotionTarget,
  type PublisherOAuthOutcome,
} from '@openscrum/shared';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { confluenceSummaryState } from '../confluence.ts';
import { db } from '../db/client.ts';
import { publisherConnections, verifications } from '../db/schema.ts';
import { fail } from '../http.ts';
import { notionOAuthApp } from '../instance-settings.ts';
import { getOrgCrypto } from '../org-crypto.ts';
import { enforce } from '../rate-limits.ts';
import { loadSummary, MEETING_PATHS, MEETING_TYPES } from '../summary.ts';
import { linearDocumentsAdapter, linearDocumentsFor, listLinearProjects } from './linear.ts';
import {
  exchangeNotionCode,
  listNotionTargets,
  notionAdapter,
  notionAuthorizeUrl,
  notionFor,
  revokeNotionOAuthToken,
  verifyNotionToken,
} from './notion.ts';
import {
  isOrgAdmin,
  loadSummaryMarkdown,
  preferredPublisherForTeam,
  publishSummaryWithLock,
  readPublisherSummaryState,
} from './publisher.ts';

const CONSENT_MINUTES = 10;

type PendingNotionOAuth = {
  organizationId: string;
  userId: string;
};

const settingsRedirect = (outcome: PublisherOAuthOutcome) =>
  `/settings?${new URLSearchParams({ publisher: outcome, provider: 'notion' })}#publishing`;

export const publisherRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addHook('preValidation', app.requireOrg);

  const requireAdmin = (request: FastifyRequest) => {
    if (!isOrgAdmin(request.org!.role)) {
      fail(403, 'Only an owner or admin can change publishing connections.');
    }
  };

  const limited = (request: FastifyRequest) => enforce(app.limits.trackerRequests, request.org!.user.id);

  const readyNotion = async (request: FastifyRequest) => {
    const found = await notionFor(request.org!.organizationId);
    if (found.state === 'ready') return found.access;
    return found.state === 'reconnect' ? fail(409, found.message) : fail(404, 'Notion is not connected.');
  };

  const readyLinear = async (request: FastifyRequest) => {
    const found = await linearDocumentsFor(request.org!.organizationId);
    if (found.state === 'ready') return found.access;
    return found.state === 'reconnect' ? fail(409, found.message) : fail(404, 'Linear is not connected.');
  };

  // ── Notion connection management ─────────────────────────────────────────

  app.get('/api/publishers/notion', async (request): Promise<NotionConnectionView> => {
    const [connection] = await db
      .select({ label: publisherConnections.label, method: publisherConnections.method })
      .from(publisherConnections)
      .where(
        and(
          eq(publisherConnections.organizationId, request.org!.organizationId),
          eq(publisherConnections.provider, 'notion'),
        ),
      );
    return {
      connected: Boolean(connection),
      label: connection?.label ?? null,
      method: connection?.method ?? null,
      oauthAvailable: Boolean(notionOAuthApp()),
    };
  });

  app.put('/api/publishers/notion', async (request): Promise<NotionConnectionView> => {
    requireAdmin(request);
    const body = connectNotionSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter your Notion integration token.');
    await limited(request);

    const { label, workspaceId } = await verifyNotionToken(body.data.token);
    const { organizationId, user } = request.org!;
    const orgCrypto = await getOrgCrypto(organizationId);
    const values = {
      organizationId,
      provider: 'notion' as const,
      label,
      workspaceId,
      method: 'token' as const,
      encryptedToken: orgCrypto.encryptSecret('publisher_connections.encrypted_token', body.data.token),
      encryptedRefreshToken: null,
      createdBy: user.id,
    };

    const [previous] = await db
      .select()
      .from(publisherConnections)
      .where(
        and(
          eq(publisherConnections.organizationId, organizationId),
          eq(publisherConnections.provider, 'notion'),
        ),
      );

    await db
      .insert(publisherConnections)
      .values(values)
      .onConflictDoUpdate({
        target: [publisherConnections.organizationId, publisherConnections.provider],
        set: values,
      });

    if (previous?.method === 'oauth') {
      try {
        const oldToken = orgCrypto.decryptSecret('publisher_connections.encrypted_token', previous.encryptedToken);
        await revokeNotionOAuthToken(oldToken);
      } catch {
        // Ignore if old token cannot be read.
      }
    }

    return {
      connected: true,
      label,
      method: 'token',
      oauthAvailable: Boolean(notionOAuthApp()),
    };
  });

  app.delete('/api/publishers/notion', async (request, reply) => {
    requireAdmin(request);
    const [removed] = await db
      .delete(publisherConnections)
      .where(
        and(
          eq(publisherConnections.organizationId, request.org!.organizationId),
          eq(publisherConnections.provider, 'notion'),
        ),
      )
      .returning();

    if (removed?.method === 'oauth') {
      try {
        const orgCrypto = await getOrgCrypto(removed.organizationId);
        const token = orgCrypto.decryptSecret('publisher_connections.encrypted_token', removed.encryptedToken);
        await revokeNotionOAuthToken(token);
      } catch {
        // Ignore if token cannot be decrypted.
      }
    }
    return reply.code(204).send();
  });

  app.post('/api/publishers/notion/oauth', async (request) => {
    requireAdmin(request);
    if (!notionOAuthApp()) fail(404, 'Notion cannot be connected with OAuth on this instance.');
    const state = randomBytes(32).toString('base64url');
    const pending: PendingNotionOAuth = {
      organizationId: request.org!.organizationId,
      userId: request.org!.user.id,
    };
    await db.insert(verifications).values({
      identifier: `publisher_oauth:${state}`,
      value: JSON.stringify(pending),
      expiresAt: new Date(Date.now() + CONSENT_MINUTES * 60_000),
    });
    return { url: notionAuthorizeUrl(state) };
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/api/publishers/notion/oauth/callback',
    async (request, reply) => {
      const { code, state, error } = request.query;
      if (error === 'access_denied') return reply.redirect(settingsRedirect('cancelled'));
      if (!state || !code || error) return reply.redirect(settingsRedirect('failed'));

      const [record] = await db
        .delete(verifications)
        .where(and(eq(verifications.identifier, `publisher_oauth:${state}`), gt(verifications.expiresAt, new Date())))
        .returning();
      if (!record) return reply.redirect(settingsRedirect('failed'));

      const pending = JSON.parse(record.value) as PendingNotionOAuth;
      if (pending.organizationId !== request.org!.organizationId || pending.userId !== request.org!.user.id) {
        return reply.redirect(settingsRedirect('failed'));
      }
      if (!isOrgAdmin(request.org!.role)) {
        return reply.redirect(settingsRedirect('not_admin'));
      }

      try {
        const exchanged = await exchangeNotionCode(code);
        const orgCrypto = await getOrgCrypto(pending.organizationId);
        const values = {
          organizationId: pending.organizationId,
          provider: 'notion' as const,
          label: exchanged.label,
          workspaceId: exchanged.workspaceId,
          method: 'oauth' as const,
          encryptedToken: orgCrypto.encryptSecret('publisher_connections.encrypted_token', exchanged.accessToken),
          encryptedRefreshToken: exchanged.refreshToken
            ? orgCrypto.encryptSecret('publisher_connections.encrypted_refresh_token', exchanged.refreshToken)
            : null,
          createdBy: pending.userId,
        };
        await db
          .insert(publisherConnections)
          .values(values)
          .onConflictDoUpdate({
            target: [publisherConnections.organizationId, publisherConnections.provider],
            set: values,
          });
        return reply.redirect(settingsRedirect('connected'));
      } catch {
        return reply.redirect(settingsRedirect('failed'));
      }
    },
  );

  // ── Target listings ──────────────────────────────────────────────────────

  app.get<{ Querystring: { query?: string } }>(
    '/api/publishers/notion/targets',
    async (request): Promise<NotionTarget[]> => {
      await limited(request);
      const access = await readyNotion(request);
      return listNotionTargets(access, request.query.query);
    },
  );

  app.get('/api/publishers/linear/projects', async (request): Promise<LinearDocumentProject[]> => {
    await limited(request);
    const access = await readyLinear(request);
    return listLinearProjects(access);
  });

  // ── Per-meeting publishing routes (all 9 meeting types) ──────────────────

  for (const type of MEETING_TYPES) {
    const basePath = MEETING_PATHS[type];

    // Combined state for Confluence, Notion and Linear Documents (one call from SummaryExport).
    app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
      `${basePath}/publishers`,
      async (request): Promise<MeetingPublishersState> => {
        const { organizationId, role } = request.org!;
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        await limited(request);

        const where = {
          organizationId,
          role,
          type,
          meetingId: request.params.id,
          day: summary.day,
          teamId: summary.teamId,
        };

        // Run provider checks concurrently; an outage in one external service must not block the others.
        const [preferred, confluence, notionState, linearState] = await Promise.all([
          preferredPublisherForTeam(summary.teamId),
          confluenceSummaryState(organizationId, role, type, request.params.id, summary).catch(() => ({
            state: 'unavailable' as const,
            page: null,
            target: null,
          })),
          readPublisherSummaryState(notionAdapter, where)
            .then(
              (result): NotionSummaryState => ({
                state: result.state,
                page: result.published,
                target:
                  result.target && result.target.targetId
                    ? { targetType: result.target.targetType, targetId: result.target.targetId }
                    : null,
              }),
            )
            .catch((): NotionSummaryState => ({ state: 'unavailable', page: null, target: null })),
          readPublisherSummaryState(linearDocumentsAdapter, where)
            .then(
              (result): LinearDocumentSummaryState => ({
                state: result.state,
                document: result.published,
                target: result.target,
              }),
            )
            .catch((): LinearDocumentSummaryState => ({ state: 'unavailable', document: null, target: null })),
        ]);

        return { preferred, confluence, notion: notionState, linear: linearState };
      },
    );

    // Notion per-meeting state & publish
    app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
      `${basePath}/notion`,
      async (request): Promise<NotionSummaryState> => {
        const { organizationId, role } = request.org!;
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        await limited(request);
        const result = await readPublisherSummaryState(notionAdapter, {
          organizationId,
          role,
          type,
          meetingId: request.params.id,
          day: summary.day,
          teamId: summary.teamId,
        });
        return {
          state: result.state,
          page: result.published,
          target:
            result.target && result.target.targetId
              ? { targetType: result.target.targetType, targetId: result.target.targetId }
              : null,
        };
      },
    );

    app.post<{ Params: { id: string }; Querystring: { day?: string } }>(
      `${basePath}/notion`,
      async (request) => {
        const body = publishNotionSchema.safeParse(request.body ?? {});
        if (!body.success) fail(400, 'Choose a Notion page or database.');
        const { organizationId, user } = request.org!;
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        await limited(request);
        const access = await readyNotion(request);
        const markdown = await loadSummaryMarkdown(app, request, type, request.params.id, summary);
        return publishSummaryWithLock(
          notionAdapter,
          access,
          { organizationId, userId: user.id, type, meetingId: request.params.id },
          summary,
          markdown,
          { targetType: body.data.targetType, targetId: body.data.targetId },
        );
      },
    );

    // Linear Documents per-meeting state & publish
    app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
      `${basePath}/linear-document`,
      async (request): Promise<LinearDocumentSummaryState> => {
        const { organizationId, role } = request.org!;
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        await limited(request);
        const result = await readPublisherSummaryState(linearDocumentsAdapter, {
          organizationId,
          role,
          type,
          meetingId: request.params.id,
          day: summary.day,
          teamId: summary.teamId,
        });
        return {
          state: result.state,
          document: result.published,
          target: result.target,
        };
      },
    );

    app.post<{ Params: { id: string }; Querystring: { day?: string } }>(
      `${basePath}/linear-document`,
      async (request) => {
        const body = publishLinearDocumentSchema.safeParse(request.body ?? {});
        if (!body.success) fail(400, 'Choose a Linear project or the workspace.');
        const { organizationId, user } = request.org!;
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        await limited(request);
        const access = await readyLinear(request);
        const markdown = await loadSummaryMarkdown(app, request, type, request.params.id, summary);
        return publishSummaryWithLock(
          linearDocumentsAdapter,
          access,
          { organizationId, userId: user.id, type, meetingId: request.params.id },
          summary,
          markdown,
          { targetType: body.data.targetType, targetId: body.data.targetId },
        );
      },
    );
  }
};
