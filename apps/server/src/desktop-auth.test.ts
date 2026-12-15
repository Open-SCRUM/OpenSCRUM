import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  selfHosted,
  signUp,
  visitor,
} from './testing.ts';

const { config } = await import('./config.ts');
const { desktopAuthCodes } = await import('./db/schema.ts');
const {
  DESKTOP_AUTH_CODE_TTL_MS,
  DESKTOP_SCHEME,
  hashDesktopCode,
  issueDesktopAuthCode,
  sanitizeLocalRedirect,
} = await import('./desktop-auth.ts');

const serverOrigin = new URL(config.PUBLIC_URL).origin;

describe('desktop auth handoff', () => {
  test('authorize requires an authenticated session (401 for API calls, sign-in redirect for HTML browsers)', async () => {
    const anon = visitor(selfHosted);
    assert.equal((await anon('POST', '/api/desktop/authorize', {})).statusCode, 401);
    assert.equal((await anon('GET', '/api/desktop/authorize')).statusCode, 401);

    const browserRes = await selfHosted.inject({
      method: 'GET',
      url: '/api/desktop/authorize?redirect=%2Fsettings',
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    assert.equal(browserRes.statusCode, 302);
    assert.equal(
      browserRes.headers.location,
      '/sign-in?redirect=%2Fapi%2Fdesktop%2Fauthorize%3Fredirect%3D%252Fsettings',
    );
    assert.equal(browserRes.headers['cache-control'], 'no-store');
  });

  test('GET /api/desktop/authorize issues a hashed 60s code and redirects to openscrum://auth/callback', async () => {
    const owner = visitor(selfHosted);
    assert.equal((await signUp(owner, 'owner@example.com')).statusCode, 200);
    assert.equal((await createOrganisation(owner, 'Acme')).statusCode, 200);

    const response = await owner('GET', '/api/desktop/authorize?redirect=%2Fplanning');
    assert.equal(response.statusCode, 302);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['referrer-policy'], 'no-referrer');

    const location = String(response.headers.location);
    assert.ok(location.startsWith(`${DESKTOP_SCHEME}://auth/callback?`), location);

    const parsed = new URL(location);
    const code = parsed.searchParams.get('code');
    assert.ok(code && code.length >= 32, 'code should be cryptographically random');
    assert.equal(parsed.searchParams.get('origin'), serverOrigin);
    assert.equal(parsed.searchParams.get('redirect'), '/planning');

    // Only the SHA-256 hash is stored in the database, never the plaintext code.
    const rows = await db.select().from(desktopAuthCodes);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.codeHash, hashDesktopCode(code));
    assert.notEqual(rows[0]!.codeHash, code);
    const ttl = rows[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime();
    assert.ok(ttl >= DESKTOP_AUTH_CODE_TTL_MS - 5000 && ttl <= DESKTOP_AUTH_CODE_TTL_MS + 5000);
  });

  test('open redirect attempts in redirect param are stripped', async () => {
    assert.equal(sanitizeLocalRedirect('/settings?tab=1'), '/settings?tab=1');
    assert.equal(sanitizeLocalRedirect('https://evil.example/steal'), undefined);
    assert.equal(sanitizeLocalRedirect('//evil.example/steal'), undefined);
    assert.equal(sanitizeLocalRedirect('/\\evil.example'), undefined);
    assert.equal(sanitizeLocalRedirect('/ok\r\nSet-Cookie: bad=1'), undefined);

    const owner = visitor(selfHosted);
    assert.equal((await signUp(owner, 'owner@example.com')).statusCode, 200);
    const res = await owner('GET', '/api/desktop/authorize?redirect=https%3A%2F%2Fevil.example');
    assert.equal(res.statusCode, 302);
    const parsed = new URL(String(res.headers.location));
    assert.equal(parsed.searchParams.get('redirect'), null);
  });

  test('POST /api/desktop/exchange issues a real Better Auth session cookie unlocking /api/account and org routes', async () => {
    const browserUser = visitor(selfHosted);
    assert.equal((await signUp(browserUser, 'alice@example.com')).statusCode, 200);
    const orgRes = await createOrganisation(browserUser, 'Acme');
    assert.equal(orgRes.statusCode, 200);
    const orgId = orgRes.json().id as string;

    const authz = await browserUser('POST', '/api/desktop/authorize', {});
    assert.equal(authz.statusCode, 200);
    const { code, callbackUrl } = authz.json() as { code: string; callbackUrl: string };
    assert.ok(callbackUrl.startsWith(`${DESKTOP_SCHEME}://auth/callback?`));

    // A brand-new desktop webview visitor with zero cookies exchanges the code.
    const desktop = visitor(selfHosted);
    assert.equal((await desktop('GET', '/api/account')).statusCode, 401);

    const exchanged = await desktop('POST', '/api/desktop/exchange', { code });
    assert.equal(exchanged.statusCode, 200, exchanged.body);
    assert.equal(exchanged.headers['cache-control'], 'no-store');
    const setCookie = [exchanged.headers['set-cookie'] ?? []].flat().join('; ');
    assert.ok(setCookie.includes('better-auth.session_token='), setCookie);
    assert.ok(setCookie.includes('HttpOnly'), setCookie);
    assert.ok(setCookie.includes('SameSite=Lax'), setCookie);

    const payload = exchanged.json() as {
      user: { email: string; name: string };
      activeOrganizationId: string | null;
    };
    assert.equal(payload.user.email, 'alice@example.com');
    assert.equal(payload.activeOrganizationId, orgId);

    // The issued session cookie works with Better Auth, /api/account, and protected org routes.
    const sessionRes = await desktop('GET', '/api/auth/get-session');
    assert.equal(sessionRes.statusCode, 200);
    assert.equal(sessionRes.json()?.user.email, 'alice@example.com');
    assert.equal(await activeOrganisation(desktop), orgId);

    const accountRes = await desktop('GET', '/api/account');
    assert.equal(accountRes.statusCode, 200, accountRes.body);
    assert.equal(accountRes.json().organisations[0].name, 'Acme');

    const homeRes = await desktop('GET', '/api/home');
    assert.equal(homeRes.statusCode, 200, homeRes.body);
  });

  test('preserves active organisation across multiple organisations', async () => {
    const user = visitor(hosted);
    assert.equal((await signUp(user, 'multi@example.com')).statusCode, 200);
    const firstOrg = (await createOrganisation(user, 'First Org')).json().id as string;
    const secondOrg = (await createOrganisation(user, 'Second Org')).json().id as string;
    assert.notEqual(firstOrg, secondOrg);

    // Explicitly switch active org in browser to the second organisation.
    const switched = await user('POST', '/api/auth/organization/set-active', {
      organizationId: secondOrg,
    });
    assert.equal(switched.statusCode, 200);

    const { code } = (await user('POST', '/api/desktop/authorize', {})).json() as { code: string };
    const desktop = visitor(hosted);
    const exchanged = await desktop('POST', '/api/desktop/exchange', { code });
    assert.equal(exchanged.statusCode, 200);
    assert.equal(exchanged.json().activeOrganizationId, secondOrg);
    assert.equal(await activeOrganisation(desktop), secondOrg);
  });

  test('codes are strictly single-use: replay is rejected with 401 and no cookie', async () => {
    const user = visitor(selfHosted);
    assert.equal((await signUp(user, 'single@example.com')).statusCode, 200);
    const { code } = (await user('POST', '/api/desktop/authorize', {})).json() as { code: string };

    const first = visitor(selfHosted);
    assert.equal((await first('POST', '/api/desktop/exchange', { code })).statusCode, 200);

    const replay = visitor(selfHosted);
    const replayRes = await replay('POST', '/api/desktop/exchange', { code });
    assert.equal(replayRes.statusCode, 401);
    assert.equal(replayRes.headers['set-cookie'], undefined);
    assert.equal((await replay('GET', '/api/account')).statusCode, 401);
  });

  test('concurrent exchanges of the same code are atomically race-safe (only one succeeds)', async () => {
    const user = visitor(selfHosted);
    assert.equal((await signUp(user, 'race@example.com')).statusCode, 200);
    const { code } = (await user('POST', '/api/desktop/authorize', {})).json() as { code: string };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        selfHosted.inject({
          method: 'POST',
          url: '/api/desktop/exchange',
          payload: { code },
        }),
      ),
    );
    const statuses = responses.map((res) => res.statusCode).sort();
    assert.deepEqual(statuses, [200, 401, 401, 401, 401]);
    assert.equal(
      responses.filter((res) => Boolean(res.headers['set-cookie'])).length,
      1,
    );
  });

  test('expired codes are rejected with 401 and cleaned up', async () => {
    const user = visitor(selfHosted);
    assert.equal((await signUp(user, 'expired@example.com')).statusCode, 200);
    const session = (await user('GET', '/api/auth/get-session')).json();

    const { code } = await issueDesktopAuthCode(session.user.id, null, {
      now: new Date(Date.now() - DESKTOP_AUTH_CODE_TTL_MS - 5000),
      ttlMs: DESKTOP_AUTH_CODE_TTL_MS,
    });

    const desktop = visitor(selfHosted);
    const res = await desktop('POST', '/api/desktop/exchange', { code });
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['set-cookie'], undefined);

    const remaining = await db
      .select()
      .from(desktopAuthCodes)
      .where(eq(desktopAuthCodes.codeHash, hashDesktopCode(code)));
    assert.equal(remaining.length, 0);
  });

  test('invalid and malformed codes are rejected', async () => {
    const desktop = visitor(selfHosted);
    assert.equal((await desktop('POST', '/api/desktop/exchange', {})).statusCode, 400);
    assert.equal((await desktop('POST', '/api/desktop/exchange', { code: 'short' })).statusCode, 400);
    assert.equal(
      (
        await desktop('POST', '/api/desktop/exchange', {
          code: 'not-a-real-code-000000000000000000000000000',
        })
      ).statusCode,
      401,
    );
  });

  test('cross-site browser Origin is refused on desktop POST endpoints', async () => {
    const user = visitor(selfHosted);
    assert.equal((await signUp(user, 'origin@example.com')).statusCode, 200);
    const { code } = (await user('POST', '/api/desktop/authorize', {})).json() as { code: string };

    const blockedExchange = await selfHosted.inject({
      method: 'POST',
      url: '/api/desktop/exchange',
      headers: { origin: 'https://evil.example' },
      payload: { code },
    });
    assert.equal(blockedExchange.statusCode, 403);

    // The code was NOT consumed by the blocked cross-site request.
    const ok = await selfHosted.inject({
      method: 'POST',
      url: '/api/desktop/exchange',
      headers: { origin: serverOrigin },
      payload: { code },
    });
    assert.equal(ok.statusCode, 200);
  });
});
