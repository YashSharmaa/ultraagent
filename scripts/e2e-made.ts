/**
 * `pnpm test:e2e-made`: a made thing arriving, the whole path, on the real stack (the housekeeping
 * round, builder HKC, decisions HKC1 to HKC6). A real built server from a copy of this tree and real
 * Postgres on a throwaway cluster, with the model, Jev, Telegram, the GIF library and the sound
 * vendor answered by real HTTP fakes over the server's own way out, in their own wire formats, and
 * the code machine on the local runner under gVisor, from the image this tree pins, through a
 * runner service of this run's own. Three made-up people in India, each a founder at `internal`.
 *
 * Each scenario is judged by what reached the fake Bot API (the file's own bytes, read here by
 * ffprobe, FFmpeg and Tesseract), what the scripted model and the vision look were sent, and what
 * the fake vendors were asked:
 *
 *   a  an asked-for GIF on a light turn arrives as an animation, labelled as made
 *   b  a hard-moment line gets the calm GIF, made in the code machine (the library is
 *      denied for the founders), with one plain line and nothing unasked under it
 *   c  a made video from six made-up stills arrives as a playable video with an audio stream, its
 *      music bed measured under the voice, labelled and captioned
 *   d  the same video asked again within the reuse window makes no second sound at the vendor
 *   e  the vendor failing mid-video still delivers a video, and says what is missing
 *   f  a made video whose look at its stills is refused is not sent, and the person is told; and
 *      every look saw every still (what v0.19.5's final gate found broken, SNX5)
 *
 *   pnpm test:e2e-made                       everything, built in a copy of this tree
 *   pnpm test:e2e-made --tree <dir>          on a tree there, built only if it has no build
 *   pnpm test:e2e-made --only c,f            those scenarios, by their letters
 *   pnpm test:e2e-made --port-base 47700     server, Postgres, fakes and runner on 47700 to 47703
 *
 * It needs Homebrew Postgres, the local runner (`podman machine start ultra-runner`) holding the
 * pinned image, a `LOCAL_STATE_DIR` of its own and the run's own `OPENAI_API_KEY` in the shell, for
 * the hosted guard that screens its reads as people's are (LHG2). Every other model is scripted, and
 * only the guard spends, under its own budget.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonObject } from "../core/control-plane/types.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  messageUpdate,
  startFakeTelegram,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { answerLookBack } from "./lib/off-turn.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import {
  localEngineHost,
  startLocalRunner,
} from "./lib/workspace/local-runner.ts";
import type { LocalRunner } from "./lib/workspace/local-runner.ts";
import { startLocalPostgres } from "./local-postgres.ts";
import { isStillsLook, readStillsLook } from "./lib/scenarios/made/look.ts";
import { drawnStills, fakeSoundVendor } from "./lib/scenarios/made/media.ts";
import { madeScenarios } from "./lib/scenarios/made/scenarios.ts";
import type {
  MadeWorld,
  ModelStep,
  LookVerdict,
  StillsLookSeen,
  TelegramPerson,
} from "./lib/scenarios/made/world.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
function option(name: string) {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}
const portBaseText = option("--port-base");
const portBase = portBaseText === undefined ? 47_700 : Number(portBaseText);
if (!Number.isInteger(portBase) || portBase === 5432 || portBase === 54_329) {
  throw new Error("--port-base takes a port number of this run's own.");
}
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
const runnerPort = portBase + 3;
const givenTree = option("--tree");
/** Scenarios by letter (`--only c,f`), or by a word in their names. */
const only = option("--only")
  ?.split(",")
  .map((one) => one.trim())
  .filter(Boolean);

const caller = processEnvironment();
const stateDir = caller.LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");

const database = "agent_e2e_made";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
/** Made-up secrets, built here, which only the fakes ever see. */
const made = (...words: readonly string[]) => words.join("-");
const telegramToken = `474700:${made("e2e", "made", "token", "not", "real")}`;
const telegramSecret = made("e2e", "made", "telegram", "secret");
const sweepSecret = made("e2e", "made", "sweep", "secret");
/** A stock voice of the right shape, made up: the fake answers `premade` for any id. */
const stockVoice = ["Made", "Lane", "Stock", "Voice", "01"].join("");

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

// The scripted model, Jev and the vision look ------------------------------------------------

const script: ModelStep[] = [];
const modelSaw: string[] = [];
const looks: StillsLookSeen[] = [];
let choices = new Map<string, string>();
let chances = new Map<string, number>();
let lookVerdict: LookVerdict = { ok: true };
let nextCallId = 1;

const decisionsSchema = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
});
type DecisionQuestion = z.infer<typeof decisionsSchema>["questions"][number];

/** A choice nobody set: a made thing goes by tools; otherwise nothing, none or the first. */
function defaultChoice(question: DecisionQuestion) {
  const options = (question.choices ?? []).map(({ value }) => value);
  if (question.name === "route" || question.name === "route_choice")
    return "tools";
  if (question.name === "reply_needs") return "just_the_task";
  return (
    options.find((value) =>
      ["none", "nothing", "something_else", "no"].includes(value)
    ) ??
    options[0] ??
    ""
  );
}

/**
 * A yes-or-no nobody set: every message wants words; a sound described only by the sound is one
 * (`only_describes_a_sound`), naming no song and imitating nobody; anything else is a sure no.
 */
function defaultChance(question: DecisionQuestion) {
  if (
    question.name === "needs_words" ||
    question.name === "only_describes_a_sound"
  )
    return 0.97;
  return 0.01;
}

function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionsSchema.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    if (question.type === "choice") {
      const choice = choices.get(question.name) ?? defaultChoice(question);
      const sure = chances.get(question.name) ?? 0.95;
      const count = Math.max(1, (question.choices ?? []).length - 1);
      return {
        type: "choice",
        name: question.name,
        choice,
        confidence: sure,
        probabilities: (question.choices ?? []).map(({ value }) => ({
          value,
          probability: value === choice ? sure : (1 - sure) / count,
        })),
      };
    }
    return {
      type: "predicate",
      name: question.name,
      probability: chances.get(question.name) ?? defaultChance(question),
    };
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

/** The look at a made video's stills, as it went on the wire, and its answer. */
function answerLook(text: string, model: string, response: ServerResponse) {
  const read = readStillsLook(text, lookVerdict);
  looks.push({ ...read, at: Date.now() });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify(responseJson(model, JSON.stringify(read.answered)))
  );
}

/** A chat id as a call carried it, a number or its digits. */
const chatIdOf = z.union([z.number(), z.string().transform(Number)]);

const responsesSchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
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
  if (path.endsWith("/decisions")) {
    answerDecisions(text, response);
    return;
  }
  if (path.endsWith("/audio/transcriptions")) {
    response.writeHead(500);
    response.end();
    return;
  }
  const parsed = responsesSchema.parse(JSON.parse(text));
  if (isStillsLook(text)) {
    answerLook(text, parsed.model, response);
    return;
  }
  if (parsed.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(responseJson(parsed.model, "{}")));
    return;
  }
  // Only a turn's own call carries the root prompt; anything else gets nothing to say.
  if (!text.includes("personal AI agent")) {
    respondSse(response, textStreamEvents(parsed.model, "{}"));
    return;
  }
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    respondSse(response, textStreamEvents(parsed.model, "They talked."));
    return;
  }
  modelSaw.push(text);
  const at = script.findIndex(
    (step) => step.when === undefined || step.when.test(text)
  );
  const step = at === -1 ? undefined : script.splice(at, 1)[0];
  if (step === undefined) {
    respondSse(response, textStreamEvents(parsed.model, "Okay."));
    return;
  }
  if ("call" in step) {
    const offered = new Set(parsed.tools.map((tool) => tool.name ?? ""));
    const id = `call_made_${String(nextCallId)}`;
    nextCallId += 1;
    const args = JSON.stringify(step.args);
    // A tool a turn holds deferred (CSP2) is called through the framework's catalog (F84).
    respondSse(
      response,
      offered.has(step.call)
        ? toolStreamEvents(parsed.model, step.call, args, id)
        : offered.has("eve__tool")
          ? toolStreamEvents(
              parsed.model,
              "eve__tool",
              JSON.stringify({ name: step.call, input: step.args }),
              id
            )
          : textStreamEvents(parsed.model, `NOT OFFERED ${step.call}`)
    );
    return;
  }
  respondSse(
    response,
    textStreamEvents(parsed.model, "say" in step ? step.say : step.reply(text))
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

const results: { name: string; passed: boolean; notes: string[] }[] = [];

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-made-"));
  const evidence = join(stateDir ?? scratch, "evidence");
  mkdirSync(evidence, { recursive: true });
  console.log(`logs in ${scratch}, evidence in ${evidence}`);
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
  const engineHost = localEngineHost(undefined, caller);
  if (engineHost === undefined) {
    throw new Error(
      "This lane needs the local runner: podman machine start ultra-runner."
    );
  }
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: base,
  });
  const blobDir = join(scratch, "blob");
  mkdirSync(blobDir);
  const telegram = await startFakeTelegram(telegramToken);
  const sound = fakeSoundVendor(join(scratch, "sound"));
  const unknownHosts: string[] = [];
  let giphyAsked = 0;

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
      if (host === "api.elevenlabs.io") {
        await pipeThrough(
          await sound.answer(new Request(`https://${host}${path}`, init)),
          response
        );
        return;
      }
      // The library has a key here, so only the founders' data policy keeps it away (PXG2).
      if (host.endsWith("giphy.com")) giphyAsked += 1;
      // Any other host is refused, and the run fails on it.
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

  const light: TelegramPerson = {
    id: 474_711,
    name: "Asha",
    phone: "+919876543211",
  };
  const hard: TelegramPerson = {
    id: 474_712,
    name: "Meera",
    phone: "+919876543212",
  };
  const maker: TelegramPerson = {
    id: 474_713,
    name: "Ravi",
    phone: "+919876543213",
  };
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  let child: ChildProcess | undefined;
  const serverLog: string[] = [];
  let runner: LocalRunner | undefined;
  try {
    // A copy of this tree to build and run in, so another builder's build here cannot touch it.
    const tree = givenTree ?? prepareTree(repositoryRoot, scratch);
    const built = existsSync(join(tree, ".output", "server", "index.mjs"));
    if (!built) migrationForTheTree(tree, databaseEnv);
    migrate(tree, databaseEnv);
    if (!built) {
      console.log("building the server, in a copy of this tree");
      buildAgent(tree, databaseEnv);
    }
    // The runner's own service for this run on the local engine (never 3300), with the image this
    // tree pins; it refuses to start if the runner does not hold it.
    runner = await startLocalRunner({
      tree,
      engineHost,
      runnerPort,
      environment: base,
      log: (chunk) => {
        serverLog.push(chunk);
      },
    });
    const serverEnv: NodeJS.ProcessEnv = {
      ...databaseEnv,
      ...runner.serverEnv,
      OPENAI_API_KEY: made("e2e", "made", "openai", "not", "real"),
      TELEGRAM_BOT_TOKEN: telegramToken,
      TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
      ELEVENLABS_API_KEY: made("e2e", "made", "sound", "not", "real"),
      ELEVENLABS_VOICE_ID: stockVoice,
      ELEVENLABS_STOCK_VOICES: stockVoice,
      GIPHY_API_KEY: made("e2e", "made", "gifs", "not", "real"),
      EVE_NEXT_PRODUCTION_ORIGIN: baseUrl,
      WORKFLOW_LOCAL_BASE_URL: baseUrl,
      INTERNAL_SUBJECTS: [light, hard, maker]
        .map((person) => `telegram:${String(person.id)}`)
        .join(","),
      CONTROL_PLANE_OVERRIDES: JSON.stringify({
        ...laneAttestations(),
        "markets.in.status": "internal",
        "markets.in.overrides.blob": ["local-fs"],
      }),
      BLOB_LOCAL_DIR: blobDir,
      LOCAL_STATE_DIR: join(stateDir ?? scratch, "server"),
      EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
      HOST: "127.0.0.1",
      PORT: String(serverPort),
      SUBJECT_HASH_KEY: made("e2e", "made", "subject", "key"),
      MESSAGING_SWEEP_SECRET: sweepSecret,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "8",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "10",
      EVE_SCHEDULES_DISABLED: "1",
    };
    child = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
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
    const upBy = Date.now() + 90_000;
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
      await sleep(200);
    }
    /* oxlint-enable eslint/no-await-in-loop */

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
    const sentTo = (person: TelegramPerson, method: string) =>
      telegram
        .callsTo(method)
        .filter(
          (item) => chatIdOf.safeParse(item.params.chat_id).data === person.id
        );
    const said = (person: TelegramPerson) =>
      sentTo(person, "sendMessage").map(textOf);
    let messageId = 3_000;
    const stills = drawnStills(join(scratch, "stills"));
    let currentNotes: string[] = [];
    const sentPhotos = new Map<number, readonly string[]>();

    const world: MadeWorld = {
      light,
      hard,
      maker,
      script,
      modelSaw,
      decides(input) {
        choices = new Map(Object.entries(input.choices ?? {}));
        chances = new Map(Object.entries(input.chances ?? {}));
      },
      get lookVerdict() {
        return lookVerdict;
      },
      set lookVerdict(verdict) {
        lookVerdict = verdict;
      },
      looks,
      sound,
      giphyAsked: () => giphyAsked,
      evidence,
      stills,
      async scenario(name, run) {
        const letter = name.slice(0, 1);
        if (
          only !== undefined &&
          !only.some((one) =>
            one.length === 1 ? one === letter : name.includes(one)
          )
        )
          return;
        script.length = 0;
        choices = new Map();
        chances = new Map();
        lookVerdict = { ok: true };
        sound.state.failMusic = false;
        currentNotes = [];
        const started = Date.now();
        try {
          await run();
          results.push({ name, passed: true, notes: currentNotes });
          console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
        } catch (error) {
          results.push({ name, passed: false, notes: currentNotes });
          console.log(
            `FAIL ${name}: ${error instanceof Error ? error.message : "unexpected"}`
          );
        }
        for (const line of currentNotes) console.log(`     ${line}`);
        await world.settle();
      },
      async write(person, text) {
        messageId += 1;
        await deliver(
          textUpdate(text, {
            fromId: person.id,
            messageId,
            firstName: person.name,
          })
        );
      },
      async sendPhotos(person) {
        const kept = sentPhotos.get(person.id);
        if (kept !== undefined) return kept;
        const names: string[] = [];
        /* oxlint-disable eslint/no-await-in-loop -- One photo a message, in order, as a person sends them. */
        for (const bytes of stills) {
          messageId += 1;
          const fileId = `made-photo-${String(messageId)}`;
          telegram.storedFiles.set(fileId, {
            path: `photos/${fileId}.jpg`,
            bytes,
          });
          await deliver(
            messageUpdate({
              fromId: person.id,
              messageId,
              firstName: person.name,
              fields: {
                photo: [
                  {
                    file_id: fileId,
                    file_unique_id: `u-${fileId}`,
                    width: 1200,
                    height: 900,
                    file_size: bytes.byteLength,
                  },
                ],
              },
            })
          );
          const sha = createHash("sha256").update(bytes).digest("hex");
          names.push(`image-${sha.slice(0, 10)}.jpg`);
          await sleep(400);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        // Each is kept for code by its name, which the turn's context tells the model.
        const deadline = Date.now() + 120_000;
        /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
        while (Date.now() < deadline) {
          const seen = modelSaw.join("\n");
          if (names.every((name) => seen.includes(name))) break;
          await sleep(250);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        const seen = modelSaw.join("\n");
        check(
          names.every((name) => seen.includes(name)),
          `the six photos were kept for code by their names: ${String(names.filter((name) => seen.includes(name)).length)} of 6 named to the model`
        );
        await world.settle();
        sentPhotos.set(person.id, names);
        return names;
      },
      said,
      sentTo,
      async arrives(person, method, from, timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
        while (Date.now() < deadline) {
          const found = sentTo(person, method)[from];
          if (found !== undefined) return found;
          await sleep(100);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        throw new Error(
          `nothing by ${method} reached ${person.name}; last said: ${said(person).slice(-2).join(" | ")}`
        );
      },
      async hears(person, line, from, timeoutMs = 60_000) {
        const deadline = Date.now() + timeoutMs;
        /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
        while (Date.now() < deadline) {
          const found = said(person)
            .slice(from)
            .find((text) => line.test(text));
          if (found !== undefined) return found;
          await sleep(100);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        throw new Error(
          `${person.name} never heard ${line.source}: ${said(person).slice(from).join(" | ")}`
        );
      },
      async settle() {
        const by = Date.now() + 20_000;
        /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
        while (script.length > 0 && Date.now() < by) {
          await sleep(200);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        await sleep(1_500);
      },
      check,
      sleep,
      note(line) {
        currentNotes.push(line);
      },
    };

    for (const person of [light, hard, maker]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One way in at a time.
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: person.id,
        phone: person.phone,
        text: "hi",
        firstName: person.name,
      });
    }
    await world.settle();
    await madeScenarios(world);
    check(
      unknownHosts.length === 0,
      `hosts refused: ${[...new Set(unknownHosts)].join(", ")}`
    );
  } finally {
    child?.kill("SIGTERM");
    await runner?.stop();
    front.close();
    await telegram.close();
    postgres.stop();
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    const failed = results.filter(({ passed }) => !passed);
    for (const { name, passed } of results)
      console.log(`${passed ? "PASS" : "FAIL"}  ${name}`);
    laneTally(results.length - failed.length, results.length);
    console.log(
      `${String(results.length - failed.length)} of ${String(results.length)} passed`
    );
    if (unknownHosts.length > 0) {
      console.log(`refused hosts: ${[...new Set(unknownHosts)].join(", ")}`);
    }
    writeFileSync(
      join(evidence, "results.json"),
      `${JSON.stringify({ results, looks, vendor: sound.calls, giphyAsked, unknownHosts: [...new Set(unknownHosts)] }, null, 2)}\n`
    );
    if (failed.length > 0 || results.length === 0 || unknownHosts.length > 0) {
      process.exitCode = 1;
    }
  }
}

await main();
