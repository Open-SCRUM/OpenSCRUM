import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import type { RetrospectiveState } from '@openscrum/shared';

const {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
} = await import('./testing.ts');
type Visitor = Awaited<ReturnType<typeof organisationWithMember>>['owner'];
// Imported after the testing module, which points everything at the test database.
const { config } = await import('./config.ts');
const { trackerConnections } = await import('./db/schema.ts');
const { and, eq } = await import('drizzle-orm');

const jiraDetails = { siteUrl: 'acme.atlassian.net', email: 'owner@example.com', token: 'good-jira-token' };
const dataCenterDetails = {
  deployment: 'datacenter',
  siteUrl: 'https://jira.example.com/jira',
  token: 'good-personal-access-token',
};
const linearDetails = { token: 'good-linear-key' };

const TEAM = '00000000-0000-4000-8000-000000000001';
const OTHER_TEAM = '00000000-0000-4000-8000-000000000002';

type Call = { method: string; url: URL; authorization: string | null; body: any };
/** An issue the pretend trackers were asked to create. */
type Created = { provider: 'jira' | 'datacenter' | 'linear'; key: string; fields: any };

/**
 * Replaces `fetch` with pretend Jira Cloud, Jira Data Center and Linear
 * services that create issues and look people up by email address, and
 * returns the requests made and the issues created. The SDKs the adapters use
 * send their requests through `fetch`, so this exercises them for real.
 *
 * - `settings.readOnly` accepts the credentials but refuses to create anything.
 * - `settings.delay` makes creating an issue take this many milliseconds, so
 *   that requests made together really do overlap.
 * - `settings.requiredField` makes Jira refuse an issue because of a required
 *   field the create screen has no default for.
 */
function pretendTrackers() {
  const calls: Call[] = [];
  const created: Created[] = [];
  const settings = { readOnly: false, delay: 0, requiredField: false };
  let counter = 0;

  /** The people each tracker knows, by email address. */
  const jiraPeople = [{ accountId: 'jira-account-1', emailAddress: 'member@example.com', active: true }];
  const dataCenterPeople = [{ name: 'jmember', emailAddress: 'member@example.com', active: true }];
  const linearPeople = [{ id: 'linear-user-1', email: 'member@example.com' }];

  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const authorization = new Headers(init.headers).get('authorization');
    const raw = typeof init.body === 'string' ? init.body : init.body?.toString();
    const body = raw?.startsWith('{') ? JSON.parse(raw) : undefined;
    calls.push({ method, url, authorization, body });

    /** A Jira REST API: `prefix` is where it lives, `accepted` the Authorization it takes. */
    const jira = async (
      prefix: string,
      accepted: string,
      kind: 'jira' | 'datacenter',
      people: { emailAddress: string }[],
    ) => {
      if (!url.pathname.startsWith(prefix)) return new Response('', { status: 404 });
      if (authorization !== accepted) return new Response('', { status: 401 });
      const path = url.pathname.slice(prefix.length);
      if (path === '/myself') return Response.json({ displayName: 'Owner' });
      if (path === '/project/search') {
        return Response.json({ values: [{ id: '10000', key: 'WEB', name: 'Website' }], isLast: true, total: 1, startAt: 0, maxResults: 100 });
      }
      if (path === '/project') return Response.json([{ id: '10000', key: 'WEB', name: 'Website' }]);
      if (path === '/issue/createmeta/10000/issuetypes') {
        const types = [
          { id: '10001', name: 'Task', subtask: false },
          { id: '10002', name: 'Epic', subtask: false },
          { id: '10003', name: 'Sub-task', subtask: true },
        ];
        return Response.json(
          kind === 'jira'
            ? { issueTypes: types, startAt: 0, maxResults: 50, total: 3 }
            : { values: types, startAt: 0, maxResults: 50, total: 3, isLast: true },
        );
      }
      if (path === '/user/search') {
        // Cloud searches by `query`, Data Center by `username`; both match on email address too.
        const text = (url.searchParams.get('query') ?? url.searchParams.get('username') ?? '').toLowerCase();
        return Response.json(people.filter((person) => person.emailAddress.toLowerCase() === text));
      }
      if (path === '/issue' && method === 'POST') {
        if (settings.delay) await new Promise((resolve) => setTimeout(resolve, settings.delay));
        if (settings.readOnly) return new Response('', { status: 403 });
        const { fields } = body;
        if (fields.project.id !== '10000') {
          return Response.json({ errorMessages: [], errors: { project: 'Specify a valid project ID or key' } }, { status: 400 });
        }
        if (settings.requiredField || fields.issuetype.id === '10002') {
          return Response.json({ errorMessages: [], errors: { customfield_10011: 'Epic Name is required.' } }, { status: 400 });
        }
        counter += 1;
        const key = `WEB-${counter}`;
        created.push({ provider: kind, key, fields });
        return Response.json({ id: String(20000 + counter), key, self: `${url.origin}${prefix}/issue/${20000 + counter}` }, { status: 201 });
      }
      return new Response('', { status: 404 });
    };

    if (url.hostname === 'acme.atlassian.net') {
      return jira('/rest/api/3', `Basic ${btoa(`${jiraDetails.email}:${jiraDetails.token}`)}`, 'jira', jiraPeople);
    }
    if (url.hostname === 'jira.example.com') {
      return jira('/jira/rest/api/2', `Bearer ${dataCenterDetails.token}`, 'datacenter', dataCenterPeople);
    }

    if (url.hostname === 'api.linear.app') {
      const graphqlError = (type: string, code: string, statusCode: number, message: string) =>
        Response.json({ errors: [{ message, extensions: { type, code, statusCode } }] }, { status: statusCode });
      if (authorization !== linearDetails.token) {
        return graphqlError('authentication error', 'AUTHENTICATION_ERROR', 401, 'Authentication required, not authenticated');
      }
      const operation = /(?:query|mutation) (\w+)/.exec(body.query)?.[1];
      if (operation === 'organization') {
        return Response.json({ data: { organization: { id: 'org', name: 'Acme', projectStatuses: [] } } });
      }
      if (operation === 'teams') {
        return Response.json({
          data: { teams: { nodes: [{ id: TEAM, name: 'Engineering', key: 'ENG' }], pageInfo: { hasNextPage: false } } },
        });
      }
      if (operation === 'users') {
        const email = body.variables.filter?.email?.eqIgnoreCase?.toLowerCase();
        return Response.json({
          data: {
            users: {
              nodes: linearPeople.filter((person) => person.email === email),
              pageInfo: { hasNextPage: false },
            },
          },
        });
      }
      if (operation === 'createIssue') {
        if (settings.delay) await new Promise((resolve) => setTimeout(resolve, settings.delay));
        if (settings.readOnly) return graphqlError('forbidden', 'FORBIDDEN', 403, 'Forbidden');
        const { input } = body.variables;
        if (input.teamId !== TEAM) {
          return graphqlError('invalid input', 'INPUT_ERROR', 400, 'Entity not found: Team');
        }
        counter += 1;
        const key = `ENG-${counter}`;
        created.push({ provider: 'linear', key, fields: input });
        return Response.json({
          data: { issueCreate: { success: true, lastSyncId: 1, issue: { id: `issue-${counter}` } } },
        });
      }
      if (operation === 'createdIssue') {
        const id = String(body.variables.id);
        const key = `ENG-${id.replace('issue-', '')}`;
        return Response.json({
          data: {
            issue: {
              id,
              identifier: key,
              title: created.find((issue) => issue.key === key)?.fields.title ?? '',
              url: `https://linear.app/acme/issue/${key}`,
            },
          },
        });
      }
    }
    return new Response('', { status: 404 });
  };
  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);

  return { calls, created, settings };
}

afterEach(() => mock.restoreAll());

const base = '/api/retrospectives';
const connect = (call: Visitor, provider: string, details: object) =>
  call('PUT', `/api/trackers/${provider}`, details);
const act = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${base}/${id}/${path}`, body);
const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${base}/${id}`)).json() as RetrospectiveState;
const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

/** A retrospective in the discuss step, which is where action items are agreed. */
async function discussion(call: Visitor) {
  const id = (await call('POST', base, { name: 'Sprint 12' })).json().id as string;
  for (const from of ['write', 'group', 'vote']) {
    assert.equal((await act(call, id, 'next', { from })).statusCode, 204);
  }
  return id;
}

const addAction = async (call: Visitor, id: string, title: string, ownerId?: string) => {
  assert.equal((await act(call, id, 'actions', { title, ownerId })).statusCode, 204);
};

/** Chooses where in Linear action items go. */
const chooseTeam = (call: Visitor, id: string) =>
  act(call, id, 'send-destination', {
    provider: 'linear',
    destination: { projectId: TEAM, projectName: 'Engineering (ENG)' },
  });
const chooseProject = (call: Visitor, id: string, issueTypeId = '10001') =>
  act(call, id, 'send-destination', {
    provider: 'jira',
    destination: { projectId: '10000', projectName: 'Website (WEB)', issueTypeId, issueTypeName: 'Task' },
  });

const sendOne = (call: Visitor, id: string, itemId: string, provider: string) =>
  act(call, id, `actions/${itemId}/send`, { provider });
const sendAll = (call: Visitor, id: string, provider: string) => act(call, id, 'send-all', { provider });

describe('sending action items to a tracker', () => {
  test('the controls are only offered for a connection that can create issues', async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build');
    assert.deepEqual((await stateFor(member, id)).sendTo, []);

    await connect(owner, 'linear', linearDetails);
    assert.deepEqual((await stateFor(member, id)).sendTo, [{ provider: 'linear', destination: null }]);

    // Connected with OAuth but without write access: nothing is offered, and nothing can be sent.
    const organisationId = await activeOrganisation(owner);
    const ours = eq(trackerConnections.organizationId, organisationId);
    await db.update(trackerConnections).set({ method: 'oauth', oauthWrite: false }).where(ours);
    assert.deepEqual((await stateFor(member, id)).sendTo, []);
    const [item] = (await stateFor(owner, id)).actions;
    assert.equal((await sendOne(member, id, item!.id, 'linear')).statusCode, 404);
    assert.equal((await sendAll(member, id, 'linear')).statusCode, 404);
    assert.equal((await member('GET', `${base}/send/linear/projects`)).statusCode, 404);

    await db.update(trackerConnections).set({ oauthWrite: true }).where(ours);
    assert.deepEqual((await stateFor(member, id)).sendTo, [{ provider: 'linear', destination: null }]);
  });

  test('Linear: the issue has the text as title, links back, and is assigned by email address', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build', await userIdOf(member));
    const [item] = (await stateFor(owner, id)).actions;

    // Nowhere is chosen yet.
    assert.equal((await sendOne(member, id, item!.id, 'linear')).statusCode, 409);

    // The choices on offer are the tracker's own.
    assert.deepEqual((await owner('GET', `${base}/send/linear/projects`)).json(), [
      { id: TEAM, name: 'Engineering (ENG)' },
    ]);
    assert.equal((await chooseTeam(member, id)).statusCode, 204);
    assert.deepEqual((await stateFor(owner, id)).sendTo, [
      { provider: 'linear', destination: { projectId: TEAM, projectName: 'Engineering (ENG)' } },
    ]);

    assert.equal((await sendOne(owner, id, item!.id, 'linear')).statusCode, 204);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.fields.title, 'Fix the build');
    assert.equal(created[0]!.fields.teamId, TEAM);
    assert.equal(created[0]!.fields.assigneeId, 'linear-user-1');
    assert.ok(created[0]!.fields.description.includes(`${config.PUBLIC_URL}/retrospectives/${id}`));

    const [sent] = (await stateFor(member, id)).actions;
    assert.deepEqual(sent!.sent, {
      provider: 'linear',
      key: 'ENG-1',
      url: 'https://linear.app/acme/issue/ENG-1',
    });
    assert.equal(sent!.sendError, null);

    // It cannot be sent twice.
    assert.equal((await sendOne(member, id, item!.id, 'linear')).statusCode, 204);
    assert.equal((await sendAll(member, id, 'linear')).statusCode, 204);
    assert.equal(created.length, 1);
  });

  test('an owner without a matching account leaves the issue unassigned, without an error', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await discussion(owner);
    // The owner's address is not one Linear knows, and the second has no owner.
    await addAction(owner, id, 'Tidy the backlog', await userIdOf(owner));
    await addAction(owner, id, 'Book a room');
    await chooseTeam(owner, id);

    assert.equal((await sendAll(member, id, 'linear')).statusCode, 204);
    assert.equal(created.length, 2);
    assert.ok(created.every((issue) => !('assigneeId' in issue.fields)));
    const state = await stateFor(owner, id);
    assert.ok(state.actions.every((item) => item.sent && item.sendError === null));
  });

  test('Jira Cloud: an issue of the chosen type, with a link back, assigned by email address', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build', await userIdOf(member));
    await addAction(owner, id, 'Tidy the backlog', await userIdOf(owner));
    const [fix, tidy] = (await stateFor(owner, id)).actions;

    assert.equal((await sendOne(owner, id, fix!.id, 'jira')).statusCode, 409);
    assert.deepEqual((await owner('GET', `${base}/send/jira/projects`)).json(), [
      { id: '10000', name: 'Website (WEB)' },
    ]);
    // Sub-tasks cannot be created on their own, so they are not offered.
    assert.deepEqual((await owner('GET', `${base}/send/jira/projects/10000/issue-types`)).json(), [
      { id: '10001', name: 'Task' },
      { id: '10002', name: 'Epic' },
    ]);
    // Jira needs the issue type as well.
    assert.equal(
      (await act(owner, id, 'send-destination', { provider: 'jira', destination: { projectId: '10000', projectName: 'Website (WEB)' } })).statusCode,
      400,
    );
    assert.equal((await chooseProject(owner, id)).statusCode, 204);

    assert.equal((await sendOne(member, id, fix!.id, 'jira')).statusCode, 204);
    assert.equal((await sendOne(member, id, tidy!.id, 'jira')).statusCode, 204);
    assert.equal(created.length, 2);
    const [first, second] = created;
    assert.equal(first!.fields.summary, 'Fix the build');
    assert.deepEqual(first!.fields.project, { id: '10000' });
    assert.deepEqual(first!.fields.issuetype, { id: '10001' });
    assert.deepEqual(first!.fields.assignee, { accountId: 'jira-account-1' });
    // Jira Cloud takes its own document format, with the retrospective as a link.
    assert.equal(first!.fields.description.type, 'doc');
    assert.ok(JSON.stringify(first!.fields.description).includes(`${config.PUBLIC_URL}/retrospectives/${id}`));
    // The owner has no account with that address.
    assert.equal('assignee' in second!.fields, false);

    const state = await stateFor(owner, id);
    assert.deepEqual(state.actions[0]!.sent, {
      provider: 'jira',
      key: 'WEB-1',
      url: 'https://acme.atlassian.net/browse/WEB-1',
    });
  });

  test('Jira Data Center: the same, with its own user and description formats', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', dataCenterDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build', await userIdOf(member));
    const [fix] = (await stateFor(owner, id)).actions;
    await chooseProject(owner, id);

    assert.equal((await owner('GET', `${base}/send/jira/projects/10000/issue-types`)).json().length, 2);
    assert.equal((await sendOne(owner, id, fix!.id, 'jira')).statusCode, 204);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.provider, 'datacenter');
    assert.deepEqual(created[0]!.fields.assignee, { name: 'jmember' });
    assert.equal(typeof created[0]!.fields.description, 'string');
    assert.ok(created[0]!.fields.description.includes(`${config.PUBLIC_URL}/retrospectives/${id}`));
    assert.equal((await stateFor(owner, id)).actions[0]!.sent!.url, 'https://jira.example.com/jira/browse/WEB-1');
  });

  test('what the tracker says is wrong is shown on the action item, and it can be sent again', async () => {
    const { created, settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    await connect(owner, 'linear', linearDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build');
    const [item] = (await stateFor(owner, id)).actions;
    const errorOf = async () => (await stateFor(owner, id)).actions[0]!;

    // A required field Jira will not fill in itself.
    await chooseProject(owner, id, '10002');
    assert.equal((await sendOne(owner, id, item!.id, 'jira')).statusCode, 204);
    assert.match((await errorOf()).sendError!, /customfield_10011: Epic Name is required\. Give that field a default value/);
    assert.equal((await errorOf()).sent, null);

    // A project that is not there.
    await act(owner, id, 'send-destination', {
      provider: 'jira',
      destination: { projectId: '99999', projectName: 'Gone', issueTypeId: '10001' },
    });
    await sendOne(owner, id, item!.id, 'jira');
    assert.match((await errorOf()).sendError!, /Specify a valid project ID or key/);

    // A connection that is not allowed to create issues.
    settings.readOnly = true;
    await chooseProject(owner, id);
    await sendOne(owner, id, item!.id, 'jira');
    assert.match((await errorOf()).sendError!, /does not let this connection create issues/);
    await chooseTeam(owner, id);
    await sendOne(owner, id, item!.id, 'linear');
    assert.match((await errorOf()).sendError!, /does not let this connection create issues/);

    // A team that is not there.
    settings.readOnly = false;
    await act(owner, id, 'send-destination', {
      provider: 'linear',
      destination: { projectId: OTHER_TEAM, projectName: 'Gone' },
    });
    await sendOne(owner, id, item!.id, 'linear');
    assert.match((await errorOf()).sendError!, /Entity not found: Team/);
    assert.equal(created.length, 0);

    // Once it is put right, sending again works, and the message is gone.
    await chooseTeam(owner, id);
    await sendOne(owner, id, item!.id, 'linear');
    assert.equal(created.length, 1);
    const sent = await errorOf();
    assert.equal(sent.sendError, null);
    assert.equal(sent.sent?.key, 'ENG-1');
  });

  test('send all sends the open action items that have not been sent, once each', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await discussion(owner);
    for (const title of ['One', 'Two', 'Three', 'Four']) await addAction(owner, id, title);
    await chooseTeam(owner, id);
    const items = (await stateFor(owner, id)).actions;
    // Two is done already, and One has been sent by itself.
    await act(owner, id, `actions/${items[1]!.id}/done`, { done: true });
    await sendOne(owner, id, items[0]!.id, 'linear');
    assert.equal(created.length, 1);

    assert.equal((await sendAll(member, id, 'linear')).statusCode, 204);
    assert.deepEqual(created.map((issue) => issue.fields.title), ['One', 'Three', 'Four']);
    const state = await stateFor(owner, id);
    assert.deepEqual(state.actions.map((item) => item.sent?.key ?? null), ['ENG-1', null, 'ENG-2', 'ENG-3']);

    assert.equal((await sendAll(owner, id, 'linear')).statusCode, 204);
    assert.equal(created.length, 3);
  });

  test('two requests at once create one issue', async () => {
    const { created, settings } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build');
    await addAction(owner, id, 'Book a room');
    await chooseTeam(owner, id);
    const [item] = (await stateFor(owner, id)).actions;

    // Slow enough that the second request arrives while the first is still creating the issue.
    settings.delay = 150;
    const responses = await Promise.all([
      sendOne(owner, id, item!.id, 'linear'),
      sendOne(member, id, item!.id, 'linear'),
      sendOne(owner, id, item!.id, 'linear'),
    ]);
    assert.deepEqual(responses.map((response) => response.statusCode), [204, 204, 204]);
    assert.equal(created.length, 1);

    // Pressing Send all together creates each remaining item once.
    await Promise.all([sendAll(owner, id, 'linear'), sendAll(member, id, 'linear')]);
    assert.deepEqual(created.map((issue) => issue.fields.title).sort(), ['Book a room', 'Fix the build']);
  });

  test('a failed send releases the item, so a request that fails does not block the next one', async () => {
    const { created, settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build');
    await chooseProject(owner, id);
    const [item] = (await stateFor(owner, id)).actions;

    settings.requiredField = true;
    await sendOne(owner, id, item!.id, 'jira');
    assert.equal(created.length, 0);
    settings.requiredField = false;
    await sendOne(owner, id, item!.id, 'jira');
    assert.equal(created.length, 1);
  });

  test('an organisation only uses its own connection, destination and action items', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner, 'linear', linearDetails);
    const id = await discussion(owner);
    await addAction(owner, id, 'Fix the build');
    await chooseTeam(owner, id);
    const [item] = (await stateFor(owner, id)).actions;

    // Another organisation, on a server where people can have several of them.
    const other = visitor(hosted);
    await signUp(other, 'outsider@example.com');
    await createOrganisation(other, 'Other');
    await connect(other, 'linear', linearDetails);
    const otherId = await discussion(other);
    await addAction(other, otherId, 'Their item');
    const [theirs] = (await stateFor(other, otherId)).actions;

    // Their destination is their own: choosing it for them did not touch ours.
    assert.deepEqual((await stateFor(other, otherId)).sendTo, [{ provider: 'linear', destination: null }]);
    assert.equal((await sendOne(other, otherId, theirs!.id, 'linear')).statusCode, 409);

    // Our retrospective and items are not theirs to see or send.
    assert.equal((await sendOne(other, id, item!.id, 'linear')).statusCode, 404);
    assert.equal((await sendAll(other, id, 'linear')).statusCode, 404);
    assert.equal((await chooseTeam(other, id)).statusCode, 404);
    // Nor can an item of theirs be sent through our retrospective, or ours through theirs.
    assert.equal((await sendOne(owner, id, theirs!.id, 'linear')).statusCode, 404);
    assert.equal((await sendOne(other, otherId, item!.id, 'linear')).statusCode, 404);
    assert.equal(created.length, 0);

    // An organisation with no connection to Jira cannot send to it.
    assert.equal((await sendOne(member, id, item!.id, 'jira')).statusCode, 404);
    assert.equal((await sendOne(member, id, item!.id, 'asana')).statusCode, 400);

    // And sending ours still works, for ours only.
    await sendOne(member, id, item!.id, 'linear');
    assert.equal(created.length, 1);
    assert.equal((await stateFor(other, otherId)).actions[0]!.sent, null);
    const [theirConnection] = await db
      .select()
      .from(trackerConnections)
      .where(and(eq(trackerConnections.organizationId, await activeOrganisation(other))));
    assert.equal(theirConnection!.actionDestination, null);
  });
});
