import { z } from 'zod';
import type { ConfidenceVotePreview, ConfidenceVoteSummaryData } from './confidence-votes.ts';
import type { TrackerProvider } from './index.ts';

// ── Sprint capacity planning ────────────────────────────────────────────────

/** How many closed sprints or cycles velocity is averaged over. */
export const VELOCITY_SPRINTS = 3;

/** The longest stretch of dates a plan can cover. Sprints are a few weeks; this only stops typing mistakes. */
export const MAX_CAPACITY_DAYS = 366;

/** A date written as 2025-11-21. */
export const isoDateSchema = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, date] = value.split('-').map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, date));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === date;
}, 'Enter a date such as 2025-11-21.');

const dayNumber = (date: string) => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
};

/** The date, written as 2025-11-21, of this moment in UTC. */
export const isoDateOf = (moment: Date) => moment.toISOString().slice(0, 10);

/** How many days there are from `start` to `end`, counting both. Zero if the end is before the start. */
export const daysBetween = (start: string, end: string) => Math.max(0, dayNumber(end) - dayNumber(start) + 1);

/** How many working days (Monday to Friday) there are from `start` to `end`, counting both. */
export function workingDaysBetween(start: string, end: string) {
  let count = 0;
  for (let day = dayNumber(start); day <= dayNumber(end); day++) {
    // 1 January 1970 was a Thursday, so day 0 is a Thursday.
    const weekday = (day + 4) % 7;
    if (weekday !== 0 && weekday !== 6) count++;
  }
  return count;
}

/** A number written for people: up to one decimal place, and none if it is whole. */
export const formatNumber = (value: number) => String(Math.round(value * 10) / 10);

const points = (value: number) => `${formatNumber(value)} ${value === 1 ? 'point' : 'points'}`;

/** The average of the velocities that are known, to one decimal place, or null if none are. */
export function averageVelocity(values: (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) return null;
  return Math.round((known.reduce((sum, value) => sum + value, 0) / known.length) * 10) / 10;
}

export type CapacityInput = {
  /** Monday to Friday days in the sprint. */
  workingDays: number;
  /** Each person in the team, with the days they are away and how much of their time is on this team. */
  people: { daysAway: number; percent: number }[];
  /** Points the team gets done in a sprint, or null while it is not known. */
  velocity: number | null;
};

export type CapacityResult = {
  /** Everyone working every working day: people × working days. */
  fullDays: number;
  /** What is left after days away and part-time work. */
  availableDays: number;
  /** availableDays ÷ fullDays, as a percentage, or null when there are no person-days at all. */
  percent: number | null;
  velocity: number | null;
  /** Velocity scaled by the available share, to one decimal place. Null when it cannot be worked out. */
  points: number | null;
  /** The working, in plain words. */
  explanation: string;
};

/**
 * What a team can take on in a sprint: its velocity, scaled by the share of
 * person-days that are available. A person counts for every working day, less
 * the days they are away, at the percentage of their time that is on this team.
 */
export function calculateCapacity({ workingDays, people, velocity }: CapacityInput): CapacityResult {
  const fullDays = people.length * workingDays;
  const availableDays = people.reduce(
    (sum, person) => sum + Math.max(0, workingDays - person.daysAway) * (person.percent / 100),
    0,
  );
  const empty = (explanation: string): CapacityResult => ({
    fullDays,
    availableDays,
    percent: null,
    velocity,
    points: null,
    explanation,
  });
  if (people.length === 0) return empty('Nobody is in this team yet, so there are no person-days to plan with.');
  if (workingDays === 0) return empty('There are no working days between these dates.');

  const share = availableDays / fullDays;
  const percent = Math.round(share * 1000) / 10;
  const available = `${formatNumber(availableDays)} of ${formatNumber(fullDays)} person-days available`;
  if (velocity === null) {
    return {
      fullDays,
      availableDays,
      percent,
      velocity,
      points: null,
      explanation: `${available} (${formatNumber(percent)}%). Add a velocity to see what that comes to in points.`,
    };
  }
  const capacity = Math.round(velocity * share * 10) / 10;
  return {
    fullDays,
    availableDays,
    percent,
    velocity,
    points: capacity,
    explanation: `${available} → ${formatNumber(percent)}% of ${points(velocity)} = ${points(capacity)}`,
  };
}

export type SprintFit = {
  /** `over` and `room` say by how much; `full` is exactly at capacity; `unknown` has no capacity to compare with. */
  state: 'over' | 'room' | 'full' | 'unknown';
  /** How far over, or how much room, in points. */
  difference: number;
  explanation: string;
};

/** How the points already in the sprint compare with what the team can take on. */
export function sprintFit(capacity: number | null, inSprint: number): SprintFit {
  if (capacity === null) {
    return { state: 'unknown', difference: 0, explanation: `${points(inSprint)} in the sprint.` };
  }
  const difference = Math.round((capacity - inSprint) * 10) / 10;
  if (difference < 0) {
    return {
      state: 'over',
      difference: -difference,
      explanation: `Over by ${points(-difference)}: ${formatNumber(inSprint)} in the sprint against a capacity of ${formatNumber(capacity)}.`,
    };
  }
  if (difference === 0) {
    return {
      state: 'full',
      difference: 0,
      explanation: `The sprint is full: ${points(inSprint)} against a capacity of ${formatNumber(capacity)}.`,
    };
  }
  return {
    state: 'room',
    difference,
    explanation: `Room for ${points(difference)}: ${formatNumber(inSprint)} in the sprint against a capacity of ${formatNumber(capacity)}.`,
  };
}

// ── What the page and the server pass to each other ─────────────────────────

/** A sprint (Jira) or cycle (Linear), as the tracker lists it. */
export type TrackerSprint = {
  id: string;
  name: string;
  state: 'future' | 'active' | 'closed';
  /** Dates as 2025-11-21; null while the tracker has none (a Jira sprint not yet scheduled). */
  startDate: string | null;
  endDate: string | null;
};

/** A Jira board of a project. */
export type TrackerBoard = { id: string; name: string };

/**
 * What a team's tracker offers to choose from. Jira needs a scrum board
 * first: with several, someone chooses; with only a kanban board there are no
 * sprints, and `message` says so.
 */
export type SprintListing =
  | { kind: 'sprints'; provider: TrackerProvider; boardId: string | null; sprints: TrackerSprint[] }
  | { kind: 'choose-board'; provider: TrackerProvider; boards: TrackerBoard[] }
  | { kind: 'none'; provider: TrackerProvider; message: string };

/** The points in a sprint, from the tracker. */
export type SprintPoints = {
  points: number;
  issues: number;
  /** Issues with no estimate, which count for nothing. */
  unestimated: number;
};

/** The points completed in one closed sprint, from the tracker. */
export type ClosedSprint = { id: string; name: string; points: number };

/** Where a plan's sprint comes from. */
export const sprintChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dates'), startDate: isoDateSchema, endDate: isoDateSchema }),
  z.object({
    kind: z.literal('tracker'),
    provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']),
    sprintId: z.string().trim().min(1).max(100),
    boardId: z.string().trim().min(1).max(100).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    startDate: isoDateSchema.nullable(),
    endDate: isoDateSchema.nullable(),
  }),
]);
export type SprintChoice = z.infer<typeof sprintChoiceSchema>;

/** Opens (or starts) the plan of a team, or of the whole organisation (`teamId` null), for a sprint. */
export const openCapacitySchema = z.object({
  teamId: z.uuid().nullable(),
  sprint: sprintChoiceSchema,
});

/** The most days away anyone can be given for one plan. */
export const MAX_DAYS_AWAY = MAX_CAPACITY_DAYS;

/** One person's row: days away in half days, and the part of their time that is on this team. */
export const availabilitySchema = z.object({
  daysAway: z
    .number()
    .min(0)
    .max(MAX_DAYS_AWAY)
    .refine((value) => Number.isInteger(value * 2), 'Days away go in half days.'),
  percent: z.number().int().min(0).max(100),
});

const velocityNumber = z.number().min(0).max(100_000).nullable();

/** What a plan keeps besides availability: its dates (for a sprint without any), and typed-in velocities. */
export const capacitySettingsSchema = z.object({
  startDate: isoDateSchema.nullable(),
  endDate: isoDateSchema.nullable(),
  /** One for each closed sprint the tracker lists, most recent first; null where the tracker's own is used. */
  velocityOverrides: z.array(velocityNumber).max(VELOCITY_SPRINTS),
  /** For a team that has no tracker, or a tracker with no closed sprints yet. */
  manualVelocity: velocityNumber,
});
export type CapacitySettings = z.infer<typeof capacitySettingsSchema>;

/** Adds stories of a planning session, by their ids, to the plan's sprint. */
export const addCapacityStoriesSchema = z.object({
  sessionId: z.uuid(),
  storyIds: z.array(z.uuid()).min(1).max(50),
});

/** A person's row, as the page shows it. */
export type CapacityPerson = {
  userId: string;
  name: string;
  daysAway: number;
  percent: number;
  /** Whether the viewer may change this row. */
  canEdit: boolean;
};

/** A story that was added to the sprint from a planning session. */
export type CapacityAddedStory = {
  key: string | null;
  title: string;
  estimate: string | null;
  addedAt: string;
};

/** A saved plan: everything about it that is not read from the tracker. */
export type CapacityState = {
  id: string;
  teamId: string | null;
  /** The team's name, or null for the whole organisation. */
  teamName: string | null;
  kind: 'dates' | 'tracker';
  provider: TrackerProvider | null;
  sprintId: string | null;
  boardId: string | null;
  name: string;
  startDate: string | null;
  endDate: string | null;
  /** Monday to Friday days between the dates, or null while there are no dates. */
  workingDays: number | null;
  people: CapacityPerson[];
  velocityOverrides: (number | null)[];
  manualVelocity: number | null;
  /** Whether the viewer may change the dates and velocities, and (with write access) add stories. */
  canEditSettings: boolean;
  /** Whether the viewer may add stories to the sprint, and the connection has write access. */
  canAddStories: boolean;
  added: CapacityAddedStory[];
  /** Sprint confidence vote (Fist of Five) attached to this capacity plan, if started. */
  confidenceVote: ConfidenceVotePreview | null;
};

/** Summary returned by GET /api/capacity/plans/:id/summary. */
export type CapacitySummary = {
  id: string;
  name: string;
  teamName: string | null;
  startDate: string | null;
  endDate: string | null;
  workingDays: number | null;
  availableDays: number | null;
  fullDays: number | null;
  percent: number | null;
  velocity: number | null;
  capacityPoints: number | null;
  added: CapacityAddedStory[];
  confidenceVote: ConfidenceVoteSummaryData | null;
  text: string;
  markdown: string;
};

/** What is read from the tracker for a plan's sprint: its velocity and what is already in it. */
export type CapacityTrackerData = {
  /** The last closed sprints, most recent first. Empty if the plan has no tracker. */
  closed: ClosedSprint[];
  inSprint: SprintPoints | null;
};

/** A planning session that stories can be added from. */
export type CapacitySession = { id: string; name: string; createdAt: string };

/** A story of a planning session, with its agreed estimate and its issue in the tracker. */
export type CapacitySessionStory = {
  id: string;
  title: string;
  estimate: string;
  key: string;
  /** Whether it is already in this plan's sprint. */
  added: boolean;
};

/** What adding stories did: the ones put in the sprint, and the ones that already were. */
export type CapacityAddResult = { added: string[]; already: string[] };
