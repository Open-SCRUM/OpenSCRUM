import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  hostedWithProviders,
  listMembers,
  organisationWithInvitation,
  organisationWithMember,
  providerApps,
  selfHostedWithProviders,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const CONTOSO = 'contoso-tenant-id';
const FABRIKAM = 'fabrikam-tenant-id';
const GLOBAL_ADMINISTRATOR = '62e90394-69f5-4237-9190-012177145e10';
const HELPDESK_ADMINISTRATOR = '729827e3-9c14-49f7-bb1b-9608f156bbb8';

type Person = { email: string; tenantId: string; hd?: string };
type MicrosoftTenant = { displayName: string; domains: string[] };
type Workspace = {
  id: string;
  name: string;
  domains: { domainName: string; verified: boolean; domainAliases?: { domainAliasName: string; verified: boolean }[] }[];
};

/**
 * Microsoft (sign-in and Graph) and Google (sign-in and the Admin SDK) are
 * simulated by answering their requests through `fetch`, which both the SDKs
 * and Better Auth use. `pretend` says who signs in next and what their
 * tenant or Workspace looks like.
 */
const pretend = {
  person: { email: '', tenantId: '' } as Person,
  /** The person's directory roles in their Microsoft tenant. */
  roles: [] as string[],
  microsoftTenants: {} as Record<string, MicrosoftTenant>,
  /** The person's Google Workspace, if they administer it. */
  workspace: undefined as Workspace | undefined,
  /** Everyone in the Microsoft tenant, two pages of them, as Graph lists them. */
  microsoftUsers: [] as object[][],
  /** Everyone in the Google Workspace, two pages of them. */
  googleUsers: [] as object[][],
};

beforeEach(() => {
  pretend.person = { email: '', tenantId: '' };
  pretend.roles = [];
  pretend.microsoftTenants = {
    [CONTOSO]: { displayName: 'Contoso', domains: ['contoso.com', 'Contoso.onmicrosoft.com'] },
    [FABRIKAM]: { displayName: 'Fabrikam', domains: ['fabrikam.com'] },
  };
  pretend.workspace = undefined;
  const member = (displayName: string, mail: string | null, extra = {}) => ({
    displayName,
    mail,
    accountEnabled: true,
    userType: 'Member',
    ...extra,
  });
  pretend.microsoftUsers = [
    [
      member('Ada Lovelace', 'ada@contoso.com'),
      member('Ben Left', 'ben@contoso.com', { accountEnabled: false }),
      member('Gus Guest', 'gus@gmail.com', { userType: 'Guest' }),
      member('No Mailbox', null),
      member('Fiona Other', 'fiona@fabrikam.com'),
    ],
    [member('Cal Upper', 'Cal@Contoso.com'), member('Member Already', 'member@contoso.com')],
  ];
  pretend.googleUsers = [
    [
      { primaryEmail: 'grace@acme.com', name: { fullName: 'Grace Hopper' } },
      { primaryEmail: 'sam@acme.com', name: { fullName: 'Sam Suspended' }, suspended: true },
    ],
    [{ primaryEmail: 'alan@acme.co.uk', name: { fullName: 'Alan Turing' } }],
  ];
});

const jwt = (claims: object) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [part({ alg: 'RS256', typ: 'JWT' }), part(claims), 'signature'].join('.');
};

function answer(url: URL): Response | undefined {
  const now = Math.floor(Date.now() / 1000);
  const { person } = pretend;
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
        client_info: Buffer.from(JSON.stringify({ uid: oid, utid: person.tenantId })).toString(
          'base64url',
        ),
      });
    }
  }

  if (url.host === 'graph.microsoft.com') {
    if (url.pathname === '/v1.0/organization') {
      const tenant = pretend.microsoftTenants[person.tenantId]!;
      return Response.json({
        value: [
          {
            id: person.tenantId,
            displayName: tenant.displayName,
            verifiedDomains: tenant.domains.map((domain) => ({ name: domain })),
          },
        ],
      });
    }
    if (url.pathname === '/v1.0/users') {
      const second = url.searchParams.has('$skiptoken');
      return Response.json({
        value: pretend.microsoftUsers[second ? 1 : 0],
        ...(!second && {
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=page-2',
        }),
      });
    }
    if (url.pathname === '/v1.0/me/transitiveMemberOf/microsoft.graph.directoryRole') {
      return Response.json({ value: pretend.roles.map((roleTemplateId) => ({ roleTemplateId })) });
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
        ...(person.hd && { hd: person.hd }),
      }),
    });
  }

  if (url.host === 'admin.googleapis.com') {
    const { workspace } = pretend;
    if (!workspace) {
      return Response.json(
        { error: { code: 403, message: 'Not Authorized to access this resource/api' } },
        { status: 403 },
      );
    }
    if (url.pathname === '/admin/directory/v1/customers/my_customer') {
      return Response.json({
        id: workspace.id,
        customerDomain: workspace.domains[0]?.domainName,
        postalAddress: { organizationName: workspace.name },
      });
    }
    if (url.pathname === '/admin/directory/v1/users') {
      const second = url.searchParams.get('pageToken') === 'page-2';
      return Response.json({
        users: pretend.googleUsers[second ? 1 : 0],
        ...(!second && { nextPageToken: 'page-2' }),
      });
    }
    if (url.pathname === '/admin/directory/v1/customer/my_customer/domains') {
      return Response.json({ domains: workspace.domains });
    }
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

/** Says the provider will sign in `email`, from that Microsoft tenant or Google Workspace. */
const signingInAs = (email: string, tenantId = '', hd?: string) => {
  pretend.person = { email, tenantId, ...(hd && { hd }) };
};

/**
 * Starts connecting `provider` as `call`, then comes back from the provider.
 * Returns how Settings is told it went.
 */
async function connect(call: Visitor, provider: 'microsoft' | 'google', back = '') {
  const started = await call('POST', `/api/sign-in-connections/${provider}`);
  assert.equal(started.statusCode, 200, started.body);
  const state = new URL(started.json().url).searchParams.get('state');
  const returned = await call(
    'GET',
    `/api/sign-in-connections/${provider}/callback?${back || `code=code&state=${state}`}`,
  );
  assert.equal(returned.statusCode, 302, returned.body);
  return Object.fromEntries(new URL(String(returned.headers.location), 'http://x').searchParams);
}

/** An owner who administers Contoso's Microsoft tenant connects it. */
async function connectContoso(call: Visitor) {
  signingInAs('it@contoso.com', CONTOSO);
  pretend.roles = [GLOBAL_ADMINISTRATOR];
  assert.equal((await connect(call, 'microsoft')).connection, 'connected');
}

/** Clicks "Continue with …" and follows the provider back. Returns where the browser goes next. */
async function continueWith(
  call: Visitor,
  provider: 'microsoft' | 'google',
  { signUp = false, callbackURL = '/sign-in' } = {},
) {
  const started = await call('POST', '/api/auth/sign-in/social', {
    provider,
    callbackURL,
    errorCallbackURL: `/sign-in?provider=${provider}`,
    requestSignUp: signUp,
  });
  assert.equal(started.statusCode, 200, started.body);
  const state = new URL(started.json().url).searchParams.get('state');
  const back = await call('GET', `/api/auth/callback/${provider}?code=code&state=${state}`);
  assert.equal(back.statusCode, 302, back.body);
  return String(back.headers.location);
}

const signedInAs = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json()?.user.email as string | undefined;

const method = async (app: typeof hosted, email: string) =>
  (await visitor(app)('POST', '/api/sign-in/method', { email })).json().provider;

const passwordSignIn = (call: Visitor, email: string) =>
  call('POST', '/api/auth/sign-in/email', { email, password: 'correct horse battery' });

describe('connecting a Microsoft tenant or Google Workspace', () => {
  test('an owner who administers the tenant connects it, claiming its verified domains', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    await connectContoso(owner);

    assert.deepEqual((await owner('GET', '/api/sign-in-connections')).json(), [
      { provider: 'microsoft', label: 'Contoso', domains: ['contoso.com', 'contoso.onmicrosoft.com'] },
    ]);
  });

  test('someone who is not an administrator of the tenant cannot connect it', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    signingInAs('someone@contoso.com', CONTOSO);
    pretend.roles = [HELPDESK_ADMINISTRATOR];

    assert.equal((await connect(owner, 'microsoft')).connection, 'not_admin');
    assert.deepEqual((await owner('GET', '/api/sign-in-connections')).json(), []);
    assert.equal(await method(hostedWithProviders, 'anyone@contoso.com'), null);
  });

  test('a Google Workspace administrator connects it with its verified domains and aliases', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    signingInAs('it@acme.com');
    pretend.workspace = {
      id: 'C0acme',
      name: 'Acme Ltd',
      domains: [
        {
          domainName: 'acme.com',
          verified: true,
          domainAliases: [
            { domainAliasName: 'acme.co.uk', verified: true },
            { domainAliasName: 'acme.dev', verified: false },
          ],
        },
        { domainName: 'acme.org', verified: false },
      ],
    };

    assert.equal((await connect(owner, 'google')).connection, 'connected');
    assert.deepEqual((await owner('GET', '/api/sign-in-connections')).json(), [
      { provider: 'google', label: 'Acme Ltd', domains: ['acme.co.uk', 'acme.com'] },
    ]);
  });

  test('Google refusing the directory means they are not an administrator', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    signingInAs('someone@acme.com');

    assert.equal((await connect(owner, 'google')).connection, 'not_admin');
  });

  test('members cannot see or change connections', async () => {
    const { member } = await organisationWithMember(selfHostedWithProviders);
    assert.equal((await member('GET', '/api/sign-in-connections')).statusCode, 403);
    assert.equal((await member('POST', '/api/sign-in-connections/microsoft')).statusCode, 403);
    assert.equal((await member('DELETE', '/api/sign-in-connections/microsoft')).statusCode, 403);
  });

  test('a provider the instance does not offer cannot be connected', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    assert.equal((await owner('POST', '/api/sign-in-connections/microsoft')).statusCode, 404);
  });

  test('a tenant or domain can only belong to one organisation', async () => {
    const first = visitor(hostedWithProviders);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Contoso');
    await connectContoso(first);

    const second = visitor(hostedWithProviders);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Imposter');
    assert.equal((await connect(second, 'microsoft')).connection, 'tenant_taken');

    // A different tenant that has also verified contoso.com.
    pretend.microsoftTenants[FABRIKAM] = { displayName: 'Fabrikam', domains: ['contoso.com'] };
    signingInAs('it@fabrikam.com', FABRIKAM);
    assert.deepEqual(await connect(second, 'microsoft'), {
      connection: 'domain_taken',
      provider: 'microsoft',
      domain: 'contoso.com',
    });
    assert.deepEqual((await second('GET', '/api/sign-in-connections')).json(), []);
  });

  test('coming back cancelled, late, twice or as someone else does not connect', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    signingInAs('it@contoso.com', CONTOSO);
    pretend.roles = [GLOBAL_ADMINISTRATOR];

    const started = await owner('POST', '/api/sign-in-connections/microsoft');
    const state = new URL(started.json().url).searchParams.get('state');
    const stranger = visitor(hostedWithProviders);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Elsewhere');
    const stolen = await stranger(
      'GET',
      `/api/sign-in-connections/microsoft/callback?code=code&state=${state}`,
    );
    assert.match(String(stolen.headers.location), /connection=failed/);
    // The state was used up by that attempt.
    const replayed = await owner(
      'GET',
      `/api/sign-in-connections/microsoft/callback?code=code&state=${state}`,
    );
    assert.match(String(replayed.headers.location), /connection=failed/);

    assert.equal(
      (await connect(owner, 'microsoft', 'error=access_denied&state=unknown')).connection,
      'failed',
    );
    const again = await owner('POST', '/api/sign-in-connections/microsoft');
    const cancelled = await owner(
      'GET',
      `/api/sign-in-connections/microsoft/callback?error=access_denied&state=${new URL(again.json().url).searchParams.get('state')}`,
    );
    assert.match(String(cancelled.headers.location), /connection=cancelled/);
    assert.deepEqual((await owner('GET', '/api/sign-in-connections')).json(), []);
  });

  test('disconnecting gives the domains back to passwords', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    await connectContoso(owner);
    assert.equal(await method(hostedWithProviders, 'Someone@Contoso.com'), 'microsoft');

    assert.equal((await owner('DELETE', '/api/sign-in-connections/microsoft')).statusCode, 204);
    assert.equal(await method(hostedWithProviders, 'someone@contoso.com'), null);
  });
});

describe('signing in at a claimed domain', () => {
  /**
   * A self-hosted install where the owner has invited and admitted
   * member@contoso.com with a password, then connected Contoso's tenant.
   */
  async function contosoMember() {
    const { owner } = await organisationWithInvitation(selfHostedWithProviders, 'member@contoso.com');
    const invitations = (await owner('GET', '/api/auth/organization/list-invitations')).json();
    const member = visitor(selfHostedWithProviders);
    await signUp(member, 'member@contoso.com', { invitationId: invitations[0].id });
    await member('POST', '/api/auth/organization/accept-invitation', {
      invitationId: invitations[0].id,
    });
    await connectContoso(owner);
    return { owner };
  }

  test('the sign-in page is told which provider to send each address to', async () => {
    await contosoMember();
    assert.equal(await method(selfHostedWithProviders, 'member@contoso.com'), 'microsoft');
    assert.equal(await method(selfHostedWithProviders, 'owner@example.com'), null);
    const invalid = await visitor(selfHostedWithProviders)('POST', '/api/sign-in/method', {
      email: 'not an address',
    });
    assert.equal(invalid.statusCode, 400);
  });

  test('passwords stop working for addresses at the domain', async () => {
    await contosoMember();
    const call = visitor(selfHostedWithProviders);
    const refused = await passwordSignIn(call, 'member@contoso.com');
    assert.equal(refused.statusCode, 403);
    assert.match(refused.json().message, /sign in with Microsoft/);
    assert.equal((await passwordSignIn(call, 'owner@example.com')).statusCode, 200);
  });

  test('an existing member signs in with Microsoft and keeps their account', async () => {
    await contosoMember();
    const call = visitor(selfHostedWithProviders);
    signingInAs('member@contoso.com', CONTOSO);
    // No email is set up here, so nothing was ever verified: connecting the
    // tenant is what lets this reach the existing account.
    assert.equal(await continueWith(call, 'microsoft'), '/sign-in');
    assert.equal(await signedInAs(call), 'member@contoso.com');
    const [row] = await db.execute(sql`select count(*)::int as count from users`);
    assert.equal(row!.count, 2);
  });

  test('another tenant cannot sign in as someone at the domain', async () => {
    await contosoMember();
    const call = visitor(selfHostedWithProviders);
    signingInAs('member@contoso.com', FABRIKAM);
    assert.equal(
      await continueWith(call, 'microsoft'),
      '/sign-in?provider=microsoft&error=account_not_linked',
    );
    assert.equal(await signedInAs(call), undefined);
  });

  test('nor can a Google account with the same address', async () => {
    await contosoMember();
    const call = visitor(selfHostedWithProviders);
    signingInAs('member@contoso.com');
    assert.equal(
      await continueWith(call, 'google'),
      '/sign-in?provider=google&error=account_not_linked',
    );
    assert.equal(await signedInAs(call), undefined);
  });

  test('nobody at the domain gets an account without an invitation', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    await connectContoso(owner);

    // Even on a hosted service where anyone can sign up.
    const call = visitor(hostedWithProviders);
    signingInAs('new@contoso.com', CONTOSO);
    const next = await continueWith(call, 'microsoft', { signUp: true });
    assert.match(next, /^\/sign-in\?provider=microsoft&error=signup_disabled/);
    assert.equal(await signedInAs(call), undefined);
    assert.equal((await signUp(call, 'new@contoso.com')).statusCode, 403);
  });

  test('someone invited at the domain creates their account with Microsoft', async () => {
    const { owner } = await contosoMember();
    const invitation = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'new@contoso.com',
        role: 'member',
      })
    ).json();

    const call = visitor(selfHostedWithProviders);
    // Not with a password, even holding the invitation.
    assert.equal(
      (await signUp(call, 'new@contoso.com', { invitationId: invitation.id })).statusCode,
      403,
    );
    signingInAs('new@contoso.com', CONTOSO);
    const back = `/invitations/${invitation.id}`;
    assert.equal(await continueWith(call, 'microsoft', { signUp: true, callbackURL: back }), back);
    assert.equal(await signedInAs(call), 'new@contoso.com');
    const accepted = await call('POST', '/api/auth/organization/accept-invitation', {
      invitationId: invitation.id,
    });
    assert.equal(accepted.statusCode, 200);
  });

  test('if the instance stops offering the provider, the domain goes back to passwords', async () => {
    await contosoMember();
    // `hosted` shares the database but has no Microsoft app.
    assert.equal(await method(hosted, 'member@contoso.com'), null);
    assert.equal((await passwordSignIn(visitor(hosted), 'member@contoso.com')).statusCode, 200);
  });
});

describe('importing people from the directory', () => {
  /**
   * Starts an import as `call` and comes back from the provider. Returns how
   * the Team page is told it went.
   */
  async function fetchPeople(call: Visitor, provider: 'microsoft' | 'google') {
    const started = await call('POST', `/api/sign-in-connections/${provider}/import`);
    assert.equal(started.statusCode, 200, started.body);
    const state = new URL(started.json().url).searchParams.get('state');
    const back = await call(
      'GET',
      `/api/sign-in-connections/${provider}/callback?code=code&state=${state}`,
    );
    assert.equal(back.statusCode, 302, back.body);
    const location = new URL(String(back.headers.location), 'http://x');
    assert.equal(location.pathname, '/team');
    return Object.fromEntries(location.searchParams);
  }

  /** A self-hosted install whose owner has connected Contoso; member@contoso.com is a member. */
  async function connectedContoso() {
    const { owner } = await organisationWithInvitation(
      selfHostedWithProviders,
      'member@contoso.com',
    );
    const [invitation] = (await owner('GET', '/api/auth/organization/list-invitations')).json();
    const member = visitor(selfHostedWithProviders);
    await signUp(member, 'member@contoso.com', { invitationId: invitation.id });
    await member('POST', '/api/auth/organization/accept-invitation', {
      invitationId: invitation.id,
    });
    await connectContoso(owner);
    return { owner };
  }

  const emails = async (call: Visitor) =>
    (await listMembers(call)).map((member) => member.user.email).sort();

  test('an admin lists the people at the connected domains and adds those they choose', async () => {
    const { owner } = await connectedContoso();
    signingInAs('it@contoso.com', CONTOSO);
    const { import: id } = await fetchPeople(owner, 'microsoft');

    // Not the disabled account, the guest, the one without a mailbox, or
    // anyone at a domain the organisation has not connected.
    assert.deepEqual((await owner('GET', `/api/directory-imports/${id}`)).json(), {
      provider: 'microsoft',
      people: [
        { name: 'Ada Lovelace', email: 'ada@contoso.com', member: false },
        { name: 'Cal Upper', email: 'cal@contoso.com', member: false },
        { name: 'Member Already', email: 'member@contoso.com', member: true },
      ],
    });

    const imported = await owner('POST', `/api/directory-imports/${id}`, {
      emails: ['ada@contoso.com', 'cal@contoso.com', 'member@contoso.com'],
    });
    assert.deepEqual(imported.json(), { added: 2 });
    assert.deepEqual(await emails(owner), [
      'ada@contoso.com',
      'cal@contoso.com',
      'member@contoso.com',
      'owner@example.com',
    ]);
    // The list is used up.
    assert.equal((await owner('GET', `/api/directory-imports/${id}`)).statusCode, 404);

    // Ada has no password, and signs in with Microsoft straight into the organisation.
    const ada = visitor(selfHostedWithProviders);
    signingInAs('ada@contoso.com', CONTOSO);
    assert.equal(await continueWith(ada, 'microsoft'), '/sign-in');
    assert.equal(await signedInAs(ada), 'ada@contoso.com');
    assert.ok(await activeOrganisation(ada));
  });

  test('someone with an account elsewhere keeps it and joins', async () => {
    const elsewhere = visitor(hostedWithProviders);
    await signUp(elsewhere, 'ada@contoso.com');
    await createOrganisation(elsewhere, 'Side project');

    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Contoso');
    await connectContoso(owner);
    signingInAs('it@contoso.com', CONTOSO);
    const { import: id } = await fetchPeople(owner, 'microsoft');
    await owner('POST', `/api/directory-imports/${id}`, { emails: ['ada@contoso.com'] });

    assert.deepEqual(await emails(owner), ['ada@contoso.com', 'owner@example.com']);
    const [row] = await db.execute(
      sql`select count(*)::int as count from users where email = 'ada@contoso.com'`,
    );
    assert.equal(row!.count, 1);
  });

  test('only from the connected tenant, and only by its administrators', async () => {
    const { owner } = await connectedContoso();
    signingInAs('it@fabrikam.com', FABRIKAM);
    assert.deepEqual(await fetchPeople(owner, 'microsoft'), {
      'import-error': 'wrong_tenant',
      provider: 'microsoft',
    });
    signingInAs('someone@contoso.com', CONTOSO);
    pretend.roles = [HELPDESK_ADMINISTRATOR];
    assert.deepEqual(await fetchPeople(owner, 'microsoft'), {
      'import-error': 'not_admin',
      provider: 'microsoft',
    });
  });

  test('nothing can be imported before connecting, or by a member', async () => {
    const { owner, member } = await organisationWithMember(selfHostedWithProviders);
    const before = await owner('POST', '/api/sign-in-connections/microsoft/import');
    assert.equal(before.statusCode, 404);
    const asMember = await member('POST', '/api/sign-in-connections/microsoft/import');
    assert.equal(asMember.statusCode, 403);
  });

  test('a list only works for the admin who fetched it, and only for people on it', async () => {
    const { owner } = await connectedContoso();
    signingInAs('it@contoso.com', CONTOSO);
    const { import: id } = await fetchPeople(owner, 'microsoft');

    const other = visitor(hostedWithProviders);
    await signUp(other, 'other@example.com');
    await createOrganisation(other, 'Other');
    assert.equal((await other('GET', `/api/directory-imports/${id}`)).statusCode, 404);
    const stolen = await other('POST', `/api/directory-imports/${id}`, {
      emails: ['ada@contoso.com'],
    });
    assert.equal(stolen.statusCode, 404);

    const offList = await owner('POST', `/api/directory-imports/${id}`, {
      emails: ['fiona@fabrikam.com'],
    });
    assert.equal(offList.statusCode, 400);
    const fiona = await db.execute(sql`select 1 from users where email = 'fiona@fabrikam.com'`);
    assert.equal(fiona.length, 0);
  });

  test('a Google Workspace administrator imports its active people', async () => {
    const owner = visitor(hostedWithProviders);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    signingInAs('it@acme.com');
    pretend.workspace = {
      id: 'C0acme',
      name: 'Acme Ltd',
      domains: [
        {
          domainName: 'acme.com',
          verified: true,
          domainAliases: [{ domainAliasName: 'acme.co.uk', verified: true }],
        },
      ],
    };
    assert.equal((await connect(owner, 'google')).connection, 'connected');

    const { import: id } = await fetchPeople(owner, 'google');
    assert.deepEqual((await owner('GET', `/api/directory-imports/${id}`)).json().people, [
      { name: 'Alan Turing', email: 'alan@acme.co.uk', member: false },
      { name: 'Grace Hopper', email: 'grace@acme.com', member: false },
    ]);
  });
});
