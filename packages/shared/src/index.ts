// First, so that it applies to every schema below and in the modules re-exported here.
import './zod-config.ts';
import { z } from 'zod';
import type { ConfidenceVotePreview } from './confidence-votes.ts';
import type { RetrospectiveState } from './retrospectives.ts';
import type { RetroPhase } from './retrospectives.ts';
import type { RetroSendTarget } from './retrospectives.ts';

// ── Appearance ──────────────────────────────────────────────────────────────

/** The accent colour used until an organisation chooses its own. */
export const DEFAULT_ACCENT = '#6366f1';

/** Suggested accent colours offered alongside the free colour picker. */
export const ACCENT_PRESETS = [
  { name: 'Indigo', value: '#6366f1' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Teal', value: '#14b8a6' },
  { name: 'Green', value: '#22c55e' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Orange', value: '#f97316' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Purple', value: '#a855f7' },
] as const;

/** An accent colour is stored as a six-digit hex colour such as #6366f1. */
export const accentColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);

// ── Planning poker ──────────────────────────────────────────────────────────

/**
 * The sets of cards a session can use. A session stores its cards themselves,
 * so a set typed in by hand works the same way as these.
 */
export const DECKS = {
  fibonacci: { name: 'Fibonacci', cards: ['0', '1', '2', '3', '5', '8', '13', '21'] },
  'extended-fibonacci': {
    name: 'Extended Fibonacci',
    cards: ['0', '½', '1', '2', '3', '5', '8', '13', '20', '40', '100'],
  },
  't-shirt': { name: 'T-shirt sizes', cards: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
  'powers-of-two': { name: 'Powers of two', cards: ['0', '1', '2', '4', '8', '16', '32'] },
} as const satisfies Record<string, { name: string; cards: readonly string[] }>;
export type Deck = keyof typeof DECKS;

/** The cards a session has unless someone chooses others. */
export const DEFAULT_CARDS: readonly string[] = DECKS.fibonacci.cards;

/**
 * The cards every session has besides its own: "I'm not sure" and "I need a
 * break". They can be voted with but never saved as an estimate.
 */
export const EXTRA_CARDS = ['?', '☕'] as const;

export const MAX_CARDS = 20;
/** The longest a card can be, so that it still fits on a card on a phone. */
export const MAX_CARD_LENGTH = 4;

/** The built-in deck that has exactly these cards, or undefined for a custom set. */
export const deckOf = (cards: readonly string[]) =>
  (Object.keys(DECKS) as Deck[]).find((deck) => {
    const own: readonly string[] = DECKS[deck].cards;
    return own.length === cards.length && own.every((card, index) => card === cards[index]);
  });

/** Turns "1, 2, 3" into ['1', '2', '3'], dropping blanks and repeats. */
export const parseCards = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((card) => card.trim())
      .filter(Boolean),
  ),
];

/** What is wrong with a set of cards for a session, if anything. */
export function cardsProblem(cards: readonly string[]): string | undefined {
  if (cards.some((card) => card === '' || card !== card.trim() || card.includes(','))) {
    return 'Separate the cards with commas.';
  }
  if (cards.length < 2) return 'Add at least two cards.';
  if (cards.length > MAX_CARDS) return `Use at most ${MAX_CARDS} cards.`;
  if (cards.some((card) => (EXTRA_CARDS as readonly string[]).includes(card))) {
    return '? and the break card are added for you.';
  }
  if (cards.some((card) => [...card].length > MAX_CARD_LENGTH)) {
    return `Keep each card to ${MAX_CARD_LENGTH} characters or fewer, such as XXL or 100.`;
  }
  if (new Set(cards).size !== cards.length) return 'Each card can only be used once.';
}

export const cardsSchema = z
  .array(z.string().max(100))
  .max(100)
  .refine((cards) => !cardsProblem(cards));

/** The number a card stands for, or null if it is not a number (such as M or ?). */
export function cardNumber(card: string) {
  if (card === '½') return 0.5;
  return /^\d+(\.\d+)?$/.test(card) ? Number(card) : null;
}

/** Whether every card is a number, so that votes can be averaged and estimates added up. */
export const isNumeric = (cards: readonly string[]) =>
  cards.every((card) => cardNumber(card) !== null);

/**
 * A short summary of revealed votes: "Everyone chose 5", or for numeric
 * cards the average ("Average 4.3"), and for others the most common card
 * ("Most common: M and L").
 */
export function summariseVotes(votes: readonly string[], cards: readonly string[]) {
  if (votes.length > 1 && votes.every((vote) => vote === votes[0])) {
    return `Everyone chose ${votes[0]}`;
  }
  if (isNumeric(cards)) {
    const numbers = votes.flatMap((vote) => cardNumber(vote) ?? []);
    if (numbers.length === 0) return 'No numeric votes';
    const average = numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
    return `Average ${Number(average.toFixed(1))}`;
  }
  const counts = new Map<string, number>();
  for (const vote of votes) {
    if (cards.includes(vote)) counts.set(vote, (counts.get(vote) ?? 0) + 1);
  }
  if (counts.size === 0) return 'No votes to count';
  const most = Math.max(...counts.values());
  // Listed in the order of the cards, so that "S and M" never reads "M and S".
  const common = cards.filter((card) => counts.get(card) === most);
  const list =
    common.length === 1
      ? common[0]
      : `${common.slice(0, -1).join(', ')} and ${common[common.length - 1]}`;
  return `Most common: ${list}`;
}

/**
 * The card to suggest as the estimate once votes are revealed: the one nearest
 * the median vote. `?` and the break card are ignored. With numeric cards the
 * median is of the numbers; with any other cards (T-shirt sizes, words) it is
 * of the cards' places in the deck. Halfway between two cards, the higher one.
 * Null if nobody voted with a card of the deck.
 */
export function suggestEstimate(votes: readonly string[], cards: readonly string[]) {
  const numeric = isNumeric(cards);
  const place = (card: string, index: number) => (numeric ? cardNumber(card)! : index);
  const places = votes
    .flatMap((vote) => (cards.includes(vote) ? [place(vote, cards.indexOf(vote))] : []))
    .sort((a, b) => a - b);
  if (places.length === 0) return null;
  const middle = places.length >> 1;
  const median =
    places.length % 2 === 1 ? places[middle]! : (places[middle - 1]! + places[middle]!) / 2;
  let best: string | null = null;
  let bestGap = Infinity;
  let bestPlace = -Infinity;
  cards.forEach((card, index) => {
    const here = place(card, index);
    const gap = Math.abs(here - median);
    if (gap < bestGap || (gap === bestGap && here > bestPlace)) {
      best = card;
      bestGap = gap;
      bestPlace = here;
    }
  });
  return best as string | null;
}

export const renameSessionSchema = z.object({ name: z.string().trim().min(1).max(100) });
export const createSessionSchema = renameSessionSchema.extend({ cards: cardsSchema.optional() });
export const changeCardsSchema = z.object({ cards: cardsSchema });
/** The longest description a typed-in story can have. */
export const MAX_DESCRIPTION_LENGTH = 20_000;
const descriptionSchema = z.string().trim().max(MAX_DESCRIPTION_LENGTH);
export const addStorySchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: descriptionSchema.optional(),
});
/** The most stories that can be added in one go. */
export const MAX_BULK_STORIES = 100;
/** One title per entry; the server drops blank ones and checks the rest. */
export const addStoriesSchema = z.object({ titles: z.array(z.string().max(1000)).max(1000) });
export const renameStorySchema = z.object({ title: addStorySchema.shape.title });
/** Moves a story one place up or down, or in front of another story (null: to the end). */
export const moveStorySchema = z.union([
  z.object({ direction: z.enum(['up', 'down']) }),
  z.object({ beforeId: z.uuid().nullable() }),
]);
export const describeStorySchema = z.object({ description: descriptionSchema });
export const selectStorySchema = z.object({ storyId: z.uuid() });
// Which cards are allowed depends on the session, so the server checks that.
export const voteSchema = z.object({ value: z.string().min(1).max(MAX_CARD_LENGTH * 2) });
export const estimateSchema = voteSchema;
export const facilitatedSchema = z.object({ facilitated: z.boolean() });
export const facilitatorSchema = z.object({ userId: z.uuid() });
export const facilitatorVotesSchema = z.object({ votes: z.boolean() });
/** Whether someone in a planning session votes, or only watches. Everyone votes until they choose otherwise. */
export const PLANNING_ROLES = ['voter', 'observer'] as const;
export type PlanningRole = (typeof PLANNING_ROLES)[number];
/** Sets your own role, or with `personId` (a member's user id or a guest's id) someone else's, which only the host can. */
export const planningRoleSchema = z.object({ role: z.enum(PLANNING_ROLES), personId: z.uuid().optional() });

export const joinAsGuestSchema = z.object({ name: z.string().trim().min(1).max(40) });
export const guestLinksAllowedSchema = z.object({ allowed: z.boolean() });

/** How long someone who joined by a guest link stays in the session. */
export const GUEST_HOURS = 24;

/**
 * How many days a guest link can be chosen to work for, when it is turned on
 * or replaced. Without one, it works until it is turned off or replaced.
 */
export const GUEST_LINK_EXPIRIES = [1, 7, 30] as const;
export const guestLinkSchema = z.object({ expiresInDays: z.literal(GUEST_LINK_EXPIRIES).optional() });

/** The kinds of meeting a guest link can open. */
export const GUEST_MEETING_KINDS = [
  'planning',
  'retrospective',
  'refinement',
  'health-check',
  'sprint-review',
  'confidence-vote',
] as const;
export type GuestMeetingKind = (typeof GUEST_MEETING_KINDS)[number];

/**
 * What a retrospective, refinement meeting or health check says about guests,
 * besides its own state, as planning poker's does in `PlanningState`.
 */
export type MeetingGuestState = {
  /**
   * For a guest, their own id, as it appears in `participants` and among the
   * answers; null for a member, who is known by their user id.
   */
  guestId: string | null;
  /** Whether the viewer joined by the guest link rather than being a member. */
  viewerIsGuest: boolean;
  /** Whether the viewer may turn the guest link on and off: whoever started the meeting, an owner or an admin. */
  canManageGuests: boolean;
  /** Whether the organisation lets meetings have guest links. */
  guestLinksAllowed: boolean;
  /** The secret in the guest link, only for those who can manage it; null while it is off. */
  guestLink: string | null;
  /** When the guest link stops working, for those who can manage it; null if it works until it is turned off. */
  guestLinkExpiresAt: string | null;
  /** The ids of the guests among the people in the state (`participants`, and anyone who answered). */
  guestIds: string[];
};

/** What the page for a guest link shows before the guest has given a name. */
export type GuestLinkInfo = {
  /** The kind of meeting the link opens. `sessionName` and `joined` are about that meeting. */
  kind: GuestMeetingKind;
  sessionName: string;
  organisationName: string;
  /** Whether this browser already joined the session, and so can go straight in. */
  joined: { sessionId: string } | null;
};

export type PlanningSessionSummary = {
  id: string;
  name: string;
  createdAt: string;
  archivedAt: string | null;
  /** The team the session belongs to; null for the whole organisation. */
  teamId: string | null;
  /** For a session started as async: when it ends, and when it was revealed. Both null for a live one. */
  asyncEndsAt: string | null;
  asyncRevealedAt: string | null;
};

/** What the lists of meetings say about one that was started as async. */
export type AsyncListed = { asyncEndsAt: string | null; asyncRevealedAt: string | null };

/** A team's short key: 2 to 10 capital letters or digits, such as WEB. */
const teamKeySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,10}$/);
export const teamSchema = z.object({
  name: z.string().trim().min(1).max(60),
  key: teamKeySchema.nullish(),
});
export const teamMemberSchema = z.object({ role: z.enum(['member', 'admin']).default('member') });
/** Which team a meeting belongs to: a team's id, or null for the whole organisation. */
export const meetingTeamSchema = z.object({ teamId: z.uuid().nullable() });
/** Whether a team meeting is restricted to members of its team. */
export const meetingPrivacySchema = z.object({ isPrivate: z.boolean() });

export type Team = {
  id: string;
  name: string;
  key: string | null;
  members: { userId: string; name: string; role: 'member' | 'admin' }[];
  /** Whether the viewer can rename or delete the team and make team admins. */
  canManage: boolean;
  /** Whether the viewer can add and remove the team's members. */
  canManageMembers: boolean;
  /** Whether the viewer can change the team's own settings: an owner, an admin or a team admin. */
  canManageSettings: boolean;
};

export type TeamsInfo = {
  teams: Team[];
  /** The team a new meeting should start in: the one last used, else the person's only team. */
  defaultTeamId: string | null;
};

/**
 * The close code the server ends a session's WebSocket with when the session
 * has been deleted, so the page can say so rather than just lose it.
 */
export const SESSION_DELETED_CLOSE_CODE = 4004;

/** Everything one person sees in a planning poker session. */
export type PlanningState = {
  id: string;
  name: string;
  /** An archived session is read-only until it is restored. */
  archived: boolean;
  /** Whether the viewer may delete the session: its creator, an owner or an admin. */
  canDelete: boolean;
  /** The session's cards, without the ? and break cards that every session has. */
  cards: string[];
  /** Whether only the facilitator can reveal votes, vote again, save estimates and move on. */
  facilitated: boolean;
  /** Who the facilitator is, or null if they have left the organisation. */
  facilitatorId: string | null;
  /** Whether the facilitator votes too. Only applies while the session is facilitated. */
  facilitatorVotes: boolean;
  /** Whether the viewer may run the session: anyone if it is not facilitated, else the facilitator. */
  canFacilitate: boolean;
  /** Whether the viewer is an owner or admin who is not the facilitator, and so may take over. */
  canTakeOver: boolean;
  /** People who have the session open right now. `guest` marks those who joined by the guest link. */
  participants: { userId: string; name: string; guest: boolean }[];
  /**
   * Those who watch without voting, by the ids used in `participants`, whether
   * they are here now or not: they are not waited for and cannot vote. A host
   * who chose not to vote is among them while the session is facilitated.
   */
  observers: string[];
  /** The viewer's id, as it appears in `participants` and `votes`. A guest's is not a user id. */
  viewerId: string;
  /** Whether the viewer joined by the guest link rather than being a member. */
  viewerIsGuest: boolean;
  /** Set for a session that was started as async; null for a live one. */
  async: PlanningAsyncState | null;
  /** Whether the viewer may turn the guest link on and off: the creator, an owner or an admin. */
  canManageGuests: boolean;
  /** Whether the organisation lets sessions have guest links. */
  guestLinksAllowed: boolean;
  /** The secret in the guest link, only for those who can manage it; null while it is off. */
  guestLink: string | null;
  /** When the guest link stops working, for those who can manage it; null if it works until it is turned off. */
  guestLinkExpiresAt: string | null;
  stories: {
    id: string;
    title: string;
    estimate: string | null;
    /** The tracker a story was imported from, or null if it was typed in. */
    source: TrackerProvider | null;
    /** For a story imported from a tracker: its key there (e.g. WEB-12) and a link to it. */
    externalKey: string | null;
    externalUrl: string | null;
    /** When the estimate reached the tracker; null if it has not (or there is no estimate). */
    estimateSentAt: string | null;
    /** What the tracker said when the last attempt to send the estimate failed, if it did. */
    estimateError: string | null;
  }[];
  /**
   * The trackers this organisation sends agreed estimates to, and whether that
   * happens as soon as an estimate is saved or when someone chooses to.
   */
  estimateWriteBack: Partial<Record<TrackerProvider, 'manual' | 'automatic'>>;
  /** Whether the viewer may send estimates to the trackers: whoever may save them. */
  canSendEstimates: boolean;
  /** The story being estimated, if any. */
  currentStoryId: string | null;
  /** What is known about the story being estimated, beyond its title. */
  currentStoryDetails: StoryDetails | null;
  /** Whether the votes on the current story have been revealed. */
  revealed: boolean;
  /**
   * Votes on the current story. Until they are revealed, `value` is null for
   * everyone's vote except your own.
   */
  votes: { userId: string; name: string; guest: boolean; value: string | null }[];
  /** Sprint confidence vote (Fist of Five) attached to this planning session, if started. */
  confidenceVote: ConfidenceVotePreview | null;
};

/**
 * A story's description and, for an imported story, what the tracker says
 * about it. Only sent for the story being estimated, to keep updates small.
 */
export type StoryDetails = {
  /** Markdown. Jira's own format is turned into Markdown when it is imported. */
  description: string | null;
  /** Jira's issue type, such as Bug or Story. Linear has none. */
  issueType: string | null;
  status: string | null;
  labels: string[];
  assignee: string | null;
  /** When the details were last fetched from the tracker; null for a typed-in story. */
  refreshedAt: string | null;
};

/** What refreshing stories from their trackers found. */
export type RefreshResult = {
  /** How many stories were brought up to date. */
  updated: number;
  /** Keys of issues the tracker no longer has, or no longer lets the connection see. */
  missing: string[];
  /** Trackers that could not be reached or have stopped accepting the connection. */
  failed: { provider: TrackerProvider; message: string }[];
};

// ── Issue trackers ──────────────────────────────────────────────────────────

/** The issue trackers stories can be imported from. */
export const TRACKERS = ['jira', 'linear', 'github', 'azure', 'gitlab'] as const;
export type TrackerProvider = (typeof TRACKERS)[number];

export const trackerNames: Record<TrackerProvider, string> = {
  jira: 'Jira',
  linear: 'Linear',
  github: 'GitHub',
  azure: 'Azure DevOps',
  gitlab: 'GitLab',
};

/** The two kinds of Jira: Atlassian's hosted one, and one a company runs itself. */
export const JIRA_DEPLOYMENTS = ['cloud', 'datacenter'] as const;
export type JiraDeployment = (typeof JIRA_DEPLOYMENTS)[number];

export const jiraDeploymentNames: Record<JiraDeployment, string> = {
  cloud: 'Jira Cloud',
  datacenter: 'Jira Data Center',
};

export const connectJiraSchema = z.object({
  /** Cloud: an address such as yourcompany.atlassian.net. Data Center: its base URL. */
  siteUrl: z.string().trim().min(1).max(200),
  /** Jira Cloud only: the account the API token belongs to. */
  email: z.email().max(200).optional(),
  /** An API token for Cloud, a personal access token for Data Center. */
  token: z.string().trim().min(1).max(500),
  /** Left out, it is Jira Cloud, as before Data Center was supported. */
  deployment: z.enum(JIRA_DEPLOYMENTS).default('cloud'),
});

export const connectLinearSchema = z.object({
  token: z.string().trim().min(1).max(500),
});

/** A GitHub personal access token: the way to connect when the operator has not set up a GitHub App. */
export const connectGitHubSchema = z.object({
  token: z.string().trim().min(1).max(500),
});

/**
 * GitLab.com or a self-managed GitLab instance with a personal or group access
 * token. Leaving `siteUrl` empty connects to https://gitlab.com.
 */
export const connectGitLabSchema = z.object({
  siteUrl: z.string().trim().max(200).optional(),
  token: z.string().trim().min(1).max(500),
});

/**
 * Azure DevOps Services with a personal access token, the way to connect when
 * the operator has not set up the Microsoft app. `organization` is its name
 * or address (dev.azure.com/acme or acme.visualstudio.com). Without
 * `project`, the whole organisation is connected, which takes a Project
 * Collection Administrator; with one, only that project, which takes one of
 * its Project Administrators.
 */
export const connectAzureDevOpsSchema = z.object({
  organization: z.string().trim().min(1).max(200),
  project: z.string().trim().max(200).optional(),
  token: z.string().trim().min(1).max(500),
});

/** What an Azure DevOps sign-in can connect in one organisation: all of it (`all`), or these projects. */
export type AzureDevOpsChoices = { all: boolean; projects: TrackerProject[] };

/** Finishes connecting Azure DevOps after signing in: the organisation, and a project or (null) all of them. */
export const chooseAzureDevOpsSchema = z.object({
  pending: z.string().min(1).max(100),
  organization: z.string().min(1).max(100),
  projectId: z.string().min(1).max(100).nullable(),
});

/** A number field of an Azure DevOps organisation's work items, which agreed estimates can be written to. */
export type AzureEstimateField = { referenceName: string; name: string };

/** Chooses the field estimates go to in Azure DevOps, or (null) the one each project's process has. */
export const azureEstimateFieldSchema = z.object({ field: z.string().trim().min(1).max(200).nullable() });

export const importStoriesSchema = z.object({
  provider: z.enum(TRACKERS),
  issueIds: z.array(z.string().min(1).max(100)).min(1).max(50),
});

/**
 * Whether agreed estimates are written back to the tracker's issues: not at
 * all, only when someone chooses to send them, or as soon as they are saved.
 */
export const ESTIMATE_WRITE_BACK = ['off', 'manual', 'automatic'] as const;
export type EstimateWriteBack = (typeof ESTIMATE_WRITE_BACK)[number];

export const estimateWriteBackSchema = z.object({ mode: z.enum(ESTIMATE_WRITE_BACK) });

/** What came of sending estimates to the trackers. */
export type SendEstimatesResult = { sent: number; failed: number };

/** A tracker an organisation has connected. Never includes the stored token. */
export type TrackerConnection = { provider: TrackerProvider; label: string };

/** How a connected tracker is set to receive estimates. */
export type TrackerWriteBack = {
  provider: TrackerProvider;
  /** Pasted in as a token, or connected with OAuth. */
  method: 'token' | 'oauth';
  mode: EstimateWriteBack;
  /**
   * Whether the connection can be told to write. A token connection can (it
   * only works if the token has write access); one made with OAuth can once
   * it was connected with write access.
   */
  canWrite: boolean;
  /** GitHub only: the Projects number field estimates go to; null while they go to an `estimate: N` label. */
  estimateField?: GitHubEstimateField | null;
  /** Azure DevOps only: the field estimates go to; null while it is the one each project's process has. */
  azureEstimateField?: AzureEstimateField | null;
};

/** A number field of a GitHub project (Projects), which agreed estimates can be written to. */
export type GitHubEstimateField = { projectId: string; projectTitle: string; fieldId: string; fieldName: string };

/** Chooses the GitHub project and number field estimates go to, or (null) an `estimate: N` label instead. */
export const githubEstimateFieldSchema = z.object({
  field: z
    .object({ projectId: z.string().trim().min(1).max(100), fieldId: z.string().trim().min(1).max(100) })
    .nullable(),
});

/** Starting to connect with OAuth. `write` also asks for the access to change issues, which sending estimates needs. */
export const startOAuthSchema = z.object({ write: z.boolean().optional() });

/** What the connect forms may offer, which depends on the edition. */
export type TrackerOptions = {
  jiraDataCenter: boolean;
  /** The trackers the operator has registered an OAuth app for, so "Connect with" can be offered. */
  oauth: TrackerProvider[];
};

/** A Jira Cloud site an Atlassian sign-in can reach, to choose between when there is more than one. */
export type JiraSite = { id: string; name: string; url: string };

/** What the Settings page is told when someone comes back from a tracker's consent screen. */
export type TrackerOAuthOutcome =
  | 'connected'
  | 'cancelled'
  | 'failed'
  | 'not_admin'
  | 'no_site'
  | 'choose_site'
  /** GitHub only: someone who cannot install apps asked their organisation's owners to, who have not yet. */
  | 'install_requested'
  /** GitHub only: the app is installed where they can see it, but on an account they are not an owner of. */
  | 'not_github_owner'
  /** GitHub only: back from installing the app without what ties it to this sign-in, so connect again to finish. */
  | 'github_installed';

export const chooseJiraSiteSchema = z.object({
  /** Which pending sign-in this is for, as the callback handed it back. */
  pending: z.string().min(1).max(100),
  cloudId: z.string().min(1).max(100),
});

/** Somewhere issues live in a tracker: a Jira project or a Linear team. */
export type TrackerProject = { id: string; name: string };

export type TrackerIssue = { id: string; key: string; title: string; url: string };

/**
 * What the story import picker narrows a project's or team's open issues down
 * by. Each is optional, and those given all apply.
 */
export type TrackerIssueFilter = {
  /** Text in the title, or an issue's key (PAY-214) or number (214). */
  search?: string;
  /** A sprint or cycle, by id, or 'backlog' for issues in no current or coming one. */
  sprint?: string;
  /** A status, by the tracker's id for it. */
  status?: string;
  /** Jira only: more JQL that the issues must match, within the project. */
  jql?: string;
  /** GitHub and GitLab: a label the issues must have. */
  label?: string;
  /** GitHub and GitLab: closed issues instead of open ones. */
  state?: 'open' | 'closed';
  /** GitLab only: an iteration, by id, or 'backlog' for issues in no iteration. */
  iteration?: string;
  /** Azure DevOps only: an area path the work items must be in or under. */
  area?: string;
  /** Azure DevOps only: more WIQL that the work items must match, within the project. */
  wiql?: string;
};

/** A status issues can be in, as the tracker names it. */
export type TrackerStatus = { id: string; name: string };

/** What the import picker offers to filter a project's or team's issues by. */
export type TrackerIssueFilterOptions = {
  /** The current and the next sprint or cycle; null when there is neither. */
  sprints: {
    current: { id: string; name: string } | null;
    next: { id: string; name: string } | null;
  } | null;
  /** The statuses of unfinished issues. */
  statuses: TrackerStatus[];
  /** GitHub and GitLab: the project's or repository's open milestones, and its labels. */
  milestones?: { id: string; name: string }[];
  /** GitLab only: open iterations (Premium/Ultimate; omitted or empty on Free). */
  iterations?: { id: string; name: string }[];
  labels?: string[];
  /** Azure DevOps only: the project's area paths. */
  areas?: string[];
};

/** An issue with everything a story copies from it. */
export type TrackerIssueDetails = TrackerIssue &
  Omit<StoryDetails, 'refreshedAt'>;

// ── Sending stories back to their trackers ──────────────────────────────────

/**
 * What of a story can be sent to its issue: the title, description and
 * labels, and in refinement the acceptance criteria (a checklist section of
 * the description) and the notes (a comment on the issue).
 */
export const STORY_SYNC_FIELDS = ['title', 'description', 'labels', 'criteria', 'notes'] as const;
export type StorySyncField = (typeof STORY_SYNC_FIELDS)[number];

/** A story a refinement Split listed, and the issue made for it in a tracker, if one has been. */
export type SplitIssue = {
  title: string;
  /** The tracker the issue was created in, its key and a link to it; null until it is created. */
  source: TrackerProvider | null;
  externalKey: string | null;
  externalUrl: string | null;
  /** Why creating it failed the last time, if it did. */
  error: string | null;
  /** Whether it is being created right now. */
  creating: boolean;
};

/** Where a story stands with its tracker: what is waiting to be sent, and how the last attempt went. */
export type StorySync = {
  /** The tracker and issue the story is linked to; null for a typed-in story that has not been created in one. */
  source: TrackerProvider | null;
  externalKey: string | null;
  externalUrl: string | null;
  /** What was changed here since the issue was last read or sent to, and so would be sent. */
  unsent: StorySyncField[];
  /** When changes last reached the tracker, or the issue was created. */
  sentAt: string | null;
  /** Why the last attempt to send or create failed: what changed in the tracker, or what it said. */
  error: string | null;
  /** Whether a send, or creating the issue, is under way right now. */
  busy: boolean;
  /** Whether the viewer may send and create: anyone, or only the host in a hosted meeting. */
  canSend: boolean;
  /**
   * The trackers connected with write access, which changes can be sent to
   * and issues created in, with where a new issue goes unless the request
   * says otherwise: the team's tracker default, else the organisation's.
   */
  targets: RetroSendTarget[];
  /** Refinement: the stories a Split listed, with their issues. Empty otherwise. */
  splits: SplitIssue[];
};

/**
 * Creates a typed-in story, or a Split's stories, in a tracker. The project
 * (Jira) or team (Linear), and Jira's issue type, default to the team's
 * tracker default, else the organisation's.
 */
export const createInTrackerSchema = z.object({
  provider: z.enum(TRACKERS),
  projectId: z.string().trim().min(1).max(200).optional(),
  issueTypeId: z.string().trim().min(1).max(100).optional(),
});

/** The most labels a story can have. */
export const MAX_STORY_LABELS = 50;

/** Replaces a story's labels. A Linear label has to be one the issue's team has. */
export const storyLabelsSchema = z.object({
  labels: z.array(z.string().trim().min(1).max(255)).max(MAX_STORY_LABELS),
});

/** The labels a story can be given: a Linear team's own, or Jira's, where others can be typed in too. */
export type StoryLabelChoices = { provider: TrackerProvider; labels: string[]; freeText: boolean };

// ── Passwords ───────────────────────────────────────────────────────────────

/**
 * How long a password someone chooses may be, when they sign up or set a new
 * one. A password chosen before the rule was 12 keeps working.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

// ── Signing in with Microsoft and Google ────────────────────────────────────

/** Protocols supported for custom single sign-on providers. Leaves room for SAML 2.0 alongside OIDC. */
export const SSO_PROTOCOLS = ['oidc', 'saml'] as const;
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number];

/** A custom single sign-on provider offered by this instance, as the sign-in pages need to show it. */
export type SsoProvider = {
  /** Identifier used in sign-in routes and callbacks (e.g. 'oidc'). */
  id: string;
  protocol: SsoProtocol;
  /** Display name shown on the sign-in button (e.g. 'Keycloak', 'Authentik', 'Okta', 'SSO'). */
  name: string;
};

/** The providers people can sign in with, besides a password. */
export const SIGN_IN_PROVIDERS = ['microsoft', 'google'] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

export const signInProviderNames: Record<SignInProvider, string> = {
  microsoft: 'Microsoft',
  google: 'Google',
};

/** What an organisation's people sign in with: a Microsoft Entra tenant or a Google Workspace. */
export const signInDirectoryNames: Record<SignInProvider, string> = {
  microsoft: 'Microsoft Entra ID',
  google: 'Google Workspace',
};

/**
 * An organisation's link to its Microsoft Entra tenant or Google Workspace.
 * Everyone with an address at one of its domains signs in with that provider.
 */
export type SignInConnection = {
  provider: SignInProvider;
  /** The tenant's or Workspace's name. */
  label: string;
  domains: string[];
};

export const signInMethodSchema = z.object({ email: z.email().max(320) });

/** How someone signs in: with a provider, or (`null`) with a password. */
export type SignInMethod = { provider: SignInProvider | null };

/** Someone in a connected Microsoft Entra tenant or Google Workspace. */
export type DirectoryPerson = { name: string; email: string };

/**
 * The people an admin fetched from their directory, to choose whom to add to
 * the organisation. `member` marks those who are in it already.
 */
export type DirectoryImport = {
  provider: SignInProvider;
  people: (DirectoryPerson & { member: boolean })[];
};

export const importPeopleSchema = z.object({
  emails: z.array(z.email().max(320)).min(1).max(5000),
});

export * from './retrospectives.ts';
export * from './refinement.ts';
export * from './capacity.ts';
export * from './health-checks.ts';
export * from './standups.ts';
export * from './team-settings.ts';
export * from './timers.ts';

// ── Instance settings ───────────────────────────────────────────────────────

/**
 * What an instance administrator can set in the app. Each is named like the
 * environment variable that sets the same thing, which wins if both are set.
 */
export const INSTANCE_SETTINGS = {
  EMAIL_FROM: { secret: false },
  RESEND_API_KEY: { secret: true },
  SMTP_URL: { secret: true },
  MICROSOFT_CLIENT_ID: { secret: false },
  MICROSOFT_CLIENT_SECRET: { secret: true },
  GOOGLE_CLIENT_ID: { secret: false },
  GOOGLE_CLIENT_SECRET: { secret: true },
  OIDC_ISSUER_URL: { secret: false },
  OIDC_CLIENT_ID: { secret: false },
  OIDC_CLIENT_SECRET: { secret: true },
  OIDC_DISPLAY_NAME: { secret: false },
  OIDC_SCOPES: { secret: false },
  OIDC_ALLOWED_DOMAINS: { secret: false },
  DISABLE_PASSWORD_SIGN_IN: { secret: false },
  LINEAR_CLIENT_ID: { secret: false },
  LINEAR_CLIENT_SECRET: { secret: true },
  JIRA_CLIENT_ID: { secret: false },
  JIRA_CLIENT_SECRET: { secret: true },
  GITHUB_APP_ID: { secret: false },
  GITHUB_APP_SLUG: { secret: false },
  GITHUB_APP_PRIVATE_KEY: { secret: true },
  GITHUB_CLIENT_ID: { secret: false },
  GITHUB_CLIENT_SECRET: { secret: true },
  GITLAB_BASE_URL: { secret: false },
  GITLAB_CLIENT_ID: { secret: false },
  GITLAB_CLIENT_SECRET: { secret: true },
  NOTION_CLIENT_ID: { secret: false },
  NOTION_CLIENT_SECRET: { secret: true },
  SLACK_SIGNING_SECRET: { secret: true },
  SLACK_BOT_TOKEN: { secret: true },
  TEAMS_BOT_APP_ID: { secret: false },
  TEAMS_BOT_APP_PASSWORD: { secret: true },
  TEAMS_BOT_TENANT_ID: { secret: false },
} as const;
export type InstanceSettingKey = keyof typeof INSTANCE_SETTINGS;

/**
 * One setting as an instance administrator sees it. A secret's value is never
 * sent: only that it is set, and its last four characters.
 */
export type InstanceSettingState = {
  /** Where the value in use comes from: the server's environment, the app, or nowhere. */
  source: 'environment' | 'app' | null;
  /** The value, for a setting that is not a secret. */
  value?: string;
  last4?: string;
};

export type InstanceSettingsView = {
  settings: Record<InstanceSettingKey, InstanceSettingState>;
  /** The address people open in their browser, which is set in the environment. */
  publicUrl: string;
  /** What to enter as the redirect URL when registering an app with each provider. */
  redirectUrls: {
    microsoft: string[];
    google: string[];
    /** Callback URL for the generic OpenID Connect (OIDC) provider. */
    oidc: string[];
    linear: string[];
    jira: string[];
    /** The GitHub App's callback URL, which is its setup URL too. */
    github: string[];
    /** Azure DevOps signs in with the Microsoft app, which needs this redirect URL as well. */
    azure: string[];
    gitlab: string[];
    notion: string[];
  };
  /** Webhook/messaging endpoints to enter when registering optional Slack and Microsoft Teams bot apps. */
  botEndpoints: {
    slackCommands: string;
    slackInteractions: string;
    teamsMessages: string;
  };
};

// ── Webhooks ────────────────────────────────────────────────────────────────

/** What a webhook can be told about, and how each event is named in the app. */
export const WEBHOOK_EVENTS = {
  'meeting.created': 'A meeting is started',
  'meeting.archived': 'A meeting is archived',
  'meeting.revealed': 'An async meeting is revealed, at its end time or earlier',
  'estimate.agreed': 'An estimate is agreed in planning poker',
  'action_item.created': 'An action item is added in a retrospective or health check',
  'refinement.outcome_recorded': 'A story’s outcome is recorded in refinement',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
export const webhookEvents = Object.keys(WEBHOOK_EVENTS) as [WebhookEvent, ...WebhookEvent[]];

/** The kinds of meeting that the meeting events are about. */
export const WEBHOOK_MEETING_TYPES = ['planning', 'retrospective', 'refinement', 'health_check', 'sprint_review'] as const;
export type WebhookMeetingType = (typeof WEBHOOK_MEETING_TYPES)[number];

/** What owners and admins send to make or change a webhook. */
export const webhookSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  events: z.array(z.enum(webhookEvents)).min(1).max(webhookEvents.length),
  enabled: z.boolean().default(true),
});

/** A webhook as owners and admins see it. The signing secret is never part of it. */
export type WebhookView = {
  id: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  /** The start of the signing secret, so that it can be recognised. */
  secretHint: string;
  /** When deliveries started failing, if the latest one failed. */
  failingSince: string | null;
  /** Why OpenSCRUM turned the webhook off, if it did. */
  disabledReason: string | null;
  createdAt: string;
};

/** One line of a webhook's delivery log. */
export type WebhookDeliveryView = {
  id: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  responseCode: number | null;
  error: string | null;
  /** When it was last tried, or when it was made if it has not been tried yet. */
  at: string;
  /** When the next try is due, while it is pending. */
  nextAttemptAt: string | null;
};

/** What an instance webhook can be told about: new organisations and accounts, never meetings. */
export const INSTANCE_WEBHOOK_EVENTS = {
  'organisation.created': 'An organisation is created',
  'user.signed_up': 'Someone signs up, once their address is confirmed where that is asked for',
  'errors.spike': 'Many errors are recorded within a few minutes',
} as const;
export type InstanceWebhookEvent = keyof typeof INSTANCE_WEBHOOK_EVENTS;
export const instanceWebhookEvents = Object.keys(INSTANCE_WEBHOOK_EVENTS) as [
  InstanceWebhookEvent,
  ...InstanceWebhookEvent[],
];

/** How an organisation came to be: in the setup wizard of a self-hosted install, or by someone who signed up to the hosted service. */
export type OrganisationCreationMethod = 'setup' | 'sign_up';
/** How someone's account was made. `invitation` is an account made to accept one, whichever way they sign in. */
export type SignUpMethod = 'password' | 'microsoft' | 'google' | 'oidc' | 'invitation' | 'import';

/** What instance administrators send to make or change an instance webhook. */
export const instanceWebhookSchema = webhookSchema.extend({
  events: z.array(z.enum(instanceWebhookEvents)).min(1).max(instanceWebhookEvents.length),
});

/** An instance webhook as instance administrators see it. */
export type InstanceWebhookView = Omit<WebhookView, 'events'> & { events: InstanceWebhookEvent[] };

// ── Operator dashboard ──────────────────────────────────────────────────────

// What an instance administrator sees of how the install is used and how it is
// doing. Counts and aggregates only: nothing here is meeting content, and
// nothing describes one person's activity.

/** The headline figures, in the order the dashboard shows them. */
export const OPERATOR_METRICS = [
  'organisations',
  'people',
  'signUps',
  'activeOrganisations',
  'meetings',
] as const;
export type OperatorMetric = (typeof OPERATOR_METRICS)[number];

/** The kinds of meeting the dashboard counts. Add stand-ups here once their table exists. */
export const OPERATOR_MEETING_TYPES = ['planning', 'refinement', 'retrospective', 'health-check'] as const;
export type OperatorMeetingType = (typeof OPERATOR_MEETING_TYPES)[number];

/** One headline figure for the last 7 days, the last 30 days and all time, each with its trend. */
export type OperatorHeadline = {
  metric: OperatorMetric;
  last7Days: number;
  last30Days: number;
  allTime: number;
  /** Per day for the last 7 and 30 days, and per week over the last 12 weeks for all time. */
  trend: { last7Days: number[]; last30Days: number[]; allTime: number[] };
};

/** How many organisations use a feature. */
export type OperatorFeature = { id: string; label: string; organisations: number };

export type OperatorJobRun = {
  name: string;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  error: string | null;
};

export type OperatorOverview = {
  /** When the figures were worked out; they are kept for a few minutes. */
  generatedAt: string;
  /** Whether this is the hosted service, which also has the funnel and the organisations list. */
  multiTenant: boolean;
  headline: OperatorHeadline[];
  /** The first day (YYYY-MM-DD, a Monday) of each of the last 12 weeks, oldest first. */
  weeks: string[];
  /** Meetings held in each of those weeks, by type. */
  meetingsByType: { type: OperatorMeetingType; counts: number[] }[];
  organisationCount: number;
  features: OperatorFeature[];
  health: {
    email: {
      provider: 'resend' | 'smtp' | null;
      sender: string | null;
      /** The last time an email was sent or refused since this server started. */
      lastSentAt: string | null;
      lastError: { at: string; message: string } | null;
    };
    /** The latest run of every job that has run. */
    jobs: OperatorJobRun[];
    webhooks: { failing: number; turnedOff: number };
    trackersToReconnect: number;
    databaseBytes: number;
    version: string | null;
    realtime: { mode: 'memory' | 'postgres'; instances: number | null };
  };
};

export const OPERATOR_FUNNEL_PERIODS = ['7', '30', '90', 'all'] as const;
export type OperatorFunnelPeriod = (typeof OPERATOR_FUNNEL_PERIODS)[number];

/** What became of the people who signed up in a period, step by step. */
export type OperatorFunnel = {
  period: OperatorFunnelPeriod;
  steps: { id: string; label: string; count: number }[];
};

export const OPERATOR_ORGANISATION_SORTS = ['name', 'createdAt', 'members', 'lastMeetingAt'] as const;
export type OperatorOrganisationSort = (typeof OPERATOR_ORGANISATION_SORTS)[number];

/** One page of the hosted service's organisations: names and counts, nothing about their meetings. */
export type OperatorOrganisations = {
  total: number;
  page: number;
  pageSize: number;
  rows: { name: string; createdAt: string; members: number; lastMeetingAt: string | null }[];
};

/** How many days of errors the operator dashboard shows. */
export const OPERATOR_ERROR_DAYS = 7;

/**
 * The errors of the last OPERATOR_ERROR_DAYS days with the same source and
 * message, newest first. The route, method, release and stack are the latest one's.
 */
export type OperatorErrorGroup = {
  source: 'server' | 'browser';
  message: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  /** A route pattern such as /api/retrospectives/:id, or a page's path; never a query string. */
  route: string | null;
  /** Server errors only. */
  method: string | null;
  release: string;
  stack: string | null;
};

// ── Async meetings ──────────────────────────────────────────────────────────

/** How long an async meeting runs when its starter does not choose an end time. */
export const ASYNC_DEFAULT_HOURS = 24;
/** The furthest ahead an async meeting can end. */
export const ASYNC_MAX_DAYS = 30;
/** How long before the end time people who have not finished are reminded by email. */
export const ASYNC_REMINDER_HOURS = 3;

/** What a request that starts a meeting adds to make it async. The end time is an instant, so it is the same everywhere. */
export const asyncStartSchema = z.object({
  async: z.object({ endsAt: z.iso.datetime({ offset: true }).optional() }).optional(),
});
/** Switches an async meeting to live. A live meeting cannot be switched to async. */
export const asyncModeSchema = z.object({ mode: z.enum(['live', 'async']) });
/** Says whether the viewer has finished writing in an async retrospective. */
export const asyncFinishedSchema = z.object({ finished: z.boolean() });
/** One vote in an async planning session, for any story in it. */
export const asyncVoteSchema = z.object({ storyId: z.uuid(), value: voteSchema.shape.value });
/** One "Do we understand this?" check in async refinement prep, for any story in it. */
export const asyncUnderstandingSchema = z.object({
  storyId: z.uuid(),
  value: z.enum(['up', 'sideways', 'down']),
});

/** How far someone has got in an async meeting: votes on stories, cards written, areas rated, or stories checked. */
export type AsyncProgress = {
  /** Stories voted on (planning poker), cards written (retrospectives), areas rated (health checks), or stories checked (refinement). */
  done: number;
  /** The stories or areas to complete; null in a retrospective, which has no fixed amount. */
  total: number | null;
  /** Everyone has voted on every story, rated every area, checked every story, or said they have finished writing. */
  finished: boolean;
};

/** What a viewer sees of an async meeting. It is also sent once the meeting is revealed, so that its end can still be shown. */
export type AsyncMeetingState = {
  /** When the meeting ends, as an instant. Each person's browser shows it in their own time. */
  endsAt: string;
  /** When everything was revealed, if it has been. The meeting is live from then on. */
  revealedAt: string | null;
  /** Whether the meeting is still running as async: not yet revealed. */
  open: boolean;
  /** The viewer's own progress; null when the viewer is not one of the people it is waiting for. */
  mine: AsyncProgress | null;
  /**
   * How far each person has got, only for those who run the meeting (the
   * facilitator, owners and admins) and only while it is open. Never votes or
   * cards, and always null for health checks to preserve strict anonymity.
   */
  people: ({ userId: string; name: string } & AsyncProgress)[] | null;
  /** Whether the viewer may switch the meeting to live now, revealing everything. */
  canSwitchToLive: boolean;
};

/** The async part of a health check. Never lists who has voted or finished. */
export type HealthCheckAsyncState = AsyncMeetingState & {
  /** How many expected people have rated every area. Never who. */
  completedCount: number;
  /** How many people the health check is waiting for in total. */
  expectedCount: number;
};

/** The async prep part of a refinement meeting. */
export type RefinementAsyncState = AsyncMeetingState & {
  /** The viewer's own "Do we understand this?" checks, by story. Nobody else's are ever sent while prep is open. */
  myChecks: Record<string, 'up' | 'sideways' | 'down'>;
  /** The first story, in order, that the viewer has not checked yet. */
  nextStoryId: string | null;
  /**
   * Once revealed: every story's revealed answers, by story. Stories whose
   * answers were cleared to ask again are left out.
   */
  results: Record<string, { userId: string; name: string; value: 'up' | 'sideways' | 'down' }[]>;
};

/** The async part of a planning poker session. */
export type PlanningAsyncState = AsyncMeetingState & {
  /** The viewer's own votes, by story. Nobody else's are ever sent while it is open. */
  myVotes: Record<string, string>;
  /** The first story, in order, that the viewer has not voted on yet. */
  nextStoryId: string | null;
  /**
   * Once revealed: every story's votes, for the spread of each. Stories whose
   * votes were cleared to vote again are left out.
   */
  results: Record<string, { userId: string; name: string; guest: boolean; value: string }[]>;
  /** How many stories "Accept agreed stories" would save an estimate for; only for those who may. */
  agreed: number;
};

/** What a retrospective says about it being async: set only for one that was started as async. */
export type AsyncRetrospectiveState = RetrospectiveState & { async: AsyncMeetingState | null };

// ── Languages ───────────────────────────────────────────────────────────────

/**
 * The languages OpenSCRUM is translated into, as BCP 47 tags. `en-GB` is the
 * source language that the others are translated from. To add a language, see
 * docs/contributing-translations.md.
 */
export const LOCALES = ['en-GB', 'de'] as const;
export type Locale = (typeof LOCALES)[number];

/** The language used when nobody has chosen one and none of the browser's is offered. */
export const DEFAULT_LOCALE: Locale = 'en-GB';

/** A language someone chose for themselves, as it is stored on their account. */
export const localeSchema = z.enum(LOCALES);

// ── Home ────────────────────────────────────────────────────────────────────

/** The kinds of meeting the home page lists. Capacity plans are not meetings. */
export const HOME_MEETING_TYPES = ['planning', 'refinement', 'retrospective', 'health-check', 'standup', 'sprint-review'] as const;
export type HomeMeetingType = (typeof HOME_MEETING_TYPES)[number];

/** One meeting on the home page. */
export type HomeMeeting = {
  type: HomeMeetingType;
  id: string;
  name: string;
  /** The team it belongs to; null for the whole organisation. */
  teamId: string | null;
  /** When it started: for a stand-up, the day it was last opened. */
  startedAt: string;
  /** A retrospective's step; null for the other kinds. */
  phase: RetroPhase | null;
  /** Whether this meeting is private to members of its team. */
  isPrivate: boolean;
} & AsyncListed;

/** A meeting someone is in right now. */
export type LiveMeeting = HomeMeeting & {
  /** Who has it open, guests included, once each. */
  participants: { userId: string; name: string }[];
  /** Since when someone has had it open. */
  liveSince: string;
};

/**
 * What the home page shows: the meetings someone is in now, longest going
 * first, and the latest of the others, newest first. Both are limited to the
 * viewer's teams and the whole organisation's meetings; someone in no team
 * sees them all.
 */
export type HomeInfo = {
  live: LiveMeeting[];
  recent: HomeMeeting[];
  /** The viewer's teams, which the meetings are limited to. Empty for someone in no team. */
  teamIds: string[];
};

/** The steps of the getting-started checklist an owner or admin sees on the home page. */
export const ONBOARDING_STEPS = ['invite', 'tracker', 'team', 'meeting'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * How far an organisation has got with the getting-started checklist. Each
 * step is worked out from what the organisation already has: someone else in
 * it or invited, a tracker connected, a team, a meeting of any kind.
 */
export type OnboardingInfo = {
  done: Record<OnboardingStep, boolean>;
  /** Whether an owner or admin has put the checklist away for the organisation. */
  dismissed: boolean;
};

// ── Chat notifications ──────────────────────────────────────────────────────

/** Where a team's meetings can be announced. */
export const CHAT_PROVIDERS = ['slack', 'teams'] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];
export const chatProviderNames: Record<ChatProvider, string> = {
  slack: 'Slack',
  teams: 'Microsoft Teams',
};

/** The messages a team can have in its channel, each turned on or off. */
export const CHAT_MESSAGES = ['started', 'closingSoon', 'ended'] as const;
export type ChatMessageKind = (typeof CHAT_MESSAGES)[number];

/**
 * What owners, admins and the team's admins send to connect a channel or
 * change it. The address is needed to connect one, or to change the provider;
 * left out, the one already saved is kept.
 */
export const chatChannelSchema = z.object({
  provider: z.enum(CHAT_PROVIDERS),
  url: z.string().trim().min(1).max(2000).optional(),
  locale: localeSchema,
  messages: z.object({ started: z.boolean(), closingSoon: z.boolean(), ended: z.boolean() }),
});
export type ChatChannelInput = z.infer<typeof chatChannelSchema>;

/** A team's channel as the people who manage it see it. The address is never part of it. */
export type ChatChannelView = {
  provider: ChatProvider;
  /** Enough of the address to recognise it. */
  urlHint: string;
  locale: Locale;
  messages: Record<ChatMessageKind, boolean>;
  /** When messages started failing, if the latest one failed. */
  failingSince: string | null;
  /** Why the latest message failed. */
  lastError: string | null;
};

/** How a test message went. */
export type ChatTestResult = { delivered: boolean; error: string | null };

// ── Two-way chat bots (Slack & Microsoft Teams) ─────────────────────────────

/** Ceremonies that can be launched via `/openscrum start <ceremony>`. */
export const CHAT_BOT_CEREMONIES = ['planning', 'retro', 'refinement', 'standup', 'health-check'] as const;
export type ChatBotCeremony = (typeof CHAT_BOT_CEREMONIES)[number];

/** 24-hour wall-clock time as HH:MM, e.g. 09:30. */
export const standupPromptTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * What owners, admins and the team's admins send to connect or update a
 * team's two-way Slack or Microsoft Teams bot link.
 */
export const chatBotSchema = z.object({
  provider: z.enum(CHAT_PROVIDERS),
  /** Slack channel ID (e.g. C01234567) or Microsoft Teams conversation/channel ID. */
  channelId: z.string().trim().min(1).max(200),
  /** Optional Slack workspace ID (T…) or Microsoft Teams tenant ID. */
  externalTeamId: z.string().trim().max(200).nullish(),
  /** Optional Microsoft Teams Bot Framework serviceUrl (also captured automatically on first bot message). */
  serviceUrl: z.string().trim().max(500).nullish(),
  /** Optional per-team Slack bot token (xoxb-…) overriding the instance token. Leave empty to keep existing. */
  botToken: z.string().trim().min(1).max(500).optional(),
  /** Set to true to remove a saved per-team Slack bot token and fall back to the instance token. */
  clearBotToken: z.boolean().optional(),
  locale: localeSchema,
  /** Specific stand-up for this team's bot, or null to use the team's latest active stand-up. */
  standupId: z.uuid().nullish(),
  /** Optional daily stand-up prompt time (HH:MM in standupPromptTimeZone), or null to disable. */
  standupPromptTime: standupPromptTimeSchema.nullish(),
  standupPromptTimeZone: z.string().trim().min(1).max(100).default('UTC'),
  standupPromptWeekdaysOnly: z.boolean().default(true),
  standupPostSummary: z.boolean().default(true),
  asyncNudges: z.boolean().default(true),
});
export type ChatBotInput = z.infer<typeof chatBotSchema>;

/** A team's two-way chat bot configuration as team managers see it. Secrets are never returned. */
export type ChatBotView = {
  provider: ChatProvider;
  channelId: string;
  externalTeamId: string | null;
  serviceUrl: string | null;
  hasCustomBotToken: boolean;
  botTokenHint: string | null;
  locale: Locale;
  standupId: string | null;
  standupPromptTime: string | null;
  standupPromptTimeZone: string;
  standupPromptWeekdaysOnly: boolean;
  standupPostSummary: boolean;
  asyncNudges: boolean;
  configuredOnInstance: boolean;
};

/** What the team settings page loads for the two-way chat bot section. */
export type ChatBotStatusView = {
  bot: ChatBotView | null;
  /** Which bot apps are configured at the instance level. */
  available: Record<ChatProvider, boolean>;
  /** Active stand-ups belonging to this team that can be linked. */
  standups: { id: string; name: string }[];
};

/** Outcome of manually triggering a stand-up prompt from team settings. */
export type ChatBotPromptResult = { sent: boolean; error: string | null };

// ── Action items ────────────────────────────────────────────────────────────

/**
 * Where an action item is on the team's list: open until it is done or
 * dropped. Open items stay on the list, and in every retrospective and health
 * check of the team, however many meetings pass.
 */
export const ACTION_ITEM_STATUSES = ['open', 'done', 'dropped'] as const;
export type ActionItemStatus = (typeof ACTION_ITEM_STATUSES)[number];

/** The meetings action items are agreed in. Each item belongs to one. */
export const ACTION_ITEM_KINDS = [
  'retrospective',
  'health-check',
  'standup',
  'sprint-review',
  'confidence-vote',
] as const;
export type ActionItemKind = (typeof ACTION_ITEM_KINDS)[number];

/** One action item, as the team's list and the meetings show it. */
export type ActionItem = {
  id: string;
  kind: ActionItemKind;
  title: string;
  /** Who owns it; null when nobody does, or they have left the team. */
  owner: { userId: string; name: string } | null;
  /** The day it is due, as YYYY-MM-DD; null if it has none. */
  dueOn: string | null;
  status: ActionItemStatus;
  /** The meeting it was agreed in. */
  meeting: { id: string; name: string; createdAt: string };
  /** The issue it was sent to, once it was. Stand-up items are not sent. */
  sent: { provider: TrackerProvider; key: string; url: string } | null;
  /** What the tracker said when the last attempt to send it failed. */
  sendError: string | null;
};

/** A change to an action item from the team's list or a meeting: any of its status, owner and due day. */
export const updateActionItemSchema = z
  .object({
    status: z.enum(ACTION_ITEM_STATUSES).optional(),
    /** The user id of someone in the team (in the organisation, for an organisation-wide meeting), or null for nobody. */
    ownerId: z.uuid().nullable().optional(),
    dueOn: z.iso.date().nullable().optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined));
export type UpdateActionItem = z.infer<typeof updateActionItemSchema>;

/** Someone who can own a team's action items. */
export type ActionOwner = { userId: string; name: string };

/** What a retrospective or health check adds about action items, besides its own state. */
export type MeetingActionsState = {
  /** The team whose action list the meeting's items are on; null for the organisation-wide list. */
  teamId: string | null;
  /** The meeting's own action items, whatever their status. */
  actionItems: ActionItem[];
  /** The team's other open action items, from its other meetings. Empty for a guest, who sees only the meeting. */
  teamActions: ActionItem[];
  /** Who can own an item: the team's members, or the organisation's for an organisation-wide meeting. Empty for a guest. */
  actionOwners: ActionOwner[];
  /**
   * The trackers the meeting's items can be sent to: only those connected
   * with the access to create issues. Empty when there are none, and for a guest.
   */
  sendTo: RetroSendTarget[];
};

/** A team's action list, filtered, as `GET /api/action-items` sends it. */
export type ActionItemList = {
  items: ActionItem[];
  /** Who can own the team's items, to filter by and to choose from. */
  owners: ActionOwner[];
};

/** Whether the viewer gets an email on the day their action items are due. */
export const actionRemindersSchema = z.object({ on: z.boolean() });
export type ActionReminders = z.infer<typeof actionRemindersSchema>;

export * from './audit-log.ts';
export * from './confidence-votes.ts';
export * from './insights.ts';
export * from './org-quotas.ts';
export * from './publishers.ts';
export * from './reference-stories.ts';
export * from './sprint-reviews.ts';
export * from './sprints.ts';
