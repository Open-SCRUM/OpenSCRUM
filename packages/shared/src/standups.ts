import { z } from 'zod';
import type { TrackerProvider } from './index.ts';

// ── Daily stand-ups ─────────────────────────────────────────────────────────

/** What a stand-up asks until someone changes it. */
export const DEFAULT_STANDUP_QUESTIONS: readonly string[] = ['Yesterday', 'Today', 'Blockers'];
export const MIN_STANDUP_QUESTIONS = 2;
export const MAX_STANDUP_QUESTIONS = 5;
export const MAX_STANDUP_QUESTION_LENGTH = 100;
export const MAX_STANDUP_ANSWER_LENGTH = 5000;
export const MAX_STANDUP_BLOCKER_LENGTH = 500;

/** The order people speak in during the live stand-up. */
export const STANDUP_ORDERS = ['alphabetical', 'shuffled'] as const;
export type StandupOrder = (typeof STANDUP_ORDERS)[number];

export const standupOrderNames: Record<StandupOrder, string> = {
  alphabetical: 'Alphabetical',
  shuffled: 'Shuffled',
};

/** Whether this is a real calendar date written as 2025-11-21. */
function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, date] = value.split('-').map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, date));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === date;
}

/** A day of a stand-up, as the server's calendar date: 2025-11-21. */
const dayString = z.string().refine(isCalendarDate, 'That is not a date.');

const questionsList = z
  .array(z.string().trim().min(1).max(MAX_STANDUP_QUESTION_LENGTH))
  .min(MIN_STANDUP_QUESTIONS, `A stand-up needs at least ${MIN_STANDUP_QUESTIONS} questions.`)
  .max(MAX_STANDUP_QUESTIONS, `A stand-up can have at most ${MAX_STANDUP_QUESTIONS} questions.`);

export const createStandupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  questions: questionsList.optional(),
});
export const renameStandupSchema = z.object({ name: z.string().trim().min(1).max(100) });
export const standupQuestionsSchema = z.object({ questions: questionsList });
export const standupOrderSchema = z.object({ order: z.enum(STANDUP_ORDERS) });
export const standupDaySchema = z.object({ day: dayString });
export const standupAnswersSchema = z.object({
  day: dayString,
  answers: z.array(z.string().max(MAX_STANDUP_ANSWER_LENGTH)).max(MAX_STANDUP_QUESTIONS),
});
/** Ticks an issue to mention, or unticks it. */
export const standupIssueSchema = z.object({
  day: dayString,
  provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']),
  issueId: z.string().trim().min(1).max(100),
  picked: z.boolean(),
});
export const standupBlockerSchema = z.object({
  day: dayString,
  text: z.string().trim().min(1).max(MAX_STANDUP_BLOCKER_LENGTH),
  /** One of the issues the person ticked, which the blocker is about. */
  pickId: z.uuid().nullable().optional(),
});
export const standupSpeakerSchema = z.object({ day: dayString, userId: z.uuid().nullable() });
export const standupActionFromBlockerSchema = z.object({ ownerId: z.uuid().nullable().optional() });
export const standupActionOwnerSchema = z.object({ ownerId: z.uuid().nullable() });
export const standupActionDoneSchema = z.object({ done: z.boolean() });

export type StandupSummary = {
  id: string;
  name: string;
  createdAt: string;
  archivedAt: string | null;
  teamId: string | null;
};

/** An issue from the tracker, shown next to a person. */
export type StandupIssue = {
  provider: TrackerProvider;
  id: string;
  key: string;
  title: string;
  url: string;
};

/** An issue a person ticked to mention; `id` is what a blocker links to. */
export type StandupPick = StandupIssue & { pickId: string };

export type StandupPerson = {
  /** Null for someone who has since deleted their account. */
  userId: string | null;
  name: string;
  /** Whether they have the stand-up open right now. */
  here: boolean;
  /** One answer per question, or null if they have not written anything today. */
  answers: string[] | null;
  /** The issues they ticked to mention. */
  issues: StandupPick[];
};

export type StandupBlocker = {
  id: string;
  userId: string | null;
  name: string;
  text: string;
  issue: StandupPick | null;
  /** The action item made from it, if there is one. */
  actionId: string | null;
};

export type StandupAction = {
  id: string;
  title: string;
  owner: { userId: string; name: string } | null;
  done: boolean;
  /** The day it came from, if that day is still kept. */
  day: string | null;
};

/** Everything one person sees of one day of a stand-up. */
export type StandupState = {
  id: string;
  name: string;
  teamId: string | null;
  archived: boolean;
  /** Whether the viewer started it, or is an owner or admin. */
  canDelete: boolean;
  facilitated: boolean;
  facilitatorId: string | null;
  /** Whether the viewer may start the live stand-up and choose who speaks. */
  canFacilitate: boolean;
  canTakeOver: boolean;
  /** Whether the viewer may change the questions: whoever started it, a team admin, an owner or an admin. */
  canEditQuestions: boolean;
  participants: { userId: string; name: string }[];
  order: StandupOrder;
  /** The questions of the day shown. */
  questions: string[];
  /** The day shown, and the server's date today. Only today can be written to. */
  day: string;
  today: string;
  /** The days that exist, newest first (the latest 90). */
  days: string[];
  /** Whether the live stand-up is under way, and whose turn it is. */
  live: boolean;
  speakerId: string | null;
  /** In speaking order. */
  people: StandupPerson[];
  blockers: StandupBlocker[];
  /** Every open action item of the stand-up, and the done ones of this day. */
  actions: StandupAction[];
};

/** Each person's in-progress issues from the connected trackers. */
export type StandupIssuesState = {
  /** False when the organisation has no tracker connection: the issues column is then not shown. */
  connected: boolean;
  people: { userId: string; issues: StandupIssue[] }[];
  /** Trackers that could not be asked just now, in words. */
  problems: string[];
};

/** The server's calendar date as `2025-11-21`. */
export function standupDayOf(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A day written out: "Friday 21 November 2025". */
export function standupDayLabel(day: string) {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, date));
  const part = (options: Intl.DateTimeFormatOptions) =>
    at.toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
  // Put together by hand: the punctuation between the parts differs between versions of the locale data.
  return `${part({ weekday: 'long' })} ${date} ${part({ month: 'long' })} ${year}`;
}

/** A number from text, the same each time (FNV-1a), to shuffle with. */
function hash(text: string) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
}

/**
 * People in the order they speak in: by name, or shuffled. A shuffle is
 * decided by the day's `seed`, so it is the same for everyone and does not
 * change when someone joins; a new seed shuffles again.
 */
export function standupSpeakingOrder<Person extends { userId: string | null; name: string }>(
  people: readonly Person[],
  order: StandupOrder,
  seed: number,
): Person[] {
  const key = (person: Person) => person.userId ?? person.name;
  return [...people].sort((a, b) => {
    if (order === 'shuffled') {
      const difference = hash(`${seed}:${key(a)}`) - hash(`${seed}:${key(b)}`);
      if (difference !== 0) return difference;
    }
    return a.name.localeCompare(b.name, 'en-GB') || key(a).localeCompare(key(b));
  });
}
