import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';

// The operator's OAuth apps. Set before anything reads the configuration.
process.env.LINEAR_CLIENT_ID = 'linear-client-id';
process.env.LINEAR_CLIENT_SECRET = 'linear-client-secret';
process.env.JIRA_CLIENT_ID = 'jira-client-id';
process.env.JIRA_CLIENT_SECRET = 'jira-client-secret';

const { createOrganisation, db, hosted, organisationWithMember, selfHosted, signUp, sql, visitor } =
  await import('./testing.ts');
const { config } = await import('./config.ts');
const { CONFLUENCE_SCOPES, hasConfluenceScopes } = await import('./trackers/oauth.ts');

const TEAM = '00000000-0000-4000-8000-000000000001';
const SITE_A = { id: 'cloud-a', name: 'acme', url: 'https://acme.atlassian.net', scopes: [], avatarUrl: '' };
const SITE_B = { id: 'cloud-b', name: 'beta', url: 'https://beta.atlassian.net', scopes: [], avatarUrl: '' };

type Visitor = ReturnType<typeof visitor>;

/**
 * Replaces `fetch` with pretend consent and token services for Linear and
 * Atlassian, and pretend Linear and Jira APIs that only accept the access
 * token most recently handed out.
 *
 * - `settings.expiresIn` is how many seconds each access token lasts.
 * - `settings.refreshRefused` makes the token services refuse a refresh, as
 *   they do once the person has revoked the grant.
 * - `settings.revokeApiAccess` makes the APIs refuse every access token.
 * - `settings.sites` is what Atlassian says the sign-in can reach.
 */
function pretendTrackers() {
  const calls: { url: URL; authorization: string | null; body: any }[] = [];
  const settings = {
    expiresIn: 3600,
    refreshRefused: false,
    revokeApiAccess: false,
    sites: [SITE_A] as (typeof SITE_A)[],
  };
  let issued = 0;
  /** The access token each service currently accepts. */
  const valid = { linear: '', jira: '' };

  const tokenResponse = (service: 'linear' | 'jira', grant: string) => {
    issued += 1;
    valid[service] = `${service}-access-${issued}`;
    return Response.json({
      access_token: valid[service],
      refresh_token: `${service}-refresh-${issued}`,
      expires_in: settings.expiresIn,
      scope: 'read',
      token_type: 'Bearer',
      grant,
    });
  };

  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    const authorization = new Headers(init.headers).get('authorization');
    const raw = typeof init.body === 'string' ? init.body : init.body?.toString();
    const body = raw?.startsWith('{') ? JSON.parse(raw) : raw ? Object.fromEntries(new URLSearchParams(raw)) : undefined;
    calls.push({ url, authorization, body });
    const refused = () => Response.json({ error: 'invalid_grant' }, { status: 400 });

    if (url.href === 'https://api.linear.app/oauth/token') {
      if (body.client_id !== 'linear-client-id' || body.client_secret !== 'linear-client-secret') {
        return Response.json({ error: 'invalid_client' }, { status: 401 });
      }
      if (body.grant_type === 'refresh_token') {
        return settings.refreshRefused || !body.refresh_token.startsWith('linear-refresh-')
          ? refused()
          : tokenResponse('linear', 'refresh');
      }
      return body.code === 'linear-code' ? tokenResponse('linear', 'code') : refused();
    }
    if (url.href === 'https://api.linear.app/oauth/revoke') return new Response('', { status: 200 });

    if (url.href === 'https://auth.atlassian.com/oauth/token') {
      if (body.grant_type === 'refresh_token') {
        return settings.refreshRefused || !body.refresh_token.startsWith('jira-refresh-')
          ? refused()
          : tokenResponse('jira', 'refresh');
      }
      return body.code === 'jira-code' ? tokenResponse('jira', 'code') : refused();
    }
    if (url.href === 'https://api.atlassian.com/oauth/token/accessible-resources') {
      return authorization === `Bearer ${valid.jira}` ? Response.json(settings.sites) : new Response('', { status: 401 });
    }

    if (url.hostname === 'api.atlassian.com' && url.pathname.startsWith('/ex/jira/')) {
      if (settings.revokeApiAccess || authorization !== `Bearer ${valid.jira}`) {
        return new Response('', { status: 401 });
      }
      if (url.pathname.endsWith('/rest/api/3/project/search')) {
        return Response.json({
          startAt: 0,
          maxResults: 100,
          total: 1,
          isLast: true,
          values: [{ id: '10000', key: 'WEB', name: `Website on ${url.pathname.split('/')[3]}` }],
        });
      }
    }

    if (url.hostname === 'api.linear.app') {
      if (settings.revokeApiAccess || authorization !== `Bearer ${valid.linear}`) {
        return Response.json(
          { errors: [{ message: 'Authentication required', extensions: { type: 'authentication error', code: 'AUTHENTICATION_ERROR', statusCode: 401 } }] },
          { status: 401 },
        );
      }
      const pageInfo = { hasNextPage: false, hasPreviousPage: false };
      const operation = /query (\w+)/.exec(body.query)?.[1];
      if (operation === 'organization') {
        return Response.json({ data: { organization: { id: 'org', name: 'Acme', projectStatuses: [] } } });
      }
      if (operation === 'teams') {
        return Response.json({ data: { teams: { nodes: [{ id: TEAM, name: 'Engineering', key: 'ENG' }], pageInfo } } });
      }
    }
    return new Response('', { status: 404 });
  };
  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);

  return { calls, settings, valid };
}

afterEach(() => mock.restoreAll());

/** Starts connecting and returns the address the admin is sent to. */
async function start(call: Visitor, provider: string) {
  const response = await call('POST', `/api/trackers/${provider}/oauth`);
  assert.equal(response.statusCode, 200);
  return new URL(response.json().url as string);
}

/** What the tracker does when the admin agrees: sends them to our callback. */
const comeBack = (call: Visitor, provider: string, query: Record<string, string>) =>
  call('GET', `/api/trackers/${provider}/oauth/callback?${new URLSearchParams(query)}`);

const outcome = (response: { headers: Record<string, unknown> }) =>
  new URL(String(response.headers.location), config.PUBLIC_URL).searchParams;

/** Connects Linear or Jira in one go, as an admin does with two clicks. */
async function connectWithOAuth(call: Visitor, provider: 'linear' | 'jira') {
  const state = (await start(call, provider)).searchParams.get('state')!;
  return comeBack(call, provider, { code: `${provider}-code`, state });
}

const stored = async () => (await db.execute(sql`select * from tracker_connections`))[0]!;

describe('connecting Linear with OAuth', () => {
  test('an owner is sent to Linear for read access, and comes back connected', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    const consent = await start(owner, 'linear');
    assert.equal(consent.origin + consent.pathname, 'https://linear.app/oauth/authorize');
    assert.equal(consent.searchParams.get('client_id'), 'linear-client-id');
    assert.equal(consent.searchParams.get('scope'), 'read');
    assert.equal(
      consent.searchParams.get('redirect_uri'),
      `${config.PUBLIC_URL}/api/trackers/linear/oauth/callback`,
    );

    const back = await comeBack(owner, 'linear', {
      code: 'linear-code',
      state: consent.searchParams.get('state')!,
    });
    assert.equal(back.statusCode, 302);
    assert.equal(outcome(back).get('tracker'), 'connected');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), [{ provider: 'linear', label: 'Acme' }]);
    // The tokens were checked against Linear as a Bearer token, not an API key.
    assert.match(calls.at(-1)!.authorization!, /^Bearer linear-access-/);

    const row = await stored();
    assert.equal(row.method, 'oauth');
    assert.ok(!String(row.encrypted_token).includes('linear-access'));
    assert.ok(!String(row.encrypted_refresh_token).includes('linear-refresh'));

    // Everything that works with an API key works the same way.
    const projects = await owner('GET', '/api/trackers/linear/projects');
    assert.deepEqual(projects.json(), [{ id: TEAM, name: 'Engineering (ENG)' }]);
  });

  test('members cannot start connecting', async () => {
    pretendTrackers();
    const { member } = await organisationWithMember(selfHosted);
    assert.equal((await member('POST', '/api/trackers/linear/oauth')).statusCode, 403);
  });

  test('declining at Linear connects nothing', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const state = (await start(owner, 'linear')).searchParams.get('state')!;

    const back = await comeBack(owner, 'linear', { error: 'access_denied', state });
    assert.equal(outcome(back).get('tracker'), 'cancelled');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
  });

  test('a code Linear refuses connects nothing', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const state = (await start(owner, 'linear')).searchParams.get('state')!;

    const back = await comeBack(owner, 'linear', { code: 'forged', state });
    assert.equal(outcome(back).get('tracker'), 'failed');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
  });
});

describe('the state of a connection', () => {
  test("someone else's state is refused, and so is a state used twice", async () => {
    pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    const state = (await start(owner, 'linear')).searchParams.get('state')!;

    // Another member of the same organisation cannot finish the owner's connection.
    const stolen = await comeBack(member, 'linear', { code: 'linear-code', state });
    assert.equal(outcome(stolen).get('tracker'), 'failed');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
    // It was used up by the attempt.
    assert.equal(outcome(await comeBack(owner, 'linear', { code: 'linear-code', state })).get('tracker'), 'failed');

    const again = (await start(owner, 'linear')).searchParams.get('state')!;
    assert.equal(outcome(await comeBack(owner, 'linear', { code: 'linear-code', state: again })).get('tracker'), 'connected');
    assert.equal(outcome(await comeBack(owner, 'linear', { code: 'linear-code', state: again })).get('tracker'), 'failed');
  });

  test("another organisation's state is refused", async () => {
    pretendTrackers();
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'First');
    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Second');

    const state = (await start(first, 'linear')).searchParams.get('state')!;
    const back = await comeBack(second, 'linear', { code: 'linear-code', state });
    assert.equal(outcome(back).get('tracker'), 'failed');
    assert.deepEqual((await second('GET', '/api/trackers')).json(), []);
    assert.deepEqual((await first('GET', '/api/trackers')).json(), []);
  });

  test('a state is for one tracker only', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const state = (await start(owner, 'linear')).searchParams.get('state')!;
    const back = await comeBack(owner, 'jira', { code: 'jira-code', state });
    assert.equal(outcome(back).get('tracker'), 'failed');
  });

  test('a state that has run out is refused', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const state = (await start(owner, 'linear')).searchParams.get('state')!;
    await db.execute(sql`update verifications set expires_at = now() - interval '1 minute'`);
    assert.equal(outcome(await comeBack(owner, 'linear', { code: 'linear-code', state })).get('tracker'), 'failed');
  });
});

describe('connecting Jira with OAuth', () => {
  test('one site is connected straight away, through the Atlassian gateway', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);

    const consent = await start(owner, 'jira');
    assert.equal(consent.origin + consent.pathname, 'https://auth.atlassian.com/authorize');
    assert.equal(consent.searchParams.get('scope'), 'read:jira-work offline_access');
    assert.equal(consent.searchParams.get('client_id'), 'jira-client-id');

    const back = await comeBack(owner, 'jira', { code: 'jira-code', state: consent.searchParams.get('state')! });
    assert.equal(outcome(back).get('tracker'), 'connected');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), [{ provider: 'jira', label: 'acme.atlassian.net' }]);

    const projects = (await owner('GET', '/api/trackers/jira/projects')).json();
    assert.deepEqual(projects, [{ id: '10000', name: 'Website on cloud-a (WEB)' }]);
    assert.equal(calls.at(-1)!.url.origin, 'https://api.atlassian.com');
    assert.equal((await stored()).method, 'oauth');
  });

  test('with several sites the admin chooses one', async () => {
    const { settings } = pretendTrackers();
    settings.sites = [SITE_A, SITE_B];
    const { owner, member } = await organisationWithMember(selfHosted);

    const back = await connectWithOAuth(owner, 'jira');
    assert.equal(outcome(back).get('tracker'), 'choose_site');
    const pending = outcome(back).get('pending')!;
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);

    const sites = (await owner('GET', `/api/trackers/jira/oauth/sites?pending=${pending}`)).json();
    assert.deepEqual(sites.map((site: { id: string }) => site.id), ['cloud-a', 'cloud-b']);
    assert.ok(!JSON.stringify(sites).includes('access'));

    // Nobody else can see or finish it, and only the sites on offer can be chosen.
    assert.equal((await member('GET', `/api/trackers/jira/oauth/sites?pending=${pending}`)).statusCode, 403);
    assert.equal((await owner('POST', '/api/trackers/jira/oauth/site', { pending, cloudId: 'cloud-z' })).statusCode, 400);

    const chosen = await owner('POST', '/api/trackers/jira/oauth/site', { pending, cloudId: 'cloud-b' });
    assert.equal(chosen.statusCode, 200);
    assert.deepEqual(chosen.json(), { provider: 'jira', label: 'beta.atlassian.net' });
    assert.equal((await stored()).cloud_id, 'cloud-b');
    const projects = (await owner('GET', '/api/trackers/jira/projects')).json();
    assert.equal(projects[0].name, 'Website on cloud-b (WEB)');
    // Choosing uses it up.
    assert.equal((await owner('POST', '/api/trackers/jira/oauth/site', { pending, cloudId: 'cloud-b' })).statusCode, 404);
  });

  test('a sign-in that reaches no site connects nothing', async () => {
    const { settings } = pretendTrackers();
    settings.sites = [];
    const { owner } = await organisationWithMember(selfHosted);
    assert.equal(outcome(await connectWithOAuth(owner, 'jira')).get('tracker'), 'no_site');
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
  });
});

describe('keeping an OAuth connection working', () => {
  test('an access token about to expire is renewed before it is used', async () => {
    const { calls, settings } = pretendTrackers();
    settings.expiresIn = 60;
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'linear');
    const before = String((await stored()).encrypted_token);

    settings.expiresIn = 3600;
    const projects = await owner('GET', '/api/trackers/linear/projects');
    assert.equal(projects.statusCode, 200);

    const renewal = calls.find((call) => call.body?.grant_type === 'refresh_token')!;
    assert.match(renewal.body.refresh_token, /^linear-refresh-/);
    const row = await stored();
    assert.notEqual(String(row.encrypted_token), before);
    // The request that renewed it used the new token.
    assert.equal(calls.at(-1)!.authorization, `Bearer linear-access-2`);

    // The new token is good for an hour, so the next request does not renew again.
    const renewals = () => calls.filter((call) => call.body?.grant_type === 'refresh_token').length;
    await owner('GET', '/api/trackers/linear/projects');
    assert.equal(renewals(), 1);
  });

  test("Atlassian's new refresh token replaces the old one", async () => {
    const { calls, settings } = pretendTrackers();
    settings.expiresIn = 60;
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'jira');

    settings.expiresIn = 3600;
    assert.equal((await owner('GET', '/api/trackers/jira/projects')).statusCode, 200);
    assert.equal(calls.filter((call) => call.body?.grant_type === 'refresh_token').length, 1);

    // The next renewal would use the rotated token: renew again and see it sent.
    await db.execute(sql`update tracker_connections set expires_at = now()`);
    assert.equal((await owner('GET', '/api/trackers/jira/projects')).statusCode, 200);
    const sent = calls.filter((call) => call.body?.grant_type === 'refresh_token').map((call) => call.body.refresh_token);
    assert.equal(sent.length, 2);
    assert.notEqual(sent[0], sent[1]);
  });

  test('requests made together renew the token once', async () => {
    const { calls, settings } = pretendTrackers();
    settings.expiresIn = 60;
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'linear');
    settings.expiresIn = 3600;

    const responses = await Promise.all([1, 2, 3].map(() => owner('GET', '/api/trackers/linear/projects')));
    assert.deepEqual(responses.map((response) => response.statusCode), [200, 200, 200]);
    assert.equal(calls.filter((call) => call.body?.grant_type === 'refresh_token').length, 1);
  });

  test('a grant that was revoked asks to be connected again', async () => {
    const { settings } = pretendTrackers();
    settings.expiresIn = 60;
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'linear');
    await connectWithOAuth(owner, 'jira');

    // The refresh token no longer works.
    settings.refreshRefused = true;
    for (const provider of ['linear', 'jira']) {
      const response = await owner('GET', `/api/trackers/${provider}/projects`);
      assert.equal(response.statusCode, 409, provider);
      assert.match(response.json().message, /connect it again/);
    }
  });

  test('an access token the tracker refuses asks to be connected again', async () => {
    const { settings } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'linear');
    await connectWithOAuth(owner, 'jira');

    settings.revokeApiAccess = true;
    for (const provider of ['linear', 'jira']) {
      const response = await owner('GET', `/api/trackers/${provider}/projects`);
      assert.equal(response.statusCode, 409, provider);
      assert.match(response.json().message, /connect it again/);
    }
  });
});

describe('disconnecting', () => {
  test('revokes the grant at Linear', async () => {
    const { calls } = pretendTrackers();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'linear');

    assert.equal((await member('DELETE', '/api/trackers/linear')).statusCode, 403);
    assert.equal((await owner('DELETE', '/api/trackers/linear')).statusCode, 204);
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);

    const revoke = calls.find((call) => call.url.href === 'https://api.linear.app/oauth/revoke')!;
    assert.match(revoke.body.token, /^linear-refresh-/);
    assert.match(revoke.authorization!, /^Bearer linear-access-/);
  });

  test('removes a Jira connection, which Atlassian has no way to revoke from outside', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'jira');
    const before = calls.length;

    assert.equal((await owner('DELETE', '/api/trackers/jira')).statusCode, 204);
    assert.deepEqual((await owner('GET', '/api/trackers')).json(), []);
    assert.equal(calls.length, before);
  });

  test('connecting again revokes the grant it replaces', async () => {
    const { calls } = pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    await connectWithOAuth(owner, 'linear');
    await connectWithOAuth(owner, 'linear');

    const revoked = calls.filter((call) => call.url.href === 'https://api.linear.app/oauth/revoke');
    assert.equal(revoked.length, 1);
    assert.equal(revoked[0]!.body.token, 'linear-refresh-1');
    // The connection that is left still works.
    assert.equal((await owner('GET', '/api/trackers/linear/projects')).statusCode, 200);
  });
});

describe('what the instance offers', () => {
  test('lists the trackers that have an OAuth app', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    assert.deepEqual((await owner('GET', '/api/trackers/options')).json().oauth, ['jira', 'linear']);
  });
});

describe('the Confluence scopes', () => {
  test('are asked of Atlassian with write access, and not for reading only', async () => {
    pretendTrackers();
    const { owner } = await organisationWithMember(selfHosted);
    const scopes = async (body?: object) =>
      new URL((await owner('POST', '/api/trackers/jira/oauth', body)).json().url).searchParams.get('scope')!.split(' ');
    const write = await scopes({ write: true });
    for (const scope of CONFLUENCE_SCOPES) assert.ok(write.includes(scope), scope);
    assert.ok(!(await scopes()).some((scope) => scope.endsWith(':confluence')));
  });

  test('count only when the site was given every one of them', () => {
    const all = { id: 'cloud-a', scopes: ['read:jira-work', ...CONFLUENCE_SCOPES] };
    assert.ok(hasConfluenceScopes([all], 'cloud-a'));
    // Connected before they were asked for: Jira's scopes only.
    assert.ok(!hasConfluenceScopes([{ id: 'cloud-a', scopes: ['read:jira-work', 'write:jira-work'] }], 'cloud-a'));
    assert.ok(!hasConfluenceScopes([{ id: 'cloud-a', scopes: CONFLUENCE_SCOPES.slice(1) }], 'cloud-a'));
    // Another site's are not this one's.
    assert.ok(!hasConfluenceScopes([{ ...all, id: 'cloud-b' }], 'cloud-a'));
    // Atlassian may list a site once for Jira and once for Confluence.
    assert.ok(
      hasConfluenceScopes(
        [
          { id: 'cloud-a', scopes: ['read:jira-work'] },
          { id: 'cloud-a', scopes: CONFLUENCE_SCOPES },
        ],
        'cloud-a',
      ),
    );
  });
});
