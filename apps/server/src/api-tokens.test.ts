import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { apiTokens, planningSessions } from './db/schema.ts';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  removeMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';
// After the testing setup, which points the database at the test one before anything reads it.
import { InMemoryRateLimiter } from './api-tokens.ts';
import { buildOpenApi, documentedRoutes } from './openapi.ts';

type Created = { id: string; token: string };

const makeToken = async (call: Visitor, name: string, scope: 'read' | 'write', extra: object = {}) => {
  const response = await call('POST', '/api/api-tokens', { name, scope, ...extra });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as Created;
};

/** A script: no cookies, only the token. */
const script = (app: FastifyInstance, token: string) => {
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(body && { payload: body }),
    });
  return call;
};

for (const [edition, app] of [
  ['self-hosted', selfHosted],
  ['hosted', hosted],
] as const) {
  describe(`API tokens (${edition})`, () => {
    test('a token is shown once and only its hash is stored', async () => {
      const { owner } = await organisationWithMember(app);
      const { token, id } = await makeToken(owner, 'CI', 'read');
      assert.match(token, /^os_[A-Za-z0-9_-]{40,}$/);

      const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, id));
      assert.match(row!.tokenHash, /^[0-9a-f]{64}$/);
      const rows = await db.execute<{ row: string }>(sql`select t::text as row from api_tokens t`);
      assert.ok(!rows.some(({ row }) => row.includes(token)), 'the token itself was stored');

      const listed = (await owner('GET', '/api/api-tokens')).body;
      assert.ok(!listed.includes(token));
      assert.equal(JSON.parse(listed)[0].name, 'CI');
    });

    test('a token acts as its owner and records when it was used', async () => {
      const { owner } = await organisationWithMember(app);
      await owner('POST', '/api/planning/sessions', { name: 'Sprint 1' });
      const { token, id } = await makeToken(owner, 'CI', 'read');

      const response = await script(app, token)('GET', '/api/planning/sessions');
      assert.equal(response.statusCode, 200);
      assert.deepEqual(
        response.json().map((session: { name: string }) => session.name),
        ['Sprint 1'],
      );
      const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, id));
      assert.ok(row!.lastUsedAt);
    });

    test('a read token is refused on anything but GET', async () => {
      const { owner } = await organisationWithMember(app);
      const { token } = await makeToken(owner, 'Reader', 'read');
      const response = await script(app, token)('POST', '/api/planning/sessions', { name: 'Nope' });
      assert.equal(response.statusCode, 403);
      assert.equal(await db.$count(planningSessions), 0);
    });

    test('a read and write token can change things, and no more than its owner can', async () => {
      const { owner, member } = await organisationWithMember(app);
      const ownerToken = await makeToken(owner, 'Writer', 'write');
      const created = await script(app, ownerToken.token)('POST', '/api/planning/sessions', {
        name: 'From CI',
      });
      assert.equal(created.statusCode, 200);

      // A member cannot delete a session someone else started, so neither can their token.
      const memberToken = await makeToken(member, 'Member writer', 'write');
      const refused = await script(app, memberToken.token)('DELETE', `/api/planning/sessions/${created.json().id}`);
      assert.equal(refused.statusCode, 403);
      assert.equal(await db.$count(planningSessions), 1);
    });

    test('a token, even an owner’s, can read the organisation’s settings but not change them', async () => {
      const { owner } = await organisationWithMember(app);
      const made = await owner('POST', '/api/webhooks', { url: 'https://93.184.216.34/hook', events: ['meeting.created'] });
      assert.equal(made.statusCode, 200, made.body);
      const webhookId = made.json().id;
      const { token } = await makeToken(owner, 'Everything', 'write');
      const asScript = script(app, token);

      for (const [method, url, body] of [
        ['POST', '/api/webhooks', { url: 'https://203.0.113.9/steal', events: ['meeting.created'] }],
        ['PUT', `/api/webhooks/${webhookId}`, { url: 'https://203.0.113.9/steal', events: ['meeting.created'], enabled: true }],
        ['POST', `/api/webhooks/${webhookId}/secret`],
        ['POST', `/api/webhooks/${webhookId}/test`],
        ['DELETE', `/api/webhooks/${webhookId}`],
        ['PUT', '/api/trackers/linear', { token: 'lin_api_somebody-elses' }],
        ['DELETE', '/api/trackers/jira'],
        ['POST', '/api/trackers/linear/oauth'],
        ['PUT', '/api/trackers/linear/write-back', { enabled: true }],
        ['PUT', '/api/retention', { days: 30 }],
        ['PUT', '/api/planning/default-cards', { cards: ['1', '2'] }],
        ['PUT', '/api/planning/guest-links-allowed', { allowed: false }],
        ['PUT', '/api/retrospectives/default-template', { template: 'start-stop-continue' }],
        // Spelt so that the router reaches the same routes.
        ['POST', '/api/%77ebhooks', { url: 'https://203.0.113.9/steal', events: ['meeting.created'] }],
        ['PUT', '/api/Webhooks/' + webhookId, { url: 'https://203.0.113.9/steal', events: ['meeting.created'], enabled: true }],
      ] as const) {
        const response = await asScript(method, url, body);
        assert.ok(
          response.statusCode === 403 || response.statusCode === 404,
          `${method} ${url} answered ${response.statusCode}`,
        );
      }
      // Nothing was changed: the one webhook is still there, sending where it did.
      const webhooks = await owner('GET', '/api/webhooks');
      assert.deepEqual(
        webhooks.json().map((webhook: { url: string }) => webhook.url),
        ['https://93.184.216.34/hook'],
      );
      // The same requests are refused with a token, not for the owner: the owner can still change them.
      const message = (await asScript('PUT', '/api/planning/default-cards', { cards: ['1', '2'] })).json();
      assert.match(message.message, /cannot change the organisation’s settings/);
      assert.ok((await owner('PUT', '/api/planning/default-cards', { cards: ['1', '2'] })).statusCode < 300);

      // Reading them is fine.
      assert.equal((await asScript('GET', '/api/webhooks')).statusCode, 200);
      assert.equal((await asScript('GET', '/api/trackers')).statusCode, 200);
      assert.equal((await asScript('GET', '/api/planning/default-cards')).statusCode, 200);
    });

    test('a revoked token is refused', async () => {
      const { owner } = await organisationWithMember(app);
      const { token, id } = await makeToken(owner, 'Short lived', 'read');
      assert.equal((await script(app, token)('GET', '/api/planning/sessions')).statusCode, 200);

      assert.equal((await owner('DELETE', `/api/api-tokens/${id}`)).statusCode, 204);
      assert.equal((await script(app, token)('GET', '/api/planning/sessions')).statusCode, 401);
    });

    test('an expired token is refused', async () => {
      const { owner } = await organisationWithMember(app);
      const { token, id } = await makeToken(owner, 'Expiring', 'read', { expiresInDays: 30 });
      assert.equal((await script(app, token)('GET', '/api/planning/sessions')).statusCode, 200);

      await db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(apiTokens.id, id));
      assert.equal((await script(app, token)('GET', '/api/planning/sessions')).statusCode, 401);
    });

    test('a made-up or malformed token is refused', async () => {
      await organisationWithMember(app);
      assert.equal((await script(app, 'os_notarealtoken')('GET', '/api/planning/sessions')).statusCode, 401);
      assert.equal((await script(app, 'os_')('GET', '/api/planning/sessions')).statusCode, 401);
    });

    test('a token stops working once its owner has left the organisation', async () => {
      const { owner, member, memberId } = await organisationWithMember(app);
      const { token } = await makeToken(member, 'Mine', 'read');
      assert.equal((await script(app, token)('GET', '/api/planning/sessions')).statusCode, 200);

      await removeMember(owner, memberId);
      assert.equal((await script(app, token)('GET', '/api/planning/sessions')).statusCode, 401);
    });

    test('a token never works for signing in, the account or other tokens', async () => {
      const { owner } = await organisationWithMember(app);
      const { token } = await makeToken(owner, 'Everything', 'write');
      const asScript = script(app, token);

      for (const [method, url, body] of [
        ['GET', '/api/account'],
        ['GET', '/api/account/export'],
        ['POST', '/api/auth/delete-user', { password: 'correct horse battery' }],
        ['POST', '/api/auth/change-password', { currentPassword: 'a', newPassword: 'b' }],
        ['GET', '/api/api-tokens'],
        ['POST', '/api/api-tokens', { name: 'Another', scope: 'write' }],
        ['GET', '/api/sign-in-connections'],
      ] as const) {
        const response = await asScript(method, url, body);
        assert.ok(
          response.statusCode === 401 || response.statusCode === 403,
          `${method} ${url} answered ${response.statusCode}`,
        );
        assert.ok(!response.body.includes('owner@example.com'));
      }
      // Better Auth answers a request without a session of its own with nothing at all.
      assert.equal((await asScript('GET', '/api/auth/get-session')).body, 'null');
      assert.equal(await db.$count(apiTokens), 1);
    });

    test('an encoded or differently cased path does not get a token past the same refusals', async () => {
      const { owner } = await organisationWithMember(app);
      const { token } = await makeToken(owner, 'Everything', 'write');
      const asScript = script(app, token);

      for (const [method, url, body] of [
        ['GET', '/api/%61pi-tokens'],
        ['GET', '/api/%61pi-tokens/organisation'],
        ['POST', '/api/%61pi-tokens', { name: 'Another', scope: 'write' }],
        ['GET', '/api/API-tokens'],
        ['GET', '/api/sign-in%2Dconnections'],
        ['GET', '/api/%61ccount/export'],
        ['DELETE', `/api/%61pi-tokens/${(await db.select().from(apiTokens))[0]!.id}`],
      ] as const) {
        const response = await asScript(method, url, body);
        assert.ok(
          response.statusCode === 401 || response.statusCode === 403 || response.statusCode === 404,
          `${method} ${url} answered ${response.statusCode}`,
        );
        assert.ok(!response.body.includes('Everything'), `${method} ${url} leaked a token`);
      }
      assert.equal(await db.$count(apiTokens), 1);
    });

    test('a token cannot be used with a signed-in cookie and still get the owner’s session by accident', async () => {
      // The token wins: a read token with someone's cookie alongside is still read only.
      const { owner } = await organisationWithMember(app);
      const { token } = await makeToken(owner, 'Reader', 'read');
      const response = await app.inject({
        method: 'POST',
        url: '/api/planning/sessions',
        headers: { authorization: `Bearer ${token}`, cookie: 'irrelevant=1' },
        payload: { name: 'Nope' },
      });
      assert.equal(response.statusCode, 403);
    });

    test('owners and admins see and revoke every token; members see only their own', async () => {
      const { owner, member } = await organisationWithMember(app);
      const ownerToken = await makeToken(owner, 'Owner token', 'read');
      const memberToken = await makeToken(member, 'Member token', 'write');

      const all = (await owner('GET', '/api/api-tokens/organisation')).json();
      assert.deepEqual(all.map((token: { name: string }) => token.name).sort(), [
        'Member token',
        'Owner token',
      ]);
      assert.ok(all.every((token: { ownerName: string; lastUsedAt: unknown }) => token.ownerName));

      assert.equal((await member('GET', '/api/api-tokens/organisation')).statusCode, 403);
      assert.equal((await member('DELETE', `/api/api-tokens/${ownerToken.id}`)).statusCode, 404);
      assert.equal((await member('GET', '/api/api-tokens')).json().length, 1);

      assert.equal((await owner('DELETE', `/api/api-tokens/${memberToken.id}`)).statusCode, 204);
      assert.equal((await script(app, memberToken.token)('GET', '/api/planning/sessions')).statusCode, 401);
    });

    test('deleting an account deletes its tokens', async () => {
      const { member } = await organisationWithMember(app);
      await makeToken(member, 'Goes with me', 'read');
      assert.equal(await db.$count(apiTokens), 1);
      const response = await member('POST', '/api/auth/delete-user', { password: 'correct horse battery' });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(await db.$count(apiTokens), 0);
    });

    test('a token needs a name and a scope', async () => {
      const { owner } = await organisationWithMember(app);
      assert.equal((await owner('POST', '/api/api-tokens', { name: '', scope: 'read' })).statusCode, 400);
      assert.equal((await owner('POST', '/api/api-tokens', { name: 'x', scope: 'admin' })).statusCode, 400);
      assert.equal(
        (await owner('POST', '/api/api-tokens', { name: 'x', scope: 'read', expiresInDays: 0 })).statusCode,
        400,
      );
    });
  });
}

describe('API tokens and organisations', () => {
  test('a token only reaches the organisation it was made in', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'First');
    const session = (await first('POST', '/api/planning/sessions', { name: 'Private to First' })).json();
    const { token: firstToken } = await makeToken(first, 'First token', 'write');

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Second');
    const { token: secondToken } = await makeToken(second, 'Second token', 'write');

    const asSecond = script(hosted, secondToken);
    assert.deepEqual((await asSecond('GET', '/api/planning/sessions')).json(), []);
    assert.equal((await asSecond('GET', `/api/planning/sessions/${session.id}`)).statusCode, 404);
    assert.equal((await asSecond('GET', `/api/planning/sessions/${session.id}/summary`)).statusCode, 404);
    assert.equal(
      (await asSecond('POST', `/api/planning/sessions/${session.id}/stories`, { title: 'Sneaky' })).statusCode,
      404,
    );
    assert.equal((await asSecond('DELETE', `/api/planning/sessions/${session.id}`)).statusCode, 404);

    assert.equal((await script(hosted, firstToken)('GET', `/api/planning/sessions/${session.id}`)).statusCode, 200);
  });
});

describe('the rate limit', () => {
  test('refuses requests past the limit until the minute is over', () => {
    const limiter = new InMemoryRateLimiter(2, 60_000);
    assert.equal(limiter.allow('a'), true);
    assert.equal(limiter.allow('a'), true);
    assert.equal(limiter.allow('a'), false);
    assert.equal(limiter.allow('b'), true, 'another token has its own count');
  });

  test('starts again in the next window', async () => {
    const limiter = new InMemoryRateLimiter(1, 20);
    assert.equal(limiter.allow('a'), true);
    assert.equal(limiter.allow('a'), false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(limiter.allow('a'), true);
  });
});

describe('the API document', () => {
  test('describes only routes that exist', () => {
    for (const [method, url] of documentedRoutes) {
      assert.ok(selfHosted.hasRoute({ method: method as 'GET', url }), `${method} ${url} is not a route`);
    }
  });

  test('is the one published on the docs site', () => {
    // Git may check the file out with Windows line endings; they do not matter.
    const published = readFileSync(new URL('../../../docs/public/openapi.json', import.meta.url), 'utf8').replace(
      /\r\n/g,
      '\n',
    );
    assert.equal(
      published,
      `${JSON.stringify(buildOpenApi(), null, 2)}\n`,
      'Run: node --env-file=.env apps/server/src/openapi.ts',
    );
  });
});
