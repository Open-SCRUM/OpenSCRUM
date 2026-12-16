<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/openscrum-lockup-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/openscrum-lockup-light.svg" />
  <img alt="OpenSCRUM" src="brand/openscrum-lockup-light.svg" height="44" />
</picture>

<h3>Calm ceremonies. Clear verdicts.</h3>

<p>
  An open-source workspace for running every SCRUM ceremony — planning poker, refinement, sprint reviews, retrospectives, daily stand-ups, health checks and capacity planning — self-hosted or as a cloud service.
</p>

<p>
  <a href="https://app.open-scrum.com"><strong>OpenSCRUM Cloud</strong></a>
  &nbsp;·&nbsp;
  <a href="https://open-scrum.com">Website</a>
  &nbsp;·&nbsp;
  <a href="https://downloads.open-scrum.com">Desktop App</a>
  &nbsp;·&nbsp;
  <a href="docs/features/index.md">Documentation</a>
  &nbsp;·&nbsp;
  <a href="docs/self-hosting/installation.md">Self-Hosting</a>
  &nbsp;·&nbsp;
  <a href="brand/README.md">Brand Kit</a>
</p>

<p>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-6366f1?style=flat-square" /></a>
  <a href="https://github.com/Open-SCRUM/OpenSCRUM/actions/workflows/tests.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Open-SCRUM/OpenSCRUM/tests.yml?branch=main&label=tests&style=flat-square" /></a>
  <img alt="Node 24+" src="https://img.shields.io/badge/node-24%2B-20222a?style=flat-square" />
  <img alt="Docker ready" src="https://img.shields.io/badge/docker-ready-20222a?style=flat-square" />
</p>

<br />

<img src="brand/openscrum-og.png" alt="OpenSCRUM — Calm ceremonies. Clear verdicts." width="820" />

</div>

---

## Why OpenSCRUM

OpenSCRUM is designed around **"The Quiet Room, with a Moment"** — a calm, keyboard-friendly workspace held to the craft of Linear and GitHub, with zero gamification and zero individual surveillance. The same codebase runs as a single-command self-hosted Community install or a multi-tenant cloud service.

| Area | Capabilities |
| --- | --- |
| **Ceremonies (Live & Async)** | [Planning poker](docs/features/planning-poker.md) with Fist of Five confidence votes & reference stories, [backlog refinement](docs/features/refinement.md), [sprint reviews](docs/features/sprint-reviews.md), [retrospectives](docs/features/retrospectives.md), [daily stand-ups](docs/features/standups.md), [team health checks](docs/features/health-checks.md), [capacity planning](docs/features/capacity.md), [action items](docs/features/action-items.md), and a unified [Sprint hub](docs/features/sprints.md). |
| **Issue Trackers** | Import stories, write back agreed estimates and edits, create splits, and export action items to [Jira (Cloud & Data Center)](docs/features/trackers/jira.md), [Linear](docs/features/trackers/linear.md), [GitHub Issues](docs/features/trackers/github.md), [Azure DevOps](docs/features/trackers/azure-devops.md), and [GitLab Issues](docs/features/trackers/gitlab.md). |
| **Integrations & Automation** | Two-way [Slack & Microsoft Teams](docs/features/chat-notifications.md) bots, summary publishing to Confluence, Notion & Linear Documents ([exports](docs/features/exports.md)), PDF/Markdown exports, [REST API](docs/features/api.md), [webhooks](docs/features/webhooks.md), [Zapier & n8n](docs/features/integrations.md) apps, and an [MCP server](docs/features/mcp.md). |
| **Privacy & Security** | Per-organisation encryption at rest (salted DEKs), anonymous retros & health checks, team-level [insights](docs/features/insights.md) with zero individual tracking, OIDC / Microsoft Entra / Google Workspace SSO, audit logs, configurable [data retention](docs/features/data-retention.md), and WCAG 2.2 AA [accessibility](docs/features/accessibility.md). |
| **Craft & Experience** | Dark-first neutral palette with mirrored light mode, per-organisation custom accent colours with automatic luminance contrast switching, dedicated Presenter View for screen-sharing, optional [desktop app](docs/features/desktop-app.md) (Windows, macOS, Linux), and multi-language support. |

---

## Self-Hosting Quick Start

Requires Docker. Full instructions live in the [installation guide](docs/self-hosting/installation.md).

```bash
echo "AUTH_SECRET=$(openssl rand -base64 32)" > .env
docker compose up -d
```

Open `http://localhost:3000` and complete the setup wizard using the setup code printed in `docker compose logs app`. To serve over HTTPS on your own domain with automatic Let's Encrypt certificates via Caddy, see [HTTPS on your own domain](docs/self-hosting/installation.md#https-on-your-own-domain) (`docker-compose.https.yml`).

Prefer not to self-host? Start immediately on **[OpenSCRUM Cloud](https://app.open-scrum.com)**.

---

## Documentation

User and operator documentation lives in [`docs/`](docs) (built with VitePress):

- **Getting started:** [Overview](docs/features/index.md) · [Getting started](docs/features/getting-started.md) · [Sprints](docs/features/sprints.md) · [Desktop app](docs/features/desktop-app.md) · [Appearance](docs/features/appearance.md)
- **Issue trackers:** [Overview](docs/features/issue-trackers.md) · [Jira](docs/features/trackers/jira.md) · [Linear](docs/features/trackers/linear.md) · [GitHub](docs/features/trackers/github.md) · [Azure DevOps](docs/features/trackers/azure-devops.md) · [GitLab](docs/features/trackers/gitlab.md)
- **Self-hosting:** [Installation](docs/self-hosting/installation.md) · [Configuration](docs/self-hosting/configuration.md) · [External apps & SSO](docs/self-hosting/external-apps.md) · [Scaling & zero-downtime](docs/self-hosting/scaling.md) · [Upgrading & backups](docs/self-hosting/upgrading-and-backups.md)

> **Note for contributors:** any change to behaviour, settings, or install steps should update `docs/` in the same change.

---

## Development

Requires **Node.js 24+**, **pnpm 11**, and **Docker**.

```bash
pnpm install
cp .env.example .env
docker compose up -d db
pnpm dev
```

Set `AUTH_SECRET` in `.env` first (the file explains how), then open `http://localhost:5173`. The web app proxies `/api` and `/ws` to the server on port `3000`.

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the server and web app with hot reloading |
| `pnpm test` | Runs server tests (each file on its own database) and checks migration backward-compatibility |
| `pnpm typecheck` | Typechecks every workspace package and e2e suite |
| `pnpm build` | Builds the web app for production |
| `pnpm db:generate` | Generates a Drizzle migration after schema changes |
| `pnpm --filter @openscrum/server migrate` | Applies pending migrations and exits without starting the server |
| `pnpm --filter @openscrum/server encrypt-data --backfill` | Encrypts existing plaintext organisation rows at rest (or `--rotate-master-key` to re-wrap DEKs and secrets) |
| `pnpm docs:dev` | Previews the VitePress documentation site with reloading |
| `pnpm docs:build` | Builds the documentation site into `docs/.vitepress/dist` |

Migrations apply automatically on server startup under a database lock, so concurrent instances run each migration once.

---

## Repository Layout

| Path | Contents |
| --- | --- |
| `apps/web` | React single-page app (Vite, Tailwind CSS, shadcn/ui, React Router, Geist) |
| `apps/server` | Fastify API and WebSocket server (Drizzle ORM, PostgreSQL, Better Auth) |
| `packages/shared` | Shared TypeScript types and Zod validation schemas |
| `packages/mcp` | Model Context Protocol (MCP) server for OpenSCRUM |
| `packages/n8n-nodes-openscrum` | Official n8n workflow nodes and triggers |
| `packages/zapier-openscrum` | Official Zapier integration app |
| `docs` | Documentation website (VitePress) |
| `brand` | Brand guidelines, vector logo marks, lockups, Open Graph cards & interactive board |
| `e2e` | Playwright end-to-end and accessibility test suite |

The server runs TypeScript directly using Node's built-in type stripping (no server build step). Server and shared code must therefore use `.ts` extensions in imports and avoid non-erasable syntax such as `enum` (enforced by TypeScript config).

---

## Engineering Reference

<details>
<summary><strong>Server test databases (PGlite &amp; PostgreSQL)</strong></summary>

<br />

The server's test files run side by side, one process each, with their own isolated database so files never see each other's data. By default that database is [PGlite](https://pglite.dev) (PostgreSQL compiled to WebAssembly, held in test memory). A run migrates once (`apps/server/src/testing-snapshot.ts`) and each file starts from a copy via `apps/server/src/testing.ts`. The server itself never loads PGlite.

Each file's database uses several hundred megabytes, so `pnpm test` runs half as many files at once as CPU cores, capped by free gigabytes of memory. Override with `TEST_CONCURRENCY`. To run a single file:

```bash
pnpm --filter @openscrum/server test src/teams.test.ts
```

Tests that need multiple connections (advisory locks for scheduled jobs, `LISTEN`/`NOTIFY` across processes, or spawning the server process as in `migrate.test.ts`) opt into real PostgreSQL via `testing-postgres.ts`, creating and dropping a throwaway database on `DATABASE_URL` (`docker compose up -d db`).

</details>

<details>
<summary><strong>Safe zero-downtime database migrations</strong></summary>

<br />

Deploys run new migrations while the previous version is still serving, so **every migration must stay compatible with the previous release's code**. Expand first, and contract in a later release:

- **Allowed in one release:** new tables, nullable columns or columns with defaults, indexes, and widened constraints.
- **Over two releases:** dropping or renaming a column/table, `SET NOT NULL`, changing a column's type, or tightening a constraint. Stop reading/writing the old column in release 1, then contract in release 2 with a `-- contract: <reason>` comment at the top of the migration.

To rename a column safely:
1. Add the new column (nullable or defaulted) and write to both.
2. Backfill the new column from the old one.
3. Switch reads to the new column.
4. In a later release, drop the old column with `-- contract: <reason>`.

`scripts/check-migrations.mjs` enforces this during `pnpm test` and CI for migrations above `apps/server/drizzle/.migration-baseline`. Run migrations ahead of a deploy with `pnpm --filter @openscrum/server migrate` or `docker compose run --rm app node apps/server/src/migrate-cli.ts`.

To test the production Docker build locally with a dev `.env`:

```bash
PUBLIC_URL=http://localhost:3000 docker compose up -d --build
```

</details>

<details>
<summary><strong>CI/CD automation &amp; server deployment</strong></summary>

<br />

GitHub Actions workflows live in `.github/workflows`:

- **`tests.yml`** — runs typecheck, server tests (against real PostgreSQL), and web build on every pull request.
- **`deploy.yml`** — release pipeline on pushes to `main`:
  1. **Test** — same checks as `tests.yml`.
  2. **Image** — builds multi-arch (x86/ARM) Docker images and publishes to GHCR (`main`, `sha-<commit>`, and semantic tags such as `1.2.3`, `1.2`, `latest`).
  3. **Deploy** — syncs Compose files over SSH, pulls the new image, restarts, and verifies health.
- **Documentation** — when `DOCS_URL` is configured, builds VitePress docs into `docs-site` served via `docker-compose.docs.yml` and `Caddyfile.docs`.

On the target server, `/opt/openscrum/.env` holds `AUTH_SECRET`, `POSTGRES_PASSWORD`, `PUBLIC_URL`, plus:

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml:docker-compose.image.yml
OPENSCRUM_IMAGE=ghcr.io/open-scrum/openscrum:main
```

For multi-tenant hosted mode, also set `MULTI_TENANT=true`, `EMAIL_FROM`, and `RESEND_API_KEY` (see [Configuration](docs/self-hosting/configuration.md#email)).

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `DEPLOY_HOST` | Target server hostname or IP |
| Variable | `DEPLOY_USER` | SSH user allowed to run Docker |
| Variable | `DEPLOY_URL` | Public URL (e.g. `https://scrum.example.com`) |
| Variable | `DEPLOY_PATH` | Optional. Server directory (default `/opt/openscrum`) |
| Variable | `DEPLOY_STRATEGY` | Optional. `bluegreen` for [zero-downtime deploys](docs/self-hosting/scaling.md#zero-downtime-deploys) |
| Secret | `DEPLOY_SSH_KEY` | Private SSH key accepted by `DEPLOY_USER` |
| Secret | `DEPLOY_KNOWN_HOSTS` | Host key from `ssh-keyscan` |

To roll back, point `OPENSCRUM_IMAGE` to an earlier `sha-<commit>` tag and run `docker compose pull app && docker compose up -d` (database migrations are not reverted).

</details>

<details>
<summary><strong>Web app conventions &amp; design system</strong></summary>

<br />

- **Design system:** see [`apps/web/DESIGN.md`](apps/web/DESIGN.md) and [`brand/README.md`](brand/README.md).
- **Components:** `apps/web/src/components/ui` holds copied [shadcn/ui](https://ui.shadcn.com) primitives (add new ones inside `apps/web` with `pnpm dlx shadcn@latest add <name>`). Pages compose shared OpenSCRUM pieces from `apps/web/src/ui.tsx` (`Logo`, `Wordmark`, `PageHeader`, `Sections`, `Form`, `ConfirmDialog`).
- **Imports:** `@/` maps to `apps/web/src`.
- **Colours:** every colour is an OKLCH token in `apps/web/src/index.css` for both dark and light themes. Always use semantic tokens (`bg-panel`, `text-fg-muted`, `bg-primary`, `text-brand-text`) rather than hardcoded colours.
- **Organisation accent:** `--brand` is set at runtime and derived into WCAG-safe `--primary`, `--primary-foreground`, `--brand-text`, and `--brand-soft`.
- **Dark by default:** `<html>` carries `.dark` unless the user switches to light mode (`apps/web/index.html`, `apps/web/src/theme.ts`).

</details>

<details>
<summary><strong>Architecture rules</strong></summary>

<br />

OpenSCRUM is self-hosted first while running identically as a multi-tenant service:

1. **Every table except `users` is organisation-scoped** via `organization_id`. A self-hosted install simply has one organisation.
2. **Requests act within an organisation.** Routes resolve the signed-in user and active organisation (`getOrgContext` in `apps/server/src/app.ts`) and filter strictly by it.
3. **`MULTI_TENANT` is the sole edition switch** (`apps/server/src/auth.ts`). Avoid scattering edition-specific branches elsewhere.
4. **Real-time state goes through `PubSub` and `Presence`** (`apps/server/src/realtime/`) on organisation-prefixed channels so Redis can back multi-instance deployments. Durable state lives in PostgreSQL.
5. **The server is stateless** and configured strictly through environment variables (`apps/server/src/config.ts`).
6. **Issue trackers sit behind the `Tracker` interface** (`apps/server/src/trackers/`), using official SDKs where available (`@linear/sdk`, `jira.js`). Organisation content and credentials are encrypted at rest with per-organisation salted DEKs (`apps/server/src/org-crypto.ts`, `apps/server/src/org-codecs.ts`), and tracker tokens never leave the server.

</details>

---

## Contributing, Security & Licence

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) and [contributing translations](docs/contributing-translations.md).
- **Security:** Report vulnerabilities privately following [SECURITY.md](SECURITY.md).
- **Brand Assets:** Official marks, lockups, and usage rules live in [`brand/`](brand/README.md).
- **Licence:** [AGPL-3.0](LICENSE)
