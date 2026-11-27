# Changelog

All notable changes to OpenSCRUM. Versions follow [semantic versioning](https://semver.org/). Until 1.0, a minor version (0.2, 0.3, …) may need you to change something when you upgrade, and says what under **Upgrading**; a patch version (0.1.1) never does.

Each release is published as the container images `ghcr.io/open-scrum/openscrum:<version>`, `:<major>.<minor>` and `:latest`. See [Upgrading](https://docs.open-scrum.com/self-hosting/upgrading-and-backups#upgrading) for how to move to a new one.

## 0.2.0 (27 November 2026)

### Added

- **Guests in more meetings:** guests join retrospectives, refinement meetings and health checks by link, as in planning poker, with an optional expiry. Retro authors and health-check votes stay anonymous.
- **Observers in planning poker:** anyone, guests included, can watch without being counted as not having voted.
- **A team action list:** every open item from a team's retrospectives, health checks and stand-ups, with owners, due dates, a status and optional reminder emails, shown in every meeting until it's done or dropped. Health-check items can be sent to a tracker.
- **Slack and Microsoft Teams messages** per team: a meeting started, an async meeting about to close, and a meeting ended with a summary. See [Slack and Microsoft Teams](https://docs.open-scrum.com/features/chat-notifications).
- **Retrospective templates:** 21 in all, with a picker that shows each one, and an optional icebreaker.
- **Recurring retrospectives and health checks**, with an `.ics` invite and Google Calendar and Outlook links.
- **GitHub Issues and Azure DevOps Services as trackers**, everywhere Jira and Linear work. Team tracker defaults now cover every tracker. See [Issue trackers](https://docs.open-scrum.com/features/issue-trackers).
- **PDF exports** of every meeting summary, and **publishing summaries to Confluence Cloud**. See [Exports](https://docs.open-scrum.com/features/exports).
- **Accessibility:** an audit against WCAG 2.2 AA fixed 15 failures, and an automated check now runs on every change. See [Accessibility](https://docs.open-scrum.com/features/accessibility).
  - The fixes include: single-key shortcuts can be turned off, every page has its own title, a "Skip to content" link, visible focus everywhere, and higher-contrast field edges.

### Changed

- `backup.sh` and `update-services.sh` refuse to run as anyone but the owner of the install folder. Run as root, they made dumps that the nightly backup couldn't copy off-site.

### Upgrading

- **The database changes** apply by themselves, and the deploy backs up first.
- **New integrations need setup first:**
  - GitHub needs a GitHub App, set up in instance settings or with the `GITHUB_APP_*` settings.
  - "Connect with Azure DevOps" needs a Microsoft Entra app registration. A personal access token works without one.
  - Confluence needs Jira connected again, to grant its scopes.

  See [Issue trackers](https://docs.open-scrum.com/features/issue-trackers).
- **Run `update-services.sh` as the install folder's owner,** for example `sudo -u deploy sh update-services.sh`.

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

  See [Limits](https://docs.open-scrum.com/self-hosting/limits).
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
