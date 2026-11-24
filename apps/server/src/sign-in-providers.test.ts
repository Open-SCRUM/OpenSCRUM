import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  db,
  hosted,
  hostedWithProviders,
  providerApps,
  selfHostedWithProviders,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

// Google is simulated: its token endpoint answers with an ID token for
// whichever Google account the test is signing in as.
type GoogleAccount = { sub: string; email: string; email_verified: boolean; name: string };
let googleAccount: GoogleAccount;

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://oauth2.googleapis.com/token') return realFetch(input, init);
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const idToken = [
      part({ alg: 'RS256', typ: 'JWT' }),
      part({
        iss: 'https://accounts.google.com',
        aud: providerApps.google.clientId,
        iat: now,
        exp: now + 3600,
        ...googleAccount,
      }),
      'signature',
    ].join('.');
    return Response.json({
      access_token: 'access-token',
      id_token: idToken,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'openid email profile',
    });
  };
});
after(() => {
  globalThis.fetch = realFetch;
});

const google = (email: string, emailVerified = true): GoogleAccount => ({
  sub: `google-${email}`,
  email,
  email_verified: emailVerified,
  name: email.split('@')[0]!,
});

/**
 * Clicks "Continue with Google" as `account` and follows Google's redirect
 * back. Returns where OpenSCRUM sends the browser next.
 */
async function continueWithGoogle(call: Visitor, account: GoogleAccount, { signUp = false } = {}) {
  const started = await call('POST', '/api/auth/sign-in/social', {
    provider: 'google',
    callbackURL: '/sign-in',
    errorCallbackURL: '/sign-in?provider=google',
    requestSignUp: signUp,
  });
  assert.equal(started.statusCode, 200, started.body);
  const state = new URL(started.json().url).searchParams.get('state');
  googleAccount = account;
  const back = await call('GET', `/api/auth/callback/google?code=code&state=${state}`);
  assert.equal(back.statusCode, 302, back.body);
  return String(back.headers.location);
}

const signedInAs = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json()?.user.email as string | undefined;

const userCount = async () => {
  const [row] = await db.execute(sql`select count(*)::int as count from users`);
  return row!.count;
};

const markVerified = (email: string) =>
  db.execute(sql`update users set email_verified = true where email = ${email}`);

describe('signing in with Microsoft or Google', () => {
  test('the instance lists only the providers it has apps for', async () => {
    const providers = (await visitor(hostedWithProviders)('GET', '/api/instance')).json();
    assert.deepEqual(providers.signInProviders, ['microsoft', 'google']);
    const none = (await visitor(hosted)('GET', '/api/instance')).json();
    assert.deepEqual(none.signInProviders, []);
  });

  test('a provider the instance has no app for cannot be used', async () => {
    const started = await visitor(hosted)('POST', '/api/auth/sign-in/social', {
      provider: 'google',
      callbackURL: '/sign-in',
    });
    assert.ok(started.statusCode >= 400);
  });

  test('Microsoft sign-in goes to work and school accounts only', async () => {
    const started = await visitor(hostedWithProviders)('POST', '/api/auth/sign-in/social', {
      provider: 'microsoft',
      callbackURL: '/sign-in',
    });
    const url = new URL(started.json().url);
    assert.equal(url.origin, 'https://login.microsoftonline.com');
    assert.ok(url.pathname.startsWith('/organizations/'), url.pathname);
    assert.equal(url.searchParams.get('client_id'), providerApps.microsoft.clientId);
  });

  test('signing in does not create an account for an unknown address', async () => {
    const call = visitor(hostedWithProviders);
    const next = await continueWithGoogle(call, google('new@example.com'));
    assert.equal(next, '/sign-in?provider=google&error=signup_disabled');
    assert.equal(await signedInAs(call), undefined);
    assert.equal(await userCount(), 0);
  });

  test('anyone can sign up with Google where sign-up is open', async () => {
    const call = visitor(hostedWithProviders);
    const next = await continueWithGoogle(call, google('new@example.com'), { signUp: true });
    assert.equal(next, '/sign-in');
    assert.equal(await signedInAs(call), 'new@example.com');
  });

  test('the first person on a self-hosted install can sign up with Google', async () => {
    const call = visitor(selfHostedWithProviders);
    await continueWithGoogle(call, google('owner@example.com'), { signUp: true });
    assert.equal(await signedInAs(call), 'owner@example.com');
  });

  test('once sign-up is closed, Google cannot create an account either', async () => {
    await signUp(visitor(selfHostedWithProviders), 'owner@example.com');
    const call = visitor(selfHostedWithProviders);
    const next = await continueWithGoogle(call, google('stranger@example.com'), { signUp: true });
    assert.match(next, /^\/sign-in\?provider=google&error=signup_disabled(&|$)/);
    assert.equal(await signedInAs(call), undefined);
    assert.equal(await userCount(), 1);
  });

  test('an existing account is linked when both sides have verified the address', async () => {
    await signUp(visitor(hostedWithProviders), 'person@example.com');
    await markVerified('person@example.com');

    const call = visitor(hostedWithProviders);
    assert.equal(await continueWithGoogle(call, google('person@example.com')), '/sign-in');
    assert.equal(await signedInAs(call), 'person@example.com');
    assert.equal(await userCount(), 1);

    // The password still works too.
    const withPassword = await visitor(hostedWithProviders)('POST', '/api/auth/sign-in/email', {
      email: 'person@example.com',
      password: 'correct horse battery',
    });
    assert.equal(withPassword.statusCode, 200);
  });

  test('an account whose address was never confirmed is not linked', async () => {
    // Otherwise whoever registered someone else's address first would share
    // their account once they signed in with Google.
    await signUp(visitor(hostedWithProviders), 'person@example.com');
    const call = visitor(hostedWithProviders);
    const next = await continueWithGoogle(call, google('person@example.com'));
    assert.equal(next, '/sign-in?provider=google&error=account_not_linked');
    assert.equal(await signedInAs(call), undefined);
  });

  test('an address Google has not verified is not linked', async () => {
    await signUp(visitor(hostedWithProviders), 'person@example.com');
    await markVerified('person@example.com');
    const call = visitor(hostedWithProviders);
    const next = await continueWithGoogle(call, google('person@example.com', false));
    assert.equal(next, '/sign-in?provider=google&error=account_not_linked');
    assert.equal(await signedInAs(call), undefined);
  });
});
