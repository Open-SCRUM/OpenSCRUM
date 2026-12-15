# Upgrading and backups

## Upgrading

1. Read the [changelog](/changelog) for the versions since yours, and do what its **Upgrading** notes say.
2. [Back up your data](#backing-up).
3. Update the source code to the new version (for example with `git pull`, or `git checkout v0.1.0` for a release).
4. Rebuild and restart:

```bash
docker compose up -d --build
```

Database changes are applied automatically when the new version starts. There is no separate migration step.

### Versions {#versions}

Releases follow [semantic versioning](https://semver.org/) and are listed in the [changelog](/changelog).
- **Before 1.0:** a new minor version (0.2, 0.3, …) may ask you to change something when you upgrade, and the changelog says what. A patch version (0.1.1) never does.
- **Images:** each release is published as `ghcr.io/open-scrum/openscrum:<version>` (such as `:0.1.0`), `:<major>.<minor>` (such as `:0.1`) and `:latest`. `:main` follows every change on the main branch.
- **Which to use:** pin a version, or `:0.1` for its fixes, rather than `:latest`, so that an upgrade happens when you choose it.

### A backup before every database change {#backup-before-migrating}

The [automatic deploy](https://github.com/Open-SCRUM/OpenSCRUM#deploying-to-a-server), and [`deploy-blue-green.sh`](./scaling#zero-downtime-deploys) when you run it yourself, back up the databases with [`backup.sh`](#backing-up) before the new version can change them. If the backup fails, the deploy stops there: the database is not changed and the version that was running carries on. Both need `backup.sh` in the same folder as `.env`, where the automatic deploy copies it.

These dumps are labelled with the version being deployed, such as `backups/openscrum-20261126T101500Z-pre-migrate-sha-1a2b3c4.dump`, so you can tell which one to restore if an update goes wrong. To keep the deploy quick, only the local dump is made: the off-site copy waits for the next nightly backup, which copies every dump in the folder. They are kept for `BACKUP_KEEP_DAYS` and then deleted, like the nightly ones, so a busy day of deploys takes room for a few more small files, not for good.

A [rollback](./scaling#zero-downtime-deploys) changes nothing in the database, so it makes no backup.

### Updating PostgreSQL, Caddy and Umami {#updating-services}

A deploy only replaces the app. The services that run beside it, the database (`db`), Caddy and, if you use it, Umami, keep the image they were started with. To move them to the newest image of the same version, for its security fixes, run `update-services.sh` by hand, from the folder that holds `.env`. The automatic deploy copies it there; otherwise copy `scripts/update-services.sh` and `scripts/backup.sh` there yourself.

::: warning Pick a quiet time
Restarting PostgreSQL cuts every connection to it for a few seconds. People in a live meeting see it stall until the app has reconnected, which it does by itself, and anything saved in that moment may fail. Restarting Caddy closes every open connection once, and browsers reconnect.
:::

```bash
sh update-services.sh
```

Run it as the user who owns the install folder and runs the nightly backup, not as root (`sudo -u deploy sh update-services.sh` if that user is `deploy`). It takes a backup first, and a dump made by another user can't be read by the next nightly backup, whose off-site copy would then fail. Both scripts refuse to run as anyone else.

It asks before it restarts anything (add `--yes` to skip the question), then:

1. shows the image each service runs,
2. pulls the newest image of each one,
3. stops if the new PostgreSQL image is a different major version, such as 18 to 19, which cannot start on the existing data,
4. backs up the databases, labelled `pre-update`,
5. recreates `db` and waits until it is healthy, then does the same for each other service, one at a time. A service whose image has not changed is left running as it is.
6. shows the image each service runs afterwards, and the state of the app.

It updates every service in `COMPOSE_FILE` except the app itself. To update only some, name them: `sh update-services.sh db umami`. If a service does not come back healthy, the script stops and says so, and the backup from step 4 is in `backups/`.

A new major version of PostgreSQL is a bigger step: back up, start a new, empty database on the new version, and [restore](#restoring-into-a-new-installation) the dump into it. `update-services.sh` never does that for you.

Upgrades are safe to roll out while the app is running. Every database change is made so that the previous version keeps working with it, and when several instances start together, only one applies the changes while the others wait.

### Restarts {#restarts}

Stopping OpenSCRUM, to upgrade it or for any other reason, is graceful. The instance first answers `/api/health` with `503`, so a proxy in front of it sends nothing new. It then tells everyone connected to a live meeting to reconnect, which their browsers do within a second, so meetings carry on. It waits for requests already under way to finish, for up to [`SHUTDOWN_TIMEOUT`](./configuration#shutdown-timeout) seconds, and finally removes the people connected to it from the shared presence and exits. A second stop signal exits at once.

A browser tab that was left open across an upgrade reloads itself once if it then asks for a part of the app that no longer exists, so it picks up the new version without anyone having to refresh.

If you would rather migrate ahead of the restart, for example before switching over to a new instance, run the `migrate` command. It applies the pending changes and exits with 0, or prints the error and exits with a non-zero code:

```bash
docker compose run --rm app node apps/server/src/migrate-cli.ts
```

## Backing up

All OpenSCRUM data lives in the PostgreSQL database. The `backup.sh` script, in the `scripts` folder of the source code, saves it to a file, checks the file, deletes old ones and, if you set it up, copies them to another server. It backs up the `openscrum` database and, when there is one in the same PostgreSQL, an `umami` database for Umami visitor analytics too.

Run it from the folder that holds `docker-compose.yml` and `.env`, as the user that runs Docker Compose:

```bash
sh backup.sh
```

It prints one line for each step, and exits with an error if anything fails:

```text
2026-11-23T03:15:01Z openscrum: dumping to backups/openscrum-20261123T031501Z.dump
2026-11-23T03:15:02Z openscrum: checking the dump
2026-11-23T03:15:02Z openscrum: done (162321 bytes)
2026-11-23T03:15:02Z umami: no such database, skipped
...
2026-11-23T03:15:03Z backup finished
```

A dump is written under a temporary name and renamed only when it is complete and can be read back, so a file ending in `.dump` is always a good one. If a dump fails, nothing is deleted or copied, so the last good backups stay as they are.

Two options are there for backups made for a reason, as the deploy does [before a database change](#backup-before-migrating):

| Option | What it does |
| --- | --- |
| `--label LABEL` | Adds `LABEL` to the file names, as in `backups/openscrum-20261123T031501Z-LABEL.dump`. Letters, digits, `.`, `_` and `-` only. Labelled dumps are kept and deleted like the others. |
| `--local` | Skips the off-site copy, to be quick. The next run without it copies these dumps as well. |

For example, before a change you make by hand: `sh backup.sh --label before-cleanup`.

### Backing up every night

1. Copy `scripts/backup.sh` from the source code into the folder that holds `docker-compose.yml` and `.env`. This guide calls that folder `/opt/openscrum`. The [automatic deploy](https://github.com/Open-SCRUM/OpenSCRUM#deploying-to-a-server) copies it there for you, along with the Compose files, so it stays up to date.
2. Create the folder for the backups. Only its owner can read it, because the dumps hold everything in the database, tokens included:

```bash
cd /opt/openscrum
mkdir -m 700 backups
```

3. Run the script once by hand and check that it ends with `backup finished`:

```bash
sh backup.sh
```

4. Open the crontab of the same user with `crontab -e`, and add this line. It runs the backup at 03:15 every night, and appends what the script prints to `backups/backup.log`:

```text
15 3 * * * cd /opt/openscrum && sh backup.sh >> backups/backup.log 2>&1
```

The next morning, `tail backups/backup.log` shows the night's run. A line with `ERROR` is a backup that did not happen, so look into it.

These settings are optional. Put them in `.env`, or set them in the environment:

| Setting | What it does | Default |
| --- | --- | --- |
| `BACKUP_KEEP_DAYS` | Days to keep dumps, here and off-site. | `14` |
| `BACKUP_RSYNC_TARGET` | Where to copy the dumps to (see below). Nothing is copied while it is empty. | empty |
| `BACKUP_SSH_KEY` | The private key to sign in to that server with. | `~/.ssh/backup` |
| `BACKUP_SSH_PORT` | Its SSH port. | `23` |
| `BACKUP_DB_USER` | The database user. | `openscrum` |

The script never prints these settings, so nothing secret ends up in the log. Write each on a line of its own, such as `BACKUP_KEEP_DAYS=30`, without a comment after it.

### Copying the backups to another server

Backups on the server they protect are lost together with it. Copy them to another server with `rsync` over SSH. Any server you can sign in to over SSH, and that has `rsync`, will do. This is how to use a Hetzner Storage Box, a cheap place for it:

1. In the Hetzner Console, order a Storage Box. The smallest, BX11, is plenty: a dump is small, and 14 days of them are not much more.
2. In the settings of the Storage Box, switch on **SSH support**. Note its address, such as `u123456@u123456.your-storagebox.de`.
3. On the OpenSCRUM server, as the user that runs Docker Compose, create a key with no passphrase, for the backups only, and install `rsync` if it is missing:

```bash
ssh-keygen -t ed25519 -N '' -f ~/.ssh/backup
sudo apt install rsync
```

4. Let the Storage Box accept the key. It asks for the Storage Box's password once:

```bash
cat ~/.ssh/backup.pub | ssh -p 23 u123456@u123456.your-storagebox.de install-ssh-key
```

5. Check that it signs in without a password. This lists what is in the Storage Box, and asks only the first time whether to trust the server:

```bash
ssh -p 23 -i ~/.ssh/backup u123456@u123456.your-storagebox.de ls
```

6. Add the address, and the folder to keep the dumps in, to `.env`. The folder is made if it is not there:

```bash
BACKUP_RSYNC_TARGET=u123456@u123456.your-storagebox.de:openscrum
```

7. Run `sh backup.sh` and check for `off-site copy: done` near the end. From now on, every nightly run copies.

For another server, set `BACKUP_RSYNC_TARGET` to `user@host:folder`, `BACKUP_SSH_PORT` to its port (22 is usual) and `BACKUP_SSH_KEY` to the key it accepts. A plain folder path works too, such as a mounted disk.

The copy is a mirror of the dumps in the `backups` folder: what the script deletes here after `BACKUP_KEEP_DAYS` days is deleted there as well, and nothing else there is touched. So when you move to a new server, copy the old backups into its `backups` folder (see [Restoring](#restoring)) before its first nightly run. Otherwise that run starts the off-site copy again from nothing.

### Your `.env` file

The database backup does not include your `.env` file. Keep a copy of it, and keep it as safe as the backup itself. `AUTH_SECRET` signs sign-in sessions, and `ENCRYPTION_KEY` (or `AUTH_SECRET` when `ENCRYPTION_KEY` is not set) wraps every organisation's encryption key and encrypts instance secrets. Without the same `ENCRYPTION_KEY` / `AUTH_SECRET`, encrypted organisation data, tracker connections, webhooks, and saved instance settings cannot be decrypted after a restore.

Anyone who has both the database backup and your `.env` can decrypt the data inside the dump, so store the two separately and with care.

### Encrypting existing data and rotating keys {#rotating-encryption-key}

Every new write is automatically encrypted with its organisation's per-organisation key (derived using that organisation's random salt). Legacy plaintext rows created before upgrading continue to be read seamlessly.

To encrypt all existing plaintext rows in the database (safe and idempotent to run while the app is serving):

```bash
docker compose exec app node apps/server/src/encrypt-data-cli.ts --backfill
```

Without Docker, run `pnpm --filter @openscrum/server encrypt-data --backfill`.

To rotate your master encryption key without downtime:

1. Generate a new key of at least 32 characters (`openssl rand -base64 32`).
2. In `.env`, set `ENCRYPTION_KEY_PREVIOUS` to your old `ENCRYPTION_KEY` (or your `AUTH_SECRET` if `ENCRYPTION_KEY` was not previously set), and set `ENCRYPTION_KEY` to the new key.
3. Restart OpenSCRUM (`docker compose up -d`). Existing organisation keys unwrap automatically using `ENCRYPTION_KEY_PREVIOUS`.
4. Re-wrap every organisation's DEK and re-encrypt instance secrets under the new `ENCRYPTION_KEY`:

```bash
docker compose exec app node apps/server/src/encrypt-data-cli.ts --rotate-master-key
```

Without Docker, run `pnpm --filter @openscrum/server encrypt-data --rotate-master-key`.
5. Remove `ENCRYPTION_KEY_PREVIOUS` from `.env` and restart OpenSCRUM.

### Logs

Docker keeps the output of every container, visitors' IP addresses included, for as long as the container exists. The Compose files limit this: each container's log is cut to its last 5 files of 10 MB, and older lines are deleted. A container made before you updated these files keeps its old limit until it is recreated, which `docker compose up -d` does.

## Restoring

This brings back a database from a dump, here `openscrum`. For `umami`, use that name and its dump instead. A dump is a file such as `backups/openscrum-20261123T031501Z.dump`. If you only have the off-site copy, copy it back first, with your own address and port:

```bash
rsync -a -e "ssh -p 23 -i ~/.ssh/backup" u123456@u123456.your-storagebox.de:openscrum/ backups/
```

To go back to a backup on a server that is in use, restore into a new database, check it, and only then switch over to it. The app keeps running until the switch.

1. Start the database, and make a new one for the restore. It must not be called `openscrum`:

```bash
docker compose up -d db
docker compose exec -T db createdb -U openscrum openscrum_restored
```

2. Load the dump into it. Use the file you chose in place of this one:

```bash
docker compose exec -T db pg_restore -U openscrum -d openscrum_restored --no-owner < backups/openscrum-20261123T031501Z.dump
```

3. Check that it holds what you expect. These counts should match the live database, if you run the same with `-d openscrum`, up to what changed since the backup:

```bash
docker compose exec -T db psql -U openscrum -d openscrum_restored -c "select (select count(*) from accounts) as accounts, (select count(*) from organisations) as organisations, (select count(*) from members) as members"
```

4. Stop the app, so that nothing is writing to the database:

```bash
docker compose stop app
```

With [blue/green updates](./scaling), stop the copies instead: `docker compose stop app_blue app_green`.

5. Switch over by renaming. The current database is kept as `openscrum_old`, in case you need it:

```bash
docker compose exec -T db psql -U openscrum -d postgres -c "ALTER DATABASE openscrum RENAME TO openscrum_old" -c "ALTER DATABASE openscrum_restored RENAME TO openscrum"
```

6. Start the app again, and check that it works:

```bash
docker compose start app
```

With blue/green updates, start the copy that was live instead: `sh deploy-blue-green.sh status` shows which one it was, and `docker compose start app_blue` (or `app_green`) starts it.

7. When you are sure, delete the old database to free its space:

```bash
docker compose exec -T db dropdb -U openscrum openscrum_old
```

### Restoring into a new installation

For a fresh installation whose database is empty, that is, before the app has started for the first time, load the dump straight into it:

1. Start only the database:

```bash
docker compose up -d db
```

2. Load the backup:

```bash
docker compose exec -T db pg_restore -U openscrum -d openscrum --no-owner < backups/openscrum-20261123T031501Z.dump
```

3. Copy your saved `.env` file in, so that `AUTH_SECRET` is the same, and start the app:

```bash
docker compose up -d
```

A backup made by hand with `pg_dump` into a `.sql` file, as earlier versions of this guide described, is loaded with `docker compose exec -T db psql -U openscrum openscrum < openscrum-backup.sql` instead.
