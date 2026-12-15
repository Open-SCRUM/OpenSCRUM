# External apps, SSO & bots

Everything on this page is **optional**. OpenSCRUM runs out of the box with email/password sign-in, token-based issue tracker connections, and incoming-webhook chat notifications.

Register any of the apps below when you want one-click **SSO sign-in**, **Connect with …** OAuth buttons for trackers/Notion, or **two-way Slack and Microsoft Teams bots**. Every setting can be entered either in `.env` or live in the app under **Instance settings** (without restarting).

::: tip Redirect URLs at a glance
All callback URLs below are built from your [`PUBLIC_URL`](./configuration#public-url) (e.g. `https://scrum.example.com`) and are also shown ready to copy on the **Instance settings** page.
:::

## Sign-in providers (SSO) {#sign-in-providers}

Let people sign in with Microsoft Entra ID, Google Workspace, or any OpenID Connect (OIDC) provider alongside (or instead of) passwords. Once enabled, owners and admins can also [connect their organisation's Microsoft Entra ID or Google Workspace](/features/accounts-and-organisations#signing-in-through-your-organisation).

| Provider | Sign-in callback | Organisation-connection callback |
|---|---|---|
| **Microsoft Entra ID** | `PUBLIC_URL/api/auth/callback/microsoft` | `PUBLIC_URL/api/sign-in-connections/microsoft/callback` |
| **Google** | `PUBLIC_URL/api/auth/callback/google` | `PUBLIC_URL/api/sign-in-connections/google/callback` |
| **OpenID Connect (OIDC)** | `PUBLIC_URL/api/auth/callback/oidc` | — |

### Microsoft Entra ID {#sign-in-with-microsoft}

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open **App registrations → New registration**.
2. Under **Supported account types**, choose **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant)**. Personal Microsoft accounts are not accepted.
3. Under **Redirect URI**, choose **Web** and add `PUBLIC_URL/api/auth/callback/microsoft`. After creating the app, add `PUBLIC_URL/api/sign-in-connections/microsoft/callback` under **Authentication** as well.
4. Copy the **Application (client) ID** into `MICROSOFT_CLIENT_ID`.
5. Under **Certificates & secrets**, create a client secret and copy its **Value** (not its ID) into `MICROSOFT_CLIENT_SECRET`. Note its expiry date.
6. Under **Token configuration → Add optional claim → ID**, add `email`, `verified_primary_email` and `verified_secondary_email`. Without these, Microsoft does not mark addresses as verified.
7. Under **API permissions**, add Microsoft Graph delegated permissions `RoleManagement.Read.Directory` and `User.Read.All` alongside `User.Read`. (No upfront admin consent required; each tenant's admin consents when connecting or [importing people](/features/accounts-and-organisations#importing-people).)
8. To also offer **Connect with Azure DevOps**, follow [Connect with Azure DevOps](#connect-with-azure-devops) on this same app.

### Google {#sign-in-with-google}

1. In the [Google Cloud console](https://console.cloud.google.com), open **Google Auth Platform** and configure the consent screen. Choose **External** under **Audience** if people outside your Google Workspace will sign in, and publish the app.
2. Under **Clients**, create a **Web application** client.
3. Add both **Authorised redirect URIs**:
   - `PUBLIC_URL/api/auth/callback/google`
   - `PUBLIC_URL/api/sign-in-connections/google/callback`
4. Copy the **Client ID** into `GOOGLE_CLIENT_ID` and **Client secret** into `GOOGLE_CLIENT_SECRET`.
5. To allow organisations to connect Google Workspace and [import people](/features/accounts-and-organisations#importing-people), enable the **Admin SDK API** under **APIs & Services** and add these scopes under **Data Access**:
   - `https://www.googleapis.com/auth/admin.directory.domain.readonly`
   - `https://www.googleapis.com/auth/admin.directory.customer.readonly`
   - `https://www.googleapis.com/auth/admin.directory.user.readonly`

### OpenID Connect (OIDC) {#sign-in-with-oidc}

Connect any standard OIDC provider (**Keycloak**, **Authentik**, **Okta**, **Zitadel**, **Authelia**, **Pocket ID**, etc.) using Authorization Code flow with PKCE and automatic discovery (`/.well-known/openid-configuration`).

Register a confidential OIDC client with redirect URI `PUBLIC_URL/api/auth/callback/oidc` and configure:

| Setting | Required | Default | Purpose |
|---|---|---|---|
| `OIDC_ISSUER_URL` | Yes | — | Provider issuer URL (e.g. `https://idp.example.com/realms/acme`) or discovery URL (`https://` required). |
| `OIDC_CLIENT_ID` | Yes | — | Registered client ID. |
| `OIDC_CLIENT_SECRET` | Yes | — | Registered client secret (encrypted at rest when saved in Instance settings). |
| `OIDC_DISPLAY_NAME` | No | `SSO` | Sign-in button label (e.g. `Keycloak`, `Authentik`, `Okta`). |
| `OIDC_SCOPES` | No | `openid email profile` | Space-separated scopes (`openid` is always included). |
| `OIDC_ALLOWED_DOMAINS` | No | Any domain | Comma-separated email domain allowlist (e.g. `example.com, corp.example.com`). |

Accounts match existing users by verified email, or auto-provision when the provider returns `email_verified: true` (and matches `OIDC_ALLOWED_DOMAINS` if set).

::: details Provider quick notes (Keycloak, Authentik, Okta)
- **Keycloak:** Create an OpenID Connect client with **Client authentication** and **Standard flow** enabled. Set `OIDC_ISSUER_URL` to `https://keycloak.example.com/realms/<your-realm>` and ensure emails are verified (`email_verified`).
- **Authentik:** Create a confidential **OAuth2/OpenID Provider** attached to an Application. Set `OIDC_ISSUER_URL` to `https://authentik.example.com/application/o/<slug>/`.
- **Okta:** Create a **Web Application** OIDC integration and set `OIDC_ISSUER_URL` to your Okta issuer (e.g. `https://your-org.okta.com/oauth2/default`).
:::

### Disabling email and password sign-in {#disable-password-sign-in}

Once at least one SSO provider is configured, you can enforce SSO-only sign-in:

- In **Instance settings → Sign-in providers**, tick **Disable email and password sign-in** and save; or
- Set `DISABLE_PASSWORD_SIGN_IN=true` in `.env`.

OpenSCRUM refuses to disable password sign-in unless an SSO provider is active. During first-run setup on a fresh install, the setup wizard stays available until the first account exists.

**Emergency recovery** (if your SSO provider goes down or is misconfigured):

```bash
docker compose exec app node apps/server/src/enable-password-sign-in-cli.ts
docker compose restart app
```

Without Docker, run `pnpm --filter @openscrum/server enable-password-sign-in` and restart. If `DISABLE_PASSWORD_SIGN_IN=true` was set in `.env`, change it to `false` (or remove it) and restart.

## Issue tracker OAuth apps {#connect-with-linear-and-jira}

By default, teams connect trackers with API tokens or personal access tokens. Registering the apps below adds one-click **Connect with …** OAuth buttons in **Settings → Issue trackers**.

| Tracker | Callback URL | Env vars |
|---|---|---|
| **Linear** | `PUBLIC_URL/api/trackers/linear/oauth/callback` | `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET` |
| **Jira Cloud** | `PUBLIC_URL/api/trackers/jira/oauth/callback` | `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` |
| **GitHub App** | `PUBLIC_URL/api/trackers/github/oauth/callback` | `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` |
| **Azure DevOps** | `PUBLIC_URL/api/trackers/azure/oauth/callback` | Reuses `MICROSOFT_CLIENT_ID` & `MICROSOFT_CLIENT_SECRET` |
| **GitLab** | `PUBLIC_URL/api/trackers/gitlab/oauth/callback` | `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` (+ optional `GITLAB_BASE_URL`) |

### Linear {#connect-with-linear}

1. In Linear, go to **Settings → API → OAuth applications → Create new**.
2. Add `PUBLIC_URL/api/trackers/linear/oauth/callback` under **Callback URLs**.
3. Copy **Client ID** (`LINEAR_CLIENT_ID`) and **Client secret** (`LINEAR_CLIENT_SECRET`).

Make the app public if external Linear workspaces will connect. Write access requests Linear's `write` scope (estimates, story edits, action items and [Linear Documents](/features/exports#linear-documents)).

### Jira Cloud {#connect-with-jira}

1. In the [Atlassian developer console](https://developer.atlassian.com/console/myapps/), choose **Create → OAuth 2.0 integration**.
2. Under **Authorization**, enable **OAuth 2.0 (3LO)** with callback `PUBLIC_URL/api/trackers/jira/oauth/callback`.
3. Under **Permissions**:
   - Add **Jira API** and configure classic scopes `read:jira-work` (required for reading), plus `write:jira-work` and `read:jira-user` (for [sending estimates](/features/issue-trackers#sending-agreed-estimates), edits and action items). `offline_access` is requested automatically.
   - Add **Confluence API** and configure granular scopes `read:space:confluence`, `read:page:confluence` and `write:page:confluence` to support [Confluence publishing](/features/trackers/jira#confluence). Add these before anyone connects with write access (otherwise Atlassian rejects the consent request).
4. Copy **Client ID** (`JIRA_CLIENT_ID`) and **Secret** (`JIRA_CLIENT_SECRET`) from **Settings**.
5. Under **Distribution**, enable sharing if external Atlassian organisations will connect.

Jira Data Center always connects with a personal access token.

### GitHub App {#connect-with-github}

All five `GITHUB_*` settings must be configured together before **Connect with GitHub** appears.

1. On GitHub, open **Settings → Developer settings → GitHub Apps → New GitHub App** (or in your organisation's settings).
2. Set **Homepage URL** to `PUBLIC_URL` and **Callback URL** to `PUBLIC_URL/api/trackers/github/oauth/callback`.
3. Tick **Request user authorization (OAuth) during installation** (leave **Setup URL** blank) and untick **Webhook → Active**.
4. Grant these **Permissions**:
   - **Repository → Issues:** Read and write (**Metadata** read-only is added automatically).
   - **Organization → Members:** Read-only (required to verify that the person connecting an organisation installation is an organisation owner).
   - **Organization → Projects:** Read and write (needed for project number-field estimates and stand-up board statuses; without it, estimates use labels).
5. Under **Where can this GitHub App be installed?**, choose **Any account** if other organisations will connect.
6. Create the app and set:
   - `GITHUB_APP_ID` — App ID
   - `GITHUB_APP_SLUG` — slug from `https://github.com/apps/<slug>`
   - `GITHUB_CLIENT_ID` & `GITHUB_CLIENT_SECRET` — OAuth client credentials
   - `GITHUB_APP_PRIVATE_KEY` — full `.pem` contents (use `\n` line breaks in `.env`, or paste directly in **Instance settings**)

### Azure DevOps (Microsoft Entra ID) {#connect-with-azure-devops}

**Connect with Azure DevOps** reuses your [Microsoft Entra sign-in app](#sign-in-with-microsoft) (`MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`) — no separate environment variables are needed.

1. Open your existing app under **App registrations** in the [Microsoft Entra admin center](https://entra.microsoft.com).
2. Under **Authentication → Web**, add redirect URI `PUBLIC_URL/api/trackers/azure/oauth/callback`.
3. Under **API permissions → Add a permission → Azure DevOps → Delegated permissions**, tick **`user_impersonation`** (`499b84ac-1321-427f-aa17-267ca6975798/.default`). OpenSCRUM also requests `offline_access` automatically.

The server needs outbound HTTPS access to `login.microsoftonline.com`, `app.vssps.visualstudio.com` and `dev.azure.com`. Azure DevOps Server (on-premises) is not supported yet.

### GitLab {#connect-with-gitlab}

1. In GitLab (**User settings → Applications**, or group/admin **Applications**), choose **Add new application**.
2. Set **Redirect URI** to `PUBLIC_URL/api/trackers/gitlab/oauth/callback`.
3. Keep **Confidential** ticked and select both **`read_api`** and **`api`** scopes. OpenSCRUM requests only `read_api` initially and upgrades to `api` when an admin opts into write access.
4. Copy **Application ID** (`GITLAB_CLIENT_ID`) and **Secret** (`GITLAB_CLIENT_SECRET`).
5. For a self-managed GitLab instance, also set `GITLAB_BASE_URL` (e.g. `https://gitlab.example.com`). Leave it blank for `https://gitlab.com`.

## Summary publishing apps

### Notion {#connect-with-notion}

Teams can always connect Notion with an internal integration token under **Settings → Summary publishing**. Register a public Notion OAuth integration to also offer **Connect with Notion**:

1. In [Notion integrations](https://www.notion.so/profile/integrations), create a **Public** integration.
2. Under **OAuth Domain & URIs**, add `PUBLIC_URL/api/publishers/notion/oauth/callback`.
3. Under **Capabilities**, enable **Read content**, **Update content** and **Insert content**.
4. Copy **OAuth client ID** (`NOTION_CLIENT_ID`) and **OAuth client secret** (`NOTION_CLIENT_SECRET`).

## Two-way Slack and Microsoft Teams bots {#chat-bots}

One-way notifications via [incoming webhooks](/features/chat-notifications) need no server configuration. Register the apps below to enable interactive stand-ups in chat, `/openscrum` slash commands and targeted async nudges.

### Slack bot {#slack-bot}

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App → From scratch** and name it **OpenSCRUM**.
2. Under **Slash Commands**, create `/openscrum` with **Request URL** `PUBLIC_URL/api/chat-bots/slack/commands`.
3. Under **Interactivity & Shortcuts**, turn **Interactivity** on with **Request URL** `PUBLIC_URL/api/chat-bots/slack/interactions`.
4. Under **OAuth & Permissions → Bot Token Scopes**, add:
   - `commands` — handle `/openscrum` slash commands
   - `chat:write` — post stand-up prompts, combined summaries and channel reminders
   - `im:write` — send direct-message async nudges
   - `users:read` and `users:read.email` — match Slack users to OpenSCRUM members by verified email
5. Install the app and copy:
   - **Signing Secret** → `SLACK_SIGNING_SECRET` (required whenever `SLACK_BOT_TOKEN` is set)
   - **Bot User OAuth Token** (`xoxb-…`) → `SLACK_BOT_TOKEN` (optional instance default; teams can also configure a per-team token in Team settings)
6. Invite `@OpenSCRUM` to each team's channel and link the channel ID in **Team settings → Two-way Slack or Microsoft Teams bot**.

Every incoming Slack request is verified with `X-Slack-Signature` and a 5-minute replay window.

### Microsoft Teams bot {#microsoft-teams-bot}

1. In the [Azure portal](https://portal.azure.com), create an **Azure Bot** resource (Single Tenant or Multi Tenant) and enable the **Microsoft Teams** channel.
2. Under **Configuration**, set **Messaging endpoint** to `PUBLIC_URL/api/chat-bots/teams/messages`.
3. Copy **Microsoft App ID** into `TEAMS_BOT_APP_ID`, and create a client secret on the associated Entra app registration for `TEAMS_BOT_APP_PASSWORD`.
4. For a **Single Tenant** bot, set `TEAMS_BOT_TENANT_ID` to your Microsoft Entra tenant ID (leave empty for multi-tenant).
5. Upload a Teams app manifest referencing `TEAMS_BOT_APP_ID` with `team` and `personal` scopes, add the bot to your team, and link the channel ID in **Team settings → Two-way Slack or Microsoft Teams bot**.

OpenSCRUM validates incoming Bot Framework RS256 JWTs against Microsoft's JWKS (issuer, audience, expiry and `serviceUrl`) and restricts outbound calls to official Bot Framework HTTPS hosts.
