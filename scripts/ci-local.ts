/**
 * `pnpm ci:local`: every check, on this machine, under the Node the project pins
 * (`.node-version`) and the pnpm `packageManager` pins (through Node's own corepack), in a
 * fresh copy of the tree with a frozen install. So a missing lockfile entry, a Node 26 habit or a
 * test that only passes on a warm tree shows up here, before a push.
 *
 *   pnpm ci:local                       every step, three at a time
 *   pnpm ci:local --only tests,e2e-gate the steps whose ids start with any of those
 *   pnpm ci:local --jobs 2              at most that many at once
 *   pnpm ci:local --shards 6            the tests split into shards, one shard at a time
 *   pnpm ci:local --keep                keep the copy and its logs, even when everything passes
 *   pnpm ci:local --list                the steps, and nothing run
 *   pnpm ci:local --store <dir>         install from that pnpm store, for a global one that is read-only
 *
 * Every step runs whatever happened to the one before, and the run ends with a table of each step,
 * its time and where its log is. A step that needs what CI has and this machine lacks (Docker) is
 * reported as not run, never as passed. Node is downloaded once from nodejs.org, checked against
 * the release's published SHA-256, and kept in `~/Library/Caches/ultraagent-ci`. It reads no
 * secret, and the copy holds no `.env` file.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ciPlan, readyToStart } from "./lib/ci-plan.ts";
import type { CiStep } from "./lib/ci-plan.ts";
import { processEnvironment } from "../shared/environment/process.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const cache = join(homedir(), "Library", "Caches", "ultraagent-ci");

const caller = processEnvironment();
const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const only = option("--only")?.split(",").filter(Boolean);
const jobs = Math.max(1, Number(option("--jobs") ?? 3) || 3);
const shards = Math.max(1, Number(option("--shards") ?? 1) || 1);
const keep = argv.includes("--keep");
const sharedStore = option("--store");

function run(
  command: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {}
) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repositoryRoot,
    env: options.env ?? caller,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout.slice(-2000)}\n${result.stderr.slice(-2000)}`
    );
  }
  return result.stdout;
}

/** The newest release of the major `.node-version` names, downloaded once and checked. */
async function nodeForCi() {
  const major = readFileSync(join(repositoryRoot, ".node-version"), "utf8")
    .trim()
    .replace(/^v/u, "")
    .split(".")[0];
  if (!major || !/^\d+$/u.test(major)) {
    throw new Error(".node-version should name a Node major, like 24.");
  }
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const platform = process.platform === "darwin" ? "darwin" : "linux";
  const base = `https://nodejs.org/dist/latest-v${major}.x`;
  let sums: string | undefined;
  try {
    const response = await fetch(`${base}/SHASUMS256.txt`);
    if (response.ok) sums = await response.text();
  } catch {
    sums = undefined;
  }
  const pattern = new RegExp(
    `^([0-9a-f]{64})\\s+(node-v(${major}\\.\\d+\\.\\d+)-${platform}-${arch})\\.tar\\.gz$`,
    "mu"
  );
  const match = sums?.match(pattern);
  if (!match) {
    // Offline: the newest one already here will do, and the table says which.
    const kept = existsSync(cache)
      ? readdirSync(cache)
          .filter(
            (name) =>
              name.startsWith(`node-v${major}.`) &&
              name.endsWith(`-${platform}-${arch}`)
          )
          .toSorted()
          .at(-1)
      : undefined;
    if (!kept) {
      throw new Error(
        `Could not read ${base}/SHASUMS256.txt, and no Node ${major} is kept in ${cache}.`
      );
    }
    return join(cache, kept);
  }
  const [, sha, name, version] = match;
  if (!sha || !name || !version)
    throw new Error("A release line did not parse.");
  const folder = join(cache, name);
  if (existsSync(join(folder, "bin", "node"))) return folder;
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, `${name}.tar.gz`);
  console.log(`downloading Node ${version}`);
  const response = await fetch(`${base}/${name}.tar.gz`);
  if (!response.ok || !response.body) {
    throw new Error(`nodejs.org answered ${String(response.status)}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== sha) {
    throw new Error(`Node ${version} did not match its published SHA-256.`);
  }
  writeFileSync(archive, bytes);
  run("tar", ["-xzf", archive, "-C", cache]);
  rmSync(archive, { force: true });
  return folder;
}

/**
 * The pnpm `packageManager` names, from that Node's corepack, as a shim on its own PATH entry.
 * Corepack keeps it in its own default home, not one set here, because a test that starts `pnpm`
 * with a stripped environment (scripts/telegram/tests/process.test.ts) must find the same pnpm
 * already downloaded, and would otherwise sit at corepack's download prompt.
 */
function pnpmFor(node: string) {
  const shims = join(cache, "shims", node.split("/").at(-1) ?? "node");
  mkdirSync(shims, { recursive: true });
  const env = {
    ...caller,
    PATH: `${join(node, "bin")}:${caller.PATH ?? ""}`,
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  };
  run(
    join(node, "bin", "corepack"),
    ["enable", "--install-directory", shims, "pnpm"],
    {
      env,
    }
  );
  return { shims, env };
}

/** Tracked files and new ones git does not ignore: what a push would carry, and nothing built. */
function copyTree() {
  const copy = mkdtempSync(join(tmpdir(), "ci-local-"));
  const tree = join(copy, "tree");
  const listed = run("git", ["ls-files", "-z", "-co", "--exclude-standard"])
    .split("\0")
    .filter(Boolean);
  for (const path of listed) {
    const from = join(repositoryRoot, path);
    // A deleted file still listed by git, or a folder that is a submodule.
    if (!existsSync(from)) continue;
    const to = join(tree, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  return { copy, tree, files: listed.length };
}

interface Outcome {
  readonly step: CiStep;
  readonly status: "pass" | "FAIL" | "not run";
  readonly ms: number;
  readonly log: string;
  readonly note?: string;
}

function startStep(
  step: CiStep,
  input: {
    readonly tree: string;
    readonly logs: string;
    readonly env: NodeJS.ProcessEnv;
  }
) {
  const log = join(
    input.logs,
    `${step.id.replaceAll(/[^a-z0-9]+/giu, "-")}.log`
  );
  const started = Date.now();
  if (step.needs === "docker") {
    const docker = spawnSync("docker", ["version"], { stdio: "ignore" });
    if (docker.status !== 0) {
      return Promise.resolve<Outcome>({
        step,
        status: "not run",
        ms: 0,
        log,
        note: "no Docker on this machine; it runs only where Docker is",
      });
    }
  }
  const out = createWriteStream(log);
  const [command, ...args] = step.argv;
  if (!command) throw new Error(`${step.id} has nothing to run.`);
  const child = spawn(command, args, {
    cwd: input.tree,
    env: input.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(out, { end: false });
  child.stderr.pipe(out, { end: false });
  return new Promise<Outcome>((resolve) => {
    child.once("close", (code) => {
      out.end();
      resolve({
        step,
        status: code === 0 ? "pass" : "FAIL",
        ms: Date.now() - started,
        log,
      });
    });
  });
}

async function main() {
  const plan = ciPlan({ shards }).filter(
    (step) => !only || only.some((prefix) => step.id.startsWith(prefix))
  );
  if (argv.includes("--list")) {
    for (const step of plan) {
      console.log(
        `${step.id.padEnd(22)} ${step.job.padEnd(11)} ${step.argv.join(" ")}${step.after.length > 0 ? `   after ${step.after.join(", ")}` : ""}`
      );
    }
    return;
  }
  // A step left out by --only is not waited for.
  const ids = new Set(plan.map((step) => step.id));
  const runnable = plan.map((step): CiStep =>
    Object.assign({}, step, {
      after: step.after.filter((id) => ids.has(id)),
    })
  );

  const node = await nodeForCi();
  const { shims, env: nodeEnv } = pnpmFor(node);
  const env: NodeJS.ProcessEnv = {
    ...nodeEnv,
    PATH: `${shims}:${join(node, "bin")}:${caller.PATH ?? ""}`,
    CI: "true",
  };
  const nodeVersion = run(join(node, "bin", "node"), ["--version"]).trim();
  const { copy, tree, files } = copyTree();
  const logs = join(copy, "logs");
  mkdirSync(logs);
  const pnpmVersion = run("pnpm", ["--version"], { cwd: tree, env }).trim();
  console.log(
    `Node ${nodeVersion}, pnpm ${pnpmVersion}, ${String(files)} files copied to ${tree}`
  );

  const installStarted = Date.now();
  // Where the global pnpm store is read-only, `--store` names another, and the copy names it in its
  // own workspace file. A flag would reach only this install, and any later `pnpm` a test starts
  // with a stripped environment would try to install again into the read-only store and fail.
  if (sharedStore !== undefined) {
    appendFileSync(
      join(tree, "pnpm-workspace.yaml"),
      `\n# Added by pnpm ci:local, in this copy only.\nstoreDir: ${JSON.stringify(sharedStore)}\n`
    );
  }
  const install = spawnSync("pnpm", ["install", "--frozen-lockfile"], {
    cwd: tree,
    env,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const installSeconds = Math.round((Date.now() - installStarted) / 1000);
  writeFileSync(
    join(logs, "install.log"),
    `${install.stdout}\n${install.stderr}`
  );
  console.log(
    `install ${install.status === 0 ? "pass" : "FAIL"} in ${String(installSeconds)} s`
  );
  const outcomes: Outcome[] = [];
  if (install.status === 0) {
    const done = new Set<string>();
    const running = new Map<string, Promise<Outcome>>();
    /* oxlint-disable eslint/no-await-in-loop -- Each step starts once the ones it waits for end. */
    for (;;) {
      for (const step of readyToStart(runnable, {
        done,
        running: new Set(running.keys()),
        jobs,
      })) {
        console.log(`start ${step.id}`);
        running.set(step.id, startStep(step, { tree, logs, env }));
      }
      if (running.size === 0) break;
      const finished = await Promise.race(running.values());
      running.delete(finished.step.id);
      done.add(finished.step.id);
      outcomes.push(finished);
      console.log(
        `${finished.status.padEnd(7)} ${finished.step.id} in ${String(Math.round(finished.ms / 1000))} s`
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  console.log(
    `\n| Step | Job | Result | Seconds | Log |\n|---|---|---|---|---|`
  );
  console.log(
    `| install | all | ${install.status === 0 ? "pass" : "FAIL"} | ${String(installSeconds)} | ${join(logs, "install.log")} |`
  );
  for (const outcome of outcomes) {
    console.log(
      `| ${outcome.step.id} | ${outcome.step.job} | ${outcome.status} | ${String(Math.round(outcome.ms / 1000))} | ${outcome.note ?? outcome.log} |`
    );
  }
  const failed =
    install.status !== 0 || outcomes.some(({ status }) => status === "FAIL");
  if (failed || keep) {
    console.log(`\nThe copy and its logs stay in ${copy}`);
  } else {
    rmSync(copy, { recursive: true, force: true });
  }
  if (failed) process.exitCode = 1;
}

await main();
