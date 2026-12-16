#!/bin/sh
# The rehearsal inside ultra-host, as root, in the release `scripts/local-host.sh` copied to
# /opt/agent/current (decisions HS4 to HS15). It runs `scripts/deploy.sh` unchanged, as a droplet
# would, with compose.yaml and deploy/local-host/compose.local.yaml as COMPOSE_FILE.
#
#   stack.sh up               deploy.sh's first run (it writes .env and stops for PUBLIC_HOST), the
#                             rehearsal's made-up values and the 8 GB plan's limits with the agents,
#                             the scheduler and the pool at the 16 GB plan's, then deploy.sh again:
#                             build, Postgres, migrations, preflight, start, health, and every route
#                             asked from outside. Then the runner, the Collector, the harness's image,
#                             the machine image's stand-in, and every service's health
#   stack.sh health           every service's health, the migrations and the two engines
#   stack.sh harness <args>   `scripts/stress-run.ts --stack <args>` in the harness's container
#   stack.sh restart-each     each service restarted in turn, then the agent's and the scheduler's
#                             main process killed, each waited for until healthy again
#   stack.sh slo [since]      `pnpm ctl slo` on the stack's own database (24h, 30d or a date)
#   stack.sh stats <seconds>  `docker stats` every 5 s into the shared folder, for stress:report
#   stack.sh collector        what the OpenTelemetry Collector has received, asked from a peer
#   stack.sh down             `docker compose down`, keeping the volumes
set -eu

cd /opt/agent/current
shared=/opt/agent/shared
mkdir -p "$shared/out"
chown 1000:1000 "$shared/out"
export COMPOSE_FILE=compose.yaml:deploy/local-host/compose.local.yaml
export REHEARSAL_OUT="$shared/out"
public_name=ultra-host.localhost

# The keys and settings outlive a release, as a droplet's .env outlives a `git pull`.
if [ -f "$shared/.env" ] && [ ! -L .env ]; then
	ln -s "$shared/.env" .env
fi

hex() {
	od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

set_value() {
	if grep -q "^$1=" "$shared/.env"; then
		sed -i "s|^$1=.*|$1=$2|" "$shared/.env"
	else
		printf '%s=%s\n' "$1" "$2" >>"$shared/.env"
	fi
}

long_running="postgres web agent scheduler browser ingress compute"

healthy() {
	states=$(docker compose ps --format '{{.Health}}' "$1" 2>/dev/null)
	[ -n "$states" ] && ! printf '%s\n' "$states" | grep -qv '^healthy$'
}

wait_all_healthy() {
	attempt=0
	until all_healthy; do
		attempt=$((attempt + 1))
		if [ "$attempt" -ge 72 ]; then
			echo "Not every service became healthy:" >&2
			docker compose ps >&2
			return 1
		fi
		sleep 5
	done
}

all_healthy() {
	for service in $long_running; do
		healthy "$service" || return 1
	done
	collector_healthy
}

collector_healthy() {
	docker compose exec -T web node -e "fetch('http://otel-collector:13133/').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1
}

health() {
	printf '%-16s %-10s %s\n' service health containers
	for service in $long_running; do
		states=$(docker compose ps --format '{{.Health}}' "$service" | sort | uniq -c | tr -s ' ' | tr '\n' ',' | sed 's/,$//')
		printf '%-16s %-10s %s\n' "$service" "$(healthy "$service" && echo healthy || echo NOT)" "$states"
	done
	printf '%-16s %-10s %s\n' otel-collector "$(collector_healthy && echo healthy || echo NOT)" "health_check extension, asked from web on its network"
	for once in migrate rehearsal-ca; do
		code=$(docker compose ps -a --format '{{.ExitCode}}' "$once" 2>/dev/null | head -n 1)
		printf '%-16s %-10s %s\n' "$once" "$([ "$code" = 0 ] && echo done || echo "exit:$code")" "runs once"
	done
	applied=$(docker compose exec -T postgres psql -U agent -d agent -tAc 'select count(*) from drizzle.__drizzle_migrations')
	files=$(ls db/migrations/*.sql | wc -l)
	echo "migrations: $applied applied of $files in db/migrations"
	echo "app engine: $(docker info --format '{{.ServerVersion}}, {{.CgroupDriver}} cgroup v{{.CgroupVersion}}, default runtime {{.DefaultRuntime}}')"
	echo "runner engine: $(docker -H unix:///run/oi-compute/docker.sock info --format '{{.ServerVersion}}, default runtime {{.DefaultRuntime}}, logs {{.LoggingDriver}}')"
}

up() {
	if [ ! -f "$shared/.env" ]; then
		# deploy.sh's first run, as the runbook has it: it writes .env and stops to ask for the name.
		if ./scripts/deploy.sh; then
			echo "deploy.sh's first run should stop for PUBLIC_HOST." >&2
			exit 1
		fi
		grep -q '^BETTER_AUTH_SECRET=.' .env
		mv .env "$shared/.env"
		ln -s "$shared/.env" .env
		set_value PUBLIC_HOST "$public_name"
		set_value CTL_ACTOR "local-host-rehearsal"
		# Made up, for the harness's made-up vendors; the made-up Jev answers only its own key.
		set_value OPENAI_API_KEY "rehearsal-openai-key-not-real"
		set_value TYPESAFE_API_KEY "fake-typesafe-key"
		set_value SIMULATOR_WEBHOOK_SECRET "$(hex)"
		set_value COMPUTE_POD_SECRET "$(hex)"
		set_value OTEL_COLLECTOR_TOKEN "$(hex)"
	fi
	set_value RUNNER_SOCKET_GID "$(stat -c %g /run/oi-compute/docker.sock)"
	# The 8 GB, 4 CPU droplet's limits, as docs/deployment.md has an operator add them; then the
	# agents and the scheduler get what the 16 GB plan gives them, and the pool what was measured.
	# Under the soak's load the 8 GB plan's agents (640 MB) and scheduler (544 MB) were killed for
	# memory 65 times in 30 minutes; with the 16 GB plan's, none (decision HS15). This VM's 8 GB
	# holds them at that load, and the browser keeps the 8 GB plan's container (HS14).
	if ! grep -q '^AGENT_MEMORY=' "$shared/.env"; then
		docker compose build
		docker run --rm agent:local node_modules/.bin/tsx scripts/stress-limits.ts --memory 8g --cpus 4 |
			sed -n '/^For .env:/,$p' | grep -E '^[A-Z_]+=' >>"$shared/.env"
		docker run --rm agent:local node_modules/.bin/tsx scripts/stress-limits.ts --memory 16g --cpus 8 |
			sed -n '/^For .env:/,$p' | grep -E '^(AGENT|SCHEDULER)_(MEMORY|HEAP_MB)=|^BROWSER_MAX_OPEN=' |
			while IFS='=' read -r name value; do set_value "$name" "$value"; done
	fi
	./scripts/deploy.sh
	docker compose up -d --remove-orphans
	docker compose --profile rehearsal build harness
	# The machine image's stand-in, on the runner's own engine, which never pulls one (HS3).
	docker -H unix:///run/oi-compute/docker.sock build -q -t oi-local/machine-standin deploy/local-host/runner-template >/dev/null
	set_value RUNNER_TEMPLATE "$(docker -H unix:///run/oi-compute/docker.sock image inspect --format '{{.Id}}' oi-local/machine-standin)"
	wait_all_healthy
	health
}

harness() {
	docker compose --profile rehearsal run --rm --no-deps --name harness harness \
		node_modules/.bin/tsx scripts/stress-run.ts --stack "$@"
}

# Every service restarted in turn, as an update or an operator does (`docker compose restart`),
# then the agent's and the scheduler's main process killed, as a crash or the kernel's
# out-of-memory kill would, each brought back by `restart: unless-stopped` (decision HS13).
restart_each() {
	for service in postgres agent scheduler browser web ingress compute otel-collector; do
		started=$(date +%s)
		docker compose restart "$service" >/dev/null
		back "$service"
		echo "restarted $service: healthy again after $(($(date +%s) - started)) s"
		sleep "${RESTART_GAP:-90}"
	done
	for container in agent-agent-1 agent-scheduler-1; do
		started=$(date +%s)
		before=$(docker inspect --format '{{.RestartCount}}' "$container")
		docker exec "$container" sh -c 'for p in /proc/[0-9]*; do grep -q "index.mjs" "$p/cmdline" 2>/dev/null && kill -9 "${p#/proc/}"; done' || true
		until [ "$(docker inspect --format '{{.RestartCount}}' "$container")" != "$before" ]; do sleep 1; done
		back "${container#agent-}"
		echo "killed $container's main process: restarted and healthy after $(($(date +%s) - started)) s"
		sleep "${RESTART_GAP:-90}"
	done
}

back() {
	case "$1" in
	otel-collector) until collector_healthy; do sleep 1; done ;;
	agent-1 | scheduler-1) until healthy "${1%-1}"; do sleep 1; done ;;
	*) until healthy "$1"; do sleep 1; done ;;
	esac
}

stats() {
	until=$(($(date +%s) + $1))
	out="$shared/out/docker-stats-$(date +%Y%m%d%H%M%S).txt"
	while [ "$(date +%s)" -lt "$until" ]; do
		{
			date -u +%Y-%m-%dT%H:%M:%SZ
			docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.CPUPerc}}'
		} >>"$out"
		sleep 5
	done
	echo "$out"
}

case "${1:-}" in
up) up ;;
health) health ;;
harness)
	shift
	harness "$@"
	;;
restart-each) restart_each ;;
slo)
	# As an operator on a droplet reads it: the production `ctl`, its read on the ledger first.
	docker compose run --rm ctl slo --since "${2:-2h}"
	;;
stats) stats "${2:-60}" ;;
collector)
	# What the OpenTelemetry Collector has received, asked from `web` on its network (decision HS9):
	# its own counts of what each receiver accepted and refused, then one request with no token,
	# which it must refuse, and one empty export with the token, which it must take. It prints
	# statuses and counts, never the token.
	docker compose exec -T web node --input-type=module - <<'PROBE'
const base = "http://otel-collector";
const counts = async () => {
  const text = await (await fetch(`${base}:8888/metrics`)).text();
  const lines = text
    .split("\n")
    .filter((line) => /^otelcol_receiver_(accepted|refused)_/u.test(line));
  const total = (kind) =>
    lines
      .filter((line) => line.startsWith(`otelcol_receiver_${kind}_`))
      .reduce((sum, line) => sum + Number(line.trim().split(/\s+/u).at(-1)), 0);
  return { accepted: total("accepted"), refused: total("refused") };
};
const post = (headers) =>
  fetch(`${base}:4318/v1/metrics`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ resourceMetrics: [] }),
  }).then((response) => response.status);

const before = await counts();
const health = (await fetch(`${base}:13133/`)).status;
const withoutToken = await post({});
const withToken = await post({
  authorization: `Bearer ${process.env.OTEL_COLLECTOR_TOKEN ?? ""}`,
});
console.log(
  `collector: health ${String(health)}; points and spans accepted so far ${String(before.accepted)}, refused ${String(before.refused)}; an export with no token answered ${String(withoutToken)}, an empty one with the token ${String(withToken)}`
);
process.exit(
  health === 200 && withoutToken === 401 && withToken === 200 ? 0 : 1
);
PROBE
	;;
down) docker compose --profile rehearsal down ;;
*)
	echo "Usage: stack.sh up | health | harness <args> | restart-each | slo [since] | stats <seconds> | collector | down" >&2
	exit 2
	;;
esac
