# Running more than one instance

By default OpenSCRUM runs as a single server, and that is all most installs ever need. This page is for running two or more copies of the server side by side, which a hosted service does for updates that never interrupt a meeting and to spread the load.

## When you need it

You need more than one instance only if:

- You want to update the server without anyone in a meeting noticing. With one instance, a restart drops everyone's live connection for a few seconds. Their pages reconnect by themselves, but they notice.
- One server is no longer enough for the number of people connected at once.

If neither applies, leave this page alone. A single instance needs no extra settings and is the simplest way to run.

## How it works

Live updates and the list of who is in a meeting normally live in the server's memory, so two people in the same meeting who are connected to different servers would never see each other. Setting `REALTIME` to `postgres` shares them through the PostgreSQL database that OpenSCRUM already uses:

- Messages travel over PostgreSQL's built-in `LISTEN`/`NOTIFY`. Each instance keeps one extra connection to the database for listening.
- Who is in a meeting is kept in a small table, `realtime_presence`. Each instance refreshes its own entries every few seconds and removes them when it shuts down cleanly. If an instance is killed or loses power, its entries expire after about 30 seconds and its people drop out of the list.
- Changes to the [instance settings](./configuration#setting-things-up-in-the-app) reach every instance, so a saved setting applies everywhere without a restart.

Nothing else is needed: no Redis, no message broker, no extra container.

## The `REALTIME` setting {#realtime}

| Value | Meaning |
|---|---|
| `memory` (default) | Live state stays in the server's memory. For a single instance. |
| `postgres` | Live state is shared through the database. For one or more instances. |

Give every instance the same value, and the same `DATABASE_URL`, `AUTH_SECRET` and `PUBLIC_URL`. An instance left on `memory` does not take part in sharing: people connected to it would not see anyone on the others.

## Sticky sessions are not required

A load balancer can send each request, and each live connection, to any instance. Nothing is kept in an instance that the next request needs: sign-in sessions are in the database, and a live connection hears everything through the database. If a person's instance is stopped, their page reconnects, to any instance, and picks up where it was.

## Example: two instances behind Caddy

This `docker-compose.yml` runs the database, two copies of the app and [Caddy](https://caddyserver.com), which gets the certificate for your domain and shares connections between the two copies. Put `AUTH_SECRET`, `PUBLIC_URL` (for example `https://scrum.example.com`) and `POSTGRES_PASSWORD` in `.env` as usual (see [Installation](./installation)).

```yaml
x-app: &app
  build: .
  restart: unless-stopped
  environment:
    DATABASE_URL: postgres://openscrum:${POSTGRES_PASSWORD:-openscrum}@db:5432/openscrum
    AUTH_SECRET: ${AUTH_SECRET:?Set AUTH_SECRET in .env}
    PUBLIC_URL: ${PUBLIC_URL:?Set PUBLIC_URL in .env}
    REALTIME: postgres
  healthcheck:
    test: ['CMD', 'wget', '-qO-', 'http://localhost:3000/api/health']
    interval: 5s
    timeout: 5s
    retries: 10

services:
  db:
    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: openscrum
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-openscrum}
      POSTGRES_DB: openscrum
    volumes:
      - db-data:/var/lib/postgresql
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U openscrum']
      interval: 5s
      timeout: 5s
      retries: 10

  app1:
    <<: *app
    depends_on:
      db:
        condition: service_healthy

  # Waits for the first copy, which applies any database changes as it starts,
  # so the two do not both try to.
  app2:
    <<: *app
    depends_on:
      app1:
        condition: service_healthy

  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    environment:
      PUBLIC_URL: ${PUBLIC_URL}
    ports:
      - '80:80'
      - '443:443'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    depends_on:
      - app1
      - app2

volumes:
  db-data:
  caddy-data:
```

And a `Caddyfile` next to it:

```text
{$PUBLIC_URL} {
	encode zstd gzip
	reverse_proxy app1:3000 app2:3000 {
		# Stop sending people to a copy that does not answer.
		health_uri /api/health
	}
}
```

Caddy passes WebSocket connections along with everything else. It chooses a copy for each connection, and skips one that is stopped or not answering.

## Updating without interrupting anyone

Update one instance at a time: rebuild and restart `app1`, wait until it is healthy, then do the same for `app2`. Anyone connected to the copy being restarted reconnects to the other within a few seconds.

When an update changes the database, the first instance to start applies the change. Restart that one first and wait until it is healthy before restarting the next, so two do not apply it at the same moment. While you update, the old and the new version run together for a short time.

On one server running the published image, [Zero-downtime deploys](#zero-downtime-deploys) below does all of this for you.

## Zero-downtime deploys {#zero-downtime-deploys}

If you run from the published image behind Caddy (the [HTTPS option](./installation)), you can have each update done for you without interrupting anyone, with no second server and nothing to arrange by hand. This is the "blue/green" way of updating: the app runs as two copies, **blue** and **green**, and only one is live. An update:

1. pulls the new image onto the idle copy,
2. applies the database changes, once, with the new image,
3. starts the idle copy and waits until it is healthy (up to 90 seconds),
4. points Caddy at it, and tells Caddy to reload,
5. stops the old copy, which first finishes the requests it is in the middle of, and
6. notes which copy is live and which images are the current and the previous one, in `.bluegreen-state`.

If the database changes fail, or the new copy does not become healthy, the script stops with an error and the old copy carries on serving, exactly as before. People connected by WebSocket are moved when Caddy switches: their pages reconnect to the new copy within a second or two, and carry on where they were.

It is opt-in. Without it, `docker compose pull && docker compose up -d` works as ever, and so does the automatic deploy.

### Turning it on

1. Run from the published image with HTTPS: `COMPOSE_FILE` in `.env` already contains `docker-compose.yml`, `docker-compose.https.yml` and `docker-compose.image.yml`.
2. Add the blue/green file to the end of it:

   ```ini
   COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml:docker-compose.image.yml:docker-compose.bluegreen.yml
   ```

3. Get these files into the server's folder, next to `.env`: `docker-compose.bluegreen.yml`, `Caddyfile`, `Caddyfile.upstream` and `scripts/deploy-blue-green.sh` (put the script in the folder itself, as `deploy-blue-green.sh`). The automatic deploy does this for you. `Caddyfile.upstream` is where the script records which copy Caddy sends people to. Copy it once and never over the one that is there.
4. Update with the script, from that folder, giving it the image to run. Use a tag that never changes, such as one for a commit or a release, rather than `:main` or `:latest`, or there would be nothing different to roll back to:

   ```bash
   sh deploy-blue-green.sh deploy ghcr.io/open-scrum/openscrum:1.4.0
   ```

   The first time, the plain app that was running is replaced by the blue copy. That one switch, like any restart, drops live connections for a few seconds. Every update after it does not.

To have the [automatic deploy](https://github.com/Open-SCRUM/OpenSCRUM#deploying-to-a-server) do this, set the repository variable `DEPLOY_STRATEGY` to `bluegreen`. Each push to `main` then starts the image of that commit beside the old one and switches, instead of restarting in place. Left unset, nothing changes.

`REALTIME` has to be `postgres`, as live updates must be shared between the two copies while both are running. The blue/green file sets it on both copies, so there is nothing to add to `.env`. Do not set it back to `memory`.

Use the script, not `docker compose up -d`, to change which version runs: the two copies are kept out of plain `up`, `down` and `pull` on purpose, so that a stray command cannot start the idle copy or restart the live one onto another image. To look at them anyway, `docker compose --profile bluegreen ps` lists both.

### Database changes

The old copy keeps serving on the database while the new one has already changed it, and after a rollback the old release runs on the new database. So every database change has to work with the release before it: add first, and remove in a later release. This is the same rule that applies to any update with more than one instance, and the project's [safe database migrations](https://github.com/Open-SCRUM/OpenSCRUM#safe-database-migrations) section says what that means in practice, with the check that enforces it for changes made in this repository.

### Rolling back

```bash
sh deploy-blue-green.sh rollback
```

starts the image that was live before in the idle copy, waits until it is healthy, switches Caddy and stops the current one, the same way as an update, but without applying database changes (the earlier release works on the current database, by the rule above). Run it a second time to go forward again. `sh deploy-blue-green.sh status` shows which copy is live, its image, the previous image and whether each copy is running.

If a run is cut off, for instance by a lost connection, run it again: it checks what has been done and carries on, and never leaves the site pointing at a copy that is not healthy.

### What to expect

- **Room for two app containers.** For about a minute during each update, the new and the old copy run together, so the server needs the memory for both. When it is done, the old copy is stopped and uses none, and only the current and the previous image are kept on disk.
- **Rate limits double for a moment.** Limits, such as those on sign-in attempts, are counted by each copy on its own. While both run, and for the seconds it takes people to move over, someone could be allowed up to twice the usual number.
- **Old tabs.** A page left open across an update reloads itself once if it asks for a file that no longer exists (see [Restarts](./upgrading-and-backups#restarts)), so it picks up the new version. The files of the old release are not kept after the switch, so such a page may fail to load a part of the app before it reloads. Keeping them available for a while is a possible follow-up.

## Limits on live connections {#live-connection-limits}

So that nobody, a guest with a meeting link included, can flood a meeting, every instance holds its live connections to a few limits:

- **5 connections per person per meeting.** Enough for several tabs and devices. A sixth is refused with close code 1008 ("Too many connections"), and the page tries again a little later.
- **50 meeting connections per address.** Behind a proxy, such as Caddy, the address is the one the proxy adds last in `X-Forwarded-For`. An office whose people all come from one address shares the 50.
- **4 KB per message.** The pages send nothing on their live connection, so a bigger message closes it, with close code 1009.

Joins and leaves within a tenth of a second of each other are sent as one change, so a crowd arriving at once costs each person in the meeting one reload rather than one per arrival. The change goes through the database like any other, so it reaches the people on the other instances too.

The connection limits are counted by each instance on its own: with two instances, a person whose tabs land on both could have up to twice as many.

## Background jobs

Jobs that run on a schedule, such as [deleting old meetings](/features/data-retention), take a database lock before they start. With several instances, each run happens on one of them and the others skip it, so nothing is done twice.

## If the database is unavailable

An instance that loses its connection to PostgreSQL keeps running and tries again with a growing wait of up to 20 seconds, writing each attempt to its log. While the database is away, live updates between instances stop. When it is back, every open meeting reloads, so nothing missed stays missing.
