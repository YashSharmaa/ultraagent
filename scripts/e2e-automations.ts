/**
 * `pnpm test:e2e-automations`: automations built by talking on the real stack (wave 8, 8B; decisions
 * AT1 to AT14; A-10, A-15, LC-03, G4). A real built server and real Postgres, with the model,
 * Telegram and Google answered by real HTTP fakes over the server's own way out, and a store's
 * product page and a restaurant's booking page served the same way, each read with no model.
 *
 * The model is scripted: it calls `automations-create`, `remind-at-place`, `automations-update` and
 * `week-recap` as a real one would. What is judged is what reached the fake Telegram, the fake
 * Google and the database:
 *
 * - the card: one message with [Run now] [Pause] [Edit] [Delete], its four plain lines and its #n;
 * - [Run now]: quiet above the line, and the card of what it found under it, with [Take #1];
 * - a run at its time through the sweep, after the server was killed and started again;
 * - [Pause], [Resume], and "pause my automations" in words;
 * - commit steps that keep their own approvals: [Take #1] on a booking page's time, then the
 *   calendar asks on its own, and [Add it] makes exactly that event at the fake Google;
 * - a countdown that rings ahead with the official link and never books, and booking refused there;
 * - leaving work from a live share, and the 6 pm stand-in with no share;
 * - the weekly recap from the ledger, and a button on it that undoes what it names.
 *
 *   pnpm test:e2e-automations                 everything, on a fresh build of a copy of the tree
 *   pnpm test:e2e-automations --tree <copy>   on a copy already built (`--keep` leaves one)
 *   pnpm test:e2e-automations --port 56200 --pg-port 56201 --front-port 56202
 *        --browser-port 56203 --engine-port 56204 --runner-port 56205
 *   pnpm test:e2e-automations --live-fare     A-10's Friday fares on Google Flights' real page:
 *                                             [Run now] posts the flight card; nothing is booked
 *
 * It needs Homebrew Postgres and a Chromium, uses a throwaway cluster and state directory of its
 * own, and reads no real key but the guard's (LHG2). Nothing but the guard's question and
 * `--live-fare`'s one page can reach a real vendor.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  recipeGrantMaterial,
  recipeNameKey,
  recipeSpecSchema,
} from "../core/compute/recipes.ts";
import { jsonObjectSchema } from "../core/control-plane/types.ts";
import type { JsonObject, JsonValue } from "../core/control-plane/types.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import { answerLookBack } from "./lib/off-turn.ts";
import {
  admitOnTelegram,
  freshUpdateId,
  messageUpdate,
  startFakeTelegram,
  tapUpdate,
  telegramMessage,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import type { ExecCall } from "../tests/helpers/fake-docker-engine.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { startStandInRunner } from "./lib/workspace/stand-in-runner.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { deferredTools } from "../core/turn/deferred-tools.ts";
import { pressCookieOf } from "./lib/press-cookie.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

/** The tools a person's turn holds in the framework's catalog, not on the request (CSP2). */
const heldInCatalog = new Set(deferredTools);
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
function flag(name: string, fallback: number) {
  const at = argv.indexOf(name);
  const value = at === -1 ? undefined : Number(argv[at + 1]);
  return value !== undefined && Number.isInteger(value) ? value : fallback;
}
const serverPort = flag("--port", 56_200);
const pgPort = flag("--pg-port", 56_201);
const frontPort = flag("--front-port", 56_202);
const browserPort = flag("--browser-port", 56_203);
/** The stand-in runner's engine and its service, for the code step (HX83). */
const enginePort = flag("--engine-port", 56_204);
const runnerPort = flag("--runner-port", 56_205);
const liveFare = argv.includes("--live-fare");
const podSecret = "e2e-automations-browser-pod-secret-not-real";
const treeAt = argv.indexOf("--tree");
const builtTree = treeAt === -1 ? undefined : argv[treeAt + 1];
const keepTree = argv.includes("--keep");
const database = "agent_e2e_automations";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const telegramToken = "565656:e2e-automations-token-not-real";
const telegramSecret = "e2e-automations-telegram-secret";
const sweepSecret = "e2e-automations-sweep-secret";
const clientId = "e2e-automations-client.apps.example";
const clientSecret = "e2e-automations-client-secret-not-real";
const publicOrigin = "https://automations-e2e.example";
const redirectUri = `${baseUrl}/connect/google/callback`;
const product = "https://shop.example/headphones";
const tables = "http://tables.example/tavo";

const caller = processEnvironment();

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

// The scripted model ----------------------------------------------------------------

type ModelStep =
  | { readonly say: string }
  | { readonly call: RegExp; readonly args: JsonObject };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: RegExp, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

const script: ModelStep[] = [];
/** What each model call was, in a few words: its questions, or how its words begin. */
const callsMade: string[] = [];
const world = {
  script,
  modelCalls: 0,
  calls: callsMade,
  repliesServed: 0,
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

function answerModel(path: string, body: Buffer, response: ServerResponse) {
  const text = body.toString("utf8");
  if (answerLookBack(path, text, response)) return;
  world.modelCalls += 1;
  world.calls.push(
    path.endsWith("/decisions")
      ? `decisions: ${[...text.matchAll(/"name":"([a-z_]+)"/gu)]
          .map(([, name]) => name ?? "")
          .slice(0, 8)
          .join(",")}`
      : `responses: ${/"(?:text|content)":"([^"]{0,80})/u.exec(text)?.[1] ?? ""}`
  );
  if (path.endsWith("/decisions")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: [
          { type: "choice", name: "route", choice: "tools", confidence: 1 },
          { type: "choice", name: "reaction", choice: "none", confidence: 1 },
        ],
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    );
    return;
  }
  const parsed = requestBodySchema.parse(JSON.parse(text));
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    respondSse(response, textStreamEvents(parsed.model, "They talked."));
    return;
  }
  // A worker the [Take #1] tap starts gets no script: it hands back at once.
  if (!/"stream"\s*:\s*true/u.test(text)) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(responseJson(parsed.model, "Done.")));
    return;
  }
  const step = world.script.shift();
  world.repliesServed += 1;
  if (step && "call" in step) {
    const offered = parsed.tools.map((tool) => tool.name ?? "");
    const name = offered.find((candidate) => step.call.test(candidate));
    // A tool a person's turn holds in the catalog (CSP2: a place reminder, the week's recap) is not
    // on the request; a real model finds it there and calls it through `eve__tool` (F84), as
    // `e2e-work` and `e2e-people` do, so its approval and its gate still run by its own name (WL2).
    // A name the product does not defer stays "NOT OFFERED".
    const held = /^\^([a-z_-]+)\$$/u.exec(step.call.source)?.[1];
    const viaCatalog =
      name === undefined &&
      held !== undefined &&
      heldInCatalog.has(held) &&
      offered.includes("eve__tool");
    respondSse(
      response,
      name !== undefined
        ? toolStreamEvents(parsed.model, name, JSON.stringify(step.args))
        : viaCatalog
          ? toolStreamEvents(
              parsed.model,
              "eve__tool",
              JSON.stringify({ name: held, input: step.args })
            )
          : textStreamEvents(parsed.model, `NOT OFFERED ${step.call.source}`)
    );
    return;
  }
  respondSse(
    response,
    textStreamEvents(
      parsed.model,
      step?.say ?? `reply number ${String(world.repliesServed)}.`
    )
  );
}

// The pages ----------------------------------------------------------------------------

const store = { price: 349, reads: 0 };

/** A product page whose own markup states its price, as JSON-LD (MN5). */
function productPage() {
  const offer = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Sony WH-1000XM5",
    offers: {
      "@type": "Offer",
      price: store.price.toFixed(2),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
    },
  };
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sony WH-1000XM5 | Shop</title><script type="application/ld+json">${JSON.stringify(offer)}</script></head><body><h1>Sony WH-1000XM5</h1><p>Wireless noise cancelling headphones with 30 hours of battery and quick charging.</p><p>Price: $${store.price.toFixed(2)}</p><p>Free delivery and returns within 30 days. In stock and ready to ship today.</p></body></html>`;
}

/** The times open on the booking page now. */
const booking = { open: ["19:30", "20:00"] };

function tablePage() {
  const times = ["19:30", "20:00", "22:15"].map((clock) => {
    const [hours = "0", minutes = "0"] = clock.split(":");
    const hour = Number(hours);
    const shown = `${String(hour > 12 ? hour - 12 : hour)}:${minutes} PM`;
    return booking.open.includes(clock)
      ? `<button>${shown}</button>`
      : `<button disabled>${shown}</button>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Tavo | Book a table</title></head><body><h1>Book a table at Tavo</h1><p>Saturday, 2 guests</p>${times.join("")}</body></html>`;
}

// The Google fake ----------------------------------------------------------------------

const b64 = (value: string) => Buffer.from(value).toString("base64url");

/** Events made on their calendar, as the Calendar v3 insert received them. */
const madeEvents: JsonObject[] = [];
const google = {
  codes: new Map<
    string,
    { challenge: string; scope: string; redirect: string; account: string }
  >(),
  access: new Map<string, { account: string; scope: string }>(),
  refresh: new Map<string, { account: string; scope: string }>(),
  issued: 0,
  /** Events made on their calendar, as the Calendar v3 insert received them. */
  made: madeEvents,
};

function issue(account: string, scope: string) {
  google.issued += 1;
  const access = `ya29.fake-access-${String(google.issued)}-${account}`;
  const refresh = `1//fake-refresh-${String(google.issued)}-${account}`;
  google.access.set(access, { account, scope });
  google.refresh.set(refresh, { account, scope });
  return {
    access_token: access,
    expires_in: 3600,
    token_type: "Bearer",
    scope,
    refresh_token: refresh,
    id_token: `${b64(JSON.stringify({ alg: "none" }))}.${b64(JSON.stringify({ email: `person-${account}@example.com` }))}.sig`,
  };
}

function consent(authorizeUrl: string, account: string) {
  const url = new URL(authorizeUrl);
  const code = `4/fake-code-${String(google.codes.size + 1)}`;
  google.codes.set(code, {
    challenge: url.searchParams.get("code_challenge") ?? "",
    scope: url.searchParams.get("scope") ?? "",
    redirect: url.searchParams.get("redirect_uri") ?? "",
    account,
  });
  return { code, state: url.searchParams.get("state") ?? "" };
}

function json(response: ServerResponse, status: number, body: JsonValue) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function answerGoogle(
  method: string,
  host: string,
  path: string,
  body: string,
  bearer: string | undefined,
  response: ServerResponse
) {
  const url = new URL(path, `https://${host}`);
  if (host === "oauth2.googleapis.com") {
    const form = new URLSearchParams(body);
    if (url.pathname === "/revoke") {
      json(response, 200, {});
      return;
    }
    if (
      form.get("client_id") !== clientId ||
      form.get("client_secret") !== clientSecret
    ) {
      json(response, 401, { error: "invalid_client" });
      return;
    }
    if (form.get("grant_type") === "authorization_code") {
      const code = google.codes.get(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        !code ||
        code.challenge !== challenge ||
        code.redirect !== form.get("redirect_uri")
      ) {
        json(response, 400, { error: "invalid_grant" });
        return;
      }
      google.codes.delete(form.get("code") ?? "");
      json(response, 200, issue(code.account, code.scope));
      return;
    }
    const held = google.refresh.get(form.get("refresh_token") ?? "");
    if (!held) {
      json(response, 400, { error: "invalid_grant" });
      return;
    }
    json(response, 200, issue(held.account, held.scope));
    return;
  }
  if (!bearer || !google.access.has(bearer)) {
    json(response, 401, { error: { code: 401 } });
    return;
  }
  if (
    host === "www.googleapis.com" &&
    url.pathname.startsWith("/calendar/v3")
  ) {
    if (method === "POST" && url.pathname.endsWith("/events")) {
      const event = z.record(z.string(), z.unknown()).parse(JSON.parse(body));
      const made: JsonObject = {
        id: `made-${String(google.made.length + 1)}`,
        status: "confirmed",
        summary: z.string().catch("").parse(event.summary),
        start: jsonObjectSchema.catch({}).parse(event.start),
        end: jsonObjectSchema.catch({}).parse(event.end),
      };
      google.made.push(made);
      json(response, 200, made);
      return;
    }
    json(response, 200, { items: [] });
    return;
  }
  if (host === "gmail.googleapis.com") {
    json(response, 200, { messages: [] });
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

const googleHosts = new Set([
  "oauth2.googleapis.com",
  "gmail.googleapis.com",
  "www.googleapis.com",
  "people.googleapis.com",
]);

function hourIn(zone: string) {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(Date.now())
  );
}

/** Somewhere it is daytime now, so quiet hours do not hold what this tests. */
function daytimeZone() {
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
  const zone = zones.find((each) => hourIn(each) >= 9 && hourIn(each) <= 16);
  if (!zone) throw new Error("No zone on the list is in its daytime.");
  return zone;
}

/** The clock where they are, this many minutes from now, as "HH:MM", and its date. */
function localClock(zone: string, minutesFromNow: number) {
  const at = Date.now() + minutesFromNow * 60_000;
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  return { clock, day };
}

const markupSchema = z.object({
  inline_keyboard: z.array(
    z.array(
      z.object({
        text: z.string(),
        callback_data: z.string().optional(),
        url: z.string().optional(),
      })
    )
  ),
});

const results: { name: string; passed: boolean }[] = [];

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-automations-"));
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
  const unknownHosts: string[] = [];

  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      if (host === "api.openai.com") {
        answerModel(path, body, response);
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
      if (googleHosts.has(host)) {
        answerGoogle(
          request.method ?? "GET",
          host,
          path,
          body.toString("utf8"),
          request.headers.authorization?.replace(/^Bearer /u, ""),
          response
        );
        return;
      }
      if (host === "shop.example" && path.startsWith("/headphones")) {
        store.reads += 1;
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(productPage());
        return;
      }
      if (host === "tables.example") {
        const page = path.startsWith("/tavo") ? tablePage() : undefined;
        response.writeHead(page === undefined ? 404 : 200, {
          "content-type": "text/html; charset=utf-8",
        });
        response.end(page ?? "");
        return;
      }
      unknownHosts.push(host);
      response.writeHead(403);
      response.end();
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const telegramIds = [5620, 5621];
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  let child: ChildProcess | undefined;
  let browserService: ChildProcess | undefined;
  /** The stand-in runner, started for the code step alone, last, so no scenario before it has one. */
  let runner: Awaited<ReturnType<typeof startStandInRunner>> | undefined;
  const serverLog: string[] = [];
  const tree = builtTree ?? prepareTree(repositoryRoot, scratch);
  const chromium = findChromium(caller);
  if (!chromium) throw new Error("This test needs a Chromium (CHROMIUM_PATH).");
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    OPENAI_API_KEY: "e2e-automations-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    GOOGLE_OAUTH_CLIENT_ID: clientId,
    GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
    BETTER_AUTH_URL: publicOrigin,
    EVE_NEXT_PRODUCTION_ORIGIN: baseUrl,
    WORKFLOW_LOCAL_BASE_URL: baseUrl,
    LIVE_TUNNEL: "cloudflared",
    INGRESS_EDGE: "vendor",
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.overrides.browser": [
        liveFare ? "browser-pod" : "local-chromium",
      ],
      "markets.us.features.realSiteBrowsing": true,
      // A harness never commits on a real site (RR3).
      "markets.us.features.realSiteCommits": false,
    }),
    CHROMIUM_PATH: chromium,
    BROWSER_POD_URL: `http://127.0.0.1:${String(browserPort)}`,
    BROWSER_POD_SECRET: podSecret,
    BLOB_LOCAL_DIR: blobDir,
    LOCAL_STATE_DIR: join(scratch, "state"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-automations-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "8",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "10",
    EVE_SCHEDULES_DISABLED: "1",
  };
  /** The server, started and up; a second call after a kill is the restart. */
  const startServer = async () => {
    const running = spawn(
      process.execPath,
      [join(tree, ".output/server/index.mjs")],
      {
        cwd: tree,
        env: serverEnv,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    child = running;
    for (const stream of [running.stdout, running.stderr]) {
      stream.on("data", (chunk: Buffer) => {
        serverLog.push(chunk.toString("utf8"));
      });
    }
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
  };
  const stopServer = async () => {
    const running = child;
    if (running?.exitCode !== null) return;
    const exited = new Promise((resolve) => {
      running.once("exit", resolve);
    });
    running.kill("SIGKILL");
    await exited;
  };
  try {
    if (!builtTree) {
      console.log("building a copy of the tree");
      migrationForTheTree(tree, databaseEnv);
      buildAgent(tree, databaseEnv);
    }
    migrate(tree, databaseEnv);
    if (liveFare) {
      browserService = spawn(
        join(tree, "node_modules/.bin/tsx"),
        ["scripts/browser-service.ts"],
        {
          cwd: tree,
          env: {
            ...base,
            CHROMIUM_PATH: chromium,
            BROWSER_POD_SECRET: podSecret,
            BROWSER_SERVICE_HOST: "127.0.0.1",
            BROWSER_SERVICE_PORT: String(browserPort),
          },
          stdio: ["ignore", "pipe", "pipe"],
        }
      );
      for (const stream of [browserService.stdout, browserService.stderr]) {
        stream?.on("data", (chunk: Buffer) => {
          serverLog.push(chunk.toString("utf8"));
        });
      }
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
    const count = (query: string) => Number(sql(query));
    /**
     * Until no turn of anyone's is open: a turn's outcome is written only once it has settled
     * (`settleConversationTurn`), so a kill after this cuts no turn short (OWN201).
     */
    const settledTurns = async () => {
      const by = Date.now() + 30_000;
      /* oxlint-disable eslint/no-await-in-loop -- A look, a wait, another look. */
      while (
        count("select count(*) from conversation_turns where outcome is null") >
        0
      ) {
        if (Date.now() > by) {
          throw new Error(
            `A turn never settled: ${sql("select turn_key from conversation_turns where outcome is null").replaceAll("\n", ", ")}`
          );
        }
        await sleep(250);
      }
      /* oxlint-enable eslint/no-await-in-loop */
    };

    const scenario = async (name: string, run: () => Promise<void>) => {
      const live = name.startsWith("fare, live:");
      if (liveFare !== live && !name.startsWith("admitted")) return;
      const started = Date.now();
      world.script.length = 0;
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        const text = error instanceof Error ? error.message : "unexpected";
        console.log(`FAIL ${name}: ${text}`);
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
    const sendsTo = (chat: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) =>
      sendsTo(chat)
        .map(textOf)
        .filter((said) => !said.includes("what year were you born"));
    /** Every render of a card: its edits in place, and its sends again at the bottom (LM7). */
    const editsTo = (chat: number) => [
      ...telegram
        .callsTo("editMessageText")
        .filter((item) => item.params.chat_id === String(chat))
        .map(textOf),
      ...spokenTo(chat).filter((line) => line.includes("Last runs:")),
    ];
    const ask = async (id: number, words: string, expect: RegExp) => {
      const before = spokenTo(id).length;
      await deliver(textUpdate(words, { fromId: id }));
      await until(
        () =>
          spokenTo(id)
            .slice(before)
            .some((line) => expect.test(line)),
        `${expect.source} after "${words}"`
      ).catch((cause: unknown) => {
        throw new Error(
          `${cause instanceof Error ? cause.message : ""} It said: ${JSON.stringify(spokenTo(id).slice(before))}`
        );
      });
      return spokenTo(id).slice(before).join("\n");
    };
    const buttonsUnder = (chat: number, fragment: string) => {
      const message = sendsTo(chat).findLast((item) =>
        textOf(item).includes(fragment)
      );
      return (
        markupSchema
          .safeParse(message?.params.reply_markup)
          .data?.inline_keyboard.flat() ?? []
      );
    };
    const tap = async (
      chat: number,
      fragment: string,
      label: RegExp,
      expect: RegExp
    ) => {
      const button = buttonsUnder(chat, fragment).find((each) =>
        label.test(each.text)
      );
      if (!button?.callback_data) {
        throw new Error(
          `No ${label.source} under "${fragment}": ${JSON.stringify(buttonsUnder(chat, fragment))}`
        );
      }
      const before = spokenTo(chat).length;
      await deliver(
        tapUpdate(button.callback_data, {
          fromId: chat,
          messageId: 1,
          label: button.text,
        })
      );
      await until(
        () =>
          spokenTo(chat)
            .slice(before)
            .some((line) => expect.test(line)),
        `${expect.source} after tapping ${button.text}`,
        60_000
      ).catch((cause: unknown) => {
        throw new Error(
          `${cause instanceof Error ? cause.message : ""} It said: ${JSON.stringify(spokenTo(chat).slice(before))}`
        );
      });
      return spokenTo(chat).slice(before).join("\n");
    };
    const sweep = async (job: "automations" | "monitors") => {
      const response = await fetch(`${baseUrl}/internal/proactive/${job}`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      });
      check(
        response.ok,
        `the ${job} sweep answered ${String(response.status)}`
      );
      return z.unknown().parse(await response.json());
    };
    /** As if they last wrote a while ago, in a zone where it is day, so nothing holds what goes. */
    const quietAndDay = (id: number, zone = daytimeZone()) => {
      sql(
        `update channel_identities set timezone = '${zone}', timezone_source = 'stated' where channel = 'telegram' and external_id = '${String(id)}'`
      );
      sql(
        `update conversation_messages set created_at = now() - interval '20 minutes' where direction = 'in' and conversation_id in (select id from conversations where provider_conversation_id = '${String(id)}')`
      );
      return zone;
    };
    const ranNowAgain = (label: string) =>
      sql(
        `update automations set state = state - 'ranNowAt' where label = '${label.replaceAll("'", "''")}'`
      );

    const id = telegramIds[0] ?? 0;
    let zone = "UTC";

    await scenario(
      "admitted, and Google connected for their calendar",
      async () => {
        await admitOnTelegram({
          fake: telegram,
          deliver,
          fromId: id,
          phone: "+12025555620",
          text: "hi",
        });
        world.script.push(
          call(/^google-connect$/u, { abilities: ["calendar.write"] })
        );
        const sent = await ask(
          id,
          "connect my google calendar",
          /\/connect\/link\//u
        );
        const link = /https:\/\/\S+\/connect\/link\/[A-Za-z0-9_-]{43}/u.exec(
          sent
        )?.[0];
        if (!link?.startsWith(`${publicOrigin}/`))
          throw new Error(`No link in: ${sent}`);
        const opened = await fetch(link.replace(publicOrigin, baseUrl), {
          method: "POST",
          redirect: "manual",
        });
        check(
          opened.status === 303,
          `the button answered ${String(opened.status)}`
        );
        const { code, state } = consent(
          opened.headers.get("location") ?? "",
          String(id)
        );
        // The browser that pressed comes back, with the cookie its press gave it (OIB6).
        const back = await fetch(
          `${redirectUri}?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}&scope=x`,
          { headers: { cookie: pressCookieOf(opened) } }
        );
        const shown = /: (LINK \d{3} \d{3})\./u.exec(await back.text())?.[1];
        if (!shown) throw new Error("No code on the page.");
        world.script.push(say("Connected, and ready."));
        await ask(id, shown, /Google account is connected/u);
        await until(
          () =>
            spokenTo(id).some((line) => line.includes("Connected, and ready.")),
          "the turn the code picked up"
        );
        zone = quietAndDay(id);
      }
    );

    const headphones = "Headphones, weekdays";
    await scenario(
      "the card: set up by talking, one message with its four lines, its #n and [Run now] [Pause] [Edit] [Delete] (A-10, AT5)",
      async () => {
        world.script.push(
          call(/^automations-create$/u, {
            label: headphones,
            days: [0, 1, 2, 3, 4, 5, 6],
            at: "09:00",
            read: "price",
            url: product,
            condition: "under",
            belowMinor: 30_000,
            commit: ["checkout"],
          }),
          say(
            "Set: every morning at 9 I'll check the headphones, and show you if they're under $300."
          )
        );
        await ask(
          id,
          `every day at 9 check ${product} and show me if it's under $300`,
          /every morning at 9/u
        );
        await until(
          () =>
            spokenTo(id).some((line) =>
              line.includes("Looks at: the price on")
            ),
          "the card"
        );
        const card =
          spokenTo(id).findLast((line) =>
            line.includes("Looks at: the price on")
          ) ?? "";
        check(/When: every day at 9:00 am/u.test(card), `its time: ${card}`);
        check(
          /Tells you: if one is under \$300, with the card/u.test(card),
          `its condition: ${card}`
        );
        check(
          /Asks you first: taking it to the step before payment/u.test(card),
          `its step: ${card}`
        );
        check(/^#\d+ Headphones, weekdays/u.test(card), `its #n: ${card}`);
        const labels = buttonsUnder(id, "Looks at: the price on").map(
          ({ text }) => text
        );
        check(
          JSON.stringify(labels) ===
            JSON.stringify(["Run now", "Pause", "Edit", "Delete"]),
          `its buttons: ${JSON.stringify(labels)}`
        );
        check(
          count(
            "select count(*) from automations where status = 'active' and kind = 'standing'"
          ) === 1 &&
            count("select count(*) from errands where kind = 'automation'") ===
              1,
          "one automation, and its errand"
        );
        const status = await ask(id, "status", /Headphones, weekdays/u);
        check(/next/u.test(status), `status names its next run: ${status}`);
      }
    );

    await scenario(
      "[Run now]: read in code with no model, quiet above the line, and the card with [Take #1] under it (AT2, AT3)",
      async () => {
        const calls = world.modelCalls;
        const quiet = await tap(
          id,
          "Looks at: the price on",
          /^Run now$/u,
          /not under \$300/u
        );
        check(/\$349/u.test(quiet), `it says what it read: ${quiet}`);
        check(world.modelCalls === calls, "no model decided the run");
        store.price = 289;
        ranNowAgain(headphones);
        const card = await tap(
          id,
          "Looks at: the price on",
          /^Run now$/u,
          /\$289/u
        );
        check(/step before payment/u.test(card), `it offers the step: ${card}`);
        const picks = buttonsUnder(id, "$289").map(({ text }) => text);
        check(
          picks.includes("Take #1"),
          `a [Take #1] under it: ${JSON.stringify(picks)}`
        );
        check(
          count(
            "select count(*) from automation_runs where outcome = 'quiet'"
          ) === 1 &&
            count(
              "select count(*) from automation_runs where outcome = 'offered' and offer_id is not null"
            ) === 1,
          `its runs: ${sql("select outcome, line from automation_runs order by at")}`
        );
        check(
          count(
            "select count(*) from offers where source = 'automation' and action = 'checkout'"
          ) >= 1,
          "its offer is a row"
        );
        await until(
          () =>
            editsTo(id).some(
              (line) => line.includes("Last runs:") && line.includes("$289")
            ),
          "the card shows the run"
        );
      }
    );

    await scenario(
      "a run at its time through the sweep, after the server was killed and started again (A-10's restart)",
      async () => {
        await stopServer();
        sql(
          `update automations set next_run_at = now() - interval '1 minute' where label = '${headphones}'`
        );
        await startServer();
        const before = spokenTo(id).length;
        await sweep("automations");
        await until(
          () =>
            spokenTo(id)
              .slice(before)
              .some((line) => line.includes("$289")),
          "the run's message after the restart",
          60_000
        );
        check(
          count(
            "select count(*) from automation_runs where trigger = 'schedule'"
          ) === 1,
          `a scheduled run: ${sql("select trigger, outcome from automation_runs order by at")}`
        );
        check(
          count(
            `select count(*) from automations where label = '${headphones}' and next_run_at > now()`
          ) === 1,
          "its next run is set"
        );
      }
    );

    await scenario(
      '[Pause] and [Resume] by tap, and "pause my automations" in words (AT6, AT7)',
      async () => {
        await tap(
          id,
          "Looks at: the price on",
          /^Pause$/u,
          /Paused Headphones/u
        );
        check(
          sql(
            `select status from automations where label = '${headphones}'`
          ) === "paused",
          "paused"
        );
        await until(
          () => editsTo(id).some((line) => line.includes("Paused. Tap Resume")),
          "the card says paused"
        );
        // The card's own message now carries [Resume]: tapped through its key.
        // The card's newest render carries [Resume], with the adapter's own mark on its key.
        const rendered = [
          ...telegram.callsTo("sendMessage"),
          ...telegram.callsTo("editMessageText"),
        ]
          .filter(
            (item) =>
              item.params.chat_id === String(id) &&
              textOf(item).includes("Paused. Tap Resume")
          )
          .flatMap(
            (item) =>
              markupSchema
                .safeParse(item.params.reply_markup)
                .data?.inline_keyboard.flat() ?? []
          );
        const resume =
          rendered.find(({ text }) => text === "Resume")?.callback_data ?? "";
        check(
          resume !== "",
          `a [Resume] on the card: ${JSON.stringify(rendered)}`
        );
        const before = spokenTo(id).length;
        await deliver(
          tapUpdate(resume, { fromId: id, messageId: 1, label: "Resume" })
        );
        await until(
          () =>
            spokenTo(id)
              .slice(before)
              .some((line) => /is back on/u.test(line)),
          "resumed"
        ).catch((cause: unknown) => {
          throw new Error(
            `${cause instanceof Error ? cause.message : ""} Tapped ${resume} (${sql(`select id, status from automations where label = '${headphones}'`)}). It said: ${JSON.stringify(spokenTo(id).slice(before))}`
          );
        });
        world.script.push(
          call(/^automations-update$/u, { all: true, action: "pause" }),
          say("Paused all of them.")
        );
        await ask(id, "pause my automations", /Paused all of them/u);
        check(
          count("select count(*) from automations where status = 'paused'") ===
            1,
          "paused in words"
        );
      }
    );

    await scenario(
      "commit steps keep their own approvals: [Take #1] on a booking page's time, then the calendar asks on its own, and [Add it] makes exactly that event (AT4)",
      async () => {
        const day = localClock(zone, 3 * 24 * 60).day;
        world.script.push(
          call(/^automations-create$/u, {
            label: "Tavo Saturday table",
            days: [6],
            at: "10:00",
            read: "slot",
            url: tables,
            date: day,
            party: 2,
            fromTime: "19:00",
            untilTime: "21:00",
            condition: "always",
            commit: ["book", "calendar"],
          }),
          say("Set: Saturdays at 10 I'll look at Tavo for a table.")
        );
        await ask(
          id,
          "every saturday at 10 check tavo for a table for 2 between 7 and 9, book it and put it on my calendar",
          /look at Tavo/u
        );
        await until(
          () =>
            spokenTo(id).some((line) =>
              line.includes("open times on tables.example")
            ),
          "the slot card"
        );
        const found = await tap(
          id,
          "open times on tables.example",
          /^Run now$/u,
          /7:30 pm and 8:00 pm open/u
        );
        check(
          /step before it books/u.test(found),
          `it offers the step: ${found}`
        );
        const asked = await tap(
          id,
          "7:30 pm and 8:00 pm open",
          /^Take #1$/u,
          /Want it on your calendar too\?/u
        );
        check(
          asked.includes("Tavo Saturday table at tables.example"),
          `the event it will add: ${asked}`
        );
        const madeBefore = google.made.length;
        const added = await tap(
          id,
          "Want it on your calendar too?",
          /^Add it$/u,
          /Added "/u
        );
        check(google.made.length === madeBefore + 1, "one event made");
        const event = google.made.at(-1);
        check(
          JSON.stringify(event?.start ?? {}).includes(`${day}T19:30`),
          `exactly the time it showed: ${JSON.stringify(event)} (${added})`
        );
        // A second tap finds nothing asked, and makes nothing more.
        await tap(
          id,
          "Want it on your calendar too?",
          /^Add it$/u,
          /not running any more/u
        );
        check(google.made.length === madeBefore + 1, "and only one");
        check(
          count(
            "select count(*) from automation_runs where step_state = 'done'"
          ) === 1,
          "the step is settled on its run"
        );
      }
    );

    await scenario(
      "a countdown rings ahead with the official link, and never books scarce stock (G4, AT11)",
      async () => {
        // Twenty minutes off: its 30-minute alarm is due already, and rings on the next sweep.
        const opens = localClock(zone, 20);
        world.script.push(
          call(/^automations-create$/u, {
            kind: "countdown",
            label: "Rajdhani Tatkal",
            what: "Tatkal for the Rajdhani",
            opensAt: `${opens.day}T${opens.clock}`,
            link: "https://www.irctc.co.in/nget/train-search",
            alarmMinutes: [30, 2],
          }),
          say("Set: I'll ping you 30 minutes and 2 minutes before it opens.")
        );
        await ask(
          id,
          "tatkal for the rajdhani opens soon, remind me",
          /ping you 30 minutes/u
        );
        await until(
          () =>
            spokenTo(id).some((line) =>
              line.includes("I won't book it for you")
            ),
          "the countdown card"
        );
        const link = buttonsUnder(id, "I won't book it for you").find(
          ({ text }) => text === "Open irctc.co.in"
        );
        check(
          link?.url === "https://www.irctc.co.in/nget/train-search",
          `the official link: ${JSON.stringify(link)}`
        );
        world.script.push(
          call(/^automations-create$/u, {
            label: "Book the Tatkal",
            days: [3],
            at: "09:58",
            read: "slot",
            url: "https://www.irctc.co.in/nget/train-search",
            commit: ["book"],
          }),
          say("I can't book Tatkal for you, but the countdown will ping you.")
        );
        await ask(id, "and book it the moment it opens", /can't book Tatkal/u);
        check(
          count(
            "select count(*) from automations where label = 'Book the Tatkal'"
          ) === 0,
          "nothing scarce is set to book"
        );
        const before = spokenTo(id).length;
        await sweep("automations");
        await until(
          () =>
            spokenTo(id)
              .slice(before)
              .some((line) => /Tatkal for the Rajdhani opens in/u.test(line)),
          "the alarm"
        );
        const rung = buttonsUnder(id, "Tatkal for the Rajdhani opens in").map(
          ({ text }) => text
        );
        check(
          rung.includes("Open irctc.co.in"),
          `the alarm has the link: ${JSON.stringify(rung)}`
        );
      }
    );

    await scenario(
      "leaving work: a place reminder goes off from a live share, and at its time with none (GAP-34, LC-03, AT9)",
      async () => {
        const work = { latitude: 37.7749, longitude: -122.4194 };
        world.script.push(
          call(/^remind-at-place$/u, {
            say: "pick up the dry cleaning",
            placeName: "work",
            on: "leave",
            latitude: work.latitude,
            longitude: work.longitude,
            fallbackAt: "18:00",
          }),
          say("I'll remind you when you leave work, or at 6 pm.")
        );
        await ask(
          id,
          "remind me to pick up the dry cleaning when I leave work",
          /when you leave work/u
        );
        check(
          count(
            "select count(*) from monitors where kind = 'place' and status = 'active'"
          ) === 1,
          "one place reminder"
        );
        // They share their location live from work: one share, answered once, then moves.
        const shareId = 9100;
        const sentAt = Math.floor(Date.now() / 1000);
        world.script.push(say("Got your location."));
        await deliver(
          messageUpdate({
            fromId: id,
            messageId: shareId,
            date: sentAt,
            fields: { location: { ...work, live_period: 3600 } },
          })
        );
        await until(
          () =>
            spokenTo(id).some((line) => line.includes("Got your location.")),
          "the share's answer"
        );
        await sweep("automations");
        const move = async (metresNorth: number, step: number) => {
          await deliver({
            update_id: freshUpdateId(),
            edited_message: telegramMessage({
              fromId: id,
              messageId: shareId,
              date: sentAt,
              fields: {
                edit_date: sentAt + step * 30,
                location: {
                  latitude: work.latitude + metresNorth / 111_000,
                  longitude: work.longitude,
                  live_period: 3600,
                },
              },
            }),
          });
        };
        await move(20, 1);
        await sweep("automations");
        const before = spokenTo(id).length;
        await move(900, 2);
        await sweep("automations");
        await until(
          () =>
            spokenTo(id)
              .slice(before)
              .some((line) =>
                /Leaving work: pick up the dry cleaning/u.test(line)
              ),
          "the reminder on leaving"
        );
        check(
          count(
            "select count(*) from monitors where kind = 'place' and status = 'done'"
          ) === 1,
          "it went once, and is done"
        );
        // With no share at all, the time they gave stands in.
        sql("delete from live_locations");
        sql("delete from presence_points");
        const past = localClock(zone, -1).clock;
        world.script.push(
          call(/^remind-at-place$/u, {
            say: "buy milk",
            placeName: "work",
            on: "leave",
            latitude: work.latitude,
            longitude: work.longitude,
            fallbackAt: past,
          }),
          say("I'll remind you when you leave work.")
        );
        await ask(
          id,
          "and remind me to buy milk when I leave work",
          /when you leave work/u
        );
        sql(
          "update monitors set next_check_at = now() - interval '1 second' where kind = 'place' and status = 'active'"
        );
        const fallbackBefore = spokenTo(id).length;
        await sweep("monitors");
        await until(
          () =>
            spokenTo(id)
              .slice(fallbackBefore)
              .some((line) =>
                /I can't see where you are, so: buy milk/u.test(line)
              ),
          "the stand-in at its time"
        );
      }
    );

    await scenario(
      "the weekly recap, from the ledger, with a button that undoes what it names (A-15, AT12)",
      async () => {
        world.script.push(call(/^week-recap$/u, {}), say("There's your week."));
        await ask(
          id,
          "what did you do for me this week?",
          /There's your week|What I did for you this week/u
        );
        await until(
          () =>
            spokenTo(id).some((line) =>
              line.includes("What I did for you this week:")
            ),
          "the recap"
        );
        const recap =
          spokenTo(id).findLast((line) =>
            line.includes("What I did for you this week:")
          ) ?? "";
        check(
          /alerts? and reminders? you set up|alert or reminder you set up/u.test(
            recap
          ),
          `it counts what went: ${recap}`
        );
        check(
          /made 1 change to your accounts you approved/u.test(recap),
          `it counts the calendar write: ${recap}`
        );
        check(
          /From my own record, the ledger/u.test(recap),
          `it says where it read: ${recap}`
        );
        const undo = buttonsUnder(id, "What I did for you this week:").find(
          ({ text }) => text.startsWith("Pause ")
        );
        if (undo?.callback_data) {
          const before = spokenTo(id).length;
          await deliver(
            tapUpdate(undo.callback_data, {
              fromId: id,
              messageId: 1,
              label: undo.text,
            })
          );
          await until(
            () =>
              spokenTo(id)
                .slice(before)
                .some((line) => line.startsWith("Done: paused")),
            "the undo"
          );
        }
      }
    );

    await scenario(
      "code as an automation's step: their recipe runs at [Run now] on a machine of its own through the runner's own service, with no model, their newest file brought in, its money figure checked by our count before its condition holds, and the sheet it made sent after (HX83, HX20)",
      async () => {
        if (!runner) {
          runner = await startStandInRunner({
            tree,
            enginePort,
            runnerPort,
            environment: base,
            log: (chunk) => {
              serverLog.push(chunk);
            },
          });
          // From here on the server reaches a runner: every scenario before this one had none.
          Object.assign(serverEnv, runner.serverEnv);
          // Every turn an earlier scenario started has settled before the kill (OWN201): the
          // recap's turn was still writing its last step when the restart killed it, and its
          // redelivered call took this scenario's scripted reply, so their ask was answered
          // "Reply number 25." (v22b, 9 of 10).
          await settledTurns();
          await stopServer();
          await startServer();
        }
        const { engine } = runner;
        const coder = telegramIds[1] ?? 0;
        await admitOnTelegram({
          fake: telegram,
          deliver,
          fromId: coder,
          phone: "+12025555621",
          text: "hi",
        });
        quietAndDay(coder);
        // Their payouts export, sent in the chat, so it is kept beside the conversation (HX14).
        const csv =
          "date,payout,amount\n2026-11-02,po_1,410.00\n2026-11-04,po_2,512.25\n2026-11-06,po_3,312.25\n";
        const fileId = "e2e-automations-payouts";
        telegram.storedFiles.set(fileId, {
          path: "documents/payouts.csv",
          bytes: new TextEncoder().encode(csv),
        });
        world.script.push(say("Got your payouts file."));
        const beforeFile = spokenTo(coder).length;
        await deliver(
          messageUpdate({
            fromId: coder,
            messageId: 9301,
            fields: {
              caption: "this week's payouts",
              document: {
                file_id: fileId,
                file_unique_id: `u-${fileId}`,
                file_name: "payouts.csv",
                mime_type: "text/csv",
                file_size: csv.length,
              },
            },
          })
        );
        await until(
          () => spokenTo(coder).length > beforeFile,
          "the file's answer"
        );
        // Whatever read the file had its turn: nothing it left unused steers the next ask.
        await sleep(1500);
        world.script.length = 0;
        // Their recipe, as a code job that worked once and their yes would keep it: its digest is
        // what the yes binds, worked out by the code's own function (S-ACT-2).
        const conversation = sql(
          `select id from conversations where provider_conversation_id = '${String(coder)}'`
        );
        const owner = sql(
          `select user_id from conversations where id = '${conversation}'`
        );
        const market = sql(
          `select market from conversations where id = '${conversation}'`
        );
        const spec = recipeSpecSchema.parse({
          name: "payouts check",
          runtime: "python",
          entry: "main.py",
          inputs: [
            {
              kind: "newest_file",
              as: "payouts.csv",
              types: ["csv"],
              label: "your newest payouts export",
            },
          ],
          figures: [
            { name: "payouts", label: "payouts", unit: "count" },
            {
              name: "total",
              label: "total paid out",
              unit: "money",
              currency: "USD",
            },
          ],
          made: [{ path: "out/payouts-by-day.csv", title: "Payouts by day" }],
          wallSeconds: 60,
        });
        const files = [
          {
            path: "main.py",
            text: "import csv, json, os\n# totals their payouts export by day\n",
          },
        ];
        const digest = createHash("sha256")
          .update(recipeGrantMaterial(spec, files))
          .digest("hex");
        const subject = createHmac("sha256", "e2e-automations-subject-key")
          .update(`telegram:${String(coder)}`)
          .digest("hex")
          // As the product's own subject hash keeps it (shared/identity/subject-hash.ts).
          .slice(0, 32);
        sql(
          `insert into code_recipes (conversation_id, user_id, market, subject_hash, name, name_key, spec, files, status, digest, granted_digest, granted_at, expires_at) values ('${conversation}', '${owner}', '${market}', '${subject}', '${spec.name}', '${recipeNameKey(spec.name)}', '${JSON.stringify(spec)}'::jsonb, '${JSON.stringify(files)}'::jsonb, 'active', '${digest}', '${digest}', now(), now() + interval '180 days')`
        );
        // The stand-in runs nothing: its answer to the recipe's one command is what main.py writes.
        const command = "python3 -E -s -B main.py";
        const seen: { readonly dir: string; readonly brought: string }[] = [];
        const stopAnswering = runner.respond((each: ExecCall) => {
          if (each.command.trim() !== command) return undefined;
          const brought = each.container.files.get("/workspace/in/payouts.csv");
          seen.push({
            dir: each.workingDir,
            brought:
              brought?.kind === "file"
                ? new TextDecoder().decode(brought.bytes)
                : "",
          });
          return {
            exitCode: 0,
            writes: {
              "/workspace/out/payouts-by-day.csv":
                "date,amount\n2026-11-02,410.00\n2026-11-04,512.25\n2026-11-06,312.25\n",
              "/workspace/results.json": JSON.stringify({
                figures: [
                  {
                    id: "payouts",
                    label: "payouts",
                    value: 3,
                    kind: "count",
                  },
                  {
                    id: "total",
                    label: "total paid out",
                    value: "1234.50",
                    unit: "USD",
                    kind: "money",
                    decimals: 2,
                    derivation: {
                      file: "in/payouts.csv",
                      op: "sum",
                      column: "amount",
                    },
                  },
                ],
                inputs: ["/workspace/in/payouts.csv"],
                script: "/workspace/recipe/main.py",
              }),
            },
          };
        });
        try {
          world.script.push(
            call(/^automations-create$/u, {
              label: "Payouts check",
              days: [1],
              at: "09:00",
              read: "code",
              recipe: "payouts check",
              figure: "total",
              condition: "above",
              value: 1000,
            }),
            say(
              "Set: every Monday at 9 I'll run your payouts check, and tell you when the total is over $1,000."
            )
          );
          // What went wrong on the way, said at the end, so one run shows every step after it too.
          const problems: string[] = [];
          const set = await ask(
            coder,
            "every monday at 9 run my payouts check and tell me if the total is over $1000",
            /every Monday at 9|came from you/u
          );
          if (/came from you/u.test(set)) {
            // Their file was read here, so a value they did not say is asked about (section 8):
            // the $1,000 is theirs, so it should not be, and a question must show it as they said it.
            problems.push(
              `the total they named was asked about as not theirs: ${set}`
            );
            await ask(coder, "yes", /every Monday at 9/u);
          }
          // The card, found by its read line whatever name it gives the recipe, which is checked.
          const cardLine = "Looks at: your recipe";
          await until(
            () => spokenTo(coder).some((line) => line.includes(cardLine)),
            "the card"
          ).catch((cause: unknown) => {
            throw new Error(
              `${cause instanceof Error ? cause.message : ""} It said: ${JSON.stringify(spokenTo(coder).slice(-4))}`
            );
          });
          const card =
            spokenTo(coder).findLast((line) => line.includes(cardLine)) ?? "";
          if (!card.includes("your recipe “payouts check”, run offline")) {
            problems.push(`the card names another recipe: ${card}`);
          }
          // A recipe's card ends with [Stop], not [Delete]: its days end and the recipe stays
          // kept (9B, MO's Stripe row; `cardButtons` in `core/automations/keys.ts`).
          const labels = buttonsUnder(coder, cardLine).map(({ text }) => text);
          check(
            JSON.stringify(labels) ===
              JSON.stringify(["Run now", "Pause", "Edit", "Stop"]),
            `its buttons: ${JSON.stringify(labels)}`
          );
          // The turn that set it has had its last model call before the tap, so any call counted
          // after the tap is the run's own.
          /* oxlint-disable eslint/no-await-in-loop -- A look, a wait, another look. */
          for (
            let looks = 0, counted = -1;
            looks < 4 && counted !== world.modelCalls;
            looks += 1
          ) {
            counted = world.modelCalls;
            await sleep(2000);
          }
          /* oxlint-enable eslint/no-await-in-loop */
          const created = engine.createBodies().length;
          const calls = world.modelCalls;
          const callsAt = world.calls.length;
          const said = await tap(
            coder,
            cardLine,
            /^Run now$/u,
            /total paid out \$1,234\.50/u
          ).catch((cause: unknown) => {
            // What the run and the runner saw, for whoever reads why it stopped.
            throw new Error(
              `${cause instanceof Error ? cause.message : ""} Its run: ${sql("select status || ' ' || coalesce(failure, '-') from code_recipe_runs")}; machines: ${sql("select count(*) from compute_machines")}; the engine was asked: ${JSON.stringify(engine.requests.slice(-12).map((request) => `${request.method} ${request.path}`))}`
            );
          });
          if (world.modelCalls !== calls) {
            problems.push(
              `a model was asked during the run: ${world.calls.slice(callsAt).join(" ; ")}`
            );
          }
          check(/payouts 3/u.test(said), `it says the count too: ${said}`);
          check(
            seen.length === 1 && seen[0]?.dir === "/workspace/recipe",
            `the recipe's one command ran once in its folder: ${JSON.stringify(seen.map(({ dir }) => dir))}`
          );
          check(
            seen[0]?.brought === csv,
            "their newest file was brought in as it came"
          );
          const body = engine.createBodies().at(created);
          check(
            JSON.stringify(body ?? {}).includes('"NetworkMode":"none"'),
            "the recipe's machine has no network"
          );
          await until(
            () =>
              telegram
                .callsTo("sendDocument")
                .some(
                  (item) =>
                    item.params.chat_id === String(coder) &&
                    Object.values(item.files).some(
                      (file) => file.name === "payouts-by-day.csv"
                    )
                ),
            "the sheet it made, after the words",
            30_000
          );
          check(
            sql(
              "select status || ' ' || trigger || ' ' || (figures->>'total') || ' ' || (figures->>'payouts') from code_recipe_runs"
            ) === "done automation 1234.5 3",
            `its run: ${sql("select status, trigger, failure, figures from code_recipe_runs")}`
          );
          check(
            count(
              "select count(*) from automation_runs r join automations a on a.id = r.automation_id where a.label = 'Payouts check' and r.trigger = 'manual' and r.outcome = 'told'"
            ) === 1,
            `the automation's run: ${sql("select trigger, outcome, line from automation_runs r join automations a on a.id = r.automation_id where a.label = 'Payouts check'")}`
          );
          await until(
            () =>
              engine.requests.some(
                (request) =>
                  request.method === "DELETE" &&
                  request.path.startsWith("/containers/")
              ),
            "the machine destroyed after the run",
            30_000
          );
          check(problems.length === 0, problems.join(" | "));
        } finally {
          stopAnswering();
        }
      }
    );

    await scenario(
      "fare, live: A-10's Friday fares on Google Flights' real page: [Run now] posts the flight card, read in our browser with no model, and nothing is booked",
      async () => {
        world.script.push(
          call(/^automations-create$/u, {
            label: "Goa fares, Fridays",
            days: [5],
            at: "18:00",
            read: "fare",
            origin: "SFO",
            destination: "LAX",
            fareDatesKind: "next_weekend",
            condition: "always",
            commit: ["flight", "calendar"],
          }),
          say("Set: Fridays at 6 pm I'll check the fares for the next weekend.")
        );
        await ask(
          id,
          "every friday at 6 pm check SFO to LAX for the next weekend and show me the card",
          /Fridays at 6 pm/u
        );
        const card = await tap(
          id,
          "Looks at: Google Flights",
          /^Run now$/u,
          /SFO|LAX|Los Angeles|San Francisco|couldn't read/u
        );
        console.log(`  the run said: ${card.split("\n").join(" | ")}`);
        check(!/couldn't read/u.test(card), `the real page was read: ${card}`);
        check(
          buttonsUnder(id, "Tap one to take it").some(
            ({ text }) => text === "Take #1"
          ),
          "the flight card's [Take #1]"
        );
      }
    );

    check(
      unknownHosts.length === 0,
      `nothing tried another host: ${unknownHosts.join(", ")}`
    );
  } finally {
    child?.kill("SIGTERM");
    browserService?.kill("SIGTERM");
    await runner?.stop().catch(() => undefined);
    front.close();
    await telegram.close();
    postgres.stop();
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    if (keepTree || builtTree) console.log(`the built copy stays in ${tree}`);
    const failed = results.filter(({ passed }) => !passed);
    laneTally(results.length - failed.length, results.length);
    console.log(
      `${String(results.length - failed.length)} of ${String(results.length)} passed`
    );
    if (failed.length > 0 || results.length === 0) {
      console.log(
        serverLog
          .join("")
          .split("\n")
          .filter((line) => /error|fail/iu.test(line))
          .slice(-40)
          .join("\n")
      );
      process.exitCode = 1;
    }
  }
}

await main();
