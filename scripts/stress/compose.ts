/**
 * The stress-only compose override (`pnpm stress:run --compose`; LD-08 to LD-11; decision LS15):
 * the deployment's own `compose.yaml`, with the simulator channel open on loopback so the battery
 * can drive it, every vendor's traffic sent through the harness's made-up web and fake vendors on
 * the host, one agent replica so the one loopback port is its, no ingress, and the browser pool
 * sized by the run. It is for a droplet rented by the hour with made-up keys, never a deployment:
 * nothing here may reach a real person or a real vendor.
 *
 * Running it needs a Linux host with Docker: the deployment logs to the journal and runs each
 * service in a systemd slice (decision VA10), which macOS's container machines do not have. On a
 * Mac `--compose` writes the override and checks that it merges (`docker compose config`), and
 * starts nothing.
 *
 * As written it cannot carry the battery, which the hosting rehearsal found (decisions HS5, HS6):
 * its services keep compose.yaml's `NODE_ENV=production`, which ignores EGRESS_TRACE_PROXY, and
 * the simulator calls a made-up person back on its own loopback, which no harness outside the
 * agent's container answers. `deploy/local-host/compose.local.yaml` with `stress:run --stack` is
 * the override that ran the soak against the containers.
 */

/** The override, as YAML. Values the harness fills come from the environment it starts compose in. */
export function stressOverride() {
  const harness = [
    "      SIMULATOR_WEBHOOK_SECRET: ${STRESS_SIMULATOR_SECRET:?the harness sets it}",
    "      EGRESS_TRACE_PROXY: ${STRESS_FRONT_URL:?the harness sets it}",
  ];
  const hostGateway = [
    "    extra_hosts:",
    '      - "host.docker.internal:host-gateway"',
  ];
  return [
    "# Stress only (LD-08 to LD-11, decision LS15). Never deploy with this file: it opens the",
    "# simulator channel on loopback and sends every vendor call to the harness's fakes.",
    "services:",
    "  agent:",
    "    environment:",
    ...harness,
    "    ports:",
    '      - "127.0.0.1:3100:3100"',
    ...hostGateway,
    "    deploy:",
    "      replicas: 1",
    "  scheduler:",
    "    environment:",
    ...harness,
    ...hostGateway,
    "  browser:",
    "    environment:",
    "      EGRESS_TRACE_PROXY: ${STRESS_FRONT_URL:?the harness sets it}",
    "      BROWSER_MAX_OPEN: ${BROWSER_MAX_OPEN:-2}",
    ...hostGateway,
    "  ingress:",
    "    profiles:",
    "      - off",
    "",
  ].join("\n");
}

/** Made-up values for every variable compose.yaml requires, so `config` can merge the files. */
export function madeUpEnvironment(frontUrl: string) {
  return [
    "POSTGRES_PASSWORD=stress-postgres-not-real",
    "PUBLIC_HOST=stress.localhost",
    "STRESS_SIMULATOR_SECRET=stress-simulator-secret-not-real",
    `STRESS_FRONT_URL=${frontUrl}`,
    "BROWSER_MAX_OPEN=2",
    "",
  ].join("\n");
}
