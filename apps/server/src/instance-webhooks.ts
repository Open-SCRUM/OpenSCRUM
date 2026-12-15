import { fromNodeHeaders } from 'better-auth/node';
import {
  instanceWebhookSchema,
  SIGN_IN_PROVIDERS,
  type InstanceWebhookEvent,
  type OrganisationCreationMethod,
  type SignInProvider,
  type SignUpMethod,
} from '@openscrum/shared';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AuditActorInput } from './audit-log.ts';
import type { Auth } from './auth.ts';
import { db } from './db/client.ts';
import {
  accounts,
  instanceWebhookAnnouncements,
  invitations,
  members,
  organisations,
  webhookDeliveries,
} from './db/schema.ts';
import { fail } from './http.ts';
import { isInstanceAdmin } from './instance-settings.ts';
import { emitToInstance, manageWebhooks, MAX_WEBHOOKS, SEND_TIMEOUT_MS } from './webhooks.ts';

// The instance's own webhooks, which tell its operator about new organisations
// and new accounts, for a Slack channel or a CRM, and that errors are spiking
// (error-alerts.ts). They are stored, sent and managed by the same code as an
// organisation's (webhooks.ts); here is who may manage them, and what they are
// told. Nothing they are told includes an email address.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Queues `event` about `subjectId` for the instance webhooks, unless it has
 * been queued before: each organisation and account is announced once, however
 * many routes reach here. Recording that it was announced and queueing it are
 * one transaction, so if queueing fails neither happens, and the next route to
 * reach the same organisation or account announces it. (One that arrives
 * meanwhile waits on the recorded row, and finds it once this commits.) It
 * never throws, so that announcing cannot stop the sign-up it is about.
 * `payload` reads with the transaction it is given.
 */
async function announce(event: InstanceWebhookEvent, subjectId: string, payload: (tx: Tx) => Promise<object>) {
  try {
    await db.transaction(async (tx) => {
      const [first] = await tx
        .insert(instanceWebhookAnnouncements)
        .values({ event, subjectId })
        .onConflictDoNothing()
        .returning({ subjectId: instanceWebhookAnnouncements.subjectId });
      if (!first) return;
      await emitToInstance(event, () => payload(tx), tx);
    });
  } catch (error) {
    console.error(`Could not announce ${event} for ${subjectId}:`, error);
  }
}

/** Tells the instance webhooks about an organisation that has just been made. */
export const announceOrganisation = (
  organisation: { id: string; name: string; createdAt: Date },
  method: OrganisationCreationMethod,
  createdBy: string,
) =>
  announce('organisation.created', organisation.id, async () => ({
    organisation: {
      id: organisation.id,
      name: organisation.name,
      createdAt: organisation.createdAt.toISOString(),
    },
    method,
    createdBy: { id: createdBy },
  }));

/** How an account was made, as far as whoever made it knows. */
export type SignUpRoute =
  /** By Better Auth: with a password, or by signing in with a provider for the first time. */
  | { provider: SignInProvider | 'oidc' | 'password' | undefined }
  /** By an admin importing people from a directory into an organisation. */
  | { importedInto: string };

/**
 * The organisation someone was invited to: the one they joined by accepting
 * an invitation sent to their address, or else the one of the newest pending
 * invitation for it. When their account is made they have joined nothing yet;
 * by the time it is announced (once they confirm their address, or by a later
 * route) they may have accepted it.
 */
async function invitationFor(tx: Tx, user: { id: string; email: string }) {
  const sentToThem = eq(sql`lower(${invitations.email})`, user.email.toLowerCase());
  const [joined] = await tx
    .select({ id: organisations.id, name: organisations.name })
    .from(invitations)
    .innerJoin(organisations, eq(organisations.id, invitations.organizationId))
    .innerJoin(members, and(eq(members.organizationId, invitations.organizationId), eq(members.userId, user.id)))
    .where(and(sentToThem, eq(invitations.status, 'accepted')))
    .orderBy(desc(invitations.createdAt))
    .limit(1);
  if (joined) return joined;
  const [pending] = await tx
    .select({ id: organisations.id, name: organisations.name })
    .from(invitations)
    .innerJoin(organisations, eq(organisations.id, invitations.organizationId))
    .where(and(sentToThem, eq(invitations.status, 'pending'), gt(invitations.expiresAt, new Date())))
    .orderBy(desc(invitations.createdAt))
    .limit(1);
  return pending;
}

/** How someone with an account signs in, from the sign-in methods it has: a provider's, or a password. */
async function providerOf(tx: Tx, userId: string): Promise<SignInProvider | 'oidc' | 'password'> {
  const known = [...SIGN_IN_PROVIDERS, 'oidc'] as const;
  const rows = await tx
    .select({ providerId: accounts.providerId })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), inArray(accounts.providerId, [...known])));
  return known.find((provider) => rows.some((row) => row.providerId === provider)) ?? 'password';
}

/**
 * Tells the instance webhooks that someone has signed up: when their account
 * is made, or once they have confirmed their address where that is asked for.
 * An account made to accept an invitation counts as signing up by invitation,
 * to the organisation that invited them, whether or not they have accepted it
 * by then.
 */
export const announceSignUp = (user: { id: string; name: string; email: string }, route: SignUpRoute) =>
  announce('user.signed_up', user.id, async (tx) => {
    let method: SignUpMethod;
    let organisation: { id: string; name: string } | null = null;
    if ('importedInto' in route) {
      method = 'import';
      const [row] = await tx
        .select({ id: organisations.id, name: organisations.name })
        .from(organisations)
        .where(eq(organisations.id, route.importedInto));
      organisation = row ?? null;
    } else {
      const invitation = await invitationFor(tx, user);
      method = invitation ? 'invitation' : (route.provider ?? (await providerOf(tx, user.id)));
      organisation = invitation ?? null;
    }
    return { user: { id: user.id, name: user.name }, method, organisation };
  });

/** An error spike is about no organisation or account, so it is recorded under this id. */
const NO_SUBJECT = '00000000-0000-0000-0000-000000000000';

/**
 * Announces an error spike, unless one was announced within `quietMs` before
 * `now`, and resolves with whether it did. The one row that says when is taken
 * and the event queued in one transaction, so of several servers that see the
 * same spike only one gets true, and if queueing fails the next check tries
 * again. Unlike the announcements above it throws, for the job to record.
 */
export function announceErrorSpike(payload: object, now: Date, quietMs: number) {
  return db.transaction(async (tx) => {
    const [taken] = await tx
      .insert(instanceWebhookAnnouncements)
      .values({ event: 'errors.spike', subjectId: NO_SUBJECT, createdAt: now })
      .onConflictDoUpdate({
        target: [instanceWebhookAnnouncements.event, instanceWebhookAnnouncements.subjectId],
        set: { createdAt: now },
        setWhere: lte(instanceWebhookAnnouncements.createdAt, new Date(now.getTime() - quietMs)),
      })
      .returning({ subjectId: instanceWebhookAnnouncements.subjectId });
    if (!taken) return false;
    await emitToInstance('errors.spike', payload, tx);
    return true;
  });
}

/**
 * Forgets a deleted account: that it was announced, and the instance
 * deliveries that name it, sent or not, so that nothing of the person is left.
 */
export async function forgetAccount(userId: string) {
  await db
    .delete(instanceWebhookAnnouncements)
    .where(
      and(eq(instanceWebhookAnnouncements.event, 'user.signed_up'), eq(instanceWebhookAnnouncements.subjectId, userId)),
    );
  await db
    .delete(webhookDeliveries)
    .where(
      and(
        isNull(webhookDeliveries.organizationId),
        or(
          sql`${webhookDeliveries.payload} -> 'user' ->> 'id' = ${userId}`,
          sql`${webhookDeliveries.payload} -> 'createdBy' ->> 'id' = ${userId}`,
        ),
      ),
    );
}

/** Where instance administrators manage the instance's webhooks. Nobody else can see them. */
export const instanceWebhookRoutes: FastifyPluginAsync<{ auth: Auth; timeoutMs?: number }> = async (
  app,
  { auth, timeoutMs = SEND_TIMEOUT_MS },
) => {
  const actors = new WeakMap<FastifyRequest, AuditActorInput>();
  app.addHook('preHandler', async (request) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) fail(401, 'Not signed in');
    if (!(await isInstanceAdmin(session.user, auth))) fail(403, 'Only instance administrators can do this.');
    actors.set(request, { id: session.user.id, name: session.user.name, email: session.user.email });
  });

  await manageWebhooks(app, {
    path: '/api/instance/webhooks',
    organizationIdOf: () => null,
    actorOf: (request) => actors.get(request) ?? null,
    schema: instanceWebhookSchema,
    tooMany: `The instance can have ${MAX_WEBHOOKS} webhooks. Delete one you no longer use first.`,
    multiTenant: auth.multiTenant,
    timeoutMs,
  });
};
