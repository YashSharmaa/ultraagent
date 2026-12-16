/**
 * `pnpm test:e2e-errands`: errands, offers and the inbox (wave 7, 7A; decisions ER1 to ER12), on the
 * real stack. A real built server and real Postgres, with Telegram, the model and the open web
 * answered by real HTTP fakes over the server's own way out. The model is scripted, because what is
 * under test is what the system does around it: two asks that become two errands and a cancel by
 * name (acceptance test 5), "status" and "what are you working on?" answered at once with every #n and
 * no model (I-07, I-08), a status sent with a change answered in one reply (acceptance test 4's shape),
 * pause and resume by #n and by button, a model's own offer kept as data with [Yes] and taken by a
 * tap or a thumbs-up, "get me the second one" two days after a card while it is the last thing we
 * said, and to the model once something came since (C-09, SAF30), and "keep going" after
 * a job ran out of time, in the same #n.
 *
 *   pnpm test:e2e-errands                      everything, on a fresh build of a copy of this tree
 *   pnpm test:e2e-errands --tree <copy>        on a copy already built (`--keep` leaves one)
 *   pnpm test:e2e-errands --only status        the scenarios with that word in their names
 *   pnpm test:e2e-errands --port-base 54100    its ports: the server, Postgres, then the fakes
 *
 * It needs Homebrew Postgres, uses a throwaway cluster of its own, and spends nothing but its guard's checks (LHG2).
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonObject, JsonValue } from "../core/control-plane/types.ts";
import controlPlane from "../config/control-plane.ts";
import {
  responseJson,
  textStreamEvents,
  underWayEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  freshUpdateId,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { wordsTo } from "./lib/phone-words.ts";
import { jsonOf, toolOutputs } from "./lib/workspace/model-requests.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const portBase = Number(flag("--port-base") ?? "54100");
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
const database = "agent_e2e_errands";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const builtTree = flag("--tree");
const keepTree = argv.includes("--keep");
const only = flag("--only");

const telegramToken = "424248:e2e-errands-token-not-real";
const telegramSecret = "e2e-errands-telegram-secret";
const sweepSecret = "e2e-errands-sweep-secret";
const hourMs = 60 * 60_000;

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 30_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    // A scripted worker refused its read, or kept nothing, fails here as itself, not as a wait.
    const fault = world.faults[0];
    if (fault !== undefined) throw new Error(fault);
    if (condition()) return;
    await sleep(50);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

// The scripted world ----------------------------------------------------------------

type ArgsOf = JsonObject | ((requestBody: string) => JsonObject);

type ModelStep =
  | { readonly say: string }
  | { readonly call: string; readonly args: ArgsOf }
  /** Takes the request and answers nothing until it is told, or the caller goes away. */
  | { readonly hold: string; readonly next: ModelStep };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: string, args: ArgsOf): ModelStep => ({ call: name, args });
const hold = (gate: string, next: ModelStep): ModelStep => ({
  hold: gate,
  next,
});

interface ScriptedWorld {
  coordinator: ModelStep[];
  /** A job's worker, by the marker in its assignment. */
  readonly workers: Map<string, ModelStep[]>;
  /** A routine's worker, by the marker in its schedule's words. */
  readonly routines: Map<string, ModelStep[]>;
  route: "chat" | "tools" | "work";
  /** What the decision layer says of a job's parts: separate asks, or pieces of one (GAP-14). */
  separate: boolean;
  /** Whether their message says something of ours is not working (FBK1). */
  complaint: boolean;
  readonly pages: Map<string, string>;
  readonly seen: { role: string; job?: string | undefined; body: string }[];
  readonly gates: Map<string, () => void>;
  readonly opened: Set<string>;
  /** What the fake search lists, for a worker that searches before it reads (SXR3I-63). */
  searchHits: JsonObject[];
  /** Every page the fake web served, as host and path (SXR3I-63). */
  readonly webHits: string[];
  /** The scenario's own scripted reads, by job, so a worker of the one before cannot fail it. */
  readonly reads: Set<string>;
  /** Why a scripted worker's read or card did not stand, as its worker was answered (SXR3I-63). */
  readonly faults: string[];
}

const world: ScriptedWorld = {
  coordinator: [],
  workers: new Map(),
  routines: new Map(),
  route: "tools",
  separate: false,
  complaint: false,
  pages: new Map(),
  seen: [],
  gates: new Map(),
  opened: new Set(),
  searchHits: [],
  webHits: [],
  reads: new Set(),
  faults: [],
};

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});

const decisionQuestions = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
});

function respondSse(response: ServerResponse, events: readonly string[]) {
  // A held call said it was under way already, so its own start is not said twice.
  const begun = response.headersSent;
  if (!begun) {
    response.writeHead(200, { "content-type": "text/event-stream" });
  }
  for (const event of events) {
    if (!(begun && event.startsWith("event: response.created\n"))) {
      response.write(event);
    }
  }
  response.end();
}

let nextCall = 1;

function withOwnCallId(events: readonly string[]) {
  const id = `call_${String(nextCall)}`;
  nextCall += 1;
  return events.map((event) => event.replaceAll("call_fake", id));
}

const evidenceIdsIn = (body: string) => [
  ...new Set(
    [...body.matchAll(/evidence_id[\\"':\s]+(e[a-z0-9]+)/gu)].map(
      ([, id]) => id ?? ""
    )
  ),
];

/** Every question gets the answer that lets the system go on: a judge that keeps what it reads. */
function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    const { name } = question;
    if (name === "relation") {
      return { type: "choice", name, choice: "supported", confidence: 0.99 };
    }
    if (name === "coverage") {
      return { type: "choice", name, choice: "complete", confidence: 0.99 };
    }
    if (name === "route") {
      return { type: "choice", name, choice: world.route, confidence: 1 };
    }
    if (name === "answers_what_was_asked") {
      return { type: "predicate", name, probability: 0.97 };
    }
    // Feedback from the chat (FBK1, FBK4): a complaint about us where the scenario says so; and
    // every draft reads as pointing at nobody, so what is shown and stored is code's scrub alone.
    // Where the EQ read is asked, its "the assistant got something wrong" is the signal the
    // feedback question waits on (FBK1).
    if (name === "reply_needs" && world.complaint) {
      return {
        type: "choice",
        name,
        choice: "owned_mistake",
        confidence: 0.9,
        probabilities: [
          { value: "owned_mistake", probability: 0.9 },
          { value: "just_the_task", probability: 0.1 },
        ],
      };
    }
    if (name === "says_assistant_not_working") {
      return {
        type: "predicate",
        name,
        probability: world.complaint ? 0.95 : 0.01,
      };
    }
    if (name === "parts_are_separate_asks") {
      return {
        type: "predicate",
        name,
        probability: world.separate ? 0.97 : 0.01,
      };
    }
    if (question.type === "choice") {
      // The neutral choice where a question has one: "something_else" is AR1's "nothing the turn
      // makes itself" (core/orchestration/picture-ask.ts), so a job these scripts start stays a job
      // (LNM1, as JC5 did for e2e-documents, e2e-tasks and e2e-browser).
      const quiet = (question.choices ?? []).find(({ value }) =>
        ["none", "nothing", "something_else"].includes(value)
      );
      return {
        type: "choice",
        name,
        choice: quiet?.value ?? question.choices?.[0]?.value ?? "none",
        confidence: 1,
      };
    }
    return {
      type: "predicate",
      name,
      probability: name === "needs_words" ? 0.99 : 0.01,
    };
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

function playStep(
  step: ModelStep,
  model: string,
  text: string,
  tools: readonly string[],
  response: ServerResponse
) {
  if ("hold" in step) {
    const gate = step.hold;
    // A slow vendor takes the call at once and takes its time over the words, so a held call says
    // it is under way now: it is slow and not hung, which a hedge would copy at its line (HEDGE,
    // decision SS3; B2X10). A copy would take the worker's next step and end what this holds open.
    if (!response.headersSent) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of underWayEvents(model)) response.write(event);
    }
    const go = () => {
      world.gates.delete(gate);
      playStep(step.next, model, text, tools, response);
    };
    if (world.opened.has(gate)) {
      go();
      return;
    }
    response.on("close", () => {
      if (!response.writableEnded) world.gates.delete(gate);
    });
    world.gates.set(gate, go);
    return;
  }
  if ("call" in step) {
    const args = step.args instanceof Function ? step.args(text) : step.args;
    respondSse(
      response,
      withOwnCallId(
        tools.includes(step.call)
          ? toolStreamEvents(model, step.call, JSON.stringify(args))
          : textStreamEvents(model, `NOT OFFERED ${step.call}`)
      )
    );
    return;
  }
  respondSse(response, textStreamEvents(model, step.say));
}

const jobMarker = /\[job:([a-z0-9-]+)\]/u;
const routineMarker = /\[routine:([a-z0-9-]+)\]/u;

function answerResponses(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  if (parsed.stream !== true) {
    const findings = /<findings>([\s\S]*?)<\/findings>/u.exec(text)?.[1];
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        responseJson(
          parsed.model,
          findings === undefined
            ? "none"
            : findings.replaceAll(/\\n/gu, " ").trim()
        )
      )
    );
    return;
  }
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    respondSse(response, textStreamEvents(parsed.model, "They talked."));
    return;
  }
  if (tools.includes("report_outcome")) {
    const routine = routineMarker.exec(text)?.[1] ?? "unmarked";
    world.seen.push({ role: "routine", job: routine, body: text });
    const step = world.routines.get(routine)?.shift() ?? say("Done.");
    playStep(step, parsed.model, text, tools, response);
    return;
  }
  if (tools.includes("finish_task")) {
    const job = jobMarker.exec(text)?.[1] ?? "unmarked";
    world.seen.push({ role: "worker", job, body: text });
    const step = world.workers.get(job)?.shift() ?? say("Nothing more.");
    playStep(step, parsed.model, text, tools, response);
    return;
  }
  if (!text.includes("personal AI agent")) {
    world.seen.push({ role: "other", body: text });
    respondSse(response, textStreamEvents(parsed.model, "none"));
    return;
  }
  world.seen.push({ role: "coordinator", body: text });
  const step = world.coordinator.shift() ?? say("Ok.");
  playStep(step, parsed.model, text, tools, response);
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

function headersOf(request: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection") {
      headers.set(name, text.data);
    }
  }
  return headers;
}

async function pipeThrough(upstream: Response, response: ServerResponse) {
  response.writeHead(upstream.status, {
    "content-type":
      upstream.headers.get("content-type") ?? "application/octet-stream",
  });
  if (upstream.body) {
    for await (const chunk of upstream.body) response.write(chunk);
  }
  response.end();
}

function answerWeb(host: string, path: string, response: ServerResponse) {
  world.webHits.push(`${host}${path}`);
  if (host === "api.search.brave.com") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ grounding: { generic: world.searchHits } }));
    return;
  }
  const page = world.pages.get(`${host}${path}`);
  response.writeHead(page === undefined ? 404 : 200, {
    "content-type": "text/html",
  });
  response.end(
    `<html><head><title>${host}</title></head><body><p>${page ?? "Nothing here."}</p></body></html>`
  );
}

/** A message's buttons as the fake keeps them, a keyboard sent as an object or as JSON. */
const keyboardSchema = z.object({
  inline_keyboard: z.array(
    z.array(
      z.object({ text: z.string(), callback_data: z.string().optional() })
    )
  ),
});
const sentKeyboardSchema = z.union([
  keyboardSchema,
  z.string().transform((raw, context) => {
    const parsed = keyboardSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
    context.addIssue({ code: "custom", message: "not a keyboard" });
    return z.NEVER;
  }),
]);

function keyboardOf(markup: JsonValue | undefined) {
  return (
    sentKeyboardSchema.safeParse(markup).data?.inline_keyboard.flat() ?? []
  );
}

/** A thumbs-up, or any other, on one of the bot's messages, as Telegram sends it. */
function reactionUpdate(chat: number, messageId: number, emoji: string) {
  return {
    update_id: freshUpdateId(),
    message_reaction: {
      chat: { id: chat, type: "private", first_name: "Test" },
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      user: { id: chat, is_bot: false, first_name: "Test" },
      old_reaction: [],
      new_reaction: [{ type: "emoji", emoji }],
    },
  };
}

const results: { readonly name: string; readonly passed: boolean }[] = [];

async function main() {
  // The default temporary folder: a long one breaks tsx's socket path.
  const scratch = mkdtempSync(join(tmpdir(), "e2e-errands-"));
  console.log(`logs in ${scratch}`);
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "development",
    EVE_TELEMETRY_DISABLED: "1",
  };
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: base,
  });
  const blobDir = join(scratch, "blob");
  mkdirSync(blobDir);
  const telegram = await startFakeTelegram(telegramToken);

  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      if (host === "api.openai.com") {
        const text = body.toString("utf8");
        if (path.endsWith("/decisions")) {
          answerDecisions(text, response);
          return;
        }
        answerResponses(text, response);
        return;
      }
      if (host === "api.telegram.org") {
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers: headersOf(request),
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
          }),
          response
        );
        return;
      }
      answerWeb(host, path.split("?")[0] ?? path, response);
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const telegramIds = Array.from({ length: 13 }, (_, index) => 9300 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const tree = builtTree ?? prepareTree(repositoryRoot, scratch);
  const serverEnv = (): NodeJS.ProcessEnv => ({
    ...databaseEnv,
    OPENAI_API_KEY: "e2e-errands-key-not-real",
    BRAVE_SEARCH_API_KEY: "e2e-errands-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.overrides.browser": ["simulated-browser"],
      "markets.us.spend": {
        ceilingMicros: 1_000_000,
        window: "day",
        degradeAt: 0.99,
        degradeRoutes: {},
        unknownCallMicros: 5000,
      },
    }),
    BLOB_LOCAL_DIR: blobDir,
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-errands-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "20",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
    EVE_SCHEDULES_DISABLED: "1",
  });

  let server: ChildProcess | undefined;
  const serverLog: string[] = [];

  const startServer = async () => {
    const started = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
      env: serverEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = started;
    started.stdout.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    started.stderr.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    const upBy = Date.now() + 60_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (started.exitCode !== null) {
        throw new Error(
          `The server exited: ${serverLog.join("").slice(-2000)}`
        );
      }
      if (Date.now() > upBy) throw new Error("The server never came up.");
      const healthy = await fetch(`${baseUrl}/eve/v1/health`).then(
        (response) => response.ok,
        () => false
      );
      if (healthy) break;
      await sleep(100);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  const killServer = async () => {
    const stopped = server;
    if (stopped?.exitCode !== null) return;
    stopped.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      stopped.once("exit", () => {
        resolve();
      });
    });
  };

  try {
    if (!builtTree) {
      console.log("building a copy of the tree");
      if (migrationForTheTree(tree, databaseEnv)) {
        console.log(
          "  the schema holds tables no migration makes yet; a migration for this copy only"
        );
      }
      buildAgent(tree, databaseEnv);
    }
    migrate(tree, databaseEnv);
    await startServer();

    const postgresBin = findPostgresBin(base);
    if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
    const sql = (query: string) => {
      const result = spawnSync(
        join(postgresBin, "psql"),
        [
          "-h",
          "127.0.0.1",
          "-p",
          String(pgPort),
          "-U",
          "postgres",
          "-d",
          database,
          "-At",
          "-c",
          query,
        ],
        { env: base, encoding: "utf8" }
      );
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split("|").some((word) => name.includes(word))) return;
      const started = Date.now();
      world.coordinator = [];
      world.route = "tools";
      world.separate = false;
      world.complaint = false;
      world.searchHits = [];
      world.reads.clear();
      world.faults.length = 0;
      try {
        await run();
        check(world.faults.length === 0, world.faults.join(" "));
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        const message = error instanceof Error ? error.message : "unexpected";
        console.log(`FAIL ${name}: ${message}`);
      }
    };

    const deliver = async (update: JsonObject) => {
      const response = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": telegramSecret,
        },
        body: JSON.stringify(update),
      });
      check(
        response.status === 202,
        `the route answered ${String(response.status)}`
      );
      await response.body?.cancel();
    };

    const sweep = async (limits: JsonObject = {}) => {
      const response = await fetch(`${baseUrl}/internal/messaging/sweep`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${sweepSecret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(limits),
      });
      check(response.ok, `the sweep answered ${String(response.status)}`);
      return z.looseObject({}).parse(await response.json());
    };

    const callsTo = (chat: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => callsTo(chat).map(textOf);
    const saidTo = (chat: number, pattern: RegExp) =>
      spokenTo(chat).some((text) => pattern.test(text));

    let nextPerson = 0;
    let nextMessage = 7000;
    const person = async () => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      const phone = `+1202555${String(3300 + id - 9300)}`;
      const now = Math.floor(Date.now() / 1000);
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone,
        text: "hi",
        date: now,
      });
      sql(
        `update channel_identities set age_status = 'adult', age_method = 'self_declare' where external_id = '${String(id)}'`
      );
      return id;
    };
    const send = async (id: number, text: string, sentAt = Date.now()) => {
      nextMessage += 1;
      await deliver(
        textUpdate(text, {
          fromId: id,
          messageId: nextMessage,
          date: Math.floor(sentAt / 1000),
        })
      );
      return nextMessage;
    };
    const conversationOf = (chat: number) =>
      sql(
        `select id from conversations where provider_conversation_id = '${String(chat)}'`
      );
    const startJob = (job: string, label: string) =>
      call("start_task", {
        label,
        first_line: `checking ${label} now`,
        assignment: `[job:${job}] look at ${label}`,
        kind: "research",
      });

    const coordinatorCalls = () =>
      world.seen.filter(({ role }) => role === "coordinator").length;
    const lastCoordinator = () =>
      world.seen.findLast(({ role }) => role === "coordinator")?.body ?? "";
    /** When the bot said the first thing that matches, by the fake's own clock. */
    const saidAt = (chat: number, pattern: RegExp) =>
      callsTo(chat).find((item) => pattern.test(textOf(item)))?.at;
    const ownerOf = (chat: number) =>
      sql(
        `select user_id from conversations where provider_conversation_id = '${String(chat)}'`
      );
    /** Their workspace, as their tools would write a watch or a schedule in it. */
    const workspaceOf = (chat: number) => {
      const owner = ownerOf(chat);
      const found = sql(
        `select workspace_id from workspace_memberships where user_id = 'better-auth:${owner}' limit 1`
      );
      if (found !== "") return { workspace: found, owner };
      const workspace = `e2e-errands-${owner}`;
      sql(`insert into workspaces (id) values ('${workspace}')`);
      sql(
        `insert into workspace_memberships (workspace_id, user_id, role) values ('${workspace}', 'better-auth:${owner}', 'owner')`
      );
      return { workspace, owner };
    };
    // A worker's scripted read ----------------------------------------------------------------

    /**
     * A scripted worker's read of a page, as the read rule lets one go (wave 3c N1, SG5, FC2): its
     * own search lists the page, and it opens that address. A page nobody named and no search of
     * theirs listed is never read, so the plan's parts and acceptance test 5, which typed theirs, read
     * nothing, and a plan with no kept card had no total to give (SXR3I-63). Held at its search,
     * so the scenario lets each worker go when it says.
     */
    const searchThenRead = (input: {
      readonly job: string;
      readonly page: string;
      readonly title: string;
      readonly snippet: string;
    }) => {
      world.reads.add(input.job);
      world.searchHits.push({
        url: `https://${input.page}`,
        title: input.title,
        snippets: [input.snippet],
      });
      return [
        hold(`${input.job}-go`, call("web_search", { query: input.title })),
        call("web_fetch", { url: `https://${input.page}` }),
      ];
    };
    /**
     * A scripted worker's read, held to what it was answered: its web_fetch came back with the
     * page, which the fake web served. Refused, it is the scenario's fault, so the wait for the
     * answer fails on it at once and not as a 180 s time-out (SXR3I-63).
     */
    const readFault = (job: string, page: string, body: string) => {
      const fetched = toolOutputs(body).findLast(
        ({ name }) => name === "web_fetch"
      );
      if (
        world.reads.has(job) &&
        (fetched === undefined ||
          jsonOf(fetched.output)?.unavailable === true ||
          !world.webHits.includes(page))
      ) {
        world.faults.push(
          `${job}'s read of ${page} did not go: ${(fetched?.output ?? "no web_fetch came back").slice(0, 300)}`
        );
      }
    };
    /** A scripted worker's card, held to what report_options kept of it (SXR3I-63). */
    const keptFault = (job: string, body: string) => {
      const reported = toolOutputs(body).findLast(
        ({ name }) => name === "report_options"
      );
      const kept = z
        .number()
        .catch(0)
        .parse(jsonOf(reported?.output ?? "")?.kept);
      if (world.reads.has(job) && kept < 1) {
        world.faults.push(
          `${job}'s options were not kept: ${(reported?.output ?? "no report_options came back").slice(0, 300)}`
        );
      }
    };
    /**
     * After a search the page's reading is the newest evidence a request names: the first is the
     * search's, which shows no price, so an option citing it is dropped.
     */
    const pageEvidence = (body: string) => evidenceIdsIn(body).at(-1) ?? "none";

    // Acceptance test 5 -------------------------------------------------------------------------

    await scenario(
      "two asks are one plan of two parts under one reply (OWN6, amending ER7), and cancelling one by name leaves the other (acceptance test 5)",
      async () => {
        const id = await person();
        world.pages.set(
          "llc.example/a",
          "A US LLC from India: New Mexico costs $50 to form. Form 5472 is due every year, with a $25,000 penalty if missed."
        );
        world.workers.set("tokyo", [hold("tokyo-go", say("Still planning."))]);
        world.workers.set("llc", [
          ...searchThenRead({
            job: "llc",
            page: "llc.example/a",
            title: "Cheapest US LLC from India",
            snippet: "Forming a US LLC from India, state by state.",
          }),
          call("finish_task", (body) => {
            readFault("llc", "llc.example/a", body);
            return {
              claims: [
                {
                  text: "Forming a US LLC in New Mexico costs $50, and Form 5472 is due every year, with a $25,000 penalty if missed",
                  evidence: evidenceIdsIn(body),
                },
              ],
            };
          }),
        ]);
        world.route = "work";
        world.separate = true;
        world.coordinator.push(
          call("start_task", {
            label: "Tokyo trip and US LLC",
            first_line:
              "Planning the Tokyo trip and comparing the cheapest US LLC set-ups, side by side.",
            assignment: "Two things they asked for, each on its own.",
            kind: "research",
            parts: [
              "[job:tokyo] Plan a 4-day Tokyo trip for 2 in March under $4,000 with vegetarian food.",
              "[job:llc] Find the cheapest way to set up a US LLC from India.",
            ],
          })
        );
        await send(
          id,
          "Two things: plan a 4-day Tokyo trip for 2 in March under $4,000 with vegetarian food, and find the cheapest way to set up a US LLC from India."
        );
        await until(
          () => world.gates.has("tokyo-go") && world.gates.has("llc-go"),
          "both workers",
          60_000
        );
        const conversation = conversationOf(id);
        // Where one reply holds (it does in every market, `oneReply.offIn` is empty), separate asks
        // in one message are one plan answered in one message, each ask a part under its own label
        // (OWN6, amending ER7 and GAP-14): one errand, its two parts, and the cancel stops a part.
        const rows = sql(
          `select handle || ':' || label from errands where conversation_id = '${conversation}' order by handle`
        );
        check(rows === "1:Tokyo trip and US LLC", `the errands were ${rows}`);
        const root = sql(
          `select id from background_tasks where conversation_id = '${conversation}' and parent_id is null`
        );
        check(
          root !== "" && !root.includes("\n"),
          `one job for the two asks: ${root}`
        );
        const parts = sql(
          `select label from background_tasks where conversation_id = '${conversation}' and parent_id = '${root}' order by label`
        );
        check(parts === "Tokyo trip\nUS LLC", `the plan's parts were ${parts}`);
        const before = coordinatorCalls();
        const cancelAt = Date.now();
        await send(id, "cancel the Tokyo one");
        await until(
          () => saidTo(id, /Stopped the Tokyo trip part of #1\./u),
          "the cancel line"
        );
        check(
          saidTo(id, /Still going: US LLC\./u),
          "it did not say the LLC goes on"
        );
        check(coordinatorCalls() === before, "the cancel took a model call");
        check(
          sql(
            `select status from background_tasks where conversation_id = '${conversation}' and parent_id = '${root}' and label = 'Tokyo trip'`
          ) === "cancelled",
          "the Tokyo part was not stopped"
        );
        check(
          sql(
            `select status from background_tasks where conversation_id = '${conversation}' and parent_id = '${root}' and label = 'US LLC'`
          ) !== "cancelled",
          "the LLC part was stopped with it"
        );
        world.opened.add("llc-go");
        world.gates.get("llc-go")?.();
        await until(() => saidTo(id, /5472/u), "the LLC answer", 120_000);
        const after = callsTo(id)
          .filter(({ at }) => at > cancelAt)
          .map(textOf);
        check(
          !after.some(
            (text) =>
              /tokyo/iu.test(text) &&
              /(?:day 1|itinerary|hotel|ryokan|shinjuku|asakusa)/iu.test(text)
          ),
          "a Tokyo plan came after the cancel"
        );
      }
    );

    // One errand per goal (lane P's step P3b, decisions SXS2-P3b-1 and SXS2-P3b-2) ----------------

    const picturesTo = (chat: number) =>
      telegram
        .callsTo("sendPhoto")
        .filter((item) => item.params.chat_id === String(chat));
    /**
     * Words they read, a message each in the order they went: a plan's answer rides on its one
     * picture, and with no picture on a card, a page or an album (SXR3I-63).
     */
    const readBy = (chat: number) => wordsTo(telegram.calls, chat);
    /** One plan's two parts, scripted as their workers would read, keep a card and hand back. */
    const planParts = (
      parts: readonly {
        readonly job: string;
        readonly page: string;
        readonly vertical: "flight" | "stay" | "place" | "event";
        readonly heading: string;
        readonly options: readonly JsonObject[];
        readonly claim: string;
      }[]
    ) => {
      for (const part of parts) {
        world.workers.set(part.job, [
          ...searchThenRead({
            job: part.job,
            page: part.page,
            title: part.heading,
            snippet: part.claim,
          }),
          call("report_options", (body) => {
            readFault(part.job, part.page, body);
            return {
              kind: part.vertical,
              heading: part.heading,
              options: part.options.map((option) => ({
                ...option,
                evidence_id: pageEvidence(body),
              })),
            };
          }),
          call("finish_task", (body) => {
            keptFault(part.job, body);
            return {
              claims: [{ text: part.claim, evidence: evidenceIdsIn(body) }],
            };
          }),
        ]);
      }
    };

    await scenario(
      "flights and a stay for two are one plan: one message once both end, carrying both cards' lists, the total with its working and the taxes the page left out (acceptance scenario 19)",
      async () => {
        const id = await person();
        world.pages.set(
          "fares.example/blr-goi",
          "Bengaluru to Goa, Fri 18 Dec, return Mon 21 Dec, 2 adults. IndiGo 15:30 nonstop ₹19,176 round trip for 2 adults. Akasa Air 21:15 nonstop ₹20,820 round trip for 2 adults."
        );
        // What each price is for is written beside it, as the step's cold checks hold it: a note
        // over every row is no row's own.
        world.pages.set(
          "stays.example/north-goa",
          "North Goa stays, 18 to 21 December. La Baga Beach Hotel, Baga ₹5,040 per night, taxes extra. Lotus Sutra, Calangute ₹4,483 per night, taxes extra."
        );
        planParts([
          {
            job: "plan-flights",
            page: "fares.example/blr-goi",
            vertical: "flight",
            heading: "Bengaluru to Goa, 18 to 21 December",
            options: [
              {
                title: "IndiGo",
                price_shown: "₹19,176",
                currency: "INR",
                price_basis_shown: "round trip for 2 adults",
                departs_on: "2026-12-18",
              },
              {
                title: "Akasa Air",
                price_shown: "₹20,820",
                currency: "INR",
                price_basis_shown: "round trip for 2 adults",
                departs_on: "2026-12-18",
              },
            ],
            claim: "IndiGo flies Bengaluru to Goa nonstop at 15:30.",
          },
          {
            job: "plan-stay",
            page: "stays.example/north-goa",
            vertical: "stay",
            heading: "North Goa stays, 18 to 21 December",
            options: [
              {
                title: "La Baga Beach Hotel",
                price_shown: "₹5,040",
                currency: "INR",
                price_basis_shown: "per night, taxes extra",
                departs_on: "2026-12-18",
                ends_on: "2026-12-21",
              },
              {
                title: "Lotus Sutra",
                price_shown: "₹4,483",
                currency: "INR",
                price_basis_shown: "per night, taxes extra",
                departs_on: "2026-12-18",
                ends_on: "2026-12-21",
              },
            ],
            claim: "La Baga Beach Hotel is in Baga, North Goa.",
          },
        ]);
        world.route = "work";
        // One goal in parts of different kinds: parts that each open with their kind and label
        // (decision SXS2-P3b-6).
        world.coordinator.push(
          call("start_task", {
            label: "Goa trip for two",
            first_line:
              "Checking direct flights and a beachside North Goa stay for 18 to 21 December, for two.",
            assignment:
              "A short trip for two, Bengaluru to Goa, out Friday 18 December, back Monday 21 December.",
            parts: [
              "[flight] Flights: [job:plan-flights] Best value direct flights for 2 adults, Bengaluru to Goa, out Friday 18 December, back Monday 21 December.",
              "[browser] North Goa stay: [job:plan-stay] A nice beachside stay in North Goa for 2 adults, check-in 18 December, check-out 21 December, under ₹9,000 a night.",
            ],
          })
        );
        await send(
          id,
          "Plan a short trip for two: Bengaluru to Goa, flying out Friday 18 December and back Monday 21 December. Find the best value direct flights and a nice beachside stay in North Goa under ₹9,000 a night, and give me the total. Don't book anything."
        );
        await until(
          () =>
            world.gates.has("plan-flights-go") &&
            world.gates.has("plan-stay-go"),
          "both parts",
          60_000
        );
        const conversation = conversationOf(id);
        const roots = sql(
          `select count(*) from background_tasks where conversation_id = '${conversation}' and parent_id is null`
        );
        check(roots === "1", `the plan made ${roots} roots`);
        const errands = sql(
          `select count(*) from errands where conversation_id = '${conversation}'`
        );
        check(errands === "1", `the plan made ${errands} errands`);
        const kinds = sql(
          `select string_agg(kind, ',' order by kind) from background_tasks where conversation_id = '${conversation}' and parent_id is not null`
        );
        check(kinds === "browser,flight", `the plan's parts ran as ${kinds}`);
        // The stay ends first: nothing of its answer goes until the flights have ended too.
        const picturesBefore = picturesTo(id).length;
        const messagesBefore = spokenTo(id).length;
        world.opened.add("plan-stay-go");
        world.gates.get("plan-stay-go")?.();
        await until(
          () =>
            sql(
              `select count(*) from background_tasks where conversation_id = '${conversation}' and parent_id is not null and status = 'done'`
            ) === "1",
          "the stay's end",
          120_000
        );
        await new Promise((resolve) => setTimeout(resolve, 3000));
        check(
          picturesTo(id).length === picturesBefore &&
            !readBy(id).some((text) => /La Baga|Lotus Sutra/u.test(text)),
          "the stay's answer went before the plan's other part had ended"
        );
        world.opened.add("plan-flights-go");
        world.gates.get("plan-flights-go")?.();
        await until(
          () => readBy(id).some((text) => /Total for /u.test(text)),
          "the one answer",
          180_000
        );
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const answers = readBy(id).filter((text) => /Total for /u.test(text));
        check(
          answers.length === 1,
          `the total went ${String(answers.length)} times`
        );
        check(
          answers[0]?.includes(
            "Total for the first on each card, IndiGo and La Baga Beach Hotel: ₹34,296 (₹19,176 + ₹5,040 × 3 nights), before the taxes on La Baga Beach Hotel, which are extra."
          ) === true,
          `the total read: ${answers[0] ?? "nothing"}`
        );
        // One message where one reply holds (ONR5): one picture carrying the words, and no
        // message of the plan's after it.
        check(
          picturesTo(id).length - picturesBefore === 1,
          `${String(picturesTo(id).length - picturesBefore)} pictures went with the answer`
        );
        check(
          spokenTo(id)
            .slice(messagesBefore)
            .every((text) => !/IndiGo|La Baga|Total for /u.test(text)),
          "the plan's answer went as more than one message"
        );
      }
    );

    await scenario(
      "a weekend by train with a hostel is one plan too, and a part still out at its deadline is named with no total (variant)",
      async () => {
        const id = await person();
        world.pages.set(
          "rail.example/blr-hampi",
          "Bengaluru to Hosapete, Sat 9 Jan. Hampi Express 22:00 ₹1,240 for 2 adults, sleeper."
        );
        planParts([
          {
            job: "weekend-train",
            page: "rail.example/blr-hampi",
            vertical: "event",
            heading: "Bengaluru to Hampi by train, 9 January",
            options: [
              {
                title: "Hampi Express",
                price_shown: "₹1,240",
                currency: "INR",
                price_basis_shown: "for 2 adults",
                departs_on: "2027-01-09",
              },
              {
                title: "Hampi Express",
                price_shown: "₹1,240",
                currency: "INR",
                price_basis_shown: "for 2 adults",
                departs_on: "2027-01-10",
              },
            ],
            claim: "The Hampi Express leaves Bengaluru at 22:00.",
          },
        ]);
        // The hostel's part never hands back: its deadline passes, and the plan answers without it.
        world.workers.set("weekend-hostel", [
          hold("weekend-hostel-go", say("Still looking.")),
        ]);
        world.route = "work";
        world.coordinator.push(
          call("start_task", {
            label: "Hampi weekend",
            first_line:
              "Checking the train and a hostel in Hampi for the weekend.",
            assignment: "A weekend in Hampi for two by train, 9 to 11 January.",
            parts: [
              "[research] Train to Hampi: [job:weekend-train] The overnight train from Bengaluru to Hosapete for 2 adults on Saturday 9 January.",
              "[browser] Hostel in Hampi: [job:weekend-hostel] A hostel in Hampi for 2, 10 to 11 January.",
            ],
          })
        );
        const readBefore = readBy(id).length;
        await send(
          id,
          "Weekend in Hampi for two: the overnight train from Bengaluru on Saturday 9 January and a hostel, with the total."
        );
        await until(
          () =>
            world.gates.has("weekend-train-go") &&
            world.gates.has("weekend-hostel-go"),
          "both parts",
          60_000
        );
        world.opened.add("weekend-train-go");
        world.gates.get("weekend-train-go")?.();
        const conversation = conversationOf(id);
        await until(
          () =>
            sql(
              `select count(*) from background_tasks where conversation_id = '${conversation}' and parent_id is not null and status = 'done'`
            ) === "1",
          "the train's end",
          120_000
        );
        // The hostel's deadline passes, and the sweep ends it.
        sql(
          `update background_tasks set deadline_at = now() - interval '1 minute' where conversation_id = '${conversation}' and parent_id is not null and status <> 'done'`
        );
        await sweep();
        await until(
          () => readBy(id).some((text) => /Hostel in Hampi/u.test(text)),
          "the answer naming the open part",
          120_000
        );
        // What they read after the ask, not the welcome before it.
        const said = readBy(id).slice(readBefore).join("\n");
        check(!/Total for /u.test(said), "a total went without the hostel");
        check(
          said.includes(
            "Without Hostel in Hampi, I can't give the whole plan's total."
          ),
          `the answer read: ${said.slice(-400)}`
        );
      }
    );

    await scenario(
      "a weekend by train with a hostel adds up a hostel's bed per night for each of them (the step's cold checks)",
      async () => {
        const id = await person();
        world.pages.set(
          "rail.example/blr-hosapete",
          "Bengaluru to Hosapete, Sat 9 Jan. Hampi Express 22:00 ₹1,240 for 2 adults, sleeper."
        );
        world.pages.set(
          "hostels.example/hampi",
          "Hampi hostels, 10 to 11 January. Banyan Bunks, Hampi Bazaar ₹699 per bed per night. Driftwood Hostel Hampi, Hampi Island ₹899 per bed per night."
        );
        planParts([
          {
            job: "bed-train",
            page: "rail.example/blr-hosapete",
            vertical: "event",
            heading: "Bengaluru to Hampi by train, 9 January",
            options: [
              {
                title: "Hampi Express",
                price_shown: "₹1,240",
                currency: "INR",
                price_basis_shown: "for 2 adults",
                departs_on: "2027-01-09",
              },
            ],
            claim: "The Hampi Express leaves Bengaluru at 22:00.",
          },
          {
            job: "bed-hostel",
            page: "hostels.example/hampi",
            vertical: "stay",
            heading: "Hampi hostels, 10 to 11 January",
            options: [
              {
                title: "Banyan Bunks",
                price_shown: "₹699",
                currency: "INR",
                price_basis_shown: "per bed per night",
                departs_on: "2027-01-10",
                ends_on: "2027-01-11",
              },
              {
                title: "Driftwood Hostel Hampi",
                price_shown: "₹899",
                currency: "INR",
                price_basis_shown: "per bed per night",
                departs_on: "2027-01-10",
                ends_on: "2027-01-11",
              },
            ],
            claim: "Banyan Bunks is in Hampi Bazaar.",
          },
        ]);
        world.route = "work";
        world.coordinator.push(
          call("start_task", {
            label: "Hampi weekend",
            first_line:
              "Checking the train and a hostel bed in Hampi for the two of you.",
            assignment: "A weekend in Hampi for two by train, 9 to 11 January.",
            parts: [
              "[research] Train to Hampi: [job:bed-train] The overnight train from Bengaluru to Hosapete for 2 adults on Saturday 9 January.",
              "[browser] Hostel in Hampi: [job:bed-hostel] Two hostel beds in Hampi for the night of 10 January.",
            ],
          })
        );
        const readBefore = readBy(id).length;
        await send(
          id,
          "Weekend in Hampi for two: the overnight train from Bengaluru on Saturday 9 January and a hostel for the night of 10 January, with the total."
        );
        await until(
          () =>
            world.gates.has("bed-train-go") && world.gates.has("bed-hostel-go"),
          "both parts",
          60_000
        );
        world.opened.add("bed-train-go");
        world.gates.get("bed-train-go")?.();
        world.opened.add("bed-hostel-go");
        world.gates.get("bed-hostel-go")?.();
        await until(
          () => readBy(id).some((text) => /Total for /u.test(text)),
          "the one answer",
          180_000
        );
        const said = readBy(id).slice(readBefore).join("\n");
        check(
          said.includes(
            "Total for the first on each card, Hampi Express and Banyan Bunks: ₹2,638 (₹1,240 + ₹699 × 2 people)."
          ),
          `the total read: ${said.slice(-400)}`
        );
      }
    );

    // I-07, I-08 ----------------------------------------------------------------------------------

    await scenario(
      "status lists every errand by its #n at once with no model (I-07, I-08), and pauses one by #n or a tap",
      async () => {
        const id = await person();
        // Alpha's worker holds again once it is resumed, so it is still under way to be stopped.
        world.workers.set("alpha", [
          hold("alpha-go", say("Nothing more.")),
          hold("alpha-again", say("Nothing more.")),
        ]);
        world.workers.set("beta", [hold("beta-go", say("Nothing more."))]);
        world.route = "work";
        world.coordinator.push(startJob("alpha", "alpha rates"));
        await send(id, "look into alpha rates");
        await until(() => world.gates.has("alpha-go"), "the first job");
        world.coordinator.push(startJob("beta", "beta fares"));
        await send(id, "and beta fares too");
        await until(() => world.gates.has("beta-go"), "the second job");
        // A watch and two reminders, as their own tools write them.
        const conversation = conversationOf(id);
        const { workspace, owner } = workspaceOf(id);
        sql(
          `insert into monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, state, next_check_at, expires_at) values ('${workspace}', 'better-auth:${owner}', 'us', 'telegram', '${conversation}', 'price', 'XM5 under $300', '{"kind":"price","url":"https://shop.example/xm5","belowMinor":30000}'::jsonb, '{"price":{"firstMinor":34900,"lastMinor":32900,"currency":"USD"}}'::jsonb, now() + interval '1 hour', now() + interval '30 days')`
        );
        for (const words of ["Time to stretch.", "Time to water the plants."]) {
          sql(
            `insert into scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, say, conversation_channel, conversation_id, timing, status, next_run_at) values ('${workspace}', 'better-auth:${owner}', 'remind them', '${words}', 'telegram', '${conversation}', '{"kind":"once","at":"2099-01-01T09:00:00.000Z"}'::jsonb, 'active', now() + interval '3 hours')`
          );
        }
        const before = coordinatorCalls();
        const askedAt = Date.now();
        await send(id, "what are you working on?");
        await until(() => saidTo(id, /^#1 alpha rates:/mu), "the status");
        const tookMs =
          (saidAt(id, /^#1 alpha rates:/mu) ?? Date.now()) - askedAt;
        const lines = (
          spokenTo(id).find((text) => /^#1 alpha rates:/mu.test(text)) ?? ""
        ).split("\n");
        // With a job under way the jobs lead, then what else is carried, and the watches fold into
        // one count at the end (SJ5); the watch's own line is read below, once no job is going.
        check(
          lines.length === 5,
          `status said ${String(lines.length)} lines: ${lines.join(" | ")}`
        );
        check(
          (lines[0] ?? "").startsWith("#1 alpha rates: ") &&
            (lines[1] ?? "").startsWith("#2 beta fares: "),
          `the job lines were ${lines.slice(0, 2).join(" | ")}`
        );
        check(
          (lines[2] ?? "").startsWith("#4 Time to stretch.: ") &&
            (lines[3] ?? "").startsWith("#5 Time to water the plants.: "),
          `the reminder lines were ${lines.slice(2, 4).join(" | ")}`
        );
        check(
          lines[4] === "And 1 watch going.",
          `the watch count was ${lines[4] ?? ""}`
        );
        check(coordinatorCalls() === before, "status took a model call");
        check(tookMs < 1500, `status took ${String(tookMs)} ms`);
        console.log(`  status in ${String(tookMs)} ms`);
        await send(id, "pause #3");
        await until(
          () => saidTo(id, /Paused #3, XM5 under \$300\./u),
          "the pause"
        );
        check(
          sql(
            `select status from monitors where conversation_id = '${conversation}'`
          ) === "paused",
          "the watch was not paused"
        );
        // As Telegram sends it back, with the adapter's own mark on the button's value.
        await deliver(tapUpdate("c:e:3:r", { fromId: id, label: "Resume" }));
        await until(
          () => saidTo(id, /Back on #3, XM5 under \$300\./u),
          "the resume by tap"
        );
        check(
          sql(
            `select status from monitors where conversation_id = '${conversation}'`
          ) === "active",
          "the watch was not resumed"
        );
        await send(id, "pause #1");
        await until(
          () => saidTo(id, /Paused #1, alpha rates\./u),
          "the job paused"
        );
        check(
          sql(
            `select status from background_tasks where conversation_id = '${conversation}' and label = 'alpha rates'`
          ) === "queued",
          "the paused job was not back in the queue"
        );
        await send(id, "resume #1");
        await until(
          () => saidTo(id, /Back on #1, alpha rates\./u),
          "the job resumed"
        );
        check(
          coordinatorCalls() === before,
          "pause or resume took a model call"
        );
        // Both jobs stopped, every errand has its own line again, the watch with its last value.
        await until(() => world.gates.has("alpha-again"), "alpha resumed");
        await send(id, "cancel #1");
        await until(() => saidTo(id, /Stopped #1, alpha rates\./u), "stop #1");
        await send(id, "cancel #2");
        await until(() => saidTo(id, /Stopped #2, beta fares\./u), "stop #2");
        const shownBefore = spokenTo(id).length;
        await send(id, "status");
        await until(
          () =>
            spokenTo(id)
              .slice(shownBefore)
              .some((text) => /^#3 XM5 under/mu.test(text)),
          "the status with no job going"
        );
        const quiet = (
          spokenTo(id)
            .slice(shownBefore)
            .find((text) => /^#3 XM5 under/mu.test(text)) ?? ""
        ).split("\n");
        check(
          quiet.length === 3 &&
            quiet[0] === "#3 XM5 under $300: watching, last $329" &&
            (quiet[1] ?? "").startsWith("#4 Time to stretch.: ") &&
            (quiet[2] ?? "").startsWith("#5 Time to water the plants.: "),
          `the status with no job going was ${quiet.join(" | ")}`
        );
        check(
          coordinatorCalls() === before,
          "a stop or the status took a model call"
        );
      }
    );

    // Acceptance test 4's shape ------------------------------------------------------------------

    await scenario(
      "a status and a change sent together get one reply (acceptance test 4, GAP-57)",
      async () => {
        const id = await person();
        // It stays under way through the change it is steered with.
        world.workers.set("banks", [
          hold("banks-go", say("Nothing more.")),
          hold("banks-after", say("Nothing more.")),
        ]);
        world.route = "work";
        world.coordinator.push(startJob("banks", "business bank accounts"));
        await send(
          id,
          "Compare the 5 best business bank accounts for a small software company in India that bills US clients."
        );
        await until(() => world.gates.has("banks-go"), "the job");
        const shown = spokenTo(id).length;
        world.route = "tools";
        world.coordinator.push(
          call("adjust_task", (body) => ({
            task: /\[id ([0-9a-f-]{8})\]/u.exec(body)?.[1] ?? "none",
            change: "just 3 banks, and add Wise and Payoneer",
          })),
          say(
            "The comparison is under way. I'll use three banks plus Wise and Payoneer."
          )
        );
        await send(id, "status?");
        await send(id, "actually just 3 banks, and add Wise and Payoneer");
        await until(
          () => saidTo(id, /three banks plus Wise and Payoneer/u),
          "the one reply",
          60_000
        );
        // Past the door's own wait, so a status line of its own would have gone by now.
        await sleep(7000);
        // 7E's speak-up question may follow a turn that ran a tool; it is not part of this reply.
        const after = spokenTo(id)
          .slice(shown)
          .filter((text) => !/speak up when I notice/iu.test(text));
        check(
          !after.some((text) => /^#1 business bank accounts:/mu.test(text)),
          "the door sent its own status beside the reply"
        );
        check(
          after.length === 1,
          `${String(after.length)} messages: ${after.join(" | ")}`
        );
        check(
          lastCoordinator().includes("They also asked how their work is going"),
          "the turn was not told to say where things stand"
        );
        check(
          sql(
            `select changes::text from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null`
          ).includes("Wise and Payoneer"),
          "the change did not reach the job"
        );
      }
    );

    // A model's own offer (LM10, wave 5 leftover 11) ---------------------------------------------------

    await scenario(
      "a model's own offer goes with [Yes], and its tap or a thumbs-up runs exactly that",
      async () => {
        const id = await person();
        const at = new Date(Date.now() + 3 * hourMs).toISOString();
        world.route = "tools";
        world.coordinator.push(
          call("offer_next", {
            line: "Want me to remind you to call the bank at 9?",
            tool: "schedules-create",
            values: { say: "Time to call the bank.", at },
          }),
          say(
            "Your statement is in. Want me to remind you to call the bank at 9?"
          )
        );
        await send(id, "my statement came in");
        await until(
          () => saidTo(id, /remind you to call the bank at 9\?/u),
          "the offer"
        );
        const offered = telegram
          .messagesIn(id)
          .findLast(({ text }) => /call the bank at 9\?/u.test(text ?? ""));
        const yes = keyboardOf(offered?.replyMarkup).find(
          ({ text }) => text === "Yes"
        )?.callback_data;
        check(
          yes?.startsWith("c:f:") === true,
          `no Yes button under the offer: ${JSON.stringify(offered?.replyMarkup ?? null)}; offers ${sql(
            `select count(*) || ' ' || coalesce(string_agg(state || '/' || coalesce(message_key, '-'), ','), '') from offers where conversation_id = '${conversationOf(id)}'`
          )}`
        );
        world.coordinator.push(
          call("schedules-create", {
            prompt: "call the bank",
            say: "Time to call the bank.",
            theyNamedTheTime: true,
            timing: { kind: "once", at },
          }),
          say("Set for 9.")
        );
        await deliver(
          tapUpdate(yes ?? "", {
            fromId: id,
            label: "Yes",
            messageId: offered?.messageId,
          })
        );
        await until(
          () => saidTo(id, /Set for 9\./u),
          "the reminder set",
          60_000
        );
        check(
          lastCoordinator().includes(
            "Do exactly that now: call schedules-create"
          ),
          "the turn was not handed the offer's tool"
        );
        check(
          sql(
            `select count(*) from scheduled_agent_jobs where say = 'Time to call the bank.' and conversation_id = '${conversationOf(id)}'`
          ) === "1",
          `no reminder was made: ${spokenTo(id).slice(-4).join(" | ")}; tools ${world.seen
            .filter(({ role }) => role === "coordinator")
            .slice(-2)
            .map(({ body }) =>
              /"name":"schedules-create"/u.test(body)
                ? "offered"
                : "not offered"
            )
            .join(",")}`
        );
        // Another offer, taken by a thumbs-up on it.
        world.coordinator.push(
          call("offer_next", {
            line: "Want me to remind you to pay the rent on the 1st?",
            tool: "schedules-create",
            values: { say: "Time to pay the rent.", at },
          }),
          say("Noted. Want me to remind you to pay the rent on the 1st?")
        );
        await send(id, "rent is due soon");
        await until(
          () => saidTo(id, /pay the rent on the 1st\?/u),
          "the second offer"
        );
        const second = telegram
          .messagesIn(id)
          .findLast(({ text }) =>
            /pay the rent on the 1st\?/u.test(text ?? "")
          );
        world.coordinator.push(
          call("schedules-create", {
            prompt: "pay the rent",
            say: "Time to pay the rent.",
            theyNamedTheTime: true,
            timing: { kind: "once", at },
          }),
          say("Set for the 1st.")
        );
        await deliver(reactionUpdate(id, second?.messageId ?? 0, "👍"));
        await until(
          () => saidTo(id, /Set for the 1st\./u),
          "the thumbs-up's reminder",
          60_000
        );
        check(
          sql(
            `select count(*) from scheduled_agent_jobs where say = 'Time to pay the rent.' and conversation_id = '${conversationOf(id)}'`
          ) === "1",
          "the thumbs-up made no reminder"
        );
      }
    );

    // Feedback from the chat (FBK1 to FBK8) ---------------------------------------------------------------

    const offerLine = controlPlane.copy.feedback.offer;
    const askLine = controlPlane.copy.feedback.ask;
    const feedbackRows = () =>
      Number(sql("select count(*) from chat_feedback"));
    /** The buttons under the newest message to them that matches. */
    const buttonsOn = (chat: number, pattern: RegExp) => {
      const message = telegram
        .messagesIn(chat)
        .findLast(({ text }) => pattern.test(text ?? ""));
      return { message, buttons: keyboardOf(message?.replyMarkup) };
    };
    const tapOn = async (chat: number, pattern: RegExp, label: RegExp) => {
      const { message, buttons } = buttonsOn(chat, pattern);
      const button = buttons.find(({ text }) => label.test(text));
      check(
        button?.callback_data !== undefined,
        `no ${label.source} under "${pattern.source}": ${JSON.stringify(buttons)}`
      );
      await deliver(
        tapUpdate(button?.callback_data ?? "", {
          fromId: chat,
          label: button?.text ?? "",
          messageId: message?.messageId,
        })
      );
    };

    await scenario(
      "a complaint about us is offered as a scrubbed note, a correction asks again with its words, and exactly the approved words are stored (FBK)",
      async () => {
        const id = await person();
        const before = feedbackRows();
        const drafted =
          "It never shows my meetings, like the one with my boss Tom Reilly on 12/03/2026.";
        const scrubbed =
          "It never shows my meetings, like the one with my boss [a name] on [a date].";
        world.complaint = true;
        world.coordinator.push(
          call("offer_next", {
            line: "Want me to send this to our team?",
            tool: "send_feedback",
            values: { words: drafted, area: "calendar" },
          }),
          say(`Sorry, that's on me. ${offerLine}\n\n“${scrubbed}”`)
        );
        const asked = coordinatorCalls();
        await send(id, "this isn't working, it never shows my meetings");
        await until(
          () => saidTo(id, /Our developers read every note daily/u),
          "the offer",
          60_000
        );
        const turn = world.seen.filter(({ role }) => role === "coordinator");
        check(
          turn[asked]?.body.includes(
            "call offer_next with tool send_feedback"
          ) === true,
          "the turn was not told it may offer a note to our team"
        );
        // What the offer gave back, as the model's next call read it: the scrubbed words. The draft
        // as the model wrote it stays in its own call, and never reaches the person.
        check(
          (turn[asked + 1]?.body ?? "").includes("[a name] on [a date]"),
          "the offer did not hand back the scrubbed words"
        );
        check(
          !spokenTo(id).some(
            (text) => text.includes("Tom Reilly") || text.includes("12/03/2026")
          ),
          "the person was shown a detail the scrub takes out"
        );
        check(
          sql(
            `select slots->>'words' from offers where tool = 'send_feedback' and conversation_id = '${conversationOf(id)}'`
          ) === scrubbed,
          "the offer did not keep the scrubbed words"
        );
        check(
          buttonsOn(id, /Our developers read every note daily/u).buttons.some(
            ({ text }) => text === "Yes"
          ),
          "no Yes button under the offer"
        );
        check(feedbackRows() === before, "something was stored before any yes");
        // They correct it: the model drafts again and calls the store, which asks with those words.
        const corrected =
          "It was the calendar, not email: it never shows my meetings for today.";
        world.complaint = false;
        world.coordinator.push(
          call("send_feedback", { words: corrected, area: "calendar" }),
          say("Sent, thank you.")
        );
        await send(id, "say it was the calendar, not email");
        await until(
          () => saidTo(id, /exactly as written\?/u),
          "the question with their words",
          60_000
        ).catch((cause: unknown) => {
          throw new Error(
            `${cause instanceof Error ? cause.message : ""} It said: ${JSON.stringify(spokenTo(id).slice(-3))}`
          );
        });
        const question =
          buttonsOn(id, /exactly as written\?/u).message?.text ?? "";
        check(
          question.includes(askLine) && question.includes(`“${corrected}”`),
          `the question did not show the exact words: ${question}`
        );
        check(feedbackRows() === before, "something was stored before the yes");
        await tapOn(id, /exactly as written\?/u, /^(Yes|Approve|Send|Okay)/iu);
        await until(
          () => saidTo(id, /Sent, thank you\./u),
          "the thanks",
          60_000
        );
        check(feedbackRows() === before + 1, "not exactly one note was stored");
        // A note keeps its day and no time (FBK18), so it is found by its words, not as the newest.
        const itself = `from chat_feedback f where f.words = '${corrected.replaceAll("'", "''")}'`;
        check(
          sql(`select count(*) ${itself}`) === "1",
          "the stored words are not the approved words"
        );
        check(
          sql(
            `select f.area || ' ' || f.market || ' ' || f.channel ${itself}`
          ) === "calendar us telegram",
          "the note's codes are not its area, market and channel"
        );
        check(
          sql(
            `select (f.created_at = date_trunc('day', f.created_at, 'UTC'))::text ${itself}`
          ) === "true",
          "the note keeps a time of day"
        );
        check(
          sql(
            `select count(*) from offers where tool = 'send_feedback' and conversation_id = '${conversationOf(id)}' and slots <> '{}'::jsonb`
          ) === "0",
          "the offer still holds the note's words once it is stored"
        );
        // Nothing beside it names them: no column for it, and none of their ids in the row.
        const row = sql(`select row_to_json(f)::text ${itself}`);
        for (const who of [String(id), ownerOf(id), conversationOf(id)]) {
          check(!row.includes(who), "the stored note names who sent it");
        }
      }
    );

    await scenario("a no to the question stores nothing (FBK5)", async () => {
      const id = await person();
      const before = feedbackRows();
      const words = "The reminder never came at the time it said it would.";
      world.complaint = true;
      world.coordinator.push(
        call("offer_next", {
          line: "Want me to send this to our team?",
          tool: "send_feedback",
          values: { words, area: "other" },
        }),
        say(`Sorry about that. ${offerLine}\n\n“${words}”`)
      );
      await send(id, "the reminder thing is broken, it never came");
      await until(
        () => saidTo(id, /Our developers read every note daily/u),
        "the offer",
        60_000
      );
      world.complaint = false;
      world.coordinator.push(
        call("send_feedback", { words, area: "other" }),
        say("Okay, nothing sent.")
      );
      await tapOn(id, /Our developers read every note daily/u, /^Yes$/u);
      await until(
        () => saidTo(id, /exactly as written\?/u),
        "the question",
        60_000
      );
      await tapOn(id, /exactly as written\?/u, /^(No|Deny|Don't|Cancel)/iu);
      await until(
        () => saidTo(id, /Okay, nothing sent\./u),
        "the answer to the no",
        60_000
      );
      check(feedbackRows() === before, "a no stored a note");
    });

    // C-09, GAP-16, SAF30 ------------------------------------------------------------------------------

    /**
     * A finished job's card, kept two days, as the job's own send leaves it: the card's message in
     * the transcript and the kept picks naming that message (`result_sets.message_key`), so a
     * numbered reply picks from it only while it is the last thing we said (SAF30).
     */
    const cotCard = (id: number, key: string) => {
      const conversation = conversationOf(id);
      sql(
        `insert into conversation_messages (conversation_id, channel, direction, body, idempotency_key, status, created_at) values ('${conversation}', 'telegram', 'out', 'Two cots: 1. Comfy Baby Crib, $99. 2. Cuddle Up Wooden Cot, $129.', '${key}', 'sent', now() - interval '2 days')`
      );
      sql(
        `insert into result_sets (conversation_id, user_id, market, action, label, picks, pick, message_key, created_at, expires_at) values ('${conversation}', '${ownerOf(id)}', 'us', 'checkout', 'baby cot', '[{"number":1,"title":"Comfy Baby Crib","site":"babies.example","link":"https://babies.example/comfy-crib","price":"$99"},{"number":2,"title":"Cuddle Up Wooden Cot","site":"cots.example","link":"https://cots.example/wooden-cot","price":"$129"}]'::jsonb, 1, '${key}', now() - interval '2 days', now() + interval '80 days')`
      );
      return conversation;
    };
    const cotOpened =
      /On it: opening cots\.example to take Cuddle Up Wooden Cot to the step before payment\. Nothing gets paid\./u;

    await scenario(
      "get me the second one, two days after the card, opens that pick with no model while the card is the last thing we said (C-09, SAF30)",
      async () => {
        const id = await person();
        const conversation = cotCard(id, "e2e-cot-card");
        const before = coordinatorCalls();
        await send(id, "get me the second one");
        await until(() => saidTo(id, cotOpened), "the pick opened");
        check(coordinatorCalls() === before, "a model read the yes");
        check(
          sql(
            `select count(*) from background_tasks where conversation_id = '${conversation}' and kind = 'browser' and assignment like '%cots.example/wooden-cot%'`
          ) === "1",
          "no browser job on that page"
        );
        check(
          sql(
            `select handle from errands where conversation_id = '${conversation}'`
          ) === "1",
          "the job has no errand"
        );
      }
    );

    await scenario(
      "get me the second one, after something else we said since the card, goes to the model and opens nothing by itself (SAF30)",
      async () => {
        const id = await person();
        const conversation = cotCard(id, "e2e-cot-card-later");
        // Something of ours since, which a numbered reply may now be answering instead (outside review F1).
        sql(
          `insert into conversation_messages (conversation_id, channel, direction, body, idempotency_key, status, created_at) values ('${conversation}', 'telegram', 'out', 'Two flights to Pune on Friday: 1. 7:10 am, 2. 6:45 pm.', 'proactive:e2e-since-the-card', 'sent', now() - interval '1 day')`
        );
        world.coordinator.push(
          say("Which do you mean, the cot or the flight?")
        );
        const before = coordinatorCalls();
        await send(id, "get me the second one");
        await until(
          () => saidTo(id, /Which do you mean, the cot or the flight\?/u),
          "the model's answer"
        );
        check(coordinatorCalls() > before, "no model read the reply");
        check(!saidTo(id, cotOpened), "the card's pick opened by itself");
        check(
          sql(
            `select count(*) from background_tasks where conversation_id = '${conversation}' and kind = 'browser'`
          ) === "0",
          "a browser job started from the old card"
        );
      }
    );

    // ER8 -------------------------------------------------------------------------------------------------

    await scenario(
      "keep going after a job ran out of time picks it up in the same #n",
      async () => {
        const id = await person();
        world.workers.set("slow", [hold("slow-go", say("Nothing more."))]);
        world.route = "work";
        world.coordinator.push(startJob("slow", "coworking spaces"));
        await send(id, "find coworking spaces in HSR Layout");
        await until(() => world.gates.has("slow-go"), "the worker");
        const conversation = conversationOf(id);
        sql(
          `update background_tasks set deadline_at = now() - interval '1 minute' where conversation_id = '${conversation}'`
        );
        const byWhen = Date.now() + 90_000;
        /* oxlint-disable eslint/no-await-in-loop -- Sweep and look, until it says or time is up. */
        while (
          !saidTo(id, /coworking spaces ran out of time/iu) &&
          Date.now() < byWhen
        ) {
          await sweep();
          await sleep(1000);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        check(
          saidTo(id, /coworking spaces ran out of time/iu),
          "no out-of-time line"
        );
        check(
          sql(
            `select count(*) from offers where conversation_id = '${conversation}' and action = 'keep_going' and state = 'open'`
          ) === "1",
          "no offer to keep going"
        );
        world.workers.set("slow", [hold("slow-again", say("Nothing more."))]);
        await send(id, "keep going");
        await until(
          () =>
            saidTo(
              id,
              /Picking #1 back up: coworking spaces, from where it got to\./u
            ),
          "the keep-going line"
        );
        await until(
          () => world.gates.has("slow-again"),
          "the job again",
          60_000
        );
        check(
          sql(
            `select count(*) from errands where conversation_id = '${conversation}'`
          ) === "1",
          "keeping going made a second errand"
        );
        check(
          world.seen
            .filter(({ role, job }) => role === "worker" && job === "slow")
            .some(({ body }) => body.includes("The last try stopped short")),
          "the worker was not told what the last try found"
        );
      }
    );
  } finally {
    await killServer().catch(() => undefined);
    front.closeAllConnections();
    front.close();
    await telegram.close();
    postgres.stop();
    if (results.some(({ passed }) => !passed)) {
      console.log(serverLog.join("").slice(-6000));
    }
    if (!keepTree && !builtTree) {
      rmSync(scratch, { recursive: true, force: true });
    } else {
      console.log(`the built copy stays in ${tree}`);
    }
  }
  const failed = results.filter(({ passed }) => !passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `\n${String(results.length - failed.length)} of ${String(results.length)} passed`
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
