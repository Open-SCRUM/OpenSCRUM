#!/bin/sh
# Updates OpenSCRUM without interrupting anyone, using the blue and green copies
# of the app from docker-compose.bluegreen.yml. Run it on the server, which is
# done for you by .github/workflows/deploy.yml, from the folder that holds the
# Compose files and .env:
#
#   sh deploy-blue-green.sh deploy [IMAGE]   start IMAGE on the idle copy and switch to it
#   sh deploy-blue-green.sh rollback         go back to the image that was live before
#   sh deploy-blue-green.sh status           show what is live
#
# IMAGE is a full image name with a tag, such as ghcr.io/open-scrum/openscrum:sha-1a2b3c4.
# Left out, it is OPENSCRUM_IMAGE from the environment or .env, which is what
# `docker compose pull` would fetch. Use a tag that never moves (a commit, not
# :main or :latest), or "rollback" would have nothing different to go back to.
#
# A deploy goes through these steps, and stops with a non-zero exit code, with
# the live copy untouched, if one of the first five fails:
#   1. pull the image onto the idle copy
#   2. back up the databases with backup.sh, which must be in the same folder,
#      labelled pre-migrate-<image tag>. Only the local dump is made, to be
#      quick; the next full (nightly) backup copies it off-site.
#   3. apply the database changes, once, with the new image
#   4. start the idle copy
#   5. wait until it is healthy (HEALTH_TIMEOUT seconds, default 90)
#   6. point Caddy at it (Caddyfile.upstream) and reload Caddy
#   7. stop the old copy, which finishes what it is doing first
#   8. record the live copy and the two images in .bluegreen-state
# A rollback skips steps 2 and 3: it changes nothing in the database.
# Running it again after a failure is safe: each step checks what is already done.
set -eu

cd "$(dirname "$0")"

STATE_FILE=.bluegreen-state
UPSTREAM_FILE=Caddyfile.upstream
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-90}
DEFAULT_IMAGE=ghcr.io/open-scrum/openscrum:latest

step() { printf '\n==> %s\n' "$*"; }
say() { printf '    %s\n' "$*"; }
warn() { printf '    Warning: %s\n' "$*" >&2; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# Runs docker compose with each copy at the image recorded for it, so that a
# command about one copy never restarts the other onto a different image.
BLUE_IMAGE=
GREEN_IMAGE=
dc() {
  OPENSCRUM_IMAGE_BLUE=$BLUE_IMAGE OPENSCRUM_IMAGE_GREEN=$GREEN_IMAGE docker compose "$@"
}

set_image() { # colour, image
  case $1 in
    blue) BLUE_IMAGE=$2 ;;
    green) GREEN_IMAGE=$2 ;;
  esac
}

other() {
  case $1 in
    blue) echo green ;;
    green) echo blue ;;
  esac
}

state_value() { # key
  if [ -f "$STATE_FILE" ]; then sed -n "s/^$1=//p" "$STATE_FILE" | head -n 1; fi
}

# What Caddy is told to send people to now: blue, green, or nothing at all
# (the plain app, as before blue/green was switched on).
served_colour() {
  if grep -q '^reverse_proxy app_blue:3000' "$UPSTREAM_FILE" 2>/dev/null; then
    echo blue
  elif grep -q '^reverse_proxy app_green:3000' "$UPSTREAM_FILE" 2>/dev/null; then
    echo green
  fi
}

container_of() { dc ps -a -q "app_$1" | head -n 1; }

container_image() { # colour: the image its container was made from
  id=$(container_of "$1")
  if [ -n "$id" ]; then docker inspect --format '{{.Config.Image}}' "$id"; fi
}

read_state() {
  LIVE=$(state_value live)
  IMAGE=$(state_value image)
  PREVIOUS=$(state_value previous)
  case $LIVE in
    '' | blue | green) ;;
    *) fail "$STATE_FILE says the live copy is \"$LIVE\", which is neither blue nor green." ;;
  esac
  # Caddy is what decides who gets the traffic, so if a run was cut off after
  # the switch but before the state was written, go by Caddy.
  SERVED=$(served_colour)
  if [ -n "$SERVED" ] && [ "$SERVED" != "$LIVE" ]; then
    warn "$STATE_FILE says ${LIVE:-nothing} is live, but Caddy sends people to $SERVED. Going by Caddy."
    [ -z "$LIVE" ] || PREVIOUS=$IMAGE
    LIVE=$SERVED
    IMAGE=$(container_image "$LIVE")
  fi
  if [ -n "$LIVE" ]; then set_image "$LIVE" "$IMAGE"; fi
}

write_state() { # live, image, previous
  tmp="$STATE_FILE.tmp"
  {
    echo "live=$1"
    echo "image=$2"
    echo "previous=$3"
    echo "updated=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } > "$tmp"
  mv "$tmp" "$STATE_FILE"
}

default_image() {
  if [ -n "${OPENSCRUM_IMAGE:-}" ]; then
    echo "$OPENSCRUM_IMAGE"
    return
  fi
  from_env=
  if [ -f .env ]; then
    from_env=$(sed -n 's/^OPENSCRUM_IMAGE=//p' .env | tail -n 1 | tr -d '\r"'"'")
  fi
  echo "${from_env:-$DEFAULT_IMAGE}"
}

# The tag of an image (or its digest, or its name when it has neither), made
# fit for a file name: ghcr.io/open-scrum/openscrum:sha-1a2b3c4 gives sha-1a2b3c4.
image_label() { # image
  name=${1##*/}
  case $name in
    *@*) name=${name#*@} ;;
    *:*) name=${name#*:} ;;
  esac
  printf '%s' "$name" | tr -c 'A-Za-z0-9._-' '-' | cut -c 1-40
}

# Caddy is told by rewriting this file in place: it is mounted into the
# container as a single file, which a new file in its place would not reach.
write_upstream() { # colour
  tmp=$(mktemp)
  {
    echo "# Written by deploy-blue-green.sh. Do not edit by hand."
    echo "reverse_proxy app_$1:3000 {"
    printf '\thealth_uri /api/health\n'
    printf '\theader_up X-Forwarded-For {client_ip}\n'
    echo "}"
  } > "$tmp"
  cat "$tmp" > "$UPSTREAM_FILE"
  rm -f "$tmp"
}

wait_healthy() { # colour
  id=$(container_of "$1")
  [ -n "$id" ] || return 1
  deadline=$(($(date +%s) + HEALTH_TIMEOUT))
  while :; do
    now=$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")
    case $now in
      'running healthy') return 0 ;;
      exited* | dead*) return 1 ;;
    esac
    [ "$(date +%s)" -lt "$deadline" ] || return 1
    say "still waiting ($now)"
    sleep 3
  done
}

stop_failed() { # colour
  say "Last lines of its log:"
  dc logs --tail 20 "app_$1" 2>&1 | sed 's/^/      /' || true
  say "Stopping app_$1 again. The live copy has not been touched."
  dc stop "app_$1" || true
}

# Puts IMAGE live on the idle copy, and the old copy out of service.
release() { # image, whether to migrate (yes/no)
  target=$1
  idle=$(other "${LIVE:-green}")
  say "Live now: ${LIVE:-nothing (the plain app, if anything)}. $idle is idle and will get $target."
  set_image "$idle" "$target"

  step "Checking the setup"
  dc --profile bluegreen config --services | grep -qx "app_$idle" \
    || fail "docker-compose.bluegreen.yml is not part of COMPOSE_FILE in .env, so there are no blue and green copies."
  if [ ! -e "$UPSTREAM_FILE" ]; then
    echo "reverse_proxy app:3000" > "$UPSTREAM_FILE"
  fi
  [ -f "$UPSTREAM_FILE" ] || fail "$UPSTREAM_FILE is a folder, probably made by Docker when the file was missing. Remove it and copy the file from the repository."
  say "Making sure Caddy is running with the blue/green settings (a change here restarts it briefly)."
  dc up -d --no-deps caddy

  step "1/8 Pulling $target for $idle"
  if ! dc pull "app_$idle"; then
    docker image inspect "$target" > /dev/null 2>&1 \
      || fail "Could not pull $target, and there is no copy of it here."
    say "Could not pull it, but there is a copy here, so that is used."
  fi

  if [ "$2" = yes ]; then
    step "2/8 Backing up the databases before changing them"
    [ -f backup.sh ] || fail "backup.sh is not in this folder. Copy scripts/backup.sh here, next to this script. Nothing was changed."
    # On a new server nothing may be running yet. The database is started on its
    # own, as applying the changes below would start it anyway.
    if [ -z "$(dc ps -q --status running db)" ]; then
      say "The database is not running. Starting it."
      dc up -d --no-deps --wait db || fail "The database did not start. Nothing was changed."
    fi
    OPENSCRUM_IMAGE_BLUE=$BLUE_IMAGE OPENSCRUM_IMAGE_GREEN=$GREEN_IMAGE \
      sh ./backup.sh --label "pre-migrate-$(image_label "$target")" --local \
      || fail "The backup failed, so the database was not changed. Nothing was switched; ${LIVE:-the old app} keeps serving."

    step "3/8 Applying database changes, once"
    dc run --rm -T "app_$idle" node apps/server/src/migrate-cli.ts \
      || fail "The database changes failed. Nothing was switched; $LIVE keeps serving."
  else
    step "2-3/8 Backup and database changes: skipped, an earlier image runs on the current database"
  fi

  step "4/8 Starting $idle"
  dc up -d --no-deps "app_$idle"

  step "5/8 Waiting until $idle is healthy (up to ${HEALTH_TIMEOUT}s)"
  if ! wait_healthy "$idle"; then
    stop_failed "$idle"
    fail "app_$idle did not become healthy. Nothing was switched; ${LIVE:-the old app} keeps serving."
  fi
  say "app_$idle is healthy."
  if ! dc exec -T caddy wget -q -O /dev/null "http://app_$idle:3000/api/health"; then
    stop_failed "$idle"
    fail "Caddy cannot reach app_$idle. Nothing was switched; ${LIVE:-the old app} keeps serving."
  fi
  say "Caddy can reach it."

  step "6/8 Pointing Caddy at $idle"
  backup=$(mktemp)
  cat "$UPSTREAM_FILE" > "$backup"
  write_upstream "$idle"
  if ! dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile; then
    cat "$backup" > "$UPSTREAM_FILE"
    rm -f "$backup"
    stop_failed "$idle"
    fail "Caddy did not accept the new settings. It carries on with the old ones."
  fi
  rm -f "$backup"
  say "Caddy now sends people to app_$idle."

  step "7/8 Stopping the old copy, which finishes what it is doing first"
  if [ -n "$LIVE" ]; then
    dc stop "app_$LIVE"
  fi
  # The plain app, from before blue/green was switched on, is only ever there once.
  if [ -n "$(dc ps -q app)" ]; then
    say "Stopping the plain app as well."
    dc stop app
  fi

  step "8/8 Recording what is live"
  if [ "$target" = "$IMAGE" ]; then keep=$PREVIOUS; else keep=$IMAGE; fi
  write_state "$idle" "$target" "$keep"
  # Only the live image and the one before it are kept, so that old releases do
  # not fill the disk. An image still in use, or missing, is left as it is.
  if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$target" ] && [ "$PREVIOUS" != "$keep" ]; then
    docker rmi "$PREVIOUS" > /dev/null 2>&1 && say "Removed the older image $PREVIOUS." || true
  fi
  printf '\nDone: %s is live on %s.\n' "$idle" "$target"
}

describe() { # colour: what its container is doing
  id=$(container_of "$1")
  if [ -z "$id" ]; then
    echo "not created"
  else
    docker inspect --format '{{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}' "$id"
  fi
}

show_status() {
  if [ -z "$LIVE" ]; then
    echo "Blue/green has not been used yet: no copy is live."
    return
  fi
  idle=$(other "$LIVE")
  echo "Live copy:      $LIVE"
  echo "Live image:     ${IMAGE:-unknown}"
  echo "Previous image: ${PREVIOUS:-none}"
  echo "Updated:        $(state_value updated)"
  echo "Live state:     $(describe "$LIVE")"
  echo "Idle copy:      $idle, $(describe "$idle")"
}

command=${1:-}
case $command in
  deploy)
    image=${2:-$(default_image)}
    read_state
    release "$image" yes
    ;;
  rollback)
    read_state
    [ -n "$LIVE" ] || fail "Nothing has been deployed with blue/green yet, so there is nothing to go back to."
    [ -n "$PREVIOUS" ] || fail "No earlier image is recorded, so there is nothing to go back to."
    say "Rolling back from $IMAGE to $PREVIOUS."
    release "$PREVIOUS" no
    ;;
  status)
    read_state
    show_status
    ;;
  *)
    echo "Usage: sh $0 deploy [IMAGE] | rollback | status" >&2
    exit 2
    ;;
esac
