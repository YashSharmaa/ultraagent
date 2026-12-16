#!/bin/sh
# One host behind a Cloudflare Tunnel, run from the operator's own machine (decisions AH1 to AH16,
# amended by AH17 onward): the host runs compose.yaml with deploy/au-host/compose.tunnel.yaml. Each
# part is one command, in the order a first setup takes them. `--dry-run` before any part prints
# what it would send and runs nothing.
#
#   sh deploy/au-host/host.sh [--dry-run] [--allow-uncommitted] <part> [arguments]
#
# `--allow-uncommitted` lets a part that names a release run from a checkout with changes, for this
# run only: the release is named by HEAD, and `code` sends the changed files over the tree.
#
# On the host (deploy/au-host/server.sh does the work there, as root):
#   preflight [--probe-gvisor]      read only: what the host is, and a go or no-go per decision
#   harden                          checks key-only SSH and ufw; updates, the journal
#   runtime                         Docker's engine at its pins from Docker's source, held (a host
#                                   that has them is left alone, its key and source checked, ORD4);
#                                   daemon.json (json-file, compared by what it says), gnupg
#   code [--base-on-host <dir>]     HEAD's tree: <dir> already on the host (its commit's archive)
#                                   and the files that differ sent over it, or the whole archive
#   image [--reuse <image> [--differs-ok]] [--build]   agent:<commit>, never built while serving
#   env-init                        the host's env file and its own keys, once
#   env --carry-development-ledger  the two env files already copied to the host, layered by name,
#                                   then removed from it once merged
#   files-store                     the stack's own file store on the host (until Spaces, AH27)
#   host <name>                     PUBLIC_HOST, the name the stack answers on
#   tunnel                          the tunnel's credentials and config for the stack's cloudflared:
#                                   au., app., and files. whenever the host's PUBLIC_FILES_HOST is set
#   derive                          the markets at internal, the cell au-1, the limits, the ack
#   check                           the check alone for HEAD's tree on the host, before its image
#                                   is built: the running image, the commit's source mounted (RLG7)
#   release [--retry]               the check before anything changes, backup, switch, deploy.sh
#                                   --prebuilt, back on any failure of deploy.sh; each phase in the
#                                   server's ledger of the attempt; --retry for a commit marked bad
#   release-log [n]                 the server's release attempts, and the nth newest's ledger
#   ops-roles                       the /ops roles' passwords and addresses, made on the host
#   units                           the nightly sealed backup, the health timer, the weekly reboot
#                                   window and the stack at boot; a unit already so is untouched
#   backup-key                      the backup passphrase, made on this machine once, sent to the host
#   backup-now | drill | health-now | stop-app | doctor | webhook-info
#   status                          the stack, releases, health, backups, and the engine's pins
#   anchor-import <folder> <reason> <who>   a folder's checkpoints/ (copies signed before the host
#                                   had its own store) copied into the host's own store, only
#                                   what its database already says, byte for byte (OPH31)
#   runner                          the runner's gVisor engine, COMPUTE_POD_*, and with the image
#                                   recorded, COMPUTE_TEMPLATE and the stack's compute service;
#                                   what is already as it should be is not restarted (ORD1)
#   sandbox-image                   the code machine's image for linux/amd64, built and checked
#                                   on the host; its lock file and SBOM come back here
#   code-proof [market]             a code job end to end on the stack (code-proof.ts)
#   webhook                         this machine's marker first (no poller here takes it), then
#                                   setWebhook
#   restore <dump> <database> | counts <database> <file> | migrations <database>
#   audit-verify <database> | drop <database>
# On this machine:
#   backup-pull                     every sealed nightly copy the host lists, into $backup_dir
#                                   ($HOME/.ultraagent/au-host-backups, or AU_BACKUP_DIR), each
#                                   one's sha256 checked, 7 days kept: run it on a schedule
#   seal <file>                     a dump sealed with the backup passphrase, the plain file removed
#   compare <counts> <counts>       two `counts` files, table by table
#
# What it needs from the caller's environment, by name, and never a key: AU_HOST_SSH_HOST and
# AU_HOST_SSH_PORT (the host's address and SSH port), AU_HOST_SSH_USER (root), AU_TUNNEL_ID (the
# tunnel's id, for `tunnel`), AU_DOMAIN (your own domain, for `host` and `tunnel`), and optionally
# AU_HOST_SSH_KEY ($HOME/.ssh/id_ed25519). Values travel only on standard input over SSH, and
# nothing here prints one.
set -eu

case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
cd "$here/../.."
self=$PWD/deploy/au-host/host.sh

dry_run=0
allow_uncommitted=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --allow-uncommitted) allow_uncommitted=1 ;;
    *) break ;;
  esac
  shift
done
part=${1:-}
[ "$#" -gt 0 ] && shift

domain=${AU_DOMAIN:-}
key=${AU_HOST_SSH_KEY:-$HOME/.ssh/id_ed25519}
config_dir=$HOME/.config/ultraagent
server_env=$config_dir/au-server.env
owner_marker=$config_dir/telegram-webhook-owner.json
# The off-host copies of the sealed nightly backups, outside every checkout, readable by this user
# alone (AH21).
backup_dir=${AU_BACKUP_DIR:-$HOME/.ultraagent/au-host-backups}

say() { printf '%s\n' "$*"; }
fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

need_host() {
  [ -n "${AU_HOST_SSH_HOST:-}" ] || fail "Set AU_HOST_SSH_HOST (the host's address) first."
  [ -n "${AU_HOST_SSH_PORT:-}" ] || fail "Set AU_HOST_SSH_PORT (its SSH port) first."
  case "$AU_HOST_SSH_PORT" in *[!0-9]*) fail "AU_HOST_SSH_PORT is a number." ;; esac
  [ -f "$key" ] || fail "No key at $key."
}

# SSH with our key alone, and the host's own key checked (taken on the first login, then held).
remote() {
  need_host
  if [ "$dry_run" = 1 ]; then
    say "would run on ${AU_HOST_SSH_USER:-root}@$AU_HOST_SSH_HOST: $*"
    return 0
  fi
  ssh -o BatchMode=yes -o IdentitiesOnly=yes -i "$key" -o StrictHostKeyChecking=accept-new \
    -o ServerAliveInterval=30 -o ConnectTimeout=20 -p "$AU_HOST_SSH_PORT" "${AU_HOST_SSH_USER:-root}@$AU_HOST_SSH_HOST" "$@"
}

send_server() {
  [ "$dry_run" = 1 ] && return 0
  remote 'umask 077 && mkdir -p /var/lib/ultra && cat >/var/lib/ultra/server.sh' <deploy/au-host/server.sh
}

# One part of server.sh on the host. The script goes first, into root's own folder, so the part's
# own standard input stays free for what it reads (a release's tree, env lines, a dump).
on_host() {
  for argument in "$@"; do
    case "$argument" in *[!A-Za-z0-9_.:/-]*) fail "Not a plain argument: $argument" ;; esac
  done
  send_server
  remote "sh /var/lib/ultra/server.sh $*"
}

# HEAD's commit, in full. A release ships a commit (as scripts/ship-image.sh holds): a checkout
# with changes stops here unless --allow-uncommitted says this run ships them over that commit.
commit_of() {
  if [ -n "$(git status --porcelain)" ] && [ "$allow_uncommitted" = 0 ]; then
    fail "This checkout has changes: a release ships a commit. Commit them, or pass --allow-uncommitted for this run alone."
  fi
  git rev-parse --verify --quiet "HEAD^{commit}" || fail "No commit here."
}

# The files a release adds over another commit's tree: what changed since <base> in commits, and,
# with --allow-uncommitted, what this checkout changed and holds new. Never an env file or a key.
changed_files() {
  since=$1
  {
    [ "$since" = "$(git rev-parse HEAD)" ] || git diff --name-only --diff-filter=ACMR "$since" HEAD
    if [ "$allow_uncommitted" = 1 ]; then
      git diff --name-only --diff-filter=ACMR HEAD
      git ls-files --others --exclude-standard
    fi
  } | LC_ALL=C sort -u | grep -v -E '(^|/)\.env|\.(pem|key)$' || true
}

# The backup passphrase, from this machine's server file by name, on standard output for a pipe
# alone.
passphrase() {
  [ -f "$server_env" ] || fail "No $server_env: run host.sh backup-key first."
  value=$(sed -n 's/^AU_BACKUP_PASSPHRASE=//p' "$server_env" | tail -n 1)
  [ -n "$value" ] || fail "No AU_BACKUP_PASSPHRASE in $server_env: run host.sh backup-key first."
  printf '%s\n' "$value"
  unset value
}

# A file's SHA-256, by whichever tool this machine has.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

gpg_here() {
  gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 0 "$@"
}

case "$part" in
  preflight)
    need_host
    release=$(cat deploy/sandbox-runner/runsc.version)
    if [ "$dry_run" = 1 ]; then
      say "would send deploy/au-host/preflight.sh $* (gVisor $release) to the host, read only"
      exit 0
    fi
    remote "GVISOR_RELEASE=$release sh -s -- $*" <deploy/au-host/preflight.sh
    ;;

  harden | runtime | units | drill | status | stop-app | ops-roles | doctor | webhook-info | files-store | files-check | runner)
    on_host "$part"
    ;;

  # The code machine's image for linux/amd64 on the host (AH29): HEAD's commit as git archive into
  # /opt/ultraagent/src-<commit> (once), build.sh build and check there under the runner's gVisor,
  # then the lock file and the SBOM that check wrote come back into this checkout for a commit.
  sandbox-image)
    commit=$(commit_of)
    tree=/opt/ultraagent/src-$(printf '%s' "$commit" | cut -c1-8)
    if [ "$dry_run" = 1 ]; then
      say "would send git archive $commit to $tree if absent, run server.sh sandbox-image $tree, and bring back image.lock.json and sbom/linux-amd64.cdx.json"
      exit 0
    fi
    if ! remote "test -d $tree"; then
      git archive --format=tar "$commit" | remote "mkdir -p $tree.partial && tar -xf - -C $tree.partial && mv $tree.partial $tree"
    fi
    on_host sandbox-image "$tree"
    remote 'sh /var/lib/ultra/server.sh sandbox-record lock' >deploy/sandbox-image/image.lock.json.next
    remote 'sh /var/lib/ultra/server.sh sandbox-record sbom' >deploy/sandbox-image/sbom/linux-amd64.cdx.json.next
    mv deploy/sandbox-image/image.lock.json.next deploy/sandbox-image/image.lock.json
    mv deploy/sandbox-image/sbom/linux-amd64.cdx.json.next deploy/sandbox-image/sbom/linux-amd64.cdx.json
    say "brought back deploy/sandbox-image/image.lock.json and sbom/linux-amd64.cdx.json: commit them"
    ;;

  code-proof)
    if [ "$dry_run" = 1 ]; then
      say "would send deploy/au-host/code-proof.ts to the host's /var/lib/ultra and run it in the stack's ctl container"
      exit 0
    fi
    send_server
    # No secret in it: readable by the image's own user, which the container runs as.
    remote 'cat >/var/lib/ultra/code-proof.ts && chmod 0644 /var/lib/ultra/code-proof.ts' <deploy/au-host/code-proof.ts
    remote "sh /var/lib/ultra/server.sh code-proof ${1:-in}"
    ;;

  health-now)
    on_host health
    ;;

  backup-now)
    on_host backup
    ;;

  # The off-host second home of the sealed nightly copies (derive.ts's `backups`): run on a
  # machine of the operator's own, on a schedule after the host's nightly backup.
  backup-pull)
    need_host
    [ "$dry_run" = 1 ] && say "would pull every sealed copy the host lists into $backup_dir, check each sha256, and keep 7 days" && exit 0
    mkdir -p "$backup_dir"
    chmod 700 "$backup_dir"
    remote 'sh /var/lib/ultra/server.sh backup-list' | while read -r sum name; do
      case "$name" in agent-[0-9]*Z.dump.gpg) ;; *) continue ;; esac
      [ -f "$backup_dir/$name" ] && continue
      # </dev/null: ssh would otherwise read the rest of the list this loop is reading.
      (umask 077 && remote "sh /var/lib/ultra/server.sh backup-send $name" </dev/null >"$backup_dir/$name.partial")
      if [ "$(sha256_of "$backup_dir/$name.partial")" = "$sum" ]; then
        mv "$backup_dir/$name.partial" "$backup_dir/$name"
        say "pulled $name, sha256 checked"
      else
        rm -f "$backup_dir/$name.partial"
        say "PULL FAILED for $name: its sha256 did not match"
      fi
    done
    find "$backup_dir" -maxdepth 1 -name 'agent-*.dump.gpg' -mtime +6 -delete
    say "$(find "$backup_dir" -maxdepth 1 -name 'agent-*.dump.gpg' | wc -l | tr -d ' ') sealed copies here, $(date '+%Y-%m-%d %H:%M')"
    alerts=$(remote 'tail -n 3 /var/lib/ultra/alerts 2>/dev/null' || true)
    [ -z "$alerts" ] || say "host alerts: $alerts"
    ;;

  anchor-import)
    folder=${1:-}
    reason=${2:-}
    by=${3:-}
    [ -d "$folder/checkpoints" ] || fail "Name the folder that holds checkpoints/ (a local run keeps them in <checkout>/.eve/audit-anchor)."
    case "$reason" in '' | *[!A-Za-z0-9_.:-]*) fail "Name the reason as a code, with no spaces, such as copies_from_development." ;; esac
    case "$by" in '' | *[!A-Za-z0-9\ .\'-]*) fail "Name who, in letters and spaces, such as \"Jane Doe and John Roe\"." ;; esac
    files=$(find "$folder/checkpoints" -type f -name '*.json' | wc -l | tr -d ' ')
    if [ "$dry_run" = 1 ]; then
      say "would send $files copies from $folder/checkpoints to the host, for ctl audit anchor-import --by \"$by\" --reason $reason"
      exit 0
    fi
    send_server
    # Who on the first line, then the tar, so who never goes on ssh's command line (ctl takes it
    # as --by on the host, as audit cell-move does).
    { printf '%s\n' "$by"; COPYFILE_DISABLE=1 tar -C "$folder" -cf - checkpoints; } |
      remote "sh /var/lib/ultra/server.sh anchor-import $reason"
    ;;

  code)
    commit=$(commit_of)
    base=""
    if [ "${1:-}" = --base-on-host ]; then
      base=${2:-}
      case "$base" in /opt/ultraagent/src-[0-9a-f]*) ;; *) fail "--base-on-host names /opt/ultraagent/src-<commit>." ;; esac
    fi
    if [ -n "$base" ]; then
      base_commit=$(git rev-parse --verify --quiet "${base#/opt/ultraagent/src-}^{commit}") || fail "No commit ${base#/opt/ultraagent/src-} here."
      git merge-base --is-ancestor "$base_commit" "$commit" || fail "$base_commit is not an ancestor of $commit."
      list=$(mktemp)
      trap 'rm -f "$list"' EXIT
      changed_files "$base_commit" >"$list"
      say "sending $(printf '%s' "$commit" | cut -c1-12): the host's $base ($(printf '%s' "$base_commit" | cut -c1-12)) and $(wc -l <"$list" | tr -d ' ') files over it"
      if [ "$dry_run" = 1 ]; then
        sed 's/^/  /' "$list"
        on_host receive "$commit" --base "$base"
        exit 0
      fi
      deleted=$(git diff --name-only --diff-filter=D "$base_commit" HEAD)
      [ -z "$deleted" ] || say "not removed on the host (deleted since $base_commit): $deleted"
      send_server
      # The release keeps the host's own tree; only these files cross, with no macOS metadata.
      COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -cf - -T "$list" |
        remote "sh /var/lib/ultra/server.sh receive $commit --base $base"
    else
      [ -z "$(git status --porcelain)" ] || fail "With changes, name the tree on the host they go over: --base-on-host /opt/ultraagent/src-<commit>."
      say "sending $(printf '%s' "$commit" | cut -c1-12) as git archive (no .git, nothing git ignores, no key)"
      if [ "$dry_run" = 1 ]; then
        on_host receive "$commit"
        exit 0
      fi
      send_server
      git archive --format=tar "$commit" | remote "sh /var/lib/ultra/server.sh receive $commit"
    fi
    ;;

  image)
    commit=$(commit_of)
    reuse=""
    build=""
    differs_ok=0
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --reuse) reuse=${2:-} && shift ;;
        --build) build=--build ;;
        --differs-ok) differs_ok=1 ;;
        *) fail "Usage: host.sh image [--reuse <image> [--differs-ok]] [--build]" ;;
      esac
      shift
    done
    if [ -n "$reuse" ]; then
      # An image built from `git archive` of one commit, named ultraagent:<commit>.
      from=${reuse##*:}
      from_commit=$(git rev-parse --verify --quiet "$from^{commit}") || fail "$reuse does not name a commit here."
      # What the image does not hold, past what the server never runs from it.
      differ=$(changed_files "$from_commit" | grep -v -E '^(deploy/|docs/|tests/|\.github/|site/)|\.md$|^scripts/(deploy\.sh|dev-telegram\.ts|telegram-poll\.ts|build-site\.ts|telegram/)|/tests/' || true)
      if [ -n "$differ" ]; then
        say "$reuse was built from $(printf '%s' "$from_commit" | cut -c1-12), and does not hold these, which the app reads:"
        printf '%s\n' "$differ" | sed 's/^/  /'
        [ "$differs_ok" = 1 ] || fail "Build the image from this commit (--build, off the serving hours), or pass --differs-ok once you have read why each does not change what the host runs."
      fi
      on_host image "$commit" --reuse "$reuse"
    else
      on_host image "$commit" $build
    fi
    ;;

  env-init | derive)
    commit=$(commit_of)
    on_host "$part" "$commit"
    ;;

  env)
    commit=$(commit_of)
    carry=""
    [ "${1:-}" = --carry-development-ledger ] && carry=--carry-development-ledger
    # The two env files are on the host already (copied there by hand first, AH17): nothing secret
    # crosses again. Names go to this terminal, values never.
    on_host env-layer "$commit" $carry
    ;;

  host)
    [ -n "$domain" ] || fail "Set AU_DOMAIN (your own domain) first."
    name=${1:-}
    case "$name" in '' | *[!a-z0-9.-]*) fail "Usage: host.sh host <name>, such as au.$domain" ;; esac
    on_host env-set PUBLIC_HOST "$name"
    ;;

  tunnel)
    [ -n "$domain" ] || fail "Set AU_DOMAIN (your own domain) first."
    commit=$(commit_of)
    # The host adds the made-things host from its own env file whenever PUBLIC_FILES_HOST is set
    # (server.sh tunnel_hosts, OPH44), so this never drops files.<domain>, and a release refuses
    # to start while the env file names one the tunnel does not carry.
    # The tunnel this host's stack dials out on (AH20).
    tunnel_id=${AU_TUNNEL_ID:?Set AU_TUNNEL_ID}
    on_host tunnel "$commit" "$tunnel_id" "au.$domain" "app.$domain"
    ;;

  release)
    commit=$(commit_of)
    retry=""
    case "${1:-}" in
      '') ;;
      --retry) retry=--retry ;;
      *) fail "Usage: host.sh release [--retry]: --retry tries again a commit the server marked bad." ;;
    esac
    if [ "$dry_run" = 0 ]; then
      current=$(remote 'cat /opt/agent/.release 2>/dev/null' || true)
      if [ -n "$current" ] && [ "$current" != "$commit" ] && git cat-file -e "$current^{commit}" 2>/dev/null &&
        ! git diff --name-only "$current" "$commit" | grep -q -v -E '\.md$|^docs/|^\.github/'; then
        say "Only docs changed since $(printf '%s' "$current" | cut -c1-12): nothing to restart."
        exit 0
      fi
    fi
    # Who ran it, by this machine's login alone, in the server's ledger of the attempt (RLG4). A commit
    # the server marked bad is refused there, with its phase, until --retry (RLG6).
    by=$(id -un 2>/dev/null | tr -cd 'A-Za-z0-9_.-' | cut -c1-32)
    code=0
    on_host release "$commit" $retry ${by:+--by "$by"} || code=$?
    if [ "$code" != 0 ]; then
      say "The server's outcome is the line starting \"== outcome:\" above; it keeps a ledger of this attempt, its phases, outcome and what stopped it: sh deploy/au-host/host.sh release-log"
      exit "$code"
    fi
    ;;

  release-log)
    n=${1:-1}
    case "$n" in *[!0-9]* | 0) fail "Usage: host.sh release-log [n]: the nth newest attempt, 1 the newest." ;; esac
    on_host release-log "$n"
    ;;

  check)
    # The check alone for HEAD's tree on the host (host.sh code first), before its image is built
    # (RLG7): what the control plane, the server's settings and its database make of this commit.
    commit=$(commit_of)
    code=0
    on_host check "$commit" || code=$?
    [ "$dry_run" = 1 ] && exit 0
    case "$code" in
      0) say "Next: sh deploy/au-host/host.sh image --build, then release." ;;
      1) fail "Not worth a build yet: fix what stops it (above), then check again. A fix in deploy/au-host/derive.ts shows only after the build and host.sh derive, so then build, derive and release: its own check runs before anything changes." ;;
      3) say "The check could not run before the build (above): the release's own check still runs before anything changes." ;;
      *) exit "$code" ;;
    esac
    ;;

  backup-key)
    if [ "$dry_run" = 1 ]; then
      say "would make AU_BACKUP_PASSPHRASE in $server_env once (0600, never printed), and send it to the host's /etc/ultra/backup.passphrase on standard input"
      exit 0
    fi
    umask 077
    mkdir -p "$config_dir"
    if ! grep -q '^AU_BACKUP_PASSPHRASE=.' "$server_env" 2>/dev/null; then
      { printf 'AU_BACKUP_PASSPHRASE='; openssl rand -base64 32 | tr -d '\n'; printf '\n'; } >>"$server_env"
      say "made AU_BACKUP_PASSPHRASE in $server_env (keep a copy offline: without it no sealed copy opens)"
    fi
    chmod 600 "$server_env"
    send_server
    passphrase | remote 'sh /var/lib/ultra/server.sh backup-passphrase'
    ;;

  webhook)
    if [ "$dry_run" = 1 ]; then
      say "would write $owner_marker (the token's SHA-256, never the token), then point Telegram's webhook at the host"
      exit 0
    fi
    host=$(remote "sed -n 's/^PUBLIC_HOST=//p' /etc/ultra/agent.env | tail -n 1")
    case "$host" in '' | *[!a-z0-9.-]*) fail "The host has no PUBLIC_HOST." ;; esac
    send_server
    hash=$(remote 'sh /var/lib/ultra/server.sh webhook-hash')
    case "$hash" in *[!0-9a-f]* | '') fail "No token hash came back." ;; esac
    [ "${#hash}" -eq 64 ] || fail "No token hash came back."
    # The marker first: from here no poller on this machine with the bot's token starts (AH23).
    umask 077
    mkdir -p "$config_dir"
    printf '{"owner":"the hosted server","url":"https://%s/webhooks/telegram","tokenSha256":"%s","since":"%s"}\n' \
      "$host" "$hash" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$owner_marker.next"
    mv "$owner_marker.next" "$owner_marker"
    say "wrote $owner_marker: no poller on this machine takes the bot from here"
    on_host webhook
    ;;

  restore)
    dump=${1:-}
    database=${2:-}
    [ -f "$dump" ] || fail "Usage: host.sh restore <dump> <database>"
    if [ "$dry_run" = 1 ]; then
      on_host restore "$database"
      exit 0
    fi
    send_server
    remote "sh /var/lib/ultra/server.sh restore $database" <"$dump"
    ;;

  counts)
    database=${1:-}
    out=${2:-}
    [ -n "$out" ] || fail "Usage: host.sh counts <database> <file>"
    if [ "$dry_run" = 1 ]; then
      on_host counts "$database"
      exit 0
    fi
    mkdir -p "$(dirname "$out")"
    chmod 700 "$(dirname "$out")"
    (umask 077 && on_host counts "$database" >"$out")
    say "$(wc -l <"$out" | tr -d ' ') tables counted into $out"
    ;;

  migrations | audit-verify | drop)
    on_host "$part" "${1:-}"
    ;;

  seal)
    file=${1:-}
    [ -f "$file" ] || fail "Usage: host.sh seal <file>"
    [ "$dry_run" = 1 ] && say "would seal $file into $file.gpg with the backup passphrase and remove $file" && exit 0
    (umask 077 && passphrase | gpg_here --symmetric --cipher-algo AES256 --output "$file.gpg" "$file")
    passphrase | gpg_here --decrypt "$file.gpg" | cmp -s - "$file" || fail "The sealed copy does not open to the same bytes: $file is kept."
    rm -f "$file"
    say "sealed into $file.gpg; the plain copy is gone"
    ;;

  compare)
    first=${1:-}
    second=${2:-}
    [ -f "$first" ] && [ -f "$second" ] || fail "Usage: host.sh compare <counts> <counts>"
    if cmp -s "$first" "$second"; then
      say "the same: $(wc -l <"$first" | tr -d ' ') tables, $(awk -F '|' '{n += $2} END {print n}' "$first") rows, table by table"
    else
      say "they differ, table by table (first then second):"
      diff "$first" "$second" | grep '^[<>]' | head -n 40
      exit 1
    fi
    ;;

  *)
    sed -n '2,65p' "$0"
    exit 2
    ;;
esac
