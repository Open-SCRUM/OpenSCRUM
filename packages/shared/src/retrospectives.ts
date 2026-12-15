import { z } from 'zod';
import type { TrackerProvider } from './index.ts';

// ── Retrospectives ──────────────────────────────────────────────────────────

/**
 * The steps of a retrospective, in order. Anyone can move it to the next one,
 * or back, unless it has a facilitator.
 * Cards are written in secret, revealed and grouped, voted on in secret, and
 * the votes are shown when it is time to discuss and write action items.
 */
export const RETRO_PHASES = ['write', 'group', 'vote', 'discuss'] as const;
export type RetroPhase = (typeof RETRO_PHASES)[number];

export const retroPhaseNames: Record<RetroPhase, string> = {
  write: 'Write',
  group: 'Group',
  vote: 'Vote',
  discuss: 'Discuss',
};

/** One column of a retrospective's board. The key never changes; cards refer to it. */
export type RetroColumn = { key: string; name: string; prompt?: string };

export const MIN_RETRO_COLUMNS = 2;
export const MAX_RETRO_COLUMNS = 6;
export const MAX_RETRO_COLUMN_NAME = 40;
export const MAX_RETRO_COLUMN_PROMPT = 120;

/** The board every retrospective started with before there were templates. */
export const RETRO_COLUMNS: RetroColumn[] = [
  { key: 'went-well', name: 'Went well' },
  { key: 'to-improve', name: 'To improve' },
  { key: 'ideas', name: 'Ideas' },
];

/** The boards a retrospective can be started from. */
export const RETRO_TEMPLATES = [
  { id: 'went-well', name: 'Went well / To improve / Ideas', columns: RETRO_COLUMNS },
  {
    id: 'start-stop-continue',
    name: 'Start / Stop / Continue',
    columns: [
      { key: 'start', name: 'Start' },
      { key: 'stop', name: 'Stop' },
      { key: 'continue', name: 'Continue' },
    ],
  },
  {
    id: 'mad-sad-glad',
    name: 'Mad / Sad / Glad',
    columns: [
      { key: 'mad', name: 'Mad' },
      { key: 'sad', name: 'Sad' },
      { key: 'glad', name: 'Glad' },
    ],
  },
  {
    id: '4ls',
    name: '4Ls: Liked / Learned / Lacked / Longed for',
    columns: [
      { key: 'liked', name: 'Liked' },
      { key: 'learned', name: 'Learned' },
      { key: 'lacked', name: 'Lacked' },
      { key: 'longed-for', name: 'Longed for' },
    ],
  },
  {
    id: 'sailboat',
    name: 'Sailboat: Wind / Anchors / Rocks / Island',
    columns: [
      { key: 'wind', name: 'Wind', prompt: 'What pushes us forward?' },
      { key: 'anchors', name: 'Anchors', prompt: 'What holds us back?' },
      { key: 'rocks', name: 'Rocks', prompt: 'What risks lie ahead?' },
      { key: 'island', name: 'Island', prompt: 'What is our goal?' },
    ],
  },
  {
    id: 'starfish',
    name: 'Starfish: Keep doing / Less of / More of / Stop doing / Start doing',
    columns: [
      { key: 'keep-doing', name: 'Keep doing' },
      { key: 'less-of', name: 'Less of' },
      { key: 'more-of', name: 'More of' },
      { key: 'stop-doing', name: 'Stop doing' },
      { key: 'start-doing', name: 'Start doing' },
    ],
  },
  {
    id: 'kalm',
    name: 'KALM: Keep / Add / Less / More',
    columns: [
      { key: 'keep', name: 'Keep' },
      { key: 'add', name: 'Add' },
      { key: 'less', name: 'Less' },
      { key: 'more', name: 'More' },
    ],
  },
  {
    id: 'daki',
    name: 'DAKI: Drop / Add / Keep / Improve',
    columns: [
      { key: 'drop', name: 'Drop' },
      { key: 'daki-add', name: 'Add' },
      { key: 'daki-keep', name: 'Keep' },
      { key: 'improve', name: 'Improve' },
    ],
  },
  {
    id: 'kpt',
    name: 'KPT: Keep / Problem / Try',
    columns: [
      { key: 'kpt-keep', name: 'Keep' },
      { key: 'kpt-problem', name: 'Problem' },
      { key: 'try', name: 'Try' },
    ],
  },
  {
    id: 'rose-thorn-bud',
    name: 'Rose / Thorn / Bud',
    columns: [
      { key: 'rose', name: 'Rose', prompt: 'What went well?' },
      { key: 'thorn', name: 'Thorn', prompt: 'What was hard?' },
      { key: 'bud', name: 'Bud', prompt: 'What could grow?' },
    ],
  },
  {
    id: 'plus-delta',
    name: 'Plus / Delta',
    columns: [
      { key: 'plus', name: 'Plus', prompt: 'What worked?' },
      { key: 'delta', name: 'Delta', prompt: 'What would we change?' },
    ],
  },
  {
    id: 'wrap',
    name: 'WRAP: Wishes / Risks / Appreciations / Puzzles',
    columns: [
      { key: 'wishes', name: 'Wishes', prompt: 'What do we wish for?' },
      { key: 'risks', name: 'Risks', prompt: 'What could go wrong?' },
      { key: 'appreciations', name: 'Appreciations', prompt: 'Who or what deserves thanks?' },
      { key: 'puzzles', name: 'Puzzles', prompt: 'What still puzzles us?' },
    ],
  },
  {
    id: 'what-so-what-now-what',
    name: 'What? / So what? / Now what?',
    columns: [
      { key: 'what', name: 'What?', prompt: 'What happened?' },
      { key: 'so-what', name: 'So what?', prompt: 'Why does it matter?' },
      { key: 'now-what', name: 'Now what?', prompt: 'What do we do next?' },
    ],
  },
  {
    id: 'hot-air-balloon',
    name: 'Hot air balloon: Hot air / Sandbags / Storm clouds / Sunny skies',
    columns: [
      { key: 'hot-air', name: 'Hot air', prompt: 'What lifts us up?' },
      { key: 'sandbags', name: 'Sandbags', prompt: 'What weighs us down?' },
      { key: 'storm-clouds', name: 'Storm clouds', prompt: 'What could blow us off course?' },
      { key: 'sunny-skies', name: 'Sunny skies', prompt: 'What good lies ahead?' },
    ],
  },
  {
    id: 'speedboat',
    name: 'Speedboat: Engines / Anchors / Finish line',
    columns: [
      { key: 'engines', name: 'Engines', prompt: 'What speeds us up?' },
      { key: 'speedboat-anchors', name: 'Anchors', prompt: 'What holds us back?' },
      { key: 'finish-line', name: 'Finish line', prompt: 'Where are we heading?' },
    ],
  },
  {
    id: 'three-little-pigs',
    name: 'Three little pigs: Straw / Sticks / Bricks',
    columns: [
      { key: 'straw', name: 'House of straw', prompt: 'What could fall down at any moment?' },
      { key: 'sticks', name: 'House of sticks', prompt: 'What holds, but could be stronger?' },
      { key: 'bricks', name: 'House of bricks', prompt: 'What is rock solid?' },
    ],
  },
  {
    id: 'lean-coffee',
    name: 'Lean Coffee: To discuss / Discussing / Discussed',
    columns: [
      { key: 'to-discuss', name: 'To discuss', prompt: 'A topic you would like to talk about' },
      { key: 'discussing', name: 'Discussing' },
      { key: 'discussed', name: 'Discussed' },
    ],
  },
  {
    id: 'five-whys',
    name: '5 Whys: Problem / Why? / Root cause / Countermeasures',
    columns: [
      { key: 'problem', name: 'Problem', prompt: 'What went wrong?' },
      { key: 'why', name: 'Why?', prompt: 'Why did it happen? Ask again of each answer.' },
      { key: 'root-cause', name: 'Root cause', prompt: 'What lies at the bottom of it?' },
      { key: 'countermeasures', name: 'Countermeasures', prompt: 'What would stop it happening again?' },
    ],
  },
  {
    id: 'timeline',
    name: 'Timeline: Highs / Lows / Turning points',
    columns: [
      { key: 'highs', name: 'Highs', prompt: 'The best moments, and when they were' },
      { key: 'lows', name: 'Lows', prompt: 'The worst moments, and when they were' },
      { key: 'turning-points', name: 'Turning points', prompt: 'What changed things?' },
    ],
  },
  {
    id: 'futurespective',
    name: 'Futurespective: Success / What got us there / What could get in the way',
    columns: [
      {
        key: 'success',
        name: 'What success looks like',
        prompt: 'It is six months from now and it all went well. What do you see?',
      },
      { key: 'got-us-there', name: 'What got us there' },
      { key: 'in-the-way', name: 'What could get in the way' },
    ],
  },
  {
    id: 'hopes-concerns',
    name: 'Hopes / Concerns',
    columns: [
      { key: 'hopes', name: 'Hopes', prompt: 'What are you looking forward to?' },
      { key: 'concerns', name: 'Concerns', prompt: 'What worries you?' },
    ],
  },
] as const satisfies readonly { id: string; name: string; columns: readonly RetroColumn[] }[];

export type RetroTemplateId = (typeof RETRO_TEMPLATES)[number]['id'];
export const DEFAULT_RETRO_TEMPLATE: RetroTemplateId = 'went-well';
const templateIds = RETRO_TEMPLATES.map((template) => template.id) as [
  RetroTemplateId,
  ...RetroTemplateId[],
];

/** The columns of custom boards: 2 to 6 of them, with different names. */
export const customRetroColumnsSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(MAX_RETRO_COLUMN_NAME),
      prompt: z.string().trim().max(MAX_RETRO_COLUMN_PROMPT).optional(),
    }),
  )
  .min(MIN_RETRO_COLUMNS)
  .max(MAX_RETRO_COLUMNS)
  .refine(
    (columns) => new Set(columns.map((column) => column.name.toLowerCase())).size === columns.length,
    { message: 'Column names must be different.' },
  );

/** Gives custom columns their keys. They are by position, so they stay the same for the retrospective's life. */
export const keyCustomColumns = (columns: z.infer<typeof customRetroColumnsSchema>): RetroColumn[] =>
  columns.map(({ name, prompt }, index) => ({
    key: `column-${index + 1}`,
    name,
    ...(prompt ? { prompt } : {}),
  }));

/** Sets the template new retrospectives start with unless another is chosen. */
export const changeRetroTemplateSchema = z.object({ template: z.enum(templateIds) });

/** How many votes each person has unless the retrospective is started with another number. */
export const DEFAULT_RETRO_VOTES = 3;
export const MAX_RETRO_VOTES = 20;

export const createRetrospectiveSchema = z.object({
  name: z.string().trim().min(1).max(100),
  votesPerPerson: z.number().int().min(1).max(MAX_RETRO_VOTES).optional(),
  /** A built-in template, or `custom` along with `columns`. Left out, the organisation's default is used. */
  template: z.enum([...templateIds, 'custom']).optional(),
  columns: customRetroColumnsSchema.optional(),
  /** Whether it opens with an icebreaker question, picked at random. */
  icebreaker: z.boolean().optional(),
  /** Whether only members of its team (and invited guests) can see and join it. */
  isPrivate: z.boolean().optional(),
});

// ── Icebreakers ─────────────────────────────────────────────────────────────

/**
 * How many built-in icebreaker questions there are. They are numbered from 1,
 * and their words are in the web app's message files (`icebreakers.q1` and on),
 * so that each language has its own.
 */
export const ICEBREAKER_COUNT = 50;

/**
 * Picks an icebreaker question at random, never the one already shown, so
 * that a reroll always changes it. `random` returns a number from 0 up to 1.
 */
export function pickIcebreaker(current: number | null, random: () => number = Math.random): number {
  const others = current === null ? ICEBREAKER_COUNT : ICEBREAKER_COUNT - 1;
  const picked = 1 + Math.min(others - 1, Math.floor(random() * others));
  return current !== null && picked >= current ? picked + 1 : picked;
}

/** Shows another icebreaker question, or with `skip`, none. */
export const retroIcebreakerSchema = z.object({ skip: z.boolean().optional() });

export const addRetroCardSchema = z.object({
  /** The key of one of the retrospective's columns. */
  column: z.string().min(1).max(40),
  text: z.string().trim().min(1).max(500),
});

/** Puts a card in an existing group, or (`null`) takes it out of its group. */
export const moveRetroCardSchema = z.object({ groupId: z.uuid().nullable() });

/** Starts a group with this card in it. */
export const createRetroGroupSchema = z.object({ cardId: z.uuid() });

/** Changes the text of a card you wrote, while the board is still in the writing step. */
export const editRetroCardSchema = z.object({ text: addRetroCardSchema.shape.text });

/** Asks to move back from this step to the one before it. */
export const retroBackSchema = z.object({ from: z.enum(RETRO_PHASES) });

export const titleRetroGroupSchema = z.object({ title: z.string().trim().max(100) });

/** Sets how many of your votes are on a card or group. 0 takes them back. */
export const retroVoteSchema = z.object({
  targetId: z.uuid(),
  count: z.number().int().min(0).max(MAX_RETRO_VOTES),
});

export const addRetroActionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  /** The user id of someone in the organisation. */
  ownerId: z.uuid().nullable().optional(),
});

export const markRetroActionSchema = z.object({ done: z.boolean() });

/**
 * Where action items are sent in a tracker, chosen once per organisation:
 * a Linear team, or a Jira project along with the issue type to create.
 * The names are kept so the choice can be shown without asking the tracker.
 */
export type ActionDestination = {
  projectId: string;
  projectName: string;
  /** Jira only. */
  issueTypeId?: string;
  issueTypeName?: string;
};

export const actionDestinationSchema = z.object({
  projectId: z.string().trim().min(1).max(200),
  projectName: z.string().trim().min(1).max(200),
  issueTypeId: z.string().trim().min(1).max(100).optional(),
  issueTypeName: z.string().trim().min(1).max(200).optional(),
});

/** Sends an action item, or every open one, to this tracker. */
export const sendRetroActionSchema = z.object({ provider: z.enum(['jira', 'linear', 'github', 'azure', 'gitlab']) });

/** A way of picking an issue type for Jira: what the project can create. */
export type ActionIssueType = { id: string; name: string };

/** A tracker the organisation can send action items to, and where they go. */
export type RetroSendTarget = {
  provider: TrackerProvider;
  /** Null until someone has chosen where the issues go. */
  destination: ActionDestination | null;
};

export type RetrospectiveSummary = {
  id: string;
  name: string;
  phase: RetroPhase;
  createdAt: string;
  /** Set on archived retrospectives only. */
  archivedAt: string | null;
  /** Whether only members of its team (and invited guests) can see and join it. */
  isPrivate: boolean;
};

export type RetroAction = {
  id: string;
  title: string;
  owner: { userId: string; name: string } | null;
  done: boolean;
  /** The issue this was sent to, once it was. */
  sent: { provider: TrackerProvider; key: string; url: string } | null;
  /** What the tracker said when the last attempt to send it failed. */
  sendError: string | null;
};

/** Everything one person sees in a retrospective. */
export type RetrospectiveState = {
  id: string;
  name: string;
  /** An archived retrospective can be looked at but not changed until it is restored. */
  archived: boolean;
  /** Whether the viewer started the retrospective, or is an owner or admin. */
  canDelete: boolean;
  /** Whether only the facilitator reveals the cards and moves between steps. */
  facilitated: boolean;
  facilitatorId: string | null;
  /** Whether the viewer may move the board between steps. */
  canFacilitate: boolean;
  /** Whether the viewer, as an owner or admin, may take over as facilitator. */
  canTakeOver: boolean;
  phase: RetroPhase;
  /**
   * While writing: how many people who have it open have not added a card yet.
   * A count only; who they are is never sent.
   */
  waitingToWrite: number;
  votesPerPerson: number;
  /** The board's columns, in order. */
  columns: RetroColumn[];
  /** How many of the viewer's votes are still unspent. */
  votesLeft: number;
  /** People who have the retrospective open right now. */
  participants: { userId: string; name: string }[];
  /**
   * The cards the viewer may see: only their own while people are writing,
   * everyone's afterwards. Authors are never sent; `mine` is only whether the
   * viewer wrote the card.
   */
  cards: { id: string; column: string; text: string; groupId: string | null; mine: boolean }[];
  /** How many cards other people have written that are still hidden. */
  hiddenCards: number;
  groups: { id: string; title: string }[];
  /** The viewer's own votes, as a count per card or group. */
  myVotes: Record<string, number>;
  /** Everyone's votes as a count per card or group. Null until it is time to discuss. */
  totals: Record<string, number> | null;
  actions: RetroAction[];
  /**
   * The trackers action items can be sent to: only those connected with the
   * access to create issues. Empty when there are none, and the controls are hidden.
   */
  sendTo: RetroSendTarget[];
  /** The open action items of the retrospective before this one, so the team can check on them. */
  previous: { name: string; actions: RetroAction[] } | null;
  /** The icebreaker question everyone sees, by its number (see ICEBREAKER_COUNT), or null for none. */
  icebreaker: number | null;
  /** The recurring series this retrospective belongs to or was scheduled from; null for a guest. */
  seriesId: string | null;
  /** Whether only members of its team (and invited guests) can see and join it. */
  isPrivate: boolean;
  /** Whether the viewer may turn team-only privacy on or off. */
  canChangePrivacy: boolean;
};

// ── Recurring meetings ──────────────────────────────────────────────────────

/** The meetings that can be scheduled to happen again. */
export const RECURRING_KINDS = ['retrospective', 'health-check'] as const;
export type RecurringKind = (typeof RECURRING_KINDS)[number];

/** How many weeks apart a series' meetings can be. */
export const MAX_REPEAT_WEEKS = 4;

/** How long a scheduled meeting is in the calendar invite, in minutes. */
export const SCHEDULED_MEETING_MINUTES = 60;

/**
 * Schedules the next meeting like this one: on a date and time, and, with
 * `repeatWeeks`, again every 1 to 4 weeks. The time is an instant; `timeZone`
 * (an IANA name such as Europe/London) keeps later ones at the same time of
 * day there when the clocks change.
 */
export const scheduleNextSchema = z.object({
  kind: z.enum(RECURRING_KINDS),
  /** The meeting whose team and settings the next ones copy. */
  meetingId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  startsAt: z.iso.datetime({ offset: true }),
  timeZone: z.string().min(1).max(64),
  repeatWeeks: z.number().int().min(1).max(MAX_REPEAT_WEEKS).nullable(),
});

/** Pauses a series, or carries it on. */
export const pauseSeriesSchema = z.object({ paused: z.boolean() });

/** A series of scheduled meetings, as the people of its organisation see it. */
export type RecurringSeries = {
  id: string;
  kind: RecurringKind;
  name: string;
  teamId: string | null;
  /** When the first one is, which the calendar invite starts from. */
  startsAt: string;
  /** When the next one is; null once a meeting that does not repeat has been created. */
  nextAt: string | null;
  timeZone: string;
  /** Null when it happens once. */
  repeatWeeks: number | null;
  paused: boolean;
  /** Whether the viewer may pause or stop it: whoever scheduled it, an owner or an admin. */
  canChange: boolean;
  /** The calendar invite: a download, and links that add it to Google Calendar and Outlook. */
  calendar: { ics: string; google: string; outlook: string };
  /** The link that opens the latest meeting of the series. */
  link: string;
};

/** Where a series' link leads: its latest meeting, or none yet. */
export type SeriesCurrent = {
  kind: RecurringKind;
  meetingId: string | null;
  nextAt: string | null;
};
