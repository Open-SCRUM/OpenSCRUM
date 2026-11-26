import {
  ConfidentialClientApplication,
  CryptoProvider,
  InteractionRequiredAuthError,
  ServerError,
  type INetworkModule,
  type NetworkRequestOptions,
  type NetworkResponse,
} from '@azure/msal-node';
import { trackerApp } from '../instance-settings.ts';
import { TrackerError } from './tracker.ts';
import type { OAuthTokens } from './oauth.ts';

// Azure DevOps is connected by signing in with Microsoft Entra ID, through the
// same app registration people sign in to OpenSCRUM with, with @azure/msal-node.
// MSAL keeps a refresh token inside its token cache rather than handing it
// out, so the cache (serialised) is what the connection keeps as its refresh
// token, encrypted, and a new access token is had from it.

/** Azure DevOps, as Microsoft Entra ID knows it: everything the person can do there, which is what its API takes. */
export const AZURE_DEVOPS_SCOPE = '499b84ac-1321-427f-aa17-267ca6975798/.default';

/** Work and school accounts from any tenant, as people sign in to OpenSCRUM with. */
const AUTHORITY = 'https://login.microsoftonline.com/organizations';

/** Sends MSAL's requests through `fetch`, giving up after 15 seconds and never following a redirect. */
const fetchNetwork: INetworkModule = {
  sendGetRequestAsync: (url, options) => send(url, 'GET', options),
  sendPostRequestAsync: (url, options) => send(url, 'POST', options),
};

async function send<T>(url: string, method: string, options?: NetworkRequestOptions): Promise<NetworkResponse<T>> {
  const response = await fetch(url, {
    method,
    headers: options?.headers,
    body: options?.body,
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: (await response.json().catch(() => ({}))) as T,
  };
}

function client() {
  const app = trackerApp('azure');
  if (!app) throw new TrackerError('invalid', 'Azure DevOps cannot be connected this way here.');
  return new ConfidentialClientApplication({
    auth: { clientId: app.clientId, clientSecret: app.clientSecret, authority: AUTHORITY },
    system: { networkClient: fetchNetwork },
  });
}

/**
 * What an Entra failure means: a sign-in that no longer works (consent taken
 * back, the refresh token expired, the app's secret wrong) has to be made
 * again; anything else is Entra not answering just now.
 */
function failureOf(error: unknown): TrackerError {
  if (error instanceof TrackerError) return error;
  if (error instanceof InteractionRequiredAuthError) {
    return new TrackerError('rejected', 'Microsoft no longer accepts the Azure DevOps sign-in.');
  }
  if (error instanceof ServerError && !['server_error', 'temporarily_unavailable'].includes(error.errorCode)) {
    return new TrackerError('rejected', 'Microsoft no longer accepts the Azure DevOps sign-in.');
  }
  return new TrackerError('unavailable', 'Could not reach Microsoft to sign in to Azure DevOps.');
}

/** A proof key for one sign-in: the challenge goes to Microsoft, the verifier is kept until it comes back. */
export const azureProofKey = () => new CryptoProvider().generatePkceCodes();

/** Where to send someone to sign in with Microsoft and agree to OpenSCRUM using Azure DevOps as them. */
export async function azureAuthorizeUrl(state: string, redirectUri: string, challenge: string) {
  return client().getAuthCodeUrl({
    scopes: [AZURE_DEVOPS_SCOPE],
    redirectUri,
    state,
    prompt: 'select_account',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
  });
}

/** The tokens of a sign-in, with MSAL's cache, which holds the refresh token, as the refresh token. */
async function tokensOf(msal: ConfidentialClientApplication, result: { accessToken: string; expiresOn: Date | null }) {
  if (!result.accessToken) throw new TrackerError('rejected', 'Microsoft did not sign in to Azure DevOps.');
  return {
    accessToken: result.accessToken,
    refreshToken: msal.getTokenCache().serialize(),
    expiresAt: result.expiresOn ?? new Date(Date.now() + 60 * 60_000),
  } satisfies OAuthTokens;
}

/** Trades what Microsoft sent back to the callback for tokens. */
export async function azureExchangeCode(code: string, codeVerifier: string, redirectUri: string): Promise<OAuthTokens> {
  try {
    const msal = client();
    const result = await msal.acquireTokenByCode({ code, codeVerifier, redirectUri, scopes: [AZURE_DEVOPS_SCOPE] });
    return await tokensOf(msal, result);
  } catch (error) {
    throw failureOf(error);
  }
}

/** Gets a new access token from the cache a sign-in left, and the cache to keep from now on. */
export async function azureRefresh(cache: string): Promise<OAuthTokens> {
  try {
    const msal = client();
    msal.getTokenCache().deserialize(cache);
    const [account] = await msal.getTokenCache().getAllAccounts();
    if (!account) throw new TrackerError('rejected', 'Microsoft no longer accepts the Azure DevOps sign-in.');
    const result = await msal.acquireTokenSilent({ account, scopes: [AZURE_DEVOPS_SCOPE], forceRefresh: true });
    return await tokensOf(msal, result);
  } catch (error) {
    throw failureOf(error);
  }
}
