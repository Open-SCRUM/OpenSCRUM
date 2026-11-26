#!/bin/sh
# Tries a zero-downtime deploy for real, with Docker, on this computer. It is
# not part of `pnpm test`: it builds the image and runs a whole stack, which
# takes a few minutes.
#
#   sh scripts/bluegreen-test/run.sh
#
# What it does, in a throw-away folder that stands in for the server's deploy
# folder, and in a Compose project of its own (openscrum_bg_test):
#
#   A. starts a plain install (HTTPS option and a published image, no blue/green)
#   B. switches blue/green on with a first deploy, which backs up the database
#      before changing it
#   C. deploys a second image while a person is connected by WebSocket and
#      requests are made all the time, then checks that no request failed and
#      the WebSocket was back within 2 seconds
#   D. deploys an image that never becomes healthy: the old copy must keep serving
#   E. deploys while the backup fails: the database must not be changed, and
#      the old copy must keep serving
#   F. deploys an image whose database change fails: the same
#   G. rolls back, and prints the status after each step
#   H. once the person has left, updates the services beside the app with
#      update-services.sh: a new PostgreSQL major version is refused, and a new
#      image of the same one replaces the database, after a backup
#
# Everything is removed afterwards (the project, its volumes, the images).
# Settings: BG_TEST_PORT (default HANGAR_PORT_BASE, or 21020), SKIP_BUILD=1 to
# reuse images from an earlier run, KEEP=1 to leave the stack running.
set -eu

repo=$(cd "$(dirname "$0")/../.." && pwd)
here=$repo/scripts/bluegreen-test
export BG_TEST_PORT=${BG_TEST_PORT:-${HANGAR_PORT_BASE:-21020}}
export COMPOSE_PROJECT_NAME=openscrum_bg_test
# Git Bash on Windows would otherwise turn paths such as /etc/caddy into Windows
# ones before Docker sees them, and Docker wants ";" between the files there.
export MSYS_NO_PATHCONV=1
export COMPOSE_PATH_SEPARATOR=:
unset OPENSCRUM_IMAGE OPENSCRUM_IMAGE_BLUE OPENSCRUM_IMAGE_GREEN

address=http://localhost:$BG_TEST_PORT
image=openscrum-bg-test
work=$(mktemp -d)
client_pid=
passed=0

say() { printf '\n######## %s\n' "$*"; }
ok() { passed=$((passed + 1)); printf '  PASS: %s\n' "$*"; }
bad() { printf '  FAIL: %s\n' "$*" >&2; exit 1; }
# The deploy script, run from the stand-in deploy folder like on the server.
deploy() { (cd "$work" && sh ./deploy-blue-green.sh "$@"); }
live() { sed -n 's/^live=//p' "$work/.bluegreen-state"; }
serving() { curl --silent --show-error --fail --max-time 5 "$address/api/health" > /dev/null; }
# Runs a command from the stand-in deploy folder, keeping what it printed in
# $work/run.log as well; returns its exit code.
logged() {
  code=0
  (cd "$work" && "$@") > "$work/run.log" 2>&1 || code=$?
  cat "$work/run.log"
  return "$code"
}
said() { grep -q "$1" "$work/run.log"; }
# Whether the log says $1 before it says $2.
said_before() {
  awk -v a="$1" -v b="$2" 'index($0, a) && !x { x = NR } index($0, b) && !y { y = NR } END { exit !(x && y && x < y) }' "$work/run.log"
}
dumps() { find "$work/backups" -maxdepth 1 -name "$1" 2> /dev/null | wc -l | tr -d ' '; }

cleanup() {
  status=$?
  [ -z "$client_pid" ] || kill "$client_pid" 2> /dev/null || true
  if [ "${KEEP:-}" = 1 ]; then
    echo "KEEP=1: leaving the stack running. Folder: $work"
  else
    say "Tearing down"
    (cd "$work" && docker compose --profile '*' down --volumes --remove-orphans) || true
    rm -rf "$work"
    for tag in v1 v2 bad-health bad-migration pg-next pg-other-major; do docker rmi "$image:$tag" > /dev/null 2>&1 || true; done
  fi
  [ "$status" -eq 0 ] && echo "ALL $passed CHECKS PASSED" || echo "FAILED (exit $status) after $passed checks passed"
}
trap cleanup EXIT

# ---------------------------------------------------------------- images
say "Building the images (two good tags, one that never gets healthy, one with a failing migration)"
if [ "${SKIP_BUILD:-}" = 1 ] && docker image inspect "$image:bad-migration" > /dev/null 2>&1; then
  echo "SKIP_BUILD=1: reusing the images from the last run"
else
  (cd "$repo" && docker build --quiet --tag "$image:v1" .)
  # The second release only differs by a label, which is enough for it to be a
  # different image with a different tag.
  printf 'FROM %s:v1\nLABEL release=2\n' "$image" | docker build --quiet --tag "$image:v2" -
  # Starts, but never listens: the health check keeps failing.
  printf 'FROM %s:v1\nCMD ["sleep", "3600"]\n' "$image" | docker build --quiet --tag "$image:bad-health" -
  # A new database change that cannot be applied.
  cat <<EOF | docker build --quiet --tag "$image:bad-migration" -
FROM $image:v1
RUN cd apps/server/drizzle \\
  && echo 'SELECT * FROM a_table_that_does_not_exist;' > 9999_bg_test_fails.sql \\
  && node -e "const f='meta/_journal.json',j=JSON.parse(require('fs').readFileSync(f));j.entries.push({idx:j.entries.length,version:'7',when:j.entries.at(-1).when+60000,tag:'9999_bg_test_fails',breakpoints:true});require('fs').writeFileSync(f,JSON.stringify(j))"
EOF
fi

# ------------------------------------------- the stand-in deploy folder
# The same files the deploy workflow copies to the server, and a .env.
for f in docker-compose.yml docker-compose.https.yml docker-compose.image.yml docker-compose.bluegreen.yml \
  Caddyfile Caddyfile.upstream; do
  cp "$repo/$f" "$work/$f"
done
cp "$here/compose.test.yml" "$work/"
# Whatever line endings Git gave the script on this computer, the server gets LF.
for f in deploy-blue-green.sh backup.sh update-services.sh; do
  tr -d '\r' < "$repo/scripts/$f" > "$work/$f"
done
plain_files=docker-compose.yml:docker-compose.https.yml:docker-compose.image.yml:compose.test.yml
cat > "$work/.env" <<EOF
AUTH_SECRET=bluegreen-test-secret-bluegreen-test-secret
PUBLIC_URL=$address
SHUTDOWN_TIMEOUT=10000
COMPOSE_FILE=$plain_files
EOF
export HEALTH_TIMEOUT=25

# ------------------------------------------------------------------ A
say "A. A plain install, as before blue/green: the app behind Caddy"
(cd "$work" && OPENSCRUM_IMAGE=$image:v1 docker compose up -d --wait)
serving || bad "the plain install does not answer on $address"
ok "the plain install answers through Caddy, which uses the fallback upstream app:3000"
(cd "$work" && docker compose ps --format '{{.Service}} {{.State}}')

# ------------------------------------------------------------------ B
say "B. Switching blue/green on: the first deploy"
sed -i "s#^COMPOSE_FILE=.*#COMPOSE_FILE=$plain_files:docker-compose.bluegreen.yml#" "$work/.env"
deploy status
logged sh ./deploy-blue-green.sh deploy "$image:v1"
serving || bad "not answering after the first deploy"
[ "$(live)" = blue ] || bad "expected blue to be live"
(cd "$work" && [ -z "$(docker compose ps -q app)" ]) || bad "the plain app is still running"
ok "blue is live, the plain app is stopped, and the site answers"
said_before "Backing up the databases" "Applying database changes" || bad "the log does not show a backup before the database changes"
[ "$(dumps 'openscrum-*Z-pre-migrate-v1.dump')" = 1 ] || bad "no backups/openscrum-<time>-pre-migrate-v1.dump"
said 'off-site copy: skipped (--local)' || bad "the backup before the database changes did not skip the off-site copy"
ok "the database was backed up, as pre-migrate-v1, before it was changed"
deploy status

# ------------------------------------------------------------------ C
say "C. Deploying $image:v2 while a person is connected and requests keep coming"
# Run from the work folder, with plain relative names, so that this also works
# where Node is a Windows program that does not know /tmp.
cp "$here/client.mjs" "$work/"
# A new install asks the first person for the code it prints in its log.
SETUP_CODE=$(cd "$work" && docker compose logs --no-log-prefix app_blue | sed -n 's/^Setup code: \([A-Z0-9-]*\).*/\1/p' | tail -n 1)
export SETUP_CODE
[ -n "$SETUP_CODE" ] || bad "no setup code in the log of app_blue"
(cd "$work" && exec node client.mjs "$address" stop report.json) &
client_pid=$!
sleep 6
deploy deploy "$image:v2"
[ "$(live)" = green ] || bad "expected green to be live after the deploy"
ok "green is live on $image:v2"
sleep 4

# ------------------------------------------------------------------ D
say "D. A release that never becomes healthy"
if deploy deploy "$image:bad-health"; then bad "the deploy of an unhealthy image reported success"; fi
[ "$(live)" = green ] || bad "the live copy changed"
serving || bad "the site stopped answering"
(cd "$work" && docker compose ps -a --format '{{.Service}} {{.State}}' app_blue app_green)
ok "the script failed, green still serves, and the unhealthy copy was stopped"
sleep 2

# ------------------------------------------------------------------ E
say "E. A deploy whose backup fails"
# A database user that does not exist makes pg_dump fail.
if logged env BACKUP_DB_USER=nobody sh ./deploy-blue-green.sh deploy "$image:v1"; then
  bad "the deploy reported success although its backup failed"
fi
said "The backup failed, so the database was not changed" || bad "the log does not say that the backup failed"
! said "Applying database changes" || bad "the database changes were applied without a backup"
! said "Starting blue" || bad "the idle copy was started without a backup"
[ "$(live)" = green ] || bad "the live copy changed"
serving || bad "the site stopped answering"
ok "the script stopped before the database changes, and green still serves"
sleep 2

# ------------------------------------------------------------------ F
say "F. A release whose database change fails"
if logged sh ./deploy-blue-green.sh deploy "$image:bad-migration"; then
  bad "the deploy with a failing migration reported success"
fi
said_before "Backing up the databases" "Applying database changes" || bad "the log does not show a backup before the database changes"
[ "$(dumps 'openscrum-*Z-pre-migrate-bad-migration.dump')" = 1 ] || bad "no backups/openscrum-<time>-pre-migrate-bad-migration.dump"
[ "$(live)" = green ] || bad "the live copy changed"
serving || bad "the site stopped answering"
ok "the script backed up, failed on the database change, and green still serves"
sleep 2

# ------------------------------------------------------------------ G
say "G. Rolling back"
deploy status
logged sh ./deploy-blue-green.sh rollback
! said "Backing up the databases" || bad "a rollback, which changes nothing in the database, made a backup"
[ "$(live)" = blue ] || bad "expected blue to be live after the rollback"
grep -q "^image=$image:v1\$" "$work/.bluegreen-state" || bad "expected the image to be $image:v1"
deploy status
sleep 4

# ----------------------------------------------------------- the verdict
say "Results from the person who stayed connected"
touch "$work/stop"
wait "$client_pid"
client_pid=
cat "$work/report.json"
echo
(cd "$work" && node -e "
const r = JSON.parse(require('fs').readFileSync('report.json'));
const fail = (m) => { console.error('  FAIL: ' + m); process.exit(1); };
if (r.requests < 100) fail('only ' + r.requests + ' requests were made');
if (r.failures.length) fail(r.failures.length + ' of ' + r.requests + ' requests failed: ' + r.failures.slice(0, 3).join('; '));
console.log('  PASS: ' + r.requests + ' requests, none failed (' + r.retried.length + ' needed asking again after a connection was closed' + (r.retried.length ? ': ' + r.retried.join('; ') : '') + ')');
// One reconnect for the deploy in C and one for the rollback in F, and none
// for the two failed deploys.
if (r.reconnects.length !== 2) fail('expected 2 WebSocket reconnects, saw ' + r.reconnects.length);
for (const c of r.reconnects) {
  // Caddy closes live connections with 1001 when it reloads; the old copy says 1012 when it stops.
  if (c.code !== 1001 && c.code !== 1012) fail('expected close code 1001 or 1012, saw ' + c.code);
  if (c.ms > 2000) fail('the WebSocket took ' + c.ms + ' ms to be back');
}
if (r.stillDisconnected) fail('the WebSocket was not connected at the end');
console.log('  PASS: the WebSocket was closed twice (deploy, rollback), codes ' + r.reconnects.map((c) => c.code).join(' and ') + ', and was back in ' + r.reconnects.map((c) => c.ms + ' ms').join(' and '));
")
passed=$((passed + 2))

# ------------------------------------------------------------------ H
# After the verdict, as restarting the database and Caddy interrupts people.
say "H. Updating the services beside the app with update-services.sh"
# compose.test.yml takes the database image from BG_TEST_DB_IMAGE. Two images
# stand in for new releases of it: another major version, which must be
# refused, and the same one with a new label, which must replace the database.
docker pull --quiet postgres:17-alpine > /dev/null
printf 'FROM postgres:17-alpine\n' | docker build --quiet --tag "$image:pg-other-major" - > /dev/null
printf 'FROM postgres:18-alpine\nLABEL release=next\n' | docker build --quiet --tag "$image:pg-next" - > /dev/null
db_image() { (cd "$work" && docker inspect --format '{{.Config.Image}}' "$(docker compose ps -q db)"); }
before=$(db_image)

echo "BG_TEST_DB_IMAGE=$image:pg-other-major" >> "$work/.env"
if logged sh ./update-services.sh --yes; then bad "update-services.sh accepted a new PostgreSQL major version"; fi
said "A new major version cannot start on the existing data" || bad "it did not say why it refused"
[ "$(db_image)" = "$before" ] || bad "the database was replaced although the update was refused"
[ "$(dumps 'openscrum-*Z-pre-update.dump')" = 0 ] || bad "it made a backup although it refused"
ok "a new PostgreSQL major version is refused, and nothing was changed"

if logged sh ./update-services.sh < /dev/null; then bad "update-services.sh went on without being told yes"; fi
said "Nothing was changed" || bad "it did not stop when not told yes"
ok "without --yes, and with nobody to type yes, it stops"

sed -i "s#^BG_TEST_DB_IMAGE=.*#BG_TEST_DB_IMAGE=$image:pg-next#" "$work/.env"
logged sh ./update-services.sh --yes || bad "update-services.sh failed"
said_before "Backing up the databases" "Recreating what changed" || bad "the log does not show a backup before the restart"
[ "$(dumps 'openscrum-*Z-pre-update.dump')" = 1 ] || bad "no backups/openscrum-<time>-pre-update.dump"
[ "$(db_image)" = "$image:pg-next" ] || bad "the database runs $(db_image), not $image:pg-next"
tries=0
until serving; do
  tries=$((tries + 1))
  [ "$tries" -lt 20 ] || bad "the site does not answer after the database was replaced"
  sleep 2
done
ok "after a backup, the database runs the new image, and the site answers again"
