import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const { RESET_LINK_LIFETIME_MS } = await import('./password-reset-links.ts');

const NEW_PASSWORD = 'a brand new password';

/** The id of the account with this address. */
async function idOf(email: string) {
  const [row] = await db.execute<{ id: string }>(sql`select id from users where email = ${email}`);
  return row!.id;
}

/** Makes a reset link as `admin` for the account with this address, and hands back its token. */
async function createLink(admin: Visitor, email: string) {
  const response = await admin('POST', '/api/instance/password-reset-links', { userId: await idOf(email) });
  assert.equal(response.statusCode, 200, response.body);
  const { url, expiresAt, email: shownEmail } = response.json();
  assert.equal(shownEmail, email);
  const link = new URL(url);
  assert.equal(link.pathname, '/reset-password');
  return { token: link.searchParams.get('token')!, expiresAt: new Date(expiresAt) };
}

const resetWith = (token: string, newPassword = NEW_PASSWORD) =>
  visitor(selfHosted)('POST', '/api/auth/reset-password', { token, newPassword });

const signInWith = (email: string, password: string) =>
  visitor(selfHosted)('POST', '/api/auth/sign-in/email', { email, password });

describe('password reset links made by an instance administrator', () => {
  test('finds accounts by part of their address', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const found = await owner('GET', '/api/instance/accounts?search=MEMBER@');
    assert.equal(found.statusCode, 200, found.body);
    assert.deepEqual(
      found.json().accounts.map((account: { email: string }) => account.email),
      ['member@example.com'],
    );
  });

  test('resets the password once, and the link stops working after that', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { token } = await createLink(owner, 'member@example.com');

    const reset = await resetWith(token);
    assert.equal(reset.statusCode, 200, reset.body);
    assert.equal((await signInWith('member@example.com', NEW_PASSWORD)).statusCode, 200);
    assert.equal((await signInWith('member@example.com', 'correct horse battery')).statusCode, 401);

    const again = await resetWith(token, 'yet another password');
    assert.equal(again.statusCode, 400);
    assert.equal((await signInWith('member@example.com', NEW_PASSWORD)).statusCode, 200);
  });

  test('expires after an hour', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const before = Date.now();
    const { token, expiresAt } = await createLink(owner, 'member@example.com');
    const expires = expiresAt.getTime();
    assert.ok(expires >= before + RESET_LINK_LIFETIME_MS && expires <= Date.now() + RESET_LINK_LIFETIME_MS);

    // An hour on, as Better Auth sees it.
    await db.execute(sql`update verifications set expires_at = now() - interval '1 second'`);
    assert.equal((await resetWith(token)).statusCode, 400);
    assert.equal((await signInWith('member@example.com', 'correct horse battery')).statusCode, 200);
  });

  test('a new link stops the earlier ones from working, and the link is stored only once', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const first = await createLink(owner, 'member@example.com');
    const second = await createLink(owner, 'member@example.com');

    const stored = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from verifications where identifier like 'reset-password:%'`,
    );
    assert.equal(stored[0]?.count, 1);
    assert.equal((await resetWith(first.token)).statusCode, 400);
    assert.equal((await resetWith(second.token)).statusCode, 200);
  });

  test('a link for one account leaves the reset links of others alone', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const forOwner = await createLink(owner, 'owner@example.com');
    await createLink(owner, 'member@example.com');
    assert.equal((await resetWith(forOwner.token)).statusCode, 200);
  });

  test('is refused to anyone who is not an instance administrator', async () => {
    const { member } = await organisationWithMember(selfHosted);
    const userId = await idOf('owner@example.com');
    for (const call of [member, visitor(selfHosted)]) {
      const search = await call('GET', '/api/instance/accounts?search=owner');
      const create = await call('POST', '/api/instance/password-reset-links', { userId });
      assert.equal(search.statusCode, call === member ? 403 : 401);
      assert.equal(create.statusCode, call === member ? 403 : 401);
    }
    assert.equal(
      (await db.execute(sql`select 1 from verifications where identifier like 'reset-password:%'`)).length,
      0,
    );
  });

  test('on the hosted service, owners of an organisation are not instance administrators', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'founder@example.com');
    await createOrganisation(owner, 'Startup');
    const create = await owner('POST', '/api/instance/password-reset-links', {
      userId: await idOf('founder@example.com'),
    });
    assert.equal(create.statusCode, 403);
  });

  test('says so when the account does not exist', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const create = await owner('POST', '/api/instance/password-reset-links', {
      userId: '00000000-0000-4000-8000-000000000000',
    });
    assert.equal(create.statusCode, 404);
  });
});
