import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, mock, test } from 'node:test';

// The operator's OAuth app. Set before anything reads the configuration.
process.env.LINEAR_CLIENT_ID = 'linear-client-id';
process.env.LINEAR_CLIENT_SECRET = 'linear-client-secret';

const { organisationWithMember, visitor } = await import('./testing.ts');
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { scrubText } = await import('./logging.ts');

/** Every line the app below has logged since the test began. */
const lines: string[] = [];
const app = await buildApp(createAuth({ multiTenant: false }), {
  logger: { stream: { write: (line) => void lines.push(line) } },
});

type Line = {
  msg: string;
  req?: { method: string; url: string };
  res?: { statusCode: number };
  responseTime?: number;
  err?: Record<string, any>;
};
const logged = () => lines.map((line) => JSON.parse(line) as Line);
const urls = () => logged().flatMap((line) => line.req?.url ?? []);

function assertAbsent(...secrets: string[]) {
  assert.ok(lines.length > 0, 'nothing was logged');
  const all = lines.join('');
  for (const secret of secrets) assert.ok(!all.includes(secret), `${secret} was logged:\n${all}`);
}

beforeEach(() => void (lines.length = 0));
afterEach(() => mock.restoreAll());
after(() => app.close());

describe('what the server logs', () => {
  test('a guest joins without the link or their cookie being logged', async () => {
    const { owner } = await organisationWithMember(app);
    const sessions = '/api/planning/sessions';
    const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
    await owner('POST', `${sessions}/${id}/guest-link`);
    const link = (await owner('GET', `${sessions}/${id}`)).json().guestLink as string;
    lines.length = 0;

    const guest = visitor(app);
    assert.equal((await guest('GET', `/api/guest/links/${link}`)).statusCode, 200);
    const joined = await guest('POST', `/api/guest/links/${link}/join`, { name: 'Gwen' });
    assert.equal(joined.statusCode, 200);
    // A route that is not there, which Fastify quotes in its message.
    await guest('GET', `/api/guest/links/${link}/nothing`);
    await guest('GET', `/join/${link}`);

    const secret = String(joined.headers['set-cookie']).split(/[=;]/)[1]!;
    assertAbsent(link, secret);
    // The route is still there to read, with how it went and how long it took.
    assert.deepEqual(urls().slice(0, 2), [
      '/api/guest/links/[redacted]',
      '/api/guest/links/[redacted]/join',
    ]);
    const completed = logged().filter((line) => line.msg === 'request completed');
    assert.equal(completed[0]!.res!.statusCode, 200);
    assert.equal(typeof completed[0]!.responseTime, 'number');
    assert.equal(logged()[0]!.req!.method, 'GET');
  });

  test('OAuth callbacks are logged without their code, state or pending id', async () => {
    const { owner } = await organisationWithMember(app);
    const started = await owner('POST', '/api/trackers/linear/oauth');
    const state = new URL(started.json().url).searchParams.get('state')!;
    lines.length = 0;
    // Linear's token service refuses, so the failure is logged as well.
    mock.method(globalThis, 'fetch', (async () =>
      Response.json({ error: 'invalid_grant' }, { status: 400 })) as typeof fetch);

    await owner('GET', `/api/trackers/linear/oauth/callback?code=tracker-code-123&state=${state}`);
    await owner('GET', '/api/sign-in-connections/microsoft/callback?code=sso-code-456&state=sso-state-789');
    await visitor(app)('GET', '/api/auth/callback/google?code=google-code-321&state=google-state-654');
    await owner('GET', '/api/trackers/jira/oauth/sites?pending=pending-id-987');
    await owner('GET', '/settings?tracker=choose_site&pending=pending-id-987');

    assertAbsent(
      'tracker-code-123',
      state,
      'sso-code-456',
      'sso-state-789',
      'google-code-321',
      'google-state-654',
      'pending-id-987',
    );
    assert.equal(urls()[0], '/api/trackers/linear/oauth/callback?code=[redacted]&state=[redacted]');
    assert.ok(logged().some((line) => line.msg === 'Could not connect the tracker with OAuth' && line.err?.message));
  });

  test("an error's request headers, tokens and query values are not logged", () => {
    const headers = { Authorization: 'Basic dXNlcjpqaXJhLXNlY3JldA==', 'X-Trace': 'kept' };
    const config = { url: 'https://acme.atlassian.net/rest/api/3/myself', headers, data: 'sent-body-1' };
    const cause = Object.assign(new Error('refused Bearer cause-token-abcdefgh123'), {
      request: { headers: new Map(), body: 'sent-body-2', authorization: 'lin_api_secret' },
    });
    const error = Object.assign(new Error('Failed query: select 1\nparams: query-value-1', { cause }), {
      config,
      response: { status: 401, config: { headers: { authorization: 'Bearer response-token', other: 'response-other' } } },
      tokens: { accessToken: 'access-1', refreshToken: 'refresh-1' },
      params: ['query-value-2'],
    });

    app.log.warn({ err: error }, 'Could not reach Jira');
    app.log.error(error);
    app.log.info({ req: undefined, headers: { authorization: 'plain-header', cookie: 'plain-cookie' } });
    app.log.info({ connection: { token: 'plain-token' } }, 'at /invitations/invite-id-1');

    assertAbsent(
      'dXNlcjpqaXJhLXNlY3JldA',
      'sent-body',
      'cause-token',
      'lin_api_secret',
      'query-value',
      'response-token',
      'response-other',
      'access-1',
      'refresh-1',
      'plain-header',
      'plain-cookie',
      'plain-token',
      'invite-id-1',
    );
    const { err } = logged()[0]!;
    assert.equal(err!.type, 'Error');
    assert.match(err!.stack, /logging\.test\.ts/);
    assert.equal(err!.config.url, config.url);
    assert.equal(err!.config.headers['X-Trace'], 'kept');
    assert.equal(err!.response.status, 401);
    // Only the copy that is logged loses them.
    assert.equal(headers.Authorization, 'Basic dXNlcjpqaXJhLXNlY3JldA==');
    assert.equal(config.data, 'sent-body-1');
  });

  test('addresses lose their secrets and nothing else', () => {
    for (const [url, expected] of [
      ['/api/invitations/abc123', '/api/invitations/[redacted]'],
      ['/invitations/abc123?x=1', '/invitations/[redacted]?x=1'],
      ['/api/auth/reset-password/abc123?callbackURL=%2Freset-password', '/api/auth/reset-password/[redacted]?callbackURL=%2Freset-password'],
      ['/reset-password?token=abc123', '/reset-password?token=[redacted]'],
      ['/api/auth/verify-email?token=abc123&callbackURL=%2F', '/api/auth/verify-email?token=[redacted]&callbackURL=%2F'],
      ['/api/auth/organization/get-invitation?id=abc123', '/api/auth/organization/get-invitation?id=[redacted]'],
      ['/sign-in?redirect=%2Finvitations%2Fabc123', '/sign-in?redirect=[redacted]'],
      ['/x?%63ode=abc123', '/x?%63ode=[redacted]'],
      ['/api/planning/sessions/abc123?team=t1&status=open', '/api/planning/sessions/abc123?team=t1&status=open'],
      ['/api/auth/reset-password', '/api/auth/reset-password'],
    ]) {
      assert.equal(scrubText(url!), expected);
    }
  });
});
