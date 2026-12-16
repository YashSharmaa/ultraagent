#!/bin/sh
# The droplet path for one cell (decision DK12): the cell's own network, address, droplet, firewall
# and buckets, from an operator's machine with doctl; then the stack on the droplet over SSH, with
# compose.yaml and scripts/deploy.sh as they are. The same stack the cluster runs, on one host.
# Nothing here has been run against DigitalOcean.
#
#   deploy/droplet/provision.sh in-1 --dry-run        every step of both parts, in order; runs nothing
#   deploy/droplet/provision.sh in-1 create           once: the droplet and what it needs. Spends money
#   deploy/droplet/provision.sh in-1 runner           the cell's code runner, if the operator wants code
#                                                     jobs there. Spends money
#   deploy/droplet/provision.sh in-1 host             the stack on the droplet, over SSH
#   deploy/droplet/provision.sh in-1 <part> --dry-run one part's steps
#
# What it needs, by name, from the environment of whoever runs it, and never a key: ADMIN_ADDRESSES
# (the operator's addresses, which alone may reach SSH), DO_SSH_KEY (a key's fingerprint) and the
# operator's own Spaces key as AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY at create; CELL_ADDRESS (the
# droplet's reserved address) and CELL_REPOSITORY (the SSH address of the repository the droplet
# clones, your own fork's) for the host part. The vendors' keys go into .env on the droplet over
# SSH, from your secrets store, and nowhere else.
set -eu

case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
cd "$here/../.."
cells_dir=deploy/cells
# shellcheck source=deploy/cells/lib.sh
. "$cells_dir/lib.sh"

usage() {
  printf '%s\n' \
    "Usage: deploy/droplet/provision.sh <cell> [create|runner|host] [--dry-run]" \
    "With --dry-run and no part, both parts' steps in order. The cells: $(cells_known)." >&2
}

dry_run=0
positional=""
for argument in "$@"; do
  case "$argument" in
    --dry-run) dry_run=1 ;;
    -*)
      usage
      exit 2
      ;;
    *) positional="$positional $argument" ;;
  esac
done
# shellcheck disable=SC2086
set -- $positional
load_cell "${1:-}"
selected=${2:-}
if [ -z "$selected" ] && [ "$dry_run" = 0 ]; then
  echo "Name a part. Nothing runs without one, and create spends money." >&2
  usage
  exit 2
fi
case "$selected" in
  '' | create | runner | host) ;;
  *)
    usage
    exit 2
    ;;
esac
if [ "$selected" = runner ] && [ -z "${CELL_RUNNER_SIZE:-}" ]; then
  echo "Cell $CELL_ID names no code runner: set CELL_RUNNER_SIZE in its file first." >&2
  exit 2
fi

name="agent-$CELL_ID"
# The line the cell's .env needs, so the control plane judges every market against this cell.
if [ -n "${CELL_BACKUP_SFTP_AT_REST:-}" ]; then
  cell_backups=",\"backups\":[{\"id\":\"sftp\",\"atRest\":\"$CELL_BACKUP_SFTP_AT_REST\"}]"
else
  cell_backups=""
fi
cell_line="CONTROL_PLANE_OVERRIDES={\"cell\":{\"id\":\"$CELL_ID\",\"atRest\":\"$CELL_AT_REST\",\"metadata\":\"$CELL_AT_REST\"$cell_backups}}"

create() {
  part "create: cell $CELL_ID's droplet in $CELL_REGION and what it needs. It spends money: once, on the operator's go-ahead"
  needs ADMIN_ADDRESSES "the operator's addresses, comma separated: the only ones that may reach SSH"
  needs DO_SSH_KEY "the fingerprint of the operator's SSH key in DigitalOcean"
  ssh_from=""
  old_ifs=$IFS
  IFS=,
  for address in $ADMIN_ADDRESSES; do
    ssh_from="$ssh_from,address:$address"
  done
  IFS=$old_ifs
  step "Who is signed in to DigitalOcean (doctl auth init, with the operator's token)" \
    "doctl account get"
  step "The cell's own private network" \
    "doctl vpcs create --name $name --region $CELL_REGION --ip-range $CELL_VPC_RANGE"
  step "Its id, for what joins it" \
    "vpc_id=\$(doctl vpcs list --format ID,Name --no-header | awk '\$2 == \"$name\" { print \$1 }')"
  step "An address that outlives the droplet, so a rebuild keeps the DNS record (free while assigned)" \
    "address=\$(doctl compute reserved-ip create --region $CELL_REGION --format IP --no-header)"
  step "The droplet: $CELL_DROPLET_SIZE, Ubuntu 24.04, first boot from deploy/droplet/user-data.yaml, which holds no secret" \
    "droplet_id=\$(doctl compute droplet create $name --region $CELL_REGION --size $CELL_DROPLET_SIZE --image ubuntu-24-04-x64 --vpc-uuid \"\$vpc_id\" --ssh-keys \"$DO_SSH_KEY\" --user-data-file deploy/droplet/user-data.yaml --tag-names $name,$name-app --wait --format ID --no-header)"
  step "The address, on the droplet" \
    "doctl compute reserved-ip-action assign \"\$address\" \"\$droplet_id\""
  step "Its firewall: 80 and 443 from anywhere (443 over UDP too, for HTTP/3), SSH from the operator's addresses alone" \
    "doctl compute firewall create --name $name-app --tag-names $name-app --inbound-rules \"protocol:tcp,ports:80,address:0.0.0.0/0,address:::/0 protocol:tcp,ports:443,address:0.0.0.0/0,address:::/0 protocol:udp,ports:443,address:0.0.0.0/0,address:::/0 protocol:tcp,ports:22$ssh_from\" --outbound-rules \"protocol:tcp,ports:all,address:0.0.0.0/0,address:::/0 protocol:udp,ports:all,address:0.0.0.0/0,address:::/0 protocol:icmp,address:0.0.0.0/0,address:::/0\""
  # The files bucket expires each prefix the app writes and never held/, a legal hold's copies (F7).
  step "Bucket $CELL_FILES_BUCKET in $CELL_REGION, private, each file deleted after 7 days, apart from a legal hold's copies under held/" \
    "aws s3api create-bucket --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $CELL_FILES_BUCKET && aws s3api put-bucket-lifecycle-configuration --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $CELL_FILES_BUCKET --lifecycle-configuration '$(lifecycle_json 7 "$files_bucket_prefixes")'"
  # One bucket:days pair today, written as the cluster's list is, which tests/deploy reads.
  # shellcheck disable=SC2066
  for bucket in "$CELL_BACKUP_BUCKET:7"; do
    bucket_name=${bucket%%:*}
    days=${bucket##*:}
    step "Bucket $bucket_name in $CELL_REGION, private, each object deleted after $days days" \
      "aws s3api create-bucket --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $bucket_name && aws s3api put-bucket-lifecycle-configuration --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $bucket_name --lifecycle-configuration '$(lifecycle_json "$days")'"
  done
  by_hand "In the DigitalOcean console, one Spaces key per bucket, read and write on that bucket alone; each is shown once. Into your secrets store, by name: BLOB_S3_ACCESS_KEY_ID and BLOB_S3_SECRET_ACCESS_KEY ($CELL_FILES_BUCKET, with BLOB_S3_ENDPOINT=https://$CELL_SPACES_ENDPOINT, BLOB_S3_BUCKET=$CELL_FILES_BUCKET and BLOB_S3_REGION=$CELL_REGION), and BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY ($CELL_BACKUP_BUCKET)."
  by_hand "A backup passphrase into your secrets store as BACKUP_PASSPHRASE (openssl rand -base64 32): without it no backup of this cell can be read."
  by_hand "At the DNS host: an A record for the cell's name (app.<domain>, and files.<domain> if made things get their own host) to the reserved address, DNS only, never proxied (docs/deployment.md, \"The ingress\")."
}

runner() {
  part "runner: cell $CELL_ID's code runner, a $CELL_RUNNER_SIZE droplet in its network. It spends money: only on the operator's go-ahead, and only if they want code jobs in this cell"
  needs ADMIN_ADDRESSES "the operator's addresses, comma separated: the only ones that may reach SSH"
  needs DO_SSH_KEY "the fingerprint of the operator's SSH key in DigitalOcean"
  ssh_from=""
  old_ifs=$IFS
  IFS=,
  for address in $ADMIN_ADDRESSES; do
    ssh_from="$ssh_from,address:$address"
  done
  IFS=$old_ifs
  step "The cell's network's id" \
    "vpc_id=\$(doctl vpcs list --format ID,Name --no-header | awk '\$2 == \"$name\" { print \$1 }')"
  step "The code runner: a $CELL_RUNNER_SIZE droplet in the cell's network, first boot from deploy/sandbox-runner/user-data.yaml" \
    "doctl compute droplet create $name-runner --region $CELL_REGION --size $CELL_RUNNER_SIZE --image ubuntu-24-04-x64 --vpc-uuid \"\$vpc_id\" --ssh-keys \"$DO_SSH_KEY\" --user-data-file deploy/sandbox-runner/user-data.yaml --tag-names $name,$name-runner --wait"
  step "Its firewall: the compute service's port from the cell's network alone, and SSH from the operator's addresses" \
    "doctl compute firewall create --name $name-runner --tag-names $name-runner --inbound-rules \"protocol:tcp,ports:3300,address:$CELL_VPC_RANGE protocol:tcp,ports:22$ssh_from\" --outbound-rules \"protocol:tcp,ports:all,address:0.0.0.0/0 protocol:udp,ports:53,address:0.0.0.0/0\""
  by_hand "Bring the runner up as deploy/sandbox-runner/README.md says (cell_v4 holds $CELL_VPC_RANGE). Then COMPUTE_POD_URL=http://<its private address>:3300 and COMPUTE_POD_SECRET in the cell droplet's .env."
}

host() {
  part "host: the stack on cell $CELL_ID's droplet, over SSH, with scripts/deploy.sh"
  needs CELL_ADDRESS "the droplet's reserved address, from the create part"
  needs CELL_REPOSITORY "the SSH address of the repository the droplet clones, your own, such as git@github.com:<you>/ultraagent.git"
  remote="ssh root@$CELL_ADDRESS"
  step "The first boot has finished: Docker, the journal's 180 days, no core files" \
    "$remote cloud-init status --wait"
  by_hand "If the repository is private, give the droplet read access first, with a deploy key that can only read (GitHub, the repository's settings), never a person's own key."
  # GitHub's host key is taken on first contact (accept-new), never asked for, and a deploy key
  # GitHub does not know stops the script here, by name (`ssh -T` exits 1 once GitHub answers it).
  step "GitHub answers the droplet's deploy key" \
    "$remote 'ssh -T -o StrictHostKeyChecking=accept-new git@github.com; test \$? -eq 1'"
  step "The repository, at /opt/agent" \
    "$remote 'test -d /opt/agent/.git || GIT_SSH_COMMAND=\"ssh -o StrictHostKeyChecking=accept-new\" git clone $CELL_REPOSITORY /opt/agent'"
  step "What the first run will do, printed and run nothing" \
    "$remote 'cd /opt/agent && ./scripts/deploy.sh --dry-run'"
  step "The first run: .env with the deployment's own keys, then it stops for PUBLIC_HOST" \
    "$remote 'cd /opt/agent && { ./scripts/deploy.sh || true; }'"
  by_hand "Fill /opt/agent/.env over SSH from your secrets store, never through a chat: PUBLIC_HOST, the vendors' keys, the bucket keys and BACKUP_PASSPHRASE; the lines \`pnpm stress:limits --memory 16g --cpus 8\` prints in your own checkout, which size every service for this host; and this cell's line: $cell_line. Keep a copy of .env offline."
  step "The stack: build, Postgres, migrations, the preflight (which checks this droplet's region against the cell), everything else, health, and the check from outside" \
    "$remote 'cd /opt/agent && ./scripts/deploy.sh'"
  step "The nightly backup, at 04:41 UTC" \
    "$remote 'install -m 0644 /opt/agent/deploy/backup/oi-backup@.service /opt/agent/deploy/backup/oi-backup@.timer /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now oi-backup@$CELL_ID.timer'"
  step "One backup now, to see it reach the bucket: the unit fails unless the bucket lists both files" \
    "$remote 'systemctl start oi-backup@$CELL_ID.service && systemctl --no-pager --lines=5 status oi-backup@$CELL_ID.service'"
  step "The channels: the cell's own Telegram bot and Linq line" \
    "$remote 'cd /opt/agent && ./scripts/deploy.sh webhooks'"
}

if [ "$dry_run" = 1 ]; then
  echo "A dry run of cell $CELL_ID on a droplet ($CELL_REGION, data at rest in $CELL_AT_REST): every step it would take, in order. Nothing runs, nothing is written, nothing is sent."
fi
case "$selected" in
  '')
    create
    if [ -n "${CELL_RUNNER_SIZE:-}" ]; then runner; fi
    host
    ;;
  create) create ;;
  runner) runner ;;
  host) host ;;
esac
if [ "$dry_run" = 1 ]; then
  echo
  echo "$step_count steps. Nothing ran."
fi
