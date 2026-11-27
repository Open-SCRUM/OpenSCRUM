#!/bin/sh
# Updates the services that run beside OpenSCRUM: the database (db), Caddy, and
# any other service in COMPOSE_FILE that is not the app itself, such as Umami.
# A deploy only ever replaces the app, so this is the way to get a newer
# PostgreSQL or Caddy image. Run it by hand on the server, from the folder that
# holds the Compose files and .env, at a quiet time:
#
#   sh update-services.sh [--yes] [SERVICE...]
#
# Without SERVICE, every service except the app (app, app_blue, app_green) is
# updated. --yes skips the question before anything is restarted.
#
# Restarting PostgreSQL cuts every connection to it for a few seconds: people in
# a live meeting see it stall, and requests made in that moment may fail. The
# app reconnects by itself. Restarting Caddy closes every open connection once,
# and browsers reconnect.
#
# Steps, stopping with a non-zero exit code if one fails:
#   1. show the image each service runs now
#   2. pull the newest image of each one
#   3. refuse a new PostgreSQL major version (such as 18 to 19), which cannot
#      start on the existing data and needs a dump and restore instead
#   4. back up the databases with backup.sh, labelled pre-update
#   5. recreate db first and wait until it is healthy, then each other service
#      (HEALTH_TIMEOUT seconds each, default 120). A service whose image did not
#      change is left running as it is.
#   6. show the image each service runs afterwards
set -eu

cd "$(dirname "$0")"

HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}
APPS="app app_blue app_green"

step() { printf '\n==> %s\n' "$*"; }
say() { printf '    %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

is_app() { case " $APPS " in *" $1 "*) return 0 ;; esac; return 1; }

# The image a service is configured with, and the one its container runs.
configured_image() { docker compose config --images "$1" | head -n 1; }
describe() { # service
  id=$(docker compose ps -a -q "$1" | head -n 1)
  if [ -z "$id" ]; then
    echo "not created"
  else
    docker inspect --format '{{.Config.Image}} ({{printf "%.19s" .Image}}), {{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}' "$id"
  fi
}
show_versions() {
  for s in $SERVICES; do say "$s: $(describe "$s")"; done
  if [ -n "$(docker compose ps -q --status running db)" ]; then
    say "PostgreSQL: $(docker compose exec -T db postgres --version </dev/null)"
  fi
}
major() { sed -n 's/.*PostgreSQL) \([0-9][0-9]*\).*/\1/p'; }

yes=
named=
for arg in "$@"; do
  case $arg in
    --yes | -y) yes=1 ;;
    -*) fail "Unknown option '$arg'. Usage: sh $0 [--yes] [SERVICE...]" ;;
    *) named="$named $arg" ;;
  esac
done

[ -f docker-compose.yml ] || fail "Run this from the install folder, the one that holds docker-compose.yml."
[ -f backup.sh ] || fail "backup.sh is not in this folder. Copy scripts/backup.sh here, next to this script."
# The backup it makes must be readable by the folder's owner, who runs the
# nightly backup and its off-site copy.
owner=$(ls -ld . | awk '{print $3}')
[ "$(id -un)" = "$owner" ] || fail "Run this as $owner, who owns this folder, not as $(id -un): for example sudo -u $owner sh update-services.sh"

all=$(docker compose config --services) || fail "docker compose cannot read the Compose files."
others=
for s in $all; do is_app "$s" || others="$others $s"; done
if [ -n "$named" ]; then
  for s in $named; do
    is_app "$s" && fail "$s is the app. Deploy a new version of it instead."
    echo "$others" | tr ' ' '\n' | grep -qx "$s" || fail "There is no service $s in COMPOSE_FILE. There are:$others"
  done
  candidates=$named
else
  candidates=$others
fi
# The database first, as the others (Umami, the app) depend on it.
SERVICES=
for s in $candidates; do [ "$s" != db ] || SERVICES=db; done
for s in $candidates; do [ "$s" = db ] || SERVICES="$SERVICES $s"; done
SERVICES=${SERVICES# }
[ -n "$SERVICES" ] || fail "There is nothing to update."

[ -n "$(docker compose ps -q --status running db)" ] \
  || fail "The database is not running, so it cannot be backed up. Start it with: docker compose up -d db"

say "This updates: $SERVICES"
say "Restarting the database interrupts live meetings for a few seconds. Run this at a quiet time."
if [ -z "$yes" ]; then
  printf '    Go on? Type yes: '
  read -r answer || answer=
  [ "$answer" = yes ] || fail "Stopped. Nothing was changed."
fi

step "1/6 Running now"
show_versions

step "2/6 Pulling the newest images"
for s in $SERVICES; do
  if ! docker compose pull "$s"; then
    image=$(configured_image "$s")
    docker image inspect "$image" >/dev/null 2>&1 || fail "Could not pull $image for $s, and there is no copy of it here. Nothing was changed."
    say "Could not pull $image for $s, but there is a copy here, so that is used."
  fi
done

step "3/6 Checking the PostgreSQL version"
case " $SERVICES " in
  *" db "*)
    now=$(docker compose exec -T db postgres --version </dev/null | major)
    image=$(configured_image db)
    next=$(docker run --rm --entrypoint postgres "$image" --version | major)
    [ -n "$now" ] && [ -n "$next" ] || fail "Could not tell which PostgreSQL versions these are. Nothing was changed."
    [ "$now" = "$next" ] || fail "$image is PostgreSQL $next, and the database is $now. A new major version cannot start on the existing data: it needs a dump and restore (see docs/self-hosting/upgrading-and-backups.md). Nothing was changed."
    say "PostgreSQL $now, before and after."
    ;;
  *) say "db is not being updated." ;;
esac

step "4/6 Backing up the databases"
sh ./backup.sh --label pre-update || fail "The backup failed, so nothing was restarted."

step "5/6 Recreating what changed"
for s in $SERVICES; do
  say "$s:"
  docker compose up -d --no-deps --wait --wait-timeout "$HEALTH_TIMEOUT" "$s" \
    || fail "$s did not come back healthy within ${HEALTH_TIMEOUT}s. Look at: docker compose logs $s. The backup made in step 4 is in backups/."
done

step "6/6 Running now"
show_versions
for s in $APPS; do
  id=$(docker compose ps -q --status running "$s" 2>/dev/null | head -n 1)
  [ -z "$id" ] || say "$s: $(describe "$s")"
done
printf '\nDone: %s updated.\n' "$SERVICES"
