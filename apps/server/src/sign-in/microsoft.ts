import {
  ConfidentialClientApplication,
  CryptoProvider,
  type INetworkModule,
  type NetworkRequestOptions,
  type NetworkResponse,
} from '@azure/msal-node';
import { Client } from '@microsoft/microsoft-graph-client';
import type { DirectoryRole, Organization, User } from '@microsoft/microsoft-graph-types';
import type { DirectoryPerson } from '@openscrum/shared';
import type { ProviderApp } from '../auth.ts';
import type { Directory, Purpose } from './directory.ts';

/**
 * The Microsoft Entra built-in roles (by role template ID) whose holders can
 * connect their tenant: those who run it, or manage its apps and sign-in.
 */
const ADMIN_ROLES = new Set([
  '62e90394-69f5-4237-9190-012177145e10', // Global Administrator
  'e8611ab8-c189-46e8-94e1-60213ab1f814', // Privileged Role Administrator
  '9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3', // Application Administrator
  '158c047a-c907-4556-b7ef-446551a6b5f7', // Cloud Application Administrator
]);

// User.Read is enough for the tenant's verified domains. Reading which roles
// someone holds needs RoleManagement.Read.Directory, and reading everyone in
// the tenant (only when importing) needs User.Read.All. Only an administrator
// can consent to either.
const scopes = (purpose: Purpose) => [
  'User.Read',
  'RoleManagement.Read.Directory',
  ...(purpose === 'import' ? ['User.Read.All'] : []),
];

/** Sends MSAL's requests through `fetch`, like every other request OpenSCRUM makes. */
const fetchNetwork: INetworkModule = {
  sendGetRequestAsync: (url, options) => send(url, 'GET', options),
  sendPostRequestAsync: (url, options) => send(url, 'POST', options),
};

async function send<T>(
  url: string,
  method: string,
  options?: NetworkRequestOptions,
): Promise<NetworkResponse<T>> {
  const response = await fetch(url, { method, headers: options?.headers, body: options?.body });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: (await response.json().catch(() => ({}))) as T,
  };
}

/** A Microsoft Entra tenant, read with Microsoft Graph by one of its administrators. */
export function microsoftDirectory({ clientId, clientSecret }: ProviderApp): Directory {
  const msal = new ConfidentialClientApplication({
    // Work and school accounts from any tenant.
    auth: { clientId, clientSecret, authority: 'https://login.microsoftonline.com/organizations' },
    system: { networkClient: fetchNetwork },
  });
  const crypto = new CryptoProvider();

  return {
    async start({ state, redirectUri, purpose }) {
      const { verifier, challenge } = await crypto.generatePkceCodes();
      const url = await msal.getAuthCodeUrl({
        scopes: scopes(purpose),
        redirectUri,
        state,
        prompt: 'select_account',
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
      });
      return { url, codeVerifier: verifier };
    },

    async readTenant({ code, codeVerifier, redirectUri, purpose }) {
      const result = await msal.acquireTokenByCode({
        code,
        codeVerifier,
        redirectUri,
        scopes: scopes(purpose),
      });
      // The token is only needed for the requests below, so it is not kept.
      if (result.account) await msal.getTokenCache().removeAccount(result.account);

      const graph = Client.init({ authProvider: (done) => done(null, result.accessToken) });
      const organisations: { value: Organization[] } = await graph
        .api('/organization')
        .select('id,displayName,verifiedDomains')
        .get();
      const roles: { value: DirectoryRole[] } = await graph
        .api('/me/transitiveMemberOf/microsoft.graph.directoryRole')
        .header('ConsistencyLevel', 'eventual')
        .query({ $count: 'true' })
        .select('roleTemplateId')
        .get();

      const [organisation] = organisations.value;
      const isAdmin = roles.value.some((role) => ADMIN_ROLES.has(role.roleTemplateId ?? ''));
      return {
        tenantId: result.tenantId,
        label: organisation?.displayName ?? result.tenantId,
        domains: (organisation?.verifiedDomains ?? []).flatMap((domain) =>
          domain.name ? [domain.name] : [],
        ),
        isAdmin,
        ...(purpose === 'import' && isAdmin && { people: await listPeople(graph) }),
      };
    },
  };
}

/**
 * Everyone in the tenant who can sign in and has an email address, leaving
 * out guests from other organisations.
 */
async function listPeople(graph: Client): Promise<DirectoryPerson[]> {
  const people: DirectoryPerson[] = [];
  let page: { value: User[]; '@odata.nextLink'?: string } = await graph
    .api('/users')
    .select('displayName,mail,accountEnabled,userType')
    .top(999)
    .get();
  for (;;) {
    for (const user of page.value) {
      if (user.accountEnabled === false || user.userType === 'Guest' || !user.mail) continue;
      people.push({ name: user.displayName || user.mail, email: user.mail });
    }
    const next = page['@odata.nextLink'];
    if (!next) return people;
    page = await graph.api(next).get();
  }
}
