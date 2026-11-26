import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  standupDayOf,
  type ActionItem,
  type ActionItemList,
  type HealthCheckState,
  type MeetingActionsState,
  type MeetingGuestState,
  type RetrospectiveState,
  type StandupState,
} from '@openscrum/shared';

const {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  removeMember,
  selfHosted,
  signUp,
  sql,
  visitor,
} = await import('./testing.ts');
type Visitor = Awaited<ReturnType<typeof organisationWithMember>>['owner'];
// Imported after the testing module, which points everything at the test database.
const { config } = await import('./config.ts');
const { trackerConnections } = await import('./db/schema.ts');
const { and, eq } = await import('drizzle-orm');
const { sendActionReminders } = await import('./action-items.ts');
type Email = Parameters<NonNullable<Parameters<typeof sendActionReminders>[0]>>[0];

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

// ── The team's action list ──────────────────────────────────────────────────

type RetroView = RetrospectiveState & MeetingActionsState & MeetingGuestState;
type HealthView = HealthCheckState & MeetingActionsState;

const items = '/api/action-items';
const listFor = async (call: Visitor, query = '') => (await call('GET', `${items}?${query}`)).json() as ActionItemList;
const titlesFor = async (call: Visitor, query = '') => (await listFor(call, query)).items.map((item) => item.title);
const change = (call: Visitor, item: Pick<ActionItem, 'kind' | 'id'>, body: object) =>
  call('POST', `${items}/${item.kind}/${item.id}`, body);
const retroView = async (call: Visitor, id: string) => (await call('GET', `${base}/${id}`)).json() as RetroView;
const healthView = async (call: Visitor, id: string) =>
  (await call('GET', `/api/health-checks/${id}`)).json() as HealthView;

/** A team with these people in it. */
async function teamOf(owner: Visitor, name: string, people: Visitor[]) {
  const id = (await owner('POST', '/api/teams', { name })).json().id as string;
  for (const person of people) {
    assert.equal((await owner('PUT', `/api/teams/${id}/members/${await userIdOf(person)}`, {})).statusCode, 204);
  }
  return id;
}

/** A retrospective of a team (or of the whole organisation), at the step where action items are agreed. */
async function retroIn(call: Visitor, teamId: string | null, name: string) {
  const id = (await call('POST', base, { name, ...(teamId && { teamId }) })).json().id as string;
  for (const from of ['write', 'group', 'vote']) {
    assert.equal((await act(call, id, 'next', { from })).statusCode, 204);
  }
  return id;
}

/** A health check of a team, revealed so that action items can be added. */
async function healthCheckIn(call: Visitor, teamId: string | null, name = 'Health check') {
  const id = (await call('POST', '/api/health-checks', { name, ...(teamId && { teamId }) })).json().id as string;
  assert.equal((await call('POST', `/api/health-checks/${id}/start`)).statusCode, 204);
  assert.equal((await call('POST', `/api/health-checks/${id}/reveal`)).statusCode, 204);
  return id;
}

const addHealthAction = async (call: Visitor, id: string, title: string, body: object = {}) => {
  const area = (await healthView(call, id)).areas[0]!.id;
  return call('POST', `/api/health-checks/${id}/areas/${area}/actions`, { title, ...body });
};

/** A stand-up of a team with one blocker raised today, made into an action item. */
async function standupItemIn(call: Visitor, teamId: string | null, text: string) {
  const id = (await call('POST', '/api/standups', { name: 'Daily', ...(teamId && { teamId }) })).json().id as string;
  const day = standupDayOf(new Date());
  assert.equal((await call('POST', `/api/standups/${id}/blockers`, { day, text })).statusCode, 204);
  const state = (await call('GET', `/api/standups/${id}`)).json() as StandupState;
  assert.equal((await call('POST', `/api/standups/${id}/blockers/${state.blockers[0]!.id}/action`, {})).statusCode, 204);
  return id;
}

const itemTitled = async (call: Visitor, title: string, query = 'status=all') =>
  (await listFor(call, query)).items.find((item) => item.title === title)!;

describe("a team's action list", () => {
  test('an open item carries over into every later retrospective and health check until it is done', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner, member]);
    const first = await retroIn(owner, web, 'Sprint 1');
    await addAction(owner, first, 'Fix the flaky test');
    await addAction(owner, first, 'Book a room');
    const [, room] = (await retroView(owner, first)).actionItems;
    assert.equal((await change(owner, room!, { status: 'done' })).statusCode, 204);

    // Three retrospectives later, the open one is still there, and the done one is not.
    let latest = first;
    for (const name of ['Sprint 2', 'Sprint 3', 'Sprint 4']) {
      latest = await retroIn(owner, web, name);
      const view = await retroView(member, latest);
      assert.deepEqual(view.teamActions.map((item) => [item.title, item.meeting.name]), [['Fix the flaky test', 'Sprint 1']]);
      // A new retrospective has none of its own yet.
      assert.deepEqual(view.actionItems, []);
    }
    // A health check of the team shows it too.
    const check = await healthCheckIn(owner, web);
    assert.deepEqual((await healthView(member, check)).teamActions.map((item) => item.title), ['Fix the flaky test']);

    // It can be changed from the latest one: owner, due day, then done.
    const [flaky] = (await retroView(owner, latest)).teamActions;
    const memberId = await userIdOf(member);
    assert.equal((await change(owner, flaky!, { ownerId: memberId, dueOn: '2030-01-31' })).statusCode, 204);
    const updated = (await retroView(owner, latest)).teamActions[0]!;
    assert.deepEqual([updated.owner?.userId, updated.dueOn, updated.status], [memberId, '2030-01-31', 'open']);
    assert.equal((await act(owner, latest, `actions/${flaky!.id}/done`, { done: true })).statusCode, 204);
    assert.deepEqual((await retroView(owner, latest)).teamActions, []);
    assert.deepEqual((await retroView(owner, await retroIn(owner, web, 'Sprint 5'))).teamActions, []);
    // Its own retrospective still has it, done.
    assert.equal((await retroView(owner, first)).actionItems[0]!.status, 'done');
  });

  test("brings the team's stand-up and health-check items together, and keeps other teams' out", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner]);
    const app = await teamOf(owner, 'App', [member]);
    await standupItemIn(owner, web, 'Waiting for keys');
    const check = await healthCheckIn(owner, web);
    assert.equal((await addHealthAction(owner, check, 'Pair more')).statusCode, 204);
    await addAction(owner, await retroIn(owner, app, 'App retro'), 'Their item');
    await addAction(owner, await retroIn(owner, null, 'Everyone'), 'Organisation item');

    const retro = await retroIn(owner, web, 'Web retro');
    assert.deepEqual((await retroView(owner, retro)).teamActions.map((item) => [item.kind, item.title]).sort(), [
      ['health-check', 'Pair more'],
      ['standup', 'Waiting for keys'],
    ]);
    assert.deepEqual((await titlesFor(owner, `team=${web}`)).sort(), ['Pair more', 'Waiting for keys']);
    assert.deepEqual(await titlesFor(owner, `team=${app}`), ['Their item']);
    // Meetings of no team have the organisation-wide list.
    assert.deepEqual(await titlesFor(owner), ['Organisation item']);
    // Moving a meeting to another team takes its items with it.
    await act(owner, retro, 'team', { teamId: app });
    await addAction(owner, retro, 'Moved with it');
    assert.deepEqual((await titlesFor(owner, `team=${app}`)).sort(), ['Moved with it', 'Their item']);
  });

  test('filters by owner and status', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner, member]);
    const ownerId = await userIdOf(owner);
    const memberId = await userIdOf(member);
    const retro = await retroIn(owner, web, 'Sprint 1');
    await addAction(owner, retro, 'Mine', ownerId);
    await addAction(owner, retro, 'Theirs', memberId);
    await addAction(owner, retro, 'Nobody’s');
    await addAction(owner, retro, 'Done one', memberId);
    await addAction(owner, retro, 'Dropped one', memberId);
    await change(owner, await itemTitled(owner, 'Done one', `team=${web}`), { status: 'done' });
    await change(owner, await itemTitled(owner, 'Dropped one', `team=${web}`), { status: 'dropped' });

    const team = `team=${web}`;
    // Open is what the list shows unless asked otherwise.
    assert.deepEqual(await titlesFor(owner, team), ['Mine', 'Theirs', 'Nobody’s']);
    assert.deepEqual(await titlesFor(owner, `${team}&status=done`), ['Done one']);
    assert.deepEqual(await titlesFor(owner, `${team}&status=dropped`), ['Dropped one']);
    assert.deepEqual((await titlesFor(owner, `${team}&status=all`)).length, 5);
    assert.deepEqual(await titlesFor(owner, `${team}&owner=${memberId}`), ['Theirs']);
    assert.deepEqual(await titlesFor(owner, `${team}&owner=${memberId}&status=all`), ['Theirs', 'Done one', 'Dropped one']);
    assert.deepEqual(await titlesFor(owner, `${team}&owner=none`), ['Nobody’s']);
    // Those with a due day come first, soonest first.
    await change(owner, await itemTitled(owner, 'Nobody’s', team), { dueOn: '2030-02-01' });
    await change(owner, await itemTitled(owner, 'Theirs', team), { dueOn: '2030-01-01' });
    assert.deepEqual(await titlesFor(owner, team), ['Theirs', 'Nobody’s', 'Mine']);
    // The people to filter by and choose from are the team's.
    assert.deepEqual((await listFor(owner, team)).owners.map((person) => person.name), ['member', 'owner']);

    for (const query of ['status=later', 'owner=someone', 'team=not-a-team', `team=${crypto.randomUUID()}`]) {
      assert.ok([400, 404].includes((await owner('GET', `${items}?${query}`)).statusCode), query);
    }
  });

  test('a dropped item leaves the list, can be opened again, and is closed for the stand-up too', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const standup = await standupItemIn(owner, null, 'Waiting for keys');
    const item = await itemTitled(owner, 'Waiting for keys');
    assert.equal(item.kind, 'standup');

    assert.equal((await change(owner, item, { status: 'dropped', dueOn: '2030-03-01' })).statusCode, 204);
    assert.deepEqual(await titlesFor(owner), []);
    // The stand-up's own list, which shows open items, no longer has it on later days.
    const state = (await owner('GET', `/api/standups/${standup}`)).json() as StandupState;
    assert.equal(state.actions[0]!.done, true);

    assert.equal((await change(owner, item, { status: 'open' })).statusCode, 204);
    const reopened = await itemTitled(owner, 'Waiting for keys', 'status=open');
    assert.deepEqual([reopened.status, reopened.dueOn], ['open', '2030-03-01']);
    // Nothing to change, or something that is not a change, is refused.
    assert.equal((await change(owner, item, {})).statusCode, 400);
    assert.equal((await change(owner, item, { status: 'finished' })).statusCode, 400);
    assert.equal((await change(owner, item, { dueOn: '31/01/2030' })).statusCode, 400);
  });

  test("a dropped item is left out of the retrospective's summary", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const retro = await retroIn(owner, null, 'Sprint 1');
    await addAction(owner, retro, 'Kept');
    await addAction(owner, retro, 'Given up');
    await change(owner, await itemTitled(owner, 'Given up'), { status: 'dropped' });
    const summary = (await owner('GET', `${base}/${retro}/summary`)).json().text as string;
    assert.match(summary, /Kept/);
    assert.doesNotMatch(summary, /Given up/);
  });
});

describe('owners of action items', () => {
  test('are people in the team, or in the organisation for an organisation-wide meeting', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner]);
    const memberId = await userIdOf(member);
    const retro = await retroIn(owner, web, 'Web retro');

    // The member is not in Web.
    assert.equal((await act(owner, retro, 'actions', { title: 'Theirs', ownerId: memberId })).statusCode, 400);
    assert.deepEqual((await retroView(owner, retro)).actionOwners.map((person) => person.name), ['owner']);
    await addAction(owner, retro, 'Unowned');
    const [unowned] = (await retroView(owner, retro)).actionItems;
    assert.equal((await change(owner, unowned!, { ownerId: memberId })).statusCode, 400);
    const check = await healthCheckIn(owner, web);
    assert.equal((await addHealthAction(owner, check, 'Theirs', { ownerId: memberId })).statusCode, 400);

    // In an organisation-wide meeting, anyone in the organisation.
    const everyone = await retroIn(owner, null, 'Everyone');
    assert.equal((await act(owner, everyone, 'actions', { title: 'Theirs', ownerId: memberId })).statusCode, 204);
    assert.deepEqual((await retroView(owner, everyone)).actionOwners.map((person) => person.name), ['member', 'owner']);
  });

  test('who leave the team or the organisation lose their items there, and the items stay', async () => {
    const { owner, member, memberId: membershipId } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner, member]);
    const app = await teamOf(owner, 'App', [member]);
    const memberId = await userIdOf(member);
    await addAction(owner, await retroIn(owner, web, 'Web retro'), 'Web item', memberId);
    await addAction(owner, await retroIn(owner, app, 'App retro'), 'App item', memberId);
    await addAction(owner, await retroIn(owner, null, 'Everyone'), 'Organisation item', memberId);
    const check = await healthCheckIn(owner, web);
    await addHealthAction(owner, check, 'Web check item', { ownerId: memberId });
    await standupItemIn(owner, web, 'Web blocker');
    await change(owner, await itemTitled(owner, 'Web blocker', `team=${web}`), { ownerId: memberId });

    // Out of Web: Web's items lose their owner; App's and the organisation's keep theirs.
    assert.equal((await owner('DELETE', `/api/teams/${web}/members/${memberId}`)).statusCode, 204);
    const ownersIn = async (query: string) =>
      (await listFor(owner, query)).items.map((item) => [item.title, item.owner?.name ?? null]).sort();
    assert.deepEqual(await ownersIn(`team=${web}`), [
      ['Web blocker', null],
      ['Web check item', null],
      ['Web item', null],
    ]);
    assert.deepEqual(await ownersIn(`team=${app}`), [['App item', 'member']]);
    assert.deepEqual(await ownersIn(''), [['Organisation item', 'member']]);

    // Out of the organisation: none of their items has an owner, and every one stays.
    assert.equal((await removeMember(owner, membershipId)).statusCode, 200);
    assert.deepEqual(await ownersIn(`team=${app}`), [['App item', null]]);
    assert.deepEqual(await ownersIn(''), [['Organisation item', null]]);
  });

  test('keep their items when the team itself is deleted, as its meetings become organisation-wide', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner, member]);
    const memberId = await userIdOf(member);
    await addAction(owner, await retroIn(owner, web, 'Web retro'), 'Web item', memberId);
    const check = await healthCheckIn(owner, web);
    await addHealthAction(owner, check, 'Web check item', { ownerId: memberId });

    assert.equal((await owner('DELETE', `/api/teams/${web}`)).statusCode, 204);
    const items = (await listFor(owner)).items.map((item) => [item.title, item.owner?.name ?? null]).sort();
    assert.deepEqual(items, [
      ['Web check item', 'member'],
      ['Web item', 'member'],
    ]);
  });

  test('who delete their account lose their items, and the items stay', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const memberId = await userIdOf(member);
    await addAction(owner, await retroIn(owner, null, 'Everyone'), 'Theirs', memberId);
    await db.execute(sql`delete from users where id = ${memberId}`);
    const [item] = (await listFor(owner)).items;
    assert.deepEqual([item!.title, item!.owner], ['Theirs', null]);
  });
});

describe('action items and guests', () => {
  /** A guest in a retrospective of the Web team, at the step where action items are agreed. */
  async function guestInDiscussion() {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner, member]);
    await addAction(owner, await retroIn(owner, web, 'Earlier'), 'Team secret');
    const id = await retroIn(owner, web, 'Sprint 2');
    await act(owner, id, 'guest-link');
    const link = (await retroView(owner, id)).guestLink!;
    const guest = visitor(selfHosted);
    assert.equal((await guest('POST', `/api/guest/links/${link}/join`, { name: 'Gwen' })).statusCode, 200);
    return { owner, member, guest, id, web };
  }

  test('a guest adds action items in their meeting, without an owner', async () => {
    const { owner, member, guest, id } = await guestInDiscussion();
    assert.equal((await act(guest, id, 'actions', { title: 'Speed up the build' })).statusCode, 204);
    assert.equal(
      (await act(guest, id, 'actions', { title: 'Yours', ownerId: await userIdOf(member) })).statusCode,
      403,
    );
    const [added] = (await retroView(owner, id)).actionItems;
    assert.deepEqual([added!.title, added!.owner], ['Speed up the build', null]);
    // A member can give it an owner.
    assert.equal((await change(member, added!, { ownerId: await userIdOf(member) })).statusCode, 204);
  });

  test("a guest sees their meeting's items and nothing of the team's list", async () => {
    const { owner, guest, id, web } = await guestInDiscussion();
    await addAction(owner, id, 'In this meeting');
    const seen = await retroView(guest, id);
    assert.deepEqual(seen.actionItems.map((item) => item.title), ['In this meeting']);
    assert.deepEqual([seen.teamActions, seen.actionOwners, seen.sendTo], [[], [], []]);
    assert.doesNotMatch(JSON.stringify(seen), /Team secret|Earlier|member@example\.com/);
    const [item] = seen.actionItems;
    for (const [method, path, body] of [
      ['GET', items],
      ['GET', `${items}?team=${web}`],
      ['GET', `${items}?kind=retrospective&meeting=${id}`],
      ['POST', `${items}/retrospective/${item!.id}`, { status: 'done' }],
      ['GET', `${items}/reminders`],
      ['PUT', `${items}/reminders`, { on: false }],
    ] as const) {
      assert.equal((await guest(method, path, body)).statusCode, 401, `${method} ${path}`);
    }
    // Ticking off is for members.
    assert.ok([401, 404].includes((await act(guest, id, `actions/${item!.id}/done`, { done: true })).statusCode));
    assert.equal((await retroView(owner, id)).actionItems[0]!.status, 'open');
  });
});

describe('action items of other organisations', () => {
  test('are neither seen nor changed', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await addAction(owner, await retroIn(owner, null, 'Ours'), 'Our item');
    const ours = await itemTitled(owner, 'Our item');

    const other = visitor(hosted);
    await signUp(other, 'outsider@example.com');
    await createOrganisation(other, 'Other');
    assert.deepEqual(await titlesFor(other, 'status=all'), []);
    assert.equal((await change(other, ours, { status: 'done' })).statusCode, 404);
    assert.equal((await other('GET', `${items}?kind=retrospective&meeting=${ours.meeting.id}`)).statusCode, 404);
    assert.equal((await itemTitled(owner, 'Our item')).status, 'open');
    // Nor through a retrospective of theirs.
    const theirs = await retroIn(other, null, 'Theirs');
    assert.equal((await act(other, theirs, `actions/${ours.id}/done`, { done: true })).statusCode, 404);
  });

  test("a member who is not in the team still sees and changes the team's list", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner]);
    await addAction(owner, await retroIn(owner, web, 'Web retro'), 'Web item');
    assert.deepEqual(await titlesFor(member, `team=${web}`), ['Web item']);
    assert.equal((await change(member, await itemTitled(member, 'Web item', `team=${web}`), { status: 'done' })).statusCode, 204);
  });
});

describe('reminders on the day an item is due', () => {
  const day = (offset: number) => standupDayOf(new Date(Date.now() + offset * 86_400_000));

  function outbox() {
    const sent: Email[] = [];
    return { sent, send: async (email: Email) => void sent.push(email) };
  }

  test('go once to the owner, on the day, for each of their items due then', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await teamOf(owner, 'Web', [owner, member]);
    const memberId = await userIdOf(member);
    const retro = await retroIn(owner, web, 'Sprint 1');
    await act(owner, retro, 'actions', { title: 'Due today', ownerId: memberId, dueOn: day(0) });
    await act(owner, retro, 'actions', { title: 'Due tomorrow', ownerId: memberId, dueOn: day(1) });
    await act(owner, retro, 'actions', { title: 'Nobody’s, due today', dueOn: day(0) });
    const check = await healthCheckIn(owner, web);
    await addHealthAction(owner, check, 'Also due today', { ownerId: memberId, dueOn: day(0) });
    await standupItemIn(owner, web, 'Stand-up item');
    await change(owner, await itemTitled(owner, 'Stand-up item', `team=${web}`), { ownerId: memberId, dueOn: day(0) });
    await act(owner, retro, 'actions', { title: 'Done already', ownerId: memberId, dueOn: day(0) });
    await change(owner, await itemTitled(owner, 'Done already', `team=${web}`), { status: 'done' });

    const { sent, send } = outbox();
    await sendActionReminders(send);
    assert.equal(sent.length, 1);
    const [email] = sent;
    assert.equal(email!.to, 'member@example.com');
    for (const title of ['Due today', 'Also due today', 'Stand-up item']) assert.match(email!.text, new RegExp(title));
    assert.doesNotMatch(email!.text, /Due tomorrow|Done already|Nobody/);
    assert.match(email!.text, /Web/);
    assert.ok(email!.text.includes(`${config.PUBLIC_URL}/actions?team=${web}&owner=${memberId}`));

    // Once: running again, or on two servers at once, sends nothing more.
    await Promise.all([sendActionReminders(send), sendActionReminders(send)]);
    assert.equal(sent.length, 1);
    // Tomorrow's goes tomorrow.
    await sendActionReminders(send, new Date(Date.now() + 86_400_000));
    assert.equal(sent.length, 2);
    assert.match(sent[1]!.text, /Due tomorrow/);
    assert.doesNotMatch(sent[1]!.text, /Due today/);
  });

  test('only go to people who have them on, and are still in the organisation', async () => {
    const { owner, member, memberId: membershipId } = await organisationWithMember(selfHosted);
    const ownerId = await userIdOf(owner);
    const memberId = await userIdOf(member);
    const retro = await retroIn(owner, null, 'Sprint 1');
    await act(owner, retro, 'actions', { title: 'Owner’s', ownerId, dueOn: day(0) });
    await act(owner, retro, 'actions', { title: 'Member’s', ownerId: memberId, dueOn: day(0) });

    // On unless turned off, and each person turns off their own.
    assert.deepEqual((await owner('GET', `${items}/reminders`)).json(), { on: true });
    assert.equal((await owner('PUT', `${items}/reminders`, { on: false })).statusCode, 204);
    assert.equal((await owner('PUT', `${items}/reminders`, { on: false })).statusCode, 204);
    assert.deepEqual((await owner('GET', `${items}/reminders`)).json(), { on: false });
    assert.deepEqual((await member('GET', `${items}/reminders`)).json(), { on: true });
    assert.equal((await owner('PUT', `${items}/reminders`, { on: 'no' })).statusCode, 400);

    const { sent, send } = outbox();
    await sendActionReminders(send);
    assert.deepEqual(sent.map((email) => email.to), ['member@example.com']);

    // Turned on again the same day, theirs still goes.
    await owner('PUT', `${items}/reminders`, { on: true });
    await sendActionReminders(send);
    assert.deepEqual(sent.map((email) => email.to), ['member@example.com', 'owner@example.com']);

    // Without a way to send email nothing is marked sent, so tomorrow's still goes once one is set up.
    await act(owner, retro, 'actions', { title: 'Later', ownerId, dueOn: day(1) });
    await sendActionReminders(undefined, new Date(Date.now() + 86_400_000));
    await sendActionReminders(send, new Date(Date.now() + 86_400_000));
    assert.equal(sent.length, 3);

    // Someone who has left gets nothing (their items have no owner now anyway).
    await act(owner, retro, 'actions', { title: 'Member’s later', ownerId: memberId, dueOn: day(2) });
    await removeMember(owner, membershipId);
    await sendActionReminders(send, new Date(Date.now() + 2 * 86_400_000));
    assert.equal(sent.length, 3);
  });

  test('come again for a new due day', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const ownerId = await userIdOf(owner);
    const retro = await retroIn(owner, null, 'Sprint 1');
    await act(owner, retro, 'actions', { title: 'Moving target', ownerId, dueOn: day(0) });
    const { sent, send } = outbox();
    await sendActionReminders(send);
    await change(owner, await itemTitled(owner, 'Moving target'), { dueOn: day(1) });
    await sendActionReminders(send, new Date(Date.now() + 86_400_000));
    assert.equal(sent.length, 2);
  });
});

describe('sending health-check action items to a tracker', () => {
  const hcBase = '/api/health-checks';
  const hcAct = (call: Visitor, id: string, path: string, body?: object) =>
    call('POST', `${hcBase}/${id}/${path}`, body);

  test('one item and every open one, to the same place as retrospectives, with a link back', async () => {
    const { created } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    const check = await healthCheckIn(owner, null, 'Q3 check');
    // Nothing is offered before a tracker is connected.
    assert.deepEqual((await healthView(member, check)).sendTo, []);
    await connect(owner, 'linear', linearDetails);
    assert.deepEqual((await healthView(member, check)).sendTo, [{ provider: 'linear', destination: null }]);

    await addHealthAction(owner, check, 'Pair on reviews', { ownerId: await userIdOf(member) });
    await addHealthAction(owner, check, 'Write a release checklist');
    await addHealthAction(owner, check, 'Already done');
    const [pair, , done] = (await healthView(owner, check)).actionItems;
    await hcAct(owner, check, `actions/${done!.id}/done`, { done: true });

    // Nowhere is chosen yet.
    assert.equal((await hcAct(owner, check, `actions/${pair!.id}/send`, { provider: 'linear' })).statusCode, 409);
    assert.equal(
      (await hcAct(member, check, 'send-destination', {
        provider: 'linear',
        destination: { projectId: TEAM, projectName: 'Engineering (ENG)' },
      })).statusCode,
      204,
    );
    assert.equal((await hcAct(member, check, `actions/${pair!.id}/send`, { provider: 'linear' })).statusCode, 204);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.fields.title, 'Pair on reviews');
    assert.equal(created[0]!.fields.teamId, TEAM);
    assert.equal(created[0]!.fields.assigneeId, 'linear-user-1');
    assert.ok(created[0]!.fields.description.includes(`${config.PUBLIC_URL}/health-checks/${check}`));
    assert.match(created[0]!.fields.description, /From the health check \[Q3 check\]/);

    // The rest that are open, once each.
    assert.equal((await hcAct(owner, check, 'send-all', { provider: 'linear' })).statusCode, 204);
    assert.equal((await hcAct(owner, check, 'send-all', { provider: 'linear' })).statusCode, 204);
    assert.deepEqual(created.map((issue) => issue.fields.title), ['Pair on reviews', 'Write a release checklist']);
    const sent = (await healthView(owner, check)).actionItems.map((item) => item.sent?.key ?? null);
    assert.deepEqual(sent, ['ENG-1', 'ENG-2', null]);
    // The team's list shows where each went.
    assert.equal((await itemTitled(owner, 'Pair on reviews')).sent?.url, 'https://linear.app/acme/issue/ENG-1');

    // The choice is the organisation's, so a retrospective sends there too.
    const retro = await retroIn(owner, null, 'Sprint 1');
    assert.deepEqual((await retroView(owner, retro)).sendTo, [
      { provider: 'linear', destination: { projectId: TEAM, projectName: 'Engineering (ENG)' } },
    ]);
  });

  test("what the tracker says is wrong shows on the item, and only the health check's own items can be sent", async () => {
    const { created, settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner, 'jira', jiraDetails);
    const check = await healthCheckIn(owner, null);
    await addHealthAction(owner, check, 'Fix the build');
    const [item] = (await healthView(owner, check)).actionItems;
    await hcAct(owner, check, 'send-destination', {
      provider: 'jira',
      destination: { projectId: '10000', projectName: 'Website (WEB)', issueTypeId: '10001', issueTypeName: 'Task' },
    });

    settings.readOnly = true;
    await hcAct(owner, check, `actions/${item!.id}/send`, { provider: 'jira' });
    assert.match((await healthView(owner, check)).actionItems[0]!.sendError!, /does not let this connection create issues/);
    settings.readOnly = false;
    await hcAct(owner, check, `actions/${item!.id}/send`, { provider: 'jira' });
    assert.equal((await healthView(owner, check)).actionItems[0]!.sent?.key, 'WEB-1');
    // Jira Cloud's description is its own document format, with the health check as a link.
    assert.ok(JSON.stringify(created[0]!.fields.description).includes(`${config.PUBLIC_URL}/health-checks/${check}`));

    // Another health check's item is not this one's to send.
    const other = await healthCheckIn(owner, null, 'Other');
    await addHealthAction(owner, other, 'Elsewhere');
    const [elsewhere] = (await healthView(owner, other)).actionItems;
    assert.equal((await hcAct(owner, check, `actions/${elsewhere!.id}/send`, { provider: 'jira' })).statusCode, 404);
    // Nor a tracker that is not connected.
    assert.equal((await hcAct(owner, check, `actions/${item!.id}/send`, { provider: 'linear' })).statusCode, 404);
  });
});
