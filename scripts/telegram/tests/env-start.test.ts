/**
 * `pnpm dev:telegram`'s start says what the env files and the shell do to the bot's settings
 * (decisions GDB1, GDB2): a line no name reads, by file and line number, and a name the shell sets
 * over the file's value, by name alone. It warns and stops nothing. The real script under the real
 * preload, in a made-up checkout with made-up values built here, and with no bot token, so it
 * stops at its own first check and starts nothing.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { processEnvironment } from "@shared/environment/process";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const madeUp = (label: string) =>
  ["sk", label, randomBytes(12).toString("hex")].join("-");
const liveKey = madeUp("live");
const deadKey = madeUp("dead");
const shellKey = madeUp("shell");

const scratch = mkdtempSync(
  join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "env-start-")
);
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("pnpm dev:telegram names the env files' faults at its start (GDB1, GDB2)", () => {
  it("names the nameless line and the shell's copy, and nothing of either", () => {
    const checkout = join(scratch, "main");
    mkdirSync(join(checkout, ".git"), { recursive: true });
    writeFileSync(
      join(checkout, ".env.local"),
      [`OPENAI_API_KEY=${deadKey}`, liveKey, ""].join("\n")
    );
    const run = spawnSync(
      process.execPath,
      [
        join(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
        "--tsconfig",
        join(repositoryRoot, "tsconfig.json"),
        "--import",
        join(repositoryRoot, "shared/environment/load-env.ts"),
        join(repositoryRoot, "scripts/dev-telegram.ts"),
      ],
      {
        cwd: checkout,
        encoding: "utf8",
        timeout: 60_000,
        env: {
          PATH: processEnvironment().PATH ?? "",
          NODE_ENV: "development",
          LOCAL_STATE_DIR: join(scratch, "state"),
          OPENAI_API_KEY: shellKey,
        },
      }
    );
    // No bot token, so it stops at its own first check, after the env lines.
    expect(run.status).toBe(2);
    expect(run.stdout).toContain(
      "env.nameless_line: the shared env file (.env.local in the main checkout), line 2,"
    );
    expect(run.stdout).toContain(
      "env.shell_wins: this shell sets OPENAI_API_KEY to something other than the env files"
    );
    const printed = `${run.stdout}\n${run.stderr}`;
    for (const value of [liveKey, deadKey, shellKey]) {
      expect(printed).not.toContain(value);
    }
  }, 90_000);
});

/**
 * The agent `pnpm dev:telegram` starts serves the founders' real accounts, so it never starts with
 * their vault and connector secrets sealed under the default key (cold audit 350).
 */
describe("pnpm dev:telegram without SECRET_ENCRYPTION_KEY", () => {
  it("refuses with exit 2 and starts nothing", () => {
    const checkout = join(scratch, "no-key");
    mkdirSync(join(checkout, ".git"), { recursive: true });
    writeFileSync(join(checkout, ".env.local"), "");
    const run = spawnSync(
      process.execPath,
      [
        join(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
        "--tsconfig",
        join(repositoryRoot, "tsconfig.json"),
        "--import",
        join(repositoryRoot, "shared/environment/load-env.ts"),
        join(repositoryRoot, "scripts/dev-telegram.ts"),
      ],
      {
        cwd: checkout,
        encoding: "utf8",
        timeout: 60_000,
        env: {
          PATH: processEnvironment().PATH ?? "",
          NODE_ENV: "development",
          LOCAL_STATE_DIR: join(scratch, "state-no-key"),
          TELEGRAM_BOT_TOKEN: madeUp("bot"),
          TELEGRAM_WEBHOOK_SECRET_TOKEN: madeUp("hook"),
          OPENAI_API_KEY: madeUp("model"),
        },
      }
    );
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(
      "dev:telegram serves real accounts: set SECRET_ENCRYPTION_KEY in your shell (keep it in your secrets store) so their secrets are not sealed under the default key."
    );
    expect(run.stdout).not.toContain("Postgres");
  }, 90_000);
});
