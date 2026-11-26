// The operator's GitHub App: how an organisation installs it on its GitHub
// account, how OpenSCRUM checks that the person coming back can reach the
// installation, and the access tokens it makes for each installation. Every
// request goes through Octokit, the official SDK.

import type { JiraSite } from '@openscrum/shared';
import { App } from 'octokit';
import { config } from '../config.ts';
import { githubAppSettings } from '../instance-settings.ts';
import { GitHubOctokit, isRateLimited } from './github.ts';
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

/**
 * What a failed request to GitHub as the app means: a 4xx says the
 * installation or its grant is gone, unless it is GitHub's rate limit.
 */
function failure(error: unknown) {
  if (isRateLimited(error)) {
    return new TrackerError('unavailable', 'GitHub is limiting how often OpenSCRUM can ask it. Try again in a few minutes.');
  }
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
 * The installations of the app that the person who signed in with `code`
 * may connect, each as the account it is installed on, and the ids of those
 * they can see but may not. GitHub's own word, rather than the installation
 * id in the address, which anyone could change.
 *
 * GitHub lists an installation to anyone who can read one of its
 * repositories, an outside collaborator included, while its token reaches
 * every repository in it. So only the account's own owner may connect it:
 * the person themselves for a personal account, an active admin of the
 * organisation for an organisation. (Reading the membership needs the app's
 * Members permission; without it nobody is found to be an admin.)
 */
export async function githubInstallations(code: string): Promise<{ owned: JiraSite[]; refused: string[] }> {
  const app = requireApp();
  try {
    const { authentication } = await app.oauth.createToken({ code });
    const user = new GitHubOctokit({ auth: authentication.token });
    const { data: me } = await user.request('GET /user');
    const installations = await user.paginate('GET /user/installations', { per_page: 100 });

    const ownsAccount = async (account: { id: number; login: string; type?: string }) => {
      if (account.type === 'User') return account.id === me.id;
      if (account.type !== 'Organization') return false;
      try {
        const { data } = await user.request('GET /user/memberships/orgs/{org}', { org: account.login });
        return data.state === 'active' && data.role === 'admin';
      } catch (error) {
        // Not a member, or the membership cannot be read: not an admin, then.
        const status = (error as { status?: unknown }).status;
        if (status === 403 || status === 404) return false;
        throw error;
      }
    };

    const owned: JiraSite[] = [];
    const refused: string[] = [];
    for (const installation of installations) {
      const account = installation.account;
      // An enterprise's installation has no login, and no owner to check here.
      if (!account || !('login' in account) || !(await ownsAccount(account))) {
        refused.push(String(installation.id));
        continue;
      }
      owned.push({
        id: String(installation.id),
        name: account.login,
        url: account.html_url ?? `https://github.com/${account.login}`,
      });
    }
    return { owned, refused };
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
