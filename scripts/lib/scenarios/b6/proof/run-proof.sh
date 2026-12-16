#!/usr/bin/env bash
# The HyperFrames proof run (plan section 2.6; decision MMV4): a 10 s 1080x1920 composition rendered
# by `sandbox-video render` in the code machine's image under gVisor, at size m (2 CPUs, 4 GiB),
# with the network denied, a read-only root, no capabilities and the runner's 256-pid cap. The
# `video` bundle is mounted read-only. It records wall time, peak memory and peak pids from
# `podman stats` once a second, and says go only if all three hold: 120 s or less, 3 GiB or less,
# 200 pids or fewer.
#   run-proof.sh <state folder> <bundle folder> [image]  (image: B6's own tag, never :arm64)
set -euo pipefail
state="$(mkdir -p "$1" && cd "$1" && pwd)"
bundle="$(cd "$2" && pwd)"
image="${3:-localhost/sandbox-image:media-b6-video}"
[[ "$image" == *":arm64" ]] && { echo "never the founders' :arm64 image" >&2; exit 64; }
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
runtime="$(podman info --format '{{.Host.OCIRuntime.Name}}')"
work="$state/proof-work"
rm -rf "$work"; mkdir -p "$work"
name="b6-proof-$$"
# The workspace is a volume inside the runner's VM, as a machine's is, not a folder shared from the
# Mac: a host folder's ownership mapping refuses a private (0700) folder the machine's user made.
volume="$name-workspace"
podman volume create "$volume" >/dev/null
trap 'podman rm -f "$name" >/dev/null 2>&1 || true; podman volume rm -f "$volume" >/dev/null 2>&1 || true' EXIT
podman run --rm --network none --userns keep-id:uid=1000,gid=1000 -v "$volume:/workspace" \
  -v "$repo/agent/subagents/code-agent/skills/media/templates/title-card:/template:ro" --entrypoint sh "$image" \
  -c 'cp -R /template /workspace/project && mkdir -p /workspace/out'
# gVisor's own `--network=none` (a runtime flag, which macOS's podman client cannot pass, so it
# goes through the runner VM's podman): no interface but loopback, and nothing outside reachable.
# Podman's `--network none` alone leaves gVisor with no loopback either, and HyperFrames serves the
# composition to its Chromium on 127.0.0.1 (decision MMV4).
args=(run -d --name "$name" --network none --cpus 2 --memory 4g --memory-swap 4g --pids-limit 256
  --read-only --tmpfs /tmp:size=512m --cap-drop ALL --security-opt no-new-privileges
  --userns keep-id:uid=1000,gid=1000 -e SANDBOX_CPUS=2
  -v "$volume:/workspace" -v "$bundle:/opt/sandbox/bundles/video:ro"
  -v "$repo/deploy/sandbox-image/python:/opt/sandbox/python:ro"
  --workdir /workspace --entrypoint /opt/sandbox/venv/bin/python "$image"
  -m sandbox_tools.hyperframes render /workspace/project /workspace/out/title.mp4 --fps 30)
podman machine ssh "${RUNNER_MACHINE:-ultra-runner}" "sudo podman --runtime-flag network=none $(printf '%q ' "${args[@]}")" >/dev/null
started=$(date +%s)
peak_mem=0; peak_pids=0
while [[ "$(podman inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" == "true" ]]; do
  line="$(podman stats --no-stream --format '{{.MemUsage}}|{{.PIDs}}' "$name" 2>/dev/null || true)"
  mem="${line%%|*}"; mem="${mem%% /*}"; pids="${line##*|}"
  bytes=$(python3 -c "import re,sys; m=re.match(r'([\d.]+)\s*([kKMG]?i?B)', sys.argv[1] or '0B'); u={'B':1,'kB':1e3,'KiB':1024,'MB':1e6,'MiB':1048576,'GB':1e9,'GiB':1073741824}; print(int(float(m.group(1))*u.get(m.group(2),1)) if m else 0)" "$mem")
  (( bytes > peak_mem )) && peak_mem=$bytes
  [[ "$pids" =~ ^[0-9]+$ ]] && (( pids > peak_pids )) && peak_pids=$pids
  sleep 1
done
ended=$(date +%s)
code="$(podman inspect -f '{{.State.ExitCode}}' "$name")"
result="$(podman logs "$name" 2>&1 | tail -1)"
podman cp "$name:/workspace/out/title.mp4" "$work/title.mp4" 2>/dev/null || true
wall=$((ended - started))
# The same boundary, asked from inside: loopback answers and the outside does not, so nothing the
# render needed came from a network.
probe='import socket
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(); socket.create_connection(s.getsockname()).close()
try:
    socket.create_connection(("1.1.1.1", 443), timeout=3); print("reachable")
except OSError:
    print("unreachable")'
outside="$(podman machine ssh "${RUNNER_MACHINE:-ultra-runner}" "sudo podman --runtime-flag network=none run --rm --network none --cap-drop ALL --entrypoint /opt/sandbox/venv/bin/python $(printf '%q' "$image") -c $(printf '%q' "$probe")" 2>&1 | tail -1)"
go=false
[[ "$code" == 0 && "$outside" == unreachable && $wall -le 120 && $peak_mem -le 3221225472 && $peak_pids -le 200 ]] && go=true
printf '{"runtime":"%s","outside":"%s","exit":%s,"wall_seconds":%s,"peak_memory_mib":%s,"peak_pids":%s,"go":%s,"result":%s}\n' \
  "$runtime" "$outside" "$code" "$wall" "$((peak_mem / 1048576))" "$peak_pids" "$go" "$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$result")"
