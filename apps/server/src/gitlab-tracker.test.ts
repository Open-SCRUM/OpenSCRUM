import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  standupDayOf,
  type PlanningState,
  type RefinementState,
  type RetrospectiveState,
  type StorySync,
} from '@openscrum/shared';

// Configure a GitLab OAuth application before server modules read config.
process.env.GITLAB_CLIENT_ID = 'gitlab-client-id';
process.env.GITLAB_CLIENT_SECRET = 'gitlab-client-secret';

const { createOrganisation, db, hosted, organisationWithMember, selfHosted, signUp, sql, visitor } = await import('./testing.ts');
const { config } = await import('./config.ts');
const { assertGitLabUrlAllowed, gitlabTracker, normaliseGitLabUrl } = await import('./trackers/gitlab.ts');
const { TrackerError } = await import('./trackers/tracker.ts');

const PAT = 'glpat-good-token';
const GROUP_TOKEN = 'glpat-group-token';
const READONLY_TOKEN = 'glpat-readonly-token';
const SELF_HOSTED_URL = 'https://git.example.com/gitlab';
const GITLAB_COM = 'https://gitlab.com';

const WEB_PROJECT_ID = 42;
const API_PROJECT_ID = 43;
const ARCHIVED_PROJECT_ID = 44;
const NO_ISSUES_PROJECT_ID = 45;
const GROUP_ID = 100;

type Call = { method: string; url: URL; headers: Record<string, string>; body: any };

type PretendIssue = {
  id: number;
  iid: number;
  project_id: number;
  project_path: string;
  title: string;
  description: string | null;
  state: 'opened' | 'closed';
  labels: string[];
  weight: number | null;
  milestone: { id: number; title: string } | null;
  iteration_id: number | null;
  assignees: { id: number; username: string; name: string }[];
  issue_type?: string;
  updated_at: string;
};

type PretendMilestone = {
  id: number;
  iid: number;
  project_id?: number;
  group_id?: number;
  title: string;
  state: 'active' | 'closed';
  start_date: string | null;
  due_date: string | null;
  updated_at: string;
};

type PretendIteration = {
  id: number;
  iid: number;
  group_id: number;
  title: string;
  state: number; // 1 = upcoming, 2 = current, 3 = closed
  start_date: string;
  due_date: string;
  updated_at: string;
};

/**
 * Replaces `globalThis.fetch` with a simulated GitLab REST + OAuth server.
 * Supports both GitLab.com and self-managed URLs (with subpath), plus toggling
 * Premium/Ultimate features (Weights and Iterations) vs. GitLab Free.
 */
function pretendGitLab(options: { host?: string; tier?: 'premium' | 'free' } = {}) {
  const baseUrl = options.host ?? GITLAB_COM;
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, '');
  const calls: Call[] = [];
  const revocations: string[] = [];

  const settings = {
    tier: options.tier ?? ('premium' as 'premium' | 'free'),
    rejectTokens: false,
  };

  let clock = Date.parse('2026-11-10T09:00:00Z');
  const now = () => new Date((clock += 60_000)).toISOString();
  let nextGlobalId = 5000;
  let nextNoteId = 700;

  const users = [
    { id: 10, username: 'ada', name: 'Ada Lovelace', email: 'owner@example.com', public_email: 'owner@example.com' },
    { id: 11, username: 'grace', name: 'Grace Hopper', email: 'member@example.com', public_email: 'member@example.com' },
    { id: 12, username: 'group_100_bot_abc', name: 'Group Bot', bot: true, email: 'bot@example.com' },
  ];

  const projects = [
    { id: WEB_PROJECT_ID, path_with_namespace: 'acme/web', archived: false, issues_enabled: true },
    { id: API_PROJECT_ID, path_with_namespace: 'acme/api', archived: false, issues_enabled: true },
    { id: ARCHIVED_PROJECT_ID, path_with_namespace: 'acme/old', archived: true, issues_enabled: true },
    { id: NO_ISSUES_PROJECT_ID, path_with_namespace: 'acme/docs', archived: false, issues_enabled: false },
  ];

  const groups = [{ id: GROUP_ID, full_path: 'acme', name: 'Acme' }];

  const projectLabels = new Map<number, { id: number; name: string; color: string }[]>([
    [
      WEB_PROJECT_ID,
      [
        { id: 1, name: 'bug', color: '#d9534f' },
        { id: 2, name: 'ui', color: '#428bca' },
        { id: 3, name: 'workflow::in dev', color: '#5cb85c' },
        { id: 4, name: 'workflow::ready for dev', color: '#f0ad4e' },
      ],
    ],
    [API_PROJECT_ID, [{ id: 5, name: 'backend', color: '#5bc0de' }]],
  ]);

  const milestones: PretendMilestone[] = [
    {
      id: 301,
      iid: 1,
      project_id: WEB_PROJECT_ID,
      title: 'v1.0',
      state: 'closed',
      start_date: '2026-10-01',
      due_date: '2026-10-14',
      updated_at: '2026-10-14T18:00:00Z',
    },
    {
      id: 302,
      iid: 2,
      project_id: WEB_PROJECT_ID,
      title: 'v1.1',
      state: 'closed',
      start_date: '2026-10-15',
      due_date: '2026-10-28',
      updated_at: '2026-10-28T18:00:00Z',
    },
    {
      id: 303,
      iid: 3,
      project_id: WEB_PROJECT_ID,
      title: 'v2.0',
      state: 'active',
      start_date: '2026-11-01',
      due_date: '2026-11-20',
      updated_at: '2026-11-01T09:00:00Z',
    },
    {
      id: 304,
      iid: 4,
      project_id: WEB_PROJECT_ID,
      title: 'v2.1',
      state: 'active',
      start_date: '2026-12-01',
      due_date: '2026-12-15',
      updated_at: '2026-11-01T09:00:00Z',
    },
  ];

  const iterations: PretendIteration[] = [
    { id: 601, iid: 1, group_id: GROUP_ID, title: 'Iter 1', state: 3, start_date: '2026-10-05', due_date: '2026-10-18', updated_at: '2026-10-18T18:00:00Z' },
    { id: 602, iid: 2, group_id: GROUP_ID, title: 'Iter 2', state: 3, start_date: '2026-10-19', due_date: '2026-11-01', updated_at: '2026-11-01T18:00:00Z' },
    { id: 603, iid: 3, group_id: GROUP_ID, title: 'Iter 3', state: 2, start_date: '2026-11-02', due_date: '2026-11-15', updated_at: '2026-11-02T09:00:00Z' },
    { id: 604, iid: 4, group_id: GROUP_ID, title: '', state: 1, start_date: '2026-11-16', due_date: '2026-11-29', updated_at: '2026-11-02T09:00:00Z' },
  ];

  const makeIssue = (
    projectId: number,
    projectPath: string,
    iid: number,
    title: string,
    extra: Partial<PretendIssue> = {},
  ): PretendIssue => ({
    id: ++nextGlobalId,
    iid,
    project_id: projectId,
    project_path: projectPath,
    title,
    description: null,
    state: 'opened',
    labels: [],
    weight: null,
    milestone: null,
    iteration_id: null,
    assignees: [],
    issue_type: 'issue',
    updated_at: now(),
    ...extra,
  });

  const issues: PretendIssue[] = [
    makeIssue(WEB_PROJECT_ID, 'acme/web', 1, 'Dark mode', {
      description: 'Make it **dark**.',
      labels: ['ui', 'workflow::in dev'],
      weight: 5,
      milestone: { id: 303, title: 'v2.0' },
      iteration_id: 603,
      assignees: [users[1]!],
    }),
    makeIssue(WEB_PROJECT_ID, 'acme/web', 2, 'Password reset', {
      labels: ['bug', 'estimate: 3'],
      milestone: { id: 303, title: 'v2.0' },
      iteration_id: 603,
      assignees: [users[1]!],
    }),
    makeIssue(WEB_PROJECT_ID, 'acme/web', 3, 'Queued task', {
      labels: ['ui', 'workflow::ready for dev'],
      assignees: [users[1]!],
    }),
    makeIssue(WEB_PROJECT_ID, 'acme/web', 4, 'Closed bug', {
      state: 'closed',
      labels: ['bug', 'estimate: 5'],
      weight: 5,
      milestone: { id: 302, title: 'v1.1' },
      iteration_id: 602,
    }),
    makeIssue(WEB_PROJECT_ID, 'acme/web', 5, 'Older completed feature', {
      state: 'closed',
      labels: ['ui', 'estimate: 8'],
      weight: 8,
      milestone: { id: 301, title: 'v1.0' },
      iteration_id: 601,
    }),
    makeIssue(API_PROJECT_ID, 'acme/api', 1, 'Rate limiting', {
      labels: ['backend'],
      assignees: [users[1]!],
    }),
  ];

  const notes = new Map<string, { id: number; body: string }[]>();

  const oauthTokens = new Map<string, { write: boolean; refreshToken: string }>();
  let tokenCounter = 0;

  const serialiseIssue = (each: PretendIssue) => ({
    id: each.id,
    iid: each.iid,
    project_id: each.project_id,
    title: each.title,
    description: each.description,
    state: each.state,
    labels: [...each.labels],
    ...(settings.tier === 'premium' ? { weight: each.weight } : {}),
    milestone: each.milestone,
    assignees: each.assignees,
    issue_type: each.issue_type,
    updated_at: each.updated_at,
    web_url: `${baseUrl}/${each.project_path}/-/issues/${each.iid}`,
    references: {
      short: `#${each.iid}`,
      relative: `#${each.iid}`,
      full: `${each.project_path}#${each.iid}`,
    },
  });

  const authOf = (headers: Record<string, string>) => {
    if (settings.rejectTokens) return null;
    const privateToken = headers['private-token'];
    if (privateToken === PAT) return { user: users[0]!, write: true };
    if (privateToken === GROUP_TOKEN) return { user: users[2]!, write: true };
    if (privateToken === READONLY_TOKEN) return { user: users[0]!, write: false };
    const auth = headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      const token = auth.slice('Bearer '.length);
      const granted = oauthTokens.get(token);
      if (granted) return { user: users[0]!, write: granted.write };
    }
    return null;
  };

  mock.method(globalThis, 'fetch', (async (input: URL | string | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? new URL(input.url) : new URL(String(input));
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const rawHeaders = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    const headers: Record<string, string> = {};
    rawHeaders.forEach((v, k) => (headers[k.toLowerCase()] = v));
    const rawBody = init.body ? String(init.body) : undefined;
    let body: any = rawBody;
    if (rawBody && headers['content-type']?.includes('application/json')) {
      body = JSON.parse(rawBody);
    } else if (rawBody && headers['content-type']?.includes('application/x-www-form-urlencoded')) {
      body = Object.fromEntries(new URLSearchParams(rawBody));
    }
    calls.push({ method, url, headers, body });

    if (url.origin !== base.origin || !url.pathname.startsWith(basePath)) {
      return new Response('Not found', { status: 404 });
    }
    const rel = url.pathname.slice(basePath.length);

    // ── OAuth endpoints ────────────────────────────────────────────────────
    if (rel === '/oauth/token' && method === 'POST') {
      if (body.client_id !== 'gitlab-client-id' || body.client_secret !== 'gitlab-client-secret') {
        return Response.json({ error: 'invalid_client' }, { status: 401 });
      }
      if (body.grant_type === 'authorization_code') {
        if (body.code === 'bad-code') return Response.json({ error: 'invalid_grant' }, { status: 400 });
        const write = body.code === 'write-code';
        const accessToken = `gl-oauth-access-${++tokenCounter}`;
        const refreshToken = `gl-oauth-refresh-${tokenCounter}`;
        oauthTokens.set(accessToken, { write, refreshToken });
        return Response.json({ access_token: accessToken, refresh_token: refreshToken, expires_in: 7200 });
      }
      if (body.grant_type === 'refresh_token') {
        const existing = [...oauthTokens.entries()].find(([, v]) => v.refreshToken === body.refresh_token);
        if (!existing) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        oauthTokens.delete(existing[0]);
        const accessToken = `gl-oauth-access-${++tokenCounter}`;
        const refreshToken = `gl-oauth-refresh-${tokenCounter}`;
        oauthTokens.set(accessToken, { write: existing[1].write, refreshToken });
        return Response.json({ access_token: accessToken, refresh_token: refreshToken, expires_in: 7200 });
      }
      return Response.json({ error: 'unsupported_grant_type' }, { status: 400 });
    }

    if (rel === '/oauth/revoke' && method === 'POST') {
      revocations.push(String(body.token ?? ''));
      for (const [k, v] of oauthTokens) {
        if (k === body.token || v.refreshToken === body.token) oauthTokens.delete(k);
      }
      return Response.json({});
    }

    // ── REST API v4 ────────────────────────────────────────────────────────
    if (!rel.startsWith('/api/v4/')) return Response.json({ message: 'Not Found' }, { status: 404 });
    const apiPath = rel.slice('/api/v4'.length);
    const session = authOf(headers);
    if (!session) return Response.json({ message: '401 Unauthorized' }, { status: 401 });

    // Current user
    if (apiPath === '/user' && method === 'GET') {
      return Response.json(session.user);
    }

    // Users search
    if (apiPath === '/users' && method === 'GET') {
      const search = (url.searchParams.get('search') ?? '').toLowerCase();
      const matched = users.filter(
        (u) =>
          u.email.toLowerCase().includes(search) ||
          (u.public_email?.toLowerCase().includes(search) ?? false) ||
          u.username.toLowerCase().includes(search),
      );
      return Response.json(matched);
    }

    // Projects list
    if (apiPath === '/projects' && method === 'GET') {
      const archived = url.searchParams.get('archived');
      const list = archived === 'false' ? projects.filter((p) => !p.archived) : projects;
      return Response.json(list);
    }

    // Groups list
    if (apiPath === '/groups' && method === 'GET') {
      return Response.json(groups);
    }

    const filterIssues = (pool: PretendIssue[]) => {
      const state = url.searchParams.get('state');
      const search = url.searchParams.get('search')?.toLowerCase();
      const milestone = url.searchParams.get('milestone');
      const iterationId = url.searchParams.get('iteration_id');
      const labelsParam = url.searchParams.get('labels');
      const assigneeId = url.searchParams.get('assignee_id');
      const iids = url.searchParams.getAll('iids[]').map(Number);

      return pool
        .filter((each) => !state || state === 'all' || each.state === state)
        .filter((each) => !search || each.title.toLowerCase().includes(search))
        .filter((each) => {
          if (!milestone) return true;
          if (milestone === 'None') return each.milestone === null;
          return each.milestone?.title === milestone;
        })
        .filter((each) => {
          if (!iterationId) return true;
          if (iterationId === 'None') return each.iteration_id === null;
          return each.iteration_id === Number(iterationId);
        })
        .filter((each) => !labelsParam || labelsParam.split(',').every((l) => each.labels.includes(l)))
        .filter((each) => !assigneeId || each.assignees.some((a) => a.id === Number(assigneeId)))
        .filter((each) => iids.length === 0 || iids.includes(each.iid))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .map(serialiseIssue);
    };

    // Global issues (stand-ups without team default)
    if (apiPath === '/issues' && method === 'GET') {
      return Response.json(filterIssues(issues));
    }

    // Group issues
    const groupIssues = /^\/groups\/(\d+)\/issues$/.exec(apiPath);
    if (groupIssues && method === 'GET') {
      if (Number(groupIssues[1]) !== GROUP_ID) return Response.json({ message: '404 Not Found' }, { status: 404 });
      return Response.json(filterIssues(issues));
    }

    // Group milestones
    const groupMilestones = /^\/groups\/(\d+)\/milestones$/.exec(apiPath);
    if (groupMilestones && method === 'GET') {
      const state = url.searchParams.get('state');
      return Response.json(milestones.filter((m) => !state || m.state === state));
    }

    // Group iterations
    const groupIterations = /^\/groups\/(\d+)\/iterations$/.exec(apiPath);
    if (groupIterations && method === 'GET') {
      if (settings.tier === 'free') return Response.json({ message: '403 Forbidden' }, { status: 403 });
      const state = url.searchParams.get('state');
      return Response.json(
        iterations.filter((it) => {
          if (!state || state === 'all') return true;
          if (state === 'opened') return it.state === 1 || it.state === 2;
          if (state === 'closed') return it.state === 3;
          return true;
        }),
      );
    }

    // Group labels
    const groupLabels = /^\/groups\/(\d+)\/labels$/.exec(apiPath);
    if (groupLabels && method === 'GET') {
      return Response.json([...(projectLabels.get(WEB_PROJECT_ID) ?? []), ...(projectLabels.get(API_PROJECT_ID) ?? [])]);
    }

    // Project milestones
    const projMilestones = /^\/projects\/(\d+)\/milestones$/.exec(apiPath);
    if (projMilestones && method === 'GET') {
      const pid = Number(projMilestones[1]);
      if (!projects.some((p) => p.id === pid)) return Response.json({ message: '404 Not Found' }, { status: 404 });
      const state = url.searchParams.get('state');
      return Response.json(milestones.filter((m) => m.project_id === pid && (!state || m.state === state)));
    }

    // Project iterations
    const projIterations = /^\/projects\/(\d+)\/iterations$/.exec(apiPath);
    if (projIterations && method === 'GET') {
      if (settings.tier === 'free') return Response.json({ message: '403 Forbidden' }, { status: 403 });
      const state = url.searchParams.get('state');
      return Response.json(
        iterations.filter((it) => {
          if (!state || state === 'all') return true;
          if (state === 'opened') return it.state === 1 || it.state === 2;
          if (state === 'closed') return it.state === 3;
          return true;
        }),
      );
    }

    // Project labels list / create / show
    const projLabels = /^\/projects\/(\d+)\/labels$/.exec(apiPath);
    if (projLabels) {
      const pid = Number(projLabels[1]);
      if (!projects.some((p) => p.id === pid)) return Response.json({ message: '404 Not Found' }, { status: 404 });
      const list = projectLabels.get(pid) ?? [];
      if (method === 'GET') return Response.json(list);
      if (method === 'POST') {
        if (!session.write) return Response.json({ message: '403 Forbidden' }, { status: 403 });
        if (list.some((l) => l.name === body.name)) return Response.json({ message: 'Label already exists' }, { status: 409 });
        const created = { id: list.length + 100, name: body.name, color: body.color };
        list.push(created);
        projectLabels.set(pid, list);
        return Response.json(created, { status: 201 });
      }
    }

    const projLabelShow = /^\/projects\/(\d+)\/labels\/(.+)$/.exec(apiPath);
    if (projLabelShow && method === 'GET') {
      const pid = Number(projLabelShow[1]);
      const name = decodeURIComponent(projLabelShow[2]!);
      const found = (projectLabels.get(pid) ?? []).find((l) => l.name === name);
      if (!found) return Response.json({ message: '404 Label Not Found' }, { status: 404 });
      return Response.json(found);
    }

    // Project issues list / create
    const projIssues = /^\/projects\/(\d+)\/issues$/.exec(apiPath);
    if (projIssues) {
      const pid = Number(projIssues[1]);
      const project = projects.find((p) => p.id === pid);
      if (!project) return Response.json({ message: '404 Project Not Found' }, { status: 404 });
      if (method === 'GET') {
        return Response.json(filterIssues(issues.filter((i) => i.project_id === pid)));
      }
      if (method === 'POST') {
        if (!session.write) return Response.json({ message: '403 Forbidden' }, { status: 403 });
        const nextIid = Math.max(0, ...issues.filter((i) => i.project_id === pid).map((i) => i.iid)) + 1;
        const assigneeIds: number[] = Array.isArray(body.assignee_ids) ? body.assignee_ids : [];
        const created = makeIssue(pid, project.path_with_namespace, nextIid, body.title, {
          description: body.description ?? null,
          labels: body.labels ? String(body.labels).split(',').filter(Boolean) : [],
          assignees: users.filter((u) => assigneeIds.includes(u.id)),
        });
        issues.push(created);
        return Response.json(serialiseIssue(created), { status: 201 });
      }
    }

    // Single project issue show / edit
    const singleIssue = /^\/projects\/(\d+)\/issues\/(\d+)$/.exec(apiPath);
    if (singleIssue) {
      const pid = Number(singleIssue[1]);
      const iid = Number(singleIssue[2]);
      const issue = issues.find((i) => i.project_id === pid && i.iid === iid);
      if (!issue) return Response.json({ message: '404 Issue Not Found' }, { status: 404 });
      if (method === 'GET') return Response.json(serialiseIssue(issue));
      if (method === 'PUT') {
        if (!session.write) return Response.json({ message: '403 Forbidden' }, { status: 403 });
        if (body.title !== undefined) issue.title = body.title;
        if (body.description !== undefined) issue.description = body.description;
        if (body.add_labels) {
          for (const l of String(body.add_labels).split(',').filter(Boolean)) {
            if (!issue.labels.includes(l)) issue.labels.push(l);
          }
        }
        if (body.remove_labels) {
          const removing = new Set(String(body.remove_labels).split(',').filter(Boolean));
          issue.labels = issue.labels.filter((l) => !removing.has(l));
        }
        if (body.weight !== undefined && settings.tier === 'premium') {
          issue.weight = body.weight;
        }
        if (body.milestone_id !== undefined) {
          const ms = milestones.find((m) => m.id === Number(body.milestone_id));
          if (!ms) return Response.json({ message: 'Milestone not found' }, { status: 404 });
          issue.milestone = { id: ms.id, title: ms.title };
        }
        issue.updated_at = now();
        return Response.json(serialiseIssue(issue));
      }
    }

    // Issue notes create / edit
    const issueNotes = /^\/projects\/(\d+)\/issues\/(\d+)\/notes$/.exec(apiPath);
    if (issueNotes && method === 'POST') {
      if (!session.write) return Response.json({ message: '403 Forbidden' }, { status: 403 });
      const pid = Number(issueNotes[1]);
      const iid = Number(issueNotes[2]);
      const issue = issues.find((i) => i.project_id === pid && i.iid === iid);
      if (!issue) return Response.json({ message: '404 Issue Not Found' }, { status: 404 });
      const text = String(body.body ?? '');
      // Handle GitLab quick action for assigning an iteration.
      const iterAction = /^\/iteration \*iteration:(\d+)$/.exec(text.trim());
      if (iterAction) {
        issue.iteration_id = Number(iterAction[1]);
        issue.updated_at = now();
      }
      const key = `${pid}:${iid}`;
      const list = notes.get(key) ?? [];
      const created = { id: ++nextNoteId, body: text };
      list.push(created);
      notes.set(key, list);
      return Response.json(created, { status: 201 });
    }

    const editNote = /^\/projects\/(\d+)\/issues\/(\d+)\/notes\/(\d+)$/.exec(apiPath);
    if (editNote && method === 'PUT') {
      if (!session.write) return Response.json({ message: '403 Forbidden' }, { status: 403 });
      const key = `${editNote[1]}:${editNote[2]}`;
      const noteId = Number(editNote[3]);
      const list = notes.get(key) ?? [];
      const existing = list.find((n) => n.id === noteId);
      if (!existing) return Response.json({ message: '404 Note Not Found' }, { status: 404 });
      existing.body = String(body.body ?? '');
      return Response.json(existing);
    }

    return Response.json({ message: `Unhandled ${method} ${apiPath}` }, { status: 404 });
  }) as typeof fetch);

  return { calls, issues, notes, revocations, settings, milestones, iterations, projectLabels };
}

const storedConnection = async () =>
  (await db.execute(sql`select * from tracker_connections where provider = 'gitlab'`))[0] as Record<string, any> | undefined;

afterEach(() => mock.restoreAll());

describe('GitLab URL normalisation and SSRF protection', () => {
  test('normalises gitlab.com default, bare hosts and subpaths, and rejects unsafe URLs', () => {
    assert.equal(normaliseGitLabUrl(undefined), 'https://gitlab.com');
    assert.equal(normaliseGitLabUrl('   '), 'https://gitlab.com');
    assert.equal(normaliseGitLabUrl('gitlab.com'), 'https://gitlab.com');
    assert.equal(normaliseGitLabUrl('https://gitlab.example.com/'), 'https://gitlab.example.com');
    assert.equal(normaliseGitLabUrl('https://git.example.com/gitlab///'), 'https://git.example.com/gitlab');

    assert.equal(normaliseGitLabUrl('http://gitlab.example.com'), undefined);
    assert.equal(normaliseGitLabUrl('https://user:pass@gitlab.example.com'), undefined);
    assert.equal(normaliseGitLabUrl('https://gitlab.example.com?foo=bar'), undefined);
    assert.equal(normaliseGitLabUrl('https://gitlab.example.com#frag'), undefined);
    assert.equal(normaliseGitLabUrl('not a url :::'), undefined);
  });

  test('blocks localhost, private IP ranges and private DNS records in hosted (MULTI_TENANT=true) mode', async () => {
    assert.equal(await assertGitLabUrlAllowed('https://gitlab.com', { multiTenant: true }), 'https://gitlab.com');
    assert.equal(
      await assertGitLabUrlAllowed('https://gitlab.public.example', {
        multiTenant: true,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
      'https://gitlab.public.example',
    );

    const blocked = [
      'https://localhost',
      'https://sub.localhost',
      'https://127.0.0.1',
      'https://10.0.0.5',
      'https://169.254.169.254',
      'https://172.16.0.1',
      'https://192.168.1.20',
      'https://[::1]',
      'https://[fc00::1]',
    ];
    for (const url of blocked) {
      await assert.rejects(
        () => assertGitLabUrlAllowed(url, { multiTenant: true }),
        (error: unknown) => error instanceof TrackerError && error.kind === 'invalid',
        `Expected ${url} to be blocked in hosted mode`,
      );
    }

    // Hostname whose DNS resolves to a private address (including mixed public + private) is refused.
    await assert.rejects(
      () =>
        assertGitLabUrlAllowed('https://internal.corp.example', {
          multiTenant: true,
          lookup: async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '10.1.2.3', family: 4 },
          ],
        }),
      (error: unknown) => error instanceof TrackerError && error.kind === 'invalid',
    );

    // Self-hosted (multiTenant: false) permits internal HTTPS GitLab servers.
    assert.equal(
      await assertGitLabUrlAllowed('https://10.0.0.5/gitlab', { multiTenant: false }),
      'https://10.0.0.5/gitlab',
    );
  });
});

describe('GitLab connection (PAT, group token, self-managed and OAuth)', () => {
  test('connects GitLab.com with a PAT, encrypts token at rest, and disconnects cleanly', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    pretendGitLab();

    const connected = await owner('PUT', '/api/trackers/gitlab', { token: PAT });
    assert.equal(connected.statusCode, 200);
    assert.deepEqual(connected.json(), { provider: 'gitlab', label: 'ada' });
    assert.deepEqual((await member('GET', '/api/trackers')).json(), [{ provider: 'gitlab', label: 'ada' }]);

    const row = await storedConnection();
    assert.ok(row);
    assert.equal(row.site_url, GITLAB_COM);
    assert.equal(row.method, 'token');
    assert.notEqual(row.encrypted_token, PAT);
    assert.ok(!String(row.encrypted_token).includes(PAT));

    assert.equal((await owner('DELETE', '/api/trackers/gitlab')).statusCode, 204);
    assert.deepEqual((await member('GET', '/api/trackers')).json(), []);
  });

  test('connects a self-managed GitLab server (with subpath) using a group access token', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    pretendGitLab({ host: SELF_HOSTED_URL });

    const connected = await owner('PUT', '/api/trackers/gitlab', {
      siteUrl: `${SELF_HOSTED_URL}/`,
      token: GROUP_TOKEN,
    });
    assert.equal(connected.statusCode, 200);
    assert.deepEqual(connected.json(), { provider: 'gitlab', label: 'acme (git.example.com)' });

    const row = await storedConnection();
    assert.equal(row?.site_url, SELF_HOSTED_URL);
  });

  test('refuses private self-managed GitLab URLs in hosted (MULTI_TENANT=true) mode', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Hosted Org');

    const previous = config.MULTI_TENANT;
    config.MULTI_TENANT = true;
    try {
      const blocked = await owner('PUT', '/api/trackers/gitlab', {
        siteUrl: 'https://169.254.169.254',
        token: PAT,
      });
      assert.equal(blocked.statusCode, 400);
      assert.match(blocked.json().message, /private network/i);
    } finally {
      config.MULTI_TENANT = previous;
    }
  });

  test('connects with OAuth (read-only then write), refreshes expiring token, and revokes on disconnect', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const gl = pretendGitLab();

    const options = (await owner('GET', '/api/trackers/options')).json();
    assert.ok((options.oauth as string[]).includes('gitlab'));

    // Read-only OAuth flow (`read_api`).
    const start = await owner('POST', '/api/trackers/gitlab/oauth', {});
    assert.equal(start.statusCode, 200);
    const authUrl = new URL(start.json().url);
    assert.equal(authUrl.origin, GITLAB_COM);
    assert.equal(authUrl.pathname, '/oauth/authorize');
    assert.equal(authUrl.searchParams.get('scope'), 'read_api');
    const state = authUrl.searchParams.get('state')!;

    const callback = await owner('GET', `/api/trackers/gitlab/oauth/callback?code=read-code&state=${encodeURIComponent(state)}`);
    assert.equal(callback.statusCode, 302);
    assert.match(String(callback.headers.location), /tracker=connected&provider=gitlab/);

    // Read-only OAuth cannot turn on estimate write-back.
    const wb = (await owner('GET', '/api/trackers/write-back')).json();
    assert.deepEqual(wb, [{ provider: 'gitlab', method: 'oauth', mode: 'off', canWrite: false }]);
    assert.equal((await owner('PUT', '/api/trackers/gitlab/write-back', { mode: 'manual' })).statusCode, 409);

    // Reconnect with write access (`api`).
    const startWrite = await owner('POST', '/api/trackers/gitlab/oauth', { write: true });
    const writeUrl = new URL(startWrite.json().url);
    assert.equal(writeUrl.searchParams.get('scope'), 'api');
    const writeState = writeUrl.searchParams.get('state')!;
    const cbWrite = await owner('GET', `/api/trackers/gitlab/oauth/callback?code=write-code&state=${encodeURIComponent(writeState)}`);
    assert.equal(cbWrite.statusCode, 302);
    assert.match(String(cbWrite.headers.location), /tracker=connected/);

    assert.equal((await owner('PUT', '/api/trackers/gitlab/write-back', { mode: 'manual' })).statusCode, 200);

    // Force expiry so next API call triggers OAuth refresh.
    await db.execute(sql`update tracker_connections set expires_at = now() + interval '1 minute' where provider = 'gitlab'`);
    const projects = await owner('GET', '/api/trackers/gitlab/projects');
    assert.equal(projects.statusCode, 200);
    assert.ok(gl.calls.some((c) => c.url.pathname === '/oauth/token' && c.body.grant_type === 'refresh_token'));

    // Disconnect revokes the OAuth grant at GitLab.
    assert.equal((await owner('DELETE', '/api/trackers/gitlab')).statusCode, 204);
    assert.ok(gl.revocations.length > 0);
  });
});

describe('GitLab issue listing, filtering, importing and editing', () => {
  test('lists projects and groups, filters by group, project, milestone, iteration, label, state and search', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const gl = pretendGitLab({ tier: 'premium' });
    await owner('PUT', '/api/trackers/gitlab', { token: PAT });

    // Only non-archived projects with issues enabled are listed.
    const projects = (await member('GET', '/api/trackers/gitlab/projects')).json();
    assert.deepEqual(projects, [
      { id: String(API_PROJECT_ID), name: 'acme/api' },
      { id: String(WEB_PROJECT_ID), name: 'acme/web' },
    ]);

    const groups = (await member('GET', '/api/trackers/gitlab/groups')).json();
    assert.deepEqual(groups, [{ id: `group:${GROUP_ID}`, name: 'acme' }]);

    // Filter options on Premium include milestones, iterations and labels (excluding estimate:* labels).
    const filters = (await member('GET', `/api/trackers/gitlab/issue-filters?project=${WEB_PROJECT_ID}`)).json();
    assert.deepEqual(
      filters.milestones.map((m: { name: string }) => m.name),
      ['v2.0', 'v2.1'],
    );
    assert.equal(filters.iterations.length, 2);
    assert.ok(filters.labels.includes('ui'));
    assert.ok(!filters.labels.some((l: string) => l.startsWith('estimate:')));

    // Filter by group returns open issues across both acme/web and acme/api.
    const groupIssues = (await member('GET', `/api/trackers/gitlab/issues?project=group:${GROUP_ID}`)).json();
    assert.ok(groupIssues.some((i: { key: string }) => i.key === 'web#1'));
    assert.ok(groupIssues.some((i: { key: string }) => i.key === 'api#1'));

    // Filter by milestone, iteration, label, state and search.
    const byMilestone = (await member('GET', `/api/trackers/gitlab/issues?project=${WEB_PROJECT_ID}&sprint=v2.0`)).json();
    assert.deepEqual(byMilestone.map((i: { key: string }) => i.key).sort(), ['web#1', 'web#2']);

    const byIteration = (await member('GET', `/api/trackers/gitlab/issues?project=${WEB_PROJECT_ID}&iteration=603`)).json();
    assert.deepEqual(byIteration.map((i: { key: string }) => i.key).sort(), ['web#1', 'web#2']);

    const byLabel = (await member('GET', `/api/trackers/gitlab/issues?project=${WEB_PROJECT_ID}&label=bug`)).json();
    assert.deepEqual(byLabel.map((i: { key: string }) => i.key), ['web#2']);

    const closed = (await member('GET', `/api/trackers/gitlab/issues?project=${WEB_PROJECT_ID}&state=closed`)).json();
    assert.deepEqual(closed.map((i: { key: string }) => i.key).sort(), ['web#4', 'web#5']);

    const byKey = (await member('GET', `/api/trackers/gitlab/issues?project=${WEB_PROJECT_ID}&search=web%232`)).json();
    assert.equal(byKey[0].key, 'web#2');

    // Free tier gracefully hides iterations without failing issue-filters.
    gl.settings.tier = 'free';
    const freeFilters = (await member('GET', `/api/trackers/gitlab/issue-filters?project=${WEB_PROJECT_ID}`)).json();
    assert.deepEqual(freeFilters.iterations, []);
    assert.equal(freeFilters.milestones.length, 2);
  });

  test('imports stories, writes estimates to Weight on Premium and falls back to estimate: N label on Free or non-integers', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const gl = pretendGitLab({ tier: 'premium' });
    await owner('PUT', '/api/trackers/gitlab', { token: PAT });
    await owner('PUT', '/api/trackers/gitlab/write-back', { mode: 'automatic' });

    const { id: sessionId } = (
      await owner('POST', '/api/planning/sessions', {
        name: 'Sprint 5 planning',
        cards: ['0', '½', '1', '2', '3', '5', '8', 'M'],
      })
    ).json();
    const imported = await owner('POST', `/api/planning/sessions/${sessionId}/import`, {
      provider: 'gitlab',
      issueIds: [`${WEB_PROJECT_ID}:1`, `${WEB_PROJECT_ID}:2`],
    });
    assert.equal(imported.statusCode, 204);

    const state = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    assert.deepEqual(
      state.stories.map((s) => [s.externalKey, s.title, s.source]),
      [
        ['web#1', 'Dark mode', 'gitlab'],
        ['web#2', 'Password reset', 'gitlab'],
      ],
    );
    // Estimate label is stripped from story labels on import.
    assert.equal(state.currentStoryDetails?.description, 'Make it **dark**.');
    assert.equal(state.currentStoryDetails?.assignee, 'Grace Hopper');

    // Premium + integer card -> writes GitLab Weight field.
    const firstStory = state.stories[0]!;
    await owner('POST', `/api/planning/sessions/${sessionId}/estimate`, { value: '8' });
    assert.equal(gl.issues.find((i) => i.iid === 1)?.weight, 8);

    // Non-integer card (`½`) -> falls back cleanly to `estimate: ½` label.
    await owner('POST', `/api/planning/sessions/${sessionId}/current-story`, { storyId: firstStory.id });
    await owner('POST', `/api/planning/sessions/${sessionId}/estimate`, { value: '½' });
    assert.ok(gl.issues.find((i) => i.iid === 1)?.labels.includes('estimate: ½'));

    // Free tier -> Weight is ignored by GitLab, so falls back cleanly to `estimate: 5` label (replacing `estimate: 3`).
    gl.settings.tier = 'free';
    const secondStory = state.stories[1]!;
    await owner('POST', `/api/planning/sessions/${sessionId}/current-story`, { storyId: secondStory.id });
    await owner('POST', `/api/planning/sessions/${sessionId}/estimate`, { value: '5' });
    const issue2 = gl.issues.find((i) => i.iid === 2)!;
    assert.ok(issue2.labels.includes('estimate: 5'));
    assert.ok(!issue2.labels.includes('estimate: 3'));
  });

  test('sends story edits, refinement notes, and creates issues from typed stories, splits and action items', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const gl = pretendGitLab({ tier: 'premium' });
    await owner('PUT', '/api/trackers/gitlab', { token: PAT });

    // Refinement meeting: edit story + acceptance criteria + notes and send back.
    const { id: refId } = (await owner('POST', '/api/refinements', { name: 'Backlog refinement' })).json();
    assert.equal(
      (await owner('POST', `/api/refinements/${refId}/import`, { provider: 'gitlab', issueIds: [`${WEB_PROJECT_ID}:1`] })).statusCode,
      204,
    );
    const refState = (await owner('GET', `/api/refinements/${refId}`)).json() as RefinementState;
    const storyId = refState.stories[0]!.id;

    await owner('POST', `/api/refinements/${refId}/stories/${storyId}/title`, { title: 'Dark mode theme' });
    await owner('POST', `/api/refinements/${refId}/stories/${storyId}/criteria`, { text: 'Respects system preference' });
    await owner('POST', `/api/refinements/${refId}/stories/${storyId}/notes`, { notes: 'Use CSS tokens.' });

    const sent = (await owner('POST', `/api/refinements/${refId}/stories/${storyId}/send`)).json() as StorySync;
    assert.equal(sent.error, null);
    assert.deepEqual(sent.unsent, []);
    const updatedIssue = gl.issues.find((i) => i.iid === 1)!;
    assert.equal(updatedIssue.title, 'Dark mode theme');
    assert.match(updatedIssue.description ?? '', /Respects system preference/);
    const issueNotes = gl.notes.get(`${WEB_PROJECT_ID}:1`) ?? [];
    assert.equal(issueNotes.length, 1);
    assert.match(issueNotes[0]!.body, /Use CSS tokens\./);

    // Updating notes edits the existing GitLab note in place.
    await owner('POST', `/api/refinements/${refId}/stories/${storyId}/notes`, { notes: 'Use CSS tokens and test contrast.' });
    await owner('POST', `/api/refinements/${refId}/stories/${storyId}/send`);
    assert.equal(gl.notes.get(`${WEB_PROJECT_ID}:1`)?.length, 1);
    assert.match(gl.notes.get(`${WEB_PROJECT_ID}:1`)![0]!.body, /test contrast/);

    // Split stories -> create issues in GitLab.
    await owner('POST', `/api/refinements/${refId}/stories/${storyId}/outcome`, {
      outcome: 'split',
      splitTitles: ['Token definitions', 'Toggle UI'],
    });
    const splitRes = (
      await owner('POST', `/api/refinements/${refId}/stories/${storyId}/split-issues`, {
        provider: 'gitlab',
        projectId: String(WEB_PROJECT_ID),
      })
    ).json() as StorySync;
    assert.equal(splitRes.splits.length, 2);
    assert.ok(splitRes.splits.every((s) => s.source === 'gitlab' && s.externalKey?.startsWith('web#')));

    // Typed-in story in planning poker -> create issue in GitLab.
    const { id: planId } = (await owner('POST', '/api/planning/sessions', { name: 'Create story test' })).json();
    await owner('POST', `/api/planning/sessions/${planId}/stories`, { title: 'Audit logs', description: 'Track admin actions.' });
    const planState = (await owner('GET', `/api/planning/sessions/${planId}`)).json() as PlanningState;
    const createdStory = (
      await owner('POST', `/api/planning/sessions/${planId}/stories/${planState.stories[0]!.id}/create-issue`, {
        provider: 'gitlab',
        projectId: String(API_PROJECT_ID),
      })
    ).json() as StorySync;
    assert.equal(createdStory.source, 'gitlab');
    assert.match(createdStory.externalKey ?? '', /^api#\d+$/);

    // Retrospective action item -> send to GitLab with email-matched assignee.
    const { id: retroId } = (await owner('POST', '/api/retrospectives', { name: 'Sprint 5 retro' })).json();
    for (const from of ['write', 'group', 'vote']) {
      await owner('POST', `/api/retrospectives/${retroId}/next`, { from });
    }
    const memberId = ((await db.execute(sql`select id from users where email = 'member@example.com'`))[0] as { id: string }).id;
    assert.equal(
      (await owner('POST', `/api/retrospectives/${retroId}/actions`, { title: 'Document CI cache', ownerId: memberId })).statusCode,
      204,
    );
    await owner('POST', `/api/retrospectives/${retroId}/send-destination`, {
      provider: 'gitlab',
      destination: { projectId: String(WEB_PROJECT_ID), projectName: 'acme/web' },
    });
    assert.equal((await owner('POST', `/api/retrospectives/${retroId}/send-all`, { provider: 'gitlab' })).statusCode, 204);
    const retroState = (await owner('GET', `/api/retrospectives/${retroId}`)).json() as RetrospectiveState;
    assert.equal(retroState.actions[0]!.sent?.provider, 'gitlab');
    const createdAction = gl.issues.find((i) => i.title === 'Document CI cache');
    assert.ok(createdAction);
    assert.equal(createdAction.assignees[0]?.username, 'grace');
  });

  test('read-only token imports cleanly and reports a clear error on estimate write-back', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    pretendGitLab({ tier: 'free' });
    await owner('PUT', '/api/trackers/gitlab', { token: READONLY_TOKEN });
    await owner('PUT', '/api/trackers/gitlab/write-back', { mode: 'automatic' });

    const { id: sessionId } = (await owner('POST', '/api/planning/sessions', { name: 'RO test' })).json();
    await owner('POST', `/api/planning/sessions/${sessionId}/import`, {
      provider: 'gitlab',
      issueIds: [`${WEB_PROJECT_ID}:1`],
    });
    await owner('POST', `/api/planning/sessions/${sessionId}/estimate`, { value: '5' });
    const state = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    assert.equal(state.stories[0]!.estimate, '5');
    assert.equal(state.stories[0]!.estimateSentAt, null);
    assert.match(state.stories[0]!.estimateError ?? '', /GitLab does not let this connection/i);
  });
});

describe('GitLab stand-ups, capacity planning and team defaults', () => {
  test('stand-ups show each person’s in-progress GitLab issues and respect workflow labels and team scope', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    pretendGitLab({ tier: 'premium' });
    await owner('PUT', '/api/trackers/gitlab', { token: PAT });

    const { id: teamId } = (await owner('POST', '/api/teams', { name: 'Frontend' })).json();
    const memberId = ((await db.execute(sql`select id from users where email = 'member@example.com'`))[0] as { id: string }).id;
    await owner('PUT', `/api/teams/${teamId}/members/${memberId}`, { role: 'member' });
    await owner('PUT', `/api/teams/${teamId}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: null,
      azure: null,
      gitlab: { projectId: String(WEB_PROJECT_ID), projectName: 'acme/web' },
    });

    const { id: standupId } = (await owner('POST', '/api/standups', { name: 'Frontend daily', teamId })).json();
    const day = standupDayOf(new Date());
    const issuesRes = (await member('GET', `/api/standups/${standupId}/issues?day=${day}`)).json();
    assert.equal(issuesRes.connected, true);
    const mine = issuesRes.people.find((p: { userId: string }) => p.userId === memberId);
    // web#1 (workflow::in dev) and web#2 (no workflow label) are in progress;
    // web#3 (workflow::ready for dev) is filtered out; api#1 is outside team scope.
    assert.deepEqual(
      mine.issues.map((i: { key: string }) => i.key).sort(),
      ['web#1', 'web#2'],
    );
  });

  test('capacity planning reads GitLab iterations on Premium and falls back to milestones on Free', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const gl = pretendGitLab({ tier: 'premium' });
    await owner('PUT', '/api/trackers/gitlab', { token: PAT });

    const { id: teamId } = (await owner('POST', '/api/teams', { name: 'Platform' })).json();
    await owner('PUT', `/api/teams/${teamId}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: null,
      azure: null,
      gitlab: { projectId: String(WEB_PROJECT_ID), projectName: 'acme/web' },
    });

    // Team tracker list includes GitLab.
    const trackers = (await owner('GET', `/api/capacity/trackers?team=${teamId}`)).json();
    assert.deepEqual(trackers, [{ provider: 'gitlab', name: 'GitLab', projectName: 'acme/web' }]);

    // Premium: reads Iterations (Iter 3 active, Iter 4 future).
    const premiumListing = (await owner('GET', `/api/capacity/sprints?team=${teamId}&provider=gitlab`)).json();
    assert.equal(premiumListing.kind, 'sprints');
    assert.equal(premiumListing.provider, 'gitlab');
    assert.equal(premiumListing.sprints[0].id, `iteration:${WEB_PROJECT_ID}:603`);
    assert.equal(premiumListing.sprints[0].state, 'active');
    assert.equal(premiumListing.sprints[1].name, '2026-11-16 – 2026-11-29');

    // Open plan for Iter 3 and verify velocity (Iter 2 = 5, Iter 1 = 8) & sprint points (web#1 weight 5 + web#2 label 3 = 8).
    const plan = (
      await owner('POST', '/api/capacity/plans', {
        teamId,
        sprint: {
          kind: 'tracker',
          provider: 'gitlab',
          sprintId: `iteration:${WEB_PROJECT_ID}:603`,
          boardId: null,
          name: 'Iter 3',
          startDate: '2026-11-02',
          endDate: '2026-11-15',
        },
      })
    ).json();
    const trackerData = (await owner('GET', `/api/capacity/plans/${plan.id}/tracker`)).json();
    assert.deepEqual(
      trackerData.closed.map((c: { name: string; points: number }) => [c.name, c.points]),
      [
        ['Iter 2', 5],
        ['Iter 1', 8],
      ],
    );
    assert.deepEqual(trackerData.inSprint, { points: 8, issues: 2, unestimated: 0 });

    // Free tier: falls back to Milestones (v2.0 active, v2.1 future) and reads velocity from `estimate: N` labels.
    gl.settings.tier = 'free';
    const freeListing = (await owner('GET', `/api/capacity/sprints?team=${teamId}&provider=gitlab`)).json();
    assert.equal(freeListing.kind, 'sprints');
    assert.equal(freeListing.sprints[0].id, `milestone:${WEB_PROJECT_ID}:303`);
    assert.equal(freeListing.sprints[0].name, 'v2.0');

    const freePlan = (
      await owner('POST', '/api/capacity/plans', {
        teamId,
        sprint: {
          kind: 'tracker',
          provider: 'gitlab',
          sprintId: `milestone:${WEB_PROJECT_ID}:303`,
          boardId: null,
          name: 'v2.0',
          startDate: '2026-11-01',
          endDate: '2026-11-20',
        },
      })
    ).json();
    const freeTrackerData = (await owner('GET', `/api/capacity/plans/${freePlan.id}/tracker`)).json();
    assert.deepEqual(
      freeTrackerData.closed.map((c: { name: string; points: number }) => [c.name, c.points]),
      [
        ['v1.1', 5],
        ['v1.0', 8],
      ],
    );
    // On Free tier, web#1 has no estimate label (weight unavailable) and web#2 has `estimate: 3`.
    assert.deepEqual(freeTrackerData.inSprint, { points: 3, issues: 2, unestimated: 1 });

    // Adding a story from planning poker to the milestone updates its milestone_id.
    const { id: sessionId } = (await owner('POST', '/api/planning/sessions', { name: 'Sprint prep', teamId })).json();
    await owner('POST', `/api/planning/sessions/${sessionId}/import`, {
      provider: 'gitlab',
      issueIds: [`${WEB_PROJECT_ID}:3`],
    });
    await owner('POST', `/api/planning/sessions/${sessionId}/estimate`, { value: '2' });
    const sessionState = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    const added = (
      await owner('POST', `/api/capacity/plans/${freePlan.id}/stories`, {
        sessionId,
        storyIds: [sessionState.stories[0]!.id],
      })
    ).json();
    assert.deepEqual(added, { added: [sessionState.stories[0]!.id], already: [] });
    assert.equal(gl.issues.find((i) => i.iid === 3)?.milestone?.id, 303);

    // GitLab has no boards: passing boardId is refused.
    const badBoard = await owner('POST', '/api/capacity/plans', {
      teamId,
      sprint: {
        kind: 'tracker',
        provider: 'gitlab',
        sprintId: `milestone:${WEB_PROJECT_ID}:303`,
        boardId: '99',
        name: 'v2.0',
        startDate: '2026-11-01',
        endDate: '2026-11-20',
      },
    });
    assert.equal(badBoard.statusCode, 400);
  });

  test('addToSprint refuses issues from another GitLab project', async () => {
    pretendGitLab({ tier: 'free' });
    const tracker = gitlabTracker({ token: PAT, multiTenant: false });
    await assert.rejects(
      () => tracker.addToSprint(`milestone:${WEB_PROJECT_ID}:303`, [`${API_PROJECT_ID}:1`]),
      (error: unknown) => error instanceof TrackerError && error.kind === 'invalid',
    );
  });
});
