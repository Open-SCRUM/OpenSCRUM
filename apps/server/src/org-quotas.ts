import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  updateOrganisationQuotasSchema,
  type OrganisationQuotaLimits,
  type OrganisationQuotaView,
} from '@openscrum/shared';
import { and, count, eq, gt } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent } from './audit-log.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { invitations, members, organisations, organisationQuotas, teams, users } from './db/schema.ts';
import { fail } from './http.ts';
import { meetingCount, storyCount } from './quotas.ts';

// Generic, vendor-neutral per-organisation quotas and optional external plan
// portal handoff. Self-hosted installs run with zero caps and no external
// portal by default.

export type ExternalQuotaConfig = {
  secret: string;
  billingUrl?: string;
  billingEventsUrl?: string;
};

export type QuotaEventsFetch = typeof fetch;

const HANDOFF_TTL_SECONDS = 300;
const EVENT_TIMEOUT_MS = 10_000;

/** Extracts external quota/portal configuration from validated server config, or null when unset. */
export function externalQuotaConfigFrom(
  source: Pick<
    typeof config,
    'MULTI_TENANT' | 'QUOTA_API_SECRET' | 'BILLING_URL' | 'BILLING_EVENTS_URL'
  > = config,
): ExternalQuotaConfig | null {
  if (!source.MULTI_TENANT || !source.QUOTA_API_SECRET) return null;
  return {
    secret: source.QUOTA_API_SECRET,
    ...(source.BILLING_URL ? { billingUrl: source.BILLING_URL } : {}),
    ...(source.BILLING_EVENTS_URL ? { billingEventsUrl: source.BILLING_EVENTS_URL } : {}),
  };
}

// ── Per-organisation effective quotas ───────────────────────────────────────

type StoredQuotas = typeof organisationQuotas.$inferSelect;

type SelectExecutor = Pick<typeof db, 'select'>;

async function storedQuotasFor(
  organizationId: string,
  executor: SelectExecutor = db,
): Promise<StoredQuotas | undefined> {
  const [row] = await executor
    .select()
    .from(organisationQuotas)
    .where(eq(organisationQuotas.organizationId, organizationId))
    .limit(1);
  return row;
}

/** Resolves effective quotas for one organisation, applying any stored override over instance defaults. */
export async function effectiveLimitsForOrg(
  organizationId: string,
  defaults: {
    teamsPerOrganisation: number;
    membersPerOrganisation: number;
    meetingsPerOrganisation: number;
    storiesPerOrganisation: number;
  },
): Promise<{ limits: OrganisationQuotaLimits; override: StoredQuotas | undefined }> {
  const override = await storedQuotasFor(organizationId);
  return {
    override,
    limits: {
      teams: override?.maxTeams ?? defaults.teamsPerOrganisation,
      members: override?.maxMembers ?? defaults.membersPerOrganisation,
      meetings: override?.maxMeetings ?? defaults.meetingsPerOrganisation,
      stories: override?.maxStories ?? defaults.storiesPerOrganisation,
    },
  };
}

/** Effective meeting cap for one organisation (override if set, else instance default). */
export async function effectiveMeetingCap(
  organizationId: string,
  defaultMax: number,
  executor: SelectExecutor = db,
): Promise<number> {
  const override = await storedQuotasFor(organizationId, executor);
  return override?.maxMeetings ?? defaultMax;
}

/** Effective story cap for one organisation (override if set, else instance default). */
export async function effectiveStoryCap(
  organizationId: string,
  defaultMax: number,
  executor: SelectExecutor = db,
): Promise<number> {
  const override = await storedQuotasFor(organizationId, executor);
  return override?.maxStories ?? defaultMax;
}

/** Counts current members and pending unexpired invitations in an organisation. */
export async function organisationMemberUsage(organizationId: string) {
  const [[memberRow], [inviteRow]] = await Promise.all([
    db.select({ count: count() }).from(members).where(eq(members.organizationId, organizationId)),
    db
      .select({ count: count() })
      .from(invitations)
      .where(
        and(
          eq(invitations.organizationId, organizationId),
          eq(invitations.status, 'pending'),
          gt(invitations.expiresAt, new Date()),
        ),
      ),
  ]);
  return {
    members: Number(memberRow?.count ?? 0),
    pendingInvitations: Number(inviteRow?.count ?? 0),
  };
}

/** Counts teams in an organisation. */
export async function organisationTeamCount(organizationId: string) {
  const [row] = await db
    .select({ count: count() })
    .from(teams)
    .where(eq(teams.organizationId, organizationId));
  return Number(row?.count ?? 0);
}

/** Refuses with a 409 when creating another team would exceed the organisation's team quota. */
export async function checkTeamQuota(organizationId: string, defaultMax: number) {
  const override = await storedQuotasFor(organizationId);
  const limit = override?.maxTeams ?? defaultMax;
  if (limit === 0) return;
  const current = await organisationTeamCount(organizationId);
  if (current >= limit) {
    fail(
      409,
      `This organisation is limited to ${limit} ${limit === 1 ? 'team' : 'teams'}. Remove a team or increase your plan limit in Settings.`,
    );
  }
}

/**
 * Checks whether adding `adding` members or invitations stays within the
 * organisation's member quota. Returns an error message when over the limit,
 * or undefined when allowed.
 */
export async function memberQuotaProblem(
  organizationId: string,
  defaultMax: number,
  adding = 1,
): Promise<string | undefined> {
  if (adding <= 0) return undefined;
  const override = await storedQuotasFor(organizationId);
  const limit = override?.maxMembers ?? defaultMax;
  if (limit === 0) return undefined;
  const { members: memberCount, pendingInvitations } = await organisationMemberUsage(organizationId);
  const used = memberCount + pendingInvitations;
  if (used + adding <= limit) return undefined;
  const remaining = Math.max(0, limit - used);
  if (remaining === 0) {
    return `This organisation is limited to ${limit} members (guests joining by link are always unlimited). Remove a member or increase your plan limit in Settings.`;
  }
  return `This organisation has room for ${remaining} more ${remaining === 1 ? 'member' : 'members'} (of ${limit}). Increase your plan limit in Settings to add everyone.`;
}

// ── Signed handoff token & internal auth ────────────────────────────────────

export type BillingHandoffClaims = {
  orgId: string;
  orgName: string;
  userId: string;
  email: string;
  role: string;
  exp: number;
};

/** Signs a short-lived HMAC-SHA256 handoff token for an external plan/billing portal. */
export function signBillingHandoffToken(claims: BillingHandoffClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

/** Verifies a bearer secret in constant time. */
function verifyBearerSecret(header: string | undefined, expected: string): boolean {
  if (!header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const actual = Buffer.from(match[1]!, 'utf8');
  const target = Buffer.from(expected, 'utf8');
  return actual.length === target.length && timingSafeEqual(actual, target);
}

/** Best-effort notification to an external billing service when an organisation is deleted. */
export async function notifyOrganisationDeleted(
  organizationId: string,
  quotaConfig: ExternalQuotaConfig | null,
  fetchImpl: QuotaEventsFetch = fetch,
) {
  if (!quotaConfig?.billingEventsUrl) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EVENT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(quotaConfig.billingEventsUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${quotaConfig.secret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ event: 'organisation.deleted', organizationId }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error(
        `External billing events endpoint returned HTTP ${response.status} for deleted organisation ${organizationId}.`,
      );
    }
  } catch (error) {
    console.error(
      `Could not notify external billing events endpoint for deleted organisation ${organizationId}:`,
      error,
    );
  } finally {
    clearTimeout(timer);
  }
}

// ── Routes ──────────────────────────────────────────────────────────────────

const isAdmin = (role: string) => role === 'owner' || role === 'admin';
const isUuid = (value: string) => z.uuid().safeParse(value).success;

export const orgQuotaRoutes: FastifyPluginAsync<{
  externalQuota: ExternalQuotaConfig | null;
}> = async (app, { externalQuota }) => {
  const requireInternalSecret = (request: FastifyRequest) => {
    if (!externalQuota) fail(404, 'Not found');
    const authHeader = request.headers.authorization;
    const value = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (!verifyBearerSecret(value, externalQuota.secret)) {
      fail(401, 'Invalid quota API secret.');
    }
  };

  // Internal operator/sidecar API for reading and updating per-organisation quotas.
  app.get<{ Params: { id: string } }>('/api/internal/organisations/:id/quotas', async (request) => {
    requireInternalSecret(request);
    const { id } = request.params;
    if (!isUuid(id)) fail(400, 'Invalid organisation id.');
    const [org] = await db
      .select({ id: organisations.id, name: organisations.name })
      .from(organisations)
      .where(eq(organisations.id, id))
      .limit(1);
    if (!org) fail(404, 'Organisation not found.');
    const [{ limits, override }, teamTotal, memberUsage, meetings, stories] = await Promise.all([
      effectiveLimitsForOrg(id, app.limits),
      organisationTeamCount(id),
      organisationMemberUsage(id),
      meetingCount(id),
      storyCount(id),
    ]);
    return {
      organizationId: org.id,
      organizationName: org.name,
      planLabel: override?.planLabel ?? null,
      billingStatus: override?.billingStatus ?? null,
      billingSummary: override?.billingSummary ?? null,
      limits,
      usage: {
        teams: teamTotal,
        members: memberUsage.members,
        pendingInvitations: memberUsage.pendingInvitations,
        meetings,
        stories,
      },
    };
  });

  app.put<{ Params: { id: string } }>('/api/internal/organisations/:id/quotas', async (request) => {
    requireInternalSecret(request);
    const { id } = request.params;
    if (!isUuid(id)) fail(400, 'Invalid organisation id.');
    const parsed = updateOrganisationQuotasSchema.safeParse(request.body);
    if (!parsed.success) fail(400, parsed.error.issues[0]?.message ?? 'Invalid quota settings.');

    const [org] = await db
      .select({ id: organisations.id })
      .from(organisations)
      .where(eq(organisations.id, id))
      .limit(1);
    if (!org) fail(404, 'Organisation not found.');

    const existing = await storedQuotasFor(id);
    const data = parsed.data;
    const next = {
      planLabel: data.planLabel !== undefined ? data.planLabel : (existing?.planLabel ?? null),
      billingStatus:
        data.billingStatus !== undefined ? data.billingStatus : (existing?.billingStatus ?? null),
      billingSummary:
        data.billingSummary !== undefined ? data.billingSummary : (existing?.billingSummary ?? null),
      maxTeams: data.maxTeams !== undefined ? data.maxTeams : (existing?.maxTeams ?? null),
      maxMembers: data.maxMembers !== undefined ? data.maxMembers : (existing?.maxMembers ?? null),
      maxMeetings:
        data.maxMeetings !== undefined ? data.maxMeetings : (existing?.maxMeetings ?? null),
      maxStories: data.maxStories !== undefined ? data.maxStories : (existing?.maxStories ?? null),
      updatedAt: new Date(),
    };

    await db
      .insert(organisationQuotas)
      .values({ organizationId: id, ...next })
      .onConflictDoUpdate({ target: organisationQuotas.organizationId, set: next });

    await recordAuditEvent({
      organizationId: id,
      actor: { id: null, name: 'System', email: null },
      action: 'organisation.quotas_updated',
      targetType: 'organisation_quotas',
      targetId: id,
      metadata: {
        ...(next.planLabel ? { planLabel: next.planLabel } : {}),
        ...(next.billingStatus ? { billingStatus: next.billingStatus } : {}),
      },
    });

    const { limits } = await effectiveLimitsForOrg(id, app.limits);
    return {
      organizationId: id,
      planLabel: next.planLabel,
      billingStatus: next.billingStatus,
      billingSummary: next.billingSummary,
      limits,
    };
  });

  app.delete<{ Params: { id: string } }>(
    '/api/internal/organisations/:id/quotas',
    async (request, reply) => {
      requireInternalSecret(request);
      const { id } = request.params;
      if (!isUuid(id)) fail(400, 'Invalid organisation id.');
      await db.delete(organisationQuotas).where(eq(organisationQuotas.organizationId, id));
      return reply.code(204).send();
    },
  );

  // Authenticated organisation routes for viewing usage/quotas and launching the external plan portal.
  await app.register(async (orgApp) => {
    orgApp.addHook('preValidation', app.requireOrg);

    orgApp.get('/api/organisation/quotas', async (request): Promise<OrganisationQuotaView> => {
      const { organizationId, role } = request.org!;
      const [{ limits, override }, teamTotal, memberUsage, meetings, stories] = await Promise.all([
        effectiveLimitsForOrg(organizationId, app.limits),
        organisationTeamCount(organizationId),
        organisationMemberUsage(organizationId),
        meetingCount(organizationId),
        storyCount(organizationId),
      ]);
      const totalMembers = memberUsage.members + memberUsage.pendingInvitations;
      const exceeds = (used: number, max: number) => max > 0 && used > max;

      return {
        planLabel: override?.planLabel ?? null,
        billingStatus: override?.billingStatus ?? null,
        billingSummary: override?.billingSummary ?? null,
        billingPortalAvailable: Boolean(externalQuota?.billingUrl),
        canManage: isAdmin(role),
        usage: {
          teams: teamTotal,
          members: memberUsage.members,
          pendingInvitations: memberUsage.pendingInvitations,
          meetings,
          stories,
        },
        limits,
        overLimit: {
          teams: exceeds(teamTotal, limits.teams),
          members: exceeds(totalMembers, limits.members),
          meetings: exceeds(meetings, limits.meetings),
          stories: exceeds(stories, limits.stories),
        },
      };
    });

    orgApp.post('/api/organisation/billing-session', async (request) => {
      if (!externalQuota?.billingUrl) {
        fail(404, 'External plan management is not configured on this instance.');
      }
      const { user, organizationId, role } = request.org!;
      if (!isAdmin(role)) fail(403, 'Only an owner or admin can manage the organisation plan.');

      const [[org], [account]] = await Promise.all([
        db
          .select({ name: organisations.name })
          .from(organisations)
          .where(eq(organisations.id, organizationId))
          .limit(1),
        db.select({ email: users.email }).from(users).where(eq(users.id, user.id)).limit(1),
      ]);
      if (!org || !account) fail(404, 'Organisation not found.');

      const token = signBillingHandoffToken(
        {
          orgId: organizationId,
          orgName: org.name,
          userId: user.id,
          email: account.email,
          role,
          exp: Math.floor(Date.now() / 1000) + HANDOFF_TTL_SECONDS,
        },
        externalQuota.secret,
      );
      const url = new URL(externalQuota.billingUrl);
      url.searchParams.set('token', token);
      return { url: url.toString() };
    });
  });
};
