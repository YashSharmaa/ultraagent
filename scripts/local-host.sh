#!/bin/sh
# The hosting rehearsal, from this machine (B1-STACK; decisions HS1 to HS10). The whole stack runs
# in a Linux VM of its own, `ultra-host`, the way it would run on a droplet: Ubuntu's own Docker
# packages, as a droplet's first boot installs them (HX201), `scripts/deploy.sh` unchanged, every
# service in compose.yaml, plus the runner and the OpenTelemetry Collector, on made-up keys and made-up vendors.
#
#   sh scripts/local-host.sh up             the one command: make ultra-host if it is missing, start
#                                           it, copy this tree in as a new release, set the VM up as
#                                           a droplet, and start the stack until every service is
#                                           healthy (deploy/local-host/stack.sh up)
#   sh scripts/local-host.sh conversation   one made-up person through a reply, a job, a page look
#                                           and "forget everything about me", each checked on the
#                                           stack's own records
#   sh scripts/local-host.sh soak [args]    the soak against the stack (`stress-run --stack --soak`)
#   sh scripts/local-host.sh battery [args] the battery against the stack, with `stress-run` args
#   sh scripts/local-host.sh restarts       the battery while every service restarts in turn
#   sh scripts/local-host.sh slo [since]    `pnpm ctl slo` on the stack's own database
#   sh scripts/local-host.sh health         every service's health, the migrations and both engines
#   sh scripts/local-host.sh fetch <dir>    copy the rehearsal's reports out of the VM
#   sh scripts/local-host.sh stop           stop ultra-host, keeping its disk
#   sh scripts/local-host.sh destroy        delete ultra-host and everything in it
#
# Nothing here reads this shell's environment into the VM: every call runs under `env -i`, the VM
# shares no folder with the host machine, and it cannot reach the host's own loopback services
# (deploy/local-host/lima.yaml). It never touches a Podman machine.
set -eu

here="$(cd "$(dirname "$0")/.." && pwd)"
name=ultra-host

lima() {
	env -i PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin HOME="$HOME" USER="${USER:-$(id -un)}" limactl "$@"
}

inside() {
	lima shell --workdir / "$name" "$@"
}

stack() {
	inside sudo sh /opt/agent/current/deploy/local-host/stack.sh "$@"
}

state() {
	lima list --format '{{.Status}}' "$name" 2>/dev/null || true
}

ensure_vm() {
	command -v limactl >/dev/null 2>&1 || {
		echo "Lima is not installed: brew install lima (Apache-2.0)." >&2
		exit 1
	}
	case "$(state)" in
	Running) ;;
	Stopped) lima start --tty=false "$name" ;;
	*)
		lima create --name "$name" --tty=false "$here/deploy/local-host/lima.yaml"
		lima start --tty=false "$name"
		;;
	esac
}

# This tree as git would hand it to a droplet: tracked and new files, nothing git ignores (no
# .env.local, no node_modules, no build output), and no macOS metadata files, which a Linux build
# reads as source (`._*`, decision HS2). LOCAL_HOST_TAR names a tarball made elsewhere instead.
send_tree() {
	stamp="$(date +%Y%m%d%H%M%S)"
	work="$(mktemp -d)"
	if [ -n "${LOCAL_HOST_TAR:-}" ]; then
		cp "$LOCAL_HOST_TAR" "$work/tree.tar"
	else
		(
			cd "$here"
			git ls-files -co --exclude-standard -z --deduplicate |
				xargs -0 sh -c 'for f; do [ -f "$f" ] && printf "%s\0" "$f"; done' sh |
				COPYFILE_DISABLE=1 xargs -0 tar --no-mac-metadata --no-xattrs -cf "$work/tree.tar"
		)
	fi
	lima copy "$work/tree.tar" "$name:/tmp/tree-$stamp.tar"
	inside sudo mkdir -p "/opt/agent/releases/$stamp"
	inside sudo tar -xf "/tmp/tree-$stamp.tar" -C "/opt/agent/releases/$stamp"
	inside sudo ln -sfn "/opt/agent/releases/$stamp" /opt/agent/current
	echo "release $stamp"
}

case "${1:-}" in
up)
	ensure_vm
	send_tree
	inside sudo sh /opt/agent/current/deploy/local-host/provision.sh /opt/agent/current
	stack up
	;;
conversation)
	stack harness --conversation
	;;
soak)
	shift
	stack harness --soak "$@"
	;;
battery)
	shift
	stack harness --mix battery "$@"
	;;
restarts)
	shift
	# The battery for long enough that every service restarts with jobs in flight, and the
	# restarts themselves, side by side.
	stack harness --mix battery --users 10 --minutes 22 "$@" &
	run=$!
	sleep 90
	stack restart-each
	wait "$run"
	;;
slo)
	stack slo "${2:-2h}"
	;;
health)
	stack health
	;;
fetch)
	mkdir -p "${2:?fetch takes a folder}"
	lima copy -r "$name:/opt/agent/shared/out" "$2"
	;;
stop)
	lima stop "$name"
	;;
destroy)
	lima delete --force "$name"
	;;
*)
	echo "Usage: sh scripts/local-host.sh up | conversation | soak | battery | restarts | slo | health | fetch <dir> | stop | destroy" >&2
	exit 2
	;;
esac
