#!/bin/sh
# Build the server's image off the box, and load it on the box over SSH (decision RBB5). `eve build`
# has reached 7.5 GB resident (HS2), so a 2 to 4 GB server cannot build its own image: the
# operator's machine builds it (or names one already built), saves it as an archive, and the server
# loads it with no registry in between. Both sides check what they hold: the archive's SHA-256 is
# taken here and again on the server before it is loaded, and the image's own id (the digest of its
# config, which names every layer by its content) must be the same on both sides after the load.
# The image is then tagged as compose runs it (`agent:local`), so `scripts/deploy.sh --prebuilt`
# starts it without building.
#
#   scripts/ship-image.sh --to <user@host> [--port <n>] [--identity <key file>]
#       [--known-hosts <file>] [--image <ref already built>] [--as agent:local]
#       [--engine docker|podman] [--remote-engine <command>] [--platform linux/amd64] [--dry-run]
#
# Without --image it builds this checkout for --platform (droplets are linux/amd64; on an Apple
# silicon Mac that is emulated and slow) as `agent:ship-<commit>`. --identity and --known-hosts
# keep ssh to those files alone; without them ssh reads the operator's own config. Nothing secret
# is in the image (.dockerignore), and nothing is printed but what each step is and the digests.
set -eu

case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
cd "$here/.."

usage() {
  echo "Usage: scripts/ship-image.sh --to <user@host> [--port <n>] [--identity <file>] [--known-hosts <file>] [--image <ref>] [--as <ref>] [--engine docker|podman] [--remote-engine <command>] [--platform <platform>] [--dry-run]" >&2
  exit 2
}

to=""
port=22
identity=""
known=""
image=""
as=agent:local
engine=docker
remote_engine=docker
platform=linux/amd64
dry_run=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --to) to=${2:-}; shift ;;
    --port) port=${2:-}; shift ;;
    --identity) identity=${2:-}; shift ;;
    --known-hosts) known=${2:-}; shift ;;
    --image) image=${2:-}; shift ;;
    --as) as=${2:-}; shift ;;
    --engine) engine=${2:-}; shift ;;
    --remote-engine) remote_engine=${2:-}; shift ;;
    --platform) platform=${2:-}; shift ;;
    --dry-run) dry_run=1 ;;
    *) usage ;;
  esac
  shift
done
[ -n "$to" ] || usage
case "$port" in '' | *[!0-9]*) usage ;; esac
case "$engine" in docker | podman) ;; *) usage ;; esac
# Names only: a reference, a host and a platform are each one word, and the server's engine is a
# command and its flags, so nothing here can be a second command.
for value in "$to" "$as" "$image" "$platform"; do
  case "$value" in *[!A-Za-z0-9@._:/+-]*) usage ;; esac
done
case "$remote_engine" in '' | *[!A-Za-z0-9@._:/+=\ -]*) usage ;; esac
case "$as" in sandbox-image:* | */sandbox-image:*) echo "The code machine's image tags are not this script's." >&2 && exit 2 ;; esac

step_count=0
step() {
  step_count=$((step_count + 1))
  printf '%3d. %s\n' "$step_count" "$1"
  printf '     $ %s\n' "$2"
  [ "$dry_run" = 1 ] && return 0
  if ! eval "$2"; then
    echo "Step $step_count failed, so nothing after it ran: $1" >&2
    exit 1
  fi
}

# ssh to the server, with the key and host key named, or with the operator's own config.
remote() {
  if [ -n "$known" ]; then
    set -- -F /dev/null -o UserKnownHostsFile="$known" -o GlobalKnownHostsFile=/dev/null \
      -o StrictHostKeyChecking=yes "$@"
  fi
  if [ -n "$identity" ]; then
    set -- -o IdentitiesOnly=yes -o IdentityFile="$identity" "$@"
  fi
  ssh -o BatchMode=yes -p "$port" "$@"
}

# The id an engine prints, with or without its `sha256:` (docker writes it, podman does not).
bare() { sed 's/^sha256://'; }

if [ "$dry_run" = 1 ]; then
  work="<a scratch folder>"
else
  work=$(mktemp -d)
  chmod 700 "$work"
  trap 'rm -rf "$work"' EXIT
fi

printf '\n== the server image, built here and loaded on %s\n' "$to"
if [ -z "$image" ]; then
  if [ "$dry_run" = 1 ]; then
    image="agent:ship-<commit>"
  else
    image="agent:ship-$(git rev-parse --short=12 HEAD)"
  fi
  # A release ships a commit, and only one the injection suite passed, as /trust says (cold audit
  # 271): untracked files would be built into the image too, so they stop it as changes do.
  step "Only a commit is shipped: nothing changed or untracked in this checkout" \
    "test -z \"\$(git status --porcelain)\" || { echo 'Commit first: a release ships a commit.' >&2; false; }"
  step "The injection suite, offline, as the security scans run it, before anything is built" \
    "pnpm exec vitest run evals/attacks evals/provenance --maxWorkers=2"
  step "Built here for $platform, since the server has too little memory to build it" \
    "$engine build --pull --build-arg PACKAGES_AS_OF=\$(git rev-parse HEAD) --platform $platform --tag $image ."
fi
step "The image's own id here" \
  "here_id=\$($engine image inspect --format '{{.Id}}' $image | bare) && test -n \"\$here_id\" && echo \"     here: sha256:\$here_id\""
step "Saved as an archive, and its SHA-256 taken" \
  "$engine save --output \"$work/image.tar\" $image && here_sum=\$(if command -v sha256sum >/dev/null 2>&1; then sha256sum \"$work/image.tar\"; else shasum -a 256 \"$work/image.tar\"; fi | cut -d ' ' -f 1) && echo \"     archive: \$(wc -c <\"$work/image.tar\" | tr -d ' ') bytes, sha256 \$here_sum\""
step "Sent over SSH; the server takes the archive's SHA-256 itself, then loads it, then lets the archive go" \
  "there_sum=\$(remote \"$to\" 'f=\$(mktemp) && cat >\"\$f\" && { if command -v sha256sum >/dev/null 2>&1; then sha256sum \"\$f\"; else shasum -a 256 \"\$f\"; fi | cut -d \" \" -f 1; } && $remote_engine load --input \"\$f\" >/dev/null; s=\$?; rm -f \"\$f\"; exit \$s' <\"$work/image.tar\") && echo \"     the server's archive: sha256 \$there_sum\" && test \"\$there_sum\" = \"\$here_sum\""
step "Tagged as compose runs it, and its id read back on the server" \
  "there_id=\$(remote \"$to\" \"$remote_engine tag $image $as && $remote_engine image inspect --format '{{.Id}}' $as\" | bare) && echo \"     there: sha256:\$there_id\""
step "The same image on both sides, or nothing is started" \
  "test \"\$there_id\" = \"\$here_id\" && echo \"     the same image: sha256:\$here_id, as $as on $to\""
if [ "$dry_run" = 1 ]; then
  echo
  echo "$step_count steps. Nothing ran."
fi
