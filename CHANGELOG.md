# Changelog

All notable changes to OpenSCRUM. Versions follow [semantic versioning](https://semver.org/). Until 1.0, a minor version (0.2, 0.3, …) may need you to change something when you upgrade, and says what under **Upgrading**; a patch version (0.1.1) never does.

Each release is published as the container images `ghcr.io/open-scrum/openscrum:<version>`, `:<major>.<minor>` and `:latest`. See [Upgrading](docs/self-hosting/upgrading-and-backups.md#upgrading) for how to move to a new one.

## 0.1.0 (26 November 2026)

The first release.

### What is in it

- **Meetings:**
  - planning poker, live or async
  - refinement
  - retrospectives on boards you choose or make yourself
  - team health checks
  - daily stand-ups
  - capacity planning
  - a Home page showing what is happening now
- **Jira and Linear:** import stories, and send estimates, edits, action items and new issues back.
- **Organisations and teams:**
  - organisations, teams, roles and invitations
  - sign-in with a password, Microsoft or Google
  - per-team settings
  - English and German
- **Integrations:** an API with personal tokens, an MCP server, organisation webhooks and instance webhooks.
- **Running it:**
  - an operator dashboard, instance settings and first-run setup
  - data retention, nightly backups with an off-site copy, and blue/green deploys
  - more than one instance on one database
- **Editions:** self-hosted for one organisation, or as a hosted service for many.

### Changes since the pre-launch review

- **A first run** that leads a new organisation to its first meeting:
  - an invite step, inviting several people at once with a role each
  - a getting-started checklist on Home
  - a one-click sample planning session
- **Limits:**
  - rate limits on every API route, counted in the database and shared between instances
  - tighter limits on signing in, guest joins, tracker calls, webhook tests and invitations
  - a growing wait after repeated wrong passwords for one email address
  - daily caps on invitations and on new organisations
  - quotas per organisation on meetings and stories

  See [Limits](docs/self-hosting/limits.md).
- **Live meetings:**
  - messages are capped at 4 KB
  - connections are capped per person and per address
  - reloads caused by joins and leaves are batched
- **Safer defaults for self-hosting:**
  - the plain `docker compose up` port listens on this machine only
  - `X-Forwarded-For` is only believed from `TRUSTED_PROXIES`
  - a warning when the database password is the default
  - a hosted instance refuses to start without email
  - instance-admin rights need a verified address
- **Passwords:**
  - 12 to 128 characters
  - checked against known breaches with Have I Been Pwned (only a 5-character hash prefix is sent), unless `PASSWORD_BREACH_CHECK=off`
  - an instance administrator can make a one-time reset link, and `reset-password-cli.ts` makes one from the server, so an instance without email is never locked out
- **Other security:**
  - requests from other sites' pages are refused (an `Origin` check)
  - HSTS with `includeSubDomains`, and `Cross-Origin-Opener-Policy`
  - guest links can expire
  - API tokens can't change organisation settings
  - more address ranges are blocked for webhooks
  - secrets are kept out of the server logs
- **Reporting security problems:** `SECURITY.md` and `/.well-known/security.txt`. A "Source code" link in the app, set by `SOURCE_URL`.
- **Operations:**
  - deploys back up the databases before changing them
  - `update-services.sh` updates PostgreSQL, Caddy and Umami
  - an alert by email or instance webhook when errors spike
- **Fixes:** the docs have a favicon, and archived meeting lists show only the chosen team's meetings.

### Upgrading

For anyone who ran OpenSCRUM from `main` before this release:

- **Port 3000.** Plain `docker compose up` now publishes the app on `127.0.0.1` only. If you reached it from other machines without a proxy, set `APP_BIND=0.0.0.0` in `.env`. Installs behind the bundled Caddy are not affected.
- **Behind your own proxy.** If your proxy is not on this machine or a private network, list it in `TRUSTED_PROXIES`. Otherwise every request looks as if it came from the proxy, and shares one rate limit.
- **Hosted mode needs email.** With `MULTI_TENANT=true`, the server does not start until email is set up.
- **Passwords.** Existing passwords keep working. New and changed ones need at least 12 characters.
- **Deploying.** The deploy now needs `backup.sh` next to `.env`. The automatic deploy copies it there; the blue/green script stops with a message if it is missing.
