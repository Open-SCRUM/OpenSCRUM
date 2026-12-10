import {
  cardNumber,
  type GitHubEstimateField,
  type SprintIssue,
  type SprintListing,
  type TrackerIssue,
} from '@openscrum/shared';
import { Octokit } from 'octokit';
import { TrackerError, type TrackedIssue, type Tracker } from './tracker.ts';

/**
 * Octokit, the official GitHub SDK, as OpenSCRUM uses it: every request gives
 * up after 15 seconds and never follows a redirect, so a token is never
 * forwarded to another host. It does not retry or wait out rate limits
 * either: the person sees what GitHub said, as with the other trackers.
 */
export const GitHubOctokit = Octokit.defaults({
  request: {
    fetch: (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(15_000), redirect: 'error' }),
  },
  retry: { enabled: false },
  throttle: { enabled: false },
});
type GitHubClient = InstanceType<typeof GitHubOctokit>;

/** The most pages of a milestone's issues read for its points: 500 issues. */
const MAX_MILESTONE_PAGES = 5;

/** The most pages of repositories or labels read for one question, so a huge account cannot keep the server busy. */
const MAX_PAGES = 10;

/** The most accounts asked about at once, for the projects and the stand-up issues of all of them. */
const MAX_OWNERS = 10;

/** The most pages of a repository's issues read to find 50 that are not pull requests. */
const MAX_ISSUE_PAGES = 5;

/** An agreed estimate as a label, which is how it is sent without a project. */
const estimateLabel = (card: string) => `estimate: ${card}`;
const isEstimateLabel = (name: string) => /^estimate:\s*/i.test(name);

/** owner/name, as GitHub writes a repository: the id of a "project" here. */
function repositoryOf(projectId: string) {
  const parts = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(projectId);
  if (!parts) throw new TrackerError('invalid', 'Unknown GitHub repository.');
  return { owner: parts[1]!, repo: parts[2]! };
}

/** A GraphQL node id, which is how issues are known here (I_kwDO…). */
const isNodeId = (value: string) => /^[A-Za-z0-9_=+/-]{4,100}$/.test(value);

const keyOf = (repository: string, number: number) => `${repository}#${number}`;

/** A failure Octokit reports for an HTTP status (its RequestError). */
type HttpFailure = Error & {
  status: number;
  response?: { headers: Record<string, string | number | undefined>; data?: unknown };
};
const isHttpFailure = (error: unknown): error is HttpFailure =>
  error instanceof Error && error.name === 'HttpError' && typeof (error as HttpFailure).status === 'number';

/** A GraphQL answer with errors in it (Octokit's GraphqlResponseError). `data` has what did work. */
type GraphqlFailure = Error & {
  errors: { type?: string; message: string; path?: (string | number)[] }[];
  data?: unknown;
};
const isGraphqlFailure = (error: unknown): error is GraphqlFailure =>
  error instanceof Error && error.name === 'GraphqlResponseError' && Array.isArray((error as GraphqlFailure).errors);

/** What GitHub said, without the link to its documentation Octokit adds. */
const saidBy = (error: HttpFailure) => {
  const message = (error.response?.data as { message?: unknown } | undefined)?.message;
  return typeof message === 'string' && message ? message : error.message;
};

/** Whether GitHub refused because too many requests were made, not because of the request. */
const rateLimited = (error: HttpFailure) =>
  error.status === 429 ||
  (error.status === 403 &&
    (String(error.response?.headers['x-ratelimit-remaining']) === '0' || /rate limit/i.test(saidBy(error))));

/** The same, for anything Octokit threw. */
export const isRateLimited = (error: unknown) => isHttpFailure(error) && rateLimited(error);

/** How to describe a failure that depends on what was being done. */
type Wording = {
  /** For a 404, or a GraphQL NOT_FOUND. */
  notFound?: string;
  /** For a 403, or a GraphQL FORBIDDEN. */
  forbidden?: string;
  /** The start of what is said for a request GitHub would not take as it was, such as "GitHub would not create the issue". */
  refused?: string;
};

/** Turns what Octokit threw into a TrackerError that says what happened, in words the person can act on. */
function trackerErrorOf(error: unknown, credential: string, wording: Wording = {}): unknown {
  if (error instanceof TrackerError) return error;
  const refused = wording.refused ?? 'GitHub would not do that';
  if (isHttpFailure(error)) {
    // No answer at all: the network, or the 15 seconds ran out.
    if (!error.response) return new TrackerError('unavailable', 'Could not reach GitHub.');
    if (error.status === 401) return new TrackerError('rejected', `GitHub did not accept the ${credential}.`);
    if (rateLimited(error)) {
      return new TrackerError('unavailable', 'GitHub is limiting how often OpenSCRUM can ask it. Try again in a few minutes.');
    }
    if (error.status === 403) {
      return new TrackerError('invalid', wording.forbidden ?? `GitHub does not let this connection do that: ${saidBy(error)}`);
    }
    if (error.status === 404 || error.status === 410) {
      return new TrackerError('invalid', wording.notFound ?? 'GitHub could not find that, or this connection cannot see it.');
    }
    if (error.status === 422) return new TrackerError('invalid', `${refused}: ${saidBy(error)}`);
    return new TrackerError('unavailable', `GitHub returned an error (${error.status}).`);
  }
  if (isGraphqlFailure(error)) {
    const types = error.errors.map((each) => each.type);
    if (types.includes('RATE_LIMITED')) {
      return new TrackerError('unavailable', 'GitHub is limiting how often OpenSCRUM can ask it. Try again in a few minutes.');
    }
    if (types.includes('NOT_FOUND')) {
      return new TrackerError('invalid', wording.notFound ?? 'GitHub could not find that, or this connection cannot see it.');
    }
    if (types.includes('FORBIDDEN') || types.includes('INSUFFICIENT_SCOPES')) {
      return new TrackerError(
        'invalid',
        wording.forbidden ?? `GitHub does not let this connection do that: ${error.errors[0]!.message}`,
      );
    }
    return new TrackerError('invalid', `${refused}: ${error.errors[0]?.message ?? 'it gave no reason'}`);
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return new TrackerError('unavailable', 'Could not reach GitHub.');
  }
  return error;
}

/** Whether a GraphQL failure is only that some of what was asked for is not there, as `nodes(ids:)` says of a missing id. */
const onlyMissing = (error: unknown): error is GraphqlFailure =>
  isGraphqlFailure(error) && error.data !== undefined && error.errors.every((each) => each.type === 'NOT_FOUND');

/** The status name a project's board shows as being worked on, however a team spells it. */
const isInProgress = (status: string) => status.toLowerCase().replace(/[\s_-]+/g, ' ').trim() === 'in progress';

type RestIssue = { node_id: string; number: number; title: string; html_url: string; pull_request?: unknown };
type RestRepository = { full_name: string; archived?: boolean; has_issues?: boolean; owner: { login: string } };

type IssueNode = {
  id?: string;
  number: number;
  title: string;
  url: string;
  body: string | null;
  state: 'OPEN' | 'CLOSED';
  updatedAt: string;
  repository: { name: string; nameWithOwner: string };
  labels: { nodes: { name: string }[] } | null;
  assignees: { nodes: { login: string; name: string | null }[] } | null;
};

const issuesQuery = `
  query issueDetails($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Issue {
        id
        number
        title
        url
        body
        state
        updatedAt
        repository { name nameWithOwner }
        labels(first: 50) { nodes { name } }
        assignees(first: 1) { nodes { login name } }
      }
    }
  }
`;

const locateQuery = `
  query locateIssue($id: ID!) {
    node(id: $id) {
      ... on Issue {
        number
        repository { name owner { login } }
        labels(first: 100) { nodes { name } }
      }
    }
  }
`;

const updateIssueMutation = `
  mutation updateIssue($input: UpdateIssueInput!) {
    updateIssue(input: $input) { issue { id } }
  }
`;

const updateCommentMutation = `
  mutation updateComment($id: ID!, $body: String!) {
    updateIssueComment(input: { id: $id, body: $body }) { issueComment { id } }
  }
`;

const addCommentMutation = `
  mutation addComment($subject: ID!, $body: String!) {
    addComment(input: { subjectId: $subject, body: $body }) { commentEdge { node { id } } }
  }
`;

const addToProjectMutation = `
  mutation addToProject($project: ID!, $issue: ID!) {
    addProjectV2ItemById(input: { projectId: $project, contentId: $issue }) { item { id } }
  }
`;

const setNumberMutation = `
  mutation setEstimate($project: ID!, $item: ID!, $field: ID!, $value: Float!) {
    updateProjectV2ItemFieldValue(
      input: { projectId: $project, itemId: $item, fieldId: $field, value: { number: $value } }
    ) { projectV2Item { id } }
  }
`;

const inProgressQuery = `
  query inProgress($search: String!) {
    search(type: ISSUE, query: $search, first: 50) {
      nodes {
        ... on Issue {
          id
          number
          title
          url
          updatedAt
          repository { name }
          projectItems(first: 10) {
            nodes {
              status: fieldValueByName(name: "Status") {
                ... on ProjectV2ItemFieldSingleSelectValue { name }
              }
            }
          }
        }
      }
    }
  }
`;

const milestonesQuery = `
  query milestones($owner: String!, $name: String!, $states: [MilestoneState!], $first: Int!, $direction: OrderDirection!) {
    repository(owner: $owner, name: $name) {
      milestones(states: $states, first: $first, orderBy: { field: DUE_DATE, direction: $direction }) {
        nodes { id title dueOn }
      }
    }
  }
`;

/**
 * A milestone's issues, with what their points are read from: their labels,
 * and (when estimates go to a project's number field) their project items.
 */
const milestoneIssuesQuery = (withProjects: boolean) => `
  query milestoneIssues($id: ID!, $after: String) {
    node(id: $id) {
      ... on Milestone {
        id
        repository { name nameWithOwner }
        issues(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            number
            title
            url
            state
            stateReason
            labels(first: 50) { nodes { name } }
            ${
              withProjects
                ? `projectItems(first: 20) {
              nodes {
                project { id }
                fieldValues(first: 50) {
                  nodes { ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2Field { id } } } }
                }
              }
            }`
                : ''
            }
          }
        }
      }
    }
  }
`;

const setMilestoneMutation = `
  mutation setMilestone($issue: ID!, $milestone: ID!) {
    updateIssue(input: { id: $issue, milestoneId: $milestone }) { issue { id } }
  }
`;

const projectFieldsQuery = `
  query projectFields($login: String!) {
    repositoryOwner(login: $login) {
      ... on ProjectV2Owner {
        projectsV2(first: 50) {
          nodes {
            id
            title
            closed
            fields(first: 50) {
              nodes { ... on ProjectV2Field { id name dataType } }
            }
          }
        }
      }
    }
  }
`;

/**
 * A GitHub connection has what only GitHub has: milestones to import from, and
 * the number fields of the open projects of the accounts that own its
 * repositories, which estimates can go to.
 */
export type GitHubTracker = Tracker & Required<Pick<Tracker, 'listMilestones' | 'listEstimateFields'>>;

/**
 * GitHub Issues, through Octokit, the official SDK. `token` is a personal
 * access token, or (with `installation`) a GitHub App installation's access
 * token. A "project" here is a repository, as owner/name; an issue is known by
 * its GraphQL node id. Estimates go to `estimateField` when one was chosen,
 * otherwise to an `estimate: N` label.
 */
export function githubTracker({
  token,
  installation = false,
  estimateField = null,
}: {
  token: string;
  installation?: boolean;
  estimateField?: GitHubEstimateField | null;
}): GitHubTracker {
  const octokit: GitHubClient = new GitHubOctokit({ auth: token });
  const credential = installation ? "GitHub App's access" : 'token';
  /** Who to give more access to, when GitHub will not let the connection do something. */
  const grantee = installation ? 'the GitHub App' : 'the token';

  /** Runs requests to GitHub, turning what goes wrong into TrackerErrors. */
  async function run<Result>(request: () => Promise<Result>, wording?: Wording): Promise<Result> {
    try {
      return await request();
    } catch (error) {
      throw trackerErrorOf(error, credential, wording);
    }
  }

  const editWording = (key: string, doing = 'change issues'): Wording => ({
    notFound: `${key} no longer exists in GitHub, or this connection cannot see it.`,
    forbidden: `GitHub does not let this connection ${doing}. Give ${grantee} read and write access to issues.`,
    refused: `GitHub would not save the changes to ${key}`,
  });

  /** The repositories the connection can see that have issues, by name, up to a thousand. */
  async function repositories(): Promise<RestRepository[]> {
    let pages = 0;
    const found: RestRepository[] = installation
      ? await octokit.paginate(octokit.rest.apps.listReposAccessibleToInstallation, { per_page: 100 }, (response, done) => {
          if (++pages >= MAX_PAGES) done();
          return response.data as RestRepository[];
        })
      : await octokit.paginate(octokit.rest.repos.listForAuthenticatedUser, { per_page: 100, sort: 'full_name' }, (response, done) => {
          if (++pages >= MAX_PAGES) done();
          return response.data;
        });
    return found
      .filter((repository) => !repository.archived && repository.has_issues !== false)
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }

  /**
   * The accounts that own the repositories the connection can see: an
   * organisation, or a person. Asked once for this connection, as a
   * stand-up asks about each person in turn.
   */
  let ownersFound: Promise<string[]> | undefined;
  const owners = () => {
    ownersFound ??= repositories().then((found) =>
      [...new Set(found.map((repository) => repository.owner.login))].slice(0, MAX_OWNERS),
    );
    // A failure is not kept, so the next question asks again.
    ownersFound.catch(() => (ownersFound = undefined));
    return ownersFound;
  };

  /** A repository's labels, as GitHub spells them, up to a thousand. */
  async function repositoryLabels(owner: string, repo: string) {
    let pages = 0;
    const labels = await octokit.paginate(octokit.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 }, (response, done) => {
      if (++pages >= MAX_PAGES) done();
      return response.data.map((label) => label.name);
    });
    return labels;
  }

  /**
   * The repository's own spelling of each of these labels. GitHub labels
   * belong to the repository and none are made here, so an unknown one is
   * refused, as Linear's are.
   */
  async function knownLabels(owner: string, repo: string, names: string[]) {
    if (names.length === 0) return [];
    const available = await repositoryLabels(owner, repo);
    return names.map((name) => {
      const label =
        available.find((candidate) => candidate === name) ??
        available.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
      if (!label) {
        throw new TrackerError('invalid', `${owner}/${repo} has no label "${name}". Only the repository's existing labels can be added.`);
      }
      return label;
    });
  }

  /** Where an issue is, and its labels, which REST requests need. Null if it is gone. */
  async function locate(id: string) {
    const { node } = await octokit.graphql<{
      node: {
        number?: number;
        repository?: { name: string; owner: { login: string } };
        labels?: { nodes: { name: string }[] };
      } | null;
    }>(locateQuery, { id });
    if (!node?.repository || node.number === undefined) return null;
    return {
      owner: node.repository.owner.login,
      repo: node.repository.name,
      number: node.number,
      labels: (node.labels?.nodes ?? []).map((label) => label.name),
    };
  }

  /**
   * The GitHub login of whoever has this email address, or of the GitHub
   * account their OpenSCRUM account is linked to. GitHub only finds an
   * address its owner has made public on their profile. Null if nobody.
   */
  async function loginFor(email: string, githubUserId?: string | null) {
    if (githubUserId && /^\d+$/.test(githubUserId)) {
      try {
        const { data } = await octokit.request('GET /user/{account_id}', { account_id: Number(githubUserId) });
        return data.login;
      } catch (error) {
        // An account that has since been deleted: try the address instead.
        if (!isHttpFailure(error) || error.status !== 404) throw error;
      }
    }
    const { data } = await octokit.rest.search.users({ q: `${email.replace(/["\s]/g, '')} in:email`, per_page: 2 });
    return data.items.length === 1 ? data.items[0]!.login : null;
  }

  const asIssue = (repository: string, issue: RestIssue): TrackerIssue => ({
    id: issue.node_id,
    key: keyOf(repository, issue.number),
    title: issue.title,
    url: issue.html_url,
  });

  const quoted = (text: string) => `"${text.replace(/"/g, '')}"`;

  /** A repository's milestones, open or closed, by due date (soonest first, or with `latest` the latest first). */
  async function milestones(projectId: string, state: 'OPEN' | 'CLOSED', first: number, latest = false) {
    const { owner, repo } = repositoryOf(projectId);
    const { repository } = await octokit.graphql<{
      repository: { milestones: { nodes: ({ id: string; title: string; dueOn: string | null } | null)[] } } | null;
    }>(milestonesQuery, { owner, name: repo, states: [state], first, direction: latest ? 'DESC' : 'ASC' });
    if (!repository) throw new TrackerError('invalid', `GitHub could not find ${projectId}, or this connection cannot see it.`);
    return repository.milestones.nodes.filter((node): node is NonNullable<typeof node> => Boolean(node?.id));
  }

  /** An issue of a milestone, as `milestoneIssuesQuery` reads it. */
  type MilestoneIssue = {
    id: string;
    number?: number;
    title?: string;
    url?: string;
    state: 'OPEN' | 'CLOSED';
    stateReason: string | null;
    labels: { nodes: { name: string }[] } | null;
    projectItems?: {
      nodes: ({ project: { id: string } | null; fieldValues: { nodes: ({ number?: number; field?: { id?: string } } | null)[] } } | null)[];
    } | null;
  };

  /**
   * The points of an issue: its project item's number field, when estimates
   * go to one, otherwise its `estimate: N` label. Null if it has none, or
   * one that is not a number (a T-shirt size).
   */
  const pointsOf = (issue: MilestoneIssue): number | null => {
    if (estimateField) {
      for (const item of issue.projectItems?.nodes ?? []) {
        if (item?.project?.id !== estimateField.projectId) continue;
        const value = item.fieldValues.nodes.find((each) => each?.field?.id === estimateField.fieldId)?.number;
        if (typeof value === 'number') return value;
      }
      return null;
    }
    const label = (issue.labels?.nodes ?? []).find((each) => isEstimateLabel(each.name));
    return label ? cardNumber(label.name.replace(/^estimate:\s*/i, '')) : null;
  };

  /** A milestone's issues, up to 500, with their points, and the repository it is in. */
  async function milestoneIssues(id: string) {
    if (!isNodeId(id)) throw new TrackerError('invalid', 'Unknown GitHub milestone.');
    const issues: {
      id: string;
      key: string;
      title: string;
      url: string;
      status: string;
      closed: boolean;
      points: number | null;
    }[] = [];
    let repository = '';
    let after: string | null = null;
    for (let page = 0; page < MAX_MILESTONE_PAGES; page++) {
      const { node }: {
        node: {
          id?: string;
          repository?: { name?: string; nameWithOwner: string };
          issues?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (MilestoneIssue | null)[] };
        } | null;
      } = await octokit.graphql(milestoneIssuesQuery(Boolean(estimateField)), { id, after });
      if (!node?.id || !node.issues || !node.repository) {
        throw new TrackerError('invalid', 'That milestone no longer exists in GitHub, or this connection cannot see it.');
      }
      repository = node.repository.nameWithOwner;
      const repoName = node.repository.name ?? repository.split('/')[1] ?? repository;
      for (const issue of node.issues.nodes) {
        if (!issue?.id) continue;
        // Closed as not planned or as a duplicate is not work done.
        const done = issue.state === 'CLOSED' && (issue.stateReason === null || issue.stateReason === 'COMPLETED');
        issues.push({
          id: issue.id,
          key: issue.number !== undefined ? keyOf(repoName, issue.number) : issue.id,
          title: issue.title ?? '',
          url: issue.url ?? '',
          status: issue.state === 'CLOSED' ? 'Closed' : 'Open',
          closed: done,
          points: pointsOf(issue),
        });
      }
      if (!node.issues.pageInfo.hasNextPage) break;
      after = node.issues.pageInfo.endCursor;
    }
    return { repository, issues };
  }

  const milestoneWording: Wording = {
    notFound: 'That milestone no longer exists in GitHub, or this connection cannot see it.',
    forbidden: `GitHub does not let this connection read the project estimates go to. Give ${grantee} read access to projects.`,
  };

  return {
    verify: () =>
      run(async () => {
        if (!installation) return (await octokit.rest.users.getAuthenticated()).data.login;
        // An installation is not a person, so it is checked by what it can see.
        const { data } = await octokit.rest.apps.listReposAccessibleToInstallation({ per_page: 1 });
        return data.repositories[0]?.owner.login ?? 'GitHub';
      }),

    listProjects: () =>
      run(async () =>
        (await repositories()).map((repository) => ({ id: repository.full_name, name: repository.full_name })),
      ),

    async listIssues(projectId, { search: text, sprint, status, label, state = 'open' } = {}) {
      const { owner, repo } = repositoryOf(projectId);
      // Milestones are the nearest GitHub has to sprints, by number.
      if (sprint && sprint !== 'backlog' && !/^\d+$/.test(sprint)) throw new TrackerError('invalid', 'Unknown GitHub milestone.');
      // GitHub issues are open or closed, with no statuses of their own.
      if (status) throw new TrackerError('invalid', 'GitHub issues have no statuses to filter by.');
      if (state !== 'open' && state !== 'closed') throw new TrackerError('invalid', 'GitHub issues are open or closed.');
      const notFound = { notFound: `GitHub could not find ${projectId}, or this connection cannot see it.` };
      return run(async () => {
        if (!text) {
          // Pull requests are issues too, as GitHub's issues list sees them,
          // so a page can be mostly those: read on until there are 50 issues.
          const found: TrackerIssue[] = [];
          for (let page = 1; page <= MAX_ISSUE_PAGES && found.length < 50; page++) {
            const { data } = await octokit.rest.issues.listForRepo({
              owner,
              repo,
              state,
              sort: 'updated',
              direction: 'desc',
              per_page: 100,
              page,
              ...(sprint && { milestone: sprint === 'backlog' ? 'none' : sprint }),
              ...(label && { labels: label }),
            });
            found.push(...data.filter((issue) => !issue.pull_request).map((issue) => asIssue(repo, issue)));
            if (data.length < 100) break;
          }
          return found.slice(0, 50);
        }

        // Text is looked for in titles with GitHub's search; a number (#214) is also the issue itself.
        const qualifiers = [`repo:${owner}/${repo}`, 'is:issue', `is:${state}`, `in:title ${quoted(text)}`];
        if (sprint === 'backlog') qualifiers.push('no:milestone');
        else if (sprint) {
          const { data: milestone } = await octokit.rest.issues.getMilestone({ owner, repo, milestone_number: Number(sprint) });
          qualifiers.push(`milestone:${quoted(milestone.title)}`);
        }
        if (label) qualifiers.push(`label:${quoted(label)}`);
        const { data } = await octokit.rest.search.issuesAndPullRequests({
          q: qualifiers.join(' '),
          sort: 'updated',
          order: 'desc',
          per_page: 50,
        });
        const found = data.items.map((issue) => asIssue(repo, issue));
        const number = /^#?(\d+)$/.exec(text.trim())?.[1];
        if (number) {
          try {
            const { data: issue } = await octokit.rest.issues.get({ owner, repo, issue_number: Number(number) });
            const labelled = issue.labels.some((each) => (typeof each === 'string' ? each : each.name) === label);
            const matches = !issue.pull_request && issue.state === state && (!label || labelled);
            if (matches && !found.some((each) => each.id === issue.node_id)) found.unshift(asIssue(repo, issue));
          } catch (error) {
            if (!isHttpFailure(error) || (error.status !== 404 && error.status !== 410)) throw error;
          }
        }
        return found.slice(0, 50);
      }, notFound);
    },

    listStatuses: async () => [],

    async listMilestones(projectId) {
      const { owner, repo } = repositoryOf(projectId);
      return run(async () => {
        const { data } = await octokit.rest.issues.listMilestones({
          owner,
          repo,
          state: 'open',
          sort: 'due_on',
          direction: 'asc',
          per_page: 100,
        });
        return data.map((milestone) => ({ id: String(milestone.number), name: milestone.title }));
      });
    },

    async getIssues(ids) {
      if (!ids.every(isNodeId)) throw new TrackerError('invalid', 'Unknown GitHub issue.');
      if (ids.length === 0) return [];
      const nodes = await run(async () => {
        try {
          return (await octokit.graphql<{ nodes: (IssueNode | null)[] }>(issuesQuery, { ids })).nodes;
        } catch (error) {
          // Ids that are not there are left out, as for the other trackers.
          if (onlyMissing(error)) return (error.data as { nodes?: (IssueNode | null)[] }).nodes ?? [];
          throw error;
        }
      });
      return nodes
        .filter((node): node is IssueNode & { id: string } => Boolean(node?.id))
        .map(
          (issue): TrackedIssue => ({
            id: issue.id,
            key: keyOf(issue.repository.name, issue.number),
            title: issue.title,
            url: issue.url,
            description: issue.body?.trim() || null,
            issueType: null,
            status: issue.state === 'CLOSED' ? 'Closed' : 'Open',
            // The estimate label is the estimate's, not one of the story's labels.
            labels: (issue.labels?.nodes ?? []).map((each) => each.name).filter((name) => !isEstimateLabel(name)),
            assignee: issue.assignees?.nodes[0] ? (issue.assignees.nodes[0].name ?? issue.assignees.nodes[0].login) : null,
            projectId: issue.repository.nameWithOwner,
            updatedAt: issue.updatedAt,
          }),
        );
    },

    async updateIssue(issue, changes) {
      if (!isNodeId(issue.id)) throw new TrackerError('invalid', 'Unknown GitHub issue.');
      await run(async () => {
        const input: { id: string; title?: string; body?: string } = { id: issue.id };
        if (changes.title !== undefined) input.title = changes.title;
        // Markdown, as GitHub keeps it. An empty one clears it.
        if (changes.description !== undefined) input.body = changes.description ?? '';
        if (Object.keys(input).length > 1) await octokit.graphql(updateIssueMutation, { input });

        const { add = [], remove = [] } = changes.labels ?? {};
        if (add.length + remove.length === 0) return;
        const found = await locate(issue.id);
        if (!found) throw new TrackerError('invalid', `${issue.key} no longer exists in GitHub, or this connection cannot see it.`);
        const { owner, repo, number } = found;
        const added = await knownLabels(owner, repo, add);
        if (added.length > 0) await octokit.rest.issues.addLabels({ owner, repo, issue_number: number, labels: added });
        // One the issue no longer has is already gone.
        for (const name of found.labels.filter((each) => remove.includes(each))) {
          await octokit.rest.issues.removeLabel({ owner, repo, issue_number: number, name });
        }
      }, editWording(issue.key));
    },

    async upsertComment(issue, commentId, markdown) {
      if (!isNodeId(issue.id)) throw new TrackerError('invalid', 'Unknown GitHub issue.');
      return run(async () => {
        if (commentId) {
          try {
            const updated = await octokit.graphql<{ updateIssueComment: { issueComment: { id: string } } }>(
              updateCommentMutation,
              { id: commentId, body: markdown },
            );
            return updated.updateIssueComment.issueComment.id;
          } catch (error) {
            // Deleted in GitHub since, so a new one is added.
            if (!isGraphqlFailure(error) || !error.errors.some((each) => each.type === 'NOT_FOUND')) throw error;
          }
        }
        const created = await octokit.graphql<{ addComment: { commentEdge: { node: { id: string } } } }>(
          addCommentMutation,
          { subject: issue.id, body: markdown },
        );
        return created.addComment.commentEdge.node.id;
      }, editWording(issue.key, 'comment on issues'));
    },

    async listLabels(projectId) {
      const { owner, repo } = repositoryOf(projectId);
      const labels = await run(() => repositoryLabels(owner, repo));
      return {
        labels: labels.filter((name) => !isEstimateLabel(name)).sort((a, b) => a.localeCompare(b)),
        freeText: false,
      };
    },

    async setEstimate(issue, estimate) {
      if (!isNodeId(issue.id)) throw new TrackerError('invalid', 'Unknown GitHub issue.');
      const wording = editWording(issue.key);
      if (estimateField) {
        const value = cardNumber(estimate);
        if (value === null) {
          throw new TrackerError(
            'invalid',
            `${estimateField.fieldName} in ${estimateField.projectTitle} is a number, so ${estimate} cannot be stored on ${issue.key}.`,
          );
        }
        await run(async () => {
          // Adding an issue the project already has gives its item back, so this is safe to repeat.
          const added = await octokit.graphql<{ addProjectV2ItemById: { item: { id: string } } }>(addToProjectMutation, {
            project: estimateField.projectId,
            issue: issue.id,
          });
          await octokit.graphql(setNumberMutation, {
            project: estimateField.projectId,
            item: added.addProjectV2ItemById.item.id,
            field: estimateField.fieldId,
            value,
          });
        }, {
          ...wording,
          notFound: `${issue.key}, or the project ${estimateField.projectTitle} chosen for estimates, no longer exists in GitHub or cannot be seen by this connection.`,
          forbidden: `GitHub does not let this connection change the project ${estimateField.projectTitle}. Give ${grantee} read and write access to projects.`,
        });
        return;
      }

      // Without a project, the estimate is a label, which replaces any earlier
      // one. A label takes any card, a T-shirt size as well as a number.
      const name = estimateLabel(estimate);
      if (name.length > 50) throw new TrackerError('invalid', `${estimate} is too long for a GitHub label.`);
      await run(async () => {
        const found = await locate(issue.id);
        if (!found) throw new TrackerError('invalid', wording.notFound!);
        const { owner, repo, number } = found;
        try {
          await octokit.rest.issues.getLabel({ owner, repo, name });
        } catch (error) {
          if (!isHttpFailure(error) || error.status !== 404) throw error;
          try {
            await octokit.rest.issues.createLabel({ owner, repo, name, color: 'ededed', description: 'Agreed in OpenSCRUM' });
          } catch (creating) {
            // Made by another send meanwhile.
            if (!isHttpFailure(creating) || creating.status !== 422) throw creating;
          }
        }
        for (const earlier of found.labels.filter((each) => isEstimateLabel(each) && each !== name)) {
          await octokit.rest.issues.removeLabel({ owner, repo, issue_number: number, name: earlier });
        }
        if (!found.labels.includes(name)) {
          await octokit.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [name] });
        }
      }, wording);
    },

    async createIssue({ projectId, title, retrospective, description, labels = [], assigneeEmail }) {
      const { owner, repo } = repositoryOf(projectId);
      return run(async () => {
        const chosen = await knownLabels(owner, repo, labels);
        // Whoever has this address in GitHub, if they can be given issues in
        // the repository. Not finding them, or not being able to look, only
        // means the issue is created without an assignee.
        let assignee: string | null = null;
        if (assigneeEmail) {
          try {
            assignee = await loginFor(assigneeEmail);
            if (assignee) await octokit.rest.issues.checkUserCanBeAssigned({ owner, repo, assignee });
          } catch {
            assignee = null;
          }
        }
        const label = retrospective?.name.replace(/[[\]]/g, '');
        const body = retrospective ? `From the retrospective [${label}](${retrospective.url}).` : (description ?? undefined);
        const { data } = await octokit.rest.issues.create({
          owner,
          repo,
          title,
          ...(body && { body }),
          ...(chosen.length > 0 && { labels: chosen }),
          ...(assignee && { assignees: [assignee] }),
        });
        return asIssue(repo, data);
      }, {
        notFound: `GitHub could not find ${projectId}, or this connection cannot see it.`,
        forbidden: `GitHub does not let this connection create issues in ${projectId}. Give ${grantee} read and write access to issues.`,
        refused: 'GitHub would not create the issue',
      });
    },

    // GitHub's issue types belong to an organisation, and issues need none.
    listIssueTypes: async () => [],

    async listInProgressFor(email, scope, githubUserId) {
      if (scope) repositoryOf(scope);
      return run(async () => {
        const login = await loginFor(email, githubUserId);
        if (!login) return [];
        // Only what the connection is connected to, not everything public the
        // person works on. One search for each account that owns repositories
        // here, as GitHub's search may take several owners to mean all of them.
        const where = scope ? [`repo:${scope}`] : (await owners()).map((owner) => `user:${owner}`);
        type Found = {
          id?: string;
          number: number;
          title: string;
          url: string;
          updatedAt: string;
          repository: { name: string };
          projectItems: { nodes: ({ status: { name?: string } | null } | null)[] } | null;
        };
        const search = async (qualifier: string) => {
          const query = ['is:issue', 'is:open', 'archived:false', `assignee:${login}`, qualifier, 'sort:updated-desc'].join(' ');
          try {
            return (await octokit.graphql<{ search: { nodes: (Found | null)[] } }>(inProgressQuery, { search: query })).search.nodes;
          } catch (error) {
            // Without access to projects, the statuses cannot be read: then open and assigned is in progress.
            const projectsOnly =
              isGraphqlFailure(error) &&
              error.data !== undefined &&
              error.errors.every((each) => each.path?.includes('projectItems'));
            if (!projectsOnly) throw error;
            return (error.data as { search?: { nodes: (Found | null)[] } }).search?.nodes ?? [];
          }
        };
        const nodes: (Found | null)[] = [];
        for (const qualifier of where) nodes.push(...(await search(qualifier)));
        return nodes
          .filter((node): node is Found & { id: string } => Boolean(node?.id))
          .filter((issue) => {
            // On a project board, only what is in its In Progress column; otherwise open and assigned is enough.
            const statuses = (issue.projectItems?.nodes ?? []).flatMap((item) => (item?.status?.name ? [item.status.name] : []));
            return statuses.length === 0 || statuses.some(isInProgress);
          })
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 50)
          .map((issue) => ({ id: issue.id, key: keyOf(issue.repository.name, issue.number), title: issue.title, url: issue.url }));
      });
    },

    // A repository's milestones are its sprints: the open one due soonest is
    // the current one. A milestone has a due date but no start, and a plan
    // needs both, so its dates are typed in, as for a Jira sprint not yet
    // scheduled.
    listSprints: ({ projectId, includeClosed }): Promise<SprintListing> =>
      run(async () => {
        const open = await milestones(projectId, 'OPEN', 20);
        // Those with no due date come last.
        const last = '9999-12-31';
        open.sort((a, b) => (a.dueOn ?? last).localeCompare(b.dueOn ?? last));
        const closed = includeClosed ? await milestones(projectId, 'CLOSED', 10, true) : [];
        const openSprints = open.map((milestone, index) => ({
          id: milestone.id,
          name: milestone.title,
          state: (index === 0 ? 'active' : 'future') as 'active' | 'future',
          startDate: null,
          endDate: null,
        }));
        const closedSprints = closed.map((milestone) => ({
          id: milestone.id,
          name: milestone.title,
          state: 'closed' as const,
          startDate: null,
          endDate: null,
        }));
        const active = openSprints.filter((s) => s.state === 'active');
        const future = openSprints.filter((s) => s.state === 'future');
        return {
          kind: 'sprints',
          provider: 'github',
          boardId: null,
          sprints: [...active, ...closedSprints, ...future],
        };
      }),

    listSprintIssues: (sprintId): Promise<SprintIssue[]> =>
      run(async () => {
        const { issues } = await milestoneIssues(sprintId);
        return issues.map((issue) => ({
          id: issue.id,
          key: issue.key,
          title: issue.title,
          url: issue.url,
          status: issue.status,
          completed: issue.closed,
        }));
      }, milestoneWording),

    sprintPoints: (sprintId) =>
      run(async () => {
        const { issues } = await milestoneIssues(sprintId);
        return {
          points: issues.reduce((sum, issue) => sum + (issue.points ?? 0), 0),
          issues: issues.length,
          unestimated: issues.filter((issue) => issue.points === null).length,
        };
      }, milestoneWording),

    // The points of the issues closed as done in the latest closed milestones.
    closedSprintVelocity: ({ projectId }, count) =>
      run(async () => {
        const closed = await milestones(projectId, 'CLOSED', count, true);
        const velocity = [];
        for (const milestone of closed) {
          const { issues } = await milestoneIssues(milestone.id);
          velocity.push({
            id: milestone.id,
            name: milestone.title,
            points: issues.filter((issue) => issue.closed).reduce((sum, issue) => sum + (issue.points ?? 0), 0),
          });
        }
        return velocity;
      }, milestoneWording),

    async addToSprint(sprintId, issueIds) {
      if (!issueIds.every(isNodeId)) throw new TrackerError('invalid', 'Unknown GitHub issue.');
      await run(async () => {
        const { repository, issues } = await milestoneIssues(sprintId);
        for (const id of issueIds.filter((each) => !issues.some((issue) => issue.id === each))) {
          const found = await locate(id);
          if (!found) throw new TrackerError('invalid', 'An issue no longer exists in GitHub, or this connection cannot see it.');
          // A milestone is one repository's.
          if (`${found.owner}/${found.repo}`.toLowerCase() !== repository.toLowerCase()) {
            throw new TrackerError('invalid', `${found.repo}#${found.number} is not in ${repository}, so it cannot go in its milestone.`);
          }
          await octokit.graphql(setMilestoneMutation, { issue: id, milestone: sprintId });
        }
      }, {
        forbidden: `GitHub does not let this connection change issues. Give ${grantee} read and write access to issues.`,
        refused: 'GitHub would not put the issues in the milestone',
      });
    },

    listEstimateFields: () =>
      run(async () => {
        type Owner = {
          repositoryOwner: {
            projectsV2?: {
              nodes: ({
                id: string;
                title: string;
                closed: boolean;
                fields: { nodes: ({ id?: string; name?: string; dataType?: string } | null)[] };
              } | null)[];
            };
          } | null;
        };
        const fields: GitHubEstimateField[] = [];
        const accounts = await owners();
        let refused: unknown;
        for (const login of accounts) {
          let repositoryOwner: Owner['repositoryOwner'];
          try {
            ({ repositoryOwner } = await octokit.graphql<Owner>(projectFieldsQuery, { login }));
          } catch (error) {
            // GitHub does not let an app or a fine-grained token reach a
            // personal account's projects; the others can still be listed.
            if (!isGraphqlFailure(error) || !error.errors.some((each) => each.type === 'FORBIDDEN')) throw error;
            refused = error;
            continue;
          }
          for (const project of repositoryOwner?.projectsV2?.nodes ?? []) {
            if (!project || project.closed) continue;
            for (const field of project.fields.nodes) {
              if (field?.id && field.name && field.dataType === 'NUMBER') {
                fields.push({ projectId: project.id, projectTitle: project.title, fieldId: field.id, fieldName: field.name });
              }
            }
          }
        }
        // Not one account's projects could be read: that is worth saying.
        if (refused && fields.length === 0) throw refused;
        return fields.sort((a, b) => a.projectTitle.localeCompare(b.projectTitle) || a.fieldName.localeCompare(b.fieldName));
      }, {
        forbidden: `GitHub does not let this connection read projects. Give ${grantee} read and write access to projects.`,
      }),
  };
}
