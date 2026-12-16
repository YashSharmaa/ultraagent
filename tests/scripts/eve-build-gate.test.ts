/**
 * The eve build gate (decision OPS3-5): `pnpm check:eve-build` runs the bot's own `eve build` with
 * the build heap, which `pnpm build` (only `next build`) never did. Two small apps of their own on
 * the installed framework, offline: one that builds, which passes, and the same app with an agent
 * that imports a file that is not there, which fails the gate with exit 1.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

const root = process.cwd();
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function appWith(agent: string) {
  const folder = mkdtempSync(join(tmpdir(), "eve-build-gate-"));
  folders.push(folder);
  const files = {
    "package.json": JSON.stringify({
      name: "eve-build-gate-probe",
      private: true,
      type: "module",
      dependencies: { eve: "*" },
    }),
    "tsconfig.json": JSON.stringify({ compilerOptions: {} }),
    "agent/instructions.md": "You are a probe. Answer in one short line.\n",
    "agent/agent.ts": agent,
    // The compiler's model catalog, fresh and empty, so the build asks AI Gateway for nothing.
    ".eve/cache/model-catalog.json": JSON.stringify({
      fetchedAt: new Date().toISOString(),
      kind: "eve-model-catalog-cache",
      models: [],
      providerAliases: {},
      version: 2,
    }),
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  symlinkSync(
    join(root, "node_modules"),
    join(folder, "node_modules"),
    "junction"
  );
  return folder;
}

function gate(folder: string) {
  const result = spawnSync(
    join(root, "node_modules/.bin/tsx"),
    [join(root, "scripts/check-eve-build.ts"), "--dir", folder],
    {
      cwd: root,
      encoding: "utf8",
      /* oxlint-disable eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- a standalone process's own bootstrap. */
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        NODE_ENV: "production",
      },
      /* oxlint-enable eslint/no-restricted-properties, turbo/no-undeclared-env-vars */
      timeout: 240_000,
    }
  );
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

const goodAgent = `import { defineAgent } from "eve";
import { mockModel } from "eve/evals";

export default defineAgent({
  defaultTools: false,
  model: mockModel("ok"),
  modelContextWindowTokens: 1_000_000,
});
`;

describe("the eve build gate", () => {
  it("is a merge gate beside pnpm check", () => {
    const scripts = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
      ).scripts;
    expect(scripts["check:eve-build"]).toBe("tsx scripts/check-eve-build.ts");
    for (const doc of ["AGENTS.md", "CONTRIBUTING.md"])
      expect(readFileSync(join(root, doc), "utf8")).toContain(
        "pnpm check:eve-build"
      );
  });

  it("passes an app that builds", () => {
    const { status, output } = gate(appWith(goodAgent));
    expect(output).toContain("eve build passed.");
    expect(status).toBe(0);
  }, 240_000);

  it("fails on an eve build error", () => {
    const broken = goodAgent.replace(
      'import { mockModel } from "eve/evals";',
      'import { mockModel } from "eve/evals";\nimport { gone } from "./lib/not-there";\nvoid gone;'
    );
    const { status, output } = gate(appWith(broken));
    expect(output).toContain("eve build failed");
    expect(status).toBe(1);
  }, 240_000);
});
