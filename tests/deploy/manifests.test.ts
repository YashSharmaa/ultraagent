/**
 * What the cluster's manifests have to keep saying, read as text, as `tests/deployment-files.test.ts`
 * reads compose.yaml: secrets by name only, compose's images and limits, probes, a default deny,
 * and backups after the purge (decisions DK1 to DK8). `deploy/cluster/validate.sh` checks every
 * object against the Kubernetes API itself; it needs kubeconform, so it is not part of the check.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportVariables } from "../../scripts/ctl/observability-checks";
import { planLimits } from "../../scripts/stress/limits";

const folders = [
  "deploy/cluster/base",
  "deploy/cluster/logs",
  "deploy/cluster/node",
];
const files = folders.flatMap((folder) =>
  readdirSync(folder)
    .filter((name) => name.endsWith(".yaml") && name !== "kustomization.yaml")
    .map((name) => join(folder, name))
);
const text = (file: string) => readFileSync(file, "utf8");
const manifests = files.map(text).join("\n---\n");
const compose = readFileSync("compose.yaml", "utf8");

/** Every object in every manifest, with its kind and name. */
const documents = files.flatMap((file) =>
  text(file)
    .split(/^---$/mu)
    .map((body) => ({
      file,
      body,
      kind: /^kind: (?<kind>\w+)$/mu.exec(body)?.groups?.kind ?? "",
      name: /^ {2}name: (?<name>\S+)$/mu.exec(body)?.groups?.name ?? "",
    }))
    .filter((document) => document.kind !== "")
);

const workloadKinds = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
]);
const workloads = documents.filter((document) =>
  workloadKinds.has(document.kind)
);
const longRunning = workloads.filter((document) =>
  ["Deployment", "StatefulSet", "DaemonSet"].includes(document.kind)
);

function count(body: string, pattern: RegExp) {
  return body.match(new RegExp(pattern.source, "gmu"))?.length ?? 0;
}

const containersIn = (body: string) => count(body, /^\s+image: \S+$/u);

function documentNamed(kind: string, name: string) {
  const found = documents.find(
    (document) => document.kind === kind && document.name === name
  );
  if (!found) throw new Error(`No ${kind} ${name}.`);
  return found.body;
}

/** Every key the template or the deployment makes, which only ever reaches a pod by name. */
function keyNames() {
  const names = new Set<string>();
  for (const line of readFileSync(".env.production.example", "utf8").split(
    "\n"
  )) {
    const match = /^#? ?([A-Z][A-Z0-9_]+)=/u.exec(line);
    if (match?.[1] !== undefined) names.add(match[1]);
  }
  for (const match of readFileSync(
    "scripts/deployment-keys.mjs",
    "utf8"
  ).matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gmu)) {
    if (match[1] !== undefined) names.add(match[1]);
  }
  for (const name of [
    "BACKUP_S3_ACCESS_KEY_ID",
    "BACKUP_S3_SECRET_ACCESS_KEY",
    "BACKUP_PASSPHRASE",
    "LOGS_S3_ACCESS_KEY_ID",
    "LOGS_S3_SECRET_ACCESS_KEY",
  ]) {
    names.add(name);
  }
  return names;
}

const mebibytes = (value: string) => {
  const match = /^(?<amount>\d+)(?<unit>Mi|Gi)$/u.exec(value);
  if (!match?.groups) throw new Error(`Not a size: ${value}`);
  return Number(match.groups.amount) * (match.groups.unit === "Gi" ? 1024 : 1);
};
const millicores = (value: string) =>
  value.endsWith("m") ? Number(value.slice(0, -1)) : Number(value) * 1000;

describe("the cluster's secrets", () => {
  it("are never in a manifest: no Secret object at all", () => {
    expect(documents.map((document) => document.kind)).not.toContain("Secret");
  });

  it("reach a pod by name only: no key the deployment holds is ever given a value", () => {
    const keys = keyNames();
    expect(keys.size).toBeGreaterThan(40);
    const valued = [
      ...manifests.matchAll(/- name: ([A-Z][A-Z0-9_]+)\n\s+value:/gmu),
    ].map((match) => match[1]);
    expect(
      valued.filter((name) => name !== undefined && keys.has(name))
    ).toEqual([]);
    expect(manifests).toContain("secretKeyRef:");
    expect(manifests).toContain("name: agent-env");
  });

  it("give the browser service, which runs what the open web sends it, one key and the way-out logins alone", () => {
    const browser = documentNamed("StatefulSet", "browser");
    expect(browser).not.toContain("secretRef:");
    expect(
      [...browser.matchAll(/key: ([A-Z][A-Z0-9_]+)/gmu)].map(
        (match) => match[1]
      )
    ).toEqual([
      "BROWSER_POD_SECRET",
      "BROWSER_EGRESS_PROXY_LOGIN_IN",
      "BROWSER_EGRESS_PROXY_LOGIN_AU",
    ]);
  });

  it("give Caddy nothing secret", () => {
    const ingress = documentNamed("Deployment", "ingress");
    expect(ingress).not.toContain("secretRef");
    expect(ingress).not.toContain("secretKeyRef");
  });
});

describe("the cluster's pods", () => {
  it("run compose's own images, and pin every other one", () => {
    const composeImages = new Set(
      [...compose.matchAll(/^\s+image: (\S+)$/gmu)].map((match) => match[1])
    );
    const images = new Set(
      [...manifests.matchAll(/^\s+image: (\S+)$/gmu)].map((match) => match[1])
    );
    for (const image of composeImages) expect(images).toContain(image);
    for (const image of images) {
      if (image === undefined || composeImages.has(image)) continue;
      expect(image).toMatch(/:\d+\.\d+\.\d+$/u);
    }
  });

  it("each get no API token, no service links, the runtime's seccomp profile and no way to gain privileges", () => {
    expect(workloads.length).toBeGreaterThanOrEqual(10);
    const seen = workloads.map(({ body, name }) => ({
      name,
      token: body.includes("automountServiceAccountToken: false"),
      links: body.includes("enableServiceLinks: false"),
      seccomp: body.includes("type: RuntimeDefault"),
      escalation: count(body, /allowPrivilegeEscalation: false$/u),
      dropped: count(body, /drop: \[ALL\]$/u),
    }));
    expect(seen).toEqual(
      workloads.map(({ body, name }) => ({
        name,
        token: true,
        links: true,
        seccomp: true,
        escalation: containersIn(body),
        dropped: containersIn(body),
      }))
    );
  });

  it("each have requests and limits for CPU and memory, and no request above its limit", () => {
    for (const { body, name } of workloads) {
      const blocks = [
        ...body.matchAll(
          /requests:\n\s+cpu: "?(?<cpu>[\dm]+)"?\n\s+memory: (?<memory>\S+)\n\s+limits:\n\s+cpu: "?(?<cpuLimit>[\dm]+)"?\n\s+memory: (?<memoryLimit>\S+)$/gmu
        ),
      ];
      expect({ name, blocks: blocks.length }).toEqual({
        name,
        blocks: containersIn(body),
      });
      for (const { groups } of blocks) {
        expect(millicores(groups?.cpu ?? "")).toBeLessThanOrEqual(
          millicores(groups?.cpuLimit ?? "")
        );
        expect(mebibytes(groups?.memory ?? "")).toBeLessThanOrEqual(
          mebibytes(groups?.memoryLimit ?? "")
        );
      }
    }
  });

  it("are sized by the 16 GB plan the droplet path runs (ST1, `pnpm stress:limits --memory 16g --cpus 8`)", () => {
    const plan = planLimits({ memoryMb: 16384, cpus: 8 });
    const servers = [
      ["postgres", documentNamed("StatefulSet", "postgres")],
      ["web", documentNamed("Deployment", "web")],
      ["agent", documentNamed("Deployment", "agent")],
      ["scheduler", documentNamed("StatefulSet", "scheduler")],
      ["browser", documentNamed("StatefulSet", "browser")],
      ["ingress", documentNamed("Deployment", "ingress")],
    ] as const;
    const sized = servers.map(([service, body]) => {
      const limits = plan.services[service];
      const heap = limits.heapMb;
      return {
        service,
        limits: new RegExp(
          `limits:\\n\\s+cpu: ${String(Math.round(limits.cpus * 1000))}m\\n\\s+memory: ${String(limits.memoryMb)}Mi$`,
          "mu"
        ).test(body),
        heap:
          heap === undefined ||
          body.includes(`--max-old-space-size=${String(heap)}`),
      };
    });
    expect(sized).toEqual(
      servers.map(([service]) => ({ service, limits: true, heap: true }))
    );
    const browser = documentNamed("StatefulSet", "browser");
    expect(browser).toContain(
      `name: BROWSER_MEMORY_CAP_MB\n              value: "${String(plan.browserCapMb)}"`
    );
    expect(browser).toContain(
      `name: BROWSER_MAX_OPEN\n              value: "${String(plan.browsersAtOnce)}"`
    );
  });

  it("are each asked whether they are ready and alive, where they keep running", () => {
    expect(
      longRunning.map(({ body, name }) => ({
        name,
        ready: count(body, /readinessProbe:$/u),
        alive: count(body, /livenessProbe:$/u),
      }))
    ).toEqual(
      longRunning.map(({ body, name }) => ({
        name,
        ready: containersIn(body),
        alive: containersIn(body),
      }))
    );
  });

  it("write no core file, as compose's `ulimit core 0` (the log shipper's image has no shell)", () => {
    expect(
      workloads.map(({ body, name }) => ({
        name,
        limited: count(body, /ulimit -c 0 &&/u),
      }))
    ).toEqual(
      workloads.map(({ body, name }) => ({
        name,
        limited: containersIn(body) - (name === "fluent-bit" ? 1 : 0),
      }))
    );
  });

  it("get a capability back in two places only: SYS_CHROOT for Chromium's sandbox and NET_BIND_SERVICE for Caddy's binary", () => {
    expect(
      [...manifests.matchAll(/^\s+add: (\[.*\])$/gmu)].map((match) => match[1])
    ).toEqual(["[SYS_CHROOT]", "[NET_BIND_SERVICE]"]);
    expect(documentNamed("StatefulSet", "browser")).toContain(
      "add: [SYS_CHROOT]"
    );
    expect(documentNamed("Deployment", "ingress")).toContain(
      "add: [NET_BIND_SERVICE]"
    );
  });

  it("run the browser's container under compose's own Chromium profile, put on every node from that same file (decision HX204)", () => {
    const browser = documentNamed("StatefulSet", "browser");
    expect(browser).toMatch(
      /seccompProfile:\n\s+type: Localhost\n\s+localhostProfile: profiles\/chromium\.json$/mu
    );
    // The pod's other processes keep the runtime's default, and no other pod names a profile.
    expect(browser).toContain("type: RuntimeDefault");
    expect(count(manifests, /type: Localhost$/u)).toBe(1);
    expect(compose).toContain('"seccomp=./deploy/seccomp/chromium.json"');
    expect(text("deploy/cluster/node/kustomization.yaml")).toContain(
      "chromium.json=../../seccomp/chromium.json"
    );
    const installer = documentNamed("DaemonSet", "seccomp-profiles");
    expect(installer).toContain("path: /var/lib/kubelet/seccomp");
    expect(installer).toContain("/host/profiles/chromium.json");
    for (const cell of readdirSync("deploy/cluster/cells")) {
      expect(text(`deploy/cluster/cells/${cell}/kustomization.yaml`)).toContain(
        "  - ../../node\n"
      );
    }
  });

  it("ask together for no more than one node holds, so either node can go for an upgrade", () => {
    // Two s-8vcpu-16gb nodes, 13 GiB each for pods (DOKS's limits page).
    const nodeMi = 13 * 1024;
    const requested = longRunning.reduce((sum, { body }) => {
      const replicas = Number(
        /^ {2}replicas: (?<n>\d+)$/mu.exec(body)?.groups?.n ?? 1
      );
      const memory = [
        ...body.matchAll(
          /requests:\n\s+cpu: \S+\n\s+memory: (?<memory>\S+)$/gmu
        ),
      ].reduce(
        (total, match) => total + mebibytes(match.groups?.memory ?? ""),
        0
      );
      return sum + memory * replicas;
    }, 0);
    expect(requested).toBeGreaterThan(6 * 1024);
    expect(requested).toBeLessThanOrEqual(nodeMi);
  });

  it("keep one scheduler and one browser service, which never run twice, and compose's agent replicas", () => {
    for (const name of ["scheduler", "browser"]) {
      expect(documentNamed("StatefulSet", name)).toMatch(/^ {2}replicas: 1$/mu);
    }
    const replicas = /agent:[\s\S]*?replicas: (?<n>\d+)/u.exec(
      compose.slice(compose.indexOf("\n  agent:\n"))
    )?.groups?.n;
    expect(documentNamed("Deployment", "agent")).toContain(
      `  replicas: ${replicas ?? "?"}`
    );
  });

  it("export nothing: no exporter variable the doctor refuses in production", () => {
    for (const name of exportVariables) expect(manifests).not.toContain(name);
  });
});

/** A Deployment's replicas at their most during a release: its own and its surge. */
function atMost(body: string) {
  return (
    Number(/^ {2}replicas: (?<n>\d+)$/mu.exec(body)?.groups?.n) +
    Number(/maxSurge: (?<n>\d+)/u.exec(body)?.groups?.n ?? 0)
  );
}

describe("the cluster's settings", () => {
  const base = readFileSync("deploy/cluster/base/kustomization.yaml", "utf8");

  it("are what section 7 asks of a deployment, as compose sets them", () => {
    for (const line of [
      "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS=30",
      "EVE_TELEMETRY_DISABLED=1",
      "EVE_NEXT_PRODUCTION_ORIGIN=http://agent:3100",
      "WORKFLOW_POSTGRES_MAX_POOL_SIZE=14",
      // A cell's own Caddy ends TLS, as compose's does, so the vault opens there (LND17).
      "INGRESS_EDGE=own",
    ]) {
      expect(base).toContain(line);
    }
  });

  it("keep Postgres's flags: room for every pool, terse errors, and no failing statement in the log", () => {
    const postgres = documentNamed("StatefulSet", "postgres");
    for (const flag of [
      "max_connections=200",
      "log_error_verbosity=terse",
      "log_min_error_statement=panic",
    ]) {
      expect(compose).toContain(flag);
      expect(postgres).toContain(flag);
    }
  });

  it("keep every pool under Postgres's limit mid-release, with one job beside them", () => {
    const limit = Number(/max_connections=(?<n>\d+)/u.exec(compose)?.groups?.n);
    const processes =
      atMost(documentNamed("Deployment", "agent")) +
      atMost(documentNamed("Deployment", "web")) +
      1 + // the scheduler
      1; // a job: migrate, preflight, the backup or the check
    // The world's pool and the app's own of 10, each (tests/deployment-files.test.ts).
    expect(processes * (14 + 10)).toBeLessThan(limit);
  });

  it("serve through compose's own Caddyfile, so the two ways in cannot drift", () => {
    expect(base).toContain("Caddyfile=../../Caddyfile");
  });
});

describe("the cluster's network", () => {
  const policies = text("deploy/cluster/base/network-policies.yaml");
  const shipper = text("deploy/cluster/logs/fluent-bit.yaml");
  const node = text("deploy/cluster/node/seccomp-profiles.yaml");

  it("denies everything in every namespace until a grant says otherwise", () => {
    const namespaces = documents
      .filter((document) => document.kind === "Namespace")
      .map((document) => document.name);
    expect(namespaces).toEqual(["agent", "agent-logs", "agent-node"]);
    for (const file of [policies, shipper, node]) {
      expect(file).toMatch(
        /name: default-deny\n[\s\S]*?spec:\n {2}podSelector: \{\}\n {2}policyTypes: \[Ingress, Egress\]/u
      );
    }
  });

  it("grants by labels that pods carry, and every label a pod carries has its grant", () => {
    const grants = [
      "uses-database",
      "egress-public",
      "egress-runner",
      "egress-store",
    ];
    expect(
      grants.map((grant) => ({
        grant,
        granted: policies.includes(grant),
        carried: workloads.some(({ body }) => body.includes(`${grant}: `)),
      }))
    ).toEqual(grants.map((grant) => ({ grant, granted: true, carried: true })));
    const carried = new Set(
      workloads.flatMap(({ body }) =>
        [...body.matchAll(/^\s+(egress-[a-z]+|uses-[a-z]+): /gmu)].map(
          (match) => match[1]
        )
      )
    );
    for (const label of carried) expect(grants).toContain(label);
  });

  it("never reaches a private or link-local address, the metadata service's, through a public grant", () => {
    const publicGrants = policies
      .split(/^---$/mu)
      .filter((body) => /name: public-https?$/mu.test(body));
    expect(publicGrants).toHaveLength(2);
    for (const body of publicGrants) {
      for (const range of [
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "100.64.0.0/10",
        "169.254.0.0/16",
      ]) {
        expect(body).toContain(`- ${range}`);
      }
    }
  });

  it("passes TCP 80 and 443 through a network load balancer to Caddy, and nothing else", () => {
    const service = documentNamed("Service", "ingress");
    expect(service).toContain(
      "service.beta.kubernetes.io/do-loadbalancer-type: REGIONAL_NETWORK"
    );
    expect(service).toContain("type: LoadBalancer");
    expect(
      [...service.matchAll(/^\s+port: (\d+)$/gmu)].map((match) => match[1])
    ).toEqual(["80", "443"]);
    expect(service).not.toContain("protocol: UDP");
  });
});

describe("the cluster's backups", () => {
  const job = documentNamed("CronJob", "postgres-backup");

  it("run each night after the nightly purge starts, so a copy holds as little as the schedule allows", () => {
    const purge = /cron: "(?<minute>\d+) (?<hour>\d+) \* \* \*"/u.exec(
      readFileSync("agent/schedules/ledger-retention.ts", "utf8")
    )?.groups;
    const backup = /schedule: "(?<minute>\d+) (?<hour>\d+) \* \* \*"/u.exec(
      job
    )?.groups;
    expect(job).toContain("timeZone: Etc/UTC");
    expect(Number(backup?.hour)).toBeGreaterThan(Number(purge?.hour));
  });

  it("take the roles and the database, and seal them before they leave", () => {
    expect(job).toContain("pg_dumpall");
    expect(job).toContain("--roles-only");
    expect(job).toContain("--format=custom");
    expect(job).toContain(
      "RCLONE_CONFIG_SEALED_TYPE\n                  value: crypt"
    );
    expect(job).toContain("rclone obscure -");
    expect(job).toContain("name: backup-store");
  });

  it("ship and export the list of deletions beside the dump, as backup.sh does on a droplet (cold audit 330)", () => {
    const erasures = /- name: erasures\n[\s\S]*?volumeMounts:/u.exec(job)?.[0];
    expect(erasures).toBeDefined();
    expect(job.indexOf("initContainers:")).toBeLessThan(
      job.indexOf("- name: erasures")
    );
    expect(job.indexOf("- name: erasures")).toBeLessThan(
      job.indexOf("containers:\n            - name: upload")
    );
    expect(erasures).toContain("image: agent:local");
    expect(erasures).toContain("scripts/ctl.ts rights erasure-list ship");
    expect(erasures).toMatch(
      /scripts\/ctl\.ts rights erasure-list export --out "\/work\/erasures-\$\$stamp\.jsonl"/u
    );
    expect(erasures).toContain("name: agent-env");
    expect(job).toContain("name: registry-agent");
  });

  it("are kept 7 days in their bucket, the restore window the retention schedule states", () => {
    expect(readFileSync("core/rights/retention.ts", "utf8")).toMatch(
      /class: "backups",\s+kept: `As long as the host's restore window, 7 days /u
    );
    for (const script of [
      "deploy/cluster/deploy.sh",
      "deploy/droplet/provision.sh",
    ]) {
      expect(readFileSync(script, "utf8")).toContain('"$CELL_BACKUP_BUCKET:7"');
    }
  });
});
