/**
 * The doctor reads the env files for a person (decisions GDB1, GDB2): a line no name reads fails
 * it, named by file and line number and nothing of the line, and a shell copy that wins over a
 * file is named by name alone and stops nothing. `--file-only`, which `pnpm check` runs, reads no
 * env file. Made-up files and values, built at run time.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { envFileReport } from "@shared/environment/layers";
import type { EnvLayers } from "@shared/environment/layers";
import { processEnvironment } from "@shared/environment/process";
import { runCtl } from "../commands";

const madeUp = (label: string) =>
  ["sk", label, randomBytes(12).toString("hex")].join("-");
const liveKey = madeUp("live");
const deadKey = madeUp("dead");
const shellKey = madeUp("shell");

async function doctor(
  args: readonly string[],
  layers: EnvLayers,
  shell: Readonly<Record<string, string>> = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: () => undefined,
    production: true,
    actor: "test-operator",
    database: undefined,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => Date.parse("2026-11-18T12:00:00Z"),
    envFiles: () => envFileReport(layers, shell, new Set()),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const clean: EnvLayers = {
  role: "builder",
  shared: [`OPENAI_API_KEY=${deadKey}`, "# a comment", ""].join("\n"),
};
/** The audit's shape: the live key on line 3, with no name. */
const nameless: EnvLayers = {
  role: "builder",
  shared: [`OPENAI_API_KEY=${deadKey}`, "", liveKey].join("\n"),
};

describe("the doctor and the env files (GDB1, GDB2)", () => {
  it("passes on clean files", async () => {
    const result = await doctor(["doctor"], clean);
    expect(result.code).toBe(0);
    expect(result.err).not.toContain("env.");
  });

  it("fails on a nameless line, naming the file and line and nothing of it", async () => {
    const result = await doctor(["doctor"], nameless);
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      "error: env.nameless_line: the shared env file (.env.local in the main checkout), line 3, is not NAME=value"
    );
    expect(result.out).toMatch(/failed$/u);
    for (const value of [liveKey, deadKey]) {
      expect(result.out + result.err).not.toContain(value);
    }
  });

  it("names a shell copy that wins, by name only, and stops nothing", async () => {
    const result = await doctor(["doctor"], clean, {
      OPENAI_API_KEY: shellKey,
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "warning: env.shell_wins: this shell sets OPENAI_API_KEY to something other than the env files"
    );
    // A value's length is looked for on the lines about the env files and the key. Anywhere else
    // the same two digits can stand by chance: the policy id on the doctor's first line is a hash
    // of the config, and after a merge it read "...e833e...", which a 33-letter key forbade (A2S1).
    const aboutEnv = `${result.out}\n${result.err}`
      .split("\n")
      .filter(
        (line) => line.includes("env.") || line.includes("OPENAI_API_KEY")
      )
      .join("\n");
    expect(aboutEnv).toContain("env.shell_wins");
    for (const value of [shellKey, deadKey]) {
      expect(result.out + result.err).not.toContain(value);
      expect(aboutEnv).not.toContain(String(value.length));
    }
  });

  it("--file-only reads no env file, so pnpm check is what it was", async () => {
    const result = await doctor(["doctor", "--file-only"], nameless);
    expect(result.code).toBe(0);
    expect(result.out + result.err).not.toContain("env.nameless_line");
  });

  it("says a key that is set is set, not that it works, and where to ask (GDV6)", async () => {
    const out: string[] = [];
    await runCtl(["doctor"], {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => deadKey,
      production: false,
      actor: "test-operator",
      database: undefined,
      print: (line) => out.push(line),
      printError: (line) => out.push(line),
      now: () => Date.parse("2026-11-18T12:00:00Z"),
    });
    const said = out.join("\n");
    expect(said).toContain("built, env set");
    expect(said).not.toContain("env ok");
    expect(said).toContain("pnpm ctl keys");
    expect(said).not.toContain(deadKey);
  });

  it("puts the finding in --json as well", async () => {
    const result = await doctor(["doctor", "--json"], nameless);
    expect(result.code).toBe(1);
    expect(result.out).toContain('"code": "env.nameless_line"');
    expect(result.out).not.toContain(liveKey);
  });
});

/**
 * The real entry point, not a context built by hand (GDV6): `scripts/ctl.ts` run in a made-up
 * checkout, under the preload `pnpm ctl` uses. Every test above hands the doctor `envFiles`
 * itself, which is how a doctor that never ran the check passed them all.
 */
describe("pnpm ctl doctor itself (GDV6)", () => {
  const tree = process.cwd();

  function realDoctor(shell: Readonly<Record<string, string>> = {}) {
    const checkout = mkdtempSync(path.join(tmpdir(), "ctl-env-"));
    try {
      mkdirSync(path.join(checkout, ".git"));
      writeFileSync(
        path.join(checkout, ".env.local"),
        [`OPENAI_API_KEY=${deadKey}`, liveKey, ""].join("\n")
      );
      return spawnSync(
        process.execPath,
        [
          path.join(tree, "node_modules/tsx/dist/cli.mjs"),
          "--tsconfig",
          path.join(tree, "tsconfig.json"),
          "--import",
          path.join(tree, "shared/environment/load-env.ts"),
          path.join(tree, "scripts/ctl.ts"),
          "doctor",
        ],
        {
          cwd: checkout,
          encoding: "utf8",
          env: {
            PATH: processEnvironment().PATH ?? "",
            HOME: tmpdir(),
            NODE_ENV: "production",
            ...shell,
          },
        }
      );
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  }

  it(
    "fails on the made-up checkout's nameless line and names the shell's copy, by number and name",
    { timeout: 60_000 },
    () => {
      const result = realDoctor({ OPENAI_API_KEY: shellKey });
      const said = `${result.stdout}${result.stderr}`;
      expect(result.status).toBe(1);
      expect(said).toContain(
        "error: env.nameless_line: the shared env file (.env.local in the main checkout), line 2, is not NAME=value"
      );
      expect(said).toContain(
        "env.shell_wins: this shell sets OPENAI_API_KEY to something other than the env files"
      );
      for (const value of [liveKey, deadKey, shellKey]) {
        expect(said).not.toContain(value);
      }
    }
  );
});
