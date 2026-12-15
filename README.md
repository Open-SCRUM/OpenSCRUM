# OpenSCRUM

An open-source tool for running SCRUM meetings — planning, refinement, retrospectives and more — with imports from issue trackers such as Jira and Linear. Host it yourself (the Community edition), or run it as a multi-tenant service from the same code.

> **Status:** early development. Planning poker is the first meeting tool available, with stories imported from Jira Cloud, Jira Data Center or Linear, alongside accounts, organisations, invitations and member management. Retrospectives and backlog refinement are available too.

## Documentation

User and self-hosting documentation lives in [`docs/`](docs) and is built as a website with VitePress. Start with:

- [Feature overview](docs/features/index.md)
- [Sprints](docs/features/sprints.md)
- [Planning poker](docs/features/planning-poker.md)
- [Refinement](docs/features/refinement.md)
- [Sprint reviews](docs/features/sprint-reviews.md)
- [Retrospectives](docs/features/retrospectives.md)
- [Daily stand-ups](docs/features/standups.md)
- [Capacity planning](docs/features/capacity.md)
- [Issue trackers overview](docs/features/issue-trackers.md) ([Jira](docs/features/trackers/jira.md), [Linear](docs/features/trackers/linear.md), [GitHub](docs/features/trackers/github.md), [Azure DevOps](docs/features/trackers/azure-devops.md), [GitLab](docs/features/trackers/gitlab.md))
- [Desktop app](docs/features/desktop-app.md)
- [Self-hosting installation](docs/self-hosting/installation.md)
- [Configuration reference](docs/self-hosting/configuration.md)

**Keep the docs current:** any change to behaviour, settings or install steps should update `docs/` in the same change.

## Self-hosting in short

Requires Docker. Full instructions are in the [installation guide](docs/self-hosting/installation.md).

```bash
echo "AUTH_SECRET=$(openssl rand -base64 32)" > .env
docker compose up -d
```

Then open http://localhost:3000 and follow the setup wizard, which asks for the setup code the server prints in its log (`docker compose logs app`). To serve it over HTTPS on your own domain, see [HTTPS on your own domain](docs/self-hosting/installation.md#https-on-your-own-domain); the option is `docker-compose.https.yml`, which adds Caddy.

## Development

Requires Node.js 24 or newer, pnpm 11 and Docker.

```bash
pnpm install
cp .env.example .env
docker compose up -d db
pnpm dev
```

Set `AUTH_SECRET` in `.env` first (the file explains how). Then open http://localhost:5173. The web app proxies `/api` and `/ws` to the server on port 3000.

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the server and web app with reloading |
| `pnpm test` | Runs the server tests, each test file on a database of its own (see below), and checks that new migrations are backward-compatible |
| `pnpm typecheck` | Typechecks every package |
| `pnpm build` | Builds the web app for production |
| `pnpm db:generate` | Creates a migration after changing the database schema |
| `pnpm --filter @openscrum/server migrate` | Applies the pending migrations and exits, without starting the server |
| `pnpm --filter @openscrum/server encrypt-data --backfill` | Encrypts existing plaintext organisation rows at rest (or `--rotate-master-key` to re-wrap org DEKs and instance secrets) |
| `pnpm docs:dev` | Previews the documentation site with reloading |
| `pnpm docs:build` | Builds the documentation site into `docs/.vitepress/dist` |

Migrations are applied automatically when the server starts. Instances that start together take a database lock, so each migration runs once.

### How the server tests get their database

The server's test files run side by side, one process each, and each file has a database of its own, so they never see each other's data. By default that database is [PGlite](https://pglite.dev): PostgreSQL built for WebAssembly, held in the test's memory and gone when the file ends. A run migrates once (`apps/server/src/testing-snapshot.ts`) and each file starts from a copy. `apps/server/src/testing.ts` sets it up and empties it before each test. Test files reach the app only through that module, which puts the database in place before the configuration is read. The server itself never loads PGlite.

Each file's database takes several hundred megabytes, so `pnpm test` runs half as many files at once as there are processors, but no more than there are gigabytes of memory free. It prints the number it picked. Set `TEST_CONCURRENCY` to choose it yourself. To run one file: `pnpm --filter @openscrum/server test src/teams.test.ts`.

PGlite runs inside the test process and has a single connection. A file that needs more opts into a real PostgreSQL server by importing `testing-postgres.ts` in place of `testing.ts`: it creates a throwaway database on the server in `DATABASE_URL`, named with the process id, migrates it and drops it when the file is done. That is for tests that hold an advisory lock from a second connection (the scheduled jobs), that share real time through `LISTEN`/`NOTIFY` or across processes, or that start the server as a process of its own (`migrate.test.ts`, which makes its own databases). Such a file says why at its top. Keep the list short, as these files are the slow ones and need `docker compose up -d db`.

### Safe database migrations

A deploy runs the new version's migrations while the previous version is still serving, so **every migration must keep working with the previous release's code**. Expand first, and contract in a later release.

**Allowed in one release:** new tables, nullable columns or columns with a default, indexes, and widened (loosened) constraints.

**Over two releases:** dropping or renaming a column or table, `SET NOT NULL`, changing a column's type, and tightening a constraint. In the first release the code stops using the old thing; the migration that removes or tightens it comes in the next.

To rename a column, over several releases:

1. Add the new column (nullable, or with a default), and write to both columns.
2. Backfill the new column from the old one.
3. Switch the reads to the new column.
4. In a later release, drop the old column, with `-- contract: <reason>` at the top of that migration.

`scripts/check-migrations.mjs` runs as part of `pnpm test`, and so in CI. It fails on a new migration that has `DROP TABLE`, `DROP COLUMN`, `RENAME`, `ALTER COLUMN … TYPE`, `SET NOT NULL`, or a constraint dropped and added again, unless the migration has a `-- contract: <reason>` comment saying why the previous release no longer needs what it removes. It only looks at migrations numbered above the one in `apps/server/drizzle/.migration-baseline`.

To migrate ahead of a deploy, without starting the server, run `pnpm --filter @openscrum/server migrate`, or in the Docker image `docker compose run --rm app node apps/server/src/migrate-cli.ts`. It exits 0 when the database is up to date and otherwise prints the error and exits 1.

To try the Docker build with a development `.env`, override the address, since the app is then served on port 3000 rather than by Vite:

```bash
PUBLIC_URL=http://localhost:3000 docker compose up -d --build
```

## Automation

GitHub Actions workflows live in `.github/workflows`:

- **`tests.yml`** runs the typecheck, the server tests (against a real PostgreSQL) and the web build on every pull request.
- **`deploy.yml`** is the release pipeline for pushes to `main`. Each stage runs only if the one before succeeded:
  1. **Test** — the same checks as `tests.yml`.
  2. **Image** — builds the Docker image for x86 and ARM and publishes it to the GitHub Container Registry, tagged `main` and `sha-<commit>`. Version tags such as `v1.2.3` publish `1.2.3`, `1.2` and `latest` instead, and are not deployed.
  3. **Deploy** — copies the Compose files to the server over SSH, has it pull the new image and restart, then checks the site answers. Skipped until the settings below exist.
- **Documentation:** when the repository variable `DOCS_URL` is set, the deploy stage also builds the documentation and copies it to a `docs-site` folder on the server, where Caddy serves it at that address (`docker-compose.docs.yml` and `Caddyfile.docs`). The server opts in by adding `DOCS_URL` and `docker-compose.docs.yml` to its `.env`.

### Deploying to a server

The server needs Docker and a folder (by default `/opt/openscrum`) containing only a `.env`; the pipeline supplies the Compose files. That `.env` holds `AUTH_SECRET`, `POSTGRES_PASSWORD`, `PUBLIC_URL` and:

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml:docker-compose.image.yml
OPENSCRUM_IMAGE=ghcr.io/open-scrum/openscrum:main
```

For the hosted service it also holds `MULTI_TENANT=true` and the email settings (`EMAIL_FROM` and `RESEND_API_KEY`), so that people who sign up have to confirm their address. See [Configuration](docs/self-hosting/configuration.md#email).

`docker-compose.image.yml` makes the app run from the published image instead of being built from source.

In the repository, under Settings → Secrets and variables → Actions:

| Kind | Name | Value |
|---|---|---|
| Variable | `DEPLOY_HOST` | The server's address |
| Variable | `DEPLOY_USER` | The account to sign in as; it must be allowed to run Docker |
| Variable | `DEPLOY_URL` | The site's address, such as `https://scrum.example.com` |
| Variable | `DEPLOY_PATH` | Optional. The folder on the server, if not `/opt/openscrum` |
| Variable | `DEPLOY_STRATEGY` | Optional. `bluegreen` updates without interrupting anyone, by starting the new version beside the old one and switching; see [Zero-downtime deploys](docs/self-hosting/scaling.md#zero-downtime-deploys) |
| Secret | `DEPLOY_SSH_KEY` | A private key that `DEPLOY_USER` accepts |
| Secret | `DEPLOY_KNOWN_HOSTS` | The server's host key, as printed by `ssh-keyscan` |

To roll back, set `OPENSCRUM_IMAGE` on the server to an earlier `sha-<commit>` tag and run `docker compose pull app` then `docker compose up -d`. While the image is private the server must first be signed in to `ghcr.io` (`docker login`) to pull it. Database changes are not undone by a rollback.

## Layout

| Path | Contents |
|---|---|
| `apps/web` | React single-page app (Vite, Tailwind, shadcn/ui, React Router) |
| `apps/server` | Fastify API and WebSocket server (Drizzle, PostgreSQL, Better Auth) |
| `packages/shared` | Types and validation schemas used by both |
| `docs` | Documentation website (VitePress) |

The server runs TypeScript directly using Node's built-in type stripping, so there is no server build step. This means server and shared code must use `.ts` extensions in imports and avoid non-erasable syntax such as enums (the TypeScript config enforces both).

## Web app conventions

- **Components:** `apps/web/src/components/ui` holds [shadcn/ui](https://ui.shadcn.com) components, which are copied into the repository rather than installed. Add another from inside `apps/web` with `pnpm dlx shadcn@latest add <name>`. Pages build on the small set of OpenSCRUM pieces in `apps/web/src/ui.tsx` (forms, fields, confirmations) so they behave the same everywhere.
- **Imports:** `@/` means `apps/web/src`, which is how the shadcn/ui components refer to each other.
- **Colours:** every colour is a token defined in `apps/web/src/index.css`, once for the light theme and once for the dark one. Use the tokens (`bg-card`, `text-muted-foreground`, `bg-primary`, `text-brand-text` and so on) rather than fixed colours, so that both themes and any accent colour keep working.
- **Accent colour:** the organisation's colour is the `--brand` variable, set at runtime. Nothing uses it directly; `--primary`, `--brand-text` and `--brand-soft` are derived from it with its lightness kept in a readable range.
- **Dark by default:** `<html>` carries the `dark` class unless someone has chosen the light theme (see `apps/web/index.html` and `apps/web/src/theme.ts`).

## Architecture rules

OpenSCRUM is built self-hosted first, but the same code also runs as a hosted multi-tenant service. To keep that true:

1. **Every table except users is scoped to an organisation** through an `organization_id` column (the spelling Better Auth uses for its own tables). A self-hosted install simply has one organisation.
2. **Requests act within an organisation.** Server routes resolve the signed-in user and their active organisation (`getOrgContext` in `apps/server/src/app.ts`) and must filter by it.
3. **The only difference between editions is the `MULTI_TENANT` setting**, which controls who may sign up and create organisations (`apps/server/src/auth.ts`). Avoid adding other edition-specific branches.
4. **Real-time state goes through the `PubSub` and `Presence` interfaces** (`apps/server/src/realtime/`), on channels prefixed with the organisation, so they can be backed by Redis when running several server instances. Anything that must survive a restart (votes, estimates) lives in the database, not in memory.
5. **The server is stateless and configured only by environment variables** (`apps/server/src/config.ts`).
6. **Issue trackers are adapters behind the `Tracker` interface** (`apps/server/src/trackers/`), built on each tracker's SDK: `@linear/sdk` for Linear and `jira.js` for Jira. Use the SDK rather than hand-written requests when adding to them. Code that uses a tracker must not depend on which one it is, so that more trackers and other ways of signing in (such as OAuth for the hosted service) can be added without touching it. Organisation content and credentials are encrypted at rest with per-organisation salted DEKs (`apps/server/src/org-crypto.ts` and `apps/server/src/org-codecs.ts`), and tracker tokens are never sent to the browser.

## Licence

[AGPL-3.0](LICENSE)
