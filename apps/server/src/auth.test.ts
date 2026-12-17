import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, beforeEach, describe, test, type TestContext } from 'node:test';
import { hashPassword } from 'better-auth/crypto';
import { eq, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { LimitSettings } from './rate-limits.ts';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  listMembers,
  organisationWithInvitation,
  organisationWithMember,
  removeMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';

const { config } = await import('./config.ts');
const { accounts, invitations, organisations, rateLimitCounters, sessions, users } = await import('./db/schema.ts');
const { CLIENT_ADDRESS_HEADER } = await import('./trusted-proxies.ts');
const { buildApp } = await import('./app.ts');
const { createAuth, PASSWORD_BREACHED } = await import('./auth.ts');
const { createResetLink } = await import('./password-reset-links.ts');
const { FAILED_SIGN_IN_LONGEST_WAIT, limitsFor, signInFailed, signInWait } = await import('./rate-limits.ts');

// Apps with limits of their own, for the tests of the limits at the end.
const limitedApps: FastifyInstance[] = [];
after(async () => {
  await Promise.all(limitedApps.map((app) => app.close()));
});

/** A hosted app with `limits` in place of the defaults. */
async function appWithLimits(limits: LimitSettings) {
  const app = await buildApp(createAuth({ multiTenant: true, limits }), { logger: false });
  limitedApps.push(app);
  return app;
}

/** Everyone in the organisation and their role, e.g. { 'owner@example.com': 'owner' }. */
const roles = async (call: Visitor) =>
  Object.fromEntries((await listMembers(call)).map((member) => [member.user.email, member.role]));

const setRole = (call: Visitor, memberId: string, role: string) =>
  call('POST', '/api/auth/organization/update-member-role', { memberId, role });

const ownerAndMember = { 'owner@example.com': 'owner', 'member@example.com': 'member' };

describe('single organisation (self-hosted)', () => {
  test('the first person can sign up and create the organisation', async () => {
    const owner = visitor(selfHosted);
    assert.deepEqual((await owner('GET', '/api/instance')).json(), {
      signUpOpen: true,
      organisationCreationOpen: true,
      sendsEmail: false,
      signInProviders: [],
      ssoProviders: [],
      passwordSignInEnabled: true,
      sourceUrl: 'https://github.com/Open-SCRUM/OpenSCRUM',
    });

    assert.equal((await signUp(owner, 'owner@example.com')).statusCode, 200);
    const organisation = await createOrganisation(owner, 'Acme');
    assert.equal(organisation.statusCode, 200);
    assert.equal(await activeOrganisation(owner), organisation.json().id);

    assert.deepEqual((await owner('GET', '/api/instance')).json(), {
      signUpOpen: false,
      organisationCreationOpen: false,
      sendsEmail: false,
      signInProviders: [],
      ssoProviders: [],
      passwordSignInEnabled: true,
      sourceUrl: 'https://github.com/Open-SCRUM/OpenSCRUM',
    });
  });

  test('nobody else can sign up without an invitation', async () => {
    await organisationWithInvitation(selfHosted, 'invited@example.com');
    const stranger = visitor(selfHosted);

    assert.equal((await signUp(stranger, 'stranger@example.com')).statusCode, 403);
    // Knowing an invited address is not enough without the invitation id.
    assert.equal((await signUp(stranger, 'invited@example.com')).statusCode, 403);
  });

  test('an invitation only works for the email it was sent to', async () => {
    const { invitationId } = await organisationWithInvitation(selfHosted, 'invited@example.com');
    const stranger = visitor(selfHosted);

    assert.equal((await signUp(stranger, 'stranger@example.com', { invitationId })).statusCode, 403);
    assert.equal(
      (await signUp(stranger, 'stranger@example.com', { invitationId: 'not-an-id' })).statusCode,
      403,
    );
  });

  test('an invited person can sign up and join the organisation', async () => {
    const { organisationId, invitationId } = await organisationWithInvitation(
      selfHosted,
      'invited@example.com',
    );
    const invited = visitor(selfHosted);

    const details = await invited('GET', `/api/invitations/${invitationId}`);
    assert.deepEqual(details.json(), { email: 'invited@example.com', organisationName: 'Acme' });

    assert.equal((await signUp(invited, 'invited@example.com', { invitationId })).statusCode, 200);
    const accepted = await invited('POST', '/api/auth/organization/accept-invitation', {
      invitationId,
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(await activeOrganisation(invited), organisationId);

    // The invitation is used up.
    assert.equal((await invited('GET', `/api/invitations/${invitationId}`)).statusCode, 404);
  });

  test('a second organisation cannot be created', async () => {
    const { owner } = await organisationWithInvitation(selfHosted, 'invited@example.com');
    assert.equal((await createOrganisation(owner, 'Second')).statusCode, 403);
  });

  test('signing in again starts in the organisation', async () => {
    const { organisationId } = await organisationWithInvitation(selfHosted, 'invited@example.com');
    const returning = visitor(selfHosted);
    const signedIn = await returning('POST', '/api/auth/sign-in/email', {
      email: 'owner@example.com',
      password: 'correct horse battery',
    });
    assert.equal(signedIn.statusCode, 200);
    assert.equal(await activeOrganisation(returning), organisationId);
  });
});

describe('member management', () => {
  test('an owner can change a role and remove a member', async () => {
    const { owner, memberId } = await organisationWithMember(selfHosted);

    assert.equal((await setRole(owner, memberId, 'admin')).statusCode, 200);
    assert.deepEqual(await roles(owner), { ...ownerAndMember, 'member@example.com': 'admin' });

    assert.equal((await removeMember(owner, memberId)).statusCode, 200);
    assert.deepEqual(await roles(owner), { 'owner@example.com': 'owner' });
  });

  test('a member cannot manage people or invitations', async () => {
    const { owner, member, ownerId, memberId } = await organisationWithMember(selfHosted);
    const pending = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'pending@example.com',
        role: 'member',
      })
    ).json();

    const attempts = [
      await setRole(member, memberId, 'admin'),
      await removeMember(member, ownerId),
      await member('POST', '/api/auth/organization/invite-member', {
        email: 'friend@example.com',
        role: 'member',
      }),
      await member('POST', '/api/auth/organization/cancel-invitation', {
        invitationId: pending.id,
      }),
    ];
    for (const attempt of attempts) assert.ok(attempt.statusCode >= 400, attempt.body);

    assert.deepEqual(await roles(owner), ownerAndMember);
    assert.equal((await owner('GET', `/api/invitations/${pending.id}`)).statusCode, 200);
  });

  test('an admin cannot remove or demote the owner', async () => {
    const { owner, member: admin, ownerId, memberId } = await organisationWithMember(selfHosted);
    await setRole(owner, memberId, 'admin');

    assert.ok((await removeMember(admin, ownerId)).statusCode >= 400);
    assert.ok((await setRole(admin, ownerId, 'member')).statusCode >= 400);
    assert.deepEqual(await roles(owner), { ...ownerAndMember, 'member@example.com': 'admin' });
  });

  test('the organisation always keeps an owner', async () => {
    const { owner, ownerId } = await organisationWithMember(selfHosted);

    assert.ok((await setRole(owner, ownerId, 'member')).statusCode >= 400);
    assert.ok((await removeMember(owner, ownerId)).statusCode >= 400);
    assert.deepEqual(await roles(owner), ownerAndMember);
  });

  test('a cancelled invitation can no longer be used', async () => {
    const { owner, invitationId } = await organisationWithInvitation(
      selfHosted,
      'invited@example.com',
    );

    const cancelled = await owner('POST', '/api/auth/organization/cancel-invitation', {
      invitationId,
    });
    assert.equal(cancelled.statusCode, 200);

    const invited = visitor(selfHosted);
    assert.equal((await invited('GET', `/api/invitations/${invitationId}`)).statusCode, 404);
    assert.equal((await signUp(invited, 'invited@example.com', { invitationId })).statusCode, 403);
  });
});

describe('organisation accent colour', () => {
  const setAccent = (call: Visitor, accentColor: unknown) =>
    call('POST', '/api/auth/organization/update', { data: { accentColor } });
  const accentOf = async (call: Visitor) =>
    (await call('GET', '/api/auth/organization/get-full-organization')).json().accentColor;

  test('owners and admins can set it, and everyone sees it', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    assert.equal(await accentOf(member), null);

    assert.equal((await setAccent(owner, '#14b8a6')).statusCode, 200);
    assert.equal(await accentOf(member), '#14b8a6');

    await setRole(owner, memberId, 'admin');
    assert.equal((await setAccent(member, '#F43F5E')).statusCode, 200);
    assert.equal(await accentOf(owner), '#F43F5E');
  });

  test('members cannot change it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.ok((await setAccent(member, '#14b8a6')).statusCode >= 400);
    assert.equal(await accentOf(owner), null);
  });

  test('only plain hex colours are accepted', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const value of ['teal', '#fff', '#12345g', 'red; background: url(//evil.example)', 42]) {
      assert.ok((await setAccent(owner, value)).statusCode >= 400, String(value));
    }
    assert.equal(await accentOf(owner), null);
  });
});

describe('multi-tenant (hosted)', () => {
  test('anyone can sign up and create their own organisation', async () => {
    const first = visitor(hosted);
    const second = visitor(hosted);

    assert.equal((await signUp(first, 'first@example.com')).statusCode, 200);
    assert.equal((await createOrganisation(first, 'Acme')).statusCode, 200);
    assert.equal((await signUp(second, 'second@example.com')).statusCode, 200);
    assert.equal((await createOrganisation(second, 'Globex')).statusCode, 200);

    assert.notEqual(await activeOrganisation(first), await activeOrganisation(second));
    assert.deepEqual((await second('GET', '/api/instance')).json(), {
      signUpOpen: true,
      organisationCreationOpen: true,
      sendsEmail: false,
      signInProviders: [],
      ssoProviders: [],
      passwordSignInEnabled: true,
      sourceUrl: 'https://github.com/Open-SCRUM/OpenSCRUM',
    });
  });
});

describe('the address a session is from', () => {
  /**
   * Signs up, connecting from `remoteAddress` and claiming in the headers to
   * be elsewhere, and gives the address Better Auth noted for the session.
   */
  async function signUpFrom(remoteAddress: string, email: string) {
    const response = await selfHosted.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      remoteAddress,
      headers: {
        origin: config.PUBLIC_URL,
        'x-forwarded-for': '198.51.100.7',
        [CLIENT_ADDRESS_HEADER]: '198.51.100.8',
      },
      payload: { name: 'Ada', email, password: 'correct horse battery' },
    });
    assert.equal(response.statusCode, 200);
    const [session] = await db
      .select({ ipAddress: sessions.ipAddress })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(users.email, email));
    return session?.ipAddress;
  }

  test('is the one that connected, when that is not a trusted proxy', async () => {
    assert.equal(await signUpFrom('203.0.113.20', 'direct@example.com'), '203.0.113.20');
  });

  test('is the one a trusted proxy forwarded', async () => {
    assert.equal(await signUpFrom('172.18.0.2', 'proxied@example.com'), '198.51.100.7');
  });
});

describe('failed sign-ins for one email address', () => {
  beforeEach(async () => {
    await db.delete(rateLimitCounters);
  });

  const password = 'correct horse battery';
  const signIn = (app: FastifyInstance, email: string, given = password) =>
    visitor(app)('POST', '/api/auth/sign-in/email', { email, password: given });

  test('make the next sign-in wait, from anywhere, however right its password', async () => {
    const app = await appWithLimits({ rateLimits: true, signInFailures: 2, signIn: 100 });
    await signUp(visitor(app), 'ada@example.com');
    await signUp(visitor(app), 'bob@example.com');
    assert.equal((await signIn(app, 'ada@example.com', 'wrong password')).statusCode, 401);
    assert.equal((await signIn(app, 'ADA@example.com', 'another wrong one')).statusCode, 401);

    const refused = await signIn(app, 'ada@example.com');
    assert.equal(refused.statusCode, 429);
    assert.equal(
      refused.json().message,
      'Too many failed sign-ins for this email address. Wait a minute and try again.',
    );
    assert.equal(refused.json().code, 'SIGN_IN_FAILURES');
    assert.equal(refused.headers['retry-after'], '60');
    // Someone else at the same address signs in as usual.
    assert.equal((await signIn(app, 'bob@example.com')).statusCode, 200);

    // Once the wait is over, the right password works, and the failures are forgotten.
    await db
      .update(rateLimitCounters)
      .set({ resetsAt: new Date(Date.now() - 1000) })
      .where(like(rateLimitCounters.key, 'sign-in-wait:%'));
    assert.equal((await signIn(app, 'ada@example.com')).statusCode, 200);
    assert.equal(await db.$count(rateLimitCounters, like(rateLimitCounters.key, 'signInFailures:%')), 0);
  });

  test('count the same for an address with no account, so the wait gives nothing away', async () => {
    const app = await appWithLimits({ rateLimits: true, signInFailures: 2, signIn: 100 });
    for (let attempt = 1; attempt <= 2; attempt++) {
      assert.equal((await signIn(app, 'nobody@example.com', 'guess')).statusCode, 401);
    }
    const refused = await signIn(app, 'nobody@example.com', 'guess');
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().code, 'SIGN_IN_FAILURES');
  });

  test('double the wait after each further failure, up to 15 minutes', async () => {
    const rule = limitsFor(true, { rateLimits: true, signInFailures: 2 }).signInFailures;
    const now = new Date();
    const waits: number[] = [];
    for (let failure = 1; failure <= 7; failure++) {
      await signInFailed(rule, 'eve@example.com', now);
      waits.push(await signInWait('eve@example.com', now));
    }
    assert.deepEqual(waits, [0, 60, 120, 240, 480, FAILED_SIGN_IN_LONGEST_WAIT, FAILED_SIGN_IN_LONGEST_WAIT]);
    assert.equal(FAILED_SIGN_IN_LONGEST_WAIT, 15 * 60);
  });

  test('are not counted when the limits are off', async () => {
    const app = await appWithLimits({ rateLimits: false });
    await signUp(visitor(app), 'ada@example.com');
    for (let attempt = 1; attempt <= 6; attempt++) {
      assert.equal((await signIn(app, 'ada@example.com', 'wrong password')).statusCode, 401);
    }
    assert.equal((await signIn(app, 'ada@example.com')).statusCode, 200);
    assert.equal(await db.$count(rateLimitCounters), 0);
  });
});

describe('invitations (hosted)', () => {
  beforeEach(async () => {
    await db.delete(rateLimitCounters);
  });

  const invite = (call: Visitor, email: string, role = 'member') =>
    call('POST', '/api/auth/organization/invite-member', { email, role });

  /** Someone signed up with an organisation of their own. */
  async function owner(app: FastifyInstance, email = 'owner@example.com', name = 'Acme') {
    const call = visitor(app);
    await signUp(call, email);
    await createOrganisation(call, name);
    return call;
  }

  test('one person can send only so many a day, and cancelling them does not give any back', async () => {
    const app = await appWithLimits({ invitationsPerUser: 2 });
    const ada = await owner(app);
    const sent = [
      (await invite(ada, 'one@example.com')).json(),
      (await invite(ada, 'two@example.com')).json(),
    ];
    const refused = await invite(ada, 'three@example.com');
    assert.equal(refused.statusCode, 429);
    assert.equal(
      refused.json().message,
      'You have sent as many invitations as one person can in a day. Try again in 24 hours.',
    );
    assert.equal(refused.json().code, 'INVITATIONS_PER_DAY');
    assert.ok(refused.json().retryAfter > 23 * 3600);
    assert.equal(refused.headers['retry-after'], String(refused.json().retryAfter));

    for (const invitation of sent) {
      const cancelled = await ada('POST', '/api/auth/organization/cancel-invitation', {
        invitationId: invitation.id,
      });
      assert.equal(cancelled.statusCode, 200);
    }
    assert.equal((await invite(ada, 'three@example.com')).statusCode, 429);
    assert.equal(await db.$count(invitations, eq(invitations.email, 'three@example.com')), 0);
  });

  test('an organisation can send only so many a day, between all its admins', async () => {
    const app = await appWithLimits({ invitationsPerOrganisation: 3 });
    const ada = await owner(app);
    const { id: invitationId } = (await invite(ada, 'admin@example.com', 'admin')).json();
    const admin = visitor(app);
    await signUp(admin, 'admin@example.com');
    await admin('POST', '/api/auth/organization/accept-invitation', { invitationId });
    assert.equal((await invite(admin, 'one@example.com')).statusCode, 200);
    assert.equal((await invite(ada, 'two@example.com')).statusCode, 200);

    const refused = await invite(admin, 'three@example.com');
    assert.equal(refused.statusCode, 429);
    assert.equal(
      refused.json().message,
      'This organisation has sent as many invitations as it can in a day. Try again in 24 hours.',
    );
    assert.equal(refused.json().code, 'ORGANISATION_INVITATIONS_PER_DAY');
    // Another organisation has a count of its own.
    const bea = await owner(app, 'bea@example.com', 'Globex');
    assert.equal((await invite(bea, 'one@example.com')).statusCode, 200);
  });

  test('only those Better Auth would send count', async () => {
    const app = await appWithLimits({ invitationsPerUser: 1 });
    const ada = await owner(app);
    // Someone who is already a member is refused before anything is sent.
    assert.equal((await invite(ada, 'owner@example.com')).statusCode, 400);
    assert.equal((await invite(ada, 'one@example.com')).statusCode, 200);
    assert.equal((await invite(ada, 'two@example.com')).statusCode, 429);
  });

  test('sending them is limited per minute too', async () => {
    const app = await appWithLimits({ rateLimits: true, invitationRequests: 2 });
    const ada = await owner(app);
    assert.equal((await invite(ada, 'one@example.com')).statusCode, 200);
    assert.equal((await invite(ada, 'two@example.com')).statusCode, 200);
    const refused = await invite(ada, 'three@example.com');
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().message, 'You are sending invitations too quickly. Wait a minute and try again.');
    assert.equal(refused.json().code, 'TOO_MANY_REQUESTS');
    assert.equal(refused.headers['retry-after'], '60');
    // Writing the path another way does not get round it.
    const encoded = await ada('POST', '/api/auth/organization/invite-m%65mber', {
      email: 'four@example.com',
      role: 'member',
    });
    assert.notEqual(encoded.statusCode, 200, encoded.body);
    assert.equal(await db.$count(invitations, eq(invitations.email, 'four@example.com')), 0);
  });

  test('a self-hosted install has no daily cap on them unless one is set', async () => {
    assert.equal(limitsFor(false).invitationsPerUser.max, 0);
    assert.equal(limitsFor(false).invitationsPerOrganisation.max, 0);
    assert.equal(limitsFor(false, { invitationsPerUser: 10 }).invitationsPerUser.max, 10);
  });
});

describe('creating organisations (hosted)', () => {
  beforeEach(async () => {
    await db.delete(rateLimitCounters);
  });

  test('one account can create only so many a day', async () => {
    const app = await appWithLimits({ organisationsPerUser: 2 });
    const ada = visitor(app);
    await signUp(ada, 'ada@example.com');
    assert.equal((await createOrganisation(ada, 'Acme')).statusCode, 200);
    assert.equal((await createOrganisation(ada, 'Globex')).statusCode, 200);
    const refused = await createOrganisation(ada, 'Initech');
    assert.equal(refused.statusCode, 429);
    assert.equal(
      refused.json().message,
      'You have created as many organisations as one account can in a day. Try again in 24 hours.',
    );
    assert.equal(refused.json().code, 'ORGANISATIONS_PER_DAY');
    assert.equal(await db.$count(organisations), 2);
    // Someone else can still create one.
    const bob = visitor(app);
    await signUp(bob, 'bob@example.com');
    assert.equal((await createOrganisation(bob, 'Umbrella')).statusCode, 200);
  });
});

describe('choosing a password', () => {
  const passwordOf = (length: number) => 'p'.repeat(length);
  const codeOf = (response: { json(): { code?: string } }) => response.json().code;

  test('a new one is 12 to 128 characters, and a shorter one chosen before still signs in', async () => {
    const ada = visitor(hosted);
    const tooShort = await signUp(ada, 'ada@example.com', { password: passwordOf(11) });
    assert.equal(tooShort.statusCode, 400);
    assert.equal(codeOf(tooShort), 'PASSWORD_TOO_SHORT');
    const tooLong = await signUp(ada, 'ada@example.com', { password: passwordOf(129) });
    assert.equal(tooLong.statusCode, 400);
    assert.equal(codeOf(tooLong), 'PASSWORD_TOO_LONG');
    assert.equal((await signUp(ada, 'ada@example.com', { password: passwordOf(12) })).statusCode, 200);
    assert.equal((await signUp(visitor(hosted), 'bob@example.com', { password: passwordOf(128) })).statusCode, 200);

    // Someone whose 8-character password was set before the rule.
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, 'ada@example.com'));
    await db.update(accounts).set({ password: await hashPassword('old pass') }).where(eq(accounts.userId, user!.id));
    const signedIn = visitor(hosted);
    const signIn = await signedIn('POST', '/api/auth/sign-in/email', { email: 'ada@example.com', password: 'old pass' });
    assert.equal(signIn.statusCode, 200, signIn.body);

    // Changing it follows the rule.
    const change = (newPassword: string) =>
      signedIn('POST', '/api/auth/change-password', { currentPassword: 'old pass', newPassword });
    const shortChange = await change('new pass');
    assert.equal(shortChange.statusCode, 400);
    assert.equal(codeOf(shortChange), 'PASSWORD_TOO_SHORT');
    assert.equal((await change('a much longer password')).statusCode, 200);
  });

  /**
   * Stands in for Have I Been Pwned's range API, as it answers: every breached
   * password's SHA-1 hash that starts with the 5 characters asked for, without
   * those 5, and padding. It knows of `breached`. `asked` is every address
   * asked for; `down` makes it unreachable.
   */
  function breachService(t: TestContext, breached: string[]) {
    const real = globalThis.fetch;
    const service = { asked: [] as string[], down: false };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('https://api.pwnedpasswords.com/')) return real(input, init);
      service.asked.push(url);
      if (service.down) throw new TypeError('fetch failed');
      const prefix = url.slice(-5).toUpperCase();
      const lines = breached
        .map((password) => createHash('sha1').update(password).digest('hex').toUpperCase())
        .filter((hash) => hash.startsWith(prefix))
        .map((hash) => `${hash.slice(5)}:42`);
      lines.push('0123456789ABCDEF0123456789ABCDEF012:0');
      return new Response(lines.join('\r\n'), { headers: { 'content-type': 'text/plain' } });
    }) as typeof fetch;
    t.after(() => {
      globalThis.fetch = real;
    });
    return service;
  }

  const breachedPassword = 'correct horse battery staple';

  test('a new one that has been in a data breach is refused, and only the start of its hash is sent', async (t) => {
    const service = breachService(t, [breachedPassword]);
    const auth = createAuth({ multiTenant: true, breachCheck: true });
    const app = await buildApp(auth, { logger: false });
    limitedApps.push(app);

    const refused = await signUp(visitor(app), 'ada@example.com', { password: breachedPassword });
    assert.equal(refused.statusCode, 400);
    assert.equal(codeOf(refused), 'PASSWORD_COMPROMISED');
    assert.equal(refused.json().message, PASSWORD_BREACHED);
    // Only 5 characters of the hash went out: not the password, nor the rest of its hash.
    const hash = createHash('sha1').update(breachedPassword).digest('hex').toUpperCase();
    assert.deepEqual(service.asked, [`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`]);

    const ada = visitor(app);
    assert.equal((await signUp(ada, 'ada@example.com')).statusCode, 200);

    // Changing it and resetting it are checked the same way.
    const changed = await ada('POST', '/api/auth/change-password', {
      currentPassword: 'correct horse battery',
      newPassword: breachedPassword,
    });
    assert.equal(changed.statusCode, 400);
    assert.equal(codeOf(changed), 'PASSWORD_COMPROMISED');
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, 'ada@example.com'));
    const { url } = await createResetLink(auth, user!.id);
    const token = new URL(url).searchParams.get('token')!;
    const reset = (newPassword: string) => visitor(app)('POST', '/api/auth/reset-password', { token, newPassword });
    assert.equal(codeOf(await reset(breachedPassword)), 'PASSWORD_COMPROMISED');
    assert.equal((await reset('a password nobody has had')).statusCode, 200);

    // Signing in asks nothing of the service.
    const asked = service.asked.length;
    const signIn = await visitor(app)('POST', '/api/auth/sign-in/email', {
      email: 'ada@example.com',
      password: 'a password nobody has had',
    });
    assert.equal(signIn.statusCode, 200);
    assert.equal(service.asked.length, asked);
  });

  test('if the breach service cannot be reached, the password is refused with a message to try again later', async (t) => {
    const service = breachService(t, [breachedPassword]);
    service.down = true;
    const app = await buildApp(createAuth({ multiTenant: true, breachCheck: true }), { logger: false });
    limitedApps.push(app);
    const refused = await signUp(visitor(app), 'ada@example.com', { password: 'a password nobody has had' });
    assert.equal(refused.statusCode, 500);
    assert.equal(refused.json().message, 'Failed to check password. Please try again later.');
    assert.equal(await db.$count(users), 0);
  });

  test('with the check turned off, nothing is sent anywhere', async (t) => {
    const service = breachService(t, [breachedPassword]);
    const app = await buildApp(createAuth({ multiTenant: true, breachCheck: false }), { logger: false });
    limitedApps.push(app);
    assert.equal((await signUp(visitor(app), 'ada@example.com', { password: breachedPassword })).statusCode, 200);
    assert.deepEqual(service.asked, []);
  });
});

describe('invite-only hosted mode', () => {
  test('closes public sign-up on a multi-tenant instance while still allowing invited people and org creation', async () => {
    const app = await buildApp(createAuth({ multiTenant: true, inviteOnly: true }), { logger: false });
    limitedApps.push(app);

    // First account can still be created if the database is empty; once one exists, public sign-up closes.
    const ownerCall = visitor(app);
    assert.equal((await signUp(ownerCall, 'founder@example.com')).statusCode, 200);
    assert.equal((await createOrganisation(ownerCall, 'Beta Org')).statusCode, 200);

    const instance = (await app.inject({ method: 'GET', url: '/api/instance' })).json();
    assert.equal(instance.signUpOpen, false);
    assert.equal(instance.organisationCreationOpen, true);

    // Uninvited visitor cannot sign up.
    const blocked = await signUp(visitor(app), 'stranger@example.com');
    assert.equal(blocked.statusCode, 403);

    // Invited tester can sign up with their invitation link and join.
    const invited = await ownerCall('POST', '/api/auth/organization/invite-member', {
      email: 'tester@example.com',
      role: 'member',
    });
    assert.equal(invited.statusCode, 200);
    const invitationId = invited.json().id as string;

    const testerCall = visitor(app);
    const joined = await signUp(testerCall, 'tester@example.com', { invitationId });
    assert.equal(joined.statusCode, 200);
    const accepted = await testerCall('POST', '/api/auth/organization/accept-invitation', { invitationId });
    assert.equal(accepted.statusCode, 200);
  });
});
