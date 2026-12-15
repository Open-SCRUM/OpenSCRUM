import type { HealthHistory, HealthRating } from './health-checks.ts';
import { healthVerdict } from './health-checks.ts';
import type { ActionItemKind } from './index.ts';
import type { SprintGoalOutcome } from './sprint-reviews.ts';

// ── Privacy-preserving team insights (OPE-113) ──────────────────────────────
//
// Strictly team-level (or organisation-wide) aggregate signals over time.
// Never carries user IDs, voter names, individual votes, per-person metrics,
// or retrospective card authorship.

/** Selectable lookback windows in days. */
export const INSIGHTS_WINDOWS = [30, 90, 180] as const;
export type InsightsWindowDays = (typeof INSIGHTS_WINDOWS)[number];
export const DEFAULT_INSIGHTS_WINDOW: InsightsWindowDays = 90;

/** Parses a `?window=` query value into a valid window in days, or null if invalid. */
export function parseInsightsWindow(raw: string | undefined): InsightsWindowDays | null {
  if (raw === undefined || raw === '') return DEFAULT_INSIGHTS_WINDOW;
  const parsed = Number(raw);
  return (INSIGHTS_WINDOWS as readonly number[]).includes(parsed)
    ? (parsed as InsightsWindowDays)
    : null;
}

/** Rounds a finite number to one decimal place. */
export const roundOneDecimal = (value: number): number => Math.round(value * 10) / 10;

/** Computes the median of a list of numbers, rounded to 1 decimal place, or null if empty. */
export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const median =
    sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return roundOneDecimal(median);
}

/** Computes the arithmetic mean of a list of numbers, rounded to 1 decimal place, or null if empty. */
export function averageOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return roundOneDecimal(total / values.length);
}

/** Returns the UTC Monday date (`YYYY-MM-DD`) for the ISO week containing `date`. */
export function utcWeekStart(date: Date): string {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  utc.setUTCDate(utc.getUTCDate() + diffToMonday);
  return utc.toISOString().slice(0, 10);
}

/**
 * Generates every UTC Monday (`YYYY-MM-DD`) from the week containing `since`
 * through the week containing `until`, oldest first.
 */
export function weeklyBucketsForWindow(since: Date, until: Date): string[] {
  const startIso = utcWeekStart(since);
  const endIso = utcWeekStart(until);
  const cursor = new Date(`${startIso}T00:00:00.000Z`);
  const endTime = Date.parse(`${endIso}T00:00:00.000Z`);
  const weeks: string[] = [];
  while (cursor.getTime() <= endTime) {
    weeks.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return weeks;
}

/**
 * Whether a revealed planning story with at least two votes was agreed
 * unanimously on its very first reveal (no re-votes, everyone chose the same
 * card from the session's deck). `?` and break cards never count as agreement.
 */
export function isFirstRevealAgreement(
  votes: readonly string[],
  cards: readonly string[],
  revotes: number,
): boolean {
  if (revotes > 0 || votes.length < 2) return false;
  const first = votes[0];
  return first !== undefined && cards.includes(first) && votes.every((vote) => vote === first);
}

/** One weekly bucket of estimation alignment. */
export type EstimationWeeklyBucket = {
  /** UTC Monday date (`YYYY-MM-DD`). */
  weekStart: string;
  /** Revealed stories with at least 2 votes in this week. */
  stories: number;
  /** Stories agreed unanimously on the first reveal. */
  agreedFirstReveal: number;
  /** Stories with split votes or at least one re-vote. */
  split: number;
};

/** Estimation disagreement statistics for one story label or issue type. */
export type EstimationDisagreementItem = {
  /** Decrypted label or issue type name. */
  name: string;
  /** Total revealed stories (>= 2 votes) with this label/type. */
  stories: number;
  /** Stories agreed on first reveal. */
  agreedFirstReveal: number;
  /** Stories with split votes or re-votes. */
  split: number;
  /** Percentage of stories with disagreement (0–100, 1 decimal). */
  splitRate: number;
  /** Mean number of re-votes per story (1 decimal). */
  avgRevotes: number;
};

/** Team-level estimation alignment insights across planning poker sessions. */
export type EstimationAlignmentInsights = {
  /** Revealed stories with at least 2 votes in the selected window. */
  storiesCount: number;
  /** Stories agreed unanimously on the first reveal. */
  agreedFirstRevealCount: number;
  /** Stories with split votes or at least one re-vote. */
  splitCount: number;
  /** Share of stories agreed on first reveal (0–100, 1 decimal), or null when no stories. */
  firstRevealAgreementRate: number | null;
  /** Stories that needed at least one re-vote. */
  revotedCount: number;
  /** Weekly buckets, oldest first. */
  weekly: EstimationWeeklyBucket[];
  /** Labels ranked by highest estimation disagreement. */
  disagreementByLabel: EstimationDisagreementItem[];
  /** Story/issue types ranked by highest estimation disagreement. */
  disagreementByType: EstimationDisagreementItem[];
};

/** One weekly bucket of action-item follow-through. */
export type ActionItemsWeeklyBucket = {
  /** UTC Monday date (`YYYY-MM-DD`). */
  weekStart: string;
  opened: number;
  completed: number;
  dropped: number;
};

/** Window totals for one ceremony kind. */
export type ActionItemsBySource = {
  source: ActionItemKind;
  opened: number;
  completed: number;
  dropped: number;
};

/** Team-level action-item follow-through across visible ceremonies. */
export type ActionItemsInsights = {
  openedCount: number;
  completedCount: number;
  droppedCount: number;
  /** Snapshot of open items for the team right now (regardless of when created). */
  currentlyOpenCount: number;
  /** Completed share of closed items in the window (0–100, 1 decimal), or null if none closed. */
  completionRate: number | null;
  /** Median days from creation to completion for items completed in the window, or null if none. */
  medianDaysToClose: number | null;
  /** Weekly buckets, oldest first. */
  weekly: ActionItemsWeeklyBucket[];
  /** Breakdown by ceremony type. */
  bySource: ActionItemsBySource[];
};

/** One sprint or capacity plan point in the capacity & velocity trend. */
export type CapacityVelocityPoint = {
  /** Sprint or capacity plan name. */
  label: string;
  /** Representative date (`YYYY-MM-DD`) used for chronological ordering. */
  date: string;
  startDate: string | null;
  endDate: string | null;
  /** Sprint hub id if linked, for navigation. */
  sprintId: string | null;
  /** Capacity plan id if linked, for navigation. */
  capacityPlanId: string | null;
  /** Planned capacity in points (velocity scaled by team availability). */
  plannedCapacityPoints: number | null;
  /** Recorded velocity in points (manual velocity or average of closed-sprint overrides). */
  velocityPoints: number | null;
  /** Estimated/committed points from capacity additions or linked planning sessions. */
  estimatedPoints: number | null;
  /** Team availability percentage (0–100, 1 decimal). */
  availablePercent: number | null;
  /** Average revealed Fist of Five score (1–5, 1 decimal), or null when none revealed. */
  confidenceAverage: number | null;
  /** Total revealed confidence ballots aggregated into `confidenceAverage`. */
  confidenceVotesCount: number;
  /** Sprint goal outcome from a linked Sprint review, if recorded. */
  goalOutcome: SprintGoalOutcome | null;
};

/** Team-level capacity, velocity, and revealed confidence trend across sprints. */
export type CapacityVelocityInsights = {
  sprintCount: number;
  averagePlannedCapacity: number | null;
  averageVelocity: number | null;
  averageAvailabilityPercent: number | null;
  /** Average score (1–5) across all revealed confidence votes for the team in the window. */
  averageConfidence: number | null;
  /** Count of revealed confidence votes included in `averageConfidence`. */
  confidenceCheckCount: number;
  /** Sprint/plan entries, oldest first. */
  sprints: CapacityVelocityPoint[];
};

/** Team-level health-check summary embedded alongside other signals. */
export type HealthCheckInsights = {
  checkCount: number;
  /** Count of areas by verdict in the most recent revealed check in the window. */
  latestCounts: Record<HealthRating, number> | null;
  /** Areas whose verdict improved compared to the previous revealed check in the window. */
  improvingAreas: number | null;
  /** Areas whose verdict worsened compared to the previous revealed check in the window. */
  decliningAreas: number | null;
  /** Embedded health-check history (oldest first, up to 12 checks in the window). */
  history: HealthHistory;
};

/** Full response of `GET /api/insights`. Strictly team-level aggregates only. */
export type TeamInsights = {
  teamId: string | null;
  teamName: string | null;
  windowDays: InsightsWindowDays;
  since: string;
  generatedAt: string;
  estimation: EstimationAlignmentInsights;
  actionItems: ActionItemsInsights;
  capacityVelocity: CapacityVelocityInsights;
  healthChecks: HealthCheckInsights;
};

const RATING_SCORE: Record<HealthRating, number> = {
  red: 0,
  amber: 1,
  green: 2,
};

/** Summarizes a `HealthHistory` into latest verdict counts and improving/declining counts. */
export function summarizeHealthHistory(history: HealthHistory): HealthCheckInsights {
  const checkCount = history.checks.length;
  if (checkCount === 0) {
    return {
      checkCount: 0,
      latestCounts: null,
      improvingAreas: null,
      decliningAreas: null,
      history,
    };
  }
  const latestIndex = checkCount - 1;
  const latestCounts: Record<HealthRating, number> = { green: 0, amber: 0, red: 0 };
  for (const area of history.areas) {
    const result = area.results[latestIndex];
    const verdict = result ? healthVerdict(result.ratings) : null;
    if (verdict) latestCounts[verdict] += 1;
  }

  let improvingAreas: number | null = null;
  let decliningAreas: number | null = null;
  if (checkCount >= 2) {
    improvingAreas = 0;
    decliningAreas = 0;
    const prevIndex = checkCount - 2;
    for (const area of history.areas) {
      const latestResult = area.results[latestIndex];
      const prevResult = area.results[prevIndex];
      const latestVerdict = latestResult ? healthVerdict(latestResult.ratings) : null;
      const prevVerdict = prevResult ? healthVerdict(prevResult.ratings) : null;
      if (latestVerdict && prevVerdict) {
        const diff = RATING_SCORE[latestVerdict] - RATING_SCORE[prevVerdict];
        if (diff > 0) improvingAreas += 1;
        else if (diff < 0) decliningAreas += 1;
      }
    }
  }

  return {
    checkCount,
    latestCounts,
    improvingAreas,
    decliningAreas,
    history,
  };
}
