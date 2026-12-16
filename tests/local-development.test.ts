import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SUPERVISOR_TEST_TIMEOUT_MS,
  waitForSupervisorClose,
  waitForSupervisorLogEntry,
} from "./helpers/supervisor-process";

const temporaryDirectories: string[] = [];

/** Whether a script's entry file reads a key itself, or hands a composition the environment's. */
async function readsKeys(file: string) {
  const text = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
  return (
    /readEnv:\s*readEnvironmentVariable\b/u.test(text) ||
    /readEnvironmentVariable\(\s*"[A-Z0-9_]*(?:_API_KEY|_TOKEN|_SECRET|_KEY)"/u.test(
      text
    )
  );
}
const supervisorTestOptions = { timeout: SUPERVISOR_TEST_TIMEOUT_MS };

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { force: true, recursive: true });
    })
  );
});

describe("local development", supervisorTestOptions, () => {
  it("loads the env files through the layered preload, never Node's own flag (LEV1)", async () => {
    const packageManifest = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          await readFile(new URL("../package.json", import.meta.url), "utf8")
        )
      );
    const scripts = Object.entries(packageManifest.scripts);

    // Node's `--env-file` reads one file: in the bot's tree that is its wiring alone, and the
    // shared keys would be missing. The preload reads both layers (WCF3, WCF4).
    expect(
      scripts
        .filter(([, command]) => command.includes("--env-file"))
        .map(([name]) => name)
    ).toEqual([]);
    for (const name of ["dev", "dev:telegram", "ctl"]) {
      expect(packageManifest.scripts[name]).toContain(
        "--import ./shared/environment/load-env.ts"
      );
    }
  });

  // A script that reads a key itself, or hands a composition the environment's keys, loads both
  // layers through the preload; without it, in the bot's tree it reads the wiring alone, and
  // anywhere it misses the shared keys (cold audit 162, scripts-db-tests-9).
  it("loads both env layers in every script that reads keys, but the reviewed keyless ones", async () => {
    const packageManifest = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          await readFile(new URL("../package.json", import.meta.url), "utf8")
        )
      );
    /** Reviewed: they read no key from an env file, by design. */
    const keyless = new Map([
      ["ctl:doctor", "--file-only reads no env at all, as in CI"],
      [
        "seed:telemetry-day",
        "made-up rows in a throwaway Postgres, with the hash key given on its own command line",
      ],
    ]);
    const missing: string[] = [];
    for (const [name, written] of Object.entries(packageManifest.scripts)) {
      // The gate lock starts a test run or a lane (B2T1); what it starts is the entry that reads keys.
      const command = written.replace(
        /^node --experimental-strip-types scripts\/gate-lock\.ts (?:gate|lane) -- /u,
        ""
      );
      const entry =
        /(?:^|&& |; )(?:tsx|node(?: --experimental-strip-types)?)(?:\s+--import\s+\S+)?\s+((?:scripts|evals)\/\S+\.ts)/u.exec(
          command
        )?.[1];
      if (entry === undefined || keyless.has(name)) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- A few dozen small reads, in order.
      if (!(await readsKeys(entry))) continue;
      if (!command.includes("--import ./shared/environment/load-env.ts"))
        missing.push(name);
    }
    expect(missing).toEqual([]);
    // Each reviewed one is still a script, so the list only shrinks.
    for (const name of keyless.keys())
      expect(packageManifest.scripts[name]).toBeDefined();
  });

  it("starts the whole test run and every lane through the gate lock (B2T1)", async () => {
    const { scripts } = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          await readFile(new URL("../package.json", import.meta.url), "utf8")
        )
      );
    expect(scripts["test:app"]).toBe(
      "node --experimental-strip-types scripts/gate-lock.ts gate -- vitest run"
    );
    // A lane that takes the lane lock itself, by `takeGateLock`, with why no wrapper: each is
    // checked below to be started as named and to take it in its own source. None does today.
    const locksItself = new Map<
      string,
      { readonly command: string; readonly source: string }
    >();
    const unlocked = Object.entries(scripts)
      .filter(([name]) => name.startsWith("test:e2e-"))
      .filter(
        ([name, command]) =>
          !command.startsWith(
            "node --experimental-strip-types scripts/gate-lock.ts lane -- "
          ) && locksItself.get(name)?.command !== command
      )
      .map(([name]) => name);
    expect(unlocked).toEqual([]);
    expect(
      [...locksItself.keys()].filter((name) => scripts[name] === undefined)
    ).toEqual([]);
    const sources = await Promise.all(
      [...locksItself.values()].map(({ source }) =>
        readFile(new URL(`../${source}`, import.meta.url), "utf8")
      )
    );
    for (const text of sources)
      expect(text).toMatch(/takeGateLock\(\{[^}]*kind: "lane"/u);
  });

  // The builders' worktrees sit inside the main checkout: a run there must never pick up their
  // copies of every test (cold audit 354).
  it("never collects a test from a worktree inside the checkout", async () => {
    const { default: config } = await import("../vitest.config");
    expect(config.test?.exclude).toEqual(
      expect.arrayContaining([".worktrees/**", "**/.worktrees/**"])
    );
    expect(config.test?.exclude).toEqual(
      expect.arrayContaining(["**/node_modules/**"])
    );
  });

  it("owns the PostgreSQL lifecycle around the application process", async () => {
    const [compose, developmentScript, packageManifestSource] =
      await Promise.all([
        readFile(new URL("../compose.dev.yaml", import.meta.url), "utf8"),
        readFile(new URL("../scripts/dev.ts", import.meta.url), "utf8"),
        readFile(new URL("../package.json", import.meta.url), "utf8"),
      ]);
    const packageManifest = z
      .object({ scripts: z.object({ dev: z.string() }) })
      .parse(JSON.parse(packageManifestSource));

    expect(packageManifest.scripts.dev).toBe(
      "node --import ./shared/environment/load-env.ts scripts/dev.ts"
    );
    expect(compose).toContain("image: postgres:17-alpine");
    expect(compose).toContain('"127.0.0.1::5432"');
    expect(compose).toContain("postgres-data:/var/lib/postgresql/data");
    expect(compose).toContain("pg_isready -U postgres -d agent");

    const start = developmentScript.indexOf(
      'composeArguments("up", "--detach", "--wait")'
    );
    const port = developmentScript.indexOf(
      'composeArguments("port", "postgres", "5432")'
    );
    const migrate = developmentScript.indexOf('["db:migrate"]');
    const application = developmentScript.indexOf('["dev:app"]');
    const stop = developmentScript.indexOf('composeArguments("down")');

    expect(start).toBeGreaterThan(-1);
    expect(port).toBeGreaterThan(-1);
    expect(migrate).toBeGreaterThan(start);
    expect(application).toBeGreaterThan(migrate);
    expect(stop).toBeGreaterThan(application);
    expect(developmentScript).toContain('createHash("sha256")');
    expect(developmentScript).toContain("DATABASE_URL: localDatabaseUrl");
    expect(developmentScript).toContain(
      "DATABASE_URL_UNPOOLED: localDatabaseUrl"
    );
  });

  it("tears Compose down when interrupted during startup", async () => {
    const result = await interruptDuringStartup();

    expect(result.code).toBe(0);
    expectIsolatedLifecycle(result.commands);
  });

  it("does not need a Kernel key: a missing one only makes browser work unavailable", async () => {
    const result = await runWithoutKernelApiKey();

    expect(result.code).toBe(0);
    expect(result.commands).toContain("pnpm dev:app");
    expect(result.stderr).not.toContain("KERNEL_API_KEY");
  });

  it("uses Homebrew Postgres when Docker is missing, on loopback and without a socket", async () => {
    const result = await runWithoutDocker();

    expect(result.code).toBe(0);
    const lines = result.commands.trim().split("\n");
    const start = lines.findIndex((line) => line.startsWith("pg_ctl start"));
    const migrate = lines.findIndex((line) =>
      line.startsWith("pnpm db:migrate")
    );
    const bootstrap = lines.findIndex((line) =>
      line.startsWith("pnpm exec bootstrap")
    );
    const app = lines.findIndex((line) => line.startsWith("pnpm dev:app"));
    const stop = lines.findIndex((line) => line.startsWith("pg_ctl stop"));
    expect(lines[0]).toMatch(/^initdb /u);
    expect(start).toBeGreaterThan(-1);
    expect(migrate).toBeGreaterThan(start);
    expect(bootstrap).toBeGreaterThan(migrate);
    expect(app).toBeGreaterThan(bootstrap);
    expect(stop).toBeGreaterThan(app);
    expect(lines[start]).toContain("listen_addresses=127.0.0.1");
    expect(lines[start]).toContain("unix_socket_directories=''");
    expect(lines[migrate]).toContain("127.0.0.1:54329/agent_local");
    expect(lines[migrate]).toContain("telemetry=1");
    expect(lines[app]).toContain("telemetry=1");
  });

  it("leaves a Postgres alone if something else already started it", async () => {
    const result = await runWithoutDocker({ DEV_PG_RUNNING: "1" });

    expect(result.code).toBe(0);
    expect(result.commands).not.toContain("pg_ctl start");
    expect(result.commands).not.toContain("pg_ctl stop");
  });

  it("does not advance when interrupted startup exits cleanly", async () => {
    const result = await interruptDuringStartup({ DEV_STARTUP_EXIT: "0" });

    expect(result.code).toBe(0);
    expectIsolatedLifecycle(result.commands);
  });

  it("tears Compose down when interrupted during port discovery", async () => {
    const result = await interruptDuringStartup({ DEV_BLOCK_ACTION: "port" });

    expect(result.code).toBe(0);
    const lines = result.commands.trim().split("\n");
    const project = projectFromComposeCommand(lines[0]);
    expect(lines).toEqual([
      `compose --file compose.dev.yaml --project-name ${project} up --detach --wait`,
      `compose --file compose.dev.yaml --project-name ${project} port postgres 5432`,
      `compose --file compose.dev.yaml --project-name ${project} down`,
    ]);
  });

  it("reports teardown failure after an interruption", async () => {
    const result = await interruptDuringStartup({ DEV_DOWN_EXIT: "1" });

    expect(result.code).toBe(1);
    expectIsolatedLifecycle(result.commands);
  });

  it("passes the assigned PostgreSQL port to migrations and the app", async () => {
    const result = await runSuccessfulSupervisor();

    expect(result.code).toBe(0);
    const lines = result.commands.trim().split("\n");
    const project = projectFromComposeCommand(lines[0]);
    expect(lines).toEqual([
      `compose --file compose.dev.yaml --project-name ${project} up --detach --wait`,
      `compose --file compose.dev.yaml --project-name ${project} port postgres 5432`,
      "pnpm db:migrate postgresql://postgres:postgres@127.0.0.1:49152/agent",
      "pnpm exec bootstrap postgresql://postgres:postgres@127.0.0.1:49152/agent",
      "pnpm dev:app postgresql://postgres:postgres@127.0.0.1:49152/agent",
      `compose --file compose.dev.yaml --project-name ${project} down`,
    ]);
  });
});

function expectIsolatedLifecycle(commands: string) {
  const lines = commands.trim().split("\n");
  const project = projectFromComposeCommand(lines[0]);
  expect(lines).toEqual([
    `compose --file compose.dev.yaml --project-name ${project} up --detach --wait`,
    `compose --file compose.dev.yaml --project-name ${project} down`,
  ]);
}

function projectFromComposeCommand(command: string | undefined) {
  const project = command?.match(
    /^compose --file compose.dev.yaml --project-name (agent-[a-f0-9]{12}) /
  )?.[1];
  if (!project) {
    throw new Error(`Missing Compose project in: ${String(command)}`);
  }
  return project;
}

async function interruptDuringStartup(
  environment: Record<string, string> = {}
) {
  const directory = await mkdtemp(join(tmpdir(), "agent-dev-"));
  temporaryDirectories.push(directory);
  const logPath = join(directory, "commands.log");
  const dockerPath = join(directory, "docker");
  const pnpmPath = join(directory, "pnpm");
  await Promise.all([
    writeFile(
      dockerPath,
      `#!/bin/sh
printf '%s\\n' "$*" >> "$DEV_SUPERVISOR_LOG"
if [ "$6" = "\${DEV_BLOCK_ACTION:-up}" ]; then
  trap 'exit "\${DEV_STARTUP_EXIT:-130}"' INT TERM HUP
  while true; do /bin/sleep 0.1; done
fi
if [ "$6" = "port" ]; then
  printf '127.0.0.1:49152\n'
fi
if [ "$6" = "down" ]; then
  exit "\${DEV_DOWN_EXIT:-0}"
fi
`
    ),
    writeFile(
      pnpmPath,
      `#!/bin/sh
printf 'pnpm %s\\n' "$*" >> "$DEV_SUPERVISOR_LOG"
`
    ),
  ]);
  await Promise.all([chmod(dockerPath, 0o755), chmod(pnpmPath, 0o755)]);

  const supervisor = spawn(
    process.execPath,
    [new URL("../scripts/dev.ts", import.meta.url).pathname],
    {
      env: {
        DEV_SUPERVISOR_LOG: logPath,
        KERNEL_API_KEY: "test-kernel-key",
        NODE_ENV: "test",
        PATH: directory,
        ...environment,
      },
      stdio: "ignore",
    }
  );

  const exitCode = waitForSupervisorClose(supervisor);
  await waitForSupervisorLogEntry(
    logPath,
    environment.DEV_BLOCK_ACTION === "port"
      ? " port postgres 5432"
      : " up --detach --wait"
  );
  supervisor.kill("SIGINT");

  return {
    code: await exitCode,
    commands: await readFile(logPath, "utf8"),
  };
}

async function runSuccessfulSupervisor() {
  const directory = await mkdtemp(join(tmpdir(), "agent-dev-"));
  temporaryDirectories.push(directory);
  const logPath = join(directory, "commands.log");
  const dockerPath = join(directory, "docker");
  const pnpmPath = join(directory, "pnpm");
  await Promise.all([
    writeFile(
      dockerPath,
      `#!/bin/sh
printf '%s\n' "$*" >> "$DEV_SUPERVISOR_LOG"
if [ "$6" = "port" ]; then
  printf '127.0.0.1:49152\n'
fi
`
    ),
    writeFile(
      pnpmPath,
      `#!/bin/sh
printf 'pnpm %s %s\n' "$*" "$DATABASE_URL" >> "$DEV_SUPERVISOR_LOG"
`
    ),
  ]);
  await Promise.all([chmod(dockerPath, 0o755), chmod(pnpmPath, 0o755)]);

  const supervisor = spawn(
    process.execPath,
    [new URL("../scripts/dev.ts", import.meta.url).pathname],
    {
      env: {
        DEV_SUPERVISOR_LOG: logPath,
        KERNEL_API_KEY: "test-kernel-key",
        NODE_ENV: "test",
        PATH: directory,
      },
      stdio: "ignore",
    }
  );
  const exitCode = waitForSupervisorClose(supervisor);

  return {
    code: await exitCode,
    commands: await readFile(logPath, "utf8"),
  };
}

async function runWithoutKernelApiKey() {
  const directory = await mkdtemp(join(tmpdir(), "agent-dev-"));
  temporaryDirectories.push(directory);
  const logPath = join(directory, "commands.log");
  const dockerPath = join(directory, "docker");
  const pnpmPath = join(directory, "pnpm");
  await Promise.all([
    writeFile(
      dockerPath,
      `#!/bin/sh
printf '%s\n' "$*" >> "$DEV_SUPERVISOR_LOG"
if [ "$6" = "port" ]; then
  printf '127.0.0.1:49152\n'
fi
`
    ),
    writeFile(
      pnpmPath,
      `#!/bin/sh
printf 'pnpm %s\n' "$*" >> "$DEV_SUPERVISOR_LOG"
`
    ),
  ]);
  await Promise.all([chmod(dockerPath, 0o755), chmod(pnpmPath, 0o755)]);

  const supervisor = spawn(
    process.execPath,
    [new URL("../scripts/dev.ts", import.meta.url).pathname],
    {
      env: {
        DEV_SUPERVISOR_LOG: logPath,
        NODE_ENV: "test",
        PATH: directory,
      },
      stdio: ["ignore", "ignore", "pipe"],
    }
  );
  supervisor.stderr.setEncoding("utf8");
  let stderr = "";
  supervisor.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exitCode = waitForSupervisorClose(supervisor);

  return {
    code: await exitCode,
    commands: await readFile(logPath, "utf8").catch(() => ""),
    stderr,
  };
}

/** Stubs of the Postgres tools, so the supervisor's real logic runs and nothing else does. */
async function runWithoutDocker(environment: Record<string, string> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "agent-dev-"));
  temporaryDirectories.push(directory);
  const logPath = join(directory, "commands.log");
  const dataDirectory = join(directory, "pg");
  const tool = (name: string, extra = "") =>
    writeFile(
      join(directory, name),
      `#!/bin/sh
${extra}
printf '${name} %s\n' "$*" >> "$DEV_SUPERVISOR_LOG"
`
    );
  await Promise.all([
    tool("initdb"),
    tool(
      "pg_ctl",
      `if [ "$1" = "status" ]; then
  if [ -n "$DEV_PG_RUNNING" ]; then exit 0; fi
  exit 3
fi`
    ),
    tool("createdb"),
    writeFile(
      join(directory, "pnpm"),
      `#!/bin/sh
printf 'pnpm %s %s telemetry=%s\n' "$*" "$DATABASE_URL" "$EVE_TELEMETRY_DISABLED" >> "$DEV_SUPERVISOR_LOG"
`
    ),
  ]);
  await Promise.all(
    ["initdb", "pg_ctl", "createdb", "pnpm"].map((name) =>
      chmod(join(directory, name), 0o755)
    )
  );

  const supervisor = spawn(
    process.execPath,
    [new URL("../scripts/dev.ts", import.meta.url).pathname],
    {
      env: {
        DEV_SUPERVISOR_LOG: logPath,
        LOCAL_PG_BIN: directory,
        LOCAL_PG_DIR: dataDirectory,
        NODE_ENV: "test",
        PATH: directory,
        ...environment,
      },
      stdio: "ignore",
    }
  );
  const exitCode = waitForSupervisorClose(supervisor);

  return {
    code: await exitCode,
    commands: await readFile(logPath, "utf8"),
  };
}
