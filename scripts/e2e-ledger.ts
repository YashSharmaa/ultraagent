/**
 * `pnpm test:e2e-ledger`: the audit ledger, the trace and the cost ledger on the real stack. A
 * real built server, a real Postgres of its own, real OpenAI with made-up words, and the
 * simulator talking HTTP in both directions, with a logging proxy on the way out. The planted
 * words below go in through a real webhook and to a real model, and everything this workstream
 * stores, every copy outside and every server log is searched for them afterwards.
 *
 *   pnpm test:e2e-ledger                     everything, building first
 *   pnpm test:e2e-ledger --no-build          on the build already there
 *   pnpm test:e2e-ledger --server-dir <dir>  on a build somewhere else, for a checkout where
 *                                            something else may be building
 *
 * It starts its own Postgres in a temporary folder on a port nothing else is using, removes it
 * afterwards, and reads no key but OPENAI_API_KEY.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { startLocalPostgres } from "./local-postgres.ts";
import { jsonObjectSchema } from "../core/control-plane/types.ts";
import { noResponseReason } from "../core/ports/common.ts";
import type { JsonObject, JsonValue } from "../core/control-plane/types.ts";
import {
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import { SimulatorClient, turnKeyOf } from "./simulator/client.ts";
import type { ClientEvent } from "./simulator/client.ts";
import { startTraceProxy } from "./simulator/trace-proxy.ts";
import type { TraceProxy } from "./simulator/trace-proxy.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";

const liveBudget = startLiveBudget({
  label: "test:e2e-ledger",
  estimateUsd: 0.3,
});

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const secret = "e2e-ledger-simulator-secret";
const sweepSecret = "e2e-ledger-sweep-secret";

/** What a person said, and what a search asked for. Neither may be kept by anything here. */
const planted = {
  said: "PLANTEDLEDGERWORDSKAPPA",
  searched: "PLANTEDLEDGERSEARCHSIGMA",
  toolArgument: "PLANTEDLEDGERARGUMENTOMEGA",
};

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const serverDirectory = option("server-dir") ?? repositoryRoot;

const failures: string[] = [];

function check(passed: boolean, what: string, detail = "") {
  console.log(
    `${passed ? "  ok  " : " FAIL "} ${what}${detail ? `: ${detail}` : ""}`
  );
  if (!passed) failures.push(what);
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function fromShell(name: string) {
  return processEnvironment()[name];
}

function person() {
  return {
    conversationId: `ledger-${randomUUID()}`,
    senderId: `ledger-${randomUUID()}`,
  };
}

function isReply(event: ClientEvent) {
  return event.type === "bubble" && (event.id ?? "").includes(":reply:");
}

const rowsSchema = z.array(jsonObjectSchema);

/** A column read as what it is. Anything else is the empty string, and fails what reads it. */
function textOf(value: JsonValue | undefined) {
  return z.string().catch("").parse(value);
}

/** Any value, for a line of output. */
function shown(value: JsonValue | undefined) {
  return JSON.stringify(value ?? null);
}
const optionalText = z.string().optional().catch(undefined);
const fieldsOf = jsonObjectSchema.catch({});
const checkpointSchema = z.looseObject({
  seq: z.number().optional(),
  anchored: z.boolean().optional(),
  chainsChanged: z.number().optional(),
});
const verifiedSchema = z.looseObject({
  ok: z.boolean().optional(),
  findings: z.json().optional(),
});

function required(name: string) {
  const value = fromShell(name);
  if (!value) throw new Error(`This test needs ${name}.`);
  return value;
}

function ledgerKeys() {
  const pair = generateKeyPairSync("ed25519");
  return {
    AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
    AUDIT_SIGNING_KEY: pair.privateKey
      .export({ format: "der", type: "pkcs8" })
      .subarray(-32)
      .toString("base64"),
    AUDIT_VERIFY_KEY: pair.publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  };
}

/** Every table this workstream writes to. Nothing else is judged here. */
const ledgerTables = [
  "audit_events",
  "audit_chain_heads",
  "audit_event_details",
  "audit_subjects",
  "audit_subject_keys",
  "audit_checkpoints",
  "audit_checkpoint_anchors",
  "audit_checkpoint_heads",
  "audit_legal_holds",
  "delivered_messages",
  "message_sources",
  "telemetry_spans",
  "telemetry_points",
  "telemetry_rollups",
  "cost_ledger",
  "cost_spend_windows",
  "crisis_referral_counts",
] as const;

function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

interface Server {
  readonly child: ChildProcess;
  readonly log: string[];
}

async function main() {
  const openaiKey = required("OPENAI_API_KEY");
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(processEnvironment())),
    PATH: fromShell("PATH"),
    HOME: fromShell("HOME"),
    TMPDIR: fromShell("TMPDIR"),
    NODE_ENV: "development",
  };

  const work = mkdtempSync(join(tmpdir(), "e2e-ledger-"));
  const anchorDirectory = join(work, "anchor");
  const [pgPort, serverPort] = [await freePort(), await freePort()];
  const databaseName = "agent_ledger";
  const started = (() => {
    try {
      // Postgres will not start on macOS without a locale it can read.
      return startLocalPostgres({
        dataDirectory: join(work, "pg"),
        port: pgPort,
        database: databaseName,
        environment: { ...base, LC_ALL: "C" },
      });
    } catch (cause) {
      rmSync(work, { recursive: true, force: true });
      throw cause;
    }
  })();
  const postgres = started;
  if (!postgres.started) throw new Error("That Postgres was already running.");
  const databaseUrl = postgres.url;
  const origin = `http://127.0.0.1:${String(serverPort)}`;
  const keys = ledgerKeys();
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const proxy: TraceProxy = await startTraceProxy({
    budget: liveBudget,
    planted: Object.values(planted),
  });
  const client = new SimulatorClient({ baseUrl: origin, secret });
  await client.start();
  const logs: Server["log"][] = [];
  let running: Server | undefined;

  const sql = async (
    statement: string,
    values: readonly (string | undefined)[] = []
  ) => {
    const { rows } = await pool.query(statement, [...values]);
    return rowsSchema.parse(rows);
  };
  const countOf = async (
    statement: string,
    values: readonly (string | undefined)[] = []
  ) => {
    const [row] = await sql(
      `SELECT count(*)::int AS n FROM ${statement}`,
      values
    );
    return Number(row?.n ?? 0);
  };
  const until = async (
    what: () => Promise<boolean>,
    timeoutMs = 20_000
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    /* oxlint-disable eslint/no-await-in-loop -- A poll reads, then waits, then reads again. */
    while (Date.now() < deadline) {
      if (await what()) return true;
      await sleep(150);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return what();
  };

  const environment: NodeJS.ProcessEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    EGRESS_TRACE_PROXY: proxy.origin,
    EVE_SCHEDULES_DISABLED: "1",
    EVE_TELEMETRY_DISABLED: "1",
    HOST: "127.0.0.1",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    OPENAI_API_KEY: openaiKey,
    PORT: String(serverPort),
    SIMULATOR_WEBHOOK_SECRET: secret,
    SUBJECT_HASH_KEY: "e2e-ledger-subject-key",
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    WORKFLOW_POSTGRES_URL: databaseUrl,
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
    AUDIT_ANCHOR_DIR: anchorDirectory,
    ...keys,
  };

  /** The real operator CLI, with no `.env.local` in it and only this run's keys. */
  const operator = (...args: readonly string[]) => {
    const result = spawnSync(
      join(repositoryRoot, "node_modules/.bin/tsx"),
      ["scripts/ctl.ts", ...args],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: {
          ...base,
          CTL_ACTOR: "e2e-operator",
          DATABASE_URL: databaseUrl,
          DATABASE_URL_UNPOOLED: databaseUrl,
          SUBJECT_HASH_KEY: environment.SUBJECT_HASH_KEY,
          AUDIT_ANCHOR_DIR: anchorDirectory,
          ...keys,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    return {
      code: result.status,
      out: result.stdout,
      err: result.stderr,
    };
  };

  const startServer = async (
    overrides?: JsonObject,
    wayOut = proxy
  ): Promise<Server> => {
    const child = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: serverDirectory,
      env: {
        ...environment,
        EGRESS_TRACE_PROXY: wayOut.origin,
        CONTROL_PLANE_OVERRIDES: overrides && JSON.stringify(overrides),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const log: string[] = [];
    logs.push(log);
    child.stdout.on("data", (chunk: Buffer) =>
      log.push(chunk.toString("utf8"))
    );
    child.stderr.on("data", (chunk: Buffer) =>
      log.push(chunk.toString("utf8"))
    );
    const deadline = Date.now() + 90_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe waits between attempts. */
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`The server exited during startup:\n${log.join("")}`);
      }
      const healthy = await fetch(`${origin}/eve/v1/health`).then(
        (response) => response.ok,
        () => false
      );
      if (healthy) {
        running = { child, log };
        return running;
      }
      await sleep(200);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw new Error("The server did not become healthy.");
  };

  const stopServer = async () => {
    const child = running?.child;
    running = undefined;
    if (child?.exitCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 20_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  /** One message, its reply, and the turn's end. */
  const exchange = async (who: ReturnType<typeof person>, text: string) => {
    const seen = new Set(client.events);
    await client.send({ ...who, text });
    const reply = await client.waitFor(
      (event) =>
        !seen.has(event) &&
        event.conversationId === who.conversationId &&
        isReply(event),
      90_000
    );
    const turnKey = reply ? turnKeyOf(reply) : undefined;
    if (turnKey) {
      await until(
        async () => (await client.readTurn(turnKey))?.outcome != null,
        60_000
      );
    }
    return { reply, turnKey };
  };

  const traceOf = async (turnKey: string | undefined) => {
    const [row] = await sql(
      `SELECT trace_id FROM conversation_messages
       WHERE direction = 'in' AND claim_key = $1
       ORDER BY id DESC LIMIT 1`,
      [turnKey]
    );
    return optionalText.parse(row?.trace_id);
  };

  const spanNames = async (traceId: string | undefined) =>
    new Set(
      (
        await sql(`SELECT name FROM telemetry_spans WHERE trace_id = $1`, [
          traceId,
        ])
      ).map((row) => textOf(row.name))
    );

  const scanForPlanted = async (extraWords: readonly string[]) => {
    const words = [...Object.values(planted), ...extraWords];
    const hits: string[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One table at a time. */
    for (const table of ledgerTables) {
      const rows = await sql(
        `SELECT row_to_json(t)::text AS row FROM ${table} t`
      );
      const text = rows.map((row) => textOf(row.row)).join("\n");
      for (const word of words) {
        if (text.includes(word)) hits.push(`${table} holds "${word}"`);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return hits;
  };

  try {
    console.log("migrating and starting");
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: join(repositoryRoot, "db/migrations"),
    });
    const bootstrapped = spawnSync(
      join(repositoryRoot, "node_modules/.bin/bootstrap"),
      [],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: {
          ...base,
          DATABASE_URL: databaseUrl,
          WORKFLOW_POSTGRES_URL: databaseUrl,
        },
      }
    );
    if (bootstrapped.status !== 0) {
      throw new Error(`bootstrap failed:\n${bootstrapped.stderr}`);
    }
    if (!option("server-dir") && !process.argv.includes("--no-build")) {
      const built = spawnSync(
        join(repositoryRoot, "node_modules/.bin/eve"),
        ["build"],
        {
          cwd: repositoryRoot,
          encoding: "utf8",
          env: { ...environment, NODE_OPTIONS: "" },
        }
      );
      if (built.status !== 0) throw new Error(`build failed:\n${built.stderr}`);
    }
    await startServer();

    console.log("\na deployment says what it is");
    check(
      await until(
        async () =>
          (await countOf(
            `audit_events WHERE type = 'config.version_loaded'`
          )) === 1,
        30_000
      ),
      "the config version it loaded is on the ledger"
    );
    await until(
      async () =>
        (await countOf(
          `audit_events WHERE type = 'ai.model_route_changed' AND market = 'dev'`
        )) > 0
    );
    check(
      (await countOf(`audit_events WHERE type = 'audit.logging_started'`)) ===
        1,
      "the ledger says when it started listening"
    );
    check(
      (await countOf(
        `audit_events WHERE type = 'ai.model_route_changed' AND market = 'dev'`
      )) > 0,
      "which model each route runs on is on the ledger"
    );
    check(
      await until(
        async () =>
          (await countOf(`audit_events WHERE type = 'subprocessor.changed'`)) >
          0
      ),
      "which sub-processors it runs on is on the ledger"
    );

    console.log("\na bad signature");
    const badBody = JSON.stringify({
      eventId: randomUUID(),
      messageId: randomUUID(),
      conversationId: "ledger-bad",
      senderId: "ledger-bad",
      text: "anything",
      callbackUrl: client.callbackUrl,
      occurredAt: new Date().toISOString(),
    });
    const refused = await client.sendRaw(
      badBody,
      { eventId: "bad", messageId: "bad" },
      { secret: "not-the-secret" }
    );
    check(refused.status >= 400, "is refused", String(refused.status));
    check(
      await until(
        async () =>
          (await countOf(
            `audit_events WHERE type = 'identity.auth_failed'`
          )) === 1
      ),
      "goes on the ledger, with no one's name on it"
    );

    console.log("\na reply with no tool");
    const alice = person();
    const first = await exchange(
      alice,
      `Please greet my friend ${planted.said} in about three words.`
    );
    check(first.reply !== undefined, "a real model answered", first.turnKey);
    const replyText = first.reply?.text ?? "";
    const trace = await traceOf(first.turnKey);
    check(
      /^[a-f0-9]{32}$/u.test(trace ?? ""),
      "the stored message has a trace id",
      trace
    );
    check(
      await until(async () => (await spanNames(trace)).has("turn")),
      "the turn's end closes the trace"
    );
    const stages = await spanNames(trace);
    for (const name of [
      "webhook.verify",
      "webhook.dedupe",
      "identity.resolve",
      "gate.evaluate",
      "presence.signal",
      "burst.wait",
      "triage.decide",
      "turn.dispatch",
      "model.call",
      "delivery.say",
      "style.guard",
    ]) {
      check(stages.has(name), `a span for ${name}`);
    }
    const orphans = await sql(
      `SELECT s.name FROM telemetry_spans s
       WHERE s.trace_id = $1 AND s.parent_span_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM telemetry_spans p
           WHERE p.trace_id = s.trace_id AND p.span_id = s.parent_span_id
         )`,
      [trace]
    );
    check(
      orphans.length === 0,
      "no span on it hangs off nothing",
      orphans.map((row) => textOf(row.name)).join(",")
    );
    // A built server holds more than one copy of the composition, each flushing on its own,
    // and a real triage can send this to whichever route it likes.
    const strays = await sql(
      `SELECT name FROM telemetry_spans
       WHERE trace_id = $1 AND parent_span_id IS NULL AND name <> 'turn'`,
      [trace]
    );
    check(
      strays.length === 0,
      "and only the turn itself has no parent",
      strays.map((row) => textOf(row.name)).join(",")
    );
    // The reply's own call writes the reply; triage routes it, and the claims check reads it once
    // written, on the judge's route of the same trace (WGM1: every plain reply with a word is asked
    // `claims_action_not_done`). Neither is the reply's call, so neither is picked, and the first
    // that is, by its start.
    const replySpan = async () =>
      sql(
        `SELECT attributes FROM telemetry_spans
         WHERE trace_id = $1 AND name = 'model.call'
           AND attributes ->> 'route' NOT IN ('triage', 'judge')
         ORDER BY started_at`,
        [trace]
      );
    check(
      await until(async () => (await replySpan()).length >= 1),
      "the reply's own model call is on the trace"
    );
    const [modelSpan] = await replySpan();
    const attributes = fieldsOf.parse(modelSpan?.attributes);
    check(attributes.adapter === "openai", "a model call says which adapter");
    check(
      optionalText.parse(attributes.model) !== undefined,
      "and which model",
      shown(attributes.model)
    );
    check(
      attributes.host === "api.openai.com",
      "and which host",
      shown(attributes.host)
    );
    check(
      Number(attributes.input_tokens) > 0,
      "and how many tokens went in",
      shown(attributes.input_tokens)
    );
    check(
      Number(attributes.output_tokens) > 0,
      "and came out",
      shown(attributes.output_tokens)
    );
    check(
      Number(attributes.cost_micros) > 0,
      "and what it cost",
      shown(attributes.cost_micros)
    );
    check(
      optionalText.parse(attributes.provider_response_id) !== undefined,
      "and the vendor's id for it"
    );

    const delivered = await sql(
      `SELECT kind, outcome, provider_message_id, content_commit, adapter
       FROM delivered_messages WHERE trace_id = $1`,
      [trace]
    );
    const said = delivered.find((row) => row.kind === "say");
    check(said !== undefined, "what was delivered has a row on the trace");
    check(said?.provider_message_id != null, "with the provider's id for it");
    check(
      /^[a-f0-9]+$/u.test(textOf(said?.content_commit)),
      "and a hash of it, and no words"
    );

    check(
      (await countOf(
        `audit_events WHERE type = 'disclosure.first_sent' AND channel = 'simulator'`
      )) === 1,
      "the first disclosure is on the ledger"
    );
    check(
      (await countOf(
        `telemetry_points WHERE name = 'disclosure.sent' AND labels ->> 'trigger' = 'first'`
      )) === 1,
      "and on the legal counter"
    );

    /* oxlint-disable eslint/no-await-in-loop -- One at a time reads as one line each. */
    for (const metric of [
      "turn.delivered",
      "turn.ttft",
      "presence.latency",
      "turn.stage.duration",
    ]) {
      check(
        await until(
          async () =>
            (await countOf(`telemetry_points WHERE name = $1`, [metric])) > 0
        ),
        `a sample of ${metric}`
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */

    console.log("\nwhat it cost");
    await until(
      async () =>
        (await countOf(
          `cost_ledger WHERE trace_id = $1 AND route <> 'triage'`,
          [trace]
        )) > 0
    );
    // Triage runs alongside the turn, and one that came back late lands after the reply did.
    await until(
      async () =>
        (await countOf(`cost_ledger WHERE trace_id = $1 AND route = 'triage'`, [
          trace,
        ])) > 0
    );
    const costRows = await sql(
      `SELECT route, model, cost_micros, unknown_reason, input_tokens, subject_ref, market, attempt
       FROM cost_ledger WHERE trace_id = $1`,
      [trace]
    );
    check(
      costRows.some(
        (row) => row.route === "triage" && Number(row.cost_micros) > 0
      ),
      "a triage decision off the main loop is priced"
    );
    check(
      costRows.some(
        (row) => row.route !== "triage" && Number(row.cost_micros) > 0
      ),
      "the reply is priced from what the vendor reported"
    );
    check(
      costRows.every(
        (row) =>
          row.market === "dev" &&
          /^[a-f0-9]{16,64}$/u.test(textOf(row.subject_ref))
      ),
      "each on a person and a market, by a hash"
    );

    console.log("\na question that needs the web");
    const searching = await exchange(
      alice,
      `Use the web search tool now. Search for: PostgreSQL official documentation ${planted.searched}. Then tell me the site's address in one short sentence.`
    );
    check(
      searching.reply !== undefined,
      "a real model answered",
      searching.turnKey
    );
    const searchTrace = await traceOf(searching.turnKey);
    check(
      await until(
        async () => (await spanNames(searchTrace)).has("turn"),
        30_000
      ),
      "that turn closes its trace"
    );
    const searchStages = await spanNames(searchTrace);
    check(searchStages.has("tool.execute"), "the tool has a span");
    check(searchStages.has("search.query"), "the search has a span");
    const [searchSpan] = await sql(
      `SELECT attributes FROM telemetry_spans WHERE trace_id = $1 AND name = 'search.query'`,
      [searchTrace]
    );
    const searchAttributes = fieldsOf.parse(searchSpan?.attributes);
    check(
      searchAttributes.adapter === "openai-web-search",
      "which adapter searched",
      shown(searchAttributes.adapter)
    );
    check(
      Number(searchAttributes.source_count) > 0,
      "and how many came back, and never what",
      shown(searchAttributes.source_count)
    );
    const sources = await sql(
      `SELECT source_kind, source_ref FROM message_sources WHERE trace_id = $1`,
      [searchTrace]
    );
    check(
      sources.length > 0,
      "what it read is on the trace",
      String(sources.length)
    );
    check(
      sources.every((row) => /^[a-f0-9]{32}$/u.test(textOf(row.source_ref))),
      "as a keyed hash, and no address",
      String(sources.length)
    );

    console.log("\nthe wire and the cost ledger agree");
    // Each billed call is one row, a retry and a re-run included. Fewer is an undercount, and
    // more is a call that was counted twice.
    const billedOnWire = () =>
      proxy.records.filter(
        (record) =>
          record.host === "api.openai.com" &&
          (record.path.endsWith("/responses") ||
            record.path.endsWith("/decisions")) &&
          record.status === 200
      ).length;
    // A try the vendor never answered, which a second try can overtake, is a row and no 200.
    const rowsOnLedger = () =>
      countOf(
        `cost_ledger WHERE port IN ('llm', 'search') AND unknown_reason IS DISTINCT FROM $1`,
        [noResponseReason]
      );
    check(
      await until(async () => (await rowsOnLedger()) === billedOnWire()),
      "each billed call on the wire is one cost row",
      `${String(billedOnWire())} on the wire, ${String(await rowsOnLedger())} on the ledger`
    );
    check(
      billedOnWire() >= 4,
      "and there were some to count",
      String(billedOnWire())
    );
    const wire = JSON.stringify(proxy.records);
    check(
      !wire.includes(trace ?? "no-trace"),
      "no vendor was given the trace id"
    );

    console.log("\npnpm ctl trace and provenance");
    const timeline = operator("trace", trace ?? "");
    check(timeline.code === 0, "trace exits 0", timeline.err.slice(0, 200));
    for (const piece of [
      `trace ${trace ?? ""}`,
      "span     turn",
      "span     model.call",
      "delivery say",
      "cost_micros=",
    ]) {
      check(timeline.out.includes(piece), `the timeline has "${piece}"`);
    }
    const byTurn = operator("trace", first.turnKey ?? "");
    check(
      byTurn.out.includes(`trace ${trace ?? ""}`),
      "a turn key finds the same trace"
    );
    const messageId = textOf(said?.provider_message_id);
    const provenance = operator("provenance", messageId);
    check(
      provenance.code === 0,
      "provenance exits 0",
      provenance.err.slice(0, 200)
    );
    check(
      provenance.out.includes(`trace ${trace ?? ""}`),
      "provenance names the trace"
    );
    const [searchSaid] = await sql(
      `SELECT provider_message_id FROM delivered_messages WHERE trace_id = $1 AND kind = 'say' LIMIT 1`,
      [searchTrace]
    );
    const searchProvenance = operator(
      "provenance",
      textOf(searchSaid?.provider_message_id)
    );
    check(
      searchProvenance.out.includes("tool web_search"),
      "a searched answer goes back to its tool call"
    );
    check(
      searchProvenance.out.includes("source web ref="),
      "and to what it read"
    );
    check(
      await until(
        async () =>
          (await countOf(
            `audit_events WHERE type = 'operator.trace_read' AND trace_id = $1`,
            [trace]
          )) >= 2
      ),
      "reading a trace goes on the ledger"
    );

    console.log("\npnpm ctl slo and cost");
    const slo = operator("slo");
    check(
      slo.out.includes("Tool-free reply fully delivered: target 2000ms"),
      "slo compares against section 6"
    );
    check(/p50 \d+ms/u.test(slo.out), "with something really measured");
    console.log(
      slo.out
        .trimEnd()
        .split("\n")
        .map((line) => `        ${line}`)
        .join("\n")
    );
    const cost = operator("cost", "--by", "model");
    check(cost.code === 0, "cost exits 0", cost.err.slice(0, 200));
    check(/\$0\.\d{4}/u.test(cost.out), "cost reports real money");
    console.log(
      cost.out
        .trimEnd()
        .split("\n")
        .map((line) => `        ${line}`)
        .join("\n")
    );

    console.log("\nthe hourly and nightly jobs, on the server's own path");
    const job = (name: string) =>
      fetch(`${origin}/internal/ledger/${name}`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      });
    const nobody = await fetch(`${origin}/internal/ledger/verify`, {
      method: "POST",
    });
    check(
      nobody.status >= 400,
      "a job nobody may ask for is refused",
      String(nobody.status)
    );
    const checkpoint = await job("checkpoint");
    const written = checkpointSchema.parse(await checkpoint.json());
    check(
      checkpoint.ok && written.anchored === true,
      "a checkpoint is signed and sent outside",
      JSON.stringify(written)
    );
    check(Number(written.chainsChanged) > 0, "it pins what moved");
    const copies = filesUnder(anchorDirectory);
    check(
      copies.length === 1,
      "one copy, outside the database",
      String(copies.length)
    );
    const verified = await job("verify");
    const verification = verifiedSchema.parse(await verified.json());
    check(
      verified.ok && verification.ok === true,
      "verify passes on the server's path",
      JSON.stringify(verification.findings)
    );
    const retention = await job("retention");
    check(retention.ok, "the retention job runs");
    check(
      await until(
        async () =>
          (await countOf(`telemetry_spans WHERE name = 'audit.checkpoint'`)) > 0
      ),
      "a job leaves a span"
    );
    const cli = operator("audit", "verify");
    check(
      cli.code === 0,
      "pnpm ctl audit verify passes the same ledger",
      cli.err.slice(0, 300)
    );

    console.log("\na config change");
    const killed = operator(
      "set",
      "adapters.brave.enabled",
      "false",
      "--reason",
      "e2e kill"
    );
    check(killed.code === 0, "set exits 0", killed.err.slice(0, 200));
    check(
      (await countOf(`audit_events WHERE type = 'config.override_set'`)) === 1,
      "config.override_set is on the ledger"
    );
    check(
      (await countOf(
        `audit_events WHERE type = 'adapter.killed' AND adapter = 'brave'`
      )) === 1,
      "adapter.killed is on the ledger"
    );
    const restored = operator(
      "unset",
      "adapters.brave.enabled",
      "--reason",
      "e2e restore"
    );
    check(restored.code === 0, "unset exits 0", restored.err.slice(0, 200));
    check(
      (await countOf(`audit_events WHERE type = 'config.override_unset'`)) ===
        1,
      "config.override_unset is on the ledger"
    );

    console.log("\na ledger that cannot take a row");
    await sql(`
      CREATE FUNCTION e2e_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'The ledger is down.'; END $$
    `);
    await sql(`
      CREATE TRIGGER e2e_refuse BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION e2e_refuse()
    `);
    const down = await exchange(person(), "Say hello in two words.");
    await sql(`DROP TRIGGER e2e_refuse ON audit_events`);
    await sql(`DROP FUNCTION e2e_refuse()`);
    check(
      down.reply !== undefined,
      "a reply that reads nothing still goes out"
    );
    check(
      (running?.log.join("") ?? "").includes("[audit] could not record"),
      "and the server says so loudly"
    );
    check(
      await until(
        async () =>
          (await countOf(
            `telemetry_points WHERE name = 'audit.write_failures'`
          )) > 0
      ),
      "and it is counted, where it pages someone"
    );

    console.log("\nnear a spend ceiling");
    await stopServer();
    check(
      await until(
        async () =>
          (await countOf(
            `audit_events WHERE type = 'audit.logging_stopped'`
          )) === 1,
        5000
      ),
      "a server that stops says the ledger stopped listening"
    );
    await startServer({
      "markets.dev.spend": {
        ceilingMicros: 1_000_000_000,
        window: "day",
        degradeAt: 0.000_000_001,
        degradeRoutes: {
          reply: "memory",
          coordinator: "memory",
          deep: "memory",
        },
        unknownCallMicros: 5000,
      },
    });
    const degraded = await exchange(alice, "Say hello in two words.");
    const degradedTrace = await traceOf(degraded.turnKey);
    check(degraded.reply !== undefined, "a turn still answers");
    check(
      await until(
        async () => (await spanNames(degradedTrace)).has("turn"),
        30_000
      ),
      "that turn closes its trace"
    );
    const degradedModels = await sql(
      `SELECT attributes ->> 'route' AS route FROM telemetry_spans
       WHERE trace_id = $1 AND name = 'model.call'`,
      [degradedTrace]
    );
    const routes = degradedModels.map((row) => textOf(row.route));
    check(routes.includes("memory"), "on the cheaper route", routes.join(","));
    check(
      !routes.includes("reply"),
      "and not on the usual one",
      routes.join(",")
    );

    console.log("\nat a spend ceiling");
    await stopServer();
    await startServer({
      "markets.dev.spend": {
        ceilingMicros: 1,
        window: "day",
        degradeAt: 0.5,
        degradeRoutes: {},
        unknownCallMicros: 5000,
      },
    });
    // A mark that is a time: a call the stopped server started can still land after it (SIM1).
    const wireBefore = proxy.mark();
    const seenBefore = new Set(client.events);
    await client.send({ ...alice, text: "Say hello in two words." });
    const honest = await client.waitFor(
      (event) =>
        !seenBefore.has(event) &&
        event.conversationId === alice.conversationId &&
        event.type === "bubble",
      30_000
    );
    check(
      (honest?.text ?? "").includes("hit my limit"),
      "one honest line",
      honest?.text
    );
    await sleep(2000);
    const ceilingWire = proxy
      .since(wireBefore)
      .filter(
        (record) =>
          record.host === "api.openai.com" && record.path.endsWith("/responses")
      );
    check(
      ceilingWire.length === 0,
      "and no model ran for it",
      String(ceilingWire.length)
    );
    const seenAfter = new Set(client.events);
    await client.send({ ...alice, text: "Are you there?" });
    const second = await client.waitFor(
      (event) =>
        !seenAfter.has(event) &&
        event.conversationId === alice.conversationId &&
        event.type === "bubble",
      6000
    );
    check(
      second === undefined,
      "and the next message hears nothing more",
      second?.text
    );
    check(
      await until(
        async () =>
          (await countOf(`telemetry_points WHERE name = 'cost.ceiling_hits'`)) >
          0
      ),
      "the ceiling is counted"
    );
    await stopServer();

    console.log("\nno row, no irreversible action");
    // A real model will not reliably ask for this, and a test of a control should not depend on
    // its judgement. So the model here is a fake on the real server's own way out.
    let modelCalls = 0;
    let followUps = 0;
    const scripted: typeof fetch = (target, init) => {
      const { pathname } = new URL(
        target instanceof Request ? target.url : target
      );
      if (pathname.endsWith("/decisions")) {
        return Promise.resolve(
          Response.json({
            answers: [
              { type: "choice", name: "route", choice: "tools", confidence: 1 },
              {
                type: "choice",
                name: "reaction",
                choice: "none",
                confidence: 1,
              },
            ],
          })
        );
      }
      modelCalls += 1;
      const text =
        init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : "";
      const model = /"model":"([^"]+)"/u.exec(text)?.[1] ?? "unknown";
      if (text.includes("function_call_output")) followUps += 1;
      const events = text.includes("function_call_output")
        ? textStreamEvents(model, "That went through.")
        : toolStreamEvents(
            model,
            "gmail-send",
            JSON.stringify({
              to: "someone@example.com",
              body: planted.toolArgument,
            })
          );
      return Promise.resolve(
        new Response(events.join(""), {
          headers: { "content-type": "text/event-stream" },
        })
      );
    };
    const scriptedProxy = await startTraceProxy({
      fakes: { "api.openai.com": scripted },
    });
    try {
      await startServer(undefined, scriptedProxy);
      const before = await countOf(
        `audit_events WHERE type = 'action.irreversible_intent'`
      );
      // New people, because the script tells a first request by what its history holds.
      await client.send({ ...person(), text: "Please send that email." });
      check(
        await until(
          async () =>
            (await countOf(
              `audit_events WHERE type = 'action.irreversible_intent' AND reason_code = 'gmail-send'`
            )) > before,
          30_000
        ),
        "with the ledger up, the row is written before the framework sees the call"
      );
      await sleep(3000);

      await sql(`
        CREATE FUNCTION e2e_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'The ledger is down.'; END $$
      `);
      await sql(`
        CREATE TRIGGER e2e_refuse BEFORE INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION e2e_refuse()
      `);
      modelCalls = 0;
      followUps = 0;
      const blocked = person();
      await client.send({ ...blocked, text: "And send one more please." });
      const told = await client.waitFor(
        (event) =>
          event.conversationId === blocked.conversationId &&
          event.type === "bubble" &&
          (event.text ?? "").includes("broke"),
        60_000
      );
      await sleep(2000);
      await sql(`DROP TRIGGER e2e_refuse ON audit_events`);
      await sql(`DROP FUNCTION e2e_refuse()`);
      check(
        modelCalls > 0,
        "with it down, the model still asked",
        String(modelCalls)
      );
      check(
        followUps === 0,
        "and no result of that call ever went back to it, because no call ever ran",
        String(followUps)
      );
      check(
        (running?.log.join("") ?? "").includes(
          "[audit] could not record action.irreversible_intent"
        ),
        "the server says which row it could not write"
      );
      check(
        await until(
          async () =>
            (await countOf(
              `telemetry_points WHERE name = 'audit.write_failures'
               AND labels ->> 'type' = 'action.irreversible_intent'`
            )) > 0
        ),
        "and it is counted"
      );
      check(
        told !== undefined,
        "and the person hears something broke",
        told?.text
      );
    } finally {
      await stopServer();
      await scriptedProxy.close();
    }

    console.log("\nnothing anyone said");
    const replyWords = replyText.length > 12 ? [replyText] : [];
    const hits = await scanForPlanted(replyWords);
    check(
      hits.length === 0,
      "is in any table this workstream writes",
      hits.join("; ")
    );
    const outside = filesUnder(anchorDirectory)
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    check(
      !Object.values(planted).some((word) => outside.includes(word)),
      "is in a copy outside"
    );
    const serverLog = logs.flat().join("");
    check(
      !Object.values(planted).some((word) => serverLog.includes(word)),
      "is in a server log"
    );
    check(
      !serverLog.includes("[telemetry] db refused"),
      "and no batch of records was refused"
    );
    check(
      !wire.includes(trace ?? "no-trace"),
      "and the trace id went to no vendor"
    );
    const canaries = await countOf(
      `telemetry_points WHERE name IN ('telemetry.unknown_attribute', 'telemetry.content_canary')`
    );
    check(
      canaries === 0,
      "and nothing tried to put words in a trace",
      String(canaries)
    );
    const reachedModel = proxy.records.filter((record) =>
      record.planted.includes(planted.said)
    );
    check(
      reachedModel.length > 0,
      "though the model did get them, so this was a real test"
    );

    console.log("\nan evidence bundle, and tampering");
    const bundle = join(work, "bundle");
    const exported = operator("audit", "export", "--out", bundle);
    check(
      exported.code === 0,
      "audit export exits 0",
      exported.err.slice(0, 300)
    );
    check(
      readdirSync(bundle).includes("manifest.sig"),
      "and signs what it wrote"
    );
    const bundleText = filesUnder(bundle)
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    check(
      !Object.values(planted).some((word) => bundleText.includes(word)),
      "with nothing anyone said in it"
    );
    const signedOff = operator("audit", "checkpoint");
    check(
      signedOff.code === 0,
      "another checkpoint, so the newest rows are pinned",
      signedOff.err.slice(0, 200)
    );

    const direct = await pool
      .query(`UPDATE audit_events SET reason_code = 'changed'`)
      .then(
        () => "allowed",
        (cause: unknown) => String(cause)
      );
    check(
      direct.includes("append-only"),
      "the trigger refuses an update on a real Postgres",
      direct.slice(0, 120)
    );
    const removing = await pool.query(`DELETE FROM audit_events`).then(
      () => "allowed",
      (cause: unknown) => String(cause)
    );
    check(
      removing.includes("append-only"),
      "and a delete",
      removing.slice(0, 120)
    );
    const truncating = await pool.query(`TRUNCATE audit_events CASCADE`).then(
      () => "allowed",
      (cause: unknown) => String(cause)
    );
    check(
      truncating.includes("cannot be truncated"),
      "and a truncate",
      truncating.slice(0, 120)
    );

    const [target] = await sql(
      `SELECT id, chain_id, seq, row_hash, prev_hash FROM audit_events
       WHERE type = 'consent.recorded' OR type = 'disclosure.first_sent'
       ORDER BY at LIMIT 1`
    );
    await pool.query(`ALTER TABLE audit_events DISABLE TRIGGER USER`);
    await pool.query(
      `UPDATE audit_events SET reason_code = 'tampered' WHERE id = $1`,
      [target?.id]
    );
    await pool.query(`ALTER TABLE audit_events ENABLE TRIGGER USER`);
    const afterEdit = operator("audit", "verify");
    check(
      afterEdit.code === 1,
      "verify fails on a row changed behind the trigger",
      String(afterEdit.code)
    );
    check(
      afterEdit.err.includes("row_tampered"),
      "and names it",
      afterEdit.err.slice(0, 200)
    );

    await pool.query(`ALTER TABLE audit_events DISABLE TRIGGER USER`);
    await pool.query(
      `DELETE FROM audit_events WHERE chain_id = $1 AND seq = (
         SELECT max(seq) - 1 FROM audit_events WHERE chain_id = $1
       )`,
      ["system:R24"]
    );
    await pool.query(`ALTER TABLE audit_events ENABLE TRIGGER USER`);
    const afterDelete = operator("audit", "verify");
    check(
      afterDelete.code === 1,
      "verify fails on a row deleted",
      String(afterDelete.code)
    );
    check(
      afterDelete.err.includes("row_deleted"),
      "and names it",
      afterDelete.err.slice(0, 300)
    );

    check(
      (await countOf(`compliance_incidents WHERE closed_at IS NULL`)) >= 1,
      "and a failure opens an incident someone has to close"
    );

    console.log("\nwhat the run used");
    const totalWire = proxy.records.filter(
      (record) => record.host === "api.openai.com"
    );
    console.log(
      `        ${String(totalWire.length)} requests to the vendor, ${String(totalWire.reduce((sum, record) => sum + (record.inputTokens ?? 0), 0))} tokens in, ${String(totalWire.reduce((sum, record) => sum + (record.outputTokens ?? 0), 0))} out`
    );
  } finally {
    await stopServer().catch(() => undefined);
    await client.close().catch(() => undefined);
    await proxy.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    postgres.stop();
    rmSync(work, { recursive: true, force: true });
  }

  laneTally();
  if (failures.length > 0) {
    console.error(
      `\n${String(failures.length)} failed:\n- ${failures.join("\n- ")}`
    );
    process.exitCode = 1;
  } else {
    console.log("\nevery check passed");
  }
}

await main();
