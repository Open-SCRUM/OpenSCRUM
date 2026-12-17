import path from 'node:path';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq, sql } from 'drizzle-orm';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { accountRoutes } from './account.ts';
import { actionItemRoutes } from './action-items.ts';
import { apiTokenRoutes, InMemoryRateLimiter, resolveApiToken } from './api-tokens.ts';
import { auditLogRoutes } from './audit-log.ts';
import { capacityRoutes } from './capacity.ts';
import { chatBotRoutes, type ChatBotTransport } from './chat-bots.ts';
import { chatNotificationRoutes } from './chat-notifications.ts';
import { confidenceVoteRoutes } from './confidence-votes.ts';
import { confluenceRoutes } from './confluence.ts';
import { desktopAuthRoutes } from './desktop-auth.ts';
import { pdfRoutes } from './pdf.ts';
import { publisherRoutes } from './publishers/index.ts';
import { findPendingInvitation, type Auth } from './auth.ts';
import { config, isTrustedProxy } from './config.ts';
import { db } from './db/client.ts';
import { clientErrorRoutes, recordServerErrors } from './errors.ts';
import { members } from './db/schema.ts';
import { guestRoutes } from './guests.ts';
import { homeRoutes } from './home.ts';
import { insightsRoutes } from './insights.ts';
import { onboardingRoutes } from './onboarding.ts';
import { orgQuotaRoutes } from './org-quotas.ts';
import { instanceSettingsRoutes, loadInstanceSettings } from './instance-settings.ts';
import { loggerOptions } from './logging.ts';
import { MAX_MESSAGE_BYTES } from './live-limits.ts';
import { operatorDashboardRoutes } from './operator-dashboard.ts';
import { addOriginCheck } from './origin-check.ts';
import { passwordResetLinkRoutes } from './password-reset-links.ts';
import { planningRoutes } from './planning.ts';
import { referenceStoryRoutes } from './reference-stories.ts';
import { addRateLimits } from './rate-limits.ts';
import { healthCheckRoutes } from './health-checks.ts';
import { standupRoutes } from './standups.ts';
import { refinementRoutes } from './refinement.ts';
import { recurringRoutes } from './recurring-meetings.ts';
import { retentionRoutes } from './retention.ts';
import { retrospectiveRoutes } from './retrospectives.ts';
import { setupRoutes } from './setup.ts';
import { sprintReviewRoutes } from './sprint-reviews.ts';
import { sprintRoutes } from './sprints.ts';
import { teamRoutes } from './teams.ts';
import { directoriesFor } from './sign-in/directories.ts';
import { directoryImportRoutes } from './sign-in/people.ts';
import { signInRoutes } from './sign-in/routes.ts';
import { timerRoutes } from './timers.ts';
import { createMemoryRealtime, type Realtime } from './realtime/index.ts';
import { createPostgresRealtime } from './realtime/postgres.ts';
import { isDraining } from './shutdown.ts';
import { trackerRoutes } from './trackers/index.ts';
import { webhookRoutes } from './webhooks.ts';
import { CLIENT_ADDRESS_HEADER } from './trusted-proxies.ts';
import { instanceWebhookRoutes } from './instance-webhooks.ts';
import { sourceUrl, wellKnownRoutes } from './well-known.ts';

/** The signed-in user and the organisation they are currently working in. */
type OrgContext = {
  user: { id: string; name: string };
  organizationId: string;
  /** Their role in that organisation: 'owner', 'admin' or 'member'. */
  role: string;
  /** Set when the request was made with an API token rather than a sign-in. */
  token?: { id: string; scope: string };
};

declare module 'fastify' {
  interface FastifyInstance {
    /** A hook for routes that need a signed-in member. Sets `request.org`. */
    requireOrg: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Like `requireOrg`, but answers with null rather than an error when there is no member. */
    findOrg: (request: FastifyRequest) => Promise<OrgContext | null>;
  }
  interface FastifyRequest {
    org: OrgContext | null;
  }
}

export async function buildApp(
  auth: Auth,
  {
    logger = true,
    // How this instance shares real-time state with others (REALTIME in config.ts).
    realtime = config.REALTIME === 'postgres'
      ? createPostgresRealtime({ url: config.DATABASE_URL })
      : createMemoryRealtime(),
    chatBotTransport,
    chatBotNowSeconds,
  }: {
    logger?: boolean | { stream: { write(line: string): void } };
    realtime?: Realtime;
    chatBotTransport?: ChatBotTransport;
    chatBotNowSeconds?: () => number;
  } = {},
) {
  // The logger that keeps secrets out of the logs (logging.ts). `request.ip`
  // is the client's address: from X-Forwarded-For only when a proxy in
  // TRUSTED_PROXIES added it (see trusted-proxies.ts).
  const app = Fastify({
    logger: logger !== false && loggerOptions(logger === true ? undefined : logger.stream),
    trustProxy: isTrustedProxy,
  });
  // Better Auth only sees the headers, not who connected, so it is told that
  // address here, in place of any a client sent (see auth.ts).
  // A WebSocket opened with `injectWS` (in tests) has no connection to ask,
  // and then the client's own value is dropped rather than believed.
  app.addHook('onRequest', async (request) => {
    if (request.raw.socket) request.raw.headers[CLIENT_ADDRESS_HEADER] = request.ip;
    else delete request.raw.headers[CLIENT_ADDRESS_HEADER];
  });

  app.addHook('onClose', () => realtime.close());
  await loadInstanceSettings();

  // Meeting pages send nothing on their connections, so a big message is closed with 1009.
  await app.register(websocket, { options: { maxPayload: MAX_MESSAGE_BYTES } });
  app.decorateRequest('org', null);
  // Refuses changes and live-meeting connections that a page on another site
  // asked the browser to make (origin-check.ts).
  addOriginCheck(app);
  // Limits every API request per address and per person (rate-limits.ts), and
  // gives the routes the limits and quotas of their own.
  addRateLimits(app, auth);
  // Notes every response of 500 or more for the operator dashboard (errors.ts).
  recordServerErrors(app, auth);

  // Resolves who is making a request and which organisation they are acting
  // in. Membership is re-checked rather than trusted from the session, so
  // removing someone from an organisation takes effect immediately.
  const apiRateLimiter = new InMemoryRateLimiter();
  async function getOrgContext(request: FastifyRequest): Promise<OrgContext | null> {
    // A request with a personal API token acts as the token's owner instead.
    const viaToken = await resolveApiToken(request, apiRateLimiter);
    if (viaToken !== undefined) return viaToken;
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    const organizationId = session?.session.activeOrganizationId;
    if (!session || !organizationId) return null;
    const [member] = await db
      .select({ role: members.role })
      .from(members)
      .where(and(eq(members.userId, session.user.id), eq(members.organizationId, organizationId)))
      .limit(1);
    return member ? { user: session.user, organizationId, role: member.role } : null;
  }

  app.decorate('findOrg', getOrgContext);
  app.decorate('requireOrg', async (request: FastifyRequest, reply: FastifyReply) => {
    request.org = await getOrgContext(request);
    if (!request.org) {
      return reply.code(401).send({ error: 'Not signed in to an organisation' });
    }
  });

  app.get('/api/health', async (_request, reply) => {
    // Once the server is stopping, a proxy in front of it should send nothing new.
    if (isDraining(app)) return reply.code(503).send({ status: 'draining' });
    await db.execute(sql`select 1`);
    return { status: 'ok' };
  });

  // Sign-in, sign-up, sessions, organisations and invitations are all served
  // by Better Auth under /api/auth.
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      const response = await auth.handler(
        new Request(new URL(request.url, config.PUBLIC_URL), {
          method: request.method,
          headers: fromNodeHeaders(request.headers),
          body: request.body ? JSON.stringify(request.body) : undefined,
        }),
      );
      reply.status(response.status);
      response.headers.forEach((value, key) => reply.header(key, value));
      return reply.send(await response.text());
    },
  });

  // What someone who is not signed in is allowed to do on this instance.
  app.get('/api/instance', async () => ({
    signUpOpen: await auth.isSignUpOpen(),
    organisationCreationOpen: await auth.isOrganisationCreationOpen(),
    // Whether addresses are verified and forgotten passwords can be reset.
    sendsEmail: auth.sendsEmail,
    // 'microsoft' and/or 'google', when the instance has an app for them.
    signInProviders: auth.signInProviders,
    // Custom single sign-on providers (e.g. generic OIDC), leaving room for SAML 2.0.
    ssoProviders: auth.ssoProviders,
    // False when an administrator has disabled email/password sign-in in favour of SSO.
    passwordSignInEnabled: auth.passwordSignInEnabled,
    // The hosted service's terms, privacy policy and support address. Left out
    // when not set, so an install without them answers as it always has.
    termsUrl: config.TERMS_URL,
    privacyUrl: config.PRIVACY_URL,
    supportEmail: config.SUPPORT_EMAIL,
    // Left out when not set, so an install without an external portal answers as it always has.
    ...(auth.externalQuota?.billingUrl ? { billingPortalEnabled: true } : {}),
    // Where the source of what runs here can be had (AGPL section 13).
    sourceUrl,
  }));

  // Lets the holder of an invitation link see who it is for before they have
  // an account. The unguessable id is what grants access.
  app.get<{ Params: { id: string } }>('/api/invitations/:id', async (request, reply) => {
    const invitation = await findPendingInvitation(request.params.id);
    if (!invitation) return reply.code(404).send({ error: 'Invitation not found or expired' });
    return { email: invitation.email, organisationName: invitation.organisationName };
  });

  await app.register(accountRoutes, { auth });
  await app.register(orgQuotaRoutes, { externalQuota: auth.externalQuota });
  await app.register(desktopAuthRoutes, { auth });
  await app.register(guestRoutes);
  await app.register(apiTokenRoutes);

  await app.register(planningRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(referenceStoryRoutes);

  await app.register(retrospectiveRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(refinementRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(healthCheckRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(standupRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(sprintReviewRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(sprintRoutes);

  await app.register(actionItemRoutes, { pubsub: realtime.pubsub });

  await app.register(capacityRoutes, { pubsub: realtime.pubsub });

  await app.register(confidenceVoteRoutes, {
    pubsub: realtime.pubsub,
    presence: realtime.presence,
  });

  await app.register(homeRoutes, { presence: realtime.presence });
  await app.register(insightsRoutes);

  await app.register(onboardingRoutes);

  await app.register(timerRoutes, { pubsub: realtime.pubsub });

  await app.register(teamRoutes);

  await app.register(retentionRoutes);
  await app.register(auditLogRoutes, { auth });
  // Scheduled retrospectives and health checks, and their calendar invites.
  await app.register(recurringRoutes, { pubsub: realtime.pubsub });

  await app.register(trackerRoutes);

  // Every meeting's summary as a PDF, and published to Confluence, Notion, or Linear Documents.
  await app.register(pdfRoutes);
  await app.register(confluenceRoutes);
  await app.register(publisherRoutes);

  await app.register(webhookRoutes, { multiTenant: auth.multiTenant });
  await app.register(chatNotificationRoutes, { multiTenant: auth.multiTenant });
  await app.register(chatBotRoutes, {
    auth,
    pubsub: realtime.pubsub,
    ...(chatBotTransport ? { transport: chatBotTransport } : {}),
    ...(chatBotNowSeconds ? { nowSeconds: chatBotNowSeconds } : {}),
  });
  await app.register(instanceWebhookRoutes, { auth });

  await app.register(instanceSettingsRoutes, { auth });
  await app.register(operatorDashboardRoutes, { auth });
  await app.register(passwordResetLinkRoutes, { auth });
  await app.register(clientErrorRoutes);
  await app.register(setupRoutes, { gate: auth.setup, multiTenant: auth.multiTenant });
  await app.register(signInRoutes, {
    directories: directoriesFor(() => auth.providerApps),
    signInMethod: auth.signInMethod,
  });
  await app.register(directoryImportRoutes);
  await app.register(wellKnownRoutes);

  if (config.WEB_DIST) {
    await app.register(fastifyStatic, { root: path.resolve(config.WEB_DIST) });
    // Let the single-page app handle its own routes.
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/ws/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
