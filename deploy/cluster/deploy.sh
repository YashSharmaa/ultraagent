#!/bin/sh
# One cell on DigitalOcean Kubernetes, from an operator's machine (decision DK11). The cluster's way of
# doing what `scripts/deploy.sh` does on a droplet. Nothing here has been run against DigitalOcean.
#
#   deploy/cluster/deploy.sh in-1 --dry-run                     every part's steps, in order; runs nothing
#   deploy/cluster/deploy.sh in-1 create                        once: network, cluster, registry, sealing
#                                                               and buckets. Spends money
#   deploy/cluster/deploy.sh in-1 runner                        the cell's code runner, if the operator wants
#                                                               code jobs there. Spends money
#   deploy/cluster/deploy.sh in-1 secrets --env-file <file>     the cell's keys, sealed for its cluster
#   deploy/cluster/deploy.sh in-1 release                       image, backup, migrations, preflight,
#                                                               servers, and the check from outside
#   deploy/cluster/deploy.sh in-1 webhooks --env-file <file>    the cell's channels pointed at it
#   deploy/cluster/deploy.sh in-1 <part> --dry-run              one part's steps
#
# What it needs, by name, from the environment of whoever runs it, and never a key: DOCR_REGISTRY
# (the registry's name) and PUBLIC_HOST at release, with PUBLIC_FILES_HOST, PUBLIC_FILES_ORIGIN and
# COMPUTE_POD_URL if the cell has them; ADMIN_ADDRESSES (who may reach the cluster's API),
# DO_SSH_KEY (a key's fingerprint, for the runner) and the operator's own Spaces key as
# AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY at create. Keys go from the cell's env file, kept
# offline, through pipes into kubeseal, and are never printed or written in the clear.
#
# Every kubectl call names the cell's own context, never the current one, and the cluster's region is
# checked against the cell's before anything is applied: DOKS keeps pods from the metadata service, so
# the preflight cannot check it from inside (decision DK9).
set -eu

# The repository's root, found without calling a program, so a dry run calls none.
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
    "Usage: deploy/cluster/deploy.sh <cell> [create|runner|secrets|release|webhooks] [--env-file <file>] [--dry-run]" \
    "With --dry-run and no part, every part's steps in order. The cells: $(cells_known)." >&2
}

dry_run=0
env_file=""
positional=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --env-file)
      env_file=${2:-}
      [ "$#" -gt 1 ] && shift
      ;;
    --env-file=*) env_file=${1#--env-file=} ;;
    -*)
      usage
      exit 2
      ;;
    *) positional="$positional $1" ;;
  esac
  shift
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
  '' | create | runner | secrets | release | webhooks) ;;
  *)
    usage
    exit 2
    ;;
esac
if [ "$selected" = runner ] && [ -z "${CELL_RUNNER_SIZE:-}" ]; then
  echo "Cell $CELL_ID names no code runner: set CELL_RUNNER_SIZE in its file first." >&2
  exit 2
fi

cluster="agent-$CELL_ID"
context="do-$CELL_REGION-$cluster"
kube="kubectl --context $context"
# The release the manifests are validated against, without DigitalOcean's own suffix.
kubernetes_version=${CELL_KUBERNETES_VERSION%%-do.*}
# Sealed Secrets (Apache-2.0), pinned, and its controller manifest checked against this hash before
# anything of it is applied (read 2026-11-14 from the v0.41.2 release).
sealed_secrets_version=0.41.2
sealed_controller_sha256=5973b18ef77ae91e464bac62542a12c48844a08da69d80e45a8fc7f0d67fe205
sealed_dir=${SEALED_DIR:-$HOME/.agent-cells/$CELL_ID/sealed}
if [ -z "$env_file" ]; then
  env_file="<the cell's env file>"
fi

# A scratch folder outside the repository, for rendered manifests and the controller's manifest.
work="<a scratch folder>"
if [ "$dry_run" = 0 ]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
fi

# Waits for a Job to finish either way, and says which, with its last lines when it failed. It reads
# the Job's own conditions: a Job that tries again, as the check from outside does while a first
# certificate arrives, has failed pods before it completes.
wait_job() {
  waited=0
  while [ "$waited" -lt "$2" ]; do
    done_as=$($kube -n agent get job "$1" -o jsonpath='{.status.conditions[?(@.type=="Complete")].status}/{.status.conditions[?(@.type=="Failed")].status}')
    case "$done_as" in
      True/*) return 0 ;;
      */True)
        $kube -n agent logs "job/$1" --tail=40 >&2 || true
        echo "Job $1 failed." >&2
        return 1
        ;;
    esac
    sleep 5
    waited=$((waited + 5))
  done
  echo "Job $1 did not finish in $2 seconds." >&2
  return 1
}

region_check() {
  step "Residency: the cluster is in $CELL_REGION, the cell's region, or nothing goes on it" \
    "test \"\$(doctl kubernetes cluster get $cluster --format Region --no-header)\" = $CELL_REGION"
}

create() {
  part "create: what cell $CELL_ID runs on, in $CELL_REGION. It spends money: once, on the operator's go-ahead"
  needs ADMIN_ADDRESSES "the addresses that may reach the cluster's API, comma separated"
  needs DOCR_REGISTRY "the registry's name, unique across DigitalOcean"
  step "Who is signed in to DigitalOcean (doctl auth init, with the operator's token)" \
    "doctl account get"
  step "The cell's own private network" \
    "doctl vpcs create --name $cluster --region $CELL_REGION --ip-range $CELL_VPC_RANGE"
  step "Its id, for what joins it" \
    "vpc_id=\$(doctl vpcs list --format ID,Name --no-header | awk '\$2 == \"$cluster\" { print \$1 }')"
  step "The cluster: Kubernetes $CELL_KUBERNETES_VERSION, $CELL_NODE_COUNT nodes of $CELL_NODE_SIZE, an HA control plane reachable from the operator's addresses only, patch upgrades by hand" \
    "doctl kubernetes cluster create $cluster --region $CELL_REGION --version $CELL_KUBERNETES_VERSION --vpc-uuid \"\$vpc_id\" --cluster-subnet $CELL_POD_SUBNET --service-subnet $CELL_SERVICE_SUBNET --node-pool \"name=app;size=$CELL_NODE_SIZE;count=$CELL_NODE_COUNT;tag=$cluster\" --ha=true --auto-upgrade=false --surge-upgrade=true --maintenance-window $CELL_MAINTENANCE_WINDOW --enable-control-plane-firewall --control-plane-firewall-allowed-addresses \"$ADMIN_ADDRESSES\" --tag $cluster --update-kubeconfig=true --set-current-context=false"
  region_check
  step "The namespaces, so the keys and the pull secret have a place" \
    "kubectl kustomize --load-restrictor LoadRestrictionsNone deploy/cluster/cells/$CELL_ID > \"$work/cell.yaml\" && $kube apply -f \"$work/cell.yaml\" -l deploy-phase=namespace"
  step "The account's one registry, in the first cell's region; an image holds nobody's data" \
    "doctl registry get >/dev/null 2>&1 || doctl registry create \"\$DOCR_REGISTRY\" --region $CELL_REGION --subscription-tier basic"
  step "Its read token for this cell, straight into a pull secret" \
    "doctl registry kubernetes-manifest --name registry-agent --namespace agent | $kube apply -f -"
  step "Sealed Secrets' controller $sealed_secrets_version, checked against its pinned hash before it is applied" \
    "curl -fsSL -o \"$work/controller.yaml\" https://github.com/bitnami-labs/sealed-secrets/releases/download/v$sealed_secrets_version/controller.yaml && echo \"$sealed_controller_sha256  $work/controller.yaml\" | shasum -a 256 -c - && $kube apply -f \"$work/controller.yaml\""
  by_hand "Keep the controller's sealing key offline once it exists, written to a file and never to the screen: (umask 077; $kube -n kube-system get secret -l sealedsecrets.bitnami.com/sealed-secrets-key -o yaml > $sealed_dir/../sealing-key.yaml), then into your secrets store beside the cell's env file. Without it a rebuilt cluster cannot open what was sealed for this one, and the env file has to be sealed again."
  # The files bucket expires each prefix the app writes and never held/, a legal hold's copies (F7).
  step "Bucket $CELL_FILES_BUCKET in $CELL_REGION, private, each file deleted after 7 days, apart from a legal hold's copies under held/" \
    "aws s3api create-bucket --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $CELL_FILES_BUCKET && aws s3api put-bucket-lifecycle-configuration --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $CELL_FILES_BUCKET --lifecycle-configuration '$(lifecycle_json 7 "$files_bucket_prefixes")'"
  for bucket in "$CELL_BACKUP_BUCKET:7" "$CELL_LOGS_BUCKET:180"; do
    name=${bucket%%:*}
    days=${bucket##*:}
    step "Bucket $name in $CELL_REGION, private, each object deleted after $days days" \
      "aws s3api create-bucket --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $name && aws s3api put-bucket-lifecycle-configuration --endpoint-url https://$CELL_SPACES_ENDPOINT --region us-east-1 --bucket $name --lifecycle-configuration '$(lifecycle_json "$days")'"
  done
  by_hand "In the DigitalOcean console, one Spaces key per bucket, read and write on that bucket alone; each is shown once. Into the cell's env file, by name: BLOB_S3_ACCESS_KEY_ID and BLOB_S3_SECRET_ACCESS_KEY ($CELL_FILES_BUCKET, with BLOB_S3_ENDPOINT=https://$CELL_SPACES_ENDPOINT, BLOB_S3_BUCKET=$CELL_FILES_BUCKET and BLOB_S3_REGION=$CELL_REGION), BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY ($CELL_BACKUP_BUCKET), LOGS_S3_ACCESS_KEY_ID and LOGS_S3_SECRET_ACCESS_KEY ($CELL_LOGS_BUCKET)."
  by_hand "A backup passphrase into the cell's env file as BACKUP_PASSPHRASE (openssl rand -base64 32), and a copy offline: without it no backup of this cell can be read."
}

runner() {
  part "runner: cell $CELL_ID's code runner, a $CELL_RUNNER_SIZE droplet beside the cluster. It spends money: only on the operator's go-ahead, and only if they want code jobs in this cell"
  needs ADMIN_ADDRESSES "the operator's addresses, comma separated: the only ones that may reach SSH"
  needs DO_SSH_KEY "the fingerprint of the operator's SSH key in DigitalOcean"
  # The firewall's own form for several sources: one `address:` each.
  ssh_from=""
  old_ifs=$IFS
  IFS=,
  for address in $ADMIN_ADDRESSES; do
    ssh_from="$ssh_from,address:$address"
  done
  IFS=$old_ifs
  step "The cell's network's id" \
    "vpc_id=\$(doctl vpcs list --format ID,Name --no-header | awk '\$2 == \"$cluster\" { print \$1 }')"
  step "The code runner: a $CELL_RUNNER_SIZE droplet in the cell's network, first boot from deploy/sandbox-runner/user-data.yaml, which holds no secret" \
    "doctl compute droplet create $cluster-runner --region $CELL_REGION --size $CELL_RUNNER_SIZE --image ubuntu-24-04-x64 --vpc-uuid \"\$vpc_id\" --ssh-keys \"$DO_SSH_KEY\" --user-data-file deploy/sandbox-runner/user-data.yaml --tag-names $cluster,$cluster-runner --wait"
  # A VPC-native cluster's pods keep their own addresses inside the VPC, so the compute service
  # hears from the pod range as well as the VPC's.
  step "Its firewall: the compute service's port from the cell's network and its pods only, and SSH from the operator's addresses" \
    "doctl compute firewall create --name $cluster-runner --tag-names $cluster-runner --inbound-rules \"protocol:tcp,ports:3300,address:$CELL_VPC_RANGE,address:$CELL_POD_SUBNET protocol:tcp,ports:22$ssh_from\" --outbound-rules \"protocol:tcp,ports:all,address:0.0.0.0/0 protocol:udp,ports:53,address:0.0.0.0/0\""
  by_hand "Bring the runner up as deploy/sandbox-runner/README.md says (slices, nftables with cell_v4 holding $CELL_VPC_RANGE, $CELL_POD_SUBNET and $CELL_SERVICE_SUBNET, the XFS quota, the compute service with COMPUTE_POD_SECRET over the private network). Then COMPUTE_POD_URL=http://<its private address>:3300 for the release, and COMPUTE_POD_SECRET in the cell's env file."
}

secrets() {
  part "secrets: the cell's keys, from $env_file, sealed for $cluster alone; no value is printed or written in the clear"
  if [ "$dry_run" = 0 ] && [ ! -r "$env_file" ]; then
    echo "Name the cell's env file with --env-file. It stays where it is, offline." >&2
    exit 2
  fi
  region_check
  step "A folder for the sealed copies, outside the repository. They are ciphertext, which only this cluster's controller can open" \
    "mkdir -p \"$sealed_dir\" && chmod 700 \"$sealed_dir\""
  step "The cluster's sealing certificate, which is public" \
    "kubeseal --context $context --controller-name sealed-secrets-controller --controller-namespace kube-system --fetch-cert > \"$sealed_dir/cert.pem\""
  # Every key but the stores' own, and none that is empty, or a setting the cell's ConfigMap holds,
  # or a droplet's sizing, which means nothing here.
  step "agent-env: every key the servers read, sealed" \
    "grep -E '^[A-Z][A-Z0-9_]*=.' \"$env_file\" | grep -v -E '^(BACKUP_|LOGS_|PUBLIC_HOST=|PUBLIC_FILES_HOST=|PUBLIC_FILES_ORIGIN=|CONTROL_PLANE_OVERRIDES=|COMPUTE_POD_URL=|[A-Z]+_(MEMORY|CPUS|HEAP_MB)=|BROWSER_MAX_OPEN=|BROWSER_MEMORY_CAP_MB=)' | kubectl create secret generic agent-env --namespace agent --from-env-file=/dev/stdin --dry-run=client -o yaml | kubeseal --cert \"$sealed_dir/cert.pem\" --format yaml > \"$sealed_dir/agent-env.yaml\""
  step "backup-store: the backup bucket's key and the passphrase, for the backup job alone" \
    "grep -E '^BACKUP_[A-Z0-9_]*=.' \"$env_file\" | kubectl create secret generic backup-store --namespace agent --from-env-file=/dev/stdin --dry-run=client -o yaml | kubeseal --cert \"$sealed_dir/cert.pem\" --format yaml > \"$sealed_dir/backup-store.yaml\""
  step "logs-store: the logs bucket's key, for the log shipper alone" \
    "grep -E '^LOGS_[A-Z0-9_]*=.' \"$env_file\" | kubectl create secret generic logs-store --namespace agent-logs --from-env-file=/dev/stdin --dry-run=client -o yaml | kubeseal --cert \"$sealed_dir/cert.pem\" --format yaml > \"$sealed_dir/logs-store.yaml\""
  step "Into the cluster, where the controller opens each one as a Secret of the same name" \
    "$kube apply -f \"$sealed_dir/agent-env.yaml\" -f \"$sealed_dir/backup-store.yaml\" -f \"$sealed_dir/logs-store.yaml\""
  by_hand "A changed key: edit the cell's env file, run this part again, then $kube -n agent rollout restart deployment/web deployment/agent statefulset/scheduler statefulset/browser."
}

release() {
  part "release: this commit, built once and pinned by digest, into $cluster"
  needs DOCR_REGISTRY "the registry's name"
  needs PUBLIC_HOST "the name this cell answers on, such as app.<domain>"
  if [ "$dry_run" = 0 ] && [ "$PUBLIC_HOST" = agent.invalid ]; then
    echo "PUBLIC_HOST is the placeholder. Set the cell's real name." >&2
    exit 2
  fi
  region_check
  # Untracked files would be built into the image too, so they stop a release as changes do, and
  # only a commit the injection suite passed is built, as /trust says (cold audit 271).
  step "Only committed code is released: nothing changed or untracked" \
    "{ test -z \"\$(git status --porcelain)\" || { echo 'Commit first: a release ships a commit.' >&2; false; }; } && tag=\$(git rev-parse --short=12 HEAD)"
  step "The injection suite, offline, as the security scans run it, before anything is built" \
    "pnpm exec vitest run evals/attacks evals/provenance --maxWorkers=2"
  step "Signed in to the registry for the next 20 minutes" \
    "doctl registry login --expiry-seconds 1200"
  step "The image, for the nodes' amd64, pushed; its digest is what every pod runs. A build reached 7.5 GB on Linux, so it needs 8 GB with swap or more (HS2)" \
    "docker buildx build --pull --build-arg PACKAGES_AS_OF=\$tag --platform linux/amd64 --tag registry.digitalocean.com/$DOCR_REGISTRY/agent:\$tag --metadata-file \"$work/build.json\" --push . && digest=\$(sed -n 's/.*\"containerimage.digest\": *\"\\(sha256:[0-9a-f]*\\)\".*/\\1/p' \"$work/build.json\") && test -n \"\$digest\""
  step "The cell's manifests with this image and its public names, in a copy outside the repository" \
    "mkdir -p \"$work/deploy/cluster/release\" && cp -R deploy/cluster deploy/Caddyfile deploy/seccomp \"$work/deploy/\" && printf 'apiVersion: kustomize.config.k8s.io/v1beta1\\nkind: Kustomization\\nresources:\\n  - ../cells/$CELL_ID\\nimages:\\n  - name: agent\\n    newName: registry.digitalocean.com/$DOCR_REGISTRY/agent\\n    digest: %s\\nconfigMapGenerator:\\n  - name: cell-environment\\n    namespace: agent\\n    behavior: merge\\n    literals:\\n      - PUBLIC_HOST=%s\\n      - PUBLIC_FILES_HOST=%s\\n      - PUBLIC_FILES_ORIGIN=%s\\n      - COMPUTE_POD_URL=%s\\n' \"\$digest\" \"$PUBLIC_HOST\" \"\${PUBLIC_FILES_HOST:-http://files.localhost:8099}\" \"\${PUBLIC_FILES_ORIGIN:-}\" \"\${COMPUTE_POD_URL:-}\" > \"$work/deploy/cluster/release/kustomization.yaml\""
  step "Rendered, and every object validated against Kubernetes $kubernetes_version before any is applied" \
    "kubectl kustomize --load-restrictor LoadRestrictionsNone \"$work/deploy/cluster/release\" > \"$work/release.yaml\" && kubeconform -strict -summary -kubernetes-version $kubernetes_version \"$work/release.yaml\""
  step "The namespaces and the base: policies, settings, services, volumes, Postgres, the backup schedule, the log shipper, the browser's seccomp profile on every node" \
    "$kube apply -f \"$work/release.yaml\" -l deploy-phase=namespace && $kube apply -f \"$work/release.yaml\" -l deploy-phase=base"
  step "Postgres up" \
    "$kube -n agent rollout status statefulset/postgres --timeout=10m"
  step "A backup before the migrations, so a bad one can be undone" \
    "backup_job=before-\$tag-\$(date -u +%Y%m%d%H%M%S) && $kube -n agent create job \"\$backup_job\" --from=cronjob/postgres-backup && wait_job \"\$backup_job\" 3600"
  step "The migrations: the schema, then the workflow world's tables" \
    "$kube -n agent delete job migrate --ignore-not-found --wait && $kube apply -f \"$work/release.yaml\" -l deploy-phase=migrate && wait_job migrate 900"
  step "The preflight, which stops the release on anything that would stop a server" \
    "$kube -n agent delete job preflight --ignore-not-found --wait && $kube apply -f \"$work/release.yaml\" -l deploy-phase=preflight && wait_job preflight 600"
  step "The servers: the browser service, the web app, the agent's replicas, the scheduler and the ingress" \
    "$kube apply -f \"$work/release.yaml\" -l deploy-phase=serve"
  step "Each one healthy, one at a time" \
    "$kube -n agent rollout status statefulset/browser --timeout=10m && $kube -n agent rollout status deployment/web --timeout=10m && $kube -n agent rollout status deployment/agent --timeout=10m && $kube -n agent rollout status statefulset/scheduler --timeout=10m && $kube -n agent rollout status deployment/ingress --timeout=10m"
  step "The load balancer's address, which the DNS records point at" \
    "$kube -n agent get service ingress -o jsonpath='{.status.loadBalancer.ingress[0].ip}' && echo"
  by_hand "The first time: at the DNS host, an A record for $PUBLIC_HOST (and PUBLIC_FILES_HOST, if set) to that address, DNS only, never proxied (docs/deployment.md, \"The ingress\")."
  step "Asked from outside: every route that must answer does, and every one that must be shut is" \
    "$kube -n agent delete job public-check --ignore-not-found --wait && $kube apply -f \"$work/release.yaml\" -l deploy-phase=check && wait_job public-check 900"
}

webhooks() {
  part "webhooks: the cell's own Telegram bot and Linq line, pointed at https://$PUBLIC_HOST"
  needs PUBLIC_HOST "the name this cell answers on"
  if [ "$dry_run" = 0 ] && [ ! -r "$env_file" ]; then
    echo "Name the cell's env file with --env-file: Linq's signing secret goes into it." >&2
    exit 2
  fi
  region_check
  step "Telegram: the cell's bot, its webhook and its name with \"(AI)\", from the scheduler, which holds the bot's token" \
    "! grep -q '^TELEGRAM_BOT_TOKEN=.' \"$env_file\" || $kube -n agent exec statefulset/scheduler -- node_modules/.bin/tsx scripts/ctl.ts telegram setup --webhook \"https://$PUBLIC_HOST/webhooks/telegram\""
  step "Linq: its signing secret is shown once, and goes from the pod straight into the env file, never to the screen" \
    "! grep -q '^LINQ_API_KEY=.' \"$env_file\" || $kube -n agent exec statefulset/scheduler -- sh -c 'node_modules/.bin/tsx scripts/ctl.ts imessage webhook --url \"https://$PUBLIC_HOST/webhooks/imessage\" --env-file /tmp/linq.env >&2 && cat /tmp/linq.env && rm -f /tmp/linq.env' >> \"$env_file\""
  by_hand "Then seal again (the secrets part) and restart what reads it: $kube -n agent rollout restart deployment/agent statefulset/scheduler. WhatsApp's webhook is set by hand (docs/deployment.md, WhatsApp, when it is turned on)."
}

if [ "$dry_run" = 1 ]; then
  echo "A dry run of cell $CELL_ID ($CELL_REGION, data at rest in $CELL_AT_REST): every step it would take, in order. Nothing runs, nothing is written, nothing is sent."
fi
case "$selected" in
  '')
    create
    if [ -n "${CELL_RUNNER_SIZE:-}" ]; then runner; fi
    secrets
    release
    webhooks
    ;;
  create) create ;;
  runner) runner ;;
  secrets) secrets ;;
  release) release ;;
  webhooks) webhooks ;;
esac
if [ "$dry_run" = 1 ]; then
  echo
  echo "$step_count steps. Nothing ran."
fi
