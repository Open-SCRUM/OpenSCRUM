import { randomBytes } from 'node:crypto';
import {
  SIGN_IN_PROVIDERS,
  signInMethodSchema,
  type SignInConnection,
  type SignInMethod,
  type SignInProvider,
} from '@openscrum/shared';
import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { signInConnections, signInDomains, users, verifications } from '../db/schema.ts';
import { fail } from '../http.ts';
import { announceSignUp } from '../instance-webhooks.ts';
import { clientAddress } from '../live-limits.ts';
import { enforce } from '../rate-limits.ts';
import { domainOf } from './claims.ts';
import type { Directory, Purpose, Tenant } from './directory.ts';
import { storeImport } from './people.ts';

/** How long an admin has to finish signing in at the provider. */
const CONNECT_MINUTES = 10;

/** What the Settings page is told when an admin comes back from connecting. */
export type ConnectOutcome =
  | 'connected'
  | 'cancelled'
  | 'failed'
  | 'not_admin'
  | 'no_domains'
  | 'tenant_taken'
  | 'domain_taken';

/** What the Team page is told when an admin comes back without people to import. */
export type ImportOutcome = 'cancelled' | 'failed' | 'not_admin' | 'wrong_tenant';

type PendingConnection = {
  organizationId: string;
  userId: string;
  provider: SignInProvider;
  purpose: Purpose;
  codeVerifier: string;
};

export const signInRoutes: FastifyPluginAsync<{
  /** The directories of the providers the instance has an app for, as of now. */
  directories: () => Partial<Record<SignInProvider, Directory>>;
  /** How someone with this address signs in. */
  signInMethod: (email: string) => Promise<SignInMethod>;
}> = async (app, { directories, signInMethod }) => {
  // The sign-in page asks this first, to send people whose organisation has
  // connected their domain straight to its provider. It depends only on the
  // domain, so it does not reveal whether an address has an account.
  app.post('/api/sign-in/method', async (request) => {
    // Limited like signing in itself, so that it cannot be used to map which domains are claimed.
    await enforce(app.limits.signInMethod, clientAddress(request));
    const body = signInMethodSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter your email address.');
    return signInMethod(body.data.email);
  });

  const forAdmins = { preValidation: app.requireOrg };

  const requireAdmin = (request: FastifyRequest) => {
    if (request.org!.role !== 'owner' && request.org!.role !== 'admin') {
      fail(403, 'Only an owner or admin can change how people sign in.');
    }
  };

  const directoryFor = (value: string) => {
    const provider = SIGN_IN_PROVIDERS.find((entry) => entry === value);
    const directory = provider && directories()[provider];
    if (!provider || !directory) fail(404, 'This sign-in provider is not offered here.');
    return { provider, directory };
  };

  const redirectUri = (provider: SignInProvider) =>
    `${config.PUBLIC_URL}/api/sign-in-connections/${provider}/callback`;

  app.get('/api/sign-in-connections', forAdmins, async (request): Promise<SignInConnection[]> => {
    requireAdmin(request);
    const rows = await db
      .select({
        provider: signInConnections.provider,
        label: signInConnections.label,
        domain: signInDomains.domain,
      })
      .from(signInConnections)
      .innerJoin(signInDomains, eq(signInDomains.connectionId, signInConnections.id))
      .where(eq(signInConnections.organizationId, request.org!.organizationId))
      .orderBy(asc(signInConnections.provider), asc(signInDomains.domain));
    const connections = new Map<SignInProvider, SignInConnection>();
    for (const { provider, label, domain } of rows) {
      const connection = connections.get(provider) ?? { provider, label, domains: [] };
      connection.domains.push(domain);
      connections.set(provider, connection);
    }
    return [...connections.values()];
  });

  /** Returns the provider's address to send the admin to, and remembers why. */
  async function start(request: FastifyRequest, provider: SignInProvider, purpose: Purpose) {
    const state = randomBytes(32).toString('base64url');
    const { url, codeVerifier } = await directoryFor(provider).directory.start({
      state,
      redirectUri: redirectUri(provider),
      purpose,
    });
    const pending: PendingConnection = {
      organizationId: request.org!.organizationId,
      userId: request.org!.user.id,
      provider,
      purpose,
      codeVerifier,
    };
    await db.insert(verifications).values({
      identifier: `sign-in-connection:${state}`,
      value: JSON.stringify(pending),
      expiresAt: new Date(Date.now() + CONNECT_MINUTES * 60_000),
    });
    return { url };
  }

  // Starts connecting.
  app.post<{ Params: { provider: string } }>(
    '/api/sign-in-connections/:provider',
    forAdmins,
    async (request) => {
      requireAdmin(request);
      return start(request, directoryFor(request.params.provider).provider, 'connect');
    },
  );

  // Starts importing people from the connected tenant or Workspace.
  app.post<{ Params: { provider: string } }>(
    '/api/sign-in-connections/:provider/import',
    forAdmins,
    async (request) => {
      requireAdmin(request);
      const { provider } = directoryFor(request.params.provider);
      const [connection] = await db
        .select({ id: signInConnections.id })
        .from(signInConnections)
        .where(
          and(
            eq(signInConnections.organizationId, request.org!.organizationId),
            eq(signInConnections.provider, provider),
          ),
        );
      if (!connection) fail(404, 'Connect it in Settings before importing people from it.');
      return start(request, provider, 'import');
    },
  );

  // Where the provider sends the admin back to. Finishes connecting and
  // returns them to Settings, or fetches the people to import and returns them
  // to the Team page, saying how it went.
  app.get<{
    Params: { provider: string };
    Querystring: { code?: string; state?: string; error?: string };
  }>('/api/sign-in-connections/:provider/callback', forAdmins, async (request, reply) => {
    const { provider, directory } = directoryFor(request.params.provider);
    let purpose: Purpose = 'connect';
    const backToSettings = (outcome: ConnectOutcome, domain?: string) =>
      reply.redirect(
        `/settings?${new URLSearchParams({ connection: outcome, provider, ...(domain && { domain }) })}`,
      );
    const backToTeam = (outcome: ImportOutcome) =>
      reply.redirect(`/team?${new URLSearchParams({ 'import-error': outcome, provider })}`);
    const back = (outcome: ConnectOutcome & ImportOutcome) =>
      purpose === 'import' ? backToTeam(outcome) : backToSettings(outcome);

    // The state is used up whatever happens, so a link cannot be replayed.
    const [stored] = await db
      .delete(verifications)
      .where(eq(verifications.identifier, `sign-in-connection:${request.query.state ?? ''}`))
      .returning();
    const pending = stored && (JSON.parse(stored.value) as PendingConnection);
    if (
      !pending ||
      stored.expiresAt < new Date() ||
      pending.provider !== provider ||
      pending.userId !== request.org!.user.id ||
      pending.organizationId !== request.org!.organizationId
    ) {
      return back('failed');
    }
    purpose = pending.purpose;
    requireAdmin(request);
    if (request.query.error || !request.query.code) return back('cancelled');

    let tenant: Tenant;
    try {
      tenant = await directory.readTenant({
        code: request.query.code,
        codeVerifier: pending.codeVerifier,
        redirectUri: redirectUri(provider),
        purpose,
      });
    } catch (error) {
      request.log.warn({ err: error, provider }, 'Could not read the sign-in directory');
      return back('failed');
    }

    if (!tenant.isAdmin) return back('not_admin');

    const { organizationId } = pending;
    if (purpose === 'import') {
      const claimed = await db
        .select({ tenantId: signInConnections.tenantId, domain: signInDomains.domain })
        .from(signInConnections)
        .innerJoin(signInDomains, eq(signInDomains.connectionId, signInConnections.id))
        .where(
          and(
            eq(signInConnections.organizationId, organizationId),
            eq(signInConnections.provider, provider),
          ),
        );
      if (claimed.length === 0) return backToTeam('failed');
      // Only from the tenant that is connected, and only people at its domains.
      if (claimed[0]!.tenantId !== tenant.tenantId) return backToTeam('wrong_tenant');
      const domains = new Set(claimed.map((row) => row.domain));
      const id = await storeImport({
        organizationId,
        userId: pending.userId,
        provider,
        people: (tenant.people ?? []).filter((person) => domains.has(domainOf(person.email))),
      });
      return reply.redirect(`/team?${new URLSearchParams({ import: id })}`);
    }

    const domains = [...new Set(tenant.domains.map((domain) => domain.toLowerCase()))];
    if (domains.length === 0) return backToSettings('no_domains');

    const elsewhere = or(
      ne(signInConnections.organizationId, organizationId),
      ne(signInConnections.provider, provider),
    );
    const [takenTenant] = await db
      .select({ id: signInConnections.id })
      .from(signInConnections)
      .where(
        and(
          eq(signInConnections.provider, provider),
          eq(signInConnections.tenantId, tenant.tenantId),
          ne(signInConnections.organizationId, organizationId),
        ),
      );
    if (takenTenant) return backToSettings('tenant_taken');
    // A domain can only send people to one place.
    const [takenDomain] = await db
      .select({ domain: signInDomains.domain })
      .from(signInDomains)
      .innerJoin(signInConnections, eq(signInConnections.id, signInDomains.connectionId))
      .where(and(inArray(signInDomains.domain, domains), elsewhere));
    if (takenDomain) return backToSettings('domain_taken', takenDomain.domain);

    try {
      await save(organizationId, provider, tenant, domains, pending.userId);
    } catch (error) {
      // Another organisation claimed one of the domains at the same moment.
      if ((error as { cause?: { code?: string } }).cause?.code === '23505') {
        return backToSettings('domain_taken');
      }
      throw error;
    }
    return backToSettings('connected');
  });

  app.delete<{ Params: { provider: string } }>(
    '/api/sign-in-connections/:provider',
    forAdmins,
    async (request, reply) => {
      requireAdmin(request);
      const provider = SIGN_IN_PROVIDERS.find((entry) => entry === request.params.provider);
      if (!provider) fail(404, 'Unknown sign-in provider.');
      await db
        .delete(signInConnections)
        .where(
          and(
            eq(signInConnections.organizationId, request.org!.organizationId),
            eq(signInConnections.provider, provider),
          ),
        );
      return reply.code(204).send();
    },
  );
};

/**
 * Replaces the organisation's connection to `provider` with one to `tenant`,
 * claiming `domains` for it.
 */
async function save(
  organizationId: string,
  provider: SignInProvider,
  tenant: Tenant,
  domains: string[],
  userId: string,
) {
  const confirmed = await db.transaction(async (tx) => {
    await tx
      .delete(signInConnections)
      .where(
        and(
          eq(signInConnections.organizationId, organizationId),
          eq(signInConnections.provider, provider),
        ),
      );
    const [connection] = await tx
      .insert(signInConnections)
      .values({
        organizationId,
        provider,
        tenantId: tenant.tenantId,
        label: tenant.label,
        createdBy: userId,
      })
      .returning({ id: signInConnections.id });
    await tx
      .insert(signInDomains)
      .values(domains.map((domain) => ({ domain, connectionId: connection!.id, organizationId })));
    // The tenant has proved it owns these domains, and from now on everyone
    // at them can only sign in through it. So their addresses count as
    // verified, which lets their first sign-in with the provider reach the
    // account they already have.
    return tx
      .update(users)
      .set({ emailVerified: true })
      .where(
        and(
          eq(users.emailVerified, false),
          inArray(sql`lower(split_part(${users.email}, '@', 2))`, domains),
        ),
      )
      .returning({ id: users.id, name: users.name, email: users.email });
  });
  // For those still to confirm their address, that counts as confirming it.
  for (const user of confirmed) await announceSignUp(user, { provider: undefined });
}
