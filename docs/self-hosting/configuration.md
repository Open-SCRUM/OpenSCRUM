# Configuration

OpenSCRUM is configured through environment variables. With Docker Compose, put them in a `.env` file next to `docker-compose.yml` and apply changes with:

```bash
docker compose up -d
```

Email, sign-in with Microsoft and Google, and the Linear and Jira apps can also be [set up in the app](#setting-things-up-in-the-app), without editing this file or restarting.

## Settings

| Setting | Required | Default | Purpose |
|---|---|---|---|
| `AUTH_SECRET` | Yes | — | Random value of at least 32 characters that protects sign-in sessions. |
| `ENCRYPTION_KEY` | No | `AUTH_SECRET` | Optional separate master key (at least 32 characters) for [per-organisation encryption at rest](#encryption-key). |
| `ENCRYPTION_KEY_PREVIOUS` | No | — | Previous master key kept temporarily while [rotating `ENCRYPTION_KEY`](./upgrading-and-backups#rotating-encryption-key). |
| `PUBLIC_URL` | No | `http://localhost:3000` | The address people open in their browser. |
| `POSTGRES_PASSWORD` | No | `openscrum` | Password for the bundled database. Set before the first start. |
| `APP_BIND` | No | `127.0.0.1` | The address [port 3000 is published on](#app-bind). The default lets in only the machine itself. |
| `TRUSTED_PROXIES` | No | This machine and private networks | The [proxies](#trusted-proxies) whose `X-Forwarded-For` header is believed. |
| `MULTI_TENANT` | No | `false` | Whether anyone may sign up and create their own organisation. Needs [email](#email). |
| `REALTIME` | No | `memory` | `postgres` lets you [run more than one instance](./scaling). |
| `SHUTDOWN_TIMEOUT` | No | `10` | Seconds a stopping instance waits for requests still under way, before [cutting them](#shutdown-timeout). |
| `ERROR_ALERT_THRESHOLD` | No | `20` hosted, otherwise `0` (off) | How many errors within the window send an [alert](./operator-dashboard#error-alerts) to the operator. |
| `ERROR_ALERT_WINDOW_MINUTES` | No | `10` | How far back, from 1 to 60 minutes, [those errors](./operator-dashboard#error-alerts) are counted. |
| `RATE_LIMITS`, and a setting for [each limit](./limits) | No | On, in the Docker image | How often the API may be used, how many invitations may be sent in a day, and how many meetings and stories an organisation may hold. See [Limits](#limits). |
| `PASSWORD_BREACH_CHECK` | No | On, in the Docker image | Whether a new password is [checked against data breaches](#password-breach-check). `off` for an install without the internet. |
| `RELEASE` | No | `dev` | The commit the app was built from, which [recorded errors](./operator-dashboard#recent-errors) are marked with. Images from the release pipeline set it. |
| `EMAIL_FROM` | No | — | The address OpenSCRUM sends [email](#email) from. |
| `RESEND_API_KEY` | No | — | Send email through [Resend](#email). |
| `SMTP_URL` | No | — | Send email through your own [SMTP server](#email). |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | No | — | Let people [sign in with Microsoft](#sign-in-with-microsoft). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | — | Let people [sign in with Google](#sign-in-with-google). |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | No | — | Let people [sign in with OpenID Connect (OIDC)](#sign-in-with-oidc) (Keycloak, Authentik, Okta or any custom provider). |
| `OIDC_DISPLAY_NAME`, `OIDC_SCOPES`, `OIDC_ALLOWED_DOMAINS` | No | `SSO`, `openid email profile`, any domain | Optional label, scopes and comma-separated email domain allowlist for [OpenID Connect](#sign-in-with-oidc). |
| `DISABLE_PASSWORD_SIGN_IN` | No | `false` | Set to `true` to [disable email and password sign-in](#disable-password-sign-in) once an SSO provider is configured (`false` overrides a saved setting). |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET` | No | — | Offer **Connect with Linear** in [issue tracker settings](#connect-with-linear-and-jira). |
| `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` | No | — | Offer **Connect with Jira** (Jira Cloud) in [issue tracker settings](#connect-with-linear-and-jira). |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | No | — | Offer **Connect with GitHub**, through your [GitHub App](#connect-with-github). |
| `GITLAB_BASE_URL`, `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | No | — | Offer **Connect with GitLab**, through your [GitLab OAuth app](#connect-with-gitlab). |
| `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | No | — | Offer **Connect with Notion** in [summary publishing settings](#connect-with-notion). |
| `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN` | No | — | Enable the optional [two-way Slack bot](#slack-bot) for stand-ups, `/openscrum` slash commands and async nudges. |
| `TEAMS_BOT_APP_ID`, `TEAMS_BOT_APP_PASSWORD`, `TEAMS_BOT_TENANT_ID` | No | — | Enable the optional [two-way Microsoft Teams bot](#microsoft-teams-bot) for stand-ups, ceremony commands and async nudges. |
| `INSTANCE_ADMIN_EMAILS` | No | — | Email addresses, separated by commas, of the people who may [change settings in the app](#setting-things-up-in-the-app). |
| `TERMS_URL`, `PRIVACY_URL` | No | — | Links to your [terms and privacy policy](#terms-and-support), shown where people create an account and in the account menu. Set both or neither. |
| `SUPPORT_EMAIL` | No | — | An address people can [write to for support](#terms-and-support), offered in the account menu. |
| `SOURCE_URL` | No | `https://github.com/Open-SCRUM/OpenSCRUM` | Where the [source code](#source-code) of what you run can be had, linked in the app. |
| `COMPOSE_FILE` | No | — | Set to `docker-compose.yml:docker-compose.https.yml` to switch on [built-in HTTPS](./installation#https-on-your-own-domain). |

### `AUTH_SECRET` {#auth-secret}

Keep this value private and do not change it once people are using OpenSCRUM. Changing it signs everyone out, and if you have not set a separate [`ENCRYPTION_KEY`](#encryption-key), makes encrypted organisation data and stored tokens unreadable. [Installation](./installation#_2-create-the-settings-file) shows how to generate one.

### `ENCRYPTION_KEY` and `ENCRYPTION_KEY_PREVIOUS` {#encryption-key}

OpenSCRUM encrypts each organisation's content at rest (meeting names, stories, retrospective cards, stand-up answers, action items, team names, tracker tokens, webhooks, and chat channel URLs) using a random 256-bit data encryption key (DEK) per organisation, wrapped with a key derived from the master key and a random 32-byte per-organisation salt (`HKDF-SHA256` + `AES-256-GCM`).

- By default (`ENCRYPTION_KEY` unset), OpenSCRUM uses `AUTH_SECRET` as the master key so self-hosted installs need no extra configuration.
- Set `ENCRYPTION_KEY` (at least 32 random characters, e.g. `openssl rand -base64 32`) to separate encryption at rest from sign-in session signing.
- Set `ENCRYPTION_KEY_PREVIOUS` to the previous master key during a [key rotation](./upgrading-and-backups#rotating-encryption-key) so existing data stays readable while you re-wrap organisation keys. Remove `ENCRYPTION_KEY_PREVIOUS` once rotation finishes.

### `PUBLIC_URL`

Must exactly match the address in the browser's address bar, including `http://` or `https://` and any port. Sign-in requests from any other address are refused.

So is anything that changes something, and the connection a live meeting opens, when a browser sends it from a page at another address. That stops another website from acting as someone who is signed in to OpenSCRUM in the same browser. Scripts and the [API](/features/api) are not affected: a request with an API token, or one that names no page (as `curl` sends), goes through.

With [built-in HTTPS](./installation#https-on-your-own-domain) switched on, this is also the address the certificate is obtained for.

### `POSTGRES_PASSWORD`

Only applied when the database is first created. To change it later you must also change the password inside PostgreSQL.

While the password is the default, `openscrum`, the server says so in its log each time it starts. The database is only reachable from the machine itself, but anyone who can read `docker-compose.yml` knows that password.

### `APP_BIND` {#app-bind}

Without the [HTTPS option](./installation#https-on-your-own-domain), `docker-compose.yml` publishes OpenSCRUM on port 3000 over plain HTTP. By default it does so on `127.0.0.1` only, so the app can be opened on the machine itself at `http://localhost:3000`, and from nowhere else. That is also how a [reverse proxy of your own](./installation#using-your-own-reverse-proxy-instead) on the same machine reaches it.

To open port 3000 to other machines deliberately, for example to try OpenSCRUM on a private network, set the address to publish it on:

```ini
# Every network this machine is on
APP_BIND=0.0.0.0
```

or one of the machine's own addresses, to publish it on that network only. Anyone who can reach the port then talks to OpenSCRUM without HTTPS, so passwords and session cookies cross the network unencrypted. For anything beyond a trial, use the HTTPS option or your own proxy instead. With the HTTPS option, port 3000 is not published at all and `APP_BIND` has no effect.

`APP_BIND` is read by Docker Compose, not by the app.

### `TRUSTED_PROXIES` {#trusted-proxies}

OpenSCRUM limits how often one address may try some things, such as sending error reports, and notes the address of each sign-in session. Behind a proxy, every request comes from the proxy, which says in the `X-Forwarded-For` header which address it came from. But any client can send that header too, so OpenSCRUM only believes it from the proxies listed here: addresses and CIDR ranges, separated by commas.

- From anyone not listed, the address that connected counts, and `X-Forwarded-For` is ignored.
- From a listed proxy, OpenSCRUM reads `X-Forwarded-For` from the right, skips the addresses of listed proxies, and takes the first address that is not one of them. So a chain of proxies works, and an address a client made up at the start of the header is not believed.

The default is the machine itself and the private ranges a Docker Compose network uses: `127.0.0.0/8, ::1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16`. That covers the built-in Caddy, and a proxy of your own on the same machine or in Docker. If people reach OpenSCRUM directly from a private network, through [`APP_BIND`](#app-bind), they could pass themselves off as another address, so list only your proxy instead, for example:

```ini
TRUSTED_PROXIES=172.18.0.10
```

OpenSCRUM refuses to start if an entry is not an address or a CIDR range, and names it.

### `SHUTDOWN_TIMEOUT` {#shutdown-timeout}

When OpenSCRUM is stopped, as `docker compose up -d` does to upgrade it, it [shuts down gracefully](./upgrading-and-backups#restarts): it finishes the requests already under way, and only cuts one that is still running after this many seconds. Keep it below the `stop_grace_period` of the `app` service in `docker-compose.yml` (30 seconds), after which Docker stops the app regardless.

### Limits {#limits}

So that a public server is hard to abuse, OpenSCRUM limits how often its API can be used, per address and per person, with tighter limits on signing in, joining as a guest, asking a tracker and testing webhooks. The hosted service also caps the invitations people and organisations send in a day, and the meetings and stories an organisation holds. [Limits](./limits) lists every one, its default and the setting that changes it.

### `PASSWORD_BREACH_CHECK` {#password-breach-check}

A password someone chooses, when they sign up, reset it or change it, must be 12 to 128 characters long and must not be one that has appeared in a known data breach. Passwords chosen before keep working until they are changed.

For the breach check the server asks [Have I Been Pwned](https://haveibeenpwned.com/Passwords). It sends only the first 5 characters of the password's SHA-1 hash, never the password, and gets back every breached password whose hash starts with them, padded so that the number says nothing either; whether the password is among them is worked out on your server. The server needs to reach `api.pwnedpasswords.com` over HTTPS for this. If it cannot, the password is refused with a message to try again later.

It is on in the Docker image (where `NODE_ENV=production`). Set `PASSWORD_BREACH_CHECK=off` for an install that cannot reach the internet, or `on` to have it outside the Docker image.

### `INSTANCE_ADMIN_EMAILS` {#instance-admin-emails}

The people who may open **Instance settings** are the instance administrators. On a self-hosted install (`MULTI_TENANT=false`) that is the organisation's owners. On the hosted service (`MULTI_TENANT=true`) an organisation's owner has no say over the whole server, so the operator is marked here: for example `INSTANCE_ADMIN_EMAILS=ops@example.com`. Anyone listed here is an instance administrator in either case. Where email is set up, as it must be on the hosted service, they must have confirmed that address first. Sign up with it before you tell anyone else where the server is.

### `MULTI_TENANT` {#multi-tenant}

- `false` — **Community / self-hosted behaviour.** There is one organisation. The first person to sign up creates it, and everyone else joins by [invitation](/features/accounts-and-organisations#inviting-people).
- `true` — **Hosted service behaviour.** Anyone can sign up and create their own organisation. Each organisation only sees its own data.

`MULTI_TENANT=true` needs [email](#email) set in the environment (`EMAIL_FROM` and `RESEND_API_KEY` or `SMTP_URL`), and OpenSCRUM refuses to start without it. Without email nobody has to prove they own their address, so anyone could sign up with an address in [`INSTANCE_ADMIN_EMAILS`](#instance-admin-emails) before you do and run the instance. Email saved only [in the app](#setting-things-up-in-the-app) does not count, because the server checks before it starts.

::: warning
Only switch `MULTI_TENANT` on if you intend to run a public service.
:::

### Terms, privacy policy and support {#terms-and-support}

A public service usually needs terms and a privacy policy that people agree to when they create an account. Set `TERMS_URL` and `PRIVACY_URL` to the addresses of yours, for example `TERMS_URL=https://scrum.example.com/terms`. They must be set together.

- The **Create an account** page then says "By creating an account you agree to the Terms and the Privacy policy", with both linked. It covers **Continue with Microsoft** and **Continue with Google** on that page too, since they also create accounts.
- The account menu, at the top right, gets **Terms** and **Privacy**.

Set `SUPPORT_EMAIL` to add **Contact support** to the account menu, which starts an email to that address.

The links open in a new tab. When none of these is set, which is usual for a self-hosted install, nothing is shown.

### Source code {#source-code}

OpenSCRUM is licensed under the [GNU Affero General Public License v3.0](https://github.com/Open-SCRUM/OpenSCRUM/blob/main/LICENSE). If you change it and let people use your copy over a network, the licence requires you to offer them the source of what you run.

The app links to it as **Source code**: in the account menu, on the pages guests see, and on the account page of someone who is not in an organisation. Without `SOURCE_URL` the link goes to the OpenSCRUM repository. If you run a changed copy, set `SOURCE_URL` to where your source is, as an `http://` or `https://` address.

### Security reports {#security-txt}

Every instance answers at `/.well-known/security.txt` ([RFC 9116](https://www.rfc-editor.org/rfc/rfc9116)) with where to report a security problem in OpenSCRUM: support@open-scrum.com and the [security policy](https://github.com/Open-SCRUM/OpenSCRUM/blob/main/SECURITY.md). There is nothing to set up. Its `Canonical` address comes from [`PUBLIC_URL`](#public-url).

### Deleted accounts {#deleted-accounts}

When someone [deletes their account](/features/accounts-and-organisations#deleting-your-account), their name, email address, sessions and sign-in methods are removed, along with invitations sent to their address. Planning votes, refinement answers, retrospective cards and votes, and action items are kept, so past results do not change, but they no longer name anyone and are shown as "Former member". Meetings they started keep their names but not who started them. Nothing is kept because of a setting, and the same applies in both editions.

### Email {#email}

OpenSCRUM works without email. Setting it up switches on three things:

- **Address verification.** After creating an account, people are sent a link to confirm their email address, and cannot sign in until they have. Trying to sign in before then sends a fresh link.
- **Password reset.** A **Forgot your password?** link appears on the sign-in page. Resetting a password signs that account out everywhere else.
- **Emailed invitations.** When an owner or admin invites someone, the invitation link is emailed to them. The link can still be copied and shared by hand.

Email is also used for one [reminder](/features/planning-poker#reminders) about 3 hours before an async planning poker session or retrospective ends, to the people who have not finished. Without email, no reminder is sent.

To set up email, set `EMAIL_FROM` and **one** of `RESEND_API_KEY` or `SMTP_URL`. OpenSCRUM refuses to start if only part of this is set, or if both providers are.

| Setting | Example | Notes |
|---|---|---|
| `EMAIL_FROM` | `OpenSCRUM <noreply@scrum.example.com>` | Must be an address your provider lets you send from. |
| `RESEND_API_KEY` | `re_123…` | An API key from [Resend](https://resend.com), with its sending domain verified there. |
| `SMTP_URL` | `smtps://user:password@smtp.example.com:465` | Use `smtps://` for a server that expects TLS from the start (usually port 465), or `smtp://` for one that upgrades the connection (usually port 587). Characters such as `@` or `:` in the user name or password must be percent-encoded. |

Accounts that existed before you upgraded to a version of OpenSCRUM that can send email are treated as already verified. Accounts created while email is not set up are not verified, so the first time each of them signs in after email is switched on, they are sent a link to confirm their address.

### Sign-in with Microsoft and Google {#sign-in-providers}

Besides a password, OpenSCRUM can let people sign in with a Microsoft work or school account (Microsoft Entra ID) or a Google account. Each provider is switched on by giving OpenSCRUM the client ID and secret of an app you register with that provider. OpenSCRUM refuses to start if only one of the pair is set.

Once a provider is switched on, the sign-in and sign-up pages show a **Continue with Microsoft** or **Continue with Google** button. What that button can do is described under [Signing in](/features/accounts-and-organisations#signing-in-with-microsoft-or-google).

Owners and admins can then also [connect their organisation's Microsoft Entra ID or Google Workspace](/features/accounts-and-organisations#signing-in-through-your-organisation), so that everyone at its domains signs in through it.

In both cases the app needs two **redirect URIs**, each your [`PUBLIC_URL`](#public-url) followed by a path. They must match exactly:

| Provider | For signing in | For connecting an organisation |
|---|---|---|
| Microsoft | `/api/auth/callback/microsoft` | `/api/sign-in-connections/microsoft/callback` |
| Google | `/api/auth/callback/google` | `/api/sign-in-connections/google/callback` |

For example, `https://scrum.example.com/api/auth/callback/google`.

#### Microsoft {#sign-in-with-microsoft}

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open **App registrations** and choose **New registration**.
2. Under **Supported account types**, choose **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant)**. OpenSCRUM does not accept personal Microsoft accounts.
3. Under **Redirect URI**, choose **Web** and enter `PUBLIC_URL/api/auth/callback/microsoft`. After registering, add `PUBLIC_URL/api/sign-in-connections/microsoft/callback` under **Authentication** as well.
4. After registering, copy the **Application (client) ID** into `MICROSOFT_CLIENT_ID`.
5. Under **Certificates & secrets**, create a client secret and copy its **Value** (not its ID) into `MICROSOFT_CLIENT_SECRET`. Client secrets expire, so note the date and replace it before then.
6. Under **Token configuration**, choose **Add optional claim**, pick **ID**, and add `email`, `verified_primary_email` and `verified_secondary_email`. Without these, Microsoft does not tell OpenSCRUM that an address is verified, so people cannot sign in with Microsoft to an account they already have, unless their organisation has connected its tenant.
7. Under **API permissions**, add the Microsoft Graph delegated permissions `RoleManagement.Read.Directory` and `User.Read.All`, alongside the `User.Read` that is already there. OpenSCRUM uses the first when an organisation connects its tenant or imports people, to check that the person doing it is an administrator, and the second only when [importing people](/features/accounts-and-organisations#importing-people). You do not need to grant admin consent yourself: each tenant's administrator consents when they connect or import.
8. To offer **Connect with Azure DevOps** as well, add its redirect address and the Azure DevOps permission to this app, as described in [Connect with Azure DevOps](#connect-with-azure-devops).

#### Google {#sign-in-with-google}

1. In the [Google Cloud console](https://console.cloud.google.com), open **Google Auth Platform** for a project of your choosing and set up the consent screen. Under **Audience**, choose **External** if people outside your own Google Workspace will sign in, and publish the app. While it is in testing, only the test users you list can sign in.
2. Under **Clients**, create a client of type **Web application**.
3. Under **Authorised redirect URIs**, add `PUBLIC_URL/api/auth/callback/google` and `PUBLIC_URL/api/sign-in-connections/google/callback`.
4. Copy the **Client ID** into `GOOGLE_CLIENT_ID` and the **Client secret** into `GOOGLE_CLIENT_SECRET`.
5. So that organisations can connect their Google Workspace, enable the **Admin SDK API** for the project under **APIs & Services**, and add the scopes `https://www.googleapis.com/auth/admin.directory.domain.readonly`, `https://www.googleapis.com/auth/admin.directory.customer.readonly` and `https://www.googleapis.com/auth/admin.directory.user.readonly` under **Data Access**. OpenSCRUM uses them only while an administrator connects, to read the Workspace's domains, or [imports people](/features/accounts-and-organisations#importing-people), to read its users. Google may ask you to verify an **External** app that uses these scopes before people outside your own Workspace can grant them.

#### OpenID Connect (OIDC) {#sign-in-with-oidc}

OpenSCRUM can connect to any standard OpenID Connect identity provider — including **Keycloak**, **Authentik**, **Okta**, **Zitadel**, **Authelia** and **Pocket ID** — through environment variables or **Instance settings** without restarting.

Register a confidential OIDC client with your provider and add this **redirect URI**:

```text
PUBLIC_URL/api/auth/callback/oidc
```

For example, `https://scrum.example.com/api/auth/callback/oidc`. OpenSCRUM uses Authorization Code flow with PKCE and verifies ID tokens against the provider's OpenID discovery document (`/.well-known/openid-configuration`) and JWKS endpoint.

| Setting | Required | Default | Purpose |
|---|---|---|---|
| `OIDC_ISSUER_URL` | Yes | — | The provider's issuer URL (such as `https://idp.example.com/realms/acme`) or full `/.well-known/openid-configuration` URL. Must use `https://`. |
| `OIDC_CLIENT_ID` | Yes | — | Client ID registered with the provider. |
| `OIDC_CLIENT_SECRET` | Yes | — | Client secret registered with the provider. Encrypted at rest when saved in Instance settings. |
| `OIDC_DISPLAY_NAME` | No | `SSO` | Label shown on the sign-in button (e.g. `Keycloak`, `Authentik`, `Okta`). |
| `OIDC_SCOPES` | No | `openid email profile` | Space-separated scopes to request (`openid` is always included). |
| `OIDC_ALLOWED_DOMAINS` | No | Any domain | Comma-separated email domains allowed to sign in (e.g. `example.com, corp.example.com`). |

Accounts are automatically linked to an existing account with the same verified email address, or created automatically when the provider returns `email_verified: true` and the address matches `OIDC_ALLOWED_DOMAINS` (if set).

Provider notes:

- **Keycloak:** Create an OpenID Connect client with **Client authentication** enabled and **Standard flow** on. Set `OIDC_ISSUER_URL` to `https://keycloak.example.com/realms/<your-realm>`. Ensure your realm verifies email addresses (`email_verified` claim).
- **Authentik:** Create an **OAuth2/OpenID Provider** (Confidential client) and attach an Application. Set `OIDC_ISSUER_URL` to the provider's OpenID Configuration URL (`https://authentik.example.com/application/o/<slug>/`).
- **Okta:** Create a **Web Application** OIDC integration. Set `OIDC_ISSUER_URL` to your Okta domain or authorisation server issuer (e.g. `https://your-org.okta.com/oauth2/default`).

#### Disabling email and password sign-in {#disable-password-sign-in}

Once at least one sign-in provider (Microsoft, Google or OpenID Connect) is configured, you can disable email and password sign-in so everyone signs in through SSO:

- In **Instance settings** under **Sign-in providers**, tick **Disable email and password sign-in** and save; or
- Set `DISABLE_PASSWORD_SIGN_IN=true` in the server's environment.

OpenSCRUM refuses to disable password sign-in unless at least one sign-in provider is configured. During first-run setup on an empty install, the setup wizard remains available until the first account is created.

**Emergency recovery:** If your SSO provider becomes unavailable or misconfigured while password sign-in is disabled, re-enable email and password sign-in from the server:

```bash
docker compose exec app node apps/server/src/enable-password-sign-in-cli.ts
docker compose restart app
```

Without Docker, run `pnpm --filter @openscrum/server enable-password-sign-in` and restart the server. If `DISABLE_PASSWORD_SIGN_IN=true` was set in `.env`, set `DISABLE_PASSWORD_SIGN_IN=false` (or remove it) and restart instead. You can then also generate a one-time [password reset link](/features/accounts-and-organisations#when-no-administrator-can-sign-in) if needed.

## Connect with Linear and Jira {#connect-with-linear-and-jira}

By default an owner or admin connects Jira or Linear by pasting a token. If you register an OAuth app with a tracker, OpenSCRUM also offers a **Connect with Linear** or **Connect with Jira** button, which sends them through the tracker's own consent screen instead. Each tracker is optional and independent, and needs both its client ID and its secret: setting only one of the two stops the server starting. With neither, that tracker is connected by token only and nothing else about [Settings](/features/issue-trackers) changes.

Each registration uses a redirect address made from your `PUBLIC_URL` and the tracker's name:

| Tracker | Redirect address |
|---|---|
| Linear | `PUBLIC_URL/api/trackers/linear/oauth/callback` |
| Jira Cloud | `PUBLIC_URL/api/trackers/jira/oauth/callback` |

For example, `https://scrum.example.com/api/trackers/linear/oauth/callback`. OpenSCRUM only asks for read access.

#### Linear {#connect-with-linear}

1. In Linear, go to **Settings**, then **API**, and choose **Create new** under **OAuth applications**.
2. Enter a name, and add the Linear redirect address above under **Callback URLs**.
3. Copy the **Client ID** into `LINEAR_CLIENT_ID` and the **Client secret** into `LINEAR_CLIENT_SECRET`.

If people in other Linear workspaces than your own need to connect, make the app public so that they can grant it. Connecting with write access requests Linear's `write` scope, which covers sending estimates, updating issues, creating action items, and [publishing summaries to Linear Documents](/features/exports#linear-documents).

#### Jira Cloud {#connect-with-jira}

1. In the [Atlassian developer console](https://developer.atlassian.com/console/myapps/), choose **Create**, then **OAuth 2.0 integration**.
2. Under **Authorization**, add **OAuth 2.0 (3LO)** and enter the Jira redirect address above as the **Callback URL**.
3. Under **Permissions**, add **Jira API** and configure the classic scope **View Jira issue data** (`read:jira-work`). OpenSCRUM also asks for `offline_access`, which needs nothing configuring, so that the connection can stay signed in.
   - For connections with write access ([sending estimates](/features/issue-trackers#sending-agreed-estimates) and action items), also configure `write:jira-work` and `read:jira-user`.
   - For [publishing summaries to Confluence](/features/issue-trackers#confluence), which comes with write access, add **Confluence API** and configure the granular scopes `read:space:confluence`, `read:page:confluence` and `write:page:confluence`. Atlassian refuses to connect when OpenSCRUM asks for a scope the app does not have, so add them before anyone connects with write access. Connections made before the scopes were added have to be [connected again](/features/issue-trackers#confluence-reconnect) to publish.
4. Under **Settings**, copy the **Client ID** into `JIRA_CLIENT_ID` and the **Secret** into `JIRA_CLIENT_SECRET`.
5. Under **Distribution**, set the app to be shared if people outside your own Atlassian organisation need to grant it.

Jira Data Center is always connected by token: **Connect with Jira** is for Jira Cloud.

## Connect with GitHub {#connect-with-github}

By default an owner or admin connects GitHub by pasting a fine-grained personal access token. If you register a GitHub App, OpenSCRUM also offers **Connect with GitHub**: the admin installs your app on their GitHub organisation (or their own account) and chooses which of its repositories OpenSCRUM may see. OpenSCRUM uses the app only once all five of its settings are set. The **Instance settings** page will not save some of them without the others.

1. On GitHub, open **Settings**, then **Developer settings**, **GitHub Apps**, and choose **New GitHub App**. For an organisation's own app, do this in the organisation's settings instead.
2. Enter a name. The **Homepage URL** can be your `PUBLIC_URL`.
3. Enter `PUBLIC_URL/api/trackers/github/oauth/callback` as the **Callback URL**, for example `https://scrum.example.com/api/trackers/github/oauth/callback`, and tick **Request user authorization (OAuth) during installation**. GitHub then sends people to the callback URL after they install the app, and the **Setup URL** field is not used.
4. Under **Webhook**, untick **Active**: OpenSCRUM does not use webhooks.
5. Under **Permissions**, give the app:
   - **Repository permissions**: **Issues**, read and write. **Metadata**, read-only, is added for you.
   - **Organization permissions**: **Members**, read-only. OpenSCRUM uses it while someone connects, to check that they are an owner of the organisation the app is installed on: the connection reaches every repository the app was given there, so a member or an outside collaborator who can see the installation may not connect it. Without this permission nobody can connect an organisation's installation, only one on their own account.
   - **Organization permissions**: **Projects**, read and write. This is only needed to send estimates to a project's number field and to read project statuses for stand-ups; without it, estimates go to labels. GitHub does not let an app reach projects owned by a personal account, so an installation on one sends estimates to labels.
6. Under **Where can this GitHub App be installed?**, choose **Any account** if organisations other than your own will connect.
7. Create the app. On its page, copy the **App ID** into `GITHUB_APP_ID` and the **Client ID** into `GITHUB_CLIENT_ID`. Generate a client secret for `GITHUB_CLIENT_SECRET`, and a private key: put the whole of the `.pem` file GitHub downloads into `GITHUB_APP_PRIVATE_KEY`. In an environment file, write its line breaks as `\n`, or paste it on the **Instance settings** page instead.
8. Set `GITHUB_APP_SLUG` to the app's name as it appears in its public address, `https://github.com/apps/<slug>`.

OpenSCRUM makes an access token for each installation from the app's private key as it needs one, so there is no token to renew by hand. Disconnecting revokes the current token but leaves the app installed. To remove it, go to the GitHub account's **Settings**, then **Applications**, **Installed GitHub Apps**.

## Connect with Azure DevOps {#connect-with-azure-devops}

By default an owner or admin connects [Azure DevOps](/features/issue-trackers#azure-devops) by pasting a personal access token. **Connect with Azure DevOps** signs them in with Microsoft Entra ID instead, through the same app registration people [sign in with Microsoft](#sign-in-with-microsoft) with: there are no settings of its own. OpenSCRUM offers the button once `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` are set, so add the following to that app first.

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open the app under **App registrations**.
2. Under **Authentication**, add the redirect address `PUBLIC_URL/api/trackers/azure/oauth/callback` to its **Web** platform, for example `https://scrum.example.com/api/trackers/azure/oauth/callback`. The **Instance settings** page shows it, ready to copy.
3. Under **API permissions**, choose **Add a permission**, then **Azure DevOps** (under **APIs my organization uses**, or **Microsoft APIs**), **Delegated permissions**, and tick **user_impersonation**. OpenSCRUM asks for it as `499b84ac-1321-427f-aa17-267ca6975798/.default`, Azure DevOps' own id, together with `offline_access` so that the connection stays signed in. You do not need to grant admin consent: each person consents when they connect, unless their tenant only lets administrators consent to apps.

The connection acts as the person who connected it, with what they can do in Azure DevOps. OpenSCRUM checks with their sign-in that they are a Project Collection Administrator of the organisation, or a Project Administrator of the one project they connect. It keeps the Microsoft sign-in's token cache, which holds the refresh token, encrypted, and renews the access token from it before it runs out. Microsoft has no way for an app to give its access back, so disconnecting removes the connection from OpenSCRUM only.

The server needs outbound HTTPS access to `login.microsoftonline.com`, `app.vssps.visualstudio.com` (to list the organisations a person is in) and `dev.azure.com`. Azure DevOps Server, on your own servers, is not supported yet.

## Connect with GitLab {#connect-with-gitlab}

By default an owner or admin connects [GitLab](/features/issue-trackers#gitlab) (GitLab.com or self-managed) by pasting a personal or group access token. If you register an OAuth application on GitLab.com or your self-managed GitLab server, OpenSCRUM also offers a **Connect with GitLab** button.

1. In GitLab, open **User settings → Applications** (or your group/admin **Applications** for an instance-wide or group application) and choose **Add new application**.
2. Enter a name and set the **Redirect URI** to `PUBLIC_URL/api/trackers/gitlab/oauth/callback`, for example `https://scrum.example.com/api/trackers/gitlab/oauth/callback`.
3. Keep **Confidential** ticked and select both the **`read_api`** and **`api`** scopes. OpenSCRUM asks only for `read_api` when connecting for reading, and requests `api` only when an admin connects again with write access to send estimates, story edits or new issues.
4. Save the application and copy the **Application ID** into `GITLAB_CLIENT_ID` and the **Secret** into `GITLAB_CLIENT_SECRET`.
5. If your OAuth application is registered on a self-managed GitLab instance rather than GitLab.com, set `GITLAB_BASE_URL` to its `https://` base URL (such as `https://gitlab.example.com`, including any relative path). Leave `GITLAB_BASE_URL` empty for `https://gitlab.com`.

All three settings can also be entered in the app under **Instance settings → Tracker apps**, where `GITLAB_CLIENT_SECRET` is stored encrypted at rest.

## Connect with Notion {#connect-with-notion}

By default an owner or admin connects Notion under **Settings → Summary publishing** by pasting an internal integration token. If you register a public Notion OAuth integration, OpenSCRUM also offers a **Connect with Notion** button so teams can authorise a Notion workspace and choose pages/databases during consent.

1. In [Notion integrations](https://www.notion.so/profile/integrations), choose **New integration**, set its type to **Public**, and fill in the required basic information.
2. Under **OAuth Domain & URIs**, add `PUBLIC_URL/api/publishers/notion/oauth/callback` as a **Redirect URI**, for example `https://scrum.example.com/api/publishers/notion/oauth/callback`.
3. Under **Capabilities**, enable **Read content**, **Update content** and **Insert content**.
4. Copy the **OAuth client ID** into `NOTION_CLIENT_ID` and the **OAuth client secret** into `NOTION_CLIENT_SECRET`.

Both settings can also be entered in the app under **Instance settings → Publishing apps**, where `NOTION_CLIENT_SECRET` is stored encrypted at rest. Organisation Notion tokens (whether pasted or obtained through OAuth) are stored encrypted with each organisation's encryption key.

## Two-way Slack and Microsoft Teams bots {#chat-bots}

Teams can always post one-way notifications using [incoming webhooks](/features/chat-notifications) with zero server configuration. To enable interactive stand-ups in chat, `/openscrum` slash commands and targeted async reminders, register an optional Slack app and/or Azure Bot and enter its credentials in `.env` or under **Instance settings → Slack and Microsoft Teams bots**.

### Slack bot {#slack-bot}

1. Go to [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App → From scratch**, name it **OpenSCRUM** and select your workspace.
2. Under **Slash Commands**, create `/openscrum` with **Request URL** `PUBLIC_URL/api/chat-bots/slack/commands`.
3. Under **Interactivity & Shortcuts**, switch **Interactivity** on and set **Request URL** to `PUBLIC_URL/api/chat-bots/slack/interactions`.
4. Under **OAuth & Permissions → Bot Token Scopes**, add:
   - `commands` — handle `/openscrum` slash commands
   - `chat:write` — post stand-up prompts, combined summaries and channel reminders
   - `im:write` — open direct messages for targeted async nudges
   - `users:read` and `users:read.email` — match Slack users to OpenSCRUM team members by verified email address
5. Install the app to your workspace and copy:
   - **Signing Secret** (from **Basic Information → App Credentials**) into `SLACK_SIGNING_SECRET`
   - **Bot User OAuth Token** (`xoxb-…`, from **OAuth & Permissions**) into `SLACK_BOT_TOKEN` (optional default; individual teams can also save an encrypted per-team token in Team settings)
6. Invite `@OpenSCRUM` to each team's channel and link the channel ID in **Team settings → Two-way Slack or Microsoft Teams bot**.

`SLACK_SIGNING_SECRET` is required whenever `SLACK_BOT_TOKEN` is set. OpenSCRUM verifies `X-Slack-Signature` and `X-Slack-Request-Timestamp` (5-minute replay window) on every incoming Slack request.

### Microsoft Teams bot {#microsoft-teams-bot}

1. In the [Azure portal](https://portal.azure.com), create an **Azure Bot** resource (Single Tenant or Multi Tenant) and enable the **Microsoft Teams** channel under **Channels**.
2. Under **Configuration**, set **Messaging endpoint** to `PUBLIC_URL/api/chat-bots/teams/messages`.
3. Copy the **Microsoft App ID** into `TEAMS_BOT_APP_ID`, create a client secret on the associated Entra app registration and copy its **Value** into `TEAMS_BOT_APP_PASSWORD`.
4. For a **Single Tenant** Azure Bot, set `TEAMS_BOT_TENANT_ID` to your Microsoft Entra tenant ID. Leave `TEAMS_BOT_TENANT_ID` empty for a multi-tenant bot (`botframework.com`).
5. Package and upload a Teams app manifest referencing your `TEAMS_BOT_APP_ID` with `team` and `personal` scopes, add the bot to the team, and link the channel ID under **Team settings → Two-way Slack or Microsoft Teams bot**.

OpenSCRUM strictly validates incoming Bot Framework JWTs (RS256 against Microsoft's Bot Framework JWKS, issuer, audience matching `TEAMS_BOT_APP_ID`, expiry and `serviceUrl`) and restricts outbound connector calls to Microsoft's official Bot Framework HTTPS hosts.

## Setting things up in the app {#setting-things-up-in-the-app}

Instance administrators can set these in the app instead of in the environment. On a new install, the [setup wizard](./installation#first-start) walks you through them. Later, open the account menu and choose **Instance settings**. The link only appears for instance administrators (see [`INSTANCE_ADMIN_EMAILS`](#instance-admin-emails)).

| Section | What you can set |
|---|---|
| Email | Send with Resend or an SMTP server, and who to send from (`EMAIL_FROM`, `RESEND_API_KEY`, `SMTP_URL`). **Send a test email** sends to your own address and, if it fails, says why. |
| Sign-in providers | Microsoft, Google and generic OpenID Connect (OIDC) credentials with copyable redirect addresses, plus the option to disable email and password sign-in once SSO is configured. |
| Tracker apps | The client ID and secret of your Linear, Jira and GitLab apps, your GitHub App credentials, and the redirect address for each. |
| Publishing apps | The client ID and secret of your Notion OAuth integration, and its redirect address. |
| Slack and Microsoft Teams bots | Signing secret, bot token and Azure Bot credentials with copyable command, interactivity and messaging endpoints. |
| Public address | Shows [`PUBLIC_URL`](#public-url), and warns you if it is not the address you opened the page at. |
| Instance webhooks | Addresses to tell when an organisation is created or someone signs up, for a Slack channel or a CRM. They are signed, retried and logged like an organisation's webhooks, and only instance administrators see them. See [Instance webhooks](/features/webhooks#instance-webhooks). |

A change takes effect straight away: email is sent with the new settings, and the sign-in and **Connect with** buttons appear or disappear, without a restart. Settings you save are kept in the database. Secrets (API keys, client secrets and the SMTP address, which holds a password) are encrypted there and never shown again, only that they are set and their last four characters. Leave a secret empty to keep it, or choose **Remove**.

**The environment wins.** If a setting is also in the environment, the environment's value is used. The page shows it as "Set by the server's environment" and does not let you change it; to change it, edit `.env` and restart. A setting saved in the app is used only while the environment does not have it.

The same rules apply as in the environment: both a client ID and a secret or neither, a sender needs a provider, and not both Resend and SMTP. Saving tells you in plain words which one is not met, and saves nothing. `DATABASE_URL`, `AUTH_SECRET`, `PUBLIC_URL` and `MULTI_TENANT` can only be set in the environment.

Changing `AUTH_SECRET` makes saved secrets unreadable, so they are ignored until you enter them again.

## Network access and private certificate authorities {#network-access}

OpenSCRUM's server makes outbound HTTPS requests to the services you connect: Microsoft and Google for [sign-in](#sign-in-providers), Linear and Jira Cloud for [issue trackers](/features/issue-trackers) (with `auth.atlassian.com` and `api.atlassian.com` too when [connecting with OAuth](#connect-with-linear-and-jira)), and, if you connect [Jira Data Center](/features/issue-trackers#jira-data-center), your own Jira server. Each address an owner or admin adds as a [webhook](/features/webhooks) is also sent to from the server; on the hosted service those may not be private addresses, but on a self-hosted install they can be anything the server can reach. It needs a network route and firewall access from the machine it runs on to each of them. Any address you enter must be reachable from the server, which is not always the same as from your own computer.

Unless the [password breach check](#password-breach-check) is off, the server also asks `api.pwnedpasswords.com` about each new password someone chooses.

The [instance webhooks](/features/webhooks#instance-webhooks) that instance administrators add are sent from the server too, under the same rules.

OpenSCRUM always checks the certificate of every server it connects to. If your Jira server's certificate comes from your company's own certificate authority (a private CA), the server does not know to trust it and connecting fails with a message about the certificate. Do not look for a way to turn the checks off; tell the server about your CA instead:

1. Get your CA's certificate (the root, and any intermediate certificates the server does not send itself) as a PEM file, which starts with `-----BEGIN CERTIFICATE-----`. Several certificates can be in one file.
2. Make the file available to the app container and set `NODE_EXTRA_CA_CERTS` to its path **inside** the container. With the provided Docker Compose setup, create `docker-compose.override.yml` next to `docker-compose.yml`:

   ```yaml
   services:
     app:
       environment:
         NODE_EXTRA_CA_CERTS: /certs/company-ca.pem
       volumes:
         - ./company-ca.pem:/certs/company-ca.pem:ro
   ```

3. Restart: `docker compose up -d`.

`NODE_EXTRA_CA_CERTS` adds to the certificates the server already trusts, so connections to Jira Cloud and Linear keep working. If you run the app without Docker, set the variable in its environment before starting it. Node reads it only when it starts, so restart the server after changing it.

## Time zone {#time-zone}

[Daily stand-ups](/features/standups) make a new day each calendar date, by the server's clock. A server in a container runs on UTC unless told otherwise, so a team in another time zone would see its stand-up change day in the middle of its day. Set the standard `TZ` variable to your own time zone, such as `Europe/London`, in the app's environment (under `environment:` of the `app` service in `docker-compose.yml`), and restart. Nothing else uses it.

## Health check {#health-check}

The app image checks itself: every 30 seconds it asks its own `/api/health` address, which also makes sure the database answers. `docker compose ps` shows the app as `healthy` or `unhealthy`. Nothing needs setting up.

## Running without the bundled database

If you run the app container yourself rather than through the provided `docker-compose.yml`, it reads these variables directly:

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string, e.g. `postgres://user:password@host:5432/openscrum`. |
| `AUTH_SECRET` | Yes | — | As above. |
| `ENCRYPTION_KEY`, `ENCRYPTION_KEY_PREVIOUS` | No | `AUTH_SECRET` | Optional master key and previous master key for [per-organisation encryption at rest](#encryption-key). |
| `PUBLIC_URL` | Yes | — | As above. There is no default outside Docker Compose. |
| `MULTI_TENANT` | No | `false` | As above. |
| `TRUSTED_PROXIES` | No | This machine and private networks | As above. |
| `RATE_LIMITS` | No | Off, unless `NODE_ENV=production` | Set it to `on` for the [rate limits](./limits). The other limits' settings are as above. |
| `PASSWORD_BREACH_CHECK` | No | Off, unless `NODE_ENV=production` | Set it to `on` for the [password breach check](#password-breach-check). |
| `TERMS_URL`, `PRIVACY_URL`, `SUPPORT_EMAIL` | No | — | As above. |
| `ERROR_ALERT_THRESHOLD`, `ERROR_ALERT_WINDOW_MINUTES` | No | As above | As above. |
| `EMAIL_FROM`, `RESEND_API_KEY`, `SMTP_URL` | No | — | As above. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | — | As above. |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_DISPLAY_NAME`, `OIDC_SCOPES`, `OIDC_ALLOWED_DOMAINS`, `DISABLE_PASSWORD_SIGN_IN` | No | — | As above. |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` | No | — | As above. |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | No | — | As above. |
| `GITLAB_BASE_URL`, `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | No | — | As above. |
| `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | No | — | As above. |
| `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN` | No | — | As above. |
| `TEAMS_BOT_APP_ID`, `TEAMS_BOT_APP_PASSWORD`, `TEAMS_BOT_TENANT_ID` | No | — | As above. |
| `NODE_EXTRA_CA_CERTS` | No | — | Path to a PEM file of extra certificate authorities to trust, for [private CAs](#network-access). |
| `HOST` | No | `0.0.0.0` | Network interface the server listens on. |
| `PORT` | No | `3000` | Port the server listens on. |
