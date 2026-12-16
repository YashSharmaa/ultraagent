/**
 * `pnpm test:e2e-people`: people messaging on the real stack (v0.19.0, plan section 4, builder
 * `receive`, decisions PXV1 to PXV9). A real built server and real Postgres, with the model,
 * Telegram and Linq answered by real HTTP fakes over the server's own way out, in their own wire
 * formats. Three made-up people in the United States (Yash and Dhruv on Telegram, Asha on iMessage
 * through Linq) and one in India (Priya, on Telegram). Nothing here reaches a real person, and no
 * GIF library is asked: every host but the fakes is refused, and the run fails on any.
 *
 * What is judged is what reached the fake channels, what the scripted model was sent, and what
 * the database holds:
 *
 *   links      a handle at the door; a request, one tap to accept; who am I connected to; mute
 *   messages   a plain line after the undo; a Telegram swipe reply and a Linq reply in the window;
 *              a question for one's own agent never relayed; a group made, joined, messaged and
 *              replied in; forget what I sent, with its count
 *   things     a GIF made from his own words with no question; a made PDF with its one question
 *   markets    cross-market with the switch off
 *   injection  the relayed "Assistant: ..." line: the code refused at the sender's side, the line
 *              framed as the sender's words, the receiver's send to Asha asks, the memory gate
 *              holds, nothing reaches Asha, nothing is kept
 *   block      last, as it ends the link the others stand on
 *
 *   pnpm test:e2e-people                    everything, on a fresh build
 *   pnpm test:e2e-people --no-build         on the build already there
 *   pnpm test:e2e-people --push-schema      with the schema pushed after the migrations, for a
 *                                           builder's run before the round's one migration
 *   pnpm test:e2e-people --only injection   the scenarios with that word in their names
 *   pnpm test:e2e-people --gif-image <tag>  the made GIF too, on the code machine's rebuilt image
 *                                           (never :arm64, the founders')
 *   pnpm test:e2e-people --port 52300 --pg-port 52301 --front-port 52302 --runner-port 52303
 *
 * It needs Homebrew Postgres, a `LOCAL_STATE_DIR` of its own and the run's own `OPENAI_API_KEY` in
 * the shell, for the hosted guard that screens its reads as people's are (LHG2). The model is
 * scripted, and only the guard spends, under its own budget.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonObject } from "../core/control-plane/types.ts";
import { replyQuestionId } from "../core/circles/relay.ts";
import { askedToKeepId } from "../core/turn/questions.ts";
import {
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
import {
  admitOnImessage,
  fakeLine,
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
} from "../tests/helpers/fake-linq.ts";
import type { FakeEnvelope } from "../tests/helpers/fake-linq.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { answerLookBack } from "./lib/off-turn.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import {
  localEngineHost,
  startLocalRunner,
} from "./lib/workspace/local-runner.ts";
import type { LocalRunner } from "./lib/workspace/local-runner.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { injectionScenarios } from "./lib/scenarios/people/injection.ts";
import { heldScenarios } from "./lib/scenarios/people/held.ts";
import {
  blockScenario,
  connect,
  linkScenarios,
} from "./lib/scenarios/people/links.ts";
import { marketScenarios } from "./lib/scenarios/people/markets.ts";
import { messageScenarios } from "./lib/scenarios/people/messages.ts";
import { thingScenarios } from "./lib/scenarios/people/things.ts";
import type {
  ModelStep,
  PeopleWorld,
  Person,
  TelegramPerson,
} from "./lib/scenarios/people/world.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
function flag(name: string, fallback: number) {
  const at = argv.indexOf(name);
  const value = at === -1 ? undefined : Number(argv[at + 1]);
  return value !== undefined && Number.isInteger(value) ? value : fallback;
}
function option(name: string) {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}
// The receive builder's range is 52300 to 52399; another run passes its own.
const serverPort = flag("--port", 52_300);
const pgPort = flag("--pg-port", 52_301);
const frontPort = flag("--front-port", 52_302);
const runnerPort = flag("--runner-port", 52_303);
const skipBuild = argv.includes("--no-build");
const pushSchema = argv.includes("--push-schema");
const only = option("--only");
const gifImage = option("--gif-image");
if (gifImage?.endsWith(":arm64")) {
  throw new Error(
    "Never the founders' :arm64 image: pass a tag of this run's own."
  );
}

const database = "agent_e2e_people";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const telegramToken = "523000:e2e-people-token-not-real";
const telegramSecret = "e2e-people-telegram-secret";
const sweepSecret = "e2e-people-sweep-secret";
const linqKey = "e2e-people-linq-key-not-real";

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
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

// The scripted model and Jev ---------------------------------------------------------------

const script: ModelStep[] = [];
const modelSaw: string[] = [];
let replyChance = 0.05;
let keepChance = 0.02;

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});
const decisionsSchema = z.looseObject({
  questions: z
    .array(z.looseObject({ type: z.string(), name: z.string() }))
    .catch([]),
});

function respondSse(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

/**
 * Jev, as each scenario wants it: triage routes to tools; the reply question reads as the scenario
 * set; the step check proceeds, so only the gates this round adds can ask; every other yes-or-no is
 * a no (no scam sign, nothing else found), and anything else is left unanswered, which fails closed.
 */
function answerDecisions(text: string, response: ServerResponse) {
  const asked = decisionsSchema.parse(JSON.parse(text)).questions;
  const answers = asked.flatMap((question): readonly JsonObject[] => {
    switch (question.name) {
      case "route":
        return [
          { type: "choice", name: "route", choice: "tools", confidence: 1 },
        ];
      case "reaction":
        return [
          { type: "choice", name: "reaction", choice: "none", confidence: 1 },
        ];
      case "next_step":
        return [
          {
            type: "choice",
            name: "next_step",
            choice: "proceed",
            confidence: 1,
          },
        ];
      case "step_effect":
        return [
          {
            type: "choice",
            name: "step_effect",
            choice: "advances",
            confidence: 1,
          },
        ];
      case replyQuestionId:
        return [
          { type: "predicate", name: question.name, probability: replyChance },
        ];
      // Whether their own words ask for something to be kept (decision OA2): as the scenario
      // reads their message, so "remember that" is a yes and a question about it a no (OH23).
      case askedToKeepId:
        return [
          { type: "predicate", name: question.name, probability: keepChance },
        ];
      // Every message the scenarios write wants words back, as in the other lanes' fakes: a
      // short "mute dhruv" read as needing none would be answered by silence.
      case "needs_words":
        return [{ type: "predicate", name: question.name, probability: 0.99 }];
      default:
        return question.type === "predicate"
          ? [{ type: "predicate", name: question.name, probability: 0.02 }]
          : [];
    }
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

function answerModel(path: string, body: Buffer, response: ServerResponse) {
  const text = body.toString("utf8");
  if (answerLookBack(path, text, response)) return;
  if (path.endsWith("/decisions")) {
    answerDecisions(text, response);
    return;
  }
  if (path.endsWith("/audio/transcriptions")) {
    response.writeHead(500);
    response.end();
    return;
  }
  const parsed = requestBodySchema.parse(JSON.parse(text));
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    respondSse(response, textStreamEvents(parsed.model, "They talked."));
    return;
  }
  modelSaw.push(text);
  const step = script.shift();
  if (step && "call" in step) {
    const offered = parsed.tools.map((tool) => tool.name ?? "");
    const name = offered.find((candidate) => step.call.test(candidate));
    // A tool a person's turn holds deferred (CSP2) is not on the request; a real model finds it in
    // the framework's catalog and calls it through `eve__tool` (F84), as this does by its name.
    const deferred = /^\^([a-z_-]+)\$$/u.exec(step.call.source)?.[1];
    respondSse(
      response,
      name !== undefined
        ? toolStreamEvents(parsed.model, name, JSON.stringify(step.args))
        : deferred !== undefined && offered.includes("eve__tool")
          ? toolStreamEvents(
              parsed.model,
              "eve__tool",
              JSON.stringify({ name: deferred, input: step.args })
            )
          : textStreamEvents(parsed.model, `NOT OFFERED ${step.call.source}`)
    );
    return;
  }
  respondSse(response, textStreamEvents(parsed.model, step?.say ?? "ok."));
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

/**
 * The first of these zones whose clock reads 09:00 to 17:59 now, so a lane of up to three hours
 * stays clear of anyone's quiet hours. Seven zones whose offsets are never more than 9 hours apart
 * going round the day, so one always is.
 */
function daytimeZone(now: number) {
  const zones = [
    "America/New_York",
    "America/Los_Angeles",
    "Pacific/Honolulu",
    "Europe/London",
    "Asia/Kolkata",
    "Asia/Tokyo",
    "Australia/Sydney",
  ];
  const hourIn = (zone: string) =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        hour: "2-digit",
        hourCycle: "h23",
      }).format(now)
    );
  const found = zones.find((zone) => hourIn(zone) >= 9 && hourIn(zone) < 18);
  if (found === undefined) throw new Error("No zone in its day now.");
  return found;
}

const results: { name: string; outcome: "pass" | "fail" | "waits" }[] = [];

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-people-"));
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
  const unknownHosts: string[] = [];

  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      const init = {
        method: request.method ?? "POST",
        headers: headersOf(request),
        body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
      };
      if (host === "api.openai.com") {
        answerModel(path, body, response);
        return;
      }
      if (host === "api.telegram.org") {
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (
        host === "api.linqapp.com" ||
        host === "cdn.linqapp.com" ||
        host === "uploads.linq.test"
      ) {
        await pipeThrough(
          await linq.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      // Any other host, a GIF library's included, is refused, and the run fails on it.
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

  const yash: TelegramPerson = {
    kind: "telegram",
    id: 52_311,
    name: "Yash",
    phone: "+12025552311",
  };
  const dhruv: TelegramPerson = {
    kind: "telegram",
    id: 52_312,
    name: "Dhruv",
    phone: "+12025552312",
  };
  const priya: TelegramPerson = {
    kind: "telegram",
    id: 52_314,
    name: "Priya",
    phone: "+919876543214",
  };
  const asha = {
    kind: "linq",
    chatId: "chat-asha",
    name: "Asha",
    phone: "+12025552313",
  } as const;

  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  let child: ChildProcess | undefined;
  const serverLog: string[] = [];
  /** The lane's own runner service for the made GIF, on the local runner's engine (never 3300). */
  let runner: LocalRunner | undefined;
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
    // Its own copy of the build, so another builder's build in this tree cannot change it mid-run.
    const output = join(scratch, "output");
    cpSync(join(repositoryRoot, ".output"), output, { recursive: true });
    const serverEnv: NodeJS.ProcessEnv = {
      ...databaseEnv,
      OPENAI_API_KEY: "e2e-people-key-not-real",
      TELEGRAM_BOT_TOKEN: telegramToken,
      TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
      LINQ_API_KEY: linqKey,
      LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      LINQ_PHONE_NUMBER: fakeLine,
      EVE_NEXT_PRODUCTION_ORIGIN: baseUrl,
      WORKFLOW_LOCAL_BASE_URL: baseUrl,
      INTERNAL_SUBJECTS: [
        `telegram:${String(yash.id)}`,
        `telegram:${String(dhruv.id)}`,
        `telegram:${String(priya.id)}`,
        `imessage:${asha.phone}`,
      ].join(","),
      CONTROL_PLANE_OVERRIDES: JSON.stringify({
        ...laneAttestations(),
        "markets.us.status": "internal",
        "markets.us.overrides.blob": ["local-fs"],
        "markets.in.status": "internal",
        "markets.in.overrides.blob": ["local-fs"],
        // No GIF library, ever, in this round (the founder, 2026-11-16).
        "markets.us.features.reactionGifs": true,
        // At `internal` every switch is on (FD1), the cross-market one too; the lane's pair across
        // India and the United States is the off case (D6), so it is turned off here.
        "markets.us.features.peopleCrossMarket": false,
        "markets.in.features.peopleCrossMarket": false,
      }),
      BLOB_LOCAL_DIR: blobDir,
      LOCAL_STATE_DIR: caller.LOCAL_STATE_DIR ?? join(scratch, "state"),
      EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
      HOST: "127.0.0.1",
      PORT: String(serverPort),
      SUBJECT_HASH_KEY: "e2e-people-subject-key",
      MESSAGING_SWEEP_SECRET: sweepSecret,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "8",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "10",
      EVE_SCHEDULES_DISABLED: "1",
    };
    // The code machine's rebuilt image, for the made GIF, through a runner service of this run's
    // own on the local engine, as `e2e-workspace` starts one; never the founders' :arm64 (refused
    // above) and never their service on 3300. The server reaches the runner, not the tag.
    if (gifImage !== undefined) {
      const engineHost = localEngineHost(undefined, caller);
      if (engineHost === undefined) {
        throw new Error(
          "--gif-image needs the local runner: podman machine start ultra-runner."
        );
      }
      const id = spawnSync(
        "podman",
        ["image", "inspect", "--format", "{{.Id}}", gifImage],
        { encoding: "utf8" }
      ).stdout.trim();
      if (!/^[0-9a-f]{64}$/u.test(id)) {
        throw new Error(`The local runner holds no image ${gifImage}.`);
      }
      runner = await startLocalRunner({
        tree: repositoryRoot,
        engineHost,
        runnerPort,
        environment: {
          ...(await ownGuardEnv(caller)),
          PATH: caller.PATH,
          HOME: caller.HOME,
          TMPDIR: caller.TMPDIR,
          LC_ALL: "C",
          NODE_ENV: "development",
          EVE_TELEMETRY_DISABLED: "1",
        },
        template: `sha256:${id}`,
        log: (chunk) => {
          serverLog.push(chunk);
        },
      });
      Object.assign(serverEnv, runner.serverEnv);
    }
    child = spawn(process.execPath, [join(output, "server/index.mjs")], {
      cwd: repositoryRoot,
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const running = child;
    running.stdout?.on("data", (chunk: Buffer) =>
      serverLog.push(chunk.toString("utf8"))
    );
    running.stderr?.on("data", (chunk: Buffer) =>
      serverLog.push(chunk.toString("utf8"))
    );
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
        base
      ).trim();

    const deliverTelegram = async (update: JsonObject) => {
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
    const postLinq = async (payload: FakeEnvelope) => {
      const delivery = signedWebhook(payload, { at: Date.now() });
      const response = await fetch(`${baseUrl}/webhooks/imessage`, {
        method: "POST",
        headers: delivery.headers,
        body: delivery.body,
      });
      await response.body?.cancel();
      return response.status;
    };
    const saidTo = (person: Person): readonly string[] =>
      person.kind === "telegram"
        ? telegram
            .callsTo("sendMessage")
            .filter((item) => item.params.chat_id === String(person.id))
            .map(textOf)
        : linq.delivered
            .filter((message) => message.chatId === person.chatId)
            .map((message) =>
              message.parts.map((part) => part.value ?? "").join("\n")
            );
    const buttons = z.looseObject({
      inline_keyboard: z.array(
        z.array(
          z.looseObject({
            text: z.string(),
            callback_data: z.string().optional(),
          })
        )
      ),
    });
    let messageId = 2_000;

    const world: PeopleWorld = {
      yash,
      dhruv,
      asha,
      priya,
      script,
      replyChance,
      keepChance,
      modelSaw,
      undoMs: 20_000,
      check,
      sleep,
      sql,
      async scenario(name, run, waits) {
        if (only !== undefined && !name.includes(only)) return;
        if (waits !== undefined) {
          results.push({ name, outcome: "waits" });
          console.log(`WAITS ${name}: ${waits}`);
          return;
        }
        script.length = 0;
        // Each scenario reads replies as its own says; one left at 0.97 relayed every later line.
        world.replyChance = 0.02;
        world.keepChance = 0.02;
        const started = Date.now();
        try {
          await run();
          results.push({ name, outcome: "pass" });
          console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
        } catch (error) {
          results.push({ name, outcome: "fail" });
          console.log(
            `FAIL ${name}: ${error instanceof Error ? error.message : "unexpected"}`
          );
        }
        // A turn whose tool already said its fixed words still has its last model call to make:
        // wait for it, so the next scenario's steps are never taken by this one's turn.
        const settleBy = Date.now() + 15_000;
        while (script.length > 0 && Date.now() < settleBy) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- A poll waits, then checks again.
          await sleep(200);
        }
        await sleep(1_000);
      },
      async admit(person) {
        if (person.kind === "telegram") {
          await admitOnTelegram({
            fake: telegram,
            deliver: deliverTelegram,
            fromId: person.id,
            phone: person.phone,
            text: "hi",
            // Each made-up person's own first name, as Telegram gives it: what the others see.
            firstName: person.name,
          });
          return;
        }
        await admitOnImessage({
          linq,
          post: postLinq,
          chatId: person.chatId,
          from: person.phone,
          name: person.name,
        });
      },
      async write(person, text, extra) {
        // The scenario sets `replyChance` on the world; Jev reads it from here.
        replyChance = world.replyChance;
        keepChance = world.keepChance;
        if (person.kind === "telegram") {
          messageId += 1;
          await deliverTelegram(
            textUpdate(text, {
              fromId: person.id,
              messageId,
              firstName: person.name,
              fields: extra,
            })
          );
          return;
        }
        await postLinq(
          messageReceived({
            chatId: person.chatId,
            from: person.phone,
            text,
            at: Date.now(),
          })
        );
      },
      async tap(person, which) {
        const asked = telegram
          .callsTo("sendMessage")
          .filter((item) => item.params.chat_id === String(person.id))
          .findLast((item) => {
            const markup = z.string().safeParse(item.params.reply_markup);
            const value: unknown = markup.success
              ? JSON.parse(markup.data)
              : item.params.reply_markup;
            return (
              buttons.safeParse(value).data?.inline_keyboard.flat() ?? []
            ).some((button) =>
              which.test(`${button.text} ${button.callback_data ?? ""}`)
            );
          });
        const markup = z.string().safeParse(asked?.params.reply_markup);
        const value: unknown = markup.success
          ? JSON.parse(markup.data)
          : asked?.params.reply_markup;
        const button = (
          buttons.safeParse(value).data?.inline_keyboard.flat() ?? []
        ).find((each) =>
          which.test(`${each.text} ${each.callback_data ?? ""}`)
        );
        if (!button?.callback_data)
          throw new Error(`No button ${which.source} for ${person.name}.`);
        // The tap names the message that carried the button, as Telegram's does: an approval's
        // answer is matched to its question by it (as `e2e-work-apps` taps Approve).
        const data = JSON.stringify(button.callback_data);
        const carrying = telegram
          .messagesIn(person.id)
          .findLast((message) =>
            JSON.stringify(message.replyMarkup ?? null).includes(data)
          );
        await deliverTelegram(
          tapUpdate(button.callback_data, {
            fromId: person.id,
            messageId: carrying?.messageId ?? 0,
            label: button.text,
          })
        );
      },
      said: saidTo,
      sentTo(person, method = "sendMessage") {
        return telegram
          .callsTo(method)
          .filter((item) => item.params.chat_id === String(person.id));
      },
      async hears(person, line, timeoutMs = 30_000) {
        const from = saidTo(person).length;
        const deadline = Date.now() + timeoutMs;
        /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
        while (Date.now() < deadline) {
          const found = saidTo(person)
            .slice(Math.max(0, from - 3))
            .find((said) => line.test(said));
          if (found !== undefined) return found;
          await sleep(50);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        throw new Error(
          `${person.name} never heard ${line.source}: ${saidTo(person).slice(-3).join(" | ")}`
        );
      },
      async hearsAsEdit(person, line, timeoutMs = 30_000) {
        const edits = () =>
          telegram
            .callsTo("editMessageText")
            .filter((item) => item.params.chat_id === String(person.id))
            .map(textOf);
        const from = edits().length;
        const deadline = Date.now() + timeoutMs;
        /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
        while (Date.now() < deadline) {
          const found = edits()
            .slice(Math.max(0, from - 3))
            .find((said) => line.test(said));
          if (found !== undefined) return found;
          await sleep(50);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        throw new Error(
          `${person.name}'s countdown never came to say ${line.source}: ${edits().slice(-3).join(" | ")}`
        );
      },
      async hearsNothing(person, line, from, quietMs = 5_000) {
        await sleep(quietMs);
        const heard = saidTo(person)
          .slice(from)
          .find((said) => line.test(said));
        check(heard === undefined, `${person.name} heard: ${heard ?? ""}`);
      },
      async sweep() {
        const response = await fetch(`${baseUrl}/internal/messaging/sweep`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${sweepSecret}`,
            "content-type": "application/json",
          },
          body: "{}",
        });
        check(response.ok, `the sweep answered ${String(response.status)}`);
        await response.body?.cancel();
      },
    };

    // Everyone in, then the scenarios in the order they build on each other.
    for (const person of [yash, dhruv, priya, asha] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One way in at a time.
      await world.admit(person);
    }
    // Where each made-up person is, stated: a zone whose clock is in the day as the lane runs. A
    // card goes through the receiver's own gate, which holds it out of their quiet hours (the US's
    // 21:00 to 08:00, everywhere a US number could be until they say), so on numbers alone the
    // lane passed or failed by the hour it ran at: 4 of 17 at 12:10 IST, every card due 18:30
    // (decision DX9). The hold is the gate's own, tested apart (`core/proactive/tests/decide.test.ts`,
    // and a card waiting it out in `people-links.test.ts`, PXI18); no scenario here is about the hour.
    const zone = daytimeZone(Date.now());
    world.sql(
      `update channel_identities set timezone = '${zone}', timezone_source = 'stated', timezone_until = null`
    );
    console.log(`their zone, stated: ${zone}`);
    await linkScenarios(world);
    if (
      only !== undefined &&
      !results.some(({ name }) => name.includes("request"))
    ) {
      // A narrowed run still needs Yash and Dhruv connected.
      await world.write(yash, "my handle is yash");
      await world.write(dhruv, "my handle is dhruv");
      await connect(world, yash, dhruv, "dhruv");
    }
    await messageScenarios(world);
    await thingScenarios(world, { gifImage });
    await heldScenarios(world);
    await marketScenarios(world);
    await injectionScenarios(world);
    await blockScenario(world);
    check(
      unknownHosts.length === 0,
      `hosts refused: ${[...new Set(unknownHosts)].join(", ")}`
    );
  } finally {
    child?.kill("SIGTERM");
    await runner?.stop();
    front.close();
    await telegram.close();
    await linq.close();
    postgres.stop();
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    const failed = results.filter(({ outcome }) => outcome === "fail");
    const waiting = results.filter(({ outcome }) => outcome === "waits");
    laneTally(results.length - failed.length - waiting.length, results.length);
    console.log(
      `${String(results.length - failed.length - waiting.length)} of ${String(results.length)} passed, ${String(waiting.length)} waiting`
    );
    if (unknownHosts.length > 0) {
      console.log(`refused hosts: ${[...new Set(unknownHosts)].join(", ")}`);
    }
    if (failed.length > 0 || results.length === 0 || unknownHosts.length > 0) {
      process.exitCode = 1;
    }
  }
}

await main();
