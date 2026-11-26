// The operator's GitHub App: how an organisation installs it on its GitHub
// account, how OpenSCRUM checks that the person coming back can reach the
// installation, and the access tokens it makes for each installation. Every
// request goes through Octokit, the official SDK.

import type { JiraSite } from '@openscrum/shared';
import { App } from 'octokit';
import { config } from '../config.ts';
import { githubAppSettings } from '../instance-settings.ts';
import { GitHubOctokit } from './github.ts';
import { TrackerError } from './tracker.ts';

/** Where GitHub sends people back to, after installing the app or signing in to it. Also the app's setup URL. */
const callbackUrl = () => `${config.PUBLIC_URL}/api/trackers/github/oauth/callback`;

/** The instance's GitHub App, or undefined until every part of it is set. */
function githubApp() {
  const settings = githubAppSettings();
  if (!settings) return undefined;
  return new App({
    appId: settings.appId,
    privateKey: settings.privateKey,
    oauth: { clientId: settings.clientId, clientSecret: settings.clientSecret },
    Octokit: GitHubOctokit,
  });
}

/** The app, which the operator may have removed since a connection was made with it. */
function requireApp() {
  const app = githubApp();
  if (!app) throw new TrackerError('rejected', 'GitHub cannot be connected this way here any more.');
  return app;
}

/** What a failed request to GitHub as the app means: 401, 403 and 404 say the installation or its grant is gone. */
function failure(error: unknown) {
  const status = (error as { status?: unknown }).status;
  if (error instanceof Error && error.name === 'HttpError' && typeof status === 'number' && status >= 400 && status < 500) {
    return new TrackerError('rejected', 'GitHub did not accept the connection.');
  }
  return new TrackerError('unavailable', 'Could not reach GitHub.');
}

/**
 * The address to send an admin to: GitHub's page for installing the app,
 * where they choose the organisation (or their own account) and which of its
 * repositories OpenSCRUM may see. GitHub hands the state back afterwards.
 */
export function githubInstallUrl(state: string) {
  const { slug } = githubAppSettings()!;
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?${new URLSearchParams({ state })}`;
}

/**
 * The address to send an admin to when GitHub did not have them sign in
 * while installing (the app is not set to ask for that): signing in to the
 * app is what proves which installations they can reach.
 */
export function githubSignInUrl(state: string) {
  return requireApp().oauth.getWebFlowAuthorizationUrl({ state, redirectUrl: callbackUrl() }).url;
}

/**
 * The installations of the app that the person who signed in with `code` can
 * reach, each as the account it is installed on. GitHub's own word, rather
 * than the installation id in the address, which anyone could change.
 */
export async function githubInstallations(code: string): Promise<JiraSite[]> {
  const app = requireApp();
  try {
    const { authentication } = await app.oauth.createToken({ code });
    const user = new GitHubOctokit({ auth: authentication.token });
    const installations = await user.paginate('GET /user/installations', { per_page: 100 });
    return installations.flatMap((installation) => {
      const account = installation.account;
      if (!account) return [];
      const login = 'login' in account ? account.login : account.slug;
      return [{ id: String(installation.id), name: login, url: account.html_url ?? `https://github.com/${login}` }];
    });
  } catch (error) {
    throw failure(error);
  }
}

/** A new access token for an installation, which lasts an hour. */
export async function installationToken(installationId: string) {
  const app = requireApp();
  try {
    const { data } = await app.octokit.request('POST /app/installations/{installation_id}/access_tokens', {
      installation_id: Number(installationId),
    });
    return { accessToken: data.token, refreshToken: null, expiresAt: new Date(data.expires_at) };
  } catch (error) {
    throw failure(error);
  }
}

/**
 * Stops an installation's access token working. The app stays installed: it
 * is removed on GitHub, under the account's Installed GitHub Apps, as other
 * organisations may share the installation. Never throws.
 */
export async function revokeInstallationToken(token: string) {
  try {
    await new GitHubOctokit({ auth: token }).request('DELETE /installation/token');
  } catch {
    // It runs out within the hour anyway.
  }
}
