#!/usr/bin/env bash
# Builds, checks and records the code machine's image (decisions HX11, HX50 to HX58).
#
#   deploy/sandbox-image/build.sh build   [--platform linux/arm64|linux/amd64]
#   deploy/sandbox-image/build.sh check   [--platform ...]   self-check, SBOM, licences, size
#   deploy/sandbox-image/build.sh lock    rewrite requirements.lock from requirements.in
#   deploy/sandbox-image/build.sh bundle  models [--out <folder>]   fetch, verify and pack a bundle
#   deploy/sandbox-image/build.sh repro   [--platform ...]   build twice from nothing, compare
#
# The engine is Docker with Buildx when `docker` answers, else Podman (the
# local runner, docs/deployment.md "The local runner"); SANDBOX_ENGINE
# picks one. Every pin comes from image.json. `check` passes only when the
# self-check passes inside the machine as the runner runs it (no network,
# read-only root, not root, no capabilities), the SBOM's licences pass
# licence/allowlist.json, FFmpeg carries no GPL or nonfree part, and the image
# fits its budget; then it writes image.lock.json and tags the image
# <name>:lock-<arch>-<id> (HX211). SANDBOX_FFMPEG_MIRROR=<folder> builds from a
# kept copy of FFmpeg's files (a folder of your own). Nothing here pushes.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
spec="$here/image.json"
skills_dir="${SANDBOX_SKILLS_DIR:-$repo/agent/subagents/code-agent/skills}"

read_spec() { node -e "const s=require(process.argv[1]); const v=process.argv[2].split('.').reduce((o,k)=>o?.[k], s); if (v===undefined) process.exit(2); console.log(typeof v==='object'?JSON.stringify(v):v)" "$spec" "$1"; }

engine="${SANDBOX_ENGINE:-}"
if [[ -z "$engine" ]]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then engine=docker
  elif command -v podman >/dev/null 2>&1; then engine=podman
  else
    echo "No Docker or Podman here: the image's build waits on a Docker host (HX50)." >&2
    exit 69
  fi
fi

command="${1:-}"; shift || true
platform=""
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform) platform="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    models) bundle_name="$1"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
done
if [[ -z "$platform" ]]; then
  case "$(uname -m)" in arm64 | aarch64) platform=linux/arm64 ;; *) platform=linux/amd64 ;; esac
fi
arch="${platform#linux/}"
name="$(read_spec name)"
epoch="$(read_spec sourceDateEpoch)"
# SANDBOX_TAG builds and checks under another tag, leaving the one a running runner holds alone (SBX4).
tag="${SANDBOX_TAG:-$name:$arch}"

# Our own copy of FFmpeg's two pinned files (HX58, HX211): SANDBOX_FFMPEG_MIRROR is either an
# https address holding them under their own names, or a folder here (a path, or file://<path>)
# whose file for this platform make_context copies into the context, so the build needs no network
# for it. The Dockerfile checks the sha256 the same way for either.
upstream_ffmpeg="https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download"
ffmpeg_folder() {
  local mirror="${SANDBOX_FFMPEG_MIRROR:-}"
  case "$mirror" in
    file://*) echo "${mirror#file://}" ;;
    /*) echo "$mirror" ;;
  esac
}
ffmpeg_base() {
  local mirror="${SANDBOX_FFMPEG_MIRROR:-}"
  if [[ -n "$mirror" && -z "$(ffmpeg_folder)" ]]; then echo "$mirror"
  else echo "$upstream_ffmpeg/$(read_spec ffmpeg.release)"
  fi
}

build_args() {
  local base snapshot
  base="$(read_spec base.image)@$(read_spec base.digest)"
  snapshot="$(read_spec debianSnapshot)"
  printf -- '--build-arg\nBASE=%s\n' "$base"
  printf -- '--build-arg\nDEBIAN_SNAPSHOT=%s\n' "$snapshot"
  printf -- '--build-arg\nSOURCE_DATE_EPOCH=%s\n' "$epoch"
  printf -- '--build-arg\nFFMPEG_BASE=%s\n' "$(ffmpeg_base)"
  printf -- '--build-arg\nFFMPEG_AMD64_FILE=%s\n' "$(read_spec 'ffmpeg.assets.linux/amd64.file')"
  printf -- '--build-arg\nFFMPEG_AMD64_SHA256=%s\n' "$(read_spec 'ffmpeg.assets.linux/amd64.sha256')"
  printf -- '--build-arg\nFFMPEG_ARM64_FILE=%s\n' "$(read_spec 'ffmpeg.assets.linux/arm64.file')"
  printf -- '--build-arg\nFFMPEG_ARM64_SHA256=%s\n' "$(read_spec 'ffmpeg.assets.linux/arm64.sha256')"
}

# The context holds only what the Dockerfile copies, with no caches or Finder files.
make_context() {
  local context
  context="$(mktemp -d)"
  if [[ ! -d "$skills_dir" ]]; then
    echo "The code agent's skills are not at $skills_dir (set SANDBOX_SKILLS_DIR)." >&2
    exit 66
  fi
  (cd "$here" && tar -cf - --exclude '__pycache__' --exclude '.DS_Store' \
    Dockerfile requirements.lock apt-packages.txt node rootfs python office) | tar -xf - -C "$context"
  mkdir -p "$context/skills"
  (cd "$skills_dir" && tar -cf - --exclude '__pycache__' --exclude '.DS_Store' .) | tar -xf - -C "$context/skills"
  # Empty unless SANDBOX_FFMPEG_MIRROR is a folder: then it holds this platform's pinned file,
  # its sha256 checked here first and again by the Dockerfile.
  mkdir -p "$context/ffmpeg"
  local folder file sum got
  folder="$(ffmpeg_folder)"
  if [[ -n "$folder" ]]; then
    file="$(read_spec "ffmpeg.assets.$platform.file")"
    sum="$(read_spec "ffmpeg.assets.$platform.sha256")"
    if [[ ! -f "$folder/$file" ]]; then
      echo "SANDBOX_FFMPEG_MIRROR names $folder, which holds no $file." >&2
      exit 66
    fi
    got="$( (command -v sha256sum >/dev/null && sha256sum "$folder/$file" || shasum -a 256 "$folder/$file") | cut -d' ' -f1)"
    if [[ "$got" != "$sum" ]]; then
      echo "$folder/$file has sha256 $got, not image.json's $sum." >&2
      exit 65
    fi
    cp "$folder/$file" "$context/ffmpeg/$file"
    echo "FFmpeg from our own copy: $folder/$file" >&2
  fi
  echo "$context"
}

do_build() {
  local context args=()
  context="$(make_context)"
  while IFS= read -r line; do args+=("$line"); done < <(build_args)
  echo "Building $tag with $engine from $context" >&2
  if [[ "$engine" == docker ]]; then
    docker buildx build --platform "$platform" "${args[@]}" \
      --output "type=docker,name=$tag,rewrite-timestamp=true" \
      ${SANDBOX_NO_CACHE:+--no-cache} -f "$context/Dockerfile" "$context" "$@"
  else
    # Build steps (our own Dockerfile, nothing a model wrote) run with chroot
    # isolation: under gVisor, the local runner's default runtime, a step's
    # writes stay in gVisor's own root overlay and the layer commits empty
    # (HX50). The machine itself only ever runs under gVisor: check runs it there.
    podman build --platform "$platform" "${args[@]}" \
      --isolation "${SANDBOX_BUILD_ISOLATION:-chroot}" \
      --source-date-epoch "$epoch" --rewrite-timestamp --identity-label=false \
      ${SANDBOX_NO_CACHE:+--no-cache} -t "$tag" -f "$context/Dockerfile" "$context" "$@"
  fi
  rm -rf "$context"
}

image_id() { "$engine" image inspect --format '{{.Id}}' "$tag"; }

# The machine as the runner makes it: no network, read-only root, not root,
# no capabilities, a writable /workspace and /tmp, the bundles read-only.
run_machine() {
  # The models bundle, read-only, as the runner mounts it from its node cache:
  # a folder (SANDBOX_BUNDLES, holding models/) or a volume made with
  # `podman volume import <name> models.tar` (SANDBOX_MODELS_VOLUME).
  local mounts=()
  if [[ -n "${SANDBOX_BUNDLES:-}" ]]; then
    mounts+=(--mount "type=bind,src=$SANDBOX_BUNDLES,dst=/opt/sandbox/bundles,readonly")
  elif [[ -n "${SANDBOX_MODELS_VOLUME:-}" ]]; then
    mounts+=(--mount "type=volume,src=$SANDBOX_MODELS_VOLUME,dst=/opt/sandbox/bundles/models,ro=true")
  fi
  "$engine" run --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --pids-limit 512 --memory 4g \
    --tmpfs /tmp:rw,size=1g,mode=1777 --tmpfs /workspace:rw,size=1g,mode=1777 \
    -e SANDBOX_CPUS=2 ${mounts[@]+"${mounts[@]}"} "$tag" "$@"
}

do_check() {
  local work
  work="$(mktemp -d)"
  # As eve runs every command: a login shell, so the profile sets PATH and threads.
  run_machine bash -lc sandbox-selfcheck > "$work/selfcheck.json" || true
  run_machine cat /opt/sandbox/sbom.cdx.json > "$work/sbom.cdx.json"
  run_machine cat /opt/sandbox/image-manifest.json > "$work/manifest.json"
  run_machine /opt/ffmpeg/bin/ffmpeg -hide_banner -version > "$work/ffmpeg-version.txt"
  "$engine" image inspect "$tag" > "$work/inspect.json"
  "$engine" save "$tag" | gzip -6 -n | wc -c | tr -d ' ' > "$work/compressed-bytes.txt"
  node "$here/tools/cli.ts" check \
    --platform "$platform" --engine "$engine" --image-id "$(image_id)" \
    --skills "$skills_dir" --work "$work" --write-lock
  rm -rf "$work"
  # A name of its own that says what it is and which id the lock records, so a later build that
  # takes $tag never leaves the pinned image dangling, where a prune would remove it (HX211).
  local id kept
  id="$(image_id)"; id="${id#sha256:}"
  kept="$name:lock-$arch-${id:0:12}"
  "$engine" tag "$tag" "$kept"
  echo "Tagged $kept: the image image.lock.json records for $platform." >&2
}

case "$command" in
  build) do_build ;;
  check) do_check ;;
  repro)
    do_build --no-cache
    first="$(image_id)"
    do_build --no-cache
    second="$(image_id)"
    echo "first $first"
    echo "second $second"
    node "$here/tools/cli.ts" repro --platform "$platform" --first "$first" --second "$second" --write-lock
    ;;
  lock)
    uv pip compile "$here/requirements.in" --python-version "$(read_spec python)" \
      --python-platform x86_64-manylinux_2_28 --generate-hashes --no-header \
      --emit-index-url --custom-compile-command './build.sh lock' -o "$here/requirements.lock"
    # Held to the x86 lock's pins, so a newer release of an unpinned dependency is not read as a
    # difference; uv's --quiet also empties `-o -`, so its log goes to /dev/null instead (MFI12).
    uv pip compile "$here/requirements.in" --python-version "$(read_spec python)" \
      --python-platform aarch64-manylinux_2_28 --no-header --no-annotate \
      -c <(grep -E '^[a-z0-9]' "$here/requirements.lock" | sed 's/ \\$//') -o - 2>/dev/null \
      | diff <(grep -E '^[a-z0-9]' "$here/requirements.lock" | sed 's/ \\$//') - \
      || { echo "The two architectures resolve differently; pin the difference in requirements.in." >&2; exit 1; }
    ;;
  bundle)
    node "$here/tools/cli.ts" bundle --name "${bundle_name:-models}" --out "${out:-${XDG_CACHE_HOME:-$HOME/.cache}/sandbox-image/bundles}"
    ;;
  *)
    sed -n '2,20p' "$0" >&2
    exit 64
    ;;
esac
