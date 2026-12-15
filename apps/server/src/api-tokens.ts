import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import { apiTokens, members, users } from './db/schema.ts';
import { fail } from './http.ts';
import { getOrgCrypto } from './org-crypto.ts';

// A personal API token lets a script act as the person who made it, in the
// organisation they made it in, with exactly the permissions they have there.
// The token is `os_` and a long random secret. The prefix makes a leaked token
// easy to spot; only the hash of the whole token is stored.

export const API_TOKEN_PREFIX = 'os_';
export const API_TOKEN_SCOPES = ['read', 'write'] as const;
/** How many requests a token may make in a minute. */
export const API_RATE_LIMIT = 600;
/** The most tokens one person has in one organisation, so that they cannot fill the database. */
const MAX_TOKENS = 25;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scope: z.enum(API_TOKEN_SCOPES),
  /** Days from now until it stops working; no expiry if left out. */
  expiresInDays: z.int().min(1).max(3650).optional(),
});

/** Counts requests per token. Kept behind an interface so that it can be shared between servers later. */
export interface RateLimiter {
  /** Counts a request and returns whether it may go ahead. */
  allow(key: string): boolean;
}

/** A limit held in this server's memory, counted in fixed one-minute windows. */
export class InMemoryRateLimiter implements RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();
  private limit: number;
  private windowMs: number;

  constructor(limit = API_RATE_LIMIT, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  allow(key: string) {
    const now = Date.now();
    // Forget the windows that are over, so that revoked tokens do not pile up.
    for (const [other, window] of this.windows) {
      if (now - window.start >= this.windowMs) this.windows.delete(other);
    }
    const window = this.windows.get(key) ?? { start: now, count: 0 };
    this.windows.set(key, window);
    window.count += 1;
    return window.count <= this.limit;
  }
}

/** Who a request with a token acts as. Shaped like the signed-in person `requireOrg` finds. */
export type TokenContext = {
  user: { id: string; name: string };
  organizationId: string;
  role: string;
  token: { id: string; scope: string };
};

/** Parts of the API that a token is never allowed to use: signing in, the account and tokens themselves. */
const NO_TOKENS = ['/api/auth', '/api/account', '/api/api-tokens', '/api/sign-in', '/api/sign-in-connections', '/api/directory-imports'];

/**
 * The organisation's settings, which a token may read but never change, even
 * an owner's or an admin's: where its data is sent (webhooks and the tracker
 * connections), how long it is kept, guest links, and what new meetings start
 * with. So a token left in a script, or handed to an assistant, cannot send
 * the organisation's data somewhere new.
 */
const SETTINGS = [
  '/api/webhooks',
  '/api/trackers',
  '/api/retention',
  '/api/planning/default-cards',
  '/api/planning/guest-links-allowed',
  '/api/retrospectives/default-template',
];

const under = (prefixes: string[], path: string) =>
  prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/**
 * Whether this request is for a route under one of `prefixes`. The router
 * decodes the path (`/api/%61pi-tokens` reaches `/api/api-tokens`), so the
 * route it matched is checked as well as the path, which is decoded and
 * lower-cased first. A path that cannot be decoded counts as under them.
 */
function isUnder(prefixes: string[], request: FastifyRequest) {
  const raw = request.url.split('?')[0]!.replace(/\/+$/, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw).toLowerCase();
  } catch {
    return true;
  }
  const route = (request.routeOptions?.url ?? '').toLowerCase();
  return under(prefixes, decoded) || under(prefixes, route);
}

/** A token is only taken from the bearer header, never from a cookie. */
const bearerOf = (request: FastifyRequest) => {
  const token = request.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return token?.startsWith(API_TOKEN_PREFIX) ? token : undefined;
};

/**
 * Whether the request is signed with an API token rather than a sign-in, so
 * that `resolveApiToken` decides who it is and no cookie counts.
 */
export const hasApiToken = (request: FastifyRequest) => bearerOf(request) !== undefined;

/**
 * Who is behind the token on this request. Resolves with undefined if the
 * request carries no API token, null if the token cannot be used, and
 * otherwise who it acts as. Refuses with a 403 or 429 where the token is
 * known but may not do this. Membership is checked each time, so a person who
 * has left the organisation takes their tokens with them.
 */
export async function resolveApiToken(
  request: FastifyRequest,
  limiter: RateLimiter,
): Promise<TokenContext | null | undefined> {
  const secret = bearerOf(request);
  if (!secret) return undefined;

  const [found] = await db
    .select({
      id: apiTokens.id,
      scope: apiTokens.scope,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      organizationId: apiTokens.organizationId,
      userId: users.id,
      userName: users.name,
      role: members.role,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(
      members,
      and(eq(members.userId, apiTokens.userId), eq(members.organizationId, apiTokens.organizationId)),
    )
    .where(eq(apiTokens.tokenHash, hash(secret)));
  if (!found || (found.expiresAt && found.expiresAt <= new Date())) return null;

  if (isUnder(NO_TOKENS, request)) fail(403, 'API tokens cannot be used for signing in or for your account.');
  const reads = request.method === 'GET' || request.method === 'HEAD';
  if (!reads && isUnder(SETTINGS, request)) {
    fail(403, 'API tokens cannot change the organisation’s settings, such as webhooks and tracker connections. Change them in OpenSCRUM itself.');
  }
  if (found.scope !== 'write' && !reads) {
    fail(403, 'This token can only read. Make one that can read and write to change things.');
  }
  if (!limiter.allow(found.id)) fail(429, 'Too many requests. Wait a minute and try again.');

  // Only note the use now and then; the time is for people to see, not to the second.
  if (!found.lastUsedAt || Date.now() - found.lastUsedAt.getTime() > 60_000) {
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, found.id));
  }
  return {
    user: { id: found.userId, name: found.userName },
    organizationId: found.organizationId,
    role: found.role,
    token: { id: found.id, scope: found.scope },
  };
}

/** The routes for making, listing and revoking tokens. They need a person signed in, never a token. */
export const apiTokenRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preValidation', async (request, reply) => {
    await app.requireOrg(request, reply);
  });

  const listed = {
    id: apiTokens.id,
    name: apiTokens.name,
    scope: apiTokens.scope,
    hint: apiTokens.hint,
    createdAt: apiTokens.createdAt,
    expiresAt: apiTokens.expiresAt,
    lastUsedAt: apiTokens.lastUsedAt,
  };

  // The person's own tokens in the organisation they are working in.
  app.get('/api/api-tokens', async (request) => {
    const { user, organizationId } = request.org!;
    const [rows, orgCrypto] = await Promise.all([
      db
        .select(listed)
        .from(apiTokens)
        .where(and(eq(apiTokens.organizationId, organizationId), eq(apiTokens.userId, user.id)))
        .orderBy(asc(apiTokens.createdAt)),
      getOrgCrypto(organizationId),
    ]);
    return rows.map((row) => ({ ...row, name: orgCrypto.decrypt('api_tokens.name', row.name) }));
  });

  // Every token in the organisation, for owners and admins to keep an eye on.
  app.get('/api/api-tokens/organisation', async (request) => {
    const { organizationId, role } = request.org!;
    if (role !== 'owner' && role !== 'admin') fail(403, 'Only an owner or admin can see everyone’s tokens.');
    const [rows, orgCrypto] = await Promise.all([
      db
        .select({ ...listed, ownerName: users.name, ownerEmail: users.email })
        .from(apiTokens)
        .innerJoin(users, eq(users.id, apiTokens.userId))
        .where(eq(apiTokens.organizationId, organizationId))
        .orderBy(asc(users.name), asc(apiTokens.createdAt)),
      getOrgCrypto(organizationId),
    ]);
    return rows.map((row) => ({ ...row, name: orgCrypto.decrypt('api_tokens.name', row.name) }));
  });

  // The only time the whole token is ever shown.
  app.post('/api/api-tokens', async (request) => {
    const body = createApiTokenSchema.safeParse(request.body);
    if (!body.success) fail(400, 'A token needs a name and a scope.');
    const { user, organizationId } = request.org!;
    const mine = and(eq(apiTokens.organizationId, organizationId), eq(apiTokens.userId, user.id));
    if ((await db.$count(apiTokens, mine)) >= MAX_TOKENS) {
      fail(409, `You can have ${MAX_TOKENS} tokens. Revoke one you no longer use first.`);
    }

    const orgCrypto = await getOrgCrypto(organizationId);
    const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const [created] = await db
      .insert(apiTokens)
      .values({
        organizationId,
        userId: user.id,
        name: orgCrypto.encrypt('api_tokens.name', body.data.name),
        scope: body.data.scope,
        tokenHash: hash(token),
        hint: token.slice(0, API_TOKEN_PREFIX.length + 4),
        expiresAt: body.data.expiresInDays
          ? new Date(Date.now() + body.data.expiresInDays * 24 * 60 * 60 * 1000)
          : null,
      })
      .returning(listed);
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'api_token.created',
      targetType: 'api_token',
      targetId: created!.id,
      metadata: {
        name: body.data.name,
        scope: body.data.scope,
        hint: created!.hint,
        expiresAt: created!.expiresAt?.toISOString() ?? null,
      },
    });
    return { ...created!, name: body.data.name, token };
  });

  // People revoke their own tokens; owners and admins can revoke anyone's in their organisation.
  app.delete<{ Params: { id: string } }>('/api/api-tokens/:id', async (request, reply) => {
    const { user, organizationId, role } = request.org!;
    if (!z.uuid().safeParse(request.params.id).success) fail(404, 'Token not found.');
    const [token] = await db
      .select({
        userId: apiTokens.userId,
        name: apiTokens.name,
        scope: apiTokens.scope,
        hint: apiTokens.hint,
      })
      .from(apiTokens)
      .where(and(eq(apiTokens.id, request.params.id), eq(apiTokens.organizationId, organizationId)));
    if (!token || (token.userId !== user.id && role !== 'owner' && role !== 'admin')) {
      fail(404, 'Token not found.');
    }
    const orgCrypto = await getOrgCrypto(organizationId);
    const tokenName = orgCrypto.decrypt('api_tokens.name', token.name);
    await db.delete(apiTokens).where(eq(apiTokens.id, request.params.id));
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'api_token.revoked',
      targetType: 'api_token',
      targetId: request.params.id,
      metadata: {
        name: tokenName,
        scope: token.scope,
        hint: token.hint,
        selfRevoked: token.userId === user.id,
      },
    });
    return reply.code(204).send();
  });
};
