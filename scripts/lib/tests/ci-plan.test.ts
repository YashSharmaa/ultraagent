import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ciPlan,
  readyToStart,
  realStackScripts,
  staticTasks,
  testShards,
  testWorkers,
} from "../ci-plan";

const root = new URL("../../../", import.meta.url);
const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
const dockerignore = readFileSync(new URL(".dockerignore", root), "utf8");
const pkg = z
  .object({
    scripts: z.record(z.string(), z.string()),
    packageManager: z.string(),
  })
  .parse(JSON.parse(readFileSync(new URL("package.json", root), "utf8")));

describe("pnpm ci:local", () => {
  it("runs real-stack scripts that each exist", () => {
    for (const script of realStackScripts) {
      expect(pkg.scripts[`test:e2e-${script}`]).toBeDefined();
    }
  });

  it("runs static tasks that, with the tests, are all of pnpm check", () => {
    const check = pkg.scripts.check?.replace("turbo run ", "").split(/\s+/u);
    // test:app is the shards and check:controls its own part.
    expect(new Set(check)).toEqual(
      new Set([...staticTasks, "test:app", "check:controls"])
    );
  });

  it("splits the tests into shards when asked", () => {
    const planned = ciPlan({ shards: testShards }).filter((step) =>
      step.id.startsWith("tests ")
    );
    expect(planned).toHaveLength(testShards);
    expect(planned[1]?.argv).toContain(`--shard=2/${String(testShards)}`);
    expect(planned[1]?.argv).toContain(`--maxWorkers=${String(testWorkers)}`);
  });

  it("runs the tests through the machine-wide gate lock, as pnpm check does (S5, B2V15)", () => {
    for (const shards of [1, testShards]) {
      const tests = ciPlan({ shards }).filter(
        (step) => step.id === "tests" || step.id.startsWith("tests ")
      );
      expect(tests.length).toBeGreaterThan(0);
      for (const step of tests) {
        expect(
          step.argv.slice(0, 5),
          "pnpm ci:local ran the whole test suite beside another gate's, which is what lost S5's gates"
        ).toEqual([
          "node",
          "--experimental-strip-types",
          "scripts/gate-lock.ts",
          "gate",
          "--",
        ]);
      }
    }
  });

  it("never lets two scripts build into one tree or share a port at once", () => {
    const plan = ciPlan({ shards: 1 });
    const market = plan.find((step) => step.id === "e2e-market");
    expect(market?.after).toEqual(["e2e-gate", "e2e-ops"]);
    const first = readyToStart(plan, {
      done: new Set(),
      running: new Set(),
      jobs: 99,
    });
    expect(first.map((step) => step.id)).not.toContain("e2e-market");
    const later = readyToStart(plan, {
      done: new Set(["e2e-gate", "e2e-ops"]),
      running: new Set(),
      jobs: 99,
    });
    expect(later.map((step) => step.id)).toContain("e2e-market");
  });

  it("starts no more than it is allowed at once", () => {
    const plan = ciPlan({ shards: 1 });
    expect(
      readyToStart(plan, { done: new Set(), running: new Set(), jobs: 3 })
    ).toHaveLength(3);
    expect(
      readyToStart(plan, {
        done: new Set(),
        running: new Set(["a", "b", "c"]),
        jobs: 3,
      })
    ).toHaveLength(0);
  });

  it("reports a step that needs Docker as one that needs it", () => {
    expect(
      ciPlan({ shards: 1 }).find((step) => step.id === "image")?.needs
    ).toBe("docker");
  });
});

describe("the image", () => {
  const stages = [...dockerfile.matchAll(/^FROM (\S+) AS (\S+)$/gmu)].map(
    ([, from, name]) => ({ from, name })
  );

  it("ships the runtime stage by default, which compose builds", () => {
    expect(stages.at(-1)?.name).toBe("runtime");
    expect(stages.map(({ name }) => name)).toEqual([
      "base",
      "os",
      "deps",
      "build",
      "check",
      "runtime",
    ]);
  });

  it("runs pnpm check and production on the same system, Chromium and ffmpeg included", () => {
    expect(stages.find(({ name }) => name === "check")?.from).toBe("os");
    expect(stages.find(({ name }) => name === "runtime")?.from).toBe("os");
    const os = dockerfile.slice(
      dockerfile.indexOf("AS os"),
      dockerfile.indexOf("AS deps")
    );
    for (const tool of ["chromium", "ffmpeg"]) expect(os).toContain(tool);
    expect(os).toContain("CHROMIUM_PATH=/usr/bin/chromium");
  });

  it("runs as node in both, so Chromium keeps its sandbox", () => {
    for (const stage of ["check", "runtime"]) {
      const from = dockerfile.indexOf(`AS ${stage}`);
      const next = dockerfile.indexOf("\nFROM ", from);
      expect(dockerfile.slice(from, next === -1 ? undefined : next)).toMatch(
        /^USER node$/mu
      );
    }
  });

  it("carries into the check stage what the tests read, and ships none of it", () => {
    const lines = dockerignore.split("\n").map((line) => line.trim());
    for (const read of [".github", "compose.yaml", "Dockerfile"]) {
      expect(lines).not.toContain(read);
      expect(dockerfile).toMatch(
        new RegExp(`rm -rf [^\\n]*${read.replace(".", "\\.")}`, "u")
      );
    }
    expect(lines).toContain("!.env.production.example");
    expect(lines).toContain(".env");
  });

  it("downloads packages from the lockfile alone, before the source arrives", () => {
    const deps = dockerfile.slice(
      dockerfile.indexOf("AS deps"),
      dockerfile.indexOf("AS build")
    );
    expect(deps).toContain(
      "COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./"
    );
    expect(deps).not.toContain("COPY . .");
    expect(dockerfile).toContain("pnpm install --frozen-lockfile --offline");
    expect(dockerfile).toContain(
      `pnpm@${pkg.packageManager.split("@")[1] ?? "missing"}`
    );
  });
});
