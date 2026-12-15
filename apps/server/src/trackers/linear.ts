import {
  LinearClient,
  LinearError,
  LinearErrorType,
  PaginationOrderBy,
  type LinearDocument,
} from '@linear/sdk';
import { z } from 'zod';
import {
  cardNumber,
  isoDateOf,
  type ClosedSprint,
  type SprintIssue,
  type SprintListing,
  type SprintPoints,
  type TrackerStatus,
} from '@openscrum/shared';
import { TrackerError, type Tracker } from './tracker.ts';

const isUuid = (value: string) => z.uuid().safeParse(value).success;

type LinearIssueDetails = {
  id: string;
  identifier: string;
  title: string;
  url: string;
  description: string | null;
  state: { name: string } | null;
  labels: { nodes: { name: string }[] };
  assignee: { name: string } | null;
  updatedAt?: string | null;
  team?: { id: string } | null;
};

const issueDetailsQuery = `
  query issueDetails($filter: IssueFilter) {
    issues(filter: $filter, first: 50) {
      nodes {
        id
        identifier
        title
        url
        description
        state { name }
        labels(first: 20) { nodes { name } }
        assignee { name }
        updatedAt
        team { id }
      }
    }
  }
`;

const issueLabelsQuery = `
  query issueLabelChoices($id: String!) {
    issue(id: $id) {
      id
      team { id name }
      labels(first: 100) { nodes { id name } }
    }
  }
`;

const teamLabelsQuery = `
  query teamLabels($filter: IssueLabelFilter) {
    issueLabels(filter: $filter, first: 250) {
      nodes { id name }
    }
  }
`;

const estimateScaleQuery = `
  query issueEstimateScale($id: String!) {
    issue(id: $id) {
      id
      team {
        name
        issueEstimationType
        issueEstimationAllowZero
        issueEstimationExtended
      }
    }
  }
`;

const createdIssueQuery = `
  query createdIssue($id: String!) {
    issue(id: $id) {
      id
      identifier
      title
      url
    }
  }
`;

const cyclesQuery = `
  query sprintCycles($filter: CycleFilter) {
    cycles(filter: $filter, first: 50) {
      nodes { id number name startsAt endsAt }
    }
  }
`;

const completedCyclesQuery = `
  query closedCycles($filter: CycleFilter) {
    cycles(filter: $filter, first: 10) {
      nodes { id number name endsAt }
    }
  }
`;

const cycleIssuesQuery = `
  query cycleIssues($filter: IssueFilter, $after: String) {
    issues(filter: $filter, first: 100, after: $after) {
      nodes { id estimate cycle { id } }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const cycleIssuesDetailQuery = `
  query cycleIssuesDetail($filter: IssueFilter, $after: String) {
    issues(filter: $filter, first: 100, after: $after) {
      nodes { id identifier title url state { name type } }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const teamStatesQuery = `
  query teamStates($filter: WorkflowStateFilter) {
    workflowStates(filter: $filter, first: 100) {
      nodes { id name position }
    }
  }
`;

/** The kinds of workflow state an issue is finished in, whatever the team calls them. */
const FINISHED_STATES = ['completed', 'canceled', 'duplicate'];

/** The most pages of issues read for one question, so a huge cycle cannot keep the server busy. */
const MAX_ISSUE_PAGES = 10;

type CycleNode = { id: string; number: number; name: string | null; startsAt: string; endsAt: string };

const cycleName = (cycle: Pick<CycleNode, 'name' | 'number'>) => cycle.name?.trim() || `Cycle ${cycle.number}`;

/**
 * The last day of a cycle. A cycle ends at the moment the next one starts, so
 * its last day is the one before that moment, not the day it ends on.
 */
const lastDayOf = (endsAt: string) => isoDateOf(new Date(Date.parse(endsAt) - 1000));

/** Whether the SDK's error says that what was asked for is not there. */
const notFound = (error: unknown) => error instanceof LinearError && /not found/i.test(error.message);

/** Turns what Linear said when it would not change an issue into an error that says why. */
function linearEditProblems(error: unknown, key: string): TrackerError | undefined {
  if (!(error instanceof LinearError)) return undefined;
  if (error.type === LinearErrorType.Forbidden) {
    return new TrackerError(
      'invalid',
      'Linear does not let this connection change issues. Connect Linear again with write access.',
    );
  }
  if (notFound(error)) return new TrackerError('invalid', `${key} no longer exists in Linear, or this connection cannot see it.`);
  if (error.type === LinearErrorType.InvalidInput) {
    return new TrackerError('invalid', `Linear would not save the changes to ${key}: ${error.message}`);
  }
  return undefined;
}

/** How a Linear team estimates, as its settings say. */
export type LinearEstimateScale = {
  teamName: string;
  type: string;
  allowZero: boolean;
  extended: boolean;
};

/** T-shirt sizes are stored as the numbers that stand for them, in Linear's own scale. */
const T_SHIRT_SIZES: [string, number][] = [
  ['XS', 1],
  ['S', 2],
  ['M', 3],
  ['L', 5],
  ['XL', 8],
  ['XXL', 13],
  ['XXXL', 21],
];

/** The numbers a team's scale allows, by the way it estimates. Extended scales go further. */
const NUMBER_SCALES: Record<string, { base: number[]; extra: number[] }> = {
  exponential: { base: [1, 2, 4, 8, 16], extra: [32, 64] },
  fibonacci: { base: [1, 2, 3, 5, 8], extra: [13, 21] },
  linear: { base: [1, 2, 3, 4, 5], extra: [6, 7, 8] },
};

/**
 * The number to store for a card on a team's estimate scale, or what is wrong
 * with it. Linear only accepts values on the scale, so this is checked before
 * anything is sent.
 */
export function linearEstimate(
  card: string,
  scale: LinearEstimateScale,
): { value: number } | { problem: string } {
  const team = `the Linear team ${scale.teamName}`;
  if (scale.type === 'tShirt') {
    const sizes = T_SHIRT_SIZES.slice(0, scale.extended ? 7 : 5);
    const size = sizes.find(([name]) => name === card.toUpperCase());
    if (size) return { value: size[1] };
    return {
      problem: `${team} estimates in T-shirt sizes (${sizes.map(([name]) => name).join(', ')}), so ${card} cannot be stored.`,
    };
  }
  const numbers = NUMBER_SCALES[scale.type];
  if (!numbers) {
    return { problem: `Estimates are turned off for ${team}. Turn them on in the team's settings in Linear.` };
  }
  const allowed = [
    ...(scale.allowZero ? [0] : []),
    ...numbers.base,
    ...(scale.extended ? numbers.extra : []),
  ];
  const value = cardNumber(card);
  if (value === null) {
    return { problem: `${team} estimates with numbers (${allowed.join(', ')}), so ${card} cannot be stored.` };
  }
  if (!allowed.includes(value)) {
    return {
      problem: `${team} accepts ${allowed.join(', ')} as an estimate, so ${card} cannot be stored.`,
    };
  }
  return { value };
}

/**
 * How to reach Linear Documents on the organisation's Linear connection: with
 * the personal API key or the OAuth access token (renewed automatically via
 * `connectedTracker`). Kept under a symbol so no other part of the server
 * reads tracker credentials directly.
 */
export type LinearAccess = { token: string; oauth: boolean };

const LINEAR_ACCESS = Symbol('linear-access');

/** Linear API credentials attached to a connected Linear tracker, or undefined for other trackers. */
export const linearAccess = (tracker: Tracker): LinearAccess | undefined =>
  (tracker as Tracker & { [LINEAR_ACCESS]?: LinearAccess })[LINEAR_ACCESS];

/**
 * Linear, through its official SDK, using a personal API key, or an access
 * token from connecting with OAuth.
 */
export function linearTracker({ token, oauth = false }: { token: string; oauth?: boolean }): Tracker {
  /** Runs a request with a fresh client, turning the SDK's errors into TrackerErrors. */
  async function run<Result>(request: (linear: LinearClient) => Promise<Result>) {
    const linear = new LinearClient({
      ...(oauth ? { accessToken: token } : { apiKey: token }),
      // Give up after 15 seconds, and refuse redirects so the key is never
      // forwarded to another host.
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    try {
      return await request(linear);
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new TrackerError('unavailable', 'Could not reach Linear.');
      }
      if (!(error instanceof LinearError)) throw error;
      switch (error.type) {
        case LinearErrorType.AuthenticationError:
        case LinearErrorType.Forbidden:
          throw new TrackerError('rejected', `Linear did not accept the ${oauth ? 'access token' : 'API key'}.`);
        case LinearErrorType.NetworkError:
          throw new TrackerError('unavailable', 'Could not reach Linear.');
        default:
          throw new TrackerError(
            'unavailable',
            `Linear returned an error${error.status ? ` (${error.status})` : ''}.`,
          );
      }
    }
  }

  const issues = (filter: LinearDocument.IssueFilter) =>
    run(async (linear) => {
      const found = await linear.issues({
        filter,
        first: 50,
        orderBy: PaginationOrderBy.UpdatedAt,
      });
      return found.nodes.map((issue) => ({
        id: issue.id,
        key: issue.identifier,
        title: issue.title,
        url: issue.url,
      }));
    });

  /** Every issue that matches, with its estimate and the cycle it is in, up to a few hundred. */
  const cycleIssues = (filter: LinearDocument.IssueFilter) =>
    run(async (linear) => {
      const found: { id: string; estimate: number | null; cycle: { id: string } | null }[] = [];
      let after: string | undefined;
      for (let page = 0; page < MAX_ISSUE_PAGES; page++) {
        const { data } = await linear.client.rawRequest<
          {
            issues: {
              nodes: typeof found;
              pageInfo: { hasNextPage: boolean; endCursor: string | null };
            };
          },
          { filter: LinearDocument.IssueFilter; after?: string }
        >(cycleIssuesQuery, { filter, after });
        if (!data) break;
        found.push(...data.issues.nodes);
        if (!data.issues.pageInfo.hasNextPage || !data.issues.pageInfo.endCursor) break;
        after = data.issues.pageInfo.endCursor;
      }
      return found;
    });

  /** The labels a team's issues can have: its own and the workspace's. Groups only hold labels. */
  const teamLabels = (linear: LinearClient, teamId: string) =>
    linear.client
      .rawRequest<{ issueLabels: { nodes: { id: string; name: string }[] } }, { filter: LinearDocument.IssueLabelFilter }>(
        teamLabelsQuery,
        {
          filter: {
            or: [{ team: { id: { eq: teamId } } }, { team: { null: true } }],
            isGroup: { eq: false },
          },
        },
      )
      .then(({ data }) => data?.issueLabels.nodes ?? []);

  /**
   * The ids of labels by name, from those a team can use. Linear labels belong
   * to the team, and new ones are never made here, so an unknown one is refused.
   */
  const labelIds = (available: { id: string; name: string }[], names: string[], team: string) =>
    names.map((name) => {
      const label =
        available.find((candidate) => candidate.name === name) ??
        available.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
      if (!label) {
        throw new TrackerError(
          'invalid',
          `${team} has no label "${name}". Only the team's existing labels can be added.`,
        );
      }
      return label.id;
    });

  const tracker: Tracker = {
    verify: () => run(async (linear) => (await linear.organization).name),

    listProjects: () =>
      run(async (linear) => {
        const teams = await linear.teams({ first: 100 });
        return teams.nodes.map((team) => ({ id: team.id, name: `${team.name} (${team.key})` }));
      }),

    async listIssues(teamId, { search: text, sprint, status } = {}) {
      if (!isUuid(teamId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      if (status && !isUuid(status)) throw new TrackerError('invalid', 'Unknown Linear status.');
      if (sprint && sprint !== 'backlog' && !isUuid(sprint)) throw new TrackerError('invalid', 'Unknown Linear cycle.');
      // An identifier (ENG-214) is its team's key and its number; a bare number is one in this team.
      let matching: LinearDocument.IssueFilter = {};
      if (text) {
        const title = { title: { containsIgnoreCase: text } };
        const identifier = /^(?:([A-Za-z][A-Za-z0-9]*)-)?(\d+)$/.exec(text);
        matching = identifier
          ? {
              or: [
                title,
                {
                  number: { eq: Number(identifier[2]) },
                  ...(identifier[1] && { team: { key: { eqIgnoreCase: identifier[1] } } }),
                },
              ],
            }
          : title;
      }
      return issues({
        team: { id: { eq: teamId } },
        state: { type: { nin: FINISHED_STATES }, ...(status && { id: { eq: status } }) },
        ...(sprint && { cycle: sprint === 'backlog' ? { null: true } : { id: { eq: sprint } } }),
        ...matching,
      });
    },

    async listStatuses(teamId): Promise<TrackerStatus[]> {
      if (!isUuid(teamId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      const states = await run(async (linear) => {
        const { data } = await linear.client.rawRequest<
          { workflowStates: { nodes: { id: string; name: string; position: number }[] } },
          { filter: LinearDocument.WorkflowStateFilter }
        >(teamStatesQuery, { filter: { team: { id: { eq: teamId } }, type: { nin: FINISHED_STATES } } });
        return data?.workflowStates.nodes ?? [];
      });
      // In the order the team's workflow has them.
      return states.sort((a, b) => a.position - b.position).map(({ id, name }) => ({ id, name }));
    },

    async getIssues(ids) {
      if (!ids.every(isUuid)) throw new TrackerError('invalid', 'Unknown Linear issue.');
      // One query for everything, through the SDK's own client. The SDK's
      // issue objects fetch each issue's state, labels and assignee with a
      // request apiece, which for 50 issues would be 150 more requests.
      return run(async (linear) => {
        const { data } = await linear.client.rawRequest<
          { issues: { nodes: LinearIssueDetails[] } },
          { filter: LinearDocument.IssueFilter }
        >(issueDetailsQuery, { filter: { id: { in: ids } } });
        return (data?.issues.nodes ?? []).map((issue) => ({
          id: issue.id,
          key: issue.identifier,
          title: issue.title,
          url: issue.url,
          description: issue.description?.trim() || null,
          issueType: null,
          status: issue.state?.name ?? null,
          labels: issue.labels.nodes.map((label) => label.name),
          assignee: issue.assignee?.name ?? null,
          projectId: issue.team?.id ?? null,
          updatedAt: issue.updatedAt ?? null,
        }));
      });
    },

    async createIssue({ projectId, title, retrospective, description, labels = [], assigneeEmail }) {
      if (!isUuid(projectId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      return run(async (linear) => {
        const labelChoices = labels.length > 0 ? labelIds(await teamLabels(linear, projectId), labels, 'The chosen Linear team') : [];
        // Whoever has this email address in Linear. Not finding them, or not being
        // able to look, only means the issue is created without an assignee.
        let assigneeId: string | undefined;
        if (assigneeEmail) {
          try {
            const found = await linear.users({ filter: { email: { eqIgnoreCase: assigneeEmail } }, first: 1 });
            assigneeId = found.nodes[0]?.id;
          } catch {
            assigneeId = undefined;
          }
        }
        const label = retrospective?.name.replace(/[[\]]/g, '');
        let created;
        try {
          created = await linear.createIssue({
            teamId: projectId,
            title,
            ...(retrospective
              ? { description: `From the retrospective [${label}](${retrospective.url}).` }
              : description && { description }),
            ...(labelChoices.length > 0 && { labelIds: labelChoices }),
            ...(assigneeId && { assigneeId }),
          });
        } catch (error) {
          if (error instanceof LinearError && error.type === LinearErrorType.Forbidden) {
            throw new TrackerError(
              'invalid',
              'Linear does not let this connection create issues. Connect Linear again with write access.',
            );
          }
          // An unknown team, or anything else Linear would not accept as it was sent.
          if (error instanceof LinearError && error.type === LinearErrorType.InvalidInput) {
            throw new TrackerError('invalid', `Linear would not create the issue: ${error.message}`);
          }
          throw error;
        }
        if (!created.success || !created.issueId) {
          throw new TrackerError('unavailable', 'Linear did not create the issue.');
        }
        // Only the key and the link are needed, so ask for just those. The SDK's
        // own issue object would fetch everything about the issue.
        const { data } = await linear.client.rawRequest<
          { issue: { id: string; identifier: string; title: string; url: string } | null },
          { id: string }
        >(createdIssueQuery, { id: created.issueId });
        if (!data?.issue) throw new TrackerError('unavailable', 'Linear did not create the issue.');
        return { id: data.issue.id, key: data.issue.identifier, title: data.issue.title, url: data.issue.url };
      });
    },

    // Linear teams have no issue types.
    listIssueTypes: async () => [],

    async listInProgressFor(email, teamId) {
      if (teamId && !isUuid(teamId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      const person = await run(async (linear) => {
        const found = await linear.users({ filter: { email: { eqIgnoreCase: email } }, first: 1 });
        return found.nodes[0];
      });
      if (!person) return [];
      return issues({
        assignee: { id: { eq: person.id } },
        // "Started" is the type of every state Linear shows as in progress, whatever the team calls it.
        state: { type: { eq: 'started' } },
        ...(teamId && { team: { id: { eq: teamId } } }),
      });
    },

    async listSprints({ projectId, includeClosed }): Promise<SprintListing> {
      if (!isUuid(projectId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      const now = Date.now();
      const [upcoming, past] = await run(async (linear) => {
        const current = await linear.client.rawRequest<
          { cycles: { nodes: CycleNode[] } },
          { filter: LinearDocument.CycleFilter }
        >(cyclesQuery, { filter: { team: { id: { eq: projectId } }, isPast: { eq: false } } });
        const closed = includeClosed
          ? await linear.client.rawRequest<
              { cycles: { nodes: CycleNode[] } },
              { filter: LinearDocument.CycleFilter }
            >(cyclesQuery, { filter: { team: { id: { eq: projectId } }, isPast: { eq: true } } })
          : undefined;
        return [current.data?.cycles.nodes ?? [], closed?.data?.cycles.nodes ?? []] as const;
      });
      const activeAndFuture = upcoming
        // One that has ended but was not closed is not one to plan.
        .filter((cycle) => Date.parse(cycle.endsAt) > now)
        .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
        .map((cycle) => ({
          id: cycle.id,
          name: cycleName(cycle),
          state: Date.parse(cycle.startsAt) > now ? ('future' as const) : ('active' as const),
          startDate: isoDateOf(new Date(cycle.startsAt)),
          endDate: lastDayOf(cycle.endsAt),
        }));
      const closedSprints = includeClosed
        ? past
            .sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt))
            .slice(0, 10)
            .map((cycle) => ({
              id: cycle.id,
              name: cycleName(cycle),
              state: 'closed' as const,
              startDate: isoDateOf(new Date(cycle.startsAt)),
              endDate: lastDayOf(cycle.endsAt),
            }))
        : [];
      const active = activeAndFuture.filter((s) => s.state === 'active');
      const future = activeAndFuture.filter((s) => s.state === 'future');
      return { kind: 'sprints', provider: 'linear', boardId: null, sprints: [...active, ...closedSprints, ...future] };
    },

    async listSprintIssues(cycleId): Promise<SprintIssue[]> {
      if (!isUuid(cycleId)) throw new TrackerError('invalid', 'Unknown Linear cycle.');
      type DetailNode = {
        id: string;
        identifier: string;
        title: string;
        url: string;
        state: { name: string; type: string } | null;
      };
      return run(async (linear) => {
        const found: SprintIssue[] = [];
        let after: string | undefined;
        for (let page = 0; page < MAX_ISSUE_PAGES; page++) {
          const { data } = await linear.client.rawRequest<
            { issues: { nodes: DetailNode[]; pageInfo: { hasNextPage: boolean; endCursor?: string | null } } },
            { filter: LinearDocument.IssueFilter; after?: string }
          >(cycleIssuesDetailQuery, {
            filter: { cycle: { id: { eq: cycleId } }, state: { type: { nin: ['canceled'] } } },
            after,
          });
          const batch = data?.issues;
          if (!batch) break;
          for (const issue of batch.nodes) {
            found.push({
              id: issue.id,
              key: issue.identifier,
              title: issue.title,
              url: issue.url,
              status: issue.state?.name ?? null,
              completed: issue.state?.type === 'completed',
            });
          }
          if (!batch.pageInfo.hasNextPage || !batch.pageInfo.endCursor) break;
          after = batch.pageInfo.endCursor;
        }
        return found;
      });
    },

    async sprintPoints(cycleId): Promise<SprintPoints> {
      if (!isUuid(cycleId)) throw new TrackerError('invalid', 'Unknown Linear cycle.');
      const found = await cycleIssues({
        cycle: { id: { eq: cycleId } },
        // Work that was cancelled is not part of what the team committed to.
        state: { type: { nin: ['canceled'] } },
      });
      const estimates = found.map((issue) => issue.estimate);
      return {
        points: estimates.reduce<number>((sum, estimate) => sum + (estimate ?? 0), 0),
        issues: estimates.length,
        unestimated: estimates.filter((estimate) => estimate === null).length,
      };
    },

    async closedSprintVelocity({ projectId }, count): Promise<ClosedSprint[]> {
      if (!isUuid(projectId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      const cycles = await run(async (linear) => {
        const { data } = await linear.client.rawRequest<
          { cycles: { nodes: Omit<CycleNode, 'startsAt'>[] } },
          { filter: LinearDocument.CycleFilter }
        >(completedCyclesQuery, { filter: { team: { id: { eq: projectId } }, isPast: { eq: true } } });
        return data?.cycles.nodes ?? [];
      });
      const latest = cycles.sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt)).slice(0, count);
      if (latest.length === 0) return [];
      // The issues finished in all of them, in one go.
      const done = await cycleIssues({
        cycle: { id: { in: latest.map((cycle) => cycle.id) } },
        state: { type: { eq: 'completed' } },
      });
      return latest.map((cycle) => ({
        id: cycle.id,
        name: cycleName(cycle),
        points: done
          .filter((issue) => issue.cycle?.id === cycle.id)
          .reduce((sum, issue) => sum + (issue.estimate ?? 0), 0),
      }));
    },

    async addToSprint(cycleId, issueIds) {
      if (!isUuid(cycleId)) throw new TrackerError('invalid', 'Unknown Linear cycle.');
      if (!issueIds.every(isUuid)) throw new TrackerError('invalid', 'Unknown Linear issue.');
      await run(async (linear) => {
        for (const id of issueIds) {
          let updated;
          try {
            // Setting the cycle an issue is already in changes nothing.
            updated = await linear.updateIssue(id, { cycleId });
          } catch (error) {
            if (error instanceof LinearError && error.type === LinearErrorType.Forbidden) {
              throw new TrackerError(
                'invalid',
                'Linear does not let this connection change issues. Connect Linear again with write access.',
              );
            }
            if (error instanceof LinearError && error.type === LinearErrorType.InvalidInput) {
              throw new TrackerError('invalid', `Linear would not put the issue in the cycle: ${error.message}`);
            }
            throw error;
          }
          if (!updated.success) throw new TrackerError('unavailable', 'Linear did not move the issue to the cycle.');
        }
      });
    },

    async setEstimate(issue, estimate) {
      if (!isUuid(issue.id)) throw new TrackerError('invalid', 'Unknown Linear issue.');
      const gone = new TrackerError(
        'invalid',
        `${issue.key} no longer exists in Linear, or this connection cannot see it.`,
      );
      await run(async (linear) => {
        // The estimate scale belongs to the issue's team, so read it first.
        let found;
        try {
          ({ data: found } = await linear.client.rawRequest<
            {
              issue: {
                team: {
                  name: string;
                  issueEstimationType: string;
                  issueEstimationAllowZero: boolean;
                  issueEstimationExtended: boolean;
                };
              } | null;
            },
            { id: string }
          >(estimateScaleQuery, { id: issue.id }));
        } catch (error) {
          if (error instanceof LinearError && /not found/i.test(error.message)) throw gone;
          throw error;
        }
        if (!found?.issue) throw gone;
        const { team } = found.issue;
        const checked = linearEstimate(estimate, {
          teamName: team.name,
          type: team.issueEstimationType,
          allowZero: team.issueEstimationAllowZero,
          extended: team.issueEstimationExtended,
        });
        if ('problem' in checked) throw new TrackerError('invalid', checked.problem);
        const updated = await linear.updateIssue(issue.id, { estimate: checked.value });
        if (!updated.success) throw new TrackerError('unavailable', 'Linear did not save the estimate.');
      });
    },

    async updateIssue(issue, changes) {
      if (!isUuid(issue.id)) throw new TrackerError('invalid', 'Unknown Linear issue.');
      await run(async (linear) => {
        try {
          const input: LinearDocument.IssueUpdateInput = {};
          if (changes.title !== undefined) input.title = changes.title;
          // Markdown, as Linear keeps it. An empty one clears it.
          if (changes.description !== undefined) input.description = changes.description ?? '';
          const { add = [], remove = [] } = changes.labels ?? {};
          if (add.length + remove.length > 0) {
            // Labels are given by id, so look up the team's and the issue's own.
            const { data } = await linear.client.rawRequest<
              {
                issue: {
                  team: { id: string; name: string };
                  labels: { nodes: { id: string; name: string }[] };
                } | null;
              },
              { id: string }
            >(issueLabelsQuery, { id: issue.id });
            if (!data?.issue) throw new TrackerError('invalid', `${issue.key} no longer exists in Linear, or this connection cannot see it.`);
            const { team } = data.issue;
            if (add.length > 0) input.addedLabelIds = labelIds(await teamLabels(linear, team.id), add, `The Linear team ${team.name}`);
            // One the issue no longer has is already gone.
            const removed = data.issue.labels.nodes.filter((label) => remove.includes(label.name)).map((label) => label.id);
            if (removed.length > 0) input.removedLabelIds = removed;
          }
          if (Object.keys(input).length === 0) return;
          const updated = await linear.updateIssue(issue.id, input);
          if (!updated.success) throw new TrackerError('unavailable', `Linear did not save the changes to ${issue.key}.`);
        } catch (error) {
          throw linearEditProblems(error, issue.key) ?? error;
        }
      });
    },

    async upsertComment(issue, commentId, markdown) {
      if (!isUuid(issue.id)) throw new TrackerError('invalid', 'Unknown Linear issue.');
      return run(async (linear) => {
        try {
          if (commentId) {
            try {
              const updated = await linear.updateComment(commentId, { body: markdown });
              if (updated.success) return updated.commentId ?? commentId;
            } catch (error) {
              // Deleted in Linear since, so a new one is added.
              if (!notFound(error)) throw error;
            }
          }
          const created = await linear.createComment({ issueId: issue.id, body: markdown });
          if (!created.success || !created.commentId) {
            throw new TrackerError('unavailable', `Linear did not save the comment on ${issue.key}.`);
          }
          return created.commentId;
        } catch (error) {
          throw linearEditProblems(error, issue.key) ?? error;
        }
      });
    },

    async listLabels(teamId) {
      if (!isUuid(teamId)) throw new TrackerError('invalid', 'Unknown Linear team.');
      const labels = await run((linear) => teamLabels(linear, teamId));
      return { labels: labels.map((label) => label.name).sort((a, b) => a.localeCompare(b)), freeText: false };
    },
  };
  return Object.assign(tracker, { [LINEAR_ACCESS]: { token, oauth } satisfies LinearAccess });
}
