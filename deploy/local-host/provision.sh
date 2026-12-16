#!/bin/sh
# The first setup of ultra-host, as root, from this repository's tree at /opt/agent (decisions HS1
# to HS3). `scripts/local-host.sh up` runs it; running it again changes nothing that is already so.
#
# The app's half is what a droplet's first boot gives it (deploy/droplet/user-data.yaml): Docker, its
# compose plugin and its builder from Ubuntu's own archive, the same daemon.json with the systemd
# cgroup driver the slices need, and the journal kept by time (180 days, compressed). The runner's half stands in for the runner
# droplet (deploy/sandbox-runner, decision HS3) on this one VM: gVisor at the release runsc.version
# pins, checked against its sha512, and a second Docker engine run from that folder's own
# daemon.json (runsc by default, no logs, machines in oi-machines.slice), with only what two
# engines on one host need added: its own socket, state and containerd namespace, a bridge of its
# own (`bridge: none` makes Docker delete docker0, the app engine's bridge, as it starts), and the
# firewall left to the app's engine. With no iptables, `icc` has nothing to hold (Docker refuses
# `icc: false` without iptables), and every machine has `NetworkMode: none` anyway.
#
# `provision.sh <tree> runner` takes the runner's half alone (deploy/au-host/server.sh runner): a
# host whose app engine is set up its own way (Docker's own packages at their pins, json-file logs)
# keeps its engine, its daemon.json and its journal untouched, and nothing of the app restarts.
# Either way the runner's engine restarts only where gVisor, its daemon.json or its unit changed.
set -eu

tree="${1:-/opt/agent/current}"
half="${2:-both}"
case "$half" in both | runner) ;; *) echo "The second argument is runner, or nothing." >&2 && exit 2 ;; esac
runner="$tree/deploy/sandbox-runner"
# Set once the runner's engine has anything new to read.
runner_changed=0

if [ "$(id -u)" -ne 0 ]; then
	echo "Run this as root." >&2
	exit 2
fi

# What the steps below call that a minimal Ubuntu image may lack (bzip2 for gVisor's archive).
if ! command -v bzip2 >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
	apt-get update -q >/dev/null
	DEBIAN_FRONTEND=noninteractive apt-get install -y -q bzip2 python3 curl >/dev/null
fi

if [ "$half" = both ]; then
	# Swap for the image's build alone. `docker compose build` on this 8 GB host was killed by the
	# kernel at `eve build`, at 7.5 GB resident (decision HS2); compose gives every container a swap
	# limit equal to its memory, so nothing that runs afterwards swaps.
	if [ "$(awk '/^MemTotal/ {print int($2 / 1024)}' /proc/meminfo)" -lt 12288 ] && ! swapon --show=NAME --noheadings | grep -q .; then
		fallocate -l 8G /swapfile
		chmod 600 /swapfile
		mkswap /swapfile >/dev/null
		swapon /swapfile
		grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
	fi

	# The droplet's Docker, as its first boot installs it (deploy/droplet/user-data.yaml): Ubuntu's own
	# packages and the same daemon.json, so the rehearsal runs what a droplet runs (decision HX201).
	if ! command -v docker >/dev/null 2>&1; then
		apt-get update -q >/dev/null
		DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io docker-compose-v2 docker-buildx >/dev/null
	fi
	mkdir -p /etc/docker
	droplet_daemon='{"exec-opts": ["native.cgroupdriver=systemd"], "live-restore": true, "log-driver": "journald", "default-ulimits": {"core": {"Name": "core", "Soft": 0, "Hard": 0}}}'
	if [ "$(cat /etc/docker/daemon.json 2>/dev/null)" != "$droplet_daemon" ]; then
		printf '%s\n' "$droplet_daemon" >/etc/docker/daemon.json
		systemctl restart docker
	fi

	# The journal, as docs/deployment.md "Logs" sets it.
	mkdir -p /etc/systemd/journald.conf.d
	cat >/etc/systemd/journald.conf.d/agent.conf <<-'EOF'
	[Journal]
	Storage=persistent
	Compress=yes
	MaxRetentionSec=180day
	SystemMaxUse=8G
	EOF
	systemctl restart systemd-journald
fi

# gVisor's whole release folder: runsc alone stops at "sidecar gvisor_sentry not usable"
# (a known gotcha of gVisor's releases).
release="$(sed -e 's/^release-//' -e 's/\.[0-9]*$//' "$runner/runsc.version")"
if ! /usr/local/bin/runsc --version 2>/dev/null | grep -q "release-$release"; then
	work="$(mktemp -d)"
	base="https://storage.googleapis.com/gvisor/releases/release/$release/$(uname -m)"
	(
		cd "$work"
		curl -fsSLO "$base/gvisor.tar.bz2"
		curl -fsSLO "$base/gvisor.tar.bz2.sha512"
		sha512sum -c gvisor.tar.bz2.sha512
		tar -xjf gvisor.tar.bz2
		install -m 0755 runsc /usr/local/bin/runsc
		rm -rf /usr/local/bin/gvisor-bin
		cp -r gvisor-bin /usr/local/bin/gvisor-bin
	)
	rm -rf "$work"
	runner_changed=1
fi

# One file put in place from its `.next` only where its bytes differ, marking the runner changed.
put_runner_file() {
	if cmp -s "$1.next" "$1"; then
		rm -f "$1.next"
	else
		mv "$1.next" "$1"
		runner_changed=1
	fi
}

# The runner's slices, as on the runner droplet.
for slice in oi-host.slice oi-machines.slice; do
	install -m 0644 "$runner/$slice" "/etc/systemd/system/$slice.next"
	put_runner_file "/etc/systemd/system/$slice"
done

# The runner's engine: deploy/sandbox-runner/daemon.json, plus what a second engine on one host needs.
mkdir -p /etc/oi-compute /run/oi-compute
python3 - "$runner/daemon.json" /etc/oi-compute/daemon.json.next <<'EOF'
import json, sys
config = json.load(open(sys.argv[1]))
config.update({
    "hosts": ["unix:///run/oi-compute/docker.sock"],
    "exec-root": "/run/oi-compute/exec",
    "pidfile": "/run/oi-compute/docker.pid",
    "containerd-namespace": "oi-compute",
    "containerd-plugins-namespace": "oi-compute-plugins",
    "bridge": "oi-compute0",
    "iptables": False,
    "ip6tables": False,
    "icc": True,
})
json.dump(config, open(sys.argv[2], "w"), indent=2)
EOF
put_runner_file /etc/oi-compute/daemon.json
cat >/etc/systemd/system/oi-compute-docker.service.next <<'EOF'
# The runner droplet's Docker, on ultra-host beside the app's own (decision HS3).
[Unit]
Description=The runner's engine (deploy/sandbox-runner/daemon.json)
After=network-online.target containerd.service
Wants=network-online.target
Requires=containerd.service

[Service]
Type=notify
ExecStartPre=/bin/mkdir -p /run/oi-compute
ExecStartPre=/bin/sh -c 'ip link show oi-compute0 >/dev/null 2>&1 || { ip link add oi-compute0 type bridge && ip addr add 10.231.0.1/24 dev oi-compute0 && ip link set oi-compute0 up; }'
ExecStart=/usr/bin/dockerd --config-file /etc/oi-compute/daemon.json
ExecReload=/bin/kill -s HUP $MAINPID
Slice=oi-host.slice
OOMScoreAdjust=-900
Delegate=yes
KillMode=process
LimitNOFILE=infinity
LimitNPROC=infinity
TasksMax=infinity
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
put_runner_file /etc/systemd/system/oi-compute-docker.service
[ "$runner_changed" = 0 ] || systemctl daemon-reload
systemctl enable --now oi-compute-docker.service >/dev/null 2>&1
# Live restore keeps its machines running through a restart, which only something new needs.
if [ "$runner_changed" = 1 ]; then
	systemctl restart oi-compute-docker.service
	echo "runner engine: restarted for what changed"
else
	echo "runner engine: every file as it was, not restarted"
fi
# An earlier run with `bridge: none` deleted docker0; the app's engine makes it again as it starts.
# Only the droplet's half touches the app's engine.
[ "$half" = runner ] || ip link show docker0 >/dev/null 2>&1 || systemctl restart docker

# Wait for both engines.
for socket in /var/run/docker.sock /run/oi-compute/docker.sock; do
	attempt=0
	until docker -H "unix://$socket" info >/dev/null 2>&1; do
		attempt=$((attempt + 1))
		if [ "$attempt" -ge 30 ]; then
			echo "The engine at $socket did not start." >&2
			exit 1
		fi
		sleep 1
	done
done
echo "app engine: $(docker info --format '{{.ServerVersion}} {{.CgroupDriver}} cgroup v{{.CgroupVersion}} default runtime {{.DefaultRuntime}}')"
echo "runner engine: $(docker -H unix:///run/oi-compute/docker.sock info --format '{{.ServerVersion}} {{.CgroupDriver}} default runtime {{.DefaultRuntime}} logs {{.LoggingDriver}}')"
echo "gVisor: $(/usr/local/bin/runsc --version 2>/dev/null | head -n 1)"
