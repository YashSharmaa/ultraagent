/**
 * The web app beside a development agent (decision RH4): `/grant`, the memory page, the vault,
 * `/trust`, `/status` and `/waitlist`, which production runs as compose.yaml's `web` service and a
 * development run never served, so every link to them was dead. `pnpm dev:telegram` builds it when
 * its code moves and runs `next start` on the next port, on loopback, pointed at the agent.
 *
 * `next start` is a production process, so nothing in it falls back to a development default.
 * The two secrets it shares with the agent have to be set explicitly, or it does not start: the
 * web app seals vault items the agent's browser worker opens, and a key in this repository's own
 * source is no key for those. What else a production boot asks for it is handed exactly as the
 * development agent beside it already has it (the subject key and the ledger's development keys),
 * so both hash the same person the same way and the ledger stays one chain.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { developmentKeyringEnv } from "../../db/services/audit/keys.ts";
import { developmentSubjectKey } from "../../shared/identity/subject-hash.ts";
import { buildHeap } from "./scratch-tree.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/** What has to be set explicitly before the web app starts beside a development agent. */
const webAppSecrets = ["BETTER_AUTH_SECRET", "SECRET_ENCRYPTION_KEY"] as const;

/** The names in `webAppSecrets` that are unset or blank. Names only: a value is never read out. */
export function missingWebAppSecrets(environment: Environment) {
  return webAppSecrets.filter((name) => !environment[name]?.trim());
}

/** What a change to means the web app has to be built again. */
const webSources = [
  "app",
  "web",
  "proxy.ts",
  "next.config.ts",
  "instrumentation.ts",
  "config",
  "core",
  "db",
  "shared",
  "public",
  "package.json",
  "pnpm-lock.yaml",
];

const markerName = "dev-web-build.json";

/** What a build here was made for. */
const markerSchema = z.object({ agentOrigin: z.string() });

function newestChange(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(
    0,
    ...readdirSync(path)
      .filter((name) => name !== "tests" && !name.endsWith(".test.ts"))
      .map((name) => newestChange(join(path, name)))
  );
}

/**
 * Whether the web app built here is current: built after its code last moved, and for this
 * agent, because rewrites are decided at build time (the Dockerfile builds `web` the same way).
 */
export function webBuildIsCurrent(root: string, agentOrigin: string) {
  const marker = join(root, ".next", markerName);
  if (!existsSync(join(root, ".next", "BUILD_ID")) || !existsSync(marker)) {
    return false;
  }
  try {
    const built = markerSchema.safeParse(
      JSON.parse(readFileSync(marker, "utf8"))
    );
    if (built.data?.agentOrigin !== agentOrigin) return false;
  } catch {
    return false;
  }
  const builtAt = statSync(marker).mtimeMs;
  return webSources.every(
    (source) => newestChange(join(root, source)) <= builtAt
  );
}

/**
 * `next build` for this agent, with the Dockerfile's made-up values for what importing the app
 * reads, and the heap a type check needs (it ran out at 2 GB on the first image build, VA10).
 */
export function buildWebApp(input: {
  readonly root: string;
  readonly agentOrigin: string;
  readonly environment: Environment;
}) {
  const result = spawnSync(
    join(input.root, "node_modules", ".bin", "next"),
    ["build"],
    {
      cwd: input.root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: input.environment.PATH,
        HOME: input.environment.HOME,
        TMPDIR: input.environment.TMPDIR,
        LC_ALL: "C",
        NODE_ENV: "production",
        // As the Dockerfile gives it: the type check of the v0.33.20 tree ran out of 6,144 MB
        // (R2X11, SXR3I-23).
        ...buildHeap,
        NEXT_TELEMETRY_DISABLED: "1",
        EVE_TELEMETRY_DISABLED: "1",
        DATABASE_URL: "postgresql://build:build@127.0.0.1:9/build",
        BETTER_AUTH_URL: "https://build.invalid",
        BETTER_AUTH_SECRET: "not-a-secret-only-for-importing-at-build",
        SECRET_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        EVE_NEXT_PRODUCTION_ORIGIN: input.agentOrigin,
      },
    }
  );
  if (result.status !== 0) {
    const output = `${result.stdout}\n${result.stderr}`;
    // Why it failed is printed before Turbopack's warnings, which fill the tail: the v0.33.20
    // gate's render lane kept only those, never its type check's heap abort (SXR3I-23).
    const why = output
      .split("\n")
      .filter((line) =>
        /FATAL ERROR|Failed to (?:compile|type check)|Type error/u.test(line)
      )
      .slice(0, 6);
    throw new Error(
      `next build failed:\n${[...why, output.slice(-3000)].join("\n")}`
    );
  }
  writeFileSync(
    join(input.root, ".next", markerName),
    JSON.stringify({ agentOrigin: input.agentOrigin })
  );
}

/** A value someone set, trimmed, or nothing for one left empty. */
function filled(value: string | undefined) {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

/**
 * The environment `next start` runs with beside a development agent, or the names it is missing.
 * The agent's own settings go through (its database, its markets, its people), with the agent's
 * address from inside and the public address links are built on.
 */
export function webAppEnvironment(input: {
  readonly caller: Environment;
  /** What the agent beside it was started with. */
  readonly agent: Environment;
  readonly agentOrigin: string;
  readonly port: number;
}):
  | { readonly environment: NodeJS.ProcessEnv }
  | { readonly missing: readonly string[] } {
  const missing = missingWebAppSecrets(input.caller);
  if (missing.length > 0) return { missing };
  const given = (name: string) =>
    filled(input.agent[name]) ?? filled(input.caller[name]);
  const environment: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  for (const [name, value] of Object.entries(input.agent)) {
    if (value !== undefined) environment[name] = value;
  }
  const keyring = developmentKeyringEnv();
  const ledgerGiven =
    given("AUDIT_MASTER_KEY") ??
    given("AUDIT_SIGNING_KEY") ??
    given("AUDIT_VERIFY_KEY");
  Object.assign(environment, {
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(input.port),
    NEXT_TELEMETRY_DISABLED: "1",
    EVE_TELEMETRY_DISABLED: "1",
    EVE_NEXT_PRODUCTION_ORIGIN: input.agentOrigin,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    // Exactly what the development agent hashes and signs with, unless it was given its own.
    SUBJECT_HASH_KEY: given("SUBJECT_HASH_KEY") ?? developmentSubjectKey,
    // The sweep is the agent's. The web app is asked for one only because production always is.
    MESSAGING_SWEEP_SECRET:
      given("MESSAGING_SWEEP_SECRET") ?? randomBytes(32).toString("hex"),
    // So is the ledger at the model's door, which the web app neither writes nor reads; and
    // production refuses the development agent's constant for it, so it is made here (H7).
    SESSION_WORDS_KEY:
      given("SESSION_WORDS_KEY") ?? randomBytes(32).toString("hex"),
  });
  if (ledgerGiven === undefined) Object.assign(environment, keyring);
  // The agent runs schedules and owns its own Chromium, and the web app needs neither.
  delete environment.CHROMIUM_PATH;
  return { environment };
}

/** `next start` on loopback at `port`, which starts no agent of its own. */
export function startWebApp(input: {
  readonly root: string;
  readonly port: number;
  readonly environment: NodeJS.ProcessEnv;
  readonly output?: "inherit" | "pipe";
}): ChildProcess {
  return spawn(
    join(input.root, "node_modules", ".bin", "next"),
    ["start", "-H", "127.0.0.1", "-p", String(input.port)],
    {
      cwd: input.root,
      detached: true,
      env: input.environment,
      stdio: ["ignore", input.output ?? "inherit", input.output ?? "inherit"],
    }
  );
}

/** Whether the web app answers its health check within a minute. */
export async function webAppIsHealthy(child: ChildProcess, origin: string) {
  const deadline = Date.now() + 60_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return false;
}
