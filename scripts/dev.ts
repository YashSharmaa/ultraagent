import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const composeProject = `agent-${createHash("sha256")
  .update(repositoryRoot)
  .digest("hex")
  .slice(0, 12)}`;
const composeArguments = (...args: string[]) => [
  "compose",
  "--file",
  "compose.dev.yaml",
  "--project-name",
  composeProject,
  ...args,
];

const callerEnvironment = processEnvironment();

const inheritedEnvironment = {
  ...callerEnvironment,
  // Nothing about a local run needs to reach a vendor's telemetry.
  EVE_TELEMETRY_DISABLED: "1",
  // The simulator's webhooks are signed even here, so this path is tested like a real one.
  SIMULATOR_WEBHOOK_SECRET:
    callerEnvironment.SIMULATOR_WEBHOOK_SECRET ?? "local-simulator-secret",
};

function databaseEnvironment(localDatabaseUrl: string) {
  return {
    ...inheritedEnvironment,
    DATABASE_URL: localDatabaseUrl,
    DATABASE_URL_UNPOOLED: localDatabaseUrl,
    // The Postgres world's own defaults warn about each other on every start.
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY:
      callerEnvironment.WORKFLOW_POSTGRES_WORKER_CONCURRENCY ?? "12",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE:
      callerEnvironment.WORKFLOW_POSTGRES_MAX_POOL_SIZE ?? "14",
  };
}

function developmentEnvironment(port: string) {
  return databaseEnvironment(
    `postgresql://postgres:postgres@127.0.0.1:${port}/agent`
  );
}

function dockerIsAvailable() {
  return (callerEnvironment.PATH ?? "").split(delimiter).some((directory) => {
    try {
      accessSync(join(directory, "docker"), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

async function resolvePostgresPort() {
  const output = await runForOutput(
    "docker",
    composeArguments("port", "postgres", "5432")
  );
  if (output === undefined) return undefined;
  const port = /:(\d+)$/.exec(output.trim())?.[1];
  if (!port) {
    throw new Error("Could not resolve the local PostgreSQL port.");
  }
  return port;
}

let activeChild: ChildProcess | undefined;
let shutdownSignal: NodeJS.Signals | undefined;

function interrupt(child: ChildProcess, signal: NodeJS.Signals) {
  const childPid = child.pid;
  try {
    if (process.platform === "win32") {
      child.kill(signal);
      return;
    }

    if (childPid === undefined) {
      throw new Error(
        "Cannot forward a signal before the child process starts."
      );
    }
    process.kill(-childPid, signal);
  } catch (error) {
    if (
      !(error instanceof Error && "code" in error && error.code === "ESRCH")
    ) {
      console.error(
        `Failed to forward ${signal} to ${String(childPid)}:`,
        error
      );
      process.exitCode = 1;
    }
  }
}

const shutdownSignals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
for (const signal of shutdownSignals) {
  process.on(signal, () => {
    if (shutdownSignal === undefined) {
      shutdownSignal = signal;
      if (activeChild !== undefined) {
        interrupt(activeChild, signal);
      }
    }
  });
}

async function run(
  command: string,
  args: string[],
  {
    allowInterruption = false,
    env = inheritedEnvironment,
  }: {
    allowInterruption?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {}
) {
  const child = spawn(command, args, {
    cwd: repositoryRoot,
    detached: process.platform !== "win32",
    env,
    stdio: "inherit",
  });
  activeChild = child;

  try {
    const code = await childExitCode(child);

    if (code !== 0 && !(allowInterruption && shutdownSignal !== undefined)) {
      throw new Error(
        `${command} ${args.join(" ")} exited with ${String(code)}`
      );
    }

    return code === 0 && shutdownSignal === undefined;
  } finally {
    if (activeChild === child) {
      activeChild = undefined;
    }
  }
}

async function runForOutput(command: string, args: string[]) {
  const child = spawn(command, args, {
    cwd: repositoryRoot,
    detached: process.platform !== "win32",
    env: inheritedEnvironment,
    stdio: ["inherit", "pipe", "inherit"],
  });
  activeChild = child;
  child.stdout.setEncoding("utf8");
  let output = "";
  child.stdout.on("data", (chunk: string) => {
    output += chunk;
  });

  try {
    const code = await childExitCode(child);
    if (code !== 0 && shutdownSignal === undefined) {
      throw new Error(
        `${command} ${args.join(" ")} exited with ${String(code)}`
      );
    }
    return shutdownSignal === undefined ? output : undefined;
  } finally {
    if (activeChild === child) {
      activeChild = undefined;
    }
  }
}

function childExitCode(child: ChildProcess) {
  return new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
}

async function runWithDocker() {
  let composeAttempted = false;
  try {
    composeAttempted = true;
    let shouldContinue = await run(
      "docker",
      composeArguments("up", "--detach", "--wait"),
      { allowInterruption: true }
    );

    if (shouldContinue) {
      const port = await resolvePostgresPort();
      if (port !== undefined) {
        const environment = developmentEnvironment(port);
        shouldContinue = await run("pnpm", ["db:migrate"], {
          allowInterruption: true,
          env: environment,
        });

        // Sessions live in the same Postgres, and this creates their schema.
        if (shouldContinue) {
          shouldContinue = await run("pnpm", ["exec", "bootstrap"], {
            allowInterruption: true,
            env: environment,
          });
        }

        if (shouldContinue) {
          await run("pnpm", ["dev:app"], {
            allowInterruption: true,
            env: environment,
          });
        }
      }
    }
  } finally {
    if (composeAttempted) {
      await run("docker", composeArguments("down"));
    }
  }
}

async function runWithLocalPostgres() {
  const postgres = startLocalPostgres({ environment: inheritedEnvironment });
  try {
    const environment = databaseEnvironment(postgres.url);
    let shouldContinue = await run("pnpm", ["db:migrate"], {
      allowInterruption: true,
      env: environment,
    });
    // Sessions live in the same Postgres, and this creates their schema.
    if (shouldContinue) {
      shouldContinue = await run("pnpm", ["exec", "bootstrap"], {
        allowInterruption: true,
        env: environment,
      });
    }
    if (shouldContinue) {
      await run("pnpm", ["dev:app"], {
        allowInterruption: true,
        env: environment,
      });
    }
  } finally {
    postgres.stop();
  }
}

await (dockerIsAvailable() ? runWithDocker() : runWithLocalPostgres());
