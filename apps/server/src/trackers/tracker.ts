import type {
  ActionIssueType,
  AzureEstimateField,
  ClosedSprint,
  GitHubEstimateField,
  SprintIssue,
  SprintListing,
  SprintPoints,
  TrackerIssue,
  TrackerIssueDetails,
  TrackerIssueFilter,
  TrackerProject,
  TrackerStatus,
} from '@openscrum/shared';

/**
 * What OpenSCRUM needs from an issue tracker. Each tracker has an adapter that
 * implements this, so adding another tracker (or another way of signing in to
 * one) does not touch the code that uses it.
 */
export interface Tracker {
  /** Checks the credentials and resolves with a name for what they connect to. */
  verify(): Promise<string>;
  /**
   * The places issues live: Jira projects, Linear teams, GitHub repositories
   * (as owner/name), or Azure DevOps projects and their teams (as projectId/teamId).
   */
  listProjects(): Promise<TrackerProject[]>;
  /**
   * Up to 50 unfinished issues, most recently updated first, narrowed down by
   * `filter`. Search text matches the title, and also the key or number of an
   * issue when it looks like one. JQL (Jira only) that Jira will not run is
   * refused with an `invalid` error that gives Jira's own message.
   */
  listIssues(projectId: string, filter?: TrackerIssueFilter): Promise<TrackerIssue[]>;
  /** The statuses unfinished issues of a project or team can be in, to filter them by. */
  listStatuses(projectId: string): Promise<TrackerStatus[]>;
  /**
   * Up to 50 issues with these ids, with their details, where each lives and
   * when it last changed. Ids that do not exist, or that the connection cannot
   * see, are simply left out.
   */
  getIssues(ids: string[]): Promise<TrackedIssue[]>;
  /**
   * Changes an issue's title, description (Markdown, turned into the tracker's
   * own format) or labels; what is left out stays as it is. A Linear label
   * must be one the issue's team already has. What the tracker will not take
   * (no write access, a label it does not have) is refused with an `invalid`
   * error that says why.
   */
  updateIssue(issue: { id: string; key: string }, changes: IssueChanges): Promise<void>;
  /**
   * Writes a comment on an issue, in Markdown: changes the comment `commentId`
   * if there is one and it still exists, otherwise adds a new one. Resolves
   * with the id of the comment written.
   */
  upsertComment(issue: { id: string; key: string }, commentId: string | null, markdown: string): Promise<string>;
  /**
   * The labels issues in a project or team can be given. Jira labels are free
   * text, so these are only suggestions; a Linear team's are all it can use.
   */
  listLabels(projectId: string): Promise<TrackerLabels>;
  /**
   * Writes an agreed estimate (a planning poker card, such as "5") onto an
   * issue. A value the tracker would not store is refused with an `invalid`
   * error that says why, before anything is sent.
   */
  setEstimate(issue: { id: string; key: string }, estimate: string): Promise<void>;
  /**
   * Creates an issue for a retrospective action item, in a Linear team or a
   * Jira project (with the issue type). The issue is assigned to whoever has
   * `assigneeEmail` as their address in the tracker; if nobody does, or the
   * lookup fails, it is left unassigned. Problems the tracker reports (an
   * unknown project, a required field it will not default) are refused with
   * an `invalid` error that says what they are.
   */
  createIssue(issue: NewIssue): Promise<TrackerIssue>;
  /** The issue types that can be created in a project. Linear has none, so it gives an empty list. */
  listIssueTypes(projectId: string): Promise<ActionIssueType[]>;
  /**
   * The issues in progress that are assigned to whoever has `email` as their
   * address in the tracker, most recently updated first (up to 50). `scope` is
   * a Linear team, a Jira project or a GitHub repository to limit them to;
   * null means all of them. Nobody having that address, or the address being
   * hidden, is not an error: the answer is an empty list. GitHub only:
   * `githubUserId` is the GitHub account the person's own account is linked
   * to, which is used before the address.
   */
  listInProgressFor(email: string, scope: string | null, githubUserId?: string | null): Promise<TrackerIssue[]>;
  /**
   * The sprints (Jira), cycles (Linear), milestones (GitHub) or iterations
   * (Azure DevOps) that are active or still to come, plus recently closed ones
   * when `scope.includeClosed` is set (for Sprint reviews). Jira sprints belong
   * to a scrum board: with `scope.boardId` that board is used, otherwise the
   * project's only scrum board; a project with several is answered with the
   * boards to choose between, and one with only a kanban board (which has no
   * sprints) with a plain message saying so.
   */
  listSprints(scope: SprintScope): Promise<SprintListing>;
  /** The issues in a sprint, cycle, milestone or iteration, with whether each is completed. */
  listSprintIssues(sprintId: string): Promise<SprintIssue[]>;
  /** The points of the issues in a sprint or cycle, as the issues' estimates say. */
  sprintPoints(sprintId: string): Promise<SprintPoints>;
  /**
   * The points completed in the last `count` closed sprints or cycles, most
   * recent first. Fewer when there have not been that many.
   */
  closedSprintVelocity(scope: SprintScope, count: number): Promise<ClosedSprint[]>;
  /**
   * Puts issues in a sprint or cycle. Issues that are already in it stay
   * there, so asking twice does no harm. A connection without write access is
   * refused with an `invalid` error that says so.
   */
  addToSprint(sprintId: string, issueIds: string[]): Promise<void>;
  /** GitHub and GitLab: a repository's or project's open milestones, soonest due first, to filter its issues by. */
  listMilestones?(projectId: string): Promise<{ id: string; name: string }[]>;
  /** GitLab only: groups the connection can see, to filter issues by group. */
  listGroups?(): Promise<TrackerProject[]>;
  /** GitLab only: a project's or group's open iterations (Premium/Ultimate; empty on Free), to filter its issues by. */
  listIterations?(projectId: string): Promise<{ id: string; name: string }[]>;
  /** GitHub only: the number fields of the projects (Projects) that agreed estimates can be written to. */
  listEstimateFields?(): Promise<GitHubEstimateField[]>;
  /** Azure DevOps only: a project's area paths, to filter its work items by. */
  listAreas?(projectId: string): Promise<string[]>;
  /** Azure DevOps only: the organisation's number fields, which agreed estimates can be written to instead of the process's own. */
  listNumberFields?(): Promise<AzureEstimateField[]>;
}

/** Where a team's sprints are: a Linear team or Jira project, and for Jira the scrum board if one was chosen. */
export type SprintScope = { projectId: string; boardId?: string | null; includeClosed?: boolean };

/** An issue to create, from a retrospective action item or a story. */
export type NewIssue = {
  /** The Linear team, the Jira project, or the GitHub repository. */
  projectId: string;
  /** Jira only. */
  issueTypeId?: string;
  title: string;
  /** A retrospective the issue came from, which its description links back to. */
  retrospective?: { name: string; url: string };
  /** The description, in Markdown, when the issue does not come from a retrospective. */
  description?: string | null;
  /** Labels to give it. Linear's must be ones the team already has, GitHub's ones the repository has. */
  labels?: string[];
  /**
   * Whether it is an action item (from a retrospective or a health check)
   * rather than a story. Azure DevOps makes an action item a Task, and a
   * story its process's backlog item.
   */
  actionItem?: boolean;
  assigneeEmail: string | null;
};

/** An issue as read from its tracker, with what writing back to it needs. */
export type TrackedIssue = TrackerIssueDetails & {
  /** The Linear team, Jira project or GitHub repository the issue is in. */
  projectId: string | null;
  /** When the issue last changed in the tracker, as the tracker says it; null if it does not. */
  updatedAt: string | null;
};

/** What to change on an issue. Only what is given is changed. */
export type IssueChanges = {
  title?: string;
  /** Markdown; null or empty clears it. */
  description?: string | null;
  labels?: { add: string[]; remove: string[] };
};

/** The labels a project or team can use, and whether others can be typed in (Jira). */
export type TrackerLabels = { labels: string[]; freeText: boolean };

/**
 * Why a tracker request failed:
 * - `rejected`: the tracker refused the credentials.
 * - `invalid`: the request itself made no sense (e.g. a malformed id), an
 *   estimate the tracker would not store, or an issue it would not create.
 * - `unavailable`: the tracker could not be reached or returned an error.
 */
export class TrackerError extends Error {
  readonly kind: 'rejected' | 'invalid' | 'unavailable';

  constructor(kind: TrackerError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}
