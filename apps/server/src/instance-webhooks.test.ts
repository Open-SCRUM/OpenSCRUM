import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { asc, isNull } from 'drizzle-orm';
import {
  createOrganisation,
  db,
  hosted,
  hostedWithEmail,
  hostedWithProviders,
  linkSentTo,
  organisationWithInvitation,
  organisationWithMember,
  outbox,
  providerApps,
  selfHosted,
  selfHostedWithEmail,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';
import { instanceWebhookAnnouncements, users, webhookDeliveries, webhooks } from './db/schema.ts';

const migrationsFolder = path.join(import.meta.dirname, '../drizzle');

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { encrypt } = await import('./crypto.ts');
const { storeImport } = await import('./sign-in/people.ts');

const INSTANCE_WEBHOOKS = '/api/instance/webhooks';

/** A hosted service that sends email and offers Microsoft and Google, which the apps in testing.ts do not combine. */
const hostedWithEmailAndProviders = await buildApp(
  createAuth({
    multiTenant: true,
    providers: providerApps,
    sendEmail: async (email) => void outbox.push(email),
  }),
  { logger: false },
);
after(() => hostedWithEmailAndProviders.close());

// Microsoft and Google are simulated by answering their requests through
// `fetch`, which Better Auth and the Microsoft SDK both use. `person` is who
// signs in next.
let person = { email: '', tenantId: '' };
const CONTOSO = 'contoso-tenant-id';
const GLOBAL_ADMINISTRATOR = '62e90394-69f5-4237-9190-012177145e10';

const jwt = (claims: object) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [part({ alg: 'RS256', typ: 'JWT' }), part(claims), 'signature'].join('.');
};

function answer(url: URL): Response | undefined {
  const now = Math.floor(Date.now() / 1000);
  const name = person.email.split('@')[0];
  if (url.host === 'login.microsoftonline.com') {
    if (url.pathname === '/common/discovery/instance') {
      return Response.json({
        tenant_discovery_endpoint:
          'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
        'api-version': '1.1',
        metadata: [
          {
            preferred_network: 'login.microsoftonline.com',
            preferred_cache: 'login.windows.net',
            aliases: ['login.microsoftonline.com', 'login.windows.net', 'login.microsoft.com'],
          },
        ],
      });
    }
    if (url.pathname.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        authorization_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
        token_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token',
        end_session_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/logout',
        issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
        jwks_uri: 'https://login.microsoftonline.com/organizations/discovery/v2.0/keys',
      });
    }
    if (url.pathname === '/organizations/oauth2/v2.0/token') {
      const oid = `oid-${person.email}`;
      return Response.json({
        token_type: 'Bearer',
        scope: 'openid profile email User.Read',
        expires_in: 3600,
        ext_expires_in: 3600,
        access_token: 'microsoft-access-token',
        id_token: jwt({
          ver: '2.0',
          iss: `https://login.microsoftonline.com/${person.tenantId}/v2.0`,
          aud: providerApps.microsoft.clientId,
          iat: now,
          nbf: now,
          exp: now + 3600,
          tid: person.tenantId,
          oid,
          sub: `sub-${person.email}`,
          name,
          email: person.email,
          preferred_username: person.email,
        }),
        client_info: Buffer.from(JSON.stringify({ uid: oid, utid: person.tenantId })).toString('base64url'),
      });
    }
  }
  if (url.host === 'graph.microsoft.com') {
    if (url.pathname === '/v1.0/organization') {
      return Response.json({
        value: [{ id: person.tenantId, displayName: 'Contoso', verifiedDomains: [{ name: 'contoso.com' }] }],
      });
    }
    if (url.pathname === '/v1.0/me/transitiveMemberOf/microsoft.graph.directoryRole') {
      return Response.json({ value: [{ roleTemplateId: GLOBAL_ADMINISTRATOR }] });
    }
    // The profile photo Better Auth asks for.
    return new Response(null, { status: 404 });
  }
  if (url.host === 'oauth2.googleapis.com' && url.pathname === '/token') {
    return Response.json({
      access_token: 'google-access-token',
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'openid email profile',
      id_token: jwt({
        iss: 'https://accounts.google.com',
        aud: providerApps.google.clientId,
        iat: now,
        exp: now + 3600,
        sub: `google-${person.email}`,
        email: person.email,
        email_verified: true,
        name,
      }),
    });
  }
  return undefined;
}

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const response = answer(url);
    // Nothing here may reach the real internet.
    if (!response) throw new Error(`Unexpected request to ${url}`);
    return response;
  };
});
after(() => {
  globalThis.fetch = realFetch;
});

/** Signs up, or in, with a provider as `email`, and follows it back. Returns where the browser goes next. */
async function continueWith(call: Visitor, provider: 'microsoft' | 'google', email: string, tenantId = '') {
  person = { email, tenantId };
  const started = await call('POST', '/api/auth/sign-in/social', {
    provider,
    callbackURL: '/',
    errorCallbackURL: `/sign-in?provider=${provider}`,
    requestSignUp: true,
  });
  assert.equal(started.statusCode, 200, started.body);
  const state = new URL(started.json().url).searchParams.get('state');
  const back = await call('GET', `/api/auth/callback/${provider}?code=code&state=${state}`);
  assert.equal(back.statusCode, 302, back.body);
  return String(back.headers.location);
}

// Every test starts with an instance webhook that wants both events, made
// straight in the database so that making its administrator is heard too.
beforeEach(async () => {
  await db.delete(instanceWebhookAnnouncements);
  await db.delete(webhooks).where(isNull(webhooks.organizationId));
  await db.insert(webhooks).values({
    organizationId: null,
    url: 'https://hooks.example.com/openscrum',
    events: ['organisation.created', 'user.signed_up'],
    secret: encrypt('whsec_test-secret'),
    secretHint: 'whsec_test',
  });
});
afterEach(() => {
  config.INSTANCE_ADMIN_EMAILS = undefined;
});

/** What the instance webhooks have been told, oldest first. */
async function announced() {
  const rows = await db
    .select()
    .from(webhookDeliveries)
    .where(isNull(webhookDeliveries.organizationId))
    .orderBy(asc(webhookDeliveries.createdAt), asc(webhookDeliveries.id));
  return rows.map((row) => ({ event: row.event, data: row.payload as Record<string, any> }));
}
const signUps = async () => (await announced()).filter((entry) => entry.event === 'user.signed_up');
const creations = async () => (await announced()).filter((entry) => entry.event === 'organisation.created');

const sessionUser = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user as { id: string; name: string };

/**
 * Makes queueing a delivery fail, as a database error would, until the
 * returned function is called.
 */
async function failQueueing() {
  await db.execute(sql`
    create function refuse_deliveries() returns trigger language plpgsql
    as $$ begin raise exception 'the database refuses deliveries'; end $$`);
  await db.execute(sql`
    create trigger refuse_deliveries before insert on webhook_deliveries
    for each row execute function refuse_deliveries()`);
  return async () => {
    await db.execute(sql`drop trigger refuse_deliveries on webhook_deliveries`);
    await db.execute(sql`drop function refuse_deliveries()`);
  };
}

describe('who may manage instance webhooks', () => {
  test('the owner of a self-hosted install may add, change, test and delete one; a member may not', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const made = await owner('POST', INSTANCE_WEBHOOKS, {
      url: 'https://hooks.example.com/slack',
      events: ['user.signed_up'],
    });
    assert.equal(made.statusCode, 200, made.body);
    const { id, secret } = made.json();
    assert.match(secret, /^whsec_/);

    const changed = await owner('PUT', `${INSTANCE_WEBHOOKS}/${id}`, {
      url: 'https://hooks.example.com/crm',
      events: ['organisation.created', 'user.signed_up'],
      enabled: false,
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.deepEqual(changed.json().events, ['organisation.created', 'user.signed_up']);
    // The secret is never shown again.
    assert.equal('secret' in (await owner('GET', INSTANCE_WEBHOOKS)).json()[1], false);

    // Nothing listens on port 1, so the test event fails, and is logged.
    await owner('PUT', `${INSTANCE_WEBHOOKS}/${id}`, {
      url: 'https://localhost:1/hook',
      events: ['user.signed_up'],
    });
    const tested = await owner('POST', `${INSTANCE_WEBHOOKS}/${id}/test`);
    assert.equal(tested.statusCode, 200, tested.body);
    assert.equal(tested.json().event, 'webhook.test');
    assert.equal(tested.json().status, 'failed');
    const log = await owner('GET', `${INSTANCE_WEBHOOKS}/${id}/deliveries`);
    assert.deepEqual(
      log.json().map((delivery: { event: string }) => delivery.event),
      ['webhook.test'],
    );
    const again = await owner('POST', `${INSTANCE_WEBHOOKS}/${id}/deliveries/${tested.json().id}/redeliver`);
    assert.equal(again.statusCode, 200, again.body);
    assert.equal((await owner('POST', `${INSTANCE_WEBHOOKS}/${id}/secret`)).statusCode, 200);

    for (const [method, path] of [
      ['GET', INSTANCE_WEBHOOKS],
      ['POST', INSTANCE_WEBHOOKS],
      ['PUT', `${INSTANCE_WEBHOOKS}/${id}`],
      ['POST', `${INSTANCE_WEBHOOKS}/${id}/test`],
      ['GET', `${INSTANCE_WEBHOOKS}/${id}/deliveries`],
      ['DELETE', `${INSTANCE_WEBHOOKS}/${id}`],
    ] as const) {
      const response = await member(method, path, { url: 'https://hooks.example.com/x', events: ['user.signed_up'] });
      assert.equal(response.statusCode, 403, `${method} ${path}`);
    }
    assert.equal((await visitor(selfHosted)('GET', INSTANCE_WEBHOOKS)).statusCode, 401);

    assert.equal((await owner('DELETE', `${INSTANCE_WEBHOOKS}/${id}`)).statusCode, 204);
    assert.equal((await owner('GET', INSTANCE_WEBHOOKS)).json().length, 1);
  });

  test('on the hosted service an organisation owner may not, and an address in INSTANCE_ADMIN_EMAILS may', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    assert.equal((await owner('GET', INSTANCE_WEBHOOKS)).statusCode, 403);
    assert.equal(
      (await owner('POST', INSTANCE_WEBHOOKS, { url: 'https://hooks.example.com/x', events: ['user.signed_up'] }))
        .statusCode,
      403,
    );

    config.INSTANCE_ADMIN_EMAILS = 'operator@example.com';
    const operator = visitor(hosted);
    await signUp(operator, 'operator@example.com');
    assert.equal((await operator('GET', INSTANCE_WEBHOOKS)).statusCode, 200);
    // An address in a range kept for documentation, which is public but needs no lookup.
    const made = await operator('POST', INSTANCE_WEBHOOKS, {
      url: 'https://203.0.113.10/hook',
      events: ['organisation.created'],
    });
    assert.equal(made.statusCode, 200, made.body);
  });

  test('they are kept apart from organisation webhooks, both ways', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const instance = (
      await owner('POST', INSTANCE_WEBHOOKS, { url: 'https://hooks.example.com/i', events: ['user.signed_up'] })
    ).json();
    const organisation = (
      await owner('POST', '/api/webhooks', { url: 'https://hooks.example.com/o', events: ['meeting.created'] })
    ).json();

    const listed = (await owner('GET', '/api/webhooks')).json().map((webhook: { id: string }) => webhook.id);
    assert.deepEqual(listed, [organisation.id]);
    assert.equal((await owner('DELETE', `/api/webhooks/${instance.id}`)).statusCode, 404);
    assert.equal((await owner('POST', `${INSTANCE_WEBHOOKS}/${organisation.id}/test`)).statusCode, 404);

    // Each asks only for its own events.
    assert.equal(
      (await owner('POST', INSTANCE_WEBHOOKS, { url: 'https://hooks.example.com/i', events: ['meeting.created'] }))
        .statusCode,
      400,
    );
    assert.equal(
      (await owner('POST', '/api/webhooks', { url: 'https://hooks.example.com/o', events: ['user.signed_up'] }))
        .statusCode,
      400,
    );
  });

  test('the hosted service refuses a private address for them too', async () => {
    config.INSTANCE_ADMIN_EMAILS = 'operator@example.com';
    const operator = visitor(hosted);
    await signUp(operator, 'operator@example.com');
    for (const url of ['https://127.0.0.1/hook', 'https://169.254.169.254/latest', 'http://localhost/hook']) {
      const response = await operator('POST', INSTANCE_WEBHOOKS, { url, events: ['user.signed_up'] });
      assert.equal(response.statusCode, 400, url);
    }
  });

  test('deleting an organisation leaves them, and what they were told, alone', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@example.com');
    const { id } = (await createOrganisation(owner, 'Acme')).json();
    assert.equal((await owner('POST', '/api/auth/organization/delete', { organizationId: id })).statusCode, 200);

    assert.equal(await db.$count(webhooks, isNull(webhooks.organizationId)), 1);
    assert.deepEqual(
      (await announced()).map((entry) => entry.event),
      ['user.signed_up', 'organisation.created'],
    );
  });
});

describe('organisation.created', () => {
  test('in a self-hosted install, is the organisation made in the setup wizard', async () => {
    const owner = visitor(selfHosted);
    await signUp(owner, 'owner@example.com');
    const made = (await createOrganisation(owner, 'Acme')).json();
    const { id: userId } = await sessionUser(owner);

    const [created, ...others] = await creations();
    assert.equal(others.length, 0);
    assert.deepEqual(created!.data, {
      organisation: { id: made.id, name: 'Acme', createdAt: new Date(made.createdAt).toISOString() },
      method: 'setup',
      createdBy: { id: userId },
    });
  });

  test('on the hosted service, is an organisation made by someone who signed up', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');

    const made = await creations();
    assert.deepEqual(
      made.map((entry) => [entry.data.organisation.name, entry.data.method]),
      [
        ['Acme', 'sign_up'],
        ['Globex', 'sign_up'],
      ],
    );
    assert.equal(made[1]!.data.createdBy.id, (await sessionUser(second)).id);
  });
});

describe('user.signed_up', () => {
  test('without email, is sent when the account is made, with a password', async () => {
    const call = visitor(hosted);
    await signUp(call, 'ada@example.com', { name: 'Ada Lovelace' });
    const { id } = await sessionUser(call);
    assert.deepEqual((await signUps()).map((entry) => entry.data), [
      { user: { id, name: 'Ada Lovelace' }, method: 'password', organisation: null },
    ]);
  });

  test('with email, waits until the address is confirmed, and is sent once', async () => {
    const call = visitor(hostedWithEmail);
    await signUp(call, 'ada@example.com', { name: 'Ada Lovelace' });
    assert.deepEqual(await signUps(), []);

    await call('GET', linkSentTo('ada@example.com'));
    const { id } = await sessionUser(call);
    assert.deepEqual((await signUps()).map((entry) => entry.data), [
      { user: { id, name: 'Ada Lovelace' }, method: 'password', organisation: null },
    ]);

    // Changing a confirmed account is not signing up again.
    await call('POST', '/api/auth/update-user', { name: 'Ada King' });
    assert.equal((await signUps()).length, 1);
  });

  test('is not sent again when an account made without email confirms its address later', async () => {
    await signUp(visitor(hosted), 'ada@example.com');
    assert.equal((await signUps()).length, 1);

    // The same instance, once it sends email.
    const later = visitor(hostedWithEmail);
    await later('POST', '/api/auth/send-verification-email', { email: 'ada@example.com' });
    await later('GET', linkSentTo('ada@example.com'));
    assert.equal(
      (await db.execute<{ email_verified: boolean }>(sql`select email_verified from users`))[0]!.email_verified,
      true,
    );
    assert.equal((await signUps()).length, 1);
  });

  test('for an invitation, is sent when the account is made, naming the organisation', async () => {
    const { organisationId, invitationId } = await organisationWithInvitation(selfHosted, 'member@example.com');
    const member = visitor(selfHosted);
    await signUp(member, 'member@example.com', { invitationId });
    const { id, name } = await sessionUser(member);
    await member('POST', '/api/auth/organization/accept-invitation', { invitationId });

    const [, joined, ...others] = await signUps();
    assert.equal(others.length, 0);
    assert.deepEqual(joined!.data, {
      user: { id, name },
      method: 'invitation',
      organisation: { id: organisationId, name: 'Acme' },
    });
  });

  /** A self-hosted install that sends email, its organisation, and an invitation to it. */
  async function invitedWithEmail() {
    const owner = visitor(selfHostedWithEmail);
    await signUp(owner, 'owner@example.com');
    await owner('GET', linkSentTo('owner@example.com'));
    const { id: organisationId } = (await createOrganisation(owner, 'Acme')).json();
    const invitationId: string = (
      await owner('POST', '/api/auth/organization/invite-member', { email: 'member@example.com', role: 'member' })
    ).json().id;
    return { organisationId, invitationId };
  }

  test('for an invitation, with email, waits until the address is confirmed, before it is accepted', async () => {
    const { organisationId, invitationId } = await invitedWithEmail();
    const member = visitor(selfHostedWithEmail);
    await signUp(member, 'member@example.com', { invitationId });
    assert.equal((await signUps()).length, 1);
    // Until they confirm, they have no session to accept it with.
    const early = await member('POST', '/api/auth/organization/accept-invitation', { invitationId });
    assert.equal(early.statusCode, 401, early.body);

    await member('GET', linkSentTo('member@example.com'));
    const { id, name } = await sessionUser(member);
    const expected = { user: { id, name }, method: 'invitation', organisation: { id: organisationId, name: 'Acme' } };
    assert.deepEqual((await signUps()).slice(1).map((entry) => entry.data), [expected]);

    const accepted = await member('POST', '/api/auth/organization/accept-invitation', { invitationId });
    assert.equal(accepted.statusCode, 200, accepted.body);
    await member('POST', '/api/auth/update-user', { name: 'Member Renamed' });
    assert.deepEqual((await signUps()).slice(1).map((entry) => entry.data), [expected]);
  });

  test('for an invitation, with email, names the organisation they joined when it is announced after they accept it', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { organisationId, invitationId } = await invitedWithEmail();
    const member = visitor(selfHostedWithEmail);
    await signUp(member, 'member@example.com', { invitationId });

    // Announcing fails when they confirm, so the next route that reaches
    // them announces it, after they have accepted the invitation.
    const queueingWorks = await failQueueing();
    await member('GET', linkSentTo('member@example.com'));
    await queueingWorks();
    assert.equal((await signUps()).length, 1);
    const accepted = await member('POST', '/api/auth/organization/accept-invitation', { invitationId });
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(
      (await db.execute<{ status: string }>(sql`select status from invitations where id = ${invitationId}`))[0]!.status,
      'accepted',
    );

    await member('POST', '/api/auth/update-user', { name: 'Member Renamed' });
    const { id } = await sessionUser(member);
    assert.deepEqual((await signUps()).slice(1).map((entry) => entry.data), [
      { user: { id, name: 'Member Renamed' }, method: 'invitation', organisation: { id: organisationId, name: 'Acme' } },
    ]);
  });

  test('for Google and Microsoft, is sent when the account is made', async () => {
    const withGoogle = visitor(hostedWithProviders);
    assert.equal(await continueWith(withGoogle, 'google', 'grace@example.com'), '/');
    const withMicrosoft = visitor(hostedWithProviders);
    assert.equal(await continueWith(withMicrosoft, 'microsoft', 'ada@contoso.com', CONTOSO), '/');

    assert.deepEqual(
      (await signUps()).map((entry) => [entry.data.user.id, entry.data.method]),
      [
        [(await sessionUser(withGoogle)).id, 'google'],
        [(await sessionUser(withMicrosoft)).id, 'microsoft'],
      ],
    );
  });

  test('for people imported from a directory, is sent for each new account, naming the organisation', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@contoso.com');
    const { id: organizationId } = (await createOrganisation(owner, 'Contoso')).json();
    const { id: userId } = await sessionUser(owner);
    const importId = await storeImport({
      organizationId,
      userId,
      provider: 'microsoft',
      people: [
        { name: 'Ada Lovelace', email: 'ada@contoso.com' },
        { name: 'Owner Already', email: 'owner@contoso.com' },
      ],
    });
    const imported = await owner('POST', `/api/directory-imports/${importId}`, {
      emails: ['ada@contoso.com', 'owner@contoso.com'],
    });
    assert.equal(imported.statusCode, 200, imported.body);

    const [, ada, ...others] = await signUps();
    assert.equal(others.length, 0, 'the owner already had an account');
    const [adaRow] = await db.execute<{ id: string }>(sql`select id from users where email = 'ada@contoso.com'`);
    assert.deepEqual(ada!.data, {
      user: { id: adaRow!.id, name: 'Ada Lovelace' },
      method: 'import',
      organisation: { id: organizationId, name: 'Contoso' },
    });
  });

  test('with email, is sent when connecting a tenant confirms the addresses at its domains', async () => {
    const owner = visitor(hostedWithEmailAndProviders);
    await signUp(owner, 'owner@example.com');
    await owner('GET', linkSentTo('owner@example.com'));
    await createOrganisation(owner, 'Contoso');
    // Signed up, but never confirmed.
    await signUp(visitor(hostedWithEmailAndProviders), 'ada@contoso.com', { name: 'Ada Lovelace' });
    assert.equal((await signUps()).length, 1);

    person = { email: 'it@contoso.com', tenantId: CONTOSO };
    const started = await owner('POST', '/api/sign-in-connections/microsoft');
    const state = new URL(started.json().url).searchParams.get('state');
    const back = await owner('GET', `/api/sign-in-connections/microsoft/callback?code=code&state=${state}`);
    assert.match(String(back.headers.location), /connection=connected/);

    const [, ada, ...others] = await signUps();
    assert.equal(others.length, 0);
    assert.equal(ada!.data.user.name, 'Ada Lovelace');
    assert.equal(ada!.data.method, 'password');
  });
});

describe('what instance webhooks are told', () => {
  test('never includes an email address, whatever made the account or organisation', async () => {
    const { invitationId } = await organisationWithInvitation(hosted, 'member@example.com');
    const member = visitor(hosted);
    await signUp(member, 'member@example.com', { invitationId });
    await createOrganisation(member, 'Globex');
    await continueWith(visitor(hostedWithProviders), 'google', 'grace@example.com');

    const all = await announced();
    assert.equal(all.length, 5);
    for (const { event, data } of all) {
      assert.doesNotMatch(JSON.stringify(data), /@|email/i, event);
    }
  });

  test('nothing about an account that existed before instance webhooks did, even once it confirms its address', async () => {
    // Made by the previous release, which announced nothing, before the migration ran.
    await db.insert(users).values({ name: 'Old Timer', email: 'old@example.com', emailVerified: false });
    const migration = readdirSync(migrationsFolder).find((file) => file.startsWith('0039_'))!;
    const seeding = readFileSync(path.join(migrationsFolder, migration), 'utf8')
      .split('--> statement-breakpoint')
      .filter((statement) => /INSERT INTO "instance_webhook_announcements"/.test(statement));
    assert.equal(seeding.length, 2);
    for (const statement of seeding) await db.execute(sql.raw(statement));

    const call = visitor(hostedWithEmail);
    await call('POST', '/api/auth/send-verification-email', { email: 'old@example.com' });
    await call('GET', linkSentTo('old@example.com'));
    assert.deepEqual(await announced(), []);
  });

  test('a webhook that is off, or wants the other event, is not told', async () => {
    await db.update(webhooks).set({ events: ['organisation.created'] }).where(isNull(webhooks.organizationId));
    await signUp(visitor(hosted), 'ada@example.com');
    assert.deepEqual(await announced(), []);

    await db.update(webhooks).set({ enabled: false, events: ['user.signed_up'] }).where(isNull(webhooks.organizationId));
    await signUp(visitor(hosted), 'grace@example.com');
    assert.deepEqual(await announced(), []);
  });
});

describe('when queueing fails', () => {
  test('nothing is lost: the next route to reach the account announces it, exactly once', async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const call = visitor(hostedWithEmail);
    await signUp(call, 'ada@example.com', { name: 'Ada Lovelace' });

    const queueingWorks = await failQueueing();
    const confirmed = await call('GET', linkSentTo('ada@example.com'));
    await queueingWorks();
    // Confirming still worked; announcing it did not, and left no trace.
    assert.equal(confirmed.statusCode, 302, confirmed.body);
    const { id } = await sessionUser(call);
    assert.ok(logged.mock.calls.some((entry) => String(entry.arguments[0]).includes(`user.signed_up for ${id}`)));
    assert.deepEqual(await signUps(), []);
    assert.equal(await db.$count(instanceWebhookAnnouncements), 0);

    await call('POST', '/api/auth/update-user', { name: 'Ada King' });
    await call('POST', '/api/auth/update-user', { name: 'Ada Lovelace' });
    assert.deepEqual((await signUps()).map((entry) => entry.data), [
      { user: { id, name: 'Ada King' }, method: 'password', organisation: null },
    ]);
  });

  test('an organisation is announced by a retry, exactly once', async (t) => {
    t.mock.method(console, 'error', () => {});
    const call = visitor(hosted);
    await signUp(call, 'ada@example.com');
    const { id: userId } = await sessionUser(call);
    const queueingWorks = await failQueueing();
    const made = await createOrganisation(call, 'Acme');
    await queueingWorks();
    assert.equal(made.statusCode, 200, made.body);
    assert.deepEqual(await creations(), []);

    const { announceOrganisation } = await import('./instance-webhooks.ts');
    const [organisation] = await db.execute<{ id: string; name: string; created_at: Date }>(
      sql`select id, name, created_at from organisations where name = 'Acme'`,
    );
    const retry = () =>
      announceOrganisation(
        { id: organisation!.id, name: organisation!.name, createdAt: new Date(organisation!.created_at) },
        'sign_up',
        userId,
      );
    await retry();
    await retry();
    assert.deepEqual(
      (await creations()).map((entry) => entry.data),
      [
        {
          organisation: { id: organisation!.id, name: 'Acme', createdAt: new Date(organisation!.created_at).toISOString() },
          method: 'sign_up',
          createdBy: { id: userId },
        },
      ],
    );
  });
});

describe('deleting an account', () => {
  test('forgets it was announced, and deletes what the instance webhooks were told about it', async () => {
    const call = visitor(hosted);
    await signUp(call, 'ada@example.com', { name: 'Ada Lovelace' });
    await createOrganisation(call, 'Acme');
    const stays = visitor(hosted);
    await signUp(stays, 'grace@example.com');
    assert.equal((await announced()).length, 3);

    const deleted = await call('POST', '/api/auth/delete-user', { password: 'correct horse battery' });
    assert.equal(deleted.statusCode, 200, deleted.body);

    assert.deepEqual(
      (await announced()).map((entry) => entry.data.user?.id),
      [(await sessionUser(stays)).id],
    );
    assert.equal(await db.$count(instanceWebhookAnnouncements), 2, 'the organisation and the other account');
  });
});
