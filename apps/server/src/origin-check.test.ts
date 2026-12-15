import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import { db, hosted, selfHosted, sql } from './testing.ts';
// After the testing setup, which points the database at the test one before anything reads it.
import { config } from './config.ts';
import { addOriginCheck, OTHER_SITE } from './origin-check.ts';

const ours = new URL(config.PUBLIC_URL).origin;
const elsewhere = 'https://evil.example';

/**
 * A browser that remembers its cookies, like `visitor` in testing.ts, but
 * whose requests can come from a page on any site: ours unless told otherwise,
 * and none at all (as from a script) with `null`.
 */
function browser(app: FastifyInstance) {
  const cookies = new Map<string, string>();
  const headers = (origin: string | null) => ({
    cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    ...(origin !== null && { origin }),
  });
  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    body?: object,
    origin: string | null = ours,
  ) => {
    const response = await app.inject({ method, url, headers: headers(origin), ...(body && { payload: body }) });
    for (const cookie of [response.headers['set-cookie'] ?? []].flat()) {
      const [pair = ''] = cookie.split(';');
      const separator = pair.indexOf('=');
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
  };
  const connect = (path: string, origin: string | null) => app.injectWS(path, { headers: headers(origin) });
  return Object.assign(call, { connect });
}

/** Someone signed in to an organisation of their own, with a planning session in it. */
async function ownerWithSession(app: FastifyInstance) {
  const owner = browser(app);
  await owner('POST', '/api/auth/sign-up/email', {
    name: 'owner',
    email: 'owner@example.com',
    password: 'correct horse battery',
  });
  await owner('POST', '/api/auth/organization/create', { name: 'Acme', slug: 'acme' });
  const created = await owner('POST', '/api/planning/sessions', { name: 'Sprint 1' });
  assert.equal(created.statusCode, 200, created.body);
  return { owner, sessionId: created.json().id as string };
}

const sessionCount = async () =>
  (await db.execute(sql`select count(*)::int as count from planning_sessions`))[0]!.count;

for (const [edition, app] of [
  ['self-hosted', selfHosted],
  ['hosted', hosted],
] as const) {
  describe(`requests from other sites (${edition})`, () => {
    test('a change asked for by a page on another site is refused, and changes nothing', async () => {
      const { owner, sessionId } = await ownerWithSession(app);
      for (const origin of [elsewhere, 'null', ours.replace(/^http/, 'ws'), `${ours}.evil.example`, `${ours}:1`]) {
        const made = await owner('POST', '/api/planning/sessions', { name: 'Not mine' }, origin);
        assert.equal(made.statusCode, 403, origin);
        assert.equal(made.json().message, OTHER_SITE);
      }
      assert.equal((await owner('PUT', '/api/planning/default-cards', { cards: ['1', '2'] }, elsewhere)).statusCode, 403);
      assert.equal((await owner('DELETE', `/api/planning/sessions/${sessionId}`, undefined, elsewhere)).statusCode, 403);
      assert.equal(await sessionCount(), 1);
    });

    test('the same changes from the app’s own pages, or from a script that names no page, go through', async () => {
      const { owner, sessionId } = await ownerWithSession(app);
      assert.equal((await owner('POST', '/api/planning/sessions', { name: 'Sprint 2' })).statusCode, 200);
      assert.equal((await owner('POST', '/api/planning/sessions', { name: 'Sprint 3' }, null)).statusCode, 200);
      assert.equal((await owner('DELETE', `/api/planning/sessions/${sessionId}`)).statusCode, 204);
      assert.equal(await sessionCount(), 2);
    });

    test('reading is not refused, wherever the page is', async () => {
      const { owner } = await ownerWithSession(app);
      const listed = await owner('GET', '/api/planning/sessions', undefined, elsewhere);
      assert.equal(listed.statusCode, 200);
      assert.equal(listed.json().length, 1);
    });

    test('Better Auth’s own routes are covered: another site cannot sign someone out or delete their account', async () => {
      const { owner } = await ownerWithSession(app);
      assert.equal((await owner('POST', '/api/auth/sign-out', {}, elsewhere)).statusCode, 403);
      assert.equal(
        (await owner('POST', '/api/auth/delete-user', { password: 'correct horse battery' }, elsewhere)).statusCode,
        403,
      );
      const session = (await owner('GET', '/api/auth/get-session')).json();
      assert.equal(session?.user.email, 'owner@example.com');
    });

    test('a live meeting’s connection opened from another site is refused', async () => {
      const { owner, sessionId } = await ownerWithSession(app);
      await assert.rejects(owner.connect(`/ws/planning/${sessionId}`, elsewhere), /Unexpected server response: 403/);
      await assert.rejects(owner.connect(`/ws/planning/${sessionId}`, 'null'), /Unexpected server response: 403/);
      // From the app's own page, and from something that is not a browser, it opens.
      for (const origin of [ours, null]) {
        const socket = await owner.connect(`/ws/planning/${sessionId}`, origin);
        socket.terminate();
      }
    });

    test('a request signed with an API token goes through from anywhere', async () => {
      const { owner } = await ownerWithSession(app);
      const { token } = (await owner('POST', '/api/api-tokens', { name: 'MCP', scope: 'write' })).json();
      const response = await app.inject({
        method: 'POST',
        url: '/api/planning/sessions',
        headers: { authorization: `Bearer ${token}`, origin: elsewhere },
        payload: { name: 'From an assistant' },
      });
      assert.equal(response.statusCode, 200, response.body);
      // Something that only looks like a token does not get the cookie past the check.
      const lookalike = await app.inject({
        method: 'POST',
        url: '/api/planning/sessions',
        headers: { authorization: 'Bearer not-a-token', origin: elsewhere, cookie: '' },
        payload: { name: 'Nope' },
      });
      assert.equal(lookalike.statusCode, 403);
      assert.equal(await sessionCount(), 2);
    });

    test('guests join and vote from the guest page as before, but not from another site', async () => {
      const { owner, sessionId } = await ownerWithSession(app);
      await owner('POST', `/api/planning/sessions/${sessionId}/stories`, { title: 'Login page' });
      await owner('POST', `/api/planning/sessions/${sessionId}/guest-link`);
      const link = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json().guestLink;

      const guest = browser(app);
      assert.equal((await guest('POST', `/api/guest/links/${link}/join`, { name: 'Gwen' }, elsewhere)).statusCode, 403);
      assert.equal((await guest('POST', `/api/guest/links/${link}/join`, { name: 'Gwen' })).statusCode, 200);
      assert.equal((await guest('POST', `/api/planning/sessions/${sessionId}/vote`, { value: '5' }, elsewhere)).statusCode, 403);
      assert.equal((await guest('POST', `/api/planning/sessions/${sessionId}/vote`, { value: '5' })).statusCode, 204);
      const socket = await guest.connect(`/ws/planning/${sessionId}`, ours);
      socket.terminate();
    });
    test('cryptographically signed external chat bot endpoints bypass browser Origin checks, while team bot settings still enforce them', async () => {
      const { owner } = await ownerWithSession(app);
      const team = (await owner('POST', '/api/teams', { name: 'BotTeam' })).json().id as string;

      // Team management endpoint must still reject cross-site browser Origin!
      assert.equal(
        (
          await owner(
            'PUT',
            `/api/teams/${team}/chat-bot`,
            { provider: 'slack', channelId: 'C123', locale: 'en-GB' },
            elsewhere,
          )
        ).statusCode,
        403,
      );

      // External Slack/Teams webhook receivers bypass browser Origin check (they authenticate via HMAC/JWT, never cookies).
      const slackRes = await app.inject({
        method: 'POST',
        url: '/api/chat-bots/slack/commands',
        headers: { origin: elsewhere, 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'command=%2Fopenscrum',
      });
      assert.notEqual(slackRes.statusCode, 403);

      const teamsRes = await app.inject({
        method: 'POST',
        url: '/api/chat-bots/teams/messages',
        headers: { origin: elsewhere },
        payload: { type: 'message' },
      });
      assert.notEqual(teamsRes.statusCode, 403);
    });
  });
}

describe('the origin compared with', () => {
  test('is PUBLIC_URL’s, without its path or a default port', async () => {
    const app = Fastify();
    addOriginCheck(app, 'https://scrum.example.com:443/team/');
    app.post('/api/thing', async () => ({ done: true }));
    const post = (origin: string) => app.inject({ method: 'POST', url: '/api/thing', headers: { origin } });
    assert.equal((await post('https://scrum.example.com')).statusCode, 200);
    for (const origin of ['http://scrum.example.com', 'https://scrum.example.com:8443', 'https://example.com', 'https://scrum.example.com.evil.example']) {
      assert.equal((await post(origin)).statusCode, 403, origin);
    }
    await app.close();
  });
});
