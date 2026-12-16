#!/bin/sh
# The droplet edge, once, on the droplet (decision RH2): Caddy holds TLS for t.<domain> and reaches
# a developer's machine over WireGuard, so that machine's links open on any phone with our own
# certificate, the vault included, and browsing still leaves from the machine's home address.
#
# Before this: a small droplet (Ubuntu 24.04, $6 in BLR1), an SSH key, and a DNS-only A record for
# t.<domain> pointing at it. On the machine first: `sh deploy/edge/mac.sh keys`, which prints its
# WireGuard public key. Then, as root on the droplet, from a copy of this folder:
#
#   sh setup.sh --host t.example.com --mac-key <the machine's public key>
#
# It installs Caddy and WireGuard from their own packages, makes the droplet's WireGuard key (which
# never leaves the droplet), opens ports 22, 80, 443 and 51820/udp and nothing else, installs this
# folder's Caddyfile, and prints the droplet's public key for `sh deploy/edge/mac.sh config`.
# Running it again keeps the droplet's key and rewrites the rest.
#
#   --mac-address 10.88.0.2   the machine's WireGuard address    --port 4319   its ingress port
set -eu

host=""
mac_key=""
mac_address="10.88.0.2"
edge_address="10.88.0.1"
port="4319"
while [ $# -gt 0 ]; do
	case "$1" in
	--host) host="$2"; shift 2 ;;
	--mac-key) mac_key="$2"; shift 2 ;;
	--mac-address) mac_address="$2"; shift 2 ;;
	--port) port="$2"; shift 2 ;;
	*) echo "Unknown: $1" >&2; exit 2 ;;
	esac
done

if [ "$(id -u)" -ne 0 ]; then echo "Run this as root on the droplet." >&2; exit 2; fi
case "$host" in
*.*) ;;
*) echo "--host takes the public name, such as t.example.com." >&2; exit 2 ;;
esac
case "$host" in
*/* | *:*) echo "--host is a name only, with no scheme, port or path." >&2; exit 2 ;;
esac
if ! printf '%s' "$mac_key" | grep -Eq '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$'; then
	echo "--mac-key takes the machine's WireGuard public key, from sh deploy/edge/mac.sh keys." >&2
	exit 2
fi
case "$mac_address" in
10.*.*.* | 192.168.*.* | 172.1[6-9].*.* | 172.2[0-9].*.* | 172.3[01].*.*) ;;
*) echo "--mac-address is a private address, such as 10.88.0.2." >&2; exit 2 ;;
esac

here="$(cd "$(dirname "$0")" && pwd)"

echo "Installing WireGuard, the firewall and Caddy..."
apt-get update -q
apt-get install -y -q wireguard-tools ufw debian-keyring debian-archive-keyring apt-transport-https curl gpg
if ! command -v caddy >/dev/null 2>&1; then
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' >/etc/apt/sources.list.d/caddy-stable.list
	apt-get update -q
	apt-get install -y -q caddy
fi

echo "WireGuard, with a key that stays here..."
umask 077
mkdir -p /etc/wireguard
if [ ! -s /etc/wireguard/edge.key ]; then wg genkey >/etc/wireguard/edge.key; fi
edge_public="$(wg pubkey </etc/wireguard/edge.key)"
cat >/etc/wireguard/wg0.conf <<CONF
[Interface]
Address = ${edge_address}/24
ListenPort = 51820
PostUp = wg set %i private-key /etc/wireguard/edge.key

[Peer]
# The development machine. It dials in from behind its router and keeps the way open.
PublicKey = ${mac_key}
AllowedIPs = ${mac_address}/32
CONF
umask 022
systemctl enable --now wg-quick@wg0
systemctl restart wg-quick@wg0

echo "The firewall: SSH, the web and WireGuard, nothing else..."
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw allow 51820/udp
ufw --force enable

echo "Caddy, for ${host}..."
install -m 0644 "${here}/Caddyfile" /etc/caddy/Caddyfile
mkdir -p /etc/systemd/system/caddy.service.d
cat >/etc/systemd/system/caddy.service.d/edge.conf <<CONF
[Service]
Environment=EDGE_HOST=${host}
Environment=MAC_INGRESS=${mac_address}:${port}
CONF
systemctl daemon-reload
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl enable caddy
systemctl restart caddy

public_ip="$(curl -4 -s --max-time 5 https://ifconfig.me || true)"
[ -n "$public_ip" ] || public_ip="<the droplet address>"
echo
echo "Done. On the development machine, run:"
echo "  sh deploy/edge/mac.sh config --droplet ${public_ip} --droplet-key ${edge_public}"
echo "then bring the tunnel up as it says, and start the bot with:"
echo "  pnpm dev:telegram:tunnel --via edge --hostname ${host} --listen ${mac_address}"
echo "Check it from anywhere with: pnpm ctl doctor --public-url https://${host}"
