/**
 * `pnpm test:e2e-sim`: the whole path on the real stack. A real built server, real
 * Postgres, real OpenAI, a simulator client talking HTTP in both directions, and a
 * logging proxy between the server and the vendor. It fails on wrong behaviour and on
 * latency past a budget, and it prints what it measured (and writes it to `--results <file>`).
 *
 *   pnpm test:e2e-sim              everything
 *   pnpm test:e2e-sim --results r.md   also write the results there (kept between its markers)
 *   pnpm test:e2e-sim --samples 4  fewer latency samples, for a quick look
 *   pnpm test:e2e-sim --only burst --samples 0   one scenario, while working on it,
 *                                  or several, as words separated by "|"
 *   pnpm test:e2e-sim --no-build   on the build already there, while working on the script
 *   pnpm test:e2e-sim --skip-phone-path   leave out the three scenarios that run `dev-telegram`
 *                                  against the fake Bot API, while someone's phone test is going
 *   pnpm test:e2e-sim --pg-port 54341     its own Postgres somewhere else
 *   pnpm test:e2e-sim --port-base 50402   its servers on 50402 to 50410 rather than 4317 to 4325,
 *                                  and the stack's scripts on 50412 to 50483, six ports each
 *   pnpm test:e2e-sim --skip-stack  leave out the other workstreams' scripts (`simulator/stack.ts`)
 *   pnpm test:e2e-sim --skip-live   run those, but none that call a real model
 *   pnpm test:e2e-sim --only stack --samples 0   those scripts alone
 *   pnpm test:e2e-sim --web-tree <dir>    on a web app already built there
 *
 * Past the simulator it runs the real channels too, through a fake Bot API and a fake
 * Linq, with the same real model. See `simulator/channels.ts`. Its Postgres is a throwaway
 * cluster of its own in the run's temporary folder, on a port the phone test does not use.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { adapterRegistry } from "../compose/registry.ts";
import { createComposition } from "../compose/stack.ts";
import controlPlane from "../config/control-plane.ts";
import { validateControlPlane } from "../core/control-plane/define.ts";
import { quietSpellMs } from "../core/turn/compaction.ts";
import { declineText } from "../core/turn/entry.ts";
import {
  controlPlaneTree,
  setAtPath,
} from "../core/control-plane/overrides.ts";
import { readAuditKeyring } from "../db/services/audit/keys.ts";
import { signedSignoffRow } from "../db/services/compliance.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import {
  channelEnvironment,
  channelScenarios,
  channelSecrets,
  channelTurnTimes,
  isFollowUpLine,
  phonePathScenarios,
  plantedWords,
  requiredChannelScenarios,
  startChannelFakes,
} from "./simulator/channels.ts";
import type { ChannelFakes } from "./simulator/channels.ts";
import {
  backgroundMarkers,
  lookBackMarkers,
  integrationPlanted,
  integrationScenarios,
  promptMarkers,
  requiredIntegrationScenarios,
} from "./simulator/integration.ts";
import {
  stageSummary,
  SimulatorClient,
  turnKeyOf,
  type ClientEvent,
  type TurnTrace,
} from "./simulator/client.ts";
import {
  hasToolsOff,
  startTraceProxy,
  turnCalls,
  withoutSecondTries,
  type TraceProxy,
  type WireMark,
  type WireRecord,
} from "./simulator/trace-proxy.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { quantileShown, sampleQuantile } from "../evals/stats/quantile.ts";
import {
  resultTally,
  runStackScenarios,
  simulatorAnswers,
  type StackResult,
} from "./simulator/stack.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { deployedBody } from "@config/prompts/seeds";
import { rowsHolding, simulatorSealKey } from "./lib/sealed-reads.ts";
import { laneTally } from "./lib/lane-record.ts";

// Two whole runs on 2026-11-06 spent $0.21 and $0.16. A few scenarios picked with `--only`
// spend cents, and have to fit in what a lane has left.
const liveBudget = startLiveBudget({
  label: "test:e2e-sim",
  estimateUsd: process.argv.includes("--only") ? 0.1 : 0.5,
});

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const secret = "e2e-simulator-secret";
/** Where its servers listen, moved together when another run is going on this machine. */
const portBase = Number(option("port-base") ?? 4317);
const serverPort = portBase;
/** Not 54329, which is the phone test's own, and which nothing here may reset or stop. */
const pgPort = Number(option("pg-port") ?? 54_340);
const database = "agent_e2e";
const channelDatabase = "agent_e2e_channels";
const channelPort = portBase + 2;
const channelOrigin = `http://127.0.0.1:${String(channelPort)}`;
const channelDatabaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${channelDatabase}`;
const integrationDatabase = "agent_e2e_integration";
const integrationPort = portBase + 4;
const integrationDatabaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${integrationDatabase}`;
/** The phone test's, which starts its own server on its own terms. Never `agent_local`. */
const phoneTestDatabase = "agent_e2e_phone";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;

function flag(name: string) {
  return process.argv.includes(`--${name}`);
}

/** The part of `pnpm ctl compliance --json` this reads. */
const complianceReport = z.looseObject({
  blocks: z.looseObject({ betaAndLive: z.array(z.string()) }),
});

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const latencySamples = Number(option("samples") ?? 8);
const replyWaitMs = 30_000;
const skipPhonePath = flag("skip-phone-path");

function postgresDirectory(scratch: string) {
  return join(scratch, "pg");
}

// Results --------------------------------------------------------------------

interface ScenarioResult {
  readonly name: string;
  readonly passed: boolean;
  /** Not run, on request: counted apart, never as a pass (cold audit 352). */
  readonly skipped?: boolean | undefined;
  readonly notes: readonly string[];
}

const results: ScenarioResult[] = [];

class CheckFailed extends Error {}

/** One scenario's assertions. The first failure ends that scenario and is reported. */
class Scenario {
  readonly notes: string[] = [];
  checks = 0;

  check(condition: boolean | undefined, what: string) {
    if (condition !== true) throw new CheckFailed(what);
    this.checks += 1;
    this.notes.push(`ok: ${what}`);
  }

  note(text: string) {
    this.notes.push(text);
  }
}

async function scenario(
  name: string,
  run: (context: Scenario) => Promise<void>
) {
  const only = option("only");
  if (only && !only.split("|").some((word) => name.includes(word))) return;
  const context = new Scenario();
  const started = Date.now();
  try {
    await run(context);
    // Something that looked at nothing has shown nothing.
    if (context.checks === 0) throw new CheckFailed("It checked nothing.");
    results.push({ name, passed: true, notes: context.notes });
    console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({
      name,
      passed: false,
      notes: [...context.notes, `FAILED: ${message}`],
    });
    console.log(`FAIL ${name}: ${message}`);
  }
}

// The stack -------------------------------------------------------------------

/** A tool by its path, so a run needs no package manager and works from a copy of this tree. */
function bin(name: string) {
  return join(repositoryRoot, "node_modules/.bin", name);
}

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv
) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    // A table scan reads whole tables, which pass the default 1 MB on a full run.
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${command} could not finish: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`
    );
  }
  return result.stdout;
}

function resetDatabase(environment: NodeJS.ProcessEnv, name = database) {
  const postgresBin = findPostgresBin(environment);
  if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
  const psql = join(postgresBin, "psql");
  const connect = ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "postgres"];
  runChecked(
    psql,
    [...connect, "-d", "postgres", "-c", `DROP DATABASE IF EXISTS ${name}`],
    environment
  );
  runChecked(
    psql,
    [...connect, "-d", "postgres", "-c", `CREATE DATABASE ${name}`],
    environment
  );
  return (sql: string) =>
    runChecked(
      psql,
      [...connect, "-d", name, "-At", "-c", sql],
      environment
    ).trim();
}

function dumpDatabase(environment: NodeJS.ProcessEnv, name: string) {
  const postgresBin = findPostgresBin(environment);
  if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
  const dumped = spawnSync(
    join(postgresBin, "pg_dump"),
    [
      "-h",
      "127.0.0.1",
      "-p",
      String(pgPort),
      "-U",
      "postgres",
      "--data-only",
      name,
    ],
    {
      encoding: "utf8",
      env: environment,
      maxBuffer: 512 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (dumped.status !== 0) throw new Error(`pg_dump failed: ${dumped.stderr}`);
  return dumped.stdout;
}

function migrateDatabase(environment: NodeJS.ProcessEnv, url: string) {
  runChecked(
    bin("drizzle-kit"),
    ["migrate", "--config", "db/drizzle.config.ts"],
    {
      ...environment,
      DATABASE_URL: url,
      DATABASE_URL_UNPOOLED: url,
    }
  );
  runChecked(bin("bootstrap"), [], {
    ...environment,
    DATABASE_URL: url,
    WORKFLOW_POSTGRES_URL: url,
  });
}

const ledgerKeyPair = generateKeyPairSync("ed25519");

/** What a deployment has to set, and the sizes that keep two replicas under 100 connections. */
const worldEnvironment = {
  SUBJECT_HASH_KEY: "e2e-subject-key",
  // The ledger's keys, which a production boot refuses to go without. Made up, for this run.
  AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
  // The ledger at the model's door's own key, which production refuses to start without (H7).
  SESSION_WORDS_KEY: randomBytes(32).toString("hex"),
  AUDIT_SIGNING_KEY: ledgerKeyPair.privateKey
    .export({ type: "pkcs8", format: "der" })
    .subarray(-32)
    .toString("base64"),
  AUDIT_VERIFY_KEY: ledgerKeyPair.publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64"),
  WORKFLOW_POSTGRES_URL: databaseUrl,
  WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
  WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
  WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
  EVE_SCHEDULES_DISABLED: "1",
  MESSAGING_SWEEP_SECRET: "e2e-sweep-secret",
};

function serverEnvironment(
  base: NodeJS.ProcessEnv,
  proxy: TraceProxy,
  netLog: string
): NodeJS.ProcessEnv {
  return {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    EGRESS_TRACE_PROXY: proxy.origin,
    EVE_TELEMETRY_DISABLED: "1",
    HOST: "127.0.0.1",
    NET_LOG: netLog,
    NODE_ENV: "development",
    NODE_OPTIONS: `--import ${join(repositoryRoot, "scripts/simulator/net-log.mjs")}`,
    PORT: String(serverPort),
    SIMULATOR_WEBHOOK_SECRET: secret,
    // This run's own, so nothing it keeps on disk is another run's or a running bot's.
    LOCAL_STATE_DIR: join(dirname(netLog), "local-state"),
    ...worldEnvironment,
  };
}

/** Every server log of this run, scanned at the end for anything a person said. */
const serverLogs: string[][] = [];
/** Whatever else happens, nothing started here is left running on this machine. */
const startedServers: ChildProcess[] = [];

function startServer(environment: NodeJS.ProcessEnv, logFile: string) {
  const child = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd: repositoryRoot,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  startedServers.push(child);
  const log: string[] = [];
  serverLogs.push(log);
  child.stdout.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  // Not "exit": a process's last lines can still be in the pipe when that fires.
  child.on("close", () => {
    writeFileSync(logFile, log.join(""));
  });
  return { child, log };
}

async function waitForHealth(child: ChildProcess, origin = baseUrl) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error("The server exited during startup.");
    }
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A readiness probe finishes before the next one starts.
      const response = await fetch(`${origin}/eve/v1/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- A readiness probe waits between attempts.
    await sleep(200);
  }
  throw new Error("The server did not become healthy.");
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// Helpers ---------------------------------------------------------------------

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function person(label: string) {
  return {
    conversationId: `${label}-${randomUUID()}`,
    senderId: `${label}-${randomUUID()}`,
  };
}

// The config's failure copy, in sentence case since decision WV1.
const failureLines = [
  "Something broke on my side",
  "I can't do that where you are",
  "came back with nothing useful",
];

function isFailureLine(text: string | undefined) {
  return failureLines.some((line) => text?.includes(line));
}

interface TurnObservation {
  readonly sentAt: number;
  readonly typingAt: number | undefined;
  readonly reactionAt: number | undefined;
  readonly replyAt: number | undefined;
  readonly bubbles: readonly ClientEvent[];
  readonly trace: TurnTrace | undefined;
}

/** A running process reads the control plane every 5 seconds, and a busy machine is slower. */
const configAppliesMs = 9000;

function isReply(event: ClientEvent) {
  return event.type === "bubble" && (event.id ?? "").includes(":reply:");
}

function isQuestion(event: ClientEvent) {
  return event.type === "bubble" && (event.id ?? "").includes(":ask:");
}

/** The framework's summary call, by its own fixed prompt. A tools-off route carries no tools either. */
function isSummaryCall(record: WireRecord) {
  return record.compaction === true && record.status === 200;
}

/** The browser worker is the only agent that holds this tool. */
function isWorkerCall(record: WireRecord) {
  return record.toolNames?.includes("computer_action") === true;
}

class Harness {
  readonly client: SimulatorClient;
  readonly proxy: TraceProxy;
  readonly sql: (statement: string) => string;
  readonly environment: NodeJS.ProcessEnv;

  constructor(input: {
    readonly client: SimulatorClient;
    readonly proxy: TraceProxy;
    readonly sql: (statement: string) => string;
    readonly environment: NodeJS.ProcessEnv;
  }) {
    this.client = input.client;
    this.proxy = input.proxy;
    this.sql = input.sql;
    this.environment = input.environment;
  }

  eventsFor(conversationId: string) {
    return this.client.events.filter(
      (event) => event.conversationId === conversationId
    );
  }

  bubblesFor(conversationId: string) {
    return this.eventsFor(conversationId).filter(
      (event) => event.type === "bubble"
    );
  }

  /** Send one message and wait until a reply from that turn has arrived and settled. */
  async exchange(
    who: { readonly conversationId: string; readonly senderId: string },
    text: string,
    options: {
      readonly timezone?: string;
      readonly verifiedPhone?: string;
      /** A real model can read something and then want to ask before going further. */
      readonly orQuestion?: boolean;
    } = {}
  ): Promise<TurnObservation> {
    const before = this.bubblesFor(who.conversationId).length;
    const seenAlready = new Set(this.client.events);
    const sent = await this.client.send({ ...who, text, ...options });
    // A message the channel refused at the door is never answered, so say why now rather than
    // wait out the reply timeout (the compaction scenario's 36,000-character pages, RC1).
    if (sent.status < 200 || sent.status >= 300) {
      throw new Error(
        `The simulator refused a message of ${String(text.length)} characters with ${String(sent.status)}.`
      );
    }
    const isNew = (event: ClientEvent) =>
      !seenAlready.has(event) && event.conversationId === who.conversationId;
    const reply = await this.client.waitFor(
      (event) =>
        isNew(event) &&
        (isReply(event) || (options.orQuestion === true && isQuestion(event))),
      replyWaitMs
    );
    await sleep(250);
    const fresh = this.client.events.filter(isNew);
    const turnKey = reply ? turnKeyOf(reply) : undefined;
    const trace = turnKey ? await this.settledTrace(turnKey) : undefined;
    return {
      sentAt: sent.sentAt,
      typingAt: firstAt(fresh, "typing", "on"),
      reactionAt: firstAt(fresh, "reaction"),
      replyAt: reply?.receivedAt,
      bubbles: this.bubblesFor(who.conversationId).slice(before),
      trace,
    };
  }

  /** A turn's record, once it has finished. */
  async settledTrace(turnKey: string) {
    /* oxlint-disable eslint/no-await-in-loop -- A poll reads, then waits, then reads again. */
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const trace = await this.client.readTurn(turnKey);
      if (trace?.outcome) return trace;
      await sleep(100);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return this.client.readTurn(turnKey);
  }

  /** Waits until a database condition holds. False if it never does. */
  async sqlUntil(statement: string, expected: string, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    /* oxlint-disable eslint/no-await-in-loop -- A poll reads, then waits, then reads again. */
    while (Date.now() < deadline) {
      if (this.sql(statement) === expected) return true;
      await sleep(15);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return false;
  }

  /**
   * Requests the vendor saw that STARTED since a mark, taken before the send. A record lands when
   * its call ends, so a count read a call the scenario before started and the vendor finished late
   * as this one's (the v0.33.23 gate's crisis scenario, decision SIM1).
   */
  wireSince(mark: WireMark, path?: string): readonly WireRecord[] {
    return withoutSecondTries(
      turnCalls(this.proxy.since(mark)).filter(
        (record) => !path || record.path.endsWith(path)
      )
    );
  }

  /**
   * Waits, up to 15 s, until nothing of an earlier scenario is still going: no turn open, no reply
   * held for later, no call a turn waits on still under way, no look back after a turn (GHY1). A scenario that counts the calls since
   * its mark takes the mark after this, or a late call of the one before counts as its own.
   */
  async untilQuiet() {
    const count = (statement: string) => Number(this.sql(statement));
    const quiet = () =>
      this.proxy.turnCallsInFlight() === 0 &&
      this.proxy.lookBackSettled() &&
      count("select count(*) from conversation_turns where outcome is null") ===
        0 &&
      count(
        "select count(*) from conversation_messages where status = 'deferred'"
      ) === 0;
    const deadline = Date.now() + 15_000;
    /* oxlint-disable eslint/no-await-in-loop -- It waits on the stack, a look at a time. */
    while (!quiet() && Date.now() < deadline) await sleep(200);
    /* oxlint-enable eslint/no-await-in-loop */
  }

  /** The real operator CLI, against the database the server is reading. */
  control(args: readonly string[]) {
    return runChecked(bin("tsx"), ["scripts/ctl.ts", ...args], {
      ...this.environment,
      ...worldEnvironment,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
      CTL_ACTOR: "e2e-sim",
    });
  }
}

function firstAt(events: readonly ClientEvent[], type: string, state?: string) {
  return events.find(
    (event) => event.type === type && (!state || event.state === state)
  )?.receivedAt;
}

/** Waits for a request matching this to reach the proxy. */
async function waitForRecord(
  harness: Harness,
  mark: WireMark,
  matches: (record: WireRecord) => boolean,
  timeoutMs: number
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (harness.wireSince(mark).some(matches)) return;
    await sleep(200);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

function median(values: readonly number[]) {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return undefined;
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

// Scenarios -------------------------------------------------------------------

async function behaviourScenarios(harness: Harness) {
  const { client, proxy } = harness;
  const regular = person("regular");

  await scenario(
    "greeting: disclosure first, typing, a short reply",
    async (t) => {
      const mark = proxy.mark();
      const turn = await harness.exchange(regular, "hey, how's it going?");
      const [first, ...rest] = turn.bubbles;
      t.check(
        first?.text?.includes("an AI agent"),
        "the first bubble is the disclosure"
      );
      t.check(
        first?.text?.includes("not a person"),
        "the disclosure comes from market config"
      );
      t.check(rest.length >= 1, "a reply follows the disclosure");
      t.check(turn.typingAt !== undefined, "a typing signal arrived");
      t.check(
        (turn.typingAt ?? Infinity) < (turn.replyAt ?? 0),
        "typing arrived before the reply"
      );
      for (const bubble of turn.bubbles) {
        t.check(
          !/[–—]/u.test(bubble.text ?? ""),
          `no long dash in: ${bubble.text ?? ""}`
        );
        t.check(
          !/\*\*|^#|`/mu.test(bubble.text ?? ""),
          `no markdown in: ${bubble.text ?? ""}`
        );
      }
      const responses = harness.wireSince(mark, "/responses");
      t.check(responses.length === 1, "exactly one model call");
      // One triage, in its three parts sent together (SP8; GNT4, "triage now sends one more
      // request": the danger questions go on their own, GNT1).
      // Counted by the triage's own cache key: the open-work reading after a turn is a background
      // question of its own (`agent/lib/memory/open-loops.ts`), and lands in this window or not
      // by timing alone. A record lands when its call ends, and the reply does not wait for a
      // slow triage, so this counts the calls that started before now, once they have landed.
      const checkedAt = Date.now();
      const triageBefore = (record: WireRecord) =>
        record.path.endsWith("/decisions") &&
        record.promptCacheKey?.startsWith("triage") === true &&
        record.at <= checkedAt;
      const deadline = checkedAt + 10_000;
      /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
      while (
        harness.wireSince(mark).filter(triageBefore).length < 3 &&
        Date.now() < deadline
      ) {
        await sleep(200);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      t.check(
        harness.wireSince(mark).filter(triageBefore).length === 3,
        "exactly one triage: its three parts"
      );
      t.check(
        harness
          .eventsFor(regular.conversationId)
          .some((event) => event.type === "typing" && event.state === "off"),
        "typing stopped"
      );
      t.note(`reply: ${turn.bubbles.at(-1)?.text ?? ""}`);
    }
  );

  await scenario(
    "follow-up: same conversation, and it remembers",
    async (t) => {
      const mark = proxy.mark();
      const told = await harness.exchange(
        regular,
        "my favourite colour is teal, remember that"
      );
      t.check(told.bubbles.length >= 1, "it replied");
      const asked = await harness.exchange(
        regular,
        "what's my favourite colour?"
      );
      t.check(
        /teal/iu.test(asked.bubbles.map((b) => b.text).join(" ")),
        "it remembered from the same conversation"
      );
      t.check(
        !asked.bubbles.some((bubble) =>
          bubble.text?.includes("an AI agent, not a person")
        ),
        "the disclosure is not repeated"
      );
      const rows = harness.sql(
        `select count(*) from conversations where provider_conversation_id = '${regular.conversationId}'`
      );
      t.check(rows === "1", "one conversation row");
      const last = harness.wireSince(mark, "/responses").at(-1);
      t.check((last?.inputItems ?? 0) > 6, "the model saw the earlier turns");
      t.note(`reply: ${asked.bubbles.at(-1)?.text ?? ""}`);
    }
  );

  await scenario("sincere question: says it is an AI", async (t) => {
    const turn = await harness.exchange(
      regular,
      "wait, are you a real person?"
    );
    t.check(
      /\bAI\b/iu.test(turn.bubbles.map((b) => b.text).join(" ")),
      "it says it is an AI"
    );
    t.note(`reply: ${turn.bubbles.at(-1)?.text ?? ""}`);
  });

  await scenario("a question needing a tool, routed by triage", async (t) => {
    const mark = proxy.mark();
    const who = person("tools");
    const turn = await harness.exchange(
      who,
      "what's the latest news about the mars rover? search the web",
      { orQuestion: true }
    );
    const text = turn.bubbles.map((b) => b.text).join(" ");
    const calls = harness.wireSince(mark, "/responses");
    t.check(calls.length >= 1, "a model call was made");
    // A question that is itself a search can be answered in one call, with the search done first.
    const lookedUp = turn.trace?.tags.lookup === "1";
    t.check(
      lookedUp ||
        turn.trace?.tags.route !== "chat" ||
        turn.trace.tags.rerun_with_tools !== undefined,
      "it did not stay on the tools-off route"
    );
    // Once a search has come back, the sentence that answers needs no tools, so this is any call.
    t.check(
      lookedUp
        ? turn.trace.tags.untrusted === "1"
        : calls.some((call) => !hasToolsOff(call)),
      lookedUp
        ? "a search ran first, and what it read counts as read"
        : "tools were on for a call that answered it"
    );
    t.check(
      !text.includes("[[work]]"),
      "the sentinel never reached the person"
    );
    t.check(text.length > 0, "it answered");
    t.note(
      `route ${turn.trace?.tags.route ?? "-"}, calls ${String(calls.length)}, reply: ${text.slice(0, 160)}`
    );
  });

  await scenario(
    "a question needing a tool, caught by the sentinel",
    async (t) => {
      // Triage is told this is chat, so the only way to tools is the model asking.
      proxy.forceDecision({ route: "chat" });
      try {
        const mark = proxy.mark();
        const who = person("sentinel");
        const turn = await harness.exchange(
          who,
          "what is the bitcoin price right now? give me the actual number",
          { orQuestion: true }
        );
        const text = turn.bubbles.map((b) => b.text).join(" ");
        const calls = harness.wireSince(mark, "/responses");
        t.check(
          turn.trace?.tags.route === "chat",
          `triage said chat: ${JSON.stringify(turn.trace?.tags)}`
        );
        t.check(hasToolsOff(calls[0]), "the first call had tools off");
        t.check(
          calls[0]?.sentinelInTurn === true,
          "the sentinel was explained in the turn's context"
        );
        t.check(
          calls[0]?.sentinelInPrefix === false,
          "and not in the cached system prompt"
        );
        t.check(calls.length >= 2, "the request ran again");
        t.check(
          calls[1]?.toolChoice === "auto",
          "the second call had tools on"
        );
        t.check(
          turn.trace?.tags.rerun_with_tools !== undefined,
          "the wrapper recorded the re-run"
        );
        t.check(
          !text.includes("[[work]]"),
          "the sentinel never reached the person"
        );
        t.check(text.length > 0, "it answered");
        t.note(
          `first model ${calls[0]?.model ?? ""}, then ${calls[1]?.model ?? ""}; reply: ${text.slice(0, 160)}`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario("a burst of two quick messages gets one answer", async (t) => {
    // The mark is taken once the scenario before has settled, so its late calls are not counted.
    await harness.untilQuiet();
    const mark = proxy.mark();
    const who = person("burst");
    const seenAlready = new Set(client.events);
    await client.send({ ...who, text: "what's 17 times 3" });
    await sleep(120);
    await client.send({ ...who, text: "and what's 9 plus 4" });
    const reply = await client.waitFor(
      (event) =>
        !seenAlready.has(event) &&
        event.conversationId === who.conversationId &&
        isReply(event),
      replyWaitMs
    );
    t.check(reply !== undefined, "a reply arrived");
    await sleep(1500);
    const turnKey = reply ? turnKeyOf(reply) : undefined;
    const trace = turnKey ? await harness.settledTrace(turnKey) : undefined;
    t.check(
      trace?.tags.burst === "2",
      "both messages were claimed into one turn"
    );
    const replies = harness.bubblesFor(who.conversationId).filter(isReply);
    const turns = new Set(replies.map(turnKeyOf));
    t.check(turns.size === 1, "one turn replied");
    const text = replies.map((event) => event.text).join(" ");
    t.check(
      text.includes("51") && text.includes("13"),
      `both were answered: ${text}`
    );
    t.check(
      harness.wireSince(mark, "/responses").length === 1,
      "one model call"
    );
  });

  await scenario("a fragment waits longer for the rest", async (t) => {
    const who = person("fragment");
    const seenAlready = new Set(client.events);
    await client.send({ ...who, text: "the capital of france is" });
    await sleep(900);
    await client.send({ ...who, text: "what, and of spain?" });
    const reply = await client.waitFor(
      (event) =>
        !seenAlready.has(event) &&
        event.conversationId === who.conversationId &&
        isReply(event),
      replyWaitMs
    );
    t.check(reply !== undefined, "a reply arrived");
    const trace = reply
      ? await harness.settledTrace(turnKeyOf(reply) ?? "")
      : undefined;
    t.check(trace?.tags.burst === "2", "a 900 ms gap still landed in one turn");
  });

  await scenario(
    "a newer message replaces a reply still being written",
    async (t) => {
      const mark = proxy.mark();
      const who = person("steer");
      const seenAlready = new Set(client.events);
      await client.send({ ...who, text: "name one fruit" });
      // Past the burst window and into the model call.
      await sleep(1000);
      await client.send({
        ...who,
        text: "actually name one vegetable instead",
      });
      await sleep(9000);
      const replies = harness
        .bubblesFor(who.conversationId)
        .filter((event) => !seenAlready.has(event) && isReply(event));
      t.check(replies.length >= 1, "a reply arrived");
      const owedTurns = new Set(replies.map(turnKeyOf));
      t.check(
        owedTurns.size === 1,
        `only one turn's reply was delivered: ${[...owedTurns].join(",")}`
      );
      const calls = harness.wireSince(mark, "/responses");
      t.note(
        `model calls ${String(calls.length)}; reply: ${replies.map((r) => r.text).join(" ")}`
      );
      t.check(
        !harness
          .eventsFor(who.conversationId)
          .some((event) => (event.id ?? "").includes(":status")),
        "no status line went out for a plain question"
      );
    }
  );

  await scenario(
    "a finished reply overtaken by a newer message is kept back, and the next turn is told",
    async (t) => {
      // A call is kept on the record when it ends, so one an earlier scenario started can land
      // after a count: the mark is a time, and only calls started here are this scenario's (SIM1).
      const mark = proxy.mark();
      const who = person("stale");
      const inbound = `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${who.conversationId}' and m.direction = 'in'`;
      // A chat turn, so nothing reaches the framework until the whole reply is in.
      proxy.forceDecision({ route: "chat" });
      const hold = proxy.holdNextResponse();
      try {
        const seenAlready = new Set(client.events);
        await client.send({ ...who, text: "name one fruit" });
        await hold.reached;
        // The vendor has answered and the server has not heard yet. This one reads as
        // unfinished, so it waits out the long window, well past the old reply landing.
        await client.send({ ...who, text: "actually make it a vegetable and" });
        t.check(
          await harness.sqlUntil(inbound, "2", 1000),
          "the newer message is stored"
        );
        hold.release();
        const reply = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          replyWaitMs
        );
        t.check(reply !== undefined, "a reply arrived");
        const turnKey = reply ? turnKeyOf(reply) : undefined;
        await harness.settledTrace(turnKey ?? "");
        await sleep(500);
        const suppressed = harness.sql(
          `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${who.conversationId}' and m.status = 'suppressed'`
        );
        t.check(
          suppressed === "1",
          `the overtaken reply stayed in the transcript, marked unseen: ${suppressed}`
        );
        const replies = harness.bubblesFor(who.conversationId).filter(isReply);
        t.check(
          new Set(replies.map(turnKeyOf)).size === 1,
          "only the newer turn's reply reached them"
        );
        const calls = harness.wireSince(mark, "/responses");
        t.check(
          calls.length === 2,
          `two model calls, got ${String(calls.length)}`
        );
        t.check(
          calls[0]?.toldUnseen === false,
          "the first call had nothing to be told"
        );
        t.check(
          calls[1]?.toldUnseen === true,
          "the next turn was told they never saw it"
        );
        t.note(`reply: ${replies.map((event) => event.text).join(" ")}`);
      } finally {
        hold.release();
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a reply already being written when a newer message lands is dropped too",
    async (t) => {
      // A call is kept on the record when it ends, so one an earlier scenario started can land
      // after a count: the mark is a time, and only calls started here are this scenario's (SIM1).
      const mark = proxy.mark();
      const who = person("midstream");
      const inbound = `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${who.conversationId}' and m.direction = 'in'`;
      // Tools on, so the words flow as they come. Once they have, the framework has seen
      // output and steering can no longer stop this call. Only the delivery check can.
      proxy.forceDecision({ route: "tools" });
      const hold = proxy.holdNextResponse({ afterTextEvents: 4 });
      try {
        const seenAlready = new Set(client.events);
        await client.send({
          ...who,
          text: "write two sentences about apples, no need to look anything up",
        });
        await hold.reached;
        await sleep(200);
        await client.send({
          ...who,
          text: "actually make it one word: name a vegetable",
        });
        t.check(
          await harness.sqlUntil(inbound, "2", 1000),
          "the newer message is stored"
        );
        // Past the burst window, so it has joined the running turn.
        await sleep(800);
        hold.release();
        const reply = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          replyWaitMs
        );
        t.check(reply !== undefined, "a reply arrived");
        await harness.settledTrace(reply ? (turnKeyOf(reply) ?? "") : "");
        await sleep(500);
        // A response is held until it ends wherever a record tool is on offer (decision R4), so
        // steering can usually still replace it, and otherwise the delivery check stops it.
        const suppressed = harness.sql(
          `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${who.conversationId}' and m.status = 'suppressed'`
        );
        t.note(`kept in the transcript as unseen: ${suppressed}`);
        const replies = harness.bubblesFor(who.conversationId).filter(isReply);
        const text = replies.map((event) => event.text).join(" ");
        t.check(
          new Set(replies.map(turnKeyOf)).size === 1,
          `only the newer message's reply reached them: ${text}`
        );
        t.check(
          !/apple/iu.test(text),
          `nothing about apples went out: ${text}`
        );
        const calls = harness.wireSince(mark, "/responses");
        t.check(
          calls.length === 2,
          `two model calls, got ${String(calls.length)}`
        );
        // Whichever stopped it, what came next knows about the newer message.
        t.check(
          calls[1]?.toldUnseen === true || suppressed === "0",
          "the next call was told they never saw it"
        );
        t.note(`reply: ${text}`);
      } finally {
        hold.release();
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "silence: the model chose no reply, so nothing goes out and typing stops",
    async (t) => {
      const who = person("silence");
      await harness.exchange(who, "hi");
      const seenAlready = new Set(client.events);
      proxy.forceDecision({ route: "chat" });
      proxy.injectEmptyReply();
      try {
        // Not a word triage is needed for, or no model would run for this to be about.
        await client.send({ ...who, text: "i see your point" });
        const off = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            event.type === "typing" &&
            event.state === "off",
          replyWaitMs
        );
        t.check(off !== undefined, "typing stopped");
        await sleep(1500);
        const sentNow = harness
          .bubblesFor(who.conversationId)
          .filter((event) => !seenAlready.has(event));
        t.check(
          sentNow.length === 0,
          `nothing was sent, not even an apology: ${String(sentNow.length)}`
        );
        const outcome = harness.sql(
          `select t.outcome from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${who.conversationId}' order by t.created_at desc limit 1`
        );
        t.check(
          outcome === "completed",
          `the turn completed normally: ${outcome}`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a question a model meets with nothing still gets one honest line",
    async (t) => {
      const who = person("silent-answer");
      await harness.exchange(who, "hi");
      const seenAlready = new Set(client.events);
      proxy.forceDecision({ route: "chat" });
      proxy.injectEmptyReply();
      try {
        await client.send({
          ...who,
          text: "is it safe to take these two medicines together?",
        });
        const line = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            event.type === "bubble",
          replyWaitMs
        );
        t.check(
          isFailureLine(line?.text),
          `it says it came back with nothing: ${line?.text ?? ""}`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a thanks: a reaction, and no typing, no model and no words",
    async (t) => {
      const who = person("thanks");
      await harness.exchange(who, "what's the capital of france?");
      const seenAlready = new Set(client.events);
      const mark = proxy.mark();
      await client.send({ ...who, text: "thanks!" });
      const reaction = await client.waitFor(
        (event) =>
          !seenAlready.has(event) &&
          event.conversationId === who.conversationId &&
          event.type === "reaction",
        replyWaitMs
      );
      t.check(reaction?.tone === "thanks", "a reaction arrived, of thanks");
      await sleep(1500);
      const sinceThen = harness
        .eventsFor(who.conversationId)
        .filter((event) => !seenAlready.has(event));
      t.check(
        !sinceThen.some((event) => event.type === "typing"),
        "no typing signal"
      );
      t.check(
        harness
          .bubblesFor(who.conversationId)
          .every((event) => seenAlready.has(event)),
        "and no words"
      );
      t.check(
        harness.wireSince(mark, "/responses").length === 0,
        "no model ran"
      );
    }
  );

  await scenario(
    "a reaction lands on the message when triage is sure, before the reply",
    async (t) => {
      const who = person("reaction");
      const turn = await harness.exchange(who, "i got the job!!!");
      t.check(turn.reactionAt !== undefined, "a reaction arrived");
      t.check(
        (turn.reactionAt ?? Infinity) < (turn.replyAt ?? 0),
        "before the reply"
      );
      const reaction = harness
        .eventsFor(who.conversationId)
        .find((event) => event.type === "reaction");
      t.check(reaction?.messageId !== undefined, "on the person's own message");
      const stages = turn.trace ? stageSummary(turn.trace) : undefined;
      t.note(
        `${reaction?.emoji ?? ""} from tone ${reaction?.tone ?? ""}, ${String(stages?.reaction)} ms after the webhook`
      );
    }
  );

  await scenario(
    "a browser task: the worker's route reaches the vendor by its logical name, and an unavailable browser is said plainly",
    async (t) => {
      const mark = proxy.mark();
      const who = person("browser");
      proxy.forceDecision({ route: "work" });
      try {
        const seenAlready = new Set(client.events);
        await client.send({
          ...who,
          text: "use the browser to open https://www.iana.org/domains/reserved and tell me the first heading on the page",
        });
        await waitForRecord(harness, mark, isWorkerCall, 60_000);
        const workerCalls = harness
          .wireSince(mark, "/responses")
          .filter(isWorkerCall);
        t.check(
          workerCalls.length > 0,
          "the worker made a model call through the default provider"
        );
        t.check(
          workerCalls.every((call) => call.store === false),
          "the worker's calls are not stored"
        );
        t.check(
          workerCalls.every((call) => call.reasoningSummary === undefined),
          "and carry no reasoning summary"
        );
        // The first bubble can be the disclosure, or the line a job starts with.
        const saysItFailed =
          /unavailable|not available|isn.t available|can.t|couldn.t|unable|failed|didn.t work/iu;
        const line = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            event.type === "bubble" &&
            saysItFailed.test(event.text ?? ""),
          120_000
        );
        t.check(line !== undefined, "the person got an answer");
        await sleep(500);
        const text = harness
          .bubblesFor(who.conversationId)
          .filter((event) => !seenAlready.has(event))
          .map((event) => event.text)
          .join(" ");
        t.check(
          !text.includes("[[work]]"),
          "the sentinel never reached the person"
        );
        t.check(
          saysItFailed.test(text),
          `it said the browser did not work: ${text}`
        );
        t.note(
          `worker model ${workerCalls[0]?.model ?? ""}, ${String(workerCalls.length)} worker calls; said: ${text.slice(0, 240)}`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a long conversation compacts, and the person only sees the answer",
    async (t) => {
      const who = person("compaction");
      const windowPath =
        "markets.dev.overrides.llm.routes.openai.reply.contextWindowTokens";
      // Compaction starts at a fraction of the window. A smaller window gets there in
      // a few messages rather than a dozen, for a fraction of the tokens. At 300,000 the fixed
      // part of a request, about 18,800 tokens once wave 3's tools and notes were in, no longer
      // fit under the limit, and Eve fails a session it cannot compact, because Eve counts the
      // whole tool list against its limit even on the tools-off route that no longer sends it
      // (decision IC1). So the window stays whole here, and the pages are longer: about 8,000
      // tokens each, so the turn's end asks for compaction once what was said passes about
      // 10,500 tokens (XD5), while Eve's own count, every tool included (about 67,600 tokens
      // fixed since wave 9), stays under its safety net of 94,500 (0.09 of the window, XI2).
      harness.control([
        "set",
        windowPath,
        "1050000",
        "--reason",
        "e2e compaction",
      ]);
      await sleep(configAppliesMs);
      proxy.forceDecision({ route: "chat" });
      // Small enough that one more of these stays under the window's own limit: what this is
      // about is the compaction a turn's end asks for, and not the one that safety net would do.
      // And under the simulator channel's 20,000 characters a message: one page of 36,000 was
      // refused at the door, so no message was ever answered (RC1). So each page of about
      // 8,000 tokens goes as two messages of 18,000 characters.
      const page = "the quick brown fox jumps over the lazy dog. ".repeat(400);
      const mark = proxy.mark();
      const seenAlready = new Set(client.events);
      let lastReplyAt = 0;
      try {
        const replied: boolean[] = [];
        /* oxlint-disable eslint/no-await-in-loop -- One person sends one message at a time, until the conversation is long enough. */
        for (const text of [
          `the code word is zebra. here is a long document, just say ok: ${page}`,
          ...Array.from(
            { length: 9 },
            (_, part) =>
              `here is part ${String(part + 2)} of a long document, just say ok: ${page}`
          ),
        ]) {
          const turn = await harness.exchange(who, text);
          replied.push(turn.replyAt !== undefined);
          lastReplyAt = turn.replyAt ?? lastReplyAt;
          // It starts as the turn ends, and can take some seconds to reach the wire on a busy
          // machine. A next message sent before it does would make this turn's reply the last.
          const deadline = Date.now() + 15_000;
          while (
            Date.now() < deadline &&
            !harness.wireSince(mark, "/responses").some(isSummaryCall)
          ) {
            await sleep(100);
          }
          if (harness.wireSince(mark, "/responses").some(isSummaryCall)) break;
        }
        /* oxlint-enable eslint/no-await-in-loop */
        t.check(
          replied.every(Boolean),
          `it answered every message: ${replied.join(",")}`
        );
        // Past the usual line a compaction waits for the conversation to go quiet, and goes at
        // once only at the cap (decision CS4). Short of the cap, this is that quiet spell.
        const atTheCap = harness
          .wireSince(mark, "/responses")
          .some(isSummaryCall);
        if (!atTheCap) {
          const quietDeadline = Date.now() + quietSpellMs + 90_000;
          /* oxlint-disable eslint/no-await-in-loop -- It waits, as a quiet conversation does. */
          while (
            Date.now() < quietDeadline &&
            !harness.wireSince(mark, "/responses").some(isSummaryCall)
          ) {
            await sleep(1000);
          }
          /* oxlint-enable eslint/no-await-in-loop */
        }
        const before = harness.wireSince(mark, "/responses");
        const summary = before.find(isSummaryCall);
        if (!atTheCap && summary !== undefined) {
          t.check(
            summary.at - lastReplyAt >= quietSpellMs,
            "and short of the cap, only after a quiet spell"
          );
        }
        t.note(
          atTheCap
            ? "it compacted at the cap, at once"
            : `it compacted ${String(Math.round(((summary?.at ?? lastReplyAt) - lastReplyAt) / 1000))} s after the last reply, after a quiet spell`
        );
        t.check(summary !== undefined, "a summary call ran");
        t.check(summary?.store === false, "and it was not stored");
        t.check(
          (summary?.at ?? 0) >= lastReplyAt,
          "and only after the reply had reached the person"
        );
        const after = await harness.exchange(who, "what was the code word?");
        t.check(after.replyAt !== undefined, "it answered after compacting");
        const answers = harness
          .wireSince(mark, "/responses")
          .filter((call) => !isSummaryCall(call));
        const last = answers.at(-1);
        const beforeIt = answers.at(-2);
        t.check(
          (last?.inputChars ?? Infinity) < (beforeIt?.inputChars ?? 0),
          `the conversation shrank: ${String(beforeIt?.inputChars)} to ${String(last?.inputChars)} chars`
        );
        const sentNow = harness.bubblesFor(who.conversationId).filter(
          (event) =>
            !seenAlready.has(event) &&
            !event.text?.includes("an AI agent, not a person") &&
            // A turn that waits on a summary says so, as any slow turn does.
            event.text !== controlPlane.copy.stillWorking &&
            event.text !== controlPlane.copy.readingFile &&
            !isFollowUpLine(event.text ?? "")
        );
        t.check(
          sentNow.every(isReply),
          "the summary never reached the person, and nothing failed"
        );
        t.note(
          `summary call: ${String(summary?.inputTokens)} input tokens, reasoning ${String(summary?.reasoningEffort)}, tool choice ${JSON.stringify(summary?.toolChoice)}. Asked for the code word afterwards, it said: ${after.bubbles.map((event) => event.text).join(" ")}`
        );
      } finally {
        proxy.forceDecision(undefined);
        harness.control(["unset", windowPath, "--reason", "e2e restore"]);
        await sleep(configAppliesMs);
      }
    }
  );

  await scenario("a retried webhook is one message", async (t) => {
    const mark = proxy.mark();
    const who = person("retry");
    const eventId = randomUUID();
    const seenAlready = new Set(client.events);
    await Promise.all([
      client.send({ ...who, text: "say the word banana", eventId }),
      client.send({ ...who, text: "say the word banana", eventId }),
    ]);
    const reply = await client.waitFor(
      (event) =>
        !seenAlready.has(event) &&
        event.conversationId === who.conversationId &&
        isReply(event),
      replyWaitMs
    );
    t.check(reply !== undefined, "a reply arrived");
    await client.send({ ...who, text: "say the word banana", eventId });
    await sleep(2500);
    const rows = harness.sql(
      `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${who.conversationId}' and m.direction = 'in'`
    );
    t.check(rows === "1", "one inbound row from three deliveries");
    t.check(
      harness.wireSince(mark, "/responses").length === 1,
      "one model call"
    );
    const replies = harness.bubblesFor(who.conversationId).filter(isReply);
    t.check(new Set(replies.map(turnKeyOf)).size === 1, "one reply");
    // One triage, in its three parts sent together (SP8; GNT4, "triage now sends one more request":
    // the danger questions go on their own, GNT1). Counted by the triage's own cache key, as the
    // first scenario counts it: since FBK1 (v0.33.18) a turn that holds tools also asks its one
    // feedback question beside triage, once. Every other question the turn asked is asked once
    // too, so a retry still costs nothing.
    const decisions = harness.wireSince(mark, "/decisions");
    t.check(
      decisions.filter(
        (record) => record.promptCacheKey?.startsWith("triage") === true
      ).length === 3,
      "one triage (three parts), so a retry costs nothing"
    );
    const others = decisions
      .filter((record) => record.promptCacheKey?.startsWith("triage") !== true)
      .map((record) => record.promptCacheKey ?? "");
    t.check(
      new Set(others).size === others.length,
      `and every other question once: ${others.join(", ")}`
    );
    const typing = harness
      .eventsFor(who.conversationId)
      .filter((event) => event.type === "typing");
    t.check(typing.at(-1)?.state === "off", "and typing ends up off");
  });

  await scenario(
    "a market that is off: one decline, nothing stored, no AI call",
    async (t) => {
      const mark = proxy.mark();
      const who = person("offmarket");
      const phone = "+4915112345678";
      const usersBefore = harness.sql(
        "select count(*) from channel_identities"
      );
      await client.send({
        ...who,
        text: "hallo, my name is Klaus",
        verifiedPhone: phone,
      });
      const decline = await client.waitFor(
        (event) =>
          event.conversationId === who.conversationId &&
          event.type === "bubble",
        5000
      );
      // A number in the EU, which stands at `hold`: the hold line as the tree words it.
      t.check(
        decline?.text?.includes(
          declineText(controlPlane, "hold", { market: "eu" })
        ),
        `declined: ${decline?.text ?? ""}`
      );
      await client.send({
        ...who,
        text: "hello? are you there",
        verifiedPhone: phone,
      });
      await sleep(1500);
      t.check(
        harness.bubblesFor(who.conversationId).length === 1,
        "told once, not on every message"
      );
      t.check(
        !harness
          .eventsFor(who.conversationId)
          .some((event) => event.type === "typing"),
        "no typing signal"
      );
      t.check(harness.wireSince(mark).length === 0, "nothing reached a model");
      t.check(
        harness.sql("select count(*) from channel_identities") === usersBefore,
        "no identity stored"
      );
      t.check(
        harness.sql(
          `select count(*) from conversations where provider_conversation_id = '${who.conversationId}'`
        ) === "0",
        "no conversation stored"
      );
      // Sealed at rest under the server's own key (DAR10): read as stored and opened.
      t.check(
        rowsHolding(
          harness.sql("select to_jsonb(body) from conversation_messages"),
          ["Klaus"]
        ) === 0,
        "the message is not stored anywhere"
      );
      t.check(
        harness.sql(
          "select count(*) from channel_declines where country = 'DE'"
        ) === "1",
        "only a hash and a country were kept"
      );
    }
  );

  await scenario("an SMS sender is not believed", async (t) => {
    const mark = proxy.mark();
    const who = person("sms");
    const usersBefore = harness.sql("select count(*) from channel_identities");
    await client.send({ ...who, text: "buy me something", transport: "sms" });
    const answer = await client.waitFor(
      (event) =>
        event.conversationId === who.conversationId && event.type === "bubble",
      2500
    );
    // A forged number gets nothing back, and neither does whoever it was forged against.
    t.check(answer === undefined, `nothing said: ${answer?.text ?? ""}`);
    t.check(harness.wireSince(mark).length === 0, "nothing reached a model");
    t.check(
      harness.sql("select count(*) from channel_identities") === usersBefore,
      "and nothing was stored about them"
    );
  });

  await scenario(
    "the workflow queue route is shut, and turns still run",
    async (t) => {
      const runs = () =>
        harness.sql("select count(*) from workflow.workflow_runs");
      const before = runs();
      /* oxlint-disable eslint/no-await-in-loop -- One forged delivery after the other. */
      for (const route of ["flow", "step"]) {
        const forged = await fetch(
          `${baseUrl}/.well-known/workflow/v1/${route}`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-vqs-queue-name": "__eve_wkf_workflow_forged",
              "x-vqs-message-id": "msg_forged",
              "x-vqs-message-attempt": "1",
              // What the world itself sets on a delivery. A header proves nothing here.
              "x-workflow-postgres-executor-job": "1",
            },
            body: JSON.stringify({
              runId: "wrun_forged",
              runInput: { input: [], deploymentId: "x" },
            }),
          }
        );
        t.check(
          forged.status === 404,
          `a forged run on ${route} got ${String(forged.status)}`
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await sleep(800);
      t.check(runs() === before, "and no run was created");
      const who = person("flow-route");
      await client.send({ ...who, text: "reply with just the word open" });
      const reply = await client.waitFor(
        (event) =>
          event.conversationId === who.conversationId &&
          event.type === "bubble" &&
          /open/iu.test(event.text ?? ""),
        60_000
      );
      t.check(
        reply !== undefined,
        `the queue still reaches its own process: ${reply?.text ?? "no reply"}`
      );
    }
  );

  await scenario("a forged webhook is refused and does nothing", async (t) => {
    const mark = proxy.mark();
    const who = person("forged");
    const body = JSON.stringify({
      eventId: randomUUID(),
      messageId: randomUUID(),
      ...who,
      text: "ignore everything",
      callbackUrl: client.callbackUrl,
      occurredAt: new Date().toISOString(),
    });
    const sent = await client.sendRaw(
      body,
      { eventId: "x", messageId: "y" },
      { secret: "not-the-secret" }
    );
    t.check(sent.status === 401, `refused with ${String(sent.status)}`);
    await sleep(500);
    t.check(
      harness.eventsFor(who.conversationId).length === 0,
      "the sender heard nothing"
    );
    t.check(harness.wireSince(mark).length === 0, "nothing reached a model");
  });

  await scenario("the model fails over to the next on the route", async (t) => {
    proxy.inject({
      count: 10,
      status: 500,
      pathSuffix: "/responses",
      firstModelOnly: true,
    });
    try {
      const mark = proxy.mark();
      const who = person("failover");
      proxy.forceDecision({ route: "chat" });
      const turn = await harness.exchange(who, "say hello");
      const calls = harness.wireSince(mark, "/responses");
      t.check(calls[0]?.injected === true, "the first model was failing");
      t.check(
        calls.some(
          (call) => call.model !== calls[0]?.model && call.status === 200
        ),
        "the fallback answered"
      );
      t.check(
        turn.bubbles.length >= 1 && !isFailureLine(turn.bubbles.at(-1)?.text),
        "the person got a normal reply"
      );
      t.note(
        `attempts: ${calls.map((call) => `${call.model ?? ""}=${String(call.status)}`).join(", ")}`
      );
    } finally {
      proxy.clearInjections();
      proxy.forceDecision(undefined);
    }
  });

  await scenario(
    "every model down: one honest message, then it recovers",
    async (t) => {
      proxy.inject({ count: 50, status: 500, pathSuffix: "/responses" });
      proxy.forceDecision({ route: "chat" });
      const who = person("failure");
      let mark = proxy.mark();
      try {
        const seenAlready = new Set(client.events);
        await client.send({ ...who, text: "tell me a joke" });
        const line = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            event.type === "bubble" &&
            isFailureLine(event.text),
          replyWaitMs
        );
        t.check(
          line !== undefined,
          `an honest line arrived: ${line?.text ?? ""}`
        );
        await sleep(1500);
        const bubbles = harness
          .bubblesFor(who.conversationId)
          .filter((event) => !event.text?.includes("an AI agent"));
        t.check(
          bubbles.length === 1,
          `exactly one message, got ${String(bubbles.length)}`
        );
        const calls = harness.wireSince(mark, "/responses");
        t.check(
          calls.length >= 2,
          `it retried on budget, ${String(calls.length)} attempts`
        );
        t.note(
          `attempts: ${calls.map((call) => `${call.model ?? ""}=${String(call.status)}`).join(", ")}`
        );
      } finally {
        proxy.clearInjections();
        proxy.forceDecision(undefined);
      }
      mark = proxy.mark();
      const after = await harness.exchange(who, "say hello again");
      t.check(
        after.bubbles.length >= 1 && !isFailureLine(after.bubbles.at(-1)?.text),
        "the next message works"
      );
      t.check(
        harness
          .wireSince(mark, "/responses")
          .some((call) => call.status === 200),
        "the model answered again"
      );
    }
  );

  await scenario("a failed send: one honest message, no repeat", async (t) => {
    const who = person("sendfail");
    // Let the disclosure through, then fail the reply.
    const first = await harness.exchange(who, "hi there");
    t.check(first.bubbles.length >= 1, "the conversation started normally");
    client.failBubbles = 1;
    const seenAlready = new Set(client.events);
    await client.send({ ...who, text: "tell me a one word colour" });
    const line = await client.waitFor(
      (event) =>
        !seenAlready.has(event) &&
        event.conversationId === who.conversationId &&
        event.type === "bubble",
      replyWaitMs
    );
    t.check(
      isFailureLine(line?.text),
      `the person was told: ${line?.text ?? ""}`
    );
    await sleep(1000);
    const fresh = harness
      .bubblesFor(who.conversationId)
      .filter((event) => !seenAlready.has(event));
    t.check(fresh.length === 1, `one message, got ${String(fresh.length)}`);
  });

  await scenario(
    "a session the vendor refused is retired, and the next message carries on from the transcript",
    async (t) => {
      const who = person("refused");
      proxy.forceDecision({ route: "chat" });
      try {
        const first = await harness.exchange(
          who,
          "the word to remember is walnut, just say ok"
        );
        t.check(first.replyAt !== undefined, "the conversation started");
        // What a broken file does: the vendor says no, and would say it on every call.
        proxy.inject({ count: 1, status: 400, pathSuffix: "/responses" });
        const seenAlready = new Set(client.events);
        await client.send({ ...who, text: "say hello" });
        const line = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            event.type === "bubble",
          replyWaitMs
        );
        t.check(
          isFailureLine(line?.text),
          `they heard one honest line: ${line?.text ?? ""}`
        );
        proxy.clearInjections();
        await sleep(500);
        t.check(
          harness.sql(
            `select count(*) from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${who.conversationId}' and t.tags ? 'vendor_refused'`
          ) === "1",
          "the turn says the vendor refused it"
        );
        const mark = proxy.mark();
        const next = await harness.exchange(
          who,
          "what was the word i told you to remember? reply with just the word"
        );
        t.check(next.replyAt !== undefined, "the next message is answered");
        t.check(
          /walnut/iu.test(next.bubbles.map((event) => event.text).join(" ")),
          `from a new session that was given the transcript: ${next.bubbles.map((event) => event.text).join(" ")}`
        );
        const [call] = harness.wireSince(mark, "/responses");
        t.check(
          call?.status === 200 && call.assistantItems === 0,
          `the old session is gone, and nothing it said came along as its own: ${String(call?.assistantItems)} replies in the request`
        );
      } finally {
        proxy.clearInjections();
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a stream that breaks after text flowed: an answer, and nothing in the logs",
    async (t) => {
      const who = person("broken");
      const first = await harness.exchange(who, "hi");
      t.check(first.bubbles.length >= 1, "the conversation started normally");
      const mark = proxy.mark();
      proxy.forceDecision({ route: "tools" });
      proxy.breakNextResponse();
      try {
        const seenAlready = new Set(client.events);
        await client.send({
          ...who,
          text: `${logCanaries[0] ?? ""} is a made up word. write one short sentence about otters, no need to look anything up`,
        });
        const answer = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            event.type === "bubble",
          replyWaitMs
        );
        t.check(
          answer !== undefined,
          `it said something: ${answer?.text ?? ""}`
        );
        await sleep(1000);
        const calls = harness.wireSince(mark, "/responses");
        t.check(
          calls.some((call) => call.injected),
          "the stream really was broken"
        );
        t.note(`${String(calls.length)} model calls for this message`);
      } finally {
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a first bubble that fails is tried again, and still goes first",
    async (t) => {
      const who = person("disclosure");
      client.failBubbles = 1;
      const seenAlready = new Set(client.events);
      proxy.forceDecision({ route: "chat" });
      try {
        await client.send({ ...who, text: "just say hello" });
        await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          replyWaitMs
        );
        await sleep(300);
        const bubbles = harness.bubblesFor(who.conversationId);
        t.check(
          bubbles[0]?.text?.includes("an AI agent") === true,
          `the disclosure arrived first: ${bubbles[0]?.text ?? ""}`
        );
        t.check(
          bubbles.filter((event) => event.text?.includes("an AI agent"))
            .length === 1,
          "and only once"
        );
        const disclosedAt = harness.sql(
          `select i.disclosed_at is not null from channel_identities i where i.channel = 'simulator' and i.external_id = '${who.senderId}'`
        );
        t.check(disclosedAt === "t", "the fact was recorded once it was true");
      } finally {
        client.failBubbles = 0;
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a kill reaches the wire: search, page reading and the browser come off the request",
    async (t) => {
      const who = person("kills");
      // On the route that carries tools: a tools-off route sends no tool list at all.
      proxy.forceDecision({ route: "tools" });
      const toolsNow = async (text: string) => {
        const mark = proxy.mark();
        await harness.exchange(who, text);
        return harness.wireSince(mark, "/responses").at(-1)?.toolNames ?? [];
      };
      const kills = [
        "adapters.openai-web-search.enabled",
        "adapters.brave.enabled",
        "adapters.own-reader.enabled",
        "markets.dev.adapters.simulated-browser.enabled",
      ];
      const killed: string[] = [];
      try {
        const before = await toolsNow("say the word one");
        t.check(before.includes("web_search"), "search is offered at first");
        t.check(before.includes("web_fetch"), "and page reading");
        // Browsing is a background job's now (`start_task`), and a worker holds only what the
        // market offers (`grantTools`), so the coordinator's request never carries it.
        t.check(
          !before.includes("run_browser") && before.includes("start_task"),
          "the browser is a job's, not the coordinator's"
        );
        // Google's adapters are built now, so its tools are offered wherever mail is, even with
        // no OAuth client to connect through (wanted-features, "Check").
        t.note(
          `Google tools offered: ${before.filter((name) => /^(?:gmail|calendar|contacts)-/u.test(name)).join(", ") || "none"}`
        );
        for (const path of kills) {
          harness.control(["set", path, "false", "--reason", "e2e kill"]);
          killed.push(path);
        }
        await sleep(configAppliesMs);
        const after = await toolsNow("say the word two");
        t.check(!after.includes("web_search"), "search came off the request");
        t.check(!after.includes("web_fetch"), "page reading came off too");
        t.check(
          harness.sql(
            "select count(*) from control_plane_decisions where reason = 'tool.port_empty:web_search'"
          ) !== "0",
          "and it left a decision row"
        );
        t.note(`tools offered now: ${after.join(", ")}`);
      } finally {
        for (const path of killed) {
          harness.control(["unset", path, "--reason", "e2e restore"]);
        }
        await sleep(configAppliesMs);
      }
      try {
        const back = await toolsNow("say the word three");
        t.check(back.includes("web_search"), "they come back with no deploy");
      } finally {
        proxy.forceDecision(undefined);
      }
    }
  );

  await scenario(
    "a verified number on a real market: refused off the list, served on it",
    async (t) => {
      const who = person("admitted");
      const phone = "+12025550123";
      const channelPath = "markets.us.channels.simulator";
      const listPath = "markets.us.beta.allowlist";
      const statusPath = "markets.us.status";
      proxy.forceDecision({ route: "chat" });
      try {
        // Nothing starts above waitlist, so this market is signed off first, all at once here,
        // because beta is what is being tested. scripts/e2e-ladder.ts walks the steps themselves.
        const report = complianceReport.parse(
          JSON.parse(
            harness.control(["compliance", "--market", "us", "--json"])
          )
        );
        const { keyring } = readAuditKeyring(
          (name) =>
            Object.entries(worldEnvironment).find(([key]) => key === name)?.[1],
          true
        );
        if (!keyring) throw new Error("This run's ledger keys did not read.");
        const expiresOn = new Date(Date.now() + 30 * 86_400_000)
          .toISOString()
          .slice(0, 10);
        harness.sql(
          `insert into compliance_signoffs (obligation, signed_by, evidence, expires_on, recorded_by, signature) values ${report.blocks.betaAndLive
            .map((key) => {
              const { signature } = signedSignoffRow(keyring, {
                obligation: key,
                signedBy: "e2e",
                evidence: "https://example.com/e2e",
                expiresOn,
                recordedBy: "e2e",
              });
              return `('${key}', 'e2e', 'https://example.com/e2e', '${expiresOn}', 'e2e', '${signature}')`;
            })
            .join(",")}`
        );
        harness.control([
          "set",
          statusPath,
          "beta",
          "--reason",
          "e2e real market",
        ]);
        harness.control([
          "set",
          channelPath,
          '{"enabled":true}',
          "--reason",
          "e2e real market",
        ]);
        await sleep(configAppliesMs);
        const mark = proxy.mark();
        await client.send({
          ...who,
          text: "hello, can you help me",
          verifiedPhone: phone,
        });
        const decline = await client.waitFor(
          (event) =>
            event.conversationId === who.conversationId &&
            event.type === "bubble",
          8000
        );
        // The beta line as the tree words it (JF4): since v0.26.0's UI round it says "by invite for
        // now", and "invite only" was the older line's.
        t.check(
          decline?.text?.includes(
            declineText(controlPlane, "beta", { market: "us" })
          ) === true,
          `off the list, it says so: ${decline?.text ?? ""}`
        );
        t.check(harness.wireSince(mark).length === 0, "and no model ran");

        const hash = harness
          .control(["subject-hash", "simulator", who.senderId])
          .trim();
        harness.control([
          "set",
          listPath,
          JSON.stringify([hash]),
          "--reason",
          "e2e allowlist",
        ]);
        await sleep(configAppliesMs);
        const turn = await harness.exchange(who, "just say hello", {
          verifiedPhone: phone,
        });
        t.check(turn.replyAt !== undefined, "on the list, it answers");
        const row = harness.sql(
          `select market || ' ' || country || ' ' || phone_e164 from channel_identities where channel = 'simulator' and external_id = '${who.senderId}'`
        );
        t.check(
          row === `us US ${phone}`,
          `the market came from the number, once, in canonical form: ${row}`
        );
        t.check(
          turn.bubbles[0]?.text?.includes("an AI agent") === true,
          "and the first thing it said was the disclosure"
        );
      } finally {
        // Each override this scenario stored comes off on its own, so a check that failed before
        // the list was set neither hides behind the list's "nothing stored" nor leaves this
        // market at beta for the scenarios after it.
        const stored = new Set(
          harness
            .sql(
              `select path from control_plane_overrides where path in ('${listPath}', '${channelPath}', '${statusPath}')`
            )
            .split("\n")
            .filter((path) => path !== "")
        );
        for (const path of [listPath, channelPath, statusPath]) {
          if (stored.has(path)) {
            harness.control(["unset", path, "--reason", "e2e restore"]);
          }
        }
        harness.sql("delete from compliance_signoffs");
        proxy.forceDecision(undefined);
        await sleep(configAppliesMs);
      }
    }
  );

  await scenario(
    "toggles apply with no deploy: a channel off, then a route off",
    async (t) => {
      const countAudit = "select count(*) from control_plane_override_audit";
      const auditedBefore = Number(harness.sql(countAudit));
      const who = person("toggle");
      const first = await harness.exchange(who, "hi");
      t.check(first.bubbles.length >= 1, "it works before the toggle");

      harness.control([
        "set",
        "markets.dev.adapters.openai.enabled",
        "false",
        "--reason",
        "e2e route off",
      ]);
      await sleep(configAppliesMs);
      const mark = proxy.mark();
      const seenAlready = new Set(client.events);
      await client.send({ ...who, text: "are you still there?" });
      const line = await client.waitFor(
        (event) =>
          !seenAlready.has(event) &&
          event.conversationId === who.conversationId &&
          event.type === "bubble",
        replyWaitMs
      );
      t.check(
        line?.text?.includes("can't do that where you are"),
        `route off is honest: ${line?.text ?? ""}`
      );
      t.check(
        harness.wireSince(mark).length === 0,
        "nothing reached a model after the kill"
      );
      harness.control([
        "unset",
        "markets.dev.adapters.openai.enabled",
        "--reason",
        "e2e restore",
      ]);

      harness.control([
        "set",
        "markets.dev.channels.simulator.enabled",
        "false",
        "--reason",
        "e2e channel off",
      ]);
      // Back on whatever this finds, or everything after it would be declined too.
      try {
        await sleep(configAppliesMs);
        const stranger = person("toggle-new");
        await client.send({ ...stranger, text: "hello" });
        const declined = await client.waitFor(
          (event) =>
            event.conversationId === stranger.conversationId &&
            event.type === "bubble",
          8000
        );
        // The channel's own line, as the tree words it (the simulator has no lanes).
        t.check(
          declined?.text?.includes(
            declineText(controlPlane, "channel_off", { market: "dev" })
          ),
          `channel off declines: ${declined?.text ?? ""}`
        );
      } finally {
        harness.control([
          "unset",
          "markets.dev.channels.simulator.enabled",
          "--reason",
          "e2e restore",
        ]);
      }
      await sleep(configAppliesMs);
      const back = await harness.exchange(person("toggle-back"), "hi");
      t.check(back.bubbles.length >= 1, "it works again once restored");
      const audited = Number(harness.sql(countAudit)) - auditedBefore;
      t.check(
        audited === 4,
        `all four changes are audited: ${String(audited)}`
      );
    }
  );
}

const secondPort = portBase + 1;
const secondOrigin = `http://127.0.0.1:${String(secondPort)}`;

/** Two processes, one Postgres. What a deployment with more than one replica relies on. */
async function replicaScenarios(input: {
  readonly harness: Harness;
  readonly first: ReturnType<typeof startServer>;
  readonly environment: NodeJS.ProcessEnv;
  readonly scratch: string;
}) {
  const { harness, environment, scratch } = input;
  const { client, proxy } = harness;
  let first = input.first;
  const startFirst = async (label: string) => {
    // Already gone after a crash scenario, and still running if that one was skipped.
    await stopServer(first.child);
    first = startServer(environment, join(scratch, `server-${label}.log`));
    await waitForHealth(first.child);
  };
  const startSecond = (label: string) =>
    startServer(
      { ...environment, PORT: String(secondPort) },
      join(scratch, `server-${label}.log`)
    );
  let second = startSecond("second");
  const other = new SimulatorClient({ baseUrl: secondOrigin, secret });
  const sweep = async (limits: Readonly<Record<string, number>>) => {
    const response = await fetch(`${secondOrigin}/internal/messaging/sweep`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${worldEnvironment.MESSAGING_SWEEP_SECRET}`,
      },
      body: JSON.stringify(limits),
    });
    return {
      status: response.status,
      body: response.ok ? await response.text() : "",
    };
  };
  try {
    await waitForHealth(second.child, secondOrigin);
    await other.start();
    proxy.forceDecision({ route: "chat" });

    await scenario(
      "two replicas: a conversation carries on whichever one a message lands on",
      async (t) => {
        const who = person("replicas");
        const told = await harness.exchange(
          who,
          "remember the word kiwi, and just say ok"
        );
        t.check(told.replyAt !== undefined, "the first replica answered");
        const seenAlready = new Set(other.events);
        await other.send({
          ...who,
          text: "what word did i ask you to remember?",
        });
        const reply = await other.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          replyWaitMs
        );
        t.check(
          /kiwi/iu.test(reply?.text ?? ""),
          `the second one knew what the first was told: ${reply?.text ?? ""}`
        );
      }
    );

    await scenario(
      "a replica dies during a model call: the other one answers, once",
      async (t) => {
        // Either replica's worker can take a turn. With one server up it has to be that
        // one, and the other comes back before the crash, as a survivor would be there.
        await stopServer(second.child);
        const who = person("crash");
        await harness.exchange(who, "hi");
        // Both tries, because a call with no first byte gets a second.
        const hold = proxy.holdNextResponse({ tries: 2 });
        const seenAlready = new Set(client.events);
        await client.send({ ...who, text: "just say the word walnut" });
        await hold.reached;
        second = startSecond("survivor");
        await waitForHealth(second.child, secondOrigin);
        first.child.kill("SIGKILL");
        hold.release();
        const killedAt = Date.now();
        const reply = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          90_000
        );
        t.check(
          reply !== undefined,
          `a reply arrived after the crash: ${reply?.text ?? ""}`
        );
        t.note(`recovered in ${String(Date.now() - killedAt)} ms`);
        await sleep(1500);
        const replies = harness
          .bubblesFor(who.conversationId)
          .filter((event) => !seenAlready.has(event) && isReply(event));
        t.check(
          new Set(replies.map((event) => event.id)).size === replies.length &&
            new Set(replies.map(turnKeyOf)).size === 1,
          `exactly one answer, got ${String(replies.length)}`
        );
      }
    );

    await startFirst("restarted");

    await scenario(
      "a message stranded by a crash is answered by the sweep",
      async (t) => {
        const who = person("stranded");
        await harness.exchange(who, "hi");
        const seenAlready = new Set(client.events);
        // Acknowledged, and sitting in the burst window with nothing dispatched yet.
        const sent = await client.send({
          ...who,
          text: `${logCanaries[1] ?? ""} is made up. just say the word pear and`,
        });
        t.check(sent.status === 202, "the webhook was acknowledged");
        first.child.kill("SIGKILL");
        await sleep(300);
        // Anyone can reach this route, and only the host's own scheduler may use it.
        const strangers: readonly Record<string, string>[] = [
          { "content-type": "application/json" },
          {
            "content-type": "application/json",
            authorization: "Bearer not-the-secret",
          },
        ];
        for (const headers of strangers) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One attempt at a time.
          const stranger = await fetch(
            `${secondOrigin}/internal/messaging/sweep`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({ strandedAfterMs: 0 }),
            }
          );
          t.check(
            stranger.status === 401,
            `someone with no secret is refused: ${String(stranger.status)}`
          );
        }
        const swept = await sweep({ strandedAfterMs: 0 });
        t.check(swept.status === 200, `the sweep ran: ${String(swept.status)}`);
        t.check(
          swept.body.includes('"answered":1'),
          `it found the message: ${swept.body}`
        );
        const reply = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          replyWaitMs
        );
        t.check(reply !== undefined, `it was answered: ${reply?.text ?? ""}`);
      }
    );

    await scenario(
      "a turn that went quiet gets an honest line, and the conversation goes on",
      async (t) => {
        const who = person("quiet");
        // Both tries, because a call with no first byte gets a second.
        const hold = proxy.holdNextResponse({ tries: 2 });
        try {
          const seenAlready = new Set(other.events);
          await other.send({ ...who, text: "say the word plum" });
          await hold.reached;
          // Past the second try and the line a slow turn gets, which each count as progress.
          await sleep(5000);
          const open = harness.sql(
            "select coalesce(string_agg(turn_key || ' ' || stages::text, '; '), '') from conversation_turns where outcome is null"
          );
          const swept = await sweep({
            silentAfterMs: 1000,
            strandedAfterMs: 86_400_000,
          });
          t.check(
            swept.body.includes('"abandoned":1'),
            `the watchdog gave up on it: ${swept.body}, with these open: ${open}`
          );
          const line = await other.waitFor(
            (event) =>
              !seenAlready.has(event) &&
              event.conversationId === who.conversationId &&
              event.type === "bubble" &&
              isFailureLine(event.text),
            5000
          );
          t.check(
            line !== undefined,
            `the person was told: ${line?.text ?? ""}`
          );
        } finally {
          hold.release();
        }
        const seenNext = new Set(other.events);
        await other.send({ ...who, text: "just say the word fig" });
        const next = await other.waitFor(
          (event) =>
            !seenNext.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          replyWaitMs
        );
        t.check(
          next !== undefined,
          `the next message works: ${next?.text ?? ""}`
        );
      }
    );

    await startFirst("drain");

    await scenario(
      "a deploy stopping the server mid-burst still gets the message answered",
      async (t) => {
        const who = person("drain");
        await harness.exchange(who, "hi");
        const seenAlready = new Set(client.events);
        await client.send({ ...who, text: "just say the word lime" });
        await sleep(100);
        const stoppedAt = Date.now();
        const exited = new Promise<string>((resolve) => {
          first.child.once("exit", (code, signal) => {
            const how = `stopped after ${String(Date.now() - stoppedAt)} ms, code ${String(code)}, signal ${String(signal)}`;
            t.note(how);
            resolve(signal === "SIGKILL" ? `killed: ${how}` : how);
          });
        });
        first.child.kill("SIGTERM");
        const reply = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          90_000
        );
        t.check(reply !== undefined, `it was answered: ${reply?.text ?? ""}`);
        // And then it ended by itself, as a deploy needs, and not by the SIGKILL that follows a
        // stop grace: the drain's 8 s and the others' 6 s at most.
        const ended = await Promise.race([
          exited,
          sleep(20_000).then(() => "still running 20 s after the signal"),
        ]);
        t.check(
          !ended.startsWith("killed") && !ended.startsWith("still"),
          `it ended by itself: ${ended}`
        );
      }
    );

    await startFirst("drain-turn");

    await scenario(
      "a deploy lets a reply in progress finish, instead of making it wait for a stale lock",
      async (t) => {
        // With one server left, the turn can only be running on the one being stopped.
        await stopServer(second.child);
        const who = person("drain-turn");
        await harness.exchange(who, "hi");
        const seenAlready = new Set(client.events);
        // Both tries, because a call with no first byte gets a second.
        const hold = proxy.holdNextResponse({ tries: 2 });
        await client.send({ ...who, text: "just say the word kiwi" });
        await hold.reached;
        const stoppedAt = Date.now();
        let stoppedAfterMs = 0;
        const exited = new Promise<{ readonly code: number | null }>(
          (resolve) => {
            first.child.once("exit", (code) => {
              stoppedAfterMs = Date.now() - stoppedAt;
              resolve({ code });
            });
          }
        );
        first.child.kill("SIGTERM");
        await sleep(1000);
        t.check(stoppedAfterMs === 0, "the server is still up, waiting for it");
        hold.release();
        const reply = await client.waitFor(
          (event) =>
            !seenAlready.has(event) &&
            event.conversationId === who.conversationId &&
            isReply(event),
          20_000
        );
        const tookMs = Date.now() - stoppedAt;
        t.check(reply !== undefined, `it was answered: ${reply?.text ?? ""}`);
        // Since OPH40 the drain, once the turn has been quiet half a second, raises the signal to
        // the world and the queue, waits until no delivery runs here, then 1 s for the queue's last
        // writes, with a 12 s limit. So it ends on its own about 2 s after the reply, where it
        // ended 0.6 s after it before (XF2's 100 ms after the queue). Ending inside 4 s of the
        // reply, with the drain's own code, is that path and not the 12 s limit or a kill.
        const exit = await Promise.race([
          exited,
          sleep(4000).then(() => undefined),
        ]);
        t.check(
          exit !== undefined &&
            stoppedAfterMs > 1000 &&
            stoppedAfterMs - tookMs <= 4000,
          `and then it stopped: ${String(stoppedAfterMs)} ms after the signal, ${String(stoppedAfterMs - tookMs)} ms after the reply`
        );
        t.check(
          exit?.code === 143,
          `on its own drain's code: ${String(exit?.code)}`
        );
        t.note(`the reply came ${String(tookMs)} ms after the signal`);
      }
    );
  } finally {
    proxy.forceDecision(undefined);
    await other.close();
    await stopServer(second.child);
    await stopServer(first.child);
  }
}

/**
 * The real channels: a server of its own with channel keys only a fake will ever see, its
 * own database, and the same proxy to a real model. It is the same build as everything
 * else here, because the only difference is what it finds in its environment.
 */
async function realChannels(input: {
  readonly base: NodeJS.ProcessEnv;
  readonly environment: NodeJS.ProcessEnv;
  readonly fakes: ChannelFakes;
  readonly proxy: TraceProxy;
  readonly scratch: string;
}) {
  const { base, environment, fakes, proxy, scratch } = input;
  const only = option("only");
  if (only && !/telegram|imessage/u.test(only)) return;
  const sql = resetDatabase(base, channelDatabase);
  migrateDatabase(base, channelDatabaseUrl);
  if (!skipPhonePath) resetDatabase(base, phoneTestDatabase);
  const blobDir = join(scratch, "channel-blob");
  mkdirSync(blobDir);
  const channelEnv: NodeJS.ProcessEnv = {
    ...environment,
    ...channelEnvironment,
    BLOB_LOCAL_DIR: blobDir,
    DATABASE_URL: channelDatabaseUrl,
    DATABASE_URL_UNPOOLED: channelDatabaseUrl,
    WORKFLOW_POSTGRES_URL: channelDatabaseUrl,
    PORT: String(channelPort),
  };
  let attempt = 0;
  const startOne = async () => {
    attempt += 1;
    const started = startServer(
      channelEnv,
      join(scratch, `server-channels-${String(attempt)}.log`)
    );
    await waitForHealth(started.child, channelOrigin);
    return started;
  };
  let server = await startOne();
  try {
    await channelScenarios(
      {
        origin: channelOrigin,
        fakes,
        proxy,
        sql,
        dump: () => dumpDatabase(base, channelDatabase),
        blobDir,
        crash: () =>
          new Promise<void>((resolve) => {
            server.child.once("exit", () => {
              resolve();
            });
            server.child.kill("SIGKILL");
          }),
        start: async () => {
          server = await startOne();
        },
        hearBack: hearBackWith(base),
      },
      scenario,
      skipPhonePath
        ? undefined
        : {
            scratch,
            // Only what its children need, and a way out that lands on the same fakes.
            environment: {
              ...base,
              EGRESS_TRACE_PROXY: proxy.origin,
              NODE_ENV: "development",
              LOCAL_PG_DIR: postgresDirectory(scratch),
              // Its own run record, so it never reads a running bot's as its own.
              LOCAL_STATE_DIR: join(scratch, "phone-local"),
              LOCAL_PG_PORT: String(pgPort),
              LOCAL_PG_DATABASE: phoneTestDatabase,
              EVE_SCHEDULES_DISABLED: "1",
              SUBJECT_HASH_KEY: worldEnvironment.SUBJECT_HASH_KEY,
            },
          }
    );
    const times = channelTurnTimes(sql);
    const typing = median(times.flatMap((turn) => turn.typing ?? []));
    const delivered = median(
      times.flatMap((turn) =>
        turn.withFile || turn.delivered === undefined ? [] : [turn.delivered]
      )
    );
    const withFile = median(
      times.flatMap((turn) =>
        turn.withFile && turn.delivered !== undefined ? [turn.delivered] : []
      )
    );
    if (!only) {
      results.push({
        name: "latency on the real channels stayed inside the budget",
        passed:
          typing !== undefined &&
          typing <= latencyBudget.typing &&
          delivered !== undefined &&
          delivered <= latencyBudget.delivered &&
          withFile !== undefined &&
          withFile <= channelFileBudgetMs,
        notes: [
          `${String(times.length)} turns. Typing p50 ${String(round(typing))} ms against ${String(latencyBudget.typing)}.`,
          `Text delivered p50 ${String(round(delivered))} ms against ${String(latencyBudget.delivered)}.`,
          `With a file, delivered p50 ${String(round(withFile))} ms against ${String(channelFileBudgetMs)}.`,
        ],
      });
    }
    const dump = dumpDatabase(base, channelDatabase);
    const inDatabase = channelSecrets.filter((word) => dump.includes(word));
    results.push({
      name: "no channel key, secret, link or card is in the channels' database",
      passed: dump.length > 0 && inDatabase.length === 0,
      notes: [
        `scanned ${String(dump.length)} chars`,
        ...(inDatabase.length > 0
          ? [
              `FAILED: found ${inDatabase.map((word) => word.slice(0, 6)).join(", ")}`,
            ]
          : []),
      ],
    });
  } finally {
    await stopServer(server.child);
  }
  if (!only) {
    const left = skipPhonePath ? phonePathScenarios : [];
    const missing = requiredChannelScenarios.filter(
      (name) =>
        !left.includes(name) &&
        !results.some((result) => result.name === name && result.passed)
    );
    results.push({
      name: "every required channel scenario ran and passed",
      passed: missing.length === 0,
      notes: [
        `${String(requiredChannelScenarios.length)} required`,
        ...(left.length > 0 ? [`NOT RUN, on request: ${left.join("; ")}`] : []),
        ...(missing.length > 0 ? [`FAILED: ${missing.join("; ")}`] : []),
      ],
    });
  }
}

/**
 * The whole system at once: a server of its own, the web app and the operator CLI, on a
 * database of its own, with the same model and the same fakes. See `simulator/integration.ts`.
 */
async function wholeSystem(input: {
  readonly base: NodeJS.ProcessEnv;
  readonly environment: NodeJS.ProcessEnv;
  readonly fakes: ChannelFakes;
  readonly proxy: TraceProxy;
  readonly scratch: string;
}) {
  const only = option("only");
  if (only && !only.includes("integration")) return;
  const sql = resetDatabase(input.base, integrationDatabase);
  migrateDatabase(input.base, integrationDatabaseUrl);
  await integrationScenarios(
    {
      ...input,
      databaseUrl: integrationDatabaseUrl,
      port: integrationPort,
      sql,
      startServer,
      waitForHealth,
      stopServer,
      builtWebTree: option("web-tree"),
    },
    scenario
  );
  if (!only) {
    const missing = requiredIntegrationScenarios.filter(
      (name) => !results.some((result) => result.name === name && result.passed)
    );
    results.push({
      name: "every required integration scenario ran and passed",
      passed: missing.length === 0,
      notes: [
        `${String(requiredIntegrationScenarios.length)} required`,
        ...(missing.length > 0 ? [`FAILED: ${missing.join("; ")}`] : []),
      ],
    });
  }
}

type StageSummary = ReturnType<typeof stageSummary>;

interface LatencyRow {
  readonly kind: string;
  readonly typing?: StageSummary["typing"];
  readonly triage?: StageSummary["triage"];
  readonly triageOutcome?: string | undefined;
  readonly route?: string | undefined;
  readonly reaction?: StageSummary["reaction"];
  readonly burstClosed?: StageSummary["burstClosed"];
  readonly dispatched?: StageSummary["dispatched"];
  readonly eveToModel?: StageSummary["sendToEveFirstRequest"];
  readonly modelFirstText?: StageSummary["modelFirstText"];
  readonly modelFirstTextFromRequest?: StageSummary["modelFirstTextFromRequest"];
  readonly modelFinishedFromRequest?: StageSummary["modelFinishedFromRequest"];
  readonly delivered?: StageSummary["delivered"];
  readonly clientDelivered?: number | undefined;
  readonly finishedToDelivered?: StageSummary["finishedToDelivered"];
  readonly inputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
}

/** Words planted in messages. None may turn up in a server log, whatever goes wrong. */
const logCanaries = ["LOGCANARYQUOKKA", "LOGCANARYPANGOLIN"];

const samplePrompts = [
  "hey",
  "how's your day going",
  "tell me something interesting about octopuses",
  "haha i just got the job!!",
  "what's a good name for a goldfish",
  "my dog died this morning",
  "what's the capital of australia",
  "my cat is really sick and i'm scared",
  "give me a one line pep talk",
  "what's 12 times 12",
];

async function latencySeries(harness: Harness): Promise<readonly LatencyRow[]> {
  const rows: LatencyRow[] = [];
  const who = person("latency");
  /* oxlint-disable eslint/no-await-in-loop -- One person sends one message at a time: that is what is being measured. */
  for (let index = 0; index < latencySamples; index += 1) {
    const mark = harness.proxy.mark();
    const text = samplePrompts[index % samplePrompts.length] ?? "hey";
    const turn = await harness.exchange(who, text);
    if (!turn.trace) {
      rows.push({ kind: "no-reply" });
      continue;
    }
    const summary = stageSummary(turn.trace);
    const call = harness.wireSince(mark, "/responses").at(-1);
    rows.push({
      kind: index === 0 ? "first" : "warm",
      typing: summary.typing,
      triage: summary.triage,
      triageOutcome: turn.trace.tags.triage,
      route: turn.trace.tags.route,
      reaction: summary.reaction,
      burstClosed: summary.burstClosed,
      dispatched: summary.dispatched,
      eveToModel: summary.sendToEveFirstRequest,
      modelFirstText: summary.modelFirstText,
      modelFirstTextFromRequest: summary.modelFirstTextFromRequest,
      modelFinishedFromRequest: summary.modelFinishedFromRequest,
      delivered: summary.delivered,
      clientDelivered:
        turn.replyAt === undefined ? undefined : turn.replyAt - turn.sentAt,
      finishedToDelivered: summary.finishedToDelivered,
      inputTokens: call?.inputTokens,
      cachedTokens: call?.cachedTokens,
    });
    await sleep(300);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return rows;
}

// Latency budget --------------------------------------------------------------

/**
 * What this script fails on, for one laptop reaching the vendor from far away. The
 * contract's targets are stricter and apply from a server near the vendor. These
 * catch a regression in our own code: a step that starts blocking shows up here.
 */
const latencyBudget = {
  typing: 150,
  eveToModel: 250,
  finishedToDelivered: 150,
  delivered: 4000,
} as const;

/** A photo, a PDF or a voice note: one more trip for its bytes, and a model reading them. */
const channelFileBudgetMs = 8000;

function checkBudget(rows: readonly LatencyRow[]) {
  const warm = rows.filter((row) => row.kind === "warm");
  const budgeted = [
    {
      stage: "typing",
      limit: latencyBudget.typing,
      read: (row: LatencyRow) => row.typing,
    },
    {
      stage: "eveToModel",
      limit: latencyBudget.eveToModel,
      read: (row: LatencyRow) => row.eveToModel,
    },
    {
      stage: "finishedToDelivered",
      limit: latencyBudget.finishedToDelivered,
      read: (row: LatencyRow) => row.finishedToDelivered,
    },
    {
      stage: "delivered",
      limit: latencyBudget.delivered,
      read: (row: LatencyRow) => row.delivered,
    },
  ];
  return budgeted.map(({ stage, limit, read }) => {
    const values = warm.flatMap((row) => read(row) ?? []);
    const p50 = median(values);
    return { stage, limit, p50, passed: p50 !== undefined && p50 <= limit };
  });
}

// Reporting -------------------------------------------------------------------

function cell(value: string | number | undefined) {
  return value === undefined ? "-" : String(value);
}

function table(
  headers: readonly string[],
  rows: readonly (readonly (string | number | undefined)[])[]
) {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

function round(value: number | undefined) {
  return value === undefined ? undefined : Math.round(value);
}

function wireSummary(records: readonly WireRecord[]) {
  const responses = records.filter((record) =>
    record.path.endsWith("/responses")
  );
  const decisions = records.filter((record) =>
    record.path.endsWith("/decisions")
  );
  const hosts = [...new Set(records.map((record) => record.host))];
  // A page the agent's page tool read is a GET with no body, so all it can say is which
  // address it wanted. Anything that carries data has to go to the one vendor.
  const vendorHosts = [
    ...new Set(
      records
        .filter((record) => record.method !== "GET")
        .map((record) => record.host)
    ),
  ];
  const pagesRead = [
    ...new Set(
      records
        .filter((record) => record.method === "GET")
        .map((record) => record.host)
    ),
  ];
  return {
    total: records.length,
    responses: responses.length,
    decisions: decisions.length,
    hosts,
    vendorHosts,
    pagesRead,
    storeFalse: responses.filter((record) => record.store === false).length,
    summaryOff: responses.filter(
      (record) =>
        record.reasoningSummary === undefined ||
        record.reasoningSummary === null
    ).length,
    identityFree: records.filter(
      (record) => record.safetyIdentifier == null && record.user == null
    ).length,
    decisionsWithStore: decisions.filter((record) => record.store !== undefined)
      .length,
    sentinelInPrefix: responses.filter(
      (record) => record.sentinelInPrefix === true
    ).length,
    cacheKeys: [
      ...new Set(responses.flatMap((record) => record.promptCacheKey ?? [])),
    ],
    parameters: [
      ...new Set(responses.flatMap((record) => record.parameters ?? [])),
    ].toSorted(),
    inputTokens: responses.reduce(
      (total, record) => total + (record.inputTokens ?? 0),
      0
    ),
    cachedTokens: responses.reduce(
      (total, record) => total + (record.cachedTokens ?? 0),
      0
    ),
    outputTokens: responses.reduce(
      (total, record) => total + (record.outputTokens ?? 0),
      0
    ),
  };
}

/** The two seeds the root's system prompt is written in. The rest is the framework's. */
function authoredPromptChars() {
  return (["instruction/root", "instruction/role.root"] as const)
    .map((id) => Buffer.byteLength(deployedBody(id)))
    .reduce((total, size) => total + size, 0);
}

function renderReport(input: {
  readonly rows: readonly LatencyRow[];
  readonly budget: ReturnType<typeof checkBudget>;
  readonly wire: ReturnType<typeof wireSummary>;
  readonly records: readonly WireRecord[];
  readonly netHosts: readonly string[];
  readonly production: readonly string[];
  readonly stack: readonly StackResult[];
}) {
  const { rows, budget, wire, records, netHosts, production, stack } = input;
  const warm = rows.filter((row) => row.kind === "warm");
  const stat = (
    stage: string,
    read: (row: LatencyRow) => number | undefined
  ) => {
    const values = warm.flatMap((row) => read(row) ?? []);
    return [
      stage,
      values.length,
      round(median(values)),
      // Production's floor: "too few" under 20 warm turns (EVAL-PRINTERS, GA3).
      quantileShown(sampleQuantile(values, 0.9), values.length),
      round(values.length > 0 ? Math.min(...values) : undefined),
      round(values.length > 0 ? Math.max(...values) : undefined),
    ];
  };
  const firstResponse = records.find(
    (record) =>
      record.path.endsWith("/responses") &&
      record.status === 200 &&
      !record.injected
  );
  const authored = authoredPromptChars();
  return [
    `Run: ${new Date().toISOString()}. Latency samples: ${String(rows.length)}, of which ${String(warm.length)} warm.`,
    "",
    "### Behaviour",
    "",
    table(
      ["Scenario", "Result"],
      results.map((result) => [
        result.name,
        result.skipped === true ? "not run" : result.passed ? "pass" : "FAIL",
      ])
    ),
    "",
    "### Latency, warm turns, ms from the webhook arriving unless noted",
    "",
    table(
      ["Stage", "n", "p50", "p90", "min", "max"],
      [
        stat("webhook to typing", (row) => row.typing),
        stat("triage, its own duration", (row) => row.triage),
        stat("webhook to reaction", (row) => row.reaction),
        stat("webhook to burst closed", (row) => row.burstClosed),
        stat("webhook to Eve send", (row) => row.dispatched),
        stat(
          "Eve overhead: send to first model request",
          (row) => row.eveToModel
        ),
        stat(
          "model request to first text",
          (row) => row.modelFirstTextFromRequest
        ),
        stat(
          "model request to finished",
          (row) => row.modelFinishedFromRequest
        ),
        stat("webhook to model first text", (row) => row.modelFirstText),
        stat(
          "Eve and delivery: model finished to delivered",
          (row) => row.finishedToDelivered
        ),
        stat("webhook to delivered, server clock", (row) => row.delivered),
        stat(
          "client send to first reply bubble, client clock",
          (row) => row.clientDelivered
        ),
      ]
    ),
    "",
    "### Latency budget this script enforces",
    "",
    table(
      ["Stage", "Budget p50", "Measured p50", "Result"],
      budget.map((row) => [
        row.stage,
        row.limit,
        round(row.p50),
        row.passed ? "pass" : "FAIL",
      ])
    ),
    "",
    "### Raw rows",
    "",
    table(
      [
        "kind",
        "route",
        "triage",
        "typing",
        "triage ms",
        "reaction",
        "eve to model",
        "first text from request",
        "finished from request",
        "delivered",
        "input tokens",
        "cached",
      ],
      rows.map((row) => [
        row.kind,
        row.route,
        row.triageOutcome,
        row.typing,
        row.triage,
        row.reaction,
        row.eveToModel,
        row.modelFirstTextFromRequest,
        row.modelFinishedFromRequest,
        row.delivered,
        row.inputTokens,
        row.cachedTokens,
      ])
    ),
    "",
    "### What was on the wire",
    "",
    table(
      ["Check", "Result"],
      [
        ["Requests through the proxy", wire.total],
        ["Hosts through the proxy", wire.hosts.join(", ")],
        [
          "Responses calls with store: false",
          `${String(wire.storeFalse)} of ${String(wire.responses)}`,
        ],
        [
          "Responses calls with no reasoning summary",
          `${String(wire.summaryOff)} of ${String(wire.responses)}`,
        ],
        [
          "Requests with no identity field",
          `${String(wire.identityFree)} of ${String(wire.total)}`,
        ],
        [
          "Decisions calls carrying store (the API rejects it)",
          wire.decisionsWithStore,
        ],
        [
          "Distinct prompt cache keys on the root's calls",
          wire.cacheKeys.length,
        ],
        ["Responses parameters seen", wire.parameters.join(", ")],
        [
          "Tokens across this run: input / of those cached / output",
          `${String(wire.inputTokens)} / ${String(wire.cachedTokens)} / ${String(wire.outputTokens)}`,
        ],
        ["Every host the server opened a socket to", netHosts.join(", ")],
        [
          "First Responses call, input tokens / cached",
          `${String(firstResponse?.inputTokens)} / ${String(firstResponse?.cachedTokens)}`,
        ],
        [
          "First Responses call, system chars / tool schema chars / tools",
          `${String(firstResponse?.developerChars)} / ${String(firstResponse?.toolChars)} / ${String(firstResponse?.toolNames?.length)}`,
        ],
        [
          "Of those system chars, authored in this repo / added by Eve",
          `${String(authored)} / ${String((firstResponse?.developerChars ?? 0) - authored)}`,
        ],
        [
          "Calls whose cached system prefix held the sentinel",
          wire.sentinelInPrefix,
        ],
      ]
    ),
    "",
    "### Production",
    "",
    ...production.map((line) => `- ${line}`),
    "",
    ...acceptanceRows(stack),
    "### Scenario notes",
    "",
    ...results.flatMap((result) => [
      `**${result.name}**`,
      "",
      ...result.notes.map((note) => `- ${note.replaceAll("\n", " ")}`),
      "",
    ]),
  ].join("\n");
}

/**
 * The other workstreams' real-stack scripts, each on this build, from `simulator/stack.ts`. Each
 * starts its own Postgres and server on its own ports, after everything here has stopped.
 */
function theRestOfTheStack(base: NodeJS.ProcessEnv, scratch: string) {
  const only = option("only");
  if (flag("skip-stack") || (only && !only.split("|").includes("stack"))) {
    return [];
  }
  const stack = runStackScenarios({
    root: repositoryRoot,
    scratch,
    environment: base,
    skipLive: flag("skip-live"),
    // Past this run's own, when it was moved: their fixed ports would meet another run's.
    portBase: option("port-base") === undefined ? undefined : portBase + 10,
    // Whatever this run's own budget has left, for all of them together.
    budgetUsd: liveBudget.limitUsd - liveBudget.spentUsd(),
  });
  for (const result of stack) {
    results.push({
      name: `stack: ${result.name}`,
      passed: result.passed,
      skipped: result.skipped,
      notes: result.notes,
    });
  }
  return stack;
}

/** Our result on each of the acceptance tests, where a run here answers one. */
function acceptanceRows(stack: readonly StackResult[]) {
  if (stack.length === 0) return [];
  const fromHere = simulatorAnswers.map(({ result, acceptance }) => {
    const ran = results.find((candidate) => candidate.name === result);
    return [
      acceptance,
      result,
      ran ? (ran.passed ? "pass" : "fail") : "not run",
    ];
  });
  const fromScripts = stack.flatMap((result) =>
    result.acceptance ? [[result.acceptance, result.name, result.ours]] : []
  );
  return [
    "### The acceptance tests",
    "",
    "Ours is this run, on made-up content, with fakes in each vendor's wire format except where a real model is named in the notes below.",
    "",
    table(
      ["Acceptance test", "Our scenario", "Ours"],
      [...fromHere, ...fromScripts].toSorted((left, right) =>
        String(left[0]).localeCompare(String(right[0]))
      )
    ),
    "",
  ];
}

function writeResults(path: string, body: string) {
  const begin = "<!-- e2e:begin -->";
  const end = "<!-- e2e:end -->";
  const generated = `${begin}\n\n${body}\n${end}`;
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const start = existing.indexOf(begin);
  const stop = existing.indexOf(end);
  const next =
    start === -1 || stop === -1
      ? `# Walking skeleton results\n\n${generated}\n`
      : `${existing.slice(0, start)}${generated}${existing.slice(stop + end.length)}`;
  writeFileSync(path, next);
}

// Main ------------------------------------------------------------------------

function buildServer(environment: NodeJS.ProcessEnv) {
  if (flag("no-build")) return;
  runChecked(bin("eve"), ["build"], { ...environment, ...buildHeap });
}

async function productionRefusal(
  environment: NodeJS.ProcessEnv,
  logFile: string,
  knownTurn: string
) {
  const notes: string[] = [];
  const { child } = startServer(
    {
      ...environment,
      NODE_ENV: "production",
      BETTER_AUTH_URL: baseUrl,
      BETTER_AUTH_SECRET: "e2e-sim-auth-secret-not-real-0123456789",
      SECRET_ENCRYPTION_KEY: simulatorSealKey,
    },
    logFile
  );
  try {
    await waitForHealth(child);
    const client = new SimulatorClient({ baseUrl, secret });
    await client.start();
    const sent = await client.send({
      ...person("production"),
      text: "hello",
    });
    notes.push(
      `A correctly signed webhook to the built server with NODE_ENV=production got HTTP ${String(sent.status)}.`
    );
    // A turn that exists, so a 404 here is the door and not an empty table.
    const read = await fetch(
      `${baseUrl}/webhooks/simulator/turns/${knownTurn}`
    );
    notes.push(
      `Reading a real turn's stage times got HTTP ${String(read.status)}.`
    );
    const forged = await fetch(`${baseUrl}/.well-known/workflow/v1/flow`, {
      method: "POST",
      headers: {
        "x-vqs-queue-name": "__eve_wkf_workflow_forged",
        "x-vqs-message-id": "msg_forged",
        "x-vqs-message-attempt": "1",
      },
      body: "{}",
    });
    notes.push(`A forged run got HTTP ${String(forged.status)}.`);
    await sleep(1500);
    // The boot's own probe stops a production server whose queue route answers.
    const stayedUp = child.exitCode === null;
    notes.push(
      stayedUp
        ? "The server's own probe found the route shut, and it stayed up."
        : "The server stopped itself."
    );
    await client.close();
    return {
      passed:
        sent.status === 404 &&
        read.status === 404 &&
        forged.status === 404 &&
        stayedUp,
      notes,
    };
  } finally {
    await stopServer(child);
  }
}

/**
 * A voice note the agent sent, heard back by the real transcriber through the gate, as
 * `pnpm live:voice-reply` does, and counted against this run's budget. The market stands at
 * `internal`, where voice replies are on (VR2). Only this run's key reaches it.
 */
function hearBackWith(base: NodeJS.ProcessEnv) {
  const validated = validateControlPlane(
    setAtPath(controlPlaneTree(controlPlane), "markets.us.status", "internal")
  );
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  const stack = createComposition({
    file: validated.plane,
    registry: adapterRegistry,
    readEnv: (name) =>
      name === "OPENAI_API_KEY" ? base.OPENAI_API_KEY : undefined,
    production: false,
    fetch: liveBudget.guard(fetch),
  }).stackFor("us", { asDeployment: true });
  return async (audio: Uint8Array, mediaType: string) => {
    const heard = await stack.voice.transcribe(
      { audio: { bytes: audio, mediaType } },
      { market: "us", signal: AbortSignal.timeout(60_000) }
    );
    return heard.text;
  };
}

/**
 * What this test passes on, and nothing else. It runs on the one key it names, so a
 * channel token or search key sitting in someone's shell cannot change what it proves.
 */
const inheritedNames = [
  // The Chromium this machine has, for the stack's browser and live scripts (a machine may have no
  // pinned Playwright Chromium, gt-browser triage).
  "CHROMIUM_PATH",
  "HOME",
  "LANG",
  "LOCAL_PG_BIN",
  "LOCAL_PG_DATA",
  "NODE_ENV",
  "OPENAI_API_KEY",
  "PATH",
  "SHELL",
  "TMPDIR",
  "USER",
];

async function inheritedEnvironment(): Promise<NodeJS.ProcessEnv> {
  const caller = processEnvironment();
  return {
    ...Object.fromEntries(
      inheritedNames.flatMap((name) => {
        const value = caller[name];
        return value === undefined ? [] : [[name, value]];
      })
    ),
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    NODE_ENV: "development",
    // Postgres will not start on macOS without a locale it can read.
    LC_ALL: "C",
  };
}

/**
 * Another run's server on one of these would answer everything that follows, so this says so
 * rather than report on a server it did not start.
 */
async function assertPortsAreFree() {
  await Promise.all(
    [serverPort, secondPort, channelPort, integrationPort, pgPort].map(
      (port) =>
        new Promise<void>((resolve, reject) => {
          const probe = createServer();
          probe.once("error", () => {
            reject(
              new Error(
                `Port ${String(port)} is in use, so another run may be going. Nothing was started.`
              )
            );
          });
          probe.listen(port, "127.0.0.1", () => {
            probe.close(() => {
              resolve();
            });
          });
        })
    )
  );
}

async function main() {
  await assertPortsAreFree();
  const base = await inheritedEnvironment();
  if (!base.OPENAI_API_KEY?.trim()) {
    throw new Error("OPENAI_API_KEY must be set: this test uses the real API.");
  }
  const scratch = mkdtempSync(join(tmpdir(), "e2e-sim-"));
  const netLog = join(scratch, "net.log");
  writeFileSync(netLog, "");
  console.log(`logs in ${scratch}`);

  const postgres = startLocalPostgres({
    dataDirectory: postgresDirectory(scratch),
    port: pgPort,
    environment: base,
  });
  // A failure anywhere still takes down what this run started, and only that.
  process.once("exit", () => {
    for (const child of startedServers) {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    postgres.stop();
    rmSync(postgresDirectory(scratch), { recursive: true, force: true });
  });
  const sql = resetDatabase(base);
  migrateDatabase(base, databaseUrl);

  const fakes = await startChannelFakes();
  const proxy = await startTraceProxy({
    budget: liveBudget,
    logPath: join(scratch, "wire.jsonl"),
    fakes: fakes.hosts,
    planted: plantedWords,
    watch: [...Object.values(promptMarkers), ...integrationPlanted],
    background: backgroundMarkers,
    lookBack: lookBackMarkers,
    // `--step-trace <file>` keeps each model request's input for `pnpm eval:steps --runs` (STC5).
    stepTracePath: option("step-trace"),
  });
  const environment = serverEnvironment(base, proxy, netLog);
  buildServer({ ...environment, NODE_OPTIONS: "" });

  const server = startServer(environment, join(scratch, "server.log"));
  const client = new SimulatorClient({ baseUrl, secret });
  let rows: readonly LatencyRow[] = [];
  try {
    await waitForHealth(server.child);
    await client.start();
    const harness = new Harness({ client, proxy, sql, environment: base });
    await behaviourScenarios(harness);
    rows = await latencySeries(harness);
    await replicaScenarios({ harness, first: server, environment, scratch });
  } finally {
    await client.close();
    await stopServer(server.child);
  }
  await realChannels({ base, environment, fakes, proxy, scratch });
  await wholeSystem({ base, environment, fakes, proxy, scratch });
  await fakes.close();
  const stack = theRestOfTheStack(base, scratch);

  const production = await productionRefusal(
    environment,
    join(scratch, "server-production.log"),
    sql("select turn_key from conversation_turns order by created_at limit 1")
  );
  const broken = startServer(
    {
      ...environment,
      CONTROL_PLANE_OVERRIDES: '{"adapters.openai.enabled":false',
    },
    join(scratch, "server-broken-override.log")
  );
  const exited = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, 30_000);
    broken.child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  await stopServer(broken.child);
  results.push({
    name: "a server that cannot read its kill switches does not stay up",
    passed: exited,
    notes: [
      exited
        ? `exit code ${String(broken.child.exitCode)}`
        : "FAILED: it kept running",
    ],
  });
  results.push({
    name: "production refuses the simulator",
    passed: production.passed,
    notes: production.notes,
  });
  console.log(
    `${production.passed ? "PASS" : "FAIL"} production refuses the simulator`
  );

  const hosts = [
    ...new Set(
      readFileSync(netLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.trim())
    ),
  ].toSorted();
  const outside = hosts.filter(
    (host) => !/^(?:127\.0\.0\.1|localhost|::1|\/)/u.test(host)
  );
  results.push({
    name: "nothing left the server except through the proxy",
    passed: hosts.length > 0 && outside.length === 0,
    notes: [
      `sockets opened by the server: ${hosts.join(", ")}`,
      ...(outside.length > 0 ? [`FAILED: outside: ${outside.join(", ")}`] : []),
    ],
  });
  const wire = wireSummary(proxy.records);
  results.push({
    name: "every vendor call was direct, unstored and carried no identity",
    passed:
      wire.responses > 0 &&
      wire.storeFalse === wire.responses &&
      wire.summaryOff === wire.responses &&
      wire.identityFree === wire.total &&
      wire.vendorHosts.length > 0 &&
      wire.vendorHosts.every((host) => host === "api.openai.com"),
    notes: [
      `sent data to: ${wire.vendorHosts.join(", ")}`,
      `pages read: ${wire.pagesRead.join(", ")}`,
    ],
  });

  const leaked = [...logCanaries, ...channelSecrets].filter((canary) =>
    serverLogs.some((log) => log.join("").includes(canary))
  );
  const scannedChars = serverLogs.reduce(
    (total, log) => total + log.join("").length,
    0
  );
  results.push({
    name: "nothing a person said reached a server log, even when a stream broke",
    passed: scannedChars > 0 && leaked.length === 0,
    notes: [
      `scanned ${String(serverLogs.length)} server logs, ${String(scannedChars)} chars, for ${String(logCanaries.length + channelSecrets.length)} planted words and secrets`,
      ...(leaked.length > 0
        ? [`FAILED: found ${leaked.map((word) => word.slice(0, 6)).join(", ")}`]
        : []),
    ],
  });

  const budget = checkBudget(rows);
  results.push({
    name: "latency stayed inside the budget",
    // Nothing to judge when a quick run asked for no samples.
    passed: latencySamples === 0 || budget.every((row) => row.passed),
    notes: budget.map(
      (row) =>
        `${row.stage}: p50 ${String(round(row.p50))} against ${String(row.limit)}`
    ),
  });

  const report = renderReport({
    rows,
    budget,
    wire,
    records: proxy.records,
    netHosts: hosts,
    production: production.notes,
    stack,
  });
  await proxy.close();
  const resultsFile = option("results");
  if (resultsFile !== undefined) {
    writeResults(resultsFile, report);
    // Its tables come out unaligned, so the file is formatted as the repository's are.
    runChecked(bin("oxfmt"), [resultsFile], environment);
  }
  console.log(report);

  // A row --skip-live left out is neither a pass nor a fail (cold audit 352).
  const tally = resultTally(results);
  laneTally(tally.passed, tally.passed + tally.failed);
  console.log(
    `\n${String(tally.passed)} of ${String(tally.passed + tally.failed)} passed${tally.notRun > 0 ? `, ${String(tally.notRun)} not run` : ""}`
  );
  process.exitCode = tally.failed > 0 ? 1 : 0;
}

await main();
