import { z } from 'zod';
import type { HealthCheckAsyncState } from './index.ts';

// ── Team health checks ──────────────────────────────────────────────────────

/** How the team feels about an area: going well, so-so, or a problem. */
export const HEALTH_RATINGS = ['green', 'amber', 'red'] as const;
export type HealthRating = (typeof HEALTH_RATINGS)[number];

export const healthRatingNames: Record<HealthRating, string> = {
  green: 'Green',
  amber: 'Amber',
  red: 'Red',
};

/** Which way a person feels an area is heading. */
export const HEALTH_TRENDS = ['better', 'same', 'worse'] as const;
export type HealthTrend = (typeof HEALTH_TRENDS)[number];

export const healthTrendNames: Record<HealthTrend, string> = {
  better: 'Getting better',
  same: 'The same',
  worse: 'Getting worse',
};

/** The steps of a health check: choose the areas, vote in secret, then discuss the result. */
export const HEALTH_CHECK_PHASES = ['setup', 'voting', 'discuss'] as const;
export type HealthCheckPhase = (typeof HEALTH_CHECK_PHASES)[number];

/** The most areas a health check can have, and the longest an area's name and descriptions can be. */
export const MAX_HEALTH_AREAS = 20;
export const MAX_HEALTH_AREA_NAME_LENGTH = 60;
export const MAX_HEALTH_AREA_TEXT_LENGTH = 200;
export const MAX_HEALTH_NOTES_LENGTH = 20_000;

export type HealthAreaDefinition = { name: string; green: string; red: string };

/**
 * The areas a health check starts with: the eleven of the Squad Health Check
 * model, each with a line on what green and what red look like.
 */
export const DEFAULT_HEALTH_AREAS: readonly HealthAreaDefinition[] = [
  {
    name: 'Delivering value',
    green: 'We deliver great stuff. We are proud of it and our stakeholders are happy.',
    red: 'We deliver poor stuff. We are embarrassed by it and our stakeholders are unhappy.',
  },
  {
    name: 'Easy to release',
    green: 'Releasing is simple, safe and painless, and mostly automatic.',
    red: 'Releasing is risky and painful, with lots of manual work, and takes a long time.',
  },
  {
    name: 'Fun',
    green: 'We enjoy going to work and have fun working together.',
    red: 'Work is boring and nobody looks forward to it.',
  },
  {
    name: 'Health of codebase',
    green: 'We are proud of our code. It is clean, easy to read and well tested.',
    red: 'Our code is a mess. It is hard to change and technical debt is slowing us down.',
  },
  {
    name: 'Learning',
    green: 'We are learning interesting things all the time.',
    red: 'We never have the time or the chance to learn anything new.',
  },
  {
    name: 'Mission',
    green: 'We know exactly why we are here, and we are excited about it.',
    red: 'We have no idea why we are here, or what our work is for.',
  },
  {
    name: 'Pawns or players',
    green: 'We are in control of our own destiny. We decide what to build and how.',
    red: 'We are just pawns, with no say in what we build or how we build it.',
  },
  {
    name: 'Speed',
    green: 'We get things done quickly, with no waiting or delays.',
    red: 'Nothing ever seems to get done. We keep getting stuck or interrupted.',
  },
  {
    name: 'Suitable process',
    green: 'Our way of working fits us perfectly.',
    red: 'Our way of working gets in the way.',
  },
  {
    name: 'Support',
    green: 'We always get great help and support when we ask for it.',
    red: 'We keep getting stuck because we cannot get the help and support we ask for.',
  },
  {
    name: 'Teamwork',
    green: 'We are a great team with awesome collaboration.',
    red: 'We are a bunch of individuals who neither know nor care what the others are doing.',
  },
];

export const createHealthCheckSchema = z.object({
  name: z.string().trim().min(1).max(100),
  /** Whether only members of its team (and invited guests) can see and join it. */
  isPrivate: z.boolean().optional(),
});

export const healthAreaSchema = z.object({
  name: z.string().trim().min(1).max(MAX_HEALTH_AREA_NAME_LENGTH),
  green: z.string().trim().max(MAX_HEALTH_AREA_TEXT_LENGTH).default(''),
  red: z.string().trim().max(MAX_HEALTH_AREA_TEXT_LENGTH).default(''),
});

/** One person's vote on one area. Voting again replaces it; no trend clears the trend. */
export const healthVoteSchema = z.object({
  areaId: z.uuid(),
  rating: z.enum(HEALTH_RATINGS),
  trend: z.enum(HEALTH_TRENDS).nullish(),
});

export const selectHealthAreaSchema = z.object({ areaId: z.uuid() });
export const healthNotesSchema = z.object({
  notes: z.string().trim().max(MAX_HEALTH_NOTES_LENGTH),
});
export const addHealthActionSchema = z.object({
  title: z.string().trim().min(1).max(300),
  ownerId: z.uuid().nullish(),
});
export const healthActionOwnerSchema = z.object({ ownerId: z.uuid().nullable() });
export const healthActionDoneSchema = z.object({ done: z.boolean() });

export type HealthCheckSummary = {
  id: string;
  name: string;
  createdAt: string;
  /** When the health check was archived; null while it is in use. */
  archivedAt: string | null;
  /** Whether only members of its team (and invited guests) can see and join it. */
  isPrivate: boolean;
  /** For a health check started as async: when voting ends, and when it was revealed. Both null for a live one. */
  asyncEndsAt: string | null;
  asyncRevealedAt: string | null;
};

/** How many people chose each rating (or each trend) on one area. Never who. */
export type RatingCounts = Record<HealthRating, number>;
export type TrendCounts = Record<HealthTrend, number>;

/** What the team said about one area, once the votes are revealed. */
export type HealthAreaResult = {
  ratings: RatingCounts;
  trends: TrendCounts;
  /** How many people voted on the area. */
  votes: number;
};

/** The colour that best stands for an area's votes: the average, rounded to a colour. */
export function healthVerdict(ratings: RatingCounts): HealthRating | null {
  const votes = ratings.green + ratings.amber + ratings.red;
  if (votes === 0) return null;
  const average = (ratings.amber + 2 * ratings.red) / votes;
  return average < 2 / 3 ? 'green' : average < 4 / 3 ? 'amber' : 'red';
}

/** How far apart the votes are: the variance of green = 0, amber = 1, red = 2. */
export function healthDisagreement(ratings: RatingCounts) {
  const votes = ratings.green + ratings.amber + ratings.red;
  if (votes === 0) return 0;
  const mean = (ratings.amber + 2 * ratings.red) / votes;
  return (
    (ratings.green * mean ** 2 + ratings.amber * (1 - mean) ** 2 + ratings.red * (2 - mean) ** 2) /
    votes
  );
}

/** The trend most people chose, or null if nobody chose one or there is a tie. */
export function healthTrendVerdict(trends: TrendCounts): HealthTrend | null {
  const most = Math.max(trends.better, trends.same, trends.worse);
  if (most === 0) return null;
  const leaders = HEALTH_TRENDS.filter((trend) => trends[trend] === most);
  return leaders.length === 1 ? leaders[0]! : null;
}

/**
 * Puts the areas that most need discussing first: the most red votes, then the
 * widest disagreement, then the order they were listed in. Returns a new list.
 */
export function orderHealthAreas<Area extends { result: HealthAreaResult | null }>(
  areas: readonly Area[],
): Area[] {
  return areas
    .map((area, index) => ({ area, index }))
    .sort(
      (a, b) =>
        (b.area.result?.ratings.red ?? 0) - (a.area.result?.ratings.red ?? 0) ||
        healthDisagreement(b.area.result?.ratings ?? { green: 0, amber: 0, red: 0 }) -
          healthDisagreement(a.area.result?.ratings ?? { green: 0, amber: 0, red: 0 }) ||
        a.index - b.index,
    )
    .map(({ area }) => area);
}

/** An area's result as one line: "2 green, 1 amber, 3 red". */
export const healthResultLine = (result: HealthAreaResult) =>
  HEALTH_RATINGS.map((rating) => `${result.ratings[rating]} ${rating}`).join(', ');

export type HealthAreaState = {
  id: string;
  name: string;
  /** What green looks like for this area. */
  green: string;
  /** What red looks like for this area. */
  red: string;
  /** The viewer's own vote; null if they have not voted on it. */
  myRating: HealthRating | null;
  myTrend: HealthTrend | null;
  /** The votes added up. Null until they are revealed: the server sends nothing earlier. */
  result: HealthAreaResult | null;
  /** The same area in the team's previous health check; null if there was none or it lacked the area. */
  previous: HealthAreaResult | null;
  notes: string;
};

export type HealthActionState = {
  id: string;
  areaId: string | null;
  title: string;
  /** Who owns it; "Former member" for someone who has since deleted their account. */
  owner: { userId: string | null; name: string } | null;
  done: boolean;
};

/** Everything one person sees in a health check. No one's votes but their own are in it. */
export type HealthCheckState = {
  id: string;
  name: string;
  /** The team it belongs to; null for the whole organisation. */
  teamId: string | null;
  archived: boolean;
  /** Whether the viewer started it, or is an owner or admin. */
  canDelete: boolean;
  facilitated: boolean;
  facilitatorId: string | null;
  /** Whether the viewer may reveal the votes and choose the area being discussed. */
  canFacilitate: boolean;
  canTakeOver: boolean;
  /** Whether the viewer may choose the areas and start voting: whoever started it, the facilitator, an owner or an admin. */
  canSetUp: boolean;
  participants: { userId: string; name: string }[];
  phase: HealthCheckPhase;
  /** How many people have voted on something so far. Not who. */
  voters: number;
  /** In the order they were listed; once revealed, the ones that most need discussing come first. */
  areas: HealthAreaState[];
  /** The team's previous revealed health check, which `previous` on each area comes from. */
  previousCheck: { id: string; name: string; createdAt: string } | null;
  currentAreaId: string | null;
  actions: HealthActionState[];
  /** The recurring series this health check belongs to or was scheduled from; null for a guest. */
  seriesId: string | null;
  /** Whether only members of its team (and invited guests) can see and join it. */
  isPrivate: boolean;
  /** Whether the viewer may turn team-only privacy on or off. */
  canChangePrivacy: boolean;
  /** Set for a health check that was started as async; null for a live one. */
  async: HealthCheckAsyncState | null;
};

/** How one area went in each of a team's past health checks, oldest first. */
export type HealthHistory = {
  checks: { id: string; name: string; createdAt: string }[];
  areas: { name: string; results: (HealthAreaResult | null)[] }[];
};

/** A sentence for each area that says what the history grid shows in colour. */
export function healthHistoryText(history: HealthHistory) {
  return history.areas.map((area) => {
    const steps = history.checks.flatMap((check, index) => {
      const result = area.results[index];
      const verdict = result ? healthVerdict(result.ratings) : null;
      return verdict ? [healthRatingNames[verdict]] : [];
    });
    return `${area.name}: ${steps.length === 0 ? 'no votes' : steps.join(', then ')}.`;
  });
}
