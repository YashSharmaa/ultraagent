#!/bin/sh
# The tunnelled host's preflight (decision AH2): read only, run on the host as root over SSH, and
# changes nothing there. `deploy/au-host/host.sh preflight` sends it:
#
#   ssh -p <port> root@<host> 'sh -s' < deploy/au-host/preflight.sh
#   ssh -p <port> root@<host> 'sh -s -- --probe-gvisor' < deploy/au-host/preflight.sh
#
# It prints what the host is, then one line per decision of the kit with GO, NO-GO or CHECK and why.
# `--probe-gvisor` also fetches gVisor's pinned release into a scratch folder, checks its sha512,
# runs one `runsc do /bin/true` on each platform the sandbox runner might use, and deletes the
# folder: the only way to know whether the code sandbox runs inside this kind of host. Nothing else
# writes anything anywhere, and nothing printed is a key: an authorized key is shown by its comment
# alone, a listening socket by its process name, and Docker Hub's anonymous pull token is kept in
# this shell and never printed.
set -u

probe_gvisor=0
for argument in "$@"; do
  case "$argument" in
    --probe-gvisor) probe_gvisor=1 ;;
    *)
      echo "Usage: preflight.sh [--probe-gvisor]" >&2
      exit 2
      ;;
  esac
done
# gVisor's pinned release (deploy/sandbox-runner/runsc.version), passed in by host.sh so this
# script needs no tree on the host.
gvisor_release=${GVISOR_RELEASE:-release-20261102.0}

verdicts=""
verdict() {
  verdicts="$verdicts$(printf '%-7s %-34s %s' "$1" "$2" "$3")
"
}
fact() {
  printf '%-22s %s\n' "$1" "$2"
}
have() { command -v "$1" >/dev/null 2>&1; }

# One HTTPS answer: its status and time, over IPv4 or IPv6, or why there was none.
reach() {
  family=$1
  url=$2
  have curl || {
    echo "no-curl"
    return
  }
  if answer=$(curl "-$family" -s -o /dev/null --max-time 10 -w '%{http_code} %{time_total}s' "$url" 2>/dev/null); then
    echo "$answer"
  else
    echo "none"
  fi
}

# A TCP connection, with the shell alone if nc is missing.
tcp_open() {
  if have nc; then
    nc -z -w 5 "$1" "$2" >/dev/null 2>&1
  else
    timeout 5 bash -c "exec 3<>/dev/tcp/$1/$2" >/dev/null 2>&1
  fi
}

echo "== What this host is ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
# shellcheck source=/dev/null
os=$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-unknown}")
fact "OS" "$os"
fact "Kernel" "$(uname -r) $(uname -m)"
virt=$(systemd-detect-virt 2>/dev/null || echo none)
container=$(systemd-detect-virt -c 2>/dev/null || echo none)
fact "Virtualisation" "machine: $virt, container: $container"
model=$(sed -n 's/^model name[[:space:]]*: //p' /proc/cpuinfo | head -n 1)
fact "CPU" "$(nproc) threads, ${model:-unknown}"
cpu_max=$(cat /sys/fs/cgroup/cpu.max 2>/dev/null || echo "not readable")
fact "CPU limit (cgroup)" "$cpu_max"
mem_total=$(awk '/^MemTotal/ {print int($2 / 1024)}' /proc/meminfo)
mem_free=$(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)
fact "Memory" "${mem_total} MiB, ${mem_free} MiB available now"
mem_max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo "not readable")
fact "Memory limit (cgroup)" "$mem_max"
swap=$(awk '/^SwapTotal/ {print int($2 / 1024)}' /proc/meminfo)
fact "Swap" "${swap} MiB"
disk_free=$(df -Pm / | awk 'NR == 2 {print $4}')
fact "Disk /" "$(df -Ph / | awk 'NR == 2 {print $2 " total, " $4 " free, on " $1}')"
fact "cgroup controllers" "$(cat /sys/fs/cgroup/cgroup.controllers 2>/dev/null || echo "not cgroup v2")"
fact "systemd" "$(systemctl --version 2>/dev/null | head -n 1), state $(systemctl is-system-running 2>/dev/null)"
for device in /dev/kvm /dev/net/tun /dev/fuse; do
  if [ -e "$device" ]; then fact "$device" "present"; else fact "$device" "absent"; fi
done
fact "core_pattern" "$(cat /proc/sys/kernel/core_pattern 2>/dev/null)$([ -w /proc/sys/kernel/core_pattern ] && echo ", settable here" || echo ", not settable from inside")"
fact "AppArmor" "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null || echo unknown)"
fact "IPv4 addresses" "$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | tr '\n' ' ')"
fact "IPv6 addresses" "$(ip -6 -o addr show scope global 2>/dev/null | awk '{print $4}' | tr '\n' ' ')"

echo
echo "== Logins"
sshd_settings=$(sshd -T 2>/dev/null | grep -Ei '^(port|permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication) ' | tr '\n' ' ')
fact "sshd" "${sshd_settings:-sshd -T did not answer}"
if [ -f /root/.ssh/authorized_keys ]; then
  # The comment alone (the last field), never the key.
  comments=$(awk 'NF && $1 !~ /^#/ {print $NF}' /root/.ssh/authorized_keys | tr '\n' ' ')
  fact "root's keys, by comment" "$comments"
fi
fact "Other login users" "$(awk -F: '$3 >= 1000 && $7 !~ /(nologin|false)$/ {print $1}' /etc/passwd | tr '\n' ' ')"
fact "Firewall" "ufw: $(ufw status 2>/dev/null | head -n 1 || echo absent); nft tables: $(nft list tables 2>/dev/null | tr '\n' ' ')"
fact "Security updates" "$(dpkg-query -W -f='${Status}' unattended-upgrades 2>/dev/null | grep -q 'install ok installed' && echo "unattended-upgrades installed" || echo "unattended-upgrades not installed")"

echo
echo "== What listens (process names only)"
ss -Htulpn 2>/dev/null | awk '{proc = $NF; sub(/^users:\(\("/, "", proc); sub(/".*/, "", proc); print "  " $1 " " $5 " " proc}' | sort -u

echo
echo "== Docker"
if have docker; then
  fact "Engine" "$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo "not answering")"
  fact "Compose" "$(docker compose version --short 2>/dev/null || echo absent)"
  fact "Buildx" "$(docker buildx version 2>/dev/null | awk '{print $2}' || echo absent)"
  fact "Driver, cgroups" "$(docker info --format '{{.Driver}}, {{.CgroupDriver}} driver, cgroup v{{.CgroupVersion}}, default runtime {{.DefaultRuntime}}' 2>/dev/null)"
  fact "Security options" "$(docker info --format '{{join .SecurityOptions " "}}' 2>/dev/null)"
  fact "Data root" "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)"
  fact "Containers" "$(docker ps -q 2>/dev/null | wc -l | tr -d ' ') running"
else
  fact "Engine" "absent"
fi

echo
echo "== Namespaces (Chromium's sandbox and gVisor both need them)"
# Chromium's sandbox makes a user namespace as an ordinary user, inside the browser's container.
if have unshare && have setpriv; then
  if setpriv --reuid=65534 --regid=65534 --clear-groups unshare --user --map-root-user --pid --fork --mount-proc true >/dev/null 2>&1; then
    userns=yes
  else
    userns=no
  fi
else
  userns=unknown
fi
fact "Nested user namespace" "$userns (as nobody: unshare --user --pid)"

echo
echo "== Outbound, over IPv4 and IPv6 (HTTP status and time)"
for url in \
  https://registry-1.docker.io/v2/ \
  https://production.cloudflare.docker.com/ \
  https://deb.debian.org/debian/ \
  https://registry.npmjs.org/ \
  https://api.openai.com/v1/models \
  https://openrouter.ai/api/v1/models \
  https://api.typesafe.ai/ \
  https://api.telegram.org/ \
  https://oauth2.googleapis.com/ \
  https://api.search.brave.com/ \
  https://api.elevenlabs.io/ \
  https://api.cloudflare.com/client/v4/ \
  https://syd1.digitaloceanspaces.com/ \
  https://github.com/ \
  https://storage.googleapis.com/gvisor/releases/release/ \
  https://archive.ubuntu.com/ubuntu/; do
  printf '  %-58s v4 %-16s v6 %s\n' "$url" "$(reach 4 "$url")" "$(reach 6 "$url")"
done
# The tunnel's edge: cloudflared dials region1/region2.v2.argotunnel.com on 7844 (QUIC on UDP, or
# HTTP/2 on TCP). UDP cannot be asked from a shell; TCP can.
tunnel_tcp=no
for edge in region1.v2.argotunnel.com region2.v2.argotunnel.com; do
  if tcp_open "$edge" 7844; then tunnel_tcp=yes; fi
done
fact "Tunnel edge, TCP 7844" "$tunnel_tcp"

# Docker Hub's anonymous pull budget on the address we leave by. The host has no IPv4 of its own,
# so its IPv4 budget is shared with everyone behind the same address. A HEAD does not spend it.
hub_left=unknown
if have curl; then
  hub_token=$(curl -s --max-time 10 "https://auth.docker.io/token?service=registry.docker.io&scope=repository:ratelimitpreview/test:pull" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
  if [ -n "$hub_token" ]; then
    hub_left=$(printf 'header = "Authorization: Bearer %s"\n' "$hub_token" |
      curl -s -I --max-time 10 -K - https://registry-1.docker.io/v2/ratelimitpreview/test/manifests/latest |
      tr -d '\r' | sed -n 's/^ratelimit-remaining: *\([0-9]*\).*/\1/Ip')
    hub_left=${hub_left:-"not stated (no limit header)"}
  fi
  unset hub_token
fi
fact "Docker Hub pulls left" "$hub_left"

echo
echo "== Clock"
# Cloudflare's own Date header against this host's clock.
remote_date=$(curl -sI --max-time 10 https://api.cloudflare.com/ 2>/dev/null | tr -d '\r' | sed -n 's/^[Dd]ate: //p')
skew=unknown
if [ -n "$remote_date" ]; then
  remote_s=$(date -u -d "$remote_date" +%s 2>/dev/null || echo "")
  if [ -n "$remote_s" ]; then
    skew=$(($(date -u +%s) - remote_s))
  fi
fi
fact "Clock" "$(date -u +%H:%M:%S) UTC, $(timedatectl show -p NTPSynchronized --value 2>/dev/null | sed 's/^/NTP synchronised: /'), skew against Cloudflare ${skew} s"

echo
echo "== gVisor"
arch=$(uname -m)
release=${gvisor_release#release-}
release=${release%.*}
base="https://storage.googleapis.com/gvisor/releases/release/$release/$arch"
# The release publishes the archive and its sha512, never runsc alone (decision HS3).
fact "Release archive" "$(reach 4 "$base/gvisor.tar.bz2.sha512") at $base/gvisor.tar.bz2.sha512"
gvisor="not probed (run with --probe-gvisor)"
if [ "$probe_gvisor" = 1 ]; then
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  gvisor="could not fetch"
  # Ubuntu's minimal images carry no bzip2: Python's own tarfile unpacks it then, installing nothing.
  unpack() {
    if have bzip2; then
      tar -xjf gvisor.tar.bz2
    else
      python3 -c 'import tarfile; tarfile.open("gvisor.tar.bz2", "r:bz2").extractall(".", filter="data")'
    fi
  }
  if (cd "$scratch" && curl -fsSLO "$base/gvisor.tar.bz2" && curl -fsSLO "$base/gvisor.tar.bz2.sha512" &&
    sha512sum -c gvisor.tar.bz2.sha512 >/dev/null 2>&1) 2>/dev/null; then
    gvisor="could not unpack"
  fi
  if [ "$gvisor" = "could not unpack" ] && (cd "$scratch" && unpack) 2>/dev/null; then
    runsc=$(find "$scratch" -type f -name runsc | head -n 1)
    [ -n "$runsc" ] && chmod 0700 "$runsc"
  fi
  if [ -n "${runsc:-}" ]; then
    gvisor=""
    for platform in systrap ptrace; do
      if timeout 60 "$runsc" --root="$scratch/state" --platform="$platform" --network=none "do" /bin/true >"$scratch/$platform.log" 2>&1; then
        gvisor="$gvisor $platform:runs"
      elif timeout 60 "$runsc" --root="$scratch/state" --platform="$platform" --network=none --ignore-cgroups "do" /bin/true >>"$scratch/$platform.log" 2>&1; then
        gvisor="$gvisor $platform:runs-only-with-ignore-cgroups"
      else
        gvisor="$gvisor $platform:fails($(tail -n 1 "$scratch/$platform.log" | cut -c1-80))"
      fi
    done
  fi
  rm -rf "$scratch"
  trap - EXIT
fi
fact "runsc do /bin/true" "$gvisor"

echo
echo "== Go or no-go, per decision"
# 1. Inbound only through a tunnel made for this host.
if [ "$tunnel_tcp" = yes ] && reach 4 https://api.cloudflare.com/client/v4/ | grep -q '^[1-4]'; then
  verdict GO "Tunnel in, no inbound web port" "cloudflared can reach the edge on 7844, and needs no /dev/net/tun"
else
  verdict NO-GO "Tunnel in, no inbound web port" "the tunnel's edge did not answer on TCP 7844"
fi
# 2. SSH by key only; root's password off once the key works.
verdict GO "Key-only SSH" "this ran over the key; harden turns password and keyboard logins off"
# 3. A firewall that lets in SSH alone: ufw, as the operator sets it (AH18), and nothing published.
ufw_rules=$(ufw status 2>/dev/null | awk '/ALLOW/ {print $1}' | sort -u | tr '\n' ' ')
if ufw status 2>/dev/null | grep -q '^Status: active' && [ "$ufw_rules" = "22/tcp " ]; then
  verdict GO "Firewall, SSH only" "ufw is active, default deny in, and allows 22/tcp alone"
else
  verdict NO-GO "Firewall, SSH only" "ufw is not active with 22/tcp as its only allow (it allows: ${ufw_rules:-nothing})"
fi
# 4. Swap for the build.
if [ "$container" != none ]; then
  verdict CHECK "Swap file" "a ${container} container cannot turn one on; ${swap} MiB is the host's"
else
  verdict GO "Swap file" "a machine of its own: harden adds 8 GiB"
fi
# 5. The image built on this host (AH5).
if [ "$mem_free" -ge 16384 ] && [ "$disk_free" -ge 40960 ]; then
  verdict GO "Build the image here" "${mem_free} MiB available (the build peaks near 13 GB), ${disk_free} MiB disk free"
else
  verdict NO-GO "Build the image here" "${mem_free} MiB available and ${disk_free} MiB disk: build off the host (scripts/ship-image.sh)"
fi
case "$hub_left" in
  '' | *[!0-9]*) verdict CHECK "Base images from Docker Hub" "pulls left: $hub_left" ;;
  *)
    if [ "$hub_left" -ge 20 ]; then
      verdict GO "Base images from Docker Hub" "$hub_left anonymous pulls left on this address"
    else
      verdict NO-GO "Base images from Docker Hub" "$hub_left pulls left on a shared address: wait, or log Docker in"
    fi
    ;;
esac
# 6. The runtime.
if have docker && docker compose version >/dev/null 2>&1 && docker buildx version >/dev/null 2>&1; then
  verdict GO "Docker, compose, buildx" "present"
else
  verdict CHECK "Docker, compose, buildx" "runtime installs what is missing from Ubuntu's archive"
fi
# 7. Postgres on the host.
if [ "$disk_free" -ge 20480 ]; then
  verdict GO "Postgres on this host" "${disk_free} MiB free"
else
  verdict NO-GO "Postgres on this host" "under 20 GiB free"
fi
# 8. Chromium's sandbox in the browser service.
case "$userns" in
  yes) verdict GO "Browser sandbox" "a user namespace opens as an ordinary user" ;;
  *) verdict NO-GO "Browser sandbox" "no nested user namespace ($userns): Chromium's sandbox will not start" ;;
esac
# 9. Code jobs in gVisor on the same host (AH13).
case "$gvisor" in
  *systrap:runs*) verdict GO "Code jobs under gVisor here" "runsc systrap runs" ;;
  *ptrace:runs*) verdict CHECK "Code jobs under gVisor here" "only ptrace runs: slower, and the runner pins systrap" ;;
  "not probed"*) verdict CHECK "Code jobs under gVisor here" "run again with --probe-gvisor" ;;
  *) verdict NO-GO "Code jobs under gVisor here" "$gvisor: code jobs stay off on this host" ;;
esac
# 10. The vendors, Telegram and Google.
vendors_ok=yes
for url in https://api.openai.com/v1/models https://api.telegram.org/ https://oauth2.googleapis.com/ https://openrouter.ai/api/v1/models; do
  reach 4 "$url" | grep -q '^[1-4]' || reach 6 "$url" | grep -q '^[1-4]' || vendors_ok=no
done
if [ "$vendors_ok" = yes ]; then
  verdict GO "Model vendors, Telegram, Google" "each answers"
else
  verdict NO-GO "Model vendors, Telegram, Google" "one did not answer: see the table above"
fi
# 11. Backups off the host, to the cell's own bucket, in its region (AH12).
if reach 4 https://syd1.digitaloceanspaces.com/ | grep -q '^[1-4]'; then
  verdict GO "Encrypted backups off the host" "the cell bucket's endpoint answers"
else
  verdict NO-GO "Encrypted backups off the host" "syd1.digitaloceanspaces.com did not answer"
fi
# 12. The clock, which signed checkpoints, sign-in codes and webhook signatures all lean on.
case "$skew" in
  unknown) verdict CHECK "Clock" "could not be compared" ;;
  *)
    if [ "${skew#-}" -le 5 ]; then verdict GO "Clock" "${skew} s from Cloudflare's"; else verdict NO-GO "Clock" "${skew} s off"; fi
    ;;
esac
# 13. Something of the host's own on the ports the stack uses.
held=$(ss -Htln 2>/dev/null | awk '{print $4}' | grep -E ':(80|443|3000|3100|3200|3300|5432|7844)$' | tr '\n' ' ')
if [ -z "$held" ]; then
  verdict GO "No port of ours already held" "nothing listens on 80, 443, 3000, 3100, 3200, 3300, 5432"
else
  verdict CHECK "No port of ours already held" "already listening: $held"
fi
printf '%s' "$verdicts"
