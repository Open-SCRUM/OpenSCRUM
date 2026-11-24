import { admin, type admin_directory_v1 } from '@googleapis/admin';
import type { DirectoryPerson } from '@openscrum/shared';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import type { ProviderApp } from '../auth.ts';
import type { Directory, Purpose } from './directory.ts';

// Reading a Workspace's domains and details through the Admin SDK only works
// for its administrators, which is what makes it a check that they are one.
// Reading its users is only asked for when importing.
const scopes = (purpose: Purpose) => [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/admin.directory.domain.readonly',
  'https://www.googleapis.com/auth/admin.directory.customer.readonly',
  ...(purpose === 'import' ? ['https://www.googleapis.com/auth/admin.directory.user.readonly'] : []),
];

/** A Google Workspace, read with the Admin SDK by one of its administrators. */
export function googleDirectory({ clientId, clientSecret }: ProviderApp): Directory {
  const client = (redirectUri: string) =>
    new OAuth2Client({
      clientId,
      clientSecret,
      redirectUri,
      // Node's own fetch, like every other request OpenSCRUM makes, rather
      // than the node-fetch package Google's libraries fall back to. The Admin
      // SDK requests go through this client too.
      transporterOptions: { fetchImplementation: (input, init) => fetch(input, init) },
    });

  return {
    async start({ state, redirectUri, purpose }) {
      const oauth = client(redirectUri);
      const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
      const url = oauth.generateAuthUrl({
        scope: scopes(purpose),
        state,
        prompt: 'select_account',
        code_challenge: codeChallenge,
        code_challenge_method: CodeChallengeMethod.S256,
      });
      return { url, codeVerifier };
    },

    async readTenant({ code, codeVerifier, redirectUri, purpose }) {
      const oauth = client(redirectUri);
      const { tokens } = await oauth.getToken({ code, codeVerifier });
      oauth.setCredentials(tokens);
      const directory = admin({ version: 'directory_v1', auth: oauth });

      try {
        const [{ data: customer }, { data: list }] = await Promise.all([
          directory.customers.get({ customerKey: 'my_customer' }),
          directory.domains.list({ customer: 'my_customer' }),
        ]);
        const domains = (list.domains ?? []).flatMap((domain) => [
          ...(domain.verified && domain.domainName ? [domain.domainName] : []),
          ...(domain.domainAliases ?? []).flatMap((alias) =>
            alias.verified && alias.domainAliasName ? [alias.domainAliasName] : [],
          ),
        ]);
        return {
          tenantId: customer.id!,
          label: customer.postalAddress?.organizationName || customer.customerDomain || customer.id!,
          domains,
          isAdmin: true,
          ...(purpose === 'import' && { people: await listPeople(directory) }),
        };
      } catch (error) {
        // Google refuses these requests from anyone who is not an
        // administrator, including personal Google accounts.
        if ((error as { status?: number }).status === 403) {
          return { tenantId: '', label: '', domains: [], isAdmin: false };
        }
        throw error;
      }
    },
  };
}

/** Everyone in the Workspace who is not suspended or archived. */
async function listPeople(directory: admin_directory_v1.Admin): Promise<DirectoryPerson[]> {
  const people: DirectoryPerson[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await directory.users.list({
      customer: 'my_customer',
      maxResults: 500,
      ...(pageToken && { pageToken }),
    });
    for (const user of data.users ?? []) {
      if (user.suspended || user.archived || !user.primaryEmail) continue;
      people.push({ name: user.name?.fullName || user.primaryEmail, email: user.primaryEmail });
    }
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);
  return people;
}
