# Shared by `deploy/cluster/deploy.sh` and `deploy/droplet/provision.sh`: which cell, and how a step
# runs. Sourced, never run. POSIX sh, so the same lines run on a developer's machine and on a droplet.
#
# A dry run prints every step, numbered, with the command it would run, and runs nothing: no program
# but this shell's own builtins is called, nothing is written and nothing is sent. The printed
# commands read as one shell session, so a value one step finds (a network's id, an image's digest)
# is a variable the later steps name. `tests/deploy/dry-run.test.ts` holds both scripts to this by
# running them with every outside program on PATH replaced by a trap.

# The script that sources this sets `cells_dir` and `dry_run`.
# shellcheck disable=SC2154
step_count=0

# The cell named on the command line, read from deploy/cells/<cell>.conf. A name that is not a cell
# file here is refused before anything else happens.
load_cell() {
  case "$1" in
    '' | *[!a-z0-9-]*)
      echo "Name a cell: one of $(cells_known)." >&2
      exit 2
      ;;
  esac
  cell_file="$cells_dir/$1.conf"
  if [ ! -f "$cell_file" ]; then
    echo "There is no cell \"$1\". The cells are: $(cells_known)." >&2
    exit 2
  fi
  # shellcheck source=/dev/null
  . "$cell_file"
  if [ "$CELL_ID" != "$1" ]; then
    echo "$cell_file names itself $CELL_ID, not $1." >&2
    exit 2
  fi
  for fact in CELL_REGION CELL_AT_REST CELL_VPC_RANGE CELL_DROPLET_SIZE CELL_NODE_SIZE \
    CELL_NODE_COUNT CELL_KUBERNETES_VERSION CELL_MAINTENANCE_WINDOW CELL_SPACES_ENDPOINT \
    CELL_FILES_BUCKET CELL_BACKUP_BUCKET CELL_LOGS_BUCKET; do
    eval "value=\${$fact:-}"
    if [ -z "$value" ]; then
      echo "$cell_file has no $fact." >&2
      exit 2
    fi
  done
}

cells_known() {
  known=""
  for file in "$cells_dir"/*.conf; do
    name=${file##*/}
    known="$known${known:+, }${name%.conf}"
  done
  printf '%s' "$known"
}

# One step: what it is for, then the command. In a dry run it is printed and nothing runs.
# Otherwise it is printed and run in this shell, and the first that fails stops everything after it.
step() {
  step_count=$((step_count + 1))
  printf '%3d. %s\n' "$step_count" "$1"
  printf '     $ %s\n' "$2"
  if [ "$dry_run" = 1 ]; then
    return 0
  fi
  if ! eval "$2"; then
    echo "Step $step_count failed, so nothing after it ran: $1" >&2
    exit 1
  fi
}

# A step an operator takes by hand (a console, a key shown once, a record at the DNS host), printed in
# both modes. Nothing here can do it for them, and nothing after it needs it to have happened yet.
by_hand() {
  step_count=$((step_count + 1))
  printf '%3d. By hand: %s\n' "$step_count" "$1"
}

part() {
  printf '\n== %s\n' "$1"
}

# A value the run needs from whoever runs it, by name. A dry run shows the name in angle brackets
# when it is not set; a real run stops.
needs() {
  eval "value=\${$1:-}"
  if [ -n "$value" ]; then
    return 0
  fi
  if [ "$dry_run" = 1 ]; then
    eval "$1='<$1>'"
    return 0
  fi
  echo "Set $1 first: $2" >&2
  exit 2
}

# The top-level prefixes the app writes its files under in the files bucket: uploads, a session's
# attachments, originals kept for code, made files, code projects' sealed copies, long jobs'
# records and upload links' records (intake/, C3V10). Each gets its own rule, and `held/` none: while a legal hold stands, the reaper keeps a
# copy of each object it holds under `held/<key>`, which the bucket must never expire, and the
# retention schedule deletes those copies when the hold is released (decision F7,
# 2026-11-19, C3F7). `tests/deploy/dry-run.test.ts` reads every blob key builder in the
# app and fails on a prefix that is not here. Read by the scripts that source this file.
# shellcheck disable=SC2034
files_bucket_prefixes="attachments/ compute/ intake/ jobs/ made/ originals/ uploads/"

# A bucket's lifecycle configuration, as JSON, with builtins alone: every object after $1 days, or,
# with prefixes as $2, one rule per prefix and nothing for any other key.
lifecycle_json() {
  if [ -z "${2:-}" ]; then
    printf '{"Rules":[{"ID":"expire","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":%s}}]}' "$1"
    return 0
  fi
  rules=""
  for prefix in $2; do
    rules="$rules${rules:+,}{\"ID\":\"expire-${prefix%/}\",\"Status\":\"Enabled\",\"Filter\":{\"Prefix\":\"$prefix\"},\"Expiration\":{\"Days\":$1}}"
  done
  printf '{"Rules":[%s]}' "$rules"
}
