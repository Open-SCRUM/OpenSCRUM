import { fromNodeHeaders } from 'better-auth/node';
import {
  auditExportFormatSchema,
  INSTANCE_AUDIT_ACTIONS,
  ORG_AUDIT_ACTIONS,
  type AuditAction,
  type AuditActor,
  type AuditEventView,
  type AuditExportFormat,
  type AuditLogPage,
  type AuditTargetType,
} from '@openscrum/shared';
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lt, lte, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Auth } from './auth.ts';
import { decrypt, encrypt } from './crypto.ts';
import { db } from './db/client.ts';
import { auditEvents, members, users } from './db/schema.ts';
import { fail } from './http.ts';
import { summaryTemplates } from './i18n/index.ts';
import { requestLocale } from './i18n/locale.ts';
import { isInstanceAdmin } from './instance-settings.ts';
import { auditEventsCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { csvField } from './summary.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_EXPORT_ROWS = 10_000;
const MAX_METADATA_DEPTH = 4;
const MAX_STRING_LENGTH = 500;

/** Prefix for instance-scoped encrypted text fields in `audit_events`. */
const INSTANCE_CIPHERTEXT_PREFIX = 'inst:v1:';

type InstanceEncryptedJson = { __inst_enc: 'v1'; data: string };

const isInstanceEncryptedJson = (value: unknown): value is InstanceEncryptedJson =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (value as Record<string, unknown>).__inst_enc === 'v1' &&
  typeof (value as Record<string, unknown>).data === 'string';

// ── Strict privacy & secret sanitisation ────────────────────────────────────

/** Metadata keys that must NEVER be stored in an audit record. */
const FORBIDDEN_METADATA_KEY =
  /secret|token|password|passwd|private_?key|api_?key|authorization|cookie|credential|signing|webhook_?url|reset_?url|reset_?link|vote|ballot|card_?author|author_?id/i;

/** Values that look like raw secrets, tokens, keys or reset links. */
const FORBIDDEN_VALUE_PATTERN =
  /^(?:os_[A-Za-z0-9_-]{8,}|whsec_[A-Za-z0-9_-]{8,}|Bearer\s+\S+|-----BEGIN\s+[A-Z ]+-----)|reset-password\?token=/i;

/**
 * Extracts only the safe host from a webhook URL (never credentials, paths with
 * bearer tokens, or query strings).
 */
export function sanitiseWebhookHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host || null;
  } catch {
    return null;
  }
}

function sanitiseValue(value: unknown, depth: number): unknown {
  if (depth > MAX_METADATA_DEPTH) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value as number) || typeof value !== 'number' ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (FORBIDDEN_VALUE_PATTERN.test(trimmed)) return undefined;
    return trimmed.length > MAX_STRING_LENGTH ? `${trimmed.slice(0, MAX_STRING_LENGTH)}…` : trimmed;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((entry) => sanitiseValue(entry, depth + 1))
      .filter((entry) => entry !== undefined);
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_METADATA_KEY.test(key)) continue;
      const safe = sanitiseValue(entry, depth + 1);
      if (safe !== undefined) clean[key] = safe;
    }
    return clean;
  }
  return undefined;
}

/**
 * Removes any secret keys, tokens, passwords, votes or card author fields from
 * audit metadata before it is encrypted and written to PostgreSQL.
 */
export function sanitiseMetadata(metadata?: Record<string, unknown> | null): Record<string, unknown> {
  if (!metadata) return {};
  const result = sanitiseValue(metadata, 0);
  return result && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : {};
}

// ── Actor formatting & encryption helpers ───────────────────────────────────

export type AuditActorInput = {
  id?: string | null;
  name?: string | null;
  email?: string | null;
};

function formatActorLabel(name?: string | null, email?: string | null): string | null {
  const cleanName = name?.trim() || '';
  const cleanEmail = email?.trim() || '';
  if (cleanName && cleanEmail) return `${cleanName} (${cleanEmail})`;
  return cleanName || cleanEmail || null;
}

async function resolveActor(actor?: AuditActorInput | null): Promise<{ userId: string | null; label: string | null }> {
  if (!actor) return { userId: null, label: null };
  const userId = actor.id && z.uuid().safeParse(actor.id).success ? actor.id : null;
  if (actor.name && actor.email) {
    return { userId, label: formatActorLabel(actor.name, actor.email) };
  }
  if (userId) {
    const [found] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (found) {
      return { userId, label: formatActorLabel(found.name, found.email) };
    }
  }
  return { userId, label: formatActorLabel(actor.name, actor.email) };
}

function encryptInstanceRow(actorLabel: string | null, metadata: Record<string, unknown>) {
  return {
    actorLabel: actorLabel ? `${INSTANCE_CIPHERTEXT_PREFIX}${encrypt(actorLabel)}` : null,
    metadata: {
      __inst_enc: 'v1',
      data: encrypt(JSON.stringify(metadata)),
    } as unknown as Record<string, unknown>,
  };
}

function decryptInstanceRow(row: {
  actorLabel: string | null;
  metadata: Record<string, unknown>;
}): { actorLabel: string | null; metadata: Record<string, unknown> } {
  let actorLabel = row.actorLabel;
  if (actorLabel && actorLabel.startsWith(INSTANCE_CIPHERTEXT_PREFIX)) {
    try {
      actorLabel = decrypt(actorLabel.slice(INSTANCE_CIPHERTEXT_PREFIX.length));
    } catch {
      actorLabel = null;
    }
  }
  let metadata = row.metadata;
  if (isInstanceEncryptedJson(metadata)) {
    try {
      metadata = JSON.parse(decrypt(metadata.data)) as Record<string, unknown>;
    } catch {
      metadata = {};
    }
  }
  return { actorLabel, metadata };
}

// ── Recording audit events ──────────────────────────────────────────────────

export type RecordAuditEventInput = {
  /** The organisation the action occurred in, or null for instance-level events. */
  organizationId: string | null;
  /** The user who performed the action, if known. */
  actor?: AuditActorInput | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string | null;
  /** Strictly sanitised details (secrets, tokens, passwords, votes and retro authors are stripped). */
  metadata?: Record<string, unknown>;
};

/**
 * Appends an immutable audit event. Fail-safe: logs any unexpected database
 * failure instead of throwing so administrative actions are never blocked by
 * audit storage hiccups.
 */
export async function recordAuditEvent(input: RecordAuditEventInput): Promise<void> {
  try {
    const { userId, label } = await resolveActor(input.actor);
    const cleanMetadata = sanitiseMetadata(input.metadata);
    const encrypted = input.organizationId
      ? auditEventsCodec.encrypt(await getOrgCrypto(input.organizationId), {
          actorLabel: label,
          metadata: cleanMetadata,
        })
      : encryptInstanceRow(label, cleanMetadata);

    await db.insert(auditEvents).values({
      organizationId: input.organizationId,
      actorUserId: userId,
      actorLabel: encrypted.actorLabel,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      metadata: encrypted.metadata,
    });
  } catch (error) {
    console.error(`Could not record audit event ${input.action}:`, error);
  }
}

/** Deletes an organisation's audit log entries older than `days`. Never touches instance events. */
export async function deleteOldAuditEvents(organizationId: string, days: number): Promise<void> {
  const cutoff = new Date(Date.now() - days * DAY_MS);
  await db
    .delete(auditEvents)
    .where(and(eq(auditEvents.organizationId, organizationId), lt(auditEvents.createdAt, cutoff)));
}

// ── Querying & exporting audit events ───────────────────────────────────────

type AuditQueryParams = {
  actorId?: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: string;
  offset?: string;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseDateBound(raw: string | undefined, bound: 'from' | 'to'): Date | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  const iso = DATE_ONLY.test(trimmed)
    ? `${trimmed}${bound === 'from' ? 'T00:00:00.000Z' : 'T23:59:59.999Z'}`
    : trimmed;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    fail(400, `Invalid ${bound} date.`);
  }
  return parsed;
}

function parseFilters(
  query: AuditQueryParams,
  allowedActions: readonly string[],
  { maxLimit = MAX_LIMIT, defaultLimit = DEFAULT_LIMIT }: { maxLimit?: number; defaultLimit?: number } = {},
) {
  const actorId = query.actorId?.trim() || undefined;
  if (actorId && !z.uuid().safeParse(actorId).success) {
    fail(400, 'Invalid actor filter.');
  }
  const action = query.action?.trim() || undefined;
  if (action && !allowedActions.includes(action)) {
    fail(400, 'Invalid action filter.');
  }
  const from = parseDateBound(query.from, 'from');
  const to = parseDateBound(query.to, 'to');
  if (from && to && from.getTime() > to.getTime()) {
    fail(400, 'The start date must be before the end date.');
  }

  let limit = defaultLimit;
  if (query.limit !== undefined && query.limit !== '') {
    const parsed = Number(query.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxLimit) {
      fail(400, `Limit must be between 1 and ${maxLimit}.`);
    }
    limit = parsed;
  }

  let offset = 0;
  if (query.offset !== undefined && query.offset !== '') {
    const parsed = Number(query.offset);
    if (!Number.isInteger(parsed) || parsed < 0) {
      fail(400, 'Offset must be zero or more.');
    }
    offset = parsed;
  }

  return { actorId, action: action as AuditAction | undefined, from, to, limit, offset };
}

function scopeCondition(organizationId: string | null): SQL {
  return organizationId === null
    ? isNull(auditEvents.organizationId)
    : eq(auditEvents.organizationId, organizationId);
}

async function listActors(organizationId: string | null): Promise<AuditActor[]> {
  const actorMap = new Map<string, string>();

  // Include distinct actors present in this scope's audit log.
  const logged = await db
    .selectDistinct({
      id: auditEvents.actorUserId,
      name: users.name,
      email: users.email,
    })
    .from(auditEvents)
    .innerJoin(users, eq(users.id, auditEvents.actorUserId))
    .where(and(scopeCondition(organizationId), isNotNull(auditEvents.actorUserId)))
    .orderBy(asc(users.name), asc(users.email));

  for (const row of logged) {
    if (row.id) actorMap.set(row.id, formatActorLabel(row.name, row.email) ?? row.id);
  }

  // For organisations, also offer current members so admins can filter before a member acts.
  if (organizationId !== null) {
    const currentMembers = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.organizationId, organizationId))
      .orderBy(asc(users.name), asc(users.email));
    for (const row of currentMembers) {
      if (!actorMap.has(row.id)) {
        actorMap.set(row.id, formatActorLabel(row.name, row.email) ?? row.id);
      }
    }
  }

  return [...actorMap.entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

async function fetchEvents(
  organizationId: string | null,
  filters: {
    actorId?: string;
    action?: AuditAction;
    from?: Date;
    to?: Date;
    limit: number;
    offset: number;
  },
): Promise<{ events: AuditEventView[]; total: number }> {
  const conditions: SQL[] = [scopeCondition(organizationId)];
  if (filters.actorId) conditions.push(eq(auditEvents.actorUserId, filters.actorId));
  if (filters.action) conditions.push(eq(auditEvents.action, filters.action));
  if (filters.from) conditions.push(gte(auditEvents.createdAt, filters.from));
  if (filters.to) conditions.push(lte(auditEvents.createdAt, filters.to));

  const where = and(...conditions);

  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(auditEvents)
      .where(where)
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(filters.limit)
      .offset(filters.offset),
    db.select({ total: count() }).from(auditEvents).where(where),
  ]);

  const orgCrypto = organizationId !== null ? await getOrgCrypto(organizationId) : null;
  const events: AuditEventView[] = rows.map((row) => {
    const decrypted = orgCrypto
      ? auditEventsCodec.decrypt(orgCrypto, { actorLabel: row.actorLabel, metadata: row.metadata })
      : decryptInstanceRow({ actorLabel: row.actorLabel, metadata: row.metadata });
    return {
      id: row.id,
      organizationId: row.organizationId,
      actorUserId: row.actorUserId,
      actorLabel: decrypted.actorLabel,
      action: row.action as AuditAction,
      targetType: row.targetType as AuditTargetType,
      targetId: row.targetId,
      metadata: decrypted.metadata ?? {},
      createdAt: row.createdAt.toISOString(),
    };
  });

  return { events, total: counted?.total ?? 0 };
}

async function sendExport(
  request: FastifyRequest,
  reply: FastifyReply,
  scope: 'organisation' | 'instance',
  format: AuditExportFormat,
  events: AuditEventView[],
) {
  const prefix = scope === 'instance' ? 'openscrum-instance-audit-log' : 'openscrum-audit-log';
  if (format === 'json') {
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${prefix}.json"`)
      .send(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            scope,
            count: events.length,
            events,
          },
          null,
          2,
        ),
      );
  }

  const locale = await requestLocale(request);
  const templates = summaryTemplates(locale);
  const lines = [
    templates.auditLog.csvHeader,
    ...events.map((event) => [
      event.createdAt,
      event.action,
      event.actorLabel ?? '',
      event.actorUserId ?? '',
      event.targetType,
      event.targetId ?? '',
      Object.keys(event.metadata).length > 0 ? JSON.stringify(event.metadata) : '',
    ]),
  ];
  const csv = `\uFEFF${lines.map((line) => line.map(csvField).join(',')).join('\r\n')}\r\n`;
  return reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${prefix}.csv"`)
    .send(csv);
}

// ── Fastify routes ──────────────────────────────────────────────────────────

export const auditLogRoutes: FastifyPluginAsync<{ auth: Auth }> = async (app, { auth }) => {
  // ── Organisation audit log (owners & admins only) ─────────────────────────
  const requireOrgAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
    await app.requireOrg(request, reply);
    if (reply.sent) return;
    const { role } = request.org!;
    if (role !== 'owner' && role !== 'admin') {
      fail(403, 'Only an owner or admin can view the audit log.');
    }
  };

  app.get<{ Querystring: AuditQueryParams }>(
    '/api/audit-log',
    { preHandler: requireOrgAdmin },
    async (request): Promise<AuditLogPage> => {
      const organizationId = request.org!.organizationId;
      const filters = parseFilters(request.query, ORG_AUDIT_ACTIONS);
      const [{ events, total }, actors] = await Promise.all([
        fetchEvents(organizationId, filters),
        listActors(organizationId),
      ]);
      return { events, total, limit: filters.limit, offset: filters.offset, actors };
    },
  );

  app.get<{ Querystring: AuditQueryParams & { format?: string } }>(
    '/api/audit-log/export',
    { preHandler: requireOrgAdmin },
    async (request, reply) => {
      const parsedFormat = auditExportFormatSchema.safeParse(request.query.format ?? 'csv');
      if (!parsedFormat.success) fail(400, 'Export format must be csv or json.');
      const organizationId = request.org!.organizationId;
      const filters = parseFilters(
        { ...request.query, limit: String(MAX_EXPORT_ROWS), offset: '0' },
        ORG_AUDIT_ACTIONS,
        { maxLimit: MAX_EXPORT_ROWS, defaultLimit: MAX_EXPORT_ROWS },
      );
      const { events } = await fetchEvents(organizationId, filters);
      return sendExport(request, reply, 'organisation', parsedFormat.data, events);
    },
  );

  // ── Instance-level audit log (instance admins / operators only) ───────────
  const requireInstanceAdmin = async (request: FastifyRequest) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) fail(401, 'Not signed in');
    if (!(await isInstanceAdmin(session.user, auth))) {
      fail(403, 'Only instance administrators can do this.');
    }
  };

  app.get<{ Querystring: AuditQueryParams & { format?: string } }>(
    '/api/operator/audit-log',
    async (request, reply) => {
      await requireInstanceAdmin(request);
      if (request.query.format) {
        const parsedFormat = auditExportFormatSchema.safeParse(request.query.format);
        if (!parsedFormat.success) fail(400, 'Export format must be csv or json.');
        const filters = parseFilters(
          { ...request.query, limit: String(MAX_EXPORT_ROWS), offset: '0' },
          INSTANCE_AUDIT_ACTIONS,
          { maxLimit: MAX_EXPORT_ROWS, defaultLimit: MAX_EXPORT_ROWS },
        );
        const { events } = await fetchEvents(null, filters);
        return sendExport(request, reply, 'instance', parsedFormat.data, events);
      }
      const filters = parseFilters(request.query, INSTANCE_AUDIT_ACTIONS);
      const [{ events, total }, actors] = await Promise.all([
        fetchEvents(null, filters),
        listActors(null),
      ]);
      return { events, total, limit: filters.limit, offset: filters.offset, actors } satisfies AuditLogPage;
    },
  );

  app.get<{ Querystring: AuditQueryParams & { format?: string } }>(
    '/api/operator/audit-log/export',
    async (request, reply) => {
      await requireInstanceAdmin(request);
      const parsedFormat = auditExportFormatSchema.safeParse(request.query.format ?? 'csv');
      if (!parsedFormat.success) fail(400, 'Export format must be csv or json.');
      const filters = parseFilters(
        { ...request.query, limit: String(MAX_EXPORT_ROWS), offset: '0' },
        INSTANCE_AUDIT_ACTIONS,
        { maxLimit: MAX_EXPORT_ROWS, defaultLimit: MAX_EXPORT_ROWS },
      );
      const { events } = await fetchEvents(null, filters);
      return sendExport(request, reply, 'instance', parsedFormat.data, events);
    },
  );
};
