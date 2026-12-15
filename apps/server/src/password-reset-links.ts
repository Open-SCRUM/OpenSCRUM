import { randomBytes } from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import { and, asc, eq, like, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent } from './audit-log.ts';
import type { Auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { users, verifications } from './db/schema.ts';
import { fail } from './http.ts';
import { isInstanceAdmin } from './instance-settings.ts';

// A way back in for someone who has forgotten their password on an instance
// that does not send email: a one-time reset link, made by an instance
// administrator or on the server's command line (reset-password-cli.ts), and
// passed on by hand. It is the same kind of link Better Auth emails: a
// `reset-password:<token>` verification holding the user's id, which the
// reset password page hands back to Better Auth to choose a new password.

/** How long a link works for. */
export const RESET_LINK_LIFETIME_MS = 60 * 60 * 1000;

const PREFIX = 'reset-password:';

/**
 * Makes a one-time link for this user to choose a new password, and stops
 * every other reset link they have from working. The token is in the link
 * only, so whoever asked for it is the only one who ever sees it.
 */
export async function createResetLink(auth: Auth, userId: string) {
  const { internalAdapter } = await auth.$context;
  // Better Auth stores the identifier as it is given (it is not configured to hash it).
  await db
    .delete(verifications)
    .where(and(like(verifications.identifier, `${PREFIX}%`), eq(verifications.value, userId)));
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + RESET_LINK_LIFETIME_MS);
  await internalAdapter.createVerificationValue({ identifier: `${PREFIX}${token}`, value: userId, expiresAt });
  return { url: `${config.PUBLIC_URL.replace(/\/$/, '')}/reset-password?token=${token}`, expiresAt };
}

/** The account with this address, whatever its case, or undefined. */
export async function findAccountByEmail(email: string) {
  const [user] = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()));
  return user;
}

const searchSchema = z.object({ search: z.string().trim().min(1).max(200) });
const createSchema = z.object({ userId: z.uuid() });

/** What instance administrators use to make a reset link for someone. */
export const passwordResetLinkRoutes: FastifyPluginAsync<{ auth: Auth }> = async (app, { auth }) => {
  async function requireAdmin(request: FastifyRequest) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) fail(401, 'Not signed in');
    if (!(await isInstanceAdmin(session.user, auth))) fail(403, 'Only instance administrators can do this.');
    return session.user;
  }

  // The accounts whose address contains what was typed, to choose whose password to reset.
  app.get('/api/instance/accounts', async (request) => {
    await requireAdmin(request);
    const query = searchSchema.safeParse(request.query);
    if (!query.success) fail(400, 'Enter part of an email address to search for.');
    const accounts = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(sql`position(${query.data.search.toLowerCase()} in lower(${users.email})) > 0`)
      .orderBy(asc(users.email))
      .limit(10);
    return { accounts };
  });

  app.post('/api/instance/password-reset-links', async (request) => {
    const admin = await requireAdmin(request);
    const body = createSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose the account to make a reset link for.');
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, body.data.userId));
    if (!user) fail(404, 'That account no longer exists.');
    const link = await createResetLink(auth, user.id);
    // Who made a link for whom, never the link itself.
    request.log.info(
      { adminId: admin.id, userId: user.id },
      'An instance administrator created a password reset link',
    );
    await recordAuditEvent({
      organizationId: null,
      actor: { id: admin.id, name: admin.name, email: admin.email },
      action: 'instance.password_reset_link_created',
      targetType: 'user',
      targetId: user.id,
      // Never log the link URL or reset token.
      metadata: {
        targetEmail: user.email,
        expiresAt: link.expiresAt.toISOString(),
      },
    });
    return { email: user.email, ...link };
  });
};
