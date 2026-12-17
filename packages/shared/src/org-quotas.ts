import { z } from 'zod';

// ── Per-organisation quotas & optional external plan portal ──────────────────

/** Effective quotas for one organisation. 0 means no limit. */
export type OrganisationQuotaLimits = {
  teams: number;
  members: number;
  meetings: number;
  stories: number;
};

/** Current usage counted against an organisation's quotas. */
export type OrganisationQuotaUsage = {
  teams: number;
  members: number;
  pendingInvitations: number;
  meetings: number;
  stories: number;
};

/** Plan label, usage and limits returned by `GET /api/organisation/quotas`. */
export type OrganisationQuotaView = {
  planLabel: string | null;
  billingStatus: string | null;
  billingSummary: string | null;
  billingPortalAvailable: boolean;
  canManage: boolean;
  usage: OrganisationQuotaUsage;
  limits: OrganisationQuotaLimits;
  overLimit: {
    teams: boolean;
    members: boolean;
    meetings: boolean;
    stories: boolean;
  };
};

/** Payload accepted by `PUT /api/internal/organisations/:id/quotas`. */
export const updateOrganisationQuotasSchema = z.object({
  planLabel: z.string().trim().min(1).max(80).nullable().optional(),
  billingStatus: z.string().trim().min(1).max(40).nullable().optional(),
  billingSummary: z.string().trim().min(1).max(240).nullable().optional(),
  maxTeams: z.number().int().min(0).nullable().optional(),
  maxMembers: z.number().int().min(0).nullable().optional(),
  maxMeetings: z.number().int().min(0).nullable().optional(),
  maxStories: z.number().int().min(0).nullable().optional(),
});
export type UpdateOrganisationQuotas = z.infer<typeof updateOrganisationQuotasSchema>;
