#!/bin/sh
# Tests scripts/backup.sh against a real, throwaway PostgreSQL: a `db` service of
# its own, in a temporary folder and Compose project, so nothing running is
# touched. Needs Docker with Compose, the postgres image (pulled if missing) and
# rsync. Run it from anywhere:
#
#   sh scripts/backup.test.sh
#
# TEST_SH names the shell that runs backup.sh (default sh); try TEST_SH=dash.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=$HERE/backup.sh
SH=${TEST_SH:-sh}
WORK=$(mktemp -d)
export COMPOSE_PROJECT_NAME=backuptest$$
# Git Bash on Windows would otherwise rewrite paths given to docker.
export MSYS_NO_PATHCONV=1
# The settings backup.sh reads must come from the tests, not from this shell.
unset BACKUP_KEEP_DAYS BACKUP_RSYNC_TARGET BACKUP_SSH_KEY BACKUP_SSH_PORT BACKUP_DB_USER

passed=0
failed=0
pass() { passed=$((passed + 1)); printf 'ok     %s\n' "$1"; }
bad() { failed=$((failed + 1)); printf 'FAILED %s\n' "$1"; }
check() { # description, then a command
  desc=$1
  shift
  if "$@" >/dev/null 2>&1; then pass "$desc"; else bad "$desc"; fi
}

cleanup() {
  (cd "$WORK" && docker compose down -v >/dev/null 2>&1) || true
  rm -rf "$WORK"
}
trap cleanup EXIT

cat >"$WORK/docker-compose.yml" <<'EOF'
services:
  db:
    image: postgres:18-alpine
    environment:
      POSTGRES_USER: openscrum
      POSTGRES_PASSWORD: test
      POSTGRES_DB: openscrum
EOF
cd "$WORK"

docker compose up -d db >/dev/null
tries=0
until docker compose exec -T db pg_isready -U openscrum -d openscrum >/dev/null 2>&1 &&
  docker compose exec -T db psql -U openscrum -d openscrum -Atc 'select 1' >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { echo "The test database did not start." >&2; exit 1; }
  sleep 1
done

sql() { docker compose exec -T db psql -U openscrum -d "$1" -Atc "$2"; }
backup() { "$SH" "$SCRIPT" "$@"; } # run in $WORK, like the install folder
count_dumps() { find backups -maxdepth 1 -name "$1" | wc -l | tr -d ' '; }

sql openscrum "create table teams (id int primary key, name text); insert into teams select n, 'team ' || n from generate_series(1, 25) n;
               create table tasks (id int primary key, team int); insert into tasks select n, n % 25 from generate_series(1, 300) n;" >/dev/null

echo "== a database that is there, and one that is not"
backup >out.txt 2>&1 && pass "exits 0" || bad "exits 0"
check "writes one dump of openscrum" test "$(count_dumps 'openscrum-*Z.dump')" = 1
check "skips umami when it does not exist" test "$(count_dumps 'umami-*')" = 0
check "says umami was skipped" grep -q 'umami: no such database, skipped' out.txt
check "leaves no temporary file" test "$(count_dumps '*.tmp')" = 0
check "keeps the dumps private to their owner" test -z "$(find backups -name '*.dump' -perm /077 2>/dev/null)"
dump=$(find backups -name 'openscrum-*Z.dump' | head -n 1)
check "the dump reads back with pg_restore --list" sh -c "docker compose exec -T db pg_restore --list < '$dump'"

echo "== restoring into a new database"
sql postgres "create database restored" >/dev/null
docker compose exec -T db pg_restore -U openscrum -d restored --no-owner <"$dump"
for t in teams tasks; do
  check "same row count in $t after a restore" test "$(sql openscrum "select count(*) from $t")" = "$(sql restored "select count(*) from $t")"
done

echo "== umami, when it exists"
sql postgres "create database umami" >/dev/null
sleep 1 # a second dump needs a different timestamp
backup >out.txt 2>&1 && pass "exits 0" || bad "exits 0"
check "writes a dump of umami" test "$(count_dumps 'umami-*Z.dump')" = 1
check "writes a second dump of openscrum" test "$(count_dumps 'openscrum-*Z.dump')" = 2

echo "== pruning"
touch -d '20 days ago' backups/openscrum-20000101T000000Z.dump
touch -d '20 days ago' backups/openscrum-20000101T000001Z.dump.tmp
touch -d '10 days ago' backups/openscrum-20000102T000000Z.dump
echo log >backups/backup.log
touch -d '40 days ago' backups/backup.log
sleep 1
backup >out.txt 2>&1 && pass "exits 0" || bad "exits 0"
check "deletes a dump older than 14 days" test ! -e backups/openscrum-20000101T000000Z.dump
check "deletes a leftover temporary file older than 14 days" test ! -e backups/openscrum-20000101T000001Z.dump.tmp
check "keeps a dump 10 days old" test -e backups/openscrum-20000102T000000Z.dump
check "never deletes backup.log" test -e backups/backup.log
sleep 1
BACKUP_KEEP_DAYS=3 backup >out.txt 2>&1 && pass "exits 0 with BACKUP_KEEP_DAYS=3" || bad "exits 0 with BACKUP_KEEP_DAYS=3"
check "BACKUP_KEEP_DAYS from the environment is used" test ! -e backups/openscrum-20000102T000000Z.dump
printf 'BACKUP_KEEP_DAYS="30"\n' >.env
touch -d '20 days ago' backups/openscrum-20000103T000000Z.dump
sleep 1
backup >out.txt 2>&1 && pass "exits 0 with BACKUP_KEEP_DAYS in .env" || bad "exits 0 with BACKUP_KEEP_DAYS in .env"
check "BACKUP_KEEP_DAYS from .env is used" test -e backups/openscrum-20000103T000000Z.dump
rm -f .env backups/openscrum-20000103T000000Z.dump
check "refuses a BACKUP_KEEP_DAYS that is not a number" sh -c "! BACKUP_KEEP_DAYS=abc $SH '$SCRIPT'"

echo "== a failed dump"
rm -rf backups
mkdir backups
touch -d '20 days ago' backups/openscrum-20000101T000000Z.dump
if BACKUP_DB_USER=nobody backup >out.txt 2>&1; then bad "exits non-zero"; else pass "exits non-zero"; fi
check "leaves no new dump" test "$(count_dumps '*.dump')" = 1
check "leaves no temporary file" test "$(count_dumps '*.tmp')" = 0
check "does not prune when a dump failed" test -e backups/openscrum-20000101T000000Z.dump
check "says what failed" grep -q 'ERROR' out.txt

echo "== a labelled backup, without the off-site copy (as before a deploy changes the database)"
rm -rf backups
mkdir backups
touch -d '20 days ago' backups/openscrum-20000101T000000Z-pre-migrate-old.dump
BACKUP_RSYNC_TARGET="$WORK/offsite-local" backup --label pre-migrate-sha-1a2b3c4 --local >out.txt 2>&1 && pass "exits 0" || bad "exits 0"
check "writes a dump with the label in its name" test "$(count_dumps 'openscrum-*Z-pre-migrate-sha-1a2b3c4.dump')" = 1
check "writes no unlabelled dump" test "$(count_dumps 'openscrum-*Z.dump')" = 0
labelled=$(find backups -name 'openscrum-*-pre-migrate-sha-1a2b3c4.dump' | head -n 1)
check "the labelled dump reads back with pg_restore --list" sh -c "docker compose exec -T db pg_restore --list < '$labelled'"
check "deletes a labelled dump older than 14 days" test ! -e backups/openscrum-20000101T000000Z-pre-migrate-old.dump
check "skips the off-site copy" grep -q 'off-site copy: skipped (--local)' out.txt
check "copies nothing off-site" test ! -e offsite-local
n=$(count_dumps '*.dump')
check "refuses a label with a slash" sh -c "! $SH '$SCRIPT' --label a/b"
check "refuses a label with a space" sh -c "! $SH '$SCRIPT' --label 'a b'"
check "refuses --label without a value" sh -c "! $SH '$SCRIPT' --label"
check "refuses an unknown option" sh -c "! $SH '$SCRIPT' --nope"
check "writes nothing when refusing" test "$(count_dumps '*.dump')" = "$n"

echo "== the off-site copy"
rm -rf backups
backup >out.txt 2>&1 && pass "exits 0" || bad "exits 0"
check "is skipped when BACKUP_RSYNC_TARGET is not set" grep -q 'off-site copy: BACKUP_RSYNC_TARGET is not set, skipped' out.txt
if command -v rsync >/dev/null 2>&1; then
  mkdir offsite
  echo keep >offsite/notes.txt
  touch -d '20 days ago' backups/openscrum-20000101T000000Z.dump
  cp -p backups/openscrum-20000101T000000Z.dump offsite/
  sleep 1
  BACKUP_RSYNC_TARGET="$WORK/offsite" backup >out.txt 2>&1 && pass "exits 0 with BACKUP_RSYNC_TARGET" || bad "exits 0 with BACKUP_RSYNC_TARGET"
  check "copies the dumps to the target" test "$(count_dumps 'openscrum-*Z.dump')" = "$(find offsite -name 'openscrum-*Z.dump' | wc -l | tr -d ' ')"
  check "removes an old dump from the target" test ! -e offsite/openscrum-20000101T000000Z.dump
  check "leaves other files at the target alone" test -e offsite/notes.txt
  check "does not copy backup.log" test ! -e offsite/backup.log
  BACKUP_RSYNC_TARGET="$WORK/no/such/parent/folder" backup >out.txt 2>&1 && bad "exits non-zero when rsync fails" || pass "exits non-zero when rsync fails"
else
  bad "rsync is not installed, so the off-site copy could not be tested"
fi

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
