import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  standupDayOf,
  workingDaysBetween,
  type CapacitySession,
  type CapacitySessionStory,
  type CapacityState,
  type CapacityTrackerData,
  type PlanningState,
  type SprintListing,
  type StandupState,
} from '@openscrum/shared';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';
import { jiraDataCenterTracker, jiraTracker, narrowingJql } from './trackers/jira.ts';
import { linearTracker } from './trackers/linear.ts';
import { TrackerError } from './trackers/tracker.ts';

// Read after testing.ts has pointed the configuration at the test database.
const { config } = await import('./config.ts');

const jiraDetails = {
  siteUrl: 'acme.atlassian.net',
  email: 'owner@example.com',
  token: 'good-jira-token',
};
// Data Center sits under a context path, as many company servers do.
const dataCenterDetails = {
  deployment: 'datacenter',
  siteUrl: 'https://jira.example.com/jira',
  token: 'good-personal-access-token',
};
const linearDetails = { token: 'good-linear-key' };

const TEAM = '00000000-0000-4000-8000-000000000001';
const DARK_MODE = '11111111-1111-4111-8111-111111111111';
const OFFLINE_SYNC = '22222222-2222-4222-8222-222222222222';

// What stand-ups ask the trackers about: the work in progress of whoever has an
// email address there. Only member@example.com is known to the trackers.
const OTHER_TEAM = '44444444-4444-4444-8444-444444444444';
const MEMBER_IN_LINEAR = '33333333-3333-4333-8333-333333333333';
const TOGGLE = '55555555-5555-4555-8555-555555555555';
const BILLING = '66666666-6666-4666-8666-666666666666';
const SPIKE = '77777777-7777-4777-8777-777777777777';

type Call = { url: URL; authorization: string | null; body: any };

// ── Sprints and cycles ──────────────────────────────────────────────────────

/** Midnight UTC, this many days from today, so the sprints below never go stale. */
const midnight = (days: number) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString();
};
/** The date part of one of those. */
const dateOf = (days: number) => midnight(days).slice(0, 10);
/** Nine in the morning on a day, as Jira stamps the start of a sprint. */
const nineOn = (days: number) => midnight(days).replace('T00:', 'T09:');

const CYCLE_NOW = 'c0000000-0000-4000-8000-000000000001';
const CYCLE_NEXT = 'c0000000-0000-4000-8000-000000000002';
const CYCLE_PAST_1 = 'c0000000-0000-4000-8000-000000000011';
const CYCLE_PAST_2 = 'c0000000-0000-4000-8000-000000000012';
const CYCLE_PAST_3 = 'c0000000-0000-4000-8000-000000000013';
const CYCLE_PAST_4 = 'c0000000-0000-4000-8000-000000000014';

/** Linear cycles of the Engineering team: each ends at the moment the next one starts. */
const linearCycles = () => [
  { id: CYCLE_PAST_4, number: 4, name: 'Spring', startsAt: midnight(-63), endsAt: midnight(-49) },
  { id: CYCLE_PAST_3, number: 5, name: null, startsAt: midnight(-49), endsAt: midnight(-35) },
  { id: CYCLE_PAST_2, number: 6, name: null, startsAt: midnight(-35), endsAt: midnight(-21) },
  { id: CYCLE_PAST_1, number: 7, name: null, startsAt: midnight(-21), endsAt: midnight(-7) },
  { id: CYCLE_NOW, number: 8, name: null, startsAt: midnight(-7), endsAt: midnight(7) },
  { id: CYCLE_NEXT, number: 9, name: 'Autumn', startsAt: midnight(7), endsAt: midnight(21) },
];

type LinearSprintIssue = { id: string; estimate: number | null; cycle: string; state: string };
const linearSprintIssue = (n: number, cycle: string, state: string, estimate: number | null): LinearSprintIssue => ({
  id: `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  estimate,
  cycle,
  state,
});
/** What is in each cycle. Cancelled work is not counted, and only completed work counts as velocity. */
const linearSprintIssues = [
  linearSprintIssue(1, CYCLE_NOW, 'started', 3),
  linearSprintIssue(2, CYCLE_NOW, 'unstarted', 5),
  linearSprintIssue(3, CYCLE_NOW, 'unstarted', null),
  linearSprintIssue(4, CYCLE_NOW, 'canceled', 8),
  linearSprintIssue(5, CYCLE_PAST_1, 'completed', 5),
  linearSprintIssue(6, CYCLE_PAST_1, 'completed', 3),
  linearSprintIssue(7, CYCLE_PAST_1, 'started', 8),
  linearSprintIssue(8, CYCLE_PAST_2, 'completed', 13),
  linearSprintIssue(9, CYCLE_PAST_3, 'completed', 2),
  linearSprintIssue(10, CYCLE_PAST_3, 'completed', null),
  linearSprintIssue(11, CYCLE_PAST_4, 'completed', 99),
];

type JiraSprint = {
  id: number;
  board: number;
  name: string;
  state: 'active' | 'future' | 'closed';
  startDate?: string;
  endDate?: string;
  completeDate?: string;
};
type JiraSprintIssue = { id: string; key: string; points: number | null; done: boolean; field?: string };

/** The boards of each Jira site, by project: scrum, kanban, several scrum boards, and none. */
const jiraBoards = {
  cloud: [
    { id: 1, name: 'Website board', type: 'scrum', project: '10000' },
    { id: 5, name: 'Website kanban', type: 'kanban', project: '10000' },
    { id: 2, name: 'Mobile board', type: 'kanban', project: '10005' },
    { id: 3, name: 'Alpha board', type: 'scrum', project: '10006' },
    { id: 4, name: 'Beta board', type: 'scrum', project: '10006' },
  ],
  datacenter: [
    { id: 10, name: 'Operations board', type: 'scrum', project: '30000' },
    { id: 11, name: 'Admin board', type: 'kanban', project: '30001' },
  ],
};

const jiraSprints = {
  cloud: [
    { id: 94, board: 1, name: 'Sprint 8', state: 'closed', startDate: nineOn(-70), endDate: nineOn(-56), completeDate: nineOn(-56) },
    { id: 93, board: 1, name: 'Sprint 9', state: 'closed', startDate: nineOn(-56), endDate: nineOn(-42), completeDate: nineOn(-42) },
    { id: 92, board: 1, name: 'Sprint 10', state: 'closed', startDate: nineOn(-42), endDate: nineOn(-28), completeDate: nineOn(-28) },
    { id: 91, board: 1, name: 'Sprint 11', state: 'closed', startDate: nineOn(-28), endDate: nineOn(-14), completeDate: nineOn(-14) },
    { id: 101, board: 1, name: 'Sprint 12', state: 'active', startDate: nineOn(-7), endDate: nineOn(7) },
    // Not scheduled yet, so Jira gives it no dates.
    { id: 102, board: 1, name: 'Sprint 13', state: 'future' },
    { id: 301, board: 3, name: 'Alpha 1', state: 'future', startDate: nineOn(7), endDate: nineOn(21) },
  ],
  datacenter: [
    { id: 192, board: 10, name: 'Ops 4', state: 'closed', startDate: nineOn(-28), endDate: nineOn(-14), completeDate: nineOn(-14) },
    { id: 191, board: 10, name: 'Ops 5', state: 'closed', startDate: nineOn(-14), endDate: nineOn(0), completeDate: nineOn(0) },
    { id: 201, board: 10, name: 'Ops 6', state: 'active', startDate: nineOn(0), endDate: nineOn(14) },
  ],
} satisfies Record<string, JiraSprint[]>;

const jiraSprintIssues = {
  cloud: {
    // Story points are in whichever field the issue's project uses: two of the four use the second.
    101: [
      { id: '11001', key: 'WEB-21', points: 5, done: true },
      { id: '11002', key: 'WEB-22', points: 3, done: false },
      { id: '11003', key: 'WEB-23', points: null, done: false },
      { id: '11004', key: 'WEB-24', points: 2, done: false, field: 'customfield_10037' },
    ],
    91: [
      { id: '12001', key: 'WEB-11', points: 5, done: true },
      { id: '12002', key: 'WEB-12', points: 3, done: true, field: 'customfield_10037' },
      { id: '12003', key: 'WEB-13', points: 8, done: false },
    ],
    92: [{ id: '12004', key: 'WEB-14', points: 13, done: true }],
    93: [
      { id: '12005', key: 'WEB-15', points: 2, done: true },
      { id: '12006', key: 'WEB-16', points: null, done: true },
    ],
    94: [{ id: '12007', key: 'WEB-17', points: 99, done: true }],
  },
  datacenter: {
    201: [
      { id: '22001', key: 'OPS-21', points: 5, done: false },
      { id: '22002', key: 'OPS-22', points: null, done: false },
    ],
    191: [
      { id: '22003', key: 'OPS-11', points: 4, done: true },
      { id: '22004', key: 'OPS-12', points: 6, done: false },
    ],
    192: [{ id: '22005', key: 'OPS-13', points: 7, done: true }],
  },
} satisfies Record<string, Record<number, JiraSprintIssue[]>>;

/** What each pretend Jira calls its story points fields. */
const jiraPointFields = {
  cloud: [
    { id: 'customfield_10016', name: 'Story point estimate', schema: { type: 'number' } },
    { id: 'customfield_10037', name: 'Story Points', schema: { type: 'number' } },
    { id: 'customfield_10020', name: 'Sprint', schema: { type: 'array' } },
    { id: 'summary', name: 'Summary', schema: { type: 'string' } },
  ],
  datacenter: [
    { id: 'customfield_12345', name: 'Story Points', schema: { type: 'number' } },
    { id: 'summary', name: 'Summary', schema: { type: 'string' } },
  ],
};

/** An issue was put in a sprint or cycle, as the pretend trackers saw it. */
type SprintMove = { provider: 'jira' | 'linear'; sprintId: string; issueIds: string[] };

/**
 * The sprint and cycle side of the pretend trackers. Each function answers
 * for one tracker, or says nothing (undefined) for a request that is not about
 * sprints. Pretend Jira lists two sprints to a page, as a busy site may.
 */
function pretendSprints(settings: { readOnly: boolean }) {
  const moves: SprintMove[] = [];
  const page = (all: unknown[], url: URL, size = 2) => {
    const startAt = Number(url.searchParams.get('startAt') ?? 0);
    const values = all.slice(startAt, startAt + size);
    return { startAt, maxResults: size, total: all.length, isLast: startAt + size >= all.length, values };
  };
  const forbidden = () =>
    Response.json({ errorMessages: ['You do not have permission.'], errors: {} }, { status: 403 });

  const linear = (operation: string | undefined, body: any) => {
    const graphqlError = (type: string, code: string, statusCode: number, message: string) =>
      Response.json({ errors: [{ message, extensions: { type, code, statusCode } }] }, { status: statusCode });
    const pageInfo = { hasNextPage: false, hasPreviousPage: false };
    const { filter } = body.variables ?? {};
    if (operation === 'sprintCycles' || operation === 'closedCycles') {
      const past = filter.isPast.eq as boolean;
      const nodes =
        filter.team.id.eq === TEAM
          ? linearCycles().filter((cycle) => (Date.parse(cycle.endsAt) <= Date.now()) === past)
          : [];
      return Response.json({ data: { cycles: { nodes, pageInfo } } });
    }
    if (operation === 'cycleIssues') {
      const cycles: string[] = filter.cycle.id.eq ? [filter.cycle.id.eq] : filter.cycle.id.in;
      const excluded: string[] = filter.state.type.nin ?? [];
      const wanted: string | undefined = filter.state.type.eq;
      const matching = linearSprintIssues.filter(
        (issue) =>
          cycles.includes(issue.cycle) && !excluded.includes(issue.state) && (!wanted || issue.state === wanted),
      );
      // Two to a page, so reading every page is exercised.
      const from = Number(body.variables.after ?? 0);
      const nodes = matching
        .slice(from, from + 2)
        .map((issue) => ({ id: issue.id, estimate: issue.estimate, cycle: { id: issue.cycle } }));
      return Response.json({
        data: {
          issues: {
            nodes,
            pageInfo: { hasNextPage: from + 2 < matching.length, endCursor: String(from + 2) },
          },
        },
      });
    }
    if (operation === 'updateIssue' && body.variables.input?.cycleId) {
      if (settings.readOnly) return graphqlError('forbidden', 'FORBIDDEN', 403, 'Forbidden');
      moves.push({ provider: 'linear', sprintId: body.variables.input.cycleId, issueIds: [body.variables.id] });
      return Response.json({
        data: { issueUpdate: { success: true, lastSyncId: 1, issue: { id: body.variables.id } } },
      });
    }
    return undefined;
  };

  /** Jira Cloud and Data Center answer the same questions at different addresses. */
  const jira = (site: 'cloud' | 'datacenter', url: URL, method: string, body: any) => {
    const root = site === 'cloud' ? '' : '/jira';
    if (!url.pathname.startsWith(root)) return undefined;
    const path = url.pathname.slice(root.length);
    const boards = jiraBoards[site];
    const pointField = site === 'cloud' ? 'customfield_10016' : 'customfield_12345';

    if (path === '/rest/agile/1.0/board') {
      const found = boards.filter((board) => board.project === url.searchParams.get('projectKeyOrId'));
      return Response.json(page(found, url, 50));
    }
    const sprintsOfBoard = /^\/rest\/agile\/1\.0\/board\/(\d+)\/sprint$/.exec(path);
    if (sprintsOfBoard) {
      const board = boards.find((entry) => entry.id === Number(sprintsOfBoard[1]));
      if (board?.type === 'kanban') {
        return Response.json(
          { errorMessages: ['The board does not support sprints'], errors: {} },
          { status: 400 },
        );
      }
      const states = url.searchParams.get('state')!.split(',');
      const found = (jiraSprints[site] as JiraSprint[])
        .filter((sprint) => sprint.board === board?.id && states.includes(sprint.state))
        .map(({ board: originBoardId, ...sprint }) => ({ ...sprint, originBoardId }));
      return Response.json(page(found, url));
    }
    // Jira Cloud serves the issues of a sprint from another address than Data Center.
    const issuesOfSprint = (
      site === 'cloud' ? /^\/rest\/software\/1\.0\/sprint\/(\d+)\/issue$/ : /^\/rest\/agile\/1\.0\/sprint\/(\d+)\/issue$/
    ).exec(path);
    if (issuesOfSprint && method === 'GET') {
      const issues = ((jiraSprintIssues[site] as Record<number, JiraSprintIssue[]>)[Number(issuesOfSprint[1])] ?? []).map(
        (issue) => ({
          id: issue.id,
          key: issue.key,
          self: `https://${url.hostname}/rest/api/2/issue/${issue.id}`,
          fields: {
            summary: issue.key,
            status: {
              name: issue.done ? 'Done' : 'In Progress',
              statusCategory: { key: issue.done ? 'done' : 'indeterminate' },
            },
            [issue.field ?? pointField]: issue.points,
          },
        }),
      );
      return site === 'cloud'
        ? Response.json({ issues, isLast: true })
        : Response.json({ startAt: 0, maxResults: 100, total: issues.length, issues });
    }
    const movedToSprint = /^\/rest\/agile\/1\.0\/sprint\/(\d+)\/issue$/.exec(path);
    if (movedToSprint && method === 'POST') {
      if (settings.readOnly) return forbidden();
      moves.push({ provider: 'jira', sprintId: movedToSprint[1]!, issueIds: body.issues });
      return new Response(null, { status: 204 });
    }
    if (path === (site === 'cloud' ? '/rest/api/3/field' : '/rest/api/2/field')) {
      return Response.json(jiraPointFields[site]);
    }
    return undefined;
  };

  return { moves, linear, jira };
}

// ── Filtering the issues to import ──────────────────────────────────────────

/** Where each pretend Jira issue is: its status (by id) and its sprint, if any. */
const jiraPlacement: Record<string, { status: string; sprint: number | null }> = {
  10001: { status: '10000', sprint: 101 },
  10002: { status: '3', sprint: null },
  20001: { status: '1', sprint: 201 },
  20002: { status: '3', sprint: null },
};

/** The statuses of each pretend Jira project's issue types, as Jira lists them: some shared, one done. */
const jiraStatuses = (site: 'cloud' | 'datacenter') => {
  const status = (id: string, name: string, category: string) => ({
    id,
    name,
    self: `https://example.com/rest/api/2/status/${id}`,
    statusCategory: { id: 1, key: category, name: category },
  });
  const open = site === 'cloud' ? status('10000', 'To Do', 'new') : status('1', 'Open', 'new');
  const types = [
    ['10001', 'Story'],
    ['10004', 'Bug'],
  ].map(([id, name]) => ({
    id: id!,
    name: name!,
    self: `https://example.com/rest/api/2/issuetype/${id}`,
    subtask: false,
    statuses: [open, status('3', 'In Progress', 'indeterminate'), status('10002', 'Done', 'done')],
  }));
  return types;
};

/** The workflow states of the Engineering team in Linear, not in the order of the workflow. */
const STATE_BACKLOG = 'e0000000-0000-4000-8000-000000000001';
const STATE_TODO = 'e0000000-0000-4000-8000-000000000002';
const STATE_DOING = 'e0000000-0000-4000-8000-000000000003';
const linearStates = [
  { id: STATE_TODO, name: 'Todo', position: 1 },
  { id: STATE_DOING, name: 'In Progress', position: 2 },
  { id: STATE_BACKLOG, name: 'Backlog', position: 0 },
];

/** Where each pretend Linear issue is: its number, its state and its cycle, if any. */
const linearPlacement: Record<string, { number: number; state: string; cycle: string | null }> = {
  [DARK_MODE]: { number: 1, state: STATE_TODO, cycle: CYCLE_NOW },
  [OFFLINE_SYNC]: { number: 2, state: STATE_BACKLOG, cycle: null },
};

/** Whether a pretend Linear issue matches the parts of an IssueFilter the import picker uses. */
function linearMatches(issue: { id: string; title: string }, filter: any): boolean {
  const at = linearPlacement[issue.id]!;
  if (filter.title && !issue.title.toLowerCase().includes(filter.title.containsIgnoreCase.toLowerCase())) return false;
  if (filter.number && at.number !== filter.number.eq) return false;
  if (filter.team?.key && filter.team.key.eqIgnoreCase.toUpperCase() !== 'ENG') return false;
  if (filter.state?.id && at.state !== filter.state.id.eq) return false;
  if (filter.cycle && (filter.cycle.null ? at.cycle !== null : at.cycle !== filter.cycle.id.eq)) return false;
  if (filter.or && !filter.or.some((part: unknown) => linearMatches(issue, part))) return false;
  return true;
}

/**
 * What a pretend Jira answers the import picker's query with, or undefined for
 * another query. It understands the clauses the picker sends and, as JQL
 * someone typed, `labels = x`. Like real Jira, it refuses a key that does not
 * exist, and JQL it does not understand, with its own messages.
 */
function pickerAnswer<Issue extends { id: string; key: string; fields: { summary: string; labels: string[] } }>(
  jql: string,
  issues: Issue[],
): Response | undefined {
  const listed = /^project = \d+ AND statusCategory != Done(.*) ORDER BY updated DESC$/.exec(jql);
  if (!listed) return undefined;
  let rest = listed[1]!;
  const take = (pattern: RegExp) => {
    const found = pattern.exec(rest);
    if (found) rest = rest.replace(found[0], '');
    return found;
  };
  const unquote = (text: string) => text.replace(/\\(.)/g, '$1');
  const status = take(/ AND status = (\d+)/)?.[1];
  const backlog = take(/ AND \(sprint is EMPTY OR sprint not in \(openSprints\(\), futureSprints\(\)\)\)/);
  const sprint = take(/ AND sprint = (\d+)/)?.[1];
  const keyed = take(/ AND \(summary ~ "((?:[^"\\]|\\.)*)" OR key = "([^"]*)"\)/);
  const text = keyed?.[1] ?? take(/ AND summary ~ "((?:[^"\\]|\\.)*)"/)?.[1];
  const label = take(/ AND \(labels = (\w+)\)/)?.[1];
  const refuse = (message: string) => Response.json({ errorMessages: [message], errors: {} }, { status: 400 });
  if (rest) return refuse(`Error in the JQL Query: Expecting operator but got '${rest.replace(/^ AND /, '')}'.`);
  if (keyed && !issues.some((issue) => issue.key === keyed[2])) {
    return refuse(`An issue with key '${keyed[2]}' does not exist for field 'key'.`);
  }
  const found = issues.filter((issue) => {
    const at = jiraPlacement[issue.id]!;
    const titled = text !== undefined && issue.fields.summary.toLowerCase().includes(unquote(text).toLowerCase());
    return (
      (!status || at.status === status) &&
      (!backlog || at.sprint === null) &&
      (!sprint || at.sprint === Number(sprint)) &&
      (text === undefined || titled || issue.key === keyed?.[2]) &&
      (!label || issue.fields.labels.includes(label))
    );
  });
  return Response.json({ startAt: 0, maxResults: 50, total: found.length, isLast: true, issues: found });
}

/**
 * Replaces `fetch` with pretend Jira and Linear services, and returns the
 * requests made to them. The SDKs the adapters use send their requests through
 * `fetch`, so this exercises them for real.
 *
 * - `settings.rejectEverything` makes both refuse all credentials, as if a
 *   token had been revoked.
 * - Jira Data Center is jira.example.com/jira, answering REST API v2 to a
 *   Bearer token. Three other servers fail the way real ones do before any
 *   HTTP happens: a certificate Node does not trust, a name that does not
 *   exist, and a server that is down.
 * - `settings.jiraIgnoresToken` makes Jira answer as an anonymous visitor
 *   instead: a successful response with nothing in it, and only a header to
 *   say the token was not accepted. Real Jira does this for some requests.
 */
function pretendTrackers() {
  const calls: Call[] = [];
  const settings = { rejectEverything: false, jiraIgnoresToken: false, readOnly: false };
  const sprints = pretendSprints(settings);

  // Tests may change these to act as if someone edited the issue in the tracker.
  const jiraIssues = [
    {
      id: '10001',
      key: 'WEB-1',
      fields: {
        summary: 'Login page',
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Users sign in with ' },
                { type: 'text', text: 'email', marks: [{ type: 'strong' }] },
                { type: 'text', text: '.' },
              ],
            },
          ],
        } as unknown,
        issuetype: { name: 'Story' },
        status: { name: 'To Do' },
        labels: ['auth'],
        assignee: { displayName: 'Ada Lovelace' } as unknown,
      },
    },
    {
      id: '10002',
      key: 'WEB-2',
      fields: {
        summary: 'Password reset',
        description: null as unknown,
        issuetype: { name: 'Bug' },
        status: { name: 'In Progress' },
        labels: [] as string[],
        assignee: null as unknown,
      },
    },
  ];
  const dataCenterIssues = [
    {
      id: '20001',
      key: 'OPS-1',
      fields: {
        summary: 'Patch the gateway',
        // Wiki markup, which Data Center uses instead of ADF.
        description:
          'h2. Why\r\nThe *gateway* is old, see [the ticket|https://wiki.example.com/t/1].\r\n\r\n{code}\r\nrm -rf *\r\n{code}' as unknown,
        issuetype: { name: 'Task' },
        status: { name: 'Open' },
        labels: ['infra'],
        assignee: { displayName: 'Grace Hopper' } as unknown,
      },
    },
    {
      id: '20002',
      key: 'OPS-2',
      fields: {
        summary: 'Rotate certificates',
        description: null as unknown,
        issuetype: { name: 'Bug' },
        status: { name: 'In Progress' },
        labels: [] as string[],
        assignee: null as unknown,
      },
    },
  ];
  const linearIssues = [
    {
      id: DARK_MODE,
      identifier: 'ENG-1',
      title: 'Dark mode',
      url: 'https://linear.app/acme/issue/ENG-1',
      description: '## Why\n\nEyes. ![screenshot](https://uploads.linear.app/x.png)',
      state: { name: 'Todo' },
      labels: { nodes: [{ name: 'design' }, { name: 'web' }] },
      assignee: { name: 'Grace Hopper' } as { name: string } | null,
    },
    {
      id: OFFLINE_SYNC,
      identifier: 'ENG-2',
      title: 'Offline sync',
      url: 'https://linear.app/acme/issue/ENG-2',
      description: null as string | null,
      state: { name: 'Backlog' },
      labels: { nodes: [] as { name: string }[] },
      assignee: null as { name: string } | null,
    },
    // The Linear SDK builds a full object from each issue and needs these to exist.
  ].map((issue) => ({
    ...issue,
    reactions: [],
    syncedWith: [],
    sharedAccess: { isShared: false, sharedWithCount: 0, sharedWithUsers: [] },
  }));
  const linearPeople = [{ id: MEMBER_IN_LINEAR, name: 'Member', email: 'member@example.com' }];
  // Two issues in progress (one in another team) and one that has not been started.
  const linearWork = [
    { id: TOGGLE, identifier: 'ENG-10', title: 'Dark mode toggle', team: TEAM, type: 'started' },
    { id: BILLING, identifier: 'ENG-11', title: 'Billing export', team: OTHER_TEAM, type: 'started' },
    { id: SPIKE, identifier: 'ENG-12', title: 'Spike', team: TEAM, type: 'unstarted' },
  ].map((issue) => ({
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    url: `https://linear.app/acme/issue/${issue.identifier}`,
    team: issue.team,
    type: issue.type,
    description: null,
    state: { name: issue.type === 'started' ? 'In Progress' : 'Todo' },
    labels: { nodes: [] },
    assignee: { name: 'Member' },
    reactions: [],
    syncedWith: [],
    sharedAccess: { isShared: false, sharedWithCount: 0, sharedWithUsers: [] },
  }));
  // Jira finds people by name or address, and leaves the address out for someone who hides it.
  const jiraPeople = [
    { accountId: 'acc-member', displayName: 'Member', emailAddress: 'member@example.com', active: true },
    { accountId: 'acc-hidden', displayName: 'Hidden', hiddenEmail: 'hidden@example.com', active: true },
    { accountId: 'acc-left', displayName: 'Left', emailAddress: 'left@example.com', active: false },
  ];
  const jiraWork = [
    { id: '10010', key: 'WEB-10', fields: { summary: 'Fix login' }, assignee: 'acc-member', project: '10000' },
    { id: '10011', key: 'WEB-11', fields: { summary: 'Other project' }, assignee: 'acc-member', project: '10005' },
    { id: '10012', key: 'WEB-12', fields: { summary: 'Someone else' }, assignee: 'acc-hidden', project: '10000' },
  ];
  const dataCenterPeople = [
    { name: 'member.dc', displayName: 'Member', emailAddress: 'member@example.com', active: true },
  ];
  const dataCenterWork = [
    { id: '20010', key: 'OPS-10', fields: { summary: 'Patch the router' }, assignee: 'member.dc', project: '30000' },
    { id: '20011', key: 'OPS-11', fields: { summary: 'Admin chores' }, assignee: 'member.dc', project: '30001' },
  ];
  /** Work in progress for a query like `assignee = "x" AND statusCategory = "In Progress" AND project = 1 ORDER BY updated DESC`. */
  const workFor = (jql: string, work: typeof jiraWork) => {
    const asked = jql.match(/^assignee = "((?:[^"\\]|\\.)*)" AND statusCategory = "In Progress"(?: AND project = (\d+))? ORDER BY updated DESC$/);
    if (!asked) return undefined;
    const assignee = asked[1]!.replace(/\\(.)/g, '$1');
    return work
      .filter((issue) => issue.assignee === assignee && (!asked[2] || issue.project === asked[2]))
      .map(({ assignee: _, project: __, ...issue }) => issue);
  };

  // Likewise, jira.js expects a page of results to say where it is in the list.
  const page = { startAt: 0, maxResults: 100, total: 1, isLast: true };
  const includes = (text: string, part: string) => text.toLowerCase().includes(part.toLowerCase());

  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    const authorization = new Headers(init.headers).get('authorization');
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, authorization, body });

    // Failures that happen before there is a response, as `fetch` reports them.
    const unreachable = (code: string) =>
      Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
    if (url.hostname === 'selfsigned.example.com') throw unreachable('DEPTH_ZERO_SELF_SIGNED_CERT');
    if (url.hostname === 'nowhere.example.com') throw unreachable('ENOTFOUND');
    if (url.hostname === 'down.example.com') throw unreachable('ECONNREFUSED');

    if (url.hostname === 'jira.example.com') {
      const prefix = '/jira/rest/api/2';
      const agile = url.pathname.startsWith('/jira/rest/agile/1.0');
      if (!agile && !url.pathname.startsWith(prefix)) return new Response('', { status: 404 });
      if (settings.rejectEverything || authorization !== `Bearer ${dataCenterDetails.token}`) {
        return new Response('', { status: 401 });
      }
      const sprintAnswer = sprints.jira('datacenter', url, init.method ?? 'GET', body);
      if (sprintAnswer) return sprintAnswer;
      const path = url.pathname.slice(prefix.length);
      if (path === '/myself') return Response.json({ displayName: 'Owner' });
      if (path === '/project') {
        return Response.json([
          { id: '30000', key: 'OPS', name: 'Operations' },
          { id: '30001', key: 'ADM', name: 'Admin' },
        ]);
      }
      if (path === '/project/30000') return Response.json({ id: '30000', key: 'OPS', name: 'Operations' });
      if (path === '/project/30000/statuses') return Response.json(jiraStatuses('datacenter'));
      if (/^\/project\/\d+\/statuses$/.test(path)) return Response.json([]);
      if (path === '/user/search') {
        const wanted = url.searchParams.get('username')!.toLowerCase();
        return Response.json(
          dataCenterPeople.filter((person) => person.emailAddress.toLowerCase().includes(wanted)),
        );
      }
      if (path === '/search') {
        const jql = url.searchParams.get('jql')!;
        const assigned = workFor(jql, dataCenterWork);
        if (assigned) return Response.json({ ...page, total: assigned.length, issues: assigned });
        const picked = pickerAnswer(jql, dataCenterIssues);
        if (picked) return picked;
        const ids = jql.match(/^id in \((.*)\)$/)?.[1]?.split(',');
        const text = jql.match(/summary ~ "(.*)" ORDER/)?.[1];
        const issues = dataCenterIssues.filter((issue) =>
          ids ? ids.includes(issue.id) : !text || includes(issue.fields.summary, text),
        );
        return Response.json({ ...page, total: issues.length, issues });
      }
    }

    if (url.hostname === 'acme.atlassian.net') {
      const expected = `Basic ${btoa(`${jiraDetails.email}:${jiraDetails.token}`)}`;
      if (settings.rejectEverything || authorization !== expected) {
        return new Response('', { status: 401 });
      }
      if (url.pathname === '/rest/api/3/myself') return Response.json({ displayName: 'Owner' });
      if (settings.jiraIgnoresToken) {
        return Response.json(
          { ...page, total: 0, values: [], issues: [] },
          { headers: { 'X-Seraph-LoginReason': 'AUTHENTICATED_FAILED' } },
        );
      }
      const sprintAnswer = sprints.jira('cloud', url, init.method ?? 'GET', body);
      if (sprintAnswer) return sprintAnswer;
      if (url.pathname === '/rest/api/3/project/search') {
        return Response.json({ ...page, values: [{ id: '10000', key: 'WEB', name: 'Website' }] });
      }
      if (url.pathname === '/rest/api/3/project/10000') {
        return Response.json({ id: '10000', key: 'WEB', name: 'Website' });
      }
      if (url.pathname === '/rest/api/3/project/10000/statuses') return Response.json(jiraStatuses('cloud'));
      if (/^\/rest\/api\/3\/project\/\d+\/statuses$/.test(url.pathname)) return Response.json([]);
      if (url.pathname === '/rest/api/3/user/search') {
        const wanted = url.searchParams.get('query')!.toLowerCase();
        return Response.json(
          jiraPeople
            .filter((person) =>
              [person.displayName, person.emailAddress, person.hiddenEmail].some((text) =>
                text?.toLowerCase().includes(wanted),
              ),
            )
            .map(({ hiddenEmail: _, ...person }) => person),
        );
      }
      if (url.pathname === '/rest/api/3/search/jql') {
        const jql = url.searchParams.get('jql')!;
        const assigned = workFor(jql, jiraWork);
        if (assigned) return Response.json({ issues: assigned });
        const picked = pickerAnswer(jql, jiraIssues);
        if (picked) return picked;
        const ids = jql.match(/^id in \((.*)\)$/)?.[1]?.split(',');
        const text = jql.match(/summary ~ "(.*)" ORDER/)?.[1];
        return Response.json({
          issues: jiraIssues.filter((issue) =>
            ids ? ids.includes(issue.id) : !text || includes(issue.fields.summary, text),
          ),
        });
      }
    }

    if (url.hostname === 'api.linear.app') {
      if (settings.rejectEverything || authorization !== linearDetails.token) {
        // The shape Linear's real API answers a bad key with.
        return Response.json(
          {
            errors: [
              {
                message: 'Authentication required, not authenticated',
                extensions: { type: 'authentication error', code: 'AUTHENTICATION_ERROR', statusCode: 401 },
              },
            ],
          },
          { status: 401 },
        );
      }
      const pageInfo = { hasNextPage: false, hasPreviousPage: false };
      // The SDK names each query after what it fetches.
      const operation = /(?:query|mutation) (\w+)/.exec(body.query)?.[1];
      if (operation === 'organization') {
        return Response.json({
          data: { organization: { id: 'org', name: 'Acme', projectStatuses: [] } },
        });
      }
      if (operation === 'teams') {
        return Response.json({
          data: { teams: { nodes: [{ id: TEAM, name: 'Engineering', key: 'ENG' }], pageInfo } },
        });
      }
      if (operation === 'users') {
        const wanted = body.variables.filter.email.eqIgnoreCase.toLowerCase();
        const nodes = linearPeople.filter((person) => person.email === wanted);
        return Response.json({ data: { users: { nodes, pageInfo } } });
      }
      const sprintAnswer = sprints.linear(operation, body);
      if (sprintAnswer) return sprintAnswer;
      const { filter } = body.variables;
      if (operation === 'teamStates') {
        const nodes = filter.team.id.eq === TEAM ? linearStates : [];
        return Response.json({ data: { workflowStates: { nodes } } });
      }
      if (filter.assignee) {
        const nodes = linearWork.filter(
          (issue) =>
            filter.assignee.id.eq === MEMBER_IN_LINEAR &&
            issue.type === filter.state.type.eq &&
            (!filter.team || issue.team === filter.team.id.eq),
        );
        return Response.json({ data: { issues: { nodes, pageInfo } } });
      }
      const nodes = linearIssues.filter((issue) =>
        filter.id ? filter.id.in.includes(issue.id) : linearMatches(issue, filter),
      );
      return Response.json({ data: { issues: { nodes, pageInfo } } });
    }

    return new Response('', { status: 404 });
  };
  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);

  return { calls, settings, jiraIssues, dataCenterIssues, linearIssues, jiraWork, moves: sprints.moves };
}

afterEach(() => mock.restoreAll());

const connect = (call: Visitor, provider: string, details: object) =>
  call('PUT', `/api/trackers/${provider}`, details);

const connections = async (call: Visitor) => (await call('GET', '/api/trackers')).json();

async function newSession(call: Visitor) {
  return (await call('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
}

const importIssues = (call: Visitor, sessionId: string, provider: string, issueIds: string[]) =>
  call('POST', `/api/planning/sessions/${sessionId}/import`, { provider, issueIds });

const storiesOf = async (call: Visitor, sessionId: string) =>
  ((await call('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState).stories;

describe('connecting a tracker', () => {
  test('an owner connects Jira and the token is stored encrypted', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    const connected = await connect(owner, 'jira', jiraDetails);
    assert.equal(connected.statusCode, 200);
    assert.deepEqual(connected.json(), { provider: 'jira', label: 'acme.atlassian.net' });
    // The details were checked against Jira before being saved.
    assert.equal(calls[0]!.url.href, 'https://acme.atlassian.net/rest/api/3/myself');

    const listed = await owner('GET', '/api/trackers');
    assert.deepEqual(listed.json(), [{ provider: 'jira', label: 'acme.atlassian.net' }]);
    assert.ok(!listed.body.includes(jiraDetails.token));

    const [stored] = await db.execute(sql`select encrypted_token from tracker_connections`);
    assert.ok(String(stored!.encrypted_token).length > 0);
    assert.ok(!String(stored!.encrypted_token).includes(jiraDetails.token));
  });

  test('an owner connects Linear with an API key', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    const connected = await connect(owner, 'linear', linearDetails);
    assert.deepEqual(connected.json(), { provider: 'linear', label: 'Acme' });
    // A personal API key is sent as it is, with no "Bearer" prefix.
    assert.equal(calls[0]!.authorization, linearDetails.token);
  });

  test('details the tracker rejects are not saved', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    assert.equal((await connect(owner, 'jira', { ...jiraDetails, token: 'wrong' })).statusCode, 400);
    assert.equal((await connect(owner, 'linear', { token: 'wrong' })).statusCode, 400);
    assert.equal((await connect(owner, 'jira', { siteUrl: 'acme.atlassian.net' })).statusCode, 400);
    // A well-formed address that is not anyone's Jira site.
    const missing = await connect(owner, 'jira', { ...jiraDetails, siteUrl: 'missing.atlassian.net' });
    assert.equal(missing.statusCode, 400);
    assert.match(missing.json().message, /Check the Jira address/);
    // An address our own check lets through but the Jira client refuses.
    assert.equal((await connect(owner, 'jira', { ...jiraDetails, email: 'a@b.c' })).statusCode, 400);
    assert.equal((await connect(owner, 'trello', linearDetails)).statusCode, 404);
    assert.deepEqual(await connections(owner), []);
  });

  test('only Jira Cloud addresses are accepted', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    for (const siteUrl of [
      'http://localhost:8080',
      'https://internal.example',
      'https://acme.atlassian.net.evil.example',
      'http://acme.atlassian.net',
    ]) {
      const refused = await connect(owner, 'jira', { ...jiraDetails, siteUrl });
      assert.equal(refused.statusCode, 400, siteUrl);
    }
    // Nothing was sent anywhere, so the server cannot be aimed at other hosts.
    assert.equal(calls.length, 0);

    // A full address with a path is fine and is reduced to the site itself.
    const accepted = await connect(owner, 'jira', {
      ...jiraDetails,
      siteUrl: 'https://acme.atlassian.net/jira/software/projects/WEB/boards/1',
    });
    assert.equal(accepted.statusCode, 200);
  });

  test('only owners and admins can connect or disconnect', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);

    assert.equal((await connect(member, 'jira', jiraDetails)).statusCode, 403);
    await connect(owner, 'jira', jiraDetails);
    assert.equal((await member('DELETE', '/api/trackers/jira')).statusCode, 403);
    // Members can still see and use the connection.
    assert.deepEqual(await connections(member), [{ provider: 'jira', label: 'acme.atlassian.net' }]);

    assert.equal((await owner('DELETE', '/api/trackers/jira')).statusCode, 204);
    assert.deepEqual(await connections(owner), []);
    assert.equal((await owner('GET', '/api/trackers/jira/projects')).statusCode, 404);
  });

  test('a tracker that stops accepting the token asks to be reconnected', async () => {
    const { settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);

    settings.rejectEverything = true;
    const response = await owner('GET', '/api/trackers/jira/projects');
    assert.equal(response.statusCode, 409);
    assert.match(response.json().message, /connect it again/);
  });

  test('a Jira token that is quietly ignored also asks to be reconnected', async () => {
    const { settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);

    // Jira answers successfully but as an anonymous visitor, with no projects.
    settings.jiraIgnoresToken = true;
    const response = await owner('GET', '/api/trackers/jira/projects');
    assert.equal(response.statusCode, 409);
    assert.match(response.json().message, /connect it again/);
  });
});

describe('without OAuth apps', () => {
  test('there is no way to connect with OAuth, so trackers are connected by token only', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    assert.deepEqual((await owner('GET', '/api/trackers/options')).json().oauth, []);
    for (const provider of ['jira', 'linear']) {
      assert.equal((await owner('POST', `/api/trackers/${provider}/oauth`)).statusCode, 404);
      assert.equal((await owner('GET', `/api/trackers/${provider}/oauth/callback?code=x&state=y`)).statusCode, 404);
    }
  });
});

describe('browsing a tracker', () => {
  test('members can list Jira projects and search their open issues', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);

    const projects = (await member('GET', '/api/trackers/jira/projects')).json();
    assert.deepEqual(projects, [{ id: '10000', name: 'Website (WEB)' }]);

    const all = (await member('GET', '/api/trackers/jira/issues?project=10000')).json();
    assert.deepEqual(
      all.map((issue: { key: string }) => issue.key),
      ['WEB-1', 'WEB-2'],
    );
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'project = 10000 AND statusCategory != Done ORDER BY updated DESC',
    );

    const found = (await member('GET', '/api/trackers/jira/issues?project=10000&search=reset')).json();
    assert.deepEqual(found, [
      {
        id: '10002',
        key: 'WEB-2',
        title: 'Password reset',
        url: 'https://acme.atlassian.net/browse/WEB-2',
      },
    ]);

    assert.equal((await member('GET', '/api/trackers/jira/issues?project=WEB')).statusCode, 400);
  });

  test('search text cannot change the Jira query', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);

    const search = encodeURIComponent('x" OR project = SECRET OR summary ~ "');
    await owner('GET', `/api/trackers/jira/issues?project=10000&search=${search}`);
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'project = 10000 AND statusCategory != Done AND summary ~ "x\\" OR project = SECRET OR summary ~ \\"" ORDER BY updated DESC',
    );
  });

  test('members can list Linear teams and search their open issues', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);

    const teams = (await member('GET', '/api/trackers/linear/projects')).json();
    assert.deepEqual(teams, [{ id: TEAM, name: 'Engineering (ENG)' }]);

    const found = (await member('GET', `/api/trackers/linear/issues?project=${TEAM}&search=dark`)).json();
    assert.deepEqual(found, [
      { id: DARK_MODE, key: 'ENG-1', title: 'Dark mode', url: 'https://linear.app/acme/issue/ENG-1' },
    ]);
    // Finished work is left out.
    assert.deepEqual(calls.at(-1)!.body.variables.filter, {
      team: { id: { eq: TEAM } },
      state: { type: { nin: ['completed', 'canceled', 'duplicate'] } },
      title: { containsIgnoreCase: 'dark' },
    });

    assert.equal((await member('GET', '/api/trackers/linear/issues?project=nope')).statusCode, 400);
  });
});

describe('filtering the issues to import', () => {
  const keysOf = async (response: Promise<{ json: () => any }>) =>
    ((await response).json() as { key: string }[]).map((issue) => issue.key);
  const lastJql = (calls: Call[]) =>
    calls.findLast((call) => call.url.searchParams.has('jql'))!.url.searchParams.get('jql');

  test('Jira Cloud: the current and next sprint, and the statuses of unfinished issues, come from Jira', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);

    // Each status once, though every issue type has it, and none that counts as done.
    assert.deepEqual((await member('GET', '/api/trackers/jira/issue-filters?project=10000')).json(), {
      sprints: { current: { id: '101', name: 'Sprint 12' }, next: { id: '102', name: 'Sprint 13' } },
      statuses: [
        { id: '10000', name: 'To Do' },
        { id: '3', name: 'In Progress' },
      ],
    });
    // A project with several scrum boards has the sprints of them all.
    assert.deepEqual((await member('GET', '/api/trackers/jira/issue-filters?project=10006')).json().sprints, {
      current: null,
      next: { id: '301', name: 'Alpha 1' },
    });
    // One with only a kanban board has no sprints to filter by.
    assert.equal((await member('GET', '/api/trackers/jira/issue-filters?project=10005')).json().sprints, null);
    assert.equal((await member('GET', '/api/trackers/jira/issue-filters?project=WEB')).statusCode, 400);
  });

  test('Jira Cloud: the sprint, the backlog and the status narrow the issues, together', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const list = (query: string) => keysOf(member('GET', `/api/trackers/jira/issues?project=10000&${query}`));

    assert.deepEqual(await list('sprint=101'), ['WEB-1']);
    assert.equal(lastJql(calls), 'project = 10000 AND statusCategory != Done AND sprint = 101 ORDER BY updated DESC');
    assert.deepEqual(await list('sprint=backlog'), ['WEB-2']);
    assert.equal(
      lastJql(calls),
      'project = 10000 AND statusCategory != Done AND (sprint is EMPTY OR sprint not in (openSprints(), futureSprints())) ORDER BY updated DESC',
    );
    assert.deepEqual(await list('status=3'), ['WEB-2']);
    assert.deepEqual(await list('sprint=101&status=3'), []);
    assert.equal(
      lastJql(calls),
      'project = 10000 AND statusCategory != Done AND status = 3 AND sprint = 101 ORDER BY updated DESC',
    );
    assert.deepEqual(await list('sprint=101&search=login'), ['WEB-1']);
    // Empty filters are no filters: the list is the whole of it again.
    assert.deepEqual(await list('sprint=&status=&search=&jql='), ['WEB-1', 'WEB-2']);
    assert.equal(lastJql(calls), 'project = 10000 AND statusCategory != Done ORDER BY updated DESC');

    // Ids go into the query as they are, so they must be ids.
    assert.equal((await member('GET', `/api/trackers/jira/issues?project=10000&sprint=${encodeURIComponent('1 OR 1=1')}`)).statusCode, 400);
    assert.equal((await member('GET', '/api/trackers/jira/issues?project=10000&status=Done')).statusCode, 400);
  });

  test('Jira Cloud: the search finds an issue by its key, or by its number in the project', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const search = (text: string) => keysOf(member('GET', `/api/trackers/jira/issues?project=10000&search=${text}`));

    assert.deepEqual(await search('web-2'), ['WEB-2']);
    assert.equal(
      lastJql(calls),
      'project = 10000 AND statusCategory != Done AND (summary ~ "web-2" OR key = "WEB-2") ORDER BY updated DESC',
    );
    // A bare number is that number in the project, whose key is read from Jira.
    assert.deepEqual(await search('1'), ['WEB-1']);
    assert.ok(calls.some((call) => call.url.pathname === '/rest/api/3/project/10000'));
    assert.equal(
      lastJql(calls),
      'project = 10000 AND statusCategory != Done AND (summary ~ "1" OR key = "WEB-1") ORDER BY updated DESC',
    );
    // Jira refuses a key that does not exist, so the title is searched alone instead.
    assert.deepEqual(await search('WEB-99'), []);
    assert.equal(lastJql(calls), 'project = 10000 AND statusCategory != Done AND summary ~ "WEB-99" ORDER BY updated DESC');
  });

  test('Jira Cloud: JQL narrows the issues within the project, and Jira says what is wrong with JQL it will not run', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const withJql = (jql: string, more = '') =>
      member('GET', `/api/trackers/jira/issues?project=10000&jql=${encodeURIComponent(jql)}${more}`);

    // The order is the picker's own, so one that was typed is dropped.
    assert.deepEqual(await keysOf(withJql('labels = auth ORDER BY created ASC')), ['WEB-1']);
    assert.equal(
      lastJql(calls),
      'project = 10000 AND statusCategory != Done AND (labels = auth) ORDER BY updated DESC',
    );
    assert.deepEqual(await keysOf(withJql('labels = auth', '&status=3')), []);

    const refused = await withJql('assignee = nobody');
    assert.equal(refused.statusCode, 400);
    assert.equal(
      refused.json().message,
      "Jira could not run that search: Error in the JQL Query: Expecting operator but got '(assignee = nobody)'.",
    );

    // JQL that would close the brackets around it, and so reach outside the project, is not sent.
    const searches = calls.length;
    const escaping = await withJql('labels = auth) OR (project = SECRET');
    assert.equal(escaping.statusCode, 400);
    assert.match(escaping.json().message, /not closed/);
    assert.equal(calls.length, searches);
    // Brackets and quotes inside a string are only text.
    assert.equal(narrowingJql('summary ~ "(order by" order by key'), 'summary ~ "(order by"');
    assert.equal(narrowingJql("labels in (a, 'b)') ORDER BY created"), "labels in (a, 'b)')");
    assert.throws(() => narrowingJql('summary ~ "open'), TrackerError);
  });

  test('Jira Data Center: the same filters, from its own sprints and statuses', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', { ...dataCenterDetails });

    assert.deepEqual((await member('GET', '/api/trackers/jira/issue-filters?project=30000')).json(), {
      sprints: { current: { id: '201', name: 'Ops 6' }, next: null },
      statuses: [
        { id: '1', name: 'Open' },
        { id: '3', name: 'In Progress' },
      ],
    });
    const list = (query: string) => keysOf(member('GET', `/api/trackers/jira/issues?project=30000&${query}`));
    assert.deepEqual(await list('sprint=201'), ['OPS-1']);
    assert.deepEqual(await list('sprint=backlog&status=3'), ['OPS-2']);
    assert.deepEqual(await list('search=2'), ['OPS-2']);
    assert.equal(
      lastJql(calls),
      'project = 30000 AND statusCategory != Done AND (summary ~ "2" OR key = "OPS-2") ORDER BY updated DESC',
    );
    assert.deepEqual(await list(`jql=${encodeURIComponent('labels = infra')}`), ['OPS-1']);
    const refused = await member('GET', `/api/trackers/jira/issues?project=30000&jql=${encodeURIComponent('nonsense')}`);
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().message, /^Jira could not run that search: Error in the JQL Query/);
  });

  test('Linear: the current and next cycle, and the states of unfinished issues, come from Linear', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);

    assert.deepEqual((await member('GET', `/api/trackers/linear/issue-filters?project=${TEAM}`)).json(), {
      sprints: { current: { id: CYCLE_NOW, name: 'Cycle 8' }, next: { id: CYCLE_NEXT, name: 'Autumn' } },
      // In the order of the team's workflow.
      statuses: [
        { id: STATE_BACKLOG, name: 'Backlog' },
        { id: STATE_TODO, name: 'Todo' },
        { id: STATE_DOING, name: 'In Progress' },
      ],
    });
    assert.deepEqual(calls.findLast((call) => /query teamStates/.test(call.body?.query ?? ''))!.body.variables.filter, {
      team: { id: { eq: TEAM } },
      type: { nin: ['completed', 'canceled', 'duplicate'] },
    });
    // A team without cycles has none to filter by.
    assert.equal((await member('GET', `/api/trackers/linear/issue-filters?project=${OTHER_TEAM}`)).json().sprints, null);
  });

  test('Linear: the cycle, the backlog, the state and the number narrow the issues, together', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const list = (query: string) => keysOf(member('GET', `/api/trackers/linear/issues?project=${TEAM}&${query}`));
    const lastFilter = () => calls.at(-1)!.body.variables.filter;

    assert.deepEqual(await list(`sprint=${CYCLE_NOW}&status=${STATE_TODO}`), ['ENG-1']);
    assert.deepEqual(lastFilter(), {
      team: { id: { eq: TEAM } },
      state: { type: { nin: ['completed', 'canceled', 'duplicate'] }, id: { eq: STATE_TODO } },
      cycle: { id: { eq: CYCLE_NOW } },
    });
    assert.deepEqual(await list(`sprint=${CYCLE_NOW}&status=${STATE_BACKLOG}`), []);
    assert.deepEqual(await list('sprint=backlog'), ['ENG-2']);
    assert.deepEqual(lastFilter().cycle, { null: true });

    // A number, or an identifier with the team's key, finds the issue as well as titles with it in.
    assert.deepEqual(await list('search=2'), ['ENG-2']);
    assert.deepEqual(lastFilter().or, [{ title: { containsIgnoreCase: '2' } }, { number: { eq: 2 } }]);
    assert.deepEqual(await list('search=eng-1'), ['ENG-1']);
    assert.deepEqual(lastFilter().or, [
      { title: { containsIgnoreCase: 'eng-1' } },
      { number: { eq: 1 }, team: { key: { eqIgnoreCase: 'eng' } } },
    ]);
    assert.deepEqual(await list('search=WEB-1'), []);
    assert.deepEqual(await list('sprint=&status=&search='), ['ENG-1', 'ENG-2']);

    assert.equal((await member('GET', `/api/trackers/linear/issues?project=${TEAM}&jql=labels%20%3D%20x`)).statusCode, 400);
    assert.equal((await member('GET', `/api/trackers/linear/issues?project=${TEAM}&status=Todo`)).statusCode, 400);
  });
});

describe('importing stories', () => {
  test('issues become stories that link back to the tracker', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await connect(owner, 'linear', linearDetails);
    const id = await newSession(owner);

    assert.equal((await importIssues(member, id, 'jira', ['10001', '10002'])).statusCode, 204);
    assert.equal((await importIssues(member, id, 'linear', [DARK_MODE])).statusCode, 204);

    const state = (await owner('GET', `/api/planning/sessions/${id}`)).json() as PlanningState;
    assert.deepEqual(
      state.stories.map(({ title, externalKey, externalUrl }) => ({ title, externalKey, externalUrl })),
      [
        { title: 'Login page', externalKey: 'WEB-1', externalUrl: 'https://acme.atlassian.net/browse/WEB-1' },
        { title: 'Password reset', externalKey: 'WEB-2', externalUrl: 'https://acme.atlassian.net/browse/WEB-2' },
        { title: 'Dark mode', externalKey: 'ENG-1', externalUrl: 'https://linear.app/acme/issue/ENG-1' },
      ],
    );
    // Estimating starts with the first imported story.
    assert.equal(state.currentStoryId, state.stories[0]!.id);
  });

  test('importing the same issue twice does not duplicate it', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = await newSession(owner);

    await importIssues(owner, id, 'jira', ['10001']);
    assert.equal((await importIssues(owner, id, 'jira', ['10001', '10002'])).statusCode, 204);
    assert.deepEqual(
      (await storiesOf(owner, id)).map((story) => story.externalKey),
      ['WEB-1', 'WEB-2'],
    );

    // Stories keep the order they were asked for in, not the tracker's.
    const ordered = await newSession(owner);
    await importIssues(owner, ordered, 'jira', ['10002', '10001']);
    assert.deepEqual(
      (await storiesOf(owner, ordered)).map((story) => story.externalKey),
      ['WEB-2', 'WEB-1'],
    );

    // A second session can import the same issue.
    const other = await newSession(owner);
    await importIssues(owner, other, 'jira', ['10001']);
    assert.equal((await storiesOf(owner, other)).length, 1);
  });

  test('imports that cannot work are refused', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = await newSession(owner);

    assert.equal((await importIssues(owner, id, 'linear', [DARK_MODE])).statusCode, 409); // not connected
    assert.equal((await importIssues(owner, id, 'jira', ['99999'])).statusCode, 404); // no such issue
    assert.equal((await importIssues(owner, id, 'jira', ['WEB-1'])).statusCode, 400); // not an id
    assert.equal((await importIssues(owner, id, 'jira', [])).statusCode, 400);
    assert.equal((await importIssues(owner, id, 'trello', ['1'])).statusCode, 400);
    assert.deepEqual(await storiesOf(owner, id), []);
  });

  test('another organisation cannot use a connection', async () => {
    pretendTrackers();
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    await connect(first, 'linear', linearDetails);

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');

    assert.deepEqual(await connections(second), []);
    assert.equal((await second('GET', '/api/trackers/linear/projects')).statusCode, 404);
    const id = await newSession(second);
    assert.equal((await importIssues(second, id, 'linear', [DARK_MODE])).statusCode, 409);
    assert.deepEqual(await storiesOf(second, id), []);
  });

  test('signed-out visitors are refused', async () => {
    pretendTrackers();
    const stranger = visitor(selfHosted);
    assert.equal((await stranger('GET', '/api/trackers')).statusCode, 401);
    assert.equal((await connect(stranger, 'linear', linearDetails)).statusCode, 401);
  });
});

describe('story details', () => {
  /** What the session shows about one story while it is being estimated. */
  async function detailsOf(call: Visitor, sessionId: string, key: string) {
    const story = (await storiesOf(call, sessionId)).find((entry) => entry.externalKey === key)!;
    await call('POST', `/api/planning/sessions/${sessionId}/current-story`, { storyId: story.id });
    const state = (await call('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    const { refreshedAt, ...details } = state.currentStoryDetails!;
    assert.ok(refreshedAt);
    return { title: state.stories.find((entry) => entry.id === story.id)!.title, ...details };
  }

  test('importing copies the description, type, status, labels and assignee', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await connect(owner, 'linear', linearDetails);
    const id = await newSession(owner);
    await importIssues(owner, id, 'jira', ['10001', '10002']);
    await importIssues(owner, id, 'linear', [DARK_MODE]);

    // Jira's document format arrives as Markdown.
    assert.deepEqual(await detailsOf(owner, id, 'WEB-1'), {
      title: 'Login page',
      description: 'Users sign in with **email**\\.',
      issueType: 'Story',
      status: 'To Do',
      labels: ['auth'],
      assignee: 'Ada Lovelace',
    });
    assert.deepEqual(await detailsOf(owner, id, 'WEB-2'), {
      title: 'Password reset',
      description: null,
      issueType: 'Bug',
      status: 'In Progress',
      labels: [],
      assignee: null,
    });
    // Linear's Markdown is kept as it is. Linear has no issue types.
    assert.deepEqual(await detailsOf(owner, id, 'ENG-1'), {
      title: 'Dark mode',
      description: '## Why\n\nEyes. ![screenshot](https://uploads.linear.app/x.png)',
      issueType: null,
      status: 'Todo',
      labels: ['design', 'web'],
      assignee: 'Grace Hopper',
    });
  });

  test('details for Linear come in one request, not one per issue', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await newSession(owner);

    const before = calls.length;
    await importIssues(owner, id, 'linear', [DARK_MODE, OFFLINE_SYNC]);
    assert.equal(calls.length - before, 1);
  });

  test('refreshing brings stories up to date for everyone, keeping estimates and votes', async () => {
    const { jiraIssues, linearIssues } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await connect(owner, 'linear', linearDetails);
    const id = await newSession(owner);
    await importIssues(owner, id, 'jira', ['10001', '10002']);
    await importIssues(owner, id, 'linear', [DARK_MODE]);
    await owner('POST', `/api/planning/sessions/${id}/stories`, { title: 'Typed in' });
    // Estimate WEB-1, then vote on WEB-2, the story now being estimated.
    await owner('POST', `/api/planning/sessions/${id}/estimate`, { value: '5' });
    await member('POST', `/api/planning/sessions/${id}/vote`, { value: '3' });
    const socket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
    await socket.waitFor(() => true);

    // Meanwhile, in the trackers: WEB-1 is renamed, WEB-2 moves on, and ENG-1
    // is deleted.
    jiraIssues[0]!.fields.summary = 'Sign-in page';
    jiraIssues[1]!.fields.status = { name: 'Done' };
    jiraIssues[1]!.fields.labels = ['urgent'];
    linearIssues.splice(0, 1);

    const refreshed = await member('POST', `/api/planning/sessions/${id}/refresh`);
    assert.equal(refreshed.statusCode, 200);
    assert.deepEqual(refreshed.json(), { updated: 2, missing: ['ENG-1'], failed: [] });

    // Everyone sees it straight away. The estimate and votes are untouched.
    const state = await socket.waitFor((next) =>
      next.stories.some((story) => story.title === 'Sign-in page'),
    );
    assert.equal(state.stories[0]!.estimate, '5');
    assert.equal(state.currentStoryDetails!.status, 'Done');
    assert.deepEqual(state.currentStoryDetails!.labels, ['urgent']);
    assert.equal(state.votes.length, 1);
    // A story whose issue has gone is kept as it was.
    assert.equal(state.stories[2]!.title, 'Dark mode');
    socket.close();
  });

  test('one story can be refreshed on its own', async () => {
    const { jiraIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = await newSession(owner);
    await importIssues(owner, id, 'jira', ['10001', '10002']);
    await owner('POST', `/api/planning/sessions/${id}/stories`, { title: 'Typed in' });
    const [first, , typed] = await storiesOf(owner, id);

    jiraIssues[0]!.fields.summary = 'Sign-in page';
    jiraIssues[1]!.fields.summary = 'Forgotten password';
    const refreshed = await owner('POST', `/api/planning/sessions/${id}/stories/${first!.id}/refresh`);
    assert.deepEqual(refreshed.json(), { updated: 1, missing: [], failed: [] });
    assert.deepEqual(
      (await storiesOf(owner, id)).map((story) => story.title),
      ['Sign-in page', 'Password reset', 'Typed in'],
    );

    const typedIn = await owner('POST', `/api/planning/sessions/${id}/stories/${typed!.id}/refresh`);
    assert.equal(typedIn.statusCode, 409);
  });

  test('a tracker that fails is reported without failing the refresh', async () => {
    const { settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await connect(owner, 'linear', linearDetails);
    const id = await newSession(owner);
    await importIssues(owner, id, 'jira', ['10001']);
    await importIssues(owner, id, 'linear', [DARK_MODE]);

    settings.rejectEverything = true;
    await owner('DELETE', '/api/trackers/linear');
    const refreshed = await owner('POST', `/api/planning/sessions/${id}/refresh`);
    assert.equal(refreshed.statusCode, 200);
    const result = refreshed.json();
    assert.equal(result.updated, 0);
    assert.deepEqual(
      result.failed.map((failure: { provider: string }) => failure.provider),
      ['jira', 'linear'],
    );
    assert.match(result.failed[0].message, /connect it again/);
    assert.match(result.failed[1].message, /not connected/);
  });

  test('typed-in stories can have a description, and an imported one can be changed to send back', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = await newSession(owner);
    const base = `/api/planning/sessions/${id}`;
    const current = async () =>
      ((await owner('GET', base)).json() as PlanningState).currentStoryDetails!;

    await owner('POST', `${base}/stories`, { title: 'Typed in', description: '  Some *notes*  ' });
    assert.equal((await current()).description, 'Some *notes*');
    assert.equal((await current()).refreshedAt, null);

    const [typed] = await storiesOf(owner, id);
    const described = await member('POST', `${base}/stories/${typed!.id}/description`, {
      description: 'Better notes',
    });
    assert.equal(described.statusCode, 204);
    assert.equal((await current()).description, 'Better notes');
    await member('POST', `${base}/stories/${typed!.id}/description`, { description: '' });
    assert.equal((await current()).description, null);

    await importIssues(owner, id, 'jira', ['10001']);
    const imported = (await storiesOf(owner, id))[1]!.id;
    const changed = await owner('POST', `${base}/stories/${imported}/description`, {
      description: 'Mine',
    });
    assert.equal(changed.statusCode, 204);
    await owner('POST', `${base}/current-story`, { storyId: imported });
    assert.equal((await current()).description, 'Mine');
  });

  test('another organisation cannot refresh or describe stories', async () => {
    pretendTrackers();
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    await connect(first, 'jira', jiraDetails);
    const id = await newSession(first);
    await importIssues(first, id, 'jira', ['10001']);
    const [story] = await storiesOf(first, id);

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');
    const base = `/api/planning/sessions/${id}`;
    assert.equal((await second('POST', `${base}/refresh`)).statusCode, 404);
    assert.equal((await second('POST', `${base}/stories/${story!.id}/refresh`)).statusCode, 404);
    const described = await second('POST', `${base}/stories/${story!.id}/description`, {
      description: 'x',
    });
    assert.equal(described.statusCode, 404);
  });
});

describe('Jira Data Center', () => {
  const datacenter = (extra: object = {}) => ({ ...dataCenterDetails, ...extra });

  test('an owner connects with a personal access token, sent as a Bearer token', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);

    const connected = await connect(owner, 'jira', datacenter());
    assert.equal(connected.statusCode, 200);
    // The label keeps the context path, so the server is recognisable.
    assert.deepEqual(connected.json(), { provider: 'jira', label: 'jira.example.com/jira' });
    // The details were checked straight away, under the context path.
    assert.equal(calls[0]!.url.href, 'https://jira.example.com/jira/rest/api/2/myself');
    assert.equal(calls[0]!.authorization, `Bearer ${dataCenterDetails.token}`);

    const [stored] = await db.execute(
      sql`select deployment, site_url, email, encrypted_token from tracker_connections`,
    );
    assert.equal(stored!.deployment, 'datacenter');
    assert.equal(stored!.site_url, 'https://jira.example.com/jira');
    assert.equal(stored!.email, null);
    assert.ok(!String(stored!.encrypted_token).includes(dataCenterDetails.token));
    assert.ok(!(await owner('GET', '/api/trackers')).body.includes(dataCenterDetails.token));
    assert.equal((await member('GET', '/api/trackers/options')).json().jiraDataCenter, true);
  });

  test('any https address is accepted, with a trailing slash or none', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    const accepted = await connect(owner, 'jira', datacenter({ siteUrl: 'jira.example.com/jira/' }));
    assert.equal(accepted.statusCode, 200);
    assert.equal(calls[0]!.url.href, 'https://jira.example.com/jira/rest/api/2/myself');

    for (const siteUrl of [
      'http://jira.example.com/jira',
      'ftp://jira.example.com',
      'https://a:b@jira.example.com',
    ]) {
      assert.equal((await connect(owner, 'jira', datacenter({ siteUrl }))).statusCode, 400, siteUrl);
    }
  });

  test('connecting says what is wrong: the token, the address or the certificate', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const failure = async (details: object) => {
      const response = await connect(owner, 'jira', details);
      return { status: response.statusCode, message: response.json().message as string };
    };

    const badToken = await failure(datacenter({ token: 'wrong' }));
    assert.equal(badToken.status, 400);
    assert.match(badToken.message, /did not accept the personal access token/);

    // A server that is there but has no Jira at that path.
    const wrongPath = await failure(datacenter({ siteUrl: 'https://jira.example.com/wiki' }));
    assert.equal(wrongPath.status, 400);
    assert.match(wrongPath.message, /nothing at that address.*such as \/jira/);

    const selfSigned = await failure(datacenter({ siteUrl: 'https://selfsigned.example.com' }));
    assert.equal(selfSigned.status, 502);
    assert.match(selfSigned.message, /certificate/);
    assert.match(selfSigned.message, /NODE_EXTRA_CA_CERTS/);

    const unknownName = await failure(datacenter({ siteUrl: 'https://nowhere.example.com' }));
    assert.equal(unknownName.status, 502);
    assert.match(unknownName.message, /Could not find a server/);

    const down = await failure(datacenter({ siteUrl: 'https://down.example.com' }));
    assert.equal(down.status, 502);
    assert.match(down.message, /Could not reach Jira/);

    assert.deepEqual(await connections(owner), []);
  });

  test('Jira Cloud connections work as they did before Data Center existed', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    // The connect request has no deployment, as the web app sent before.
    assert.equal((await connect(owner, 'jira', jiraDetails)).statusCode, 200);
    const [stored] = await db.execute(sql`select deployment from tracker_connections`);
    assert.equal(stored!.deployment, 'cloud');
    // Cloud still needs an email address.
    const { email: _, ...withoutEmail } = jiraDetails;
    assert.equal((await connect(owner, 'jira', withoutEmail)).statusCode, 400);

    const projects = await owner('GET', '/api/trackers/jira/projects');
    assert.deepEqual(projects.json(), [{ id: '10000', name: 'Website (WEB)' }]);
  });

  test('a hosted server is not pointed at addresses of the customers choosing', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    config.MULTI_TENANT = true;
    try {
      assert.equal((await owner('GET', '/api/trackers/options')).json().jiraDataCenter, false);
      const refused = await connect(owner, 'jira', datacenter());
      assert.equal(refused.statusCode, 400);
      assert.match(refused.json().message, /host OpenSCRUM yourself/);
      assert.equal(calls.length, 0);
    } finally {
      config.MULTI_TENANT = false;
    }
  });

  test('members list projects and search unfinished issues, with links under the context path', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', datacenter());

    const projects = (await member('GET', '/api/trackers/jira/projects')).json();
    // Sorted by name, with the key to tell similar names apart.
    assert.deepEqual(projects, [
      { id: '30001', name: 'Admin (ADM)' },
      { id: '30000', name: 'Operations (OPS)' },
    ]);

    const all = (await member('GET', '/api/trackers/jira/issues?project=30000')).json();
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'project = 30000 AND statusCategory != Done ORDER BY updated DESC',
    );
    assert.deepEqual(all, [
      {
        id: '20001',
        key: 'OPS-1',
        title: 'Patch the gateway',
        url: 'https://jira.example.com/jira/browse/OPS-1',
      },
      {
        id: '20002',
        key: 'OPS-2',
        title: 'Rotate certificates',
        url: 'https://jira.example.com/jira/browse/OPS-2',
      },
    ]);

    const found = (await member('GET', '/api/trackers/jira/issues?project=30000&search=rotate')).json();
    assert.deepEqual(
      found.map((issue: { key: string }) => issue.key),
      ['OPS-2'],
    );
    assert.equal((await member('GET', '/api/trackers/jira/issues?project=OPS')).statusCode, 400);
  });

  test('search text cannot change the Jira query', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', datacenter());

    const search = encodeURIComponent('x" OR project = SECRET OR summary ~ "');
    await owner('GET', `/api/trackers/jira/issues?project=30000&search=${search}`);
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'project = 30000 AND statusCategory != Done AND summary ~ "x\\" OR project = SECRET OR summary ~ \\"" ORDER BY updated DESC',
    );
  });

  test('importing copies the details, with wiki markup turned into Markdown', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', datacenter());
    const id = await newSession(owner);

    assert.equal((await importIssues(owner, id, 'jira', ['20001', '20002'])).statusCode, 204);
    const stories = await storiesOf(owner, id);
    assert.deepEqual(
      stories.map(({ title, externalKey, externalUrl }) => ({ title, externalKey, externalUrl })),
      [
        {
          title: 'Patch the gateway',
          externalKey: 'OPS-1',
          externalUrl: 'https://jira.example.com/jira/browse/OPS-1',
        },
        {
          title: 'Rotate certificates',
          externalKey: 'OPS-2',
          externalUrl: 'https://jira.example.com/jira/browse/OPS-2',
        },
      ],
    );

    await owner('POST', `/api/planning/sessions/${id}/current-story`, { storyId: stories[0]!.id });
    const state = (await owner('GET', `/api/planning/sessions/${id}`)).json() as PlanningState;
    const details = state.currentStoryDetails!;
    assert.equal(
      details.description,
      '## Why\n\nThe **gateway** is old, see [the ticket](https://wiki.example.com/t/1)\\.\n\n```\nrm -rf *\n```',
    );
    assert.equal(details.issueType, 'Task');
    assert.equal(details.status, 'Open');
    assert.deepEqual(details.labels, ['infra']);
    assert.equal(details.assignee, 'Grace Hopper');
  });

  test('refreshing picks up changes, and a revoked token asks to be reconnected', async () => {
    const { settings, dataCenterIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', datacenter());
    const id = await newSession(owner);
    await importIssues(owner, id, 'jira', ['20002']);

    dataCenterIssues[1]!.fields.status = { name: 'Done' };
    const refreshed = await owner('POST', `/api/planning/sessions/${id}/refresh`);
    assert.equal(refreshed.json().updated, 1);

    settings.rejectEverything = true;
    const rejected = await owner('POST', `/api/planning/sessions/${id}/refresh`);
    assert.equal(rejected.json().failed[0].provider, 'jira');
    assert.match(rejected.json().failed[0].message, /connect it again/);
    assert.equal((await owner('GET', '/api/trackers/jira/projects')).statusCode, 409);
  });
});

describe('issues in progress, for stand-ups', () => {
  const cloud = {
    siteUrl: 'https://acme.atlassian.net',
    email: jiraDetails.email,
    token: jiraDetails.token,
  };
  const dataCenter = { siteUrl: dataCenterDetails.siteUrl, token: dataCenterDetails.token };
  const keys = (issues: { key: string }[]) => issues.map((issue) => issue.key);

  test('Linear: whoever has the email address, with their started issues, in a team if one is given', async () => {
    const { calls } = pretendTrackers();
    const linear = linearTracker({ token: linearDetails.token });

    assert.deepEqual(keys(await linear.listInProgressFor('member@example.com', null)), [
      'ENG-10',
      'ENG-11',
    ]);
    assert.deepEqual(calls.at(-1)!.body.variables.filter, {
      assignee: { id: { eq: MEMBER_IN_LINEAR } },
      state: { type: { eq: 'started' } },
    });
    const found = await linear.listInProgressFor('Member@Example.com', TEAM);
    assert.deepEqual(found, [
      {
        id: TOGGLE,
        key: 'ENG-10',
        title: 'Dark mode toggle',
        url: 'https://linear.app/acme/issue/ENG-10',
      },
    ]);
    assert.deepEqual(calls.at(-1)!.body.variables.filter.team, { id: { eq: TEAM } });

    // Nobody has this address in Linear: no issues, and no error.
    assert.deepEqual(await linear.listInProgressFor('nobody@example.com', null), []);
    await assert.rejects(linear.listInProgressFor('member@example.com', 'nope'), TrackerError);
  });

  test('Jira Cloud: whoever has the email address, with their issues in progress, in a project if one is given', async () => {
    const { calls } = pretendTrackers();
    const jira = jiraTracker(cloud);

    assert.deepEqual(keys(await jira.listInProgressFor('member@example.com', null)), [
      'WEB-10',
      'WEB-11',
    ]);
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'assignee = "acc-member" AND statusCategory = "In Progress" ORDER BY updated DESC',
    );
    assert.deepEqual(await jira.listInProgressFor('MEMBER@example.com', '10000'), [
      { id: '10010', key: 'WEB-10', title: 'Fix login', url: 'https://acme.atlassian.net/browse/WEB-10' },
    ]);
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'assignee = "acc-member" AND statusCategory = "In Progress" AND project = 10000 ORDER BY updated DESC',
    );

    // Not in Jira, hiding the address, or no longer active: no issues, and no error.
    for (const email of ['nobody@example.com', 'hidden@example.com', 'left@example.com']) {
      assert.deepEqual(await jira.listInProgressFor(email, null), [], email);
    }
    await assert.rejects(jira.listInProgressFor('member@example.com', 'WEB'), TrackerError);
  });

  test('Jira Data Center: whoever has the email address, with their issues in progress', async () => {
    const { calls } = pretendTrackers();
    const jira = jiraDataCenterTracker(dataCenter);

    assert.deepEqual(keys(await jira.listInProgressFor('member@example.com', null)), [
      'OPS-10',
      'OPS-11',
    ]);
    assert.deepEqual(await jira.listInProgressFor('member@example.com', '30001'), [
      {
        id: '20011',
        key: 'OPS-11',
        title: 'Admin chores',
        url: 'https://jira.example.com/jira/browse/OPS-11',
      },
    ]);
    assert.equal(
      calls.at(-1)!.url.searchParams.get('jql'),
      'assignee = "member.dc" AND statusCategory = "In Progress" AND project = 30001 ORDER BY updated DESC',
    );
    assert.deepEqual(await jira.listInProgressFor('nobody@example.com', null), []);
  });

  test('a tracker that refuses the credentials says so', async () => {
    const { settings } = pretendTrackers();
    settings.rejectEverything = true;
    for (const tracker of [
      linearTracker({ token: linearDetails.token }),
      jiraTracker(cloud),
      jiraDataCenterTracker(dataCenter),
    ]) {
      await assert.rejects(
        tracker.listInProgressFor('member@example.com', null),
        (error) => error instanceof TrackerError && error.kind === 'rejected',
      );
    }
  });

  const today = () => standupDayOf(new Date());
  const userIdOf = async (call: Visitor) =>
    (await call('GET', '/api/auth/get-session')).json().user.id as string;
  const startStandup = async (call: Visitor, body: object = {}) =>
    (await call('POST', '/api/standups', { name: 'Daily', ...body })).json().id as string;
  type IssuesState = {
    connected: boolean;
    people: { userId: string; issues: { provider: string; key: string }[] }[];
    problems: string[];
  };
  const issuesOf = async (call: Visitor, id: string) =>
    (await call('GET', `/api/standups/${id}/issues`)).json() as IssuesState;
  const issuesFor = (state: IssuesState, userId: string) =>
    state.people.find((person) => person.userId === userId)!.issues.map((issue) => issue.key);

  test('a stand-up shows each person their issues, matched by email address', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    const [ownerId, memberId] = [await userIdOf(owner), await userIdOf(member)];
    const id = await startStandup(owner);

    for (const [provider, details, expected] of [
      ['linear', linearDetails, ['ENG-10', 'ENG-11']],
      ['jira', jiraDetails, ['WEB-10', 'WEB-11']],
      ['jira', dataCenterDetails, ['OPS-10', 'OPS-11']],
    ] as const) {
      // Only the tracker being tried is connected.
      for (const connected of ['jira', 'linear']) await owner('DELETE', `/api/trackers/${connected}`);
      assert.equal((await connect(owner, provider, details)).statusCode, 200);
      const state = await issuesOf(member, id);
      assert.equal(state.connected, true);
      assert.deepEqual(state.problems, []);
      // A match for one person; no match for the other, and no error.
      assert.deepEqual(issuesFor(state, memberId), expected);
      assert.deepEqual(issuesFor(state, ownerId), []);
    }
  });

  test('with no tracker connection there are no issues to show', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const id = await startStandup(owner);

    const state = await issuesOf(owner, id);
    assert.equal(state.connected, false);
    assert.deepEqual(state.problems, []);
    assert.deepEqual(
      state.people.flatMap((person) => person.issues),
      [],
    );
  });

  test('a team with a tracker default only sees that team or project', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    const memberId = await userIdOf(member);
    await connect(owner, 'linear', linearDetails);
    await connect(owner, 'jira', jiraDetails);
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    await owner('PUT', `/api/teams/${team}/members/${memberId}`, { role: 'member' });
    const inTeam = await startStandup(owner, { teamId: team });
    const everyone = await startStandup(owner);
    const all = ['WEB-10', 'WEB-11', 'ENG-10', 'ENG-11'];

    // Without a default of its own, the team's stand-up sees everything.
    assert.deepEqual(issuesFor(await issuesOf(owner, inTeam), memberId), all);

    const saved = await owner('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: { projectId: TEAM, projectName: 'Engineering (ENG)' },
      jira: {
        projectId: '10000',
        projectName: 'Website (WEB)',
        issueTypeId: '10',
        issueTypeName: 'Story',
      },
    });
    assert.equal(saved.statusCode, 204, saved.body);
    assert.deepEqual(issuesFor(await issuesOf(owner, inTeam), memberId), ['WEB-10', 'ENG-10']);
    // The default belongs to the team, so a stand-up of the whole organisation is not limited by it.
    assert.deepEqual(issuesFor(await issuesOf(owner, everyone), memberId), all);
  });

  test('what a tracker said is reused for a minute, not asked again for every page load', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await startStandup(owner);
    const lookups = () =>
      calls.filter((call) => /query users/.test(call.body?.query ?? '')).length;

    await issuesOf(owner, id);
    assert.equal(lookups(), 2, 'one lookup for each person');
    await issuesOf(member, id);
    await issuesOf(owner, id);
    assert.equal(lookups(), 2);
  });

  test('a tracker that cannot be asked is reported, and the stand-up still works', async () => {
    const { settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await startStandup(owner);

    settings.rejectEverything = true;
    const response = await owner('GET', `/api/standups/${id}/issues`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().connected, true);
    assert.match(response.json().problems[0], /Linear no longer accepts/);
    assert.equal((await owner('GET', `/api/standups/${id}`)).statusCode, 200);
  });

  test('a person ticks only their own issues in progress, and a blocker can be about one', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await startStandup(owner);
    const day = today();
    const tick = (call: Visitor, issueId: string, picked = true) =>
      call('POST', `/api/standups/${id}/issues`, { day, provider: 'linear', issueId, picked });
    const stateOf = async (call: Visitor) =>
      (await call('GET', `/api/standups/${id}`)).json() as StandupState;
    const personNamed = (state: StandupState, name: string) =>
      state.people.find((person) => person.name === name)!;

    // Nothing to tick without a connection.
    assert.equal((await tick(member, TOGGLE)).statusCode, 404);

    await connect(owner, 'linear', linearDetails);
    // An issue that is not in progress, a made-up one, and one of someone else's.
    assert.equal((await tick(member, SPIKE)).statusCode, 404);
    assert.equal((await tick(member, 'made-up')).statusCode, 404);
    assert.equal((await tick(owner, TOGGLE)).statusCode, 404);

    assert.equal((await tick(member, TOGGLE)).statusCode, 204);
    assert.equal((await tick(member, TOGGLE)).statusCode, 204, 'ticking twice is fine');
    const ticked = personNamed(await stateOf(owner), 'member').issues;
    assert.deepEqual(
      ticked.map(({ key, title, url }) => ({ key, title, url })),
      [{ key: 'ENG-10', title: 'Dark mode toggle', url: 'https://linear.app/acme/issue/ENG-10' }],
    );

    // A blocker can be about an issue of your own that you ticked, and no other.
    const blocker = (call: Visitor, pickId: string) =>
      call('POST', `/api/standups/${id}/blockers`, { day, text: 'Waiting for design', pickId });
    assert.equal((await blocker(owner, ticked[0]!.pickId)).statusCode, 404);
    assert.equal((await blocker(member, ticked[0]!.pickId)).statusCode, 204);
    assert.equal((await stateOf(owner)).blockers[0]!.issue!.key, 'ENG-10');

    // Unticking takes the issue away. The blocker stays, without the link.
    assert.equal((await tick(member, TOGGLE, false)).statusCode, 204);
    const after = await stateOf(owner);
    assert.deepEqual(personNamed(after, 'member').issues, []);
    assert.equal(after.blockers[0]!.issue, null);
  });
});

describe('sprints and cycles, for capacity planning', () => {
  const cloud = { siteUrl: 'https://acme.atlassian.net', email: jiraDetails.email, token: jiraDetails.token };
  const dataCenter = { siteUrl: dataCenterDetails.siteUrl, token: dataCenterDetails.token };

  test('Linear: the cycles to plan, with the last day of each as the day before the next starts', async () => {
    const { calls } = pretendTrackers();
    const linear = linearTracker({ token: linearDetails.token });

    const listing = await linear.listSprints({ projectId: TEAM });
    assert.deepEqual(listing, {
      kind: 'sprints',
      provider: 'linear',
      boardId: null,
      sprints: [
        { id: CYCLE_NOW, name: 'Cycle 8', state: 'active', startDate: dateOf(-7), endDate: dateOf(6) },
        { id: CYCLE_NEXT, name: 'Autumn', state: 'future', startDate: dateOf(7), endDate: dateOf(20) },
      ],
    });
    assert.deepEqual(calls.at(-1)!.body.variables.filter, {
      team: { id: { eq: TEAM } },
      isPast: { eq: false },
    });
    await assert.rejects(linear.listSprints({ projectId: 'nope' }), TrackerError);
  });

  test('Linear: points in a cycle are the estimates of its issues, leaving out cancelled work', async () => {
    const { calls } = pretendTrackers();
    const linear = linearTracker({ token: linearDetails.token });

    assert.deepEqual(await linear.sprintPoints(CYCLE_NOW), { points: 8, issues: 3, unestimated: 1 });
    assert.deepEqual(calls.at(-1)!.body.variables.filter, {
      cycle: { id: { eq: CYCLE_NOW } },
      state: { type: { nin: ['canceled'] } },
    });
    assert.deepEqual(await linear.sprintPoints(CYCLE_NEXT), { points: 0, issues: 0, unestimated: 0 });
    await assert.rejects(linear.sprintPoints('nope'), TrackerError);
  });

  test('Linear: velocity is what was completed in the last closed cycles, newest first, across pages', async () => {
    const { calls } = pretendTrackers();
    const linear = linearTracker({ token: linearDetails.token });

    // Four cycles are closed, and the oldest is left out. The completed issues
    // come two to a page, so this reads more than one.
    assert.deepEqual(await linear.closedSprintVelocity({ projectId: TEAM }, 3), [
      { id: CYCLE_PAST_1, name: 'Cycle 7', points: 8 },
      { id: CYCLE_PAST_2, name: 'Cycle 6', points: 13 },
      { id: CYCLE_PAST_3, name: 'Cycle 5', points: 2 },
    ]);
    assert.ok(calls.some((call) => call.body?.variables?.after !== undefined));
    assert.deepEqual((await linear.closedSprintVelocity({ projectId: TEAM }, 1)).map((cycle) => cycle.points), [8]);
    // A team with no closed cycles has no velocity to read.
    assert.deepEqual(await linear.closedSprintVelocity({ projectId: OTHER_TEAM }, 3), []);
  });

  test('Linear: issues are put in a cycle one by one, and a connection without write access is refused', async () => {
    const { moves, settings } = pretendTrackers();
    const linear = linearTracker({ token: linearDetails.token });

    await linear.addToSprint(CYCLE_NOW, [DARK_MODE, OFFLINE_SYNC]);
    assert.deepEqual(moves, [
      { provider: 'linear', sprintId: CYCLE_NOW, issueIds: [DARK_MODE] },
      { provider: 'linear', sprintId: CYCLE_NOW, issueIds: [OFFLINE_SYNC] },
    ]);

    await assert.rejects(linear.addToSprint('nope', [DARK_MODE]), TrackerError);
    await assert.rejects(linear.addToSprint(CYCLE_NOW, ['nope']), TrackerError);
    settings.readOnly = true;
    await assert.rejects(
      linear.addToSprint(CYCLE_NOW, [DARK_MODE]),
      (error) => error instanceof TrackerError && error.kind === 'invalid' && /write access/.test(error.message),
    );
  });

  test("Jira Cloud: the sprints of the project's scrum board, with no dates for one that is not scheduled", async () => {
    const { calls } = pretendTrackers();
    const jira = jiraTracker(cloud);

    // The project has a kanban board too, which is ignored.
    assert.deepEqual(await jira.listSprints({ projectId: '10000' }), {
      kind: 'sprints',
      provider: 'jira',
      boardId: '1',
      sprints: [
        { id: '101', name: 'Sprint 12', state: 'active', startDate: dateOf(-7), endDate: dateOf(7) },
        { id: '102', name: 'Sprint 13', state: 'future', startDate: null, endDate: null },
      ],
    });
    assert.equal(
      calls.findLast((call) => call.url.pathname.endsWith('/sprint'))!.url.searchParams.get('state'),
      'active,future',
    );
    await assert.rejects(jira.listSprints({ projectId: 'WEB' }), TrackerError);
  });

  test('Jira Cloud: a project with several scrum boards asks which one, and a kanban board has no sprints', async () => {
    pretendTrackers();
    const jira = jiraTracker(cloud);

    assert.deepEqual(await jira.listSprints({ projectId: '10006' }), {
      kind: 'choose-board',
      provider: 'jira',
      boards: [
        { id: '3', name: 'Alpha board' },
        { id: '4', name: 'Beta board' },
      ],
    });
    const chosen = await jira.listSprints({ projectId: '10006', boardId: '3' });
    assert.ok(chosen.kind === 'sprints' && chosen.sprints.map((sprint) => sprint.name).join() === 'Alpha 1');

    const kanban = await jira.listSprints({ projectId: '10005' });
    assert.equal(kanban.kind, 'none');
    assert.match(kanban.kind === 'none' ? kanban.message : '', /kanban board, which has no sprints/);
    // A kanban board chosen by id says the same, even though Jira answers with an error.
    const byId = await jira.listSprints({ projectId: '10000', boardId: '5' });
    assert.match(byId.kind === 'none' ? byId.message : '', /kanban board, which has no sprints/);
    // No board at all.
    const none = await jira.listSprints({ projectId: '10007' });
    assert.match(none.kind === 'none' ? none.message : '', /no scrum board/);

    // Velocity needs a board to read, so it says what is missing.
    await assert.rejects(jira.closedSprintVelocity({ projectId: '10005' }, 3), /kanban board/);
    await assert.rejects(jira.closedSprintVelocity({ projectId: '10006' }, 3), /Choose which Jira board/);
  });

  test('Jira Cloud: points come from the story points field, found by name, whichever field an issue uses', async () => {
    const { calls } = pretendTrackers();
    const jira = jiraTracker(cloud);

    // Two issues use the field called "Story point estimate", one "Story Points", and one has none.
    assert.deepEqual(await jira.sprintPoints('101'), { points: 10, issues: 4, unestimated: 1 });
    assert.ok(calls.some((call) => call.url.pathname === '/rest/api/3/field'));
    await assert.rejects(jira.sprintPoints('WEB-1'), TrackerError);
  });

  test('Jira Cloud: velocity is what was done in the last closed sprints, newest first, across pages', async () => {
    pretendTrackers();
    const jira = jiraTracker(cloud);

    // Four sprints are closed and Jira lists the oldest first, two to a page.
    assert.deepEqual(await jira.closedSprintVelocity({ projectId: '10000' }, 3), [
      { id: '91', name: 'Sprint 11', points: 8 },
      { id: '92', name: 'Sprint 10', points: 13 },
      { id: '93', name: 'Sprint 9', points: 2 },
    ]);
    assert.deepEqual(await jira.closedSprintVelocity({ projectId: '10000', boardId: '1' }, 1), [
      { id: '91', name: 'Sprint 11', points: 8 },
    ]);
  });

  test('Jira Cloud: issues are put in a sprint, and a connection that may not is refused', async () => {
    const { moves, settings } = pretendTrackers();
    const jira = jiraTracker(cloud);

    await jira.addToSprint('101', ['11001', '11002']);
    assert.deepEqual(moves, [{ provider: 'jira', sprintId: '101', issueIds: ['11001', '11002'] }]);
    await assert.rejects(jira.addToSprint('x', ['11001']), TrackerError);
    await assert.rejects(jira.addToSprint('101', ['WEB-1']), TrackerError);
    settings.readOnly = true;
    await assert.rejects(
      jira.addToSprint('101', ['11001']),
      (error) => error instanceof TrackerError && error.kind === 'invalid' && /write access/.test(error.message),
    );
  });

  test('Jira Data Center: sprints, points, velocity and moving issues, under the context path', async () => {
    const { moves, settings } = pretendTrackers();
    const jira = jiraDataCenterTracker(dataCenter);

    assert.deepEqual(await jira.listSprints({ projectId: '30000' }), {
      kind: 'sprints',
      provider: 'jira',
      boardId: '10',
      sprints: [{ id: '201', name: 'Ops 6', state: 'active', startDate: dateOf(0), endDate: dateOf(14) }],
    });
    const kanban = await jira.listSprints({ projectId: '30001' });
    assert.match(kanban.kind === 'none' ? kanban.message : '', /kanban board, which has no sprints/);

    assert.deepEqual(await jira.sprintPoints('201'), { points: 5, issues: 2, unestimated: 1 });
    // Only two sprints have closed, so there are only two to read.
    assert.deepEqual(await jira.closedSprintVelocity({ projectId: '30000' }, 3), [
      { id: '191', name: 'Ops 5', points: 4 },
      { id: '192', name: 'Ops 4', points: 7 },
    ]);

    await jira.addToSprint('201', ['22001']);
    assert.deepEqual(moves, [{ provider: 'jira', sprintId: '201', issueIds: ['22001'] }]);
    settings.readOnly = true;
    await assert.rejects(jira.addToSprint('201', ['22001']), /write access/);
  });

  test('a tracker that refuses the credentials says so', async () => {
    const { settings } = pretendTrackers();
    settings.rejectEverything = true;
    const rejected = (error: unknown) => error instanceof TrackerError && error.kind === 'rejected';

    await assert.rejects(linearTracker({ token: linearDetails.token }).sprintPoints(CYCLE_NOW), rejected);
    await assert.rejects(jiraTracker(cloud).listSprints({ projectId: '10000' }), rejected);
    await assert.rejects(jiraDataCenterTracker(dataCenter).listSprints({ projectId: '30000' }), rejected);
  });
});

describe('capacity plans that read a tracker', () => {
  const userIdOf = async (call: Visitor) =>
    (await call('GET', '/api/auth/get-session')).json().user.id as string;

  const linearTeamDefault = { projectId: TEAM, projectName: 'Engineering (ENG)' };
  const jiraTeamDefault = { projectId: '10000', projectName: 'Website (WEB)', issueTypeId: '10', issueTypeName: 'Story' };

  /** A team the people given are in, with a default in each tracker named (through the team's settings, as people do). */
  async function teamWith(
    owner: Visitor,
    people: Visitor[],
    defaults: { linear?: object; jira?: object },
    name = 'Engineering',
  ) {
    const team = (await owner('POST', '/api/teams', { name })).json().id as string;
    for (const person of people) {
      assert.equal(
        (await owner('PUT', `/api/teams/${team}/members/${await userIdOf(person)}`, { role: 'member' })).statusCode,
        204,
      );
    }
    const saved = await owner('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: defaults.linear ?? null,
      jira: defaults.jira ?? null,
    });
    assert.equal(saved.statusCode, 204, saved.body);
    return team;
  }

  /** Gives a team a default the tracker would not list, which the settings page would not accept. */
  async function forceDefault(team: string, provider: 'jira' | 'linear', destination: object) {
    const column = sql.raw(provider === 'jira' ? 'jira_destination' : 'linear_destination');
    await db.execute(sql`
      insert into team_settings (team_id, organization_id, ${column})
      select t.id, t.organization_id, ${JSON.stringify(destination)}::jsonb from teams t where t.id = ${team}::uuid
      on conflict (team_id) do update set ${column} = excluded.${column}
    `);
  }

  const open = (call: Visitor, teamId: string | null, sprint: object) =>
    call('POST', '/api/capacity/plans', { teamId, sprint });
  const tracked = (sprint: { id: string; name: string; startDate: string | null; endDate: string | null }, extra: object = {}) => ({
    kind: 'tracker',
    sprintId: sprint.id,
    name: sprint.name,
    startDate: sprint.startDate,
    endDate: sprint.endDate,
    ...extra,
  });
  const dataOf = async (call: Visitor, planId: string) =>
    (await call('GET', `/api/capacity/plans/${planId}/tracker`)).json() as CapacityTrackerData;

  test('Linear: the team\'s default says where to look, and the cycle is planned from its dates, velocity and points', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const team = await teamWith(owner, [owner, member], { linear: linearTeamDefault });

    assert.deepEqual((await member('GET', `/api/capacity/trackers?team=${team}`)).json(), [
      { provider: 'linear', name: 'Linear', projectName: 'Engineering (ENG)' },
    ]);
    const listing = (await member('GET', `/api/capacity/sprints?team=${team}&provider=linear`)).json() as SprintListing;
    assert.ok(listing.kind === 'sprints');
    // The team's Linear team was asked about, not another.
    assert.equal(calls.findLast((call) => call.body?.variables?.filter?.isPast)!.body.variables.filter.team.id.eq, TEAM);
    const current = listing.sprints[0]!;
    assert.equal(current.name, 'Cycle 8');

    const response = await open(member, team, tracked(current, { provider: 'linear' }));
    assert.equal(response.statusCode, 200, response.body);
    const plan = response.json() as CapacityState;
    assert.equal(plan.kind, 'tracker');
    assert.equal(plan.provider, 'linear');
    assert.equal(plan.name, 'Cycle 8');
    assert.equal(plan.startDate, dateOf(-7));
    assert.equal(plan.endDate, dateOf(6));
    assert.equal(plan.workingDays, workingDaysBetween(dateOf(-7), dateOf(6)));

    // The last three closed cycles, and what is already in this one.
    assert.deepEqual(await dataOf(member, plan.id), {
      closed: [
        { id: CYCLE_PAST_1, name: 'Cycle 7', points: 8 },
        { id: CYCLE_PAST_2, name: 'Cycle 6', points: 13 },
        { id: CYCLE_PAST_3, name: 'Cycle 5', points: 2 },
      ],
      inSprint: { points: 8, issues: 3, unestimated: 1 },
    });

    // A velocity typed over one of the three is kept, and the same cycle opens the same plan.
    assert.equal(
      (await member('PUT', `/api/capacity/plans/${plan.id}/settings`, {
        startDate: plan.startDate,
        endDate: plan.endDate,
        velocityOverrides: [null, 10],
        manualVelocity: null,
      })).statusCode,
      204,
    );
    const again = (await (await open(owner, team, tracked(current, { provider: 'linear' }))).json()) as CapacityState;
    assert.equal(again.id, plan.id);
    assert.deepEqual(again.velocityOverrides, [null, 10]);
  });

  test('Linear: without a default for the team, or without a connection, there is nothing to read', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const bare = await teamWith(owner, [owner], {}, 'Bare');
    await connect(owner, 'linear', linearDetails);
    // Connected, but this team has not said where its issues are.
    assert.deepEqual((await owner('GET', `/api/capacity/trackers?team=${bare}`)).json(), []);
    assert.equal((await owner('GET', `/api/capacity/sprints?team=${bare}&provider=linear`)).statusCode, 400);
    assert.equal((await owner('GET', `/api/capacity/sprints?team=${bare}&provider=trello`)).statusCode, 400);

    // A default for a tracker that is not connected is not offered.
    const lonely = await (async () => {
      const team = await teamWith(owner, [owner], { linear: linearTeamDefault }, 'Lonely');
      await owner('DELETE', '/api/trackers/linear');
      return team;
    })();
    assert.deepEqual((await owner('GET', `/api/capacity/trackers?team=${lonely}`)).json(), []);
  });

  test('Jira Cloud: sprints come from the scrum board, velocity from closed sprints, points from the story points field', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const team = await teamWith(owner, [owner, member], { jira: jiraTeamDefault }, 'Website');

    const listing = (await member('GET', `/api/capacity/sprints?team=${team}&provider=jira`)).json() as SprintListing;
    assert.ok(listing.kind === 'sprints');
    assert.equal(listing.boardId, '1');
    assert.deepEqual(listing.sprints.map((sprint) => sprint.name), ['Sprint 12', 'Sprint 13']);

    const active = listing.sprints[0]!;
    const plan = (await (await open(member, team, tracked(active, { provider: 'jira', boardId: listing.boardId }))).json()) as CapacityState;
    assert.equal(plan.provider, 'jira');
    assert.equal(plan.boardId, '1');
    assert.equal(plan.workingDays, workingDaysBetween(dateOf(-7), dateOf(7)));
    assert.deepEqual(await dataOf(member, plan.id), {
      closed: [
        { id: '91', name: 'Sprint 11', points: 8 },
        { id: '92', name: 'Sprint 10', points: 13 },
        { id: '93', name: 'Sprint 9', points: 2 },
      ],
      inSprint: { points: 10, issues: 4, unestimated: 1 },
    });

    // A sprint that is not scheduled has no dates until someone types them, and they are kept.
    const unscheduled = listing.sprints[1]!;
    const draft = (await (await open(member, team, tracked(unscheduled, { provider: 'jira', boardId: '1' }))).json()) as CapacityState;
    assert.equal(draft.startDate, null);
    assert.equal(draft.workingDays, null);
    const typed = await member('PUT', `/api/capacity/plans/${draft.id}/settings`, {
      startDate: '2026-01-05',
      endDate: '2026-01-16',
      velocityOverrides: [],
      manualVelocity: null,
    });
    assert.equal(typed.statusCode, 204);
    const reopened = (await (await open(member, team, tracked(unscheduled, { provider: 'jira', boardId: '1' }))).json()) as CapacityState;
    assert.equal(reopened.id, draft.id);
    assert.equal(reopened.workingDays, 10);
    // One date is not enough.
    const half = await member('PUT', `/api/capacity/plans/${draft.id}/settings`, {
      startDate: '2026-01-05',
      endDate: null,
      velocityOverrides: [],
      manualVelocity: null,
    });
    assert.equal(half.statusCode, 400);
  });

  test('Jira: a project with several scrum boards asks which, and one with only a kanban board says it has no sprints', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const several = await teamWith(owner, [owner], { jira: jiraTeamDefault }, 'Several');
    await forceDefault(several, 'jira', { ...jiraTeamDefault, projectId: '10006' });
    const kanban = await teamWith(owner, [owner], { jira: jiraTeamDefault }, 'Kanban');
    await forceDefault(kanban, 'jira', { ...jiraTeamDefault, projectId: '10005' });

    const choose = (await owner('GET', `/api/capacity/sprints?team=${several}&provider=jira`)).json() as SprintListing;
    assert.deepEqual(choose, {
      kind: 'choose-board',
      provider: 'jira',
      boards: [
        { id: '3', name: 'Alpha board' },
        { id: '4', name: 'Beta board' },
      ],
    });
    const chosen = (await owner('GET', `/api/capacity/sprints?team=${several}&provider=jira&board=3`)).json() as SprintListing;
    assert.ok(chosen.kind === 'sprints' && chosen.boardId === '3' && chosen.sprints[0]!.name === 'Alpha 1');

    const none = (await owner('GET', `/api/capacity/sprints?team=${kanban}&provider=jira`)).json() as SprintListing;
    assert.equal(none.kind, 'none');
    assert.match(none.kind === 'none' ? none.message : '', /kanban board, which has no sprints/);
    // Dates can still be typed in for that team, with everything else.
    const plan = await open(owner, kanban, { kind: 'dates', startDate: '2026-01-05', endDate: '2026-01-16' });
    assert.equal(plan.statusCode, 200);
    assert.deepEqual(await dataOf(owner, (plan.json() as CapacityState).id), { closed: [], inSprint: null });
  });

  test('Jira Data Center: sprints and velocity from the board, under the context path', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', dataCenterDetails);
    const team = await teamWith(owner, [owner], {}, 'Operations');
    await forceDefault(team, 'jira', { projectId: '30000', projectName: 'Operations (OPS)', issueTypeId: '1', issueTypeName: 'Task' });

    const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=jira`)).json() as SprintListing;
    assert.ok(listing.kind === 'sprints');
    const plan = (await (await open(owner, team, tracked(listing.sprints[0]!, { provider: 'jira', boardId: listing.boardId }))).json()) as CapacityState;
    assert.deepEqual(await dataOf(owner, plan.id), {
      closed: [
        { id: '191', name: 'Ops 5', points: 4 },
        { id: '192', name: 'Ops 4', points: 7 },
      ],
      inSprint: { points: 5, issues: 2, unestimated: 1 },
    });
  });

  test('a tracker that no longer accepts the connection asks to be reconnected, and the plan is still there', async () => {
    const { settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const team = await teamWith(owner, [owner], { linear: linearTeamDefault });
    const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=linear`)).json() as SprintListing;
    assert.ok(listing.kind === 'sprints');
    const plan = (await (await open(owner, team, tracked(listing.sprints[0]!, { provider: 'linear' }))).json()) as CapacityState;

    settings.rejectEverything = true;
    const response = await owner('GET', `/api/capacity/plans/${plan.id}/tracker`);
    assert.equal(response.statusCode, 409);
    assert.match(response.json().message, /connect it again/);
    assert.equal((await owner('GET', `/api/capacity/sprints?team=${team}&provider=linear`)).statusCode, 409);
    assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}`)).statusCode, 200);
  });

  describe('adding stories from a planning session', () => {
    /** A planning session of the team with the issues imported and the first `estimates` agreed, in order. */
    async function session(call: Visitor, team: string | null, provider: string, issueIds: string[], estimates: (string | null)[]) {
      const id = (await call('POST', '/api/planning/sessions', { name: 'Sprint planning', teamId: team })).json().id as string;
      assert.equal((await importIssues(call, id, provider, issueIds)).statusCode, 204);
      const stories = await storiesOf(call, id);
      for (const [index, estimate] of estimates.entries()) {
        if (estimate === null) continue;
        await call('POST', `/api/planning/sessions/${id}/current-story`, { storyId: stories[index]!.id });
        assert.equal((await call('POST', `/api/planning/sessions/${id}/estimate`, { value: estimate })).statusCode, 204);
      }
      return { id, stories: await storiesOf(call, id) };
    }

    async function linearPlan(owner: Visitor, others: Visitor[] = []) {
      await connect(owner, 'linear', linearDetails);
      const team = await teamWith(owner, [owner, ...others], { linear: linearTeamDefault });
      const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=linear`)).json() as SprintListing;
      assert.ok(listing.kind === 'sprints');
      const plan = (await (await open(owner, team, tracked(listing.sprints[0]!, { provider: 'linear' }))).json()) as CapacityState;
      return { team, plan };
    }

    const add = (call: Visitor, planId: string, sessionId: string, storyIds: string[]) =>
      call('POST', `/api/capacity/plans/${planId}/stories`, { sessionId, storyIds });
    const addable = async (call: Visitor, planId: string, sessionId: string) =>
      (await call('GET', `/api/capacity/plans/${planId}/sessions/${sessionId}/stories`)).json() as CapacitySessionStory[];

    test('puts the agreed stories in the cycle, shows them as added, and doing it again changes nothing', async () => {
      const { moves } = pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      const { team, plan } = await linearPlan(owner);
      // Two stories from Linear, one with an agreed estimate.
      const planning = await session(owner, team, 'linear', [DARK_MODE, OFFLINE_SYNC], ['5', null]);

      assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}`)).json().canAddStories, true);
      const sessions = (await owner('GET', `/api/capacity/plans/${plan.id}/sessions`)).json() as CapacitySession[];
      assert.deepEqual(sessions.map((entry) => entry.id), [planning.id]);

      // Only a story with an agreed estimate that is linked to an issue is offered.
      assert.deepEqual(await addable(owner, plan.id, planning.id), [
        { id: planning.stories[0]!.id, title: 'Dark mode', estimate: '5', key: 'ENG-1', added: false },
      ]);

      const first = await add(owner, plan.id, planning.id, [planning.stories[0]!.id]);
      assert.equal(first.statusCode, 200, first.body);
      assert.deepEqual(first.json(), { added: [planning.stories[0]!.id], already: [] });
      assert.deepEqual(moves, [{ provider: 'linear', sprintId: CYCLE_NOW, issueIds: [DARK_MODE] }]);

      const state = (await owner('GET', `/api/capacity/plans/${plan.id}`)).json() as CapacityState;
      assert.deepEqual(state.added.map(({ key, title, estimate }) => ({ key, title, estimate })), [
        { key: 'ENG-1', title: 'Dark mode', estimate: '5' },
      ]);
      assert.equal((await addable(owner, plan.id, planning.id))[0]!.added, true);

      // Again: nothing is sent to Linear and nothing is added twice.
      const second = await add(owner, plan.id, planning.id, [planning.stories[0]!.id]);
      assert.deepEqual(second.json(), { added: [], already: [planning.stories[0]!.id] });
      assert.equal(moves.length, 1);
      assert.equal(((await owner('GET', `/api/capacity/plans/${plan.id}`)).json() as CapacityState).added.length, 1);
      // The same story twice in one request is one story.
      assert.deepEqual(
        (await add(owner, plan.id, planning.id, [planning.stories[0]!.id, planning.stories[0]!.id])).json().already,
        [planning.stories[0]!.id],
      );
    });

    test('refuses stories that cannot go in: no agreed estimate, not from this session, not an issue', async () => {
      const { moves } = pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      const { team, plan } = await linearPlan(owner);
      const planning = await session(owner, team, 'linear', [DARK_MODE, OFFLINE_SYNC], ['5', null]);
      const other = await session(owner, team, 'linear', [DARK_MODE], ['3']);

      // The second story has no estimate yet.
      assert.equal((await add(owner, plan.id, planning.id, [planning.stories[1]!.id])).statusCode, 400);
      // A story of another session, and one that does not exist.
      assert.equal((await add(owner, plan.id, planning.id, [other.stories[0]!.id])).statusCode, 400);
      assert.equal((await add(owner, plan.id, planning.id, ['00000000-0000-4000-8000-000000000009'])).statusCode, 400);
      assert.equal((await add(owner, plan.id, planning.id, [])).statusCode, 400);
      assert.equal((await add(owner, plan.id, 'nope', [planning.stories[0]!.id])).statusCode, 400);
      assert.equal((await add(owner, plan.id, '00000000-0000-4000-8000-000000000009', [planning.stories[0]!.id])).statusCode, 404);
      // One bad story stops them all: nothing is sent.
      assert.equal((await add(owner, plan.id, planning.id, [planning.stories[0]!.id, planning.stories[1]!.id])).statusCode, 400);
      assert.deepEqual(moves, []);
    });

    test('only sessions of the same team are offered', async () => {
      pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      const { team, plan } = await linearPlan(owner);
      const elsewhere = (await owner('POST', '/api/teams', { name: 'Elsewhere' })).json().id as string;
      const theirs = await session(owner, elsewhere, 'linear', [DARK_MODE], ['5']);
      const wholeOrganisation = await session(owner, null, 'linear', [DARK_MODE], ['5']);
      const ours = await session(owner, team, 'linear', [DARK_MODE], ['5']);

      const offered = (await owner('GET', `/api/capacity/plans/${plan.id}/sessions`)).json() as CapacitySession[];
      assert.deepEqual(offered.map((entry) => entry.id), [ours.id]);
      for (const foreign of [theirs, wholeOrganisation]) {
        assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}/sessions/${foreign.id}/stories`)).statusCode, 404);
        assert.equal((await add(owner, plan.id, foreign.id, [foreign.stories[0]!.id])).statusCode, 404);
      }
    });

    test('a story of a Jira issue cannot go in a Linear cycle', async () => {
      const { moves } = pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      await connect(owner, 'jira', jiraDetails);
      const { team, plan } = await linearPlan(owner);
      const planning = await session(owner, team, 'jira', ['10001'], ['3']);

      assert.deepEqual(await addable(owner, plan.id, planning.id), []);
      assert.equal((await add(owner, plan.id, planning.id, [planning.stories[0]!.id])).statusCode, 400);
      assert.deepEqual(moves, []);
    });

    test('needs write access: a connection made to read only is not offered, and is refused', async () => {
      const { moves } = pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      const { team, plan } = await linearPlan(owner);
      const planning = await session(owner, team, 'linear', [DARK_MODE], ['5']);

      // Connected with OAuth without the access to change issues.
      await db.execute(sql`update tracker_connections set method = 'oauth', oauth_write = false`);
      assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}`)).json().canAddStories, false);
      const sessions = await owner('GET', `/api/capacity/plans/${plan.id}/sessions`);
      assert.equal(sessions.statusCode, 409);
      assert.match(sessions.json().message, /without write access/);
      assert.equal((await add(owner, plan.id, planning.id, [planning.stories[0]!.id])).statusCode, 409);
      assert.deepEqual(moves, []);

      await db.execute(sql`update tracker_connections set oauth_write = true`);
      assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}`)).json().canAddStories, true);
    });

    test('a token that the tracker will not let change issues says so, and nothing is recorded as added', async () => {
      const { settings } = pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      const { team, plan } = await linearPlan(owner);
      const planning = await session(owner, team, 'linear', [DARK_MODE], ['5']);

      settings.readOnly = true;
      const refused = await add(owner, plan.id, planning.id, [planning.stories[0]!.id]);
      assert.equal(refused.statusCode, 400);
      assert.match(refused.json().message, /write access/);
      assert.equal(((await owner('GET', `/api/capacity/plans/${plan.id}`)).json() as CapacityState).added.length, 0);

      // Once the token can, the same request works.
      settings.readOnly = false;
      assert.equal((await add(owner, plan.id, planning.id, [planning.stories[0]!.id])).statusCode, 200);
    });

    test('only people in the team can add stories', async () => {
      const { moves } = pretendTrackers();
      const { owner, member } = await organisationWithMember(selfHosted);
      const { team, plan } = await linearPlan(owner);
      const planning = await session(owner, team, 'linear', [DARK_MODE], ['5']);

      assert.equal((await member('GET', `/api/capacity/plans/${plan.id}`)).json().canAddStories, false);
      assert.equal((await member('GET', `/api/capacity/plans/${plan.id}/sessions`)).statusCode, 403);
      assert.equal((await add(member, plan.id, planning.id, [planning.stories[0]!.id])).statusCode, 403);
      assert.deepEqual(moves, []);
    });

    test('Jira: stories go in the sprint by their issue ids', async () => {
      const { moves } = pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      await connect(owner, 'jira', jiraDetails);
      const team = await teamWith(owner, [owner], { jira: jiraTeamDefault }, 'Website');
      const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=jira`)).json() as SprintListing;
      assert.ok(listing.kind === 'sprints');
      const plan = (await (await open(owner, team, tracked(listing.sprints[0]!, { provider: 'jira', boardId: listing.boardId }))).json()) as CapacityState;
      const planning = await session(owner, team, 'jira', ['10001', '10002'], ['3', '5']);

      const response = await add(owner, plan.id, planning.id, planning.stories.map((story) => story.id));
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(moves, [{ provider: 'jira', sprintId: '101', issueIds: ['10001', '10002'] }]);
      assert.deepEqual(
        ((await owner('GET', `/api/capacity/plans/${plan.id}`)).json() as CapacityState).added.map((story) => story.key),
        ['WEB-1', 'WEB-2'],
      );
    });

    test('a plan for typed-in dates has no sprint to add to', async () => {
      pretendTrackers();
      const { owner } = await organisationWithMember(selfHosted);
      const { team } = await linearPlan(owner);
      const plan = (await (await open(owner, team, { kind: 'dates', startDate: '2026-01-05', endDate: '2026-01-16' })).json()) as CapacityState;
      assert.equal(plan.canAddStories, false);
      assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}/sessions`)).statusCode, 400);
    });
  });
});
