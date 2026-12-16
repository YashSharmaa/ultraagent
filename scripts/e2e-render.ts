/**
 * `pnpm test:e2e-render`: what a phone sees of a page we make (wave 6, 6E; decisions PR1 to PR10),
 * on the real stack. A real built server and real Postgres, our own Chromium drawing every card and
 * picture, and Telegram, the model vendor and the web answered by HTTP fakes over the server's own
 * way out. The model is scripted: what is under test is what the system does with a page.
 *
 * The server believes it is at a public address (`--public-origin`, made up), so every link it
 * mints is one a phone could open; this script opens each at the server's own port instead. Checked:
 * - S-22: a page goes as its own card (1200 x 630) with [Open] inside Telegram, [Copy link] and
 *   [Share], then up to three pictures of its content, each inside Telegram's limits, every one
 *   with its words as a caption, and never as a bare address;
 * - R-01: the page opens at a phone's width in light and dark with nothing scrolling sideways, its
 *   preview names its card, and `#share` opens the share step;
 * - R-04: a share link previews its own card, names nobody, and stops opening at once;
 * - GR-07, R-14: a page made in a group is the share copy on a URL button, with no name, no share
 *   box and no link of the owner's anywhere the room can reach;
 * - S-24: the memory page's Mini App opening, checked on the agent's server against Telegram's
 *   signed opening, refusing a forged, stale or someone else's;
 * - PR10: "forget X" draws the memory page's hour-long copy again at once, and a page made about
 *   X stops opening from its [Open] (F40), with every message it went as, its card and its
 *   pictures, taken back from the chat by its id (FGT8, FGT13);
 * - R-10: with no public address, the page still goes as its card and pictures, and nothing in
 *   the whole outbox names this machine or a private address.
 *
 *   pnpm test:e2e-render                    everything, on a fresh build
 *   pnpm test:e2e-render --no-build         on the build already there
 *   pnpm test:e2e-render --only group,share the scenarios with any of those words in their names
 *   pnpm test:e2e-render --port 53500 --pg-port 53501   where it runs (the front takes port + 2)
 *   pnpm test:e2e-render --push-schema      a builder's run, before the wave's migration exists
 *
 * It needs Homebrew Postgres and a Chromium (`CHROMIUM_PATH`, or the one the tests use), and uses a
 * throwaway cluster of its own.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { z } from "zod";
import type { JsonObject } from "../core/control-plane/types.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  freshUpdateId,
  startFakeTelegram,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegramCall } from "../tests/helpers/fake-telegram.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import {
  buildWebApp,
  startWebApp,
  webAppEnvironment,
  webAppIsHealthy,
  webBuildIsCurrent,
} from "./lib/web-app.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const valueOf = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const serverPort = Number(valueOf("port") ?? 53_500);
const pgPort = Number(valueOf("pg-port") ?? 53_501);
const frontPort = serverPort + 2;
const publicOrigin =
  valueOf("public-origin") ?? "https://pages.e2e-render.example";
if (!/^https:\/\/[a-z0-9.-]+$/u.test(publicOrigin)) {
  throw new Error("--public-origin takes an https origin.");
}
const only = valueOf("only");
const skipBuild = argv.includes("--no-build");
/**
 * Apply the tree's schema as it stands after the migrations, for a builder's run before the wave's
 * one migration is generated (WX1). Never on a database anyone keeps.
 */
const pushSchema = argv.includes("--push-schema");
const database = "agent_e2e_render";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const botId = 535_000;
const telegramToken = `${String(botId)}:e2e-render-token-not-real`;
const telegramSecret = "e2e-render-telegram-secret";
const sweepSecret = "e2e-render-sweep-secret";

const caller = processEnvironment();

function bin(name: string) {
  return join(repositoryRoot, "node_modules", ".bin", name);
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

/** A PNG's own size, read from its header. */
function pngSize(bytes: Uint8Array | undefined) {
  if (bytes === undefined || bytes.byteLength < 24) return undefined;
  const view = Buffer.from(bytes);
  if (view.toString("ascii", 12, 16) !== "IHDR") return undefined;
  return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) };
}

/** Within what Telegram takes for a photo: the sides add up to 10,000 at most, a ratio of 20. */
function withinTelegram(size: { width: number; height: number } | undefined) {
  if (!size) return false;
  const ratio =
    Math.max(size.width, size.height) / Math.min(size.width, size.height);
  return size.width + size.height <= 10_000 && ratio <= 20;
}

/** An address we minted, opened where this server really listens. */
const local = (url: string) => url.replace(publicOrigin, baseUrl);

/** Anything in the outbox that names this machine or a private network (R-10). */
const privateAddress =
  /\b(?:https?:\/\/)?(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?\//u;

// The scripted model ------------------------------------------------------------------

type ModelStep =
  | { readonly say: string }
  | { readonly call: string; readonly args: JsonObject };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: string, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

interface ScriptedWorld {
  coordinator: ModelStep[];
  route: "chat" | "tools";
}

const world: ScriptedWorld = { coordinator: [], route: "tools" };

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

let nextCall = 1;

function respondSse(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    const { name } = question;
    if (name === "route") {
      return { type: "choice", name, choice: world.route, confidence: 1 };
    }
    if (question.type === "choice") {
      const quiet = (question.choices ?? []).find(({ value }) =>
        ["none", "nothing"].includes(value)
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

function answerResponses(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  if (parsed.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(responseJson(parsed.model, "none")));
    return;
  }
  if (!text.includes("personal AI agent")) {
    respondSse(response, textStreamEvents(parsed.model, "none"));
    return;
  }
  const step = world.coordinator.shift() ?? say("Ok.");
  if ("call" in step) {
    const id = `call_${String(nextCall)}`;
    nextCall += 1;
    respondSse(
      response,
      (tools.includes(step.call)
        ? toolStreamEvents(parsed.model, step.call, JSON.stringify(step.args))
        : textStreamEvents(parsed.model, `NOT OFFERED ${step.call}`)
      ).map((event) => event.replaceAll("call_fake", id))
    );
    return;
  }
  respondSse(response, textStreamEvents(parsed.model, step.say));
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

/** The inline keyboard a sent message carries, as one list of its buttons. */
function markupOf(sent: FakeTelegramCall | undefined) {
  const keyboard = z.object({
    inline_keyboard: z
      .array(z.array(z.looseObject({ text: z.string() })))
      .default([]),
  });
  const written = z.string().safeParse(sent?.params.reply_markup);
  const markup = written.success
    ? keyboard.safeParse(JSON.parse(written.data))
    : keyboard.safeParse(sent?.params.reply_markup ?? {});
  return markup.success ? markup.data.inline_keyboard.flat() : [];
}

/** The pictures a sent message carried, as bytes. */
function photoOf(sent: FakeTelegramCall | undefined) {
  return Object.values(sent?.files ?? {}).map((file) => file.bytes);
}

/** A made-up page with blocks enough for three pictures, and nobody's details in it. */
const pageAsk: JsonObject = {
  kind: "comparison",
  title: "Three air purifiers for a 300 sq ft room",
  made_for: "Asha",
  summary:
    "The Breeze 300 is the one to get: quietest, cheapest filters, and enough air for the room.",
  sections: [
    {
      heading: "At a glance",
      blocks: [
        {
          type: "stats",
          items: [
            { label: "Air per hour", value: "310 m³", note: "Breeze 300" },
            { label: "Quietest", value: "24 dB" },
            { label: "Filter a year", value: "₹1,900" },
          ],
        },
        {
          type: "pick",
          title: "Breeze 300",
          text: "Enough clean air for the room five times an hour, and the quietest at night.",
        },
      ],
    },
    {
      heading: "Side by side",
      blocks: [
        {
          type: "comparison",
          options: [
            { name: "Breeze 300" },
            { name: "Calma Air" },
            { name: "Vento S" },
          ],
          rows: [
            {
              label: "Air per hour",
              values: ["310 m³", "280 m³", "350 m³"],
              better: "higher",
            },
            {
              label: "Noise",
              values: ["24 dB", "31 dB", "35 dB"],
              better: "lower",
            },
            {
              label: "Filter a year",
              values: ["₹1,900", "₹2,600", "₹3,100"],
              better: "lower",
            },
          ],
          pick: 0,
        },
      ],
    },
    {
      heading: "Each one",
      blocks: [
        {
          type: "list",
          items: Array.from(
            { length: 16 },
            (_, at) => `Point ${String(at + 1)} about these purifiers.`
          ),
        },
        {
          type: "table",
          columns: ["Model", "Price", "Warranty"],
          rows: Array.from({ length: 12 }, (_, at) => [
            `Model ${String(at + 1)}`,
            `₹${String(9000 + at * 500)}`,
            `${String(1 + (at % 3))} years`,
          ]),
        },
      ],
    },
  ],
  sources: [{ title: "Breeze 300", url: "https://breeze.example/300" }],
};

/** Telegram's signed opening of a Mini App, made the way Telegram makes it for this bot. */
function signedOpening(
  userId: number,
  authDate = Math.floor(Date.now() / 1000)
) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "AAE-e2e-render",
    user: JSON.stringify({ id: userId, first_name: "Asha" }),
  });
  const dataCheck = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .toSorted()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData")
    .update(telegramToken)
    .digest();
  params.set(
    "hash",
    createHmac("sha256", secret).update(dataCheck).digest("hex")
  );
  return params.toString();
}

interface Outcome {
  readonly name: string;
  readonly passed: boolean;
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-render-"));
  console.log(`logs in ${scratch}`);
  const chromiumPath = findChromium(caller);
  if (!chromiumPath) {
    throw new Error("This test needs a Chromium: set CHROMIUM_PATH.");
  }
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
        if (path.endsWith("/decisions")) {
          answerDecisions(body.toString("utf8"), response);
          return;
        }
        answerResponses(body.toString("utf8"), response);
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
      response.writeHead(404);
      response.end();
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
  const serverEnv = (
    origin: string,
    extra: Readonly<Record<string, string>> = {}
  ): NodeJS.ProcessEnv => ({
    ...databaseEnv,
    OPENAI_API_KEY: "e2e-render-key-not-real",
    BRAVE_SEARCH_API_KEY: "e2e-render-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.overrides.browser": ["local-chromium"],
      "markets.us.features.groupChats": true,
    }),
    CHROMIUM_PATH: chromiumPath,
    BLOB_LOCAL_DIR: blobDir,
    // Its own, so it never shares state with another run on this machine.
    LOCAL_STATE_DIR: join(scratch, "state"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-render-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    BETTER_AUTH_URL: origin,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "8",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "10",
    EVE_SCHEDULES_DISABLED: "1",
    ...extra,
  });

  let server: ChildProcess | undefined;
  const serverLog: string[] = [];
  const startServer = async (
    origin: string,
    extra: Readonly<Record<string, string>> = {}
  ) => {
    const started = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: repositoryRoot,
      env: serverEnv(origin, extra),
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
        (answer) => answer.ok,
        () => false
      );
      if (healthy) break;
      await sleep(100);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  const stopServer = async () => {
    const stopped = server;
    if (stopped?.exitCode !== null) return;
    stopped.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      stopped.once("exit", () => {
        resolve();
      });
    });
  };

  /**
   * The web app beside the agent, on the port after the front's, built once for this agent if its
   * build is not current. Its two secrets are made up for this run, at run time.
   */
  const startWebBeside = async () => {
    const port = serverPort + 3;
    const url = `http://127.0.0.1:${String(port)}`;
    if (!webBuildIsCurrent(repositoryRoot, baseUrl)) {
      buildWebApp({
        root: repositoryRoot,
        agentOrigin: baseUrl,
        environment: base,
      });
    }
    const secrets = {
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      SECRET_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    };
    const prepared = webAppEnvironment({
      caller: secrets,
      // Its own state folder, no egress tracing proxy and no internal list, as `e2e-ops` starts
      // its web app: a production process takes that list only with its acknowledgement.
      agent: {
        ...serverEnv(publicOrigin),
        ...secrets,
        LOCAL_STATE_DIR: join(scratch, "web-state"),
        EGRESS_TRACE_PROXY: undefined,
        INTERNAL_SUBJECTS: undefined,
      },
      agentOrigin: baseUrl,
      port,
    });
    if ("missing" in prepared)
      throw new Error("The web app's secrets were not made.");
    const child = startWebApp({
      root: repositoryRoot,
      port,
      environment: prepared.environment,
      output: "pipe",
    });
    const said: string[] = [];
    child.stdout?.on("data", (chunk: Buffer) =>
      said.push(chunk.toString("utf8"))
    );
    child.stderr?.on("data", (chunk: Buffer) =>
      said.push(chunk.toString("utf8"))
    );
    const stop = () => {
      if (child.exitCode === null && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          // Gone already.
        }
      }
    };
    if (!(await webAppIsHealthy(child, url))) {
      stop();
      throw new Error(
        `The web app never came up: ${said.join("").slice(-1500)}`
      );
    }
    return { url, stop };
  };

  const results: Outcome[] = [];
  const browser = await chromium.launch({ executablePath: chromiumPath });
  try {
    runChecked(
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv
    );
    if (pushSchema) {
      runChecked(
        bin("drizzle-kit"),
        ["push", "--config", "db/drizzle.config.ts", "--force"],
        databaseEnv
      );
    }
    runChecked(bin("bootstrap"), [], databaseEnv);
    if (!skipBuild)
      runChecked(bin("eve"), ["build"], { ...databaseEnv, ...buildHeap });
    await startServer(publicOrigin);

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
    /**
     * A conversation's newest turn once it has ended, by its own record: its outcome, and why its
     * words were not sent where they were not (`reply_dropped`).
     */
    const turnEnd = async (conversation: string, what: string) => {
      const by = Date.now() + 60_000;
      /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
      while (Date.now() < by) {
        const end = sql(
          `select coalesce(outcome, '') || '|' || coalesce(tags->>'reply_dropped', '') from conversation_turns where conversation_id = '${conversation}' order by created_at desc limit 1`
        );
        if (end !== "" && !end.startsWith("|")) return end;
        await sleep(250);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw new Error(`Timed out waiting for ${what}.`);
    };

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split(",").some((word) => name.includes(word))) return;
      const started = Date.now();
      world.coordinator = [];
      world.route = "tools";
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        const message = error instanceof Error ? error.message : "unexpected";
        console.log(`FAIL ${name}: ${message}`);
        writeFileSync(
          join(scratch, `failed-${String(results.length)}.json`),
          JSON.stringify(
            telegram.calls
              .slice(-30)
              .map(({ method, params }) => ({ method, params })),
            null,
            2
          )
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
    const callsTo = (chat: number, method = "sendMessage") =>
      telegram
        .callsTo(method)
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => callsTo(chat).map(textOf);
    const picturesTo = (chat: number): FakeTelegramCall[] => [
      ...callsTo(chat, "sendPhoto"),
      ...callsTo(chat, "sendMediaGroup"),
    ];

    let nextPerson = 0;
    let nextMessage = 8000;
    const person = async () => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      const phone = `+1202555${String(3000 + id - 9300)}`;
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone,
        text: "hi",
        timeoutMs: 40_000,
        welcomeOnly: true,
      });
      await sleep(1500);
      sql(
        `update channel_identities set age_status = 'adult', age_method = 'self_declare' where external_id = '${String(id)}'`
      );
      return id;
    };
    const send = async (id: number, text: string, chatId?: number) => {
      nextMessage += 1;
      await deliver(
        textUpdate(text, {
          fromId: id,
          chatId: chatId ?? id,
          messageId: nextMessage,
        })
      );
    };

    /** The page's link the card's [Open] carries, as a phone would tap it. */
    const openOf = (card: FakeTelegramCall | undefined) => {
      const buttons = markupOf(card);
      const app = z
        .object({ web_app: z.object({ url: z.string() }) })
        .safeParse(buttons.find((button) => "web_app" in button));
      const url = z
        .object({ url: z.string() })
        .safeParse(buttons.find((button) => "url" in button));
      return app.success
        ? app.data.web_app.url
        : url.success
          ? url.data.url
          : "";
    };

    /** The page at a phone's size in light and dark: nothing scrolls sideways. */
    const onPhones = async (link: string, label: string) => {
      for (const scheme of ["light", "dark"] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          colorScheme: scheme,
        });
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
          const page = await context.newPage();
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
          await page.goto(link, { waitUntil: "load" });
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
          const wide = await page.evaluate(
            () => document.documentElement.scrollWidth
          );
          check(
            wide <= 390,
            `${label} scrolls sideways in ${scheme}: ${String(wide)}`
          );
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
          await page.screenshot({
            path: join(scratch, `${label}-${scheme}.png`),
            fullPage: true,
          });
        } finally {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
          await context.close();
        }
      }
    };

    let directLink = "";
    let directChat = 0;

    await scenario(
      "a page goes as its card and pictures, with Open, Copy link and Share (S-22)",
      async () => {
        const id = await person();
        directChat = id;
        world.coordinator.push(
          call("make_page", pageAsk),
          say(
            "The Breeze 300 is my pick: quietest, and its filters cost least."
          )
        );
        const asked = Date.now();
        await send(
          id,
          "compare three air purifiers for a 300 sq ft room, make it a page"
        );
        await until(
          () => picturesTo(id).length >= 2,
          "the card and its pictures",
          60_000
        );
        const arrived = Date.now() - asked;
        const [card] = callsTo(id, "sendPhoto");
        const cardSize = pngSize(photoOf(card)[0]);
        check(
          cardSize?.width === 1200 && cardSize.height === 630,
          `the card is 1200 x 630: ${JSON.stringify(cardSize)}`
        );
        const caption = z.string().catch("").parse(card?.params.caption);
        check(
          caption.startsWith("Three air purifiers for a 300 sq ft room") &&
            caption.includes("Breeze 300"),
          `the card carries its words: ${caption}`
        );
        check(!caption.includes("Asha"), "the card names nobody");
        const buttons = markupOf(card);
        const open = openOf(card);
        check(
          /^https:\/\/pages\.e2e-render\.example\/files\/[A-Za-z0-9_-]{43}$/u.test(
            open
          ),
          `[Open] is the page, inside Telegram: ${open}`
        );
        check(
          buttons.some((button) => "web_app" in button),
          "[Open] opens inside Telegram, as a Mini App"
        );
        check(
          buttons.some(
            (button) =>
              "copy_text" in button &&
              JSON.stringify(button).includes(open.replace(publicOrigin, ""))
          ),
          "[Copy link] copies the page's own link"
        );
        check(
          buttons.some(
            (button) =>
              "url" in button && JSON.stringify(button).includes("#share")
          ),
          "[Share] opens the page at its share step"
        );
        const pictures = picturesTo(id).slice(1).flatMap(photoOf);
        check(
          pictures.length >= 1 && pictures.length <= 3,
          `one to three pictures of it: ${String(pictures.length)}`
        );
        for (const picture of pictures) {
          const size = pngSize(picture);
          check(
            size?.width === 780 && withinTelegram(size) && size.height <= 1920,
            `each picture fits Telegram and a phone: ${JSON.stringify(size)}`
          );
        }
        const album = callsTo(id, "sendMediaGroup")[0];
        const albumWords = JSON.stringify(album?.params.media ?? "");
        check(
          album === undefined || albumWords.includes("At a glance"),
          "the pictures carry their words as a caption"
        );
        check(
          !spokenTo(id).some((text) => text.includes("/files/")),
          "the link is never a bubble of its own"
        );
        directLink = open;
        console.log(
          `  card and ${String(pictures.length)} pictures in ${String(arrived)} ms; said ${JSON.stringify(spokenTo(id).slice(5))}`
        );
      }
    );

    await scenario(
      "the page opens on a phone, previews its card, and opens at its share step (R-01)",
      async () => {
        check(directLink !== "", "a page from the scenario before");
        const page = await fetch(local(directLink));
        const html = await page.text();
        check(page.ok, "the page opens");
        check(
          html.includes(
            `<meta property="og:image" content="${directLink}/card.png">`
          ),
          "its preview names its own card"
        );
        check(
          html.includes(
            '<meta name="twitter:card" content="summary_large_image">'
          ),
          "and asks for a large one"
        );
        check(
          (page.headers.get("content-security-policy") ?? "").includes(
            "frame-ancestors https://web.telegram.org"
          ),
          "Telegram Web can frame it as a Mini App"
        );
        const card = await fetch(local(`${directLink}/card.png`));
        const bytes = new Uint8Array(await card.arrayBuffer());
        check(
          card.ok &&
            card.headers.get("content-type") === "image/png" &&
            pngSize(bytes)?.width === 1200,
          "its card opens for a preview's fetcher"
        );
        const head = await fetch(local(directLink), { method: "HEAD" });
        check(head.ok, "a HEAD finds it too");
        const nothing = await fetch(
          `${baseUrl}/files/${"Z".repeat(43)}/card.png`
        );
        check(nothing.status === 404, "a made-up token's card is nothing");
        await onPhones(local(directLink), "page");
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${local(directLink)}#share`, { waitUntil: "load" });
          check(
            await tab.locator("#shareask").isVisible(),
            "#share opens the share step, which asks first"
          );
        } finally {
          await context.close();
        }
      }
    );

    await scenario(
      "a share link previews its own card, names nobody, and stops at once (R-04)",
      async () => {
        check(directLink !== "", "a page from the first scenario");
        const made = await fetch(`${local(directLink)}/share`, {
          method: "POST",
          headers: { "x-page-action": "1" },
        });
        const shareUrl = z
          .object({ url: z.string() })
          .parse(await made.json()).url;
        check(
          shareUrl.startsWith(`${publicOrigin}/files/`) &&
            /\/files\/[A-Za-z0-9_-]{44}$/u.test(shareUrl),
          `the share link is a token of its own, on the files address: ${shareUrl}`
        );
        const shared = await fetch(local(shareUrl));
        const html = await shared.text();
        check(
          shared.ok &&
            !html.includes("Asha") &&
            !html.includes('id="sharemake"'),
          "the shared copy names nobody and cannot be shared on"
        );
        check(
          html.includes(
            `<meta property="og:image" content="${shareUrl}/card.png">`
          ) && !html.includes(directLink.slice(-43)),
          "its preview is its own card, and never names the owner's link"
        );
        check(
          (await fetch(local(`${shareUrl}/card.png`))).ok,
          "the shared copy's card opens"
        );
        await onPhones(local(shareUrl), "shared");
        const stopped = await fetch(`${local(directLink)}/unshare`, {
          method: "POST",
          headers: { "x-page-action": "1" },
        });
        check(stopped.ok, "the owner stops it");
        const after = Date.now();
        const gone = await fetch(local(shareUrl));
        check(
          gone.status === 410 && Date.now() - after < 1000,
          "it stops opening within a second"
        );
        check(
          (await fetch(local(`${shareUrl}/card.png`))).status === 404,
          "and so does its card"
        );
      }
    );

    await scenario(
      "a page made in a group is the share copy, with nothing that can share it on (GR-07, R-14)",
      async () => {
        const owner = await person();
        const groupId = -100_535_001;
        await deliver({
          update_id: freshUpdateId(),
          my_chat_member: {
            chat: { id: groupId, type: "supergroup", title: "Saturday dinner" },
            from: { id: owner, is_bot: false, first_name: "Asha" },
            date: Math.floor(Date.now() / 1000),
            old_chat_member: {
              status: "left",
              user: { id: botId, is_bot: true },
            },
            new_chat_member: {
              status: "member",
              user: { id: botId, is_bot: true },
            },
          },
        });
        await until(
          () => callsTo(groupId).length >= 1,
          "the note in the group"
        );
        world.coordinator.push(
          call("make_page", {
            ...pageAsk,
            kind: "plan",
            title: "Three dinner spots for Saturday",
          }),
          say("Here are three spots.")
        );
        nextMessage += 1;
        await deliver(
          textUpdate("@fake_agent_bot make a page of 3 dinner spots", {
            chatId: groupId,
            fromId: owner,
            messageId: nextMessage,
            fields: {
              chat: {
                id: groupId,
                type: "supergroup",
                title: "Saturday dinner",
              },
              from: { id: owner, is_bot: false, first_name: "Asha" },
              entities: [{ type: "mention", offset: 0, length: 15 }],
            },
          })
        );
        await until(
          () => callsTo(groupId, "sendPhoto").length >= 1,
          "the page in the group",
          60_000
        );
        const card = callsTo(groupId, "sendPhoto")[0];
        const buttons = markupOf(card);
        const open = openOf(card);
        check(
          /\/files\/[A-Za-z0-9_-]{44}$/u.test(open),
          `the room gets the share copy: ${open}`
        );
        check(
          !buttons.some((button) => "web_app" in button) &&
            !JSON.stringify(buttons).includes("#share"),
          "on a link button, with no way to share it on"
        );
        const html = await (await fetch(local(open))).text();
        check(
          !html.includes("Asha") && !html.includes('id="sharemake"'),
          "the page names nobody and has no share box"
        );
        const conversation = sql(
          `select id from conversations where provider_conversation_id = '${String(groupId)}'`
        );
        check(
          sql(
            `select count(*) from made_files where conversation_id = '${conversation}' and kind = 'page' and link_token_hash is null and share_token_hash is not null`
          ) === "1",
          "the page has no link of the owner's at all, only its share copy"
        );
        const onward = await fetch(`${local(open)}/share`, {
          method: "POST",
          headers: { "x-page-action": "1" },
        });
        check(
          onward.status === 410,
          "the room's link cannot make a share link"
        );
        // Its turn ends here, by its own record, with its scripted steps spent: a turn left half run
        // is redelivered after PR10's restart, and would take a later scenario's steps.
        await until(
          () => world.coordinator.length === 0,
          "the group turn's last steps",
          60_000
        );
        await turnEnd(conversation, "the group turn's end");
      }
    );

    await scenario(
      "the memory page opens inside Telegram with no code, and only for its owner (S-24)",
      async () => {
        const id = directChat === 0 ? await person() : directChat;
        const token = "M".repeat(43);
        const page = await fetch(`${baseUrl}/app-open/memory/${token}`);
        const html = await page.text();
        const policy = page.headers.get("content-security-policy") ?? "";
        check(page.ok, "the opening page answers, inert");
        check(
          html.includes(`action="/grant/${token}/open"`) &&
            policy.includes("frame-ancestors https://web.telegram.org") &&
            policy.includes("form-action 'self'"),
          "it presses only the one-time link's own button, framed only by Telegram"
        );
        // In a real Chromium, as Telegram opens it at the public address with its opening in the
        // hash: the page presses the form itself, and the press must reach the grant route as our
        // own page's (cold audit 28). Under no-referrer Chromium sends `Origin: null` on a form's
        // post, which cameFromOurOwnPage refuses with a 403, so the page never opened. This made-up
        // token's press is a 303 to the expired page. `/grant` is the web app's, as the ingress
        // routes it in production (`deploy/Caddyfile`), so the web app runs beside the agent here,
        // as `pnpm dev:telegram --web` starts it, for this press alone (A2G2).
        const web = await startWebBeside();
        const phone = await browser.newContext();
        try {
          await phone.route(`${publicOrigin}/**`, async (route) => {
            const address = route.request().url();
            const response = await route.fetch({
              url: address.startsWith(`${publicOrigin}/grant/`)
                ? address.replace(publicOrigin, web.url)
                : local(address),
              maxRedirects: 0,
            });
            await route.fulfill({ response });
          });
          const opening = await phone.newPage();
          const pressed = opening.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              response.url() === `${publicOrigin}/grant/${token}/open`
          );
          await opening.goto(
            `${publicOrigin}/app-open/memory/${token}#tgWebAppData=${encodeURIComponent(signedOpening(id))}`,
            // The page posts before its own load, so only its arrival is waited for.
            { waitUntil: "commit" }
          );
          const press = await pressed;
          check(
            press.status() === 303,
            `the page's own press reaches the one-time link, not a 403: ${String(press.status())}`
          );
        } finally {
          await phone.close();
          web.stop();
        }
        const userId = sql(
          `select user_id from channel_identities where channel = 'telegram' and external_id = '${String(id)}'`
        );
        const hold = (code: string) => {
          const held = randomUUID();
          const hash = createHash("sha256")
            .update(
              `link-confirmation\u0000${held}\u0000${userId}\u0000${code}`
            )
            .digest("hex");
          sql(
            `insert into link_confirmations (id, user_id, kind, code_hash, expires_at) values ('${held}', '${userId}', 'vault', '${hash}', now() + interval '10 minutes')`
          );
          return held;
        };
        // As the page posts it from where a phone opened it: the public address.
        const confirm = (
          initData: string,
          code: string,
          origin = publicOrigin
        ) =>
          fetch(`${baseUrl}/app-open/confirm`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin,
              cookie: `oi_confirm_code=${code}`,
            },
            body: JSON.stringify({ initData }),
          });
        const forged = signedOpening(id).replace(
          /hash=[0-9a-f]{64}/u,
          `hash=${"0".repeat(64)}`
        );
        const first = hold("135790");
        check(
          (await confirm(forged, "135790")).status === 403,
          "a forged opening is refused"
        );
        const stale = signedOpening(id, Math.floor(Date.now() / 1000) - 3600);
        check(
          (await confirm(stale, "135790")).status === 403,
          "a stale opening is refused"
        );
        const stranger = signedOpening(telegramIds.at(-1) ?? 1);
        check(
          (await confirm(stranger, "135790")).status === 403,
          "someone else's opening confirms nothing of theirs"
        );
        check(
          (await confirm(signedOpening(id), "135790", "https://evil.example"))
            .status === 403,
          "another site cannot post it"
        );
        const opened = await confirm(signedOpening(id), "135790");
        check(opened.ok, "their own fresh opening confirms their session");
        check(
          sql(
            `select confirmed_at is not null from link_confirmations where id = '${first}'`
          ) === "t",
          "exactly as the code arriving in their chat would"
        );
      }
    );

    await scenario(
      "forgetting something draws the memory page's copy again at once (PR10)",
      async () => {
        await stopServer();
        // Behind a development ingress with no web app beside it, the memory page is our copy (LK3).
        await startServer(publicOrigin, { LIVE_TUNNEL: "quick" });
        const id = await person();
        world.coordinator.push(
          call("profile__save_memory", {
            text: "Planning a Goa trip in March.",
          }),
          call("profile__save_memory", { text: "Prefers aisle seats." }),
          say("Noted.")
        );
        await send(
          id,
          "remember I'm planning a Goa trip in March, and I like aisle seats"
        );
        await until(
          () => spokenTo(id).includes("Noted."),
          "the memory saved",
          60_000
        );
        world.coordinator.push(call("request_memory_page", {}));
        await send(id, "show me my memory page");
        await until(
          () =>
            spokenTo(id).some((text) => text.includes("/files/")) ||
            picturesTo(id).length > 0,
          "the memory page's copy",
          60_000
        );
        const line =
          spokenTo(id).find((text) => text.includes("/files/")) ?? "";
        const link =
          /https:\S+\/files\/[A-Za-z0-9_-]{43}/u.exec(line)?.[0] ?? "";
        check(link !== "", `the copy has its link: ${line}`);
        const before = await (await fetch(local(link))).text();
        check(before.includes("Goa"), "the copy shows what is remembered");
        check(
          !before.includes('id="share"'),
          "a copy of their memory is never shared"
        );
        // A page made about the trip before the forget: its [Open] stops opening with it (F40).
        const cardsBefore = callsTo(id, "sendPhoto").length;
        const lastBefore = telegram.messagesIn(id).at(-1)?.messageId ?? 0;
        world.coordinator.push(
          call("make_page", {
            ...pageAsk,
            title: "A Goa trip in March: three beach stays",
            summary:
              "For the Goa trip in March, the quiet stay in the south is the pick.",
          }),
          say("Here's the Goa page.")
        );
        await send(id, "make me a page of stays for the Goa trip");
        // The card, its turn's last scripted words read, and then that turn's end by its own record:
        // a "forget" sent while that turn still runs supersedes it, and the scripted model's next
        // answer would go to the wrong turn (KX7). The card is the turn's one message, so a closing
        // line that only points at it goes unsent (MG4, MW1), and the turn's record says so.
        await until(
          () =>
            callsTo(id, "sendPhoto").length > cardsBefore &&
            world.coordinator.length === 0,
          "the Goa page's card",
          60_000
        );
        const goaTurn = await turnEnd(
          sql(
            `select id from conversations where provider_conversation_id = '${String(id)}'`
          ),
          "the Goa page's turn to end"
        );
        check(
          goaTurn === "completed|own_message_restates",
          `the card is the turn's one message, and the line that only points at it goes unsent (MW1): ${goaTurn}`
        );
        const goaOpen = openOf(callsTo(id, "sendPhoto")[cardsBefore]);
        check(
          /\/files\/[A-Za-z0-9_-]{43}$/u.test(goaOpen),
          `the Goa page has its [Open]: ${goaOpen}`
        );
        // Every message the page went as, its card and its pictures but not the turn's words: each
        // a copy the forget takes back by its id, whatever it says (FGT8, FGT13).
        const goaMessages = telegram
          .messagesIn(id)
          .filter(
            ({ messageId, text }) =>
              messageId > lastBefore && text === undefined
          )
          .map(({ messageId }) => messageId);
        check(
          goaMessages.length >= 2,
          `the Goa page went as its card and pictures: ${String(goaMessages.length)} messages`
        );
        const goaBefore = await fetch(local(goaOpen));
        check(
          goaBefore.status === 200 && (await goaBefore.text()).includes("Goa"),
          `the Goa page opens before the forget: ${String(goaBefore.status)}`
        );
        world.coordinator.push(
          call("profile__forget_memory", { about: ["Goa"] }),
          say("Done, that's gone.")
        );
        await send(id, "forget everything about the Goa trip");
        await until(
          () => spokenTo(id).some((text) => text.includes("gone")),
          "the forget",
          60_000
        );
        const after = await (await fetch(local(link))).text();
        check(
          !after.includes("Goa"),
          "the copy no longer holds what was forgotten"
        );
        check(after.includes("aisle"), "and still holds the rest");
        const goaAfter = await fetch(local(goaOpen));
        const goaAfterText = await goaAfter.text();
        check(
          goaAfter.status !== 200 && !goaAfterText.includes("Goa"),
          `the made page's [Open] no longer opens: ${String(goaAfter.status)}`
        );
        const goaLeft = telegram
          .messagesIn(id)
          .filter(
            ({ messageId, deleted }) =>
              goaMessages.includes(messageId) && deleted !== true
          );
        check(
          goaLeft.length === 0,
          `every message the Goa page went as is off the chat: ${String(goaLeft.length)} left`
        );
        await stopServer();
        await startServer(publicOrigin);
      }
    );

    await scenario(
      "with no public address the page still goes as its card and pictures, and nothing names this machine (R-10)",
      async () => {
        await stopServer();
        await startServer(baseUrl);
        const id = await person();
        world.coordinator.push(
          call("make_page", pageAsk),
          say("It's all there.")
        );
        await send(
          id,
          "compare three air purifiers for a 300 sq ft room, make it a page"
        );
        await until(
          () => picturesTo(id).length >= 2,
          "the card and its pictures",
          60_000
        );
        const card = callsTo(id, "sendPhoto")[0];
        check(
          pngSize(photoOf(card)[0])?.width === 1200,
          "the card goes with no host"
        );
        check(
          markupOf(card).length === 0,
          "with no button to a link that would not open"
        );
        const outbox = telegram.calls
          .map(({ params }) => JSON.stringify(params))
          .join("\n");
        const leaked = privateAddress.exec(outbox)?.[0];
        check(
          leaked === undefined,
          `nothing names this machine: ${leaked ?? ""}`
        );
        await stopServer();
        await startServer(publicOrigin);
      }
    );
  } finally {
    await browser.close().catch(() => undefined);
    await stopServer();
    await new Promise((resolve) => {
      front.close(resolve);
    });
    await telegram.close();
    postgres.stop();
  }
  const failed = results.filter(({ passed }) => !passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `\n${String(results.length - failed.length)} of ${String(results.length)} passed`
  );
  if (failed.length > 0) {
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    process.exitCode = 1;
  }
}

await main();
