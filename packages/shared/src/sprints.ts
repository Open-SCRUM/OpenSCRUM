import { z } from 'zod';
import type { ActionItemKind, TrackerProvider } from './index.ts';
import type { SprintGoalOutcome } from './sprint-reviews.ts';

/** Lifecycle state of a sprint hub grouping. */
export const SPRINT_STATUSES = ['planned', 'active', 'completed'] as const;
export type SprintStatus = (typeof SPRINT_STATUSES)[number];

/** Every ceremony kind that can be linked to or started from a sprint. */
export const SPRINT_CEREMONY_KINDS = [
  'capacity',
  'planning',
  'refinement',
  'standup',
  'sprint-review',
  'retrospective',
  'health-check',
] as const;
export type SprintCeremonyKind = (typeof SPRINT_CEREMONY_KINDS)[number];

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalIsoDateSchema = isoDateSchema.nullable().optional();

const sprintTrackerInputSchema = z
  .object({
    provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']),
    sprintId: z.string().trim().min(1).max(200),
    boardId: z.string().trim().min(1).max(200).nullable().optional(),
    name: z.string().trim().min(1).max(200),
  })
  .nullable()
  .optional();

export const createSprintSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    goal: z.string().trim().max(2000).optional(),
    status: z.enum(SPRINT_STATUSES).optional(),
    startDate: optionalIsoDateSchema,
    endDate: optionalIsoDateSchema,
    teamId: z.string().uuid().nullable().optional(),
    tracker: sprintTrackerInputSchema,
  })
  .refine(
    (data) => !data.startDate || !data.endDate || data.startDate <= data.endDate,
    { message: 'End date must be on or after the start date.' },
  );

export const updateSprintSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    goal: z.string().trim().max(2000).optional(),
    status: z.enum(SPRINT_STATUSES).optional(),
    startDate: optionalIsoDateSchema,
    endDate: optionalIsoDateSchema,
    teamId: z.string().uuid().nullable().optional(),
    tracker: sprintTrackerInputSchema,
  })
  .refine(
    (data) => !data.startDate || !data.endDate || data.startDate <= data.endDate,
    { message: 'End date must be on or after the start date.' },
  );

export const startSprintCeremonySchema = z.object({
  kind: z.enum(SPRINT_CEREMONY_KINDS),
  name: z.string().trim().min(1).max(200).optional(),
});

export const linkSprintCeremonySchema = z.object({
  kind: z.enum(SPRINT_CEREMONY_KINDS),
  meetingId: z.string().uuid(),
});

/** External tracker sprint / cycle / milestone / iteration reference on a Sprint hub. */
export type SprintTrackerLink = {
  provider: TrackerProvider;
  sprintId: string;
  boardId: string | null;
  name: string;
};

/** One sprint row on the Sprints list page. */
export type SprintSummaryRow = {
  id: string;
  name: string;
  goal: string;
  status: SprintStatus;
  startDate: string | null;
  endDate: string | null;
  teamId: string | null;
  teamName: string | null;
  tracker: SprintTrackerLink | null;
  goalOutcome: SprintGoalOutcome | null;
  ceremoniesCount: number;
  openActionsCount: number;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedCapacity = {
  id: string;
  name: string;
  kind: 'dates' | 'tracker';
  startDate: string | null;
  endDate: string | null;
  workingDays: number | null;
  availablePersonDays: number | null;
  manualVelocity: number | null;
  updatedAt: string;
};

export type SprintLinkedPlanning = {
  id: string;
  name: string;
  storyCount: number;
  estimatedCount: number;
  totalPoints: number | null;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedRefinement = {
  id: string;
  name: string;
  storyCount: number;
  readyCount: number;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedStandup = {
  id: string;
  name: string;
  latestDay: string | null;
  openBlockersCount: number;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedReview = {
  id: string;
  name: string;
  itemCount: number;
  demoedCount: number;
  goalOutcome: SprintGoalOutcome | null;
  goalNotes: string;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedRetrospective = {
  id: string;
  name: string;
  cardCount: number;
  openActionsCount: number;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedHealthCheck = {
  id: string;
  name: string;
  areaCount: number;
  openActionsCount: number;
  archivedAt: string | null;
  createdAt: string;
};

export type SprintLinkedConfidenceVote = {
  id: string;
  name: string;
  round: number;
  revealed: boolean;
  voteCount: number;
  /** Null until revealed. */
  average: number | null;
  /** 0 until revealed. */
  concernCount: number;
  createdAt: string;
};

export type SprintActionItem = {
  id: string;
  kind: ActionItemKind;
  meetingId: string;
  meetingName: string;
  title: string;
  done: boolean;
  dropped: boolean;
  ownerName: string | null;
  dueDate: string | null;
};

export type SprintLinkableMeeting = {
  id: string;
  name: string;
  createdAt: string;
  currentSprintId: string | null;
  currentSprintName: string | null;
};

/** Full Sprint hub view linking all ceremonies and actions for a sprint. */
export type SprintDetail = {
  id: string;
  name: string;
  goal: string;
  status: SprintStatus;
  startDate: string | null;
  endDate: string | null;
  teamId: string | null;
  teamName: string | null;
  tracker: SprintTrackerLink | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  capacityPlans: SprintLinkedCapacity[];
  planningSessions: SprintLinkedPlanning[];
  refinements: SprintLinkedRefinement[];
  standups: SprintLinkedStandup[];
  sprintReviews: SprintLinkedReview[];
  retrospectives: SprintLinkedRetrospective[];
  healthChecks: SprintLinkedHealthCheck[];
  confidenceVotes: SprintLinkedConfidenceVote[];
  actionItems: SprintActionItem[];
};

/** Combined Sprint digest returned by GET /api/sprints/:id/summary. */
export type SprintDigest = {
  id: string;
  name: string;
  text: string;
};
