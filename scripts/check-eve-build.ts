/**
 * `pnpm check:eve-build`: the bot's own `eve build`, with the build heap, as a merge gate beside
 * `pnpm check` and `pnpm build` (decision OPS3-5). `pnpm build` runs only `next build`, so an agent
 * that no longer compiled was found only when an e2e script or a local bot built it. Run
 * locally; there is no hosted job.
 *
 *   pnpm check:eve-build               this checkout
 *   pnpm check:eve-build --dir <app>   another eve app, as the gate's own test builds one
 *
 * Exit 1 when the build fails, or when it leaves no server made by this run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHeap } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const at = process.argv.indexOf("--dir");
const dir = at === -1 ? repositoryRoot : resolve(process.argv[at + 1] ?? "");
const bin = (name: string) =>
  join(repositoryRoot, "node_modules", ".bin", name);
const server = join(dir, ".output", "server", "index.mjs");

const started = Date.now();
// A gate hands its build the caller's environment, with the heap. Importing the agent reads these
// and building it uses none of them, so where the caller set none it gets the same stand-ins
// `next.config.ts` gives a production build, and a clean clone builds with nothing set (R3BX6).
const caller = processEnvironment();
const importOnly = {
  DATABASE_URL: "postgresql://build:build@127.0.0.1:9/build",
  BETTER_AUTH_URL: "https://build.invalid",
  BETTER_AUTH_SECRET: "not-a-secret-only-for-importing-at-build",
  SECRET_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
};
const built = spawnSync(bin("eve"), ["build"], {
  cwd: dir,
  env: { ...importOnly, ...caller, ...buildHeap, EVE_TELEMETRY_DISABLED: "1" },
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
  stdio: ["ignore", "pipe", "pipe"],
});
const output = `${built.stdout}\n${built.stderr}`;

// A server left by an earlier build is not this one's.
const fresh = existsSync(server) && statSync(server).mtimeMs >= started - 1000;
if (built.status !== 0 || !fresh) {
  console.error(output.slice(-6000));
  console.error(
    built.status === 0
      ? "eve build failed: it made no server."
      : `eve build failed: exit ${String(built.status ?? built.signal)}.`
  );
  process.exit(1);
}
console.log("eve build passed.");
