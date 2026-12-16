#!/bin/sh
# A restore drill on this machine, with nothing real in it (decision DK6). It makes a throwaway
# Postgres 17, gives it the real schema with the repository's own migrations, adds made-up rows and a
# password on an operator role, then backs it up with the commands the cluster's backup job and
# deploy/backup/backup.sh run (`pg_dumpall --roles-only`, `pg_dump` in its own format, rclone's
# `crypt` under a passphrase fed on standard input), into a folder standing in for the bucket. It
# checks the folder holds nothing readable, then restores into a second, empty Postgres, as after a
# lost volume, and compares the two: every table, every row count and every role.
#
# With `--sftp-port`, the restore comes from the second home instead (decision RBB2): a far host on
# this machine (deploy/backup/sftp-fixture.sh, OpenSSH's sshd on loopback with keys made for the run
# and the upload-only line the far host is asked to keep), the sealed files copied there by
# deploy/backup/sftp.sh as backup.sh copies them, an unsealed file refused, the window checked, and
# the newest copy fetched back and restored.
#
# Then (step 5, decisions RBA1 to RBA6) erased stays erased: a made-up account in the backup is
# deleted from the source after it, the list of deletions kept outside the database is brought up to
# date and a sealed copy exported, a cut copy is refused, and the restored copy is replayed from the
# whole one until the account is gone from it too.
#
#   deploy/backup/drill.sh --dir <empty folder> [--port 63201] [--sftp-port <port>]
#
# Needs Postgres 17's programs (PG_BIN, Homebrew's postgresql@17 by default), rclone, and this
# checkout's node_modules for the migrations. It refuses a checkout with an env file in it, since the
# migrations read one, and it listens on loopback alone. It stops both servers when it ends.
set -eu

case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
cd "$here/../.."
root=$(pwd)

dir=""
port=63201
sftp_port=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir) dir=${2:-}; shift ;;
    --port) port=${2:-}; shift ;;
    --sftp-port) sftp_port=${2:-}; shift ;;
    *)
      echo "Usage: deploy/backup/drill.sh --dir <empty folder> [--port <port>] [--sftp-port <port>]" >&2
      exit 2
      ;;
  esac
  shift
done
if [ -z "$dir" ] || { [ -d "$dir" ] && [ -n "$(ls -A "$dir")" ]; }; then
  echo "Give the drill an empty folder of its own with --dir." >&2
  exit 2
fi
for file in .env .env.local .env.production; do
  if [ -e "$root/$file" ]; then
    echo "This checkout has $file, which the migrations would read. Run the drill in a checkout with no env file." >&2
    exit 2
  fi
done
pg_bin=${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}
for tool in "$pg_bin/initdb" "$pg_bin/pg_ctl" "$pg_bin/pg_dump" "$pg_bin/pg_dumpall" "$pg_bin/pg_restore" "$pg_bin/psql"; do
  [ -x "$tool" ] || {
    echo "No $tool: set PG_BIN to Postgres 17's programs." >&2
    exit 1
  }
done
command -v rclone >/dev/null 2>&1 || {
  echo "rclone is not installed: brew install rclone" >&2
  exit 1
}
"$pg_bin/pg_dump" --version | grep -q ' 17\.' || {
  echo "The drill runs Postgres 17, as compose.yaml does." >&2
  exit 1
}

mkdir -p "$dir"
dir=$(cd "$dir" && pwd)
source_port=$port
restore_port=$((port + 1))
# Made up for this drill, and gone with its folder.
password="drill-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
passphrase="drill-$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
marker="drill-marker-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
# One made-up account, in the backup and deleted after it (step 5, decision RBA5).
person="drill-person-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
started=""

stop_all() {
  for cluster in $started; do
    "$pg_bin/pg_ctl" -D "$dir/$cluster" -m fast stop >/dev/null 2>&1 || true
  done
  if [ -n "$sftp_port" ]; then
    deploy/backup/sftp-fixture.sh stop --dir "$dir/far-host" || true
  fi
}
trap stop_all EXIT

new_cluster() {
  printf '%s\n' "$password" >"$dir/pw"
  "$pg_bin/initdb" -D "$dir/$1" -U agent --pwfile="$dir/pw" --auth-local=scram-sha-256 \
    --auth-host=scram-sha-256 >/dev/null
  rm -f "$dir/pw"
  "$pg_bin/pg_ctl" -D "$dir/$1" -l "$dir/$1.log" -w \
    -o "-p $2 -c listen_addresses=127.0.0.1 -c unix_socket_directories=$dir -c max_connections=200 -c log_error_verbosity=terse -c log_min_error_statement=panic" start >/dev/null
  started="$started $1"
}

export PGPASSWORD="$password" PGHOST=127.0.0.1 PGUSER=agent
seconds() { date +%s; }

echo "1. A throwaway Postgres 17 on 127.0.0.1:$source_port, the repository's schema, made-up rows"
new_cluster source "$source_port"
"$pg_bin/psql" -q -p "$source_port" -d postgres -c "CREATE DATABASE agent" >/dev/null
url="postgresql://agent:$password@127.0.0.1:$source_port/agent"
DATABASE_URL="$url" DATABASE_URL_UNPOOLED="$url" WORKFLOW_POSTGRES_URL="$url" \
  node_modules/.bin/drizzle-kit migrate --config db/drizzle.config.ts >"$dir/migrate.log" 2>&1
DATABASE_URL="$url" WORKFLOW_POSTGRES_URL="$url" node_modules/.bin/bootstrap >>"$dir/migrate.log" 2>&1
"$pg_bin/psql" -q -p "$source_port" -d agent -v ON_ERROR_STOP=1 >/dev/null <<SQL
CREATE TABLE drill_rows (id serial PRIMARY KEY, words text NOT NULL);
INSERT INTO drill_rows (words) SELECT '$marker ' || n FROM generate_series(1, 5000) AS n;
ALTER ROLE ops_reader PASSWORD 'made-up-for-the-drill';
INSERT INTO "user" (id, name, email) VALUES ('$person', 'Drill Person', '$person@channel.invalid');
SQL

# The same lines as the backup job: roles, then the database in its own format, then sealed.
echo "2. The backup: roles, the database, sealed with rclone's crypt into a folder standing in for the bucket"
mkdir -p "$dir/work" "$dir/bucket"
# Every setting comes from the environment, as in the job; an empty file keeps rclone from asking.
: >"$dir/rclone.conf"
began=$(seconds)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
"$pg_bin/pg_dumpall" --port="$source_port" --username=agent --database=agent --roles-only \
  --file="$dir/work/roles-$stamp.sql"
"$pg_bin/pg_dump" --port="$source_port" --username=agent --dbname=agent \
  --format=custom --compress=6 --no-owner --file="$dir/work/agent-$stamp.dump"
RCLONE_CONFIG=$dir/rclone.conf \
  RCLONE_CONFIG_STORE_TYPE=local \
  RCLONE_CONFIG_SEALED_TYPE=crypt \
  RCLONE_CONFIG_SEALED_REMOTE="store:$dir/bucket/postgres" \
  RCLONE_CONFIG_SEALED_FILENAME_ENCRYPTION=off \
  RCLONE_CONFIG_SEALED_DIRECTORY_NAME_ENCRYPTION=false \
  BACKUP_PASSPHRASE="$passphrase" \
  sh -c 'RCLONE_CONFIG_SEALED_PASSWORD="$(printf "%s" "$BACKUP_PASSPHRASE" | rclone obscure -)" && export RCLONE_CONFIG_SEALED_PASSWORD && rclone copy "$0/work" sealed: --immutable' "$dir"
sealed_seconds=$(($(seconds) - began))
dump_bytes=$(wc -c <"$dir/work/agent-$stamp.dump" | tr -d ' ')
sealed_bytes=$(cat "$dir"/bucket/postgres/* | wc -c | tr -d ' ')
set -- "$dir"/bucket/postgres/*
sealed_files=$#
if grep -a -q -e "$marker" -e "ops_reader" -e "drill_rows" -r "$dir/bucket"; then
  echo "FAIL: the bucket holds something readable." >&2
  exit 1
fi
echo "   dump $dump_bytes bytes, sealed $sealed_bytes bytes in $sealed_files files, in ${sealed_seconds}s; nothing in the bucket reads as a row or a role"

restore_from="$dir/bucket/postgres"
if [ -n "$sftp_port" ]; then
  echo "2b. The second home: a far host on 127.0.0.1:$sftp_port, upload-only, with keys made for this run"
  deploy/backup/sftp-fixture.sh start --dir "$dir/far-host" --port "$sftp_port" >/dev/null
  # Only the BACKUP_SFTP_ names reach the copy, as in backup.sh: never the passphrase.
  far() {
    # shellcheck disable=SC2016
    env -i PATH="$PATH" HOME="$HOME" sh -c '. "$0/far-host/env" && shift && exec deploy/backup/sftp.sh "$@"' "$dir" - "$@"
  }
  if far put "$dir/work" >"$dir/refused.log" 2>&1; then
    echo "FAIL: the far host took the unsealed dump." >&2
    exit 1
  fi
  grep -q "refused" "$dir/refused.log" || {
    echo "FAIL: the unsealed dump was not refused as unsealed." >&2
    exit 1
  }
  echo "   the unsealed dump is refused: $(sed 's/^sftp target: //' "$dir/refused.log")"
  far put "$dir/bucket/postgres" | sed 's/^/   /'
  if grep -a -q -e "$marker" -e "ops_reader" -e "drill_rows" -e "$passphrase" -r "$dir/far-host/far"; then
    echo "FAIL: the far host holds something readable, or the passphrase." >&2
    exit 1
  fi
  far get "$dir/fetched" | sed 's/^/   /'
  restore_from="$dir/fetched"
  # A copy changed where it rests is caught when it is opened: crypt checks every block (RBV3).
  mkdir -p "$dir/tampered" "$dir/tampered-out"
  cp "$dir"/fetched/* "$dir/tampered/"
  set -- "$dir"/tampered/agent-*.dump.bin
  printf 'X' | dd of="$1" bs=1 seek=4096 conv=notrunc 2>/dev/null
  if RCLONE_CONFIG=$dir/rclone.conf \
    RCLONE_CONFIG_STORE_TYPE=local \
    RCLONE_CONFIG_SEALED_TYPE=crypt \
    RCLONE_CONFIG_SEALED_REMOTE="store:$dir/tampered" \
    RCLONE_CONFIG_SEALED_FILENAME_ENCRYPTION=off \
    RCLONE_CONFIG_SEALED_DIRECTORY_NAME_ENCRYPTION=false \
    BACKUP_PASSPHRASE="$passphrase" \
    sh -c 'RCLONE_CONFIG_SEALED_PASSWORD="$(printf "%s" "$BACKUP_PASSPHRASE" | rclone obscure -)" && export RCLONE_CONFIG_SEALED_PASSWORD && rclone copy sealed: "$0/tampered-out"' "$dir" >"$dir/tampered.log" 2>&1; then
    echo "FAIL: a copy changed on the far host opened as if it were whole." >&2
    exit 1
  fi
  echo "   a copy changed on the far host is refused when it is opened: $(grep -c -i -e "failed to authenticate" -e "corrupted" "$dir/tampered.log") blocks named"
  rm -rf "$dir/tampered" "$dir/tampered-out"
fi

echo "3. The restore, into an empty Postgres on 127.0.0.1:$restore_port, as after a lost volume, from ${restore_from#"$dir"/}"
began=$(seconds)
new_cluster restored "$restore_port"
mkdir -p "$dir/restore"
RCLONE_CONFIG=$dir/rclone.conf \
  RCLONE_CONFIG_STORE_TYPE=local \
  RCLONE_CONFIG_SEALED_TYPE=crypt \
  RCLONE_CONFIG_SEALED_REMOTE="store:$restore_from" \
  RCLONE_CONFIG_SEALED_FILENAME_ENCRYPTION=off \
  RCLONE_CONFIG_SEALED_DIRECTORY_NAME_ENCRYPTION=false \
  BACKUP_PASSPHRASE="$passphrase" \
  sh -c 'RCLONE_CONFIG_SEALED_PASSWORD="$(printf "%s" "$BACKUP_PASSPHRASE" | rclone obscure -)" && export RCLONE_CONFIG_SEALED_PASSWORD && rclone copy sealed: "$0/restore"' "$dir"
# The restored server made `agent` itself, so that one line of the roles' file is refused, and the
# rest applies.
"$pg_bin/psql" -q -p "$restore_port" -d postgres -f "$dir/restore/roles-$stamp.sql" >"$dir/roles.log" 2>&1 || true
"$pg_bin/psql" -q -p "$restore_port" -d postgres -c "CREATE DATABASE agent" >/dev/null
"$pg_bin/pg_restore" --port="$restore_port" --username=agent --dbname=agent --no-owner --exit-on-error \
  "$dir/restore/agent-$stamp.dump"
restore_seconds=$(($(seconds) - began))

echo "4. The two, compared"
# Every table in every schema with its exact row count, and every role with whether it has a password.
inventory() {
  "$pg_bin/psql" -q -At -p "$1" -d agent <<'SQL'
CREATE TEMP TABLE counts (name text, rows bigint);
DO $$
DECLARE t record; n bigint;
BEGIN
  FOR t IN SELECT schemaname, tablename FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
      AND schemaname NOT LIKE 'pg\_temp%' AND schemaname NOT LIKE 'pg\_toast%' ORDER BY 1, 2 LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', t.schemaname, t.tablename) INTO n;
    INSERT INTO counts VALUES (t.schemaname || '.' || t.tablename, n);
  END LOOP;
END $$;
SELECT 'table ' || name || ' ' || rows FROM counts ORDER BY name;
SELECT 'role ' || rolname || ' login=' || rolcanlogin || ' password=' || (rolpassword IS NOT NULL)
  FROM pg_authid WHERE rolname NOT LIKE 'pg\_%' ORDER BY rolname;
SQL
}
inventory "$source_port" >"$dir/source.txt"
inventory "$restore_port" >"$dir/restored.txt"
tables=$(grep -c '^table ' "$dir/source.txt")
rows=$(awk '/^table / { sum += $3 } END { print sum }' "$dir/source.txt")
roles=$(grep -c '^role ' "$dir/source.txt")
if ! cmp -s "$dir/source.txt" "$dir/restored.txt"; then
  diff "$dir/source.txt" "$dir/restored.txt" >&2 || true
  echo "FAIL: the restored database is not the one backed up." >&2
  exit 1
fi
echo "   the same: $tables tables, $rows rows and $roles roles; restored in ${restore_seconds}s"

echo "5. Erased stays erased: someone deleted after the backup, deleted again in the restored copy"
# The list of deletions lives outside the database (decisions RBA1 to RBA6): a folder stands in for
# the write-once store, and a sealed copy of it is shipped apart from the dump. The account goes from
# the source as a deletion leaves it (its rows gone, its receipt signed, its request closed), the list
# is brought up to date from there, and the restored copy, which still has the account, is replayed.
ctl() {
  ctl_url=$1
  shift
  env -i PATH="$PATH" HOME="$HOME" NODE_ENV=development CTL_ACTOR=drill \
    AUDIT_ANCHOR_DIR="$dir/erasure-list" DATABASE_URL="$ctl_url" \
    node_modules/.bin/tsx scripts/ctl.ts "$@"
}
held() {
  "$pg_bin/psql" -q -At -p "$1" -d agent -c "SELECT count(*) FROM \"user\" WHERE id = '$person'"
}
source_url="postgresql://agent:$password@127.0.0.1:$source_port/agent"
restored_url="postgresql://agent:$password@127.0.0.1:$restore_port/agent"
receipt=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
erased=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
"$pg_bin/psql" -q -p "$source_port" -d agent -v ON_ERROR_STOP=1 >/dev/null <<SQL
INSERT INTO erasure_receipts (id, body, key_id, signature, keep_until) VALUES ('$receipt',
  '{"version":1,"id":"$receipt","requestedAt":"$erased","completedAt":"$erased","market":"us","deleted":[],"held":[],"outside":[],"channel":"telegram","incomplete":[],"elsewhere":[]}',
  'drill', 'drill', now() + interval '24 months');
INSERT INTO rights_requests (id, kind, status, outcome, user_id, workspace_id, channel, market,
  due_words, target_at, receipt_id, keep_until, closed_at)
  VALUES ('$receipt', 'erase', 'closed', 'completed', '$person', 'personal:drill', 'telegram', 'us',
  'drill', now(), '$receipt', now() + interval '24 months', now());
DELETE FROM "user" WHERE id = '$person';
SQL
ctl "$source_url" rights erasure-list ship >"$dir/list-ship.log" 2>&1 || {
  cat "$dir/list-ship.log" >&2
  echo "FAIL: the deletion did not go on the list outside the database." >&2
  exit 1
}
ctl "$source_url" rights erasure-list export --out "$dir/erasures.jsonl" >"$dir/list-export.log" 2>&1 || {
  cat "$dir/list-export.log" >&2
  echo "FAIL: no sealed copy of the list." >&2
  exit 1
}
if grep -q -e "Drill Person" -e "$marker" "$dir/erasures.jsonl"; then
  echo "FAIL: the list holds a name or a row's words." >&2
  exit 1
fi
[ "$(held "$restore_port")" = 1 ] || {
  echo "FAIL: the restored copy should still hold the account deleted after its backup." >&2
  exit 1
}
head -n 1 "$dir/erasures.jsonl" >"$dir/erasures-cut.jsonl"
if ctl "$restored_url" rights replay-erasures --from "$dir/erasures-cut.jsonl" >"$dir/replay-cut.log" 2>&1; then
  echo "FAIL: a copy of the list cut short was taken for the whole list." >&2
  exit 1
fi
grep -q "cut short" "$dir/replay-cut.log" || {
  cat "$dir/replay-cut.log" >&2
  echo "FAIL: a cut copy was refused for the wrong reason." >&2
  exit 1
}
ctl "$restored_url" rights replay-erasures --from "$dir/erasures.jsonl" >"$dir/replay.log" 2>&1 || {
  cat "$dir/replay.log" >&2
  echo "FAIL: the replay did not hold." >&2
  exit 1
}
if ! { grep -q "1 came back and were deleted again" "$dir/replay.log" && grep -q "^receipt " "$dir/replay.log"; }; then
  cat "$dir/replay.log" >&2
  echo "FAIL: the replay did not delete them again with a receipt." >&2
  exit 1
fi
[ "$(held "$restore_port")" = 0 ] || {
  echo "FAIL: the account deleted after the backup is still in the restored copy." >&2
  exit 1
}
if ! { ctl "$restored_url" rights replay-erasures >"$dir/replay-again.log" 2>&1 && grep -q " 0 came back" "$dir/replay-again.log"; }; then
  cat "$dir/replay-again.log" >&2
  echo "FAIL: a second replay, from the store, found someone or did not hold." >&2
  exit 1
fi
echo "   deleted again from the shipped copy with a receipt; a cut copy refused; a second run, from the store, finds nobody"
echo "Drill passed. Both servers stop now; $dir holds only made-up data."
