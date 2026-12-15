# Configuration

OpenSCRUM is configured with environment variables. With Docker Compose, place them in a `.env` file next to `docker-compose.yml` and apply changes with:

```bash
docker compose up -d
```

Email, SSO providers, tracker OAuth apps, Notion and Slack/Teams bots can also be [configured live in the app](#setting-things-up-in-the-app) without editing `.env` or restarting.

::: tip Setting up SSO, OAuth trackers or Slack/Teams bots?
Those optional setup walkthroughs live on their own page: [External apps, SSO & bots](./external-apps).
:::

## Core settings

| Setting | Required | Default | Purpose |
|---|---|---|---|
| `AUTH_SECRET` | Yes | — | Random secret (≥ 32 chars) signing sessions and deriving default encryption keys. |
| `ENCRYPTION_KEY` | No | `AUTH_SECRET` | Separate master key (≥ 32 chars) for [per-organisation encryption at rest](#encryption-key). |
| `ENCRYPTION_KEY_PREVIOUS` | No | — | Previous master key kept temporarily while [rotating `ENCRYPTION_KEY`](./upgrading-and-backups#rotating-encryption-key). |
| `PUBLIC_URL` | No* | `http://localhost:3000` | Exact browser URL (*required outside Docker Compose). |
| `POSTGRES_PASSWORD` | No | `openscrum` | Password for the bundled PostgreSQL container (applied on first start only). |
| `APP_BIND` | No | `127.0.0.1` | Host interface [port 3000 binds to](#app-bind) when built-in HTTPS is off. |
| `TRUSTED_PROXIES` | No | Loopback & private CIDRs | Proxies whose `X-Forwarded-For` header is [trusted](#trusted-proxies). |
| `COMPOSE_FILE` | No | — | Set to `docker-compose.yml:docker-compose.https.yml` for [built-in HTTPS](./installation#https-on-your-own-domain). |
| `MULTI_TENANT` | No | `false` | Open public sign-up (`true` requires [email](#email) in `.env`). |
| `INSTANCE_ADMIN_EMAILS` | No | — | Comma-separated emails of [instance administrators](#instance-admin-emails). |
| `REALTIME` | No | `memory` | Set to `postgres` to [scale across multiple instances](./scaling). |
| `SHUTDOWN_TIMEOUT` | No | `10` | Graceful-shutdown wait in seconds before [cutting in-flight requests](#shutdown-timeout). |
| `RATE_LIMITS` | No | On (in Docker) | Enable/disable per-minute API rate limits. See [Limits](./limits). |
| `PASSWORD_BREACH_CHECK` | No | On (in Docker) | Check new passwords against Have I Been Pwned (`off` for air-gapped installs). |
| `ERROR_ALERT_THRESHOLD` | No | `20` hosted / `0` off | Error count within the alert window that triggers an [operator alert](./operator-dashboard#error-alerts). |
| `ERROR_ALERT_WINDOW_MINUTES` | No | `10` | Window size (`1–60` minutes) for [error alerts](./operator-dashboard#error-alerts). |
| `EMAIL_FROM`, `RESEND_API_KEY`, `SMTP_URL` | No | — | Outbound [email](#email) via Resend or SMTP. |
| `TERMS_URL`, `PRIVACY_URL`, `SUPPORT_EMAIL` | No | — | Optional legal and support links ([details](#terms-and-support)). |
| `SOURCE_URL` | No | GitHub repo | AGPLv3 [source code link](#source-code) shown in the app. |
| `RELEASE` | No | `dev` | Build commit stamped on [recorded errors](./operator-dashboard#recent-errors) (set automatically in release images). |

### Optional external app variables

For full registration steps and redirect URLs, see [External apps, SSO & bots](./external-apps):

| Feature | Variables | Setup guide |
|---|---|---|
| Microsoft / Google SSO | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | [Microsoft](./external-apps#sign-in-with-microsoft) · [Google](./external-apps#sign-in-with-google) |
| OpenID Connect (OIDC) | `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_DISPLAY_NAME`, `OIDC_SCOPES`, `OIDC_ALLOWED_DOMAINS`, `DISABLE_PASSWORD_SIGN_IN` | [OIDC](./external-apps#sign-in-with-oidc) · [SSO-only](./external-apps#disable-password-sign-in) |
| Tracker OAuth apps | `LINEAR_CLIENT_*`, `JIRA_CLIENT_*`, `GITHUB_APP_*`, `GITHUB_CLIENT_*`, `GITLAB_BASE_URL`, `GITLAB_CLIENT_*` | [Linear & Jira](./external-apps#connect-with-linear-and-jira) · [GitHub](./external-apps#connect-with-github) · [Azure DevOps](./external-apps#connect-with-azure-devops) · [GitLab](./external-apps#connect-with-gitlab) |
| Notion OAuth | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | [Notion](./external-apps#connect-with-notion) |
| Two-way Slack & Teams bots | `SLACK_SIGNING_SECRET`, `SLACK_BOT_TOKEN`, `TEAMS_BOT_APP_ID`, `TEAMS_BOT_APP_PASSWORD`, `TEAMS_BOT_TENANT_ID` | [Slack](./external-apps#slack-bot) · [Teams](./external-apps#microsoft-teams-bot) |

## Security, networking & keys

### `AUTH_SECRET` {#auth-secret}

Keep this private and never change it on an active install. Changing it signs everyone out and — if no separate [`ENCRYPTION_KEY`](#encryption-key) is set — makes encrypted organisation data and stored tokens unreadable. [Installation](./installation#_2-create-the-settings-file) shows how to generate one.

### `ENCRYPTION_KEY` and `ENCRYPTION_KEY_PREVIOUS` {#encryption-key}

Each organisation's content (meeting names, stories, retro cards, stand-up answers, action items, team names, tracker tokens, webhooks and chat URLs) is encrypted at rest with a unique 256-bit data encryption key (DEK), wrapped using `HKDF-SHA256` + `AES-256-GCM` from the master key and a random 32-byte per-organisation salt.

- When `ENCRYPTION_KEY` is unset, `AUTH_SECRET` is used as the master key automatically.
- Set `ENCRYPTION_KEY` (at least 32 random chars, e.g. `openssl rand -base64 32`) to separate data encryption from session signing.
- Set `ENCRYPTION_KEY_PREVIOUS` temporarily during [key rotation](./upgrading-and-backups#rotating-encryption-key), then remove it once re-wrapping completes.

### `PUBLIC_URL` {#public-url}

Must match the exact URL in the browser's address bar (scheme, host and port). Sign-in requests, state-changing browser requests and WebSocket connections from mismatched origins are rejected to protect against CSRF. API-token requests and non-browser clients (such as `curl`) are unaffected. With [built-in HTTPS](./installation#https-on-your-own-domain), Caddy also uses this address for TLS certificates.

### `APP_BIND` {#app-bind}

Without built-in HTTPS, Docker Compose publishes port 3000 on `127.0.0.1` only (`http://localhost:3000`, reachable by a local reverse proxy). Set `APP_BIND=0.0.0.0` (or a specific interface IP) only for private-network trials — traffic over port 3000 is unencrypted HTTP. Ignored when built-in HTTPS is enabled. Read by Docker Compose, not the app.

### `TRUSTED_PROXIES` {#trusted-proxies}

Comma-separated IPs or CIDRs whose `X-Forwarded-For` header is trusted for rate limiting and session IP logging. OpenSCRUM walks `X-Forwarded-For` from right to left, skipping trusted proxies and taking the first untrusted address so clients cannot spoof their IP.

Defaults to `127.0.0.0/8, ::1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16` (covering built-in Caddy and local/Docker proxies). If users reach OpenSCRUM directly on a private network via `APP_BIND`, restrict `TRUSTED_PROXIES` to your proxy IP only (e.g. `TRUSTED_PROXIES=172.18.0.10`). Invalid entries prevent startup.

### `PASSWORD_BREACH_CHECK` {#password-breach-check}

Passwords must be 12–128 characters and not found in known breaches via [Have I Been Pwned](https://haveibeenpwned.com/Passwords) (k-anonymity: only the first 5 characters of the SHA-1 hash are sent to `api.pwnedpasswords.com`). On by default in the Docker image; set `PASSWORD_BREACH_CHECK=off` for offline/air-gapped installs.

### Security reports {#security-txt}

Every instance serves `/.well-known/security.txt` ([RFC 9116](https://www.rfc-editor.org/rfc/rfc9116)) pointing to `support@open-scrum.com` and the [security policy](https://github.com/Open-SCRUM/OpenSCRUM/blob/main/SECURITY.md), with `Canonical` derived from `PUBLIC_URL`.

## Runtime, operations & multi-tenancy

### `POSTGRES_PASSWORD`

Applied only when the PostgreSQL volume is first initialised. Changing it later also requires updating the role password inside PostgreSQL. Startup logs a reminder if left at the default `openscrum`.

### `SHUTDOWN_TIMEOUT` {#shutdown-timeout}

Seconds OpenSCRUM waits for in-flight requests during [graceful shutdown](./upgrading-and-backups#restarts). Keep it below the `app` service's `stop_grace_period` in `docker-compose.yml` (30s).

### Limits {#limits}

API rate limits, daily invitation caps and organisation quotas protect public servers from abuse. See [Limits](./limits) for every limit, default and override variable.

### `INSTANCE_ADMIN_EMAILS` {#instance-admin-emails}

Defines who can open **Instance settings** and the [Operator dashboard](./operator-dashboard):

- **Self-hosted (`MULTI_TENANT=false`):** organisation owners are automatically instance administrators (plus anyone listed here).
- **Hosted (`MULTI_TENANT=true`):** only addresses listed here (e.g. `ops@example.com`), once their email is verified. Sign up with your admin address before opening registration publicly.

### `MULTI_TENANT` {#multi-tenant}

- `false` (default): **Single-organisation self-hosted mode.** First signup creates the organisation; everyone else joins by invitation.
- `true`: **Public hosted mode.** Anyone can sign up and create an isolated organisation. Requires [email](#email) configured in `.env` (saved-in-app email does not satisfy the startup check).

::: warning
Only enable `MULTI_TENANT=true` if you intend to operate a public multi-organisation service.
:::

### Terms, privacy policy and support {#terms-and-support}

- **`TERMS_URL` & `PRIVACY_URL`:** must be set together. Adds legal links to the sign-up page and account menu.
- **`SUPPORT_EMAIL`:** adds **Contact support** to the account menu.

### Source code {#source-code}

OpenSCRUM is licensed under the [GNU AGPLv3](https://github.com/Open-SCRUM/OpenSCRUM/blob/main/LICENSE). The app links to **Source code** in the account menu and guest footer (defaulting to `https://github.com/Open-SCRUM/OpenSCRUM`). If you run a modified copy over a network, set `SOURCE_URL` to your source repository.

### Deleted accounts {#deleted-accounts}

When a user [deletes their account](/features/accounts-and-organisations#deleting-your-account), their name, email, sessions, sign-in methods and pending invitations are removed. Historical votes, cards, stand-up answers and action items remain intact under **Former member**.

## Email {#email}

OpenSCRUM runs without email, or enables **address verification**, **password reset**, **emailed invitations**, **due-date reminders** and **async 3-hour deadline reminders** once configured.

Set `EMAIL_FROM` plus **one** of `RESEND_API_KEY` or `SMTP_URL` (setting neither provider or both prevents startup):

| Setting | Example | Notes |
|---|---|---|
| `EMAIL_FROM` | `OpenSCRUM <noreply@scrum.example.com>` | Must be authorised by your mail provider. |
| `RESEND_API_KEY` | `re_123…` | API key from [Resend](https://resend.com) with a verified sending domain. |
| `SMTP_URL` | `smtps://user:pass@smtp.example.com:465` | `smtps://` for implicit TLS (port 465) or `smtp://` for STARTTLS (port 587). Percent-encode special characters like `@` or `:` in credentials. |

Accounts created before email is enabled are prompted to verify their address on their next sign-in.

## Setting things up in the app {#setting-things-up-in-the-app}

Instance administrators can configure Email, SSO providers, Tracker OAuth apps, Notion, Slack/Teams bots and Instance webhooks live in **Account menu → Instance settings** (or during the [first-start wizard](./installation#first-start)):

- **Instant effect:** changes apply immediately without restarting (and sync across replicas when scaling).
- **Encrypted secrets:** API keys, client secrets and SMTP URLs are encrypted in the database and never shown again (only their last 4 characters).
- **Environment wins:** any variable set in `.env` takes precedence and shows as read-only ("Set by the server's environment").
- **Env-only variables:** `DATABASE_URL`, `AUTH_SECRET`, `ENCRYPTION_KEY`, `PUBLIC_URL` and `MULTI_TENANT` can only be set in the environment.

## Network access and private certificate authorities {#network-access}

The server makes outbound HTTPS requests to configured SSO providers, issue trackers (including self-managed Jira Data Center / GitLab), webhooks, chat bots and `api.pwnedpasswords.com` (unless `PASSWORD_BREACH_CHECK=off`). Ensure the server host has DNS and firewall access to each destination.

OpenSCRUM never disables TLS verification. To trust a company/private CA (e.g. for internal Jira Data Center or self-managed GitLab), mount the PEM bundle and set `NODE_EXTRA_CA_CERTS` in a `docker-compose.override.yml`:

```yaml
services:
  app:
    environment:
      NODE_EXTRA_CA_CERTS: /certs/company-ca.pem
    volumes:
      - ./company-ca.pem:/certs/company-ca.pem:ro
```

Then run `docker compose up -d`. `NODE_EXTRA_CA_CERTS` extends Node's built-in root store without breaking public HTTPS connections.

## Time zone {#time-zone}

[Daily stand-ups](/features/standups) roll over at midnight by the server's clock. Set `TZ` (e.g. `TZ=Europe/London`) on the `app` service in `docker-compose.yml` and restart.

## Health check {#health-check}

The Docker image probes `/api/health` (including PostgreSQL connectivity) every 30 seconds automatically; check status with `docker compose ps`.

## Running without the bundled database

When running the OpenSCRUM container or Node server against your own PostgreSQL instance instead of `docker-compose.yml`, pass all applicable settings from [Core settings](#core-settings) directly plus:

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string, e.g. `postgres://user:password@host:5432/openscrum`. |
| `PUBLIC_URL` | Yes | — | Required outside Docker Compose (no default). |
| `HOST` | No | `0.0.0.0` | Network interface the HTTP server binds to. |
| `PORT` | No | `3000` | Port the HTTP server listens on. |
| `NODE_EXTRA_CA_CERTS` | No | — | Path to a PEM file of extra CAs to trust ([details](#network-access)). |

Note that `RATE_LIMITS` and `PASSWORD_BREACH_CHECK` default to **off** outside Docker unless `NODE_ENV=production` is set (or explicitly enabled with `on`).
