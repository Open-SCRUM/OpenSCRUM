// Imported from the sub-paths rather than 'jira.js' itself, which loads the
// clients for every Atlassian product and takes most of a second to do so.
import { createCloudClient } from 'jira.js/cloud';
import { createAgileClient } from 'jira.js/agile';
import { createServerClient } from 'jira.js/server';
import {
  isApiError,
  isAuthError,
  isConfigError,
  isForbiddenError,
  isNetworkError,
  isNotFoundError,
} from 'jira.js/core';
import {
  cardNumber,
  isoDateOf,
  type ClosedSprint,
  type SprintIssue,
  type SprintListing,
  type SprintPoints,
  type TrackerBoard,
  type TrackerIssue,
  type TrackerIssueFilter,
  type TrackerSprint,
  type TrackerStatus,
} from '@openscrum/shared';
import { ZodError } from 'zod';
import { adfToMarkdown } from './adf.ts';
import { adfDescription, wikiDescription } from './description.ts';
import { markdownToAdf } from './markdown.ts';
import { TrackerError, type IssueChanges, type SprintScope, type Tracker } from './tracker.ts';
import { adfToWiki, wikiToMarkdown } from './wiki.ts';

/**
 * Turns what someone typed into a Jira Cloud site address, or undefined if it
 * is not one. Only *.atlassian.net is accepted: that is what Jira Cloud uses,
 * and it stops the server being pointed at arbitrary or internal addresses.
 */
export function normaliseJiraSite(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.atlassian\.net$/.test(url.hostname)) {
    return undefined;
  }
  return `https://${url.hostname}`;
}

const isNumericId = (value: string) => /^\d+$/.test(value);

/** The name of a field that is an object, such as a status or an issue type. */
const nameOf = (value: unknown, key = 'name') => {
  const name = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : null;
  return typeof name === 'string' ? name : null;
};

/**
 * Turns what someone typed into the base address of a Jira Data Center server,
 * or undefined if it is not one. Any https address is accepted, including one
 * with a context path such as https://intranet.example.com/jira. https only,
 * because the personal access token travels with every request.
 */
export function normaliseJiraDataCenterUrl(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** The names Jira gives the story points field: team-managed projects, then company-managed ones. */
const STORY_POINT_NAMES = ['story point estimate', 'story points'];

/**
 * The story points fields among the fields an issue can be edited with (or
 * that the site has), best match first. The id of the field differs from one
 * site (and one kind of project) to the next, so it is found by what the field
 * is, never by id: a number field with one of Jira's story point names.
 */
export function storyPointsFields(
  fields: Record<string, { name?: string; schema?: { type?: string } }> | undefined,
): string[] {
  const candidates = Object.entries(fields ?? {}).filter(
    ([, field]) => field.schema?.type === 'number' && STORY_POINT_NAMES.includes(field.name?.toLowerCase() ?? ''),
  );
  candidates.sort(
    ([, a], [, b]) =>
      STORY_POINT_NAMES.indexOf(a.name!.toLowerCase()) - STORY_POINT_NAMES.indexOf(b.name!.toLowerCase()),
  );
  return candidates.map(([id]) => id);
}

/** The story points field to write to, or undefined if there is none. */
export const storyPointsField = (fields: Parameters<typeof storyPointsFields>[0]): string | undefined =>
  storyPointsFields(fields)[0];

/**
 * Writes a card to an issue's story points field. `api` is what differs
 * between Jira Cloud and Data Center: how to read what the issue can be edited
 * with, and how to set one field. Problems are found before anything is sent.
 */
async function writeStoryPoints(
  issue: { id: string; key: string },
  card: string,
  api: {
    editableFields: () => Promise<Parameters<typeof storyPointsField>[0]>;
    setField: (field: string, value: number) => Promise<void>;
  },
) {
  const points = cardNumber(card);
  if (points === null) {
    throw new TrackerError('invalid', `Story points are a number, so ${card} cannot be stored on ${issue.key}.`);
  }
  const gone = new TrackerError(
    'invalid',
    `${issue.key} no longer exists in Jira, or this connection cannot see it.`,
  );
  let fields;
  try {
    fields = await api.editableFields();
  } catch (error) {
    if (isNotFoundError(error)) throw gone;
    throw error;
  }
  const field = storyPointsField(fields);
  if (!field) {
    throw new TrackerError(
      'invalid',
      `${issue.key} has no story points field that can be edited. Add the story points field to the project's edit screen in Jira.`,
    );
  }
  try {
    await api.setField(field, points);
  } catch (error) {
    if (isNotFoundError(error)) throw gone;
    // Jira refuses a value it cannot take (a field that is not on the screen, say) with a 400.
    if (isApiError(error) && error.status === 400) {
      throw new TrackerError('invalid', `Jira would not accept ${card} as the story points of ${issue.key}.`);
    }
    throw error;
  }
}

/** The messages Jira gave with an error response, joined into one. */
function jiraSaid(error: { body?: unknown }): string {
  const body = error.body && typeof error.body === 'object' ? (error.body as Record<string, unknown>) : {};
  const messages = Array.isArray(body.errorMessages) ? body.errorMessages.map(String) : [];
  const fields =
    body.errors && typeof body.errors === 'object'
      ? Object.entries(body.errors as Record<string, unknown>).map(([field, message]) => `${field}: ${message}`)
      : [];
  return [...messages, ...fields].join(' ');
}

/**
 * What Jira said was wrong when it would not create an issue: its own
 * messages, such as a required field the create screen has no default for.
 */
function jiraProblems(error: unknown): TrackerError | undefined {
  if (isForbiddenError(error)) {
    return new TrackerError(
      'invalid',
      'Jira does not let this connection create issues in that project. Check that the connection has write access and the project allows it.',
    );
  }
  if (!isApiError(error) || error.status !== 400) return undefined;
  const said = jiraSaid(error);
  if (!said) return new TrackerError('invalid', 'Jira would not create the issue. Check the project and issue type.');
  const hint = /required/i.test(said)
    ? ' Give that field a default value in Jira, or take it off the create screen.'
    : '';
  return new TrackerError('invalid', `Jira would not create the issue: ${said}${hint}`);
}

/** Turns what Jira said when it would not change an issue into an error that says why. */
function jiraEditProblems(error: unknown, key: string): TrackerError | undefined {
  if (isForbiddenError(error)) {
    return new TrackerError(
      'invalid',
      `Jira does not let this connection change ${key}. Check that the connection has write access.`,
    );
  }
  if (isNotFoundError(error)) {
    return new TrackerError('invalid', `${key} no longer exists in Jira, or this connection cannot see it.`);
  }
  if (!isApiError(error) || error.status !== 400) return undefined;
  const said = jiraSaid(error);
  return new TrackerError(
    'invalid',
    said ? `Jira would not save the changes to ${key}: ${said}` : `Jira would not save the changes to ${key}.`,
  );
}

/** Jira labels are single words: one with a space in it would be refused. */
function checkJiraLabels(labels: readonly string[] = []) {
  const spaced = labels.find((label) => /\s/.test(label));
  if (spaced) throw new TrackerError('invalid', `Jira labels cannot contain spaces, so "${spaced}" cannot be added.`);
}

/** Labels added and removed, as Jira's update operations: the others an issue has stay. */
const labelUpdate = (labels: IssueChanges['labels']) =>
  labels && labels.add.length + labels.remove.length > 0
    ? { labels: [...labels.add.map((label) => ({ add: label })), ...labels.remove.map((label) => ({ remove: label }))] }
    : undefined;

/** When an issue last changed. jira.js reads Jira's stamp as a date. */
const stampOf = (value: unknown) =>
  value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null;

/** The id of the project a search result's fields say the issue is in. */
const projectOf = (fields: Record<string, unknown>) => {
  const project = fields.project as { id?: unknown } | null | undefined;
  return project?.id === undefined ? null : String(project.id);
};

/** Checks the ids of where an issue goes, which are numbers in Jira. */
function checkJiraDestination({ projectId, issueTypeId }: { projectId: string; issueTypeId?: string }) {
  if (!isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
  if (!issueTypeId || !isNumericId(issueTypeId)) {
    throw new TrackerError('invalid', 'Choose which type of issue to create in Jira.');
  }
}

/** The description of an issue created from a retrospective, in Jira Cloud's document format. */
const cloudDescription = ({ name, url }: { name: string; url: string }) => ({
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'From the retrospective ' },
        { type: 'text', text: name, marks: [{ type: 'link', attrs: { href: url } }] },
      ],
    },
  ],
});

/** Quotes and backslashes are escaped so the text cannot change the query. */
const jqlString = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`;

/** Search text that is an issue key, such as PAY-214. */
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/**
 * JQL someone typed, ready to be added to a query in brackets: without an
 * ORDER BY, which only the end of a query can have. A bracket or quote that is
 * not closed is refused, because it could reach outside the brackets and so
 * outside the project.
 */
export function narrowingJql(jql: string): string {
  let depth = 0;
  let quote: string | null = null;
  let end = jql.length;
  for (let at = 0; at < jql.length; at++) {
    const char = jql[at]!;
    if (quote) {
      if (char === '\\') at++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      if (--depth < 0) break;
    } else if (depth === 0 && /^order\s+by\b/i.test(jql.slice(at)) && (at === 0 || /[\s)]/.test(jql[at - 1]!))) {
      end = at;
      break;
    }
  }
  if (quote || depth !== 0) {
    throw new TrackerError('invalid', 'Jira could not run that JQL: a bracket or quote in it is not closed.');
  }
  return jql.slice(0, end).trim();
}

/**
 * The unfinished issues of a project, filtered, for both kinds of Jira.
 * `search` runs a query, refusing one Jira would not run with an `invalid`
 * error that says why. `projectKey` is only asked for when the search text is
 * a bare number, which is then looked for as that number in the project.
 */
async function listJiraIssues(
  projectId: string,
  { search: text, sprint, status, jql }: TrackerIssueFilter,
  api: { search: (jql: string) => Promise<TrackerIssue[]>; projectKey: () => Promise<string> },
): Promise<TrackerIssue[]> {
  if (!isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
  if (status && !isNumericId(status)) throw new TrackerError('invalid', 'Unknown Jira status.');
  if (sprint && sprint !== 'backlog' && !isNumericId(sprint)) throw new TrackerError('invalid', 'Unknown Jira sprint.');
  const narrowing = jql ? narrowingJql(jql) : '';
  const key = !text
    ? undefined
    : ISSUE_KEY.test(text)
      ? text.toUpperCase()
      : /^\d+$/.test(text)
        ? `${await api.projectKey()}-${Number(text)}`
        : undefined;
  const query = (withKey: boolean) =>
    [
      `project = ${projectId}`,
      'statusCategory != Done',
      status && `status = ${status}`,
      // The backlog is what is in no sprint that is running or still to come.
      sprint === 'backlog'
        ? '(sprint is EMPTY OR sprint not in (openSprints(), futureSprints()))'
        : sprint && `sprint = ${sprint}`,
      text &&
        (withKey && key ? `(summary ~ ${jqlString(text)} OR key = ${jqlString(key)})` : `summary ~ ${jqlString(text)}`),
      narrowing && `(${narrowing})`,
    ]
      .filter(Boolean)
      .join(' AND ') + ' ORDER BY updated DESC';
  try {
    return await api.search(query(true));
  } catch (error) {
    // Jira refuses a query for a key that does not exist, rather than finding
    // nothing, so then the title is searched alone.
    if (key && error instanceof TrackerError && error.kind === 'invalid') return api.search(query(false));
    throw error;
  }
}

/** The statuses of a project's issue types, each once, leaving out those Jira counts as done. */
const unfinishedStatuses = (
  types: { statuses?: { id?: string; name?: string; statusCategory?: { key?: string } }[] }[],
): TrackerStatus[] => {
  const found = new Map<string, TrackerStatus>();
  for (const status of types.flatMap((type) => type.statuses ?? [])) {
    if (status.id && status.name && status.statusCategory?.key !== 'done' && !found.has(status.id)) {
      found.set(status.id, { id: status.id, name: status.name });
    }
  }
  return [...found.values()];
};

/** Runs a search, turning a query Jira refuses into an `invalid` error with Jira's reasons. */
async function searchOrSayWhy<Result>(request: () => Promise<Result>) {
  try {
    return await request();
  } catch (error) {
    if (isApiError(error) && error.status === 400) {
      const said = jiraSaid(error);
      throw new TrackerError('invalid', said ? `Jira could not run that search: ${said}` : 'Jira could not run that search.');
    }
    throw error;
  }
}

/** What the sprint methods need from Jira, which Cloud and Data Center each supply their own way. */
type SprintApi = {
  boards(projectId: string): Promise<{ id: string; name: string; type: string }[]>;
  /** Every sprint of a board in the given states (comma separated), however many pages. */
  sprints(boardId: string, states: string): Promise<RawSprint[]>;
  /** Every field the site has, to find the story points one in. */
  fields(): Promise<Record<string, { name?: string; schema?: { type?: string } }>>;
  /** Every issue in a sprint, with these fields. */
  issues(sprintId: string, fields: string[]): Promise<{ id: string; key: string; fields: Record<string, unknown> }[]>;
  /** Web link to a Jira issue by key. */
  issueUrl(key: string): string;
  /** Puts issues (by id) in a sprint. */
  move(sprintId: string, issueIds: string[]): Promise<void>;
};

type RawSprint = {
  id: number;
  name: string;
  state: string;
  startDate?: Date | string;
  endDate?: Date | string;
  completeDate?: Date | string;
};

/** The most pages read of anything, so a huge board cannot keep the server busy. */
const MAX_PAGES = 20;

const KANBAN_MESSAGE =
  "This project's board is a kanban board, which has no sprints. Enter the dates of the sprint instead.";
const NO_BOARD_MESSAGE =
  'This project has no scrum board in Jira, so there are no sprints to choose from. Enter the dates of the sprint instead.';

const dayOf = (value: Date | string | undefined) => {
  const moment = value === undefined ? undefined : new Date(value);
  return moment && !Number.isNaN(moment.getTime()) ? isoDateOf(moment) : null;
};

/** What a story points field holds, which is a number or nothing. */
const pointsOf = (fields: Record<string, unknown>, pointFields: string[]) => {
  for (const id of pointFields) {
    const value = fields[id];
    if (typeof value === 'number') return value;
  }
  return null;
};

/**
 * Sprints, velocity and moving issues, written once for both kinds of Jira.
 * `withApi` runs a request with the way to talk to the one in use, turning its
 * errors into TrackerErrors.
 */
function jiraSprints(
  withApi: <Result>(use: (api: SprintApi) => Promise<Result>) => Promise<Result>,
): Pick<Tracker, 'listSprints' | 'listSprintIssues' | 'sprintPoints' | 'closedSprintVelocity' | 'addToSprint'> {
  /** The scrum board to use: the one asked for, or a project's only one. */
  async function findBoard(
    api: SprintApi,
    scope: SprintScope,
  ): Promise<
    { kind: 'board'; boardId: string } | { kind: 'boards'; boards: TrackerBoard[] } | { kind: 'none'; message: string }
  > {
    if (scope.boardId) {
      if (!isNumericId(scope.boardId)) throw new TrackerError('invalid', 'Unknown Jira board.');
      return { kind: 'board', boardId: scope.boardId };
    }
    if (!isNumericId(scope.projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
    const boards = await api.boards(scope.projectId);
    // Team-managed projects report their boards as "simple", which can have sprints too.
    const scrum = boards.filter((board) => board.type === 'scrum' || board.type === 'simple');
    if (scrum.length === 1) return { kind: 'board', boardId: scrum[0]!.id };
    if (scrum.length > 1) {
      return { kind: 'boards', boards: scrum.map(({ id, name }): TrackerBoard => ({ id, name })) };
    }
    return { kind: 'none', message: boards.length > 0 ? KANBAN_MESSAGE : NO_BOARD_MESSAGE };
  }

  /** The sprints of a board, or the plain message when it has none to give (a kanban board). */
  async function sprintsOf(api: SprintApi, boardId: string, states: string) {
    try {
      return await api.sprints(boardId, states);
    } catch (error) {
      // Jira says a board has no sprints with a 400.
      if (isApiError(error) && error.status === 400) return KANBAN_MESSAGE;
      throw error;
    }
  }

  const storyPointFields = async (api: SprintApi) => storyPointsFields(await api.fields());

  return {
    listSprints: (scope) =>
      withApi(async (api): Promise<SprintListing> => {
        const board = await findBoard(api, scope);
        if ('message' in board) return { kind: 'none', provider: 'jira', message: board.message };
        if ('boards' in board) return { kind: 'choose-board', provider: 'jira', boards: board.boards };
        const found = await sprintsOf(api, board.boardId, scope.includeClosed ? 'active,future,closed' : 'active,future');
        if (typeof found === 'string') return { kind: 'none', provider: 'jira', message: found };
        const toSprint = (sprint: RawSprint): TrackerSprint => ({
          id: String(sprint.id),
          name: sprint.name,
          state: sprint.state === 'active' ? 'active' : sprint.state === 'closed' ? 'closed' : 'future',
          startDate: dayOf(sprint.startDate),
          endDate: dayOf(sprint.endDate),
        });
        const finished = (sprint: RawSprint) =>
          new Date(sprint.completeDate ?? sprint.endDate ?? sprint.startDate ?? 0).getTime();
        const active = found.filter((sprint) => sprint.state === 'active').map(toSprint);
        const closed = scope.includeClosed
          ? found
              .filter((sprint) => sprint.state === 'closed')
              .sort((a, b) => finished(b) - finished(a))
              .slice(0, 10)
              .map(toSprint)
          : [];
        const future = found.filter((sprint) => sprint.state !== 'active' && sprint.state !== 'closed').map(toSprint);
        return { kind: 'sprints', provider: 'jira', boardId: board.boardId, sprints: [...active, ...closed, ...future] };
      }),

    listSprintIssues: async (sprintId) => {
      if (!isNumericId(sprintId)) throw new TrackerError('invalid', 'Unknown Jira sprint.');
      return withApi(async (api): Promise<SprintIssue[]> => {
        const issues = await api.issues(sprintId, ['summary', 'status']);
        return issues.map((issue) => {
          const status = issue.fields.status as Record<string, unknown> | null;
          return {
            id: issue.id,
            key: issue.key,
            title: String(issue.fields.summary ?? issue.key),
            url: api.issueUrl(issue.key),
            status: nameOf(status, 'name'),
            completed: nameOf(status?.statusCategory, 'key') === 'done',
          };
        });
      });
    },

    sprintPoints: async (sprintId) => {
      if (!isNumericId(sprintId)) throw new TrackerError('invalid', 'Unknown Jira sprint.');
      return withApi(async (api): Promise<SprintPoints> => {
        const pointFields = await storyPointFields(api);
        const issues = await api.issues(sprintId, pointFields);
        const estimates = issues.map((issue) => pointsOf(issue.fields, pointFields));
        return {
          points: estimates.reduce<number>((sum, estimate) => sum + (estimate ?? 0), 0),
          issues: issues.length,
          unestimated: estimates.filter((estimate) => estimate === null).length,
        };
      });
    },

    closedSprintVelocity: (scope, count) =>
      withApi(async (api): Promise<ClosedSprint[]> => {
        const board = await findBoard(api, scope);
        if ('message' in board) throw new TrackerError('invalid', board.message);
        if ('boards' in board) throw new TrackerError('invalid', 'Choose which Jira board to use.');
        const found = await sprintsOf(api, board.boardId, 'closed');
        if (typeof found === 'string') throw new TrackerError('invalid', found);
        // Jira lists the oldest first.
        const finished = (sprint: RawSprint) =>
          new Date(sprint.completeDate ?? sprint.endDate ?? sprint.startDate ?? 0).getTime();
        const latest = found.sort((a, b) => finished(b) - finished(a)).slice(0, count);
        const pointFields = latest.length > 0 ? await storyPointFields(api) : [];
        const closed: ClosedSprint[] = [];
        for (const sprint of latest) {
          const issues = await api.issues(String(sprint.id), ['status', ...pointFields]);
          closed.push({
            id: String(sprint.id),
            name: sprint.name,
            // What counts as completed is what Jira's own status category says is done.
            points: issues
              .filter((issue) => nameOf((issue.fields.status as Record<string, unknown> | null)?.statusCategory, 'key') === 'done')
              .reduce((sum, issue) => sum + (pointsOf(issue.fields, pointFields) ?? 0), 0),
          });
        }
        return closed;
      }),

    addToSprint: async (sprintId, issueIds) => {
      if (!isNumericId(sprintId)) throw new TrackerError('invalid', 'Unknown Jira sprint.');
      if (!issueIds.every(isNumericId)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      await withApi(async (api) => {
        // Jira takes up to 50 at a time. One already in the sprint is left where it is.
        for (let from = 0; from < issueIds.length; from += 50) {
          try {
            await api.move(sprintId, issueIds.slice(from, from + 50));
          } catch (error) {
            if (isForbiddenError(error)) {
              throw new TrackerError(
                'invalid',
                'Jira does not let this connection change sprints. Check that the connection has write access.',
              );
            }
            if (isNotFoundError(error) || (isApiError(error) && error.status === 400)) {
              throw new TrackerError(
                'invalid',
                'Jira would not put the issues in that sprint. It may have finished, or the issues may be gone.',
              );
            }
            throw error;
          }
        }
      });
    },
  };
}

/** Collects every page of a list, `MAX_PAGES` at most. A page can be shorter than asked for, as Jira sets its own limits. */
async function allPages<Item>(
  page: (startAt: number) => Promise<{ values?: Item[]; isLast?: boolean }>,
): Promise<Item[]> {
  const all: Item[] = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const { values = [], isLast } = await page(all.length);
    all.push(...values);
    if (isLast !== false || values.length === 0) break;
  }
  return all;
}

/** Certificate problems, as Node names them: the server is there but not trusted. */
const certificateErrors = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/**
 * How to reach Confluence Cloud on the site of a Jira Cloud connection: with
 * the OAuth access token through Atlassian's gateway, or with the email
 * address and API token on the site itself. `site` tells one site from
 * another: the cloud id, or the address for a token.
 */
export type ConfluenceAccess = { site: string; siteUrl: string } & (
  | { cloudId: string; accessToken: string }
  | { email: string; token: string }
);

const CONFLUENCE = Symbol('confluence');

/**
 * Confluence on the site of a connected tracker, or undefined if it has none:
 * only a Jira Cloud tracker does. Data Center's Confluence is a server of its
 * own, which the Jira connection says nothing about. It is kept on the tracker
 * under a symbol so that the tracker's token is used, renewed when it needed
 * to be, without any other part of the server reading the connection.
 */
export const confluenceAccess = (tracker: Tracker): ConfluenceAccess | undefined =>
  (tracker as Tracker & { [CONFLUENCE]?: ConfluenceAccess })[CONFLUENCE];

/**
 * Jira Cloud, through the jira.js client, using an account's email address
 * and API token, or an access token from connecting with OAuth. OAuth goes
 * through Atlassian's gateway, by the site's cloud id, so `siteUrl` is then
 * only for the links to issues.
 */
export function jiraTracker(
  credentials:
    | { siteUrl: string; email: string; token: string }
    | { siteUrl: string; cloudId: string; accessToken: string },
): Tracker {
  const { siteUrl } = credentials;
  const oauth = 'cloudId' in credentials;

  /** How to reach the site, for the platform client and the Jira Software (agile) one alike. */
  const clientConfig = () =>
    ({
      ...('cloudId' in credentials
        ? {
            auth: {
              type: 'oauth2',
              accessToken: credentials.accessToken,
              cloudId: credentials.cloudId,
            },
          }
        : {
            host: siteUrl,
            auth: { type: 'basic', email: credentials.email, apiToken: credentials.token },
          }),
      // Redirects are refused so the token is never forwarded to another host.
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    }) satisfies Parameters<typeof createCloudClient>[0];

  /** Runs a request, turning jira.js's errors into TrackerErrors. */
  const run = <Result>(
    request: (
      jira: ReturnType<typeof createCloudClient>,
      options: { signal: AbortSignal },
    ) => Promise<Result>,
  ) =>
    // Give up after 15 seconds.
    guarded(() => request(createCloudClient(clientConfig()), { signal: AbortSignal.timeout(15_000) }));

  /** Like `run`, with the client for boards and sprints, which Jira Software serves apart. */
  const runAgile = <Result>(
    request: (
      jira: ReturnType<typeof createAgileClient>,
      options: { signal: AbortSignal },
    ) => Promise<Result>,
  ) => guarded(() => request(createAgileClient(clientConfig()), { signal: AbortSignal.timeout(15_000) }));

  async function guarded<Result>(attempt: () => Promise<Result>) {
    try {
      return await attempt();
    } catch (error) {
      // jira.js also reports a token that Jira quietly ignored (answering as
      // an anonymous visitor instead of refusing) as an auth error.
      if (isAuthError(error) || isForbiddenError(error)) {
        throw new TrackerError(
          'rejected',
          oauth
            ? 'Jira did not accept the access token.'
            : 'Jira did not accept the email address and API token.',
        );
      }
      if (isNetworkError(error) || (error instanceof Error && error.name === 'TimeoutError')) {
        throw new TrackerError('unavailable', 'Could not reach Jira.');
      }
      // The client checks its settings before sending anything.
      if (isConfigError(error) || error instanceof ZodError) {
        throw new TrackerError('invalid', 'Jira cannot use that email address.');
      }
      // Atlassian answers 404 for an address that is not anyone's Jira site.
      if (isNotFoundError(error)) {
        throw new TrackerError('invalid', 'Jira has nothing at that address. Check the Jira address.');
      }
      if (isApiError(error)) {
        throw error.status === 400
          ? new TrackerError('invalid', 'Jira could not run that search.')
          : new TrackerError('unavailable', `Jira returned an error (${error.status}).`);
      }
      throw error;
    }
  }

  const search = (jql: string, fields: string[] = []) =>
    run(async (jira, options) => {
      const found = await searchOrSayWhy(() =>
        jira.issueSearch.searchIssues({ jql, fields: ['summary', ...fields], maxResults: 50 }, options),
      );
      return (found.issues ?? []).map((issue) => ({
        id: String(issue.id),
        key: String(issue.key),
        title: String(issue.fields?.summary ?? issue.key),
        url: `${siteUrl}/browse/${issue.key}`,
        fields: (issue.fields ?? {}) as Record<string, unknown>,
      }));
    });

  /** The issues in progress that match `assignee` (a JQL condition), in a project if one is given. */
  const inProgress = async (assignee: string, projectId: string | null) => {
    const where = projectId ? ` AND project = ${projectId}` : '';
    const issues = await search(`${assignee} AND statusCategory = "In Progress"${where} ORDER BY updated DESC`);
    return issues.map(({ fields: _, ...issue }) => issue);
  };

  const options = () => ({ signal: AbortSignal.timeout(15_000) });

  // Confluence lives on the same Atlassian site and is reached with the same
  // credentials (see confluenceAccess).
  const confluence: ConfluenceAccess =
    'cloudId' in credentials
      ? { site: credentials.cloudId, siteUrl, cloudId: credentials.cloudId, accessToken: credentials.accessToken }
      : { site: siteUrl, siteUrl, email: credentials.email, token: credentials.token };

  const tracker: Tracker = {
    ...jiraSprints((use) =>
      guarded(() => {
        const agile = createAgileClient(clientConfig());
        const platform = createCloudClient(clientConfig());
        return use({
          boards: async (projectId) =>
            ((await agile.board.getAllBoards({ projectKeyOrId: projectId, maxResults: 50 }, options())).values ?? []).map(
              (board) => ({ id: String(board.id), name: board.name ?? '', type: board.type ?? '' }),
            ),
          sprints: (boardId, states) =>
            allPages((startAt) =>
              agile.board.getAllSprints({ boardId: Number(boardId), state: states, startAt, maxResults: 50 }, options()),
            ).then((sprints) => sprints.map((sprint) => ({ ...sprint, id: sprint.id!, name: sprint.name ?? '', state: sprint.state ?? '' }))),
          fields: async () =>
            Object.fromEntries((await platform.issueFields.getFields(options())).map((field) => [field.id ?? '', field])),
          issues: async (sprintId, fields) => {
            const found: { id: string; key: string; fields: Record<string, unknown> }[] = [];
            let nextPageToken: string | undefined;
            for (let page = 0; page < MAX_PAGES; page++) {
              const result = await agile.sprint.getIssuesForSprint(
                { sprintId: Number(sprintId), fields, maxResults: 100, nextPageToken },
                options(),
              );
              found.push(
                ...result.issues.map((issue) => ({
                  id: String(issue.id),
                  key: issue.key,
                  fields: (issue.fields ?? {}) as Record<string, unknown>,
                })),
              );
              if (result.isLast || !result.nextPageToken) break;
              nextPageToken = result.nextPageToken;
            }
            return found;
          },
          issueUrl: (key) => `${siteUrl}/browse/${key}`,
          move: (sprintId, issueIds) =>
            agile.sprint.moveIssuesToSprintAndRank({ sprintId: Number(sprintId), issues: issueIds }, options()),
        });
      }),
    ),

    async verify() {
      // Reading who you are needs a scope the connection does not ask for, so
      // OAuth is checked by reading a project instead.
      await run(async (jira, options) => {
        if (oauth) await jira.projects.searchProjects({ maxResults: 1 }, options);
        else await jira.myself.getCurrentUser({}, options);
      });
      return new URL(siteUrl).hostname;
    },

    listProjects: () =>
      run(async (jira, options) => {
        const projects = await jira.projects.searchProjects(
          { maxResults: 100, orderBy: 'name' },
          options,
        );
        return (projects.values ?? []).map((project) => ({
          id: String(project.id),
          name: `${project.name} (${project.key})`,
        }));
      }),

    listIssues: (projectId, filter = {}) =>
      listJiraIssues(projectId, filter, {
        search: async (jql) => (await search(jql)).map(({ fields: _, ...issue }) => issue),
        projectKey: () =>
          run(async (jira, options) => String((await jira.projects.getProject({ projectIdOrKey: projectId }, options)).key)),
      }),

    async listStatuses(projectId) {
      if (!isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
      return run(async (jira, options) =>
        unfinishedStatuses(await jira.projects.getAllStatuses({ projectIdOrKey: projectId }, options)),
      );
    },

    async getIssues(ids) {
      if (!ids.every(isNumericId)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      const issues = await search(`id in (${ids.join(',')})`, [
        'description',
        'issuetype',
        'status',
        'labels',
        'assignee',
        'project',
        'updated',
      ]);
      return issues.map(({ fields, ...issue }) => ({
        ...issue,
        description: adfToMarkdown(fields.description, issue.url),
        issueType: nameOf(fields.issuetype),
        status: nameOf(fields.status),
        labels: Array.isArray(fields.labels) ? fields.labels.map(String) : [],
        assignee: nameOf(fields.assignee, 'displayName'),
        projectId: projectOf(fields),
        updatedAt: stampOf(fields.updated),
      }));
    },

    async listInProgressFor(email, projectId) {
      if (projectId && !isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
      const accountId = await run(async (jira, options) => {
        const people = await jira.userSearch.findUsers({ query: email, maxResults: 20 }, options);
        return people.find(
          (person) => person.active !== false && person.emailAddress?.toLowerCase() === email.toLowerCase(),
        )?.accountId;
      });
      if (!accountId) return [];
      return inProgress(`assignee = "${accountId.replace(/[\\"]/g, '\\$&')}"`, projectId);
    },

    async createIssue({ projectId, issueTypeId, title, retrospective, description, labels, assigneeEmail }) {
      checkJiraDestination({ projectId, issueTypeId });
      checkJiraLabels(labels);
      return run(async (jira, options) => {
        // Whoever has this email address in Jira. Not finding them (people can hide
        // their address, too), or not being able to look, leaves the issue unassigned.
        let accountId: string | undefined;
        if (assigneeEmail) {
          try {
            const people = await jira.userSearch.findUsers({ query: assigneeEmail, maxResults: 20 }, options);
            accountId = people.find(
              (person) => person.active !== false && person.emailAddress?.toLowerCase() === assigneeEmail.toLowerCase(),
            )?.accountId;
          } catch {
            accountId = undefined;
          }
        }
        try {
          const created = await jira.issues.createIssue(
            {
              fields: {
                project: { id: projectId },
                issuetype: { id: issueTypeId },
                summary: title,
                ...(retrospective
                  ? { description: cloudDescription(retrospective) }
                  : description && { description: markdownToAdf(description) }),
                ...(labels?.length && { labels }),
                ...(accountId && { assignee: { accountId } }),
              },
            },
            options,
          );
          return {
            id: String(created.id),
            key: String(created.key),
            title,
            url: `${siteUrl}/browse/${created.key}`,
          };
        } catch (error) {
          throw jiraProblems(error) ?? error;
        }
      });
    },

    async listIssueTypes(projectId) {
      if (!isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
      return run(async (jira, options) => {
        const found = await jira.issues.getCreateIssueMetaIssueTypes({ projectIdOrKey: projectId }, options);
        return (found.issueTypes ?? [])
          .filter((type) => !type.subtask)
          .map((type) => ({ id: String(type.id), name: String(type.name) }));
      });
    },

    setEstimate: (issue, estimate) =>
      run((jira, options) =>
        writeStoryPoints(issue, estimate, {
          editableFields: async () =>
            (await jira.issues.getEditIssueMeta({ issueIdOrKey: issue.id }, options)).fields,
          setField: (field, value) =>
            jira.issues.editIssue(
              { issueIdOrKey: issue.id, fields: { [field]: value }, returnIssue: false },
              options,
            ) as Promise<void>,
        }),
      ),

    async updateIssue(issue, changes) {
      if (!isNumericId(issue.id)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      checkJiraLabels(changes.labels?.add);
      await run(async (jira, options) => {
        try {
          const fields: Record<string, unknown> = {};
          if (changes.title !== undefined) fields.summary = changes.title;
          if (changes.description !== undefined) {
            // What is there now, so the parts nobody changed are sent back as they are.
            const current = await jira.issues.getIssue({ issueIdOrKey: issue.id, fields: ['description'] }, options);
            fields.description = changes.description
              ? adfDescription(changes.description, current.fields?.description, `${siteUrl}/browse/${current.key ?? issue.key}`)
              : null;
          }
          const update = labelUpdate(changes.labels);
          if (Object.keys(fields).length === 0 && !update) return;
          await jira.issues.editIssue(
            { issueIdOrKey: issue.id, fields, ...(update && { update }), returnIssue: false },
            options,
          );
        } catch (error) {
          throw jiraEditProblems(error, issue.key) ?? error;
        }
      });
    },

    async upsertComment(issue, commentId, markdown) {
      if (!isNumericId(issue.id)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      return run(async (jira, options) => {
        const body = markdownToAdf(markdown);
        try {
          if (commentId) {
            try {
              const updated = await jira.issueComments.updateComment(
                { issueIdOrKey: issue.id, id: commentId, body: { body } },
                options,
              );
              return String(updated.id ?? commentId);
            } catch (error) {
              // Deleted in Jira since, so a new one is added.
              if (!isNotFoundError(error)) throw error;
            }
          }
          const added = await jira.issueComments.addComment({ issueIdOrKey: issue.id, body }, options);
          return String(added.id);
        } catch (error) {
          throw jiraEditProblems(error, issue.key) ?? error;
        }
      });
    },

    // Jira's labels belong to the whole site, so every project has the same.
    listLabels: () =>
      run(async (jira, options) => ({
        labels: ((await jira.labels.getAllLabels({ maxResults: 1000 }, options)).values ?? []).map(String),
        freeText: true,
      })),
  };
  return Object.assign(tracker, { [CONFLUENCE]: confluence });
}

/**
 * Jira Data Center (and Server), through jira.js's server client, which speaks
 * REST API v2. Signs in with a personal access token, sent as a Bearer token.
 * A server whose certificate comes from a private certificate authority is
 * trusted by setting NODE_EXTRA_CA_CERTS; TLS checks are never switched off.
 */
export function jiraDataCenterTracker(credentials: { siteUrl: string; token: string }): Tracker {
  const { siteUrl, token } = credentials;

  /** Runs a request, turning jira.js's errors into TrackerErrors. */
  async function run<Result>(
    request: (
      jira: ReturnType<typeof createServerClient>,
      options: { signal: AbortSignal },
    ) => Promise<Result>,
  ) {
    try {
      const jira = createServerClient({
        host: siteUrl,
        auth: { type: 'bearer', token },
        // Redirects are refused so the token is never forwarded to another host.
        fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
      });
      // Give up after 15 seconds.
      return await request(jira, { signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      if (isAuthError(error) || isForbiddenError(error)) {
        throw new TrackerError('rejected', 'Jira did not accept the personal access token.');
      }
      if (isNetworkError(error)) {
        const code = error.code ?? (error.cause as { code?: string } | undefined)?.code ?? '';
        if (certificateErrors.has(code)) {
          throw new TrackerError(
            'unavailable',
            `Could not trust the certificate of the Jira server (${code}). If it comes from a private certificate authority, the person who runs OpenSCRUM needs to add that authority with NODE_EXTRA_CA_CERTS.`,
          );
        }
        if (code === 'ENOTFOUND') {
          throw new TrackerError('unavailable', 'Could not find a server at that Jira address.');
        }
        throw new TrackerError('unavailable', 'Could not reach Jira.');
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new TrackerError('unavailable', 'Could not reach Jira.');
      }
      if (isConfigError(error) || error instanceof ZodError) {
        throw new TrackerError('invalid', 'Jira cannot use those details.');
      }
      if (isNotFoundError(error)) {
        throw new TrackerError(
          'invalid',
          'Jira has nothing at that address. Check the Jira address, including any path such as /jira.',
        );
      }
      if (isApiError(error)) {
        throw error.status === 400
          ? new TrackerError('invalid', 'Jira could not run that search.')
          : new TrackerError('unavailable', `Jira returned an error (${error.status}).`);
      }
      throw error;
    }
  }

  const search = (jql: string, fields: string[] = []) =>
    run(async (jira, options) => {
      const found = await searchOrSayWhy(() =>
        jira.issueSearch.search({ jql, fields: ['summary', ...fields], maxResults: 50 }, options),
      );
      return (found.issues ?? []).map((issue) => ({
        id: String(issue.id),
        key: String(issue.key),
        title: String(issue.fields?.summary ?? issue.key),
        url: `${siteUrl}/browse/${issue.key}`,
        fields: (issue.fields ?? {}) as Record<string, unknown>,
      }));
    });

  /** The issues in progress that match `assignee` (a JQL condition), in a project if one is given. */
  const inProgress = async (assignee: string, projectId: string | null) => {
    const where = projectId ? ` AND project = ${projectId}` : '';
    const issues = await search(`${assignee} AND statusCategory = "In Progress"${where} ORDER BY updated DESC`);
    return issues.map(({ fields: _, ...issue }) => issue);
  };

  return {
    ...jiraSprints((use) =>
      run((jira, options) =>
        use({
          boards: async (projectId) =>
            ((await jira.board.getAllBoards({ projectKeyOrId: projectId, maxResults: 50 }, options)).values ?? []).map(
              (board) => ({ id: String(board.id), name: board.name ?? '', type: board.type ?? '' }),
            ),
          sprints: (boardId, states) =>
            allPages((startAt) =>
              jira.board.getAllSprints({ boardId: Number(boardId), state: states, startAt, maxResults: 50 }, options),
            ).then((sprints) => sprints.map((sprint) => ({ ...sprint, id: sprint.id!, name: sprint.name ?? '', state: sprint.state ?? '' }))),
          fields: async () =>
            Object.fromEntries((await jira.issueFields.getFields(options)).map((field) => [field.id ?? '', field])),
          issues: async (sprintId, fields) => {
            const found: { id: string; key: string; fields: Record<string, unknown> }[] = [];
            for (let page = 0; page < MAX_PAGES; page++) {
              const result = await jira.sprint.getIssuesForSprint(
                { sprintId: Number(sprintId), fields, startAt: found.length, maxResults: 100 },
                options,
              );
              const issues = result.issues ?? [];
              found.push(
                ...issues.map((issue) => ({
                  id: String(issue.id),
                  key: issue.key ?? '',
                  fields: (issue.fields ?? {}) as Record<string, unknown>,
                })),
              );
              if (issues.length === 0 || (result.total !== undefined && found.length >= result.total)) break;
            }
            return found;
          },
          issueUrl: (key) => `${siteUrl}/browse/${key}`,
          move: (sprintId, issueIds) =>
            jira.sprint.moveIssuesToSprint({ sprintId: Number(sprintId), issues: issueIds }, options),
        }),
      ),
    ),

    async verify() {
      await run((jira, options) => jira.myself.getCurrentUser(options));
      const { host, pathname } = new URL(siteUrl);
      return `${host}${pathname === '/' ? '' : pathname}`;
    },

    listProjects: () =>
      run(async (jira, options) => {
        const projects = await jira.projects.getAllProjects({}, options);
        return projects
          .map((project) => ({ id: String(project.id), name: `${project.name} (${project.key})` }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }),

    listIssues: (projectId, filter = {}) =>
      listJiraIssues(projectId, filter, {
        search: async (jql) => (await search(jql)).map(({ fields: _, ...issue }) => issue),
        projectKey: () =>
          run(async (jira, options) => String((await jira.projects.getProject({ projectIdOrKey: projectId }, options)).key)),
      }),

    async listStatuses(projectId) {
      if (!isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
      return run(async (jira, options) =>
        unfinishedStatuses(await jira.projects.getAllStatuses({ projectIdOrKey: projectId }, options)),
      );
    },

    async getIssues(ids) {
      if (!ids.every(isNumericId)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      const issues = await search(`id in (${ids.join(',')})`, [
        'description',
        'issuetype',
        'status',
        'labels',
        'assignee',
        'project',
        'updated',
      ]);
      return issues.map(({ fields, ...issue }) => ({
        ...issue,
        // Data Center descriptions are wiki markup or plain text, not ADF.
        description: wikiToMarkdown(fields.description),
        issueType: nameOf(fields.issuetype),
        status: nameOf(fields.status),
        labels: Array.isArray(fields.labels) ? fields.labels.map(String) : [],
        assignee: nameOf(fields.assignee, 'displayName'),
        projectId: projectOf(fields),
        updatedAt: stampOf(fields.updated),
      }));
    },

    async listInProgressFor(email, projectId) {
      if (projectId && !isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
      const username = await run(async (jira, options) => {
        const people = await jira.users.findUsers({ username: email, maxResults: 20 }, options);
        return people.find(
          (person) => person.active !== false && person.emailAddress?.toLowerCase() === email.toLowerCase(),
        )?.name;
      });
      if (!username) return [];
      return inProgress(`assignee = "${username.replace(/[\\"]/g, '\\$&')}"`, projectId);
    },

    async createIssue({ projectId, issueTypeId, title, retrospective, description, labels, assigneeEmail }) {
      checkJiraDestination({ projectId, issueTypeId });
      checkJiraLabels(labels);
      return run(async (jira, options) => {
        // Whoever has this email address in Jira; otherwise the issue is left unassigned.
        let username: string | undefined;
        if (assigneeEmail) {
          try {
            const people = await jira.users.findUsers({ username: assigneeEmail, maxResults: 20 }, options);
            username = people.find(
              (person) => person.active !== false && person.emailAddress?.toLowerCase() === assigneeEmail.toLowerCase(),
            )?.name;
          } catch {
            username = undefined;
          }
        }
        // Data Center descriptions are wiki markup, where [ ] and | have a meaning.
        const name = retrospective?.name.replace(/[[\]|]/g, '');
        try {
          const created = await jira.issues.createIssue(
            {
              fields: {
                project: { id: projectId },
                issuetype: { id: issueTypeId },
                summary: title,
                ...(retrospective
                  ? { description: `From the retrospective [${name}|${retrospective.url}]` }
                  : description && { description: adfToWiki(markdownToAdf(description).content) }),
                ...(labels?.length && { labels }),
                ...(username && { assignee: { name: username } }),
              },
            },
            options,
          );
          return {
            id: String(created.id),
            key: String(created.key),
            title,
            url: `${siteUrl}/browse/${created.key}`,
          };
        } catch (error) {
          throw jiraProblems(error) ?? error;
        }
      });
    },

    async listIssueTypes(projectId) {
      if (!isNumericId(projectId)) throw new TrackerError('invalid', 'Unknown Jira project.');
      return run(async (jira, options) => {
        const found = await jira.issues.getCreateIssueMetaProjectIssueTypes({ projectIdOrKey: projectId }, options);
        return (found.values ?? [])
          .filter((type) => !type.subtask)
          .map((type) => ({ id: String(type.id), name: String(type.name) }));
      });
    },

    setEstimate: (issue, estimate) =>
      run((jira, options) =>
        writeStoryPoints(issue, estimate, {
          editableFields: async () =>
            (await jira.issues.getEditIssueMeta({ issueIdOrKey: issue.id }, options)).fields,
          setField: (field, value) =>
            jira.issues.editIssue({ issueIdOrKey: issue.id, fields: { [field]: value } }, options),
        }),
      ),

    async updateIssue(issue, changes) {
      if (!isNumericId(issue.id)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      checkJiraLabels(changes.labels?.add);
      await run(async (jira, options) => {
        try {
          const fields: Record<string, unknown> = {};
          if (changes.title !== undefined) fields.summary = changes.title;
          const labels = labelUpdate(changes.labels)?.labels;
          if (changes.description !== undefined || labels) {
            // What is there now: the parts of the description nobody changed
            // are sent back as they are, and the labels are changed from these.
            const current = await jira.issues.getIssue(
              { issueIdOrKey: issue.id, fields: ['description', 'labels'] },
              options,
            );
            if (changes.description !== undefined) {
              fields.description = changes.description
                ? wikiDescription(changes.description, current.fields?.description)
                : null;
            }
            if (labels) {
              const { add, remove } = changes.labels!;
              const had = Array.isArray(current.fields?.labels) ? current.fields.labels.map(String) : [];
              fields.labels = [...had.filter((label) => !remove.includes(label)), ...add.filter((label) => !had.includes(label))];
            }
          }
          if (Object.keys(fields).length === 0) return;
          await jira.issues.editIssue({ issueIdOrKey: issue.id, fields }, options);
        } catch (error) {
          throw jiraEditProblems(error, issue.key) ?? error;
        }
      });
    },

    async upsertComment(issue, commentId, markdown) {
      if (!isNumericId(issue.id)) throw new TrackerError('invalid', 'Unknown Jira issue.');
      return run(async (jira, options) => {
        const body = adfToWiki(markdownToAdf(markdown).content);
        try {
          if (commentId) {
            try {
              const updated = await jira.issues.updateComment(
                { issueIdOrKey: issue.id, id: commentId, body: { body } },
                options,
              );
              return String(updated.id ?? commentId);
            } catch (error) {
              // Deleted in Jira since, so a new one is added.
              if (!isNotFoundError(error)) throw error;
            }
          }
          const added = await jira.issues.addComment({ issueIdOrKey: issue.id, body }, options);
          return String(added.id);
        } catch (error) {
          throw jiraEditProblems(error, issue.key) ?? error;
        }
      });
    },

    // Data Center has no list of labels to offer, and any label can be typed in.
    listLabels: async () => ({ labels: [], freeText: true }),
  };
}
