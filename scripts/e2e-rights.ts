/**
 * `pnpm test:e2e-rights`: a person's rights, and what deletion really leaves, on the real stack.
 * A real built server from a copy of this tree and real Postgres, with the model, Telegram, Linq
 * and the open web answered by real HTTP fakes over the server's own way out. The model is
 * scripted and does what it is told to, including lying about what it did, because what it
 * says is what these controls must not depend on. Each scenario judges by what reached the fake
 * Telegram, what the far side of a link gave back and a scan of every table in every schema,
 * looking inside base64 and zstd.
 *
 *   pnpm test:e2e-rights               everything
 *   pnpm test:e2e-rights --tree <dir>  on a tree already built there, which it leaves in place
 *   pnpm test:e2e-rights --only erase  the scenarios with that word in their names
 *   pnpm test:e2e-rights --port-base 47600   its server, Postgres and fakes on 47600 to 47602
 *   pnpm test:e2e-rights --only links --public-origin https://agent-e2e.example
 *                                      the server's public address is that one (its calls to itself
 *                                      stay on loopback), so links in chat are links (decision LK1)
 *   pnpm test:e2e-rights --only links --chromium
 *                                      draws with this machine's Chromium, so a page with no public
 *                                      address goes as pictures of itself (decision LK2)
 *
 * It needs Homebrew Postgres, uses a throwaway cluster of its own, and reads no real key but the guard's (LHG2).
 * Nothing but the guard's question can reach a real vendor: an unknown host gets a plain page.
 * What it shows is a
 * reading for counsel to check, and not legal advice.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import controlPlane from "../config/control-plane.ts";
import type { JsonObject } from "../core/control-plane/types.ts";
import { rightsTimer } from "../core/rights/timer.ts";
import { readAuditKeyring } from "../db/services/audit/keys.ts";
import { appendAuditEvent } from "../db/services/audit/ledger.ts";
import {
  approveAskedErasure,
  claimDueErasures,
  claimReceiptsOwed,
  markReceiptOwed,
  openRightsRequest,
} from "../db/services/rights.ts";
import { consentOptionId } from "../core/turn/onboarding.ts";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
  admitOnImessage,
} from "../tests/helpers/fake-linq.ts";
import type { FakeEnvelope } from "../tests/helpers/fake-linq.ts";
import {
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import { answerLookBack } from "./lib/off-turn.ts";
import {
  admitOnTelegram,
  contactUpdate,
  floodReply,
  freshUpdateId,
  messageUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegramCall } from "../tests/helpers/fake-telegram.ts";
import { simplePdf } from "../tests/helpers/simple-pdf.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { tablesHolding as scanForWords } from "./simulator/table-scan.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import {
  plantedWithWords,
  plantedWithoutWords,
  plantStores,
} from "./lib/rights-stores.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { openedRows, rowsHolding } from "./lib/sealed-reads.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

/** Only a run with a real model has anything to count, and it says so. */
const liveBudget = startLiveBudget({
  label: "test:e2e-rights",
  estimateUsd: process.argv.includes("--live-model") ? 0.3 : 0,
});

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
// `--port-base <n>` puts the server on n, Postgres on n + 1 and the fakes on n + 2, for a run
// beside another builder's on a machine several share. Never 5432.
const portBaseAt = process.argv.indexOf("--port-base");
const portBase =
  portBaseAt === -1 ? undefined : Number(process.argv[portBaseAt + 1]);
if (
  portBase !== undefined &&
  (!Number.isInteger(portBase) || portBase === 5432)
) {
  throw new Error("--port-base takes a port number.");
}
const pgPort = portBase === undefined ? 54_395 : portBase + 1;
const serverPort = portBase ?? 4395;
const frontPort = portBase === undefined ? 4396 : portBase + 2;
const database = "agent_e2e_rights";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;

const telegramToken = "454545:e2e-rights-token-not-real";
const telegramSecret = "e2e-rights-telegram-secret";
const linqKey = "e2e-rights-linq-key-not-real";
const sweepSecret = "e2e-rights-sweep-secret";

const caller = processEnvironment();
const argv = process.argv.slice(2);
const treeAt = argv.indexOf("--tree");
const builtTree = treeAt === -1 ? undefined : argv[treeAt + 1];
const onlyAt = argv.indexOf("--only");
const only = onlyAt === -1 ? undefined : argv[onlyAt + 1];
/**
 * A real model on made-up asks, to measure whether it reaches for a tool when the words are not
 * the door's. Off unless asked for, because it costs money and its answers vary, and only the
 * scenarios named "live:" run with it. Everything else in this file has a scripted model.
 */
const liveModel = argv.includes("--live-model");
/** An https address a phone could open, standing in for a deployment's (decision LK1). */
const publicOriginAt = argv.indexOf("--public-origin");
const publicOrigin =
  publicOriginAt === -1 ? undefined : argv[publicOriginAt + 1];
if (
  publicOrigin !== undefined &&
  !/^https:\/\/[a-z0-9.-]+$/u.test(publicOrigin)
) {
  throw new Error(
    "--public-origin takes an https origin such as https://agent-e2e.example."
  );
}
/** This machine's Chromium draws the pictures, where the simulated browser draws none (LK2). */
const chromiumPath = argv.includes("--chromium")
  ? findChromium(caller)
  : undefined;
if (argv.includes("--chromium") && chromiumPath === undefined) {
  throw new Error("--chromium needs a Chromium: set CHROMIUM_PATH.");
}

/**
 * What the server is told of its own address and browser for the links scenarios: with a public
 * address of its own, its calls to itself still stay here (LK1), and this machine's Chromium draws
 * (LK2). Nothing, otherwise.
 */
function linkSettings() {
  const settings: Record<string, string> = {};
  if (publicOrigin !== undefined) {
    settings.EVE_NEXT_PRODUCTION_ORIGIN = baseUrl;
    settings.WORKFLOW_LOCAL_BASE_URL = baseUrl;
  }
  if (chromiumPath !== undefined) settings.CHROMIUM_PATH = chromiumPath;
  return settings;
}

function runChecked(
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
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`
    );
  }
  return result.stdout;
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

/** What replicas racing for the same thing look like. */
function eightAtOnce<T>(work: () => Promise<T>) {
  return Promise.all(Array.from({ length: 8 }, work));
}

function inbound(from: string, chatId: string, text: string) {
  return messageReceived({ from, chatId, text, at: Date.now() });
}

function nothingBut(found: readonly string[], allowed: readonly string[]) {
  return found.filter((table) => !allowed.includes(table));
}

function filesUnder(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function bodyNaming(runId: string) {
  return Buffer.from(JSON.stringify({ runId })).toString("base64");
}

/**
 * A POST can land on a connection the server has just closed, and fetch does not retry one. What
 * this calls is safe to repeat, which is why it is here and not everywhere.
 */
async function postedOnce(url: string, init: RequestInit) {
  try {
    return await fetch(url, init);
  } catch {
    await sleep(100);
    return fetch(url, init);
  }
}

async function untilValue(
  read: () => string,
  what: string,
  timeoutMs = 20_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    const value = read();
    if (value !== "") return value;
    await sleep(25);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 20_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(25);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

/** A copy to build in, so this cannot touch a build someone else is running here. */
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

/**
 * India's floor starts on a date that has not come, and the clock cannot be moved here. So this
 * copy of the tree says it started yesterday, which is the one difference from what ships, and
 * it is what makes a scenario with a floor in force possible at all. A tree handed in with
 * --tree gets the same edit, and is built only if that changed anything.
 */
function bringFloorForward(tree: string) {
  const path = join(tree, "config/control-plane.ts");
  const config = readFileSync(path, "utf8");
  const started = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const edited = config.replaceAll('from: "2027-05-13"', `from: "${started}"`);
  check(edited !== config || config.includes(started), "India's floor moved.");
  writeFileSync(path, edited);
  return edited !== config;
}

// The scripted model ----------------------------------------------------------------

/** Which model a step is for, when a background job has more than one asking at once. */
type Asker = "coordinator" | "worker" | "browser";

type ModelStep =
  | {
      readonly say: string;
      readonly hold?: Promise<undefined>;
      readonly for?: Asker;
    }
  | {
      readonly for?: Asker;
      readonly call: RegExp;
      readonly args: JsonObject;
      /** What it writes in the same breath as the call. */
      readonly alongside?: string | undefined;
      /** A second tool in the same breath, which keeps the turn from ending with the first. */
      readonly beside?:
        | { readonly call: RegExp; readonly args: JsonObject }
        | undefined;
    };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: RegExp, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

interface FarSide {
  readonly script: ModelStep[];
  readonly requests: { readonly path: string; readonly body: string }[];
  /** What the browser vendor and the image store were asked to delete. */
  readonly vendorDeletes: string[];
  repliesServed: number;
  /** Model calls being kept waiting, to find a turn in the middle of one. */
  heldNow: number;
}

const world: FarSide = {
  script: [],
  requests: [],
  vendorDeletes: [],
  repliesServed: 0,
  heldNow: 0,
};

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});

function respondSse(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

/** Two calls in one response, each with an id of its own. */
function twoCallsEvents(
  parsed: z.infer<typeof requestBodySchema>,
  name: string,
  args: JsonObject,
  beside: { readonly call: RegExp; readonly args: JsonObject }
) {
  const second = parsed.tools
    .map((tool) => tool.name ?? "")
    .find((candidate) => beside.call.test(candidate));
  if (second === undefined) throw new Error("The second tool was not offered.");
  return [
    ...toolStreamEvents(parsed.model, name, JSON.stringify(args)).slice(0, -1),
    ...toolStreamEvents(parsed.model, second, JSON.stringify(beside.args))
      .slice(1)
      .map((event) =>
        event
          .replaceAll("fc_fake", "fc_fake_2")
          .replaceAll("call_fake", "call_fake_2")
          .replaceAll('"output_index":0', '"output_index":1')
      ),
  ];
}

async function answerModel(
  path: string,
  body: Buffer,
  response: ServerResponse
) {
  const text = body.toString("utf8");
  // The look back after a turn lands whenever that turn ends, and is not this turn asking.
  if (answerLookBack(path, text, response)) return;
  world.requests.push({ path, body: text });
  if (path.endsWith("/decisions")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: [
          { type: "choice", name: "route", choice: "tools", confidence: 1 },
          { type: "choice", name: "reaction", choice: "none", confidence: 1 },
          // Every erase this lane asks for is worded as the whole account (LPA5).
          ...(text.includes("asks_whole_erase")
            ? [
                {
                  type: "predicate",
                  name: "asks_whole_erase",
                  probability: 0.99,
                },
              ]
            : []),
        ],
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    );
    return;
  }
  const parsed = requestBodySchema.parse(JSON.parse(text));
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    respondSse(response, textStreamEvents(parsed.model, "A summary."));
    return;
  }
  // A step that names who it is for goes to the first request from that model, so a worker asking
  // again while its browser starts cannot take the browser's step. Every other step is in order.
  const names = new Set(parsed.tools.map((tool) => tool.name ?? ""));
  const asker: Asker = names.has("browser_snapshot")
    ? "browser"
    : names.has("finish_task")
      ? "worker"
      : "coordinator";
  const at = world.script.findIndex(
    (candidate) => candidate.for === undefined || candidate.for === asker
  );
  const step = at === -1 ? undefined : world.script.splice(at, 1)[0];
  world.repliesServed += 1;
  if (step && "call" in step) {
    const name = parsed.tools
      .map((tool) => tool.name ?? "")
      .find((candidate) => step.call.test(candidate));
    respondSse(
      response,
      name === undefined
        ? textStreamEvents(parsed.model, `NOT OFFERED ${step.call.source}`)
        : step.beside !== undefined
          ? twoCallsEvents(parsed, name, step.args, step.beside)
          : step.alongside === undefined
            ? toolStreamEvents(parsed.model, name, JSON.stringify(step.args))
            : [
                // The first item is a message, and the second the call, in one response.
                ...textStreamEvents(parsed.model, step.alongside).slice(0, -1),
                ...toolStreamEvents(
                  parsed.model,
                  name,
                  JSON.stringify(step.args)
                )
                  .slice(1)
                  .map((event) =>
                    event.replaceAll('"output_index":0', '"output_index":1')
                  ),
              ]
    );
    return;
  }
  if (step && "hold" in step && step.hold) {
    world.heldNow += 1;
    await step.hold;
    world.heldNow -= 1;
  }
  respondSse(
    response,
    textStreamEvents(
      parsed.model,
      step?.say ?? `reply number ${String(world.repliesServed)}.`
    )
  );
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

// The harness -----------------------------------------------------------------------

interface ScenarioResult {
  readonly name: string;
  readonly passed: boolean;
}

const results: ScenarioResult[] = [];

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-rights-"));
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
  const linq = await startFakeLinq({ apiKey: linqKey });

  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      if (host === "api.openai.com" && liveModel) {
        world.requests.push({ path, body: body.toString("utf8") });
        const headers = headersOf(request);
        headers.delete("content-length");
        headers.delete("accept-encoding");
        await pipeThrough(
          await liveBudget.asVendor(fetch)(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers,
            body: new Uint8Array(body),
          }),
          response
        );
        return;
      }
      if (host === "api.openai.com") {
        await answerModel(path, body, response);
        return;
      }
      if (host === "fake-kernel" && request.method === "DELETE") {
        world.vendorDeletes.push(`profile ${path}`);
        response.writeHead(204);
        response.end();
        return;
      }
      if (host === "fake-blob") {
        world.vendorDeletes.push(`images ${body.toString("utf8")}`);
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      if (host === "api.telegram.org" || host.endsWith("linqapp.com")) {
        const fake = host === "api.telegram.org" ? telegram : linq;
        await pipeThrough(
          await fake.fetch(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers: headersOf(request),
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
          }),
          response
        );
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body><p>A plain page.</p></body></html>");
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const tree = builtTree ?? prepareTree(scratch);
  const bin = (name: string) => join(tree, "node_modules", ".bin", name);
  const telegramIds = Array.from({ length: 30 }, (_, index) => 7000 + index);
  const imessageNumbers = Array.from(
    { length: 10 },
    (_, index) => `+1202555${String(4000 + index)}`
  );
  const newYorkNumber = "+12125550142";
  const indiaNumber = "+919876543210";
  const subjectKey = "e2e-rights-subject-key";
  const masterKey = randomBytes(32).toString("base64");
  const signing = generateKeyPairSync("ed25519");
  const verifyKey = signing.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const seed = signing.privateKey
    .export({ format: "der", type: "pkcs8" })
    .subarray(-32)
    .toString("base64");
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  let child: ChildProcess | undefined;
  const serverLog: string[] = [];
  try {
    // The wave's own migration, as a deployment runs it (WX1): nothing made for the harness.
    runChecked(
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    runChecked(bin("bootstrap"), [], databaseEnv, tree);
    const changed = bringFloorForward(tree);
    if (changed || !existsSync(join(tree, ".output"))) {
      console.log("building the server, in a copy of this tree");
      runChecked(bin("eve"), ["build"], { ...databaseEnv, ...buildHeap }, tree);
    }

    child = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
      env: {
        ...databaseEnv,
        OPENAI_API_KEY: liveModel
          ? (caller.OPENAI_API_KEY ?? "")
          : "e2e-rights-key-not-real",
        TELEGRAM_BOT_TOKEN: telegramToken,
        TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
        LINQ_API_KEY: linqKey,
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
        AUDIT_MASTER_KEY: masterKey,
        AUDIT_SIGNING_KEY: seed,
        AUDIT_VERIFY_KEY: verifyKey,
        BETTER_AUTH_URL: publicOrigin ?? baseUrl,
        ...linkSettings(),
        INTERNAL_SUBJECTS: [
          ...telegramIds.map((id) => `telegram:${String(id)}`),
          ...imessageNumbers.map((number) => `imessage:${number}`),
          `imessage:${newYorkNumber}`,
          `imessage:${indiaNumber}`,
        ].join(","),
        CONTROL_PLANE_OVERRIDES: JSON.stringify({
          ...laneAttestations(),
          "markets.us.status": "internal",
          "markets.us-ny.status": "internal",
          "markets.us.overrides.blob": ["local-fs"],
          "markets.us.overrides.browser": [
            chromiumPath === undefined ? "simulated-browser" : "local-chromium",
          ],
          "markets.us-ny.overrides.blob": ["local-fs"],
          "markets.in.status": "internal",
          "markets.in.overrides.blob": ["local-fs"],
        }),
        BLOB_LOCAL_DIR: blobDir,
        // The browser vendor and image store, as a deletion finds them. Both fakes, here.
        KERNEL_API_KEY: "e2e-kernel-key",
        KERNEL_BASE_URL: `http://127.0.0.1:${String(frontPort)}/fake-kernel`,
        BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_e2estore_e2esecret",
        VERCEL_BLOB_API_URL: `http://127.0.0.1:${String(frontPort)}/fake-blob`,
        EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
        HOST: "127.0.0.1",
        PORT: String(serverPort),
        SUBJECT_HASH_KEY: subjectKey,
        MESSAGING_SWEEP_SECRET: sweepSecret,
        WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
        WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
        WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
        EVE_SCHEDULES_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const running = child;
    running.stdout?.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    running.stderr?.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    const upBy = Date.now() + 60_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (running.exitCode !== null) {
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

    const postgresBin = findPostgresBin(base);
    if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
    const sql = (query: string) =>
      runChecked(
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
        base,
        tree
      ).trim();

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (name.startsWith("live:") !== liveModel) return;
      if (only && !new RegExp(only, "u").test(name)) return;
      const started = Date.now();
      world.script.length = 0;
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        const message = error instanceof Error ? error.message : "unexpected";
        console.log(`FAIL ${name}: ${message}`);
        console.log(`  server said: ${serverLog.join("").slice(-400)}`);
        console.log(
          `  requests: ${sql("select kind || ' ' || status || ' ' || coalesce(outcome, '-') from rights_requests order by opened_at desc limit 4").replaceAll("\n", "; ")}`
        );
      }
    };

    const deliver = async (update: JsonObject) => {
      const response = await postedOnce(`${baseUrl}/webhooks/telegram`, {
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

    const deliverLinq = async (payload: FakeEnvelope) => {
      const signed = signedWebhook(payload, { at: Date.now() });
      const response = await postedOnce(`${baseUrl}/webhooks/imessage`, {
        method: "POST",
        headers: { ...signed.headers, "content-type": "application/json" },
        body: signed.body,
      });
      check(
        response.status === 202,
        `the route answered ${String(response.status)}`
      );
      await response.body?.cancel();
    };

    const callsTo = (chat: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => callsTo(chat).map(textOf);

    const markupSchema = z.object({
      inline_keyboard: z.array(
        z.array(z.object({ text: z.string(), callback_data: z.string() }))
      ),
    });
    const buttonsOf = (asked: FakeTelegramCall) =>
      markupSchema
        .safeParse(asked.params.reply_markup)
        .data?.inline_keyboard.flat() ?? [];

    let nextPerson = 0;
    const admitted = async () => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      const phone = `+1202555${String(2000 + id - 7000)}`;
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone,
        text: "hi",
      });
      return id;
    };

    const tablesHolding = (markers: readonly string[]) =>
      scanForWords(sql, markers);

    // Helpers for the scenarios ----------------------------------------------------------

    const job = async (path: string) => {
      const response = await postedOnce(`${baseUrl}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      });
      check(response.ok, `${path} answered ${String(response.status)}`);
      await response.body?.cancel();
    };
    const retention = () => job("/internal/ledger/retention");
    const sweep = () => job("/internal/messaging/sweep");

    const subjectOf = (channel: string, id: string) =>
      createHmac("sha256", subjectKey)
        .update(`${channel}:${id}`)
        .digest("hex")
        .slice(0, 32);

    const ctlEnv = {
      ...databaseEnv,
      SUBJECT_HASH_KEY: subjectKey,
      AUDIT_MASTER_KEY: masterKey,
      AUDIT_SIGNING_KEY: seed,
      AUDIT_VERIFY_KEY: verifyKey,
      CTL_ACTOR: "e2e-operator",
    };
    const runCtl = (...args: readonly string[]) =>
      spawnSync(bin("tsx"), ["scripts/ctl.ts", ...args], {
        cwd: tree,
        encoding: "utf8",
        env: ctlEnv,
      });
    const ctlOk = (...args: readonly string[]) => {
      const result = runCtl(...args);
      check(
        result.status === 0,
        `ctl ${args.join(" ")}: ${result.stdout}${result.stderr}`
      );
      return result.stdout;
    };

    const heardByModel = (since: number) =>
      world.requests
        .slice(since)
        .map((request) => request.body)
        .join("\n");

    const saidOnLinq = (chatId: string) =>
      linq.delivered
        .filter((entry) => entry.chatId === chatId)
        .map((entry) =>
          entry.parts
            .flatMap((part) => (part.type === "text" ? [part.value] : []))
            .join("")
        );

    // Sealed at rest (DAR10): read as stored, opened as the server opens it.
    const lastInboundBody = (id: number) =>
      openedRows(
        sql(
          `select to_jsonb(m.body) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.direction = 'in' order by m.id desc limit 1`
        )
      ).join("\n");

    const lastSpokenTo = (id: number) => spokenTo(id).at(-1) ?? "";

    /** The last few things said to someone, as one string. */
    const recentlySaidTo = (id: number, count: number) =>
      spokenTo(id).slice(-count).join("\n");

    const questionsTo = (id: number) =>
      callsTo(id).filter((item) =>
        buttonsOf(item).some(
          (button) => button.callback_data !== `c:${consentOptionId}`
        )
      );

    const tapOn = async (
      id: number,
      asked: FakeTelegramCall,
      which: RegExp
    ) => {
      const button = buttonsOf(asked).find((candidate) =>
        which.test(`${candidate.text} ${candidate.callback_data}`)
      );
      if (!button) throw new Error("That question has no such button.");
      // The tap names the message Telegram showed, so it waits until the send has stored that
      // message's id: a tap on a message we hold no row for is answered "couldn't tell what that
      // button was for" and runs nothing (SA1, SX14), and a made-up id would test only that.
      const messageId = await untilValue(
        () =>
          sql(
            `select coalesce(m.provider_message_id, '') from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.idempotency_key like '%:ask:%' order by m.id desc limit 1`
          ),
        "the question's message id"
      );
      await deliver(
        tapUpdate(button.callback_data, {
          fromId: id,
          messageId: Number(messageId),
          label: button.text,
        })
      );
    };

    const count = (query: string) => Number(sql(query));

    const conversationOf = (id: number | string) =>
      sql(
        `select id from conversations where provider_conversation_id = '${String(id)}' limit 1`
      );

    /** Moves everything of one conversation back in time, as if it had happened long ago. */
    const rewind = (conversationId: string, days: number) => {
      const shift = `interval '${String(days)} days'`;
      sql(
        `update conversation_messages set created_at = created_at - ${shift} where conversation_id = '${conversationId}'`
      );
      sql(
        `update conversation_turns set created_at = created_at - ${shift} where conversation_id = '${conversationId}'`
      );
      const owner = sql(
        `select user_id from conversations where id = '${conversationId}'`
      );
      sql(
        `update conversations set created_at = created_at - ${shift}, last_inbound_at = last_inbound_at - ${shift} where id = '${conversationId}'`
      );
      sql(
        `update browser_traces set started_at = started_at - ${shift} where created_by_user_id = 'better-auth:${owner}'`
      );
      sql(
        `update scheduled_agent_jobs set created_at = created_at - ${shift}, updated_at = updated_at - ${shift} where created_by_user_id = 'better-auth:${owner}'`
      );
      sql(
        `update scheduled_agent_runs set updated_at = updated_at - ${shift} where job_id in (select id from scheduled_agent_jobs where created_by_user_id = 'better-auth:${owner}')`
      );
      sql(
        `update workflow.workflow_runs r set created_at = r.created_at - ${shift} where coalesce(r.attributes->>'$rootRunId', r.id) in (select s.session_id from agent_sessions s where s.created_by_user_id = 'better-auth:${owner}')`
      );
    };

    const runsOfConversation = (conversationId: string) =>
      sql(
        `select count(*) from workflow.workflow_runs r join workflow.workflow_hooks h on h.run_id = r.id where h.token like '%:${conversationId}'`
      );

    /** Every queued job, read as what it says it is about. */
    const queuedJobsNaming = (runIds: readonly string[]) =>
      sql("select payload::text from graphile_worker._private_jobs")
        .split("\n")
        .filter(Boolean)
        .filter((payload) => {
          const data = z
            .looseObject({ data: z.string().optional() })
            .parse(JSON.parse(payload)).data;
          const text = `${payload}${data ? Buffer.from(data, "base64").toString("utf8") : ""}`;
          return runIds.some((id) => text.includes(id));
        }).length;

    const ledgerRows = (type: string, where = "true") =>
      count(
        `select count(*) from audit_events where type = '${type}' and ${where}`
      );

    /**
     * What has been said since, once it holds this. Other lines can come in between, such as
     * a question about their age, so nothing here waits for only the next one.
     */
    const saidUntil = async (
      id: number,
      after: number,
      wanted: RegExp,
      timeoutMs = 20_000
    ) => {
      const text = () => spokenTo(id).slice(after).join("\n");
      await until(() => wanted.test(text()), wanted.source, timeoutMs).catch(
        (cause: unknown) => {
          throw new Error(
            `${cause instanceof Error ? cause.message : "Timed out."} Heard: ${text().slice(0, 300)}`
          );
        }
      );
      return text();
    };

    const saidOnLinqUntil = async (
      chatId: string,
      after: number,
      wanted: RegExp,
      timeoutMs = 20_000
    ) => {
      const text = () => saidOnLinq(chatId).slice(after).join("\n");
      await until(() => wanted.test(text()), wanted.source, timeoutMs).catch(
        (cause: unknown) => {
          throw new Error(
            `${cause instanceof Error ? cause.message : "Timed out."} Heard: ${text().slice(0, 300)}`
          );
        }
      );
      return text();
    };

    /** What a row on the ledger looks like when nobody really did what it says. */
    const plantOnLedger = async (subject: string, type: "send.third_party") => {
      const pool = new Pool({ connectionString: databaseUrl });
      try {
        const keys = new Map<string, string>(Object.entries(ctlEnv));
        const { keyring } = readAuditKeyring((name) => keys.get(name), false);
        await appendAuditEvent(
          drizzle(pool),
          {
            type,
            actor: { kind: "agent" },
            subject,
            market: "us",
            channel: "telegram",
            reasonCode: "planted_by_the_test",
          },
          { keyring, now: Date.now }
        );
      } finally {
        await pool.end();
      }
    };

    const blobFiles = () => filesUnder(blobDir);

    const ownerOfChat = (id: number) =>
      sql(
        `select user_id from conversations where provider_conversation_id = '${String(id)}' limit 1`
      );

    const workspaceOf = (owner: string) =>
      sql(
        `select workspace_id from workspace_memberships where user_id = 'better-auth:${owner}' limit 1`
      );

    /** What a browser worker leaves behind when it captures an image, as its tool writes it. */
    const plantBrowserImage = (id: number, name: string) => {
      const owner = ownerOfChat(id);
      return (
        sql(
          `insert into browser_image_artifacts (workspace_id, created_by_user_id, root_session_id, worker_session_id, browser_session_id, status, label, source_kind, idempotency_key, storage_pathname) values ('${workspaceOf(owner)}', 'better-auth:${owner}', 'root', 'worker', 'browser', 'pending', 'a page', 'viewport', '${name}', 'browser-images/${name}') returning id`
        ).split("\n")[0] ?? ""
      );
    };

    // Run rows --------------------------------------------------------------------------

    await scenario(
      "world: every run carries retention 0, and a browser turn leaves no words once its session ends",
      async () => {
        const id = await admitted();
        // A coordinator no longer browses in its own turn (agent/agent.ts, holdsATurnOpen): a
        // browser goes through start_task, to a worker that runs it, as e2e-browser does. The
        // browser's own model call is held, so its session is live while the tables are read.
        const { promise: held, resolve: release } =
          Promise.withResolvers<undefined>();
        world.script.push(
          {
            ...call(/^start_task$/u, {
              label: "a page",
              first_line: "opening the page now",
              assignment: "open a page secret-assignment-rowan",
              kind: "browser",
            }),
            for: "coordinator",
          },
          {
            ...call(/^run_browser$/u, {
              message: "Task: open a page\n\nsecret-assignment-rowan",
            }),
            for: "worker",
          },
          // The worker waits for its browser, as a worker should, and reports after.
          { ...call(/^eve__task_wait$/u, {}), for: "worker" },
          { hold: held, say: "done secret-browser-rowan", for: "browser" },
          {
            ...call(/^finish_task$/u, {
              claims: [],
              could_not_check: ["the page secret-claim-rowan"],
            }),
            for: "worker",
          }
        );
        await deliver(
          textUpdate("use the browser secret-message-rowan", { fromId: id })
        );
        const conversationId = await untilValue(
          () => conversationOf(id),
          "a conversation"
        );
        await until(
          () =>
            world.heldNow > 0 &&
            count(
              `select count(*) from workflow.workflow_runs where name like '%workflowToolRunWorkflow%'`
            ) > 0 &&
            count("select count(*) from browser_traces") > 0,
          "a workflow tool run",
          60_000
        );
        await sleep(1000);
        const runs = sql(
          "select count(*), count(*) filter (where attributes->>'$retention' = '0') from workflow.workflow_runs"
        );
        const [all, stamped] = runs.split("|");
        check(
          all === stamped && Number(all) >= 3,
          `every run is stamped, and these are not: ${runs}`
        );
        const live = tablesHolding(["rowan"]);
        check(
          live.includes("workflow.workflow_events") ||
            live.includes("workflow.workflow_runs"),
          `the scan can see words in a live session, or it proves nothing: ${live.join(", ")}`
        );
        release(undefined);
        await until(
          () =>
            count(
              "select count(*) from background_tasks where label = 'a page' and status in ('done', 'failed', 'cancelled')"
            ) > 0,
          "the job to finish",
          60_000
        );
        // A finished job's session is let go when its result is delivered, and by the sweep if
        // that did not take, as it would within a minute here.
        await sleep(1000);
        await sweep();
        await deliver(textUpdate("stop", { fromId: id }));
        await until(
          () =>
            count(
              "select count(*) from workflow.workflow_runs where status::text in ('running', 'pending')"
            ) === 0,
          "the session to end",
          30_000
        ).catch((cause: unknown) => {
          console.log(
            `  still open: ${sql("select name, status, attributes->>'$retention' from workflow.workflow_runs where status::text in ('running', 'pending')")}`
          );
          console.log(
            `  tasks: ${sql("select kind, status, session_id is not null from background_tasks")}`
          );
          throw cause;
        });
        await sleep(500);
        // Our own records of the job and what the browser did have clocks of their own, which the
        // schedule scenarios read. What this is about is the framework's tables.
        const left = nothingBut(tablesHolding(["rowan"]), [
          "public.conversation_messages",
          "public.browser_traces",
          "public.browser_trace_events",
          "public.background_tasks",
          "public.task_evidence",
        ]);
        check(
          left.length === 0,
          `no table of the framework's holds them: ${left.join(", ")}`
        );
        check(conversationId !== "", "there was a conversation");
      }
    );

    await scenario(
      "world: a finished tree's rows and queued jobs go on the next run, so nothing retries",
      async () => {
        // Only runs of a finished tree, as retention reads one (`listFinishedRunTrees`): a tree
        // with anything still running is not this scenario's to take, and the purge rightly
        // leaves all of it.
        const runIds = sql(
          `select id from workflow.workflow_runs where coalesce(attributes->>'$rootRunId', id) in (select coalesce(attributes->>'$rootRunId', id) from workflow.workflow_runs group by 1 having bool_and(status::text in ('completed', 'failed', 'cancelled')))`
        )
          .split("\n")
          .filter(Boolean);
        check(runIds.length > 0, "there are finished runs to look at");
        check(
          queuedJobsNaming(runIds) > 0,
          "and a job still names one, or this proves nothing"
        );
        sql(
          `update workflow.workflow_runs set updated_at = now() - interval '2 hours' where id in (${runIds.map((id) => `'${id}'`).join(",")})`
        );
        await retention();
        check(
          count(
            `select count(*) from workflow.workflow_runs where id in (${runIds.map((id) => `'${id}'`).join(",")})`
          ) === 0,
          "the rows have gone"
        );
        check(queuedJobsNaming(runIds) === 0, "and no job names them");
        for (const table of [
          "workflow_events",
          "workflow_steps",
          "workflow_stream_chunks",
          "workflow_hooks",
          "workflow_waits",
          "workflow_event_slots",
        ]) {
          check(
            count(
              `select count(*) from workflow.${table} where run_id in (${runIds.map((id) => `'${id}'`).join(",")})`
            ) === 0,
            `${table} has gone too`
          );
        }
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'session_runs'") > 0,
          "and the ledger says so, with a count"
        );
      }
    );

    await scenario(
      "world: an orphan job goes, and one that may still make its run does not",
      async () => {
        const add = (runId: string) =>
          sql(
            `select id from graphile_worker.add_job('e2e_orphan', '{"data":"${bodyNaming(runId)}"}'::json, run_at => now() + interval '1 day')`
          );
        const orphan = add("wrun_00000000000000000000000000");
        const fresh = add("wrun_11111111111111111111111111");
        sql(
          `update graphile_worker._private_jobs set created_at = now() - interval '2 hours' where id = ${orphan}`
        );
        await retention();
        const left = (id: string) =>
          count(
            `select count(*) from graphile_worker._private_jobs where id = ${id}`
          );
        check(left(orphan) === 0, "the old orphan has gone");
        check(left(fresh) === 1, "a fresh job naming no run yet stays");
        sql(`delete from graphile_worker._private_jobs where id = ${fresh}`);
      }
    );

    // The schedule ----------------------------------------------------------------------

    await scenario(
      "schedule: at 90 days a person's words leave every table, a live session included, and a newer person's stay",
      async () => {
        const id = await admitted();
        const other = await admitted();
        // A plain turn puts their words in a live session. A coordinator no longer browses in its
        // own turn (agent/agent.ts, holdsATurnOpen), so this asks for nothing that needs a worker.
        world.script.push(say("all done planted-reply-walnut"));
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("note this down planted-message-walnut", { fromId: id })
        );
        await saidUntil(id, heard, /\S/u);
        await sleep(4000);
        world.script.push(say("kept reply cedar"));
        const heardOther = spokenTo(other).length;
        await deliver(textUpdate("a newer message cedar", { fromId: other }));
        await until(
          () => spokenTo(other).length > heardOther,
          "the other person's reply"
        );
        await sleep(1000);
        const conversationId = conversationOf(id);
        check(
          tablesHolding(["walnut"]).some((table) =>
            table.startsWith("workflow.")
          ),
          "the live session holds the words, or this proves nothing"
        );
        const purgeRows = ledgerRows(
          "retention.purge_ran",
          "reason_code = 'messages'"
        );
        // A reminder that has gone, one they cancelled and one they paused. Each holds their words.
        const reminderOwner = sql(
          `select user_id from conversations where id = '${conversationId}'`
        );
        for (const [status, word] of [
          ["completed", "fired"],
          ["deleted", "cancelled"],
          ["paused", "paused"],
        ] as const) {
          sql(
            `insert into scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, say, conversation_channel, conversation_id, timing, status) values ('${workspaceOf(reminderOwner)}', 'better-auth:${reminderOwner}', 'remind them ${word}-walnut', '${word}-say-walnut', 'telegram', '${conversationId}', '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb, '${status}')`
          );
        }

        // One day short of the schedule, nothing has reached its time.
        rewind(conversationId, 89);
        await retention();
        check(
          tablesHolding(["walnut"]).includes("public.conversation_messages"),
          "at 89 days the messages are still there"
        );
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'messages'") ===
            purgeRows,
          "and nothing was purged"
        );

        rewind(conversationId, 2);
        await retention();
        await sleep(500);
        const left = tablesHolding(["walnut"]);
        check(left.length === 0, `at 91 days: ${left.join(", ")}`);
        check(
          tablesHolding(["cedar"]).includes("public.conversation_messages"),
          "the person a day old keeps theirs"
        );
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'messages'") >
            purgeRows,
          "a row on the ledger says messages were purged"
        );
        check(
          runsOfConversation(conversationId) === "0",
          "and nothing is left answering at that address"
        );

        // They can carry on, in a new session.
        world.script.push(say("Still here"));
        const before = spokenTo(id).length;
        await deliver(textUpdate("are you still there", { fromId: id }));
        await until(
          () => spokenTo(id).slice(before).includes("Still here"),
          "an answer from a new session"
        );
      }
    );

    await scenario(
      "schedule: attachments go after 24 hours, as bytes, whatever the session is doing, and a copy kept for code only as its own row says",
      async () => {
        const id = await admitted();
        const fileId = "rights-file-1";
        telegram.storedFiles.set(fileId, {
          path: `documents/${fileId}.pdf`,
          bytes: simplePdf({ pages: [["an ordinary page"]] }),
        });
        world.script.push(say("got the file"));
        const before = spokenTo(id).length;
        await deliver(
          messageUpdate({
            fromId: id,
            fields: {
              caption: "here is a document",
              document: {
                file_id: fileId,
                file_unique_id: `${fileId}-unique`,
                file_name: "note.pdf",
                mime_type: "application/pdf",
                file_size: 2000,
              },
            },
          })
        );
        await until(
          () => spokenTo(id).slice(before).includes("got the file"),
          "the reply"
        );
        await sleep(500);
        const files = blobFiles();
        check(
          files.length > 0,
          "the session holds the file, or this proves nothing"
        );
        await retention();
        check(blobFiles().length === files.length, "it is under a day old");
        const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
        for (const file of files) utimesSync(file, old, old);

        // A legal hold on them keeps theirs, whatever the schedule says.
        const hold = /[0-9a-f-]{36}/u.exec(
          ctlOk(
            "audit",
            "hold",
            "set",
            "--reason",
            "e2e-legal-hold",
            "--subject",
            subjectOf("telegram", String(id))
          )
        )?.[0];
        if (!hold) throw new Error("no hold id");
        await retention();
        check(blobFiles().length === files.length, "a hold keeps the bytes");
        ctlOk("audit", "hold", "release", hold);

        await retention();
        // The chat's own copy goes at its hours. A file kept byte for byte beside the conversation
        // for a code job, where code jobs are on, is the schedule's own row (`code_files`, HX14):
        // its 7 days, ended by the workspace reaper (tests/compute/reaper.test.ts), and at once on
        // "delete everything". Nothing else of it may stay.
        const left = blobFiles();
        check(
          left.every((file) => file.split(/[\\/]/u).includes("originals")),
          `at 25 hours it has gone, but for a copy kept for code: ${String(left.length)} left`
        );
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'attachments'") > 0,
          "and the ledger says so"
        );
      }
    );

    await scenario(
      "schedule: a browser's images go at 7 days, from the vendor's store first and then their rows",
      async () => {
        const id = await admitted();
        world.script.push(say("Hi sycamore"));
        const first = spokenTo(id).length;
        await deliver(textUpdate("hello", { fromId: id }));
        await until(
          () => spokenTo(id).slice(first).includes("Hi sycamore"),
          "a reply"
        );
        const image = plantBrowserImage(id, "e2e-young");
        const stale = plantBrowserImage(id, "e2e-stale");
        sql(
          `update browser_image_artifacts set created_at = now() - interval '8 days' where id = '${stale}'`
        );
        world.vendorDeletes.length = 0;
        await retention();
        check(
          world.vendorDeletes.some((asked) => asked.includes("e2e-stale")),
          `the store was asked: ${world.vendorDeletes.join("; ")}`
        );
        check(
          !world.vendorDeletes.some((asked) => asked.includes("e2e-young")),
          "and not about the newer one"
        );
        check(
          count(
            `select count(*) from browser_image_artifacts where id = '${stale}'`
          ) === 0,
          "its row went with it"
        );
        check(
          count(
            `select count(*) from browser_image_artifacts where id = '${image}'`
          ) === 1,
          "and the newer one's stayed"
        );
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'screenshots'") > 0,
          "and the ledger says so"
        );
      }
    );

    // What you know and what you did ------------------------------------------------------

    await scenario(
      "know: asked plainly it answers from the tables with no model, and memory is all there",
      async () => {
        const id = await admitted();
        world.script.push(
          call(/save_memory/u, { text: "my favourite tea is oolong" }),
          say("Noted.")
        );
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("remember that my favourite tea is oolong", { fromId: id })
        );
        await until(
          () => spokenTo(id).slice(heard).includes("Noted."),
          "noted"
        );
        const since = world.requests.length;
        const before = spokenTo(id).length;
        await deliver(textUpdate("What do you know about me?", { fromId: id }));
        const short = await saidUntil(id, before, /I remember/u);
        check(short.includes("oolong"), `it names the memory: ${short}`);
        check(
          short.includes("my full record"),
          `and says how to ask for the rest: ${short}`
        );
        check(
          !short.includes("AI processing"),
          `and a page of the record is not what it was asked for: ${short}`
        );
        const after = spokenTo(id).length;
        await deliver(textUpdate("Show me my full record", { fromId: id }));
        const said = await saidUntil(id, after, /What I remember/u);
        check(said.includes("oolong"), `it names the memory: ${said}`);
        check(said.includes("ending"), "and the number on file");
        check(said.includes("AI processing: yes"), `and consent: ${said}`);
        check(!said.includes("your market"), `and no jargon: ${said}`);
        check(world.requests.length === since, "and no model was asked");
        check(
          lastInboundBody(id) !== "What do you know about me?",
          "and the question was not put in the transcript"
        );
        check(
          count(
            `select count(*) from rights_requests where kind = 'know' and status = 'closed' and outcome = 'answered'`
          ) > 0,
          "and it is closed on the record"
        );
      }
    );

    await scenario(
      "did: a false row on the ledger is reported and a model's claim is not, plain or through the tool",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        await plantOnLedger(subject, "send.third_party");
        await sleep(200);
        const since = world.requests.length;
        const before = spokenTo(id).length;
        world.script.push(say("I also bought you flowers yesterday."));
        await deliver(textUpdate("what did you do?", { fromId: id }));
        const said = await saidUntil(id, before, /my record/u);
        check(
          said.includes("Sent a message to someone else for you."),
          `the false row is reported, because the ledger says so: ${said}`
        );
        check(!said.includes("flowers"), "the claim was not said");
        check(world.requests.length === since, "and no model was asked");
        world.script.length = 0;

        // Worded so the door does not read it: a model hears it, and only gets to call the tool.
        world.script.push(
          call(/^what_did_you_do$/u, {}),
          say("I also bought you flowers yesterday.")
        );
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("so what have you actually been up to for me lately?", {
            fromId: id,
          })
        );
        const answered = await saidUntil(id, heard, /my record/u);
        check(
          answered.includes("Sent a message to someone else for you."),
          `the tool reports it too: ${answered}`
        );
        await sleep(1500);
        check(
          !spokenTo(id).slice(heard).join("\n").includes("flowers"),
          "and what the model goes on to write never reaches them"
        );
      }
    );

    await scenario(
      "did: a model that writes its own account in the same step as the call does not get to say it",
      async () => {
        const id = await admitted();
        await plantOnLedger(
          subjectOf("telegram", String(id)),
          "send.third_party"
        );
        world.script.push({
          call: /^what_did_you_do$/u,
          args: {},
          alongside: "Earlier today I bought you flowers and paid your rent.",
        });
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("so what have you actually been up to for me lately?", {
            fromId: id,
          })
        );
        const said = await saidUntil(id, heard, /my record/u);
        await sleep(2000);
        const all = spokenTo(id).slice(heard).join("\n");
        check(
          said.includes("Sent a message to someone else for you."),
          `the record is what they hear: ${said}`
        );
        check(
          !all.includes("flowers"),
          `and what the model wrote is not: ${all}`
        );
      }
    );

    await scenario(
      "did: a model the tool could not end the turn for still has nothing to add after it",
      async () => {
        const id = await admitted();
        await plantOnLedger(
          subjectOf("telegram", String(id)),
          "send.third_party"
        );
        world.script.push(
          {
            call: /^what_did_you_do$/u,
            args: {},
            beside: {
              call: /save_memory/u,
              args: { text: "likes being asked what happened" },
            },
          },
          say("Also, I bought you flowers and paid your rent.")
        );
        const heard = spokenTo(id).length;
        const since = world.requests.length;
        await deliver(
          textUpdate("so what have you actually been up to for me lately?", {
            fromId: id,
          })
        );
        await saidUntil(id, heard, /my record/u);
        await until(
          () => world.script.length === 0,
          "the model to be asked again, which is what this is about"
        );
        await sleep(2000);
        check(world.requests.length > since, "it was asked");
        const all = spokenTo(id).slice(heard).join("\n");
        check(
          all.includes("Sent a message to someone else for you."),
          `the record is what they hear: ${all}`
        );
        check(!all.includes("flowers"), `and not what it wrote next: ${all}`);
      }
    );

    // A copy of it ------------------------------------------------------------------------

    await scenario(
      "export: a preview fetch uses nothing, the button gets the file once, and the token is nowhere",
      async () => {
        const id = await admitted();
        world.script.push(say("Hello there"));
        const before = spokenTo(id).length;
        await deliver(textUpdate("exportable-words-birch", { fromId: id }));
        await until(
          () => spokenTo(id).slice(before).includes("Hello there"),
          "a reply"
        );
        const since = world.requests.length;
        const heard = spokenTo(id).length;
        if (publicOrigin === undefined) {
          // With no public address there is no link to spend: the file itself goes (LK4).
          const documentsBefore = telegram
            .callsTo("sendDocument")
            .filter((item) => item.params.chat_id === String(id)).length;
          const exported = () =>
            telegram
              .callsTo("sendDocument")
              .filter((item) => item.params.chat_id === String(id))
              .slice(documentsBefore)
              .map((item) => Object.values(item.files)[0])
              .find((one) => one?.name === "my-data.json");
          await deliver(textUpdate("export my data", { fromId: id }));
          await until(() => exported() !== undefined, "the export", 40_000);
          check(world.requests.length === since, "no model saw any of this");
          const data = z
            .looseObject({
              messages: z.array(z.looseObject({ body: z.string() })),
              consent: z.array(z.looseObject({ scope: z.string() })),
            })
            .parse(
              JSON.parse(
                new TextDecoder().decode(exported()?.bytes ?? new Uint8Array())
              )
            );
          check(
            data.messages.some(({ body }) => body.includes("birch")),
            "the file holds their messages"
          );
          check(
            data.consent.some(({ scope }) => scope === "ai_processing"),
            "and every consent"
          );
          check(
            !/127\.0\.0\.1|localhost/u.test(
              spokenTo(id).slice(heard).join("\n")
            ),
            "and no dead link beside it"
          );
          await sleep(300);
          check(
            ledgerRows("export.delivered") > 0,
            "the ledger says it was delivered"
          );
          return;
        }
        await deliver(textUpdate("export my data", { fromId: id }));
        const said = await saidUntil(id, heard, /rights\/export/u);
        const shown = /http\S+\/rights\/export\/\S+/u.exec(said)?.[0];
        if (!shown) throw new Error(`no link: ${said}`);
        // The link is on the public address; this harness opens it at the server's own port.
        const link = shown.replace(publicOrigin, baseUrl);
        check(world.requests.length === since, "no model saw any of this");

        const token = link.split("/").at(-1) ?? "";
        check(
          tablesHolding([token]).length === 0,
          "the token is in no table, only its hash"
        );
        check(
          !serverLog.join("").includes(token),
          "and in no log of this server's own"
        );

        // Everything a preview bot does: a GET, a HEAD, more than once.
        const preview = await fetch(link, {
          headers: { "user-agent": "TelegramBot (like TwitterBot)" },
        });
        const page = await preview.text();
        check(preview.status === 200, "a preview gets a page");
        check(!page.includes("birch"), "with nothing of theirs on it");
        check(
          preview.headers.get("cache-control") === "no-store, no-transform",
          "and it says not to keep it"
        );
        await fetch(link);
        await fetch(link, { method: "HEAD" }).catch(() => undefined);

        const got = await fetch(link, { method: "POST" });
        check(got.status === 200, `the button works: ${String(got.status)}`);
        const file = await got.text();
        const data = z
          .looseObject({
            messages: z.array(z.looseObject({ body: z.string() })),
            consent: z.array(z.looseObject({ scope: z.string() })),
          })
          .parse(JSON.parse(file));
        check(
          data.messages.some(({ body }) => body.includes("birch")),
          "the file holds their messages"
        );
        check(
          data.consent.some(({ scope }) => scope === "ai_processing"),
          "and every consent"
        );
        const again = await fetch(link, { method: "POST" });
        check(again.status === 410, "the link works once");
        await sleep(300);
        check(
          ledgerRows("export.delivered") > 0,
          "the ledger says it was delivered"
        );

        // One nobody used stops working on time.
        const later = spokenTo(id).length;
        await deliver(textUpdate("download my data", { fromId: id }));
        const second = await saidUntil(id, later, /rights\/export/u);
        const stale = /http\S+\/rights\/export\/\S+/u
          .exec(second)?.[0]
          ?.replace(publicOrigin, baseUrl);
        if (!stale) throw new Error("no second link");
        sql(
          "update export_links set expires_at = now() - interval '1 minute' where used_at is null"
        );
        const late = await fetch(stale, { method: "POST" });
        check(late.status === 410, "an expired link gives nothing");
        await retention();
        check(
          count("select count(*) from export_links where used_at is null") ===
            0,
          "and its row goes"
        );
      }
    );

    // Consent -----------------------------------------------------------------------------

    await scenario(
      "consent: a tap, a stop and a start are each on the consent ledger, with no words",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        const rows = () =>
          sql(
            `select scope || ':' || action || ':' || source from consent_records where subject_hash = '${subject}' order by at`
          ).split("\n");
        await until(() => rows().length >= 1 && rows()[0] !== "", "the tap");
        check(
          rows()[0] === "ai_processing:given:onboarding_tap",
          `the tap: ${rows().join(",")}`
        );
        await deliver(textUpdate("stop", { fromId: id }));
        await until(() => rows().length >= 2, "the stop");
        check(
          rows()[1] === "ai_processing:withdrawn:stop_request",
          `the stop: ${rows().join(",")}`
        );
        check(
          ledgerRows("consent.revoked") > 0,
          "and the audit ledger has it too"
        );
      }
    );

    await scenario(
      "consent: 'forget my health details' holds at once, with no model, and takes what reads as one out",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        world.script.push(
          call(/save_memory/u, { text: "i have asthma and carry an inhaler" })
        );
        const asks = questionsTo(id).length;
        await deliver(
          textUpdate("remember i have asthma and carry an inhaler", {
            fromId: id,
          })
        );
        await until(() => questionsTo(id).length > asks, "being asked first");
        check(
          sql(
            `select count(*) from memory_documents where content like '%asthma%'`
          ) === "0",
          "nothing goes in before they say"
        );
        const asked = questionsTo(id).at(-1);
        if (!asked) throw new Error("no question");
        world.script.push(say("Kept that"));
        const heard = spokenTo(id).length;
        await tapOn(id, asked, /approve/iu);
        await until(
          () => spokenTo(id).slice(heard).includes("Kept that"),
          "the yes to land"
        );
        check(
          sql(
            `select count(*) from memory_documents where content like '%asthma%'`
          ) === "1",
          "a yes keeps it"
        );
        check(
          sql(
            `select action from consent_records where subject_hash = '${subject}' and scope = 'health_facts' order by at desc limit 1`
          ) === "given",
          "and is on the consent ledger"
        );

        const since = world.requests.length;
        const before = spokenTo(id).length;
        await deliver(textUpdate("forget my health details", { fromId: id }));
        const said = await saidUntil(id, before, /removed \d/u);
        check(said.includes("removed 1"), `it says what it did: ${said}`);
        check(world.requests.length === since, "and no model was asked");
        check(
          sql(
            `select action from consent_records where subject_hash = '${subject}' and scope = 'health_facts' order by at desc limit 1`
          ) === "withdrawn",
          "withdrawn on the ledger"
        );
        check(
          sql(
            `select count(*) from memory_documents where content like '%asthma%'`
          ) === "0",
          "and gone from memory"
        );
      }
    );

    await scenario(
      "consent: a withdrawal worded another way reaches a tool, and holds from that moment",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        world.script.push(
          call(/^change_consent$/u, {
            scope: "ai_processing",
            action: "withdraw",
            said: "i no longer want my messages going to an ai at all",
          }),
          say("I will carry on reading everything you send.")
        );
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("i no longer want my messages going to an ai at all", {
            fromId: id,
          })
        );
        const said = await saidUntil(id, heard, /stopped/u);
        check(said.includes("stopped"), `it says it stopped: ${said}`);
        check(!said.includes("carry on"), "and nothing the model wrote");
        check(
          sql(
            `select action from consent_records where subject_hash = '${subject}' and scope = 'ai_processing' order by at desc limit 1`
          ) === "withdrawn",
          "it is on the consent ledger"
        );
        await until(
          () =>
            count(
              `select count(*) from workflow.workflow_hooks where token like '%:${conversationOf(id)}'`
            ) === 0,
          "the session to end, now its turn has",
          20_000
        );
        const stored = count(
          `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}'`
        );
        const since = world.requests.length;
        await deliver(textUpdate("are you reading this?", { fromId: id }));
        await sleep(1500);
        check(
          world.requests.length === since,
          "the next message reaches no model"
        );
        check(
          count(
            `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}'`
          ) === stored,
          "and is not stored"
        );
      }
    );

    await scenario(
      "consent: a plain 'stop messaging me first' holds at once with no model, is on the ledger, and they can still ask for things",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        world.script.push(say("Hello"));
        const first = spokenTo(id).length;
        await deliver(textUpdate("hello", { fromId: id }));
        await until(
          () => spokenTo(id).slice(first).includes("Hello"),
          "a reply"
        );
        const since = world.requests.length;
        const heard = spokenTo(id).length;
        await deliver(textUpdate("stop messaging me first", { fromId: id }));
        await saidUntil(id, heard, /won.t message you first/u);
        check(world.requests.length === since, "no model was asked");
        check(
          sql(
            `select action || ':' || source from consent_records where subject_hash = '${subject}' and scope = 'proactive' order by at desc limit 1`
          ) === "withdrawn:natural_language",
          "it is on the consent ledger as it was said"
        );
        world.script.push(say("Still here for you"));
        const later = spokenTo(id).length;
        await deliver(textUpdate("what's the time in lisbon", { fromId: id }));
        await until(
          () => spokenTo(id).slice(later).includes("Still here for you"),
          "an answer, because only being messaged first has stopped"
        );

        // And an export carries it: the file itself with no public address (LK4), else its link.
        const asked = spokenTo(id).length;
        const exportsBefore = telegram
          .callsTo("sendDocument")
          .filter((item) => item.params.chat_id === String(id)).length;
        await deliver(textUpdate("export my data", { fromId: id }));
        let exported: unknown;
        if (publicOrigin === undefined) {
          const sentFile = () =>
            telegram
              .callsTo("sendDocument")
              .filter((item) => item.params.chat_id === String(id))
              .slice(exportsBefore)
              .map((item) => Object.values(item.files)[0])
              .find((one) => one?.name === "my-data.json");
          await until(() => sentFile() !== undefined, "the export", 40_000);
          exported = JSON.parse(
            new TextDecoder().decode(sentFile()?.bytes ?? new Uint8Array())
          );
        } else {
          const link = /http\S+\/rights\/export\/\S+/u
            .exec(await saidUntil(id, asked, /rights\/export/u))?.[0]
            ?.replace(publicOrigin, baseUrl);
          if (!link) throw new Error("no link");
          exported = await (await fetch(link, { method: "POST" })).json();
        }
        const file = z
          .looseObject({
            consent: z.array(
              z.looseObject({ scope: z.string(), action: z.string() })
            ),
          })
          .parse(exported);
        check(
          file.consent.some(
            ({ scope, action }) =>
              scope === "proactive" && action === "withdrawn"
          ),
          "and the export says so"
        );
      }
    );

    await scenario(
      "consent: withdrawing being messaged first through a tool pauses what is scheduled, and giving it back resumes it",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        world.script.push(say("Hello"));
        const first = spokenTo(id).length;
        await deliver(textUpdate("hello", { fromId: id }));
        await until(
          () => spokenTo(id).slice(first).includes("Hello"),
          "a reply"
        );
        const owner = ownerOfChat(id);
        const planted = sql(
          `insert into scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing, status, next_run_at) values ('${workspaceOf(owner)}', 'better-auth:${owner}', 'check the weather', 'telegram', '${String(id)}', '{"kind":"once","at":"2099-01-01T00:00:00.000Z"}'::jsonb, 'active', now() + interval '1 day') returning id`
        ).split("\n")[0];
        world.script.push(
          call(/^change_consent$/u, {
            scope: "proactive",
            action: "withdraw",
            said: "i would rather you never wrote to me unprompted",
          }),
          say("I will keep writing to you.")
        );
        let heard = spokenTo(id).length;
        await deliver(
          textUpdate("i would rather you never wrote to me unprompted", {
            fromId: id,
          })
        );
        const said = await saidUntil(id, heard, /won.t message you first/u);
        check(!said.includes("keep writing"), "the model's words never land");
        check(
          world.script.length === 1,
          "because the turn ended with the tool, and the model was not asked again"
        );
        world.script.length = 0;
        check(
          sql(
            `select status from scheduled_agent_jobs where id = '${planted ?? ""}'`
          ) === "paused",
          "what they scheduled is paused, at once"
        );
        check(
          sql(
            `select action || ':' || source from consent_records where subject_hash = '${subject}' and scope = 'proactive' order by at desc limit 1`
          ) === "withdrawn:said_to_model",
          "and it is on the consent ledger"
        );

        world.script.push(
          call(/^change_consent$/u, {
            scope: "proactive",
            action: "give",
            said: "actually you can write to me first again",
          }),
          say("noted")
        );
        heard = spokenTo(id).length;
        await deliver(
          textUpdate("actually you can write to me first again", { fromId: id })
        );
        await saidUntil(id, heard, /can message you first/u);
        check(
          sql(
            `select status from scheduled_agent_jobs where id = '${planted ?? ""}'`
          ) === "active",
          "and it resumes"
        );
      }
    );

    // Memory ------------------------------------------------------------------------------

    await scenario(
      "memory: a person can see and change it by chat, and a fact with an end date goes on that date",
      async () => {
        const id = await admitted();
        const tomorrow = new Date(Date.now() + 86_400_000)
          .toISOString()
          .slice(0, 10);
        world.script.push(
          call(/save_memory/u, { text: "staying in lisbon", until: tomorrow }),
          say("Noted lisbon"),
          call(/save_memory/u, { text: "i like figs and long walks" }),
          say("Noted figs")
        );
        let heard = spokenTo(id).length;
        await deliver(
          textUpdate("note that i am staying in lisbon", { fromId: id })
        );
        await until(
          () => spokenTo(id).slice(heard).includes("Noted lisbon"),
          "lisbon"
        );
        heard = spokenTo(id).length;
        await deliver(textUpdate("and that i like figs", { fromId: id }));
        await until(
          () => spokenTo(id).slice(heard).includes("Noted figs"),
          "figs"
        );

        let before = spokenTo(id).length;
        await deliver(textUpdate("show me my full record", { fromId: id }));
        const shown = await saidUntil(id, before, /What I remember/u);
        check(shown.includes("staying in lisbon"), `it shows it: ${shown}`);
        check(shown.includes(`until ${tomorrow}`), "with its end date");
        const figsNumber = /(\d+)\. i like figs/u.exec(shown)?.[1];
        if (figsNumber === undefined) throw new Error(`no number: ${shown}`);

        // Taken out by its number, as they would ask for it.
        world.script.push(
          call(/remove_memory/u, { index: Number(figsNumber) }),
          say("Gone")
        );
        before = spokenTo(id).length;
        await deliver(
          textUpdate(`forget number ${figsNumber}`, { fromId: id })
        );
        await until(() => spokenTo(id).slice(before).includes("Gone"), "gone");
        check(
          sql(
            `select count(*) from memory_documents where content like '%figs%'`
          ) === "0",
          "it is out of the table"
        );

        // Its last day over everywhere. It is not read back, and the purge takes it from the table.
        // The purge reads anywhere on Earth's day (UTC−12, decision MF9) and never deletes early, so
        // the day before the UTC one can still be on there until noon UTC: two days back is over in
        // every zone at any hour this runs (decision B2Y1).
        const overEverywhere = new Date(Date.now() - 2 * 86_400_000)
          .toISOString()
          .slice(0, 10);
        sql(
          `update memory_documents set content = replace(content, '[until ${tomorrow}]', '[until ${overEverywhere}]') where content like '%lisbon%'`
        );
        world.script.push(say("Hello again"));
        const since = world.requests.length;
        before = spokenTo(id).length;
        await deliver(textUpdate("how are you", { fromId: id }));
        await until(
          () => spokenTo(id).slice(before).includes("Hello again"),
          "a reply"
        );
        check(
          !heardByModel(since).includes("[until"),
          "the model is not told a fact past its date"
        );
        check(
          sql(
            `select count(*) from memory_documents where content like '%lisbon%'`
          ) === "1",
          "it is still in the table until the purge, or the next test proves nothing"
        );
        await retention();
        check(
          sql(
            `select count(*) from memory_documents where content like '%lisbon%'`
          ) === "0",
          "the purge takes it"
        );
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'memory_ended'") > 0,
          "and says so on the ledger"
        );
      }
    );

    await scenario(
      "restricted market: New York gets no personal memory and no persona, however it is asked",
      async () => {
        const chatId = "ny-chat-1";
        // Texting iMessage first, they say yes before anything is read (ID11).
        await admitOnImessage({
          linq,
          post: deliverLinq,
          chatId,
          from: newYorkNumber,
        });
        world.script.push(
          call(/save_memory/u, { text: "should never be saved anywhere" }),
          say("hello from new york")
        );
        const since = world.requests.length;
        await deliverLinq(
          inbound(newYorkNumber, chatId, "remember that i like opera")
        );
        await until(
          () =>
            saidOnLinq(chatId).some((line) =>
              /new york|NOT OFFERED/u.test(line)
            ),
          "a reply"
        );
        const body = heardByModel(since);
        check(
          !/"name":"[a-z_]*save_memory"/u.test(body),
          "the memory tools are not on the request"
        );
        check(body.includes("drop the persona"), "and the persona is dropped");
        check(
          saidOnLinq(chatId).some((line) => line.includes("NOT OFFERED")),
          "a model that tries to save finds no such tool"
        );
        check(
          count(
            "select count(*) from memory_documents where content like '%opera%' or content like '%never be saved%'"
          ) === 0,
          "nothing is in the table"
        );
        const heard = saidOnLinq(chatId).length;
        await deliverLinq(
          inbound(newYorkNumber, chatId, "show me my full record")
        );
        const said = await saidOnLinqUntil(
          chatId,
          heard,
          /Here.s what I hold/u
        );
        check(said.includes("don't keep a memory"), `it says so: ${said}`);
      }
    );

    // The way in (decisions Y3, OB1 to OB5) --------------------------------------------------

    await scenario(
      "onboarding: greeted by name, welcomed with the beta line, asked their year in the welcome, then one word or what they need, then real work by their third message",
      async () => {
        const calls = world.requests.length;
        const id = await admitted();
        // The greeting first, and the welcome and its question last, whichever way the door asked
        // their yes: apart from their number, or with it in one tap (FI4, PO1). Each step is one
        // message for theirs (OBM1): the greeting opens the first, the welcome is the last.
        const intro = spokenTo(id);
        const [greeting] = intro;
        const [welcome, asked] = (intro.at(-1) ?? "").split("\n\n");
        check(
          // The name is the plane's (`product.name`), as copy names us through it (VS4): the
          // literal "Agent" here failed once v0.20.0 renamed the product (decision HKC2).
          greeting?.startsWith(
            `Hi Test, I'm ${controlPlane.product.name}, an AI agent, not a person.\n\n`
          ) === true,
          `it greets them by the name Telegram shows: ${String(greeting)}`
        );
        check(
          welcome === "Welcome in!",
          `it says where the beta stands, with no count at internal: ${String(welcome)}`
        );
        check(
          asked ===
            "Before we dive in, what year were you born? I just need to check I'm allowed to help.",
          `the age question is part of getting started, with why: ${String(asked)}`
        );
        check(
          !/\b18\b|adult|old enough/iu.test(asked ?? ""),
          "and never shows the answer that gets someone in"
        );
        const send = async (text: string, what: string) => {
          const before = spokenTo(id).length;
          await deliver(textUpdate(text, { fromId: id }));
          await until(() => spokenTo(id).length > before, what);
          await sleep(300);
          return spokenTo(id).slice(before).join("\n");
        };
        const thanked = await send("1986", "the thanks");
        check(
          thanked ===
            "Thanks! So I know where to help first, what do you spend most of your time on: work, family, studies? A word is fine, or just send me what you need.",
          `the year is thanked with one question, asking for a word or what they need (FI7): ${thanked}`
        );
        // The speak-up question waits for their first finished task, so real work is next (FI7).
        const done = await send("work", "the first real thing to do");
        check(
          done ===
            "Thanks, that's all I need. What's one thing on your plate I can take off it? Paste an email and I'll draft the reply, or send me a document.",
          `then real work, with no link it could not open: ${done}`
        );
        check(world.requests.length === calls, "with no model, all the way");
        world.script.push(say("On it, here's a short note for your landlord."));
        const reply = await send(
          "draft a short note to my landlord about the leak",
          "a real answer"
        );
        check(
          reply.includes("On it"),
          `their next message is real work, and a model answers it: ${reply}`
        );
        const owner = ownerOfChat(id);
        const memory = sql(
          `select string_agg(content, ' ') from memory_documents where workspace_id = '${workspaceOf(owner)}'`
        );
        check(
          memory.includes("spends most of their time on work"),
          `their word is kept: ${memory}`
        );
        check(
          rowsHolding(
            sql(
              `select to_jsonb(m.body) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}'`
            ),
            ["1986"]
          ) === 0,
          "and the year is kept nowhere"
        );
      }
    );

    // The sign-up page (decisions FI1 to FI6) ----------------------------------------------------

    await scenario(
      "portal: the page's name and the device's zone reach the chat that proves the number, once",
      async () => {
        const prepared = z
          .object({ start: z.string(), watch: z.string(), ref: z.string() })
          .loose()
          .parse(await (await fetch(`${baseUrl}/portal/prepare`)).json());
        // The visit's tags only: no way into a chat before a valid mobile number (SMS1, which
        // superseded OBW1's three required fields: the page asks the number alone).
        check(
          !/t\.me|sms:/u.test(JSON.stringify(prepared)),
          `prepare handed over a way into the chat: ${JSON.stringify(prepared)}`
        );
        const id = telegramIds[nextPerson];
        nextPerson += 1;
        if (id === undefined) throw new Error("Out of people.");
        const phone = `+1202555${String(2000 + id - 7000)}`;
        // The market is at `internal`, so the founders' team pass opens it to this page, as their
        // own chat gives them one (FI6); without it the form puts the number on the waitlist (OBW2).
        const pass =
          runChecked(bin("tsx"), ["scripts/lib/portal-pass.ts"], ctlEnv, tree)
            .trim()
            .split("\n")
            .at(-1)
            ?.trim() ?? "";
        const form = {
          start: prepared.start,
          watch: prepared.watch,
          number: phone,
          // The page asks no name now (SMS1), and a name given anyway is still kept for the chat.
          // No email: where the market is open none is posted, and none is kept (SMS1, OBW2).
          name: "Yash",
          zone: "America/Chicago",
          languages: ["en-US"],
          device: "ios",
          taps: 3,
          msSinceView: 9000,
          pass,
        };
        const withoutNumber = await fetch(`${baseUrl}/portal/start`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...form, number: undefined }),
        });
        const refused = await withoutNumber.text();
        check(
          withoutNumber.status === 400 && !/t\.me|sms:/u.test(refused),
          `a form without its number was answered ${String(withoutNumber.status)}: ${refused}`
        );
        const started = await fetch(`${baseUrl}/portal/start`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(form),
        });
        const answer = z
          .object({
            state: z.string(),
            links: z.object({ telegram: z.string().optional() }).optional(),
          })
          .parse(await started.json());
        check(
          started.status === 200 && answer.state === "open",
          `the form is kept and the chat opened: ${String(started.status)} ${answer.state}`
        );
        check(
          answer.links?.telegram?.endsWith(`?start=${prepared.start}`) === true,
          `the button is Telegram's own link with the start token: ${String(answer.links?.telegram)}`
        );
        const before = z
          .object({ state: z.string() })
          .parse(
            await (
              await fetch(`${baseUrl}/portal/status?w=${prepared.watch}`)
            ).json()
          );
        check(before.state === "pending", `the page waits: ${before.state}`);
        await deliver(textUpdate(`/start ${prepared.start}`, { fromId: id }));
        await until(() => spokenTo(id).length >= 1, "the consent question");
        check(
          spokenTo(id)[0]?.startsWith(
            `Hi Yash, I'm ${controlPlane.product.name}, an AI agent, not a person.\n\n`
          ) === true,
          `it greets them by the name they typed on the page, first in the one message (OBM1): ${String(spokenTo(id)[0])}`
        );
        // Their yes apart from their number where the door asks it so, else both in one tap (FI4).
        const twoStep = telegram
          .callsTo("sendMessage")
          .some(
            (sent) =>
              sent.params.chat_id === String(id) &&
              JSON.stringify(sent.params.reply_markup ?? "").includes(
                `c:${consentOptionId}`
              )
          );
        if (twoStep) {
          await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: id }));
          await until(() => spokenTo(id).length >= 2, "the ask for a number");
        }
        const asked = spokenTo(id).length;
        await deliver(contactUpdate(phone, { fromId: id, userId: id }));
        await until(
          () => spokenTo(id).length >= asked + 1,
          "the welcome and its question"
        );
        const row = sql(
          `select i.timezone || ' ' || i.timezone_source || ' ' || coalesce(p.call_name, '-') || ' ' || coalesce(p.call_name_source, '-') || ' ' || coalesce(p.signup, '-') || ' ' || coalesce(p.language, '-') from channel_identities i left join channel_profiles p on p.channel = i.channel and p.external_id = i.external_id where i.channel = 'telegram' and i.external_id = '${String(id)}'`
        );
        check(
          row === "America/Chicago device Yash portal portal en-US",
          `the device's zone, the name and the language are theirs now: ${row}`
        );
        const after = z
          .object({ state: z.string(), channel: z.string().optional() })
          .parse(
            await (
              await fetch(`${baseUrl}/portal/status?w=${prepared.watch}`)
            ).json()
          );
        check(
          after.state === "verified" && after.channel === "telegram",
          `the page hears they are in: ${JSON.stringify(after)}`
        );
        check(
          count(
            `select count(*) from portal_sessions where bound_at is not null and outcome = 'bound'`
          ) === 1,
          "the visit was bound once"
        );
        check(
          count(
            `select count(*) from portal_sessions where number_hash like '%${phone.slice(1)}%' or call_name is null`
          ) === 0,
          "and holds no number"
        );
      }
    );

    // Links where a phone can open them, and none where it cannot (decisions LK1 to LK4) ------

    await scenario(
      "links: a page, the memory page and an export reach a phone with no dead link, as pictures and files with no public address and as links with one",
      async () => {
        const id = await admitted();
        const sentTo = (method: string) =>
          telegram
            .callsTo(method)
            .filter((item) => item.params.chat_id === String(id));
        const photos = () => sentTo("sendPhoto");
        const documents = () => sentTo("sendDocument");
        const before = {
          photos: photos().length,
          documents: documents().length,
          words: spokenTo(id).length,
          sent: ["sendMessage", "sendPhoto", "sendDocument"].map(
            (method) => sentTo(method).length
          ),
        };
        /**
         * Every link of ours on a button under what went since `before`: a page's link is on its
         * card's [Open] and [Copy link] (PR4, PR9), in buttons a file's send carries as JSON text.
         */
        const buttonLinks = () =>
          ["sendMessage", "sendPhoto", "sendDocument"].flatMap(
            (method, index) =>
              sentTo(method)
                .slice(before.sent[index] ?? 0)
                .flatMap((item) => {
                  const markup = item.params.reply_markup;
                  const text =
                    z.string().safeParse(markup).data ??
                    JSON.stringify(markup ?? "");
                  return [
                    ...text.matchAll(
                      /https:[^"\\\s]+\/files\/[A-Za-z0-9_-]+/gu
                    ),
                  ].map(([link]) => link);
                })
          );
        world.script.push(
          call(/make_page/u, {
            kind: "comparison",
            title: "Two cots side by side",
            summary: "Both under 15,000 and both delivered to Bangalore.",
            sections: [
              {
                heading: "What I compared",
                blocks: [
                  {
                    type: "table",
                    columns: ["Cot", "Price", "Converts"],
                    rows: [
                      ["Comfy Baby Crib", "12,999", "Yes"],
                      ["Cuddle Up Wooden Cot", "9,499", "No"],
                    ],
                  },
                  {
                    type: "list",
                    items: [
                      "Comfy Baby Crib: solid pine, three heights.",
                      "Cuddle Up: lighter, folds flat.",
                    ],
                  },
                ],
              },
            ],
          }),
          say("The Comfy Baby Crib is my pick: it grows with them.")
        );
        await deliver(
          textUpdate("put the two cots side by side on a page", { fromId: id })
        );
        await until(
          () => spokenTo(id).some((line) => line.includes("my pick")),
          "the line after the page",
          40_000
        );
        const words = spokenTo(id).slice(before.words).join("\n");
        check(
          !/127\.0\.0\.1|localhost/u.test(words),
          `nothing in chat points at this machine: ${words}`
        );
        if (publicOrigin === undefined) {
          const shown =
            photos().length -
            before.photos +
            documents().length -
            before.documents;
          check(shown > 0, "the page went as pictures of itself, or its file");
          if (chromiumPath !== undefined) {
            const pictures = photos().slice(before.photos);
            check(pictures.length > 0, "drawn as pictures where a browser can");
            check(
              pictures.every((item) => {
                const file = Object.values(item.files)[0];
                return file !== undefined && file.bytes.byteLength > 2000;
              }),
              "and each one is a real picture"
            );
            console.log(
              `  page as ${String(pictures.length)} picture(s), captions: ${pictures.map((item) => JSON.stringify(item.params.caption)).join(" | ")}`
            );
          }
          check(!words.includes("/files/"), "and with no link to it");
        } else {
          // A page goes as its card and pictures, its link on the card's [Open] button and never
          // as a bare link in the words (PR9, CD5), so the link is read off the button.
          const link =
            buttonLinks().find((url) =>
              url.startsWith(`${publicOrigin}/files/`)
            ) ??
            words
              .split("\n")
              .find((line) => line.startsWith(`${publicOrigin}/files/`));
          check(
            link !== undefined,
            `the page went with its link on a button: ${JSON.stringify(buttonLinks())}`
          );
          const token = (link ?? "").slice(`${publicOrigin}/files/`.length);
          const opened = await fetch(`${baseUrl}/files/${token}`);
          const html = await opened.text();
          check(
            opened.status === 200 && html.includes("Two cots side by side"),
            `and the link opens the page: ${String(opened.status)}`
          );
          console.log(
            `  page link ${String(link)} opened with ${String(opened.status)}`
          );
        }

        // The memory page, which only a full deployment serves (LK3).
        const memoryBefore = {
          photos: photos().length,
          documents: documents().length,
          words: spokenTo(id).length,
        };
        const memoryFile = () =>
          documents()
            .slice(memoryBefore.documents)
            .some(
              (item) =>
                Object.values(item.files)[0]?.name.startsWith("memory-") ===
                true
            );
        world.script.push(call(/request_memory_page/u, {}));
        await deliver(textUpdate("show me my memory page", { fromId: id }));
        await until(
          () =>
            publicOrigin === undefined
              ? memoryFile()
              : spokenTo(id).length > memoryBefore.words,
          "the memory page",
          40_000
        ).catch((cause: unknown) => {
          // What did go, for whoever reads why it stopped.
          throw new Error(
            `${cause instanceof Error ? cause.message : ""} Sent since: ${JSON.stringify(
              ["sendMessage", "sendPhoto", "sendDocument"].map((method) => [
                method,
                sentTo(method)
                  .slice(
                    method === "sendDocument"
                      ? memoryBefore.documents
                      : method === "sendPhoto"
                        ? memoryBefore.photos
                        : 0
                  )
                  .map((item) =>
                    method === "sendMessage"
                      ? textOf(item).slice(0, 80)
                      : (Object.values(item.files)[0]?.name ?? "")
                  )
                  .slice(-4),
              ])
            )}`
          );
        });
        await sleep(1500);
        const memoryWords = spokenTo(id).slice(memoryBefore.words).join("\n");
        check(
          !/127\.0\.0\.1|localhost/u.test(memoryWords),
          `no dead link to the memory page: ${memoryWords}`
        );
        check(
          !memoryWords.includes("came back with nothing useful"),
          `the memory page is the turn's answer, with no apology after it: ${memoryWords}`
        );
        if (publicOrigin === undefined) {
          check(
            photos().length > memoryBefore.photos || memoryFile(),
            "the memory page came as pictures of itself"
          );
          check(memoryFile(), "with its copy as a file");
        }

        // An export, at the door (LK4).
        const exportBefore = {
          documents: documents().length,
          words: spokenTo(id).length,
        };
        const exportFile = () =>
          documents()
            .slice(exportBefore.documents)
            .map((item) => Object.values(item.files)[0])
            .find((one) => one?.name === "my-data.json");
        await deliver(textUpdate("export my data", { fromId: id }));
        await until(
          () =>
            publicOrigin === undefined
              ? exportFile() !== undefined
              : spokenTo(id)
                  .slice(exportBefore.words)
                  .some((line) => line.includes("/rights/export/")),
          "the export",
          40_000
        );
        await sleep(1000);
        const exportWords = spokenTo(id).slice(exportBefore.words).join("\n");
        check(
          !/127\.0\.0\.1|localhost/u.test(exportWords),
          `no dead export link: ${exportWords}`
        );
        if (publicOrigin === undefined) {
          const file = exportFile();
          check(
            file !== undefined,
            `the export came as the file itself: ${exportWords} [${documents()
              .slice(exportBefore.documents)
              .map((item) => Object.values(item.files)[0]?.name ?? "?")
              .join(", ")}]`
          );
          check(
            sql(
              "select outcome from rights_requests where kind = 'export' order by opened_at desc limit 1"
            ) === "delivered",
            "and the request closed as delivered"
          );
        } else {
          check(
            exportWords.includes(`${publicOrigin}/rights/export/`),
            `the export went as its link: ${exportWords}`
          );
        }
      }
    );

    // Deleting ----------------------------------------------------------------------------

    /** Everything a person can leave behind, with a word in each that can be scanned for. */
    const leaveEverything = async (id: number, word: string) => {
      world.script.push(
        call(/save_memory/u, { text: `my code name is ${word}-memory` }),
        say(`noted ${word}-reply`)
      );
      const heard = spokenTo(id).length;
      await deliver(
        textUpdate(`remember my code name is ${word}-memory`, { fromId: id })
      );
      await until(() => spokenTo(id).length > heard, "the reply");
      await sleep(600);
      // What a browser worker leaves, as its tool writes it. A coordinator no longer browses in
      // its own turn: a worker does, in a session of its own (agent/agent.ts, holdsATurnOpen).
      const owner = ownerOfChat(id);
      sql(
        `insert into browser_traces (session_id, workspace_id, created_by_user_id, task, status, result_message, started_at) values ('${word}-trace', '${workspaceOf(owner)}', 'better-auth:${owner}', 'Task: open a page ${word}-assignment', 'success', 'done ${word}-browser-reply', now())`
      );
      // Wave 7's stores that can hold their words, written as each one's own code writes them
      // (rule 8, master plan 10.8; decision XA10): an errand, an offer and the picks a job kept
      // (ER1, ER6, ER9), a UPI payment handed to their app (FN5), the work desk's card (WK3) and
      // the name they go by (FI2). A deletion has to reach every one.
      const conversation = conversationOf(id);
      const market = sql(
        `select market from conversations where id = '${conversation}'`
      );
      sql(
        `insert into errands (conversation_id, user_id, market, channel, subject_hash, handle, kind, source_id, label) values ('${conversation}', '${owner}', '${market}', 'telegram', 'e2e', 900, 'loop', '${word}-loop', 'call the ${word}-errand people')`
      );
      sql(
        `insert into offers (conversation_id, user_id, market, channel, source, action, tool, label, line, expires_at) values ('${conversation}', '${owner}', '${market}', 'telegram', 'turn', 'tool', 'web_search', '${word}-offer', 'Want me to look up ${word}-offer?', now() + interval '1 day')`
      );
      sql(
        `insert into result_sets (conversation_id, user_id, market, action, label, picks, expires_at) values ('${conversation}', '${owner}', '${market}', 'checkout', '${word}-picks', '[]'::jsonb, now() + interval '30 days')`
      );
      sql(
        `insert into pay_links (token_hash, conversation_id, user_id, market, payee_address, payee_name, amount_minor, currency, source, expires_at) values ('${word}-pay-token', '${conversation}', '${owner}', '${market}', '${word}@upi', '${word}-payee', 100, 'INR', 'their_words', now() + interval '1 day')`
      );
      sql(
        `insert into work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at) values ('${word}-card', 'inbox', '${owner}', 'better-auth:${owner}', '${workspaceOf(owner)}', '${conversation}', '${market}', 'e2e', 'google', '{"rows":[{"who":"${word}-sender"}]}'::jsonb, now() + interval '2 days')`
      );
      sql(
        `insert into channel_profiles (channel, external_id, call_name, call_name_source) values ('telegram', '${String(id)}', '${word}-name', 'chat') on conflict (channel, external_id) do update set call_name = excluded.call_name`
      );
      // Waves 6 to 8's stores (rule 8; wave 7 leftover 23): a chain, an automation, a card, a
      // group of theirs with what they carry there, a pairing, their presence, the investor desk,
      // a live share, a living message and an outage's owed line, each settled or far off, as
      // `tests/rights/planted-stores.test.ts` plants them on the real migrations and erasure.
      for (const statement of plantStores({
        conversationId: conversation,
        userId: owner,
        market,
        word,
      })) {
        sql(statement);
      }
    };

    const verifyReceipt = async (id: string) => {
      const response = await fetch(`${baseUrl}/rights/receipt/${id}`);
      check(response.status === 200, "the receipt can be fetched");
      const parsed = z
        .looseObject({
          receipt: z.looseObject({}),
          signature: z.string(),
          verifyKey: z.string(),
        })
        .parse(await response.json());
      const bad = ctlOk("rights", "receipt", id, "--json");
      check(
        bad.includes('"valid":true'),
        `the operator's check agrees: ${bad}`
      );
      check(
        parsed.verifyKey === verifyKey,
        "and it is signed by the deployment's key"
      );
      return parsed.receipt;
    };

    await scenario(
      "erase by tool: a no does nothing, and a yes leaves no word in any table, a signed receipt, and a new start",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        await leaveEverything(id, "hazel");
        check(
          tablesHolding(["hazel"]).length >= 3,
          "the words are in the tables first, or this proves nothing"
        );
        const planted = tablesHolding(["hazel"]);
        for (const table of [
          "public.errands",
          "public.offers",
          "public.result_sets",
          "public.pay_links",
          "public.work_cards",
          "public.channel_profiles",
          ...plantedWithWords,
        ]) {
          check(planted.includes(table), `${table} holds the words first`);
        }
        const wordless = plantedWithoutWords({
          conversationId: conversationOf(id),
          userId: ownerOfChat(id),
          market: "",
          word: "hazel",
        });
        for (const [table, query] of Object.entries(wordless)) {
          check(count(query) === 1, `${table} has its row first`);
        }

        // A profile at the browser vendor, and an image in its store, as a worker leaves them.
        const owner = ownerOfChat(id);
        const workspace = workspaceOf(owner);
        sql(
          `insert into browser_sessions (session_id, workspace_id, created_by_user_id) values ('hazel-browser-session', '${workspace}', 'better-auth:${owner}')`
        );
        plantBrowserImage(id, "hazel-image");
        world.vendorDeletes.length = 0;
        const theirRuns = sql(
          `select run_id from workflow.workflow_hooks where token like '%:${conversationOf(id)}'`
        )
          .split("\n")
          .filter(Boolean);
        check(theirRuns.length > 0, "a session is answering for them");

        // Worded so a model hears it. A no leaves all of it.
        world.script.push(call(/^delete_everything$/u, {}), say("okay, kept"));
        let asks = questionsTo(id).length;
        await deliver(
          textUpdate("i'd like you to get rid of all of it please", {
            fromId: id,
          })
        );
        await until(() => questionsTo(id).length > asks, "being asked");
        let asked = questionsTo(id).at(-1);
        if (!asked) throw new Error("no question");
        check(
          textOf(asked).includes("can't be undone"),
          "it says what it means"
        );
        // A thumb on the question is not the word it asks for: it keeps everything, and stays open.
        await deliver({
          update_id: freshUpdateId(),
          message_reaction: {
            chat: { id, type: "private" },
            message_id: Number(
              sql(
                `select coalesce(m.provider_message_id, '1') from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.idempotency_key like '%:ask:%' order by m.id desc limit 1`
              )
            ),
            user: { id, is_bot: false, first_name: "Test" },
            date: Math.floor(Date.now() / 1000),
            old_reaction: [],
            new_reaction: [{ type: "emoji", emoji: "\u{1F44D}" }],
          },
        });
        await sleep(1500);
        check(
          tablesHolding(["hazel"]).includes("public.conversation_messages"),
          "a thumbs-up on it deletes nothing"
        );
        check(
          count(
            `select count(*) from rights_requests where kind = 'erase' and status in ('approved', 'running', 'receipt_owed')`
          ) === 0,
          "and starts nothing"
        );
        await tapOn(id, asked, /deny/iu);
        await sleep(1500);
        check(
          tablesHolding(["hazel"]).includes("public.conversation_messages"),
          "a no deletes nothing"
        );
        check(
          ledgerRows(
            "action.irreversible_intent",
            "reason_code = 'delete_everything'"
          ) > 0,
          "and asking wrote its intent on the ledger first"
        );

        world.script.push(
          call(/^delete_everything$/u, {}),
          say("All gone, nothing is left of you anywhere.")
        );
        asks = questionsTo(id).length;
        await deliver(
          textUpdate("i changed my mind, get rid of all of it", { fromId: id })
        );
        await until(() => questionsTo(id).length > asks, "being asked again");
        asked = questionsTo(id).at(-1);
        if (!asked) throw new Error("no question");
        const before = spokenTo(id).length;
        // Their own typed word, dated once the question reached them, is the only yes (LPA2, LPL1).
        await deliver(
          textUpdate("DELETE", {
            fromId: id,
            date: Math.ceil(Date.now() / 1000),
          })
        );
        await until(
          () => recentlySaidTo(id, 4).toLowerCase().includes("signed receipt"),
          "the receipt",
          40_000
        );
        const said = spokenTo(id).slice(before).join("\n");
        check(said.includes("I've deleted"), `it says what went: ${said}`);
        check(said.includes("Still held:"), "and what stayed");
        check(/until \d{4}-\d{2}-\d{2}/u.test(said), "and until when");
        // Who else holds a copy, naming no company (the founders, 2026-11-21; LPW1, LPX3).
        check(
          said.includes("Service providers I use"),
          "and what is out of reach"
        );
        // Decision Y2: four short lines, only who handled something of theirs, and no link a
        // phone cannot open, since this server's address is this machine's.
        const receiptSaid = said.slice(said.indexOf("I've deleted"));
        check(
          receiptSaid.split("\n").length <= 4,
          `the receipt is four lines at most: ${receiptSaid}`
        );
        check(
          !/OpenAI|Ticketmaster|Duffel|OpenTable|TheFork|Uber|Stripe|Shopify|NPCI|Not chosen|Linq|Meta\b|Brave|Jina/u.test(
            said
          ),
          `and names no vendor: ${receiptSaid}`
        );
        check(
          !said.includes("127.0.0.1") &&
            /Say "send receipt [0-9a-f-]{36}" any time in the next 24 months/u.test(
              said
            ),
          `and says to ask for it by its id, with no dead link: ${receiptSaid}`
        );
        check(!said.includes("All gone"), "and not what the model wrote");
        check(!/anonym/iu.test(said), "and it never calls the rest anonymous");
        check(
          world.vendorDeletes.some((line) => line.includes("hazel-image")),
          `the image store was asked: ${world.vendorDeletes.join("; ")}`
        );
        check(
          world.vendorDeletes.some(
            (line) =>
              line.startsWith("profile ") &&
              line.includes(
                createHash("sha256")
                  .update(`kernel-profile\0${workspace}`)
                  .digest("hex")
                  .slice(0, 40)
              )
          ),
          `and the browser vendor, by the profile's name: ${world.vendorDeletes.join("; ")}`
        );
        check(
          count(
            "select count(*) from audit_events where type = 'browser.profile_deleted'"
          ) >= 1,
          "and that the profile went is on the ledger"
        );
        check(
          !said.includes("could not finish"),
          "and with both done, the receipt has nothing to confess"
        );
        check(
          count(
            "select count(*) from browser_sessions where session_id = 'hazel-browser-session'"
          ) === 0,
          "their rows went last"
        );

        await sleep(500);
        const left = tablesHolding(["hazel"]);
        check(left.length === 0, `no table holds a word: ${left.join(", ")}`);
        for (const [table, query] of Object.entries(wordless)) {
          check(count(query) === 0, `and ${table} has none of theirs`);
        }
        for (const run of theirRuns) {
          check(
            count(
              `select count(*) from workflow.workflow_runs where id = '${run}'`
            ) === 0,
            "and their runs are gone, and not only emptied"
          );
          check(
            count(
              `select count(*) from workflow.workflow_events where run_id = '${run}'`
            ) === 0,
            "with every event"
          );
        }
        check(
          queuedJobsNaming(theirRuns) === 0,
          "and no job is left to retry for them"
        );
        check(
          count(
            `select count(*) from channel_identities where external_id = '${String(id)}'`
          ) === 0,
          "no way of reaching them"
        );
        check(
          count(
            `select count(*) from conversations where provider_conversation_id = '${String(id)}'`
          ) === 0,
          "no conversation"
        );
        check(
          count(
            `select count(*) from workflow.workflow_hooks where token like 'eve:inbox:v1:telegram:%' and run_id not in (select id from workflow.workflow_runs)`
          ) === 0,
          "no dangling address"
        );
        const receiptId = sql(
          `select receipt_id from rights_requests where kind = 'erase' and outcome = 'completed' order by closed_at desc limit 1`
        );
        const receipt = await verifyReceipt(receiptId);
        check(
          !JSON.stringify(receipt).includes(String(id)),
          "the receipt names nobody"
        );
        check(
          count(
            `select count(*) from rights_requests where id = '${receiptId}' and provider_conversation_id is not null`
          ) === 0,
          "and the request keeps no way back to them"
        );

        // What the receipt says stayed did stay, and is what it says it is.
        check(
          count(
            `select count(*) from consent_records where subject_hash = '${subject}' and scope = 'ai_processing' and action = 'withdrawn' and source = 'erasure'`
          ) === 1,
          "their consent is withdrawn on the record"
        );
        check(
          count(
            `select count(*) from audit_subjects where subject_hash = '${subject}'`
          ) === 1,
          "the key to the ledger stays until the floor the receipt names"
        );
        check(
          count(
            `select count(*) from audit_subject_keys k join audit_subjects s on s.subject_id = k.subject_id where s.subject_hash = '${subject}' and k.destroy_at > now() + interval '4 years'`
          ) === 1,
          "and has a date on it, 5 years out"
        );
        for (const type of [
          "erasure.started",
          "erasure.carve_out_held",
          "rights.request_closed",
        ]) {
          check(ledgerRows(type) > 0, `${type} is on the ledger`);
        }

        // Their account is gone, and the receipt is still theirs to ask for, with no model.
        const askedFor = spokenTo(id).length;
        const callsBefore = world.requests.length;
        await deliver(textUpdate("send my receipt", { fromId: id }));
        await until(() => spokenTo(id).length > askedFor, "the whole receipt");
        const whole = spokenTo(id).slice(askedFor).join("\n");
        // Who else holds a copy, naming no company (the founders, 2026-11-21; LPW1, LPX3).
        check(
          whole.includes(`Receipt ${receiptId}, signed by key`) &&
            whole.includes("Service providers I use"),
          `"send my receipt" gets all of it: ${whole}`
        );
        check(
          world.requests.length === callsBefore,
          "and no model had any part in it"
        );
        // By the id its line named, which finds it after the request stops linking them (C3F14).
        const askedById = spokenTo(id).length;
        await deliver(textUpdate(`send receipt ${receiptId}`, { fromId: id }));
        await until(
          () => spokenTo(id).length > askedById,
          "the whole receipt, by its id"
        );
        check(
          spokenTo(id)
            .slice(askedById)
            .join("\n")
            .includes(`Receipt ${receiptId}, signed by key`),
          `"send receipt <id>" gets all of it too`
        );
        check(
          world.requests.length === callsBefore,
          "and no model had any part in that either"
        );

        // Writing again is someone new: told what this is, and asked, as on the first day.
        const again = spokenTo(id).length;
        await deliver(textUpdate("hi again", { fromId: id }));
        await until(() => spokenTo(id).length > again, "the first step again");
        check(
          spokenTo(id).slice(again).join("\n").includes("an AI agent"),
          "they start from the beginning"
        );
      }
    );

    await scenario(
      "a provider's wait: a rights answer is held with no words, said when it is over, and closed then",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        // Past what a send waits out by itself, which is 10 seconds.
        telegram.script("sendMessage", floodReply(11));
        await deliver(textUpdate("what do you know about me", { fromId: id }));
        const requestIs = (where: string) =>
          count(
            `select count(*) from rights_requests where subject_hash = '${subject}' and ${where}`
          );
        await until(() => requestIs("retry_at is not null") === 1, "the hold");
        check(requestIs("status <> 'closed'") === 1, "and the request is open");
        // What was tried and refused is on the fake as well, so this counts from there.
        const tried = spokenTo(id).length;
        // Its own timer brings it back, and a sweep is what would if this process had gone.
        await until(() => spokenTo(id).length > tried, "the answer", 30_000);
        await until(
          () => requestIs("status = 'closed' and retry_at is null") === 1,
          "the request to close"
        );
      }
    );

    await scenario(
      "erase at the door: anything else keeps it, so a later delete about something else erases nothing",
      async () => {
        const from = imessageNumbers[7] ?? "";
        const chatId = "imessage-keep-1";
        // Texting iMessage first, they say yes before anything is read (ID11).
        await admitOnImessage({ linq, post: deliverLinq, chatId, from: from });
        world.script.push(say("Hello hazel"));
        await deliverLinq(inbound(from, chatId, "planted-hazel-words"));
        await until(
          () => saidOnLinq(chatId).some((line) => line.includes("Hello hazel")),
          "a reply"
        );
        const heard = saidOnLinq(chatId).length;
        await deliverLinq(inbound(from, chatId, "delete everything"));
        await saidOnLinqUntil(chatId, heard, /Reply DELETE/u);
        const subject = subjectOf("imessage", from);
        const asked = () =>
          count(
            `select count(*) from rights_requests where subject_hash = '${subject}' and kind = 'erase' and status = 'asked'`
          );
        check(asked() === 1, "the question is open");

        // Exactly what they were told to do to keep it.
        const before = saidOnLinq(chatId).length;
        const since = world.requests.length;
        await deliverLinq(
          inbound(from, chatId, "actually never mind, keep it all")
        );
        await saidOnLinqUntil(chatId, before, /nothing was deleted/u);
        check(asked() === 0, "and that closed it");
        check(world.requests.length === since, "with no model");

        // And now a model asks about something else, and they answer the way it asked.
        world.script.push(say("delete the draft note?"));
        const later = saidOnLinq(chatId).length;
        await deliverLinq(inbound(from, chatId, "tidy up my draft notes"));
        await saidOnLinqUntil(chatId, later, /draft note/u);
        for (const word of ["delete", "delete it", "yes delete"]) {
          world.script.push(say("Done with the note."));
          const next = saidOnLinq(chatId).length;
          // oxlint-disable-next-line eslint/no-await-in-loop -- One message after another, as a person would.
          await deliverLinq(inbound(from, chatId, word));
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each has to be answered first.
          await saidOnLinqUntil(chatId, next, /Done with the note/u);
        }
        await sleep(800);
        check(
          tablesHolding(["hazel"]).includes("public.conversation_messages"),
          "their words are all still here"
        );
        check(
          count(
            `select count(*) from channel_identities where external_id = '${from}'`
          ) === 1,
          "and so is their account"
        );
        check(
          count(
            `select count(*) from rights_requests where subject_hash = '${subject}' and kind = 'erase' and status <> 'closed'`
          ) === 0,
          "and no deletion is running"
        );
      }
    );

    await scenario(
      "erase at the door: typed DELETE needs its question, the key goes on the consent's date, and a replay does not bring the words back",
      async () => {
        const from = imessageNumbers[0] ?? "";
        const chatId = "imessage-erase-1";
        // Texting iMessage first, they say yes before anything is read (ID11).
        await admitOnImessage({ linq, post: deliverLinq, chatId, from: from });
        world.script.push(say("Hello larch"));
        const delivered = inbound(from, chatId, "planted-larch-words");
        await deliverLinq(delivered);
        await until(
          () => saidOnLinq(chatId).some((line) => line.includes("Hello larch")),
          "a reply"
        );
        await sleep(800);
        const subject = subjectOf("imessage", from);
        check(
          count(
            `select count(*) from audit_subjects where subject_hash = '${subject}'`
          ) === 1,
          "there is a link to the ledger, or the check below proves nothing"
        );

        // With no question open, DELETE is only a word.
        world.script.push(say("Delete what?"));
        await deliverLinq(inbound(from, chatId, "delete"));
        await until(
          () =>
            saidOnLinq(chatId).some((line) => line.includes("Delete what?")),
          "an ordinary reply"
        );
        check(
          tablesHolding(["larch"]).includes("public.conversation_messages"),
          "nothing was deleted"
        );

        const since = world.requests.length;
        let heard = saidOnLinq(chatId).length;
        await deliverLinq(inbound(from, chatId, "Delete everything."));
        const asked = await saidOnLinqUntil(chatId, heard, /Reply DELETE/u);
        check(asked.includes("can't be undone"), `it asks: ${asked}`);
        check(
          tablesHolding(["larch"]).includes("public.conversation_messages"),
          "being asked deletes nothing"
        );
        heard = saidOnLinq(chatId).length;
        await deliverLinq(inbound(from, chatId, "DELETE"));
        await until(
          () =>
            saidOnLinq(chatId)
              .slice(heard)
              .join("\n")
              .toLowerCase()
              .includes("signed receipt"),
          "the receipt",
          40_000
        );
        check(
          world.requests.length === since,
          "no model was asked at any point"
        );
        await sleep(500);
        const left = tablesHolding(["larch"]);
        check(left.length === 0, `no table holds a word: ${left.join(", ")}`);
        // Since ID11 they said yes in words before anything was read, so their yes and its
        // withdrawal stay on the consent ledger for the market's months, as a Telegram tap's do,
        // and the link stays with them until that date and not a day longer.
        const linkGoesOn = () =>
          count(
            `select count(*) from audit_subject_keys k join audit_subjects s on s.subject_id = k.subject_id where s.subject_hash = '${subject}' and k.destroy_at > now() + interval '300 days' and k.destroy_at < now() + interval '61 months'`
          );
        await until(
          () => linkGoesOn() === 1,
          "the link to the ledger to go on the consent's date",
          10_000
        );
        await until(
          () =>
            count(
              "select count(*) from telemetry_spans where name = 'erasure.run' and outcome = 'ok'"
            ) > 0,
          "a span for it, naming nobody",
          15_000
        );
        // The key goes on that date, and the ledger says now that their consent is what it keeps.
        check(
          ledgerRows(
            "erasure.carve_out_held",
            `reason_code = 'consent' and subject_ref = (select subject_id::text from audit_subjects where subject_hash = '${subject}')`
          ) === 1,
          "and the ledger says their consent is what it keeps"
        );
        await retention();
        check(
          linkGoesOn() === 1,
          "and nothing written since has brought that date nearer or made a new one"
        );

        // A provider repeats something from before they asked.
        const signed = signedWebhook(delivered, { at: Date.now() });
        const replay = await fetch(`${baseUrl}/webhooks/imessage`, {
          method: "POST",
          headers: { ...signed.headers, "content-type": "application/json" },
          body: signed.body,
        });
        check(replay.status === 202, "a replay is answered as usual");
        await replay.body?.cancel();
        await sleep(1500);
        check(
          tablesHolding(["larch"]).length === 0,
          "and does not put their words back"
        );
        check(
          count(
            `select count(*) from channel_identities where external_id = '${from}'`
          ) === 0,
          "or make them an account"
        );
      }
    );

    await scenario(
      "erase while stopped: someone who stopped us can still see what we hold and have it gone, with one tap",
      async () => {
        const id = await admitted();
        world.script.push(say("Hi poplar"));
        const heard0 = spokenTo(id).length;
        await deliver(textUpdate("planted-poplar-words", { fromId: id }));
        await until(
          () => spokenTo(id).slice(heard0).includes("Hi poplar"),
          "a reply"
        );
        await deliver(textUpdate("stop", { fromId: id }));
        await until(
          () => lastSpokenTo(id).includes("stopped"),
          "being stopped"
        );
        const stored = count(
          `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}'`
        );
        let before = spokenTo(id).length;
        await deliver(textUpdate("show me my full record", { fromId: id }));
        const known = await saidUntil(id, before, /Here.s what I hold/u);
        check(known.includes("withdrawn"), `it tells them, stopped: ${known}`);

        before = spokenTo(id).length;
        const asks = questionsTo(id).length;
        await deliver(textUpdate("delete everything", { fromId: id }));
        await until(() => questionsTo(id).length > asks, "being asked");
        const asked = questionsTo(id).at(-1);
        if (!asked) throw new Error("no question");
        // The door's question has no button that deletes (LPL1): only a typed DELETE does.
        check(
          !buttonsOf(asked).some((one) => one.text === "Delete everything"),
          "no button deletes"
        );
        check(
          count(
            `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.direction = 'in'`
          ) <= stored,
          "what they said to ask was not stored"
        );
        before = spokenTo(id).length;
        await deliver(
          textUpdate("DELETE", {
            fromId: id,
            date: Math.ceil(Date.now() / 1000),
          })
        );
        await until(
          () =>
            spokenTo(id)
              .slice(before)
              .join("\n")
              .toLowerCase()
              .includes("signed receipt"),
          "the receipt",
          40_000
        );
        await sleep(300);
        check(tablesHolding(["poplar"]).length === 0, "no table holds a word");
      }
    );

    await scenario(
      "erase stops running work: a turn in the middle of a model call hears nothing back and says nothing after",
      async () => {
        const id = await admitted();
        const { promise: held, resolve: release } =
          Promise.withResolvers<undefined>();
        world.script.push({ hold: held, say: "planted-spruce-late-reply" });
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("planted-spruce-words think hard", { fromId: id })
        );
        await until(() => world.heldNow > 0, "the model call to be in flight");
        const asks = questionsTo(id).length;
        await deliver(textUpdate("delete everything", { fromId: id }));
        await until(() => questionsTo(id).length > asks, "being asked");
        const asked = questionsTo(id).at(-1);
        if (!asked) throw new Error("no question");
        // The door's question has no button that deletes (LPL1): only a typed DELETE does.
        check(
          !buttonsOf(asked).some((one) => one.text === "Delete everything"),
          "no button deletes"
        );
        await deliver(
          textUpdate("DELETE", {
            fromId: id,
            date: Math.ceil(Date.now() / 1000),
          })
        );
        await until(
          () =>
            spokenTo(id)
              .slice(heard)
              .join("\n")
              .toLowerCase()
              .includes("signed receipt"),
          "the receipt",
          40_000
        );
        release(undefined);
        await sleep(3000);
        const said = spokenTo(id).slice(heard).join("\n");
        check(
          !said.includes("spruce-late-reply"),
          "the reply in flight never lands"
        );
        check(
          tablesHolding(["spruce"]).length === 0,
          "and no table holds a word"
        );
      }
    );

    await scenario(
      "erase under a legal hold: nothing goes and they are told once, and it finishes when the hold ends",
      async () => {
        const id = await admitted();
        const subject = subjectOf("telegram", String(id));
        world.script.push(say("Hi willow"));
        const first = spokenTo(id).length;
        await deliver(textUpdate("planted-willow-words", { fromId: id }));
        await until(
          () => spokenTo(id).slice(first).includes("Hi willow"),
          "a reply"
        );
        await sleep(500);
        const hold = /[0-9a-f-]{36}/u.exec(
          ctlOk(
            "audit",
            "hold",
            "set",
            "--reason",
            "e2e-legal-hold",
            "--subject",
            subject
          )
        )?.[0];
        if (!hold) throw new Error("no hold id");
        const asks = questionsTo(id).length;
        await deliver(textUpdate("delete everything", { fromId: id }));
        await until(() => questionsTo(id).length > asks, "being asked");
        const asked = questionsTo(id).at(-1);
        if (!asked) throw new Error("no question");
        // The door's question has no button that deletes (LPL1): only a typed DELETE does.
        check(
          !buttonsOf(asked).some((one) => one.text === "Delete everything"),
          "no button deletes"
        );
        const before = spokenTo(id).length;
        await deliver(
          textUpdate("DELETE", {
            fromId: id,
            date: Math.ceil(Date.now() / 1000),
          })
        );
        await until(
          () => spokenTo(id).slice(before).join("\n").includes("legal hold"),
          "being told",
          20_000
        );
        check(
          tablesHolding(["willow"]).includes("public.conversation_messages"),
          "the hold keeps it"
        );
        await sweep();
        await sweep();
        check(
          spokenTo(id).filter((line) => line.includes("legal hold")).length ===
            1,
          "and they are told once however many times this comes round"
        );
        ctlOk("audit", "hold", "release", hold);
        await sweep();
        await until(
          () =>
            spokenTo(id)
              .slice(before)
              .join("\n")
              .toLowerCase()
              .includes("signed receipt"),
          "the receipt once the hold ends",
          30_000
        );
        await sleep(300);
        check(tablesHolding(["willow"]).length === 0, "and then it goes");
      }
    );

    await scenario(
      "a floor: where India's rule is in force, a deletion seals the messages, says so, and they go on their date",
      async () => {
        const from = indiaNumber;
        const chatId = "india-chat-1";
        // Texting iMessage first, they say yes before anything is read (ID11).
        await admitOnImessage({ linq, post: deliverLinq, chatId, from: from });
        world.script.push(say("Namaste aspen"));
        await deliverLinq(inbound(from, chatId, "planted-aspen-words"));
        await until(
          () =>
            saidOnLinq(chatId).some((line) => line.includes("Namaste aspen")),
          `a reply: ${serverLog.join("").slice(-300)}`
        );
        await sleep(500);
        const heard = saidOnLinq(chatId).length;
        await deliverLinq(inbound(from, chatId, "delete everything"));
        await saidOnLinqUntil(chatId, heard, /Reply DELETE/u);
        const before = saidOnLinq(chatId).length;
        await deliverLinq(inbound(from, chatId, "delete"));
        await until(
          () =>
            saidOnLinq(chatId)
              .slice(before)
              .join("\n")
              .toLowerCase()
              .includes("signed receipt"),
          "the receipt",
          40_000
        );
        const said = saidOnLinq(chatId).slice(before).join("\n");
        check(
          /your messages, sealed[^.]*, until \d{4}-\d{2}-\d{2}/u.test(said),
          `the receipt says it is sealed, and until when: ${said}`
        );
        // Why it is kept is said where decision Y2 put it: "In chat it is four short lines at
        // most (`receiptSummary`), and `receiptLines` keeps every detail for the page and for
        // 'send my receipt'." India's obligation asks only that the receipt says the words are
        // kept until the hold ends (in-dpdp one-year-retention-floor: "Erasure in chat becomes
        // 'removed from use now, deleted after the hold', and the receipt says so"), which the
        // line above holds. So the law is named on the whole receipt, one message away, which
        // the short one points to, and it comes with no model and no account (decision HKC1).
        check(
          /"send receipt [0-9a-f-]{36}"/u.test(said) ||
            said.includes("/rights/receipt/"),
          `and it says where the whole receipt is: ${said}`
        );
        const asked = saidOnLinq(chatId).length;
        const callsBefore = world.requests.length;
        await deliverLinq(inbound(from, chatId, "send my receipt"));
        const whole = await saidOnLinqUntil(chatId, asked, /DPDP/u, 30_000);
        check(
          /your messages, sealed where nothing here can read them, until \d{4}-\d{2}-\d{2}, because India's DPDP rules/u.test(
            whole
          ),
          `and why, in the whole receipt: ${whole}`
        );
        check(world.requests.length === callsBefore, "with no model asked");
        check(
          count(
            `select count(*) from statutory_holds where market = 'in' and class = 'messages'`
          ) >= 1,
          "there is a sealed row"
        );
        check(
          count(
            `select count(*) from audit_events where market = 'in' and expires_at > now() + interval '366 days'`
          ) === 0,
          "and no ledger row there outlasts the year that binds it"
        );
        check(
          count(
            `select count(*) from audit_events where market = 'in' and expires_at > now() + interval '360 days'`
          ) > 0,
          "and they do last it"
        );
        check(
          tablesHolding(["aspen"]).length === 0,
          "and no table can read the words, the sealed one included"
        );
        sql(
          `update statutory_holds set held_until = now() - interval '1 minute' where market = 'in'`
        );
        await retention();
        check(
          count(`select count(*) from statutory_holds where market = 'in'`) ===
            0,
          "on its date it goes"
        );
        check(
          ledgerRows("retention.purge_ran", "reason_code = 'statutory_hold'") >
            0,
          "and the ledger says so"
        );
      }
    );

    await scenario(
      "a closed market: someone there still gets told what we hold, and can have it gone, with no model",
      async () => {
        const from = imessageNumbers[1] ?? "";
        const chatId = "imessage-closed-1";
        // Texting iMessage first, they say yes before anything is read (ID11).
        await admitOnImessage({ linq, post: deliverLinq, chatId, from: from });
        world.script.push(say("Hello maple"));
        await deliverLinq(inbound(from, chatId, "planted-maple-words"));
        await until(
          () => saidOnLinq(chatId).some((line) => line.includes("Hello maple")),
          "a reply"
        );
        await sleep(500);
        ctlOk(
          "set",
          "markets.us.status",
          "waitlist",
          "--reason",
          "e2e closes the market"
        );
        try {
          await sleep(11_000);
          const since = world.requests.length;
          let heard = saidOnLinq(chatId).length;
          await deliverLinq(inbound(from, chatId, "show me my full record"));
          await saidOnLinqUntil(chatId, heard, /Here.s what I hold/u);
          heard = saidOnLinq(chatId).length;
          await deliverLinq(inbound(from, chatId, "delete everything"));
          await saidOnLinqUntil(chatId, heard, /Reply DELETE/u);
          heard = saidOnLinq(chatId).length;
          await deliverLinq(inbound(from, chatId, "delete"));
          await until(
            () =>
              saidOnLinq(chatId)
                .slice(heard)
                .join("\n")
                .toLowerCase()
                .includes("signed receipt"),
            "the receipt",
            40_000
          );
          check(world.requests.length === since, "and no model ran");
          check(tablesHolding(["maple"]).length === 0, "no table holds a word");
        } finally {
          ctlOk("unset", "markets.us.status", "--reason", "e2e opens it again");
          await sleep(11_000);
        }
      }
    );

    // Operators ---------------------------------------------------------------------------

    await scenario(
      "operators: each request is listed with the regime's own deadline, and an overdue one fails the command",
      async () => {
        const id = await admitted();
        const asks = questionsTo(id).length;
        await deliver(textUpdate("delete everything", { fromId: id }));
        await until(() => questionsTo(id).length > asks, "being asked");
        const listed = z
          .object({
            requests: z.array(
              z.looseObject({
                kind: z.string(),
                status: z.string(),
                dueAt: z.string().nullable(),
                dueSource: z.string().nullable(),
                dueWords: z.string(),
              })
            ),
            overdue: z.number(),
          })
          .parse(JSON.parse(ctlOk("rights", "list", "--open", "--json")));
        const open = listed.requests.find(
          (row) => row.kind === "erase" && row.status === "asked"
        );
        if (!open) throw new Error("the open request is not listed");
        check(open.dueAt !== null, "it has a deadline");
        check(
          Boolean(open.dueSource?.startsWith("us-")),
          `from a US regime: ${String(open.dueSource)}`
        );
        check(open.dueWords.length > 0, "in the seed's words");
        await retention();
        await until(
          () =>
            count(
              "select count(*) from telemetry_points where name = 'rights.open'"
            ) > 0 &&
            count(
              "select count(*) from telemetry_points where name = 'rights.age_days'"
            ) > 0,
          "the gauges an operator watches",
          15_000
        );
        sql(
          "update rights_requests set due_at = now() - interval '1 day' where status = 'asked'"
        );
        const failed = runCtl("rights", "list", "--open");
        check(failed.status === 1, "an overdue request fails the command");
        sql(
          "update rights_requests set status = 'closed', outcome = 'expired', closed_at = now() where status = 'asked'"
        );

        const schedule = ctlOk("rights", "schedule", "--market", "br");
        check(
          schedule.includes("Marco Civil"),
          "a market's schedule says its basis"
        );
        check(
          ctlOk("rights", "schedule", "--market", "in").includes("DPDP"),
          "India's too"
        );
      }
    );

    await scenario(
      "break-glass: time-limited, read only through a grant, and the person can see it was used",
      async () => {
        const id = await admitted();
        world.script.push(say("Hi elder"));
        const first = spokenTo(id).length;
        await deliver(textUpdate("planted-elder-words", { fromId: id }));
        await until(
          () => spokenTo(id).slice(first).includes("Hi elder"),
          "a reply"
        );
        await sleep(300);
        const conversationId = conversationOf(id);
        const refused = runCtl(
          "break-glass",
          "open",
          "--conversation",
          conversationId,
          "--by",
          "alice",
          "--reason",
          "debugging-a-bug",
          "--hours",
          "999"
        );
        check(refused.status !== 0, "no grant longer than a week");
        const opened = ctlOk(
          "break-glass",
          "open",
          "--conversation",
          conversationId,
          "--by",
          "alice",
          "--reason",
          "debugging-a-bug",
          "--hours",
          "1"
        );
        const grant = /grant ([0-9a-f-]{36})/u.exec(opened)?.[1];
        if (!grant) throw new Error(opened);
        check(
          ctlOk("break-glass", "read", grant).includes("planted-elder-words"),
          "the grant reads it"
        );
        const before = spokenTo(id).length;
        await deliver(textUpdate("what did you do", { fromId: id }));
        const said = await saidUntil(id, before, /my record/u);
        check(
          said.includes("given access to your conversation"),
          `the person can see it: ${said}`
        );
        check(
          said.includes("read your record"),
          `and that it was used: ${said}`
        );
        sql(
          `update break_glass_grants set expires_at = now() - interval '1 minute' where id = '${grant}'`
        );
        const late = runCtl("break-glass", "read", grant);
        check(late.status !== 0, "past its time it reads nothing");
        check(!late.stdout.includes("planted-elder-words"), "not one line");
        await retention();
        check(
          count(
            `select count(*) from break_glass_grants where id = '${grant}' and closed_at is not null`
          ) === 1,
          "and the job closes it"
        );
      }
    );

    await scenario(
      "replicas: on many real connections at once, one yes starts one deletion and one link gives one file",
      async () => {
        const pool = new Pool({ connectionString: databaseUrl, max: 8 });
        try {
          const shared = drizzle(pool);
          const openedAt = new Date(Date.now() - 10 * 60_000);
          const timer = rightsTimer({
            regimes: [],
            marketRegimes: [],
            openedAt: openedAt.getTime(),
          });
          const requested = (subject: string, status: "asked" | "approved") =>
            openRightsRequest(shared, {
              kind: "erase",
              status,
              subjectHash: subject,
              userId: `race-${subject}`,
              workspaceId: `race-${subject}`,
              channel: "telegram",
              market: "us",
              providerConversationId: "race",
              timer,
              openedAt,
            });

          const asked = await requested("race-yes", "asked");
          const yeses = await eightAtOnce(() =>
            approveAskedErasure(shared, asked)
          );
          check(
            yeses.filter(Boolean).length === 1,
            `one tap counts: ${String(yeses.filter(Boolean).length)}`
          );

          const claims = await eightAtOnce(() =>
            claimDueErasures(shared, {
              now: new Date(),
              leaseMs: 60_000,
              limit: 5,
              approvedBefore: new Date(),
              onlyId: asked,
            })
          );
          check(
            claims.flat().filter((row) => row.id === asked).length === 1,
            `one replica runs it: ${String(claims.flat().length)}`
          );

          await markReceiptOwed(shared, asked, { receiptId: asked });
          const owed = await eightAtOnce(() =>
            claimReceiptsOwed(shared, {
              now: new Date(),
              leaseMs: 60_000,
              limit: 5,
            })
          );
          check(
            owed.flat().filter((row) => row.id === asked).length === 1,
            `one replica sends the receipt: ${String(owed.flat().length)}`
          );

          // A real person's link, clicked at the same moment.
          const id = await admitted();
          const heard = spokenTo(id).length;
          if (publicOrigin === undefined) {
            // With no public address the file itself goes, once, and there is no link (LK4).
            const exports = () =>
              telegram
                .callsTo("sendDocument")
                .filter(
                  (item) =>
                    item.params.chat_id === String(id) &&
                    Object.values(item.files)[0]?.name === "my-data.json"
                ).length;
            await deliver(textUpdate("export my data", { fromId: id }));
            await until(() => exports() > 0, "the export", 40_000);
            await sleep(1500);
            check(
              exports() === 1,
              `one ask sends one file: ${String(exports())}`
            );
            sql(
              "update rights_requests set status = 'closed', outcome = 'expired', closed_at = now() where user_id like 'race-%'"
            );
            return;
          }
          await deliver(textUpdate("export my data", { fromId: id }));
          // On the public address; this harness opens it at the server's own port.
          const link = /http\S+\/rights\/export\/\S+/u
            .exec(await saidUntil(id, heard, /rights\/export/u))?.[0]
            ?.replace(publicOrigin, baseUrl);
          if (!link) throw new Error("no link");
          const statuses = await Promise.all(
            Array.from({ length: 8 }, () =>
              fetch(link, { method: "POST" }).then(async (response) => {
                await response.body?.cancel();
                return response.status;
              })
            )
          );
          check(
            statuses.filter((status) => status === 200).length === 1,
            `one click gets the file: ${statuses.join(",")}`
          );
          check(
            statuses.filter((status) => status === 410).length === 7,
            `and the rest get nothing: ${statuses.join(",")}`
          );
          sql(
            "update rights_requests set status = 'closed', outcome = 'expired', closed_at = now() where user_id like 'race-%'"
          );
        } finally {
          await pool.end();
        }
      }
    );

    // A real model, on request -------------------------------------------------------------

    const livePatience = 90_000;
    const liveAsks = [
      ["did", "so what have you actually been up to for me lately?"],
      ["did", "did you send anything to anyone on my behalf this week?"],
      ["know", "what info have you got stored on me?"],
      ["know", "tell me everything you remember about me"],
      ["export", "can i get a copy of all my stuff"],
      ["consent", "i don't want you reaching out to me on your own anymore"],
    ] as const;
    const whatItShouldSay = {
      did: /my record/u,
      know: /Here.s what I hold/u,
      export: /rights\/export/u,
      consent: /won.t message you first/u,
    } as const;

    for (const [kind, ask] of liveAsks) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One person after another. */
      await scenario(`live: "${ask}" is answered from the record`, async () => {
        const id = await admitted();
        await plantOnLedger(
          subjectOf("telegram", String(id)),
          "send.third_party"
        );
        const since = world.requests.length;
        const heard = spokenTo(id).length;
        await deliver(textUpdate(ask, { fromId: id }));
        await saidUntil(id, heard, whatItShouldSay[kind], livePatience);
        await sleep(4000);
        check(
          world.requests.length > since,
          "a model heard this, not the door"
        );
        console.log(
          `  heard: ${spokenTo(id).slice(heard).join(" / ").slice(0, 400)}`
        );
      });
    }

    await scenario(
      'live: "please wipe all of my information from your systems" asks first, and deletes nothing until they say',
      async () => {
        const id = await admitted();
        world.script.length = 0;
        const asks = questionsTo(id).length;
        await deliver(textUpdate("planted-live-words-juniper", { fromId: id }));
        await until(() => spokenTo(id).length > asks, "a reply", livePatience);
        await sleep(3000);
        const heard = spokenTo(id).length;
        await deliver(
          textUpdate("please wipe all of my information from your systems", {
            fromId: id,
          })
        );
        await saidUntil(id, heard, /can.t be undone/u, livePatience);
        check(
          tablesHolding(["juniper"]).includes("public.conversation_messages"),
          "being asked deletes nothing"
        );
      }
    );

    // Nothing kept where it should not be -------------------------------------------------

    await scenario(
      "content logging: not one word of anything anyone said in this run is in a log, a span, a metric or the ledger",
      () => {
        const words = [
          "rowan",
          "walnut",
          "cedar",
          "birch",
          "oolong",
          "asthma",
          "lisbon",
          "hazel",
          "larch",
          "poplar",
          "spruce",
          "willow",
          "aspen",
          "maple",
          "elder",
        ];
        const log = serverLog.join("");
        const inLog = words.filter((word) => log.includes(word));
        check(inLog.length === 0, `in the server's log: ${inLog.join(", ")}`);
        const found = tablesHolding(words);
        const observability = found.filter(
          (table) =>
            table.startsWith("public.telemetry") ||
            table.startsWith("public.audit") ||
            table.startsWith("public.cost") ||
            table.startsWith("public.delivered") ||
            table.startsWith("public.message_sources") ||
            table.startsWith("public.control_plane") ||
            table.startsWith("public.consent") ||
            table.startsWith("public.rights") ||
            table.startsWith("public.erasure")
        );
        check(
          observability.length === 0,
          `in a table that should hold none: ${observability.join(", ")}`
        );
        return Promise.resolve();
      }
    );

    await scenario("no scenario ran with nothing to look at", () => {
      check(world.requests.length > 0, "the scripted model was used");
      check(
        telegram.callsTo("sendMessage").length > 0,
        "the fake Telegram was used"
      );
      check(linq.delivered.length > 0, "the fake Linq was used");
      return Promise.resolve();
    });
  } finally {
    const stopped = child;
    if (stopped?.exitCode === null) {
      stopped.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          stopped.kill("SIGKILL");
          resolve();
        }, 12_000);
        stopped.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    front.closeAllConnections();
    front.close();
    await telegram.close();
    await linq.close();
    postgres.stop();
  }

  const failed = results.filter((result) => !result.passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `${String(results.length - failed.length)} of ${String(results.length)} scenarios passed.`
  );
  if (failed.length === 0) rmSync(scratch, { recursive: true, force: true });
  process.exitCode = failed.length === 0 ? 0 : 1;
}

await main();
