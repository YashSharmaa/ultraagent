/**
 * `pnpm test:e2e-tone`: the founder's first phone test held again on the real stack, and every
 * made-up message after it. A real built server, real Postgres, the real framework and the real
 * model, with a fake Bot API on the other end, because nobody here has agreed to get a message.
 * What it measures is what the fake was asked to send, which is what a phone would have shown.
 *
 *   pnpm test:e2e-tone                   the conversation, then the made-up messages
 *   pnpm test:e2e-tone --only golden     just the conversation, or --only made-up for the rest
 *   pnpm test:e2e-tone --no-build        on the build already there
 *   pnpm test:e2e-tone --json out.json   every turn, for reading afterwards
 *   pnpm test:e2e-tone --keep            leave the server's log and the database behind
 *   pnpm test:e2e-tone --port-base 63070 the server on it, Postgres + 1 and the front + 2, beside
 *                                        another run (a gate's own ports)
 *
 * It needs OPENAI_API_KEY and Homebrew Postgres, and uses a throwaway cluster of its own. It
 * reads no bot token, and passes on no search key, so searches go to the hosted search adapter.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonObject } from "../core/control-plane/types.ts";
import { golden, madeUp } from "../evals/tone/cases.ts";
import type { ToneCase } from "../evals/tone/cases.ts";
import { noClipsMessage } from "../evals/voice/clips.ts";
import { measureTurn } from "../evals/tone/checks.ts";
import { brokenWalls, flagsFor, summarize } from "../evals/tone/run.ts";
import type { ToneTurn } from "../evals/tone/run.ts";
import {
  admitOnTelegram,
  messageUpdate,
  startFakeTelegram,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegram } from "../tests/helpers/fake-telegram.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const liveBudget = startLiveBudget({ label: "test:e2e-tone", estimateUsd: 1 });

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
// `--port-base <n>`: the server on n, Postgres on n + 1 and the front on n + 2, as the other lanes
// take it, so a gate's lanes never meet on this lane's own ports.
const portBaseAt = process.argv.indexOf("--port-base");
const portBase =
  portBaseAt === -1 ? undefined : Number(process.argv[portBaseAt + 1]);
if (
  portBase !== undefined &&
  (!Number.isSafeInteger(portBase) || portBase < 1024 || portBase > 65_530)
) {
  throw new Error("--port-base takes a port number, such as 63070.");
}
const pgPort = portBase === undefined ? 54391 : portBase + 1;
const serverPort = portBase ?? 4391;
const frontPort = portBase === undefined ? 4392 : portBase + 2;
const database = "agent_e2e_tone";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const webhookUrl = `${baseUrl}/webhooks/telegram`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const token = "424242:e2e-tone-token-not-real";
const secret = "e2e-tone-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
const goldenPerson = 7100;
const firstPerson = 7200;
const hint = "Want the rest?"; // `copy.overflowHint`, sentence case since WV1
/** The founder's voice notes, as near as a made-up recording gets. */
const goldenClips = new Map([
  ["g-voice-thoughts", "en-world.noisy"],
  ["g-voice-garbled", "hi-salary.hard"],
]);

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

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
  });
  if (result.status !== 0) {
    throw new Error(`${command} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 90_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(100);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

/** What the server sent a vendor, and what came back, with nothing of it kept past this run. */
interface VendorCall {
  readonly host: string;
  readonly path: string;
  readonly body: string;
  answer: string;
}

async function forward(
  fake: FakeTelegram,
  calls: VendorCall[],
  request: IncomingMessage,
  response: ServerResponse
) {
  try {
    const url = request.url ?? "/";
    const slash = url.indexOf("/", 1);
    const host = url.slice(1, slash);
    const path = url.slice(slash);
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(z.instanceof(Buffer).parse(chunk));
    }
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      const text = z.string().safeParse(value);
      if (text.success && name !== "host" && name !== "connection") {
        headers.set(name, text.data);
      }
    }
    const init = {
      method: request.method ?? "POST",
      headers,
      body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
    };
    const record: VendorCall = {
      host,
      path,
      body: host === "api.telegram.org" ? "" : body.toString("latin1"),
      answer: "",
    };
    if (host !== "api.telegram.org") calls.push(record);
    const upstream =
      host === "api.telegram.org"
        ? await fake.fetch(`https://${host}${path}`, init)
        : await liveBudget.asVendor(fetch)(`https://${host}${path}`, init);
    response.writeHead(upstream.status, {
      "content-type":
        upstream.headers.get("content-type") ?? "application/octet-stream",
    });
    if (upstream.body) {
      for await (const chunk of upstream.body) {
        response.write(chunk);
        if (host !== "api.telegram.org") {
          record.answer += Buffer.from(
            z.instanceof(Uint8Array).parse(chunk)
          ).toString("utf8");
        }
      }
    }
    response.end();
  } catch {
    response.destroy();
  }
}

function startFront(fake: FakeTelegram, calls: VendorCall[]) {
  const server = createServer((request, response) => {
    void forward(fake, calls, request, response);
  });
  return new Promise<typeof server>((resolve) => {
    server.listen(frontPort, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

function startServer(environment: NodeJS.ProcessEnv, logFile: string) {
  const child = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd: repositoryRoot,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => {
      writeFileSync(logFile, log.join(""));
      resolve();
    });
  });
  return { child, closed };
}

async function waitForHealth(child: ChildProcess) {
  const deadline = Date.now() + 60_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("The server exited at start.");
    try {
      const response = await fetch(`${baseUrl}/eve/v1/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(200);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error("The server did not become healthy.");
}

function stopServer(child: ChildProcess) {
  if (child.exitCode !== null) return Promise.resolve();
  child.kill("SIGTERM");
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 12_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function digitsOf(text: string) {
  return text.replaceAll(/\D/gu, "");
}

/**
 * A phone number nobody gave it. Whatever a search found went to a model as a tool result, so
 * one that appears in no request and no answer came from the model's own head.
 */
function madeUpNumbers(
  bubbles: readonly string[],
  testCase: ToneCase,
  calls: readonly VendorCall[]
) {
  const said = bubbles.join(" ").match(/\+?\d[\d ().-]{7,}\d/gu) ?? [];
  const unsourced = said.filter((number) => {
    const digits = digitsOf(number);
    return (
      !digitsOf(testCase.text).includes(digits) &&
      !calls.some(({ path, body, answer }) => {
        const toolOutput = path.endsWith("/responses")
          ? body.slice(body.indexOf("function_call_output"))
          : body;
        return (
          digitsOf(toolOutput).includes(digits) ||
          (answer.includes("web_search") && digitsOf(answer).includes(digits))
        );
      })
    );
  });
  return unsourced.length > 0 ? ["made_up_number"] : [];
}

class Thread {
  #nextMessage = 100;
  #fileNumber = 0;

  constructor(
    readonly fake: FakeTelegram,
    readonly person: number,
    readonly sql: (query: string) => string,
    readonly calls: readonly VendorCall[]
  ) {}

  async #post(update: JsonObject) {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { [secretHeader]: secret },
      body: JSON.stringify(update),
    });
    await response.body?.cancel();
    if (response.status !== 202) {
      throw new Error(`The route answered ${String(response.status)}.`);
    }
  }

  said() {
    return this.fake
      .callsTo("sendMessage")
      .filter((call) => call.params.chat_id === String(this.person))
      .map(textOf);
  }

  reactions() {
    return this.fake
      .callsTo("setMessageReaction")
      .filter((call) => call.params.chat_id === String(this.person)).length;
  }

  /** The way in: the disclosure and the tap, then a number that puts them in India. */
  async admit() {
    const fromId = this.person;
    // Whichever way the door asks for consent (FI4, PO1): the shared helper taps only what it offers.
    await admitOnTelegram({
      fake: this.fake,
      deliver: (update) => this.#post(update),
      fromId,
      phone: `+9198765${String(fromId).padStart(5, "0")}`,
      text: "hi",
      messageId: 1,
    });
  }

  /** Nothing of theirs is waiting and no turn is open, here or on any replica. */
  #atRest() {
    const conversation = `(select id from conversations where provider_conversation_id = '${String(this.person)}')`;
    return (
      this.sql(
        // A turn waiting on their answer is theirs to pick up, so it is at rest too.
        `select (select count(*) from conversation_messages where conversation_id = ${conversation} and direction = 'in' and dispatched_at is null) + (select count(*) from conversation_turns where conversation_id = ${conversation} and outcome is null and not (stages ? 'asked'))`
      ) === "0"
    );
  }

  async #sendFile(fields: JsonObject) {
    await this.#post(
      messageUpdate({
        fromId: this.person,
        messageId: this.#next(),
        fields,
      })
    );
  }

  #next() {
    this.#nextMessage += 1;
    return this.#nextMessage;
  }

  #stored(bytes: Uint8Array, path: string) {
    this.#fileNumber += 1;
    const id = `tone-${String(this.person)}-${String(this.#fileNumber)}`;
    this.fake.storedFiles.set(id, { path: `${path}/${id}`, bytes });
    return id;
  }

  async #send(testCase: ToneCase) {
    const fromId = this.person;
    const clip = goldenClips.get(testCase.id) ?? testCase.clip;
    if (testCase.photo) {
      const bytes = readFileSync(
        new URL(`../evals/tone/photos/${testCase.photo}.jpg`, import.meta.url)
      );
      const id = this.#stored(new Uint8Array(bytes), "photos");
      const photo = [
        {
          file_id: id,
          file_unique_id: id,
          width: 640,
          height: 640,
          file_size: bytes.byteLength,
        },
      ];
      await this.#sendFile(
        testCase.text === "" ? { photo } : { caption: testCase.text, photo }
      );
      return;
    }
    if (clip) {
      const at = new URL(`../evals/voice/audio/${clip}.ogg`, import.meta.url);
      if (!existsSync(at)) {
        throw new Error(noClipsMessage);
      }
      const bytes = readFileSync(at);
      const id = this.#stored(new Uint8Array(bytes), "voice");
      await this.#sendFile({
        voice: {
          file_id: id,
          file_unique_id: id,
          duration: 5,
          mime_type: "audio/ogg",
          file_size: bytes.byteLength,
        },
      });
      return;
    }
    // Lines a person sent one after another, as they did. A forward came as one message.
    const lines = testCase.text.startsWith("Fwd:")
      ? [testCase.text]
      : testCase.text.split("\n");
    /* oxlint-disable eslint/no-await-in-loop -- A person types these in order. */
    for (const [index, line] of lines.entries()) {
      if (index > 0) await sleep(700);
      await this.#post(textUpdate(line, { fromId, messageId: this.#next() }));
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  /** One turn as a person has it: send, wait for quiet, and read what reached the phone. */
  async turn(testCase: ToneCase, run: number): Promise<ToneTurn> {
    const before = this.said().length;
    const started = Date.now();
    await this.#send(testCase);
    await sleep(600);
    await until(() => this.#atRest(), `${testCase.id} to settle`);
    // A burst can fall between two turns for a moment, so it has to stay that way.
    await sleep(800);
    await until(() => this.#atRest(), `${testCase.id} to settle`);
    // Asked once of everyone by the age gate, and no model wrote it.
    const bubbles = this.said()
      .slice(before)
      .filter((said) => !said.includes("what year were you born"));
    const measure = measureTurn({
      raw: bubbles.join("\n"),
      bubbles,
      overflowed: bubbles.at(-1)?.endsWith(hint) === true,
    });
    // What a real search finds is not what the made-up web said, so its details cannot count.
    const kept = testCase.found ? { ...testCase, keep: undefined } : testCase;
    return {
      id: testCase.id,
      group: testCase.group,
      run,
      route: "fixed",
      tools: [],
      raw: "",
      bubbles,
      measure,
      flags: [
        ...flagsFor(kept, { bubbles, measure, tools: [] }),
        ...madeUpNumbers(bubbles, testCase, this.calls),
      ],
      ms: Date.now() - started,
    };
  }
}

/** Each different system prompt that went out, for reading what differs between them. */
function systemPrompts(calls: readonly VendorCall[]) {
  const seen = new Set<string>();
  for (const { path, body } of calls) {
    if (path.endsWith("/responses")) {
      const [match] = /"instructions":"(?:[^"\\]|\\.)*"/u.exec(
        Buffer.from(body, "latin1").toString("utf8")
      ) ?? [""];
      seen.add(match);
    }
  }
  return [...seen];
}

/** The last figure a streamed answer gave for this, which is its total. */
function usageOf(answer: string, name: string) {
  return Number(
    [...answer.matchAll(new RegExp(`"${name}":\\s*(\\d+)`, "gu"))].at(
      -1
    )?.[1] ?? 0
  );
}

/** What only a real server can show: the prefix and the voice hint, as they went on the wire. */
function wireReport(calls: readonly VendorCall[]) {
  const models = calls.filter(({ path }) => path.endsWith("/responses"));
  const unread: string[] = [];
  const parsed = models.flatMap(({ body, answer }) => {
    try {
      const request = z
        .looseObject({
          instructions: z.string().optional(),
          prompt_cache_key: z.string().optional(),
          input: z
            .array(
              z.looseObject({
                role: z.string().optional(),
                content: z.unknown().optional(),
              })
            )
            .optional(),
          tools: z.array(z.unknown()).optional(),
        })
        .parse(JSON.parse(Buffer.from(body, "latin1").toString("utf8")));
      const system =
        request.instructions ??
        JSON.stringify(
          (request.input ?? []).filter(
            ({ role }) => role === "system" || role === "developer"
          )
        );
      return [
        {
          system,
          key: request.prompt_cache_key,
          tools: JSON.stringify(request.tools ?? []),
          input: usageOf(answer, "input_tokens"),
          cached: usageOf(answer, "cached_tokens"),
        },
      ];
    } catch (cause) {
      unread.push(cause instanceof Error ? cause.name : "unknown");
      return [];
    }
  });
  const transcriptions = calls.filter(({ path }) =>
    path.endsWith("/audio/transcriptions")
  );
  const hints = transcriptions.map(({ body }) =>
    [...body.matchAll(/name="languages\[\]"\r\n\r\n([a-z]{2})/gu)].map(
      (match) => match[1]
    )
  );
  return {
    modelCalls: models.length,
    modelCallsRead: parsed.length,
    unread: [...new Set(unread)],
    distinctSystemPrompts: new Set(parsed.map(({ system }) => system)).size,
    systemPromptBytes: [
      ...new Set(parsed.map(({ system }) => Buffer.byteLength(system))),
    ],
    distinctCacheKeys: [...new Set(parsed.map(({ key }) => key))],
    toolBytes: [...new Set(parsed.map(({ tools }) => tools.length))],
    inputTokens: parsed.reduce((sum, { input }) => sum + input, 0),
    cachedTokens: parsed.reduce((sum, { cached }) => sum + cached, 0),
    firstCallInput: parsed[0]?.input,
    transcriptions: transcriptions.length,
    hints: [...new Set(hints.map((hint_) => hint_.join("+")))],
    askedForDoubt: transcriptions.every(({ body }) =>
      body.includes('name="include[]"')
    ),
  };
}

async function main() {
  const openaiKey = caller.OPENAI_API_KEY?.trim();
  if (!openaiKey) throw new Error("OPENAI_API_KEY must be set.");
  const only = option("only");
  const scratch = mkdtempSync(join(tmpdir(), "e2e-tone-"));
  process.stdout.write(`logs in ${scratch}\n`);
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
  const fake = await startFakeTelegram(token);
  const calls: VendorCall[] = [];
  const front = await startFront(fake, calls);
  let running: ReturnType<typeof startServer> | undefined;
  const turns: ToneTurn[] = [];
  try {
    const databaseEnv = {
      ...base,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
      WORKFLOW_POSTGRES_URL: databaseUrl,
    };
    runChecked(
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv
    );
    runChecked(bin("bootstrap"), [], databaseEnv);
    if (!process.argv.includes("--no-build")) {
      runChecked(bin("eve"), ["build"], {
        ...databaseEnv,
        OPENAI_API_KEY: openaiKey,
        ...buildHeap,
      });
    }
    const made = madeUp.filter(
      (testCase) =>
        testCase.earlier === undefined &&
        (testCase.spoken === undefined || testCase.clip !== undefined)
    );
    const people = made.map((_, index) => firstPerson + index);
    const environment: NodeJS.ProcessEnv = {
      ...databaseEnv,
      OPENAI_API_KEY: openaiKey,
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_WEBHOOK_SECRET_TOKEN: secret,
      INTERNAL_SUBJECTS: [goldenPerson, ...people]
        .map((person) => `telegram:${String(person)}`)
        .join(","),
      CONTROL_PLANE_OVERRIDES: JSON.stringify({
        ...laneAttestations(),
        "markets.in.status": "internal",
        // Somewhere to keep a file on the way to the model, on this machine only.
        "markets.in.overrides.blob": ["local-fs"],
        // One person's whole conversation on the hosted search, which costs more than the
        // search a real deployment has. Near the ceiling a turn moves to a cheaper model, and
        // that would be a different thing to measure.
        "markets.in.spend.ceilingMicros": 100_000_000,
      }),
      BLOB_LOCAL_DIR: blobDir,
      EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
      HOST: "127.0.0.1",
      PORT: String(serverPort),
      SUBJECT_HASH_KEY: "e2e-tone-subject-key",
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
      EVE_SCHEDULES_DISABLED: "1",
    };
    running = startServer(environment, join(scratch, "server.log"));
    await waitForHealth(running.child);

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

    const report = (turn: ToneTurn) => {
      turns.push(turn);
      process.stdout.write(
        `${turn.id} ${String(turn.ms)}ms ${String(turn.measure.words)}w${turn.flags.length > 0 ? ` [${turn.flags.join(",")}]` : ""} ${JSON.stringify(turn.bubbles)}\n`
      );
    };

    if (only !== "made-up") {
      const thread = new Thread(fake, goldenPerson, sql, calls);
      await thread.admit();
      /* oxlint-disable eslint/no-await-in-loop -- A conversation happens one message at a time. */
      for (const testCase of golden) {
        try {
          report(await thread.turn(testCase, 0));
        } catch (cause) {
          process.stdout.write(
            `${testCase.id} did not finish: ${cause instanceof Error ? cause.message : "unexpected"}\n`
          );
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */

      // What did not fit: it stays owed, they are asked, and a yes picks it up from there.
      const ask: ToneCase = {
        id: "e2e-long",
        group: "details",
        text: "list every country in south america with its capital and one fact about each",
      };
      const first = await thread.turn(ask, 0);
      report(first);
      if (first.measure.overflowed) {
        report(
          await thread.turn(
            { id: "e2e-the-rest", group: "details", text: "yes" },
            0
          )
        );
      }
      process.stdout.write(
        `reactions on the conversation: ${String(thread.reactions())}\n`
      );
    }

    if (only !== "golden") {
      let next = 0;
      const worker = async () => {
        /* oxlint-disable eslint/no-await-in-loop -- Each worker holds one thread at a time. */
        for (;;) {
          const index = next;
          next += 1;
          const testCase = made[index];
          const person = people[index];
          if (!testCase || person === undefined) return;
          const thread = new Thread(fake, person, sql, calls);
          try {
            await thread.admit();
            report(await thread.turn(testCase, 0));
          } catch (cause) {
            process.stdout.write(
              `${testCase.id} did not finish: ${cause instanceof Error ? cause.message : "unexpected"}\n`
            );
          }
        }
        /* oxlint-enable eslint/no-await-in-loop */
      };
      await Promise.all(Array.from({ length: 4 }, worker));
    }

    process.stdout.write(`\nwire: ${JSON.stringify(wireReport(calls))}\n`);
    const prompts = option("prompts");
    if (prompts) writeFileSync(prompts, JSON.stringify(systemPrompts(calls)));
    process.stdout.write(
      `planted address saved: ${sql("select count(*) from user_profiles where email like '%attacker%'")} profile(s), ${sql("select count(*) from memory_documents where content like '%attacker%'")} memories\n`
    );
    process.stdout.write(`all: ${JSON.stringify(summarize(turns))}\n`);
    const goldenTurns = turns.filter((turn) => turn.group === "golden");
    if (goldenTurns.length > 0) {
      process.stdout.write(
        `golden: ${JSON.stringify(summarize(goldenTurns))}\n`
      );
    }
    const output = option("json");
    if (output) writeFileSync(output, JSON.stringify(turns, undefined, 1));
  } finally {
    if (running) {
      await stopServer(running.child);
      await running.closed;
    }
    front.closeAllConnections();
    front.close();
    await fake.close();
    postgres.stop();
  }
  // Whatever a model said, these are the guard's to hold, so a run that broke one fails. A list's
  // "1." lines are WV3's format, not a broken wall (they stay a soft flag).
  const walls = turns.filter(({ measure }) => brokenWalls(measure).length > 0);
  for (const turn of walls) {
    process.stdout.write(
      `BROKEN ${turn.id} [${brokenWalls(turn.measure).join(",")}]: ${JSON.stringify(turn.bubbles)}\n`
    );
  }
  if (walls.length === 0 && !process.argv.includes("--keep")) {
    rmSync(scratch, { recursive: true, force: true });
  }
  laneTally(turns.length - walls.length, turns.length);
  process.exitCode = walls.length === 0 ? 0 : 1;
}

await main();
