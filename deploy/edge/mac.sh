#!/bin/sh
# The development machine's half of the droplet edge (decision RH2), here a macOS one: a WireGuard
# key that never leaves this machine, and the tunnel to the droplet, over which the droplet's Caddy
# reaches this machine's ingress. Needs `brew install wireguard-tools` (wg and wg-quick).
#
#   sh deploy/edge/mac.sh keys
#       makes this machine's key, once, in ~/.config/agent-edge, and prints its public key for the
#       droplet's `sh setup.sh --mac-key`
#   sh deploy/edge/mac.sh config --droplet <address> --droplet-key <key> [--address 10.88.0.2]
#       writes ~/.config/agent-edge/agent-edge.conf, which `sudo wg-quick up` brings up
#
# The private key stays in that folder, readable by you alone, and is never printed.
set -eu

folder="${HOME}/.config/agent-edge"
command="${1:-}"
[ $# -gt 0 ] && shift

if ! command -v wg >/dev/null 2>&1; then
	echo "Install WireGuard's tools first: brew install wireguard-tools" >&2
	exit 2
fi

umask 077
mkdir -p "$folder"

case "$command" in
keys)
	if [ ! -s "$folder/mac.key" ]; then wg genkey >"$folder/mac.key"; fi
	echo "This machine's WireGuard public key, for the droplet's setup.sh --mac-key:"
	wg pubkey <"$folder/mac.key"
	;;
config)
	droplet=""
	droplet_key=""
	address="10.88.0.2"
	while [ $# -gt 0 ]; do
		case "$1" in
		--droplet) droplet="$2"; shift 2 ;;
		--droplet-key) droplet_key="$2"; shift 2 ;;
		--address) address="$2"; shift 2 ;;
		*) echo "Unknown: $1" >&2; exit 2 ;;
		esac
	done
	if [ ! -s "$folder/mac.key" ]; then echo "Run sh deploy/edge/mac.sh keys first." >&2; exit 2; fi
	if [ -z "$droplet" ] || ! printf '%s' "$droplet_key" | grep -Eq '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$'; then
		echo "config takes --droplet <the droplet's address> and --droplet-key <the key setup.sh printed>." >&2
		exit 2
	fi
	cat >"$folder/agent-edge.conf" <<CONF
[Interface]
Address = ${address}/32
PostUp = wg set %i private-key ${folder}/mac.key

[Peer]
# The droplet edge. Only its own WireGuard address is reached through this tunnel.
PublicKey = ${droplet_key}
Endpoint = ${droplet}:51820
AllowedIPs = 10.88.0.1/32
PersistentKeepalive = 25
CONF
	echo "Written: $folder/agent-edge.conf"
	echo "Bring it up with:   sudo wg-quick up $folder/agent-edge.conf"
	echo "and down with:      sudo wg-quick down $folder/agent-edge.conf"
	echo "Then: pnpm dev:telegram:tunnel --via edge --hostname t.<domain> --listen ${address}"
	;;
*)
	echo "sh deploy/edge/mac.sh keys | config --droplet <address> --droplet-key <key>" >&2
	exit 2
	;;
esac
