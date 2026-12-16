/**
 * The env files' shape and the shell's copies over them (decisions GDB1, GDB2). The fresh-eyes
 * audit of 2026-11-18 found the shared file holding a dead key under its name and the live one on a
 * line with no name, which `parseEnv` skips without a word, and the bot working only because the
 * shell that started it held the live key. These hold that a nameless line is named by its file and
 * number and nothing of it, and that a shell copy that wins is named by name alone. Every value is
 * made up at run time, on made-up files.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { envFileLines, envFileReport, namelessLines } from "./layers";
import { processEnvironment } from "./process";

/** A made-up key, shaped like a vendor's, built here and written nowhere else. */
const madeUp = (label: string) =>
  ["sk", label, randomBytes(12).toString("hex")].join("-");

const liveKey = madeUp("live");
const deadKey = madeUp("dead");
const shellKey = madeUp("shell");
const sameValue = madeUp("same");

/** The audit's shape: a dead key under its name, and the live one on line 4 with none. */
const sharedText = [
  "# made-up shared file",
  `OPENAI_API_KEY=${deadKey}`,
  "",
  liveKey,
  `export BRAVE_SEARCH_API_KEY=${madeUp("search")}`,
  `MULTI="first`,
  `second"`,
  `GIPHY_API_KEY=${sameValue}`,
  `  # an indented comment`,
  `RESEND_API_KEY = ${madeUp("mail")}`,
].join("\n");

const everyValue = [liveKey, deadKey, shellKey, sameValue];

function printedOf(lines: ReturnType<typeof envFileLines>) {
  return [...lines.errors, ...lines.notes]
    .map((line) => `${line.code}: ${line.detail}`)
    .join("\n");
}

describe("a line nothing reads fails, by file and number alone (GDB1)", () => {
  it("names the nameless line and no other", () => {
    expect(namelessLines(sharedText)).toEqual([4]);
  });

  it("agrees with parseEnv on every line it lets through", () => {
    // Every name the check accepts is one Node reads, and the nameless line is the one it drops.
    const read = parseEnv(sharedText);
    expect(Object.keys(read).toSorted()).toEqual([
      "BRAVE_SEARCH_API_KEY",
      "GIPHY_API_KEY",
      "MULTI",
      "OPENAI_API_KEY",
      "RESEND_API_KEY",
    ]);
    expect(Object.values(read)).not.toContain(liveKey);
  });

  it.each([
    ["a bare value", "made-up-without-a-name"],
    ["a value after an equals sign alone", "=made-up"],
    ["a name with a space in it", "TWO WORDS=made-up"],
    ["a name that starts with a digit", "1KEY=made-up"],
    ["a colon in place of an equals sign", "KEY: made-up"],
  ])("finds %s", (_label, line) => {
    expect(namelessLines(["A=1", line, "B=2"].join("\n"))).toEqual([2]);
  });

  it("says file and line and never a character of the line", () => {
    const report = envFileReport(
      { role: "builder", shared: sharedText },
      {},
      new Set()
    );
    const lines = envFileLines(report);
    expect(lines.errors.map((line) => line.code)).toEqual([
      "env.nameless_line",
    ]);
    expect(lines.errors[0]?.detail).toContain(
      "the shared env file (.env.local in the main checkout), line 4,"
    );
    const printed = printedOf(lines);
    for (const value of everyValue) expect(printed).not.toContain(value);
    expect(printed).not.toContain("sk-");
  });

  it("checks the bot's own file too, as its own", () => {
    const report = envFileReport(
      {
        role: "bot",
        shared: "A=1",
        own: ["COMPUTE_POD_URL=http://127.0.0.1:1", "orphan"].join("\n"),
      },
      {},
      new Set()
    );
    expect(report.nameless).toEqual([{ file: "own", line: 2 }]);
  });
});

describe("the env examples hold only lines something reads (GDB1)", () => {
  it.each([".env.example", ".env.production.example"])("%s", (file) => {
    expect(namelessLines(readFileSync(file, "utf8"))).toEqual([]);
  });
});

describe("a shell copy that wins is named, by name only (GDB2)", () => {
  // The shell holds a different OPENAI_API_KEY and the same GIPHY_API_KEY; the preload filled the
  // rest from the file.
  const env = {
    OPENAI_API_KEY: shellKey,
    GIPHY_API_KEY: sameValue,
    BRAVE_SEARCH_API_KEY: "filled-by-the-file",
  };
  const fileValues = parseEnv(sharedText);
  const filled = new Set(["BRAVE_SEARCH_API_KEY", "MULTI", "RESEND_API_KEY"]);
  const shellEnv = {
    ...env,
    BRAVE_SEARCH_API_KEY: fileValues.BRAVE_SEARCH_API_KEY,
    MULTI: fileValues.MULTI,
    RESEND_API_KEY: fileValues.RESEND_API_KEY,
  };

  it("names the one that differs, and counts the one the shell set the same", () => {
    const report = envFileReport(
      { role: "builder", shared: sharedText },
      shellEnv,
      filled
    );
    expect(report.shellDiffers).toEqual(["OPENAI_API_KEY"]);
    expect(report.shellSame).toBe(1);
  });

  it("prints no value, no length and no hash of one", () => {
    const report = envFileReport(
      { role: "builder", shared: sharedText },
      shellEnv,
      filled
    );
    const printed = printedOf(envFileLines(report));
    expect(printed).toContain(
      "env.shell_wins: this shell sets OPENAI_API_KEY to something other than the env files"
    );
    expect(printed).toContain("also sets 1 of the names");
    for (const value of everyValue) {
      expect(printed).not.toContain(value);
      expect(printed).not.toContain(String(value.length));
    }
  });
});

describe("the preload records what it filled, so a start can tell the shell's copies (GDB2)", () => {
  const root = mkdtempSync(
    path.join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "env-files-")
  );
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("a script under the preload sees the shell's differing copy named, and nothing of it", () => {
    const main = path.join(root, "main");
    mkdirSync(path.join(main, ".git"), { recursive: true });
    writeFileSync(path.join(main, ".env.local"), sharedText);
    const probe = path.join(root, "probe.mts");
    const here = path.resolve("shared/environment");
    writeFileSync(
      probe,
      [
        `import { envFileLines, envFileReport, readLayers } from ${JSON.stringify(path.join(here, "layers.ts"))};`,
        `import { namesFilledFromFiles, processEnvironment } from ${JSON.stringify(path.join(here, "process.ts"))};`,
        "const lines = envFileLines(envFileReport(readLayers(process.cwd()), processEnvironment(), namesFilledFromFiles()));",
        "for (const line of [...lines.errors, ...lines.notes]) process.stdout.write(`${line.code}: ${line.detail}\\n`);",
      ].join("\n")
    );
    const out = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        "--import",
        path.join(here, "load-env.ts"),
        probe,
      ],
      {
        cwd: main,
        env: {
          PATH: processEnvironment().PATH ?? "",
          NODE_ENV: "test",
          OPENAI_API_KEY: shellKey,
          GIPHY_API_KEY: sameValue,
        },
        encoding: "utf8",
      }
    );
    expect(out.stderr).toBe("");
    expect(out.stdout).toContain("line 4,");
    expect(out.stdout).toContain("this shell sets OPENAI_API_KEY to something");
    // GIPHY_API_KEY the shell set; the rest the preload filled, so they are not the shell's.
    expect(out.stdout).toContain("also sets 1 of the names");
    for (const value of everyValue) expect(out.stdout).not.toContain(value);
  });
});
