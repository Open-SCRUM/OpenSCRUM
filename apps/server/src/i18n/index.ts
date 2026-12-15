import {
  DEFAULT_HEALTH_AREAS,
  DEFAULT_STANDUP_QUESTIONS,
  RETRO_TEMPLATES,
  type HealthRating,
  type HealthTrend,
  type Locale,
  type RefinementOutcome,
  type RetroColumn,
  type SprintGoalOutcome,
  type SprintReviewReaction,
  type SprintStatus,
  type WebhookMeetingType,
} from '@openscrum/shared';
import { de } from './de.ts';
import { enGB } from './en-GB.ts';

// The words of the summaries and exports the server builds (copy as text,
// Markdown and CSV), one file per language, the same way as the emails in
// ../emails. A language that is missing one does not compile, and
// scripts/check-translations.mjs compares the files' keys as well. To add a
// language, see docs/contributing-translations.md.

/** The keys of the built-in retrospective columns, which cards refer to. */
export type RetroColumnKey =
  | 'went-well'
  | 'to-improve'
  | 'ideas'
  | 'start'
  | 'stop'
  | 'continue'
  | 'mad'
  | 'sad'
  | 'glad'
  | 'liked'
  | 'learned'
  | 'lacked'
  | 'longed-for'
  | 'wind'
  | 'anchors'
  | 'rocks'
  | 'island'
  | 'keep-doing'
  | 'less-of'
  | 'more-of'
  | 'stop-doing'
  | 'start-doing'
  | 'keep'
  | 'add'
  | 'less'
  | 'more'
  | 'drop'
  | 'daki-add'
  | 'daki-keep'
  | 'improve'
  | 'kpt-keep'
  | 'kpt-problem'
  | 'try'
  | 'rose'
  | 'thorn'
  | 'bud'
  | 'plus'
  | 'delta'
  | 'wishes'
  | 'risks'
  | 'appreciations'
  | 'puzzles'
  | 'what'
  | 'so-what'
  | 'now-what'
  | 'hot-air'
  | 'sandbags'
  | 'storm-clouds'
  | 'sunny-skies'
  | 'engines'
  | 'speedboat-anchors'
  | 'finish-line'
  | 'straw'
  | 'sticks'
  | 'bricks'
  | 'to-discuss'
  | 'discussing'
  | 'discussed'
  | 'problem'
  | 'why'
  | 'root-cause'
  | 'countermeasures'
  | 'highs'
  | 'lows'
  | 'turning-points'
  | 'success'
  | 'got-us-there'
  | 'in-the-way'
  | 'hopes'
  | 'concerns';

/** The built-in health check areas, by the same keys as the web app's message files. */
export const HEALTH_AREA_KEYS = {
  'Delivering value': 'deliveringValue',
  'Easy to release': 'easyToRelease',
  Fun: 'fun',
  'Health of codebase': 'codebase',
  Learning: 'learning',
  Mission: 'mission',
  'Pawns or players': 'pawnsOrPlayers',
  Speed: 'speed',
  'Suitable process': 'suitableProcess',
  Support: 'support',
  Teamwork: 'teamwork',
} as const;
export type HealthAreaKey = (typeof HEALTH_AREA_KEYS)[keyof typeof HEALTH_AREA_KEYS];

/** A day of a stand-up, in parts, for a language to put together in its own order. */
export type DayParts = { weekday: string; day: number; month: string; year: number };

export type SummaryTemplates = {
  /** The language dates and month names are written in, for `Intl`. */
  intlLocale: string;
  /** A number as a total: "12.5", never "12.500000001". */
  number: (value: number) => string;

  /**
   * The names that come built in. Meetings keep them as the English text they
   * were made with, so they are translated only while they still read so;
   * anything a team typed stays as typed.
   */
  builtIn: {
    retroColumns: Record<RetroColumnKey, string>;
    healthAreas: Record<HealthAreaKey, string>;
    /** In the order of `DEFAULT_STANDUP_QUESTIONS`. */
    standupQuestions: readonly [yesterday: string, today: string, blockers: string];
  };

  planning: {
    title: (name: string) => string;
    noEstimate: string;
    everyone: (vote: string) => string;
    votes: (lowest: string, highest: string) => string;
    rounds: (count: number) => string;
    estimated: (estimated: number, stories: number) => string;
    total: (total: string) => string;
    stillOpen: (titles: string) => string;
    /** Title, Tracker, Key, URL, Estimate, Rounds, Votes: in this order, which never changes. */
    csvHeader: readonly [string, string, string, string, string, string, string];
  };

  refinement: {
    title: (name: string) => string;
    outcomes: Record<RefinementOutcome, string>;
    notDecided: string;
    splitInto: (titles: string) => string;
    notes: (notes: string) => string;
    criteria: string;
    decided: (counts: { decided: number; stories: number; ready: number; needsWork: number; split: number }) => string;
    /** Title, Tracker, Key, URL, Outcome, Split into, Notes, Acceptance criteria: in this order. */
    csvHeader: readonly [string, string, string, string, string, string, string, string];
  };

  retrospective: {
    /** The name, with "retrospective" added unless the name already ends in it. */
    title: (name: string) => string;
    group: (number: number) => string;
    votes: (count: number) => string;
    open: string;
    done: string;
    sentTo: (status: string, tracker: string, key: string) => string;
    noCards: string;
    noCardsMarkdown: string;
    actionItems: string;
    none: string;
    noneMarkdown: string;
  };

  healthCheck: {
    title: (name: string) => string;
    ratings: Record<HealthRating, string>;
    /** For the middle of a sentence: "getting worse". */
    trends: Record<HealthTrend, string>;
    /** "2 green, 1 amber, 3 red". */
    resultLine: (counts: Record<HealthRating, number>) => string;
    noVotes: string;
    lastTime: (result: string) => string;
    notes: (notes: string) => string;
    actionItems: string;
    none: string;
    done: string;
    notDone: string;
    tableHeader: readonly [area: string, result: string, lastTime: string];
    notesHeading: string;
    actionItemsHeading: string;
    noneMarkdown: string;
  };

  standup: {
    title: (name: string, day: string) => string;
    day: (parts: DayParts) => string;
    noUpdate: string;
    blockers: string;
    actionItems: string;
    none: string;
    done: string;
    notDone: string;
  };

  sprintReview: {
    title: (name: string) => string;
    sprint: (name: string) => string;
    goalHeading: string;
    goalOutcome: Record<SprintGoalOutcome, string>;
    goalNotRecorded: string;
    demoedHeading: string;
    noItems: string;
    noItemsMarkdown: string;
    presenter: (name: string) => string;
    demoed: string;
    notDemoed: string;
    reactions: Record<SprintReviewReaction, string>;
    feedbackHeading: string;
    promotedToAction: string;
    promotedToIssue: (tracker: string, key: string) => string;
    actionItemsHeading: string;
    open: string;
    done: string;
    sentTo: (status: string, tracker: string, key: string) => string;
    none: string;
    noneMarkdown: string;
  };

  /** Combined Sprint digest (plain text, Markdown, PDF, Confluence). */
  sprint: {
    title: (name: string) => string;
    status: Record<SprintStatus, string>;
    dates: (start: string, end: string) => string;
    tracker: (provider: string, name: string) => string;
    goalHeading: string;
    capacityHeading: string;
    capacitySummary: (personDays: string, workingDays: number | null, velocity: string | null) => string;
    planningHeading: string;
    planningLine: (name: string, estimated: number, total: number, points: string | null) => string;
    confidenceHeading: string;
    confidenceLine: (name: string, average: string | null, votes: number, concerns: number, revealed: boolean) => string;
    reviewHeading: string;
    reviewLine: (name: string, demoed: number, total: number, outcome: string | null) => string;
    retroHeading: string;
    retroLine: (name: string, cards: number) => string;
    retroHighlight: (text: string, votes: number) => string;
    healthHeading: string;
    healthLine: (name: string, areas: number) => string;
    standupHeading: string;
    standupLine: (name: string, openBlockers: number) => string;
    actionsHeading: string;
    actionMeta: (status: string, owner: string | null, due: string | null, meeting: string) => string;
    open: string;
    done: string;
    dropped: string;
    none: string;
    noneMarkdown: string;
  };

  /** Sprint confidence vote (Fist of Five) summary and embedded sections. */
  confidenceVote: {
    title: (name: string) => string;
    sectionHeading: string;
    defaultPrompt: string;
    notRevealed: string;
    averageLine: (average: string, votes: number, round: number) => string;
    spreadLine: (parts: string) => string;
    spreadEntry: (score: number, count: number) => string;
    concernsHeading: string;
    concernEntry: (name: string, score: number) => string;
    noConcerns: string;
    risksHeading: string;
    riskEntry: (text: string, author: string, promoted: boolean) => string;
    promotedToAction: string;
    actionsHeading: string;
    open: string;
    done: string;
    dropped: string;
    none: string;
    noneMarkdown: string;
  };

  /** Capacity plan summary and exports. */
  capacity: {
    title: (name: string) => string;
    dates: (start: string, end: string, workingDays: number) => string;
    noDates: string;
    availabilityHeading: string;
    availabilityLine: (available: string, full: string, percent: string) => string;
    velocityLine: (velocity: string) => string;
    capacityPointsLine: (points: string) => string;
    addedHeading: string;
    none: string;
    noneMarkdown: string;
  };

  /** The messages posted in a team's Slack or Microsoft Teams channel. */
  chat: {
    /** Each kind of meeting, as the start of a message: "Planning poker". */
    meetingTypes: Record<WebhookMeetingType, string>;
    started: (type: string, name: string) => string;
    join: string;
    closingSoon: (type: string, name: string) => string;
    /** When an async meeting closes, as a time of day in UTC such as "14:00". */
    closesAt: (time: string) => string;
    takePart: string;
    /** An async meeting whose end time came, or that was revealed early. */
    revealed: (type: string, name: string) => string;
    archived: (type: string, name: string) => string;
    openMeeting: string;
    retrospective: (counts: { cards: number; actionItems: number }) => string;
    healthCheck: (counts: { areas: number; people: number; actionItems: number }) => string;
    sprintReview: (counts: {
      demoed: number;
      items: number;
      feedback: number;
      actionItems: number;
      outcome: SprintGoalOutcome | null;
    }) => string;
    test: (team: string) => string;
    openApp: string;
  };

  /** Audit log CSV export column headers. */
  auditLog: {
    /** Timestamp, Action, Actor, Actor ID, Target type, Target ID, Details: in this order. */
    csvHeader: readonly [string, string, string, string, string, string, string];
  };

  /** Interactive Slack and Microsoft Teams bot prompts, commands and nudges. */
  chatBot: {
    standupPromptTitle: (name: string) => string;
    standupPromptBody: (day: string) => string;
    standupOpenButton: string;
    standupOpenInApp: string;
    standupModalTitle: string;
    standupSubmit: string;
    standupCancel: string;
    standupPlaceholder: string;
    standupEmptyError: string;
    standupSavedReply: (name: string) => string;
    standupSummaryTitle: (name: string, day: string) => string;
    standupDefaultName: (team: string) => string;
    ceremonyNames: {
      planning: string;
      retro: string;
      refinement: string;
      standup: string;
      'health-check': string;
    };
    ceremonyStarted: (type: string, name: string, startedBy: string) => string;
    ceremonyJoin: string;
    asyncNudgeDmTitle: (type: string, name: string) => string;
    asyncNudgeDmBody: (time: string) => string;
    asyncNudgeChannelTitle: (type: string, name: string) => string;
    asyncNudgeChannelBody: (mentions: string, time: string) => string;
    asyncHealthCheckAnonymousTitle: (name: string) => string;
    asyncHealthCheckAnonymousBody: (time: string) => string;
    helpText: string;
    channelNotLinked: string;
    memberNotMatched: string;
    unknownCommand: string;
    quotaReached: string;
  };
};

const templates: Record<Locale, SummaryTemplates> = { 'en-GB': enGB, de };

/** The summaries and exports in this language. */
export const summaryTemplates = (locale: Locale): SummaryTemplates => templates[locale];

/** British English, which a summary is written in when nothing says otherwise. */
export const english = enGB;

// ── Built-in names ──────────────────────────────────────────────────────────

const BUILT_IN_COLUMNS = new Map<string, RetroColumn>(
  RETRO_TEMPLATES.flatMap((template) => template.columns as readonly RetroColumn[]).map((column) => [
    column.key,
    column,
  ]),
);

/** A retrospective column's name, translated if it is a built-in one that still reads as it was made. */
export function columnName(column: RetroColumn, t: SummaryTemplates) {
  const original = BUILT_IN_COLUMNS.get(column.key);
  if (!original || original.name !== column.name) return column.name;
  return t.builtIn.retroColumns[column.key as RetroColumnKey] ?? column.name;
}

const BUILT_IN_AREAS = new Set(DEFAULT_HEALTH_AREAS.map((area) => area.name));

/** A health check area's name, translated if it is a built-in one. */
export function areaName(name: string, t: SummaryTemplates) {
  const key = HEALTH_AREA_KEYS[name as keyof typeof HEALTH_AREA_KEYS];
  return key && BUILT_IN_AREAS.has(name) ? t.builtIn.healthAreas[key] : name;
}

/** A stand-up question, translated if it is a built-in one. */
export function questionText(question: string, t: SummaryTemplates) {
  const index = DEFAULT_STANDUP_QUESTIONS.indexOf(question);
  return index === -1 ? question : (t.builtIn.standupQuestions[index] ?? question);
}

/** A stand-up's day (`2025-11-21`) written out: "Friday 21 November 2025". */
export function dayLabel(day: string, t: SummaryTemplates) {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, date));
  const part = (options: Intl.DateTimeFormatOptions) =>
    at.toLocaleDateString(t.intlLocale, { ...options, timeZone: 'UTC' });
  // Put together by the template: the punctuation between the parts differs between versions of the locale data.
  return t.standup.day({ weekday: part({ weekday: 'long' }), day: date, month: part({ month: 'long' }), year });
}
