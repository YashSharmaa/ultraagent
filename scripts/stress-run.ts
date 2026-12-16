/**
 * `pnpm stress:run --users 2 --minutes 20`: a rehearsal before the founders hammer it (decision
 * ST3). Made-up people write to a real built server over the simulator channel, each a made-up
 * line at a time with a pause between, while each also drives a browser through the real browser
 * service and its supervisor, as an agent copy would. It samples CPU and memory of everything it
 * started every 5 seconds, the browser supervisor's counts, and the database's size before and
 * after, then prints `pnpm stress:report` for the window. Nothing it writes holds content.
 *
 *   pnpm stress:run --users 2 --minutes 20          on made-up model answers: costs nothing
 *   pnpm stress:run --users 2 --minutes 3 --live    real OpenAI and TypeSafe through the live
 *                                                   budget (scripts/lib/live-budget), made-up words
 *   --gap 25          seconds between one person's messages, on average
 *   --browser-cap 432 megabytes one browser may hold before the supervisor kills it
 *   --no-browsers     no browser soak
 *   --tree <dir>      on a copy already built there, from an earlier run's --keep
 *   --keep            leave the scratch folder (the tree, the logs, samples.jsonl)
 *   --out <file>      the report as JSON too
 *   --port-base <n>   its ports from n (the server n, Postgres n + 1, the front, the browser)
 *
 *   pnpm stress:run --mix battery --users 6 --minutes 10
 *                     each made-up person runs a battery lane on scripted model answers: chat,
 *                     a job that reads the made-up shop and sends its result, and a page shown
 *                     through the server's own browser gate, in turn (decision LS11)
 *   pnpm stress:run --soak
 *                     the beta gate's soak: 20 people on the battery for 30 minutes, the server's
 *                     schedules on (alerts, sweeps, rollups), a vendor outage and a refused
 *                     account injected on purpose, the browser pool at its default of 2 with one
 *                     browser held the whole run, as a job waiting an hour on a yes holds it
 *                     (BA-HOLD-TIMEOUT). It reports lost results, a verdict on every page from the
 *                     verdict column, refused browser work by class, the cold cache, and speed
 *                     as certificates (BG4-L)
 *   --faults vendor_outage,account_refused   the faults to inject (the soak's two by default)
 *   --browser-pool 2  browsers the service may hold at once (BROWSER_MAX_OPEN)
 *   --held-browser    hold one browser for the whole run, as a job waiting on a yes would
 *   --compose         print the stress-only compose override for a droplet, and stop: the
 *                     containers run on a host with Docker (`compose.stress.yaml`; LD-08 to LD-11)
 *   --stack           against a stack already running in containers, compose's own on a Linux
 *                     host (`scripts/local-host.sh`, decision HS7): it starts, builds and migrates
 *                     nothing, writes through the ingress, reads the stack's own database, looks
 *                     through the stack's browser service, and serves its made-up vendors on the
 *                     stack's network. `deploy/local-host/compose.local.yaml` names each of them
 *   --conversation    with --stack: one made-up person through every kind of turn, each checked
 *                     on the stack's own records: a reply, a job and its result, a page read by a
 *                     Chromium in the stack's browser service, "forget everything about me", and,
 *                     where the stack has a runner, a code machine claimed through its compute
 *                     service
 *
 * Its ports are its own (46700 to 46709) and its Postgres is a throwaway cluster on 46701, so it
 * runs beside the phone test and any other script. Every run has its own `LOCAL_STATE_DIR` in
 * its scratch folder. Docker is not needed: the limits in compose.yaml are not applied here, and
 * the report says what they would be.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, generateKeyPairSync, randomUUID } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { z } from "zod";
import { quick } from "../core/turn/questions.ts";
import type { BrowserPort } from "../core/ports/browser.ts";
import {
  browserPodClient,
  hostProcessTable,
} from "../compose/browser-service.ts";
import type { JsonObject } from "../core/control-plane/types.ts";
import type { ComputePort } from "../core/ports/compute.ts";
import { computePodClient } from "../compose/compute-service.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import { startFakeTypesafe } from "../tests/helpers/fake-typesafe.ts";
import type {
  FakeQuestion,
  FakeSystemOneCall,
} from "../tests/helpers/fake-typesafe.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { startLocalPostgres } from "./local-postgres.ts";
import { buildHeap, migrationForTheTree } from "./lib/scratch-tree.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { SimulatorClient } from "./simulator/client.ts";
import type { ClientEvent } from "./simulator/client.ts";
import { hostProfiles, planLimits } from "./stress/limits.ts";
import {
  buildReport,
  databaseSize,
  formatReport,
  parseSamples,
  readSpeedPoints,
  readTelemetry,
  speedCertificates,
} from "./stress/report.ts";
import type { Sample, SoakReading } from "./stress/report.ts";
import { createSampler } from "./stress/sampler.ts";
import type { GroupSample } from "./stress/sampler.ts";
import {
  canonicalPrompt,
  coldCacheLines,
  promptBlocks,
  promptCache,
} from "./stress/cache.ts";
import type { PromptCall } from "./stress/cache.ts";
import {
  askKindOf,
  faultAt,
  faultKinds,
  faultPlan,
  faultsCaught,
  faultStatus,
  metFault,
  pageVerdict,
  routeFor,
  scriptedStep,
  soakAsk,
} from "./stress/soak.ts";
import type { Fault } from "./stress/soak.ts";
import { hedgeLines } from "./stress/hedge.ts";
import { madeUpEnvironment, stressOverride } from "./stress/compose.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
// 46700 to 46709 unless `--port-base n` gives a block of its own: the server n, Postgres n + 1.
const portBaseAt = process.argv.indexOf("--port-base");
const portBase =
  portBaseAt === -1 ? 46_700 : Number(process.argv[portBaseAt + 1]);
if (!Number.isInteger(portBase) || portBase < 1024 || portBase > 65_526) {
  throw new Error("--port-base takes a port number.");
}
const ports = {
  server: portBase,
  postgres: portBase + 1,
  front: portBase + 2,
  browser: portBase + 3,
} as const;
const database = "agent_stress";

const caller = processEnvironment();

/**
 * `--stack`: a stack already running, as the harness's container is told of it (decision HS7).
 * The base is the ingress, so every message comes in by the deployment's own way in.
 */
const stackSchema = z.object({
  STACK_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  BROWSER_POD_URL: z.url(),
  BROWSER_POD_SECRET: z.string().min(1),
  SIMULATOR_WEBHOOK_SECRET: z.string().min(1),
  STACK_FRONT_PORT: z.coerce.number().int().min(1024).max(65_535),
  STACK_CALLBACK_HOST: z.string().min(1),
});
const stack = process.argv.includes("--stack")
  ? stackSchema.parse(caller)
  : undefined;
/**
 * The stack's compute service and the machine image its runner holds, when it has one: the
 * conversation then claims a machine through it, as the agent's compute port does (HS3).
 */
const runnerSchema = z.object({
  COMPUTE_POD_URL: z.url(),
  COMPUTE_POD_SECRET: z.string().min(1),
  STACK_RUNNER_TEMPLATE: z.string().min(1),
});
const stackRunner = stack ? runnerSchema.safeParse(caller).data : undefined;

const databaseUrl =
  stack?.DATABASE_URL ??
  `postgresql://postgres:postgres@127.0.0.1:${String(ports.postgres)}/${database}`;
const baseUrl =
  stack?.STACK_BASE_URL ?? `http://127.0.0.1:${String(ports.server)}`;
const simulatorSecret =
  stack?.SIMULATOR_WEBHOOK_SECRET ?? "stress-simulator-secret-not-real";
const podSecret =
  stack?.BROWSER_POD_SECRET ?? "stress-browser-pod-secret-not-real-0123456789";
const sampleEveryMs = 5000;
const replyWaitMs = 60_000;

const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const flag = (name: string) => argv.includes(`--${name}`);
/** The beta gate's soak: the battery for 20 people over 30 minutes, with faults (decision LS11). */
const soak = flag("soak");
const users = Math.max(
  1,
  Math.min(20, Number(option("users") ?? (soak ? "20" : "2")))
);
const minutes = Math.max(
  0.5,
  Number(option("minutes") ?? (soak ? "30" : "20"))
);
const gapSeconds = Math.max(5, Number(option("gap") ?? "25"));
const live = flag("live");
/** Each person runs a battery lane: chat, a job with a result, and a page (`scripts/stress/soak.ts`). */
const battery = soak || option("mix") === "battery" || flag("conversation");
if (!["chat", "battery", undefined].includes(option("mix"))) {
  throw new Error("--mix takes chat or battery.");
}
const faultsAsked = (
  option("faults") ?? (soak ? "vendor_outage,account_refused" : "")
)
  .split(",")
  .filter(Boolean);
const faultsChosen = faultKinds.filter((kind) => faultsAsked.includes(kind));
if (faultsChosen.length !== faultsAsked.length) {
  throw new Error(`--faults takes ${faultKinds.join(", ")}.`);
}
if (faultsChosen.length > 0 && live) {
  throw new Error(
    "Faults are injected on made-up model answers only, never live."
  );
}
/** Browsers the service may hold at once: the default pool of 2 (`compose.yaml`). */
const browserPool = Math.max(1, Number(option("browser-pool") ?? "2"));
/** One browser held the whole run, as a job waiting an hour on a yes holds it (BA-HOLD-TIMEOUT). */
const heldBrowser = soak || flag("held-browser");
/**
 * The cap each browser runs under. A 4 GB host's in the container, where Linux counts a page that
 * a browser's processes share once. macOS counts the GPU process's graphics memory in its
 * footprint, so one browser on one page reads about 490 MB there (measured 2026-11-07), and the
 * Linux cap would kill every one: on macOS it is 1024 MB unless told otherwise.
 */
const browserCapMb = Number(
  option("browser-cap") ??
    (process.platform === "darwin"
      ? 1024
      : planLimits(hostProfiles["4g"]).browserCapMb)
);
const browsers = !flag("no-browsers");
/** One made-up person through every kind of turn, each checked on the stack's own records. */
const conversation = flag("conversation");
if (conversation && !stack) {
  throw new Error("--conversation runs against a stack: add --stack.");
}

/** Made-up lines, the kind people send, about nothing and nobody real. */
const lines = [
  "what's a good name for a goldfish",
  "how long do kestrels usually live",
  "is it weird to eat cereal for dinner",
  "give me one fun fact about octopuses",
  "what rhymes with orange, if anything",
  "any tips for keeping basil alive on a windowsill",
  "how many minutes should i boil an egg for a runny yolk",
  "suggest a board game for four people",
  "what does a group of crows get called",
  "why is the sky darker at the top",
  "ok thanks",
  "haha nice",
];
/** These close an exchange, so a reaction or silence is a right answer to them. */
const closingLines: ReadonlySet<string> = new Set(["ok thanks", "haha nice"]);

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** A seeded spread around the gap, so two runs pace alike. */
function pacer(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return gapSeconds * 1000 * (0.6 + 0.8 * (state / 2 ** 32));
  };
}

function run(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string
) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout.slice(-2000)}\n${result.stderr.slice(-2000)}`
    );
  }
}

/** A copy of this tree to build in, so a build here never touches anyone else's `.output`. */
function prepareTree(scratch: string) {
  const tree = join(scratch, "tree");
  const left = new Set([
    ".git",
    ".next",
    ".output",
    ".eve",
    ".turbo",
    ".vercel",
    "node_modules",
    ".worktrees",
  ]);
  cpSync(repositoryRoot, tree, {
    recursive: true,
    filter: (source) => {
      const name = relative(repositoryRoot, source).split("/")[0] ?? "";
      return (
        !left.has(name) && !(name.startsWith(".env") && name !== ".env.example")
      );
    },
  });
  symlinkSync(join(repositoryRoot, "node_modules"), join(tree, "node_modules"));
  return tree;
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request)
    chunks.push(z.instanceof(Buffer).parse(chunk));
  return Buffer.concat(chunks);
}

const notPassedOn = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

async function pipeThrough(upstream: Response, response: ServerResponse) {
  response.writeHead(
    upstream.status,
    Object.fromEntries(
      [...upstream.headers].filter(
        ([name]) => !notPassedOn.has(name.toLowerCase())
      )
    )
  );
  if (upstream.body)
    for await (const chunk of upstream.body) response.write(chunk);
  response.end();
}

function headersOf(request: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection")
      headers.set(name, text.data);
  }
  return headers;
}

// The made-up web the browsers read -------------------------------------------------------------

const shopItems = Array.from(
  { length: 240 },
  (_, index) =>
    `<li><a href="/item/${String(index)}">Made-up lamp ${String(index)}</a> <span>$${String(10 + (index % 90))}.00</span></li>`
).join("");

function shopPage(path: string) {
  if (path.startsWith("/item/")) {
    return `<!doctype html><html><head><title>A made-up lamp</title></head><body><h1>Made-up lamp</h1><p>Nothing here is real.</p><label>Quantity <input aria-label="Quantity" value="1"></label><button>Add to basket</button><a href="/list">Back to the list</a></body></html>`;
  }
  if (path.startsWith("/list")) {
    return `<!doctype html><html><head><title>Made-up lamps</title></head><body><h1>Lamps</h1><input aria-label="Search lamps"><ul>${shopItems}</ul></body></html>`;
  }
  return `<!doctype html><html><head><title>A made-up shop</title></head><body><h1>A made-up shop</h1><nav><a href="/list">Lamps</a></nav><p>Nothing here is real.</p></body></html>`;
}

// Made-up model answers --------------------------------------------------------------------------

const requestBodySchema = z.looseObject({ model: z.string().catch("unknown") });
const decisionBodySchema = z.looseObject({
  questions: z.array(z.looseObject({ name: z.string() })),
});

function answerLarger(path: string, body: Buffer, response: ServerResponse) {
  const text = body.toString("utf8");
  if (path.endsWith("/decisions")) {
    const asked = decisionBodySchema.parse(JSON.parse(text)).questions;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: asked.map(({ name }) =>
          name === "route"
            ? { type: "choice", name, choice: "chat", confidence: 1 }
            : { type: "predicate", name, probability: 0.05 }
        ),
        usage: { input_tokens: 10, output_tokens: 1 },
      })
    );
    return;
  }
  const parsed = requestBodySchema.safeParse(JSON.parse(text));
  const model = parsed.success ? parsed.data.model : "unknown";
  void (async () => {
    // About what a plain reply's first words take.
    await sleep(700);
    if (response.destroyed) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of textStreamEvents(
      model,
      "sure, here's a quick one: that's a made-up answer.",
      3
    )) {
      response.write(event);
    }
    response.end();
  })().catch(() => {
    response.destroy();
  });
}

// The battery's scripted world (`--mix battery`, `--soak`; decision LS11) -----------------------

/** Every model call the battery made, for the cold cache: whose, when, and its prompt's blocks. */
const promptCalls: PromptCall[] = [];
/** Each line a person sent, to that person, so a call's last ask names whose turn it is. */
const askedBy = new Map<string, number>();
/** The vendor's default tier as the soak's fake answers it: 30 minutes, kept alive by each read. */
const liveCache = promptCache({ lifeMs: 30 * 60_000, refreshOnRead: true });
/** The faults this run injects, placed once it starts. */
let injectedFaults: readonly Fault[] = [];
let jobsMade = 0;

const messageContentSchema = z
  .union([z.string(), z.array(z.looseObject({ text: z.string().optional() }))])
  .catch("");
const responsesBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  prompt_cache_key: z.string().optional(),
  instructions: z.unknown().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
  input: z
    .array(
      z.looseObject({
        type: z.string().optional(),
        role: z.string().optional(),
        content: messageContentSchema.optional(),
      })
    )
    .catch([]),
});
type ResponsesInput = z.infer<typeof responsesBodySchema>["input"];

/** The words of the last message a person wrote into a call, or none. */
function lastAskOf(input: ResponsesInput) {
  const last = input.toReversed().find((item) => item.role === "user");
  const content = last?.content ?? "";
  return Array.isArray(content)
    ? content.map((part) => part.text ?? "").join(" ")
    : content;
}

/** Whose ask a call carries, from the lines the people sent. */
function personOf(lastAsk: string) {
  for (const [line, person] of askedBy) {
    if (lastAsk.includes(line)) return person;
  }
  return undefined;
}

/** The completed event's usage, as the cache emulator says this call read and wrote. */
function withUsage(events: readonly string[], usage: JsonObject) {
  return events.map((event) => {
    if (!event.startsWith("event: response.completed\n")) return event;
    const [head = "", data = ""] = event.split("\ndata: ");
    const parsed = z
      .looseObject({ response: z.looseObject({}) })
      .safeParse(JSON.parse(data.trim()));
    if (!parsed.success) return event;
    return `${head}\ndata: ${JSON.stringify({
      ...parsed.data,
      response: { ...parsed.data.response, usage },
    })}\n\n`;
  });
}

const batteryDecisionsSchema = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string().optional(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
});

/**
 * OpenAI Decisions for the battery: the route by the ask's kind, the judge satisfied with a claim
 * that cites what it read, and every other question its quiet answer.
 */
function answerBatteryDecisions(text: string, response: ServerResponse) {
  const kind = askKindOf(text);
  const parsed = batteryDecisionsSchema.parse(JSON.parse(text));
  const answers = parsed.questions.map(({ name, type, choices }) => {
    if (name === "route") {
      const choice =
        kind === "job" ? "work" : kind === "browser" ? "tools" : "chat";
      return { type: "choice", name, choice, confidence: 1 };
    }
    if (name === quick.route) {
      return { type: "choice", name, choice: routeFor[kind], confidence: 1 };
    }
    if (name === "relation") {
      return { type: "choice", name, choice: "supported", confidence: 0.99 };
    }
    if (name === "coverage") {
      return { type: "choice", name, choice: "complete", confidence: 0.99 };
    }
    if (type === "choice") {
      const quiet = (choices ?? []).find(({ value }) =>
        ["none", "nothing"].includes(value)
      );
      const choice = quiet?.value ?? choices?.[0]?.value ?? "none";
      return { type: "choice", name, choice, confidence: 1 };
    }
    const probability = name === "answers_what_was_asked" ? 0.97 : 0.02;
    return { type: "predicate", name, probability };
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 10, output_tokens: 1 } })
  );
}

/** A model call in an injected fault: 503 for an outage, 401 for a refused account. */
function answerFault(fault: Fault, response: ServerResponse) {
  const status = faultStatus(fault);
  response.writeHead(status, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      error:
        status === 401
          ? {
              message: "Incorrect API key provided.",
              type: "invalid_request_error",
              code: "invalid_api_key",
            }
          : {
              message: "The server is overloaded. Please try again later.",
              type: "server_error",
              code: null,
            },
    })
  );
}

/**
 * The battery's fake vendor: the scripted step for each call (`scriptedStep`), its usage from the
 * cache emulator over the call's real prompt, and the injected faults in their windows.
 */
function answerBattery(path: string, body: Buffer, response: ServerResponse) {
  const fault = faultAt(injectedFaults, Date.now());
  if (fault) {
    answerFault(fault, response);
    return;
  }
  const text = body.toString("utf8");
  if (path.endsWith("/decisions")) {
    answerBatteryDecisions(text, response);
    return;
  }
  const parsed = responsesBodySchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    answerLarger(path, body, response);
    return;
  }
  const call = parsed.data;
  const tools = call.tools.map(({ name }) => name ?? "");
  const last = call.input.at(-1);
  const afterToolResult = last?.type === "function_call_output";
  const lastAsk = lastAskOf(call.input);
  const person = personOf(lastAsk);
  const at = Date.now();
  const { tokens, blocks } = promptBlocks(
    canonicalPrompt(call),
    call.prompt_cache_key ?? ""
  );
  promptCalls.push({
    person: person ?? -1,
    at,
    firstOfTurn:
      !afterToolResult &&
      !tools.includes("finish_task") &&
      person !== undefined &&
      last?.role === "user",
    tokens,
    blocks,
    blocksInstructionsFirst: promptBlocks(
      canonicalPrompt(call, "instructions first"),
      call.prompt_cache_key ?? ""
    ).blocks,
  });
  const { cached, written } = liveCache.take({ tokens, blocks }, at);
  const usage: JsonObject = {
    input_tokens: tokens,
    input_tokens_details: {
      cached_tokens: cached,
      cache_write_tokens: written,
    },
    output_tokens: 24,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: tokens + 24,
  };
  const step = scriptedStep({
    tools,
    afterToolResult,
    lastAsk,
    body: text,
    newJobId: () => {
      jobsMade += 1;
      return `soak-${String(jobsMade)}`;
    },
    // The dev market's browser is a simulator that opens nothing and refuses every picture, so a
    // page ask is answered in words and the harness takes its look through the pool itself.
    pages: false,
  });
  if (call.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        ...responseJson(call.model, "say" in step ? step.say : "Done."),
        usage,
      })
    );
    return;
  }
  void (async () => {
    // About what a plain reply's first words take.
    await sleep(700);
    if (response.destroyed) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const events =
      "say" in step
        ? textStreamEvents(call.model, step.say, 3)
        : toolStreamEvents(call.model, step.call, JSON.stringify(step.args));
    for (const event of withUsage(events, usage)) response.write(event);
    response.end();
  })().catch(() => {
    response.destroy();
  });
}

const ordinary = new Map<string, number | string>([
  [quick.route, "general_knowledge"],
  [quick.tone, "something_else"],
  [quick.subject, "something_else"],
  [quick.ageBand, "not_stated"],
  [quick.waiting, 0.92],
  [quick.asks, 0.8],
]);

function ruleFor(id: string, question: FakeQuestion, _call: FakeSystemOneCall) {
  return ordinary.get(id) ?? (question.type === "noul" ? 0.02 : undefined);
}

/** Jev for the battery: the route by the ask's kind, and the judge satisfied with a cited claim. */
function batteryRule(
  id: string,
  question: FakeQuestion,
  call: FakeSystemOneCall
) {
  if (id === quick.route) {
    return routeFor[askKindOf(JSON.stringify(call.body.state ?? ""))];
  }
  if (id === "relation") return "supported";
  if (id === "coverage") return "complete";
  if (id === "answers_what_was_asked") return 0.97;
  if (id === "claims_action_not_done") return 0.02;
  return ruleFor(id, question, call);
}

// The run ---------------------------------------------------------------------------------------

async function assertPortsFree() {
  // Against a stack only the made-up vendors listen here, on the stack's network.
  const mine = stack ? [stack.STACK_FRONT_PORT] : Object.values(ports);
  await Promise.all(
    mine.map(
      (port) =>
        new Promise<void>((resolve, reject) => {
          const probe = createServer();
          probe.once("error", () => {
            reject(
              new Error(
                `Port ${String(port)} is taken. Stop what holds it, or wait for the other run.`
              )
            );
          });
          probe.listen(port, stack ? "0.0.0.0" : "127.0.0.1", () => {
            probe.close(() => {
              resolve();
            });
          });
        })
    )
  );
}

function startChild(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string,
  log: string
) {
  const child = spawn(command, args, {
    cwd,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => out.push(chunk.toString("utf8")));
  child.on("close", () => {
    writeFileSync(log, out.join(""));
  });
  return { child, out };
}

async function waitFor(
  url: string,
  child: ChildProcess,
  out: readonly string[],
  init?: RequestInit
) {
  const deadline = Date.now() + 90_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(
        `It exited while starting:\n${out.join("").slice(-2000)}`
      );
    const ok = await fetch(url, init).then(
      (response) => response.ok,
      () => false
    );
    if (ok) return;
    await sleep(250);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Not up at ${url}:\n${out.join("").slice(-2000)}`);
}

/** A stack's way in answers, through its ingress: it started itself, so only wait for it. */
async function stackAnswers(url: string) {
  const deadline = Date.now() + 120_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    const ok = await fetch(url).then(
      (response) => response.ok,
      () => false
    );
    if (ok) return;
    await sleep(1000);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`The stack does not answer at ${url}.`);
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function isReply(event: ClientEvent) {
  return event.type === "bubble" && /:(?:reply|ask):/u.test(event.id ?? "");
}

/**
 * The product's one short honest line on a turn that failed (`apologize`, keyed
 * `<turn>:failure`, its bubble `<turn>:failure:0`): an answer, but not a reply, so it is counted
 * on its own and never as speed.
 */
function isFailureLine(event: ClientEvent) {
  return event.type === "bubble" && /:failure(?::\d+)?$/u.test(event.id ?? "");
}

const healthSchema = z.looseObject({
  supervisor: z
    .object({
      at: z.number(),
      browsers: z.number(),
      processes: z.number(),
      memoryBytes: z.number(),
      largestBrowserBytes: z.number(),
      cpuPercent: z.number(),
      killed: z.object({
        memory: z.number(),
        cpu: z.number(),
        orphan: z.number(),
      }),
    })
    .optional(),
});

/**
 * `--compose`: the stress-only override beside compose.yaml in a folder of its own, checked to
 * merge with `docker compose config`, which starts nothing. Running the stack is for a Linux host
 * with Docker (LD-08 to LD-11 wait for B1 hosting; decision LS15).
 */
function writeComposeOverride() {
  const folder = mkdtempSync(join(tmpdir(), "stress-compose-"));
  cpSync(join(repositoryRoot, "compose.yaml"), join(folder, "compose.yaml"));
  writeFileSync(join(folder, "compose.stress.yaml"), stressOverride());
  writeFileSync(
    join(folder, ".env"),
    madeUpEnvironment(`http://host.docker.internal:${String(ports.front)}`)
  );
  const files = ["-f", "compose.yaml", "-f", "compose.stress.yaml"];
  const check = (command: string, args: readonly string[]) =>
    spawnSync(command, [...args, ...files, "config", "--quiet"], {
      cwd: folder,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  // Docker's own CLI, or the standalone one a Podman machine uses as its compose provider.
  const first = check("docker", ["compose"]);
  const checked = first.error ? check("docker-compose", []) : first;
  console.log(
    checked.error
      ? `stress:run --compose: wrote ${folder}; no docker CLI here to check the merge, so it is unchecked`
      : `stress:run --compose: wrote ${folder}; docker compose config ${checked.status === 0 ? "merges it" : `refused it: ${checked.stderr.trim().split("\n").slice(-2).join(" / ")}`}`
  );
  console.log(
    "Nothing here starts a container. To run the battery against the containers, use `sh scripts/local-host.sh up` and `stress:run --stack` (deploy/local-host/compose.local.yaml): this override keeps NODE_ENV=production, which ignores the trace proxy (decision HS5)."
  );
  if (checked.status !== 0 && !checked.error) process.exitCode = 1;
}

async function main() {
  if (flag("compose")) {
    writeComposeOverride();
    return;
  }
  await assertPortsFree();
  const chromium = browsers && !stack ? findChromium() : undefined;
  if (browsers && !stack && !chromium) {
    throw new Error(
      "No Chromium found. Install one (`pnpm exec playwright-core install chromium`), set CHROMIUM_PATH, or pass --no-browsers."
    );
  }
  const budget = live
    ? startLiveBudget({
        label: "stress:run --live",
        estimateUsd: Math.max(0.2, users * minutes * 0.02),
      })
    : undefined;
  if (live && !caller.OPENAI_API_KEY?.trim())
    throw new Error("--live needs OPENAI_API_KEY.");

  const scratch = mkdtempSync(join(tmpdir(), "stress-run-"));
  const samplesPath = join(scratch, "samples.jsonl");
  writeFileSync(samplesPath, "");
  const record = (sample: Sample) => {
    appendFileSync(samplesPath, `${JSON.stringify(sample)}\n`);
  };
  console.log(
    flag("conversation")
      ? `stress:run: one made-up person through every kind of turn, on ${baseUrl}, made-up model answers`
      : `stress:run: ${String(users)} made-up people for ${String(minutes)} min, ${live ? "live models (budgeted)" : "made-up model answers"}, ${browsers ? "a browser each" : "no browsers"}. Logs in ${scratch}`
  );

  const given = option("tree");
  // A stack runs its own build; ctl's sources here are this checkout's.
  const tree = stack ? repositoryRoot : (given ?? prepareTree(scratch));
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "development",
    EVE_TELEMETRY_DISABLED: "1",
    LOCAL_PG_BIN: caller.LOCAL_PG_BIN,
    // A run record of its own, so nothing here can read or stop another run's, or the founders' bot.
    LOCAL_STATE_DIR: join(scratch, "state"),
  };
  const postgres = stack
    ? undefined
    : startLocalPostgres({
        port: ports.postgres,
        database,
        dataDirectory: join(scratch, "pg"),
        environment: base,
      });
  const started: ChildProcess[] = [];
  process.once("exit", () => {
    for (const child of started)
      if (child.exitCode === null) child.kill("SIGKILL");
    postgres?.stop();
    if (!flag("keep")) rmSync(scratch, { recursive: true, force: true });
  });
  // Made before the made-up vendors, which hand it the stack's calls back to it (HS6).
  const client = new SimulatorClient({
    baseUrl,
    secret: simulatorSecret,
    callbackHost: stack?.STACK_CALLBACK_HOST,
  });

  /** Pages of the made-up shop served, so the conversation can show its worker read one. */
  const served = { shop: 0 };
  const jev = await startFakeTypesafe();
  jev.rule(battery ? batteryRule : ruleFor);
  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = slash === -1 ? url.slice(1) : url.slice(1, slash);
      const path = slash === -1 ? "/" : url.slice(slash);
      const body = await bodyOf(request);
      const init = {
        method: request.method ?? "GET",
        headers: headersOf(request),
        body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
      };
      // A replica in another container calls a made-up person back by the harness's name, through
      // its trace proxy, which is this server (decision HS6).
      if (host === stack?.STACK_CALLBACK_HOST) {
        await pipeThrough(await fetch(client.localCallbackUrl, init), response);
        return;
      }
      if (host === "shop.example") {
        served.shop += 1;
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(shopPage(path));
        return;
      }
      if (budget && (host === "api.openai.com" || host === "api.typesafe.ai")) {
        await pipeThrough(
          await budget.asVendor(fetch)(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (host === "api.openai.com") {
        if (battery) answerBattery(path, body, response);
        else answerLarger(path, body, response);
        return;
      }
      if (host === "api.typesafe.ai") {
        await sleep(60);
        await pipeThrough(
          await jev.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      response.writeHead(404);
      response.end();
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    if (stack) front.listen(stack.STACK_FRONT_PORT, "0.0.0.0", resolve);
    else front.listen(ports.front, "127.0.0.1", resolve);
  });
  const frontUrl = `http://127.0.0.1:${String(ports.front)}`;

  const ledgerKeys = generateKeyPairSync("ed25519");
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const podUrl =
    stack?.BROWSER_POD_URL ?? `http://127.0.0.1:${String(ports.browser)}`;
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    HOST: "127.0.0.1",
    PORT: String(ports.server),
    SIMULATOR_WEBHOOK_SECRET: simulatorSecret,
    EGRESS_TRACE_PROXY: frontUrl,
    OPENAI_API_KEY: live ? caller.OPENAI_API_KEY : "stress-openai-key-not-real",
    // The fake Jev answers only its own key (tests/helpers/fake-typesafe.ts); any other is a 401,
    // and every quick decision then fails over to OpenAI's and goes down as a call nobody priced.
    TYPESAFE_API_KEY: live ? caller.TYPESAFE_API_KEY : "fake-typesafe-key",
    SUBJECT_HASH_KEY: "stress-subject-key-not-real",
    AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
    AUDIT_SIGNING_KEY: ledgerKeys.privateKey
      .export({ type: "pkcs8", format: "der" })
      .subarray(-32)
      .toString("base64"),
    AUDIT_VERIFY_KEY: ledgerKeys.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    MESSAGING_SWEEP_SECRET: "stress-sweep-secret-not-real",
    BROWSER_POD_URL: podUrl,
    BROWSER_POD_SECRET: podSecret,
  };
  // The battery runs the server's own schedules, as production's scheduler does: the alerts each
  // minute, the sweep, and the rollups that `pnpm ctl slo` reads. A chat run keeps them off.
  if (!battery) serverEnv.EVE_SCHEDULES_DISABLED = "1";
  const browserEnv: NodeJS.ProcessEnv = {
    ...base,
    BROWSER_POD_SECRET: podSecret,
    CHROMIUM_PATH: chromium ?? "",
    BROWSER_SERVICE_PORT: String(ports.browser),
    BROWSER_SERVICE_HOST: "127.0.0.1",
    EGRESS_TRACE_PROXY: frontUrl,
    BROWSER_MEMORY_CAP_MB: String(browserCapMb),
    BROWSER_MAX_OPEN: String(browserPool),
  };

  // A stack has built, migrated and started itself, as `scripts/deploy.sh` does (HS7).
  if (!stack) {
    console.log("stress:run: migrating and building (a minute or two)");
    // A builder's tree can hold columns the round's one migration has not made yet (WX1): this
    // copy gets a migration of its own, as the integrator's will, or its jobs fail on a missing
    // column.
    if (migrationForTheTree(tree, databaseEnv)) {
      console.log(
        "stress:run: the schema holds what no migration makes yet; a migration for this copy only"
      );
    }
    run(
      join(tree, "node_modules/.bin/drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    run(join(tree, "node_modules/.bin/bootstrap"), [], databaseEnv, tree);
    if (!given || !existsSync(join(tree, ".output/server/index.mjs"))) {
      // With the build heap every other lane gives it: without, eve build runs out of memory.
      run(
        join(tree, "node_modules/.bin/eve"),
        ["build"],
        { ...databaseEnv, ...buildHeap },
        tree
      );
    }
  }

  const browserService =
    browsers && !stack
      ? startChild(
          join(tree, "node_modules/.bin/tsx"),
          ["scripts/browser-service.ts"],
          browserEnv,
          tree,
          join(scratch, "browser-service.log")
        )
      : undefined;
  if (browserService) {
    started.push(browserService.child);
    await waitFor(
      `${podUrl}/internal/browser/health`,
      browserService.child,
      browserService.out,
      {
        headers: { "x-browser-pod-secret": podSecret },
      }
    );
  }
  const server = stack
    ? undefined
    : startChild(
        process.execPath,
        [".output/server/index.mjs"],
        serverEnv,
        tree,
        join(scratch, "server.log")
      );
  if (server) {
    started.push(server.child);
    await waitFor(`${baseUrl}/eve/v1/health`, server.child, server.out);
  } else {
    await stackAnswers(`${baseUrl}/eve/v1/health`);
  }

  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const postmaster = stack
    ? undefined
    : Number(
        readFileSync(join(scratch, "pg", "postmaster.pid"), "utf8").split(
          "\n"
        )[0]
      );
  // A stack's processes are in other containers: their numbers come from `docker stats` on the
  // host (`deploy/local-host/stack.sh stats`), read by `pnpm stress:report --docker-stats`.
  const sample = stack
    ? () => Promise.resolve<GroupSample[]>([])
    : createSampler({
        readProcesses: hostProcessTable(),
        now: Date.now,
        roots: () => ({
          server: server?.child.pid,
          "browser-service": browserService?.child.pid,
          postgres: postmaster,
        }),
      });
  const since = Date.now();
  injectedFaults = faultPlan({ since, minutes, kinds: faultsChosen });
  for (const fault of injectedFaults) {
    console.log(
      `stress:run: will inject ${fault.kind} at minute ${((fault.from - since) / 60_000).toFixed(1)} for ${String(Math.round((fault.until - fault.from) / 1000))} s`
    );
  }
  record(await databaseSize(pool, since));
  await sample();

  await client.start();
  const deadline = since + minutes * 60_000;
  const sampling = { on: true };
  const sampler = (async () => {
    /* oxlint-disable eslint/no-await-in-loop -- One look every few seconds, each after the last. */
    while (sampling.on) {
      await sleep(sampleEveryMs);
      for (const one of await sample().catch(() => [])) record(one);
      if (browserService || stack) {
        const health = await fetch(`${podUrl}/internal/browser/health`, {
          headers: { "x-browser-pod-secret": podSecret },
        })
          .then(async (response) => healthSchema.parse(await response.json()))
          .catch(() => undefined);
        if (health?.supervisor)
          record({ kind: "supervisor", ...health.supervisor });
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  })();

  const person = async (index: number) => {
    const who = {
      conversationId: `stress-${String(index)}-${randomUUID()}`,
      senderId: `stress-${String(index)}-${randomUUID()}`,
    };
    const pause = pacer(index + 1);
    let line = index * 3;
    // A little apart, so the people do not all write in the same second.
    await sleep(index * 1500);
    /* oxlint-disable eslint/no-await-in-loop -- One person writes, waits for the answer, then writes again. */
    while (Date.now() < deadline) {
      const seen = new Set(client.events);
      const text = lines[line % lines.length] ?? "hey";
      line += 1;
      const sent = await client.send({ ...who, text });
      const fresh = (event: ClientEvent) =>
        !seen.has(event) && event.conversationId === who.conversationId;
      const answer = await client.waitFor(
        (event) => fresh(event) && (isReply(event) || isFailureLine(event)),
        replyWaitMs
      );
      const typing = client.events.find(
        (event) => fresh(event) && event.type === "typing"
      );
      record({
        kind: "exchange",
        at: sent.sentAt,
        person: index + 1,
        replyMs:
          answer && isReply(answer) ? answer.receivedAt - sent.sentAt : null,
        typingMs: typing ? typing.receivedAt - sent.sentAt : null,
        status: sent.status,
        closing: closingLines.has(text),
        failureLine: answer !== undefined && isFailureLine(answer),
      });
      await sleep(Math.min(pause(), Math.max(0, deadline - Date.now())));
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  const ctl = { market: "dev", signal: new AbortController().signal };
  const browse = async (index: number, pod: BrowserPort) => {
    const step = async <T>(
      name: "create" | "observe" | "act" | "navigate",
      work: () => Promise<T>
    ) => {
      const startedAt = Date.now();
      try {
        const value = await work();
        record({
          kind: "browser",
          at: startedAt,
          person: index + 1,
          step: name,
          ms: Date.now() - startedAt,
          ok: true,
        });
        return value;
      } catch {
        record({
          kind: "browser",
          at: startedAt,
          person: index + 1,
          step: name,
          ms: Date.now() - startedAt,
          ok: false,
        });
        return undefined;
      }
    };
    const session = await step("create", () =>
      pod.create(
        {
          workspaceId: `stress-${String(index)}`,
          persistProfile: false,
          startUrl: "http://shop.example/",
        },
        ctl
      )
    );
    if (!session) return;
    const pause = pacer(100 + index);
    let item = index;
    /* oxlint-disable eslint/no-await-in-loop -- A worker looks, acts, then looks again. */
    while (Date.now() < deadline) {
      await step("navigate", () =>
        pod.act(
          session.id,
          { type: "navigate", url: "http://shop.example/list" },
          ctl
        )
      );
      await step("observe", () => pod.observe(session.id, ctl));
      item = (item + 7) % 240;
      await step("act", () =>
        pod.act(
          session.id,
          { type: "navigate", url: `http://shop.example/item/${String(item)}` },
          ctl
        )
      );
      await step("observe", () => pod.observe(session.id, ctl));
      await sleep(Math.min(pause() / 2, Math.max(0, deadline - Date.now())));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await pod.destroy(session.id, ctl).catch(() => undefined);
  };

  /**
   * A battery person: chat, a job whose result comes back, and a page shown through the server's
   * own browser gate, in turn, each line made unique so a model call can say whose turn it is.
   */
  /**
   * A person's look at a page through the browser service, as `show_page` takes one: open, read,
   * close. Refused for none free, it is counted as the gate counts `browser.busy`, by who asked.
   */
  const lookThroughPool = async (index: number) => {
    if (!pod) return;
    const startedAt = Date.now();
    try {
      const session = await pod.create(
        {
          workspaceId: `stress-look-${String(index)}-${randomUUID()}`,
          persistProfile: false,
          startUrl: "http://shop.example/list",
        },
        ctl
      );
      await pod.observe(session.id, ctl).catch(() => undefined);
      await pod.destroy(session.id, ctl).catch(() => undefined);
      record({
        kind: "browser",
        at: startedAt,
        person: index + 1,
        step: "create",
        ms: Date.now() - startedAt,
        ok: true,
        holder: "person",
      });
    } catch (cause) {
      record({
        kind: "browser",
        at: startedAt,
        person: index + 1,
        step: "create",
        ms: Date.now() - startedAt,
        ok: false,
        holder: "person",
        busy: busySchema.safeParse(cause).success,
      });
    }
  };

  const batteryPerson = async (index: number) => {
    const who = {
      conversationId: `stress-${String(index)}-${randomUUID()}`,
      senderId: `stress-${String(index)}-${randomUUID()}`,
    };
    const pause = pacer(index + 1);
    let sentSoFar = 0;
    await sleep(index * 1500);
    /* oxlint-disable eslint/no-await-in-loop -- One person writes, waits for the answer, then writes again. */
    while (Date.now() < deadline) {
      const seen = new Set(client.events);
      const ask = soakAsk(index, sentSoFar);
      sentSoFar += 1;
      const text = `${ask.line} (${String(index + 1)}.${String(sentSoFar)})`;
      askedBy.set(text, index);
      const sent = await client.send({ ...who, text });
      const fresh = (event: ClientEvent) =>
        !seen.has(event) && event.conversationId === who.conversationId;
      // A job's start is a reaction on their message, and its result is the one message it gets
      // (ONR5, superseding its first line at once): for a job, that result is its reply.
      const answers = (event: ClientEvent) =>
        isReply(event) ||
        (ask.kind === "job" &&
          event.type === "bubble" &&
          !isFailureLine(event));
      const answer = await client.waitFor(
        (event) => fresh(event) && (answers(event) || isFailureLine(event)),
        ask.kind === "chat" ? replyWaitMs : 2 * replyWaitMs
      );
      const typing = client.events.find(
        (event) => fresh(event) && event.type === "typing"
      );
      record({
        kind: "exchange",
        at: sent.sentAt,
        person: index + 1,
        replyMs:
          answer && answers(answer) ? answer.receivedAt - sent.sentAt : null,
        typingMs: typing ? typing.receivedAt - sent.sentAt : null,
        status: sent.status,
        closing: closingLines.has(ask.line),
        ask: ask.kind,
        failureLine: answer !== undefined && isFailureLine(answer),
      });
      if (ask.kind === "browser") await lookThroughPool(index);
      await sleep(Math.min(pause(), Math.max(0, deadline - Date.now())));
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  const pod =
    browserService || stack ? browserPodClient(podUrl, podSecret) : undefined;

  if (conversation) {
    const passed = await converse({
      client,
      pool,
      pod,
      ctl,
      shopReads: () => served.shop,
      machines: stackRunner && {
        port: computePodClient(
          stackRunner.COMPUTE_POD_URL,
          stackRunner.COMPUTE_POD_SECRET
        ),
        template: stackRunner.STACK_RUNNER_TEMPLATE,
      },
    });
    sampling.on = false;
    await sampler;
    await client.close();
    await pool.end();
    front.close();
    await jev.close();
    if (!passed) process.exitCode = 1;
    return;
  }
  // One browser held for the whole run through the port's own hold, an hour past now, as a job
  // waiting on a yes holds one (BA-HOLD-TIMEOUT): the pool's other browsers are all people get.
  const held =
    heldBrowser && pod
      ? await pod
          .create(
            {
              workspaceId: "stress-held",
              persistProfile: false,
              startUrl: "http://shop.example/",
            },
            ctl
          )
          .catch(() => undefined)
      : undefined;
  if (held && pod) {
    await pod.hold(held.id, Date.now() + 60 * 60_000, ctl).catch(() => {
      console.log("stress:run: the held browser could not be held");
    });
  }
  await Promise.all([
    ...Array.from({ length: users }, (_, index) =>
      battery ? batteryPerson(index) : person(index)
    ),
    ...(pod && !battery
      ? Array.from({ length: users }, (_, index) => browse(index, pod))
      : []),
  ]);
  // The last turns settle before the window closes, and on the battery its jobs end too.
  await sleep(5000);
  if (battery) await jobsSettled(pool, since);
  if (held && pod) await pod.destroy(held.id, ctl).catch(() => undefined);
  sampling.on = false;
  await sampler;
  const until = Date.now();

  const samples = parseSamples(readFileSync(samplesPath, "utf8"));
  const telemetry = await readTelemetry(pool, { since, until });
  const soakReading = battery
    ? await readSoak({
        pool,
        since,
        faults: injectedFaults,
        held: held !== undefined,
        samples,
        heldSeconds: (until - since) / 1000,
        ctlSlo: ctlSlo(tree, stack ? caller : serverEnv),
        cache: coldCacheLines(promptCalls, {
          founderGapMinutes: [10, 45, 180],
        }),
      })
    : undefined;
  const report = buildReport({
    since,
    until,
    telemetry,
    samples,
    speed: speedCertificates(
      await readSpeedPoints(pool, { since, until: Date.now() })
    ),
    soak: soakReading,
  });
  console.log("");
  process.stdout.write(formatReport(report));
  const plan = planLimits(hostProfiles["4g"]);
  console.log(
    stack
      ? "\nApplied by compose: the stack's own limits, from its .env. Its containers' memory and CPU are in `docker stats` on the host (stack.sh stats)."
      : `\nNot applied here (needs Docker): compose.yaml's 4 GB plan gives the agent ${String(plan.services.agent.memoryMb)} MB a replica, the browser service ${String(plan.services.browser.memoryMb)} MB with ${String(plan.browserCapMb)} MB a browser, at ${String(plan.services.agent.cpus)} CPUs each. This run's browser cap was ${String(browserCapMb)} MB, enforced by the supervisor${process.platform === "darwin" ? " (macOS counts graphics memory, so it is higher here)" : ""}.`
  );
  const out = option("out");
  if (out) {
    writeFileSync(out, `${JSON.stringify(report, undefined, 2)}\n`);
    // The samples beside it, numbers only, for `pnpm stress:report --samples` later.
    writeFileSync(
      out.replace(/\.json$/u, ".samples.jsonl"),
      readFileSync(samplesPath)
    );
  }
  // The live budget prints what it spent itself, as the process ends.

  await client.close();
  await pool.end();
  if (server) await stopChild(server.child);
  if (browserService) await stopChild(browserService.child);
  front.close();
  await jev.close();
  const { unanswered, asked } = report.latency;
  if (asked === 0 || unanswered > 0) {
    console.log(
      `stress:run: FAIL, ${String(unanswered)} of ${String(asked)} messages that asked had no reply`
    );
    process.exitCode = 1;
  }
  // A turn that failed is answered honestly, but only an injected fault explains one.
  const failedForNoFault = samples.filter(
    (one) =>
      one.kind === "exchange" &&
      one.failureLine &&
      !metFault(injectedFaults, one.at, replyWaitMs)
  ).length;
  if (failedForNoFault > 0) {
    console.log(
      `stress:run: FAIL, ${String(failedForNoFault)} turns failed with no fault injected (each answered with the honest failure line)`
    );
    process.exitCode = 1;
  }
  // The soak's own two lines: no result lost, and every page an injected fault.
  if (soakReading) {
    const lost = soakReading.results.lost + soakReading.results.open;
    if (lost > 0 || soakReading.pages.falseAlarm > 0) {
      console.log(
        `stress:run: FAIL, ${String(lost)} results lost or never settled, ${String(soakReading.pages.falseAlarm)} pages for no injected fault`
      );
      process.exitCode = 1;
    }
  }
}

const firstRowSchema = z.looseObject({});

/** A port's own error code, never its message, for a line that says why a step failed. */
const errorCodeOf = (cause: unknown) =>
  z.looseObject({ code: z.string() }).safeParse(cause).data?.code ??
  (cause instanceof Error ? cause.name : "error");

const ms = (value: number | undefined) =>
  value === undefined ? "never" : `${String(value)} ms`;

/** A bubble whose words match, such as a question or a receipt the door sends. */
const bubbleSaying = (pattern: RegExp) => (event: ClientEvent) =>
  event.type === "bubble" && pattern.test(event.text ?? "");

/** The first row of a count or a look, by name, as a number (zero when it is not there). */
async function numberOf(
  pool: Pool,
  sql: string,
  values: readonly unknown[],
  column = "n"
) {
  const row = firstRowSchema.parse(
    (await pool.query(sql, [...values])).rows[0] ?? {}
  );
  return Number(row[column] ?? 0);
}

/**
 * `--stack --conversation` (decision HS7): one made-up person through every kind of turn, through
 * the ingress, each step checked on the stack's own records and not on the words alone: a reply
 * with no tool, a job whose result comes back by itself, a page read by a Chromium in the stack's
 * browser service, and "forget everything about me" with its confirmation and receipt. It prints
 * one line a step and passes only if every step does.
 */
async function converse(input: {
  readonly client: SimulatorClient;
  readonly pool: Pool;
  readonly pod: BrowserPort | undefined;
  readonly ctl: { readonly market: string; readonly signal: AbortSignal };
  /** Pages of the made-up shop the harness has served, through the stack's trace proxy. */
  readonly shopReads: () => number;
  /** The stack's compute service and the image its runner holds, when it has a runner. */
  readonly machines?:
    | { readonly port: ComputePort; readonly template: string }
    | undefined;
}) {
  const { client, pool, pod, ctl } = input;
  const who = {
    conversationId: `rehearsal-${randomUUID()}`,
    senderId: `rehearsal-${randomUUID()}`,
  };
  const startedAt = Date.now();
  let passed = true;
  const note = (step: string, ok: boolean, detail: string) => {
    passed &&= ok;
    console.log(`${ok ? "PASS" : "FAIL"} ${step}: ${detail}`);
  };
  const exchange = async (
    text: string,
    until: (event: ClientEvent) => boolean,
    waitMs = replyWaitMs
  ) => {
    const seen = new Set(client.events);
    const sent = await client.send({ ...who, text });
    const fresh = (event: ClientEvent) =>
      !seen.has(event) && event.conversationId === who.conversationId;
    const got = await client.waitFor(
      (event) => fresh(event) && until(event),
      waitMs
    );
    const typing = client.events.find(
      (event) => fresh(event) && event.type === "typing"
    );
    return {
      sent,
      got,
      typingMs: typing ? typing.receivedAt - sent.sentAt : undefined,
      gotMs: got ? got.receivedAt - sent.sentAt : undefined,
      bubbles: () =>
        client.events.filter(
          (event) => fresh(event) && event.type === "bubble"
        ),
    };
  };
  // 1. A reply with no tool.
  const chat = await exchange("what's a good name for a goldfish", isReply);
  note(
    "reply",
    chat.sent.status >= 200 && chat.sent.status < 300 && chat.got !== undefined,
    `the webhook answered ${String(chat.sent.status)} through ${new URL(baseUrl).host}; typing after ${ms(chat.typingMs)}, the first bubble after ${ms(chat.gotMs)}`
  );

  // 2. A job: a reaction on their message now, and its result later as the one message it gets
  // (ONR5, superseding its first line now).
  const shopBefore = input.shopReads();
  const job = await exchange(
    "look into the made-up lamps on https://shop.example/list under $40 for me and report back",
    (event) => event.type === "reaction" || isReply(event)
  );
  const jobDeadline = Date.now() + 5 * 60_000;
  let delivered = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A look every two seconds until the result is out. */
  while (Date.now() < jobDeadline) {
    delivered = await numberOf(
      pool,
      "select count(*) as n from background_tasks where parent_id is null and created_at >= $1 and delivered_at is not null",
      [new Date(startedAt)]
    );
    if (delivered > 0) break;
    await sleep(2000);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // The result's own bubble follows the row by a moment.
  await sleep(3000);
  const sends = await numberOf(
    pool,
    "select coalesce(sum(value), 0) as n from telemetry_points where name = 'result.send' and labels->>'outcome' = 'sent' and at >= $1",
    [new Date(startedAt)]
  );
  const jobBubbles = job.bubbles().length;
  const shopRead = input.shopReads() - shopBefore;
  const judged = await numberOf(
    pool,
    "select coalesce(sum(value), 0) as n from telemetry_points where name = 'judge.verdict' and labels->>'outcome' = 'deliver' and labels->>'id' = 'supported' and at >= $1",
    [new Date(startedAt)]
  );
  note(
    "job",
    job.got !== undefined &&
      shopRead > 0 &&
      judged >= 1 &&
      delivered === 1 &&
      sends >= 1 &&
      jobBubbles === 1,
    `its start's reaction after ${ms(job.gotMs)}; its worker read the made-up shop through the trace proxy (${String(shopRead)} page served), the judge found its claim supported (${String(judged)}), ${String(delivered)} job delivered, result.send sent ${String(sends)}, ${String(jobBubbles)} bubbles in all`
  );

  // 3. A page: asked through the webhook, and read by a Chromium in the stack's browser service, as
  // the soak takes a person's look (decision LS11).
  const page = await exchange(
    "show me the page with the made-up lamps",
    isReply
  );
  const lookStarted = Date.now();
  const look = pod
    ? await (async () => {
        const session = await pod.create(
          {
            workspaceId: `rehearsal-look-${randomUUID()}`,
            persistProfile: false,
            startUrl: "http://shop.example/list",
          },
          ctl
        );
        try {
          return { snapshot: await pod.observe(session.id, ctl) };
        } finally {
          await pod.destroy(session.id, ctl).catch(() => undefined);
        }
      })().catch((cause: unknown) => ({ failed: errorCodeOf(cause) }))
    : { failed: "no browser service" };
  const snapshot = "snapshot" in look ? look.snapshot : undefined;
  note(
    "page look",
    page.got !== undefined && snapshot?.title === "Made-up lamps",
    snapshot
      ? `answered after ${ms(page.gotMs)}; a browser in the stack's browser service opened ${snapshot.url}, read the title "${snapshot.title}" and closed, in ${String(Date.now() - lookStarted)} ms`
      : `answered after ${ms(page.gotMs)}; the browser service refused the look: ${"failed" in look ? look.failed : "unknown"}`
  );

  // 4. Forget: the question, the typed yes, the receipt, and nothing of theirs left.
  const heldBefore = await numberOf(
    pool,
    "select count(*) as n from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = $1",
    [who.conversationId]
  );
  const asked = await exchange(
    "forget everything about me",
    bubbleSaying(/Reply DELETE/u)
  );
  // The receipt's four lines in chat start "Done, I've deleted" (decision Y2).
  const confirmed = await exchange(
    "delete",
    bubbleSaying(/I've deleted|^Deleted:/mu),
    120_000
  );
  // The receipt is said once the deletion is done; give the last rows a moment.
  await sleep(2000);
  const erased = await numberOf(
    pool,
    "select count(*) as n from rights_requests where kind = 'erase' and outcome = 'completed' and opened_at >= $1",
    [new Date(startedAt)]
  );
  const heldAfter = await numberOf(
    pool,
    "select count(*) as n from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = $1",
    [who.conversationId]
  );
  note(
    "forget",
    asked.got !== undefined &&
      confirmed.got !== undefined &&
      erased === 1 &&
      heldBefore > 0 &&
      heldAfter === 0,
    `asked to confirm after ${ms(asked.gotMs)}, the receipt after ${ms(confirmed.gotMs)}; ${String(erased)} erase request completed, the conversation's messages ${String(heldBefore)} before and ${String(heldAfter)} after`
  );

  // 5. A code machine, through the stack's compute service on the runner's gVisor engine, as the
  // agent's compute port claims one: the runner checks the boundary from inside first (HX31).
  if (input.machines) {
    const machineStarted = Date.now();
    const ran = await runOneMachine(input.machines, ctl).catch(
      (cause: unknown) => ({ failed: errorCodeOf(cause) })
    );
    note(
      "code machine",
      "stdout" in ran &&
        ran.exitCode === 0 &&
        ran.stdout.startsWith("4.19.0-gvisor\n1000\nmade-up"),
      "stdout" in ran
        ? `claimed, run and ended in ${String(Date.now() - machineStarted)} ms; it said kernel ${ran.stdout.split("\n")[0] ?? ""}, user ${ran.stdout.split("\n")[1] ?? ""}, wrote and read its workspace, exit ${String(ran.exitCode)}`
        : `the compute service refused it: ${ran.failed}`
    );
  }
  return passed;
}

/** One machine claimed, one command run in it, and the machine ended, whatever happened. */
async function runOneMachine(
  machines: { readonly port: ComputePort; readonly template: string },
  ctl: { readonly market: string; readonly signal: AbortSignal }
) {
  const name = randomBytes(16).toString("hex");
  const machine = await machines.port.ensure(
    {
      name,
      template: machines.template,
      egress: "deny-all",
      limits: {
        cpus: 1,
        memoryMb: 512,
        diskMb: 512,
        pids: 128,
        wallMs: 120_000,
        idleMs: 60_000,
        outputBytes: 1024 * 1024,
      },
      env: {},
    },
    ctl
  );
  try {
    const command = await machines.port.exec(
      machine.id,
      {
        command:
          "uname -r; id -u; echo made-up > /workspace/check && cat /workspace/check",
        workingDirectory: "/workspace",
        env: {},
      },
      ctl
    );
    const chunks: Uint8Array[] = [];
    for await (const chunk of command.stdout) chunks.push(chunk);
    const result = await command.wait();
    return {
      stdout: Buffer.concat(chunks).toString("utf8"),
      exitCode: result.exitCode,
    };
  } finally {
    await machines.port.destroy(machine.id, ctl).catch(() => undefined);
  }
}

/** Waits up to five minutes for every job the run started to end, so none is counted mid-flight. */
async function jobsSettled(pool: Pool, since: number) {
  const until = Date.now() + 5 * 60_000;
  /* oxlint-disable eslint/no-await-in-loop -- A look every few seconds until nothing is open. */
  while (Date.now() < until) {
    const open = await pool.query(
      "select count(*)::int as n from background_tasks where parent_id is null and created_at >= $1 and status in ('queued', 'running', 'waiting_approval', 'judging')",
      [new Date(since)]
    );
    if (countOf(open.rows) === 0) return;
    await sleep(5000);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

const countRowSchema = z.object({ n: z.coerce.number() });

/** The browser service's refusal for none free, as its client throws it. */
const busySchema = z.looseObject({ code: z.literal("browser.busy") });
const countOf = (rows: readonly unknown[]) =>
  countRowSchema.safeParse(rows[0]).data?.n ?? 0;

const labelledSchema = z.object({
  label: z.string().nullable(),
  n: z.coerce.number(),
});

/** Counts of a point by one of its labels, in the run's window. */
async function pointsBy(
  pool: Pool,
  input: {
    readonly name: string;
    readonly label: string;
    readonly since: number;
  }
) {
  const rows = (
    await pool.query(
      "select labels->>$2 as label, coalesce(sum(value), 0) as n from telemetry_points where name = $1 and at >= $3 group by 1",
      [input.name, input.label, new Date(input.since)]
    )
  ).rows;
  return Object.fromEntries(
    rows.flatMap((row) => {
      const parsed = labelledSchema.safeParse(row);
      return parsed.success
        ? [[parsed.data.label ?? "none", parsed.data.n] as const]
        : [];
    })
  );
}

const pageRowSchema = z.object({
  id: z.string(),
  rule: z.string(),
  at: z.coerce.date(),
});
const verdictRowSchema = z.object({
  rule: z.string(),
  verdict: z.enum(["real", "false", "unsure"]),
  n: z.coerce.number(),
});
const jobsRowSchema = z.object({
  jobs: z.coerce.number(),
  delivered: z.coerce.number(),
  failed: z.coerce.number(),
  open: z.coerce.number(),
  undelivered: z.coerce.number(),
});

/**
 * What the soak reads back from its own database (decision LS11): each page it raised gets the
 * verdict its rule gives (`pageVerdict`), written to the verdict column as `pnpm ctl alerts verdict`
 * writes it and read back from there; the jobs it started and what became of their results; and
 * people's browser work refused for none free, by class. Counts and codes only.
 */
async function readSoak(input: {
  readonly pool: Pool;
  readonly since: number;
  readonly faults: readonly Fault[];
  readonly held: boolean;
  /** The harness's own records: people's looks through the pool, and how long the run held one. */
  readonly samples: readonly Sample[];
  readonly heldSeconds: number;
  readonly ctlSlo: string | undefined;
  readonly cache: readonly string[];
}): Promise<SoakReading> {
  const { pool, since } = input;
  const pages = (
    await pool.query(
      "select id::text as id, rule, at from ops_alert_events where severity = 'page' and kind in ('fired', 'escalated', 'repeated') and not inhibited and at >= $1",
      [new Date(since)]
    )
  ).rows.flatMap((row) => {
    const parsed = pageRowSchema.safeParse(row);
    return parsed.success
      ? [{ ...parsed.data, at: parsed.data.at.getTime() }]
      : [];
  });
  for (const page of pages) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One verdict a page, as an operator gives them.
    await pool.query("update ops_alert_events set verdict = $1 where id = $2", [
      pageVerdict(page, input.faults),
      page.id,
    ]);
  }
  const byRule: Record<string, { real: number; falseAlarm: number }> = {};
  for (const row of (
    await pool.query(
      "select rule, verdict, count(*) as n from ops_alert_events where verdict is not null and at >= $1 group by 1, 2",
      [new Date(since)]
    )
  ).rows) {
    const parsed = verdictRowSchema.safeParse(row);
    if (!parsed.success || parsed.data.verdict === "unsure") continue;
    const before = byRule[parsed.data.rule] ?? { real: 0, falseAlarm: 0 };
    byRule[parsed.data.rule] =
      parsed.data.verdict === "real"
        ? { ...before, real: before.real + parsed.data.n }
        : { ...before, falseAlarm: before.falseAlarm + parsed.data.n };
  }
  const jobs = jobsRowSchema.parse(
    (
      await pool.query(
        `select count(*) as jobs,
           count(*) filter (where delivered_at is not null) as delivered,
           count(*) filter (where status = 'failed') as failed,
           count(*) filter (where status in ('queued', 'running', 'waiting_approval', 'judging')) as open,
           count(*) filter (where status = 'done' and delivered_at is null) as undelivered
         from background_tasks where parent_id is null and created_at >= $1`,
        [new Date(since)]
      )
    ).rows[0]
  );
  const lost = await pointsBy(pool, {
    name: "result.lost",
    label: "channel",
    since,
  });
  const looks = input.samples.flatMap((sample) =>
    sample.kind === "browser" && sample.holder === "person" ? [sample] : []
  );
  // Each message that asked, by whether it met an injected fault and how it was answered.
  const asking = input.samples.flatMap((sample) =>
    sample.kind === "exchange" && !sample.closing ? [sample] : []
  );
  const answersWhere = (met: boolean) => {
    const these = asking.filter(
      (one) => metFault(input.faults, one.at, replyWaitMs) === met
    );
    return {
      asked: these.length,
      failureLines: these.filter((one) => one.failureLine).length,
      silent: these.filter((one) => one.replyMs === null && !one.failureLine)
        .length,
    };
  };
  return {
    pages: {
      real: Object.values(byRule).reduce((sum, rule) => sum + rule.real, 0),
      falseAlarm: Object.values(byRule).reduce(
        (sum, rule) => sum + rule.falseAlarm,
        0
      ),
      byRule,
    },
    faults: faultsCaught(input.faults, pages),
    results: {
      jobs: jobs.jobs,
      delivered: jobs.delivered,
      failed: jobs.failed,
      open: jobs.open,
      sends: await pointsBy(pool, {
        name: "result.send",
        label: "outcome",
        since,
      }),
      // Given up on after the last try, and done with nothing delivered: each a result lost.
      lost:
        Object.values(lost).reduce((sum, count) => sum + count, 0) +
        jobs.undelivered,
    },
    answers: { inFaults: answersWhere(true), outside: answersWhere(false) },
    browsers: {
      pool: browserPool,
      held: input.held,
      heldSeconds: input.held ? input.heldSeconds : 0,
      looks: looks.length,
      refusedLooks: looks.filter((look) => look.busy === true).length,
      lookSeconds:
        looks
          .filter((look) => look.ok)
          .reduce((sum, look) => sum + look.ms, 0) / 1000,
      busyByClass: await pointsBy(pool, {
        name: "browser.busy",
        label: "class",
        since,
      }),
      secondsByClass: await pointsBy(pool, {
        name: "browser.seconds",
        label: "class",
        since,
      }),
    },
    ctlSlo: input.ctlSlo,
    cache: input.cache,
    hedges: hedgeLines(await hedgeLedgers(pool, since)),
    vendorErrors: await vendorErrors(pool, since),
  };
}

const vendorErrorRowSchema = z.object({
  adapter: z.string().nullable(),
  tag: z.string().nullable(),
  n: z.coerce.number(),
});

/** Each vendor's errors in the run, by adapter and closed error tag: what AL5 reads. */
async function vendorErrors(pool: Pool, since: number) {
  const rows = (
    await pool.query(
      "select labels->>'adapter' as adapter, labels->>'error_tag' as tag, coalesce(sum(value), 0) as n from telemetry_points where name = 'vendor.errors' and at >= $1 group by 1, 2",
      [new Date(since)]
    )
  ).rows;
  return Object.fromEntries(
    rows.flatMap((row) => {
      const parsed = vendorErrorRowSchema.safeParse(row);
      return parsed.success
        ? [
            [
              `${parsed.data.adapter ?? "none"} ${parsed.data.tag ?? "none"}`,
              parsed.data.n,
            ] as const,
          ]
        : [];
    })
  );
}

const hedgeRowSchema = z.object({
  route: z.string(),
  calls: z.coerce.number(),
  hedged: z.coerce.number(),
  hedge_micros: z.coerce.number(),
  route_micros: z.coerce.number(),
});

/** Each hedged route's calls, its hedge copies and what both cost, off the run's own ledger. */
async function hedgeLedgers(pool: Pool, since: number) {
  return (
    await pool.query(
      `select route,
         count(*) filter (where attempt is distinct from 'hedge') as calls,
         count(*) filter (where attempt = 'hedge') as hedged,
         coalesce(sum(cost_micros) filter (where attempt = 'hedge'), 0) as hedge_micros,
         coalesce(sum(cost_micros), 0) as route_micros
       from cost_ledger
       where kind = 'model' and at >= $1 and route in ('reply', 'coordinator', 'deep', 'browserWorker')
       group by route`,
      [new Date(since)]
    )
  ).rows.flatMap((row) => {
    const parsed = hedgeRowSchema.safeParse(row);
    return parsed.success
      ? [
          {
            route: parsed.data.route,
            calls: parsed.data.calls,
            hedged: parsed.data.hedged,
            hedgeMicros: parsed.data.hedge_micros,
            routeMicros: parsed.data.route_micros,
          },
        ]
      : [];
  });
}

/** `pnpm ctl slo` on the soak's own database, as production reads it, with its audited read. */
function ctlSlo(tree: string, environment: NodeJS.ProcessEnv) {
  const result = spawnSync(
    join(tree, "node_modules/.bin/tsx"),
    ["scripts/ctl.ts", "slo", "--since", "2h"],
    {
      cwd: tree,
      encoding: "utf8",
      // Development, or its audited read fails and pages AL9.
      env: { ...environment, NODE_ENV: "development" },
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
    }
  );
  // It exits 1 on a missed target, which is a reading, not a failure to read.
  const printed = result.stdout.trim();
  return printed === ""
    ? `it printed nothing and exited ${String(result.status)}: ${result.stderr.trim().split("\n").slice(-3).join(" / ")}`
    : `${printed}${result.status === 0 ? "" : `\n(exit ${String(result.status)})`}`;
}

try {
  await main();
} catch (error) {
  console.error("stress:run failed:", error);
  process.exitCode = 1;
} finally {
  // Whatever happened, the exit handler takes down what this run started.
  process.exit();
}
