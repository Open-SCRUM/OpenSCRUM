import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';

// The operator's Atlassian app. Set before anything reads the configuration.
process.env.JIRA_CLIENT_ID = 'jira-client-id';
process.env.JIRA_CLIENT_SECRET = 'jira-client-secret';

const { createOrganisation, db, hosted, organisationWithMember, selfHosted, signUp, sql, visitor } =
  await import('./testing.ts');
const { confluenceStorage, pageTitle } = await import('./confluence.ts');
const { CONFLUENCE_SCOPES } = await import('./trackers/oauth.ts');
type Visitor = ReturnType<typeof visitor>;

const CLOUD = 'cloud-a';
const SITE = 'https://acme.atlassian.net';
const GATEWAY = `https://api.atlassian.com/ex/confluence/${CLOUD}/wiki/api/v2`;

type Page = { id: string; spaceId: string; parentId: string | null; title: string; body: string; version: number; status: string };

/**
 * Replaces `fetch` with a pretend Atlassian: its token service, the list of
 * sites a grant reaches, and Confluence's REST API v2 on one site, with two
 * spaces the account can see (it may add pages to the first only) and a page
 * in each. Confluence keeps its pages as the real one does: a title once in a
 * space, and each change the next version.
 *
 * - `settings.scopes` is what the grant was given.
 * - `settings.revoked` makes everything refuse the access token, as Atlassian
 *   does once the person has taken their consent back.
 * - `settings.refreshRefused` makes the token service refuse a refresh.
 * - `settings.scopeMismatch` makes Confluence answer that the token lacks a scope.
 */
function pretendAtlassian() {
  const settings = {
    scopes: ['read:jira-work', 'write:jira-work', 'read:jira-user', ...CONFLUENCE_SCOPES],
    revoked: false,
    refreshRefused: false,
    scopeMismatch: false,
  };
  const spaces = [
    { id: '1', key: 'TEAM', name: 'Team space', writable: true },
    { id: '2', key: 'ARCH', name: 'Archive', writable: false },
  ];
  const pages = new Map<string, Page>([
    ['100', { id: '100', spaceId: '1', parentId: null, title: 'Retrospectives', body: '', version: 1, status: 'current' }],
    ['200', { id: '200', spaceId: '2', parentId: null, title: 'Old notes', body: '', version: 1, status: 'current' }],
  ]);
  let nextPage = 1000;
  let issued = 0;
  let valid = '';
  const calls: { method: string; url: URL }[] = [];

  const shown = (page: Page) => ({
    id: page.id,
    status: page.status,
    title: page.title,
    spaceId: page.spaceId,
    parentId: page.parentId,
    version: { number: page.version },
    _links: { webui: `/spaces/${spaces.find((space) => space.id === page.spaceId)!.key}/pages/${page.id}` },
  });
  const tokens = () => {
    issued += 1;
    valid = `access-${issued}`;
    return Response.json({ access_token: valid, refresh_token: `refresh-${issued}`, expires_in: 3600, scope: settings.scopes.join(' '), token_type: 'Bearer' });
  };
  const operations = (...allowed: string[]) =>
    Response.json({ operations: [{ operation: 'read', targetType: 'space' }, ...allowed.map((operation) => ({ operation, targetType: 'page' }))] });

  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    calls.push({ method, url });
    const authorization = new Headers(init.headers).get('authorization');
    const raw = typeof init.body === 'string' ? init.body : init.body?.toString();
    const body = raw?.startsWith('{') ? JSON.parse(raw) : raw ? Object.fromEntries(new URLSearchParams(raw)) : undefined;

    if (url.href === 'https://auth.atlassian.com/oauth/token') {
      if (body.grant_type === 'refresh_token') {
        return settings.refreshRefused ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : tokens();
      }
      return body.code === 'jira-code' ? tokens() : Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    const signedIn = !settings.revoked && authorization === `Bearer ${valid}`;
    if (url.href === 'https://api.atlassian.com/oauth/token/accessible-resources') {
      if (!signedIn) return new Response('', { status: 401 });
      return Response.json([{ id: CLOUD, name: 'acme', url: SITE, scopes: settings.scopes, avatarUrl: '' }]);
    }
    // Checking the connection when it is made.
    if (url.href.startsWith(`https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/project/search`)) {
      return Response.json({ startAt: 0, maxResults: 1, total: 0, isLast: true, values: [] });
    }
    if (!url.href.startsWith(GATEWAY)) return new Response('', { status: 404 });

    if (!signedIn) return Response.json({ code: 401, message: 'Unauthorized' }, { status: 401 });
    if (settings.scopeMismatch) return Response.json({ code: 401, message: 'Unauthorized; scope does not match' }, { status: 401 });
    const path = url.pathname.slice(new URL(GATEWAY).pathname.length);
    const notFound = () => Response.json({ errors: [{ status: 404, title: 'Not Found' }] }, { status: 404 });
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/spaces') {
      return Response.json({ results: spaces.map(({ writable: _, ...space }) => ({ ...space, type: 'global', status: 'current' })), _links: {} });
    }
    if (method === 'GET' && (match = /^\/spaces\/(\d+)\/operations$/.exec(path))) {
      const space = spaces.find((entry) => entry.id === match![1]);
      if (!space) return notFound();
      return space.writable ? operations('create', 'update') : operations();
    }
    if (method === 'GET' && (match = /^\/spaces\/(\d+)\/pages$/.exec(path))) {
      return Response.json({ results: [...pages.values()].filter((page) => page.spaceId === match![1]).map(shown), _links: {} });
    }
    if ((match = /^\/pages\/(\d+)(\/operations)?$/.exec(path))) {
      const page = pages.get(match[1]!);
      if (!page || page.status === 'trashed') return notFound();
      const writable = spaces.find((space) => space.id === page.spaceId)!.writable;
      if (match[2]) return writable ? operations('update') : operations();
      if (method === 'GET') return Response.json(shown(page));
      if (method === 'PUT') {
        if (!writable) return new Response('', { status: 403 });
        if (body.version?.number !== page.version + 1) return Response.json({ errors: [{ title: 'Version must be incremented' }] }, { status: 409 });
        Object.assign(page, { title: body.title, body: body.body.value, version: body.version.number });
        return Response.json(shown(page));
      }
    }
    if (method === 'POST' && path === '/pages') {
      const space = spaces.find((entry) => entry.id === body.spaceId);
      if (!space) return notFound();
      if (!space.writable) return new Response('', { status: 403 });
      const taken = (page: Page) => page.status === 'current' && page.spaceId === space.id && page.title === body.title;
      if ([...pages.values()].some(taken)) {
        return Response.json({ errors: [{ title: 'A page with this title already exists' }] }, { status: 400 });
      }
      assert.equal(body.body.representation, 'storage');
      const page = { id: String(nextPage++), spaceId: space.id, parentId: body.parentId ?? null, title: body.title, body: body.body.value, version: 1, status: body.status };
      pages.set(page.id, page);
      return Response.json(shown(page));
    }
    return notFound();
  };
  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);
  return { settings, pages, spaces, calls };
}

afterEach(() => mock.restoreAll());

const post = async (call: Visitor, path: string, body?: object) => {
  const response = await call('POST', path, body);
  assert.ok(response.statusCode < 300, `${path}: ${response.statusCode} ${response.body}`);
  return response.statusCode === 204 ? undefined : response.json();
};

/** Connects Jira Cloud with OAuth, with write access (and so Confluence) unless `write` is false. */
async function connectJira(owner: Visitor, write = true) {
  const consent = new URL((await post(owner, '/api/trackers/jira/oauth', { write })).url);
  const back = await owner(
    'GET',
    `/api/trackers/jira/oauth/callback?${new URLSearchParams({ code: 'jira-code', state: consent.searchParams.get('state')! })}`,
  );
  assert.match(String(back.headers.location), /tracker=connected/);
}

/** A planning session of the team, with a story, and its address. */
async function session(owner: Visitor, teamId: string, name = 'Sprint 12') {
  const { id } = await post(owner, '/api/planning/sessions', { name });
  const base = `/api/planning/sessions/${id}`;
  await post(owner, `${base}/team`, { teamId });
  await post(owner, `${base}/stories`, { title: 'Login <page> & co' });
  return base;
}

/** An organisation with Jira connected and a team. */
async function connected(write = true) {
  const people = await organisationWithMember(selfHosted);
  await connectJira(people.owner, write);
  const { id: teamId } = await post(people.owner, '/api/teams', { name: 'Web' });
  return { ...people, teamId };
}

const stateOf = async (call: Visitor, base: string) => (await call('GET', `${base}/confluence`)).json();

describe('publishing a summary to Confluence', () => {
  test('makes a page in the space and under the page chosen, and publishing again updates it', async () => {
    const atlassian = pretendAtlassian();
    const { owner, member, teamId } = await connected();
    const base = await session(owner, teamId);

    assert.deepEqual(await stateOf(member, base), { state: 'ready', page: null, target: null });
    // Only the spaces the connection's account may add pages to.
    assert.deepEqual((await member('GET', '/api/confluence/spaces')).json(), [{ id: '1', key: 'TEAM', name: 'Team space' }]);
    assert.deepEqual((await member('GET', '/api/confluence/spaces/1/pages')).json(), [{ id: '100', title: 'Retrospectives' }]);

    const first = await post(member, `${base}/confluence`, { spaceId: '1', parentId: '100' });
    assert.equal(first.updated, false);
    const [page, ...others] = [...atlassian.pages.values()].filter((entry) => Number(entry.id) >= 1000);
    assert.equal(others.length, 0);
    assert.equal(first.url, `${SITE}/wiki/spaces/TEAM/pages/${page!.id}`);
    assert.equal(page!.spaceId, '1');
    assert.equal(page!.parentId, '100');
    assert.match(page!.title, /^Sprint 12 – estimates \(\d+ \w+ \d{4}\)$/);
    // The summary as Confluence's storage format, its text escaped.
    assert.match(page!.body, /^<p><em>Team: Web · Date: .+ · 0 participants<\/em><\/p><ul><li>Login &lt;page&gt; &amp; co: no estimate<\/li><\/ul><p>0 of 1 stor/);

    // The page is remembered for the meeting, and the place for the team.
    assert.deepEqual(await stateOf(member, base), { state: 'ready', page: { url: first.url }, target: { spaceId: '1', parentId: '100' } });
    const next = await session(owner, teamId, 'Sprint 13');
    assert.deepEqual(await stateOf(owner, next), { state: 'ready', page: null, target: { spaceId: '1', parentId: '100' } });

    // Publishing again updates the page, as its next version, even with another space chosen.
    await post(owner, `${base}/stories`, { title: 'Password reset' });
    const again = await post(owner, `${base}/confluence`, { spaceId: '2' });
    assert.deepEqual(again, { url: first.url, updated: true });
    assert.equal(atlassian.pages.size, 3);
    assert.equal(page!.version, 2);
    assert.match(page!.body, /Password reset/);
  });

  test('publishing at the same time makes one page', async () => {
    const atlassian = pretendAtlassian();
    const { owner, member, teamId } = await connected();
    const base = await session(owner, teamId);
    const results = await Promise.all([
      owner('POST', `${base}/confluence`, { spaceId: '1' }),
      member('POST', `${base}/confluence`, { spaceId: '1' }),
    ]);
    assert.deepEqual(results.map((result) => result.statusCode), [200, 200]);
    assert.deepEqual(results.map((result) => result.json().updated).sort(), [false, true]);
    assert.equal(atlassian.pages.size, 3);
  });

  test('a page deleted in Confluence is made again', async () => {
    const atlassian = pretendAtlassian();
    const { owner, teamId } = await connected();
    const base = await session(owner, teamId);
    const first = await post(owner, `${base}/confluence`, { spaceId: '1', parentId: '100' });
    const trash = () => {
      for (const page of atlassian.pages.values()) if (Number(page.id) >= 1000) page.status = 'trashed';
    };
    const made = () => [...atlassian.pages.values()].filter((page) => page.status === 'current' && Number(page.id) >= 1000);

    // The summary page is told there is no page to update, and offered where it was.
    trash();
    assert.deepEqual(await stateOf(owner, base), { state: 'ready', page: null, target: { spaceId: '1', parentId: '100' } });
    const again = await post(owner, `${base}/confluence`, { spaceId: '1', parentId: '100' });
    assert.equal(again.updated, false);
    assert.notEqual(again.url, first.url);
    assert.deepEqual(await stateOf(owner, base), { state: 'ready', page: { url: again.url }, target: { spaceId: '1', parentId: '100' } });

    // Deleted after the summary page was opened, which then offers to update it
    // and sends no space: made again where it was, under the team's page.
    trash();
    const after = await post(owner, `${base}/confluence`, {});
    assert.equal(after.updated, false);
    assert.deepEqual(made().map((page) => [page.spaceId, page.parentId]), [['1', '100']]);
    assert.equal(after.url, `${SITE}/wiki/spaces/TEAM/pages/${made()[0]!.id}`);
  });

  test('a page deleted in Confluence of a meeting with no team is made again at the top of its space', async () => {
    const atlassian = pretendAtlassian();
    const { owner } = await connected();
    const { id } = await post(owner, '/api/planning/sessions', { name: 'No team' });
    const base = `/api/planning/sessions/${id}`;
    await post(owner, `${base}/confluence`, { spaceId: '1', parentId: '100' });
    for (const page of atlassian.pages.values()) if (Number(page.id) >= 1000) page.status = 'trashed';
    assert.deepEqual(await stateOf(owner, base), { state: 'ready', page: null, target: { spaceId: '1', parentId: null } });
    assert.equal((await post(owner, `${base}/confluence`, {})).updated, false);
    const made = [...atlassian.pages.values()].filter((page) => page.status === 'current' && Number(page.id) >= 1000);
    assert.deepEqual(made.map((page) => [page.spaceId, page.parentId]), [['1', null]]);
  });

  test('only into a space the account may add pages to, under a page in that space', async () => {
    const atlassian = pretendAtlassian();
    const { owner, teamId } = await connected();
    const base = await session(owner, teamId);

    const readOnly = await owner('POST', `${base}/confluence`, { spaceId: '2' });
    assert.equal(readOnly.statusCode, 403);
    assert.equal(readOnly.json().message, 'The account Jira was connected with may not add pages to that space.');
    const elsewhere = await owner('POST', `${base}/confluence`, { spaceId: '1', parentId: '200' });
    assert.equal(elsewhere.statusCode, 400);
    assert.equal(elsewhere.json().message, 'That parent page is not in the space.');
    assert.equal((await owner('POST', `${base}/confluence`, { spaceId: '9' })).statusCode, 404);
    assert.equal((await owner('POST', `${base}/confluence`, {})).statusCode, 400);
    assert.equal((await owner('POST', `${base}/confluence`, { spaceId: '../1' })).statusCode, 400);
    assert.equal(atlassian.pages.size, 2);
    assert.ok(!atlassian.calls.some((call) => call.method === 'POST' && call.url.pathname.endsWith('/pages')));
  });

  test('a title already in the space says so', async () => {
    const atlassian = pretendAtlassian();
    const { owner, teamId } = await connected();
    const base = await session(owner, teamId);
    // A page already there has the title the meeting's page would have.
    atlassian.pages.get('100')!.title = pageTitle({ title: 'Sprint 12 – estimates', day: '', locale: 'en-GB', heldAt: new Date() });
    const response = await owner('POST', `${base}/confluence`, { spaceId: '1' });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().message, 'Confluence did not accept the page: A page with this title already exists');
  });

  test('is only for whoever may see the summary', async () => {
    pretendAtlassian();
    const { owner, teamId } = await connected();
    const base = await session(owner, teamId);
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    assert.equal((await stranger('GET', `${base}/confluence`)).statusCode, 404);
    assert.equal((await stranger('POST', `${base}/confluence`, { spaceId: '1' })).statusCode, 404);
    assert.equal((await visitor(selfHosted)('GET', '/api/confluence/spaces')).statusCode, 401);
  });
});

describe('a connection that cannot publish', () => {
  const RECONNECT =
    'Jira was connected before summaries could be published to Confluence. An owner or admin needs to connect Jira again, with write access, to publish them.';
  const REJECTED = 'Confluence no longer accepts the Jira connection. An owner or admin needs to connect Jira again.';

  test('without the Confluence scopes: an owner or admin is told to connect again, and nobody else is offered it', async () => {
    const atlassian = pretendAtlassian();
    atlassian.settings.scopes = ['read:jira-work', 'write:jira-work', 'read:jira-user'];
    const { owner, member, teamId } = await connected();
    const base = await session(owner, teamId);
    assert.deepEqual(await stateOf(owner, base), { state: 'reconnect', page: null, target: null });
    assert.deepEqual(await stateOf(member, base), { state: 'unavailable', page: null, target: null });
    const response = await member('POST', `${base}/confluence`, { spaceId: '1' });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().message, RECONNECT);
    assert.ok(!atlassian.calls.some((call) => call.url.href.startsWith(GATEWAY)));
  });

  test('connected for reading only, which does not ask for Confluence', async () => {
    pretendAtlassian();
    const { owner, teamId } = await connected(false);
    assert.equal((await stateOf(owner, await session(owner, teamId))).state, 'reconnect');
  });

  test('consent taken back, a refresh refused and a scope Confluence wants say to connect again', async () => {
    const atlassian = pretendAtlassian();
    const { owner, teamId } = await connected();
    const base = await session(owner, teamId);

    atlassian.settings.scopeMismatch = true;
    const missing = await owner('POST', `${base}/confluence`, { spaceId: '1' });
    assert.equal(missing.statusCode, 409);
    assert.equal(missing.json().message, RECONNECT);
    atlassian.settings.scopeMismatch = false;

    atlassian.settings.revoked = true;
    assert.equal((await stateOf(owner, base)).state, 'reconnect');
    const revoked = await owner('POST', `${base}/confluence`, { spaceId: '1' });
    assert.equal(revoked.statusCode, 409);
    assert.equal(revoked.json().message, REJECTED);
    atlassian.settings.revoked = false;

    // The access token has run out, and Atlassian refuses to renew it.
    await db.execute(sql`update tracker_connections set expires_at = now() - interval '1 minute'`);
    atlassian.settings.refreshRefused = true;
    assert.equal((await stateOf(owner, base)).state, 'reconnect');
    const expired = await owner('POST', `${base}/confluence`, { spaceId: '1' });
    assert.equal(expired.statusCode, 409);
    assert.equal(expired.json().message, REJECTED);
    assert.equal(atlassian.pages.size, 2);
  });

  test('without Jira, Confluence is not offered', async () => {
    pretendAtlassian();
    const { owner } = await organisationWithMember(selfHosted);
    const { id: teamId } = await post(owner, '/api/teams', { name: 'Web' });
    const base = await session(owner, teamId);
    assert.deepEqual(await stateOf(owner, base), { state: 'unavailable', page: null, target: null });
    assert.equal((await owner('GET', '/api/confluence/spaces')).statusCode, 404);
  });
});

describe('the page in Confluence', () => {
  test('nests bullets as they are indented, keeps lines under their bullet and links addresses', () => {
    assert.equal(
      confluenceStorage({
        details: ['Team: Web', '2 participants'],
        sections: [
          {
            heading: 'Went well',
            lines: [
              { depth: 0, bullet: true, text: 'Slow pipeline (2 votes)' },
              { depth: 2, bullet: true, text: 'Builds were slow' },
              { depth: 0, bullet: true, text: 'WEB-1 Login' },
              { depth: 1, bullet: false, text: 'https://acme.atlassian.net/browse/WEB-1' },
            ],
          },
          { heading: 'Alex', lines: [{ depth: 1, bullet: false, text: 'Today: "x" < y\u0007' }] },
        ],
      }),
      '<p><em>Team: Web · 2 participants</em></p>' +
        '<h2>Went well</h2>' +
        '<ul><li>Slow pipeline (2 votes)<ul><li>Builds were slow</li></ul></li><li>WEB-1 Login' +
        '<br /><a href="https://acme.atlassian.net/browse/WEB-1">https://acme.atlassian.net/browse/WEB-1</a></li></ul>' +
        '<h2>Alex</h2><p>Today: &quot;x&quot; &lt; y</p>',
    );
  });

  test('is titled with the date, except a stand-up, whose title has its day', () => {
    const heldAt = new Date('2026-11-26T10:00:00Z');
    assert.equal(pageTitle({ title: 'Sprint 12 – retrospective', day: '', locale: 'en-GB', heldAt }), 'Sprint 12 – retrospective (26 November 2026)');
    assert.equal(pageTitle({ title: 'Sprint 12 – Retrospektive', day: '', locale: 'de', heldAt }), 'Sprint 12 – Retrospektive (26. November 2026)');
    assert.equal(
      pageTitle({ title: 'Daily – stand-up, Thursday 26 November 2026', day: '2026-11-26', locale: 'en-GB', heldAt: '2026-11-26' }),
      'Daily – stand-up, Thursday 26 November 2026',
    );
  });
});
