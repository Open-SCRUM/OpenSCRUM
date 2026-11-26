import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { afterEach, describe, mock, test } from 'node:test';
import {
  standupDayOf,
  type PlanningState,
  type RefinementState,
  type RetrospectiveState,
  type StorySync,
} from '@openscrum/shared';

// The operator's GitHub App, set before anything reads the configuration. The
// private key is a real one, so the app's tokens are really signed with it,
// and it is written with its line breaks as \n, as an environment often has it.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const APP_ID = '424242';
process.env.GITHUB_APP_ID = APP_ID;
process.env.GITHUB_APP_SLUG = 'openscrum-test';
process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString().replace(/\n/g, '\\n');
process.env.GITHUB_CLIENT_ID = 'Iv1.openscrum';
process.env.GITHUB_CLIENT_SECRET = 'github-client-secret';

const { createOrganisation, db, organisationWithMember, selfHosted, signUp, sql, visitor } = await import('./testing.ts');
type Visitor = ReturnType<typeof visitor>;
const { config } = await import('./config.ts');
const { githubTracker } = await import('./trackers/github.ts');
const { pemOf } = await import('./instance-settings.ts');
const { TrackerError } = await import('./trackers/tracker.ts');

const TOKEN = 'github_pat_good';
const API = 'https://api.github.com';
const ACME = 9001;
const BETA = 9002;
/** On an organisation the person signing in is only a member of. */
const GAMMA = 9003;
/** On the personal account of the person signing in, and on someone else's. */
const OWN = 9004;
const FRIENDS = 9005;

/** Where the app is installed, and on what kind of account. */
const INSTALLED_ON: Record<number, { id: number; login: string; type: 'Organization' | 'User' }> = {
  [ACME]: { id: 501, login: 'acme', type: 'Organization' },
  [BETA]: { id: 502, login: 'beta', type: 'Organization' },
  [GAMMA]: { id: 503, login: 'gamma', type: 'Organization' },
  [OWN]: { id: 1001, login: 'ada-gh', type: 'User' },
  [FRIENDS]: { id: 2002, login: 'friend-gh', type: 'User' },
};

type Call = { method: string; url: URL; authorization: string | null; body: any };

/** An issue in the pretend GitHub. `pr` marks a pull request, which GitHub's issues lists include. */
type PretendIssue = {
  node: string;
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  /** Why a closed issue was closed: done, or not planned. */
  stateReason?: 'COMPLETED' | 'NOT_PLANNED';
  labels: string[];
  milestone: number | null;
  assignees: string[];
  pr?: boolean;
  updatedAt: string;
};

const repository = (name: string, extra: object = {}) => ({
  full_name: `acme/${name}`,
  name,
  owner: { login: 'acme' },
  archived: false,
  has_issues: true,
  ...extra,
});

/**
 * Replaces `fetch` with a pretend GitHub: its REST and GraphQL APIs as the
 * repository acme/web has them, its OAuth token service, and the GitHub App's
 * installations. It accepts the personal access token TOKEN, and the access
 * tokens it hands out for an installation until they are revoked.
 *
 * - `settings.userInstallations` is what the person signing in can reach.
 * - `settings.installationGone` makes GitHub refuse to make installation tokens.
 * - `settings.noProjectsAccess` refuses to read projects, as without the permission.
 */
function pretendGitHub() {
  const calls: Call[] = [];
  const settings = {
    userInstallations: [ACME],
    /** The person's membership of each organisation, as GitHub tells it to them. */
    memberships: {
      acme: { state: 'active', role: 'admin' },
      beta: { state: 'active', role: 'admin' },
      gamma: { state: 'active', role: 'member' },
    } as Record<string, { state: string; role: string }>,
    installationGone: false,
    noProjectsAccess: false,
    tokenLifetimeMs: 60 * 60_000,
  };
  let stamp = Date.parse('2026-11-01T09:00:00Z');
  const now = () => new Date((stamp += 60_000)).toISOString();
  const issue = (number: number, title: string, extra: Partial<PretendIssue> = {}): PretendIssue => ({
    node: `I_kwDOweb${number}`,
    number,
    title,
    body: null,
    state: 'open',
    labels: [],
    milestone: null,
    assignees: [],
    updatedAt: now(),
    ...extra,
  });
  const issues: PretendIssue[] = [
    issue(1, 'Dark mode', { body: 'Make it **dark**.', labels: ['ui'], milestone: 1, assignees: ['mona'] }),
    issue(2, 'Password reset', { labels: ['bug', 'estimate: 3'] }),
    issue(3, 'Old crash', { state: 'closed', labels: ['bug'] }),
    { ...issue(4, 'Fix the typo'), node: 'PR_kwDOweb4', pr: true },
    issue(5, 'Docs tidy', { assignees: ['mona'] }),
    issue(6, 'Flaky test', { assignees: ['mona'] }),
    issue(7, 'Release notes', { assignees: ['oscar'] }),
  ];
  const labels = ['bug', 'ui', 'estimate: 3'];
  const milestones: { number: number; title: string; due_on: string | null; state?: 'open' | 'closed' }[] = [
    { number: 1, title: 'Sprint 12', due_on: '2026-12-01T00:00:00Z' },
    { number: 2, title: 'Sprint 13', due_on: '2026-12-15T00:00:00Z' },
  ];
  /** A milestone's GraphQL node id. */
  const milestoneNode = (number: number) => `MI_kwDOweb${number}`;
  /** Each issue's place in the Roadmap project, with its Status. */
  const projectItems = new Map<string, { item: string; status: string | null }>([
    ['I_kwDOweb1', { item: 'PVTI_1', status: 'In Progress' }],
    ['I_kwDOweb5', { item: 'PVTI_5', status: 'Todo' }],
  ]);
  const fieldWrites: { project: string; item: string; field: string; value: number }[] = [];
  const comments = new Map<string, { issue: string; body: string }>();
  const installationTokens = new Map<string, number>();
  const revoked = new Set<string>();
  let issued = 0;

  const restIssue = (found: PretendIssue) => ({
    node_id: found.node,
    number: found.number,
    title: found.title,
    body: found.body,
    state: found.state,
    html_url: `https://github.com/acme/web/${found.pr ? 'pull' : 'issues'}/${found.number}`,
    labels: found.labels.map((name) => ({ name })),
    ...(found.pr && { pull_request: { url: 'x' } }),
  });
  const graphqlIssue = (found: PretendIssue) => ({
    id: found.node,
    number: found.number,
    title: found.title,
    url: `https://github.com/acme/web/issues/${found.number}`,
    body: found.body,
    state: found.state.toUpperCase(),
    updatedAt: found.updatedAt,
    repository: { name: 'web', nameWithOwner: 'acme/web', owner: { login: 'acme' } },
    labels: { nodes: found.labels.map((name) => ({ name })) },
    assignees: { nodes: found.assignees.map((login) => ({ login, name: login === 'mona' ? 'Mona Lisa' : null })) },
  });
  const byNode = (id: string) => issues.find((entry) => entry.node === id);
  const notFound = () => Response.json({ message: 'Not Found' }, { status: 404 });
  const graphqlError = (type: string, message: string, data: unknown = null, path?: (string | number)[]) =>
    Response.json({ data, errors: [{ type, message, ...(path && { path }) }] });

  /** A JWT the app signed with its private key, as GitHub checks it. */
  const signedByApp = (authorization: string | null) => {
    const jwt = authorization?.replace(/^bearer /i, '') ?? '';
    const [header, payload, signature] = jwt.split('.');
    if (!header || !payload || !signature) return false;
    const signed = verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'));
    return signed && String(JSON.parse(Buffer.from(payload, 'base64url').toString()).iss) === APP_ID;
  };

  const tokenOf = (authorization: string | null) => authorization?.replace(/^(token|bearer) /i, '') ?? '';
  /** What a token can reach: the personal access token, an installation, or nothing. */
  const reachOf = (token: string) =>
    token === TOKEN ? 'pat' : installationTokens.has(token) && !revoked.has(token) ? installationTokens.get(token)! : null;

  function graphql(token: string, body: { query: string; variables: any }) {
    const operation = /(?:query|mutation) (\w+)/.exec(body.query)?.[1];
    const vars = body.variables ?? {};
    switch (operation) {
      case 'issueDetails': {
        const nodes = (vars.ids as string[]).map((id) => {
          const found = byNode(id);
          // A pull request is not an Issue, so the fragment gives nothing.
          return found ? (found.pr ? {} : graphqlIssue(found)) : null;
        });
        const missing = (vars.ids as string[]).flatMap((id, index) => (byNode(id) ? [] : [index]));
        if (missing.length === 0) return Response.json({ data: { nodes } });
        return Response.json({
          data: { nodes },
          errors: missing.map((index) => ({ type: 'NOT_FOUND', path: ['nodes', index], message: 'Could not resolve to a node.' })),
        });
      }
      case 'locateIssue': {
        const found = byNode(vars.id);
        return found ? Response.json({ data: { node: graphqlIssue(found) } }) : graphqlError('NOT_FOUND', 'Could not resolve to a node.');
      }
      case 'updateIssue': {
        const found = byNode(vars.input.id);
        if (!found) return graphqlError('NOT_FOUND', 'Could not resolve to a node.');
        if (vars.input.title !== undefined) found.title = vars.input.title;
        if (vars.input.body !== undefined) found.body = vars.input.body;
        found.updatedAt = now();
        return Response.json({ data: { updateIssue: { issue: { id: found.node } } } });
      }
      case 'updateComment': {
        const comment = comments.get(vars.id);
        if (!comment) return graphqlError('NOT_FOUND', 'Could not resolve to a node.');
        comment.body = vars.body;
        return Response.json({ data: { updateIssueComment: { issueComment: { id: vars.id } } } });
      }
      case 'addComment': {
        const id = `IC_${comments.size + 1}`;
        comments.set(id, { issue: vars.subject, body: vars.body });
        return Response.json({ data: { addComment: { commentEdge: { node: { id } } } } });
      }
      case 'addToProject': {
        if (vars.project !== 'PVT_roadmap') return graphqlError('NOT_FOUND', 'Could not resolve to a ProjectV2.');
        if (!byNode(vars.issue)) return graphqlError('NOT_FOUND', 'Could not resolve to a node.');
        const item = projectItems.get(vars.issue) ?? { item: `PVTI_${projectItems.size + 10}`, status: null };
        projectItems.set(vars.issue, item);
        return Response.json({ data: { addProjectV2ItemById: { item: { id: item.item } } } });
      }
      case 'setEstimate':
        fieldWrites.push({ project: vars.project, item: vars.item, field: vars.field, value: vars.value });
        return Response.json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: vars.item } } } });
      case 'inProgress': {
        const query = vars.search as string;
        const login = /assignee:(\S+)/.exec(query)?.[1];
        const inScope = /repo:acme\/web\b/.test(query) || /user:acme\b/.test(query);
        assert.match(query, /is:issue is:open/);
        // One owner or repository a search: GitHub may read several as all of them at once.
        assert.equal(query.match(/\b(?:user|repo):/g)?.length, 1, query);
        const found = issues.filter(
          (entry) => inScope && !entry.pr && entry.state === 'open' && entry.assignees.includes(login ?? ''),
        );
        const nodes = found.map((entry) => ({
          ...graphqlIssue(entry),
          projectItems: settings.noProjectsAccess
            ? null
            : { nodes: projectItems.has(entry.node) ? [{ status: { name: projectItems.get(entry.node)!.status } }] : [] },
        }));
        if (settings.noProjectsAccess) {
          return Response.json({
            data: { search: { nodes } },
            errors: found.map((_, index) => ({
              type: 'FORBIDDEN',
              path: ['search', 'nodes', index, 'projectItems'],
              message: 'Resource not accessible by integration',
            })),
          });
        }
        return Response.json({ data: { search: { nodes } } });
      }
      case 'projectFields': {
        if (settings.noProjectsAccess) {
          return graphqlError('FORBIDDEN', 'Resource not accessible by integration', { repositoryOwner: null }, ['repositoryOwner']);
        }
        if (vars.login !== 'acme') return Response.json({ data: { repositoryOwner: null } });
        return Response.json({
          data: {
            repositoryOwner: {
              projectsV2: {
                nodes: [
                  {
                    id: 'PVT_roadmap',
                    title: 'Roadmap',
                    closed: false,
                    fields: {
                      nodes: [
                        { id: 'PVTF_points', name: 'Points', dataType: 'NUMBER' },
                        { id: 'PVTF_title', name: 'Title', dataType: 'TITLE' },
                        // A single select field is not a ProjectV2Field, so the fragment gives nothing.
                        {},
                      ],
                    },
                  },
                  { id: 'PVT_old', title: 'Old board', closed: true, fields: { nodes: [{ id: 'PVTF_size', name: 'Size', dataType: 'NUMBER' }] } },
                ],
              },
            },
          },
        });
      }
    }
    switch (operation) {
      case 'milestones': {
        if (vars.owner !== 'acme' || vars.name !== 'web') return Response.json({ data: { repository: null } });
        const states = (vars.states as string[]).map((state) => state.toLowerCase());
        const nodes = milestones
          .filter((milestone) => states.includes(milestone.state ?? 'open'))
          .sort((a, b) => (a.due_on ?? '').localeCompare(b.due_on ?? '') * (vars.direction === 'DESC' ? -1 : 1))
          .slice(0, vars.first)
          .map((milestone) => ({ id: milestoneNode(milestone.number), title: milestone.title, dueOn: milestone.due_on }));
        return Response.json({ data: { repository: { milestones: { nodes } } } });
      }
      case 'milestoneIssues': {
        const milestone = milestones.find((each) => milestoneNode(each.number) === vars.id);
        if (!milestone) return graphqlError('NOT_FOUND', 'Could not resolve to a node.', { node: null });
        const withProjects = body.query.includes('projectItems');
        const nodes = issues
          .filter((entry) => !entry.pr && entry.milestone === milestone.number)
          .map((entry) => {
            const item = projectItems.get(entry.node);
            const points = item && fieldWrites.filter((write) => write.item === item.item).at(-1);
            return {
              id: entry.node,
              state: entry.state.toUpperCase(),
              stateReason: entry.state === 'closed' ? (entry.stateReason ?? 'COMPLETED') : null,
              labels: { nodes: entry.labels.map((name) => ({ name })) },
              ...(withProjects && {
                projectItems: {
                  nodes: item
                    ? [{ project: { id: 'PVT_roadmap' }, fieldValues: { nodes: points ? [{ number: points.value, field: { id: points.field } }, {}] : [{}] } }]
                    : [],
                },
              }),
            };
          });
        return Response.json({
          data: { node: { id: vars.id, repository: { nameWithOwner: 'acme/web' }, issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } },
        });
      }
      case 'setMilestone': {
        const found = byNode(vars.issue);
        const milestone = milestones.find((each) => milestoneNode(each.number) === vars.milestone);
        if (!found || !milestone) return graphqlError('NOT_FOUND', 'Could not resolve to a node.');
        found.milestone = milestone.number;
        found.updatedAt = now();
        return Response.json({ data: { updateIssue: { issue: { id: found.node } } } });
      }
    }
    return graphqlError('UNPROCESSABLE', `Unknown operation ${operation}`);
  }

  // A response says where it came from, as one from the network does: Octokit's pagination reads it.
  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const response = await answer(input, init);
    Object.defineProperty(response, 'url', { value: new URL(input).href });
    return response;
  };

  const answer = async (input: URL | string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const authorization = new Headers(init.headers).get('authorization');
    const raw = typeof init.body === 'string' ? init.body : undefined;
    const body = raw ? JSON.parse(raw) : undefined;
    calls.push({ method, url, authorization, body });

    // Signing in to the app, which proves which installations someone can reach.
    if (url.href === 'https://github.com/login/oauth/access_token') {
      if (body.client_id !== 'Iv1.openscrum' || body.client_secret !== 'github-client-secret' || body.code !== 'github-code') {
        return Response.json({ error: 'bad_verification_code', error_description: 'The code is incorrect.' });
      }
      return Response.json({ access_token: 'ghu_person', token_type: 'bearer', scope: '' });
    }
    if (url.origin !== API) return new Response('', { status: 404 });
    const path = url.pathname;
    const token = tokenOf(authorization);

    // The app itself, which signs its requests with its private key.
    const minting = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (minting && method === 'POST') {
      if (!signedByApp(authorization)) return Response.json({ message: 'A JSON web token could not be decoded' }, { status: 401 });
      if (settings.installationGone || !INSTALLED_ON[Number(minting[1])]) return notFound();
      issued += 1;
      const minted = `ghs_installation_${issued}`;
      installationTokens.set(minted, Number(minting[1]));
      return Response.json(
        { token: minted, expires_at: new Date(Date.now() + settings.tokenLifetimeMs).toISOString() },
        { status: 201 },
      );
    }
    // The person who signed in to the app: GitHub lists every installation
    // they can see a repository of, whether or not they own the account.
    if (token === 'ghu_person') {
      if (path === '/user') return Response.json({ id: 1001, login: 'ada-gh' });
      if (path === '/user/installations') {
        const installations = settings.userInstallations.map((id) => ({
          id,
          account: { ...INSTALLED_ON[id], html_url: `https://github.com/${INSTALLED_ON[id]!.login}` },
        }));
        return Response.json({ total_count: installations.length, installations });
      }
      const membership = /^\/user\/memberships\/orgs\/([^/]+)$/.exec(path);
      if (membership) {
        const found = settings.memberships[membership[1]!];
        return found ? Response.json({ ...found, organization: { login: membership[1] } }) : notFound();
      }
      return notFound();
    }
    if (path.startsWith('/user/installations')) return Response.json({ message: 'Bad credentials' }, { status: 401 });

    const reach = reachOf(token);
    if (!reach) return Response.json({ message: 'Bad credentials' }, { status: 401 });
    if (path === '/installation/token' && method === 'DELETE') {
      revoked.add(token);
      return new Response(null, { status: 204 });
    }
    if (path === '/graphql') return graphql(token, body);
    if (path === '/user') return reach === 'pat' ? Response.json({ login: 'octocat' }) : Response.json({ message: 'Resource not accessible by integration' }, { status: 403 });
    if (path === '/user/repos') return Response.json([repository('web'), repository('old', { archived: true }), repository('docs', { has_issues: false })]);
    if (path === '/installation/repositories') {
      const repositories = reach === BETA ? [] : [repository('web'), repository('old', { archived: true })];
      return Response.json({ total_count: repositories.length, repositories });
    }
    if (path === '/search/users') {
      const q = url.searchParams.get('q')!;
      const items = q === 'member@example.com in:email' ? [{ login: 'mona' }] : [];
      return Response.json({ total_count: items.length, incomplete_results: false, items });
    }
    const user = /^\/user\/(\d+)$/.exec(path);
    if (user) return user[1] === '777' ? Response.json({ login: 'oscar' }) : notFound();
    if (path === '/search/issues') {
      const q = url.searchParams.get('q')!;
      if (!q.includes('repo:acme/web')) return Response.json({ total_count: 0, incomplete_results: false, items: [] });
      const text = /in:title "([^"]*)"/.exec(q)?.[1]?.toLowerCase() ?? '';
      const label = /label:"([^"]*)"/.exec(q)?.[1];
      const milestone = /milestone:"([^"]*)"/.exec(q)?.[1];
      const state = /is:(open|closed)/.exec(q)?.[1];
      const items = issues
        .filter((entry) => !entry.pr && entry.state === state && entry.title.toLowerCase().includes(text))
        .filter((entry) => !label || entry.labels.includes(label))
        .filter((entry) => (q.includes('no:milestone') ? entry.milestone === null : true))
        .filter((entry) => !milestone || milestones.find((each) => each.number === entry.milestone)?.title === milestone)
        .map(restIssue);
      return Response.json({ total_count: items.length, incomplete_results: false, items });
    }

    // Everything else is about one repository, which only acme/web is.
    const repo = /^\/repos\/acme\/web(\/.*)?$/.exec(path);
    if (!repo) return notFound();
    const rest = repo[1] ?? '';
    if (rest === '/issues' && method === 'GET') {
      const state = url.searchParams.get('state');
      const milestone = url.searchParams.get('milestone');
      const label = url.searchParams.get('labels');
      const found = issues
        .filter((entry) => entry.state === state)
        .filter((entry) => !milestone || (milestone === 'none' ? entry.milestone === null : entry.milestone === Number(milestone)))
        .filter((entry) => !label || entry.labels.includes(label))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const perPage = Number(url.searchParams.get('per_page') ?? 30);
      const from = (Number(url.searchParams.get('page') ?? 1) - 1) * perPage;
      return Response.json(found.slice(from, from + perPage).map(restIssue));
    }
    if (rest === '/issues' && method === 'POST') {
      const created = issue(issues.length + 1, body.title, {
        body: body.body ?? null,
        labels: body.labels ?? [],
        assignees: body.assignees ?? [],
      });
      issues.push(created);
      return Response.json(restIssue(created), { status: 201 });
    }
    const oneIssue = /^\/issues\/(\d+)$/.exec(rest);
    if (oneIssue) {
      const found = issues.find((entry) => entry.number === Number(oneIssue[1]));
      return found ? Response.json(restIssue(found)) : notFound();
    }
    const issueLabels = /^\/issues\/(\d+)\/labels(?:\/(.+))?$/.exec(rest);
    if (issueLabels) {
      const found = issues.find((entry) => entry.number === Number(issueLabels[1]));
      if (!found) return notFound();
      if (method === 'POST') {
        for (const name of body.labels) if (!found.labels.includes(name)) found.labels.push(name);
      } else if (method === 'DELETE') {
        const name = decodeURIComponent(issueLabels[2]!);
        if (!found.labels.includes(name)) return Response.json({ message: 'Label does not exist' }, { status: 404 });
        found.labels = found.labels.filter((each) => each !== name);
      }
      found.updatedAt = now();
      return Response.json(found.labels.map((name) => ({ name })));
    }
    if (rest === '/labels' && method === 'GET') return Response.json(labels.map((name) => ({ name, color: 'ededed' })));
    if (rest === '/labels' && method === 'POST') {
      if (labels.includes(body.name)) return Response.json({ message: 'Validation Failed' }, { status: 422 });
      labels.push(body.name);
      return Response.json({ name: body.name }, { status: 201 });
    }
    const oneLabel = /^\/labels\/(.+)$/.exec(rest);
    if (oneLabel) return labels.includes(decodeURIComponent(oneLabel[1]!)) ? Response.json({ name: decodeURIComponent(oneLabel[1]!) }) : notFound();
    if (rest === '/milestones') {
      const state = url.searchParams.get('state') ?? 'open';
      return Response.json(milestones.filter((milestone) => state === 'all' || (milestone.state ?? 'open') === state));
    }
    const oneMilestone = /^\/milestones\/(\d+)$/.exec(rest);
    if (oneMilestone) {
      const found = milestones.find((entry) => entry.number === Number(oneMilestone[1]));
      return found ? Response.json(found) : notFound();
    }
    const assignee = /^\/assignees\/(.+)$/.exec(rest);
    if (assignee) return ['mona', 'oscar'].includes(assignee[1]!) ? new Response(null, { status: 204 }) : notFound();
    return notFound();
  };
  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);

  return { calls, settings, issues, labels, milestones, fieldWrites, comments, projectItems, revoked, installationTokens };
}

afterEach(() => mock.restoreAll());

const connect = (call: Visitor) => call('PUT', '/api/trackers/github', { token: TOKEN });
const stored = async () => (await db.execute(sql`select * from tracker_connections`))[0]!;
const outcome = (response: { headers: Record<string, unknown> }) =>
  new URL(String(response.headers.location), config.PUBLIC_URL).searchParams;
const keys = (issues: { key: string }[]) => issues.map((issue) => issue.key);

/** Starts installing the app and returns the state GitHub is handed. */
async function startInstalling(call: Visitor) {
  const response = await call('POST', '/api/trackers/github/install');
  assert.equal(response.statusCode, 200, response.body);
  return installState(response.json().url as string);
}

/** The state GitHub's install page is handed, from the address an admin is sent to. */
function installState(address: string) {
  const url = new URL(address);
  assert.equal(url.origin + url.pathname, 'https://github.com/apps/openscrum-test/installations/new');
  return url.searchParams.get('state')!;
}

/** Starts Connect with GitHub, which signs in to the app, and returns the state GitHub is handed. */
async function startConnecting(call: Visitor) {
  const response = await call('POST', '/api/trackers/github/oauth');
  assert.equal(response.statusCode, 200, response.body);
  const url = new URL(response.json().url as string);
  assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'Iv1.openscrum');
  assert.equal(url.searchParams.get('redirect_uri'), `${config.PUBLIC_URL}/api/trackers/github/oauth/callback`);
  return url.searchParams.get('state')!;
}

/** What GitHub does once the app is installed and the admin has signed in to it. */
const comeBack = (call: Visitor, query: Record<string, string>) =>
  call('GET', `/api/trackers/github/oauth/callback?${new URLSearchParams(query)}`);

async function installApp(call: Visitor, installation = ACME) {
  const state = await startInstalling(call);
  return comeBack(call, { code: 'github-code', installation_id: String(installation), setup_action: 'install', state });
}

describe('connecting GitHub with a personal access token', () => {
  test('an owner connects with a token, which is checked first and stored encrypted', async () => {
    const { calls } = pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);

    assert.equal((await member('PUT', '/api/trackers/github', { token: TOKEN })).statusCode, 403);
    assert.equal((await owner('PUT', '/api/trackers/github', { token: 'wrong' })).statusCode, 400);
    assert.equal((await owner('PUT', '/api/trackers/github', {})).statusCode, 400);

    const connected = await connect(owner);
    assert.deepEqual(connected.json(), { provider: 'github', label: 'octocat' });
    assert.equal(calls.at(-1)!.url.href, `${API}/user`);
    assert.equal(calls.at(-1)!.authorization, `token ${TOKEN}`);
    const row = await stored();
    assert.equal(row.method, 'token');
    assert.equal(row.installation_id, null);
    assert.ok(!String(row.encrypted_token).includes(TOKEN));
    assert.deepEqual((await member('GET', '/api/trackers')).json(), [{ provider: 'github', label: 'octocat' }]);
  });

  test('the repositories are those with issues that are not archived', async () => {
    pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    assert.deepEqual((await member('GET', '/api/trackers/github/projects')).json(), [{ id: 'acme/web', name: 'acme/web' }]);
  });
});

describe('connecting GitHub through the GitHub App', () => {
  test('is offered, and an owner installs the app and comes back connected to the account', async () => {
    const { calls, installationTokens } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    assert.ok((await owner('GET', '/api/trackers/options')).json().oauth.includes('github'));

    const back = await installApp(owner);
    assert.equal(back.statusCode, 302);
    assert.equal(outcome(back).get('tracker'), 'connected');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), [{ provider: 'github', label: 'acme' }]);

    // The installation's token was made by the app, which signed for it with its key.
    const minted = calls.find((call) => call.url.pathname === `/app/installations/${ACME}/access_tokens`)!;
    assert.match(minted.authorization!, /^bearer /);
    const row = await stored();
    assert.equal(row.method, 'oauth');
    assert.equal(row.installation_id, String(ACME));
    assert.equal(row.encrypted_refresh_token, null);
    assert.ok(row.expires_at);
    assert.ok(![...installationTokens.keys()].some((token) => String(row.encrypted_token).includes(token)));
    // What it may change is the app's own permissions, so estimates can be sent.
    assert.deepEqual((await owner('GET', '/api/trackers/write-back')).json(), [
      { provider: 'github', method: 'oauth', mode: 'off', canWrite: true, estimateField: null },
    ]);

    assert.deepEqual((await owner('GET', '/api/trackers/github/projects')).json(), [{ id: 'acme/web', name: 'acme/web' }]);
    assert.equal(calls.at(-1)!.url.pathname, '/installation/repositories');
    assert.match(calls.at(-1)!.authorization!, /^token ghs_installation_/);
  });

  test("an installation's token is made again before it runs out, and only once for requests made together", async () => {
    const { calls } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await installApp(owner);
    const minted = () => calls.filter((call) => call.url.pathname.endsWith('/access_tokens')).length;
    assert.equal(minted(), 1);

    await db.execute(sql`update tracker_connections set expires_at = now() + interval '1 minute'`);
    const responses = await Promise.all([
      owner('GET', '/api/trackers/github/projects'),
      owner('GET', '/api/trackers/github/projects'),
    ]);
    assert.deepEqual(responses.map((response) => response.statusCode), [200, 200]);
    assert.equal(minted(), 2);
    assert.ok(new Date(String((await stored()).expires_at)) > new Date(Date.now() + 30 * 60_000));
  });

  test('an installation GitHub no longer has asks to be connected again', async () => {
    const { settings } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await installApp(owner);
    settings.installationGone = true;
    await db.execute(sql`update tracker_connections set expires_at = now()`);
    const response = await owner('GET', '/api/trackers/github/projects');
    assert.equal(response.statusCode, 409);
    assert.match(response.json().message, /connect it again/);
  });

  test('an installation the person cannot reach, or a state used twice, connects nothing', async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    // The installation id in the address is anyone's to change.
    const state = await startInstalling(owner);
    const forged = await comeBack(owner, { code: 'github-code', installation_id: '31337', setup_action: 'install', state });
    assert.equal(outcome(forged).get('tracker'), 'failed');
    // A state used up connects nothing either; the person is only told the app is there.
    const again = await comeBack(owner, { code: 'github-code', installation_id: String(ACME), state });
    assert.equal(outcome(again).get('tracker'), 'github_installed');
    const replayed = await comeBack(owner, { code: 'github-code', state });
    assert.equal(outcome(replayed).get('tracker'), 'failed');
    const wrongCode = await comeBack(owner, { code: 'forged', state: await startInstalling(owner) });
    assert.equal(outcome(wrongCode).get('tracker'), 'failed');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
  });

  test('where the app is already installed, connecting signs in and connects it, again after disconnecting', async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    for (let round = 1; round <= 2; round++) {
      // Straight back to Settings, connected: not on to GitHub's install page.
      const back = await comeBack(owner, { code: 'github-code', state: await startConnecting(owner) });
      assert.equal(new URL(String(back.headers.location), config.PUBLIC_URL).pathname, '/settings');
      assert.equal(outcome(back).get('tracker'), 'connected', `round ${round}`);
      assert.equal((await stored()).installation_id, String(ACME));
      // Disconnecting leaves the app installed on GitHub.
      assert.equal((await owner('DELETE', '/api/trackers/github')).statusCode, 204);
    }
  });

  test('where it is installed on no account of theirs, connecting goes on to install it, and only once', async () => {
    const { settings } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    settings.userInstallations = [];
    const signedIn = await comeBack(owner, { code: 'github-code', state: await startConnecting(owner) });
    assert.equal(signedIn.statusCode, 302);
    const state = installState(String(signedIn.headers.location));

    // They install it on acme, and GitHub sends them back.
    settings.userInstallations = [ACME];
    const installed = await comeBack(owner, { code: 'github-code', installation_id: String(ACME), setup_action: 'install', state });
    assert.equal(outcome(installed).get('tracker'), 'connected');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), [{ provider: 'github', label: 'acme' }]);

    // Back from installing with still none of theirs: they are told so, not sent round again.
    await owner('DELETE', '/api/trackers/github');
    settings.userInstallations = [];
    const again = await comeBack(owner, { code: 'github-code', state: await startConnecting(owner) });
    const nothing = await comeBack(owner, { code: 'github-code', state: installState(String(again.headers.location)) });
    assert.equal(outcome(nothing).get('tracker'), 'no_site');
    assert.equal((await owner('POST', '/api/trackers/github/install')).statusCode, 200);
  });

  test('back from installing without the state, the person is told to connect again, and nothing is connected', async () => {
    pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    const back = await comeBack(owner, { code: 'github-code', installation_id: String(ACME), setup_action: 'install' });
    assert.equal(outcome(back).get('tracker'), 'github_installed');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
    assert.equal((await member('POST', '/api/trackers/github/install')).statusCode, 403);
  });

  test('a request to install, or turning it down, is said so', async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    const requested = await comeBack(owner, { setup_action: 'request', state: await startInstalling(owner) });
    assert.equal(outcome(requested).get('tracker'), 'install_requested');
    const declined = await comeBack(owner, { error: 'access_denied', state: await startInstalling(owner) });
    assert.equal(outcome(declined).get('tracker'), 'cancelled');
  });

  test('without signing in while installing, the admin is sent to sign in to the app first', async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    const installed = await comeBack(owner, {
      installation_id: String(ACME),
      setup_action: 'install',
      state: await startInstalling(owner),
    });
    assert.equal(installed.statusCode, 302);
    const signIn = new URL(String(installed.headers.location));
    assert.equal(signIn.origin + signIn.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(signIn.searchParams.get('client_id'), 'Iv1.openscrum');
    assert.equal(signIn.searchParams.get('redirect_uri'), `${config.PUBLIC_URL}/api/trackers/github/oauth/callback`);

    // GitHub sends them back with the new state, and no installation id this time.
    const back = await comeBack(owner, { code: 'github-code', state: signIn.searchParams.get('state')! });
    assert.equal(outcome(back).get('tracker'), 'connected');
    assert.equal((await stored()).installation_id, String(ACME));
  });

  test('someone who reaches several installations chooses which account to connect', async () => {
    const { settings } = pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    settings.userInstallations = [ACME, BETA];
    const back = await comeBack(owner, { code: 'github-code', state: await startInstalling(owner) });
    assert.equal(outcome(back).get('tracker'), 'choose_site');
    const pending = outcome(back).get('pending')!;

    assert.equal((await member('GET', `/api/trackers/github/oauth/sites?pending=${pending}`)).statusCode, 403);
    // A GitHub sign-in is not a Jira one.
    assert.equal((await owner('GET', `/api/trackers/jira/oauth/sites?pending=${pending}`)).statusCode, 404);
    assert.deepEqual((await owner('GET', `/api/trackers/github/oauth/sites?pending=${pending}`)).json(), [
      { id: String(ACME), name: 'acme', url: 'https://github.com/acme' },
      { id: String(BETA), name: 'beta', url: 'https://github.com/beta' },
    ]);
    assert.equal((await owner('POST', '/api/trackers/github/oauth/site', { pending, cloudId: '31337' })).statusCode, 400);
    const chosen = await owner('POST', '/api/trackers/github/oauth/site', { pending, cloudId: String(BETA) });
    assert.deepEqual(chosen.json(), { provider: 'github', label: 'beta' });
    assert.equal((await stored()).installation_id, String(BETA));
    assert.equal((await owner('POST', '/api/trackers/github/oauth/site', { pending, cloudId: String(BETA) })).statusCode, 404);
  });

  test("someone who can see an organisation's installation but is not its owner connects nothing", async () => {
    const { calls, settings } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    // A member of gamma, or an outside collaborator on one of its repositories: GitHub lists the installation to both.
    settings.userInstallations = [GAMMA];
    const queries: Record<string, string>[] = [
      { code: 'github-code', installation_id: String(GAMMA), setup_action: 'install' },
      { code: 'github-code' },
    ];
    for (const query of queries) {
      const back = await comeBack(owner, { ...query, state: await startInstalling(owner) });
      assert.equal(outcome(back).get('tracker'), 'not_github_owner', JSON.stringify(query));
    }
    // Nor does an admin whose membership is not active yet, nor an outside collaborator, who is not a member at all.
    settings.memberships.gamma = { state: 'pending', role: 'admin' };
    assert.equal(outcome(await installApp(owner, GAMMA)).get('tracker'), 'not_github_owner');
    delete settings.memberships.gamma;
    assert.equal(outcome(await installApp(owner, GAMMA)).get('tracker'), 'not_github_owner');

    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
    // No token was ever made for the installation.
    assert.equal(calls.filter((call) => call.url.pathname.endsWith('/access_tokens')).length, 0);
  });

  test('choosing among several, only the accounts the person owns are offered', async () => {
    const { settings } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    settings.userInstallations = [ACME, GAMMA, OWN, FRIENDS];
    const back = await comeBack(owner, { code: 'github-code', state: await startInstalling(owner) });
    assert.equal(outcome(back).get('tracker'), 'choose_site');
    const pending = outcome(back).get('pending')!;
    // An organisation they administer, and their own account; not gamma, nor a friend's account.
    assert.deepEqual(
      (await owner('GET', `/api/trackers/github/oauth/sites?pending=${pending}`)).json().map((site: { name: string }) => site.name),
      ['acme', 'ada-gh'],
    );
    for (const refused of [GAMMA, FRIENDS]) {
      const chosen = await owner('POST', '/api/trackers/github/oauth/site', { pending, cloudId: String(refused) });
      assert.equal(chosen.statusCode, 400);
    }
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
    const own = await owner('POST', '/api/trackers/github/oauth/site', { pending, cloudId: String(OWN) });
    assert.deepEqual(own.json(), { provider: 'github', label: 'ada-gh' });

    // With only one they own among them, it is connected straight away.
    settings.userInstallations = [GAMMA, BETA, FRIENDS];
    const single = await comeBack(owner, { code: 'github-code', state: await startInstalling(owner) });
    assert.equal(outcome(single).get('tracker'), 'connected');
    assert.equal((await stored()).installation_id, String(BETA));
  });

  test("GitHub's rate limit while making a token does not ask for GitHub to be connected again", async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await installApp(owner);
    await db.execute(sql`update tracker_connections set expires_at = now()`);
    const real = globalThis.fetch;
    mock.method(globalThis, 'fetch', async (input: URL | string, init?: RequestInit) =>
      String(input).endsWith('/access_tokens')
        ? Response.json({ message: 'API rate limit exceeded' }, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
        : real(input, init),
    );
    const response = await owner('GET', '/api/trackers/github/projects');
    assert.equal(response.statusCode, 502);
    assert.match(response.json().message, /limiting how often/);
  });

  test("disconnecting, or connecting with a token instead, revokes the installation's token", async () => {
    const { revoked } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await installApp(owner);
    await connect(owner);
    assert.equal(revoked.size, 1);
    const row = await stored();
    assert.equal(row.method, 'token');
    assert.equal(row.installation_id, null);

    await installApp(owner);
    assert.equal((await owner('DELETE', '/api/trackers/github')).statusCode, 204);
    assert.equal(revoked.size, 2);
  });
});

describe('importing issues from GitHub', () => {
  const list = async (call: Visitor, query: string) => {
    const response = await call('GET', `/api/trackers/github/issues?project=acme/web${query}`);
    assert.equal(response.statusCode, 200, response.body);
    return keys(response.json());
  };

  test('open issues of a repository, narrowed by milestone, label, state and text', async () => {
    pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);

    // Pull requests are left out, and closed issues unless asked for.
    assert.deepEqual(await list(member, ''), ['web#7', 'web#6', 'web#5', 'web#2', 'web#1']);
    assert.deepEqual(await list(member, '&sprint=1'), ['web#1']);
    assert.deepEqual(await list(member, '&sprint=backlog'), ['web#7', 'web#6', 'web#5', 'web#2']);
    assert.deepEqual(await list(member, '&label=bug'), ['web#2']);
    assert.deepEqual(await list(member, '&state=closed'), ['web#3']);
    assert.deepEqual(await list(member, '&state=closed&label=ui'), []);
    // Text is looked for in titles; a number is the issue too.
    assert.deepEqual(await list(member, '&search=dark'), ['web#1']);
    assert.deepEqual(await list(member, '&search=dark&sprint=2'), []);
    assert.deepEqual(await list(member, '&search=%232'), ['web#2']);
    const [found] = (await member('GET', '/api/trackers/github/issues?project=acme/web&search=reset')).json();
    assert.deepEqual(found, { id: 'I_kwDOweb2', key: 'web#2', title: 'Password reset', url: 'https://github.com/acme/web/issues/2' });

    for (const query of ['', '&sprint=next', '&status=done', '&state=sometimes', '&jql=x']) {
      const project = query ? 'acme/web' : 'not a repository';
      assert.equal((await member('GET', `/api/trackers/github/issues?project=${project}${query}`)).statusCode, 400, query);
    }
    assert.equal((await member('GET', '/api/trackers/github/issues?project=acme/secret')).statusCode, 400);
  });

  test('issues are found past a page of pull requests', async () => {
    const { issues } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    // 150 pull requests, all updated since the issues were.
    for (let number = 100; number < 250; number++) {
      issues.push({
        node: `PR_kwDOweb${number}`,
        number,
        title: `Pull request ${number}`,
        body: null,
        state: 'open',
        labels: [],
        milestone: null,
        assignees: [],
        pr: true,
        updatedAt: '2027-01-01T00:00:00Z',
      });
    }
    assert.deepEqual(await list(owner, ''), ['web#7', 'web#6', 'web#5', 'web#2', 'web#1']);
  });

  test("the filters are the repository's open milestones and its labels, without the estimate labels", async () => {
    pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    assert.deepEqual((await member('GET', '/api/trackers/github/issue-filters?project=acme/web')).json(), {
      sprints: null,
      statuses: [],
      milestones: [
        { id: '1', name: 'Sprint 12' },
        { id: '2', name: 'Sprint 13' },
      ],
      labels: ['bug', 'ui'],
    });
  });

  test('imported stories have the issue’s Markdown, state, labels and assignee', async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const imported = await owner('POST', `/api/planning/sessions/${id}/import`, {
      provider: 'github',
      issueIds: ['I_kwDOweb1', 'I_kwDOweb2', 'I_kwDOmissing'],
    });
    assert.ok(imported.statusCode < 300, imported.body);
    const state = (await owner('GET', `/api/planning/sessions/${id}`)).json() as PlanningState;
    assert.deepEqual(
      state.stories.map((story) => [story.externalKey, story.title, story.externalUrl, story.source]),
      [
        ['web#1', 'Dark mode', 'https://github.com/acme/web/issues/1', 'github'],
        ['web#2', 'Password reset', 'https://github.com/acme/web/issues/2', 'github'],
      ],
    );
    assert.deepEqual(state.currentStoryDetails && { ...state.currentStoryDetails, refreshedAt: null }, {
      description: 'Make it **dark**.',
      issueType: null,
      status: 'Open',
      labels: ['ui'],
      assignee: 'Mona Lisa',
      refreshedAt: null,
    });
  });
});

/** A planning session with these issues imported, the first being estimated, with a deck of numbers and a size (and "?"). */
async function sessionWith(call: Visitor, issueIds: string[]) {
  const cards = ['3', '5', '8', 'M'];
  const id = (await call('POST', '/api/planning/sessions', { name: 'Sprint 12', cards })).json().id as string;
  const imported = await call('POST', `/api/planning/sessions/${id}/import`, { provider: 'github', issueIds });
  assert.ok(imported.statusCode < 300, imported.body);
  return `/api/planning/sessions/${id}`;
}
const storiesOf = async (call: Visitor, session: string) =>
  ((await call('GET', session)).json() as PlanningState).stories;

describe('estimates sent to GitHub', () => {
  test('without a project, as an estimate: N label that replaces the earlier one', async () => {
    const { issues, labels } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    await owner('PUT', '/api/trackers/github/write-back', { mode: 'manual' });
    const session = await sessionWith(owner, ['I_kwDOweb2', 'I_kwDOweb1']);

    await owner('POST', `${session}/estimate`, { value: '5' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 1, failed: 0 });
    assert.deepEqual(issues[1]!.labels, ['bug', 'estimate: 5']);
    // The label is made in the repository the first time it is needed.
    assert.ok(labels.includes('estimate: 5'));
    assert.ok((await storiesOf(owner, session))[0]!.estimateSentAt);

    // A label takes a size as well as a number.
    await owner('POST', `${session}/estimate`, { value: 'M' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 1, failed: 0 });
    assert.deepEqual(issues[0]!.labels, ['ui', 'estimate: M']);

    // The estimate label is the estimate's, not one of the story's labels, so editing those leaves it be.
    const story = (await storiesOf(owner, session))[0]!;
    assert.equal(story.estimateError, null);
    const details = (await owner('GET', `${session}/stories/${story.id}/labels`)).json();
    assert.deepEqual(details.labels, ['bug', 'ui']);
  });

  test("with a project's number field chosen, the field is set and the issue added to the project", async () => {
    const { fieldWrites, issues, projectItems } = pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    await owner('PUT', '/api/trackers/github/write-back', { mode: 'manual' });

    // Only open projects' number fields can be chosen.
    const fields = (await owner('GET', '/api/trackers/github/estimate-fields')).json();
    const points = { projectId: 'PVT_roadmap', projectTitle: 'Roadmap', fieldId: 'PVTF_points', fieldName: 'Points' };
    assert.deepEqual(fields, [points]);
    assert.equal((await member('GET', '/api/trackers/github/estimate-fields')).statusCode, 403);
    assert.equal((await member('PUT', '/api/trackers/github/estimate-field', { field: { projectId: 'PVT_roadmap', fieldId: 'PVTF_points' } })).statusCode, 403);
    const unknown = await owner('PUT', '/api/trackers/github/estimate-field', { field: { projectId: 'PVT_old', fieldId: 'PVTF_size' } });
    assert.equal(unknown.statusCode, 400);
    const chosen = await owner('PUT', '/api/trackers/github/estimate-field', { field: { projectId: 'PVT_roadmap', fieldId: 'PVTF_points' } });
    assert.deepEqual(chosen.json(), { estimateField: points });
    assert.deepEqual((await owner('GET', '/api/trackers/write-back')).json()[0].estimateField, points);

    const session = await sessionWith(owner, ['I_kwDOweb2', 'I_kwDOweb6']);
    await owner('POST', `${session}/estimate`, { value: '8' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 1, failed: 0 });
    const item = projectItems.get('I_kwDOweb2')!.item;
    assert.deepEqual(fieldWrites, [{ project: 'PVT_roadmap', item, field: 'PVTF_points', value: 8 }]);
    // The labels are left alone.
    assert.deepEqual(issues[1]!.labels, ['bug', 'estimate: 3']);

    // A number field takes numbers only.
    await owner('POST', `${session}/estimate`, { value: 'M' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 0, failed: 1 });
    assert.match((await storiesOf(owner, session))[1]!.estimateError!, /Points in Roadmap is a number, so M cannot be stored on web#6/);
    assert.equal(fieldWrites.length, 1);

    // Back to labels.
    assert.deepEqual((await owner('PUT', '/api/trackers/github/estimate-field', { field: null })).json(), { estimateField: null });
  });

  test('connecting another GitHub account asks for the number field again; the same account keeps it', async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const field = { projectId: 'PVT_roadmap', fieldId: 'PVTF_points' };
    await owner('PUT', '/api/trackers/github/estimate-field', { field });
    await connect(owner);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].estimateField.fieldName, 'Points');
    // The app, installed on acme, is another account than the token's octocat.
    await installApp(owner);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].estimateField, null);
  });

  test("a project field cannot be chosen without access to the account's projects", async () => {
    const { settings } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    settings.noProjectsAccess = true;
    const refused = await owner('GET', '/api/trackers/github/estimate-fields');
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().message, /does not let this connection read projects/);
  });
});

const syncOf = async (call: Visitor, story: string) => (await call('GET', `${story}/tracker`)).json() as StorySync;
const sendStory = async (call: Visitor, story: string) => {
  const response = await call('POST', `${story}/send`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as StorySync;
};

describe('story edits sent to GitHub', () => {
  test('the title, the Markdown body and the labels are sent, and labels must be the repository’s', async () => {
    const { calls, issues } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const session = await sessionWith(owner, ['I_kwDOweb1']);
    const story = `${session}/stories/${(await storiesOf(owner, session))[0]!.id}`;

    await owner('POST', `${story}/title`, { title: 'Dark mode everywhere' });
    await owner('POST', `${story}/description`, { description: 'Make it **dark**, and the emails too.' });
    await owner('POST', `${story}/labels`, { labels: ['bug'] });
    assert.deepEqual((await syncOf(owner, story)).unsent, ['title', 'description', 'labels']);

    const sent = await sendStory(owner, story);
    assert.equal(sent.error, null);
    assert.deepEqual(sent.unsent, []);
    const update = calls.find((call) => call.body?.query?.startsWith('\n  mutation updateIssue'))!;
    assert.deepEqual(update.body.variables.input, {
      id: 'I_kwDOweb1',
      title: 'Dark mode everywhere',
      body: 'Make it **dark**, and the emails too.',
    });
    assert.deepEqual(
      { title: issues[0]!.title, body: issues[0]!.body, labels: issues[0]!.labels },
      { title: 'Dark mode everywhere', body: 'Make it **dark**, and the emails too.', labels: ['bug'] },
    );

    // A label the repository does not have is refused, and nothing is written.
    await owner('POST', `${story}/labels`, { labels: ['bug', 'nonsense'] });
    const refused = await sendStory(owner, story);
    assert.match(refused.error!, /acme\/web has no label "nonsense"/);
    assert.deepEqual(issues[0]!.labels, ['bug']);
  });

  test('a change made in GitHub since is not written over', async () => {
    const { issues } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const session = await sessionWith(owner, ['I_kwDOweb1']);
    const story = `${session}/stories/${(await storiesOf(owner, session))[0]!.id}`;
    issues[0]!.title = 'Dark theme';
    await owner('POST', `${story}/title`, { title: 'Dark mode everywhere' });
    assert.match((await sendStory(owner, story)).error!, /web#1 has changed in GitHub since it was last read here: its title/);
    assert.equal(issues[0]!.title, 'Dark theme');
  });

  test("refinement notes are a comment, changed in place when sent again; the criteria are the body's checklist", async () => {
    const { comments, issues } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const meeting = `/api/refinements/${(await owner('POST', '/api/refinements', { name: 'Backlog refinement' })).json().id}`;
    assert.equal((await owner('POST', `${meeting}/import`, { provider: 'github', issueIds: ['I_kwDOweb1'] })).statusCode, 204);
    const state = (await owner('GET', meeting)).json() as RefinementState;
    const story = `${meeting}/stories/${state.stories[0]!.id}`;

    await owner('POST', `${story}/criteria`, { text: 'Works at night' });
    await owner('POST', `${story}/notes`, { notes: 'Check the contrast.' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(issues[0]!.body, 'Make it **dark**.\n\n## Acceptance criteria\n\n- [ ] Works at night');
    assert.deepEqual([...comments.values()], [
      { issue: 'I_kwDOweb1', body: '**Refinement notes: Backlog refinement**\n\nCheck the contrast.' },
    ]);

    await owner('POST', `${story}/notes`, { notes: 'Check the contrast, twice.' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(comments.size, 1);
    assert.match([...comments.values()][0]!.body, /twice/);
  });

  test('a typed-in story is created in the repository, with its labels, and linked to its issue', async () => {
    const { issues } = pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const session = `/api/planning/sessions/${id}`;
    await owner('POST', `${session}/stories`, { title: 'Offline mode', description: 'Works on a **train**.' });
    const story = `${session}/stories/${(await storiesOf(owner, session))[0]!.id}`;
    await owner('POST', `${story}/labels`, { labels: ['UI'] });

    // A GitHub repository needs no issue type.
    const created = await owner('POST', `${story}/create-issue`, { provider: 'github', projectId: 'acme/web' });
    assert.equal(created.statusCode, 200, created.body);
    const made = issues.at(-1)!;
    assert.deepEqual({ title: made.title, body: made.body, labels: made.labels }, {
      title: 'Offline mode',
      body: 'Works on a **train**.',
      labels: ['ui'],
    });
    const [linked] = await storiesOf(owner, session);
    assert.deepEqual(
      { source: linked!.source, key: linked!.externalKey, url: linked!.externalUrl },
      { source: 'github', key: `web#${made.number}`, url: `https://github.com/acme/web/issues/${made.number}` },
    );
  });

  test("a typed-in story's labels are the repository's", async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const session = `/api/planning/sessions/${id}`;
    await owner('POST', `${session}/stories`, { title: 'Offline mode' });
    const story = `${session}/stories/${(await storiesOf(owner, session))[0]!.id}`;
    const nowhere = await owner('GET', `${story}/labels?provider=github`);
    assert.equal(nowhere.statusCode, 409);
    assert.match(nowhere.json().message, /Choose a GitHub repository first/);
    assert.deepEqual((await owner('GET', `${story}/labels?provider=github&project=acme/web`)).json(), {
      provider: 'github',
      labels: ['bug', 'ui'],
      freeText: false,
    });
  });
});

describe('retrospective action items sent to GitHub', () => {
  test('each is a new issue in the chosen repository, assigned to its owner when GitHub knows their address', async () => {
    const { issues } = pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    const base = '/api/retrospectives';
    const id = (await owner('POST', base, { name: 'Sprint 12' })).json().id as string;
    for (const from of ['write', 'group', 'vote']) {
      assert.equal((await owner('POST', `${base}/${id}/next`, { from })).statusCode, 204);
    }
    const memberId = (await member('GET', '/api/auth/get-session')).json().user.id as string;
    await owner('POST', `${base}/${id}/actions`, { title: 'Fix the flaky build', ownerId: memberId });
    await owner('POST', `${base}/${id}/actions`, { title: 'Write it down' });

    assert.deepEqual((await owner('GET', `${base}/send/github/projects`)).json(), [{ id: 'acme/web', name: 'acme/web' }]);
    assert.equal(
      (await owner('POST', `${base}/${id}/send-destination`, {
        provider: 'github',
        destination: { projectId: 'acme/web', projectName: 'acme/web' },
      })).statusCode,
      204,
    );
    const sent = await owner('POST', `${base}/${id}/send-all`, { provider: 'github' });
    assert.ok(sent.statusCode < 300, sent.body);

    const made = issues.slice(-2);
    assert.deepEqual(
      made.map((entry) => [entry.title, entry.assignees]),
      [
        ['Fix the flaky build', ['mona']],
        ['Write it down', []],
      ],
    );
    assert.match(made[0]!.body!, /^From the retrospective \[Sprint 12\]\(http.+\)\.$/);
    const state = (await owner('GET', `${base}/${id}`)).json() as RetrospectiveState;
    assert.deepEqual(
      state.actions.map((action) => action.sent?.key).sort(),
      made.map((entry) => `web#${entry.number}`).sort(),
    );
  });
});

describe('stand-ups with GitHub', () => {
  test("each person's open issues: in a project's In Progress status, or on no project board at all", async () => {
    pretendGitHub();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    const userIdOf = async (call: Visitor) => (await call('GET', '/api/auth/get-session')).json().user.id as string;
    const [ownerId, memberId] = [await userIdOf(owner), await userIdOf(member)];
    // The owner's address is not public on GitHub, but their account is linked to GitHub's user 777.
    await db.execute(
      sql`insert into accounts (account_id, provider_id, user_id, updated_at) values ('777', 'github', ${ownerId}, now())`,
    );

    const id = (await owner('POST', '/api/standups', { name: 'Daily' })).json().id as string;
    const state = (await owner('GET', `/api/standups/${id}/issues`)).json();
    const issuesFor = (userId: string) =>
      state.people.find((person: { userId: string }) => person.userId === userId).issues.map((issue: { key: string }) => issue.key);
    assert.deepEqual(state.problems, []);
    // web#5 is on the board, in Todo.
    // Most recently updated first.
    assert.deepEqual(issuesFor(memberId), ['web#6', 'web#1']);
    assert.deepEqual(issuesFor(ownerId), ['web#7']);

    // One of them can be ticked to mention.
    const day = standupDayOf(new Date());
    const ticked = await member('POST', `/api/standups/${id}/issues`, { day, provider: 'github', issueId: 'I_kwDOweb1', picked: true });
    assert.equal(ticked.statusCode, 204, ticked.body);
    const notMine = await member('POST', `/api/standups/${id}/issues`, { day, provider: 'github', issueId: 'I_kwDOweb7', picked: true });
    assert.equal(notMine.statusCode, 404);
  });

  test('a repository limits them, nobody GitHub knows has none, and without projects open and assigned is enough', async () => {
    const { settings } = pretendGitHub();
    const github = githubTracker({ token: TOKEN });
    assert.deepEqual(keys(await github.listInProgressFor('member@example.com', 'acme/web')), ['web#6', 'web#1']);
    assert.deepEqual(await github.listInProgressFor('member@example.com', 'acme/other'), []);
    assert.deepEqual(await github.listInProgressFor('nobody@example.com', null), []);
    assert.deepEqual(keys(await github.listInProgressFor('nobody@example.com', null, '777')), ['web#7']);
    await assert.rejects(github.listInProgressFor('member@example.com', 'not a repository'), TrackerError);
    settings.noProjectsAccess = true;
    assert.deepEqual(keys(await github.listInProgressFor('member@example.com', null)), ['web#6', 'web#5', 'web#1']);
  });
});

describe('capacity planning with GitHub', () => {
  test("a repository's milestones are its sprints, and velocity is the points closed in the last ones", async () => {
    const { issues, milestones } = pretendGitHub();
    milestones.push(
      { number: 3, title: 'Sprint 10', due_on: '2026-11-01T00:00:00Z', state: 'closed' },
      { number: 4, title: 'Sprint 11', due_on: '2026-11-15T00:00:00Z', state: 'closed' },
    );
    const closed = (number: number, title: string, extra: Partial<(typeof issues)[number]>) =>
      issues.push({ ...issues[0]!, node: `I_kwDOweb${number}`, number, title, body: null, state: 'closed', labels: [], assignees: [], ...extra });
    closed(8, 'Login page', { labels: ['estimate: 5'], milestone: 4 });
    // Closed as not planned is not work done.
    closed(9, "Won't do", { labels: ['estimate: 8'], milestone: 4, stateReason: 'NOT_PLANNED' });
    closed(10, 'Sign-up', { labels: ['estimate: 2', 'ui'], milestone: 3 });

    const github = githubTracker({ token: TOKEN });
    // The open milestone due soonest is the current one. A milestone has no
    // start, and a plan needs both dates, so they are typed in.
    assert.deepEqual(await github.listSprints({ projectId: 'acme/web' }), {
      kind: 'sprints',
      provider: 'github',
      boardId: null,
      sprints: [
        { id: 'MI_kwDOweb1', name: 'Sprint 12', state: 'active', startDate: null, endDate: null },
        { id: 'MI_kwDOweb2', name: 'Sprint 13', state: 'future', startDate: null, endDate: null },
      ],
    });
    assert.deepEqual(await github.closedSprintVelocity({ projectId: 'acme/web' }, 3), [
      { id: 'MI_kwDOweb4', name: 'Sprint 11', points: 5 },
      { id: 'MI_kwDOweb3', name: 'Sprint 10', points: 2 },
    ]);
    // web#1 is in Sprint 12, with no estimate label.
    assert.deepEqual(await github.sprintPoints('MI_kwDOweb1'), { points: 0, issues: 1, unestimated: 1 });
    await github.addToSprint('MI_kwDOweb1', ['I_kwDOweb2', 'I_kwDOweb1']);
    assert.equal(issues[1]!.milestone, 1);
    assert.deepEqual(await github.sprintPoints('MI_kwDOweb1'), { points: 3, issues: 2, unestimated: 1 });
    await assert.rejects(github.sprintPoints('MI_kwDOgone'), /That milestone no longer exists in GitHub/);
    await assert.rejects(github.listSprints({ projectId: 'acme/secret' }), /GitHub could not find acme\/secret/);
  });

  test("with a project's number field chosen for estimates, the points are read from it", async () => {
    const { fieldWrites } = pretendGitHub();
    const points = { projectId: 'PVT_roadmap', projectTitle: 'Roadmap', fieldId: 'PVTF_points', fieldName: 'Points' };
    fieldWrites.push({ project: 'PVT_roadmap', item: 'PVTI_1', field: 'PVTF_points', value: 13 });
    const github = githubTracker({ token: TOKEN, estimateField: points });
    assert.deepEqual(await github.sprintPoints('MI_kwDOweb1'), { points: 13, issues: 1, unestimated: 0 });
  });

  test("a team's GitHub repository is where its plans read milestones from", async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    // Without a GitHub default, a team's plans are not read from GitHub.
    assert.deepEqual((await owner('GET', `/api/capacity/trackers?team=${team}`)).json(), []);
    const saved = await owner('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: { projectId: 'acme/web', projectName: 'acme/web' },
      azure: null,
    });
    assert.equal(saved.statusCode, 204, saved.body);
    assert.deepEqual((await owner('GET', `/api/capacity/trackers?team=${team}`)).json(), [
      { provider: 'github', name: 'GitHub', projectName: 'acme/web' },
    ]);
    const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=github`)).json();
    assert.deepEqual(listing.sprints.map((sprint: { name: string }) => sprint.name), ['Sprint 12', 'Sprint 13']);
    const sprint = { kind: 'tracker', provider: 'github', sprintId: 'MI_kwDOweb1', boardId: 'x', name: 'Sprint 12', startDate: null, endDate: null };
    assert.equal((await owner('POST', '/api/capacity/plans', { teamId: team, sprint })).statusCode, 400);
    const opened = await owner('POST', '/api/capacity/plans', { teamId: team, sprint: { ...sprint, boardId: null } });
    assert.equal(opened.statusCode, 200, opened.body);

    // A repository the connection cannot see cannot be the team's.
    const unknown = await owner('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: { projectId: 'acme/secret', projectName: 'acme/secret' },
      azure: null,
    });
    assert.equal(unknown.statusCode, 400);
    assert.match(unknown.json().message, /That repository does not exist in GitHub/);
  });
});

describe('the limit on asking trackers', () => {
  test('GitHub requests count towards it, as Jira and Linear ones do', async () => {
    pretendGitHub();
    const { buildApp } = await import('./app.ts');
    const { createAuth } = await import('./auth.ts');
    const app = await buildApp(createAuth({ multiTenant: true, limits: { rateLimits: true, trackerRequests: 3 } }), {
      logger: false,
    });
    try {
      const ada = visitor(app);
      await signUp(ada, 'ada@example.com');
      await createOrganisation(ada, 'Ada');
      assert.equal((await connect(ada)).statusCode, 200);
      assert.equal((await ada('GET', '/api/trackers/github/projects')).statusCode, 200);
      assert.equal((await ada('GET', '/api/trackers/github/issues?project=acme/web')).statusCode, 200);
      assert.equal((await ada('GET', '/api/trackers/github/issue-filters?project=acme/web')).statusCode, 200);
      const refused = await ada('GET', '/api/trackers/github/estimate-fields');
      assert.equal(refused.statusCode, 429);
      assert.match(refused.json().message, /^Too many requests to the tracker\./);
    } finally {
      await app.close();
    }
  });
});

describe('the GitHub App settings', () => {
  test('a private key is read however it arrived: with line breaks, with \\n, or on one line', () => {
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    assert.equal(pemOf(pem), pem);
    assert.equal(pemOf(pem.replace(/\n/g, '\\n')), pem);
    assert.equal(pemOf(pem.replace(/\n/g, '')), pem);
    assert.equal(pemOf(pem.replace(/\n/g, ' ')), pem);
  });

  test("the instance settings show the app's callback address, and what the environment sets cannot be changed", async () => {
    pretendGitHub();
    const { owner } = await organisationWithMember(selfHosted);
    const view = (await owner('GET', '/api/instance/settings')).json();
    assert.deepEqual(view.redirectUrls.github, [`${config.PUBLIC_URL}/api/trackers/github/oauth/callback`]);
    assert.deepEqual(view.settings.GITHUB_APP_ID, { source: 'environment', value: APP_ID });
    assert.equal(view.settings.GITHUB_APP_PRIVATE_KEY.source, 'environment');
    assert.equal(view.settings.GITHUB_APP_PRIVATE_KEY.value, undefined);
    const changed = await owner('PUT', '/api/instance/settings', { values: { GITHUB_APP_SLUG: 'other' } });
    assert.equal(changed.statusCode, 400);
    assert.match(changed.json().message, /set by the server's environment/);
  });
});
