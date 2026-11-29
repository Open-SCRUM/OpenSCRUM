import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { after, afterEach, before, describe, test } from 'node:test';
import {
  createOrganisation,
  db,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const { buildApp } = await import('./app.ts');
const { createAuth, createLiveAuth } = await import('./auth.ts');
const { config, parseConfig } = await import('./config.ts');
const { enablePasswordSignInFromCommandLine } = await import('./enable-password-sign-in-cli.ts');
const { instanceSetting, loadInstanceSettings } = await import('./instance-settings.ts');
const {
  normalizeDiscoveryUrl,
  parseAllowedDomains,
  parseOidcScopes,
  validateOidcIssuerUrl,
} = await import('./sign-in/oidc.ts');

// Real RSA-2048 keypair used by our simulated OIDC identity provider so Better
// Auth runs genuine OpenID discovery, JWKS signature verification and nonce binding.
const ISSUER = 'https://idp.example.test/realms/acme';
const CLIENT_ID = 'openscrum-client';
const CLIENT_SECRET = 'openscrum-oidc-secret-value-9876';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'test-key-1',
  alg: 'RS256',
  use: 'sig',
};

type OidcIdentity = {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  preferred_username?: string;
  given_name?: string;
  family_name?: string;
};

let currentIdentity: OidcIdentity;
let lastNonce: string | undefined;

function signIdToken(claims: Record<string, unknown>) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: publicJwk.kid });
  const payload = encode(claims);
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
        token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
        userinfo_endpoint: `${ISSUER}/protocol/openid-connect/userinfo`,
        jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
        id_token_signing_alg_values_supported: ['RS256'],
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
      });
    }
    if (url === `${ISSUER}/protocol/openid-connect/certs`) {
      return Response.json({ keys: [publicJwk] });
    }
    if (url === `${ISSUER}/protocol/openid-connect/token`) {
      const now = Math.floor(Date.now() / 1000);
      const idToken = signIdToken({
        iss: ISSUER,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 3600,
        ...(lastNonce ? { nonce: lastNonce } : {}),
        ...currentIdentity,
      });
      return Response.json({
        access_token: 'oidc-access-token',
        id_token: idToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid email profile',
      });
    }
    if (url === `${ISSUER}/protocol/openid-connect/userinfo`) {
      return Response.json(currentIdentity);
    }
    return realFetch(input, init);
  };
});

after(() => {
  globalThis.fetch = realFetch;
});

const liveSelfHosted = await buildApp(createLiveAuth(false), { logger: false });
const oidcWithDomains = await buildApp(
  createAuth({
    multiTenant: false,
    oidc: {
      id: 'oidc',
      protocol: 'oidc',
      name: 'Keycloak',
      issuerUrl: ISSUER,
      discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      scopes: ['openid', 'email', 'profile'],
      allowedDomains: ['acme.example'],
    },
    disablePasswordSignIn: true,
  }),
  { logger: false },
);
const hostedWithOidc = await buildApp(
  createAuth({
    multiTenant: true,
    oidc: {
      id: 'oidc',
      protocol: 'oidc',
      name: 'Authentik',
      issuerUrl: ISSUER,
      discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      scopes: ['openid', 'email', 'profile'],
      allowedDomains: [],
    },
  }),
  { logger: false },
);

after(async () => {
  await liveSelfHosted.close();
  await oidcWithDomains.close();
  await hostedWithOidc.close();
});

const clearSettings = async () => {
  await db.execute(sql`delete from instance_settings`);
  await loadInstanceSettings();
};

afterEach(async () => {
  await clearSettings();
});

async function continueWithOidc(call: Visitor, identity: OidcIdentity, { signUp: requestSignUp = false } = {}) {
  const started = await call('POST', '/api/auth/sign-in/social', {
    provider: 'oidc',
    callbackURL: '/sign-in',
    errorCallbackURL: '/sign-in?provider=oidc',
    requestSignUp,
  });
  assert.equal(started.statusCode, 200, started.body);
  const authUrl = new URL(started.json().url);
  assert.equal(authUrl.origin + authUrl.pathname, `${ISSUER}/protocol/openid-connect/auth`);
  assert.equal(authUrl.searchParams.get('client_id'), CLIENT_ID);
  assert.ok(authUrl.searchParams.get('code_challenge'), 'PKCE code_challenge must be present');
  const state = authUrl.searchParams.get('state');
  lastNonce = authUrl.searchParams.get('nonce') ?? undefined;
  currentIdentity = identity;
  const back = await call('GET', `/api/auth/callback/oidc?code=test-code&state=${state}`);
  assert.equal(back.statusCode, 302, back.body);
  return String(back.headers.location);
}

const signedInUser = async (call: Visitor) => (await call('GET', '/api/auth/get-session')).json()?.user;

describe('OIDC helpers and configuration', () => {
  test('normalizes issuer and discovery URLs', () => {
    assert.equal(
      normalizeDiscoveryUrl('https://idp.example.com/realms/acme'),
      'https://idp.example.com/realms/acme/.well-known/openid-configuration',
    );
    assert.equal(
      normalizeDiscoveryUrl('https://idp.example.com/realms/acme/'),
      'https://idp.example.com/realms/acme/.well-known/openid-configuration',
    );
    assert.equal(
      normalizeDiscoveryUrl('https://idp.example.com/realms/acme/.well-known/openid-configuration'),
      'https://idp.example.com/realms/acme/.well-known/openid-configuration',
    );
  });

  test('validates issuer URLs, scopes and allowed domains', () => {
    assert.equal(validateOidcIssuerUrl('https://idp.example.com'), undefined);
    assert.equal(validateOidcIssuerUrl('http://localhost:8080/realms/dev'), undefined);
    assert.ok(validateOidcIssuerUrl('http://idp.example.com'));
    assert.ok(validateOidcIssuerUrl('not-a-url'));

    assert.deepEqual(parseOidcScopes(undefined), ['openid', 'email', 'profile']);
    assert.deepEqual(parseOidcScopes('email profile groups'), ['openid', 'email', 'profile', 'groups']);

    assert.deepEqual(parseAllowedDomains('Acme.Example, corp.acme.example'), {
      domains: ['acme.example', 'corp.acme.example'],
      invalid: [],
    });
    assert.deepEqual(parseAllowedDomains('acme.example, bad_domain, @nope.com').invalid, [
      'bad_domain',
      '@nope.com',
    ]);
  });

  test('parseConfig validates OIDC settings cleanly', () => {
    const base = {
      DATABASE_URL: 'postgres://localhost/test',
      AUTH_SECRET: 'a'.repeat(32),
      PUBLIC_URL: 'https://scrum.example.com',
    };
    assert.throws(() => parseConfig({ ...base, OIDC_ISSUER_URL: ISSUER }));
    assert.throws(() =>
      parseConfig({
        ...base,
        OIDC_ISSUER_URL: 'http://insecure.example.com',
        OIDC_CLIENT_ID: CLIENT_ID,
        OIDC_CLIENT_SECRET: CLIENT_SECRET,
      }),
    );
    const parsed = parseConfig({
      ...base,
      OIDC_ISSUER_URL: ISSUER,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_DISPLAY_NAME: 'Keycloak',
      OIDC_ALLOWED_DOMAINS: 'acme.example',
      DISABLE_PASSWORD_SIGN_IN: 'true',
    });
    assert.equal(parsed.OIDC_DISPLAY_NAME, 'Keycloak');
    assert.equal(parsed.DISABLE_PASSWORD_SIGN_IN, 'true');
  });
});

describe('Generic OIDC sign-in, linking and domain restrictions', () => {
  test('auto-creates verified accounts with name fallback and enforces allowed domains', async () => {
    // Seed an existing owner so self-hosted sign-up is closed for passwords.
    await signUp(visitor(liveSelfHosted), 'owner@acme.example');

    // Disallowed domain is rejected cleanly without creating a user.
    const outsider = visitor(oidcWithDomains);
    const rejected = await continueWithOidc(outsider, {
      sub: 'oidc-outsider',
      email: 'stranger@other.example',
      email_verified: true,
      name: 'Outsider',
    });
    assert.match(rejected, /^\/sign-in\?provider=oidc&error=domain_not_allowed(&|$)/);
    assert.equal(await signedInUser(outsider), undefined);

    // Allowed domain with verified email auto-creates an account (falling back to preferred_username).
    const employee = visitor(oidcWithDomains);
    const ok = await continueWithOidc(employee, {
      sub: 'oidc-alice',
      email: 'alice@acme.example',
      email_verified: true,
      preferred_username: 'alice.smith',
    });
    assert.equal(ok, '/sign-in');
    const user = await signedInUser(employee);
    assert.equal(user?.email, 'alice@acme.example');
    assert.equal(user?.name, 'alice.smith');
  });

  test('rejects unverified OIDC emails for account creation and linking', async () => {
    const call = visitor(hostedWithOidc);
    const rejected = await continueWithOidc(call, {
      sub: 'oidc-unverified',
      email: 'unverified@acme.example',
      email_verified: false,
      name: 'Unverified Person',
    });
    assert.match(rejected, /^\/sign-in\?provider=oidc&error=email_not_verified(&|$)/);
    assert.equal(await signedInUser(call), undefined);
  });

  test('automatically links an existing verified account on hosted', async () => {
    // Hosted: existing account with unverified local email is NOT linked; once verified it IS linked.
    assert.equal((await signUp(visitor(hostedWithOidc), 'bob@acme.example')).statusCode, 200);
    const beforeVerify = visitor(hostedWithOidc);
    const blocked = await continueWithOidc(beforeVerify, {
      sub: 'oidc-bob',
      email: 'bob@acme.example',
      email_verified: true,
      name: 'Bob',
    });
    assert.equal(blocked, '/sign-in?provider=oidc&error=account_not_linked');

    await db.execute(sql`update users set email_verified = true where email = 'bob@acme.example'`);
    const afterVerify = visitor(hostedWithOidc);
    assert.equal(
      await continueWithOidc(afterVerify, {
        sub: 'oidc-bob',
        email: 'bob@acme.example',
        email_verified: true,
        name: 'Bob',
      }),
      '/sign-in',
    );
    assert.equal((await signedInUser(afterVerify))?.email, 'bob@acme.example');
    const [count] = await db.execute(sql`select count(*)::int as n from users`);
    assert.equal(count?.n, 1);
  });

  test('automatically links an existing password account on self-hosted without email', async () => {
    // Self-hosted without email: existing password account links cleanly once IdP verifies the email.
    assert.equal((await signUp(visitor(liveSelfHosted), 'admin@acme.example')).statusCode, 200);
    const selfHostedCall = visitor(oidcWithDomains);
    assert.equal(
      await continueWithOidc(selfHostedCall, {
        sub: 'oidc-admin',
        email: 'admin@acme.example',
        email_verified: true,
        name: 'Admin',
      }),
      '/sign-in',
    );
    assert.equal((await signedInUser(selfHostedCall))?.email, 'admin@acme.example');
    const [count] = await db.execute(sql`select count(*)::int as n from users`);
    assert.equal(count?.n, 1);
  });
});

describe('Instance settings hot reload, disabling passwords and CLI recovery', () => {
  test('saves OIDC encrypted at rest, enforces SSO before disabling passwords, blocks email sign-in, and recovers via CLI', async () => {
    const owner = visitor(liveSelfHosted);
    await signUp(owner, 'owner@acme.example');
    await createOrganisation(owner, 'Acme');

    // Cannot disable password sign-in before configuring an SSO provider.
    const refused = await owner('PUT', '/api/instance/settings', {
      values: { DISABLE_PASSWORD_SIGN_IN: 'true' },
    });
    assert.equal(refused.statusCode, 400);

    // Save OIDC settings in the app (no restart needed).
    const savedOidc = await owner('PUT', '/api/instance/settings', {
      values: {
        OIDC_ISSUER_URL: ISSUER,
        OIDC_CLIENT_ID: CLIENT_ID,
        OIDC_CLIENT_SECRET: CLIENT_SECRET,
        OIDC_DISPLAY_NAME: 'Okta',
        OIDC_SCOPES: 'openid email profile',
        OIDC_ALLOWED_DOMAINS: 'acme.example',
      },
    });
    assert.equal(savedOidc.statusCode, 200, savedOidc.body);
    assert.ok(!savedOidc.body.includes(CLIENT_SECRET), 'OIDC client secret must never be returned');
    assert.equal(savedOidc.json().settings.OIDC_CLIENT_SECRET.last4, '9876');
    assert.deepEqual(savedOidc.json().redirectUrls.oidc, [`${config.PUBLIC_URL}/api/auth/callback/oidc`]);

    // Stored encrypted in database.
    const [secretRow] = await db.execute(
      sql`select value, secret from instance_settings where key = 'OIDC_CLIENT_SECRET'`,
    );
    assert.equal(secretRow?.secret, true);
    assert.notEqual(secretRow?.value, CLIENT_SECRET);
    assert.equal(instanceSetting('OIDC_CLIENT_SECRET'), CLIENT_SECRET);

    // Instance metadata immediately advertises the OIDC provider.
    const instanceBefore = (await owner('GET', '/api/instance')).json();
    assert.deepEqual(instanceBefore.ssoProviders, [{ id: 'oidc', protocol: 'oidc', name: 'Okta' }]);
    assert.equal(instanceBefore.passwordSignInEnabled, true);

    // Now disabling email/password sign-in succeeds.
    const disabled = await owner('PUT', '/api/instance/settings', {
      values: { DISABLE_PASSWORD_SIGN_IN: 'true' },
    });
    assert.equal(disabled.statusCode, 200, disabled.body);
    assert.equal((await owner('GET', '/api/instance')).json().passwordSignInEnabled, false);

    // Cannot remove OIDC while password sign-in is still disabled.
    const removeRefused = await owner('PUT', '/api/instance/settings', {
      values: { OIDC_ISSUER_URL: null, OIDC_CLIENT_ID: null, OIDC_CLIENT_SECRET: null },
    });
    assert.equal(removeRefused.statusCode, 400);

    // Password sign-in is blocked at the auth layer, while OIDC works.
    const passwordTry = await visitor(liveSelfHosted)('POST', '/api/auth/sign-in/email', {
      email: 'owner@acme.example',
      password: 'correct horse battery',
    });
    assert.equal(passwordTry.statusCode, 403);
    assert.equal(passwordTry.json().code, 'PASSWORD_SIGN_IN_DISABLED');

    const ssoCall = visitor(liveSelfHosted);
    assert.equal(
      await continueWithOidc(ssoCall, {
        sub: 'oidc-owner',
        email: 'owner@acme.example',
        email_verified: true,
        name: 'Owner',
      }),
      '/sign-in',
    );
    assert.equal((await signedInUser(ssoCall))?.email, 'owner@acme.example');

    // Emergency CLI recovery reports error if pinned in environment, otherwise re-enables passwords.
    const errors: string[] = [];
    const pinnedCode = await enablePasswordSignInFromCommandLine({
      envSetting: 'true',
      print: () => {},
      complain: (line) => errors.push(line),
    });
    assert.equal(pinnedCode, 1);
    assert.match(errors.join('\n'), /DISABLE_PASSWORD_SIGN_IN=false/);

    // Re-save DB flag and run CLI recovery normally.
    await owner('PUT', '/api/instance/settings', { values: { DISABLE_PASSWORD_SIGN_IN: 'true' } });
    const lines: string[] = [];
    const recoveredCode = await enablePasswordSignInFromCommandLine({
      envSetting: undefined,
      print: (line) => lines.push(line),
      complain: () => {},
    });
    assert.equal(recoveredCode, 0);
    assert.match(lines.join('\n'), /re-enabled/i);

    await loadInstanceSettings();
    assert.equal((await owner('GET', '/api/instance')).json().passwordSignInEnabled, true);
    const passwordAfterRecovery = await visitor(liveSelfHosted)('POST', '/api/auth/sign-in/email', {
      email: 'owner@acme.example',
      password: 'correct horse battery',
    });
    assert.equal(passwordAfterRecovery.statusCode, 200);
  });
});
