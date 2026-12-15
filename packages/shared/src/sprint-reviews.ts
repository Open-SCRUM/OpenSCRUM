import { z } from 'zod';
import type { MeetingActionsState, MeetingGuestState, TrackerIssue, TrackerProvider } from './index.ts';

// ── Sprint review meetings ──────────────────────────────────────────────────

/** How the sprint goal ended up at the Sprint review. */
export const SPRINT_GOAL_OUTCOMES = ['met', 'partially-met', 'missed'] as const;
export type SprintGoalOutcome = (typeof SPRINT_GOAL_OUTCOMES)[number];

export const sprintGoalOutcomeNames: Record<SprintGoalOutcome, string> = {
  met: 'Met',
  'partially-met': 'Partially met',
  missed: 'Missed',
};

/** Stakeholder and team reactions per demoed story. */
export const SPRINT_REVIEW_REACTIONS = ['celebrate', 'thumbs-up', 'question', 'concern'] as const;
export type SprintReviewReaction = (typeof SPRINT_REVIEW_REACTIONS)[number];

/** Longest notes for the sprint goal outcome or a demo item's description. */
export const MAX_SPRINT_REVIEW_NOTES_LENGTH = 20_000;
export const MAX_SPRINT_REVIEW_FEEDBACK_LENGTH = 2_000;
export const MAX_SPRINT_REVIEW_GOAL_LENGTH = 500;

/** A tracker issue inside a sprint, with whether it is completed. */
export type SprintIssue = TrackerIssue & {
  status: string | null;
  completed: boolean;
};

/** Links a Sprint review to a sprint, cycle, milestone or iteration in a tracker. */
export const sprintReviewLinkSchema = z.object({
  provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']),
  sprintId: z.string().trim().min(1).max(100),
  boardId: z.string().trim().min(1).max(100).nullable().optional(),
  sprintName: z.string().trim().min(1).max(200),
});
export type SprintReviewLink = z.infer<typeof sprintReviewLinkSchema>;

export const createSprintReviewSchema = z.object({
  name: z.string().trim().min(1).max(100),
  teamId: z.uuid().nullable().optional(),
  sprintGoal: z.string().trim().max(MAX_SPRINT_REVIEW_GOAL_LENGTH).optional(),
  sprint: sprintReviewLinkSchema.nullable().optional(),
});

export const setSprintReviewSprintSchema = z.object({
  sprint: sprintReviewLinkSchema.nullable(),
});

export const addSprintReviewItemSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(MAX_SPRINT_REVIEW_NOTES_LENGTH).optional(),
  presenterId: z.uuid().nullable().optional(),
});

export const importSprintReviewItemsSchema = z.object({
  provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']),
  ids: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
});

export const selectSprintReviewItemSchema = z.object({ itemId: z.uuid() });

export const moveSprintReviewItemSchema = z.union([
  z.object({ direction: z.enum(['up', 'down']) }),
  z.object({ beforeId: z.uuid().nullable() }),
]);

export const sprintReviewPresenterSchema = z.object({ presenterId: z.uuid().nullable() });

export const sprintReviewDemoedSchema = z.object({ demoed: z.boolean() });

export const sprintReviewFeedbackSchema = z.object({
  text: z.string().trim().min(1).max(MAX_SPRINT_REVIEW_FEEDBACK_LENGTH),
});

export const sprintReviewReactionSchema = z.object({
  reaction: z.enum(SPRINT_REVIEW_REACTIONS),
});

export const sprintReviewGoalSchema = z.object({
  sprintGoal: z.string().trim().max(MAX_SPRINT_REVIEW_GOAL_LENGTH).optional(),
  goalOutcome: z.enum(SPRINT_GOAL_OUTCOMES).nullable(),
  goalNotes: z.string().trim().max(MAX_SPRINT_REVIEW_NOTES_LENGTH).optional(),
});

export const promoteFeedbackToActionSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  ownerId: z.uuid().nullable().optional(),
});

export const promoteFeedbackToTrackerSchema = z.object({
  provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']),
  projectId: z.string().trim().min(1).max(200),
  issueTypeId: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

export const addSprintReviewActionSchema = z.object({
  title: z.string().trim().min(1).max(300),
  ownerId: z.uuid().nullable().optional(),
});

export const markSprintReviewActionSchema = z.object({ done: z.boolean() });

export type SprintReviewSummary = {
  id: string;
  name: string;
  teamId: string | null;
  sprintName: string | null;
  goalOutcome: SprintGoalOutcome | null;
  createdAt: string;
  archivedAt: string | null;
};

export type SprintReviewFeedbackItem = {
  id: string;
  itemId: string;
  authorId: string | null;
  authorName: string;
  isGuest: boolean;
  canDelete: boolean;
  text: string;
  actionId: string | null;
  sent: { provider: TrackerProvider; key: string; url: string } | null;
  sendError: string | null;
  createdAt: string;
};

export type SprintReviewReactionCount = {
  reaction: SprintReviewReaction;
  count: number;
  reacted: boolean;
};

export type SprintReviewAgendaItem = {
  id: string;
  position: number;
  title: string;
  description: string | null;
  source: TrackerProvider | null;
  externalKey: string | null;
  externalUrl: string | null;
  issueType: string | null;
  status: string | null;
  labels: string[];
  assignee: string | null;
  presenter: { userId: string; name: string } | null;
  demoed: boolean;
  reactions: SprintReviewReactionCount[];
  feedbackCount: number;
};

export type SprintReviewState = {
  id: string;
  name: string;
  archived: boolean;
  canDelete: boolean;
  facilitated: boolean;
  facilitatorId: string | null;
  canFacilitate: boolean;
  canTakeOver: boolean;
  /** Optional linked sprint, cycle, milestone or iteration in a connected tracker. */
  sprint: {
    provider: TrackerProvider;
    sprintId: string;
    boardId: string | null;
    name: string;
  } | null;
  sprintGoal: string;
  goalOutcome: SprintGoalOutcome | null;
  goalNotes: string;
  participants: { userId: string; name: string }[];
  /** People who can be assigned as a presenter for a demo item. Empty for guests. */
  presenters: { userId: string; name: string }[];
  items: SprintReviewAgendaItem[];
  currentItemId: string | null;
  /** Stakeholder and team feedback across all items, ordered oldest first. */
  feedback: SprintReviewFeedbackItem[];
} & MeetingGuestState &
  MeetingActionsState;
