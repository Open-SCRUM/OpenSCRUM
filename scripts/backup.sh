#!/bin/sh
# Backs up the OpenSCRUM databases. Run it on the server, from the folder that
# holds the Compose files and .env (the install folder):
#
#   sh backup.sh [--label LABEL] [--local]
#
#   --label LABEL   adds LABEL to the file names, as in
#                   backups/openscrum-<UTC time>-LABEL.dump, so that a dump made
#                   for a reason (such as pre-migrate-sha-1a2b3c4, before a
#                   deploy changes the database) is easy to find. Letters,
#                   digits, ".", "_" and "-" only.
#   --local         skips step 4, the off-site copy, to be quick. The next run
#                   without it (the nightly one) copies these dumps too.
#
# For each database that exists, `openscrum` always and `umami` when the
# analytics option is in use, it:
#   1. dumps it with pg_dump into backups/<database>-<UTC time>.dump, under a
#      temporary name that is renamed only once the dump is complete, so a
#      failed dump never looks like a good one
#   2. checks the dump by reading its contents back with pg_restore --list
# and then, only when every dump succeeded:
#   3. deletes dumps older than BACKUP_KEEP_DAYS
#   4. copies the folder to BACKUP_RSYNC_TARGET, if set, deleting there what was
#      deleted here, so the off-site copy keeps the same days
# Labelled dumps are kept and deleted like any other.
#
# It prints one line per step and exits with a non-zero code if anything fails.
# Run from cron, append that output to backups/backup.log (see
# docs/self-hosting/upgrading-and-backups.md).
#
# Settings, read from the environment first and then from .env (their values are
# never printed):
#   BACKUP_KEEP_DAYS      days to keep dumps, here and off-site (default 14)
#   BACKUP_RSYNC_TARGET   where to copy the dumps to, for example
#                         u123456@u123456.your-storagebox.de:openscrum, or a
#                         folder path. Without it nothing is copied off-site.
#   BACKUP_SSH_KEY        private key for that server (default ~/.ssh/backup)
#   BACKUP_SSH_PORT       its SSH port (default 23, a Hetzner Storage Box's)
#   BACKUP_DB_USER        the database user (default openscrum)
set -eu

BACKUP_DIR=backups
DATABASES="openscrum umami"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
fail() { log "ERROR: $*" >&2; exit 1; }

LABEL=
LOCAL_ONLY=
while [ $# -gt 0 ]; do
  case $1 in
    --label)
      [ $# -ge 2 ] || fail "--label needs a value."
      LABEL=$2
      shift 2
      ;;
    --local)
      LOCAL_ONLY=1
      shift
      ;;
    *) fail "Unknown option '$1'. Usage: sh backup.sh [--label LABEL] [--local]" ;;
  esac
done
case $LABEL in
  *[!A-Za-z0-9._-]* | -*) fail "--label may only hold letters, digits, '.', '_' and '-', and not start with '-'." ;;
esac

# Run as whoever owns the install folder, as the nightly cron job does. Dumps
# made by another user, such as root, can't be read by the owner's next run,
# so its off-site copy would fail from then on.
OWNER=$(ls -ld . | awk '{print $3}')
[ "$(id -un)" = "$OWNER" ] || fail "Run this as $OWNER, who owns this folder, not as $(id -un): for example sudo -u $OWNER sh backup.sh"

# The value of NAME in .env: the last NAME=value line, without quotes.
dotenv() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r' |
    sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# setting NAME DEFAULT: NAME from the environment, else .env, else DEFAULT.
setting() {
  eval "value=\${$1:-}"
  [ -n "$value" ] || value=$(dotenv "$1")
  [ -n "$value" ] || value=$2
  printf '%s' "$value"
}

KEEP_DAYS=$(setting BACKUP_KEEP_DAYS 14)
RSYNC_TARGET=$(setting BACKUP_RSYNC_TARGET '')
SSH_KEY=$(setting BACKUP_SSH_KEY "$HOME/.ssh/backup")
SSH_PORT=$(setting BACKUP_SSH_PORT 23)
DB_USER=$(setting BACKUP_DB_USER openscrum)

case $KEEP_DAYS in
  '' | *[!0-9]*) fail "BACKUP_KEEP_DAYS must be a whole number of days, not '$KEEP_DAYS'." ;;
esac
[ "$KEEP_DAYS" -gt 0 ] || fail "BACKUP_KEEP_DAYS must be at least 1."

[ -f docker-compose.yml ] || fail "Run this from the install folder, the one that holds docker-compose.yml."

umask 077
mkdir -p "$BACKUP_DIR"

TMP_FILE=
cleanup() { [ -z "$TMP_FILE" ] || rm -f "$TMP_FILE"; }
trap cleanup EXIT
trap 'exit 1' INT TERM

STAMP=$(date -u +%Y%m%dT%H%M%SZ)

# The commands run inside the db container, which has the PostgreSQL tools.
# </dev/null stops them waiting for input when run from cron.
psql_db() { docker compose exec -T db psql -U "$DB_USER" -d postgres -At -c "$1" </dev/null; }

# dump_db NAME: dumps one database. Returns 1, after saying why, on failure.
dump_db() {
  name=$1
  final=$BACKUP_DIR/$name-$STAMP${LABEL:+-$LABEL}.dump
  TMP_FILE=$final.tmp

  log "$name: dumping to $final"
  if ! docker compose exec -T db pg_dump -U "$DB_USER" -Fc "$name" </dev/null >"$TMP_FILE"; then
    log "ERROR: $name: pg_dump failed." >&2
    return 1
  fi

  log "$name: checking the dump"
  if ! docker compose exec -T db pg_restore --list <"$TMP_FILE" >/dev/null; then
    log "ERROR: $name: the dump cannot be read back with pg_restore --list." >&2
    return 1
  fi

  mv "$TMP_FILE" "$final"
  TMP_FILE=
  log "$name: done ($(wc -c <"$final" | tr -d ' ') bytes)"
}

failed=0
for db in $DATABASES; do
  if [ "$db" != openscrum ]; then
    # A failure of the question itself (such as the database server being down)
    # stops the backup; only a clear "no such database" skips it.
    exists=$(psql_db "SELECT 1 FROM pg_database WHERE datname = '$db'") ||
      fail "Cannot ask the database which databases exist. Is the db service running?"
    if [ "$exists" != 1 ]; then
      log "$db: no such database, skipped"
      continue
    fi
  fi
  dump_db "$db" || failed=1
  cleanup
  TMP_FILE=
done

if [ "$failed" -ne 0 ]; then
  fail "A dump failed, so nothing was deleted or copied off-site."
fi

log "pruning: deleting dumps older than $KEEP_DAYS days"
# -mmin is exact to the minute; -mtime would round whole days down.
old=$(find "$BACKUP_DIR" -maxdepth 1 \( -name '*.dump' -o -name '*.dump.tmp' \) -mmin "+$((KEEP_DAYS * 1440))" -print)
for f in $old; do
  rm -f "$f"
  log "pruning: deleted $f"
done

if [ -n "$LOCAL_ONLY" ]; then
  log "off-site copy: skipped (--local); the next full run copies these dumps"
elif [ -z "$RSYNC_TARGET" ]; then
  log "off-site copy: BACKUP_RSYNC_TARGET is not set, skipped"
else
  command -v rsync >/dev/null 2>&1 || fail "off-site copy: rsync is not installed."
  log "off-site copy: copying $BACKUP_DIR to $RSYNC_TARGET"
  # Only the dumps are copied, and only the dumps are deleted from the other
  # side, so other files there (and backup.log here) are left alone.
  rsync -a --delete --include='*.dump' --exclude='*' \
    -e "ssh -p $SSH_PORT -i $SSH_KEY -o BatchMode=yes -o StrictHostKeyChecking=accept-new" \
    "$BACKUP_DIR/" "$RSYNC_TARGET" ||
    fail "off-site copy: rsync failed."
  log "off-site copy: done"
fi

log "backup finished"
