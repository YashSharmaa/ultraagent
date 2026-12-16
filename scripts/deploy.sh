#!/bin/sh
# One command to start or update a deployment on a host with Docker, from a clone of this
# repository. `./scripts/deploy.sh` is the start. `./scripts/deploy.sh webhooks` points the channels
# at it, once it answers from outside. See docs/deployment.md, which says what has and has not run.
#
# `--dry-run` with either prints every step it would take, in order, and runs nothing: no Docker, no
# file written, nothing sent, and no program but this shell's own builtins (decision DK13). It needs
# no Docker, so it can be read on any machine before a host exists. A cell's droplet and cluster
# have dry runs of their own: deploy/droplet/provision.sh and deploy/cluster/deploy.sh.
set -eu

# The repository's root, found without calling a program, so a dry run calls none.
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
cd "$here/.."

dry_run=0
prebuilt=0
action=start
for argument in "$@"; do
  case "$argument" in
    --dry-run) dry_run=1 ;;
    --prebuilt) prebuilt=1 ;;
    *) action=$argument ;;
  esac
done
case "$action" in
  start | webhooks) ;;
  *)
    echo "Usage: scripts/deploy.sh [start|webhooks] [--prebuilt] [--dry-run]" >&2
    exit 2
    ;;
esac

if [ "$dry_run" = 0 ]; then
  command -v docker >/dev/null 2>&1 || {
    echo "Docker is not installed on this host. See docs/deployment.md." >&2
    exit 1
  }
fi

# The last value .env gives a name, read by the shell itself.
env_value() {
  found=""
  if [ -f .env ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        "$1="*) found=${line#"$1="} ;;
      esac
    done <.env
  fi
  printf '%s' "$found"
}

public_host() {
  env_value PUBLIC_HOST
}

# Where a start is, for whoever reads it (decisions RLG4, RLG15): each phase says when it starts, and
# when it ends, with its exit code and seconds. Where DEPLOY_LEDGER names a file (server.sh's release
# keeps its ledger there) each of those lines goes there too: composed here from the phase's name,
# the time and an exit code, and nothing a command printed, which reaches the terminal alone. From
# `postgres` on the stack is touched: that phase is compose's `up` for postgres from this tree's
# files, which recreates the database's container wherever its definition changed, then come the
# migrations, and `switch` stops each app service's old container and starts the new one; server.sh's
# release goes back to the release before on a failure in any phase (RLG9). A dry run has none of
# this: it calls no program, and `date` is one.
phase=""
phase_line() {
  echo "$1"
  if [ -n "${DEPLOY_LEDGER:-}" ]; then printf '%s\n' "$1" >>"$DEPLOY_LEDGER"; fi
}
phase_start() {
  phase_end 0
  phase=$1
  phase_at=$(date +%s)
  phase_line "-- phase $phase: start, $(date -u +%H:%M:%SZ)"
}
phase_end() {
  [ -n "$phase" ] || return 0
  phase_line "-- phase $phase: end, exit $1, $(($(date +%s) - phase_at))s"
  phase=""
}
# Whatever ends the script, the phase it was in says so, with the code it ended on.
trap 'phase_end $?' EXIT

step_count=0
# In a dry run, one step: what it is for, and the command it would run.
would() {
  step_count=$((step_count + 1))
  printf '%3d. %s\n' "$step_count" "$1"
  if [ -n "${2:-}" ]; then
    printf '     $ %s\n' "$2"
  fi
}

need_host() {
  if [ -z "$(public_host)" ]; then
    if [ "$dry_run" = 1 ]; then
      would "Stop until PUBLIC_HOST is set in .env, and go on from here when it is run again"
      return 0
    fi
    echo "Set PUBLIC_HOST in .env to the name this host answers on, then run this again." >&2
    exit 1
  fi
}

# The cell this host serves, from its line in .env (provision.sh writes it there): the id alone, and
# only when deploy/cells holds that cell. Read by the shell itself, so a dry run calls nothing.
cell_id() {
  overrides=$(env_value CONTROL_PLANE_OVERRIDES)
  case "$overrides" in
    *'"cell":{"id":"'*) ;;
    *) return 0 ;;
  esac
  id=${overrides#*\"cell\":\{\"id\":\"}
  id=${id%%\"*}
  case "$id" in
    '' | *[!a-z0-9-]*) return 0 ;;
  esac
  [ -f "deploy/cells/$id.conf" ] && printf '%s' "$id"
  return 0
}

# Every release on a cell's droplet takes a backup before it migrates, through the
# cell's own nightly unit, so it is the same run: sealed, copied, and listed in the bucket, or it
# fails and nothing migrates. The unit is installed after a first install, which has nothing to keep.
backup_command() {
  printf '%s' "if [ -f /etc/systemd/system/oi-backup@.service ]; then systemctl start oi-backup@$1.service; else echo 'No backup: a first install, with nothing to keep yet'; fi"
}

# The ingress serves the Caddyfile of the release in place, proved by its bytes (decision OPH56).
# Compose recreates a container when its configuration changes, never when only the bytes of a file
# it mounts do, and a file mount keeps the file it was given when the container started. On the
# tunnelled host /opt/agent is a link each release moves, so through v0.33.22's whole release the
# ingress still read the release before's Caddyfile. These four functions are the same, word for
# word, in scripts/deploy.sh and deploy/au-host/server.sh, whose rollback runs them itself because
# the release before's deploy.sh may not have them (tests/deploy/ingress-caddyfile.test.ts).

# This release's Caddyfile, checked by the ingress's own image before anything moves, so a file that
# does not validate stops the release while the running ingress still serves the one before.
caddyfile_valid() {
  checked=$(docker compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null 2>&1) || {
    printf '%s\n' "$checked" | tail -n 20 >&2
    echo "This release's Caddyfile does not validate in the ingress's own image (above), so nothing moved: the running ingress serves as it did." >&2
    return 1
  }
  echo "ingress: this release's Caddyfile validates in the ingress's own image"
}

# The one file this release's compose configuration mounts at the ingress's /etc/caddy/Caddyfile,
# as compose itself resolves it (compose.yaml alone, or with the tunnelled host's override). Read
# without the env file's values wherever this compose can leave them out, and never printed.
caddyfile_source() {
  resolution=""
  if docker compose config --help 2>/dev/null | grep -q -e --no-env-resolution; then
    resolution=--no-env-resolution
  fi
  docker compose config --no-interpolate $resolution ingress </dev/null | awk '
    function item_done() {
      if (target == "/etc/caddy/Caddyfile" && source != "") print source
      source = ""
      target = ""
    }
    /^[^ ]/ { item_done(); top = $0; service = ""; next }
    top == "services:" && /^  [^ ]/ { item_done(); service = $1; sub(/:$/, "", service); next }
    service != "ingress" { next }
    /^ *- / { item_done() }
    { line = $0; sub(/^ *(- )?/, "", line) }
    line ~ /^source: / { source = substr(line, 9); gsub(/^"|"$/, "", source) }
    line ~ /^target: / { target = substr(line, 9); gsub(/^"|"$/, "", target) }
    END { item_done() }'
}

# Why the running ingress is not on the Caddyfile named, or nothing when it is: none runs, it mounts
# another file there, or what it holds differs from that file by even one byte.
ingress_drift() {
  running=$(docker compose ps -q ingress </dev/null) || return 1
  case "$running" in
    '')
      echo "none was running"
      return 0
      ;;
    *[!0-9a-f]*)
      echo "more than one was running"
      return 0
      ;;
  esac
  mounted=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$running" </dev/null) || return 1
  # Docker may name the file as compose gave it, through the link, or with the link resolved as it
  # was when the container started. Either is this file only when it leads to this file now.
  if [ "$mounted" != "$1" ]; then
    resolved=$(realpath "$1" 2>/dev/null) || resolved=""
    if [ -z "$resolved" ] || [ "$(realpath "$mounted" 2>/dev/null || :)" != "$resolved" ]; then
      echo "it mounted ${mounted:-no file} there"
      return 0
    fi
  fi
  docker compose exec -T ingress cat /etc/caddy/Caddyfile </dev/null | cmp -s - "$1" || echo "it held another Caddyfile"
  return 0
}

# The ingress on this release's Caddyfile before anything asks from outside: where it is not, the
# ingress alone is recreated (no other service moves), waited for until healthy, and read again.
# One line says which.
ingress_on_release() {
  caddyfile=$(caddyfile_source)
  case "$caddyfile" in
    /*) ;;
    *)
      echo "Compose's configuration names no file for the ingress's /etc/caddy/Caddyfile, so which Caddyfile it serves cannot be proved." >&2
      return 1
      ;;
  esac
  if [ ! -f "$caddyfile" ]; then
    echo "Compose mounts $caddyfile into the ingress, and that is not one file here, so which Caddyfile it serves cannot be proved." >&2
    return 1
  fi
  drift=$(ingress_drift "$caddyfile") || {
    echo "Docker did not say what the ingress runs." >&2
    return 1
  }
  if [ -z "$drift" ]; then
    echo "ingress: already on this release's Caddyfile ($caddyfile)"
    return 0
  fi
  docker compose up -d --no-deps --force-recreate ingress </dev/null || return 1
  tries=0
  until [ "$(docker compose ps --format '{{.Health}}' ingress </dev/null)" = healthy ]; do
    tries=$((tries + 1))
    if [ "$tries" -ge 60 ]; then
      echo "The ingress, recreated on this release's Caddyfile, did not become healthy: docker compose logs ingress says why." >&2
      return 1
    fi
    sleep 5
  done
  again=$(ingress_drift "$caddyfile") || return 1
  if [ -n "$again" ]; then
    echo "The ingress was recreated and is still not on this release's Caddyfile: $again." >&2
    return 1
  fi
  echo "ingress: recreated on this release's Caddyfile ($caddyfile) and healthy; before, $drift"
}

first_run() {
  if [ "$dry_run" = 1 ]; then
    would "There is no .env yet: write it from .env.production.example with this deployment's own keys, made in a stock Node container and never printed. Keep a copy offline" \
      "umask 077 && cp .env.production.example .env && docker run --rm -i --log-driver none --network none node:24-trixie-slim node --input-type=module - <scripts/deployment-keys.mjs >>.env"
    return 0
  fi
  umask 077
  cp .env.production.example .env
  docker run --rm -i --log-driver none --network none node:24-trixie-slim node --input-type=module - \
    <scripts/deployment-keys.mjs >>.env
  echo "Wrote .env with this deployment's own keys. Keep a copy of it offline." >&2
}

start() {
  [ -f .env ] || first_run
  need_host
  if [ "$dry_run" = 1 ]; then
    host=$(public_host)
    if [ "$prebuilt" = 1 ]; then
      would "The image scripts/ship-image.sh loaded, never built here" "docker image inspect agent:local --format '{{.Id}}'"
    else
      would "Build the image, its base pulled and its system packages installed anew (CI16)" "docker compose build --pull --build-arg PACKAGES_AS_OF=<now>"
    fi
    would "Check this release's Caddyfile in the ingress's own image, and stop here, before anything moves, if it does not validate" \
      "docker compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile"
    would "Start Postgres and wait until it is healthy" "docker compose up -d --wait postgres"
    cell=$(cell_id)
    if [ -n "$cell" ]; then
      would "A backup before the migrations, through cell $cell's own unit, so a bad one can be undone; stop here if it fails" "$(backup_command "$cell")"
    else
      would "No backup before the migrations: this host's .env names no cell of deploy/cells, so nothing here has a backup to take"
    fi
    would "Migrate: the schema, then the workflow world's tables" "docker compose run --rm migrate"
    would "The preflight: stop here on anything that would stop a server" "docker compose run --rm preflight"
    would "Start the rest" "docker compose up -d --remove-orphans ingress web agent scheduler browser"
    for service in web agent scheduler browser; do
      would "Wait until $service is healthy, up to 5 minutes" "docker compose ps --format '{{.Health}}' $service"
    done
    would "Find the one Caddyfile this release mounts into the ingress, from compose's own configuration, without the env file's values (where this compose can leave them out)" \
      "docker compose config --no-interpolate --no-env-resolution ingress"
    would "Read the file the running ingress mounts, and the bytes it holds" "docker compose exec -T ingress cat /etc/caddy/Caddyfile"
    would "Where it mounts another file or holds other bytes, recreate the ingress alone on this release's Caddyfile, wait until it is healthy, read it again, and say so in one line (decision OPH56)" \
      "docker compose up -d --no-deps --force-recreate ingress"
    would "Ask from outside whether every route answers as it should, up to 6 tries 15 seconds apart" \
      "docker compose run --rm ctl doctor --public-url https://${host:-<PUBLIC_HOST>}"
    return 0
  fi
  phase_start image
  if [ "$prebuilt" = 1 ]; then
    docker image inspect agent:local --format '{{.Id}}' >/dev/null 2>&1 || {
      echo "There is no agent:local here: load it with scripts/ship-image.sh from a machine that can build it." >&2
      exit 1
    }
  else
    docker compose build --pull --build-arg PACKAGES_AS_OF="$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  phase_start caddyfile
  caddyfile_valid
  phase_start postgres
  docker compose up -d --wait postgres
  cell=$(cell_id)
  if [ -n "$cell" ]; then
    phase_start backup
    sh -c "$(backup_command "$cell")" || {
      echo "The backup before the migrations failed, so nothing was migrated: journalctl -u oi-backup@$cell says why." >&2
      exit 1
    }
  fi
  phase_start migrate
  docker compose run --rm migrate
  # It names every key and sign-off that is missing, and it stops here on what would stop a server.
  phase_start preflight
  if [ -n "${DEPLOY_STOPPING:-}" ]; then
    # server.sh's release (RLG15): the report reaches the terminal on standard error, and what stops
    # the deployment, the doctor's own block of it (`--ledger`), goes to that file for its ledger:
    # held in this shell, and only the block, its heading to the empty line that ends it, written
    # there, so nothing else on that stream reaches a file of the server's.
    said=0
    stops=$(docker compose run --rm -T preflight node_modules/.bin/tsx scripts/ctl.ts doctor --production --ledger) || said=$?
    printf '%s\n' "$stops" | awk '/^What stops this deployment \(/ { inside = 1 } inside { print } inside && $0 == "" { inside = 0 }' >"$DEPLOY_STOPPING"
    [ "$said" = 0 ] || exit "$said"
  else
    docker compose run --rm preflight
  fi
  # From here on what ran before is stopped, service by service, and this release's started.
  phase_start switch
  docker compose up -d --remove-orphans ingress web agent scheduler browser
  phase_start health
  for service in web agent scheduler browser; do
    wait_healthy "$service"
  done
  # `up` above leaves a running ingress alone when only its Caddyfile's bytes changed (OPH56).
  phase_start ingress
  ingress_on_release
  # A first certificate takes a minute, so a name that does not answer yet gets a few tries.
  phase_start reach
  attempt=0
  until docker compose run --rm ctl doctor --public-url "https://$(public_host)"; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 6 ]; then
      echo "Everything started, and it does not answer as it should from outside. See above." >&2
      exit 1
    fi
    sleep 15
  done
  phase_end 0
  echo "Running at https://$(public_host). Next: ./scripts/deploy.sh webhooks"
}

wait_healthy() {
  attempt=0
  while [ "$attempt" -lt 60 ]; do
    states=$(docker compose ps --format '{{.Health}}' "$1")
    if [ -n "$states" ] && ! printf '%s\n' "$states" | grep -qv '^healthy$'; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 5
  done
  echo "$1 did not become healthy. docker compose logs $1 says why." >&2
  exit 1
}

webhooks() {
  need_host
  host=$(public_host)
  if [ "$dry_run" = 1 ]; then
    if [ ! -f .env ] || [ -n "$(env_value TELEGRAM_BOT_TOKEN)" ]; then
      would "Point the Telegram bot at this host, and set its name with \"(AI)\" (only when TELEGRAM_BOT_TOKEN is set)" \
        "docker compose run --rm ctl telegram setup --webhook https://${host:-<PUBLIC_HOST>}/webhooks/telegram"
    fi
    if [ ! -f .env ] || [ -n "$(env_value LINQ_API_KEY)" ]; then
      would "Point Linq at this host; its signing secret goes straight into .env and is never printed (only when LINQ_API_KEY is set)" \
        "docker compose run --rm --user <this user> -e CTL_ACTOR=deploy.sh -v ./.env:/run/deployment.env ctl imessage webhook --url https://${host:-<PUBLIC_HOST>}/webhooks/imessage --env-file /run/deployment.env"
      would "Restart the servers that read it" "docker compose up -d agent scheduler"
    fi
    return 0
  fi
  if [ -n "$(env_value TELEGRAM_BOT_TOKEN)" ]; then
    docker compose run --rm ctl telegram setup --webhook "https://$host/webhooks/telegram"
  fi
  if [ -n "$(env_value LINQ_API_KEY)" ]; then
    # Linq shows its signing secret once, so it goes straight into .env and is not printed. This
    # runs as whoever owns that file, because a service here holds no capability to write another's.
    docker compose run --rm --user "$(id -u):$(id -g)" -e CTL_ACTOR=deploy.sh \
      -v "$PWD/.env:/run/deployment.env" ctl \
      imessage webhook --url "https://$host/webhooks/imessage" --env-file /run/deployment.env
    docker compose up -d agent scheduler
  fi
}

if [ "$dry_run" = 1 ]; then
  echo "A dry run of scripts/deploy.sh $action: every step it would take, in order. Nothing runs, nothing is written, nothing is sent."
fi
case "$action" in
  start) start ;;
  webhooks) webhooks ;;
esac
if [ "$dry_run" = 1 ]; then
  echo "$step_count steps. Nothing ran."
fi
