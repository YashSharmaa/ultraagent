#!/bin/sh
# What runs ON the host, as root (decisions AH1 to AH16, amended by AH17 onward). Nothing
# here is run by hand: `deploy/au-host/host.sh` sends this file over SSH into /var/lib/ultra and
# runs one part at a time, and the health and backup timers run the copy `units` installs.
#
# It expects a host of your own, prepared by its operator before the kit's first run (AH18):
# key-only SSH in /etc/ssh/sshd_config.d/00-ultraagent.conf, ufw letting in 22/tcp alone, and the
# tunnel's credentials in /etc/cloudflared. `runtime` puts Docker's own packages there at the pins
# `docker_pins` names, held, from Docker's apt source (HDK1 to HDK3), json-file as its default log.
# Each release's image is built from `git archive` of the release (ultraagent:<commit>), its tree
# in /opt/ultraagent/src-<commit>, the workstation's two env files beside it in
# /opt/ultraagent/env, and the host reboots itself in a weekly window only when a package asked
# for it (`units`, HDK4).
#
# Parts, in the order a first setup takes them:
#   harden                   checks the operator's SSH and ufw, drops any nftables table of the kit's
#                            own, turns on security updates (and update-notifier-common, which marks
#                            a reboot one asked for) and the journal's 180 days
#   runtime                  Docker's engine from Docker's own source at its pins, held, the key's
#                            fingerprint checked (a host that has them is left as it is, HDK1, its
#                            key and source still checked, ORD4), Docker's daemon.json (json-file
#                            logs, never journald, AH19; compared by what it says), gnupg, the
#                            kit's folders
#   receive <commit> [--base <dir>]   a release's tree: <dir> copied (the tree already here), then a
#                            tar on standard input over it (the kit's files, or the whole archive)
#   image <commit> [--reuse <image>] [--build]   agent:<commit> from an image already here, or built
#                            only with --build and only when memory and disk allow it (AH25)
#   env-init <commit>        the env file and the deployment's own keys, once, in the image, no log
#   env-layer <commit> [--carry-development-ledger]   the workstation's two files on this host, layered by
#                            name inside the image (deploy/au-host/env-layer.ts) into the env file,
#                            then removed from the host once merged (OPH46)
#   env-merge | env-set <NAME> [value]
#   files-store | files-check   the stack's own file store's address, bucket and keys (AH27), and
#                            a put, get, copy, list and delete through the app's own adapter
#   session-words-key        the ledger's own key, made here once if the env file has none (H7);
#                            every release runs it too
#   tunnel <commit> <tunnel id> <host>...   the tunnel's credentials and config for the stack's own
#                            cloudflared (compose.tunnel.yaml), carrying the hosts named and the
#                            made-things host whenever PUBLIC_FILES_HOST is set (OPH44); the host's
#                            cloudflared.service goes the moment a release starts the stack's (one
#                            tunnel, one connector, AH20)
#   derive <commit>          CONTROL_PLANE_OVERRIDES (deploy/au-host/derive.ts: the internal markets,
#                            the cell au-1), the 16 GB plan's limits, INTERNAL_SUBJECTS_ACK (or it fails)
#   check <commit>           the check alone, before the commit's image is built: the running
#                            image with the commit's source mounted read-only (RLG7)
#   release <commit> [--retry] [--by <who>]   the check from the commit's own image, before anything
#                            changes (a refusal there rolls nothing back and marks nothing), a
#                            backup, the image tagged by commit, scripts/deploy.sh --prebuilt, and
#                            back to the release before on any failure of deploy.sh, whichever
#                            phase (RLG9; a release from before the data-at-rest one only once
#                            every sealed field is back in the clear); a ledger of each attempt
#                            in /var/lib/ultra/releases/, of this kit's own lines alone (RLG3 to
#                            RLG15); --retry tries a commit marked bad again
#   release-log [n]          the attempts' outcomes, and the nth newest attempt's ledger
#   unseal-for-rollback      the writers held and every field sealed at rest back in the clear, from
#                            the release in place's own image: before code from before it reads
#                            this database (a move back to an older release by hand, DAR12)
#   ops-roles                the /ops roles' passwords, made here, and their addresses (AH22)
#   stop-app | restore <db> | counts <db> | migrations <db> | audit-verify <db> | drop <db>
#   dump-out                 the live database to standard output, only while stop-app holds it
#   units                    the nightly sealed backup, the health timer, the weekly reboot window
#                            (its guard, ultra-reboot.service and .timer) and the stack at boot
#                            (ultra-stack.service), and a short wait for the network at boot (HDK4,
#                            HDK5); a unit already as written is left untouched
#   backup | backup-passphrase | backup-list | backup-send <name> | drill
#   anchor-store             the ledger's checkpoint copies' own folder, for the image's own user
#                            (every release makes it first, OPH28)
#   anchor-import <reason>   checkpoints' copies sent to another store, as a tar on standard input
#                            after one line naming who, copied into the server's own (OPH31)
#   health                   what the timer runs, and the alert when Telegram's webhook is not ours
#   runner                   the runner's gVisor engine (deploy/local-host/provision.sh's runner half),
#                            COMPUTE_POD_*, and once sandbox-image recorded it, COMPUTE_TEMPLATE and
#                            the stack's compute service (AH29); the app's engine is never restarted,
#                            and what is already as it should be is left running (ORD1)
#   sandbox-image <tree> | sandbox-record lock|sbom   the code machine's image for linux/amd64,
#                            built by deploy/sandbox-image/build.sh and checked under gVisor
#   code-proof [market]      a code job end to end on this stack (deploy/au-host/code-proof.ts)
#   doctor | webhook | webhook-info | webhook-hash | webhook-released
#   status                   the stack, the release ledger, health and backups, and the engine: its
#                            versions, the pins and their holds, and a newer build Docker offers (HDK7)
#
# Secrets: the env file is /etc/ultra/agent.env, root's alone (0600), and each release's `.env` is a
# link to it. A value never goes on a command line here: names go to grep and sed, values only
# through this shell's own printf or a file's standard input, so `ps` on the host never shows one.
# Every `docker run` that prints or reads a secret runs with `--log-driver none` (the one-off
# compose services, ctl among them, run with logging off by compose.tunnel.yaml), so no value is
# ever kept by Docker or the journal. Nothing prints a value.
set -eu

envfile=/etc/ultra/agent.env
releases=/opt/agent-releases
link=/opt/agent
cloudflared_dir=/etc/ultra/cloudflared
state=/var/lib/ultra
# What an operator put on the host by hand before the kit ran (AH18).
workstation_env=/opt/ultraagent/env
host_cloudflared=/etc/cloudflared
# The nightly sealed copies, kept 7 days here, and pulled to the workstation (AH21).
backups=/var/backups/ultraagent
passphrase_file=/etc/ultra/backup.passphrase
# The ledger's checkpoint copies (OPH28): kept on this server, outside the database; no copy off the
# server. compose.tunnel.yaml mounts it into the agents, the scheduler and ctl alone, never postgres.
anchor_dir=/var/lib/ultra-anchor
# Each release attempt's own log, one file each, root's alone, the newest twenty (RLG4).
attempts=$state/releases
# The tunnel's override beside compose.yaml, for every `docker compose` this host runs.
compose_files=compose.yaml:deploy/au-host/compose.tunnel.yaml
# The image cloudflared runs as (cloudflare/cloudflared is distroless, user nonroot).
tunnel_uid=65532
# Docker's own settings (AH19): the systemd cgroup driver the slices need, live restore, no core
# files, and json-file as the default log, never journald, so a container nobody named a driver for
# keeps nothing past its removal. Every service in compose.yaml names its own.
daemon_json='{"exec-opts": ["native.cgroupdriver=systemd"], "live-restore": true, "log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}, "default-ulimits": {"core": {"Name": "core", "Soft": 0, "Hard": 0}}}'
# Docker's engine on this host (HDK1): these five packages at these versions, from Docker's own apt
# source, held, so no unattended upgrade moves them. The one place the pins are written: moving
# them is a reviewed change here, then the hand steps of moving the pins.
daemon_file=/etc/docker/daemon.json
docker_pins='docker-ce=5:29.10.1-1~ubuntu.24.04~noble docker-ce-cli=5:29.10.1-1~ubuntu.24.04~noble containerd.io=2.4.2-4~ubuntu.24.04~noble docker-buildx-plugin=0.39.1-1~ubuntu.24.04~noble docker-compose-plugin=5.8.1-1~ubuntu.24.04~noble'
# Docker's signing key, its one primary key's fingerprint as read on 2026-12-07 (Docker's install
# page publishes none), and where apt finds the key and the source.
docker_key_url=https://download.docker.com/linux/ubuntu/gpg
docker_key_fingerprint=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
docker_keyring=/etc/apt/keyrings/docker.asc
docker_sources=/etc/apt/sources.list.d/docker.sources
os_release=/etc/os-release
# Where `units` writes (HDK4).
units_dir=/etc/systemd/system
reboot_guard=/usr/local/sbin/ultra-reboot-guard

part=${1:-}
[ "$#" -gt 0 ] && shift

if [ "$(id -u)" -ne 0 ]; then
  echo "server.sh runs as root." >&2
  exit 2
fi

say() { printf '%s\n' "$*"; }
fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

# A commit's name as this kit writes it: 40 hex characters, nothing else.
commit_arg() {
  case "${1:-}" in
    '' | *[!0-9a-f]*) fail "Name the release by its full commit." ;;
  esac
  [ "${#1}" -eq 40 ] || fail "Name the release by its full commit (40 characters)."
}

short_of() { printf '%s' "$1" | cut -c1-12; }

# A database this kit may write to: agent, or a rehearsal's own (agent_trial, agent_drill).
database_arg() {
  case "${1:-}" in
    agent | agent_trial | agent_drill) ;;
    *) fail "The database is agent, agent_trial or agent_drill." ;;
  esac
}

in_release() {
  [ -d "$link" ] || fail "No release is in place yet: run host.sh release first."
  cd "$link"
  export COMPOSE_FILE="$compose_files"
}

# A release's own tree, before it is the one in place (the first image, and what it derives).
in_tree() {
  commit_arg "${1:-}"
  [ -d "$releases/$1" ] || fail "Release $1 is not here: run host.sh code first."
  cd "$releases/$1"
  export COMPOSE_FILE="$compose_files"
}

# The release's image, tagged by commit by `image`.
image_of() {
  image="agent:$(short_of "$1")"
  docker image inspect "$image" >/dev/null 2>&1 || fail "No image $image: run host.sh image first."
  printf '%s' "$image"
}

# One value from the env file, into this shell only.
env_value() {
  sed -n "s/^$1=//p" "$envfile" | tail -n 1
}

# One name set in the env file, its value from this shell's variable `value`. The value reaches the
# file through printf, a builtin, and no other process sees it.
set_env() {
  name=$1
  case "$name" in '' | *[!A-Z0-9_]*) fail "Not a name: $name" ;; esac
  umask 077
  work="$envfile.next"
  grep -v "^$name=" "$envfile" >"$work" || true
  printf '%s=%s\n' "$name" "$value" >>"$work"
  mv "$work" "$envfile"
}

# A plain `docker run` that reads or prints a secret: no log of any kind, no network unless asked.
run_quiet() {
  docker run --rm -i --log-driver none "$@"
}

harden() {
  # SSH: key only, as the operator set it, whatever file says what (sshd takes a setting's first value).
  settings=$(sshd -T 2>/dev/null)
  printf '%s\n' "$settings" | grep -qx 'passwordauthentication no' || fail "sshd still takes passwords: nothing is changed."
  printf '%s\n' "$settings" | grep -qx 'kbdinteractiveauthentication no' || fail "sshd still takes keyboard logins: nothing is changed."
  printf '%s\n' "$settings" | grep -qE '^permitrootlogin (prohibit-password|without-password)$' || fail "root may still log in with a password: nothing is changed."
  # The firewall: ufw, active, default deny in, 22/tcp its only allow, on IPv4 and IPv6 (AH18). The
  # kit's own nftables table from AH4 would sit beside ufw's and decide nothing better: it goes.
  ufw status verbose | grep -q '^Status: active' || fail "ufw is not active: nothing is changed."
  ufw status verbose | grep -q 'deny (incoming)' || fail "ufw does not deny incoming by default: nothing is changed."
  allowed=$(ufw status | awk '/ALLOW/ {print $1}' | sort -u | tr '\n' ' ')
  [ "$allowed" = "22/tcp " ] || fail "ufw allows more than 22/tcp ($allowed): nothing is changed."
  if [ -f /etc/systemd/system/ultra-firewall.service ]; then
    systemctl disable --now ultra-firewall.service >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/ultra-firewall.service /etc/ultra/firewall.nft
    systemctl daemon-reload
  fi
  nft delete table inet ultra 2>/dev/null || true
  # Nothing listens for the web: Docker publishes no port here (compose.tunnel.yaml), so Docker's
  # own rules cannot open a way around ufw.

  # Security updates on their own, never a reboot on their own: the weekly window `units` installs
  # is the one thing that reboots, and only when a package asked for it in /run/reboot-required,
  # which update-notifier-common's hook writes; its guard reads dpkg's locks with fuser (psmisc).
  DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q unattended-upgrades >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends update-notifier-common psmisc >/dev/null
  cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
  cat >/etc/apt/apt.conf.d/52ultra-no-reboot <<'EOF'
Unattended-Upgrade::Automatic-Reboot "false";
EOF
  systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true

  # The journal, as docs/deployment.md "Logs" sets it: 180 days, compressed. Nothing secret reaches
  # it (AH19), and only root reads it: no person's login is added to systemd-journal.
  mkdir -p /etc/systemd/journald.conf.d
  cat >/etc/systemd/journald.conf.d/oi-retention.conf <<'EOF'
[Journal]
Storage=persistent
Compress=yes
MaxRetentionSec=180day
SystemMaxUse=8G
EOF
  systemctl restart systemd-journald
  say "kept: $(printf '%s\n' "$settings" | grep -E '^(passwordauthentication|permitrootlogin) ' | tr '\n' ' ')ufw allows ${allowed}alone; security updates on; the journal 180 days"
}

# A package's version where dpkg has it installed and whole (held or not), and nothing where it has
# not: dpkg's abbreviation is three letters (wanted, state, error), `hi ` once held, `rc ` once
# removed. An installed package with an error flag (`iiR`, reinstall required) is not whole, so it
# is not counted as installed (the outside review's D4).
installed_version() {
  dpkg-query -W -f='${db:Status-Abbrev} ${Version}\n' "$1" 2>/dev/null | sed -n 's/^.i  //p'
}

# Whether dpkg has any of a package on this host: installed, part way (unpacked, half installed or
# configured, awaiting triggers) or broken, rather than nothing or its config files alone (`rc`).
dpkg_has() {
  case "$(dpkg-query -W -f='${db:Status-Abbrev}' "$1" 2>/dev/null)" in
    '' | ?n* | ?c*) return 1 ;;
  esac
}

# Docker's apt source as this kit writes it, for the host's own codename.
docker_source_text() {
  printf 'Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: %s\nComponents: stable\nArchitectures: %s\nSigned-By: %s\n' \
    "$1" "$(dpkg --print-architecture)" "$docker_keyring"
}

# Whether the key and the source apt trusts for Docker are the ones this kit writes: the keyring's
# primary keys exactly `docker_key_fingerprint`, and the source byte for byte. Says what differs.
docker_trust_differs() {
  found=$(key_fingerprints "$docker_keyring" | paste -s -d ' ' -)
  if [ "$found" != "$docker_key_fingerprint" ]; then
    printf '%s holds %s, not Docker'"'"'s %s alone' "$docker_keyring" "${found:-no key}" "$docker_key_fingerprint"
    return 0
  fi
  codename=$(sed -n 's/^VERSION_CODENAME=//p' "$os_release" | tr -d '"')
  if [ "$(cat "$docker_sources" 2>/dev/null)" != "$(docker_source_text "$codename")" ]; then
    printf '%s is %s' "$docker_sources" "$([ -f "$docker_sources" ] && echo 'not the source this kit writes' || echo missing)"
    return 0
  fi
  return 1
}

# The fingerprints of a key file's primary keys, one a line (a subkey's are not listed).
key_fingerprints() {
  gpg --show-keys --with-colons "$1" 2>/dev/null | awk -F: '/^pub:/ {primary = 1; next} primary && /^fpr:/ {print $10; primary = 0}'
}

# Docker's engine (HDK1 to HDK3). A host with the five packages at their pins is left as it is (a
# missing hold is put back); a host with none of them gets them from Docker's own source, the key
# refused unless its one primary key is `docker_key_fingerprint`, then held. Anything else is
# refused with nothing changed: a pinned package at another version (moving the pins is a reviewed
# change), or any of Ubuntu's Docker packages installed, which only a hand step replaces
# (removed, never purged, the image store checked). Nothing
# here removes or purges a package: Ubuntu's docker.io and containerd stay in dpkg's 'rc' state on
# this host, and docker.io's purge erases /var/lib/docker.
docker_engine() {
  names=""
  total=0
  at_pin=0
  for pin in $docker_pins; do
    name=${pin%%=*}
    names="$names $name"
    total=$((total + 1))
    have=$(installed_version "$name")
    if [ "$have" = "${pin#*=}" ]; then
      at_pin=$((at_pin + 1))
    elif [ -n "$have" ]; then
      fail "Docker's $name is $have here, not its pin ${pin#*=}: runtime moves no pin, and nothing changed."
    elif dpkg_has "$name"; then
      fail "Docker's $name is on this host but not whole (dpkg reads $(dpkg-query -W -f='${db:Status-Abbrev}' "$name" 2>/dev/null | tr -d ' ')): it is not counted as installed, and nothing changed. dpkg --audit says what it lacks; mend it by hand, then runtime again."
    fi
  done
  # Ubuntu's own Docker packages, on any host: only a hand step replaces them. A package in the
  # 'rc' state (removed, its files kept) is not on the host, and stays that way: never purged.
  for name in docker.io containerd runc docker-compose-v2 docker-buildx podman-docker; do
    ! dpkg_has "$name" ||
      fail "Ubuntu's $name is installed here: Docker's packages replace it only by a hand step, never by this script. Nothing changed."
  done
  if [ "$at_pin" = "$total" ]; then
    # The key and the source apt trusts for Docker, checked on a host that has the pins too (D4): a
    # key or source someone changed would bring the next package from elsewhere.
    if why=$(docker_trust_differs); then
      fail "Docker's engine is at its pins, but $why: nothing changed. Put back the key whose one primary key is $docker_key_fingerprint and the source as docker_source_text writes it, by hand, then runtime again."
    fi
    held=$(apt-mark showhold 2>/dev/null || true)
    unheld=""
    for name in $names; do
      printf '%s\n' "$held" | grep -qx "$name" || unheld="$unheld $name"
    done
    if [ -n "$unheld" ]; then
      # Names of packages, one word each.
      # shellcheck disable=SC2086
      apt-mark hold $unheld >/dev/null
      say "held again:$unheld"
    fi
    say "Docker's engine is here at its pins and held: left as it is"
    return 0
  fi
  codename=$(sed -n 's/^VERSION_CODENAME=//p' "$os_release" | tr -d '"')
  case " $docker_pins " in
    *"~$codename "*) ;;
    *) fail "The pins are built for another Ubuntu than this host's (${codename:-unknown}): nothing changed." ;;
  esac
  DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends ca-certificates curl gnupg >/dev/null
  key=$(mktemp)
  curl -fsSL "$docker_key_url" -o "$key" || {
    rm -f "$key"
    fail "Docker's key did not download from $docker_key_url: no Docker key, source or package was added (only ca-certificates, curl and gnupg, where they were missing)."
  }
  found=$(key_fingerprints "$key" | paste -s -d ' ' -)
  if [ "$found" != "$docker_key_fingerprint" ]; then
    rm -f "$key"
    fail "The key at $docker_key_url is ${found:-no key}, not $docker_key_fingerprint alone: no Docker key, source or package was added (only ca-certificates, curl and gnupg, where they were missing)."
  fi
  install -m 0755 -d "${docker_keyring%/*}"
  install -m 0644 "$key" "$docker_keyring"
  rm -f "$key"
  docker_source_text "$codename" >"$docker_sources"
  DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null
  # The pins are words, name=version each.
  # shellcheck disable=SC2086
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends $docker_pins >/dev/null
  # shellcheck disable=SC2086
  apt-mark hold $names >/dev/null
  say "Docker's engine installed from $docker_sources at its pins, and held:$names"
}

# Whether /etc/docker/daemon.json says something other than `daemon_json`, read as JSON: its spaces,
# lines and key order are not a difference (D4), so a file someone pretty-printed restarts nothing.
# A file that is missing or is not JSON differs.
daemon_json_differs() {
  ! python3 -I -c 'import json, sys
try:
    same = json.load(open(sys.argv[1])) == json.loads(sys.argv[2])
except (OSError, ValueError):
    same = False
sys.exit(0 if same else 1)' "$daemon_file" "$daemon_json"
}

runtime() {
  docker_engine
  command -v docker >/dev/null 2>&1 || fail "Docker is not here after its install."
  # gnupg seals the nightly copies (AH21).
  command -v gpg >/dev/null 2>&1 || {
    DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q gnupg >/dev/null
  }
  mkdir -p "${daemon_file%/*}"
  if daemon_json_differs; then
    [ -z "$(docker ps -q)" ] || fail "Containers run here: daemon.json changes only on an engine with none running."
    printf '%s\n' "$daemon_json" >"$daemon_file"
    systemctl restart docker
  fi
  systemctl enable --now docker >/dev/null 2>&1
  [ "$(docker info --format '{{.LoggingDriver}}')" = json-file ] || fail "Docker's default log is not json-file."
  install -d -m 0700 /etc/ultra
  install -d -m 0750 -o "$tunnel_uid" -g "$tunnel_uid" "$cloudflared_dir"
  install -d -m 0755 "$releases"
  install -d -m 0700 "$state" "$backups"
  say "engine $(docker version --format '{{.Server.Version}}'), containerd $(containerd --version | awk '{print $3}'), runc $(runc --version | awk 'NR == 1 {print $3}'), compose $(docker compose version --short), $(docker info --format '{{.CgroupDriver}} driver, cgroup v{{.CgroupVersion}}, default log {{.LoggingDriver}}'); gpg $(gpg --version | head -n 1 | awk '{print $3}')"
}

receive() {
  commit_arg "${1:-}"
  commit=$1
  shift
  base=""
  if [ "${1:-}" = --base ]; then
    base=${2:-}
    case "$base" in /opt/ultraagent/src-[0-9a-f]*) ;; *) fail "--base names a tree in /opt/ultraagent/src-<commit>." ;; esac
    case "$commit" in "${base#/opt/ultraagent/src-}"*) ;; *) fail "$base is not commit $commit's tree." ;; esac
    [ -f "$base/compose.yaml" ] || fail "$base holds no release tree."
  fi
  target="$releases/$commit"
  rm -rf "$target.partial"
  mkdir -p "$target.partial"
  if [ -n "$base" ]; then
    cp -a "$base/." "$target.partial/"
  fi
  # The tar on standard input: the whole archive, or only the files this release adds over $base.
  tar -x --no-same-owner -C "$target.partial"
  printf '%s\n' "$commit" >"$target.partial/.release"
  rm -f "$target.partial/.env"
  ln -s "$envfile" "$target.partial/.env"
  current=$(readlink "$link" 2>/dev/null || true)
  if [ -d "$target" ]; then
    [ "$current" != "$target" ] || fail "Release $(short_of "$commit") is the one running: it is not replaced under it."
    rm -rf "$target"
  fi
  mv "$target.partial" "$target"
  # A folder an earlier receive left part way names no release: it goes, and no image with it.
  rm -rf "$releases"/*.partial
  # Three releases and their images are kept; older ones go. Only a folder named by a whole commit,
  # 40 hex characters, is a release, so ls's order by time is safe here, and an image the release
  # in place is tagged by is never untagged (D6).
  # shellcheck disable=SC2010,SC2012
  ls -1dt "$releases"/* 2>/dev/null | grep -E '/[0-9a-f]{40}$' | tail -n +4 | while read -r old; do
    [ "$old" = "$current" ] && continue
    [ "$(short_of "${old##*/}")" = "$(short_of "${current##*/}")" ] ||
      docker image rm "agent:$(short_of "${old##*/}")" >/dev/null 2>&1 || true
    rm -rf "$old"
  done
  say "release $(short_of "$commit") received${base:+ from $base, with the changed files over it}"
}

image() {
  in_tree "${1:-}"
  commit=$1
  shift
  short=$(short_of "$commit")
  reuse=""
  build=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --reuse) reuse=${2:-} && shift ;;
      --build) build=1 ;;
      *) fail "Usage: server.sh image <commit> [--reuse <image>] [--build]" ;;
    esac
    shift
  done
  if docker image inspect "agent:$short" >/dev/null 2>&1; then
    say "agent:$short is already here: nothing built"
    return 0
  fi
  if [ -n "$reuse" ]; then
    case "$reuse" in *[!a-z0-9.:_/-]*) fail "Not an image name: $reuse" ;; esac
    docker image inspect "$reuse" >/dev/null 2>&1 || fail "No image $reuse here."
    docker tag "$reuse" "agent:$short"
    printf '%s\n' "$reuse" >"$state/image-$short.from"
    say "agent:$short is $reuse ($(docker image inspect --format '{{.Id}}' "$reuse" | cut -c1-19)...), not built again"
    image_carries "agent:$short"
    return 0
  fi
  [ "$build" = 1 ] || fail "No image for $short: pass --reuse <image>, or --build to build it here."
  # A build takes about 13 GB at its peak (AH5) on a host with no swap of its own: never beside a
  # serving stack that would be left short. 16 GiB available and 40 GiB of disk, or no build.
  available=$(awk '/^MemAvailable/ {print int($2 / 1048576)}' /proc/meminfo)
  disk=$(df -Pk / | awk 'NR == 2 {print int($4 / 1048576)}')
  if [ "$available" -lt 16 ] || [ "$disk" -lt 40 ]; then
    fail "Not built: ${available} GiB of memory and ${disk} GiB of disk free, under the 16 and 40 a build needs beside the stack."
  fi
  # The base pulled afresh and the system packages installed anew for this commit, so a Chromium or
  # ffmpeg security build Debian has published since the last release arrives with this one (CI16).
  docker compose build --pull --build-arg PACKAGES_AS_OF="$commit"
  docker tag agent:local "agent:$short"
  say "built agent:$short ($(docker image inspect --format '{{.Id}}' "agent:$short" | cut -c1-19)...)"
  image_carries "agent:$short"
}

# The Chromium and ffmpeg an image carries, in the release's log (CI16).
image_carries() {
  docker run --rm --log-driver none --network none --entrypoint sh "$1" -c \
    'chromium --version; ffmpeg -hide_banner -version | head -n 1' | sed 's/^/  /'
}

env_init() {
  in_tree "${1:-}"
  image=$(image_of "$1")
  if [ -s "$envfile" ]; then
    say "the env file is already there: nothing made"
    return 0
  fi
  umask 077
  cp .env.production.example "$envfile.next"
  # The deployment's own keys, made once inside the release's own image with no network and no
  # log of any kind, exactly as scripts/deploy.sh's first run makes them, straight into the file.
  run_quiet --network none --entrypoint node "$image" --input-type=module - \
    <scripts/deployment-keys.mjs >>"$envfile.next"
  grep -q '^POSTGRES_PASSWORD=.' "$envfile.next" || {
    rm -f "$envfile.next"
    fail "The deployment's keys did not come out: nothing was made."
  }
  chmod 0600 "$envfile.next"
  mv "$envfile.next" "$envfile"
  value=$compose_files set_env COMPOSE_FILE
  value=au-host-kit set_env CTL_ACTOR
  say "made $envfile with this deployment's own keys: $(grep -c '^[A-Z]' "$envfile") names"
}

# The workstation's two files, on this host since an operator copied them (root's alone), layered by name
# inside the release's own image: no network, no log, the files read-only, and only NAME=value
# lines out, straight into env-merge (AH17).
env_layer() {
  in_tree "${1:-}"
  image=$(image_of "$1")
  shift
  carry=0
  [ "${1:-}" = --carry-development-ledger ] && carry=1
  [ -s "$envfile" ] || fail "No env file yet: run env-init first."
  for file in app.env.from-workstation bot-wiring.env.from-workstation; do
    [ -f "$workstation_env/$file" ] || fail "No $workstation_env/$file: copy it here from the workstation first."
  done
  umask 077
  # The carried values are held in this shell alone, never in a file a killed run would leave (D7);
  # the env file's own next copy goes however this part ends.
  trap 'rm -f "$envfile.next"' EXIT
  lines=$(run_quiet --network none --user 0:0 --read-only --tmpfs /tmp --cap-drop ALL \
    -v "$workstation_env:/in:ro" -v "$PWD/deploy/au-host/env-layer.ts:/kit/env-layer.ts:ro" \
    -v "$PWD/.env.example:/kit/env.example:ro" -v "$PWD/shared/environment/layers.ts:/kit/layers.ts:ro" \
    --entrypoint node_modules/.bin/tsx "$image" /kit/env-layer.ts /in/app.env.from-workstation /in/bot-wiring.env.from-workstation \
    /kit/env.example /kit/layers.ts "$carry" </dev/null) || fail "Nothing was merged."
  printf '%s\n' "$lines" | env_merge
  unset lines
  # Merged, so the workstation's two copies have done their work: none is left on this host (OPH46). A
  # failed merge exits above and keeps them for the next try.
  rm -f "$workstation_env/app.env.from-workstation" "$workstation_env/bot-wiring.env.from-workstation"
  say "the workstation's two files are merged and removed from $workstation_env"
}

# NAME=value lines on standard input (checked one to a line). Each replaces the same name already
# there.
env_merge() {
  [ -s "$envfile" ] || fail "No env file yet: run env-init first."
  umask 077
  # Held in this shell, never in a file of its own (D7): printf is the shell's own, so no other
  # process sees a value.
  incoming=$(cat)
  names=$(printf '%s\n' "$incoming" | sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' | sort -u)
  [ -n "$names" ] || fail "Nothing came in."
  if printf '%s\n' "$incoming" | grep -v -E '^[A-Z][A-Z0-9_]*=' | grep -q .; then
    fail "A line that is not NAME=value came in: nothing was merged."
  fi
  pattern=$(printf '%s\n' "$names" | paste -s -d '|' -)
  grep -v -E "^($pattern)=" "$envfile" >"$envfile.next" || true
  printf '%s\n' "$incoming" >>"$envfile.next"
  unset incoming
  mv "$envfile.next" "$envfile"
  chmod 0600 "$envfile"
  say "set $(printf '%s\n' "$names" | wc -l | tr -d ' ') names: $(printf '%s\n' "$names" | tr '\n' ' ')"
}

env_set() {
  name=${1:-}
  if [ "$#" -ge 2 ]; then
    value=$2
  else
    IFS= read -r value || true
  fi
  [ -n "$value" ] || fail "No value for $name."
  set_env "$name"
  say "set $name"
}

# The ledger at the model's door's own key (the convergence cold check on registry batch 7b, H7;
# decision PRG266): 32 random bytes as hex, made here once when the env file has none, never
# printed and never carried from the workstation (env-layer.ts leaves the name), so the ledger is keyed by
# no constant even while SUBJECT_HASH_KEY is the carried development one (AH10). Every release
# runs it before the stack starts, and production refuses to start without a strong one.
session_words_key() {
  [ -s "$envfile" ] || fail "No env file yet: run env-init first."
  if [ -z "$(env_value SESSION_WORDS_KEY)" ]; then
    value=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n') set_env SESSION_WORDS_KEY
    unset value
    say "the ledger's own key is made, root's alone"
  fi
}

# The stack's own file store (AH27, compose.tunnel.yaml `files`): its address and bucket, and its
# two keys made here once, never printed, which both rclone and the s3-compatible adapter read.
files_store() {
  [ -s "$envfile" ] || fail "No env file yet: run env-init first."
  current=$(env_value BLOB_S3_ENDPOINT)
  if [ -n "$current" ] && [ "$current" != "http://files:8080" ]; then
    fail "BLOB_S3_ENDPOINT already names another store ($current): nothing changed."
  fi
  value=http://files:8080 set_env BLOB_S3_ENDPOINT
  value=agent-au-files set_env BLOB_S3_BUCKET
  value=au-host set_env BLOB_S3_REGION
  if [ -z "$(env_value BLOB_S3_ACCESS_KEY_ID)" ] || [ -z "$(env_value BLOB_S3_SECRET_ACCESS_KEY)" ]; then
    value=$(od -An -tx1 -N10 /dev/urandom | tr -d ' \n') set_env BLOB_S3_ACCESS_KEY_ID
    value=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n') set_env BLOB_S3_SECRET_ACCESS_KEY
    say "the file store's two keys are made, root's alone"
  fi
  unset current value
  say "the file store: the stack's own, on this host's disk, bucket agent-au-files"
}

# The file store answering the app's own s3-compatible adapter, from inside the stack: a few bytes
# put, read back, listed, copied, and their prefix removed (AH27). ctl's run keeps no log.
files_check() {
  in_release
  # shellcheck disable=SC2016 # TypeScript, not the shell's.
  docker compose run --rm -T --no-deps --entrypoint node_modules/.bin/tsx ctl --eval '
(async () => {
  const { createS3BlobPort } = await import("/app/adapters/blob/s3-compatible/port.ts");
  const port = createS3BlobPort({ env: process.env, fetch, now: () => Date.now() });
  const ctl = { market: "in", signal: AbortSignal.timeout(20_000) };
  const prefix = `kit-check/${Date.now()}`;
  const bytes = new TextEncoder().encode("the au-host kit checks its file store");
  await port.put(`${prefix}/a`, bytes, { mediaType: "text/plain" }, ctl);
  const back = await port.get(`${prefix}/a`, ctl);
  if (!back || Buffer.compare(Buffer.from(back), Buffer.from(bytes)) !== 0) throw new Error("read back differs");
  await port.copy(`${prefix}/a`, `${prefix}/b`, ctl);
  const listed = await port.list(prefix, ctl);
  if (listed.length !== 2) throw new Error(`listed ${listed.length}, not 2`);
  const removed = await port.deletePrefix(prefix, ctl);
  process.stdout.write(`files store: put, get, copy, list and delete answered (${removed} removed)\n`);
})().catch((cause) => {
  process.stderr.write(`files store: ${cause instanceof Error ? cause.message : "failed"}\n`);
  process.exit(1);
});
'
}

# The made-things host's name, from PUBLIC_FILES_HOST as the tunnelled Caddyfile takes it
# (http://<name>, RH3): empty when the env file sets none. A value the tunnel could not carry (a
# port, a path, https, anything but a plain name) fails, so no release serves a host the tunnel
# never reaches.
files_host_name() {
  files_host=$(env_value PUBLIC_FILES_HOST)
  [ -n "$files_host" ] || return 0
  case "$files_host" in http://*) ;; *) fail "PUBLIC_FILES_HOST is not http://<name> (deploy/au-host/Caddyfile), so the tunnel cannot carry it: nothing changed." ;; esac
  name=${files_host#http://}
  case "$name" in
    '' | *[![:lower:][:digit:].-]* | .* | *.) fail "PUBLIC_FILES_HOST is not http://<name> (deploy/au-host/Caddyfile), so the tunnel cannot carry it: nothing changed." ;;
  esac
  printf '%s\n' "$name"
}

# The names the tunnel carries, one to a line: those named, then the made-things host whenever the
# env file sets PUBLIC_FILES_HOST, each once, so a later `host.sh tunnel` never drops it (OPH44).
tunnel_hosts() {
  files=$(files_host_name)
  listed=" "
  for host in "$@" $files; do
    case "$host" in '' | *[![:lower:][:digit:].-]*) fail "Not a hostname: $host" ;; esac
    case "$listed" in *" $host "*) continue ;; esac
    listed="$listed$host "
    printf '%s\n' "$host"
  done
}

# The operator's tunnel, for the stack's own cloudflared (AH20): its credentials copied on
# this host from the host service's folder (never through the workstation), its config pointed at the
# ingress. The host's cloudflared.service keeps answering 503 until a release starts the stack's.
tunnel() {
  in_tree "${1:-}"
  id=${2:-}
  case "$id" in '' | *[!0-9a-f-]*) fail "Name the tunnel by its id." ;; esac
  shift 2
  [ "$#" -ge 1 ] || fail "Name at least one hostname."
  [ -s "$envfile" ] || fail "No env file yet: run env-init first."
  hosts=$(tunnel_hosts "$@")
  [ -f "$host_cloudflared/$id.json" ] || fail "No credentials for tunnel $id in $host_cloudflared."
  grep -q '"TunnelSecret"' "$host_cloudflared/$id.json" || fail "That is not a tunnel's credentials file."
  install -d -m 0750 -o "$tunnel_uid" -g "$tunnel_uid" "$cloudflared_dir"
  umask 077
  cp "$host_cloudflared/$id.json" "$cloudflared_dir/credentials.json.next"
  chown "$tunnel_uid:$tunnel_uid" "$cloudflared_dir/credentials.json.next"
  chmod 0400 "$cloudflared_dir/credentials.json.next"
  mv "$cloudflared_dir/credentials.json.next" "$cloudflared_dir/credentials.json"
  {
    printf '# deploy/au-host/server.sh tunnel (AH3, AH20). It dials out; nothing dials in.\n'
    printf 'tunnel: %s\n' "$id"
    printf 'credentials-file: /etc/cloudflared/credentials.json\n'
    printf 'no-autoupdate: true\n'
    printf 'edge-ip-version: auto\n'
    printf 'protocol: auto\n'
    printf 'ingress:\n'
    for host in $hosts; do
      printf '  - hostname: %s\n    service: http://ingress:80\n' "$host"
    done
    printf '  - service: http_status:404\n'
  } >"$cloudflared_dir/config.yml.next"
  chown "$tunnel_uid:$tunnel_uid" "$cloudflared_dir/config.yml.next"
  chmod 0440 "$cloudflared_dir/config.yml.next"
  mv "$cloudflared_dir/config.yml.next" "$cloudflared_dir/config.yml"
  printf '%s\n' "$id" >"$state/tunnel-id"
  say "the stack's tunnel will carry: $(printf '%s\n' "$hosts" | paste -s -d ' ' -)"
  if [ -d "$link" ]; then
    in_release
    if docker compose ps --status running --services 2>/dev/null | grep -qx tunnel; then
      docker compose restart tunnel >/dev/null
      say "tunnel restarted"
    fi
  fi
  return 0
}

# One connector for the tunnel, ever: the host's own cloudflared.service stops for good before the
# stack's starts, so Cloudflare never splits requests between the 503 config and the app.
# Its updater timer goes too: cloudflared-update.service restarts cloudflared.service after an
# update, which would start a second connector with the old config. `cloudflared service install`
# writes its units into /etc/systemd/system, where `systemctl mask` cannot link over them, so the
# timer off is what holds; a mask is added where the unit lives elsewhere.
one_tunnel() {
  systemctl disable --now cloudflared-update.timer >/dev/null 2>&1 || true
  if systemctl is-enabled cloudflared.service >/dev/null 2>&1 || systemctl is-active cloudflared.service >/dev/null 2>&1; then
    # What it did, for the outcome of a release that stops here before its link moves (RLG13).
    host_tunnel=stopping
    systemctl disable --now cloudflared.service >/dev/null 2>&1
    host_tunnel=stopped
    # A unit in /etc/systemd/system takes no mask (above), so the outcome says masked only when it took.
    if systemctl mask cloudflared.service >/dev/null 2>&1; then host_tunnel=masked; fi
    say "the host's cloudflared.service is stopped and disabled, its updater timer off: the stack's tunnel is the tunnel's one connector"
  fi
  if systemctl is-enabled cloudflared-update.timer >/dev/null 2>&1 || systemctl is-active cloudflared.service >/dev/null 2>&1; then
    fail "The host's cloudflared.service or its updater timer is still on: two connectors would split the tunnel's requests."
  fi
}

# What the release's image works out for this host, written into the env file (AH8, AH17).
derive() {
  in_tree "${1:-}"
  image=$(image_of "$1")
  # The image holds no kit of its own: derive.ts goes where its imports resolve, in /app.
  value=$(run_quiet --network none --user 0:0 --read-only --tmpfs /tmp --cap-drop ALL \
    -v "$PWD/deploy/au-host/derive.ts:/app/deploy/au-host/derive.ts:ro" \
    --entrypoint node_modules/.bin/tsx "$image" deploy/au-host/derive.ts </dev/null)
  case "$value" in '{"markets.'*'"cell":{"id":"au-1","atRest":"AU"'*) ;; *) fail "The overrides did not come out as expected: nothing was set." ;; esac
  set_env CONTROL_PLANE_OVERRIDES
  say "CONTROL_PLANE_OVERRIDES: $(printf '%s' "$value" | grep -o '\.status":"internal"' | wc -l | tr -d ' ') markets at internal, the cell au-1 (Australia), sealed copies in India"
  # The 24 GB plan on 8 CPUs (AH30, after an agent was killed at
  # its 1,312 MB limit on the 16 GB plan, AH6): the host has 32 GB, and a build still refuses to start
  # with under 16 GiB available.
  limits=$(run_quiet --network none --entrypoint node_modules/.bin/tsx "$image" scripts/stress-limits.ts --memory 24g --cpus 8 </dev/null |
    sed -n '/^For .env:/,$p' | grep -E '^[A-Z][A-Z0-9_]*=[0-9a-z.]*$' || true)
  [ -n "$limits" ] || fail "stress-limits printed no lines for .env."
  # The limits.env an earlier derive kept here: the env file holds them (D7).
  rm -f "$state/limits.env"
  printf '%s\n' "$limits" | env_merge
  # The acknowledgement for this exact list of internal subjects, which `ctl internal list` prints in
  # production. Read here, never printed; ctl's output reaches no log (compose.tunnel.yaml).
  docker compose up -d --wait postgres >/dev/null </dev/null
  # ctl runs from agent:local, which a release tags. Before the first one there is none: this
  # release's image is it (a later derive uses the running one, whose ack is the same for the
  # same list and keys).
  docker image inspect agent:local >/dev/null 2>&1 || docker tag "$image" agent:local
  value=$(docker compose run --rm -T ctl internal list 2>/dev/null | sed -n 's/.*needs INTERNAL_SUBJECTS_ACK=\([^ ]*\).*/\1/p' | tail -n 1)
  if [ -z "$value" ]; then
    current=$(env_value INTERNAL_SUBJECTS_ACK)
    [ -n "$current" ] || fail "No INTERNAL_SUBJECTS_ACK came out and none is set: production would serve nobody at internal. Is INTERNAL_SUBJECTS in the env file?"
    unset current
    say "INTERNAL_SUBJECTS_ACK: the one set already matches the internal list"
    return 0
  fi
  set_env INTERNAL_SUBJECTS_ACK
  say "INTERNAL_SUBJECTS_ACK set for the internal list"
}

# Whether a release's tree reads fields sealed at rest (DAR1): the cipher is in every release from
# the data-at-rest one on. A release before it reads a sealed value as its ciphertext, so it shows it
# to a person, quotes it to a model, or sends a draft's ciphertext as the mail (DAR12).
reads_sealed_fields() {
  [ -f "$1/db/sealing/cipher.ts" ]
}

# Every field sealed at rest written back in the clear, as the release before the data-at-rest one
# kept it, from the image of the release in place (its ctl, agent:local), with its writers stopped
# and held first, since its scheduler would seal them all again (DAR12). Only before code that reads
# no sealed value serves this database: the automatic switch back in `release`, and a move back
# by hand. Exit 1, with the writers still held, while any value stays sealed.
unseal_for_rollback() {
  in_release
  : >"$state/hold"
  docker compose stop agent scheduler web browser >/dev/null 2>&1 || true
  running=$(docker compose ps --status running --services </dev/null | grep -E '^(agent|scheduler|web|browser)$' || true)
  [ -z "$running" ] || fail "These still run, and would seal what goes back in the clear: $running."
  docker compose up -d --wait postgres >/dev/null </dev/null
  docker compose run --rm -T ctl vault unseal --for-rollback </dev/null ||
    fail "The fields sealed at rest are not all back in the clear (ctl vault unseal said why, in counts): code from before the data-at-rest release must not read them. The writers stay held."
  say "every field sealed at rest is back in the clear, for code from before the data-at-rest release"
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

# Each release's ledger on this server (decisions RLG4, RLG15): one file per attempt under
# $attempts, root's alone (0600, in a folder of root's alone, 0700), the newest twenty kept. It is a
# ledger, not a transcript: it holds only lines this file and scripts/deploy.sh compose from values
# they own, through `ledger` and deploy.sh's DEPLOY_LEDGER: the attempt's header (when, the commit,
# who ran it by a plain name, the release before's commit), each phase's start, each phase's end
# with its exit code and seconds, the outcome, and where the check refused, its stopping block from
# the doctor's own `--ledger` output. No command's output reaches it, nor the mark, nor the alert,
# since any command can quote what it was given (compose refusing the env file quotes the line's
# value; a refused migration quotes the row): every command's output goes to the terminal alone, as
# a release printed it before RLG4.
# The terminal is reached through two relays, standard output's and standard error's (RLG10): each a
# tee that ignores SIGPIPE and SIGINT and writes /dev/null beside the terminal, so when the laptop's
# session goes its writes there fail and it goes on reading, and nothing that writes to it is killed
# by the lost terminal; the release ignores SIGHUP (release()).
attempt_open() {
  install -d -m 0700 "$attempts"
  attempt_log="$attempts/$(date -u +%Y%m%dT%H%M%SZ)-$short.log"
  (umask 077 && : >"$attempt_log")
  rm -f "$state/release.1" "$state/release.2"
  mkfifo -m 0600 "$state/release.1" "$state/release.2"
  (trap '' PIPE && exec tee -i /dev/null) <"$state/release.1" &
  relay_out=$!
  (trap '' PIPE && exec tee -i /dev/null >&2) <"$state/release.2" &
  relay_err=$!
  exec 3>&1 4>&2 >"$state/release.1" 2>"$state/release.2"
  rm -f "$state/release.1" "$state/release.2"
  # The newest twenty kept: the names start with the time, so their order is the attempts'.
  find "$attempts" -maxdepth 1 -type f -name '*.log' | sort -r | tail -n +21 | while read -r old; do
    rm -f "$old"
  done
}

# One line of the ledger (RLG15), composed by its caller from values this file owns, and shown on
# the terminal too.
ledger() {
  say "$*"
  [ -z "${attempt_log:-}" ] || printf '%s\n' "$*" >>"$attempt_log"
}

# One phase of a release (RLG4): when it starts, and when it ends, with its exit code and seconds.
phase_begin() {
  phase=$1
  phase_at=$(date +%s)
  ledger "== phase $phase: start, $(date -u +%H:%M:%SZ)"
}

phase_done() {
  ledger "== phase $phase: end, exit $1, $(($(date +%s) - phase_at))s"
  phase=""
}

# The block of what stops a deployment on standard input, the last one, or nothing: the doctor's
# own `--ledger` output (scripts/ctl/preflight.ts `ledgerLines`, RLG15), and of it only the lines
# from its heading to the empty line that ends the block, so nothing else on that stream is kept.
stopping_block() {
  awk '
    /^What stops this deployment \(/ { block = ""; inside = 1 }
    inside && $0 == "" { inside = 0; last = block; next }
    inside { block = block $0 "\n" }
    END { if (inside) last = block; printf "%s", last }'
}

# This release's preflight alone, from the image named, against this server's settings and
# database, with --before-migrate: a database behind the image is said, not stopped, since the
# migrations come after it, and the check deploy.sh runs after them holds it to the image (RLG3).
# Only the one-off container starts (--no-deps); ctl's output reaches no log of Docker's. Its report
# goes to standard error, and its standard output is what stops it alone (`--ledger`, RLG15). The
# override naming the image goes in the file $1, the caller's own (mktemp, removed by its trap), so
# `check` and a release's check, which take no lock between them, never read each other's (RLG11).
check_run() {
  check_override=$1
  printf 'services:\n  preflight:\n    image: %s\n' "$2" >"$check_override"
  shift 2
  COMPOSE_FILE="$compose_files:$check_override" docker compose run --rm -T --no-deps "$@" preflight \
    node_modules/.bin/tsx scripts/ctl.ts doctor --production --before-migrate --ledger </dev/null
}

# A release stopped before anything moved (RLG3): no link moved, nothing migrated, nothing stopped,
# so nothing is rolled back and nothing is marked; once what stopped it is fixed, running the same
# release again is all it takes. $1 is the outcome. Only the check's refusal, where nothing but its
# one read-only container ran, says "REFUSED BEFORE ANYTHING CHANGED" (RLG9).
unmoved() {
  if [ -n "$previous_commit" ]; then
    # agent:local names the running release's image again, as a roll-back always set it: `image
    # --build` tagged it as this one's, and a health-timer restart or a ctl run must not start the
    # code that was just refused (cold check of RLG3).
    docker tag "agent:$(short_of "$previous_commit")" agent:local ||
      say "agent:local could not be named agent:$(short_of "$previous_commit") again: docker image ls agent says what it names"
  fi
  outcome=$1
  exit 1
}

# A commit started that did not come up, marked so it is not tried again by mistake (RLG6): its
# commit on the first line (as before), then when, the phase it failed in and its exit code, this
# attempt's ledger, and the command that clears it; nothing a command printed (RLG15).
mark_bad() {
  (
    umask 077
    {
      printf '%s\n' "$commit"
      printf 'when: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      printf 'phase: %s, exit %s\n' "${1:-unknown: deploy.sh named none}" "$2"
      printf 'ledger: %s\n' "$attempt_log"
      printf 'clear it once that is fixed: sh deploy/au-host/host.sh release --retry\n'
    } >"$state/bad-release"
  )
}

# Whether the release named serves: web and agent each running and healthy, on its own image.
serves() {
  wanted=$(docker image inspect --format '{{.Id}}' "agent:$(short_of "$1")" 2>/dev/null) || return 1
  for service in web agent; do
    ids=$(docker compose ps -q "$service" </dev/null 2>/dev/null) || return 1
    [ -n "$ids" ] || return 1
    for id in $ids; do
      [ "$(docker inspect --format '{{.Image}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id" </dev/null 2>/dev/null)" = "$wanted running healthy" ] || return 1
    done
  done
}

# What ends every attempt, however it ends (RLG4): the phase it was in, closed with its exit code;
# the outcome in one line, and on a failure the operators' alert with it (RLG8), and what the check
# said stopped it, the same block in each (RLG15); where its ledger is. Then the terminal is the
# terminal again, and the lock goes.
release_exit() {
  code=$1
  ended_in=${phase:-}
  [ -z "$ended_in" ] || phase_done "$code"
  if [ -z "${outcome:-}" ]; then
    # Stopped by a step's own refusal (`fail`), whose words are on the terminal alone.
    if [ "${moved:-0}" = 0 ]; then
      # Before the link moved (the place phase's one_tunnel or anchor_store refused): agent:local
      # names the running release's image again, as unmoved() sets it, since `image --build` tagged
      # it as this one's (RLG13).
      if [ -n "${previous_commit:-}" ]; then
        docker tag "agent:$(short_of "$previous_commit")" agent:local ||
          say "agent:local could not be named agent:$(short_of "$previous_commit") again: docker image ls agent says what it names"
        held="nothing of release $(short_of "$previous_commit") was stopped, and it still runs as it did, agent:local naming its image again"
      elif [ -n "${previous:-}" ]; then
        held="nothing of the release in place before it ($previous) was stopped, and it names no commit, so agent:local was not named back to its image"
      else
        held="no release ran here before it, and nothing of the stack was started"
      fi
      # What one_tunnel did to the host's own connector before it refused, where it did anything.
      case "${host_tunnel:-}" in
        masked) tunnel_said=" Before that, this phase stopped, disabled and masked the host's own cloudflared.service (the old connector from before the stack's own tunnel, AH20); the stack, its own tunnel among it, was not touched, and that service is not started again here." ;;
        stopped) tunnel_said=" Before that, this phase stopped and disabled the host's own cloudflared.service (the old connector from before the stack's own tunnel, AH20), and could not mask it (a unit in /etc/systemd/system takes no mask); the stack, its own tunnel among it, was not touched, and that service is not started again here." ;;
        stopping) tunnel_said=" It stopped while stopping the host's own cloudflared.service (the old connector from before the stack's own tunnel, AH20), so that service may be stopped or running: systemctl status cloudflared says which. The stack, its own tunnel among it, was not touched." ;;
        *) tunnel_said="" ;;
      esac
      outcome="STOPPED in phase ${ended_in:-before the first}, exit $code, by its own refusal (on the terminal), before the link moved: $held.$tunnel_said"
    else
      outcome="STOPPED in phase ${ended_in:-unknown}, exit $code, by its own refusal (on the terminal), after $link moved to $short. What runs:"
      show_ps=1
    fi
  fi
  if [ "$code" != 0 ]; then
    alert "Release ${short:-?}: $outcome$(printf '%s' "${stopping:+ $stopping}" | tr '\n' ' ' | tr -s ' ')"
  fi
  say ""
  ledger "== outcome: $outcome"
  if [ -n "${show_ps:-}" ]; then
    docker compose ps --format 'table {{.Service}}\t{{.State}}\t{{.Health}}' </dev/null || true
  fi
  if [ -n "${stopping:-}" ]; then
    ledger "What stopped it, as the check said:"
    say "$stopping"
    [ -z "${attempt_log:-}" ] || printf '%s\n' "$stopping" >>"$attempt_log"
  fi
  if [ -n "${attempt_log:-}" ]; then
    ledger "== this attempt's ledger on the server: $attempt_log (host.sh release-log)"
  fi
  if [ -n "${relay_out:-}" ]; then
    exec 1>&3 2>&4 3>&- 4>&-
    wait "$relay_out" "$relay_err" 2>/dev/null || true
  fi
  rm -f "$state/release.stopping"
  [ -z "${check_file:-}" ] || rm -f "$check_file"
  rmdir "$state/release.lock" 2>/dev/null || true
}

# One release, as a watchdog moved the bot on the workstation, in phases each of which says
# when it starts and how it ends (RLG4): the check alone, before anything changes (RLG3); a backup;
# this release put in place; then scripts/deploy.sh --prebuilt on the image tagged by commit (never a
# build on the serving host, AH25), whose own phases say where it is. A refusal at the check, or a
# failed backup, comes before anything moves, so it rolls nothing back and marks nothing, and says
# so. From deploy.sh's first phase on the attempt has touched the stack (its phase postgres runs
# compose's up for postgres from this release's own files, then come the migrations), so any
# failure of deploy.sh goes back to the release before as every release did before RLG3, with the
# commit marked with its phase, so it is not tried again until `host.sh release --retry` (RLG6,
# RLG9). A release that loses its terminal runs to its end (RLG10). A release before the
# data-at-rest one is started again only once this release's own image has written every sealed
# field back in the clear (DAR12); if that fails, nothing starts, the writers stay held, and the
# alert says what to do. Every refusal and failure reaches the operators by `alert` (RLG8).
release() {
  commit_arg "${1:-}"
  commit=$1
  shift
  retry=0
  by=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --retry) retry=1 ;;
      --by) by=${2:-} && shift ;;
      *) fail "Usage: server.sh release <commit> [--retry] [--by <who>]" ;;
    esac
    shift
  done
  case "$by" in *[!A-Za-z0-9_.@-]*) fail "--by takes a plain name: letters, digits and _.@- alone." ;; esac
  short=$(short_of "$commit")
  tree="$releases/$commit"
  [ -d "$tree" ] || fail "Release $commit is not here: run host.sh code first."
  [ -s "$envfile" ] || fail "No env file yet."
  docker image inspect "agent:$short" >/dev/null 2>&1 || fail "No image agent:$short: run host.sh image first (it never builds while serving)."
  [ -s "$cloudflared_dir/config.yml" ] || fail "No tunnel config yet: run host.sh tunnel first."
  # The made-things host the env file names is one the tunnel carries, or its links would answer
  # 404 from the edge (OPH44): checked before anything moves.
  files=$(files_host_name)
  if [ -n "$files" ] && ! grep -q -x -F "  - hostname: $files" "$cloudflared_dir/config.yml"; then
    fail "PUBLIC_FILES_HOST names $files, which the tunnel does not carry: run host.sh tunnel first. Nothing moved."
  fi
  # The ledger's own key, once, before anything that could start a server reads the env file (H7).
  session_words_key
  mkdir "$state/release.lock" 2>/dev/null || fail "Another release is running (remove $state/release.lock if none is)."
  phase=""
  outcome=""
  stopping=""
  moved=0
  show_ps=""
  attempt_log=""
  relay_out=""
  host_tunnel=""
  check_file=""
  trap 'release_exit $?' EXIT
  # A lost session hangs up nothing here: the release, and what it runs, goes on to its end, its
  # outcome and its lock's removal, rather than stopping half way through a step (RLG10).
  trap '' HUP
  previous=$(readlink "$link" 2>/dev/null || true)
  previous_commit=""
  [ -n "$previous" ] && previous_commit=$(cat "$previous/.release" 2>/dev/null || true)
  attempt_open
  ledger "== release $short ($commit), $(date -u +%Y-%m-%dT%H:%M:%SZ), run by ${by:-nobody named}; running before it: ${previous_commit:-nothing}"

  # A commit that was started and failed to come up is tried again only when asked (RLG6).
  if [ -f "$state/bad-release" ] && [ "$(head -n 1 "$state/bad-release")" = "$commit" ]; then
    if [ "$retry" = 0 ]; then
      say "This commit was started before and failed to come up:"
      sed 's/^/  /' "$state/bad-release"
      outcome="REFUSED: $short is marked bad (its mark is on the terminal and in host.sh status), and nothing was tried. Once what its phase says is fixed: sh deploy/au-host/host.sh release --retry"
      exit 1
    fi
    say "--retry: the mark on $short goes, and it is tried again. It said:"
    sed 's/^/  /' "$state/bad-release"
    rm -f "$state/bad-release"
  fi

  # The check alone, before anything changes (RLG3): this release's own image and tree, this
  # server's settings and database. Before a first release there is no database to ask, and the
  # check after the migrations, in deploy.sh, is the one.
  if [ -n "$previous" ]; then
    phase_begin check
    checked_code=0
    check_file=$(mktemp "$state/check.XXXXXXXX")
    # Its report reaches the terminal alone; what stops it is read from its standard output (RLG15).
    checked=$(cd "$tree" && check_run "$check_file" "agent:$short") || checked_code=$?
    rm -f "$check_file"
    phase_done "$checked_code"
    if [ "$checked_code" != 0 ]; then
      stopping=$(printf '%s\n' "$checked" | stopping_block)
      if [ -n "$stopping" ]; then
        # Nothing but the check's one read-only container ran: the one refusal said as nothing changed.
        if [ -n "$previous_commit" ]; then
          unmoved "REFUSED BEFORE ANYTHING CHANGED: release $(short_of "$previous_commit") is still running and was not touched (the check, which runs before anything changes, refused it: what stops it follows)."
        fi
        unmoved "REFUSED BEFORE ANYTHING CHANGED: nothing was started (the check, which runs before anything changes, refused it: what stops it follows)."
      fi
      say "The check could not run before the migrations (its own lines above), so it decides nothing: the release goes on, and deploy.sh's own check after the migrations decides."
    fi
  else
    say "no release runs here yet: the check runs inside deploy.sh, after the migrations"
  fi

  # A sealed backup before anything moves, once there is a database to keep (AH21).
  if [ -n "$previous" ] && [ -f /etc/systemd/system/ultra-backup.service ]; then
    phase_begin backup
    if ! systemctl start ultra-backup.service; then
      phase_done 1
      if [ -n "$previous_commit" ]; then
        unmoved "STOPPED AT THE BACKUP: the backup before the release failed (journalctl -u ultra-backup says why), so nothing moved: release $(short_of "$previous_commit") runs as it did, and nothing of it was stopped."
      fi
      unmoved "STOPPED AT THE BACKUP: the backup before the release failed (journalctl -u ultra-backup says why), so nothing moved, and nothing that runs was stopped."
    fi
  else
    phase_begin backup
    say "no backup before this release: nothing to keep yet, or the backup is not installed"
  fi
  phase_done 0

  # This release in place: one tunnel connector, the checkpoint copies' folder (before anything
  # starts that mounts it: a missing folder would be made by Docker as root's, open to all, and the
  # store refuses that, OPH28), the link, and agent:local.
  phase_begin place
  one_tunnel
  anchor_store "agent:$short"
  ln -sfn "$tree" "$link.next"
  mv -T "$link.next" "$link"
  moved=1
  in_release
  docker tag "agent:$short" agent:local
  phase_done 0

  # deploy.sh, its phase lines in this ledger (DEPLOY_LEDGER), and what its preflight says stops it,
  # the doctor's own block, in a file of root's alone, removed at the attempt's end (RLG15).
  phase_begin deploy
  (umask 077 && : >"$state/release.stopping")
  deploy_code=0
  DEPLOY_LEDGER="$attempt_log" DEPLOY_STOPPING="$state/release.stopping" ./scripts/deploy.sh --prebuilt || deploy_code=$?
  phase_done "$deploy_code"
  if [ "$deploy_code" = 0 ]; then
    rm -f "$state/bad-release" "$state/hold"
    install -m 0700 "$link/deploy/au-host/server.sh" "$state/server.sh"
    say "release $short is running"
    outcome="RUNNING: release $short is running."
    return 0
  fi
  # The phase it stopped in, as deploy.sh's own line in the ledger names it.
  ended=$(sed -n 's/^-- phase \([a-z-]*\): start, .*/\1/p' "$attempt_log" | tail -n 1)
  stopping=$(stopping_block <"$state/release.stopping")
  # From deploy.sh's first phase on, whichever it stopped in, the way back is the one every release
  # took before RLG3 (RLG9): its phase postgres runs compose's up for postgres from this release's
  # own files, which recreates the database's container wherever this release changed its
  # definition, and its migrations may have run. What it had done before its switch is said.
  reached=""
  case "$ended" in
    image | caddyfile) reached=" deploy.sh stopped before its switch, in its phase $ended, before it started anything that serves." ;;
    postgres | backup | migrate | preflight) reached=" deploy.sh stopped before its switch, after compose's up for postgres from this release's own compose files, which recreates the database's container wherever this release changed its definition." ;;
  esac
  if grep -q '^-- phase migrate: end, exit 0, ' "$attempt_log"; then
    reached="$reached This release's migrations ran (deploy.sh's phase migrate ended 0) and stay applied: a roll-back undoes none."
  elif [ "$ended" = migrate ]; then
    reached="$reached This release's migrations stopped in deploy.sh's phase migrate: what they applied before that stays applied, since a roll-back undoes none."
  fi
  say "release $short did not come up, in deploy.sh's phase ${ended:-(none named)}: back to ${previous_commit:-nothing}"
  mark_bad "$ended" "$deploy_code"
  if [ -n "$previous" ] && [ -n "$previous_commit" ]; then
    # Its servers served while they started, so what they wrote is sealed: the release before must
    # not read it until it is back in the clear, from this release's own image (DAR12). Asked for a
    # failure before deploy.sh's switch too, when none of them started, as it always was (RLG9).
    if ! reads_sealed_fields "$previous"; then
      phase_begin rollback-unseal
      if ! (unseal_for_rollback); then
        phase_done 1
        outcome="NOT ROLLED BACK: release $short did not come up (phase ${ended:-none named}), and the fields sealed at rest are not all back in the clear, so the release before ($(short_of "$previous_commit")), which reads no sealed field, was NOT started and nothing serves (the writers are held). Run ctl vault fields and ctl vault unseal --for-rollback to see why, then host.sh release $commit to serve this one again.$reached"
        exit 1
      fi
      rm -f "$state/hold"
      phase_done 0
    fi
    phase_begin rollback-place
    ln -sfn "$previous" "$link.next"
    mv -T "$link.next" "$link"
    in_release
    docker tag "agent:$(short_of "$previous_commit")" agent:local
    phase_done 0
    # The release before gets its own Caddyfile back here, whatever its deploy.sh does: one from
    # before OPH56 would leave the ingress on this release's file. Its deploy.sh asks from outside
    # after this, so the doctor reads the ingress as it now serves.
    phase_begin rollback-ingress
    if (caddyfile_valid && ingress_on_release); then
      phase_done 0
    else
      say "the ingress is not proved on $(short_of "$previous_commit")'s Caddyfile (above): the doctor below says what serves"
      phase_done 1
    fi
    # The release before's own deploy.sh: its phase lines in this ledger where it writes them.
    phase_begin rollback-deploy
    back_code=0
    DEPLOY_LEDGER="$attempt_log" ./scripts/deploy.sh --prebuilt || back_code=$?
    phase_done "$back_code"
    if [ "$back_code" = 0 ]; then
      rm -f "$state/hold"
      say "rolled back: $(short_of "$previous_commit") is running"
      outcome="ROLLED BACK: release $short did not come up (deploy.sh's phase ${ended:-none named}, exit $deploy_code; marked bad), and $(short_of "$previous_commit") is running.$reached"
    elif serves "$previous_commit"; then
      outcome="ROLLED BACK, BUT ITS OWN DEPLOY STOPPED: release $(short_of "$previous_commit") serves (web and agent running and healthy on its image), and its deploy.sh stopped in its own steps (on the terminal). Release $short did not come up (phase ${ended:-none named}; marked bad).$reached"
    else
      outcome="ROLLBACK ALSO FAILED: web and agent are not both proved running and healthy on $(short_of "$previous_commit")'s image, so nothing is proved to serve. Release $short did not come up (phase ${ended:-none named}; marked bad).$reached What runs:"
      show_ps=1
    fi
  else
    if [ -n "$previous" ]; then
      before="the release in place before it ($previous) names no commit, so it was not started again"
    else
      before="no release ran before it to go back to"
    fi
    outcome="DID NOT COME UP: release $short stopped in deploy.sh's phase ${ended:-(none named)}, exit $deploy_code, and $before (marked bad).$reached What runs:"
    show_ps=1
  fi
  exit 1
}

# The check alone, for a commit's tree on this server, before its image is built (RLG7): the
# running release's image, with this commit's own source mounted over /app read-only (as derive
# mounts derive.ts), run as `check_run` runs it, against this server's settings and database. What
# it foresees is what the control plane's file, this server's settings and the database's rows make
# of this commit's code: the markets and their data policy, the cell and its backups, the keys, the
# sign-offs, the attestations. What it cannot foresee is what needs this commit's own image: a
# package the running image lacks (then it cannot run, and says so), the image's own programs, the
# migrations, which run after it, and a change to the compose files, since it runs with the running
# release's (it says so when the commit's differ, RLG14). Exit 0 when nothing stops the commit, 1
# when something does, 3 when it could not run.
check() {
  commit_arg "${1:-}"
  tree="$releases/$1"
  [ -d "$tree" ] || fail "Release $1 is not here: run host.sh code first."
  in_release
  running=$(cat "$link/.release" 2>/dev/null || true)
  [ -n "$running" ] || fail "No release runs here, so there is no image to check from: the release's own check runs inside it, before anything changes."
  image=$(image_of "$running")
  mounts=""
  for entry in "$tree"/*; do
    name=${entry##*/}
    [ -d "$entry" ] && [ "$name" != node_modules ] || continue
    mounts="$mounts -v $entry:/app/$name:ro"
  done
  for name in package.json tsconfig.json; do
    [ -f "$tree/$name" ] && mounts="$mounts -v $tree/$name:/app/$name:ro"
  done
  if ! cmp -s "$tree/pnpm-lock.yaml" "$link/pnpm-lock.yaml"; then
    say "pnpm-lock.yaml differs from the running release's: code that needs a package its image lacks cannot run here, and then this check says it could not run."
  fi
  # The check runs from $link, with the running release's compose files (RLG14): where the commit's
  # differ, byte for byte (read only), it cannot see what that changes.
  changed=""
  old_ifs=$IFS
  IFS=:
  for file in $compose_files; do
    [ -e "$tree/$file" ] || [ -e "$link/$file" ] || continue
    cmp -s "$tree/$file" "$link/$file" || changed="$changed${changed:+, }$file"
  done
  IFS=$old_ifs
  if [ -n "$changed" ]; then
    say "$(short_of "$1")'s compose files differ from the running release's ($changed), and this check runs with the running release's, so it cannot see what that change makes of the preflight (its environment, its env file, its definition): the release's own check, from its own tree, runs with them before anything changes."
  fi
  say "the check alone for $(short_of "$1"), from the running release's image $image with $(short_of "$1")'s source mounted read-only, against this server's settings and database:"
  code=0
  # Its own override file, never a release's (RLG11): it takes no lock, so it never waits on one.
  check_file=$(mktemp "$state/check.XXXXXXXX")
  trap 'rm -f "$check_file"' EXIT
  # Paths here are a release folder's, 40 hex characters and a top-level name, so they split cleanly.
  # shellcheck disable=SC2086
  # Its report reaches the terminal as it comes; what stops it is its standard output (RLG15).
  out=$(check_run "$check_file" "$image" $mounts) || code=$?
  rm -f "$check_file"
  if [ "$code" = 0 ]; then
    say "Nothing the check can see before the image stops $(short_of "$1"). Build it, then release it: its own check runs again before anything changes."
    return 0
  fi
  if [ -n "$(printf '%s\n' "$out" | stopping_block)" ]; then
    say "The check refuses $(short_of "$1"): what stops it is above. A release of it would stop at the same check, before anything changes, unless what clears it is a setting host.sh derive writes from the built image (derive.ts), which this check cannot see yet."
    exit 1
  fi
  say "The check could not run for $(short_of "$1") from the running image (its own lines above): it decides nothing, and the release's own check, from its own image, runs before anything changes."
  exit 3
}

# The newest release attempts' outcomes, one line each, then one attempt's ledger in full (RLG4,
# RLG15):
# `release-log` the newest, `release-log 3` the third newest. Reads only.
release_log() {
  n=${1:-1}
  case "$n" in '' | *[!0-9]* | 0) fail "Usage: server.sh release-log [n], n from 1 (the newest)." ;; esac
  names=$(find "$attempts" -maxdepth 1 -type f -name '*.log' 2>/dev/null | sed 's|.*/||' | sort -r)
  if [ -z "$names" ]; then
    say "no release attempt has kept a ledger here yet"
    return 0
  fi
  say "release attempts on this server, newest first:"
  i=0
  for name in $names; do
    i=$((i + 1))
    said=$(sed -n 's/^== outcome: //p' "$attempts/$name" | tail -n 1)
    say "  $i. $name: ${said:-(running, or ended with no outcome line)}"
  done
  name=$(printf '%s\n' "$names" | sed -n "${n}p")
  [ -n "$name" ] || fail "There is no attempt $n here."
  say ""
  say "attempt $n, $attempts/$name:"
  cat "$attempts/$name"
}

# A SCRAM-SHA-256 verifier for a password read on standard input, made in the image with no network
# and no log, so the role's ALTER carries no password even if a statement were ever logged.
scram_of() {
  image=$1
  # shellcheck disable=SC2016 # JavaScript, not the shell's.
  run_quiet --network none --entrypoint node "$image" --input-type=module -e '
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
let password = "";
for await (const chunk of process.stdin) password += chunk;
const salt = randomBytes(16);
const salted = pbkdf2Sync(password, salt, 4096, 32, "sha256");
const hmac = (key, text) => createHmac("sha256", key).update(text).digest();
const stored = createHash("sha256").update(hmac(salted, "Client Key")).digest();
const server = hmac(salted, "Server Key");
process.stdout.write(`SCRAM-SHA-256$4096:${salt.toString("base64")}$${stored.toString("base64")}:${server.toString("base64")}`);
'
}

# The /ops console's two login roles (app/ops/_lib/pool.ts): each a password made here, set as a
# verifier, and its address in the env file, so /ops reads in production (AH22). Roles live in the
# cluster, made by the migrations, so this runs once after the first release and survives a restore.
ops_roles() {
  in_release
  image=$(image_of "$(cat "$link/.release")")
  docker compose up -d --wait postgres >/dev/null
  for pair in ops_reader:OPS_DATABASE_URL ops_person_reader:OPS_PERSON_DATABASE_URL; do
    role=${pair%%:*}
    name=${pair#*:}
    exists=$(docker compose exec -T postgres psql -q -At -U agent -d postgres -c "SELECT 1 FROM pg_roles WHERE rolname = '$role'")
    [ "$exists" = 1 ] || fail "No role $role yet: the migrations make it, so run the first release first."
    if [ -n "$(env_value "$name")" ]; then
      say "$name is already set: its role keeps its password"
      continue
    fi
    password=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
    verifier=$(printf '%s' "$password" | scram_of "$image")
    # shellcheck disable=SC2016 # The verifier's own dollar signs.
    case "$verifier" in 'SCRAM-SHA-256$4096:'*) ;; *) fail "No verifier came out for $role." ;; esac
    printf "SET log_min_error_statement = panic;\nSET log_statement = 'none';\nALTER ROLE %s PASSWORD '%s';\n" "$role" "$verifier" |
      docker compose exec -T postgres psql -q -U agent -d postgres -v ON_ERROR_STOP=1 >/dev/null
    value="postgresql://$role:$password@postgres:5432/agent"
    set_env "$name"
    unset password verifier value
    say "$name set, and $role's password with it"
  done
  # The web app reads them when it starts.
  if docker compose ps --status running --services | grep -qx web; then
    docker compose up -d --no-deps web >/dev/null
    say "web started again with the roles' addresses"
  fi
}

stop_app() {
  in_release
  # Held: the health timer starts nothing again until a release ends the hold, so a database being
  # restored is never written to halfway.
  : >"$state/hold"
  docker compose stop agent scheduler web browser >/dev/null 2>&1 || true
  docker compose ps --status running --services
}

# The /ops roles' grants, as the latest migration that grants them all lists them, and any after it
# (0069_ops_grants.sql at v0.32.0). A dump crosses without ACLs (`--no-acl`, the workstation has no such
# roles), so a restore grants them again here, in that database.
ops_grants() {
  db=$1
  # shellcheck disable=SC2012
  from=$(grep -l 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "ops_reader"' db/migrations/*.sql | sort | tail -n 1)
  [ -n "$from" ] || fail "No migration grants the /ops roles."
  for file in db/migrations/*.sql; do
    [ "$(printf '%s\n%s\n' "$from" "$file" | sort | head -n 1)" = "$from" ] || continue
    grep -E '"ops_(person_)?reader"|rolname = '"'"'ops_' "$file" || true
  done | sed 's/--> statement-breakpoint$//' |
    docker compose exec -T postgres psql -q -U agent -d "$db" -v ON_ERROR_STOP=1 >/dev/null
  say "the /ops roles' grants applied in $db, from $(basename "$from") on"
}

restore() {
  database_arg "${1:-}"
  db=$1
  in_release
  # The dump is this part's standard input, and `docker compose exec` (and `up`, `ps`) keep standard
  # input open by default (`-T` only drops the terminal): every call here but pg_restore's reads
  # /dev/null, or the first one eats the dump's start and pg_restore gets a broken archive.
  # The live database only while stop-app holds the stack, as dump-out: without the hold the health
  # timer starts a stopped writer again within minutes, halfway through the copy (D6).
  if [ "$db" = agent ]; then
    [ -f "$state/hold" ] || fail "The stack is not held: run stop-app first. Nothing changed."
  fi
  docker compose up -d --wait postgres >/dev/null </dev/null
  if [ "$db" = agent ]; then
    running=$(docker compose ps --status running --services </dev/null | grep -E '^(agent|scheduler|web|browser)$' || true)
    [ -z "$running" ] || fail "These still run, and would write while the copy goes in: $running. Run stop-app first."
  fi
  # Logs an earlier restore kept here: a COPY error's context can quote a row (D3).
  rm -f "$state"/restore-*.log
  docker compose exec -T postgres psql -q -U agent -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" -c "CREATE DATABASE $db OWNER agent" >/dev/null </dev/null
  # pg_restore's errors reach the operator's terminal alone and are counted there: a COPY error's
  # context can quote a row, so no file of the server's keeps them (D3, RLG15's rule).
  said=$({
    code=0
    docker compose exec -T postgres pg_restore -U agent -d "$db" --no-owner --no-acl 2>&1 >/dev/null || code=$?
    printf 'pg_restore exit %s\n' "$code"
  } | awk '/^pg_restore exit [0-9]+$/ { code = $3; next } { print > "/dev/stderr" } /ERROR|error:/ { errors++ } END { print errors + 0, code }')
  if [ "$said" = "0 0" ]; then
    say "restored into $db with no error"
  else
    say "restored into $db; pg_restore reported ${said%% *} errors and ended ${said##* }, above on this terminal and kept nowhere"
  fi
  ops_grants "$db"
}

counts() {
  database_arg "${1:-}"
  in_release
  printf '%s\n' "SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname || '.' || relname, schemaname, relname) FROM pg_stat_user_tables ORDER BY schemaname, relname \gexec" |
    docker compose exec -T postgres psql -q -At -F '|' -U agent -d "$1" | LC_ALL=C sort
}

migrations() {
  database_arg "${1:-}"
  in_release
  docker compose exec -T postgres psql -q -At -U agent -d "$1" -c 'SELECT count(*) FROM drizzle.__drizzle_migrations'
}

audit_verify() {
  database_arg "${1:-}"
  in_release
  password=$(env_value POSTGRES_PASSWORD)
  DATABASE_URL="postgresql://agent:$password@postgres:5432/$1"
  DATABASE_URL_UNPOOLED=$DATABASE_URL
  WORKFLOW_POSTGRES_URL=$DATABASE_URL
  export DATABASE_URL DATABASE_URL_UNPOOLED WORKFLOW_POSTGRES_URL
  unset password
  docker compose run --rm -T -e DATABASE_URL -e DATABASE_URL_UNPOOLED -e WORKFLOW_POSTGRES_URL ctl audit verify
}

drop() {
  database_arg "${1:-}"
  [ "$1" != agent ] || fail "drop never takes agent."
  in_release
  docker compose exec -T postgres psql -q -U agent -d postgres -c "DROP DATABASE IF EXISTS $1 WITH (FORCE)" >/dev/null
  say "dropped $1"
}

# The live database, in Postgres's own format, on standard output: the roll-back's way home to the
# workstation, straight into its pg_restore over SSH, never a file here. Only while stop-app holds the
# writers, so the copy is the whole of it.
dump_out() {
  in_release
  [ -f "$state/hold" ] || fail "The app still writes: run stop-app first."
  running=$(docker compose ps --status running --services | grep -E '^(agent|scheduler|web|browser)$' || true)
  [ -z "$running" ] || fail "These still run: $running. Run stop-app first."
  docker compose exec -T postgres pg_dump -U agent -d agent --format=custom --compress=6 --no-owner --no-acl
}

# The ledger's checkpoint copies' own folder (OPH28), for the user the image runs as, read from the
# image itself, mode 0700, so nobody else on this host can read or write it. Made once; on every
# release its owner and mode are set again, and nothing in it is touched: each copy stays as it was
# written, read-only.
anchor_store() {
  image=${1:-agent:local}
  docker image inspect "$image" >/dev/null 2>&1 || fail "No image $image to read its user from."
  uid=$(run_quiet --network none --entrypoint id "$image" -u </dev/null)
  gid=$(run_quiet --network none --entrypoint id "$image" -g </dev/null)
  case "$uid:$gid" in *[!0-9:]* | :* | *: | 0:* ) fail "The image's user is not a plain account ($uid:$gid): the checkpoint copies' folder is not made for root." ;; esac
  install -d -m 0700 -o "$uid" -g "$gid" "$anchor_dir"
  say "the checkpoint copies' folder: $anchor_dir, $(stat -c '%U(%u):%G(%g) %a' "$anchor_dir"), $(find "$anchor_dir" -path "$anchor_dir/.waiting" -prune -o -type f -name '*.json' -print | wc -l | tr -d ' ') copies"
}

# Checkpoints' copies sent to another store before this server had its own (OPH31): checkpoints
# under a cell such as us-1, in a folder on the workstation. Standard input is one line naming who copies
# them in, then a tar of that folder's checkpoints/; host.sh anchor-import sends both. The tar is
# opened as nobody's but the image's own user, into a folder of root's, and ctl reads it read-only:
# `ctl audit anchor-import` copies in only what the database already says, byte for byte.
anchor_import() {
  reason=${1:-}
  case "$reason" in '' | *[!A-Za-z0-9_.:-]*) fail "Name the reason as a code, with no spaces." ;; esac
  IFS= read -r by || true
  case "$by" in '' | *[!A-Za-z0-9\ .\'-]*) fail "The first line names who, in letters and spaces." ;; esac
  in_release
  anchor_store agent:local
  work=$(mktemp -d -p "$state")
  trap 'rm -rf "$work"' EXIT
  tar -x --no-same-owner --no-same-permissions -C "$work" -f - checkpoints ||
    fail "That was not a tar of a folder's checkpoints/: nothing was copied."
  find "$work" ! -type d ! -type f -exec rm -f {} + 2>/dev/null || true
  chown -R "$uid:$gid" "$work"
  chmod -R u+rX,go-rwx "$work"
  docker compose run --rm -T -v "$work:/var/lib/anchor-import:ro" ctl \
    audit anchor-import --from /var/lib/anchor-import --by "$by" --reason "$reason" </dev/null
}

# One file of `units`, from standard input, put in place only where its bytes differ, so running
# `units` again changes nothing; `written` names each file it wrote.
put_unit() {
  cat >"$1.next"
  chmod "$2" "$1.next"
  if cmp -s "$1.next" "$1"; then
    rm -f "$1.next"
    chmod "$2" "$1"
  else
    mv "$1.next" "$1"
    written="$written ${1#"$units_dir"/}"
  fi
}

units() {
  in_release
  install -m 0700 "$link/deploy/au-host/server.sh" "$state/server.sh"
  written=""
  put_unit "$units_dir/ultra-backup.service" 0644 <<'EOF'
# deploy/au-host/server.sh backup (AH21): the live database, sealed with gpg, kept 7 days here and
# pulled to the workstation each night.
[Unit]
Description=The database, sealed, into /var/backups/ultraagent
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/bin/sh /var/lib/ultra/server.sh backup
EOF
  put_unit "$units_dir/ultra-backup.timer" 0644 <<'EOF'
[Unit]
Description=The sealed backup, nightly at 16:30 UTC

[Timer]
OnCalendar=*-*-* 16:30:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
EOF
  put_unit "$units_dir/ultra-health.service" 0644 <<'EOF'
# deploy/au-host/server.sh health (AH14, AH23): what a watchdog did for the bot on the workstation.
[Unit]
Description=The stack's health: a service down three checks running is started again
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/bin/sh /var/lib/ultra/server.sh health
EOF
  put_unit "$units_dir/ultra-health.timer" 0644 <<'EOF'
[Unit]
Description=The stack's health, every two minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
EOF
  # The weekly reboot window and the stack at boot (HDK4), each as a hand
  # script (run-W1.sh) installed them on that day, but for the guard's list of the parts of this
  # file that a reboot must not cut off, every part that writes (HDK6), the guard's wait for a
  # person's turn or a job in flight and its fuller match of a one-off container, and the timer's
  # hour, a quiet one for the markets served (the outside review's D5).
  put_unit "$reboot_guard" 0700 <<'EOF'
#!/bin/sh
# The weekly reboot window's guard (HDK4). Exit 0 only when a reboot now cuts
# nothing off. To move into deploy/au-host/server.sh `units`.
no() { logger -t ultra-reboot "weekly window: no reboot this time: $1"; exit 1; }
# A person's turn or a background job in flight is waited for, a minute at a time and ten minutes at
# most, then there is no reboot this week. In flight: a turn of the last 15 minutes with no outcome
# yet (every turn has its row from its start, and its outcome once settled), or a job running or
# being judged. A database that cannot be read counts as busy.
waited=0
until [ "$(docker exec agent-postgres-1 psql -q -At -U agent -d agent -c "SELECT (SELECT count(*) FROM conversation_turns WHERE outcome IS NULL AND created_at > now() - interval '15 minutes') + (SELECT count(*) FROM background_tasks WHERE status IN ('running', 'judging'))" 2>/dev/null </dev/null)" = 0 ]; do
  [ "$waited" -lt 10 ] || no "a person's turn or a job was still in flight after 10 minutes"
  waited=$((waited + 1))
  sleep 60
done
command -v fuser >/dev/null 2>&1 || no "fuser (psmisc) is missing, so dpkg cannot be checked"
fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock >/dev/null 2>&1 && no "dpkg is running"
[ -e /var/lib/ultra/hold ] && no "stop-app holds the stack"
[ -e /var/lib/ultra/release.lock ] && no "a release is running"
systemctl is-active -q ultra-backup.service apt-daily.service apt-daily-upgrade.service && no "a backup or an apt run is active"
pgrep -f 'server[.]sh (image|release|restore|drill|backup|runner|sandbox-image|sandbox-record|code-proof|units|migrations|dump-out|anchor-import|check|receive|harden|runtime|env-init|env-layer|env-merge|env-set|tunnel|files-store|files-check|session-words-key|derive|ops-roles|stop-app|unseal-for-rollback|drop|anchor-store|webhook)' >/dev/null && no "a server.sh part is running"
pgrep -f 'sandbox-image/build[.]sh' >/dev/null && no "the code machine image is building"
pgrep -f 'docker-compose compose( .*)? (build|run)( |$)|buildx (build|bake)' >/dev/null && no "a build or a one-off container is running"
logger -t ultra-reboot "weekly window: rebooting for $(paste -sd ' ' /run/reboot-required.pkgs 2>/dev/null)"
exit 0
EOF
  put_unit "$units_dir/ultra-reboot.service" 0644 <<'EOF'
# The weekly maintenance reboot (HDK4): only when a package asked for one, after
# the guard, with the stack stopped cleanly first (ultra-stack.service starts it at boot). The
# kernel may be the provider's: this reboots the container alone. To move into server.sh `units`.
[Unit]
Description=Reboot for updated packages, only when one asked for it
ConditionPathExists=/run/reboot-required
ConditionPathExists=!/var/lib/ultra/hold
ConditionPathExists=!/var/lib/ultra/release.lock

[Service]
Type=oneshot
TimeoutStartSec=15min
ExecStartPre=/usr/local/sbin/ultra-reboot-guard
ExecStartPre=-/bin/sh -c 'cd /opt/agent && COMPOSE_FILE=compose.yaml:deploy/au-host/compose.tunnel.yaml docker compose stop -t 60'
ExecStart=/usr/bin/systemctl reboot
EOF
  put_unit "$units_dir/ultra-reboot.timer" 0644 <<'EOF'
[Unit]
Description=The weekly maintenance window: Sunday 00:00 India time (Saturday 18:30 UTC)

[Timer]
OnCalendar=Sat *-*-* 18:30:00 UTC
Persistent=false
AccuracySec=1min

[Install]
WantedBy=timers.target
EOF
  put_unit "$units_dir/ultra-stack.service" 0644 <<'EOF'
# The stack at boot, in compose's order (postgres healthy, migrate, then the rest). It is needed
# after the window's clean stop, which unless-stopped does not undo; harmless after any other boot.
[Unit]
Description=The stack, started in compose's order at boot
Wants=network-online.target docker.service
After=network-online.target containerd.service docker.service oi-compute-docker.service
ConditionPathExists=!/var/lib/ultra/hold
ConditionPathExists=!/var/lib/ultra/release.lock

[Service]
Type=oneshot
TimeoutStartSec=15min
ExecStart=/bin/sh -c 'cd /opt/agent && COMPOSE_FILE=compose.yaml:deploy/au-host/compose.tunnel.yaml docker compose up -d --no-build'

[Install]
WantedBy=multi-user.target
EOF
  # The network's wait at boot, bounded (HDK5): it applies from the next boot.
  install -d -m 0755 "$units_dir/systemd-networkd-wait-online.service.d"
  put_unit "$units_dir/systemd-networkd-wait-online.service.d/ultra-boot.conf" 0644 <<'EOF'
# deploy/au-host/server.sh units (HDK5): in this container systemd-networkd-wait-online failed at
# every boot after its two minutes, and docker.service, ordered after network-online.target, waited
# them out before any container started. One managed link online is enough here, and 20 seconds at
# most: the tunnel dials out and retries, and postgres needs no network.
[Service]
ExecStart=
ExecStart=/usr/lib/systemd/systemd-networkd-wait-online --any --timeout=20
EOF
  [ -z "$written" ] || systemctl daemon-reload
  systemctl enable ultra-stack.service >/dev/null 2>&1
  systemctl enable --now ultra-backup.timer ultra-health.timer ultra-reboot.timer >/dev/null 2>&1
  say "written:${written:- nothing, every file was already as written}"
  say "installed: ultra-backup.timer (16:30 UTC), ultra-health.timer (every 2 minutes), ultra-reboot.timer (Saturday 18:30 UTC, a reboot only when a package asked for one, after its guard and no turn or job in flight) and ultra-stack.service (the stack at boot); the network's wait at boot is 20 s at most from the next boot"
}

# The passphrase the nightly copies are sealed with, on standard input from the workstation's
# ~/.config/ultraagent/au-server.env (host.sh backup-key), into a file of root's alone. It never
# goes into the env file, so no container is handed it.
backup_passphrase() {
  umask 077
  install -d -m 0700 /etc/ultra
  IFS= read -r incoming || true
  [ "${#incoming}" -ge 32 ] || fail "That is not a passphrase of 32 characters or more."
  if [ -s "$passphrase_file" ]; then
    if [ "$(cat "$passphrase_file")" = "$incoming" ]; then
      say "the backup passphrase is already here, the same as the workstation's"
      return 0
    fi
    fail "A different backup passphrase is already here: the copies sealed with it would no longer open on the workstation. Nothing changed."
  fi
  printf '%s' "$incoming" >"$passphrase_file.next"
  chmod 0400 "$passphrase_file.next"
  mv "$passphrase_file.next" "$passphrase_file"
  unset incoming
  say "the backup passphrase is in place, root's alone"
}

gpg_quiet() {
  install -d -m 0700 "$state/gnupg"
  gpg --homedir "$state/gnupg" --batch --quiet --no-symkey-cache --pinentry-mode loopback \
    --passphrase-file "$passphrase_file" "$@"
}

# Tonight's copy: pg_dump straight into gpg (AES-256, authenticated), so no plain copy is ever on
# disk; checked by opening it again into pg_restore's table of contents; 7 days kept (AH21).
backup() {
  in_release
  [ -s "$passphrase_file" ] || fail "No backup passphrase here: run host.sh backup-key first."
  install -d -m 0700 "$backups"
  # The file store keeps nothing past 7 days from arrival, as its attestation says (AH27).
  if docker compose ps --status running --services | grep -qx files; then
    docker compose exec -T files find /data -type f -mtime +6 -delete ||
      logger -t ultra-backup -p user.err "backup: the file store's files older than 7 days were not removed tonight"
  fi
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  out="$backups/agent-$stamp.dump.gpg"
  failed="$backups/.dump-$stamp.failed"
  umask 077
  {
    docker compose exec -T postgres pg_dump -U agent -d agent --format=custom --compress=6 --no-owner ||
      : >"$failed"
  } | gpg_quiet --symmetric --cipher-algo AES256 --compress-algo none --output "$out.partial"
  if [ -f "$failed" ]; then
    rm -f "$failed" "$out.partial"
    logger -t ultra-backup -p user.err "backup: pg_dump failed, nothing kept tonight"
    fail "backup: pg_dump failed, nothing kept tonight"
  fi
  entries=$(gpg_quiet --decrypt "$out.partial" | docker compose exec -T postgres pg_restore --list 2>/dev/null | grep -c '^[0-9]' || true)
  if [ "${entries:-0}" -lt 100 ]; then
    rm -f "$out.partial"
    logger -t ultra-backup -p user.err "backup: tonight's copy did not open into a dump ($entries entries)"
    fail "backup: tonight's copy did not open into a dump"
  fi
  mv "$out.partial" "$out"
  (cd "$backups" && sha256sum "agent-$stamp.dump.gpg" >"agent-$stamp.dump.gpg.sha256")
  find "$backups" -maxdepth 1 -name 'agent-*.dump.gpg*' -mtime +6 -delete
  # The checkpoint copies' folder too (OPH32), sealed the same way, kept 7 days here, and never sent
  # to the workstation (an off-host pull takes the database's copies alone): a folder removed by mistake comes back
  # from it, and it is still no copy off this server.
  anchor_copies=none
  if [ -d "$anchor_dir" ]; then
    anchor_out="$backups/anchor-$stamp.tar.gpg"
    # Counted first: copies are never removed, so every one counted here must be in the seal, and
    # one the hourly checkpoint adds while the tar runs is no failure.
    anchor_files=$(find "$anchor_dir" -path "$anchor_dir/.waiting" -prune -o -type f -name '*.json' -print | wc -l | tr -d ' ')
    tar -C "$anchor_dir" --exclude ./.waiting -cf - . | gpg_quiet --symmetric --cipher-algo AES256 --output "$anchor_out.partial" ||
      : >"$failed"
    anchor_entries=$(gpg_quiet --decrypt "$anchor_out.partial" 2>/dev/null | tar -t 2>/dev/null | grep -c '\.json$' || true)
    if [ -f "$failed" ] || [ "${anchor_entries:-0}" -lt "$anchor_files" ]; then
      rm -f "$failed" "$anchor_out.partial"
      logger -t ultra-backup -p user.err "backup: the checkpoint copies' folder was not sealed tonight ($anchor_entries of $anchor_files)"
      fail "backup: the checkpoint copies' folder was not sealed tonight (the database's copy is kept)"
    fi
    mv "$anchor_out.partial" "$anchor_out"
    (cd "$backups" && sha256sum "anchor-$stamp.tar.gpg" >"anchor-$stamp.tar.gpg.sha256")
    anchor_copies="$anchor_entries checkpoint copies"
  fi
  find "$backups" -maxdepth 1 -name 'anchor-*.tar.gpg*' -mtime +6 -delete
  line="backup: agent-$stamp.dump.gpg, $(wc -c <"$out" | tr -d ' ') bytes, $entries entries, sealed; $(find "$backups" -maxdepth 1 -name 'agent-*.dump.gpg' | wc -l | tr -d ' ') kept; the checkpoint copies' folder: $anchor_copies"
  logger -t ultra-backup "$line"
  say "$line"
}

backup_list() {
  [ -d "$backups" ] || return 0
  cd "$backups"
  for sum in agent-*.dump.gpg.sha256; do
    [ -f "$sum" ] && cat "$sum"
  done
  return 0
}

backup_send() {
  name=${1:-}
  case "$name" in agent-[0-9]*Z.dump.gpg) ;; *) fail "Not a backup's name: $name" ;; esac
  [ -f "$backups/$name" ] || fail "No $name here."
  cat "$backups/$name"
}

# The newest sealed copy here, opened and restored into agent_drill, its tables compared with the
# live database's, then gone (DK6's restore, on this host's own copies).
drill() {
  in_release
  newest=$(find "$backups" -maxdepth 1 -name 'agent-*.dump.gpg' | sort | tail -n 1)
  [ -n "$newest" ] || fail "No sealed copy here yet."
  work=$(mktemp -d -p "$state")
  trap 'rm -rf "$work"' EXIT
  gpg_quiet --decrypt "$newest" | restore agent_drill
  counts agent_drill | cut -d '|' -f 1 >"$work/drill.tables"
  counts agent | cut -d '|' -f 1 >"$work/live.tables"
  rows=$(counts agent_drill | awk -F '|' '{n += $2} END {print n}')
  drop agent_drill
  if cmp -s "$work/drill.tables" "$work/live.tables"; then
    say "drill: $(basename "$newest") opened and restored: $(wc -l <"$work/drill.tables" | tr -d ' ') tables, the same as live; $rows rows"
  else
    say "drill: $(basename "$newest") restored, and its tables differ from live:"
    diff "$work/drill.tables" "$work/live.tables" | head -n 20
    exit 1
  fi
}

# What Telegram says of the webhook, the token on curl's standard input, never its command line.
webhook_json() {
  token=$(env_value TELEGRAM_BOT_TOKEN)
  [ -n "$token" ] || fail "No TELEGRAM_BOT_TOKEN in the env file."
  printf 'url = "https://api.telegram.org/bot%s/getWebhookInfo"\n' "$token" |
    curl -s --max-time 20 -K - | sed 's/"ip_address":"[^"]*",//'
  unset token
}

# The kit's own words alone (RLG15's rule), and the newest 200 lines kept.
alert() {
  logger -t ultra-health -p user.err "ALERT: $*"
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$state/alerts"
  if [ "$(wc -l <"$state/alerts" | tr -d ' ')" -gt 200 ]; then
    tail -n 200 "$state/alerts" >"$state/alerts.next"
    mv "$state/alerts.next" "$state/alerts"
  fi
}

health() {
  [ -d "$link" ] || exit 0
  # Never during a release, which starts and stops services itself, nor while stop-app holds them.
  [ -d "$state/release.lock" ] && exit 0
  [ -f "$state/hold" ] && exit 0
  in_release
  services="postgres web agent scheduler browser ingress tunnel files"
  case ",$(env_value COMPOSE_PROFILES)," in *,runner,*) services="$services compute" ;; esac
  for service in $services; do
    states=$(docker compose ps --all --format '{{.State}} {{.Health}}' "$service" 2>/dev/null || true)
    bad=0
    if [ -z "$states" ]; then
      bad=1
    elif printf '%s\n' "$states" | grep -v -E '^running (healthy)?$' | grep -q .; then
      bad=1
    fi
    count_file="$state/health-$service"
    if [ "$bad" = 0 ]; then
      rm -f "$count_file"
      continue
    fi
    count=$(($(cat "$count_file" 2>/dev/null || echo 0) + 1))
    if [ "$count" -ge 3 ]; then
      logger -t ultra-health "$service was not running and healthy for 3 checks: starting it again"
      docker compose up -d "$service" >/dev/null 2>&1 || logger -t ultra-health "$service would not start"
      rm -f "$count_file"
    else
      printf '%s\n' "$count" >"$count_file"
      logger -t ultra-health "$service is not running and healthy ($count of 3)"
    fi
  done
  # From outside, through the tunnel, as a phone would.
  host=$(env_value PUBLIC_HOST)
  if [ -n "$host" ] && ! curl -fsS -o /dev/null --max-time 15 "https://$host/eve/v1/health"; then
    logger -t ultra-health "https://$host/eve/v1/health did not answer from outside"
  fi
  # Once the webhook is ours (`webhook`), it must stay ours: a poller started anywhere with the
  # bot's token deletes it and takes its messages (AH23). Said in the journal and in
  # `status`, never in their chat.
  if [ -f "$state/webhook-owned" ]; then
    wanted=$(cat "$state/webhook-owned")
    info=$(webhook_json 2>/dev/null || true)
    case "$info" in
      *'"ok":true'*"\"url\":\"$wanted\""*) rm -f "$state/webhook-lost" ;;
      *'"ok":true'*)
        if [ ! -f "$state/webhook-lost" ]; then
          : >"$state/webhook-lost"
          # Telegram's own words about the address are not kept: only whether one is set (D7).
          case "$info" in
            *'"url":""'*) lost="none is set: a poller took it" ;;
            *) lost="it points somewhere else" ;;
          esac
          alert "Telegram's webhook is not this host's ($lost). Find the poller on the workstation and stop it, then host.sh webhook again (host.sh webhook-info shows where it points)."
        fi
        ;;
      *) logger -t ultra-health "Telegram did not answer getWebhookInfo" ;;
    esac
  fi
  return 0
}

# Code machines on this host: the runner droplet's half of deploy/local-host/provision.sh (a second
# Docker engine whose default runtime is gVisor, in its own slice), then the compute service's
# profile. Only after `host.sh preflight --probe-gvisor` said systrap runs here (AH13).
runner() {
  in_release
  # Docker's engine as `runtime` left it (HDK1, AH19): its pins, key and source checked, and its
  # daemon.json this host's own, which runner never writes and so never restarts (D1).
  docker_engine
  ! daemon_json_differs || fail "Docker's daemon.json is not this host's own: run host.sh runtime first. Nothing changed."
  # The runner's half of provision.sh alone: gVisor, the slices and the runner's own engine, which
  # it restarts only where one of its files changed. The app's engine, its daemon.json and the
  # journal are the droplet's half, which this host never takes.
  sh deploy/local-host/provision.sh "$link" runner
  # oi-machines.slice's 94% is of the parent host's memory where this host is a container, which
  # systemd reads past the container's own, and the app's stack shares this host: the machines together are held to the
  # compute service's own admission (COMPUTE_RUNNER_MEMORY_MB, compose.tunnel.yaml's 8192 by
  # default) and 2 GiB over it, an absolute cap the container's memory can hold (AH29). Written,
  # and systemd reloaded, only where it differs.
  admission=$(env_value COMPUTE_RUNNER_MEMORY_MB)
  admission=${admission:-8192}
  slice_conf="$units_dir/oi-machines.slice.d/au-host.conf"
  mkdir -p "${slice_conf%/*}"
  printf '[Slice]\nMemoryHigh=%sM\nMemoryMax=%sM\n' "$((admission + 1024))" "$((admission + 2048))" >"$slice_conf.next"
  if cmp -s "$slice_conf.next" "$slice_conf"; then
    rm -f "$slice_conf.next"
  else
    mv "$slice_conf.next" "$slice_conf"
    systemctl daemon-reload
  fi
  docker -H unix:///run/oi-compute/docker.sock run --rm --log-driver none --network none alpine:3 uname -r | grep -q gvisor ||
    fail "The runner's engine did not run a machine under gVisor: code jobs stay off."
  # What the compute service, the agents and the scheduler read of the runner, as it was before.
  wiring='^(RUNNER_SOCKET_GID|COMPUTE_POD_SECRET|COMPUTE_POD_URL|COMPOSE_PROFILES|COMPUTE_TEMPLATE)='
  before=$(grep -E "$wiring" "$envfile" | sha256sum)
  socket_gid=$(stat -c %g /run/oi-compute/docker.sock)
  [ "$(env_value RUNNER_SOCKET_GID)" = "$socket_gid" ] || value=$socket_gid set_env RUNNER_SOCKET_GID
  if [ -z "$(env_value COMPUTE_POD_SECRET)" ]; then
    value=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n') set_env COMPUTE_POD_SECRET
  fi
  [ "$(env_value COMPUTE_POD_URL)" = http://compute:3300 ] || value=http://compute:3300 set_env COMPUTE_POD_URL
  [ "$(env_value COMPOSE_PROFILES)" = runner ] || value=runner set_env COMPOSE_PROFILES
  say "the runner's engine runs gVisor: $(docker -H unix:///run/oi-compute/docker.sock info --format 'default runtime {{.DefaultRuntime}}, logs {{.LoggingDriver}}, cgroup {{.CgroupDriver}} v{{.CgroupVersion}}')"
  # The code machine's image for linux/amd64, as `sandbox-image` built, checked and loaded it, by
  # the id image.lock.json records for it (AH29). Without it the stack's compute service stays off.
  id=$(python3 -c 'import json, sys; p = json.load(open(sys.argv[1]))["platforms"]["linux/amd64"]; print(p.get("imageId", "").removeprefix("sha256:") if p.get("state") == "built" else "")' "$state/sandbox-image/image.lock.json" 2>/dev/null || true)
  if [ -z "$id" ] || [ "$(docker -H unix:///run/oi-compute/docker.sock image inspect --format '{{.Id}}' "sha256:$id" 2>/dev/null)" != "sha256:$id" ]; then
    say "next: host.sh sandbox-image (the code machine's image for linux/amd64), then host.sh runner again"
    return 0
  fi
  [ "$(env_value COMPUTE_TEMPLATE)" = "sha256:$id" ] || value="sha256:$id" set_env COMPUTE_TEMPLATE
  # The compute service, the agents and the scheduler made again only when what they read of the
  # runner changed, so each reads it; otherwise the compute service is only started where it is not
  # running, and a turn or a job in flight is never cut off by a runner that is already as it
  # should be (D1). The service mounts the engine's folder, not its socket file, so the runner's
  # engine restarting needs nothing made again.
  if [ "$(grep -E "$wiring" "$envfile" | sha256sum)" != "$before" ]; then
    docker compose up -d --no-deps --force-recreate compute
    docker compose up -d --no-deps --force-recreate agent scheduler
    made="the runner's settings changed: agent and scheduler restarted"
  else
    docker compose up -d --no-deps compute
    made="nothing of the runner's settings changed: agent and scheduler left running"
  fi
  for _ in $(seq 1 60); do
    [ "$(docker inspect --format '{{.State.Health.Status}}' agent-compute-1 2>/dev/null)" = healthy ] && break
    sleep 2
  done
  [ "$(docker inspect --format '{{.State.Health.Status}}' agent-compute-1 2>/dev/null)" = healthy ] ||
    fail "The stack's compute service is not healthy."
  say "COMPUTE_TEMPLATE sha256:$(printf '%s' "$id" | cut -c1-12)...; the compute service is healthy; $made"
}

# The code machine's image for linux/amd64 (AH29), from a release's own tree (a git archive of one
# commit in /opt/ultraagent/src-<commit>), with the repository's deploy/sandbox-image/build.sh: built
# on the app's engine (BuildKit, runc), then loaded into the runner's engine as it is, and checked
# there under gVisor, where `check` runs the machine as the runner does and writes image.lock.json
# and the SBOM only when every gate passes. build.sh's Node and zod are the stack image's own (Node
# 24, zod as pnpm-lock pins it), copied out, nothing installed. One build at a time: it refuses
# while another runs or below 8 GiB of memory free.
sandbox_image() {
  tree=${1:-}
  case "$tree" in /opt/ultraagent/src-[0-9a-f]*) ;; *) fail "Name the tree: /opt/ultraagent/src-<commit>." ;; esac
  [ -x "$tree/deploy/sandbox-image/build.sh" ] || fail "No deploy/sandbox-image/build.sh in $tree."
  [ -S /run/oi-compute/docker.sock ] || fail "No runner engine: run host.sh runner first."
  pgrep -f 'sandbox-image/build.sh' >/dev/null && fail "Another sandbox image build runs."
  free=$(awk '/^MemAvailable/ {print int($2 / 1048576)}' /proc/meminfo)
  [ "$free" -ge 8 ] || fail "Only $free GiB of memory free: no build now."
  tools=/opt/ultraagent/build-tools
  if [ ! -x "$tools/bin/node" ] || [ ! -d "$tree/node_modules/zod" ]; then
    mkdir -p "$tools/bin" "$tree/node_modules"
    from=$(docker create --log-driver none agent:local)
    docker cp -L "$from:/usr/local/bin/node" "$tools/bin/node"
    docker cp -L "$from:/app/node_modules/zod" "$tree/node_modules/zod"
    docker rm "$from" >/dev/null
  fi
  mkdir -p "$state/sandbox-image"
  # What earlier builds kept here: build output goes to the operator's terminal alone now (D7).
  rm -f "$state"/sandbox-image/build-*.log
  # The engine's own builder exports into its containerd image store with `unpack`, which BuildKit
  # refuses beside build.sh's `rewrite-timestamp` (the reproducible layer times). A builder of its
  # own (BuildKit in a container, the release the engine's builder is, its state in a volume)
  # exports a tarball, which buildx loads into the app's engine; it is stopped after the build.
  docker buildx inspect sandbox-image >/dev/null 2>&1 ||
    docker buildx create --name sandbox-image --driver docker-container --driver-opt image=moby/buildkit:v0.26.2 >/dev/null
  export PATH="$tools/bin:$PATH" BUILDKIT_PROGRESS=plain BUILDX_BUILDER=sandbox-image
  # Our own copy of FFmpeg's pinned files (HX58, HX211), put here by hand from a folder of
  # sandbox inputs; build.sh checks its sha256 against image.json. Without it the
  # build fetches the release image.json names, which fails once that release rotates away.
  if [ -d /opt/ultraagent/sandbox-inputs/ffmpeg ]; then
    export SANDBOX_FFMPEG_MIRROR=/opt/ultraagent/sandbox-inputs/ffmpeg
    say "FFmpeg from our own copy in $SANDBOX_FFMPEG_MIRROR"
  else
    say "no /opt/ultraagent/sandbox-inputs/ffmpeg: FFmpeg comes from its release, if it is still there"
  fi
  cd "$tree"
  say "building on the app's engine"
  deploy/sandbox-image/build.sh build --platform linux/amd64 || {
    docker buildx stop sandbox-image >/dev/null 2>&1 || true
    fail "The build failed: its output is above."
  }
  docker buildx stop sandbox-image >/dev/null 2>&1 || true
  say "loading localhost/sandbox-image:amd64 into the runner's engine"
  docker save localhost/sandbox-image:amd64 | docker -H unix:///run/oi-compute/docker.sock load >/dev/null
  say "checking under gVisor on the runner's engine"
  DOCKER_HOST=unix:///run/oi-compute/docker.sock deploy/sandbox-image/build.sh check --platform linux/amd64 ||
    fail "The image's gates did not all pass, above: image.lock.json is unchanged."
  install -m 0600 deploy/sandbox-image/image.lock.json "$state/sandbox-image/image.lock.json"
  install -m 0600 deploy/sandbox-image/sbom/linux-amd64.cdx.json "$state/sandbox-image/linux-amd64.cdx.json"
  say "built, checked and recorded: $(python3 -c 'import json, sys; p = json.load(open(sys.argv[1]))["platforms"]["linux/amd64"]; print(p["state"], p["imageId"][:12], p["uncompressedBytes"], "bytes")' deploy/sandbox-image/image.lock.json)"
}

# The written lock file or SBOM, to standard output, for host.sh to bring back into the checkout.
sandbox_record() {
  case "${1:-}" in
    lock) cat "$state/sandbox-image/image.lock.json" ;;
    sbom) cat "$state/sandbox-image/linux-amd64.cdx.json" ;;
    *) fail "lock or sbom" ;;
  esac
}

# A code job end to end on this stack (deploy/au-host/code-proof.ts, sent by host.sh into
# $state/code-proof.ts): a one-off ctl container of the stack's own image, with its env and on its
# network, through the gated compute port to the compute service and a machine under gVisor. No log.
code_proof() {
  in_release
  [ -f "$state/code-proof.ts" ] || fail "No $state/code-proof.ts: host.sh code-proof sends it."
  [ -n "$(env_value COMPUTE_TEMPLATE)" ] || fail "No COMPUTE_TEMPLATE: run host.sh sandbox-image, then host.sh runner."
  docker compose run --rm -T --no-deps -v "$state/code-proof.ts:/app/deploy/au-host/code-proof.ts:ro" \
    --entrypoint node_modules/.bin/tsx ctl deploy/au-host/code-proof.ts "${1:-in}" </dev/null
}

doctor() {
  in_release
  host=$(env_value PUBLIC_HOST)
  docker compose run --rm -T ctl doctor --public-url "https://$host"
}

# The Telegram bot pointed at PUBLIC_HOST's /webhooks/telegram with this host's own secret, through
# the app's own operator (setWebhook alone: the bot's name, description and commands stay as they
# are). The env file reaches the one container by --env-file, which has no log.
webhook() {
  in_release
  host=$(env_value PUBLIC_HOST)
  [ -n "$host" ] || fail "No PUBLIC_HOST."
  url="https://$host/webhooks/telegram"
  image=$(image_of "$(cat "$link/.release")")
  # shellcheck disable=SC2016 # JavaScript, not the shell's.
  run_quiet --env-file "$envfile" --entrypoint node_modules/.bin/tsx "$image" --eval '
(async () => {
  const { telegramOperator } = await import("/app/compose/telegram-operator.ts");
  const operator = telegramOperator({ readEnv: (name) => process.env[name], fetch });
  await operator.setWebhook(process.argv[process.argv.length - 1]);
  process.stdout.write("webhook set\n");
})().catch((cause) => {
  process.stderr.write(`setWebhook failed: ${cause instanceof Error ? cause.message : "unknown"}\n`);
  process.exit(1);
});
' "$url" </dev/null
  printf '%s\n' "$url" >"$state/webhook-owned"
  rm -f "$state/webhook-lost"
  say "Telegram's webhook is $url; the health check now alerts if it is ever not"
}

# The roll-back's last host step: the webhook is the workstation's again, so health stops expecting it.
webhook_released() {
  rm -f "$state/webhook-owned" "$state/webhook-lost"
  say "the health check no longer expects the webhook here"
}

webhook_info() {
  webhook_json
  printf '\n'
}

# The bot token's SHA-256, for the workstation's marker (host.sh webhook): a hash, never the token.
webhook_hash() {
  token=$(env_value TELEGRAM_BOT_TOKEN)
  [ -n "$token" ] || fail "No TELEGRAM_BOT_TOKEN in the env file."
  printf '%s' "$token" | sha256sum | cut -d ' ' -f 1
  unset token
}

# The engine's versions, each pin with its hold, and a warning where Docker's source offers a newer
# build of a held package, so a pinned engine is not forgotten (HDK7). apt's lists are as fresh as
# its last daily update (harden turns that on). Reads only.
engine_status() {
  say "engine: docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || true), containerd $(containerd --version 2>/dev/null | awk '{print $3}'), runc $(runc --version 2>/dev/null | awk 'NR == 1 {print $3}'), compose $(docker compose version --short 2>/dev/null || true), buildx $(docker buildx version 2>/dev/null | awk '{print $2}')"
  held=$(apt-mark showhold 2>/dev/null || true)
  total=0
  good=0
  for pin in $docker_pins; do
    name=${pin%%=*}
    want=${pin#*=}
    total=$((total + 1))
    have=$(installed_version "$name")
    if [ -z "$have" ] && dpkg_has "$name"; then
      say "WARNING: $name is on this host but not whole (dpkg reads $(dpkg-query -W -f='${db:Status-Abbrev}' "$name" 2>/dev/null | tr -d ' ')), not its pin $want"
    elif [ "$have" != "$want" ]; then
      say "WARNING: $name is ${have:-not installed} here, not its pin $want"
    elif ! printf '%s\n' "$held" | grep -qx "$name"; then
      say "WARNING: $name is at its pin $want but not held, so an upgrade may move it: server.sh runtime holds it again"
    else
      good=$((good + 1))
    fi
    candidate=$(apt-cache policy "$name" 2>/dev/null | sed -n 's/^ *Candidate: //p' | head -n 1)
    case "$candidate" in '' | '(none)') continue ;; esac
    if [ -n "$have" ] && dpkg --compare-versions "$candidate" gt "$have"; then
      say "NEWER: Docker's source offers $name $candidate; $have stays held here until the pins move"
    fi
  done
  say "pins: $good of $total at their pins and held (docker_pins in server.sh)"
  if why=$(docker_trust_differs); then
    say "WARNING: $why"
  else
    say "Docker's source: $docker_sources, signed by $docker_keyring ($docker_key_fingerprint)"
  fi
  for name in docker.io containerd; do
    case "$(dpkg-query -W -f='${db:Status-Abbrev}' "$name" 2>/dev/null || true)" in
      rc*) say "$name: removed, its files kept (rc); never purge it: docker.io's purge erases /var/lib/docker" ;;
    esac
  done
}

status() {
  if [ -d "$link" ]; then
    in_release
    say "release: $(cat "$link/.release" 2>/dev/null)"
    docker compose ps --format 'table {{.Service}}\t{{.State}}\t{{.Health}}'
  else
    say "no release yet"
  fi
  if [ -f "$state/bad-release" ]; then
    say "marked bad, not tried again until host.sh release --retry:"
    sed 's/^/  /' "$state/bad-release"
  fi
  newest=$(find "$attempts" -maxdepth 1 -type f -name '*.log' 2>/dev/null | sort -r | head -n 1)
  if [ -n "$newest" ]; then
    say "last release attempt: ${newest##*/}: $(sed -n 's/^== outcome: //p' "$newest" | tail -n 1) (host.sh release-log)"
  fi
  [ -f "$state/hold" ] && say "HELD by stop-app: the health check starts nothing"
  [ -f "$state/webhook-owned" ] && say "webhook expected: $(cat "$state/webhook-owned")"
  if [ -f "$state/alerts" ]; then
    say "alerts, last lines:"
    tail -n 5 "$state/alerts"
  fi
  say "the tunnel carries: $(sed -n 's/^  - hostname: //p' "$cloudflared_dir/config.yml" 2>/dev/null | paste -s -d ' ' -)"
  say "tunnel: the stack's $(docker ps --filter name=agent-tunnel --format '{{.Status}}' | head -n 1); the host's cloudflared.service $(systemctl is-active cloudflared.service 2>/dev/null || true)"
  say "health, last lines:"
  journalctl --no-pager -t ultra-health -n 5 -o short-iso 2>/dev/null || true
  say "backup, last lines:"
  journalctl --no-pager -t ultra-backup -n 3 -o short-iso 2>/dev/null || true
  say "sealed copies here: $(find "$backups" -maxdepth 1 -name 'agent-*.dump.gpg' 2>/dev/null | wc -l | tr -d ' ')"
  say "checkpoint copies on this server (no copy off it): $(find "$anchor_dir" -path "$anchor_dir/.waiting" -prune -o -type f -name '*.json' -print 2>/dev/null | wc -l | tr -d ' ')"
  say "disk: $(df -Ph / | awk 'NR == 2 {print $5 " used, " $4 " free"}'); memory available: $(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo) MiB"
  engine_status
}

case "$part" in
  harden) harden ;;
  runtime) runtime ;;
  receive) receive "$@" ;;
  image) image "$@" ;;
  env-init) env_init "$@" ;;
  env-layer) env_layer "$@" ;;
  env-merge) env_merge ;;
  env-set) env_set "$@" ;;
  tunnel) tunnel "$@" ;;
  files-store) files_store ;;
  files-check) files_check ;;
  session-words-key) session_words_key ;;
  derive) derive "$@" ;;
  release) release "$@" ;;
  release-log) release_log "$@" ;;
  check) check "$@" ;;
  ops-roles) ops_roles ;;
  stop-app) stop_app ;;
  unseal-for-rollback) unseal_for_rollback ;;
  restore) restore "$@" ;;
  counts) counts "$@" ;;
  migrations) migrations "$@" ;;
  audit-verify) audit_verify "$@" ;;
  drop) drop "$@" ;;
  dump-out) dump_out ;;
  units) units ;;
  backup) backup ;;
  backup-passphrase) backup_passphrase ;;
  backup-list) backup_list ;;
  backup-send) backup_send "$@" ;;
  anchor-store) anchor_store "$@" ;;
  anchor-import) anchor_import "$@" ;;
  drill) drill ;;
  health) health ;;
  runner) runner ;;
  sandbox-image) sandbox_image "$@" ;;
  sandbox-record) sandbox_record "$@" ;;
  code-proof) code_proof "$@" ;;
  doctor) doctor ;;
  webhook) webhook ;;
  webhook-released) webhook_released ;;
  webhook-info) webhook_info ;;
  webhook-hash) webhook_hash ;;
  status) status ;;
  *)
    sed -n '2,45p' "$0" 2>/dev/null || true
    echo "Usage: server.sh <part> [arguments]" >&2
    exit 2
    ;;
esac
