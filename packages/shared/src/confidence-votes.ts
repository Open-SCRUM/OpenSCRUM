import { z } from 'zod';
import { isoDateSchema } from './capacity.ts';
import type { ActionItem, ActionItemStatus, ActionOwner } from './index.ts';
import type { RetroSendTarget } from './retrospectives.ts';

// ── Sprint confidence vote (Fist of Five) ───────────────────────────────────

/** The 1–5 Fist of Five confidence scale. */
export const CONFIDENCE_VALUES = [1, 2, 3, 4, 5] as const;
export type ConfidenceValue = (typeof CONFIDENCE_VALUES)[number];

/** Votes at or below this value are highlighted as concerns to discuss. */
export const CONFIDENCE_CONCERN_THRESHOLD = 2;

/** Whether a revealed confidence vote signals a concern that should be discussed. */
export const isConfidenceConcern = (value: number) => value <= CONFIDENCE_CONCERN_THRESHOLD;

/** Where a confidence vote lives: at the end of planning, a capacity plan, or standalone. */
export const CONFIDENCE_VOTE_CONTEXTS = ['planning', 'capacity', 'standalone'] as const;
export type ConfidenceVoteContext = (typeof CONFIDENCE_VOTE_CONTEXTS)[number];

/** Aggregate statistics of a revealed confidence vote round. */
export type ConfidenceVoteStats = {
  /** Number of votes cast in this round. */
  count: number;
  /** Mean confidence score rounded to 1 decimal place, or null if nobody voted. */
  average: number | null;
  /** Lowest vote cast, or null if nobody voted. */
  lowest: ConfidenceValue | null;
  /** Highest vote cast, or null if nobody voted. */
  highest: ConfidenceValue | null;
  /** Count of votes for each score 1 through 5. */
  spread: Record<ConfidenceValue, number>;
  /** Number of low-confidence votes (1 or 2). */
  concernCount: number;
};

/** Computes spread, average, range, and concern count for a revealed set of 1–5 votes. */
export function summarizeConfidenceVotes(values: readonly number[]): ConfidenceVoteStats {
  const spread: Record<ConfidenceValue, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let sum = 0;
  let count = 0;
  let lowest: ConfidenceValue | null = null;
  let highest: ConfidenceValue | null = null;
  let concernCount = 0;

  for (const raw of values) {
    if (raw < 1 || raw > 5 || !Number.isInteger(raw)) continue;
    const value = raw as ConfidenceValue;
    spread[value] += 1;
    sum += value;
    count += 1;
    if (lowest === null || value < lowest) lowest = value;
    if (highest === null || value > highest) highest = value;
    if (isConfidenceConcern(value)) concernCount += 1;
  }

  return {
    count,
    average: count === 0 ? null : Math.round((sum / count) * 10) / 10,
    lowest,
    highest,
    spread,
    concernCount,
  };
}

// ── Schemas ─────────────────────────────────────────────────────────────────

export const createConfidenceVoteSchema = z.object({
  name: z.string().trim().min(1).max(100),
  prompt: z.string().trim().max(300).optional(),
  teamId: z.uuid().nullable().optional(),
  sprintId: z.uuid().nullable().optional(),
  facilitated: z.boolean().optional(),
});

export const startContextConfidenceVoteSchema = z.object({
  prompt: z.string().trim().max(300).optional(),
});

export const confidenceVotePromptSchema = z.object({
  prompt: z.string().trim().max(300),
});

export const confidenceBallotSchema = z.object({
  value: z.number().int().min(1).max(5),
});

export const addConfidenceRiskSchema = z.object({
  text: z.string().trim().min(1).max(500),
});

export const promoteConfidenceRiskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  ownerId: z.uuid().nullable().optional(),
  dueOn: isoDateSchema.nullable().optional(),
});

export const addConfidenceActionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  ownerId: z.uuid().nullable().optional(),
  dueOn: isoDateSchema.nullable().optional(),
});

// ── State & Summary Types ───────────────────────────────────────────────────

/**
 * One person's confidence vote in the current round.
 * Until the round is revealed, `value` is null for everyone except the viewer.
 */
export type ConfidenceVoteBallot = {
  userId: string;
  name: string;
  guest: boolean;
  value: ConfidenceValue | null;
};

/** A brief risk note captured during a confidence vote. */
export type ConfidenceVoteRisk = {
  id: string;
  text: string;
  authorName: string;
  authorIsGuest: boolean;
  /** Whether the current viewer may delete this risk note. */
  canDelete: boolean;
  /** The team action item id if this risk has been promoted; null otherwise. */
  actionId: string | null;
  createdAt: string;
};

/** Lightweight preview embedded on a planning session or capacity plan. */
export type ConfidenceVotePreview = {
  id: string;
  round: number;
  revealed: boolean;
  voteCount: number;
  /** Null until revealed so secret votes are never leaked. */
  average: number | null;
  /** Always 0 until revealed. */
  concernCount: number;
};

/** Everything a viewer sees of a live confidence vote. */
export type ConfidenceVoteState = {
  id: string;
  name: string;
  /** Custom question, or empty string to display the localized default question. */
  prompt: string;
  context: ConfidenceVoteContext;
  planningSessionId: string | null;
  capacityPlanId: string | null;
  teamId: string | null;
  sprintId: string | null;
  archived: boolean;
  round: number;
  revealed: boolean;
  revealedAt: string | null;
  /** Whether host mode, observers and guest links come from the parent planning session. */
  inheritsHostSettings: boolean;
  facilitated: boolean;
  facilitatorId: string | null;
  facilitatorVotes: boolean;
  canFacilitate: boolean;
  canTakeOver: boolean;
  canDelete: boolean;
  viewerId: string;
  viewerIsGuest: boolean;
  canManageGuests: boolean;
  guestLinksAllowed: boolean;
  guestLink: string | null;
  guestLinkExpiresAt: string | null;
  participants: { userId: string; name: string; guest: boolean }[];
  observers: string[];
  votes: ConfidenceVoteBallot[];
  /** Null while votes are secret; populated once revealed. */
  stats: ConfidenceVoteStats | null;
  risks: ConfidenceVoteRisk[];
  actionItems: ActionItem[];
  actionOwners: ActionOwner[];
  sendTo: RetroSendTarget[];
};

/** A row on the standalone confidence votes list page. */
export type ConfidenceVoteListItem = {
  id: string;
  name: string;
  context: ConfidenceVoteContext;
  planningSessionId: string | null;
  capacityPlanId: string | null;
  teamId: string | null;
  sprintId: string | null;
  round: number;
  revealed: boolean;
  voteCount: number;
  /** Null while unrevealed. */
  average: number | null;
  /** 0 while unrevealed. */
  concernCount: number;
  archivedAt: string | null;
  createdAt: string;
};

/** Confidence vote data embedded in planning, capacity, and standalone summaries. */
export type ConfidenceVoteSummaryData = {
  id: string;
  name: string;
  prompt: string;
  round: number;
  revealed: boolean;
  /** Null while unrevealed. */
  stats: ConfidenceVoteStats | null;
  /** Voters who cast 1 or 2 (concerns); empty while unrevealed. */
  concerns: { name: string; value: ConfidenceValue }[];
  risks: { text: string; authorName: string; promoted: boolean }[];
  actions: { title: string; owner: string | null; status: ActionItemStatus }[];
};

/** Standalone confidence vote summary returned by GET /api/confidence-votes/:id/summary. */
export type ConfidenceVoteSummary = ConfidenceVoteSummaryData & {
  text: string;
  markdown: string;
};
