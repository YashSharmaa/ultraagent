#!/bin/sh
# A cell droplet's backup (decision DK6), with the commands the cluster's backup job runs: the roles,
# then the database in Postgres's own format, sealed with rclone's `crypt` under BACKUP_PASSPHRASE
# and copied once each to the cell's backup bucket, whose lifecycle rule deletes it after 7 days.
# `oi-backup@<cell>.timer` runs it at 04:41 UTC, an hour after the nightly purge starts.
# deploy/backup/drill.sh rehearses the same lines and a restore on a throwaway Postgres.
#
#   deploy/backup/backup.sh <cell> [--to=bucket|sftp|both] [--dry-run]
#
# A second home (decision RBB1): `--to=sftp` or `--to=both` seals here first, into a folder of its
# own, and deploy/backup/sftp.sh copies only those sealed files to a host over SFTP, through a key
# that host keeps upload-only, checks each by size and SHA-256 on arrival, and fails if the far
# folder lists a copy older than the 7-day window. It runs only for a cell that declares the far
# host's country (CELL_BACKUP_SFTP_AT_REST in its file, as `cell.backups` in its line), and never
# with the passphrase in its environment. Without `--to`, a real run reads BACKUP_TARGETS from .env,
# and the bucket alone when that is empty, so a timer already installed does what it did.
#
# Run on the droplet, from the deployment's folder. The bucket's key and the passphrase come from
# .env by name into this shell alone, and reach rclone through its environment, never a command
# line; nothing is printed but what each step is.
set -eu

case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
cd "$here/../.."
cells_dir=deploy/cells
# shellcheck source=deploy/cells/lib.sh
. "$cells_dir/lib.sh"

dry_run=0
targets=""
positional=""
for argument in "$@"; do
  case "$argument" in
    --dry-run) dry_run=1 ;;
    --to=bucket | --to=sftp | --to=both) targets=${argument#--to=} ;;
    -*)
      echo "Usage: deploy/backup/backup.sh <cell> [--to=bucket|sftp|both] [--dry-run]" >&2
      exit 2
      ;;
    *) positional="$positional $argument" ;;
  esac
done
# shellcheck disable=SC2086
set -- $positional
load_cell "${1:-}"

rclone_image=rclone/rclone:1.75.2
work="<a scratch folder>"
if [ "$dry_run" = 0 ]; then
  if [ ! -f .env ]; then
    echo "There is no .env here: run this from the deployment's folder." >&2
    exit 1
  fi
  # Never this unit's private /tmp: dockerd mounts `$work` from the host (oi-backup@.service sets
  # TMPDIR to its StateDirectory, cold audit 7).
  work=$(mktemp -d -p "${TMPDIR:-/tmp}")
  chmod 700 "$work"
  trap 'rm -rf "$work"' EXIT
fi

# One value from .env, by its name.
from_env() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

if [ -z "$targets" ]; then
  targets=bucket
  if [ "$dry_run" = 0 ]; then
    targets=$(from_env BACKUP_TARGETS)
    targets=${targets:-bucket}
  fi
fi
case "$targets" in
  bucket) to_bucket=1 to_sftp=0 ;;
  sftp) to_bucket=0 to_sftp=1 ;;
  both) to_bucket=1 to_sftp=1 ;;
  *)
    echo "BACKUP_TARGETS is \"$targets\": bucket, sftp or both." >&2
    exit 2
    ;;
esac
# A second home is a place our data rests, so its country is declared before anything goes there:
# the operators decide it, and the doctor holds the cell's line to the same (RBB3).
sftp_at_rest=${CELL_BACKUP_SFTP_AT_REST:-}
if [ "$to_sftp" = 1 ]; then
  case "$sftp_at_rest" in
    US | AU | country:[A-Z][A-Z]) ;;
    *)
      echo "Cell $CELL_ID declares no country for a second home (CELL_BACKUP_SFTP_AT_REST in $cell_file, and \"backups\" in the cell's line): nothing is copied to a host whose country nobody has declared." >&2
      exit 2
      ;;
  esac
fi

where=$CELL_BACKUP_BUCKET
[ "$to_sftp" = 1 ] && where="$where and a second home in $sftp_at_rest"
[ "$to_bucket" = 0 ] && where="a second home in $sftp_at_rest"
part "backup: cell $CELL_ID's database, sealed, into $where, from $CELL_REGION"
step "A copy's name is its time, which says nothing about anyone" \
  "stamp=\$(date -u +%Y%m%dT%H%M%SZ) && mkdir -m 700 \"$work/plain\" \"$work/sealed\""
step "The roles, which live outside the database" \
  "docker compose exec -T postgres pg_dumpall --username=agent --database=agent --roles-only > \"$work/plain/roles-\$stamp.sql\""
step "The database, in Postgres's own format" \
  "docker compose exec -T postgres pg_dump --username=agent --dbname=agent --format=custom --compress=6 --no-owner > \"$work/plain/agent-\$stamp.dump\""
step "The list of deletions kept outside the database: brought up to date, and a copy sealed by its own signature, beside the dump and never inside it (RBA3, RBA5)" \
  "{ docker compose run --rm -T ctl rights erasure-list ship && docker compose run --rm -T --user \"\$(id -u):\$(id -g)\" -v \"$work/plain:/out\" ctl rights erasure-list export --out \"/out/erasures-\$stamp.jsonl\"; } || echo \"backup: the list of deletions was not shipped tonight; rights replay-erasures will refuse until it is\" >&2"
step "The passphrase, from .env by name into this shell alone; it reaches rclone on its standard input" \
  "RCLONE_CONFIG_SEALED_PASSWORD=\$(from_env BACKUP_PASSPHRASE | docker run --rm --log-driver none -i $rclone_image obscure -) && test -n \"\$RCLONE_CONFIG_SEALED_PASSWORD\" && export RCLONE_CONFIG_SEALED_PASSWORD"
if [ "$to_bucket" = 1 ]; then
  step "The bucket's key, from .env by name into this shell alone" \
    "RCLONE_CONFIG_SPACES_ACCESS_KEY_ID=\$(from_env BACKUP_S3_ACCESS_KEY_ID) && RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY=\$(from_env BACKUP_S3_SECRET_ACCESS_KEY) && test -n \"\$RCLONE_CONFIG_SPACES_ACCESS_KEY_ID\" && export RCLONE_CONFIG_SPACES_ACCESS_KEY_ID RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY"
  step "Sealed and copied, each file once" \
    "docker run --rm --log-driver none -v \"$work/plain:/work:ro\" -e RCLONE_CONFIG_SPACES_ACCESS_KEY_ID -e RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY -e RCLONE_CONFIG_SEALED_PASSWORD -e RCLONE_CONFIG_SPACES_TYPE=s3 -e RCLONE_CONFIG_SPACES_PROVIDER=DigitalOcean -e RCLONE_CONFIG_SPACES_ENDPOINT=$CELL_SPACES_ENDPOINT -e RCLONE_CONFIG_SPACES_ACL=private -e RCLONE_CONFIG_SPACES_NO_CHECK_BUCKET=true -e RCLONE_CONFIG_SEALED_TYPE=crypt -e RCLONE_CONFIG_SEALED_REMOTE=spaces:$CELL_BACKUP_BUCKET/postgres -e RCLONE_CONFIG_SEALED_FILENAME_ENCRYPTION=off -e RCLONE_CONFIG_SEALED_DIRECTORY_NAME_ENCRYPTION=false $rclone_image copy /work sealed: --immutable"
  step "Listed in the bucket tonight: the roles and the dump, or the run fails, so a night that uploaded nothing is never a quiet success" \
    "listed=\$(docker run --rm --log-driver none -e RCLONE_CONFIG_SPACES_ACCESS_KEY_ID -e RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY -e RCLONE_CONFIG_SEALED_PASSWORD -e RCLONE_CONFIG_SPACES_TYPE=s3 -e RCLONE_CONFIG_SPACES_PROVIDER=DigitalOcean -e RCLONE_CONFIG_SPACES_ENDPOINT=$CELL_SPACES_ENDPOINT -e RCLONE_CONFIG_SPACES_NO_CHECK_BUCKET=true -e RCLONE_CONFIG_SEALED_TYPE=crypt -e RCLONE_CONFIG_SEALED_REMOTE=spaces:$CELL_BACKUP_BUCKET/postgres -e RCLONE_CONFIG_SEALED_FILENAME_ENCRYPTION=off -e RCLONE_CONFIG_SEALED_DIRECTORY_NAME_ENCRYPTION=false $rclone_image lsf sealed: --include \"*-\$stamp.*\") && missing=0 && for name in \"roles-\$stamp.sql\" \"agent-\$stamp.dump\"; do case \"\$listed\" in *\"\$name\"*) ;; *) echo \"backup: \$name is not in the bucket\" >&2; missing=1 ;; esac; done && test \"\$missing\" = 0 && echo \"backup: both files listed tonight\""
fi
if [ "$to_sftp" = 1 ]; then
  step "Sealed here first, into a folder of its own, for the second home" \
    "docker run --rm --log-driver none -v \"$work:/work\" -e RCLONE_CONFIG_SEALED_PASSWORD -e RCLONE_CONFIG_SEALED_TYPE=crypt -e RCLONE_CONFIG_SEALED_REMOTE=/work/sealed -e RCLONE_CONFIG_SEALED_FILENAME_ENCRYPTION=off -e RCLONE_CONFIG_SEALED_DIRECTORY_NAME_ENCRYPTION=false $rclone_image copy /work/plain sealed: --immutable"
  step "The passphrase and the bucket's key leave this shell before anything goes to the far host" \
    "unset RCLONE_CONFIG_SEALED_PASSWORD RCLONE_CONFIG_SPACES_ACCESS_KEY_ID RCLONE_CONFIG_SPACES_SECRET_ACCESS_KEY"
  step "Only sealed files, copied to the far host, each checked by size and SHA-256 on arrival, and its folder held to the window" \
    "env -i PATH=\"\$PATH\" HOME=\"\${HOME:-/root}\" BACKUP_SFTP_HOST=\"\$(from_env BACKUP_SFTP_HOST)\" BACKUP_SFTP_PORT=\"\$(from_env BACKUP_SFTP_PORT)\" BACKUP_SFTP_USER=\"\$(from_env BACKUP_SFTP_USER)\" BACKUP_SFTP_PATH=\"\$(from_env BACKUP_SFTP_PATH)\" BACKUP_SFTP_KEY_FILE=\"\$(from_env BACKUP_SFTP_KEY_FILE)\" BACKUP_SFTP_KNOWN_HOSTS=\"\$(from_env BACKUP_SFTP_KNOWN_HOSTS)\" deploy/backup/sftp.sh put \"$work/sealed\""
fi
if [ "$dry_run" = 1 ]; then
  echo
  echo "$step_count steps. Nothing ran."
fi
