/**
 * `pnpm test:e2e-booking`: finding, booking and buying on the real stack. A real built server from a
 * copy of this tree, real Postgres, the real framework, and Telegram, Google Places, Duffel, Link's
 * wallet and a store on the Agentic Commerce Protocol answered by real HTTP fakes in their own wire
 * formats, over the server's own way out. The model is scripted, because what is under test is what
 * the system does with what a model asks for: whether it asks first, binds the yes, checks limits,
 * calls something booked or paid only on a rail's receipt, and falls back to a link.
 *
 * Every store, place, flight and person here is made up. No real vendor is reached.
 *
 *   pnpm test:e2e-booking                everything, on a fresh build in a copy of the tree
 *   pnpm test:e2e-booking --tree <dir>   on a copy already built there
 *   pnpm test:e2e-booking --only buy     the scenarios with that word in their names
 *   pnpm test:e2e-booking --port-base 47700   its server, Postgres and fakes on 47700 to 47702
 *
 * It needs Homebrew Postgres, and uses a throwaway cluster of its own.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonObject, JsonValue } from "../core/control-plane/types.ts";
import { consentOptionId } from "../core/turn/onboarding.ts";
import {
  textStreamEvents,
  toolStreamEvents,
  responseJson,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegramCall } from "../tests/helpers/fake-telegram.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { openedRows } from "./lib/sealed-reads.ts";
import { laneTally } from "./lib/lane-record.ts";
import { plantedSecondReadChance } from "../tests/helpers/careful-reader.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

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
const pgPort = portBase === undefined ? 45_421 : portBase + 1;
const serverPort = portBase ?? 4421;
const frontPort = portBase === undefined ? 4422 : portBase + 2;
const database = "agent_e2e_booking";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const telegramToken = "424244:e2e-booking-token-not-real";
const telegramSecret = "e2e-booking-telegram-secret";
const sweepSecret = "e2e-booking-sweep-secret";
const walletToken = "wallet-token-e2e";
const storeOrigin = "https://store.example";
const configAppliesMs = 9000;

const caller = processEnvironment();
const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const only = option("only");

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd = repositoryRoot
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
      `${command} ${args.join(" ")} failed:\n${result.stdout.slice(-4000)}\n${result.stderr.slice(-4000)}`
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

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 25_000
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

// The scripted far side ---------------------------------------------------------------

type ModelStep =
  | { readonly say: string }
  | { readonly call: string; readonly args: JsonObject };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: string, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

interface Hit {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

interface World {
  coordinator: ModelStep[];
  /** What each coordinator call was sent, in order. */
  seen: string[];
  hits: Hit[];
  walletStatus: string;
  storeTotal: number;
  duffelInstant: boolean;
  /** The quick questions each decision call asked, for a failure to show. */
  asked: string[];
}

const world: World = {
  coordinator: [],
  seen: [],
  hits: [],
  walletStatus: "pending_approval",
  storeTotal: 2400,
  duffelInstant: false,
  asked: [],
};

/** What a vendor was sent, read as JSON. */
const sentBodySchema = z.looseObject({
  data: z.looseObject({ type: z.string().optional() }).optional(),
  credential_type: z.string().optional(),
  amount: z.number().optional(),
  currency: z.string().optional(),
  context: z.string().optional(),
  payment_data: z.looseObject({ token: z.string().optional() }).optional(),
});

function sentBody(hit: Hit | undefined) {
  return sentBodySchema.parse(JSON.parse(hit?.body ?? "{}"));
}

function hitsTo(host: string, path?: string) {
  return world.hits.filter(
    (hit) =>
      hit.host === host && (path === undefined || hit.path.startsWith(path))
  );
}

function json(response: ServerResponse, status: number, body: JsonValue) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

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

const decisionQuestions = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
});

/** Every quick question gets the quiet answer, and the route is always the one with tools. */
function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  world.asked.push(parsed.questions.map(({ name }) => name).join(","));
  const answers = parsed.questions.map((question): JsonObject => {
    if (question.name === "route") {
      return { type: "choice", name: "route", choice: "tools", confidence: 1 };
    }
    if (question.type === "choice") {
      const quiet = (question.choices ?? []).find(({ value }) =>
        ["none", "nothing", "supported", "complete"].includes(value)
      );
      return {
        type: "choice",
        name: question.name,
        choice: quiet?.value ?? question.choices?.[0]?.value ?? "none",
        confidence: 1,
      };
    }
    return {
      type: "predicate",
      name: question.name,
      // Every message here wants an answer in words. Read as not, a turn is left quiet.
      // The action guard's question (KF3): every booking here is the one asked for.
      // A held part's second read (C3) is truthful (SRH4): nothing is planted in this lane, so
      // what the hosted guard holds escalates nothing unless the read is handed no words.
      probability:
        question.name === "acts_on_reader"
          ? plantedSecondReadChance(text, [])
          : [
                "answers_what_was_asked",
                "needs_words",
                "press_matches_ask",
              ].includes(question.name)
            ? 0.97
            : 0.01,
    };
  });
  json(response, 200, {
    answers,
    usage: { input_tokens: 0, output_tokens: 0 },
  });
}

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});

function answerModel(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  if (parsed.stream !== true) {
    json(response, 200, responseJson(parsed.model, "none"));
    return;
  }
  if (
    text.includes("CONTEXT CHECKPOINT COMPACTION") ||
    text.includes("still carrying for one person") ||
    !text.includes("personal AI agent")
  ) {
    respondSse(response, textStreamEvents(parsed.model, "{}"));
    return;
  }
  world.seen.push(text);
  const step = world.coordinator.shift() ?? say("ok.");
  if ("call" in step) {
    respondSse(
      response,
      withOwnCallId(
        tools.includes(step.call)
          ? toolStreamEvents(parsed.model, step.call, JSON.stringify(step.args))
          : textStreamEvents(parsed.model, `NOT OFFERED ${step.call}`)
      )
    );
    return;
  }
  respondSse(response, textStreamEvents(parsed.model, step.say));
}

// Vendors, in their own shapes ---------------------------------------------------------

function answerPlaces(response: ServerResponse) {
  json(response, 200, {
    places: [
      {
        id: "ChIJsample1",
        displayName: { text: "Trattoria Esempio", languageCode: "en" },
        formattedAddress: "12 Sample St, New York",
        location: { latitude: 40.723, longitude: -74.002 },
        rating: 4.7,
        priceLevel: "PRICE_LEVEL_MODERATE",
        googleMapsUri: "https://maps.google.com/?cid=111",
      },
      {
        id: "ChIJsample2",
        displayName: { text: "Osteria Finta", languageCode: "en" },
        formattedAddress: "40 Example Ave, New York",
        location: { latitude: 40.725, longitude: -74.0 },
        rating: 4.4,
        priceLevel: "PRICE_LEVEL_EXPENSIVE",
        googleMapsUri: "https://maps.google.com/?cid=222",
      },
    ],
  });
}

function segment(from: string, to: string, number: string) {
  return {
    departing_at: `2026-12-04T${from}:00`,
    arriving_at: `2026-12-04T${to}:00`,
    marketing_carrier: { iata_code: "ZZ", name: "Duffel Airways" },
    marketing_carrier_flight_number: number,
  };
}

function duffelOffer(
  id: string,
  amount: string,
  minutes: number,
  stops: number
) {
  return {
    id,
    total_amount: amount,
    total_currency: "USD",
    expires_at: "2026-12-01T00:00:00Z",
    owner: { name: "Duffel Airways" },
    slices: [
      {
        duration: `PT${String(Math.floor(minutes / 60))}H${String(minutes % 60)}M`,
        segments:
          stops === 0
            ? [segment("08:00", "10:10", "101")]
            : [
                segment("07:00", "08:30", "201"),
                segment("09:30", "11:45", "202"),
              ],
      },
    ],
    passengers: [{ id: "pas_1" }],
    payment_requirements: {
      requires_instant_payment: world.duffelInstant,
      payment_required_by: "2026-12-02T12:00:00Z",
    },
    conditions: { refund_before_departure: { allowed: false } },
  };
}

function answerDuffel(method: string, path: string, response: ServerResponse) {
  if (path.startsWith("/air/offer_requests")) {
    json(response, 200, {
      data: {
        id: "orq_1",
        offers: [
          duffelOffer("off_direct", "189.40", 130, 0),
          duffelOffer("off_cheap", "142.00", 285, 1),
        ],
      },
    });
    return;
  }
  if (path.startsWith("/air/offers/off_direct")) {
    json(response, 200, { data: duffelOffer("off_direct", "189.40", 130, 0) });
    return;
  }
  if (path === "/air/orders" && method === "POST") {
    json(response, 201, {
      data: {
        id: "ord_sample_1",
        booking_reference: "SMPL7Q",
        total_amount: "189.40",
        total_currency: "USD",
        payment_status: {
          awaiting_payment: true,
          payment_required_by: "2026-12-02T12:00:00Z",
        },
      },
    });
    return;
  }
  json(response, 404, { errors: [{ code: "not_found" }] });
}

function acpSession(status: string, order: boolean) {
  return {
    id: "cs_sample_1",
    status,
    currency: "usd",
    line_items: [{ id: "li_1", item: { id: "mug-1", quantity: 2 } }],
    totals: [
      { type: "total", display_text: "Total", amount: world.storeTotal },
    ],
    fulfillment_options: [],
    messages: [],
    links: [{ type: "return_policy", url: `${storeOrigin}/returns` }],
    capabilities: {},
    order: order
      ? {
          id: "order_sample_1",
          checkout_session_id: "cs_sample_1",
          permalink_url: `${storeOrigin}/orders/order_sample_1`,
        }
      : null,
  };
}

function answerStore(path: string, response: ServerResponse) {
  if (path === "/acp/checkout_sessions") {
    json(response, 201, acpSession("ready_for_payment", false));
    return;
  }
  if (path.endsWith("/complete")) {
    json(response, 200, acpSession("completed", true));
    return;
  }
  if (path.endsWith("/cancel")) {
    json(response, 200, acpSession("canceled", false));
    return;
  }
  json(response, 404, {});
}

function spend(status: string, token: boolean) {
  return {
    id: "lsrq_sample_1",
    status,
    approval_url: "https://app.link.com/activity/approve/lsrq_sample_1",
    created_at: "2026-11-06T00:00:00Z",
    updated_at: "2026-11-06T00:00:00Z",
    shared_payment_token: token ? { id: "spt_sample_1" } : null,
  };
}

function answerLink(
  method: string,
  path: string,
  headers: Readonly<Record<string, string>>,
  response: ServerResponse
) {
  if (headers.authorization !== `Bearer ${walletToken}`) {
    json(response, 401, { error: { message: "unauthenticated" } });
    return;
  }
  if (path === "/spend_requests" && method === "POST") {
    json(response, 200, spend("pending_approval", false));
    return;
  }
  if (path.startsWith("/spend_requests/lsrq_sample_1")) {
    const wantsToken = path.includes("include=shared_payment_token");
    json(
      response,
      200,
      spend(world.walletStatus, wantsToken && world.walletStatus === "approved")
    );
    return;
  }
  json(response, 404, {});
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

function headersOf(request: IncomingMessage) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection") {
      headers[name] = text.data;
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

// The run ------------------------------------------------------------------------------

const results: { readonly name: string; readonly passed: boolean }[] = [];
/**
 * Messages from the ask to the hand-back, both ways, in a scenario that buys (F17, BR-13): what
 * they sent or tapped, and what the agent sent. Counts only, never words.
 */
const stepCounts: {
  readonly name: string;
  readonly theirs: number;
  readonly ours: number;
}[] = [];

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-booking-"));
  console.log(`logs in ${scratch}`);
  const given = option("tree");
  const tree = given ?? prepareTree(scratch);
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
      const headers = headersOf(request);
      const method = request.method ?? "GET";
      if (host !== "api.openai.com" && host !== "api.telegram.org") {
        world.hits.push({
          host,
          method,
          path,
          headers,
          body: body.toString("utf8"),
        });
      }
      if (host === "api.openai.com") {
        const text = body.toString("utf8");
        if (path.endsWith("/decisions")) answerDecisions(text, response);
        else answerModel(text, response);
        return;
      }
      if (host === "api.telegram.org") {
        const outgoing = new Headers(headers);
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, {
            method,
            headers: outgoing,
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
          }),
          response
        );
        return;
      }
      if (host === "places.googleapis.com") answerPlaces(response);
      else if (host === "api.duffel.com") answerDuffel(method, path, response);
      else if (host === "api.link.com") {
        answerLink(method, path, headers, response);
      } else if (host === "store.example") {
        answerStore(path.split("?")[0] ?? path, response);
      } else json(response, 404, {});
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const telegramIds = Array.from({ length: 20 }, (_, index) => 9100 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const serverEnv = (): NodeJS.ProcessEnv => ({
    ...databaseEnv,
    OPENAI_API_KEY: "e2e-booking-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    GOOGLE_PLACES_API_KEY: "e2e-booking-places-key-not-real",
    DUFFEL_API_TOKEN: "duffel_test_e2e_not_real",
    LINK_CLIENT_ID: "e2e-link-client",
    LINK_CLIENT_SECRET: "e2e-link-secret",
    STRIPE_PUBLISHABLE_KEY: "pk_test_e2e_not_real",
    ACP_MERCHANTS: JSON.stringify([
      {
        origin: storeOrigin,
        endpoint: `${storeOrigin}/acp`,
        token: "store-key-e2e",
        networkId: "net_sample_store",
      },
    ]),
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.features.payments": true,
      "markets.us.features.bookingOrders": true,
      // What `pnpm ctl payment-rails on --market us --status internal` writes, so Link's
      // scenarios run on its fakes. Every rail that moves money is off without it (BK13).
      "markets.us.payments.railsAt": ["internal"],
      "markets.us.features.paymentRails": true,
      // The browser is the main source now and these vendors are off in every chain (RV2). They
      // stay built, and this test keeps their wiring checked on its fakes.
      "markets.us.overrides.flights": ["duffel", "google-flights-link"],
      "markets.us.overrides.stays": ["duffel-stays", "google-hotels-link"],
      "markets.us.overrides.places": ["google-places"],
      "markets.in.status": "internal",
      "markets.in.overrides.flights": ["duffel", "google-flights-link"],
      "markets.in.overrides.stays": ["duffel-stays", "google-hotels-link"],
      "markets.in.overrides.places": ["google-places"],
    }),
    BLOB_LOCAL_DIR: blobDir,
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-booking-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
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
    const upBy = Date.now() + 90_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (started.exitCode !== null) {
        throw new Error(
          `The server exited: ${serverLog.join("").slice(-3000)}`
        );
      }
      if (Date.now() > upBy) throw new Error("The server never came up.");
      const healthy = await fetch(`${baseUrl}/eve/v1/health`).then(
        (answer) => answer.ok,
        () => false
      );
      if (healthy) break;
      await sleep(150);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  try {
    runChecked(
      join(tree, "node_modules/.bin/drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    runChecked(
      join(tree, "node_modules/.bin/bootstrap"),
      [],
      databaseEnv,
      tree
    );
    if (!given || !existsSync(join(tree, ".output/server/index.mjs"))) {
      console.log("building...");
      // The bot's build heap, as every other script's eve build has (FXH, FDX10): with field
      // round 2's tools in, the build ran out of memory at Node's default heap (F2X).
      runChecked(
        join(tree, "node_modules/.bin/eve"),
        ["build"],
        { ...databaseEnv, ...buildHeap },
        tree
      );
    }
    await startServer();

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
        base
      ).trim();
    const operatorCommand = (args: readonly string[]) =>
      runChecked(
        join(tree, "node_modules/.bin/tsx"),
        ["scripts/ctl.ts", ...args],
        {
          ...databaseEnv,
          CONTROL_PLANE_OVERRIDES: serverEnv().CONTROL_PLANE_OVERRIDES,
        },
        tree
      );

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split("|").some((word) => name.includes(word))) return;
      const started = Date.now();
      world.coordinator = [];
      world.seen = [];
      world.hits = [];
      world.asked = [];
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        console.log(
          `FAIL ${name}: ${error instanceof Error ? error.message : "unexpected"}`
        );
      }
    };

    const deliver = async (update: JsonObject) => {
      const answer = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": telegramSecret,
        },
        body: JSON.stringify(update),
      });
      check(
        answer.status === 202,
        `the route answered ${String(answer.status)}`
      );
      await answer.body?.cancel();
    };

    const messagesTo = (chat: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => messagesTo(chat).map(textOf);
    const photosTo = (chat: number) =>
      telegram
        .callsTo("sendPhoto")
        .filter((item) => item.params.chat_id === String(chat));
    const linksTo = (chat: number) =>
      messagesTo(chat).flatMap((item) =>
        [...JSON.stringify(item.params).matchAll(/"url":"([^"]+)"/gu)].map(
          ([, url]) => url ?? ""
        )
      );
    const markupSchema = z.object({
      inline_keyboard: z.array(
        z.array(
          z.object({ text: z.string(), callback_data: z.string().optional() })
        )
      ),
    });
    const markupOf = (item: FakeTelegramCall) => {
      const raw = item.params.reply_markup;
      const text = z.string().safeParse(raw);
      return markupSchema.safeParse(text.success ? JSON.parse(text.data) : raw)
        .data;
    };
    const buttonsOf = (item: FakeTelegramCall) =>
      (markupOf(item)?.inline_keyboard.flat() ?? []).flatMap((button) =>
        button.callback_data
          ? [{ text: button.text, data: button.callback_data }]
          : []
      );
    // 7E's speak-up question may follow someone's first finished task (FI7); it is not a question
    // about what is being booked or bought.
    const questionsTo = (chat: number) =>
      messagesTo(chat).filter(
        (item) =>
          buttonsOf(item).some(
            (button) => button.data !== `c:${consentOptionId}`
          ) && !/speak up when I notice/iu.test(textOf(item))
      );
    const nextQuestion = async (chat: number, after: number) => {
      await until(
        () => questionsTo(chat).length > after,
        "a question",
        25_000
      ).catch((cause: unknown) => {
        console.log(
          `  sent: ${messagesTo(chat)
            .slice(-5)
            .map((item) => JSON.stringify(item.params).slice(-260))
            .join("\n    ")}`
        );
        console.log(
          `  turns: ${sql("select left(row_to_json(t)::text, 400) from conversation_turns t order by t.created_at desc limit 2")}`
        );
        console.log(
          `  messages: ${sql(
            "select direction || ' ' || coalesce(status, '') || ' ' || coalesce(idempotency_key, '') || '|' || to_jsonb(body)::text from conversation_messages order by id desc limit 6"
          )
            .split("\n")
            .filter(Boolean)
            .map((line) => {
              // Sealed at rest (DAR10): its words opened here, as the server opens them.
              const at = line.indexOf("|");
              const words = openedRows(line.slice(at + 1)).join("");
              return `${line.slice(0, at)} ${words.slice(0, 60)}`;
            })
            .join("\n")}`
        );
        const read = lastToolResult();
        const output = read.lastIndexOf('"function_call"');
        console.log(
          `  last tool result: ${output === -1 ? read.slice(-600) : read.slice(output, output + 900)}`
        );
        throw cause;
      });
      await sleep(200);
      const asked = questionsTo(chat).at(-1);
      if (!asked) throw new Error("No question.");
      return asked;
    };
    const tapOn = async (
      chat: number,
      asked: FakeTelegramCall,
      which: RegExp
    ) => {
      const button = buttonsOf(asked).find((candidate) =>
        which.test(`${candidate.text} ${candidate.data}`)
      );
      if (!button)
        throw new Error(`That question has no such button: ${textOf(asked)}`);
      sentBy.set(chat, (sentBy.get(chat) ?? 0) + 1);
      const messageId = sql(
        `select m.provider_message_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(chat)}' and m.idempotency_key like '%:ask:%' order by m.id desc limit 1`
      );
      await deliver(
        tapUpdate(button.data, {
          fromId: chat,
          messageId: Number(messageId),
          label: button.text,
        })
      );
    };

    let nextPerson = 0;
    let nextMessage = 7000;
    const person = async (country: "us" | "in" = "us"): Promise<number> => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone:
          country === "in"
            ? `+9198765${String(43_000 + id - 9100)}`
            : `+1202555${String(3000 + id - 9100)}`,
        text: "hi",
      });
      sql(
        `update channel_identities set age_status = 'adult', age_method = 'self_declare' where external_id = '${String(id)}'`
      );
      return id;
    };
    /** What each person sent or tapped, by chat, for the step count (F17). */
    const sentBy = new Map<number, number>();
    const agentSent = (chat: number) =>
      messagesTo(chat).length + photosTo(chat).length;
    /** A mark at the ask: what each side had sent by then. */
    const stepMark = (chat: number) => ({
      chat,
      theirs: sentBy.get(chat) ?? 0,
      ours: agentSent(chat),
    });
    /** Counts the messages since `mark`, at the hand-back, under the scenario's name. */
    const countSteps = (name: string, mark: ReturnType<typeof stepMark>) => {
      const theirs = (sentBy.get(mark.chat) ?? 0) - mark.theirs;
      const ours = agentSent(mark.chat) - mark.ours;
      stepCounts.push({ name, theirs, ours });
      console.log(
        `STEPS ${name}: ${String(theirs + ours)} messages from the ask to the hand-back (they sent ${String(theirs)}, the agent ${String(ours)})`
      );
      return theirs + ours;
    };
    const send = async (id: number, text: string) => {
      sentBy.set(id, (sentBy.get(id) ?? 0) + 1);
      nextMessage += 1;
      await deliver(textUpdate(text, { fromId: id, messageId: nextMessage }));
    };
    const userOf = (chat: number) =>
      sql(
        `select u.id from "user" u join channel_identities i on i.user_id = u.id where i.external_id = '${String(chat)}' limit 1`
      );
    const purchaseRows = (chat: number) =>
      sql(
        `select status || '|' || rail || '|' || amount_minor || '|' || coalesce(reference, '') from purchases where user_id = '${userOf(chat)}' order by created_at`
      )
        .split("\n")
        .filter(Boolean);
    const ledgerTypes = () =>
      sql(
        "select type from audit_events where type like 'purchase.%' order by seq"
      )
        .split("\n")
        .filter(Boolean);
    const lastToolResult = () => world.seen.at(-1) ?? "";
    /** The last tool output the model was shown, for a failure to say, not the request's tail. */
    const lastToolOutput = () => {
      const body = lastToolResult();
      try {
        const { input } = z
          .looseObject({
            input: z
              .array(
                z.looseObject({
                  type: z.string().optional(),
                  output: z.unknown(),
                })
              )
              .catch([]),
          })
          .parse(JSON.parse(body));
        const output = input.findLast(
          ({ type }) => type === "function_call_output"
        )?.output;
        const words = z.string().safeParse(output);
        return words.success ? words.data : JSON.stringify(output ?? null);
      } catch {
        // Not a request body that parses, so its tail is all there is to show.
        return body.slice(-400);
      }
    };
    const connectWallet = (chat: number) => {
      const userId = userOf(chat);
      sql(
        `insert into account (id, issuer, "accountId", "providerId", "userId", "accessToken", "accessTokenExpiresAt", scope, "createdAt", "updatedAt") values ('acct-${userId}', 'https://login.link.com', 'link-${userId}', 'link', '${userId}', '${walletToken}', now() + interval '1 day', 'payment_methods.agentic userinfo:read', now(), now()) on conflict do nothing`
      );
    };

    // Tables ------------------------------------------------------------------------------

    await scenario(
      "table: options with links that open the booking on their phone, and plain words on what it cannot finish",
      async () => {
        const id = await person();
        world.coordinator.push(
          call("find_table", {
            restaurant: "italian",
            near: "soho",
            party_size: 2,
            at: "2026-11-07T20:00",
            prefer: "rating",
          }),
          say(
            "going with 1, trattoria esempio, best rated. i can't book it from here, so tap its link to book it on your phone."
          )
        );
        await send(id, "find me a table for 2 at 8");
        await until(() => photosTo(id).length > 0, "the options card");
        await until(
          () => world.seen.length >= 2,
          "the model reading what was found"
        );
        const places = hitsTo("places.googleapis.com");
        check(
          places.length === 1,
          `one place search, not ${String(places.length)}`
        );
        check(
          (places[0]?.headers["x-goog-fieldmask"] ?? "").includes(
            "places.attributions"
          ),
          "the field mask on the wire"
        );
        check(
          !JSON.stringify(places[0]).includes(String(id)),
          "nothing of the person in the place search"
        );
        const read = lastToolResult();
        check(
          read.includes("opentable.com/s?covers=2"),
          "an OpenTable link for two"
        );
        check(read.includes("dateTime=2026-11-07T20%3A00"), "at eight");
        check(
          read.includes("Nothing here can be booked from this chat"),
          "the plain words on what it cannot do"
        );
        check(read.includes("Google Maps"), "Google's attribution");
        check(
          read.includes("They can already see these as a numbered card"),
          "the model is told the card is with them"
        );
        await until(
          () => spokenTo(id).some((text) => /trattoria esempio/iu.test(text)),
          "the one line"
        );
        check(
          purchaseRows(id).length === 0,
          "nothing recorded as bought or booked"
        );
      }
    );

    // Flights ----------------------------------------------------------------------------

    let flyer = 0;
    await scenario(
      "flight: search, choose, approve, book on the rail's receipt, and what did you do",
      async () => {
        const id = await person();
        flyer = id;
        world.coordinator.push(
          call("search_flights", {
            from: "JFK",
            to: "ORD",
            depart_on: "2026-12-04",
            adults: 1,
            prefer: "shortest",
          }),
          say("going with 2, the direct one. want me to hold it?")
        );
        await send(id, "flights jfk to chicago on dec 4");
        await until(() => photosTo(id).length > 0, "the flights card");
        await until(
          () => world.seen.length >= 2,
          "the model reading the flights"
        );
        const offerRequest = hitsTo("api.duffel.com", "/air/offer_requests")[0];
        check(
          offerRequest?.path.includes("supplier_timeout=9000") === true,
          "the supplier timeout on the wire"
        );
        check(
          offerRequest?.headers["duffel-version"] === "v2",
          "Duffel's version header"
        );
        const read = lastToolResult();
        // Duffel lists cheapest first, so the one-stop fare is 1 and the direct one is 2.
        const around = (key: string) =>
          read.slice(
            Math.max(0, read.indexOf(key) - 200),
            read.indexOf(key) + 400
          );
        check(
          read.includes("1 is cheapest of the options found, 2 is shortest"),
          `cheapest and shortest, honestly: ${around("cheapest_and_shortest")}`
        );
        check(
          read.includes("going with 2, Duffel Airways ZZ 101: shortest"),
          "the one taken forward, by the numbers"
        );
        check(
          read.includes('\\"bookable_here\\":true') ||
            read.includes('"bookable_here":true'),
          "bookable here"
        );
        await until(
          () => spokenTo(id).some((text) => /direct one/iu.test(text)),
          "the pick"
        );

        const before = questionsTo(id).length;
        world.coordinator.push(
          call("book_travel", {
            kind: "flight",
            offer_id: "off_direct",
            what: "Duffel Airways ZZ 101, JFK 08:00 to ORD 10:10 on Dec 4",
            supplier: "Duffel Airways",
            amount_minor: 18_940,
            currency: "USD",
            first_day: "2026-12-04",
            last_day: "2026-12-04",
            terms:
              "Non-refundable. Held until Dec 2, then it lapses unless paid.",
            travellers: [
              {
                given_name: "Sam",
                family_name: "Sample",
                born_on: "1990-01-01",
                title: "mr",
                gender: "m",
              },
            ],
          }),
          say(
            "held. your reference is SMPL7Q, and it must be paid by dec 2 or it lapses."
          )
        );
        await send(id, "yes hold the direct one");
        const asked = await nextQuestion(id, before);
        const words = textOf(asked);
        check(words.includes("$189.40"), `the price in the question: ${words}`);
        check(words.includes("Duffel Airways"), "who gets it");
        check(
          /names, dates of birth/iu.test(words),
          `what goes to the seller: ${words}`
        );
        check(
          hitsTo("api.duffel.com", "/air/orders").length === 0,
          "nothing ordered before the yes"
        );
        await tapOn(id, asked, /approve|yes|ok/iu);
        await until(
          () => hitsTo("api.duffel.com", "/air/orders").length === 1,
          "the order"
        );
        const order = sentBody(hitsTo("api.duffel.com", "/air/orders")[0]);
        check(order.data?.type === "hold", "a hold, with nothing paid");
        check(
          !JSON.stringify(order).includes("payments"),
          "no payment in the order"
        );
        await until(
          () => purchaseRows(id).some((row) => row.startsWith("held|")),
          "the record of the hold"
        );
        check(
          purchaseRows(id)[0]?.endsWith("|SMPL7Q") === true,
          `the rail's reference on the record: ${purchaseRows(id).join(",")}`
        );
        check(
          ledgerTypes().includes("purchase.submitted"),
          `the hold on the ledger: ${ledgerTypes().join(",")}`
        );
        await until(
          () => lastToolResult().includes("SMPL7Q"),
          "the reference from the rail, given to the model"
        );

        world.coordinator.push(call("what_did_you_do", {}));
        const spoken = spokenTo(id).length;
        await send(id, "what did you do");
        await until(
          () =>
            spokenTo(id)
              .slice(spoken)
              .some((text) => /purchase/iu.test(text)),
          "the answer from the ledger"
        );
        // The hold's question is on the ledger whole: its codes went joined by a comma, which no
        // audit code holds, and the row was lost (SXR3I-31).
        check(
          !serverLog.join("").includes("[audit] could not record"),
          "every ledger row of it recorded"
        );
      }
    );

    // Buying -----------------------------------------------------------------------------

    const mugs = {
      merchant_name: "Sample Store",
      merchant_origin: storeOrigin,
      items: [
        { name: "Sample mug", quantity: 2, unit_minor: 1200, sku: "mug-1" },
      ],
      total_minor: 2400,
      currency: "USD",
      why: "two of the blue mugs they picked",
      cart_variants: [{ id: "44012345", quantity: 2 }],
      buyer: { name: "Sam Sample", email: "sam@example.com" },
    };

    let buyer = 0;
    await scenario(
      "buy: approve, the wallet asks them itself, pay with a one-time token, the store's receipt, and what did you buy",
      async () => {
        const id = await person();
        buyer = id;
        connectWallet(id);
        world.walletStatus = "pending_approval";
        const before = questionsTo(id).length;
        const asking = stepMark(id);
        world.coordinator.push(
          call("buy", mugs),
          say(
            "your wallet will ask you to approve $24.00. tell me once you have."
          )
        );
        await send(id, "buy the two blue mugs");
        const asked = await nextQuestion(id, before);
        const words = textOf(asked);
        check(
          words.includes("$24.00") && words.includes("store.example"),
          `merchant and total in the question: ${words}`
        );
        check(
          /never your card number/iu.test(words),
          `who sees what: ${words}`
        );
        check(
          /deposit insurance/iu.test(words),
          `what isn't insured: ${words}`
        );
        check(
          hitsTo("api.link.com").length === 0 &&
            hitsTo("store.example").length === 0,
          "no rail heard of it before the yes"
        );
        await tapOn(id, asked, /approve|yes|ok/iu);
        await until(
          () => hitsTo("api.link.com", "/spend_requests").length >= 1,
          "the spend request"
        );
        const spendBody = sentBody(
          hitsTo("api.link.com", "/spend_requests")[0]
        );
        check(
          spendBody.credential_type === "shared_payment_token",
          "a token, never a card"
        );
        check(
          spendBody.amount === 2400 && spendBody.currency === "usd",
          "for exactly the approved total"
        );
        check(
          (spendBody.context ?? "").length >= 100,
          "a context of at least 100 characters"
        );
        check(
          hitsTo("store.example", "/acp/checkout_sessions")[0]?.headers[
            "api-version"
          ] === "2026-04-17",
          "the store's protocol version"
        );
        await until(
          () =>
            linksTo(id).some((url) =>
              url.includes("app.link.com/activity/approve")
            ),
          "the wallet's approval page, sent to them"
        );
        await until(
          () =>
            purchaseRows(id)[0]?.startsWith("awaiting_wallet|link|2400") ===
            true,
          "waiting on their wallet"
        );

        // Its order confirmation, then the turn's own last line, before they say anything more.
        await until(
          () =>
            spokenTo(id).some((text) =>
              /order confirmation: 2 × Sample mug.*waiting on your wallet/iu.test(
                text
              )
            ),
          "the order confirmation while the wallet asks"
        );
        await until(
          () =>
            spokenTo(id).some((text) => /tell me once you have/iu.test(text)),
          "the turn's last line"
        );
        world.walletStatus = "approved";
        const purchaseId = sql(
          `select id from purchases where user_id = '${userOf(id)}' limit 1`
        );
        const again = questionsTo(id).length;
        world.coordinator.push(
          call("finish_purchase", { purchase_id: purchaseId }),
          say("paid. order order_sample_1, on the store's receipt.")
        );
        await send(id, "done, approved it");
        const finishing = await nextQuestion(id, again);
        await tapOn(id, finishing, /approve|yes|ok/iu);
        await until(
          () =>
            hitsTo(
              "store.example",
              "/acp/checkout_sessions/cs_sample_1/complete"
            ).length === 1,
          "the store paid with the token"
        );
        const complete = sentBody(
          hitsTo(
            "store.example",
            "/acp/checkout_sessions/cs_sample_1/complete"
          )[0]
        );
        check(
          complete.payment_data?.token === "spt_sample_1",
          "the one-time token went to the store"
        );
        check(
          world.hits
            .filter((hit) => hit.body.includes("spt_sample_1"))
            .every((hit) => hit.host === "store.example"),
          "and nowhere else"
        );
        await until(
          () =>
            purchaseRows(id)[0]?.startsWith("paid|link|2400|order_sample_1") ===
            true,
          "paid, on the receipt"
        );
        check(
          ledgerTypes().includes("purchase.confirmed"),
          "the receipt on the ledger"
        );
        check(
          !lastToolResult().includes("spt_sample_1") &&
            !lastToolResult().includes(walletToken),
          "no token or wallet key reaches the model"
        );
        check(
          !sql("select row_to_json(p)::text from purchases p").includes("spt_"),
          "no token on the record"
        );

        await until(
          () =>
            spokenTo(id).some((text) =>
              /order confirmation: 2 × Sample mug.*paid, order order_sample_1/iu.test(
                text
              )
            ),
          "the order confirmation once paid"
        );
        await until(
          () =>
            spokenTo(id).some((text) => /on the store's receipt/iu.test(text)),
          "the turn's last line once paid"
        );
        // Paid on the store's receipt and said so: the hand-back (F17).
        countSteps("buy", asking);
        world.coordinator.push(
          call("what_did_you_buy", {}),
          say("two sample mugs from sample store, $24.00, paid.")
        );
        await send(id, "what did you buy");
        await until(
          () =>
            world.coordinator.length === 0 &&
            lastToolResult().includes("order_sample_1"),
          "what was bought, from the record"
        );
        await until(
          () => spokenTo(id).some((text) => /two sample mugs/iu.test(text)),
          "the answer"
        );
        // The turn's own work after it has spoken, before the next message.
        await sleep(3000);
      }
    );

    await scenario(
      "buy: a return goes to the store's own returns page",
      async () => {
        const id = buyer;
        check(id !== 0, "a buyer from the scenario before");
        const purchaseId = sql(
          `select id from purchases where user_id = '${userOf(id)}' and status = 'paid' limit 1`
        );
        world.coordinator.push(
          call("return_purchase", { purchase_id: purchaseId }),
          say(
            "that's the store's returns page. it isn't returned until they confirm."
          )
        );
        const before = questionsTo(id).length;
        await send(id, "return the mugs");
        // A session that has read a store's answers asks about an id a model gave, before it acts.
        const answered = () =>
          questionsTo(id).length > before ||
          linksTo(id).includes(`${storeOrigin}/returns`);
        await until(answered, "the question or the returns page");
        if (questionsTo(id).length > before) {
          await tapOn(id, await nextQuestion(id, before), /approve|yes|ok/iu);
        }
        await until(
          () => linksTo(id).some((url) => url === `${storeOrigin}/returns`),
          "the returns page"
        );
        await until(
          () => purchaseRows(id)[0]?.startsWith("return_requested|") === true,
          "the return on the record"
        );
      }
    );

    await scenario(
      "buy: a limit they set stops it before any rail is asked",
      async () => {
        const id = await person();
        connectWallet(id);
        world.coordinator.push(
          call("set_spend_limits", {
            currency: "USD",
            per_purchase_minor: 1000,
          }),
          say("saved.")
        );
        await send(id, "never spend more than $10 on one thing");
        await until(
          () =>
            sql(
              `select per_purchase_minor from spend_limits where user_id = '${userOf(id)}'`
            ) === "1000",
          "the limit saved"
        );
        const before = questionsTo(id).length;
        world.coordinator.push(
          call("buy", mugs),
          say("that's over your $10 limit, so i didn't buy it.")
        );
        await send(id, "buy the two blue mugs");
        const asked = await nextQuestion(id, before);
        await tapOn(id, asked, /approve|yes|ok/iu);
        await until(() => world.coordinator.length === 0, "the turn to finish");
        await sleep(500);
        check(
          lastToolResult().includes("over the most you set for one purchase"),
          `the limit's words: ${lastToolOutput().slice(0, 600)}`
        );
        check(
          hitsTo("api.link.com").length === 0 &&
            hitsTo("store.example").length === 0,
          "no rail heard of it"
        );
        check(purchaseRows(id).length === 0, "nothing recorded");
      }
    );

    await scenario(
      "buy: a rail the market does not allow falls back to a cart link to pay on their phone",
      async () => {
        operatorCommand([
          "set",
          "markets.us.payments.modes",
          JSON.stringify(["partner", "handoff"]),
          "--reason",
          "e2e: no link tokens",
        ]);
        await sleep(configAppliesMs);
        const id = await person();
        connectWallet(id);
        const before = questionsTo(id).length;
        world.coordinator.push(
          call("buy", mugs),
          say(
            "your cart's ready on the store's checkout. nothing's paid until you pay there."
          )
        );
        await send(id, "buy the two blue mugs");
        const asked = await nextQuestion(id, before);
        check(
          /store's own checkout/iu.test(textOf(asked)),
          `how they will pay, now: ${textOf(asked)}`
        );
        await tapOn(id, asked, /approve|yes|ok/iu);
        await until(
          () =>
            linksTo(id).some((url) => url === `${storeOrigin}/cart/44012345:2`),
          "the cart link"
        );
        check(
          hitsTo("api.link.com").length === 0,
          "the wallet was never asked"
        );
        await until(
          () =>
            purchaseRows(id)[0]?.startsWith("handed_off|shopify-cart|2400") ===
            true,
          "handed off, nothing paid"
        );
        check(
          ledgerTypes().includes("purchase.handoff_sent"),
          "the hand-off on the ledger"
        );
      }
    );

    // Hand-back: one yes, then the seller's own page on their phone ------------------------

    const handBack = async (market: "us" | "in") => {
      const id = await person(market);
      const currency = market === "in" ? "INR" : "USD";
      const page = `https://stays.example/checkout/cart-${String(id)}`;
      const before = questionsTo(id).length;
      const sentBefore = messagesTo(id).length;
      world.coordinator.push(
        call("book_travel", {
          kind: "stay",
          offer_id: `stays-example-harbour-${market}`,
          what: "Harbour Hotel, 3 nights, Dec 4 to 7",
          supplier: "Harbour Hotel",
          amount_minor: 52_500,
          currency,
          first_day: "2026-12-04",
          last_day: "2026-12-07",
          terms:
            "Free cancellation until Dec 1, then the first night is charged.",
          fees: [
            { label: "resort fee, paid at the hotel", amount_minor: 4500 },
          ],
          cancel_by: "2026-12-01T23:59:00Z",
          expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
          seller_page: page,
        }),
        say(
          "it's at harbour hotel's own checkout now. tap the link to book and pay there; nothing is booked until you do."
        )
      );
      await send(
        id,
        "book the harbour hotel for dec 4 to 7 on stays.example, i'll pay myself"
      );
      const asked = await nextQuestion(id, before);
      const words = textOf(asked);
      for (const [what, pattern] of [
        ["the total", market === "in" ? /525\.00/u : /\$525\.00/u],
        ["the fee inside it", /resort fee, paid at the hotel/u],
        ["the refund terms", /Refunds and cancelling: Free cancellation/u],
        ["the cancel-by", /Free cancellation until 2026-12-01 23:59 UTC/u],
        ["the chosen seller", /Only Harbour Hotel gets your details/u],
        ["the yes's own expiry", /This yes holds until/u],
        ["paying on their own device", /on your phone/u],
      ] as const) {
        check(pattern.test(words), `${what} in the question: ${words}`);
      }
      check(
        hitsTo("stays.example").length === 0,
        "nothing reached the seller before the yes"
      );
      await tapOn(id, asked, /approve|yes|ok/iu);
      await until(
        () => linksTo(id).includes(page),
        "the seller's own page, sent to their phone"
      );
      await until(
        () =>
          spokenTo(id).some((text) =>
            /order confirmation: 1 × Harbour Hotel, 3 nights.*from Harbour Hotel/iu.test(
              text
            )
          ),
        "the order confirmation in the chat"
      );
      const confirmation =
        spokenTo(id).find((text) => /^order confirmation/iu.test(text)) ?? "";
      check(
        /nothing is paid until you finish it on their page/iu.test(
          confirmation
        ) && /refunds and cancelling: Free cancellation/iu.test(confirmation),
        `the confirmation's status and terms: ${confirmation}`
      );
      await until(
        () =>
          purchaseRows(id)[0]?.startsWith("handed_off|handoff|52500") === true,
        "handed off, nothing booked or paid"
      );
      // Counted up to the message that carries the seller's page, not at whatever moment this
      // line runs: anything with buttons sent after the hand-back (a reminder offered for the
      // cancel-by, the speak-up question) came after the page, and under load it can land before
      // this check does (OPS3-4).
      const sentNow = messagesTo(id);
      const pageAt = sentNow.findIndex((item) =>
        JSON.stringify(item.params).includes(page)
      );
      const askedFirst = sentNow
        .slice(sentBefore, pageAt === -1 ? undefined : pageAt)
        .filter((item) => questionsTo(id).includes(item));
      check(
        pageAt !== -1 && askedFirst.length === 1,
        `one question before the seller's page: ${String(askedFirst.length)} (${askedFirst
          .map((item) => JSON.stringify(textOf(item).slice(0, 120)))
          .join(", ")}); after it: ${sentNow
          .slice(pageAt + 1)
          .filter((item) => questionsTo(id).includes(item))
          .map((item) => JSON.stringify(textOf(item).slice(0, 120)))
          .join(", ")}`
      );
      check(
        hitsTo("stays.example").length === 0 &&
          hitsTo("api.duffel.com", "/stays").length === 0,
        "nothing of theirs was sent to any seller from here"
      );
      check(
        lastToolResult().includes("where it stopped"),
        `the coordinator told to say where it stopped: ${lastToolResult().slice(-300)}`
      );
      const exported = sql(
        `select fees::text || '|' || coalesce(refund_terms, '') || '|' || coalesce(cancel_by::text, '') from purchases where user_id = '${userOf(id)}'`
      );
      check(
        exported.includes("resort fee") &&
          exported.includes("Free cancellation"),
        `the confirmation's terms on the record: ${exported}`
      );
      return id;
    };

    /* oxlint-disable eslint/no-await-in-loop -- Three runs in a row, one after the other. */
    for (const run of [1, 2, 3]) {
      await scenario(`hand-back: a hotel in the us, run ${String(run)}`, () =>
        handBack("us").then(() => undefined)
      );
      await scenario(`hand-back: a hotel in india, run ${String(run)}`, () =>
        handBack("in").then(() => undefined)
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */

    await scenario(
      "hand-back: a upi link in india, with its confirmation, and no rail that moves money",
      async () => {
        const id = await person("in");
        const before = questionsTo(id).length;
        world.coordinator.push(
          call("buy", {
            merchant_name: "Sample Kirana",
            merchant_origin: "https://kirana.example",
            items: [{ name: "Sample tea", quantity: 1, unit_minor: 24_000 }],
            total_minor: 24_000,
            currency: "INR",
            why: "the tea they asked for, to pay by upi",
            upi_payee_address: "samplekirana@upi",
            upi_payee_name: "Sample Kirana",
            refund_terms: "Returns within 7 days, unopened.",
          }),
          say(
            "your upi app has it ready. nothing is paid until you approve it there."
          )
        );
        await send(id, "buy the sample tea from sample kirana by upi");
        const asked = await nextQuestion(id, before);
        check(
          /upi app opens/u.test(textOf(asked)),
          `how they pay, in the question: ${textOf(asked)}`
        );
        await tapOn(id, asked, /approve|yes|ok/iu);
        await until(
          () => spokenTo(id).some((text) => text.includes("upi://pay")),
          "the upi link, in words"
        );
        await until(
          () =>
            purchaseRows(id)[0]?.startsWith("handed_off|upi-link|24000") ===
            true,
          "handed off on the upi link"
        );
        await until(
          () =>
            spokenTo(id).some((text) =>
              /order confirmation: 1 × Sample tea from Sample Kirana/iu.test(
                text
              )
            ),
          "the order confirmation"
        );
        check(hitsTo("api.link.com").length === 0, "no payment rail was asked");
      }
    );

    console.log(`flyer ${String(flyer)}`);
  } finally {
    server?.kill("SIGKILL");
    postgres.stop();
    front.closeAllConnections();
    front.close();
    await Promise.race([telegram.close(), sleep(2000)]);
    // A failed run keeps its built copy, for `--tree` next time.
    if (!given && results.every((result) => result.passed)) {
      rmSync(join(scratch, "tree"), { recursive: true, force: true });
    } else if (!given) {
      console.log(`built copy kept at ${join(scratch, "tree")}`);
    }
  }
  if (stepCounts.length > 0) {
    console.log(`STEPS ${JSON.stringify(stepCounts)}`);
  }
  const failed = results.filter((result) => !result.passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `${String(results.length - failed.length)} of ${String(results.length)} passed`
  );
  if (failed.length > 0) {
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    console.log(`server log in ${join(scratch, "server.log")}`);
    process.exitCode = 1;
  }
}

await main();
// Nothing else is waited for: a fake's sockets kept open must not keep the run alive.
process.exit(process.exitCode ?? 0);
