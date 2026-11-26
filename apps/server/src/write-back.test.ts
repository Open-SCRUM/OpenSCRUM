import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import type { PlanningState, RefinementState, StoryLabelChoices, StorySync } from '@openscrum/shared';

// The operator's Linear OAuth app, to test connecting with write access.
// Set before anything reads the configuration.
process.env.LINEAR_CLIENT_ID = 'linear-client-id';
process.env.LINEAR_CLIENT_SECRET = 'linear-client-secret';
process.env.JIRA_CLIENT_ID = 'jira-client-id';
process.env.JIRA_CLIENT_SECRET = 'jira-client-secret';

const { createOrganisation, db, hosted, organisationWithMember, selfHosted, signUp, sql, visitor } =
  await import('./testing.ts');
type Visitor = Awaited<ReturnType<typeof organisationWithMember>>['owner'];
const { linearEstimate } = await import('./trackers/linear.ts');
const { storyPointsField } = await import('./trackers/jira.ts');
const { adfToMarkdown } = await import('./trackers/adf.ts');

const jiraDetails = { siteUrl: 'acme.atlassian.net', email: 'owner@example.com', token: 'good-jira-token' };
const dataCenterDetails = {
  deployment: 'datacenter',
  siteUrl: 'https://jira.example.com/jira',
  token: 'good-personal-access-token',
};
const linearDetails = { token: 'good-linear-key' };

const TEAM = '00000000-0000-4000-8000-000000000001';
// One Linear issue per way a team can estimate.
const FIBONACCI = '11111111-1111-4111-8111-111111111111';
const ZERO_TO_EIGHT = '22222222-2222-4222-8222-222222222222';
const T_SHIRT = '33333333-3333-4333-8333-333333333333';
const NO_ESTIMATES = '44444444-4444-4444-8444-444444444444';
const DELETED = '55555555-5555-4555-8555-555555555555';

const teams = {
  fibonacci: { name: 'Engineering', issueEstimationType: 'fibonacci', issueEstimationAllowZero: false, issueEstimationExtended: false },
  linear: { name: 'Platform', issueEstimationType: 'linear', issueEstimationAllowZero: true, issueEstimationExtended: true },
  tShirt: { name: 'Design', issueEstimationType: 'tShirt', issueEstimationAllowZero: false, issueEstimationExtended: false },
  notUsed: { name: 'Support', issueEstimationType: 'notUsed', issueEstimationAllowZero: false, issueEstimationExtended: false },
};

type Call = { method: string; url: URL; authorization: string | null; body: any };

const field = (key: string, name: string, type = 'number', custom?: string) => ({
  key,
  name,
  operations: ['set'],
  required: false,
  schema: { type, ...(custom && { custom }) },
});
const storyPoints = (key: string, name: string) =>
  field(key, name, 'number', 'com.atlassian.jira.plugin.system.customfieldtypes:float');

/** A write a pretend tracker took: an issue changed, a comment written or an issue created. */
type Write = { tracker: 'cloud' | 'datacenter' | 'linear'; kind: 'edit' | 'comment' | 'create'; id: string; body: any };

/**
 * Replaces `fetch` with pretend Jira Cloud, Jira Data Center and Linear
 * services that can be written to, and returns the requests made and what
 * was stored. The SDKs the adapters use send their requests through `fetch`,
 * so this exercises them for real.
 *
 * - `stored` is each issue's estimate, `edits` every other change made: to
 *   an issue's title, description or labels, a comment, or a new issue.
 * - `jiraIssues`, `dataCenterIssues` and `linearIssues` hold what each
 *   tracker has, which tests may change as if someone did so there. Each
 *   change made through the API moves the issue's updated time on.
 * - `settings.rejectEverything` refuses every credential, as a revoked token.
 * - `settings.readOnly` accepts the credentials but refuses every change, as
 *   a token without write access.
 * - `settings.delay` holds back each new issue (and Linear comment) that
 *   long, so that two requests can be made while one is being written.
 */
function pretendTrackers() {
  const calls: Call[] = [];
  const edits: Write[] = [];
  const settings = { rejectEverything: false, readOnly: false, delay: 0 };
  /** What each tracker now holds as an estimate, by issue id. */
  const stored = new Map<string, unknown>();
  let clock = Date.parse('2026-11-02T09:00:00.000Z');
  const stamp = () => new Date((clock += 60_000)).toISOString();

  const jiraIssue = (id: string, key: string, summary: string, description: unknown = null, labels: string[] = []) => ({
    id,
    key,
    fields: {
      summary,
      description,
      issuetype: { name: 'Story' },
      status: { name: 'To Do' },
      labels,
      assignee: null,
      project: { id: '10000' },
      updated: stamp(),
    },
  });
  const jiraIssues = [
    jiraIssue('10001', 'WEB-1', 'Team-managed'),
    jiraIssue('10002', 'WEB-2', 'Company-managed'),
    jiraIssue('10003', 'WEB-3', 'No points field'),
    jiraIssue('10004', 'WEB-4', 'Soon deleted'),
    // A story to send edits to: a paragraph, an attached screenshot, and labels.
    jiraIssue(
      '10005',
      'WEB-5',
      'Sign in',
      {
        type: 'doc',
        version: 1,
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'People sign in with email.' }] },
          { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'screenshot', type: 'file' } }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Ask ' }, { type: 'mention', attrs: { id: 'acc-1', text: '@Ada' } }] },
        ],
      },
      ['auth', 'web'],
    ),
  ];
  // Each issue's project has its own field for story points, with its own id.
  const jiraEditable: Record<string, Record<string, unknown>> = {
    '10001': { summary: field('summary', 'Summary', 'string'), customfield_10016: storyPoints('customfield_10016', 'Story point estimate') },
    '10002': {
      customfield_10020: field('customfield_10020', 'Sprint', 'array'),
      customfield_10037: storyPoints('customfield_10037', 'Story Points'),
    },
    '10003': { summary: field('summary', 'Summary', 'string') },
    '10004': { customfield_10016: storyPoints('customfield_10016', 'Story point estimate') },
    '10005': { summary: field('summary', 'Summary', 'string') },
  };
  const dataCenterIssues = [
    jiraIssue('20001', 'OPS-1', 'Patch the gateway'),
    jiraIssue('20002', 'OPS-2', 'Rotate certificates', 'h2. Why\nThey expire in *May*.\n\n!expiry.png!', ['infra']),
  ];
  const dataCenterEditable: Record<string, Record<string, unknown>> = {
    '20001': { customfield_12345: storyPoints('customfield_12345', 'Story Points') },
    '20002': {},
  };
  const jiraLabels = ['auth', 'beta', 'web'];

  const linearLabels = [
    { id: 'label-design', name: 'design', team: TEAM },
    { id: 'label-web', name: 'web', team: TEAM },
    { id: 'label-urgent', name: 'urgent', team: null },
    { id: 'label-other', name: 'other team', team: '99999999-9999-4999-8999-999999999999' },
  ];
  const linearIssue = (id: string, identifier: string, title: string, team: typeof teams.fibonacci) => ({
    id,
    identifier,
    title,
    team,
    teamId: team === teams.fibonacci ? TEAM : `team-${team.name}`,
    description: null as string | null,
    labels: [] as string[],
    updatedAt: stamp(),
  });
  const linearIssues = [
    linearIssue(FIBONACCI, 'ENG-1', 'Dark mode', teams.fibonacci),
    linearIssue(ZERO_TO_EIGHT, 'PLT-1', 'Queue', teams.linear),
    linearIssue(T_SHIRT, 'DES-1', 'Logo', teams.tShirt),
    linearIssue(NO_ESTIMATES, 'SUP-1', 'Inbox', teams.notUsed),
    linearIssue(DELETED, 'ENG-9', 'Gone soon', teams.fibonacci),
  ];
  linearIssues[0]!.description = '## Why\n\nEyes.';
  linearIssues[0]!.labels = ['design'];
  const linearComments = new Map<string, { issueId: string; body: string }>();
  /** Issues that have been deleted in the tracker since they were imported. */
  const deleted = new Set<string>();
  let created = 0;

  const page = { startAt: 0, maxResults: 100, total: 1, isLast: true };

  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const authorization = new Headers(init.headers).get('authorization');
    const raw = typeof init.body === 'string' ? init.body : init.body?.toString();
    const body = raw?.startsWith('{') ? JSON.parse(raw) : raw ? Object.fromEntries(new URLSearchParams(raw)) : undefined;
    calls.push({ method, url, authorization, body });

    /** A Jira REST API: `prefix` is where it lives, `accepted` the Authorization it takes. */
    const jira = async (
      tracker: 'cloud' | 'datacenter',
      prefix: string,
      accepted: string,
      issues: typeof jiraIssues,
      editable: Record<string, any>,
    ) => {
      if (!url.pathname.startsWith(prefix)) return new Response('', { status: 404 });
      if (settings.rejectEverything || authorization !== accepted) return new Response('', { status: 401 });
      const path = url.pathname.slice(prefix.length);
      if (path === '/myself') return Response.json({ displayName: 'Owner' });
      if (path === '/label') return Response.json({ ...page, values: jiraLabels });
      if (path === '/search' || path === '/search/jql') {
        const ids = url.searchParams.get('jql')!.match(/^id in \((.*)\)$/)?.[1]?.split(',');
        return Response.json({ ...page, issues: issues.filter((issue) => ids?.includes(issue.id) && !deleted.has(issue.id)) });
      }
      if (path === '/issue' && method === 'POST') {
        if (settings.readOnly) return new Response('', { status: 403 });
        if (settings.delay) await new Promise((resolve) => setTimeout(resolve, settings.delay));
        const { fields } = body;
        if (fields.project.id !== '10000') {
          return Response.json({ errorMessages: [], errors: { project: 'Specify a valid project ID or key' } }, { status: 400 });
        }
        created += 1;
        const id = String(30000 + created);
        const key = `NEW-${created}`;
        issues.push(jiraIssue(id, key, fields.summary, fields.description ?? null, fields.labels ?? []));
        editable[id] = {};
        edits.push({ tracker, kind: 'create', id, body });
        return Response.json({ id, key, self: `${url.origin}${prefix}/issue/${id}` }, { status: 201 });
      }
      const comment = path.match(/^\/issue\/(\d+)\/comment(?:\/(\d+))?$/);
      if (comment) {
        const [, id, commentId] = comment;
        const issue = issues.find((candidate) => candidate.id === id);
        if (!issue || deleted.has(id!)) return new Response('', { status: 404 });
        if (settings.readOnly) return new Response('', { status: 403 });
        const known = edits.filter((write) => write.kind === 'comment' && write.id === id).map((write) => write.body.commentId);
        if (commentId && !known.includes(commentId)) return new Response('', { status: 404 });
        const written = commentId ?? String(40000 + edits.length);
        edits.push({ tracker, kind: 'comment', id: id!, body: { commentId: written, method, body: body.body } });
        issue.fields.updated = stamp();
        return Response.json({ id: written, body: body.body }, { status: commentId ? 200 : 201 });
      }
      const issueId = path.match(/^\/issue\/(\d+)(\/editmeta)?$/);
      if (issueId) {
        const [, id, meta] = issueId;
        if (deleted.has(id!) || !editable[id!]) return new Response('', { status: 404 });
        const issue = issues.find((candidate) => candidate.id === id)!;
        if (meta) return Response.json({ fields: editable[id!] });
        if (method === 'GET') return Response.json(issue);
        if (method === 'PUT') {
          if (settings.readOnly) return new Response('', { status: 403 });
          for (const [fieldId, value] of Object.entries(body.fields ?? {})) {
            if (fieldId === 'summary' || fieldId === 'description' || fieldId === 'labels') {
              (issue.fields as Record<string, unknown>)[fieldId] = value;
              continue;
            }
            // Jira only takes a field that is on the issue's edit screen.
            if (!(fieldId in editable[id!])) return Response.json({ errorMessages: [], errors: { [fieldId]: 'not on the screen' } }, { status: 400 });
            stored.set(id!, { fieldId, value });
          }
          for (const operation of body.update?.labels ?? []) {
            if (operation.add && !issue.fields.labels.includes(operation.add)) issue.fields.labels.push(operation.add);
            if (operation.remove) issue.fields.labels = issue.fields.labels.filter((label) => label !== operation.remove);
          }
          issue.fields.updated = stamp();
          if (Object.keys(body.fields ?? {}).some((fieldId) => !fieldId.startsWith('customfield')) || body.update) {
            edits.push({ tracker, kind: 'edit', id: id!, body });
          }
          return new Response(null, { status: 204 });
        }
      }
      return new Response('', { status: 404 });
    };

    if (url.hostname === 'acme.atlassian.net') {
      return jira('cloud', '/rest/api/3', `Basic ${btoa(`${jiraDetails.email}:${jiraDetails.token}`)}`, jiraIssues, jiraEditable);
    }
    if (url.hostname === 'jira.example.com') {
      return jira('datacenter', '/jira/rest/api/2', `Bearer ${dataCenterDetails.token}`, dataCenterIssues, dataCenterEditable);
    }

    if (url.href === 'https://api.linear.app/oauth/token') {
      return Response.json({ access_token: 'linear-oauth-token', refresh_token: 'linear-refresh-1', expires_in: 3600, token_type: 'Bearer' });
    }
    if (url.href === 'https://api.linear.app/oauth/revoke') return new Response('', { status: 200 });

    if (url.hostname === 'api.linear.app') {
      const graphqlError = (type: string, code: string, statusCode: number, message: string) =>
        Response.json({ errors: [{ message, extensions: { type, code, statusCode } }] }, { status: statusCode });
      if (settings.rejectEverything || (authorization !== linearDetails.token && authorization !== 'Bearer linear-oauth-token')) {
        return graphqlError('authentication error', 'AUTHENTICATION_ERROR', 401, 'Authentication required, not authenticated');
      }
      const operation = /(?:query|mutation) (\w+)/.exec(body.query)?.[1];
      const { variables } = body;
      const issueOf = (id: string) => linearIssues.find((candidate) => candidate.id === id && !deleted.has(id));
      const forbidden = () => graphqlError('forbidden', 'FORBIDDEN', 403, 'Forbidden');
      if (operation === 'organization') {
        return Response.json({ data: { organization: { id: 'org', name: 'Acme', projectStatuses: [] } } });
      }
      if (operation === 'teams') {
        return Response.json({ data: { teams: { nodes: [{ id: TEAM, name: 'Engineering', key: 'ENG' }], pageInfo: { hasNextPage: false } } } });
      }
      if (operation === 'issueDetails') {
        const nodes = linearIssues
          .filter((issue) => variables.filter.id.in.includes(issue.id) && !deleted.has(issue.id))
          .map((issue) => ({
            id: issue.id,
            identifier: issue.identifier,
            title: issue.title,
            url: `https://linear.app/acme/issue/${issue.identifier}`,
            description: issue.description,
            state: { name: 'Todo' },
            labels: { nodes: issue.labels.map((name) => ({ name })) },
            assignee: null,
            updatedAt: issue.updatedAt,
            team: { id: issue.teamId },
          }));
        return Response.json({ data: { issues: { nodes } } });
      }
      if (operation === 'issueEstimateScale') {
        const issue = issueOf(variables.id);
        if (!issue) return graphqlError('invalid input', 'INPUT_ERROR', 400, 'Entity not found: Issue');
        return Response.json({ data: { issue: { id: issue.id, team: issue.team } } });
      }
      if (operation === 'issueLabelChoices') {
        const issue = issueOf(variables.id);
        if (!issue) return Response.json({ data: { issue: null } });
        const labels = linearLabels.filter((label) => issue.labels.includes(label.name));
        return Response.json({
          data: { issue: { id: issue.id, team: { id: issue.teamId, name: issue.team.name }, labels: { nodes: labels } } },
        });
      }
      if (operation === 'teamLabels') {
        const teamId = variables.filter.or[0].team.id.eq;
        const nodes = linearLabels
          .filter((label) => label.team === teamId || label.team === null)
          .map(({ id, name }) => ({ id, name }));
        return Response.json({ data: { issueLabels: { nodes } } });
      }
      if (operation === 'updateIssue') {
        if (settings.readOnly) return forbidden();
        const issue = issueOf(variables.id);
        if (!issue) return graphqlError('invalid input', 'INPUT_ERROR', 400, 'Entity not found: Issue');
        const { estimate, title, description, addedLabelIds = [], removedLabelIds = [] } = variables.input;
        if (estimate !== undefined) stored.set(variables.id, estimate);
        if (title !== undefined) issue.title = title;
        if (description !== undefined) issue.description = description || null;
        const name = (id: string) => linearLabels.find((label) => label.id === id)!.name;
        issue.labels = [
          ...issue.labels.filter((label) => !removedLabelIds.map(name).includes(label)),
          ...addedLabelIds.map(name),
        ];
        issue.updatedAt = stamp();
        if (estimate === undefined) edits.push({ tracker: 'linear', kind: 'edit', id: variables.id, body: variables.input });
        return Response.json({
          data: { issueUpdate: { success: true, lastSyncId: 1, issue: { id: variables.id } } },
        });
      }
      if (operation === 'createComment' || operation === 'updateComment') {
        if (settings.readOnly) return forbidden();
        if (settings.delay) await new Promise((resolve) => setTimeout(resolve, settings.delay));
        const id = operation === 'updateComment' ? variables.id : `comment-${linearComments.size + 1}`;
        const existing = linearComments.get(id);
        if (operation === 'updateComment' && !existing) {
          return graphqlError('invalid input', 'INPUT_ERROR', 400, 'Entity not found: Comment');
        }
        const issueId = existing?.issueId ?? variables.input.issueId;
        linearComments.set(id, { issueId, body: variables.input.body });
        edits.push({ tracker: 'linear', kind: 'comment', id: issueId, body: { commentId: id, operation, body: variables.input.body } });
        const payload = { success: true, lastSyncId: 1, comment: { id } };
        return Response.json({ data: operation === 'createComment' ? { commentCreate: payload } : { commentUpdate: payload } });
      }
      if (operation === 'createIssue') {
        if (settings.readOnly) return forbidden();
        if (settings.delay) await new Promise((resolve) => setTimeout(resolve, settings.delay));
        const { input: fields } = variables;
        if (fields.teamId !== TEAM) return graphqlError('invalid input', 'INPUT_ERROR', 400, 'Entity not found: Team');
        created += 1;
        const issue = linearIssue(`b0000000-0000-4000-8000-00000000000${created}`, `ENG-${100 + created}`, fields.title, teams.fibonacci);
        issue.description = fields.description ?? null;
        issue.labels = (fields.labelIds ?? []).map((id: string) => linearLabels.find((label) => label.id === id)!.name);
        linearIssues.push(issue);
        edits.push({ tracker: 'linear', kind: 'create', id: issue.id, body: fields });
        return Response.json({ data: { issueCreate: { success: true, lastSyncId: 1, issue: { id: issue.id } } } });
      }
      if (operation === 'createdIssue') {
        const issue = issueOf(variables.id)!;
        return Response.json({
          data: { issue: { id: issue.id, identifier: issue.identifier, title: issue.title, url: `https://linear.app/acme/issue/${issue.identifier}` } },
        });
      }
    }
    return new Response('', { status: 404 });
  };
  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);

  return { calls, edits, settings, stored, deleted, jiraIssues, dataCenterIssues, linearIssues, linearComments, stamp };
}

afterEach(() => mock.restoreAll());

const connect = (call: Visitor, provider: string, details: object) =>
  call('PUT', `/api/trackers/${provider}`, details);
const setMode = (call: Visitor, provider: string, mode: string) =>
  call('PUT', `/api/trackers/${provider}/write-back`, { mode });

/** A session with the given issues imported, in order, and the first one being estimated. */
async function sessionWith(call: Visitor, provider: string, issueIds: string[], cards?: string[]) {
  const id = (await call('POST', '/api/planning/sessions', { name: 'Sprint 12', cards })).json().id as string;
  const imported = await call('POST', `/api/planning/sessions/${id}/import`, { provider, issueIds });
  assert.ok(imported.statusCode < 300, imported.body);
  return id;
}
const estimate = (call: Visitor, id: string, value: string) =>
  call('POST', `/api/planning/sessions/${id}/estimate`, { value });
const send = (call: Visitor, id: string) => call('POST', `/api/planning/sessions/${id}/estimates/send`);
const stateOf = async (call: Visitor, id: string) =>
  (await call('GET', `/api/planning/sessions/${id}`)).json() as PlanningState;
const writes = (calls: Call[]) =>
  calls.filter(
    (call) => (call.method === 'PUT' && call.url.pathname.includes('/issue/')) || call.body?.query?.startsWith('mutation'),
  );

describe('what the trackers accept', () => {
  const scale = (type: string, allowZero = false, extended = false) => ({ teamName: 'Platform', type, allowZero, extended });

  test('Linear takes the numbers on the team scale, and T-shirt sizes as their numbers', () => {
    assert.deepEqual(linearEstimate('5', scale('fibonacci')), { value: 5 });
    assert.deepEqual(linearEstimate('21', scale('fibonacci', false, true)), { value: 21 });
    assert.deepEqual(linearEstimate('0', scale('linear', true, true)), { value: 0 });
    assert.deepEqual(linearEstimate('8', scale('linear', true, true)), { value: 8 });
    assert.deepEqual(linearEstimate('64', scale('exponential', false, true)), { value: 64 });
    assert.deepEqual(linearEstimate('m', scale('tShirt')), { value: 3 });
    assert.deepEqual(linearEstimate('XXL', scale('tShirt', false, true)), { value: 13 });
  });

  test('Linear refuses what is not on the scale, with the reason', () => {
    const problem = (card: string, ...args: Parameters<typeof scale>) => {
      const result = linearEstimate(card, scale(...args));
      assert.ok('problem' in result, `${card} should be refused`);
      return result.problem;
    };
    assert.match(problem('21', 'linear', true, true), /accepts 0, 1, 2, 3, 4, 5, 6, 7, 8 as an estimate, so 21 cannot be stored/);
    assert.match(problem('0', 'fibonacci'), /so 0 cannot be stored/);
    assert.match(problem('M', 'fibonacci'), /estimates with numbers.*so M cannot be stored/);
    assert.match(problem('½', 'fibonacci'), /so ½ cannot be stored/);
    assert.match(problem('5', 'tShirt'), /T-shirt sizes \(XS, S, M, L, XL\)/);
    assert.match(problem('XXL', 'tShirt'), /so XXL cannot be stored/);
    assert.match(problem('3', 'notUsed'), /Estimates are turned off for the Linear team Platform/);
  });

  test('the story points field is found by what it is, not by its id', () => {
    assert.equal(storyPointsField({ customfield_1: field('x', 'Story point estimate') }), 'customfield_1');
    assert.equal(storyPointsField({ customfield_2: field('x', 'Story Points') }), 'customfield_2');
    // The team-managed field wins if a site has both.
    assert.equal(
      storyPointsField({ a: field('a', 'Story Points'), b: field('b', 'Story point estimate') }),
      'b',
    );
    // Not a number, or not a story points field.
    assert.equal(storyPointsField({ a: field('a', 'Story Points', 'string') }), undefined);
    assert.equal(storyPointsField({ a: field('a', 'Effort') }), undefined);
    assert.equal(storyPointsField(undefined), undefined);
  });
});

describe('the write-back setting', () => {
  test('is off until an owner or admin turns it on, and manual is chosen before automatic', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);

    const initial = (await owner('GET', '/api/trackers/write-back')).json();
    assert.deepEqual(initial, [{ provider: 'linear', method: 'token', mode: 'off', canWrite: true }]);

    assert.equal((await setMode(member, 'linear', 'manual')).statusCode, 403);
    assert.equal((await member('GET', '/api/trackers/write-back')).statusCode, 403);
    assert.equal((await setMode(owner, 'linear', 'sometimes')).statusCode, 400);
    assert.equal((await setMode(owner, 'jira', 'manual')).statusCode, 404);
    assert.equal((await setMode(owner, 'linear', 'manual')).statusCode, 200);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].mode, 'manual');
  });

  test('connecting a token again keeps the setting', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    await connect(owner, 'linear', linearDetails);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].mode, 'automatic');
  });
});

describe('sending estimates to Linear', () => {
  test('nothing is sent until write-back is turned on', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);

    await estimate(owner, id, '5');
    assert.equal(writes(calls).length, 0);
    const state = await stateOf(owner, id);
    assert.deepEqual(state.estimateWriteBack, {});
    assert.equal(state.stories[0]!.estimateSentAt, null);
    // Asking to send does nothing either.
    assert.deepEqual((await send(owner, id)).json(), { sent: 0, failed: 0 });
    assert.equal(writes(calls).length, 0);
  });

  test('in manual mode the estimate is sent when someone chooses to', async () => {
    const { calls, stored } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'manual');
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);

    await estimate(owner, id, '5');
    assert.equal(writes(calls).length, 0);
    const waiting = await stateOf(owner, id);
    assert.deepEqual(waiting.estimateWriteBack, { linear: 'manual' });
    assert.equal(waiting.stories[0]!.estimate, '5');
    assert.equal(waiting.stories[0]!.estimateSentAt, null);

    // Anyone in the session can do it when it is not facilitated.
    const sent = await send(member, id);
    assert.deepEqual(sent.json(), { sent: 1, failed: 0 });
    assert.equal(stored.get(FIBONACCI), 5);
    const after = await stateOf(owner, id);
    assert.ok(after.stories[0]!.estimateSentAt);
    assert.equal(after.stories[0]!.estimateError, null);

    // Sent once: sending again does not write it again.
    const before = writes(calls).length;
    assert.deepEqual((await send(owner, id)).json(), { sent: 0, failed: 0 });
    assert.equal(writes(calls).length, before);
  });

  test('in automatic mode the estimate is sent as soon as it is saved', async () => {
    const { stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);

    assert.equal((await estimate(owner, id, '8')).statusCode, 204);
    assert.equal(stored.get(FIBONACCI), 8);
    const state = await stateOf(owner, id);
    assert.deepEqual(state.estimateWriteBack, { linear: 'automatic' });
    assert.ok(state.stories[0]!.estimateSentAt);
  });

  test('a new estimate for a story has to be sent again', async () => {
    const { stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'manual');
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);
    await estimate(owner, id, '5');
    await send(owner, id);

    const story = (await stateOf(owner, id)).stories[0]!.id;
    await owner('POST', `/api/planning/sessions/${id}/current-story`, { storyId: story });
    await estimate(owner, id, '3');
    assert.equal((await stateOf(owner, id)).stories[0]!.estimateSentAt, null);
    await send(owner, id);
    assert.equal(stored.get(FIBONACCI), 3);
  });

  test('values off the team scale are caught before anything is sent, and the estimate is kept', async () => {
    const { calls, stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    const id = await sessionWith(
      owner,
      'linear',
      [ZERO_TO_EIGHT, T_SHIRT, FIBONACCI, NO_ESTIMATES],
      ['0', '3', '8', '21', 'M'],
    );

    await estimate(owner, id, '21'); // 21 on a 0–8 scale
    await estimate(owner, id, '3'); //  a number on a T-shirt team
    await estimate(owner, id, 'M'); //  a T-shirt card on a numeric scale
    await estimate(owner, id, '3'); //  a team that does not estimate

    assert.equal(writes(calls).length, 0);
    assert.equal(stored.size, 0);
    const { stories } = await stateOf(owner, id);
    assert.deepEqual(
      stories.map((story) => story.estimate),
      ['21', '3', 'M', '3'],
    );
    assert.match(stories[0]!.estimateError!, /accepts 0, 1, 2, 3, 4, 5, 6, 7, 8 as an estimate, so 21 cannot be stored/);
    assert.match(stories[1]!.estimateError!, /T-shirt sizes/);
    assert.match(stories[2]!.estimateError!, /estimates with numbers.*so M cannot be stored/);
    assert.match(stories[3]!.estimateError!, /Estimates are turned off/);
    for (const story of stories) assert.equal(story.estimateSentAt, null);
  });

  test('a T-shirt card goes to a T-shirt team as its number', async () => {
    const { stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    const id = await sessionWith(owner, 'linear', [T_SHIRT], ['XS', 'S', 'M', 'L', 'XL']);
    await estimate(owner, id, 'L');
    assert.equal(stored.get(T_SHIRT), 5);
  });

  test('a failed send is shown on the story, keeps the estimate, and can be tried again', async () => {
    const { settings, stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);

    // The key was revoked in Linear.
    settings.rejectEverything = true;
    assert.equal((await estimate(owner, id, '5')).statusCode, 204);
    let story = (await stateOf(owner, id)).stories[0]!;
    assert.equal(story.estimate, '5');
    assert.equal(story.estimateSentAt, null);
    assert.match(story.estimateError!, /Linear would not let OpenSCRUM change the issue/);

    // Fixed in Linear: sending again works, and the error goes.
    settings.rejectEverything = false;
    assert.deepEqual((await send(owner, id)).json(), { sent: 1, failed: 0 });
    story = (await stateOf(owner, id)).stories[0]!;
    assert.equal(story.estimateError, null);
    assert.ok(story.estimateSentAt);
    assert.equal(stored.get(FIBONACCI), 5);
  });

  test('a key without write access fails the send and says what to check', async () => {
    const { settings, stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'manual');
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);
    await estimate(owner, id, '5');

    settings.readOnly = true;
    assert.deepEqual((await send(owner, id)).json(), { sent: 0, failed: 1 });
    const story = (await stateOf(owner, id)).stories[0]!;
    assert.match(story.estimateError!, /write access/);
    assert.equal(story.estimate, '5');
    assert.equal(stored.size, 0);
  });

  test('an issue deleted in Linear is reported on the story', async () => {
    const { deleted } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    const id = await sessionWith(owner, 'linear', [DELETED]);

    deleted.add(DELETED);
    await estimate(owner, id, '5');
    const story = (await stateOf(owner, id)).stories[0]!;
    assert.match(story.estimateError!, /ENG-9 no longer exists in Linear/);
    assert.equal(story.estimate, '5');
  });
});

describe('sending estimates to Jira', () => {
  test('Jira Cloud: the story points field is found for each issue', async () => {
    const { calls, stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await setMode(owner, 'jira', 'automatic');
    const id = await sessionWith(owner, 'jira', ['10001', '10002'], ['½', '1', '5']);

    await estimate(owner, id, '5');
    await estimate(owner, id, '½');

    // Team-managed and company-managed projects have different fields.
    assert.deepEqual(stored.get('10001'), { fieldId: 'customfield_10016', value: 5 });
    assert.deepEqual(stored.get('10002'), { fieldId: 'customfield_10037', value: 0.5 });
    // The fields were asked for through the issue's edit metadata.
    assert.ok(calls.some((call) => call.url.pathname === '/rest/api/3/issue/10001/editmeta'));
    const { stories } = await stateOf(owner, id);
    assert.ok(stories.every((story) => story.estimateSentAt && !story.estimateError));
  });

  test('Jira Data Center: the same, through REST API v2', async () => {
    const { calls, stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', dataCenterDetails);
    await setMode(owner, 'jira', 'manual');
    const id = await sessionWith(owner, 'jira', ['20001']);

    await estimate(owner, id, '13');
    assert.equal(stored.size, 0);
    assert.deepEqual((await send(owner, id)).json(), { sent: 1, failed: 0 });
    assert.deepEqual(stored.get('20001'), { fieldId: 'customfield_12345', value: 13 });
    assert.ok(calls.some((call) => call.url.pathname === '/jira/rest/api/2/issue/20001/editmeta'));
  });

  test('an issue with no story points field, and a card that is not a number, are caught', async () => {
    const { stored } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await setMode(owner, 'jira', 'automatic');
    const id = await sessionWith(owner, 'jira', ['10003', '10001'], ['1', '2', 'M']);

    await estimate(owner, id, '2');
    await estimate(owner, id, 'M');
    assert.equal(stored.size, 0);
    const { stories } = await stateOf(owner, id);
    assert.match(stories[0]!.estimateError!, /WEB-3 has no story points field that can be edited/);
    assert.match(stories[1]!.estimateError!, /Story points are a number, so M cannot be stored on WEB-1/);
    assert.deepEqual(stories.map((story) => story.estimate), ['2', 'M']);
  });

  test('revoked access, a missing permission and a deleted issue are shown on the story', async () => {
    const { settings, deleted } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await setMode(owner, 'jira', 'automatic');
    const id = await sessionWith(owner, 'jira', ['10001', '10002', '10004']);

    settings.rejectEverything = true;
    await estimate(owner, id, '1');
    settings.rejectEverything = false;
    settings.readOnly = true;
    await estimate(owner, id, '2');
    settings.readOnly = false;
    deleted.add('10004');
    await estimate(owner, id, '3');

    const { stories } = await stateOf(owner, id);
    assert.match(stories[0]!.estimateError!, /Jira would not let OpenSCRUM change the issue/);
    assert.match(stories[1]!.estimateError!, /Jira would not let OpenSCRUM change the issue/);
    assert.match(stories[2]!.estimateError!, /WEB-4 no longer exists in Jira/);
    assert.deepEqual(stories.map((story) => story.estimate), ['1', '2', '3']);
    assert.ok(stories.every((story) => story.estimateSentAt === null));
  });
});

describe('who can send, and what is left alone', () => {
  test('typed-in stories are unaffected', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'automatic');
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    await owner('POST', `/api/planning/sessions/${id}/stories`, { title: 'Typed in' });
    const before = calls.length;

    assert.equal((await estimate(owner, id, '5')).statusCode, 204);
    assert.deepEqual((await send(owner, id)).json(), { sent: 0, failed: 0 });
    assert.equal(calls.length, before);
    const story = (await stateOf(owner, id)).stories[0]!;
    assert.equal(story.estimate, '5');
    assert.equal(story.estimateSentAt, null);
    assert.equal(story.estimateError, null);
  });

  test('in a facilitated session only the facilitator can send, as only they can save', async () => {
    const { stored } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await setMode(owner, 'linear', 'manual');
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);
    await owner('POST', `/api/planning/sessions/${id}/facilitated`, { facilitated: true });
    await estimate(owner, id, '5');

    assert.equal((await stateOf(member, id)).canSendEstimates, false);
    assert.equal((await send(member, id)).statusCode, 403);
    assert.equal(stored.size, 0);
    assert.equal((await stateOf(owner, id)).canSendEstimates, true);
    assert.deepEqual((await send(owner, id)).json(), { sent: 1, failed: 0 });
  });

  test("one organisation's setting does not reach another's stories", async () => {
    const { calls } = pretendTrackers();
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    await connect(first, 'linear', linearDetails);
    await setMode(first, 'linear', 'automatic');
    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');
    await connect(second, 'linear', linearDetails);
    const id = await sessionWith(second, 'linear', [FIBONACCI]);

    await estimate(second, id, '5');
    assert.equal(writes(calls).length, 0);
    assert.deepEqual((await stateOf(second, id)).estimateWriteBack, {});
  });
});

describe('connections made with OAuth', () => {
  /** Connects Linear with OAuth, asking for write access or not, as an admin would. */
  async function connectWithOAuth(owner: Visitor, write: boolean) {
    const started = await owner('POST', '/api/trackers/linear/oauth', { write });
    assert.equal(started.statusCode, 200);
    const url = new URL(started.json().url as string);
    const back = await owner(
      'GET',
      `/api/trackers/linear/oauth/callback?${new URLSearchParams({ code: 'linear-code', state: url.searchParams.get('state')! })}`,
    );
    assert.match(String(back.headers.location), /tracker=connected/);
    return url;
  }

  test('write access is only asked for when the admin asks for it', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const read = await owner('POST', '/api/trackers/linear/oauth');
    assert.equal(new URL(read.json().url).searchParams.get('scope'), 'read');
    const write = await owner('POST', '/api/trackers/linear/oauth', { write: true });
    assert.equal(new URL(write.json().url).searchParams.get('scope'), 'read,write');
    const jira = await owner('POST', '/api/trackers/jira/oauth', { write: true });
    assert.deepEqual(new URL(jira.json().url).searchParams.get('scope')!.split(' '), [
      'read:jira-work',
      'offline_access',
      'write:jira-work',
      'read:jira-user',
      'read:space:confluence',
      'read:page:confluence',
      'write:page:confluence',
    ]);
    const jiraRead = await owner('POST', '/api/trackers/jira/oauth');
    assert.ok(!new URL(jiraRead.json().url).searchParams.get('scope')!.includes('write'));
  });

  test('without the write scope, turning write-back on asks to connect again', async () => {
    const { stored } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, false);
    assert.deepEqual((await owner('GET', '/api/trackers/write-back')).json(), [
      { provider: 'linear', method: 'oauth', mode: 'off', canWrite: false },
    ]);

    const refused = await setMode(owner, 'linear', 'manual');
    assert.equal(refused.statusCode, 409);
    assert.match(refused.json().message, /Connect it again with write access/);
    // Turning it off is always fine.
    assert.equal((await setMode(owner, 'linear', 'off')).statusCode, 200);

    await connectWithOAuth(owner, true);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].canWrite, true);
    assert.equal((await setMode(owner, 'linear', 'automatic')).statusCode, 200);
    const id = await sessionWith(member, 'linear', [FIBONACCI]);
    await estimate(member, id, '5');
    assert.equal(stored.get(FIBONACCI), 5);
  });

  test('connecting again without write access turns write-back off', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, true);
    await setMode(owner, 'linear', 'automatic');
    await connectWithOAuth(owner, false);
    const [settings] = (await owner('GET', '/api/trackers/write-back')).json();
    assert.deepEqual(settings, { provider: 'linear', method: 'oauth', mode: 'off', canWrite: false });
    const [row] = await db.execute(sql`select oauth_write, estimate_write_back from tracker_connections`);
    assert.deepEqual({ ...row }, { oauth_write: false, estimate_write_back: 'off' });
  });
  test('a connection without write access cannot send story edits or create issues', async () => {
    const { edits } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, false);
    const id = await sessionWith(owner, 'linear', [FIBONACCI]);
    const story = `/api/planning/sessions/${id}/stories/${(await stateOf(owner, id)).stories[0]!.id}`;
    await owner('POST', `${story}/title`, { title: 'Dark mode everywhere' });

    const refused = await owner('POST', `${story}/send`);
    assert.equal(refused.statusCode, 409);
    assert.match(refused.json().message, /connected without write access/);
    await owner('POST', `/api/planning/sessions/${id}/stories`, { title: 'Typed in' });
    const typed = (await stateOf(owner, id)).stories[1]!.id;
    const create = await owner('POST', `/api/planning/sessions/${id}/stories/${typed}/create-issue`, {
      provider: 'linear',
      projectId: TEAM,
    });
    assert.equal(create.statusCode, 409);
    assert.match(create.json().message, /connected without write access/);
    assert.equal(edits.length, 0);
    // Nor are there any trackers to send to.
    assert.deepEqual((await owner('GET', `${story}/tracker`)).json().targets, []);
  });
});

// ── Sending story edits back ────────────────────────────────────────────────

const storyPath = (meeting: string, storyId: string) => `${meeting}/stories/${storyId}`;
const syncOf = async (call: Visitor, story: string) => (await call('GET', `${story}/tracker`)).json() as StorySync;
const sendStory = async (call: Visitor, story: string) => {
  const response = await call('POST', `${story}/send`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as StorySync;
};

/** A planning session with one imported issue, and the address of its story. */
async function plannedStory(call: Visitor, provider: string, issueId: string) {
  const id = await sessionWith(call, provider, [issueId]);
  const session = `/api/planning/sessions/${id}`;
  return { session, story: storyPath(session, (await stateOf(call, id)).stories[0]!.id) };
}

/** A refinement meeting with one imported issue, and the address of its story. */
async function refinedStory(call: Visitor, provider: string, issueId: string, name = 'Backlog refinement') {
  const meeting = `/api/refinements/${(await call('POST', '/api/refinements', { name })).json().id}`;
  assert.equal((await call('POST', `${meeting}/import`, { provider, issueIds: [issueId] })).statusCode, 204);
  const state = (await call('GET', meeting)).json() as RefinementState;
  return { meeting, story: `${meeting}/stories/${state.stories[0]!.id}` };
}

describe('sending story edits back to the tracker', () => {
  test('Jira Cloud: the title, description and labels are sent, only what changed, keeping what Markdown cannot hold', async () => {
    const { edits, jiraIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const { session, story } = await plannedStory(owner, 'jira', '10005');
    const original = structuredClone(jiraIssues[4]!.fields.description) as { content: unknown[] };

    // Nothing edited yet: nothing waits, and sending writes nothing.
    assert.deepEqual((await syncOf(owner, story)).unsent, []);
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(edits.length, 0);

    const description = (await owner('GET', session)).json().currentStoryDetails.description as string;
    assert.equal(
      description,
      'People sign in with email\\.\n\n[Attachment: open in Jira](https://acme.atlassian.net/browse/WEB-5)\n\nAsk @Ada',
    );
    await owner('POST', `${story}/title`, { title: 'Sign in with a passkey' });
    await owner('POST', `${story}/description`, { description: description.replace('email\\.', 'email or a **passkey**\\.') });
    await owner('POST', `${story}/labels`, { labels: ['web', 'beta', 'web '] });
    assert.deepEqual((await syncOf(owner, story)).unsent, ['title', 'description', 'labels']);

    const sent = await sendStory(owner, story);
    assert.equal(sent.error, null);
    assert.deepEqual(sent.unsent, []);
    assert.ok(sent.sentAt);
    assert.equal(edits.length, 1);
    const { fields, update } = edits[0]!.body;
    assert.equal(fields.summary, 'Sign in with a passkey');
    assert.deepEqual(update.labels, [{ add: 'beta' }, { remove: 'auth' }]);
    // The edited paragraph is new; the screenshot and the mention go back as they were.
    assert.deepEqual(fields.description.content, [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'People sign in with email or a ' },
          { type: 'text', text: 'passkey', marks: [{ type: 'strong' }] },
          { type: 'text', text: '.' },
        ],
      },
      original.content[1],
      original.content[2],
    ]);
    assert.deepEqual(jiraIssues[4]!.fields.labels, ['web', 'beta']);

    // Sending again with nothing changed does nothing.
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(edits.length, 1);
  });

  test('Jira Data Center: the same, written as wiki markup', async () => {
    const { edits, dataCenterIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', dataCenterDetails);
    const { session, story } = await plannedStory(owner, 'jira', '20002');

    const description = (await owner('GET', session)).json().currentStoryDetails.description as string;
    assert.equal(description, '## Why\n\nThey expire in **May**\\.\n\n\\!expiry\\.png\\!');
    await owner('POST', `${story}/description`, {
      description: description.replace('**May**', '**June**, see [the runbook](https://wiki.example.com/certs)'),
    });
    await owner('POST', `${story}/labels`, { labels: ['ops'] });
    await owner('POST', `${story}/title`, { title: 'Rotate the certificates' });

    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(edits.length, 1);
    assert.deepEqual(edits[0]!.body.fields, {
      summary: 'Rotate the certificates',
      // The heading and the image nobody changed are kept as they were written.
      description: 'h2. Why\n\nThey expire in *June*, see [the runbook|https://wiki.example.com/certs].\n\n!expiry.png!',
      labels: ['ops'],
    });
    assert.deepEqual(dataCenterIssues[1]!.fields.labels, ['ops']);
    // Read back, it is what was sent.
    assert.deepEqual((await syncOf(owner, story)).unsent, []);
    await owner('POST', `${story}/refresh`);
    assert.equal(
      (await owner('GET', session)).json().currentStoryDetails.description,
      '## Why\n\nThey expire in **June**, see [the runbook](https://wiki.example.com/certs)\\.\n\n\\!expiry\\.png\\!',
    );
  });

  test("Linear: the same, in Markdown, with labels from the team, refusing one it does not have", async () => {
    const { edits, linearIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const { story } = await plannedStory(owner, 'linear', FIBONACCI);

    await owner('POST', `${story}/title`, { title: 'Dark mode everywhere' });
    await owner('POST', `${story}/description`, { description: '## Why\n\nEyes, at night.' });
    await owner('POST', `${story}/labels`, { labels: ['web', 'urgent'] });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.deepEqual(edits.map((edit) => edit.body), [
      {
        title: 'Dark mode everywhere',
        description: '## Why\n\nEyes, at night.',
        addedLabelIds: ['label-web', 'label-urgent'],
        removedLabelIds: ['label-design'],
      },
    ]);
    assert.deepEqual(linearIssues[0]!.labels, ['web', 'urgent']);

    // A label the team does not have is refused, and nothing is written.
    await owner('POST', `${story}/labels`, { labels: ['web', 'other team'] });
    const refused = await sendStory(owner, story);
    assert.match(refused.error!, /The Linear team Engineering has no label "other team"\. Only the team's existing labels can be added\./);
    assert.deepEqual(refused.unsent, ['labels']);
    assert.equal(edits.length, 1);
    // The refusal stays on the story for everyone to see.
    assert.equal((await syncOf(owner, story)).error, refused.error);
  });

  test('the labels a story can have come from its tracker', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    await connect(owner, 'jira', jiraDetails);
    const linear = await plannedStory(owner, 'linear', FIBONACCI);
    const jira = await plannedStory(owner, 'jira', '10005');
    const labelsOf = async (story: string, query = '') =>
      (await owner('GET', `${story}/labels${query}`)).json() as StoryLabelChoices;

    // The team's own and the workspace's, not another team's.
    assert.deepEqual(await labelsOf(linear.story), { provider: 'linear', labels: ['design', 'urgent', 'web'], freeText: false });
    assert.deepEqual(await labelsOf(jira.story), { provider: 'jira', labels: ['auth', 'beta', 'web'], freeText: true });

    // A typed-in story's come from where it would be created.
    await owner('POST', `${linear.session}/stories`, { title: 'Typed in' });
    const typed = storyPath(linear.session, (await owner('GET', linear.session)).json().stories[1].id);
    assert.equal((await owner('GET', `${typed}/labels?provider=linear`)).statusCode, 409);
    assert.deepEqual((await labelsOf(typed, `?provider=linear&project=${TEAM}`)).labels, ['design', 'urgent', 'web']);
  });

  test('an issue changed in the tracker is refused with nothing written, until the story is refreshed', async () => {
    const { edits, jiraIssues, stamp } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const { session, story } = await plannedStory(owner, 'jira', '10005');
    await owner('POST', `${story}/title`, { title: 'Sign in with a passkey' });

    // Meanwhile, in Jira, someone rewrites the description and moves the labels.
    const issue = jiraIssues[4]!;
    issue.fields.description = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rewritten.' }] }] };
    issue.fields.labels = ['auth'];
    issue.fields.updated = stamp();
    const refused = await sendStory(owner, story);
    assert.equal(
      refused.error,
      'WEB-5 has changed in Jira since it was last read here: its description and labels. Refresh the story to see the changes, then send it again.',
    );
    assert.equal(edits.length, 0);
    assert.equal(issue.fields.summary, 'Sign in');

    // Refreshing picks up the tracker's changes and keeps the title edited here.
    await owner('POST', `${story}/refresh`);
    const state = (await owner('GET', session)).json() as PlanningState;
    assert.equal(state.stories[0]!.title, 'Sign in with a passkey');
    assert.equal(state.currentStoryDetails!.description, 'Rewritten\\.');
    assert.deepEqual(state.currentStoryDetails!.labels, ['auth']);
    assert.deepEqual((await syncOf(owner, story)).unsent, ['title']);
    // The refusal no longer applies once the story has been refreshed.
    assert.equal((await syncOf(owner, story)).error, null);

    // Anything else changed there, which only its updated time shows, is refused too.
    issue.fields.status = { name: 'In Progress' };
    issue.fields.updated = stamp();
    assert.equal(
      (await sendStory(owner, story)).error,
      'WEB-5 has changed in Jira since it was last read here. Refresh the story to see the changes, then send it again.',
    );
    assert.equal(edits.length, 0);

    await owner('POST', `${story}/refresh`);
    const sent = await sendStory(owner, story);
    assert.equal(sent.error, null);
    assert.deepEqual(edits.map((edit) => edit.body), [{ fields: { summary: 'Sign in with a passkey' } }]);
  });

  test('a title edited here is replaced by a refresh when the tracker changed it too', async () => {
    const { linearIssues, stamp } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const { session, story } = await plannedStory(owner, 'linear', FIBONACCI);
    await owner('POST', `${story}/title`, { title: 'Ours' });
    await owner('POST', `${story}/labels`, { labels: ['design', 'web'] });
    linearIssues[0]!.title = 'Theirs';
    linearIssues[0]!.updatedAt = stamp();

    await owner('POST', `${story}/refresh`);
    const state = (await owner('GET', session)).json() as PlanningState;
    assert.equal(state.stories[0]!.title, 'Theirs');
    // The labels were not changed there, so the edit stays.
    assert.deepEqual(state.currentStoryDetails!.labels, ['design', 'web']);
    assert.deepEqual((await syncOf(owner, story)).unsent, ['labels']);
  });

  test("a token without write access, or an issue that has gone, is shown on the story", async () => {
    const { edits, settings, deleted } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const { story } = await plannedStory(owner, 'jira', '10005');
    await owner('POST', `${story}/title`, { title: 'Sign in with a passkey' });

    settings.readOnly = true;
    assert.equal(
      (await sendStory(owner, story)).error,
      'Jira does not let this connection change WEB-5. Check that the connection has write access.',
    );
    settings.readOnly = false;
    deleted.add('10005');
    assert.equal((await sendStory(owner, story)).error, 'WEB-5 no longer exists in Jira, or this connection cannot see it.');
    assert.equal(edits.length, 0);
    // Edits are kept for when it can be sent.
    assert.deepEqual((await syncOf(owner, story)).unsent, ['title']);
  });

  test('in a hosted session only the host can send or create, as only they can save estimates', async () => {
    const { edits } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const { session, story } = await plannedStory(owner, 'linear', FIBONACCI);
    await owner('POST', `${session}/stories`, { title: 'Typed in' });
    const typed = storyPath(session, (await owner('GET', session)).json().stories[1].id);
    await owner('POST', `${session}/facilitated`, { facilitated: true });
    await member('POST', `${story}/description`, { description: 'Edited by a member.' });

    assert.equal((await syncOf(member, story)).canSend, false);
    assert.equal((await member('POST', `${story}/send`)).statusCode, 403);
    assert.equal((await member('POST', `${typed}/create-issue`, { provider: 'linear', projectId: TEAM })).statusCode, 403);
    assert.equal(edits.length, 0);

    assert.equal((await syncOf(owner, story)).canSend, true);
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(edits.length, 1);
  });

  test('a refinement meeting has the same rule', async () => {
    const { edits } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const { meeting, story } = await refinedStory(owner, 'linear', FIBONACCI);
    await owner('POST', `${meeting}/facilitated`, { facilitated: true });
    await member('POST', `${story}/notes`, { notes: 'Agreed.' });
    assert.equal((await member('POST', `${story}/send`)).statusCode, 403);
    assert.equal((await member('POST', `${story}/split-issues`, { provider: 'linear', projectId: TEAM })).statusCode, 403);
    assert.equal(edits.length, 0);
  });
});

describe('acceptance criteria and notes from refinement', () => {
  test('the criteria are a checklist section of the description, replaced when sent again', async () => {
    const { edits, jiraIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const { meeting, story } = await refinedStory(owner, 'jira', '10005');
    const original = structuredClone(jiraIssues[4]!.fields.description) as { content: unknown[] };
    const criterion = async (text: string) => {
      await owner('POST', `${story}/criteria`, { text });
      return ((await owner('GET', meeting)).json() as RefinementState).criteria.find((entry) => entry.text === text)!.id;
    };

    const mobile = await criterion('Works on mobile.');
    await criterion('Has tests');
    await owner('POST', `${meeting}/criteria/${mobile}/done`, { done: true });
    assert.deepEqual((await syncOf(owner, story)).unsent, ['criteria']);
    assert.equal((await sendStory(owner, story)).error, null);

    const written = () => jiraIssues[4]!.fields.description as { content: unknown[] };
    assert.equal(
      adfToMarkdown(written(), 'https://acme.atlassian.net/browse/WEB-5'),
      'People sign in with email\\.\n\n[Attachment: open in Jira](https://acme.atlassian.net/browse/WEB-5)\n\nAsk @Ada\n\n' +
        '## Acceptance criteria\n\n- [x] Works on mobile\\.\n- [ ] Has tests',
    );
    // The rest of the description is as it was, attachment and mention included.
    assert.deepEqual(written().content.slice(0, 3), original.content);
    assert.deepEqual(
      (written().content[4] as { content: { attrs: { state: string } }[] }).content.map((item) => item.attrs.state),
      ['DONE', 'TODO'],
    );

    // Another criterion: the section is replaced, not added again.
    await criterion('Works offline');
    assert.deepEqual((await syncOf(owner, story)).unsent, ['criteria']);
    assert.equal((await sendStory(owner, story)).error, null);
    const markdown = adfToMarkdown(written(), 'https://acme.atlassian.net/browse/WEB-5')!;
    assert.equal(markdown.match(/Acceptance criteria/g)!.length, 1);
    assert.match(markdown, /## Acceptance criteria\n\n- \[x\] Works on mobile\\\.\n- \[ \] Has tests\n- \[ \] Works offline$/);
    assert.deepEqual(written().content.slice(0, 3), original.content);
    assert.equal(edits.length, 2);

    // Nothing changed since: nothing is sent.
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(edits.length, 2);
  });

  test('Jira Data Center: the section is wiki markup, and reads back as the same checklist', async () => {
    const { dataCenterIssues } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', dataCenterDetails);
    const { meeting, story } = await refinedStory(owner, 'jira', '20002');
    await owner('POST', `${story}/criteria`, { text: 'Alerts a week before' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(
      dataCenterIssues[1]!.fields.description,
      'h2. Why\n\nThey expire in *May*.\n\n!expiry.png!\n\nh2. Acceptance criteria\n\n* \\[ \\] Alerts a week before',
    );
    await owner('POST', `${story}/refresh`);
    assert.equal(
      ((await owner('GET', meeting)).json() as RefinementState).currentStoryDetails!.description,
      '## Why\n\nThey expire in **May**\\.\n\n\\!expiry\\.png\\!\n\n## Acceptance criteria\n\n- [ ] Alerts a week before',
    );
    // Read back, nothing is waiting.
    assert.deepEqual((await syncOf(owner, story)).unsent, []);
  });

  test('the notes are one comment per meeting, changed in place when sent again', async () => {
    const { edits, linearComments } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const first = await refinedStory(owner, 'linear', FIBONACCI, 'Sprint 12 refinement');

    await owner('POST', `${first.story}/notes`, { notes: 'Keep the toggle.' });
    assert.deepEqual((await syncOf(owner, first.story)).unsent, ['notes']);
    assert.equal((await sendStory(owner, first.story)).error, null);
    await owner('POST', `${first.story}/notes`, { notes: 'Keep the toggle, and follow the system setting.' });
    assert.equal((await sendStory(owner, first.story)).error, null);

    const comments = edits.filter((edit) => edit.kind === 'comment');
    assert.deepEqual(
      comments.map((comment) => [comment.body.operation, comment.body.commentId]),
      [
        ['createComment', 'comment-1'],
        ['updateComment', 'comment-1'],
      ],
    );
    assert.equal(
      linearComments.get('comment-1')!.body,
      '**Refinement notes: Sprint 12 refinement**\n\nKeep the toggle, and follow the system setting.',
    );
    // Never in the description.
    assert.equal(edits.filter((edit) => edit.kind === 'edit').length, 0);

    // Another meeting has a comment of its own.
    const second = await refinedStory(owner, 'linear', FIBONACCI, 'Sprint 13 refinement');
    await owner('POST', `${second.story}/notes`, { notes: 'Ship it.' });
    assert.equal((await sendStory(owner, second.story)).error, null);
    assert.equal(linearComments.size, 2);
    assert.equal(linearComments.get('comment-1')!.body.endsWith('system setting.'), true);
  });

  test('two sends at once post the notes once', async () => {
    const { settings, linearComments } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const { story } = await refinedStory(owner, 'linear', FIBONACCI);
    await owner('POST', `${story}/notes`, { notes: 'Keep the toggle.' });

    settings.delay = 100;
    const [first, second] = await Promise.all([sendStory(owner, story), sendStory(owner, story)]);
    assert.equal(linearComments.size, 1);
    // One of them found the other sending.
    assert.deepEqual([first.busy, second.busy].sort(), [false, true]);
    settings.delay = 0;
    assert.deepEqual((await syncOf(owner, story)).unsent, []);
  });

  test("Jira: the notes comment is written in Jira's format, and changed in place", async () => {
    const { edits } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const { story } = await refinedStory(owner, 'jira', '10005');
    await owner('POST', `${story}/notes`, { notes: 'Use *passkeys*.' });
    assert.equal((await sendStory(owner, story)).error, null);
    const [posted] = edits;
    assert.equal(posted!.body.method, 'POST');
    assert.deepEqual(posted!.body.body.content[1], {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Use ' },
        { type: 'text', text: 'passkeys', marks: [{ type: 'em' }] },
        { type: 'text', text: '.' },
      ],
    });

    // Updated in place when sent again.
    await owner('POST', `${story}/notes`, { notes: 'Use passkeys and email.' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.deepEqual([edits[1]!.body.method, edits[1]!.body.commentId], ['PUT', posted!.body.commentId]);
  });
});

describe('creating stories in the tracker', () => {
  test('a typed-in story is created once, however many requests arrive together, and linked to its issue', async () => {
    const { edits, settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const session = `/api/planning/sessions/${id}`;
    await owner('POST', `${session}/stories`, { title: 'Offline mode', description: 'Works on a **train**.' });
    const story = storyPath(session, (await stateOf(owner, id)).stories[0]!.id);
    await owner('POST', `${story}/labels`, { labels: ['web'] });

    settings.delay = 100;
    const responses = await Promise.all([
      owner('POST', `${story}/create-issue`, { provider: 'linear', projectId: TEAM }),
      owner('POST', `${story}/create-issue`, { provider: 'linear', projectId: TEAM }),
    ]);
    assert.deepEqual(responses.map((response) => response.statusCode), [200, 200]);
    const creates = edits.filter((edit) => edit.kind === 'create');
    assert.equal(creates.length, 1);
    assert.deepEqual(creates[0]!.body, {
      teamId: TEAM,
      title: 'Offline mode',
      description: 'Works on a **train**.',
      labelIds: ['label-web'],
    });

    // Linked like an imported story.
    const [linked] = (await stateOf(owner, id)).stories;
    assert.deepEqual(
      { source: linked!.source, key: linked!.externalKey, url: linked!.externalUrl },
      { source: 'linear', key: 'ENG-101', url: 'https://linear.app/acme/issue/ENG-101' },
    );
    const sync = await syncOf(owner, story);
    assert.equal(sync.error, null);
    assert.deepEqual(sync.unsent, []);
    assert.equal(sync.busy, false);
    // Created once: asking again is refused, and an edit is sent to the issue.
    assert.equal((await owner('POST', `${story}/create-issue`, { provider: 'linear', projectId: TEAM })).statusCode, 409);
    await owner('POST', `${story}/title`, { title: 'Offline mode for trains' });
    settings.delay = 0;
    assert.equal((await sendStory(owner, story)).error, null);
    assert.deepEqual(edits.at(-1)!.body, { title: 'Offline mode for trains' });
  });

  test("Jira: the story goes to the organisation's default unless the request says where", async () => {
    const { edits } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const session = `/api/planning/sessions/${id}`;
    await owner('POST', `${session}/stories`, { title: 'Export to CSV', description: '- [ ] Has a header row' });
    const story = storyPath(session, (await stateOf(owner, id)).stories[0]!.id);

    const nowhere = await owner('POST', `${story}/create-issue`, { provider: 'jira' });
    assert.equal(nowhere.statusCode, 409);
    assert.match(nowhere.json().message, /Choose where in Jira the story goes/);
    const noType = await owner('POST', `${story}/create-issue`, { provider: 'jira', projectId: '10000' });
    assert.equal(noType.statusCode, 400);

    await db.execute(
      sql`update tracker_connections set action_destination = ${JSON.stringify({
        projectId: '10000',
        projectName: 'Website (WEB)',
        issueTypeId: '10001',
        issueTypeName: 'Story',
      })}::jsonb`,
    );
    assert.deepEqual((await syncOf(owner, story)).targets, [
      { provider: 'jira', destination: { projectId: '10000', projectName: 'Website (WEB)', issueTypeId: '10001', issueTypeName: 'Story' } },
    ]);
    const created = (await owner('POST', `${story}/create-issue`, { provider: 'jira' })).json() as StorySync;
    assert.equal(created.error, null);
    assert.equal(created.externalKey, 'NEW-1');
    const { fields } = edits[0]!.body;
    assert.deepEqual([fields.project, fields.issuetype, fields.summary], [{ id: '10000' }, { id: '10001' }, 'Export to CSV']);
    assert.deepEqual(fields.description.content[0].type, 'taskList');
    assert.equal(fields.labels, undefined);

    // What Jira refuses is kept on the story, which stays typed in.
    await owner('POST', `${session}/stories`, { title: 'Elsewhere' });
    const other = storyPath(session, (await stateOf(owner, id)).stories[1]!.id);
    const refused = (await owner('POST', `${other}/create-issue`, { provider: 'jira', projectId: '10009', issueTypeId: '10001' })).json() as StorySync;
    assert.match(refused.error!, /Jira would not create the issue: project: Specify a valid project ID or key/);
    assert.equal(refused.source, null);
  });

  test('a typed-in refinement story is created with its criteria and notes', async () => {
    const { edits, linearComments } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const meeting = `/api/refinements/${(await owner('POST', '/api/refinements', { name: 'Refinement' })).json().id}`;
    await owner('POST', `${meeting}/stories`, { title: 'Offline mode', description: 'On trains.' });
    const story = `${meeting}/stories/${((await owner('GET', meeting)).json() as RefinementState).stories[0]!.id}`;
    await owner('POST', `${story}/criteria`, { text: 'Syncs when back online' });
    await owner('POST', `${story}/notes`, { notes: 'Start with reading.' });

    const created = (await owner('POST', `${story}/create-issue`, { provider: 'linear', projectId: TEAM })).json() as StorySync;
    assert.equal(created.error, null);
    assert.equal(created.externalKey, 'ENG-101');
    assert.deepEqual(created.unsent, []);
    assert.equal(
      edits[0]!.body.description,
      'On trains.\n\n## Acceptance criteria\n\n- [ ] Syncs when back online',
    );
    assert.equal(linearComments.get('comment-1')!.body, '**Refinement notes: Refinement**\n\nStart with reading.');
  });

  test("a Split's stories are created in the tracker, each once, linking back to the story they came from", async () => {
    const { edits, settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const { meeting, story } = await refinedStory(owner, 'jira', '10005');
    const target = { provider: 'jira', projectId: '10000', issueTypeId: '10001' };
    assert.equal((await owner('POST', `${story}/split-issues`, target)).statusCode, 409);
    await owner('POST', `${story}/outcome`, { outcome: 'split', splitTitles: ['Sign in with a passkey', 'Sign in with email'] });

    settings.delay = 100;
    const [first, second] = await Promise.all([
      owner('POST', `${story}/split-issues`, target),
      owner('POST', `${story}/split-issues`, target),
    ]);
    assert.deepEqual([first.statusCode, second.statusCode], [200, 200]);
    const creates = edits.filter((edit) => edit.kind === 'create');
    assert.deepEqual(creates.map((edit) => edit.body.fields.summary).sort(), ['Sign in with a passkey', 'Sign in with email']);
    assert.deepEqual(creates[0]!.body.fields.description.content, [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Split from ' },
          { type: 'text', text: 'WEB-5', marks: [{ type: 'link', attrs: { href: 'https://acme.atlassian.net/browse/WEB-5' } }] },
          { type: 'text', text: '.' },
        ],
      },
    ]);

    const { splits } = await syncOf(owner, story);
    assert.deepEqual(
      splits.map(({ title, source, externalKey, error, creating }) => ({ title, source, error, creating, linked: Boolean(externalKey) })),
      [
        { title: 'Sign in with a passkey', source: 'jira', error: null, creating: false, linked: true },
        { title: 'Sign in with email', source: 'jira', error: null, creating: false, linked: true },
      ],
    );
    // Asking again creates nothing more.
    settings.delay = 0;
    await owner('POST', `${story}/split-issues`, target);
    assert.equal(edits.filter((edit) => edit.kind === 'create').length, 2);
    // The meeting still lists the split as it was.
    assert.deepEqual(((await owner('GET', meeting)).json() as RefinementState).splitTitles, ['Sign in with a passkey', 'Sign in with email']);
  });
});
