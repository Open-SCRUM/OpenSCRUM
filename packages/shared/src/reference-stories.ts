import { z } from 'zod';

// ── Reference (anchor) stories ──────────────────────────────────────────────

/** Maximum number of pinned reference stories per card value within one team or organisation. */
export const MAX_REFERENCES_PER_CARD = 3;
/** Maximum total reference stories within one team or organisation. */
export const MAX_REFERENCES_PER_SCOPE = 50;
export const MAX_REFERENCE_TITLE_LENGTH = 200;
export const MAX_REFERENCE_NOTES_LENGTH = 500;
export const MAX_REFERENCE_CARD_LENGTH = 16;

const safeHttpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine(
    (value) => {
      if (!value) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Link must be a valid http or https address.' },
  );

export const createReferenceStorySchema = z.object({
  teamId: z.uuid().nullable().optional(),
  cardValue: z.string().trim().min(1).max(MAX_REFERENCE_CARD_LENGTH),
  title: z.string().trim().min(1).max(MAX_REFERENCE_TITLE_LENGTH),
  notes: z.string().trim().max(MAX_REFERENCE_NOTES_LENGTH).default(''),
  issueKey: z.string().trim().max(64).nullish(),
  issueUrl: safeHttpUrl.nullish(),
});
export type CreateReferenceStory = z.infer<typeof createReferenceStorySchema>;

export const updateReferenceStorySchema = z
  .object({
    cardValue: z.string().trim().min(1).max(MAX_REFERENCE_CARD_LENGTH).optional(),
    title: z.string().trim().min(1).max(MAX_REFERENCE_TITLE_LENGTH).optional(),
    notes: z.string().trim().max(MAX_REFERENCE_NOTES_LENGTH).optional(),
    issueKey: z.string().trim().max(64).nullable().optional(),
    issueUrl: safeHttpUrl.nullable().optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined));
export type UpdateReferenceStory = z.infer<typeof updateReferenceStorySchema>;

/** Optional note supplied when pinning an estimated planning story as a reference story. */
export const pinReferenceStorySchema = z.object({
  notes: z.string().trim().max(MAX_REFERENCE_NOTES_LENGTH).optional(),
});

/** A pinned benchmark story for a card value in planning poker. */
export type ReferenceStory = {
  id: string;
  teamId: string | null;
  cardValue: string;
  title: string;
  notes: string;
  issueKey: string | null;
  issueUrl: string | null;
  createdAt: string;
};

/** Reference stories for a team, organisation, or planning session. */
export type ReferenceStoriesInfo = {
  stories: ReferenceStory[];
  /** Whether the viewer may add, edit or remove reference stories in this scope. */
  canManage: boolean;
  /** True when a team has none of its own and fell back to the organisation's reference stories. */
  inherited: boolean;
};
