#!/bin/sh
# The sealed backups' second home: a folder on a host someone else runs, reached over SFTP with a
# key that host keeps upload-only (decision RBB1). Nothing here can seal or unseal: it copies files
# rclone's `crypt` has already sealed, refuses any file that is not, and never holds the passphrase.
#
#   deploy/backup/sftp.sh put <folder>    each sealed file in the folder, copied, then read back and
#                                         checked by size and SHA-256, then the window checked
#   deploy/backup/sftp.sh check           the far folder's listing: nothing older than the window,
#                                         and nothing in it that is not one of our copies
#   deploy/backup/sftp.sh get <folder>    the newest copy's two files, and the newest list of
#                                         deletions beside them, down, for a restore
#   deploy/backup/sftp.sh sealed <file>…  exit 0 only if every file is sealed
#
# Where, by name, from the environment (deploy/backup/backup.sh reads them from .env): the host
# BACKUP_SFTP_HOST, its port BACKUP_SFTP_PORT (22), the login BACKUP_SFTP_USER, the folder
# BACKUP_SFTP_PATH (the login's starting folder when empty), the private key's file
# BACKUP_SFTP_KEY_FILE, and a known_hosts file holding the host's own key, BACKUP_SFTP_KNOWN_HOSTS:
# a host whose key is not in it is refused, never learnt. With BACKUP_PASSPHRASE or rclone's
# password in its environment it refuses to run, so the key cannot travel with the copies.
#
# The window: a copy is kept 7 days (the retention schedule's `backups` row: "7 days and 30 at
# most"). An upload-only key cannot delete, so the far host prunes with one cron line of its own,
# and every run here fails if the listing holds a copy older
# than the window and the cron's own hour of slack, which is how a far host that stopped pruning,
# or keeps everything, is noticed.
set -eu

window_days=7
grace_hours=2

say() { printf '%s\n' "$*"; }
fail() {
  printf 'sftp target: %s\n' "$*" >&2
  exit 1
}

hash_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

size_of() { wc -c <"$1" | tr -d ' '; }

# What rclone's crypt writes, with file names left plain: `<name>.bin`, opening with the 8 bytes
# "RCLONE\0\0" and a 24-byte nonce, then 64 KiB blocks each sealed into 64 KiB and 16 bytes, so a
# sealed file's length is one only crypt can produce. A file that passes all of that and still
# compresses is plain text behind a forged header, and is refused too.
sealed_problem() {
  file=$1
  name=${file##*/}
  if [ -L "$file" ] || [ ! -f "$file" ]; then
    printf '%s is not a plain file' "$name"
    return
  fi
  case "$name" in
    *.bin) ;;
    *)
      printf "%s is not named as rclone's crypt names a sealed file (.bin)" "$name"
      return
      ;;
  esac
  magic=$(head -c 8 "$file" | od -An -tx1 | tr -d ' \n')
  if [ "$magic" != "52434c4f4e450000" ]; then
    printf "%s does not open with rclone crypt's header" "$name"
    return
  fi
  size=$(size_of "$file")
  if [ "$size" -lt 32 ]; then
    printf '%s is shorter than a sealed header' "$name"
    return
  fi
  rest=$(((size - 32) % 65552))
  if [ "$rest" -gt 0 ] && [ "$rest" -le 16 ]; then
    printf '%s is %s bytes, a length sealing cannot make' "$name" "$size"
    return
  fi
  sample=$((size - 32))
  [ "$sample" -gt 262144 ] && sample=262144
  if [ "$sample" -ge 1024 ]; then
    packed=$(tail -c +33 "$file" | head -c "$sample" | gzip -9 -c | wc -c | tr -d ' ')
    if [ $((packed * 100)) -lt $((sample * 99)) ]; then
      printf '%s compresses (%s bytes to %s), so it is not sealed' "$name" "$sample" "$packed"
      return
    fi
  fi
}

# One of our copies' names, and the stamp in it: the database (`agent-`), its roles (`roles-`) or the
# list of deletions kept outside it (`erasures-`, decision RBA5), and the UTC time it was taken.
stamp_of() {
  case "$1" in
    agent-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.dump.bin | \
      roles-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.sql.bin | \
      erasures-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.jsonl.bin)
      stamp=${1#*-}
      printf '%s' "${stamp%%Z.*}"
      ;;
    *) return 1 ;;
  esac
}

command=${1:-}
[ "$#" -gt 0 ] && shift

if [ "$command" = sealed ]; then
  [ "$#" -gt 0 ] || fail "name the files to check."
  for file in "$@"; do
    problem=$(sealed_problem "$file")
    [ -z "$problem" ] || fail "refused: $problem."
  done
  say "sealed: $# files"
  exit 0
fi

case "$command" in
  put | get)
    [ "$#" -eq 1 ] || fail "usage: deploy/backup/sftp.sh $command <folder>"
    ;;
  check) [ "$#" -eq 0 ] || fail "usage: deploy/backup/sftp.sh check" ;;
  *)
    echo "Usage: deploy/backup/sftp.sh put <folder> | check | get <folder> | sealed <file>..." >&2
    exit 2
    ;;
esac

# The key never travels with the copies: refuse to run beside it.
for name in BACKUP_PASSPHRASE RCLONE_CONFIG_SEALED_PASSWORD RCLONE_CONFIG_PASS; do
  eval "value=\${$name:-}"
  [ -z "$value" ] || fail "$name is in this process's environment. The passphrase stays on the cell: run this with only the BACKUP_SFTP_ names."
done

host=${BACKUP_SFTP_HOST:-}
port=${BACKUP_SFTP_PORT:-22}
user=${BACKUP_SFTP_USER:-}
path=${BACKUP_SFTP_PATH:-}
key=${BACKUP_SFTP_KEY_FILE:-}
known=${BACKUP_SFTP_KNOWN_HOSTS:-}
[ -n "$host" ] && [ -n "$user" ] && [ -n "$key" ] && [ -n "$known" ] ||
  fail "set BACKUP_SFTP_HOST, BACKUP_SFTP_USER, BACKUP_SFTP_KEY_FILE and BACKUP_SFTP_KNOWN_HOSTS."
[ -f "$key" ] || fail "BACKUP_SFTP_KEY_FILE names no file."
[ -s "$known" ] || fail "BACKUP_SFTP_KNOWN_HOSTS is empty: put the host's own key there, checked with whoever runs it."
case "$port" in '' | *[!0-9]*) fail "BACKUP_SFTP_PORT is not a port." ;; esac

scratch=$(mktemp -d)
chmod 700 "$scratch"
trap 'rm -rf "$scratch"' EXIT

# One SFTP session running a batch of commands from a file; the first that fails stops it. No user
# config is read, so nothing from this machine's environment is sent along (SendEnv) and no other
# key is offered.
session() {
  sftp -q -F /dev/null -b "$1" -P "$port" \
    -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile="$key" \
    -o UserKnownHostsFile="$known" -o GlobalKnownHostsFile=/dev/null \
    -o StrictHostKeyChecking=yes -o ConnectTimeout=20 \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=4 \
    "$user@$host"
}

# A batch that starts in our folder.
batch() {
  : >"$scratch/batch"
  if [ -n "$path" ]; then
    printf 'cd "%s"\n' "$path" >>"$scratch/batch"
  fi
  for line in "$@"; do
    printf '%s\n' "$line" >>"$scratch/batch"
  done
}

# The far folder's listing as `<size> <name>` lines, one per entry, directories as `dir <name>`.
listing() {
  batch "ls -ln"
  session "$scratch/batch" >"$scratch/listing.raw" 2>"$scratch/listing.err" ||
    fail "could not list the far folder: $(tr '\n' ' ' <"$scratch/listing.err")"
  awk '/^sftp>/ { next } /^-/ { print $5, $9; next } /^[dlcbps]/ { print "dir", $9 }' \
    "$scratch/listing.raw" >"$scratch/listing"
}

# Seconds since 1970 of a stamp `YYYYmmddTHHMMSS`, in awk alone (GNU and BSD date differ here).
age_check() {
  now=$(date -u +%s)
  awk -v now="$now" -v limit=$((window_days * 86400 + grace_hours * 3600)) '
    function days(y, m, d) {
      y -= (m <= 2); era = int(y / 400); yoe = y - era * 400
      doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
      doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
      return era * 146097 + doe - 719468
    }
    {
      name = $2
      if ($1 == "dir" || name !~ /^(agent-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.dump|roles-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.sql|erasures-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.jsonl)\.bin$/) {
        print "stranger " name; next
      }
      s = substr(name, index(name, "-") + 1, 15)
      t = days(substr(s, 1, 4) + 0, substr(s, 5, 2) + 0, substr(s, 7, 2) + 0) * 86400 \
        + substr(s, 10, 2) * 3600 + substr(s, 12, 2) * 60 + substr(s, 14, 2)
      age = now - t
      if (age > limit) print "old " name " " int(age / 3600)
      else print "kept " name " " int(age / 3600)
    }' "$scratch/listing"
}

window() {
  age_check >"$scratch/ages"
  strangers=$(awk '$1 == "stranger" { printf "%s%s", sep, $2; sep = ", " }' "$scratch/ages")
  old=$(awk '$1 == "old" { printf "%s%s (%s hours old)", sep, $2, $3; sep = ", " }' "$scratch/ages")
  kept=$(grep -c '^kept ' "$scratch/ages" || true)
  if [ -n "$strangers" ]; then
    fail "the far folder holds what is not one of our copies: $strangers. It must be a folder of its own."
  fi
  if [ -n "$old" ]; then
    fail "the far folder still lists copies older than the ${window_days}-day window: $old. The far host's prune is not running, or it keeps copies: fix it with whoever runs it."
  fi
  say "window: $kept copies listed, none older than $window_days days"
}

case "$command" in
  check)
    listing
    window
    ;;

  put)
    folder=$1
    [ -d "$folder" ] || fail "$folder is not a folder."
    : >"$scratch/files"
    for file in "$folder"/* "$folder"/.[!.]*; do
      [ -e "$file" ] || [ -L "$file" ] || continue
      problem=$(sealed_problem "$file")
      [ -z "$problem" ] || fail "refused, and nothing was copied: $problem."
      stamp_of "${file##*/}" >/dev/null || fail "refused, and nothing was copied: ${file##*/} is not named as one of our copies."
      printf '%s\n' "$file" >>"$scratch/files"
    done
    count=$(wc -l <"$scratch/files" | tr -d ' ')
    [ "$count" -gt 0 ] || fail "$folder holds nothing to copy."
    listing
    while IFS= read -r file; do
      name=${file##*/}
      if awk -v n="$name" '$2 == n { found = 1 } END { exit !found }' "$scratch/listing"; then
        fail "$name is already there, and a copy is never written over."
      fi
    done <"$scratch/files"
    set --
    while IFS= read -r file; do
      set -- "$@" "put \"$file\" \"${file##*/}\""
    done <"$scratch/files"
    batch "$@"
    session "$scratch/batch" >/dev/null 2>"$scratch/put.err" ||
      fail "the copy failed: $(tr '\n' ' ' <"$scratch/put.err")"
    # What arrived: its size in the listing, then its bytes read back and hashed.
    listing
    mkdir "$scratch/back"
    set --
    bytes=0
    while IFS= read -r file; do
      name=${file##*/}
      want=$(size_of "$file")
      got=$(awk -v n="$name" '$2 == n { print $1 }' "$scratch/listing")
      [ "$got" = "$want" ] || fail "$name arrived as ${got:-nothing}, not $want bytes."
      bytes=$((bytes + want))
      set -- "$@" "get \"$name\" \"$scratch/back/$name\""
    done <"$scratch/files"
    batch "$@"
    session "$scratch/batch" >/dev/null 2>"$scratch/get.err" ||
      fail "could not read the copies back to check them: $(tr '\n' ' ' <"$scratch/get.err")"
    while IFS= read -r file; do
      name=${file##*/}
      [ "$(hash_of "$file")" = "$(hash_of "$scratch/back/$name")" ] ||
        fail "$name arrived with other bytes than were sent."
    done <"$scratch/files"
    say "copied: $count sealed files, $bytes bytes, each checked by size and SHA-256 on arrival"
    window
    ;;

  get)
    folder=$1
    mkdir -p "$folder"
    listing
    newest=$(awk '$2 ~ /^agent-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.dump\.bin$/ { print $2 }' "$scratch/listing" | sort | tail -n 1)
    [ -n "$newest" ] || fail "the far folder holds no copy of the database."
    stamp=$(stamp_of "$newest")
    roles="roles-${stamp}Z.sql.bin"
    awk -v n="$roles" '$2 == n { found = 1 } END { exit !found }' "$scratch/listing" ||
      fail "the newest copy, $stamp, has no roles file beside it."
    # The newest list of deletions too, which is what a replay after this restore reads (RBA5).
    erasures=$(awk '$2 ~ /^erasures-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.jsonl\.bin$/ { print $2 }' "$scratch/listing" | sort | tail -n 1)
    names="$newest $roles${erasures:+ $erasures}"
    batch
    count=0
    for name in $names; do
      printf 'get "%s" "%s"\n' "$name" "$folder/$name" >>"$scratch/batch"
      count=$((count + 1))
    done
    session "$scratch/batch" >/dev/null 2>"$scratch/get.err" ||
      fail "could not fetch the newest copy: $(tr '\n' ' ' <"$scratch/get.err")"
    for name in $names; do
      want=$(awk -v n="$name" '$2 == n { print $1 }' "$scratch/listing")
      [ "$(size_of "$folder/$name")" = "$want" ] || fail "$name came down short."
      problem=$(sealed_problem "$folder/$name")
      [ -z "$problem" ] || fail "what came down is not sealed: $problem."
    done
    say "fetched: the copy of ${stamp}Z, $count sealed files${erasures:+, the newest list of deletions among them}"
    ;;
esac
