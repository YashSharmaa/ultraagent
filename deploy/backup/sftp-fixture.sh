#!/bin/sh
# A far host on this machine, for the drill and the tests (decision RBB2): OpenSSH's own sshd on
# loopback, as whoever runs this, with a host key and a client key made here and now, and the
# client's key held to the same upload-only line a far host is asked to use: SFTP
# alone, no shell, no forwarding, and no delete, rename or link. Nothing in ~/.ssh is read or
# written, and nothing listens anywhere but 127.0.0.1.
#
#   deploy/backup/sftp-fixture.sh start --dir <empty folder> --port <port> [--shell]
#   deploy/backup/sftp-fixture.sh stop --dir <folder>
#
# `--shell` leaves the client key a shell instead, standing in for a small server an operator
# reaches over SSH, for scripts/ship-image.sh's own proof.
#
# `start` leaves in the folder: `far/`, the far host's folder; `env`, the BACKUP_SFTP_ lines
# deploy/backup/sftp.sh reads, for `. <folder>/env`; and `sshd.pid`. `stop` stops that sshd and
# waits for its port to close.
set -eu

command=${1:-}
[ "$#" -gt 0 ] && shift
dir=""
port=""
shell=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir) dir=${2:-}; shift ;;
    --port) port=${2:-}; shift ;;
    --shell) shell=1 ;;
    *) command=usage ;;
  esac
  shift
done

case "$command" in
  start)
    case "$port" in '' | *[!0-9]*) command=usage ;; esac
    ;;
  stop) ;;
  *) command=usage ;;
esac
if [ "$command" = usage ] || [ -z "$dir" ]; then
  echo "Usage: deploy/backup/sftp-fixture.sh start --dir <empty folder> --port <port> | stop --dir <folder>" >&2
  exit 2
fi

if [ "$command" = stop ]; then
  [ -f "$dir/sshd.pid" ] || exit 0
  pid=$(cat "$dir/sshd.pid")
  kill "$pid" 2>/dev/null || true
  tries=0
  while kill -0 "$pid" 2>/dev/null && [ "$tries" -lt 50 ]; do
    sleep 0.1
    tries=$((tries + 1))
  done
  rm -f "$dir/sshd.pid"
  exit 0
fi

if [ -d "$dir" ] && [ -n "$(ls -A "$dir")" ]; then
  echo "Give the fixture an empty folder of its own with --dir." >&2
  exit 2
fi
sshd=""
for candidate in /usr/sbin/sshd /usr/local/sbin/sshd /opt/homebrew/sbin/sshd; do
  [ -x "$candidate" ] && sshd=$candidate && break
done
server=""
for candidate in /usr/libexec/sftp-server /usr/lib/openssh/sftp-server /usr/libexec/openssh/sftp-server /usr/lib/ssh/sftp-server; do
  [ -x "$candidate" ] && server=$candidate && break
done
[ -n "$sshd" ] && [ -n "$server" ] || {
  echo "OpenSSH's sshd and sftp-server are needed for the fixture." >&2
  exit 1
}
mkdir -p "$dir/far"
dir=$(cd "$dir" && pwd)
chmod 700 "$dir"
ssh-keygen -q -t ed25519 -N '' -C fixture-host -f "$dir/host_key"
ssh-keygen -q -t ed25519 -N '' -C fixture-client -f "$dir/client_key"
# The far host's line for our key, with this folder in place of theirs.
if [ "$shell" = 1 ]; then
  printf 'restrict %s\n' "$(cat "$dir/client_key.pub")" >"$dir/authorized_keys"
else
  printf 'restrict,command="%s -d %s/far -P remove,rmdir,rename,posix-rename,symlink,hardlink,setstat,fsetstat,lsetstat" %s\n' \
    "$server" "$dir" "$(cat "$dir/client_key.pub")" >"$dir/authorized_keys"
fi
chmod 600 "$dir/authorized_keys"
cat >"$dir/sshd_config" <<EOF
Port $port
ListenAddress 127.0.0.1
HostKey $dir/host_key
PidFile $dir/sshd.pid
AuthorizedKeysFile $dir/authorized_keys
UsePAM no
StrictModes no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowTcpForwarding no
AllowAgentForwarding no
X11Forwarding no
PermitTTY no
PermitUserEnvironment no
Subsystem sftp $server
EOF
printf '[127.0.0.1]:%s %s\n' "$port" "$(cut -d ' ' -f 1,2 "$dir/host_key.pub")" >"$dir/known_hosts"
"$sshd" -f "$dir/sshd_config" -E "$dir/sshd.log"
tries=0
while [ ! -s "$dir/sshd.pid" ] && [ "$tries" -lt 50 ]; do
  sleep 0.1
  tries=$((tries + 1))
done
[ -s "$dir/sshd.pid" ] || {
  echo "The fixture's sshd did not start: see $dir/sshd.log." >&2
  exit 1
}
cat >"$dir/env" <<EOF
BACKUP_SFTP_HOST=127.0.0.1
BACKUP_SFTP_PORT=$port
BACKUP_SFTP_USER=$(id -un)
BACKUP_SFTP_PATH=
BACKUP_SFTP_KEY_FILE=$dir/client_key
BACKUP_SFTP_KNOWN_HOSTS=$dir/known_hosts
export BACKUP_SFTP_HOST BACKUP_SFTP_PORT BACKUP_SFTP_USER BACKUP_SFTP_PATH BACKUP_SFTP_KEY_FILE BACKUP_SFTP_KNOWN_HOSTS
EOF
echo "A far host on 127.0.0.1:$port, upload-only, keeping $dir/far."
