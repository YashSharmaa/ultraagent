/**
 * A throwaway Postgres for when Docker is not around, from whatever Homebrew has. It
 * listens on loopback only and has no socket, and its data lives beside the repo.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { processEnvironment } from "../shared/environment/process.ts";
import { noteLaneDatabase } from "./lib/lane-record.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

const homebrewBins = [
  "/opt/homebrew/opt/postgresql@17/bin",
  "/opt/homebrew/opt/postgresql@16/bin",
  "/usr/local/opt/postgresql@17/bin",
  "/usr/local/opt/postgresql@16/bin",
  // What a Debian or Ubuntu package installs, as on a CI runner.
  "/usr/lib/postgresql/17/bin",
  "/usr/lib/postgresql/16/bin",
];

export interface LocalPostgresOptions {
  readonly dataDirectory?: string;
  readonly port?: number;
  readonly database?: string;
  readonly environment?: NodeJS.ProcessEnv;
}

export interface LocalPostgres {
  readonly url: string;
  /** Whether this process is the one that started the server. */
  readonly started: boolean;
  /** Stops the server, but only if this process is the one that started it. */
  stop(): void;
}

/** For a run left behind by one that was killed, which never got to do this itself. */
export function stopLocalPostgres(
  dataDirectory: string,
  environment: NodeJS.ProcessEnv
) {
  const bin = findPostgresBin(environment);
  if (!bin) return;
  runTool(
    join(bin, "pg_ctl"),
    ["stop", "-D", dataDirectory, "-m", "fast"],
    environment
  );
}

export function findPostgresBin(environment: NodeJS.ProcessEnv) {
  const override = environment.LOCAL_PG_BIN;
  if (override) return override;
  return homebrewBins.find((directory) =>
    existsSync(join(directory, "pg_ctl"))
  );
}

function runTool(
  tool: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv
) {
  return spawnSync(tool, args, {
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function startLocalPostgres(
  options: LocalPostgresOptions = {}
): LocalPostgres {
  const environment = options.environment ?? processEnvironment();
  const bin = findPostgresBin(environment);
  if (!bin) {
    throw new Error(
      "No Docker and no Postgres found. Install one with: brew install postgresql@17"
    );
  }
  const dataDirectory =
    options.dataDirectory ??
    environment.LOCAL_PG_DIR ??
    join(repositoryRoot, "..", ".local", "pg");
  const port = options.port ?? Number(environment.LOCAL_PG_PORT ?? 54329);
  const database =
    options.database ?? environment.LOCAL_PG_DATABASE ?? "agent_local";
  const tool = (name: string) => join(bin, name);
  // That port belongs to whatever Postgres this machine already runs, not to this.
  if (port === 5432) {
    throw new Error(
      "A throwaway database does not run on 5432, Postgres's own default. Set LOCAL_PG_PORT to something else."
    );
  }

  if (!existsSync(join(dataDirectory, "PG_VERSION"))) {
    mkdirSync(dirname(dataDirectory), { recursive: true });
    const init = runTool(
      tool("initdb"),
      [
        "-D",
        dataDirectory,
        "-U",
        "postgres",
        "--auth=trust",
        "--encoding=UTF8",
        "--locale=C",
      ],
      environment
    );
    if (init.status !== 0) {
      throw new Error(`initdb failed: ${init.stderr}`);
    }
  }

  const running =
    runTool(tool("pg_ctl"), ["status", "-D", dataDirectory], environment)
      .status === 0;
  if (!running) {
    // Who starts it, written first: its parent is launchd once pg_ctl detaches it, alive or not, so
    // a gate's sweep stops it only once this process is gone (`sweep-lane-databases.sh`, GTM56).
    // The folder is made here if a stand-in initdb left none (tests/local-development.test.ts).
    mkdirSync(dataDirectory, { recursive: true });
    writeFileSync(
      join(dataDirectory, "lane.owner"),
      `${String(process.pid)}\n`
    );
    const started = runTool(
      tool("pg_ctl"),
      [
        "start",
        "-D",
        dataDirectory,
        "-w",
        "-l",
        join(dataDirectory, "server.log"),
        "-o",
        // Loopback only, and no socket: nothing on this machine reaches it by accident.
        `-p ${String(port)} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`,
      ],
      environment
    );
    if (started.status !== 0) {
      throw new Error(`pg_ctl start failed: ${started.stderr}`);
    }
  }

  const created = runTool(
    tool("createdb"),
    ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", database],
    environment
  );
  if (created.status !== 0 && !created.stderr.includes("already exists")) {
    throw new Error(`createdb failed: ${created.stderr}`);
  }

  const url = `postgresql://postgres:postgres@127.0.0.1:${String(port)}/${database}`;
  return {
    url,
    started: !running,
    stop() {
      // A lane's record of what its stack did, read before the database stops (AFG48). Nothing
      // unless the gate set LANE_RECORD_DIR for this lane, and it never throws.
      noteLaneDatabase({ url, dataDirectory, bin });
      if (running) return;
      runTool(
        tool("pg_ctl"),
        ["stop", "-D", dataDirectory, "-m", "fast"],
        environment
      );
    },
  };
}
