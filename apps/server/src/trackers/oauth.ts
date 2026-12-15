import type { JiraSite, TrackerProvider } from '@openscrum/shared';
import { trackerNames } from '@openscrum/shared';
import {
  exchangeAuthorizationCode,
  generateAuthorizationUrl,
  getAccessibleResources,
  isOAuthError,
  refreshOAuth2Token,
} from 'jira.js/core';
import { config } from '../config.ts';
import { gitlabOAuthBaseUrl, trackerApp } from '../instance-settings.ts';
import { AZURE_DEVOPS_SCOPE, azureRefresh } from './azure-devops-oauth.ts';
import { githubSignInUrl, revokeInstallationToken } from './github-app.ts';
import { assertGitLabUrlAllowed } from './gitlab.ts';
import { TrackerError } from './tracker.ts';

/**
 * What OpenSCRUM asks each tracker for when someone connects it with OAuth.
 * This is the one place the scopes are listed. Reading is always asked for;
 * the write scopes are only added when an admin connects so that agreed
 * estimates can be sent back (OPE-10).
 */
const SCOPES: Record<TrackerProvider, string[]> = {
  linear: ['read'],
  jira: ['read:jira-work', 'offline_access'],
  // A GitHub App has no scopes: its permissions are set when it is registered.
  github: [],
  // Azure DevOps has one: acting as the person, with what they can do there.
  azure: [AZURE_DEVOPS_SCOPE],
  // GitLab: read_api for reading issues; `api` replaces it when write access is requested.
  gitlab: ['read_api'],
};

/**
 * The Confluence scopes, asked for with Jira's write scopes so that meeting
 * summaries can be published to Confluence on the same site (OPE-95): reading
 * spaces and what the account may do in them, and reading and writing pages.
 * A connection made before they were asked for has to be made again.
 */
export const CONFLUENCE_SCOPES = ['read:space:confluence', 'read:page:confluence', 'write:page:confluence'];

/** The extra scopes that let OpenSCRUM change an issue: Linear `write`, Jira `write:jira-work`, GitLab `api`. */
const WRITE_SCOPES: Record<TrackerProvider, string[]> = {
  linear: ['write'],
  // Matching an action item's owner to a Jira user by email address needs to read users.
  jira: ['write:jira-work', 'read:jira-user', ...CONFLUENCE_SCOPES],
  github: [],
  azure: [],
  gitlab: ['api'],
};

/** The scopes to ask for, with or without the access to change issues. */
export const scopesFor = (provider: TrackerProvider, write: boolean) =>
  provider === 'gitlab' && write
    ? [...WRITE_SCOPES.gitlab]
    : [...SCOPES[provider], ...(write ? WRITE_SCOPES[provider] : [])];

/** An access token, and what is needed to get the next one. */
export type OAuthTokens = {
  accessToken: string;
  refreshToken: string | null;
  /** When the access token stops working, or null if it never does. */
  expiresAt: Date | null;
};

/** The OAuth app the operator registered with a tracker, or undefined if they have not. */
export const trackerOAuthApp = (provider: TrackerProvider) => trackerApp(provider);

/** Where the tracker sends people back to after they have agreed. */
export const trackerRedirectUri = (provider: TrackerProvider) =>
  `${config.PUBLIC_URL}/api/trackers/${provider}/oauth/callback`;

/** Give up on the tracker's token service after 15 seconds, and never follow it elsewhere. */
const guarded = (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(15_000), redirect: 'error' });

/**
 * What a failed call to the tracker's token service means: a 400 or 401 says
 * the grant (or the app's secret) is no good, anything else that the service
 * could not be used right now.
 */
const failureFor = (provider: TrackerProvider, status?: number) =>
  status === 400 || status === 401
    ? new TrackerError('rejected', `${trackerNames[provider]} did not accept the connection.`)
    : new TrackerError('unavailable', `Could not reach ${trackerNames[provider]}.`);

const tokenFailure = (provider: TrackerProvider, error: unknown) =>
  failureFor(provider, isOAuthError(error) ? error.status : undefined);

// Linear has no SDK for the OAuth endpoints (its OAuth module is only for
// DPoP), so those few calls are made directly. The issues themselves are
// always read through @linear/sdk.
const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token';
const LINEAR_REVOKE_URL = 'https://api.linear.app/oauth/revoke';

async function linearTokens(params: Record<string, string>): Promise<OAuthTokens> {
  const app = trackerOAuthApp('linear')!;
  let response: Response;
  try {
    response = await guarded(LINEAR_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...params,
        client_id: app.clientId,
        client_secret: app.clientSecret,
      }),
    });
  } catch {
    throw failureFor('linear');
  }
  if (!response.ok) throw failureFor('linear', response.status);
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!body.access_token) throw failureFor('linear');
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: body.expires_in ? new Date(Date.now() + body.expires_in * 1000) : null,
  };
}

async function gitlabTokens(params: Record<string, string>, baseUrl = gitlabOAuthBaseUrl()): Promise<OAuthTokens> {
  const app = trackerOAuthApp('gitlab')!;
  const safeBase = await assertGitLabUrlAllowed(baseUrl);
  let response: Response;
  try {
    response = await guarded(`${safeBase}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...params,
        client_id: app.clientId,
        client_secret: app.clientSecret,
      }),
    });
  } catch {
    throw failureFor('gitlab');
  }
  if (!response.ok) throw failureFor('gitlab', response.status);
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!body.access_token) throw failureFor('gitlab');
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: body.expires_in ? new Date(Date.now() + body.expires_in * 1000) : null,
  };
}

/** The address to send someone to, to agree to OpenSCRUM reading their tracker (and, with `write`, changing issues). */
export function authorizeUrl(provider: TrackerProvider, state: string, write = false): string {
  // GitHub: signing in to the app, which shows the installations the admin
  // owns. Where it is installed on none, the callback sends them to install it.
  if (provider === 'github') return githubSignInUrl(state);
  const { clientId } = trackerOAuthApp(provider)!;
  const redirectUri = trackerRedirectUri(provider);
  if (provider === 'jira') {
    return generateAuthorizationUrl({ clientId, scopes: scopesFor('jira', write), redirectUri, state });
  }
  if (provider === 'gitlab') {
    return `${gitlabOAuthBaseUrl()}/oauth/authorize?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopesFor('gitlab', write).join(' '),
      state,
    })}`;
  }
  return `https://linear.app/oauth/authorize?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopesFor('linear', write).join(','),
    state,
    prompt: 'consent',
  })}`;
}

const fromAtlassian = (tokens: Awaited<ReturnType<typeof exchangeAuthorizationCode>>): OAuthTokens => ({
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken ?? null,
  expiresAt: new Date(Date.now() + tokens.expiresIn * 1000),
});

/** Trades what the tracker sent back to the callback for tokens. */
export async function exchangeCode(provider: TrackerProvider, code: string, siteUrl?: string): Promise<OAuthTokens> {
  const redirectUri = trackerRedirectUri(provider);
  if (provider === 'linear') {
    return linearTokens({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  }
  if (provider === 'gitlab') {
    return gitlabTokens({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }, siteUrl);
  }
  try {
    return fromAtlassian(
      await exchangeAuthorizationCode({ ...trackerOAuthApp('jira')!, code, redirectUri, fetch: guarded }),
    );
  } catch (error) {
    throw tokenFailure(provider, error);
  }
}

/**
 * Gets a new access token. Atlassian and GitLab replace the refresh token each
 * time, and Linear may, so the tokens returned are the ones to keep.
 */
export async function refreshTokens(provider: TrackerProvider, refreshToken: string, siteUrl?: string): Promise<OAuthTokens> {
  // Azure DevOps: the "refresh token" is the MSAL token cache that holds it.
  if (provider === 'azure') return azureRefresh(refreshToken);
  if (provider === 'linear') {
    const tokens = await linearTokens({ grant_type: 'refresh_token', refresh_token: refreshToken });
    return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
  }
  if (provider === 'gitlab') {
    const tokens = await gitlabTokens(
      { grant_type: 'refresh_token', refresh_token: refreshToken, redirect_uri: trackerRedirectUri('gitlab') },
      siteUrl,
    );
    return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
  }
  try {
    const tokens = fromAtlassian(
      await refreshOAuth2Token({ ...trackerOAuthApp('jira')!, refreshToken, fetch: guarded }),
    );
    return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
  } catch (error) {
    throw tokenFailure(provider, error);
  }
}

/** The Jira Cloud sites these tokens can reach. */
export async function jiraSites(accessToken: string): Promise<JiraSite[]> {
  try {
    const resources = await getAccessibleResources(accessToken, guarded);
    return resources.map(({ id, name, url }) => ({ id, name, url }));
  } catch (error) {
    throw tokenFailure('jira', error);
  }
}

/**
 * Whether what Atlassian says a grant reaches includes every Confluence scope
 * for the site with this cloud id. A site can be listed once for each product,
 * each with its own scopes, so all of its entries count together.
 */
export function hasConfluenceScopes(resources: readonly { id: string; scopes: readonly string[] }[], cloudId: string) {
  const granted = new Set(resources.filter((resource) => resource.id === cloudId).flatMap((resource) => resource.scopes));
  return CONFLUENCE_SCOPES.every((scope) => granted.has(scope));
}

/** Whether an Atlassian access token was granted the Confluence scopes for the site with this cloud id. */
export async function confluenceGranted(accessToken: string, cloudId: string): Promise<boolean> {
  try {
    return hasConfluenceScopes(await getAccessibleResources(accessToken, guarded), cloudId);
  } catch (error) {
    throw tokenFailure('jira', error);
  }
}

/**
 * Takes back the access OpenSCRUM was given, where the tracker allows it.
 * Linear does, and GitHub for an installation's token. Atlassian has no way
 * to revoke a grant from outside: it is removed by the person, under Connected
 * apps in their Atlassian account; Microsoft's, for Azure DevOps, under My
 * apps in their Microsoft account. Never throws: if the grant cannot be
 * revoked it expires or is removed there.
 */
export async function revokeGrant(
  provider: TrackerProvider,
  tokens: { accessToken: string; refreshToken: string | null; siteUrl?: string | null },
) {
  if (provider === 'github') return revokeInstallationToken(tokens.accessToken);
  if (provider === 'gitlab') {
    const app = trackerOAuthApp('gitlab');
    if (!app) return;
    try {
      const safeBase = await assertGitLabUrlAllowed(tokens.siteUrl ?? gitlabOAuthBaseUrl());
      await guarded(`${safeBase}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: app.clientId,
          client_secret: app.clientSecret,
          token: tokens.refreshToken ?? tokens.accessToken,
        }),
      });
    } catch {
      // Nothing more can be done about it from here.
    }
    return;
  }
  if (provider !== 'linear') return;
  try {
    await guarded(LINEAR_REVOKE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token: tokens.refreshToken ?? tokens.accessToken }),
    });
  } catch {
    // Nothing more can be done about it from here.
  }
}
