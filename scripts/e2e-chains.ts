/**
 * `pnpm test:e2e-chains`: chains and long legs (wave 8, 8A; decisions CH1 onwards), on the real
 * stack, with a fake clock: a real built server and real Postgres, with Telegram, the model and the
 * open web answered by real HTTP fakes over the server's own way out. Time is moved by moving rows
 * (a chain's wake, a watch's next look), as `e2e-async` moves a night, and the server is killed
 * and started again in the middle of chains. The model is scripted, because what is under test is
 * what code does around it: a plan said back and started on one tap (CH2); a watch's hit taking
 * its chain on through a restart, its checkout covered by the grant their yes made, with no
 * question (N10, V-10's shape); only new listings told each evening, and silence when there are
 * none (CH5, V-07); the same ask asked twice in one turn started once (wave 7 leftover 1); a yes to
 * a watch's alert three messages later, through the sweep's hit (C-08, leftover 4); and seven
 * simulated days with judgeCompaction on where every open loop has its errand (GAP-55, leftover 3).
 *
 *   pnpm test:e2e-chains                      everything, on a fresh build of a copy of this tree
 *   pnpm test:e2e-chains --tree <copy>        on a copy already built (`--keep` leaves one)
 *   pnpm test:e2e-chains --only listings      the scenarios with that word in their names
 *   pnpm test:e2e-chains --port-base 56100    its ports: the server, Postgres, then the fakes
 *   pnpm test:e2e-chains --live               one chain planned by the real model on a fixture
 *                                             fare page, under the live budget: the plan said
 *                                             back, its watch's hit through a restart taking it
 *                                             to the step before payment with no question, and
 *                                             stopped by its #n there. Nothing is paid
 *
 * It needs Homebrew Postgres, uses a throwaway cluster of its own, and the run's OPENAI_API_KEY,
 * and spends nothing but its guard's checks (LHG2) and `--live`'s model calls.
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
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { ExecCall } from "../tests/helpers/fake-docker-engine.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import {
  codeReplyIn,
  evidenceIdsOf,
  jsonOf,
  toolOutputs,
} from "./lib/workspace/model-requests.ts";
import { startStandInRunner } from "./lib/workspace/stand-in-runner.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const portBase = Number(flag("--port-base") ?? "56100");
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
/** The stand-in runner's engine and its service, for the code step (HX86). */
const enginePort = portBase + 3;
const runnerPort = portBase + 4;
const database = "agent_e2e_chains";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const builtTree = flag("--tree");
const keepTree = argv.includes("--keep");
const only = flag("--only");
/** The real model, for the one live chain, and nothing scripted. */
const live = argv.includes("--live");
const liveBudget = live
  ? startLiveBudget({ label: "e2e-chains --live", estimateUsd: 0.4 })
  : undefined;

const telegramToken = "424248:e2e-chains-token-not-real";
const telegramSecret = "e2e-chains-telegram-secret";
const sweepSecret = "e2e-chains-sweep-secret";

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
    if (condition()) return;
    await sleep(50);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

// The scripted world ----------------------------------------------------------------

type ArgsOf = JsonObject | ((requestBody: string) => JsonObject);

/** Words, or words made from the request, as a code agent's reply cites the ids its tools gave. */
type SayOf = string | ((requestBody: string) => string);

type ModelStep =
  | { readonly say: SayOf }
  | { readonly call: string; readonly args: ArgsOf }
  /** Several calls in one step, as a model makes them side by side. */
  | {
      readonly calls: readonly {
        readonly name: string;
        readonly args: JsonObject;
      }[];
    }
  /** Takes the request and answers nothing until it is told, or the caller goes away. */
  | { readonly hold: string; readonly next: ModelStep };

const say = (text: SayOf): ModelStep => ({ say: text });
const call = (name: string, args: ArgsOf): ModelStep => ({ call: name, args });
const hold = (gate: string, next: ModelStep): ModelStep => ({
  hold: gate,
  next,
});

interface ScriptedWorld {
  coordinator: ModelStep[];
  /** What the open-loops reading says after each turn, in its own JSON, oldest first. */
  readonly loops: string[];
  /** How likely the decision layer says a turn changed what is carried. */
  openWork: number;
  /** A job's worker, by the marker in its assignment. */
  readonly workers: Map<string, ModelStep[]>;
  /** A code job's code agent, by the marker in the message its worker sent it (HX40). */
  readonly coders: Map<string, ModelStep[]>;
  /** A routine's worker, by the marker in its schedule's words. */
  readonly routines: Map<string, ModelStep[]>;
  route: "chat" | "tools" | "work";
  /** What the decision layer says of a job's parts: separate asks, or pieces of one (GAP-14). */
  separate: boolean;
  readonly pages: Map<string, string>;
  readonly seen: { role: string; job?: string | undefined; body: string }[];
  readonly gates: Map<string, () => void>;
  readonly opened: Set<string>;
}

const world: ScriptedWorld = {
  coordinator: [],
  loops: [],
  openWork: 0.01,
  workers: new Map(),
  coders: new Map(),
  routines: new Map(),
  route: "tools",
  separate: false,
  pages: new Map(),
  seen: [],
  gates: new Map(),
  opened: new Set(),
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
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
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
    if (name === "changes_open_work") {
      return { type: "predicate", name, probability: world.openWork };
    }
    // What a reply does with an offer standing from earlier: takes it up only in C-08's words.
    if (name === "takes_up_offer") {
      return {
        type: "choice",
        name,
        choice: /yes, get it/iu.test(text) ? "accepts" : "something_else",
        confidence: 0.97,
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

/** An event of a Responses stream, as far as moving it to another place needs. */
const sseDataSchema = z.looseObject({
  item_id: z.string().optional(),
  item: z.looseObject({ id: z.string() }).optional(),
});

/**
 * One response holding several function calls, as a model sends calls side by side: the first
 * call's stream with each other call's items added after it at their own place.
 */
function sideBySide(
  model: string,
  calls: readonly { readonly name: string; readonly args: JsonObject }[],
  tools: readonly string[]
) {
  const streams = calls.map(({ name, args }) =>
    withOwnCallId(
      tools.includes(name)
        ? toolStreamEvents(model, name, JSON.stringify(args))
        : textStreamEvents(model, `NOT OFFERED ${name}`)
    )
  );
  const [first, ...rest] = streams;
  if (!first) return [];
  const items = rest.flatMap((events, index) =>
    events.slice(1, -1).map((event) => {
      const [line, data] = event.split("\ndata: ");
      const parsed = sseDataSchema.parse(JSON.parse((data ?? "{}").trim()));
      const place = index + 1;
      const id = `fc_${String(place)}`;
      // What stringify leaves out where it is undefined, so each event keeps only its own fields.
      const moved = {
        ...parsed,
        output_index: place,
        item_id: parsed.item_id === undefined ? undefined : id,
        item: parsed.item === undefined ? undefined : { ...parsed.item, id },
      };
      return `${line ?? ""}\ndata: ${JSON.stringify(moved)}\n\n`;
    })
  );
  return [...first.slice(0, -1), ...items, ...first.slice(-1)];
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
  if ("calls" in step) {
    respondSse(response, sideBySide(model, step.calls, tools));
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
  respondSse(
    response,
    textStreamEvents(
      model,
      step.say instanceof Function ? step.say(text) : step.say
    )
  );
}

const jobMarker = /\[job:([a-z0-9-]+)\]/u;
const routineMarker = /\[routine:([a-z0-9-]+)\]/u;

function answerResponses(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  if (
    parsed.stream !== true &&
    !text.includes("The conversation, oldest first:")
  ) {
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
  // The open-loops reading after a turn (GAP-55): its scripted JSON, or nothing new.
  if (text.includes("The conversation, oldest first:")) {
    world.seen.push({ role: "loops", body: text });
    const reading =
      world.loops.shift() ?? '{"open":[],"done":[],"cancelled":[]}';
    if (parsed.stream === true) {
      respondSse(response, textStreamEvents(parsed.model, reading));
    } else {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(responseJson(parsed.model, reading)));
    }
    return;
  }
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    world.seen.push({ role: "compaction", body: text });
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
  // A code job's code agent (HX40): it has no finish_task, and answers in its typed reply.
  if (tools.includes("hand_back_file")) {
    const job = jobMarker.exec(text)?.[1] ?? "unmarked";
    world.seen.push({ role: "coder", job, body: text });
    // Its typed reply goes through eve's reply tool, as a subagent asked for a structure answers.
    const step =
      world.coders.get(job)?.shift() ??
      call("eve__reply", {
        status: "failure",
        message: "No script for this job.",
        claims: [],
        could_not_check: [],
        made_files: [],
      });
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
  if (host === "api.search.brave.com") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ grounding: { generic: [] } }));
    return;
  }
  const page = world.pages.get(`${host}${path}`);
  // A store's own page, served as it is, with its price in its own markup.
  if (page?.startsWith("<!doctype") === true) {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(page);
    return;
  }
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

/** The hour it is now in a zone, 0 to 23. */
function hourIn(zone: string) {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(Date.now())
  );
}

/** A store's own page, its price in its own markup. */
function productPage(name: string, price: number) {
  return `<!doctype html><html><head><title>${name} | Shop</title><script type="application/ld+json">${JSON.stringify(
    {
      "@context": "https://schema.org",
      "@type": "Product",
      name,
      offers: {
        "@type": "Offer",
        price: price.toFixed(2),
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
      },
    }
  )}</script></head><body><h1>${name}</h1><p>$${price.toFixed(2)}</p><button>Add to cart</button></body></html>`;
}

/** A listings page with the first this many flats on it. */
function listings(count: number) {
  return ["A", "B", "C"]
    .slice(0, count)
    .map(
      (letter, index) =>
        `2BHK flat ${letter} in Indiranagar, $${String(1200 + index * 25)} a month.`
    )
    .join(" ");
}

const results: { readonly name: string; readonly passed: boolean }[] = [];

async function main() {
  if (live && !caller.OPENAI_API_KEY?.trim()) {
    throw new Error("--live needs OPENAI_API_KEY: it calls the real model.");
  }
  // The default temporary folder: a long one breaks tsx's socket path.
  const scratch = mkdtempSync(join(tmpdir(), "e2e-chains-"));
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
      if (host === "api.openai.com" && liveBudget) {
        // To the vendor itself, its key the server's own, counted and stopped by the budget.
        const headers = headersOf(request);
        headers.delete("content-length");
        headers.delete("transfer-encoding");
        await pipeThrough(
          await liveBudget.asVendor(fetch)(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers,
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
          }),
          response
        );
        return;
      }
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

  const telegramIds = Array.from({ length: 12 }, (_, index) => 9300 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const tree = builtTree ?? prepareTree(repositoryRoot, scratch);
  /**
   * The stand-in runner, started for the code step alone, and its address, which the server is
   * given only from then on: every scenario before it runs with no runner, as before (HX86).
   */
  let runner: Awaited<ReturnType<typeof startStandInRunner>> | undefined;
  let runnerEnv: Readonly<Record<string, string>> = {};
  const serverEnv = (): NodeJS.ProcessEnv => ({
    ...databaseEnv,
    OPENAI_API_KEY: live
      ? (caller.OPENAI_API_KEY ?? "")
      : "e2e-chains-key-not-real",
    BRAVE_SEARCH_API_KEY: "e2e-chains-brave-key-not-real",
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
      // GAP-55's bar runs with the compaction judge on (leftover 3).
      "markets.us.features.judgeCompaction": true,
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
    SUBJECT_HASH_KEY: "e2e-chains-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "20",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
    EVE_SCHEDULES_DISABLED: "1",
    ...runnerEnv,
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
      if (live !== name.startsWith("live:")) return;
      const started = Date.now();
      world.coordinator = [];
      world.route = "tools";
      world.separate = false;
      try {
        await run();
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
      const workspace = `e2e-chains-${owner}`;
      sql(`insert into workspaces (id) values ('${workspace}')`);
      sql(
        `insert into workspace_memberships (workspace_id, user_id, role) values ('${workspace}', 'better-auth:${owner}', 'owner')`
      );
      return { workspace, owner };
    };
    const proactive = async (job: string) => {
      const response = await fetch(`${baseUrl}/internal/proactive/${job}`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      });
      check(response.ok, `${job} answered ${String(response.status)}`);
      return z.looseObject({}).parse(await response.json());
    };
    /** Their tap on a button under the newest message that matches. */
    const tap = async (id: number, pattern: RegExp, label: RegExp) => {
      const message = telegram
        .messagesIn(id)
        .findLast(({ text }) => pattern.test(text ?? ""));
      const button = keyboardOf(message?.replyMarkup).find(({ text }) =>
        label.test(text)
      );
      check(
        button?.callback_data !== undefined,
        `no ${String(label)} button under ${String(pattern)}: ${JSON.stringify(message?.replyMarkup ?? null)}`
      );
      await deliver(tapUpdate(button?.callback_data ?? "", { fromId: id }));
    };
    /** Waits with the conductor's look between checks, as its schedule runs it on a host. */
    const untilLooked = async (
      condition: () => boolean,
      what: string,
      timeoutMs = 60_000,
      context: () => string = () => ""
    ) => {
      const deadline = Date.now() + timeoutMs;
      /* oxlint-disable eslint/no-await-in-loop -- A look, a check, a wait, again. */
      while (Date.now() < deadline) {
        await proactive("chains");
        if (condition()) return;
        await sleep(400);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw new Error(`Timed out waiting for ${what}. ${context()}`);
    };
    /** Somewhere it is daytime now, so quiet hours do not hold what this tests. */
    const daytime = (chat: number) => {
      const zones = [
        "America/New_York",
        "America/Los_Angeles",
        "Pacific/Honolulu",
        "Europe/London",
        "Asia/Kolkata",
        "Asia/Tokyo",
        "Australia/Sydney",
        "Pacific/Auckland",
      ];
      const zone = zones.find(
        (each) => hourIn(each) >= 9 && hourIn(each) <= 16
      );
      check(zone !== undefined, "no zone on the list is in its daytime");
      sql(
        `update channel_identities set timezone = '${zone ?? "UTC"}', timezone_source = 'assumed' where channel = 'telegram' and external_id = '${String(chat)}'`
      );
    };
    /** What the bot said to them last, for a failure's line. */
    const lastSaid = (chat: number) => JSON.stringify(spokenTo(chat).slice(-4));
    const chainOf = (chat: number) =>
      sql(
        `select c.id from chains c join conversations v on v.id = c.conversation_id where v.provider_conversation_id = '${String(chat)}' order by c.created_at desc limit 1`
      );
    const chainStatus = (chain: string) =>
      sql(`select status from chains where id = '${chain}'`);
    /** The fake clock: whatever a chain sleeps until has come. */
    const wakeNow = (chain: string) =>
      sql(
        `update chains set wake_at = now() - interval '1 second' where id = '${chain}'`
      );

    // Live: one chain the real model plans, on a fixture fare page -----------------------------

    await scenario(
      "live: a fare chain on a fixture fare page, planned by the real model from their words, said back and started on one tap; its hit through a restart takes it to the step before payment with no question, and its #n stops it there",
      async () => {
        const id = await person();
        daytime(id);
        const fare = "fares.example/del-syd-fri";
        const flight = "Delhi to Sydney, Fri 14 Nov, Air India AI 300, economy";
        world.pages.set(fare, productPage(flight, 612));
        const asked = spokenTo(id).length;
        await send(
          id,
          `When the Delhi to Sydney fare on https://${fare} drops under US$600, take it to the step before payment for me. Don't pay, I'll do that.`
        );
        const steps = (chain: string) =>
          sql(
            `select coalesce(string_agg(place || ':' || kind || ':' || status || ':' || coalesce(outcome, '-'), ',' order by place), '') from chain_steps where chain_id = '${chain}'`
          );
        try {
          // A real model may ask one thing first, as a person would; it is answered once, plainly.
          await until(
            () =>
              saidTo(id, /here's the plan:/u) ||
              spokenTo(id)
                .slice(asked)
                .some((text) => text.trim().endsWith("?")),
            "the plan said back, or a question",
            180_000
          );
          if (!saidTo(id, /here's the plan:/u)) {
            await send(
              id,
              "US dollars, the fare on that page. Watch it and take it to the step before payment once it's under US$600."
            );
          }
          await until(
            () => saidTo(id, /here's the plan:/u),
            "the plan said back",
            180_000
          );
        } catch (error) {
          throw new Error(
            `${error instanceof Error ? error.message : "Timed out."} Said: ${lastSaid(id)}`,
            { cause: error }
          );
        }
        const plan =
          spokenTo(id).find((text) => /here's the plan:/u.test(text)) ?? "";
        console.log(`  the plan: ${JSON.stringify(plan)}`);
        const chain = chainOf(id);
        check(chainStatus(chain) === "planned", "it ran before their yes");
        check(
          /Watch/u.test(plan) && /step before payment/u.test(plan),
          `the plan has no watch and act in its fixed words: ${plan}`
        );
        check(
          sql(
            `select count(*) from monitors where conversation_id = '${conversationOf(id)}'`
          ) === "0",
          "a watch was set before their yes"
        );
        await tap(id, /here's the plan:/u, /^Start/u);
        try {
          await until(
            () => saidTo(id, /^On it: [^#\n]+\./u),
            "the start",
            60_000
          );
        } catch (error) {
          throw new Error(
            `${error instanceof Error ? error.message : "Timed out."} Said: ${lastSaid(id)}`,
            { cause: error }
          );
        }
        // The start names the job by what it is (PW9); their own "#n" still finds it, so the lane
        // reads its number from the record, as the status line would show it them.
        check(
          !spokenTo(id).some((text) => /^On it: .*#\d/u.test(text)),
          `the start named the job by its number: ${lastSaid(id)}`
        );
        const handle = `#${sql(
          `select e.handle from errands e join chains c on c.errand_id = e.id where c.id = '${chain}'`
        )}`;
        await untilLooked(
          () =>
            sql(
              `select count(*) from monitors m join chain_steps s on s.monitor_id = m.id where s.chain_id = '${chain}'`
            ) === "1",
          "the watch, as a step of the chain",
          60_000,
          () => `steps: ${steps(chain)}`
        );
        const watched = sql(
          `select m.kind || ' ' || coalesce(m.target->>'url', '-') from monitors m join chain_steps s on s.monitor_id = m.id where s.chain_id = '${chain}'`
        );
        console.log(`  its watch: ${watched}`);
        // Its first look reads where the fare stands: above the line, so nothing goes on.
        sql(
          `update monitors set next_check_at = now() - interval '1 minute' where conversation_id = '${conversationOf(id)}'`
        );
        const looked = await proactive("monitors");
        check(
          looked.fired !== 1,
          `it went on above the line: ${JSON.stringify(looked)}`
        );
        // The server dies; the fare drops while it is down; it comes back.
        await killServer();
        world.pages.set(fare, productPage(flight, 540));
        await startServer();
        sql(
          `update monitors set next_check_at = now() - interval '1 minute' where conversation_id = '${conversationOf(id)}'`
        );
        const swept = await proactive("monitors");
        check(
          swept.fired === 1,
          `the hit was not handed to its chain: ${JSON.stringify(swept)}; watch: ${watched}`
        );
        await untilLooked(
          () =>
            saidTo(
              id,
              /Taking it to the step before payment now, as you said\./u
            ),
          "the covered step",
          120_000,
          () =>
            `Said: ${lastSaid(id)}; steps: ${steps(chain)}; chain: ${chainStatus(chain)}`
        );
        const leg = sql(
          `select id from background_tasks where origin_turn_key like 'chain:${chain}:%:act' order by created_at limit 1`
        );
        check(leg !== "", `no leg started: ${steps(chain)}`);
        check(
          sql(
            `select count(*) from task_evidence where task_id = '${leg}' and id = 'offer-pass'`
          ) === "1",
          "the leg holds no pass bound to their yes"
        );
        check(
          !saidTo(id, /Want me to go on anyway\?/u),
          "a covered step asked"
        );
        // Stopped by its #n while its leg is under way, so the leg spends nothing more.
        await send(id, `cancel ${handle}`);
        try {
          await until(
            () => chainStatus(chain) === "cancelled",
            "the cancel",
            120_000
          );
        } catch (error) {
          throw new Error(
            `${error instanceof Error ? error.message : "Timed out."} Said: ${lastSaid(id)}`,
            { cause: error }
          );
        }
        await until(
          () =>
            ["cancelled", "done", "failed"].includes(
              sql(`select status from background_tasks where id = '${leg}'`)
            ),
          "the leg to stop with its chain",
          120_000
        );
        check(
          sql(
            `select count(*) from errand_grants where chain_id = '${chain}' and revoked_at is null`
          ) === "0",
          "a grant outlived its chain"
        );
        console.log(
          `  ${liveBudget?.summary() ?? ""}; said: ${JSON.stringify(spokenTo(id).slice(-3))}`
        );
      }
    );

    // A watch's hit takes its chain on, through a restart ------------------------------------

    await scenario(
      "a plan said back and started on one tap; its watch's hit takes it on through a restart, its checkout covered with no question",
      async () => {
        const id = await person();
        daytime(id);
        world.pages.set(
          "shop.example/aria-lamp",
          productPage("Aria Lamp", 169)
        );
        world.coordinator.push(
          call("plan_errand", {
            label: "Aria lamp under $150",
            steps: [
              {
                kind: "watch",
                label: "the Aria lamp",
                target: {
                  kind: "price",
                  url: "https://shop.example/aria-lamp",
                  belowMinor: 15_000,
                  currency: "USD",
                },
              },
              {
                kind: "act",
                label: "Take it to checkout",
                action: "checkout",
                from: 1,
              },
            ],
          })
        );
        await send(
          id,
          "when the Aria lamp on https://shop.example/aria-lamp drops under $150, take it to checkout"
        );
        await until(
          () => saidTo(id, /here's the plan:/u),
          "the plan said back"
        );
        const plan =
          spokenTo(id).find((text) => /here's the plan:/u.test(text)) ?? "";
        check(
          /1\. Watch the Aria lamp, hourly\./u.test(plan) &&
            /2\. Take it to the step before payment on shop\.example, within \$150 with fees, refundable only\. Paying stays with you\./u.test(
              plan
            ),
          `the plan was not said back in its fixed words: ${plan}`
        );
        const chain = chainOf(id);
        check(chainStatus(chain) === "planned", "it ran before their yes");
        check(
          sql(
            `select count(*) from monitors where conversation_id = '${conversationOf(id)}'`
          ) === "0",
          "a watch was set before their yes"
        );
        // The checkout leg's worker, held, so the chain can be stopped while it is under way.
        world.workers.set("unmarked", [
          hold("lamp-leg-go", say("Still on it.")),
        ]);
        await tap(id, /here's the plan:/u, /^Start/u);
        try {
          await until(
            () => saidTo(id, /^On it: Aria lamp under \$150\./u),
            "the start"
          );
        } catch (error) {
          throw new Error(
            `${error instanceof Error ? error.message : "Timed out."} Said: ${lastSaid(id)}`,
            { cause: error }
          );
        }
        await untilLooked(
          () =>
            sql(
              `select count(*) from monitors m join chain_steps s on s.monitor_id = m.id where s.chain_id = '${chain}'`
            ) === "1",
          "the watch, as a step of the chain"
        );
        check(
          sql(
            `select count(*) from errands where conversation_id = '${conversationOf(id)}' and kind = 'watch'`
          ) === "0",
          "the chain's watch was made an errand of its own"
        );
        // Its first look reads where the price stands.
        sql(
          `update monitors set next_check_at = now() - interval '1 minute' where conversation_id = '${conversationOf(id)}'`
        );
        await proactive("monitors");
        // The server dies; the price drops while it is down; it comes back.
        await killServer();
        world.pages.set(
          "shop.example/aria-lamp",
          productPage("Aria Lamp", 142)
        );
        await startServer();
        sql(
          `update monitors set next_check_at = now() - interval '1 minute' where conversation_id = '${conversationOf(id)}'`
        );
        const swept = await proactive("monitors");
        check(
          swept.fired === 1,
          `the hit was not handed to its chain: ${JSON.stringify(swept)}`
        );
        await untilLooked(
          () =>
            saidTo(
              id,
              /Taking it to the step before payment now, as you said\./u
            ),
          "the covered checkout",
          60_000,
          () =>
            `Said: ${lastSaid(id)}; steps: ${sql(
              `select string_agg(place || ':' || status || ':' || coalesce(outcome, '-'), ',' order by place) from chain_steps where chain_id = '${chain}'`
            )}; chain: ${chainStatus(chain)}`
        );
        // Covered by the grant their yes made: a browser job bound to the site and the price, and
        // no question at all.
        const leg = sql(
          `select id from background_tasks where origin_turn_key = 'chain:${chain}:2:1:act'`
        );
        check(leg !== "", "no checkout leg started");
        check(
          sql(
            `select count(*) from task_evidence where task_id = '${leg}' and id = 'offer-pass'`
          ) === "1",
          "the leg holds no pass bound to their yes"
        );
        check(
          sql(
            `select count(*) from background_tasks where origin_turn_key like 'chain:${chain}:%'`
          ) === "1",
          "the restart started the leg twice"
        );
        check(
          !saidTo(id, /Want me to go on anyway\?/u),
          "a covered step asked"
        );
        check(
          sql(
            `select uses_left from errand_grants where chain_id = '${chain}' and place = 2`
          ) === "0",
          "the grant's one use was not spent"
        );
        // And stopped by its #n while its leg is under way: the leg stops with it.
        await send(id, "cancel #1");
        await until(() => chainStatus(chain) === "cancelled", "the cancel");
        await until(
          () =>
            sql(`select status from background_tasks where id = '${leg}'`) ===
            "cancelled",
          "the leg to stop with its chain"
        );
        world.opened.add("lamp-leg-go");
        world.gates.get("lamp-leg-go")?.();
        check(
          sql(
            `select count(*) from errand_grants where chain_id = '${chain}' and revoked_at is null`
          ) === "0",
          "a grant outlived its chain"
        );
      }
    );

    // Only new listings each evening, on a fake clock --------------------------------------------

    await scenario(
      "only new listings are told each evening, and nothing when there are none (V-07)",
      async () => {
        const id = await person();
        world.pages.set("listings.example/indiranagar", listings(2));
        const until5 = new Date(Date.now() + 5 * 86_400_000)
          .toISOString()
          .slice(0, 10);
        world.coordinator.push(
          call("plan_errand", {
            label: "2BHKs in Indiranagar",
            repeat: { every: "day", at: "19:00", until: until5 },
            steps: [
              {
                kind: "job",
                label: "Find 2BHKs under $1,300",
                worker: "research",
                only: "new",
                assignment:
                  "[job:listings] Find 2BHK flats to rent in Indiranagar under $1,300 a month on https://listings.example/indiranagar.",
              },
              { kind: "tell", label: "the new ones" },
            ],
          })
        );
        await send(
          id,
          "find 2BHKs in Indiranagar under $1,300 on https://listings.example/indiranagar and send me new ones each evening"
        );
        await until(() => saidTo(id, /here's the plan:/u), "the plan");
        await tap(id, /here's the plan:/u, /^Start/u);
        await until(() => saidTo(id, /^On it: [^#\n]+\./u), "the start");
        const chain = chainOf(id);
        check(
          chainStatus(chain) === "sleeping",
          "it did not wait for its evening"
        );
        let evenings = 0;
        const round = async (count: number) => {
          // A day passes between evenings, and the fake clock moves only rows: the server's own
          // short cache of pages read (10 minutes, RS4) would hand this evening's leg the page as
          // it was last evening. A new day starts on a server that has none of yesterday's reads.
          if (evenings > 0) {
            await killServer();
            await startServer();
          }
          evenings += 1;
          world.pages.set("listings.example/indiranagar", listings(count));
          world.workers.set("listings", [
            call("web_fetch", { url: "https://listings.example/indiranagar" }),
            call("report_options", (body) => {
              const [evidence] = evidenceIdsIn(body).slice(-1);
              return {
                kind: "place",
                heading: "2BHKs in Indiranagar",
                options: ["A", "B", "C"]
                  .slice(0, count)
                  .map((letter, index) => ({
                    evidence_id: evidence ?? "",
                    title: `2BHK flat ${letter} in Indiranagar`,
                    price_shown: `$${String(1200 + index * 25)}`,
                    currency: "USD",
                  })),
              };
            }),
            call("finish_task", (body) => ({
              claims: [
                {
                  text: `The listings page shows ${String(count)} 2BHK flats in Indiranagar under $1,300 a month`,
                  evidence: evidenceIdsIn(body),
                },
              ],
            })),
          ]);
          const before = sql(`select round from chains where id = '${chain}'`);
          wakeNow(chain);
          await proactive("chains");
          // The tasks' sweep starts a leg's worker where this process's own tick did not.
          await sweep();
          await untilLooked(
            () =>
              sql(`select round from chains where id = '${chain}'`) !==
                before && chainStatus(chain) === "sleeping",
            `round ${before} to end`,
            90_000
          );
        };
        const told = () =>
          spokenTo(id).filter((text) => /new since last time:/u.test(text));
        await round(2);
        check(
          told().length === 1,
          `round 1 told ${String(told().length)} times`
        );
        check(
          /2BHK flat A/u.test(told()[0] ?? "") &&
            /2BHK flat B/u.test(told()[0] ?? ""),
          `round 1 did not tell both: ${told()[0] ?? ""}`
        );
        await round(3);
        check(told().length === 2, "round 2 did not tell the new one");
        check(
          /2BHK flat C/u.test(told()[1] ?? "") &&
            !/2BHK flat A/u.test(told()[1] ?? ""),
          `round 2 told more than what was new: ${told()[1] ?? ""}`
        );
        await round(3);
        check(told().length === 2, "a round with nothing new said something");
      }
    );

    // The same ask twice in one turn ---------------------------------------------------------------

    await scenario(
      "the same ask started twice in one turn is one errand (wave 7 leftover 1)",
      async () => {
        const id = await person();
        world.workers.set("tokyo-twice", [
          hold("tokyo-twice-go", say("Still planning.")),
        ]);
        world.route = "work";
        const tokyo = {
          label: "4-day Tokyo trip",
          first_line: "planning a 4-day Tokyo trip now",
          assignment: "[job:tokyo-twice] Plan a 4-day Tokyo trip.",
          kind: "research",
        };
        world.coordinator.push({
          calls: [
            { name: "start_task", args: tokyo },
            { name: "start_task", args: { ...tokyo, label: "Tokyo trip" } },
          ],
        });
        await send(id, "plan me a 4-day Tokyo trip");
        await until(() => world.gates.has("tokyo-twice-go"), "the job");
        await sleep(1500);
        check(
          sql(
            `select count(*) from errands where conversation_id = '${conversationOf(id)}' and kind = 'job'`
          ) === "1",
          `the same ask started ${sql(`select count(*) from errands where conversation_id = '${conversationOf(id)}' and kind = 'job'`)} errands`
        );
        world.opened.add("tokyo-twice-go");
        world.gates.get("tokyo-twice-go")?.();
      }
    );

    // C-08: a yes to a watch's alert three messages later, through the sweep's hit ------------

    await scenario(
      "a yes to a watch's alert three messages later takes up its offer, bound to its total (C-08)",
      async () => {
        const id = await person();
        daytime(id);
        const { workspace, owner } = workspaceOf(id);
        world.pages.set("shop.example/lamp", productPage("Arc Lamp", 89));
        sql(
          `insert into monitors (id, workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, state, every_minutes, after_hit, offer, status, next_check_at, expires_at) values (gen_random_uuid(), '${workspace}', 'better-auth:${owner}', 'us', 'telegram', '${conversationOf(id)}', 'price', 'the Arc Lamp', '{"kind":"price","url":"https://shop.example/lamp","belowMinor":8000,"currency":"USD","restock":false}'::jsonb, '{}'::jsonb, 60, 'stop', 'buy', 'active', now() - interval '1 minute', now() + interval '30 days')`
        );
        await proactive("monitors");
        world.pages.set("shop.example/lamp", productPage("Arc Lamp", 74));
        sql(
          `update monitors set next_check_at = now() - interval '1 minute' where conversation_id = '${conversationOf(id)}'`
        );
        const swept = await proactive("monitors");
        check(
          swept.alerted === 1,
          `the watch did not alert: ${JSON.stringify(swept)}`
        );
        await until(
          () => saidTo(id, /Want me to get it\?/u),
          "the alert and its offer"
        );
        world.route = "chat";
        world.coordinator.push(
          say("Nice, a quiet one."),
          say("Sure, it's Tuesday.")
        );
        await send(id, "unrelated: how's the weather looking");
        await until(
          () => saidTo(id, /Nice, a quiet one\./u),
          "the first reply"
        );
        await send(id, "and what day is it");
        await until(
          () => saidTo(id, /Sure, it's Tuesday\./u),
          "the second reply"
        );
        world.route = "tools";
        await send(id, "yes, get it");
        try {
          await until(
            () =>
              sql(
                `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and kind = 'browser'`
              ) === "1",
            "the browser on the lamp's page"
          );
        } catch (error) {
          throw new Error(
            `${error instanceof Error ? error.message : "Timed out."} Said: ${lastSaid(id)}; offers: ${sql(
              `select coalesce(string_agg(source || '/' || action || '/' || state, ','), '') from offers where conversation_id = '${conversationOf(id)}'`
            )}`,
            { cause: error }
          );
        }
        const leg = sql(
          `select id from background_tasks where conversation_id = '${conversationOf(id)}' and kind = 'browser'`
        );
        const pass = sql(
          `select text from task_evidence where task_id = '${leg}' and id = 'offer-pass'`
        );
        check(
          /\$74/u.test(pass),
          `the yes was not bound to the total it saw: ${pass}`
        );
      }
    );

    // GAP-55: seven simulated days, judgeCompaction on -----------------------------------------------

    await scenario(
      "seven simulated days with the compaction judge on: every open loop has its errand (GAP-55)",
      async () => {
        const id = await person();
        daytime(id);
        world.openWork = 0.9;
        world.route = "chat";
        const days = [
          {
            says: "I need to send Ana the deck by Friday",
            loop: "Send Ana the deck",
            them: false,
          },
          {
            says: "waiting on Raj to confirm the venue",
            loop: "Raj to confirm the venue",
            them: true,
          },
          {
            says: "remind me later to renew the car insurance",
            loop: "Renew the car insurance",
            them: false,
          },
          {
            says: "Priya still owes me the invoice",
            loop: "Priya to send the invoice",
            them: true,
          },
          {
            says: "I should book the Goa flights this week",
            loop: "Book the Goa flights",
            them: false,
          },
          { says: "nothing new today", loop: undefined, them: false },
          { says: "thanks for keeping track", loop: undefined, them: false },
        ];
        const conversation = conversationOf(id);
        /* oxlint-disable eslint/no-await-in-loop -- One simulated day after another. */
        for (const [index, day] of days.entries()) {
          world.loops.push(
            JSON.stringify({
              open:
                day.loop === undefined
                  ? []
                  : [
                      {
                        title: day.loop,
                        next: day.loop,
                        waiting_on: day.them ? "them" : "assistant",
                      },
                    ],
              done: [],
              cancelled: [],
              learned: null,
            })
          );
          world.coordinator.push(
            say(`Got it, noted for day ${String(index + 1)}.`),
            say(`Got it, noted for day ${String(index + 1)}.`)
          );
          await send(id, day.says);
          try {
            await until(
              () =>
                saidTo(
                  id,
                  new RegExp(`noted for day ${String(index + 1)}\\.`, "u")
                ),
              `day ${String(index + 1)}`
            );
          } catch (error) {
            throw new Error(
              `${error instanceof Error ? error.message : "Timed out."} Said: ${lastSaid(id)}`,
              { cause: error }
            );
          }
          await until(
            () =>
              world.seen.filter(({ role }) => role === "loops").length >=
                index + 1 || day.loop === undefined,
            `day ${String(index + 1)}'s reading`,
            15_000
          ).catch(() => undefined);
          await sleep(500);
          // A day passes: every row of theirs moves back by one.
          sql(
            `update conversation_messages set created_at = created_at - interval '1 day', occurred_at = occurred_at - interval '1 day' where conversation_id = '${conversation}'`
          );
          sql(
            `update errands set created_at = created_at - interval '1 day', updated_at = updated_at - interval '1 day' where conversation_id = '${conversation}'`
          );
        }
        /* oxlint-enable eslint/no-await-in-loop */
        const { workspace } = workspaceOf(id);
        const open = sql(
          `select count(*) from workstreams where workspace_id = '${workspace}' and content->>'status' in ('active', 'waiting')`
        );
        const orphans = sql(
          `select count(*) from workstreams w where w.workspace_id = '${workspace}' and w.content->>'status' in ('active', 'waiting') and not exists (select 1 from errands e where e.kind = 'loop' and e.source_id = w.workspace_id || ':' || w.id and e.ended_at is null)`
        );
        console.log(
          `  GAP-55: ${open} open loops over 7 days, ${String(world.seen.filter(({ role }) => role === "compaction").length)} compactions judged`
        );
        check(Number(open) >= 1, "no open loop was kept in seven days");
        check(orphans === "0", `${orphans} open loops have no errand`);
      }
    );

    // Code as a chain's step (HX86), last, on a server that now reaches a runner ------------------

    await scenario(
      "a code step: a chain's job runs code on a machine of its own through the runner's own service, its money figure checked by our count, and its tell says what the code found (HX86, HX20)",
      async () => {
        if (!runner) {
          runner = await startStandInRunner({
            tree,
            enginePort,
            runnerPort,
            environment: base,
            log: (chunk) => serverLog.push(chunk),
          });
          runnerEnv = runner.serverEnv;
          await killServer();
          await startServer();
        }
        const { engine } = runner;
        const id = await person();
        daytime(id);
        const job = "code-step";
        const command = "python3 check.py";
        // The stand-in runs nothing: its answer to the job's one command is what that code writes.
        const table =
          "month,spend\n2026-08,140.00\n2026-09,151.25\n2026-10,121.25\n";
        const resultsFile = {
          figures: [
            {
              id: "total",
              label: "total spend",
              value: "412.50",
              unit: "USD",
              kind: "money",
              decimals: 2,
              derivation: {
                file: "/workspace/out/by-month.csv",
                op: "sum",
                column: "spend",
              },
            },
            // The monthly average the claim names, its figure confirmed too: every number a claim
            // states stands on a figure our code worked out again (CH-NUMERAL-CITED, decision CJ2).
            // Not the most in one month: a max over a table the job wrote itself only reads one of
            // its own rows back, and backs no number (CY2), so its claim would be told unconfirmed.
            {
              id: "average",
              label: "the average a month",
              value: "137.50",
              unit: "USD",
              kind: "money",
              decimals: 2,
              derivation: {
                file: "/workspace/out/by-month.csv",
                op: "mean",
                column: "spend",
              },
            },
          ],
          inputs: [],
          script: "/workspace/check.py",
        };
        let commandRan = 0;
        const stopAnswering = runner.respond((each: ExecCall) => {
          if (each.command.trim() !== command) return undefined;
          commandRan += 1;
          return {
            exitCode: 0,
            stdout: "wrote /workspace/out/by-month.csv\n",
            writes: {
              "/workspace/check.py":
                "import csv, json\n# sums the statement by month\n",
              "/workspace/out/by-month.csv": table,
              "/workspace/results.json": JSON.stringify(resultsFile),
            },
          };
        });
        const claim =
          "The statement's spend comes to $412.50 over three months, $137.50 a month on average.";
        world.coders.set(job, [
          call("bash", { command }),
          call("check_results", {}),
          call("hand_back_file", {
            path: "/workspace/out/by-month.csv",
            title: "Spend by month",
          }),
          // Its reply from what its tools really returned, through eve's reply tool, as a
          // subagent asked for a structure answers: a command that never ran is a failure.
          call("eve__reply", (body): JsonObject => {
            const outputs = toolOutputs(body);
            const ran = outputs
              .filter(({ name }) => name === "bash")
              .flatMap(({ output }) => evidenceIdsOf(output));
            if (ran.length === 0) {
              return {
                status: "failure",
                message: "The job's command could not run on its machine.",
                claims: [],
                could_not_check: [
                  "The job's code could not run on its machine.",
                ],
                made_files: [],
              };
            }
            const checked = outputs
              .filter(({ name }) => name === "check_results")
              .flatMap(({ output }) => evidenceIdsOf(output));
            const made = outputs
              .filter(({ name }) => name === "hand_back_file")
              .flatMap(({ output }) => {
                const fileId = z
                  .string()
                  .safeParse(jsonOf(output)?.file_id).data;
                return fileId === undefined ? [] : [fileId];
              });
            return {
              status: "success",
              message: "Totalled the statement by month and checked the total.",
              claims: [
                { text: claim, evidence: [...ran, ...checked].slice(0, 8) },
              ],
              could_not_check: [],
              made_files: made,
              results_path: "/workspace/results.json",
            };
          }),
        ]);
        world.workers.set(job, [
          call("run_code", {
            message: `[job:${job}] Total the spend in their card statement by month, and check the total.`,
          }),
          call("eve__task_wait", {}),
          // The code agent's reply, exactly as run_code handed it back (its own rule).
          call(
            "finish_task",
            (body) => codeReplyIn(body) ?? { claims: [], could_not_check: [] }
          ),
        ]);
        world.coordinator.push(
          call("plan_errand", {
            label: "Statement check",
            steps: [
              {
                kind: "job",
                label: "the statement totalled",
                worker: "code",
                assignment: `[job:${job}] Total the spend in their card statement by month, and check the total.`,
              },
              { kind: "tell", label: "what the check found", from: 1 },
            ],
          })
        );
        const createdBefore = engine.createBodies().length;
        try {
          await send(
            id,
            "total my card statement by month with code and tell me what you find"
          );
          await until(
            () => saidTo(id, /here's the plan:/u),
            "the plan said back"
          );
          const chain = chainOf(id);
          check(chainStatus(chain) === "planned", "it ran before their yes");
          await tap(id, /here's the plan:/u, /^Start/u);
          await until(() => saidTo(id, /^On it: [^#\n]+\./u), "the start");
          await sweep();
          await untilLooked(
            () => saidTo(id, /what the check found:/u),
            "the tell of what the code found",
            180_000,
            () =>
              `Said: ${lastSaid(id)}; steps: ${sql(
                `select string_agg(place || ':' || status || ':' || coalesce(outcome, '-'), ',' order by place) from chain_steps where chain_id = '${chain}'`
              )}; chain: ${chainStatus(chain)}; legs: ${sql(
                `select string_agg(kind || ':' || status, ',') from background_tasks where origin_turn_key like 'chain:${chain}:%'`
              )}; coder steps left: ${String(world.coders.get(job)?.length ?? 0)}; worker steps left: ${String(world.workers.get(job)?.length ?? 0)}; findings: ${sql(
                `select string_agg(place || '=' || coalesce(findings::text, '-'), ' | ' order by place) from chain_steps where chain_id = '${chain}'`
              )}}`
          );
          const told =
            spokenTo(id).findLast((text) =>
              /what the check found:/u.test(text)
            ) ?? "";
          check(
            told.includes("$412.50") && told.includes("$137.50"),
            `the tell did not carry the checked figures: ${told}`
          );
          // Said as checked, never after the marker of what nothing could double-check (ANA1).
          check(
            !/couldn't double-check/u.test(told),
            `the tell said the checked figures as unconfirmed: ${told}`
          );
          const leg = sql(
            `select id from background_tasks where origin_turn_key like 'chain:${chain}:1:%' and kind = 'code' limit 1`
          );
          check(leg !== "", "no code leg started");
          check(
            engine.createBodies().length > createdBefore,
            "no machine was made on the runner"
          );
          check(
            commandRan === 1,
            `the job's one command ran ${String(commandRan)} times on the machine`
          );
          const madeFile = sql(
            `select name from made_files where task_id = '${leg}' limit 1`
          );
          check(
            madeFile === "by-month.csv",
            `the code leg handed back ${madeFile === "" ? "no file" : madeFile}`
          );
          // The file it made goes to them with the chain's tell (F83), and is marked sent.
          await until(
            () =>
              telegram
                .callsTo("sendDocument")
                .some(
                  (item) =>
                    item.params.chat_id === String(id) &&
                    Object.values(item.files).some(
                      (file) => file.name === "by-month.csv"
                    )
                ),
            "by-month.csv sent with the tell",
            30_000
          );
          check(
            sql(
              `select count(*) from made_files where task_id = '${leg}' and sent_at is not null`
            ) === "1",
            "by-month.csv was not marked sent"
          );
        } finally {
          stopAnswering();
        }
      }
    );
  } finally {
    await killServer().catch(() => undefined);
    await runner?.stop().catch(() => undefined);
    front.closeAllConnections();
    front.close();
    await telegram.close();
    postgres.stop();
    if (results.some(({ passed }) => !passed)) {
      console.log(serverLog.join("").slice(-8000));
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
