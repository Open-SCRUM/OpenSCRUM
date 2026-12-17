import { z } from 'zod';

// ── Audit log ───────────────────────────────────────────────────────────────

/** Security and administrative actions recorded within an organisation. */
export const ORG_AUDIT_ACTIONS = [
  'member.invited',
  'member.invitation_cancelled',
  'member.removed',
  'member.role_changed',
  'ownership.transferred',
  'team.created',
  'team.deleted',
  'tracker.connected',
  'tracker.disconnected',
  'webhook.added',
  'webhook.removed',
  'chat_channel.added',
  'chat_channel.removed',
  'api_token.created',
  'api_token.revoked',
  'retention.updated',
  'meeting.deleted',
  'organisation.quotas_updated',
] as const;
export type OrgAuditAction = (typeof ORG_AUDIT_ACTIONS)[number];

/** Administrative actions recorded at the instance level (operator dashboard). */
export const INSTANCE_AUDIT_ACTIONS = [
  'instance.settings_updated',
  'instance.password_reset_link_created',
  'instance.webhook_added',
  'instance.webhook_removed',
] as const;
export type InstanceAuditAction = (typeof INSTANCE_AUDIT_ACTIONS)[number];

/** Every audit action recorded by OpenSCRUM. */
export const AUDIT_ACTIONS = [...ORG_AUDIT_ACTIONS, ...INSTANCE_AUDIT_ACTIONS] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** The kind of object an audit event acted on. */
export const AUDIT_TARGET_TYPES = [
  'invitation',
  'member',
  'team',
  'tracker',
  'webhook',
  'chat_channel',
  'api_token',
  'retention_settings',
  'meeting',
  'instance_settings',
  'user',
  'organisation_quotas',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/** The kinds of meeting whose deletion is recorded in the audit log. */
export const AUDIT_MEETING_KINDS = [
  'planning',
  'refinement',
  'retrospective',
  'health-check',
  'standup',
  'sprint-review',
  'confidence-vote',
] as const;
export type AuditMeetingKind = (typeof AUDIT_MEETING_KINDS)[number];

/** Export formats offered for the audit log. */
export const AUDIT_EXPORT_FORMATS = ['csv', 'json'] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

export const auditActionSchema = z.enum(AUDIT_ACTIONS);
export const orgAuditActionSchema = z.enum(ORG_AUDIT_ACTIONS);
export const instanceAuditActionSchema = z.enum(INSTANCE_AUDIT_ACTIONS);
export const auditExportFormatSchema = z.enum(AUDIT_EXPORT_FORMATS);

/** Shortest retention window allowed for audit logs when pruning is enabled. */
export const MIN_AUDIT_RETENTION_DAYS = 7;
/** Longest retention window allowed for audit logs when pruning is enabled. */
export const MAX_AUDIT_RETENTION_DAYS = 3650;

/** An actor option offered in the audit log filter dropdown. */
export type AuditActor = {
  id: string;
  label: string;
};

/** One immutable audit log entry returned by the API. */
export type AuditEventView = {
  id: string;
  /** The organisation the event belongs to, or null for instance-level events. */
  organizationId: string | null;
  /** The actor's user ID, or null if the actor's account was later deleted or the action was system-initiated. */
  actorUserId: string | null;
  /** Snapshot of the actor's display name / email at event time. */
  actorLabel: string | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string | null;
  /** Sanitised event details. Never includes secrets, tokens, passwords, individual votes, or retro card authors. */
  metadata: Record<string, unknown>;
  createdAt: string;
};

/** One page of audit log entries plus the filterable actors in scope. */
export type AuditLogPage = {
  events: AuditEventView[];
  total: number;
  limit: number;
  offset: number;
  actors: AuditActor[];
};
