#!/bin/bash
# A local code runner on a Mac: a rootful Podman machine whose default runtime is
# gVisor, reached through the same Docker Engine API the compute-runner adapter speaks
# (docs/deployment.md, "The local runner"). It stands in for the BLR1 runner droplet, for the
# testing at `internal` and the e2e lanes, with made-up data only.
#
#   deploy/sandbox-runner/local-podman.sh        make it if it is missing, start it, install gVisor
#
# Safe to run again: it only creates the machine if it is missing. gVisor is the release pinned in
# runsc.version beside this file, checked against its sha512 before it is installed. Podman's own
# Docker-compatible API ignores HostConfig.Runtime, so runsc is the engine's default runtime here,
# and the adapter still checks each machine's kernel (`uname -r` ends in -gvisor) and refuses one
# that is not. It prints the DOCKER_HOST to hand the runner service as COMPUTE_ENGINE_HOST.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="${LOCAL_RUNNER_NAME:-ultra-runner}"
# release-20261102.0 -> 20261102
GVISOR_RELEASE="$(sed -e 's/^release-//' -e 's/\.[0-9]*$//' "$here/runsc.version")"

command -v podman >/dev/null || brew install podman
podman machine inspect "$NAME" >/dev/null 2>&1 ||
  podman machine init --cpus 4 --memory 8192 --disk-size 60 --rootful "$NAME"
podman machine start "$NAME" 2>/dev/null || true
podman machine ssh "$NAME" "set -e; ARCH=\$(uname -m); URL=https://storage.googleapis.com/gvisor/releases/release/${GVISOR_RELEASE}/\${ARCH}; rm -rf /tmp/gv && mkdir /tmp/gv && cd /tmp/gv; curl -fsSLO \${URL}/gvisor.tar.bz2; curl -fsSLO \${URL}/gvisor.tar.bz2.sha512; sha512sum -c gvisor.tar.bz2.sha512; tar -xjf gvisor.tar.bz2; sudo install -m 0755 runsc /usr/local/bin/runsc; sudo rm -rf /usr/local/bin/gvisor-bin; sudo cp -r gvisor-bin /usr/local/bin/gvisor-bin; sudo mkdir -p /etc/containers/containers.conf.d; printf '[containers]\nlabel = false\n\n[engine]\nruntime = \"runsc\"\n\n[engine.runtimes]\nrunsc = [\"/usr/local/bin/runsc\"]\n' | sudo tee /etc/containers/containers.conf.d/50-runsc.conf >/dev/null; sudo systemctl restart podman.socket podman.service"
echo "DOCKER_HOST=unix://$(podman machine inspect "$NAME" --format '{{.ConnectionInfo.PodmanSocket.Path}}')"
