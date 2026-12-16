/**
 * The limits plan, and that compose.yaml's defaults are its 4 GB host's (decision ST1). The file is
 * read as text, and, where a compose binary is on this machine, also as compose itself reads it,
 * with no daemon. Running containers under these limits needs Docker, which this does not.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  belowSoakWorkingSet,
  dockerRunFlags,
  envLines,
  heapLimitMb,
  heapMarginMb,
  heapShort,
  mediaShort,
  mediaWorkersMb,
  hostProfiles,
  memoryMbOf,
  nodeOptionsOf,
  outsideHeapMb,
  planLimits,
  replicas,
  semiSpaceMb,
  serviceNames,
  soakWorkingSetMb,
  storePageMb,
  youngGenerationMb,
} from "../limits";

const compose = readFileSync("compose.yaml", "utf8");

/** Every `${NAME:-default}` compose.yaml reads, by name. */
function defaultsInCompose() {
  const found = new Map<string, Set<string>>();
  for (const match of compose.matchAll(/\$\{([A-Z_]+):-([^}]*)\}/gu)) {
    const [, name, value] = match;
    if (name === undefined || value === undefined) continue;
    const seen = found.get(name) ?? new Set<string>();
    seen.add(value);
    found.set(name, seen);
  }
  return found;
}

/** One service's block, up to the next one at the same depth. */
function service(name: string) {
  const start = compose.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`No service ${name}.`);
  const rest = compose.slice(start + name.length + 4);
  const next = /\n {2}\S|\n\S/u.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

describe("the limits plan", () => {
  it.each(Object.entries(hostProfiles))(
    "on a %s host leaves the host its reserve, and caps every CPU at 90%%",
    (_size, host) => {
      const plan = planLimits(host);
      expect(plan.totalMb).toBeLessThanOrEqual(host.memoryMb - plan.reserveMb);
      expect(plan.reserveMb).toBeGreaterThanOrEqual(512);
      for (const name of serviceNames) {
        const limits = plan.services[name];
        expect(limits.cpus).toBeLessThanOrEqual(host.cpus * 0.9);
        expect(limits.memoryMb).toBeGreaterThan(0);
      }
      // Two browsers at their cap, and the service's own process, fit in its container.
      expect(plan.browserCapMb * 2 + 160).toBeLessThanOrEqual(
        plan.services.browser.memoryMb
      );
    }
  );

  it("gives the numbers the founders asked for, a 4 GB host and then an 8 GB one", () => {
    const small = planLimits(hostProfiles["4g"]);
    const large = planLimits(hostProfiles["8g"]);
    expect(small.services.agent.memoryMb).toBe(512);
    expect(small.services.browser.memoryMb).toBe(1024);
    expect(small.services.agent.cpus).toBe(1.8);
    expect(small.browserCapMb).toBe(432);
    expect(large.services.agent.cpus).toBe(3.6);
    expect(large.totalMb).toBeGreaterThan(small.totalMb * 2 - 512);
    console.log(
      `limits: 4 GB host ${String(small.totalMb)} MB of ${String(small.host.memoryMb)} in limits, a browser up to ${String(small.browserCapMb)} MB; 8 GB host ${String(large.totalMb)} MB, a browser up to ${String(large.browserCapMb)} MB`
    );
  });

  it("holds a real store page on the droplet path, and says where it cannot (decision RH9)", () => {
    const small = planLimits(hostProfiles["4g"]);
    expect(small.storePages).toBe(false);
    const droplet = planLimits(hostProfiles["8g"]);
    expect(droplet.storePages).toBe(true);
    expect(droplet.browserCapMb).toBe(storePageMb);
    expect(droplet.browsersAtOnce).toBe(2);
    // The two browsers at a store page's size, and the service's own process, fit its container.
    expect(
      droplet.browserCapMb * droplet.browsersAtOnce + 160
    ).toBeLessThanOrEqual(droplet.services.browser.memoryMb);
    // Every other service keeps at least what it ran healthy on, idle, under Docker (VA10).
    expect(droplet.services.agent.memoryMb).toBeGreaterThanOrEqual(512);
    expect(droplet.services.scheduler.memoryMb).toBeGreaterThanOrEqual(448);
    expect(droplet.services.postgres.memoryMb).toBeGreaterThanOrEqual(640);
    expect(droplet.services.web.memoryMb).toBeGreaterThanOrEqual(320);
    const cell = planLimits({ memoryMb: 16_384, cpus: 4 });
    expect(cell.browsersAtOnce).toBe(4);
    expect(cell.totalMb).toBeLessThanOrEqual(16_384 - cell.reserveMb);
  });

  it("says which plans give a service less than the soak's load held (decision HS15)", () => {
    expect(belowSoakWorkingSet(planLimits(hostProfiles["8g"]))).toEqual([
      "agent",
      "scheduler",
    ]);
    expect(
      belowSoakWorkingSet(planLimits({ memoryMb: 16_384, cpus: 8 }))
    ).toEqual([]);
    // Every plan still holds the soak's light pages in its browser container.
    for (const host of [hostProfiles["8g"], { memoryMb: 16_384, cpus: 8 }]) {
      expect(planLimits(host).services.browser.memoryMb).toBeGreaterThan(
        soakWorkingSetMb.browser
      );
    }
  });

  it("keeps every Node service a quarter above the soak's load on the 16 GB plan, from Postgres's slack (decision HX202)", () => {
    const droplet = planLimits({ memoryMb: 16_384, cpus: 8 });
    for (const name of ["agent", "scheduler", "web"] as const) {
      expect(droplet.services[name].memoryMb).toBeGreaterThanOrEqual(
        soakWorkingSetMb[name] * 1.25
      );
    }
    // By shares alone the scheduler had 1,120 MB against a soak peak of 1,064, and Postgres 1,632
    // against 664: the difference moves, and Postgres keeps twice its own.
    expect(droplet.services.scheduler).toMatchObject({
      memoryMb: 1344,
      heapMb: 784,
    });
    expect(droplet.services.postgres.memoryMb).toBe(1408);
    expect(droplet.services.postgres.memoryMb).toBeGreaterThanOrEqual(
      soakWorkingSetMb.postgres * 2
    );
    expect(droplet.totalMb).toBeLessThanOrEqual(
      droplet.host.memoryMb - droplet.reserveMb
    );
    // Where Postgres cannot spare it, nothing moves: the 8 GB plan is still the one the soak's
    // load killed (HS15), and the 4 GB plan is still compose.yaml's defaults.
    const small = planLimits(hostProfiles["8g"]);
    expect(small.services.scheduler.memoryMb).toBe(544);
    expect(small.services.postgres.memoryMb).toBe(784);
    expect(small.services.agent.memoryMb).toBe(640);
  });

  it("sizes each app heap so that at its whole limit, with what is outside it and a margin, it fits its container (RLY40)", () => {
    // The incident of 2026-12-04: 70% of 1,312 MB was a 912 MB old space, which Node 24 under that
    // cgroup made a 1,008 MB heap; with 305 MB outside it, 1,313 MB, so the kernel killed first.
    expect(912 + 96 + 305).toBeGreaterThan(1312);
    const ruled = ["web", "agent", "scheduler"] as const;
    for (const memoryMb of [16_384, 24_576, 32_768, 65_536]) {
      const plan = planLimits({ memoryMb, cpus: 8 });
      expect(heapShort(plan)).toEqual([]);
      for (const name of ruled) {
        const limits = plan.services[name];
        const heapMb = limits.heapMb ?? Number.POSITIVE_INFINITY;
        expect(
          heapLimitMb(heapMb) + outsideHeapMb[name] + heapMarginMb
        ).toBeLessThanOrEqual(limits.memoryMb);
      }
    }
    // The live plan's numbers: 1,312 MB agents with a 752 MB old space (800 MB in all), 1,344 MB
    // scheduler with 784, and an 816 MB web with 256.
    const live = planLimits({ memoryMb: 16_384, cpus: 8 });
    expect(ruled.map((name) => [name, live.services[name].heapMb])).toEqual([
      ["web", 256],
      ["agent", 752],
      ["scheduler", 784],
    ]);
    // A plan too small for the rule keeps the least each ran on, and says which.
    expect(heapShort(planLimits(hostProfiles["4g"]))).toEqual([
      "web",
      "agent",
      "scheduler",
    ]);
    expect(heapShort(planLimits(hostProfiles["8g"]))).toEqual([
      "web",
      "agent",
      "scheduler",
    ]);
  });

  // RLY56: the media workers' ceiling, counted from the adapter's own figures, and where a plan has
  // no room for it beside a full heap (the cold check of RLY40).
  it("counts the media workers at their ceiling, and names where they do not fit", () => {
    // Two workers of 256 + 16 + 16 MB (`tests/deploy/media-workers.test.ts` holds the adapter's
    // own figures to these); seven at once before, each kind on its own: about 2,000 MB.
    expect(mediaWorkersMb).toBe(576);
    expect(7 * (256 + 16 + 16)).toBeGreaterThan(2000);
    // On the live plan the agents and the scheduler cannot hold a full heap and both workers at
    // their ceiling: an open finding, which a larger container or a measured smaller worker closes.
    const live = planLimits({ memoryMb: 16_384, cpus: 8 });
    expect(mediaShort(live)).toEqual(["agent", "scheduler"]);
    expect(
      heapLimitMb(live.services.agent.heapMb ?? 0) +
        outsideHeapMb.agent +
        mediaWorkersMb -
        live.services.agent.memoryMb
    ).toBe(384);
  });

  it("pins the young space, so the heap's whole limit is what the plan counts on this Node", () => {
    expect(youngGenerationMb).toBe(3 * semiSpaceMb);
    const result = spawnSync(
      process.execPath,
      [
        ...nodeOptionsOf(752).split(" "),
        "-e",
        "process.stdout.write(String(require('node:v8').getHeapStatistics().heap_size_limit))",
      ],
      { encoding: "utf8", env: { NODE_ENV: "test" } }
    );
    expect(result.status).toBe(0);
    expect(Number(result.stdout) / 1024 / 1024).toBe(heapLimitMb(752));
  });

  it("refuses a host too small to run it", () => {
    expect(() => planLimits({ memoryMb: 1024, cpus: 1 })).toThrow(
      "at least 2 GB"
    );
    expect(memoryMbOf("8g")).toBe(8192);
    expect(memoryMbOf("6144m")).toBe(6144);
    expect(memoryMbOf("4")).toBe(4096);
    expect(() => memoryMbOf("lots")).toThrow("Not a size");
  });

  it("gives `docker run` the same limits, and a restart after a failure or an out-of-memory kill", () => {
    const plan = planLimits(hostProfiles["4g"]);
    expect(dockerRunFlags(plan, "browser")).toEqual([
      "--memory=1024m",
      "--memory-swap=1024m",
      "--cpus=1.8",
      "--cpu-shares=512",
      "--pids-limit=2048",
      "--restart=on-failure",
      "--ulimit=core=0",
      "--env=NODE_OPTIONS=--max-old-space-size=704 --max-semi-space-size=16",
      "--shm-size=1g",
      "--env=BROWSER_MEMORY_CAP_MB=432",
      // Two browsers at once on the 4 GB plan: under Docker the 1 GiB container was killed at the
      // 4th, and Chromium's sandbox needs SYS_CHROOT with every other capability dropped (VA10).
      "--env=BROWSER_MAX_OPEN=2",
      "--env=BROWSER_REAP_ORPHANS=1",
      "--cap-drop=ALL",
      "--cap-add=SYS_CHROOT",
      // And the profile compose.yaml gives it, without which Docker Engine's default seccomp
      // refuses the user namespace its sandbox makes (decisions HS11, RN11).
      "--security-opt=seccomp=deploy/seccomp/chromium.json",
    ]);
    expect(
      readFileSync("deploy/seccomp/chromium.json", "utf8").length
    ).toBeGreaterThan(0);
    expect(dockerRunFlags(plan, "postgres")).not.toContain(
      expect.stringContaining("NODE_OPTIONS")
    );
  });
});

describe("compose.yaml", () => {
  it("defaults to the 4 GB host's plan, every variable the plan sets", () => {
    const defaults = defaultsInCompose();
    for (const line of envLines(planLimits(hostProfiles["4g"]))) {
      const [name, value] = line.split("=");
      expect(name && defaults.get(name)).toEqual(new Set([value]));
    }
  });

  it("limits memory, swap, CPU and tasks on every service that stays up, and restarts each", () => {
    for (const name of serviceNames) {
      const block = service(name);
      for (const needed of [
        "mem_limit:",
        "memswap_limit:",
        "cpus:",
        "cpu_shares:",
        "pids_limit:",
      ]) {
        expect(block).toContain(needed);
      }
      const restarts =
        block.includes("restart: unless-stopped") || block.includes("<<: *app");
      expect(restarts).toBe(true);
    }
    expect(compose).toContain("restart: unless-stopped");
    expect(service("agent")).toContain(`replicas: ${String(replicas.agent)}`);
  });

  it("pins every Node service's young space as the plan counts it (RLY40)", () => {
    for (const name of ["web", "browser", "agent", "scheduler"]) {
      const variable = `${name.toUpperCase()}_HEAP_MB`;
      const heap = new RegExp(
        `NODE_OPTIONS: --max-old-space-size=\\$\\{${variable}:-(\\d+)\\} --max-semi-space-size=(\\d+)\\n`,
        "u"
      ).exec(service(name));
      expect(heap?.[2]).toBe(String(semiSpaceMb));
      expect(nodeOptionsOf(Number(heap?.[1]))).toBe(
        `--max-old-space-size=${heap?.[1] ?? ""} --max-semi-space-size=${String(semiSpaceMb)}`
      );
    }
  });

  it("gives the browser service its supervisor's caps and the cgroup's beneath them", () => {
    const block = service("browser");
    expect(block).toContain("BROWSER_MEMORY_CAP_MB:");
    expect(block).toContain("BROWSER_MAX_OPEN:");
    expect(block).toContain('BROWSER_REAP_ORPHANS: "1"');
    expect(block).toContain("oom_score_adj: 500");
    expect(block).toContain("shm_size: 1gb");
  });

  const binary = [
    "/usr/local/bin/docker-compose",
    "/opt/homebrew/bin/docker-compose",
  ].find((path) => existsSync(path));

  it("is what compose itself reads, where this machine has the compose binary", () => {
    if (!binary) {
      process.stderr.write(
        "SKIPPED compose.yaml through `docker-compose config`: no compose binary here; the text checks above still ran.\n"
      );
      return;
    }
    const folder = mkdtempSync(join(tmpdir(), "compose-limits-"));
    try {
      writeFileSync(join(folder, "compose.yaml"), compose);
      mkdirSync(join(folder, "deploy"));
      cpSync("deploy/Caddyfile", join(folder, "deploy/Caddyfile"));
      writeFileSync(
        join(folder, ".env"),
        "POSTGRES_PASSWORD=made-up\nPUBLIC_HOST=example.com\n"
      );
      const config = (extra: string) => {
        writeFileSync(
          join(folder, ".env"),
          `POSTGRES_PASSWORD=made-up\nPUBLIC_HOST=example.com\n${extra}`
        );
        const result = spawnSync(binary, ["config", "--format", "json"], {
          cwd: folder,
          encoding: "utf8",
        });
        expect(result.status).toBe(0);
        return z
          .object({
            services: z.record(
              z.string(),
              z.looseObject({
                mem_limit: z.union([z.number(), z.string()]).optional(),
                memswap_limit: z.union([z.number(), z.string()]).optional(),
                cpus: z.number().optional(),
                restart: z.string().optional(),
              })
            ),
          })
          .parse(JSON.parse(result.stdout)).services;
      };
      const small = config("");
      const plan = planLimits(hostProfiles["4g"]);
      for (const name of serviceNames) {
        expect(Number(small[name]?.mem_limit)).toBe(
          plan.services[name].memoryMb * 1024 * 1024
        );
        expect(small[name]?.memswap_limit).toEqual(small[name]?.mem_limit);
        expect(small[name]?.cpus).toBe(1.8);
        expect(small[name]?.restart).toBe("unless-stopped");
      }
      const large = config(
        `${envLines(planLimits(hostProfiles["8g"])).join("\n")}\n`
      );
      const largePlan = planLimits(hostProfiles["8g"]);
      expect(Number(large.agent?.mem_limit)).toBe(
        largePlan.services.agent.memoryMb * 1024 * 1024
      );
      expect(large.browser?.cpus).toBe(3.6);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
