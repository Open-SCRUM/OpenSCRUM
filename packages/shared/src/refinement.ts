import { z } from 'zod';
import type { StoryDetails, TrackerProvider } from './index.ts';

// ── Refinement ──────────────────────────────────────────────────────────────

/** How a story ended up in refinement: ready to estimate, not yet, or broken into smaller ones. */
export const REFINEMENT_OUTCOMES = ['ready', 'needs-work', 'split'] as const;
export type RefinementOutcome = (typeof REFINEMENT_OUTCOMES)[number];

export const refinementOutcomeNames: Record<RefinementOutcome, string> = {
  ready: 'Ready',
  'needs-work': 'Needs work',
  split: 'Split',
};

/** The answers to "Do we understand this?". */
export const UNDERSTANDING_VALUES = ['up', 'sideways', 'down'] as const;
export type Understanding = (typeof UNDERSTANDING_VALUES)[number];

export const understandingNames: Record<Understanding, string> = {
  up: 'Yes, we understand it',
  sideways: 'Partly',
  down: 'No, not yet',
};

/** The longest notes a story can have. */
export const MAX_REFINEMENT_NOTES_LENGTH = 20_000;
/** The most titles a split can list. */
export const MAX_SPLIT_STORIES = 10;

export const createRefinementSchema = z.object({ name: z.string().trim().min(1).max(100) });

export const addRefinementStorySchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(20_000).optional(),
});

export const refinementNotesSchema = z.object({
  notes: z.string().trim().max(MAX_REFINEMENT_NOTES_LENGTH),
});

export const addCriterionSchema = z.object({ text: z.string().trim().min(1).max(300) });
export const tickCriterionSchema = z.object({ done: z.boolean() });

/** Sets (or, with `null`, clears) a story's outcome. A split lists the new stories' titles. */
export const refinementOutcomeSchema = z
  .object({
    outcome: z.enum(REFINEMENT_OUTCOMES).nullable(),
    splitTitles: z.array(z.string().trim().min(1).max(200)).max(MAX_SPLIT_STORIES).optional(),
  })
  .refine((body) => body.outcome !== 'split' || (body.splitTitles?.length ?? 0) > 0, {
    message: 'A split needs the titles of the new stories.',
  });

export const understandingSchema = z.object({ value: z.enum(UNDERSTANDING_VALUES) });
export const selectRefinementStorySchema = z.object({ storyId: z.uuid() });

export type RefinementSummary = {
  id: string;
  name: string;
  createdAt: string;
  /** When the meeting was archived; null while it is in use. */
  archivedAt: string | null;
};

export type RefinementCriterion = { id: string; text: string; done: boolean };

/** Everything one person sees in a refinement meeting. */
export type RefinementState = {
  id: string;
  name: string;
  /** An archived meeting can be looked at but not changed until it is restored. */
  archived: boolean;
  /** Whether the viewer started the meeting, or is an owner or admin. */
  canDelete: boolean;
  /** Whether only the facilitator chooses the story and records its outcome. */
  facilitated: boolean;
  facilitatorId: string | null;
  /** Whether the viewer may choose the story and record its outcome. */
  canFacilitate: boolean;
  /** Whether the viewer, as an owner or admin, may take over as facilitator. */
  canTakeOver: boolean;
  /** People who have the meeting open right now. */
  participants: { userId: string; name: string }[];
  stories: {
    id: string;
    title: string;
    outcome: RefinementOutcome | null;
    /** Whether the story has been handed over to a planning poker session. */
    planned: boolean;
    /** The tracker a story was imported from, or null if it was typed in. */
    source: TrackerProvider | null;
    externalKey: string | null;
    externalUrl: string | null;
  }[];
  /** How many Ready stories "Plan the ready stories" would hand over. */
  readyToPlan: number;
  /** The story being discussed, if any. */
  currentStoryId: string | null;
  /** What is known about the story being discussed, beyond its title. */
  currentStoryDetails: StoryDetails | null;
  /** The team's notes and decisions on the current story. */
  notes: string;
  criteria: RefinementCriterion[];
  /** The titles of the stories the current one was split into. */
  splitTitles: string[];
  /** Whether the answers to "Do we understand this?" have been revealed. */
  revealed: boolean;
  /**
   * Answers on the current story. Until they are revealed, `value` is null for
   * everyone's except your own.
   */
  understanding: { userId: string; name: string; value: Understanding | null }[];
};
