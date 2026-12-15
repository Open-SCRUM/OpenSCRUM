import type { OrgCrypto } from './org-crypto.ts';
import { isEncryptedJson, isEncryptedValue } from './org-crypto.ts';

type FieldKind = 'text' | 'nullableText' | 'textArray' | 'nullableTextArray' | 'json';

type TableFields = Record<string, FieldKind>;

export type TableCodec<Fields extends TableFields> = {
  readonly table: string;
  readonly fields: Fields;
  /** Canonical AAD field identifier (`table.column`). */
  readonly field: <K extends keyof Fields & string>(column: K) => string;
  /** Encrypts any matching fields present (and not `undefined`) on `row`. */
  readonly encrypt: <T extends Record<string, unknown>>(crypto: OrgCrypto, row: T) => T;
  /** Decrypts any matching fields present (and not `undefined`) on `row`. */
  readonly decrypt: <T extends Record<string, unknown>>(crypto: OrgCrypto, row: T) => T;
  /** Decrypts an array of rows. */
  readonly decryptAll: <T extends Record<string, unknown>>(crypto: OrgCrypto, rows: readonly T[]) => T[];
  /** Returns whether any configured field on `row` still holds plaintext (used by backfill). */
  readonly needsBackfill: (row: Record<string, unknown>) => boolean;
};

/**
 * Defines a declarative per-table encryption codec. Every read, write, partial
 * update, summary, export, and backfill uses the same codec so column AAD
 * bindings (`table.column`) stay consistent across the entire codebase.
 */
export function defineTableCodec<Fields extends TableFields>(
  table: string,
  fields: Fields,
): TableCodec<Fields> {
  const entries = Object.entries(fields) as [string, FieldKind][];
  const field = <K extends keyof Fields & string>(column: K) => `${table}.${column}`;

  const encrypt = <T extends Record<string, unknown>>(crypto: OrgCrypto, row: T): T => {
    const out: Record<string, unknown> = { ...row };
    for (const [key, kind] of entries) {
      if (!(key in out) || out[key] === undefined) continue;
      const value = out[key];
      const aad = `${table}.${key}`;
      if (kind === 'text') {
        out[key] = crypto.encrypt(aad, value as string);
      } else if (kind === 'nullableText') {
        out[key] = crypto.encryptNullable(aad, value as string | null);
      } else if (kind === 'textArray') {
        out[key] = crypto.encryptArray(aad, value as readonly string[]);
      } else if (kind === 'nullableTextArray') {
        out[key] = crypto.encryptNullableArray(aad, value as readonly string[] | null);
      } else if (kind === 'json') {
        out[key] = crypto.encryptJson(aad, value);
      }
    }
    return out as T;
  };

  const decrypt = <T extends Record<string, unknown>>(crypto: OrgCrypto, row: T): T => {
    const out: Record<string, unknown> = { ...row };
    for (const [key, kind] of entries) {
      if (!(key in out) || out[key] === undefined) continue;
      const value = out[key];
      const aad = `${table}.${key}`;
      if (kind === 'text') {
        out[key] = crypto.decrypt(aad, value as string);
      } else if (kind === 'nullableText') {
        out[key] = crypto.decryptNullable(aad, value as string | null);
      } else if (kind === 'textArray') {
        out[key] = crypto.decryptArray(aad, value as readonly string[]);
      } else if (kind === 'nullableTextArray') {
        out[key] = crypto.decryptNullableArray(aad, value as readonly string[] | null);
      } else if (kind === 'json') {
        out[key] = crypto.decryptJson(aad, value);
      }
    }
    return out as T;
  };

  const decryptAll = <T extends Record<string, unknown>>(crypto: OrgCrypto, rows: readonly T[]): T[] =>
    rows.map((row) => decrypt(crypto, row));

  const needsBackfill = (row: Record<string, unknown>): boolean => {
    for (const [key, kind] of entries) {
      if (!(key in row) || row[key] === undefined || row[key] === null) continue;
      const value = row[key];
      if (kind === 'text' || kind === 'nullableText') {
        if (!isEncryptedValue(value as string)) return true;
      } else if (kind === 'textArray' || kind === 'nullableTextArray') {
        const list = value as readonly string[];
        if (list.some((item) => !isEncryptedValue(item))) return true;
      } else if (kind === 'json') {
        if (!isEncryptedJson(value)) return true;
      }
    }
    return false;
  };

  return { table, fields, field, encrypt, decrypt, decryptAll, needsBackfill };
}

// ── Planning Poker ──────────────────────────────────────────────────────────

export const planningSessionsCodec = defineTableCodec('planning_sessions', {
  name: 'text',
});

export const planningStoriesCodec = defineTableCodec('planning_stories', {
  title: 'text',
  description: 'nullableText',
  labels: 'textArray',
  assignee: 'nullableText',
  externalUrl: 'nullableText',
  trackerTitle: 'nullableText',
  trackerDescription: 'nullableText',
  trackerLabels: 'nullableTextArray',
  syncedDescription: 'nullableText',
  trackerError: 'nullableText',
  estimateError: 'nullableText',
});

export const planningGuestsCodec = defineTableCodec('planning_guests', {
  name: 'text',
});

// ── Retrospectives ──────────────────────────────────────────────────────────

export const retrospectivesCodec = defineTableCodec('retrospectives', {
  name: 'text',
  columns: 'json',
});

export const retrospectiveGroupsCodec = defineTableCodec('retrospective_groups', {
  title: 'text',
});

export const retrospectiveCardsCodec = defineTableCodec('retrospective_cards', {
  text: 'text',
});

export const retrospectiveActionsCodec = defineTableCodec('retrospective_actions', {
  title: 'text',
  sentIssueUrl: 'nullableText',
  sendError: 'nullableText',
});

export const retrospectiveGuestsCodec = defineTableCodec('retrospective_guests', {
  name: 'text',
});

// ── Refinement ──────────────────────────────────────────────────────────────

export const refinementsCodec = defineTableCodec('refinements', {
  name: 'text',
});

export const refinementStoriesCodec = defineTableCodec('refinement_stories', {
  title: 'text',
  description: 'nullableText',
  labels: 'textArray',
  assignee: 'nullableText',
  externalUrl: 'nullableText',
  trackerTitle: 'nullableText',
  trackerDescription: 'nullableText',
  trackerLabels: 'nullableTextArray',
  syncedDescription: 'nullableText',
  trackerError: 'nullableText',
  sentCriteria: 'nullableText',
  notes: 'text',
  sentNotes: 'nullableText',
  splitTitles: 'textArray',
});

export const refinementCriteriaCodec = defineTableCodec('refinement_criteria', {
  text: 'text',
});

export const refinementSplitIssuesCodec = defineTableCodec('refinement_split_issues', {
  title: 'text',
  externalUrl: 'nullableText',
  error: 'nullableText',
});

export const refinementGuestsCodec = defineTableCodec('refinement_guests', {
  name: 'text',
});

// ── Daily Stand-ups ─────────────────────────────────────────────────────────

export const standupsCodec = defineTableCodec('standups', {
  name: 'text',
  questions: 'json',
});

export const standupDaysCodec = defineTableCodec('standup_days', {
  questions: 'json',
});

export const standupAnswersCodec = defineTableCodec('standup_answers', {
  answers: 'json',
});

export const standupIssuesCodec = defineTableCodec('standup_issues', {
  title: 'text',
  url: 'text',
});

export const standupBlockersCodec = defineTableCodec('standup_blockers', {
  text: 'text',
});

export const standupActionsCodec = defineTableCodec('standup_actions', {
  title: 'text',
});

// ── Sprint Reviews ──────────────────────────────────────────────────────────

export const sprintReviewsCodec = defineTableCodec('sprint_reviews', {
  name: 'text',
  sprintName: 'nullableText',
  sprintGoal: 'text',
  goalNotes: 'text',
});

export const sprintReviewItemsCodec = defineTableCodec('sprint_review_items', {
  title: 'text',
  description: 'nullableText',
  labels: 'textArray',
  assignee: 'nullableText',
  externalUrl: 'nullableText',
});

export const sprintReviewActionsCodec = defineTableCodec('sprint_review_actions', {
  title: 'text',
  sentIssueUrl: 'nullableText',
  sendError: 'nullableText',
});

export const sprintReviewFeedbackCodec = defineTableCodec('sprint_review_feedback', {
  authorName: 'text',
  text: 'text',
  sentIssueUrl: 'nullableText',
  sendError: 'nullableText',
});

export const sprintReviewGuestsCodec = defineTableCodec('sprint_review_guests', {
  name: 'text',
});

// ── Health Checks ───────────────────────────────────────────────────────────

export const healthChecksCodec = defineTableCodec('health_checks', {
  name: 'text',
});

export const healthCheckAreasCodec = defineTableCodec('health_check_areas', {
  name: 'text',
  greenText: 'text',
  redText: 'text',
  notes: 'text',
});

export const healthCheckActionsCodec = defineTableCodec('health_check_actions', {
  title: 'text',
  sentIssueUrl: 'nullableText',
  sendError: 'nullableText',
});

export const healthCheckGuestsCodec = defineTableCodec('health_check_guests', {
  name: 'text',
});

// ── Sprints, Capacity, Reference Stories, Recurring Meetings, Teams ─────────

export const sprintsCodec = defineTableCodec('sprints', {
  name: 'text',
  goal: 'text',
  externalSprintName: 'nullableText',
});

export const capacityPlansCodec = defineTableCodec('capacity_plans', {
  name: 'text',
});

export const capacityAdditionsCodec = defineTableCodec('capacity_additions', {
  title: 'text',
});

export const referenceStoriesCodec = defineTableCodec('reference_stories', {
  title: 'text',
  notes: 'text',
  issueKey: 'nullableText',
  issueUrl: 'nullableText',
});

export const recurringMeetingsCodec = defineTableCodec('recurring_meetings', {
  name: 'text',
  settings: 'json',
});

export const teamsCodec = defineTableCodec('teams', {
  name: 'text',
});

// ── Confidence Votes (Fist of Five) ─────────────────────────────────────────

export const confidenceVotesCodec = defineTableCodec('confidence_votes', {
  name: 'text',
  prompt: 'text',
});

export const confidenceVoteGuestsCodec = defineTableCodec('confidence_vote_guests', {
  name: 'text',
});

export const confidenceVoteRisksCodec = defineTableCodec('confidence_vote_risks', {
  authorName: 'text',
  text: 'text',
});

export const confidenceVoteActionsCodec = defineTableCodec('confidence_vote_actions', {
  title: 'text',
  sentIssueUrl: 'nullableText',
  sendError: 'nullableText',
});

// ── Audit Log ───────────────────────────────────────────────────────────────

export const auditEventsCodec = defineTableCodec('audit_events', {
  actorLabel: 'nullableText',
  metadata: 'json',
});
