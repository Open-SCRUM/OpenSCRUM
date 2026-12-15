import { createHash, randomBytes } from 'node:crypto';
import { makeSignature } from 'better-auth/crypto';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { desktopAuthCodes, members, sessions, users } from './db/schema.ts';
import { fail } from './http.ts';
import { clientAddress } from './live-limits.ts';
import { enforce } from './rate-limits.ts';

/** How long a one-time desktop handoff code stays valid before expiring. */
export const DESKTOP_AUTH_CODE_TTL_MS = 60_000;

/** Custom URI scheme registered by the Tauri desktop app. */
export const DESKTOP_SCHEME = 'openscrum';

const exchangeBodySchema = z.object({
  code: z.string().trim().min(16).max(256),
});

const authorizeBodySchema = z
  .object({
    redirect: z.string().max(500).optional(),
  })
  .optional();

/** SHA-256 hex digest of a raw one-time desktop code; only the hash is persisted. */
export const hashDesktopCode = (code: string) => createHash('sha256').update(code).digest('hex');

/**
 * Keeps only a safe relative path within the app (leading `/`, not `//`, no
 * control characters or backslashes). Rejects open redirects.
 */
export function sanitizeLocalRedirect(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(trimmed) ||
    trimmed.length > 500
  ) {
    return undefined;
  }
  return trimmed;
}

/** Builds the `openscrum://auth/callback?...` deep link returned to the desktop shell. */
export function buildDesktopCallbackUrl(code: string, serverOrigin: string, redirect?: string) {
  const params = new URLSearchParams({ code, origin: serverOrigin });
  const safeRedirect = sanitizeLocalRedirect(redirect);
  if (safeRedirect && safeRedirect !== '/') params.set('redirect', safeRedirect);
  return `${DESKTOP_SCHEME}://auth/callback?${params.toString()}`;
}

/** Formats Better Auth's `SameSite` attribute as an RFC 6265 header token. */
function formatSameSite(value: string | boolean | undefined): string | undefined {
  if (!value || typeof value === 'boolean') return value ? 'Strict' : undefined;
  switch (value.toLowerCase()) {
    case 'strict':
      return 'Strict';
    case 'none':
      return 'None';
    case 'lax':
      return 'Lax';
    default:
      return undefined;
  }
}

/**
 * Creates a real Better Auth signed `Set-Cookie` header for `sessionToken`
 * using the instance's configured cookie name (`__Secure-` over HTTPS),
 * attributes, TTL and HMAC-SHA256 signature.
 */
async function buildSignedSessionCookie(auth: Auth, sessionToken: string): Promise<string> {
  const ctx = await auth.$context;
  const { name, attributes } = ctx.authCookies.sessionToken;
  const signature = await makeSignature(sessionToken, ctx.secret);
  const signedValue = encodeURIComponent(`${sessionToken}.${signature}`);
  const maxAge = ctx.sessionConfig.expiresIn;

  const parts = [`${name}=${signedValue}`];
  if (typeof maxAge === 'number' && Number.isFinite(maxAge) && maxAge > 0) {
    parts.push(`Max-Age=${Math.floor(maxAge)}`);
  }
  parts.push(`Path=${attributes.path ?? '/'}`);
  if (attributes.domain) parts.push(`Domain=${attributes.domain}`);
  if (attributes.httpOnly !== false) parts.push('HttpOnly');
  if (attributes.secure) parts.push('Secure');
  const sameSite = formatSameSite(attributes.sameSite);
  if (sameSite) parts.push(`SameSite=${sameSite}`);
  return parts.join('; ');
}

/**
 * Issues a cryptographically random, single-use desktop handoff code for the
 * given user, persisting only its SHA-256 hash with a short TTL.
 */
export async function issueDesktopAuthCode(
  userId: string,
  activeOrganizationId: string | null,
  { now = new Date(), ttlMs = DESKTOP_AUTH_CODE_TTL_MS }: { now?: Date; ttlMs?: number } = {},
) {
  await db.delete(desktopAuthCodes).where(lt(desktopAuthCodes.expiresAt, now));
  const code = randomBytes(32).toString('base64url');
  const codeHash = hashDesktopCode(code);
  const expiresAt = new Date(now.getTime() + ttlMs);
  await db.insert(desktopAuthCodes).values({
    codeHash,
    userId,
    activeOrganizationId,
    expiresAt,
  });
  return { code, expiresAt };
}

/**
 * Desktop app authentication handoff routes:
 * - `GET /api/desktop/authorize` — browser SSO completion endpoint that issues
 *   a 60s single-use code for the authenticated session and redirects to
 *   `openscrum://auth/callback?code=...&origin=...`.
 * - `POST /api/desktop/authorize` — JSON equivalent for SPA handoff screens.
 * - `POST /api/desktop/exchange` — atomically consumes a one-time code,
 *   verifies expiry, creates a Better Auth session and sets its signed session
 *   cookie directly on the desktop webview response.
 */
export const desktopAuthRoutes: FastifyPluginAsync<{ auth: Auth }> = async (app, { auth }) => {
  const serverOrigin = () => new URL(config.PUBLIC_URL).origin;

  app.get<{ Querystring: { redirect?: string } }>('/api/desktop/authorize', async (request, reply) => {
    await enforce(app.limits.signIn, clientAddress(request));
    reply.header('cache-control', 'no-store');
    reply.header('pragma', 'no-cache');
    reply.header('referrer-policy', 'no-referrer');

    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) {
      const accept = request.headers.accept ?? '';
      if (accept.includes('text/html') && !accept.includes('application/json')) {
        return reply.redirect(`/sign-in?${new URLSearchParams({ redirect: request.url })}`);
      }
      return reply.code(401).send({ error: 'Not signed in' });
    }

    const { code } = await issueDesktopAuthCode(
      session.user.id,
      session.session.activeOrganizationId ?? null,
    );
    const callbackUrl = buildDesktopCallbackUrl(code, serverOrigin(), request.query.redirect);
    return reply.redirect(callbackUrl);
  });

  app.post('/api/desktop/authorize', async (request, reply) => {
    await enforce(app.limits.signIn, clientAddress(request));
    reply.header('cache-control', 'no-store');
    reply.header('pragma', 'no-cache');

    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) fail(401, 'Not signed in');

    const parsed = authorizeBodySchema.safeParse(request.body);
    const redirect = parsed.success ? parsed.data?.redirect : undefined;

    const { code, expiresAt } = await issueDesktopAuthCode(
      session.user.id,
      session.session.activeOrganizationId ?? null,
    );
    return {
      code,
      expiresAt: expiresAt.toISOString(),
      callbackUrl: buildDesktopCallbackUrl(code, serverOrigin(), redirect),
    };
  });

  app.post('/api/desktop/exchange', async (request, reply) => {
    await enforce(app.limits.signIn, clientAddress(request));
    reply.header('cache-control', 'no-store');
    reply.header('pragma', 'no-cache');

    const parsed = exchangeBodySchema.safeParse(request.body);
    if (!parsed.success) fail(400, 'Invalid desktop sign-in code.');

    const now = new Date();
    const codeHash = hashDesktopCode(parsed.data.code);

    // Single atomic DELETE ... RETURNING guarantees that concurrent exchanges
    // of the same code can never both succeed.
    const [consumed] = await db
      .delete(desktopAuthCodes)
      .where(and(eq(desktopAuthCodes.codeHash, codeHash), gt(desktopAuthCodes.expiresAt, now)))
      .returning();

    if (!consumed) {
      await db.delete(desktopAuthCodes).where(lt(desktopAuthCodes.expiresAt, now));
      return reply.code(401).send({ error: 'Invalid or expired desktop sign-in code.' });
    }

    const [user] = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, consumed.userId))
      .limit(1);
    if (!user) return reply.code(401).send({ error: 'Account not found.' });

    // Preserve the browser session's active organisation if the user is still a member.
    let verifiedOrgId: string | null = null;
    if (consumed.activeOrganizationId) {
      const [membership] = await db
        .select({ organizationId: members.organizationId })
        .from(members)
        .where(
          and(
            eq(members.userId, user.id),
            eq(members.organizationId, consumed.activeOrganizationId),
          ),
        )
        .limit(1);
      if (membership) verifiedOrgId = membership.organizationId;
    }

    const ctx = await auth.$context;
    const createdSession = await ctx.internalAdapter.createSession(user.id, false, {
      ipAddress: clientAddress(request),
      userAgent:
        typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent'].slice(0, 500)
          : 'OpenSCRUM Desktop',
    });

    let activeOrganizationId =
      (createdSession as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
    if (verifiedOrgId && activeOrganizationId !== verifiedOrgId) {
      await db
        .update(sessions)
        .set({ activeOrganizationId: verifiedOrgId })
        .where(eq(sessions.id, createdSession.id));
      activeOrganizationId = verifiedOrgId;
    }

    const cookie = await buildSignedSessionCookie(auth, createdSession.token);
    reply.header('set-cookie', cookie);

    return {
      user: { id: user.id, name: user.name, email: user.email },
      activeOrganizationId,
    };
  });
};
