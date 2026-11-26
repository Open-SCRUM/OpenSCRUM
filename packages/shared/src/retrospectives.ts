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
});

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
export const sendRetroActionSchema = z.object({ provider: z.enum(['jira', 'linear', 'github', 'azure']) });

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
};
