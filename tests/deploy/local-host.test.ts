/**
 * What the hosting rehearsal's files have to keep saying (decisions HS1 to HS11), read as text, as
 * `tests/deployment-files.test.ts` reads compose.yaml: the VM shares nothing with the host, the
 * rehearsal's override never puts a production service in development or the browser on the
 * Collector's network, the Collector keeps 3.12's controls, and the browser service keeps its
 * seccomp profile and both new health checks. Running any of it needs a Linux VM, which this does not.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const text = (path: string) => readFileSync(path, "utf8");
const lima = text("deploy/local-host/lima.yaml");
const override = text("deploy/local-host/compose.local.yaml");
const collector = text("deploy/otel-collector/config.yaml");
const compose = text("compose.yaml");
const script = text("scripts/local-host.sh");
const provision = text("deploy/local-host/provision.sh");

/** The Docker daemon settings a file writes, as JSON, or null where it writes none. */
function daemonOf(file: string, pattern: RegExp) {
  const parsed: unknown = JSON.parse(
    pattern.exec(file)?.groups?.json ?? "null"
  );
  return parsed;
}

/** One service's block of a compose file, up to the next one at the same depth. */
function service(file: string, name: string) {
  const start = file.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`No service ${name}.`);
  const rest = file.slice(start + 1);
  const next = /\n {2}\S|\n\S/u.exec(rest.slice(name.length + 4));
  return next ? rest.slice(0, next.index + name.length + 4) : rest;
}

describe("ultra-host, the VM", () => {
  it("shares no folder, agent, proxy setting or loopback with the host (HS1)", () => {
    expect(lima).toMatch(/^mounts: \[\]$/mu);
    expect(lima).toMatch(/^ {2}forwardAgent: false$/mu);
    expect(lima).toMatch(/^propagateProxyEnv: false$/mu);
    expect(lima).toMatch(/^ {2}hostLoopback: false$/mu);
    expect(lima).toMatch(/^vmType: vz$/mu);
  });

  it("forwards only its 443, to the host's loopback, and ignores every other port", () => {
    const forwarded = [...lima.matchAll(/hostPort: (\d+)/gu)].map(
      ([, port]) => port
    );
    expect(forwarded).toEqual(["63143"]);
    expect(lima).toMatch(/hostIP: 127\.0\.0\.1/u);
    expect(lima.match(/ignore: true/gu)).toHaveLength(2);
  });

  it("is an 8 GB, 4 vCPU droplet, the smallest the stack builds on, from a pinned image", () => {
    expect(lima).toMatch(/^cpus: 4$/mu);
    expect(lima).toMatch(/^memory: 8GiB$/mu);
    expect(lima).toMatch(/^disk: 80GiB$/mu);
    expect(lima).toMatch(/ubuntu-24\.04-server-cloudimg-arm64\.img/u);
    expect(lima.match(/digest: sha256:[0-9a-f]{64}/gu)).toHaveLength(2);
  });

  it("is driven with none of this shell's environment, and never through Podman", () => {
    expect(script).toMatch(/env -i PATH=\S+ HOME="\$HOME"/u);
    const calls = script
      .split("\n")
      .filter(
        (line) => /\blimactl\b/u.test(line) && !line.trim().startsWith("#")
      );
    for (const line of calls) {
      expect(line.includes("env -i") || line.includes("command -v")).toBe(true);
    }
    expect(script).not.toMatch(/\bpodman\b/u);
  });

  it("sends only what git would, with no macOS metadata (HS2)", () => {
    expect(script).toContain("git ls-files -co --exclude-standard");
    expect(script).toContain("COPYFILE_DISABLE=1");
    expect(script).toContain("--no-mac-metadata");
  });

  it("runs the droplet's own Docker: its first boot's packages and daemon.json (decision HX201)", () => {
    const boot = text("deploy/droplet/user-data.yaml");
    const packages = [...boot.matchAll(/^ {2}- (docker[\w.-]*)$/gmu)].map(
      ([, name]) => name
    );
    expect(packages).toEqual([
      "docker.io",
      "docker-compose-v2",
      "docker-buildx",
    ]);
    expect(provision).toContain(`apt-get install -y -q ${packages.join(" ")}`);
    expect(provision).not.toContain("get.docker.com");
    const droplet = daemonOf(
      boot,
      /path: \/etc\/docker\/daemon\.json\n[\s\S]*?content: \|\n\s+(?<json>\{.*\})$/mu
    );
    expect(droplet).toMatchObject({
      "exec-opts": ["native.cgroupdriver=systemd"],
      "live-restore": true,
    });
    expect(daemonOf(provision, /droplet_daemon='(?<json>\{.*\})'/u)).toEqual(
      droplet
    );
    expect(boot).toMatch(/^swap:\n {2}filename: \/swapfile$/mu);
  });

  it("installs gVisor from its pinned, checked release archive", () => {
    expect(provision).toContain('"$runner/runsc.version"');
    expect(provision).toContain("sha512sum -c gvisor.tar.bz2.sha512");
    expect(provision).toContain("gvisor-bin");
  });
});

describe("the rehearsal's override", () => {
  it("puts only the services that call a vendor, and the harness, in development (HS5)", () => {
    const development = [
      ...override.matchAll(
        /^ {2}([a-z-]+):\n(?:(?! {2}\S).*\n)*?.*NODE_ENV: development/gmu
      ),
    ].map(([, name]) => name);
    expect(
      development.toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))
    ).toEqual(["browser", "harness"]);
    // The anchor that agent and scheduler merge.
    expect(override).toMatch(
      /x-rehearsal: &rehearsal\n {2}NODE_ENV: development/u
    );
    for (const name of ["agent", "scheduler"]) {
      expect(service(override, name)).toContain("<<: *rehearsal");
    }
    for (const name of ["web", "ctl", "compute"]) {
      expect(service(override, name)).not.toContain("development");
      expect(service(override, name)).not.toContain("*rehearsal");
    }
    expect(service(override, "compute")).toContain("NODE_ENV: production");
  });

  it("keeps the harness behind its own profile, and the runner off the app's keys", () => {
    expect(service(override, "harness")).toMatch(/profiles: \[rehearsal\]/u);
    expect(service(override, "compute")).not.toContain("env_file");
    expect(service(override, "compute")).toContain(
      "/run/oi-compute/docker.sock:/run/docker.sock"
    );
  });

  it("names one simulator callback host, the harness's own (HS6)", () => {
    expect(/SIMULATOR_CALLBACK_HOST: (\S+)/u.exec(override)?.[1]).toBe(
      "harness:63103"
    );
    expect(override).toContain("STACK_CALLBACK_HOST: harness:63103");
  });

  it("puts the Collector on an internal network the browser never joins (HS9)", () => {
    expect(override).toMatch(/networks:\n {2}telemetry:\n {4}internal: true/u);
    expect(service(override, "otel-collector")).toContain(
      "networks: [telemetry]"
    );
    expect(service(override, "otel-collector")).not.toContain("ports:");
    expect(service(override, "otel-collector")).not.toMatch(/docker\.sock/u);
    expect(service(override, "browser")).not.toContain("telemetry");
    expect(service(override, "otel-collector")).toMatch(
      /image: otel\/opentelemetry-collector-contrib:0\.165\.0@sha256:[0-9a-f]{64}/u
    );
  });
});

describe("the Collector's config", () => {
  it("has no debug exporter, and redaction and the memory limiter on every pipeline (3.12)", () => {
    expect(collector).not.toMatch(/^\s+debug:/mu);
    const pipelines = [...collector.matchAll(/processors: \[([^\]]*)\]/gu)].map(
      ([, list]) => list
    );
    expect(pipelines).toHaveLength(3);
    for (const list of pipelines) {
      expect(list).toBe("memory_limiter, redaction, batch");
    }
    expect(collector).toMatch(/allow_all_keys: false/u);
    expect(collector).toMatch(/summary: silent/u);
  });

  it("takes OTLP only with its bearer token", () => {
    expect(collector).toMatch(
      /http:\n\s+endpoint: 0\.0\.0\.0:4318\n\s+auth:\n\s+authenticator: bearertokenauth/u
    );
    expect(collector).toContain("token: ${env:OTEL_COLLECTOR_TOKEN}");
  });
});

describe("compose.yaml, as the rehearsal found it (HS10, HS11)", () => {
  it("gives the browser its own health route and the ingress a listening check", () => {
    expect(service(compose, "browser")).toContain(
      "http://127.0.0.1:3200/internal/browser/health"
    );
    expect(service(compose, "browser")).toContain("x-browser-pod-secret");
    expect(service(compose, "ingress")).toContain(
      "nc -z 127.0.0.1 443 && nc -z 127.0.0.1 80"
    );
  });

  it("runs the browser, and only the browser, under the profile that lets Chromium sandbox", () => {
    const profile = /seccomp=\.\/(deploy\/seccomp\/chromium\.json)/u.exec(
      service(compose, "browser")
    )?.[1];
    expect(profile).toBe("deploy/seccomp/chromium.json");
    expect(existsSync(profile ?? "")).toBe(true);
    expect(service(compose, "browser")).toContain('"no-new-privileges:true"');
    expect(compose.match(/seccomp=/gu)).toHaveLength(1);
  });
});
