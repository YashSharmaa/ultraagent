/**
 * `pnpm test:e2e-async`: never lose work (decisions NL1 to NL14), on the real stack. A real built
 * server and real Postgres, with Telegram, the model and the open web answered by real HTTP fakes
 * over the server's own way out. The model is scripted, because what is under test is what the
 * system does around it: an outage, its clock, its reminders and its routines.
 *
 * A night the host rebooted is replayed: work is started, the server is
 * killed, every row's time is moved back 8 hours as if it had been down since then, a message is
 * delivered dated inside the outage as Telegram would have held it, and the server comes back.
 *
 *   pnpm test:e2e-async                      everything, on a fresh build of a copy of this tree
 *   pnpm test:e2e-async --tree <copy>        on a copy already built (`--keep` leaves one)
 *   pnpm test:e2e-async --only night         the scenarios with that word in their names
 *   pnpm test:e2e-async --port-base 53600    its ports: the server, Postgres, then the fakes
 *
 * It needs Homebrew Postgres, uses a throwaway cluster of its own, and spends nothing but its guard's checks (LHG2).
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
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
import { introCopySchema } from "../core/turn/intro.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
  underWayEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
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
import { fixturePng } from "./lib/fixture-png.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { openedRows } from "./lib/sealed-reads.ts";
import { laneTally } from "./lib/lane-record.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { laneJevAnswer } from "./lib/lane-jev.ts";
import {
  aboutChance as carefulChance,
  asWrittenChance,
  workingChance,
} from "../tests/helpers/careful-reader.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

/**
 * The lead's row and reason questions, a research claim's own question (sb-fix-3) and a line of ours
 * (`question/lead.line-rests-on-facts`, OWN169; OWN202: this lane alone had not learned it, so a
 * part's suggestion was cut on its 0.01 default, 58), as a careful reader answers them: the shared stand-in (`tests/helpers/careful-reader.ts`), over the words a call was handed
 * with their escapes undone. Undefined for any other question.
 */
function leadChance(name: string, said: string) {
  const plain = said.replaceAll("\\n", "\n").replaceAll("\\", "");
  // A working of our own count of records or days between two dates (fd-fix, OWN195).
  const worked = workingChance(name, plain);
  if (worked !== undefined) return worked;
  // A figure the reader could not class (a number in words), read at the place its page writes it
  // (JDG14): since JDG10 that question, not the claim's, is asked of "every two months", and the
  // lane's 0.01 default answered no to what the page writes (49's variant, decision JDG15).
  const written = asWrittenChance(name, plain);
  if (written !== undefined) return written;
  return /^(?:row_about_option_|reason_rests_on_facts_|claim_stated_|line_rests_on_facts_)\d+$/u.test(
    name
  )
    ? carefulChance(name, plain)
    : undefined;
}

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const portBase = Number(flag("--port-base") ?? "53600");
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
const database = "agent_e2e_async";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const builtTree = flag("--tree");
const keepTree = argv.includes("--keep");
const only = flag("--only");
/**
 * `--real-worker` (off by default; STY17): every model call but the decision layer's goes to the
 * real model on the run's own `OPENAI_API_KEY`, under `LIVE_BUDGET_USD` (1 dollar unless set), so
 * the coordinator, the job's worker and the browser's worker make their own choices against this
 * lane's fake web, Telegram and search, as the live bot's do against the real ones. Run it with
 * `--only` and one scenario: the scripted steps of a scenario go unused, and it prints what the
 * person got rather than holding the scripted worker's checks.
 */
const realWorker = argv.includes("--real-worker");
const liveModels = realWorker
  ? startLiveBudget({
      label: "test:e2e-async real worker",
      // One browser job: a coordinator turn, about four worker steps and twenty browser steps,
      // measured at about 0.11 dollars.
      estimateUsd: 0.3,
      defaultLimitUsd: 1,
    })
  : undefined;

const telegramToken = "424247:e2e-async-token-not-real";
const telegramSecret = "e2e-async-telegram-secret";
const sweepSecret = "e2e-async-sweep-secret";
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
  /** A job's browser worker, by the marker in the message its job's worker sent it (PCM16). */
  readonly browsers: Map<string, ModelStep[]>;
  /** A routine's worker, by the marker in its schedule's words. */
  readonly routines: Map<string, ModelStep[]>;
  route: "chat" | "tools" | "work";
  readonly pages: Map<string, string>;
  /** A fixture site's own photos, by host and path, served as PNG (PCM1). */
  readonly pictures: Map<string, Uint8Array>;
  /** What a web search lists, as the search vendor's grounding gives it. */
  searchHits: readonly JsonObject[];
  /** Every address on the open web a read reached, as host and path. */
  readonly webHits: string[];
  /**
   * Hosts that turn every browser away with a 403 "Access Denied" page, as a hotel chain's own
   * site does to automated browsers (STY17: tidewell.example), or one page of a host alone, by its host
   * and path, as the live Tidewell's overview did while its dining page read (STY24).
   */
  readonly refused: Set<string>;
  /** Each model request, and for a coordinator's or a worker's the step it was answered with. */
  readonly seen: {
    role: string;
    job?: string | undefined;
    played?: string | undefined;
    body: string;
  }[];
  readonly gates: Map<string, () => void>;
  readonly opened: Set<string>;
  /** A question's chance of yes by its name, in place of the one that lets the system go on. */
  readonly chances: Map<string, number>;
  /** Words of a claim the judge finds the evidence silent on: said with its marker (ANA1). */
  readonly silent: Set<string>;
  /** The findings each composer call was handed, in order. */
  readonly composed: string[];
}

const world: ScriptedWorld = {
  coordinator: [],
  workers: new Map(),
  browsers: new Map(),
  routines: new Map(),
  route: "tools",
  pages: new Map(),
  pictures: new Map(),
  searchHits: [],
  webHits: [],
  refused: new Set(),
  seen: [],
  gates: new Map(),
  opened: new Set(),
  chances: new Map(),
  silent: new Set(),
  composed: [],
};

/** A held step goes on, now or as soon as it is reached. */
function open(gate: string) {
  world.opened.add(gate);
  world.gates.get(gate)?.();
}

/** Where a call's reply went: the message id its reply parameters name, if any. */
function repliedTo(item: { readonly params: JsonObject }) {
  const raw = item.params.reply_parameters;
  const asText = z.string().safeParse(raw);
  const parsed = z
    .object({ message_id: z.number() })
    .safeParse(asText.success ? JSON.parse(asText.data) : raw);
  return parsed.success ? parsed.data.message_id : undefined;
}

/** What a call said, as words or a caption. */
function wordsIn(item: { readonly params: JsonObject }) {
  return [item.params.text, item.params.caption]
    .flatMap((part) => {
      const words = z.string().safeParse(part);
      return words.success ? [words.data] : [];
    })
    .join("\n");
}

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

/** The browser session the worker last saw, as the browser's own tools name it. */
function sessionIn(body: string) {
  const found = [...body.matchAll(/(local-chromium~[0-9a-f-]{36})/gu)].at(
    -1
  )?.[1];
  if (!found) throw new Error("No browser session in what the worker saw.");
  return found;
}

/**
 * A Chromium for the one scenario whose job reads in a real browser (PCM16): CHROMIUM_PATH, the
 * pinned Chrome for Testing build, or playwright-core's own. Without one, every other scenario still
 * runs on the simulated browser, and that one says it needs one.
 */
const chromiumPath = findChromium(processEnvironment()) ?? "";

/** Every question gets the answer that lets the system go on: a judge that keeps what it reads. */
function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    const { name } = question;
    if (name === "relation") {
      const silent = [...world.silent].some((words) => text.includes(words));
      return {
        type: "choice",
        name,
        choice: silent ? "silent" : "supported",
        confidence: 0.99,
      };
    }
    const chance = world.chances.get(name);
    if (chance !== undefined) {
      return { type: "predicate", name, probability: chance };
    }
    // A table's row, an option's reason and a research claim's own question (sb-fix-3), as the
    // shared careful reader answers them.
    const lead = leadChance(name, text);
    if (lead !== undefined)
      return { type: "predicate", name, probability: lead };
    if (name === "coverage") {
      return { type: "choice", name, choice: "complete", confidence: 0.99 };
    }
    if (name === "route") {
      return { type: "choice", name, choice: world.route, confidence: 1 };
    }
    if (name === "answers_what_was_asked") {
      return { type: "predicate", name, probability: 0.97 };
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
      // The action guard's question (KF3): every press here is the one asked for.
      probability:
        name === "needs_words" || name === "press_matches_ask" ? 0.99 : 0.01,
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
    // decision SS3; B2X10, as in e2e-tasks). A copy would take the script's next step, so a step
    // held for a message to steer would be answered before that message came.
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
    // A call given up on lets go of its gate, unless a later call holds it by now.
    response.on("close", () => {
      if (!response.writableEnded && world.gates.get(gate) === go) {
        world.gates.delete(gate);
      }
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

/**
 * The step a request was answered with: a tool by its name (and whether the request offered it),
 * a held one by its gate, or words.
 */
function playedBy(step: ModelStep, tools: readonly string[]): string {
  if ("hold" in step) return `held:${step.hold}`;
  if (!("call" in step)) return "say";
  return tools.includes(step.call) ? step.call : `${step.call} (not offered)`;
}

const jobMarker = /\[job:([a-z0-9-]+)\]/u;
const routineMarker = /\[routine:([a-z0-9-]+)\]/u;

function answerResponses(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  if (parsed.stream !== true) {
    const findings = /<findings>([\s\S]*?)<\/findings>/u.exec(text)?.[1];
    if (findings !== undefined) world.composed.push(findings);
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
  if (tools.includes("browser_snapshot")) {
    const job = jobMarker.exec(text)?.[1] ?? "unmarked";
    const step = world.browsers.get(job)?.shift() ?? say("nothing more.");
    world.seen.push({
      role: "browser",
      job,
      played: playedBy(step, tools),
      body: text,
    });
    playStep(step, parsed.model, text, tools, response);
    return;
  }
  if (tools.includes("finish_task")) {
    const job = jobMarker.exec(text)?.[1] ?? "unmarked";
    const step = world.workers.get(job)?.shift() ?? say("Nothing more.");
    world.seen.push({
      role: "worker",
      job,
      played: playedBy(step, tools),
      body: text,
    });
    playStep(step, parsed.model, text, tools, response);
    return;
  }
  if (!text.includes("personal AI agent")) {
    world.seen.push({ role: "other", body: text });
    respondSse(response, textStreamEvents(parsed.model, "none"));
    return;
  }
  const step = world.coordinator.shift() ?? say("Ok.");
  world.seen.push({
    role: "coordinator",
    played: playedBy(step, tools),
    body: text,
  });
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

/** A model call sent on to the real vendor on the run's own key, under the live budget (`--real-worker`). */
async function realModel(path: string, request: IncomingMessage, body: Buffer) {
  const headers = headersOf(request);
  headers.delete("accept-encoding");
  headers.delete("content-length");
  headers.set("authorization", `Bearer ${caller.OPENAI_API_KEY ?? ""}`);
  const send = liveModels?.asVendor(fetch) ?? fetch;
  return send(`https://api.openai.com${path}`, {
    method: request.method ?? "POST",
    headers,
    body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
  });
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
    response.end(JSON.stringify({ grounding: { generic: world.searchHits } }));
    return;
  }
  world.webHits.push(`${host}${path}`);
  const bare = host.replace(/^www\./u, "");
  if (world.refused.has(bare) || world.refused.has(`${bare}${path}`)) {
    response.writeHead(403, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1><p>You don't have permission to access "http://${host}${path}" on this server.</p></body></html>`
    );
    return;
  }
  const picture = world.pictures.get(`${host}${path}`);
  if (picture) {
    response.writeHead(200, { "content-type": "image/png" });
    response.end(Buffer.from(picture));
    return;
  }
  // A site answers at its "www." name as at its bare one, as real sites do (STY17's typed links).
  const page =
    world.pages.get(`${host}${path}`) ??
    world.pages.get(`${host.replace(/^www\./u, "")}${path}`);
  // Its charset said, as a real site says it: without one a real browser reads the page as
  // Windows-1252, and "₹18,500" came to it as "â‚¹18,500", a price no page showed (STY1 to STY5's
  // first run, 2026-12-03).
  response.writeHead(page === undefined ? 404 : 200, {
    "content-type": "text/html; charset=utf-8",
  });
  response.end(
    `<html><head><title>${host}</title></head><body><p>${page ?? "Nothing here."}</p></body></html>`
  );
}

/** Whether a text names `first` and names it before `then`, where it names that at all. */
function namesFirst(text: string, first: string, then: string) {
  const at = text.indexOf(first);
  const other = text.indexOf(then);
  return at >= 0 && (other < 0 || at < other);
}

/** What a made page holds that a scenario reads: its summary and its cards' titles. */
const madePageRead = z.object({
  summary: z.string().optional(),
  sections: z
    .array(
      z.object({
        blocks: z
          .array(
            z.object({
              cards: z
                .array(z.object({ title: z.string().optional() }))
                .optional(),
            })
          )
          .optional(),
      })
    )
    .optional(),
});

/** A stay a hotel search listed for 4 to 6 March 2027, as `report_options` takes it (STY24). */
function stayListed(title: string, price: string, reading: string) {
  return {
    evidence_id: reading,
    title,
    price_shown: price,
    currency: "INR",
    departs_on: "2027-03-04",
    ends_on: "2027-03-06",
  };
}

/** An option's own page: its name, its photo and its words in its own markup. */
function optionPage(input: {
  readonly type: "Hotel" | "Product" | "Restaurant";
  readonly name: string;
  readonly photo: string;
  readonly words: string;
}) {
  return `<meta property="og:title" content="${input.name}"><meta property="og:image" content="${input.photo}"><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": input.type, name: input.name, image: input.photo })}</script><h1>${input.name}</h1><img src="${input.photo}" width="640" height="420" alt="${input.name}"><p>${input.words}</p>`;
}

const results: { readonly name: string; readonly passed: boolean }[] = [];

async function main() {
  // The default temporary folder: a long one breaks tsx's socket path.
  const scratch = mkdtempSync(join(tmpdir(), "e2e-async-"));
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
        if (liveModels !== undefined) {
          await pipeThrough(await realModel(path, request, body), response);
          return;
        }
        answerResponses(text, response);
        return;
      }
      // Jev, first on the message and judge chains as in production: a call asking a question
      // `armsCounted` names is answered by this lane's own Decisions answers, as Jev's; every
      // other call is Jev down and goes on to them as before (RTD1).
      if (host === "api.typesafe.ai") {
        await pipeThrough(
          await laneJevAnswer({
            body: new Uint8Array(body),
            contentType: request.headers["content-type"] ?? "",
            decisions: (text) =>
              fetch(
                `http://127.0.0.1:${String(frontPort)}/api.openai.com/v1/decisions`,
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: text,
                }
              ),
          }),
          response
        );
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

  const telegramIds = Array.from({ length: 32 }, (_, index) => 9100 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const tree = builtTree ?? prepareTree(repositoryRoot, scratch);
  const serverEnv = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = {
      ...databaseEnv,
      OPENAI_API_KEY: "e2e-async-key-not-real",
      TYPESAFE_API_KEY: "fake-typesafe-key",
      BRAVE_SEARCH_API_KEY: "e2e-async-brave-key-not-real",
      TELEGRAM_BOT_TOKEN: telegramToken,
      TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
      INTERNAL_SUBJECTS: telegramIds
        .map((id) => `telegram:${String(id)}`)
        .join(","),
      CONTROL_PLANE_OVERRIDES: JSON.stringify({
        ...laneAttestations(),
        "markets.us.status": "internal",
        "markets.us.overrides.blob": ["local-fs"],
        // A real browser where a Chromium is here, for the job that reads in one (PCM16): no other
        // scenario opens a browser, and a page the reader is turned away from is a shop's alone.
        "markets.us.overrides.browser": [
          chromiumPath === "" ? "simulated-browser" : "local-chromium",
        ],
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
      SUBJECT_HASH_KEY: "e2e-async-subject-key",
      MESSAGING_SWEEP_SECRET: sweepSecret,
      BETTER_AUTH_URL: baseUrl,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "20",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
      EVE_SCHEDULES_DISABLED: "1",
    };
    // The one job that reads in a real browser needs its Chromium (PCM16).
    if (chromiumPath !== "") env.CHROMIUM_PATH = chromiumPath;
    return env;
  };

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
      world.chances.clear();
      world.silent.clear();
      world.refused.clear();
      world.searchHits = [];
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        const message = error instanceof Error ? error.message : "unexpected";
        console.log(`FAIL ${name}: ${message}`);
        // The server's own output so far, beside the records, for whoever reads the failure.
        writeFileSync(join(scratch, "server.log"), serverLog.join(""));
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
    /**
     * The speak-up question comes once, after a person's first finished task (FI7, EQ7), on its own
     * schedule: no scenario here is about it, so what a person is told leaves it out (BX11's open
     * row, decision B2X10).
     */
    const speakUpQuestion = introCopySchema.parse({}).helpAfterTask;
    const spokenTo = (chat: number) =>
      callsTo(chat)
        .map(textOf)
        .filter((said) => said !== speakUpQuestion);
    const saidTo = (chat: number, pattern: RegExp) =>
      spokenTo(chat).some((text) => pattern.test(text));
    const countSaid = (chat: number, pattern: RegExp) =>
      spokenTo(chat).filter((text) => pattern.test(text)).length;

    let nextPerson = 0;
    let nextMessage = 7000;
    const person = async () => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      const phone = `+1202555${String(3000 + id - 9100)}`;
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

    // The night ------------------------------------------------------------------------------

    await scenario(
      "the night: one line per person, every job and reminder carried on, nothing apologised for",
      async () => {
        const id = await person();
        // The heartbeat a process leaves while it runs (decision NL1).
        await sweep();
        // A reminder at a time they named, which the night will swallow. A plain one like this is
        // read and set in code, with no model, in their own words (decision FI13).
        await send(id, "remind me to call the bank in two hours");
        await until(
          () =>
            sql(
              `select count(*) from scheduled_agent_jobs where say like '%Time to call the bank.'`
            ) === "1",
          "the reminder"
        );
        // A job whose worker is in the middle of a step when the machine goes.
        world.pages.set("night.example/a", "The page says the night was long.");
        // Its step taken again after the restart holds too, so the job is still under way when
        // the one line goes, whichever comes first: that step or the sweep (OUT1).
        world.workers.set("night", [
          hold(
            "night-go",
            call("web_fetch", { url: "https://night.example/a" })
          ),
          hold(
            "night-back",
            call("web_fetch", { url: "https://night.example/a" })
          ),
          call("finish_task", (body) => ({
            claims: [
              {
                text: "The page says the night was long",
                evidence: evidenceIdsIn(body),
              },
            ],
          })),
        ]);
        world.route = "work";
        world.coordinator.push(startJob("night", "a night job"));
        await send(id, "look into the night for me");
        await until(() => world.gates.has("night-go"), "the worker mid-step");
        // And a reply being written when it goes.
        world.route = "chat";
        world.coordinator.push(hold("reply-go", say("Here is my answer.")));
        await send(id, "and what do you make of it?");
        await until(() => world.gates.has("reply-go"), "a reply in progress");

        // A chaser due an hour from now, which the night will swallow too (W-46): set straight on
        // its row, as `create_monitor` would, for someone with no mail connected, so its look
        // waits and what this checks is the one line.
        const chaseConversation = conversationOf(id);
        const chaseUser = sql(
          `select user_id from conversations where id = '${chaseConversation}'`
        );
        const chaseAt = Date.now() + hourMs;
        sql(
          `insert into monitors (id, workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, state, every_minutes, after_hit, offer, status, next_check_at, expires_at) values (gen_random_uuid(), 'personal:' || substr(encode(sha256(convert_to('better-auth:${chaseUser}', 'UTF8')), 'hex'), 1, 32), 'better-auth:${chaseUser}', 'us', 'telegram', '${chaseConversation}', 'reply', 'Neha about the proposal', '{"kind":"reply","from":"Neha","chase":{"at":${String(chaseAt)},"about":"the proposal"}}'::jsonb, '{}'::jsonb, 60, 'stop', 'none', 'active', now() + interval '2 hours', now() + interval '30 days')`
        );

        await killServer();
        world.gates.clear();
        // Down since 8 hours ago: every row's own time goes back by that much.
        const back = "interval '8 hours'";
        sql(
          `update monitors set target = jsonb_set(target, '{chase,at}', to_jsonb((target->'chase'->>'at')::bigint - 8 * 3600 * 1000)), next_check_at = next_check_at - ${back}, created_at = created_at - ${back}, updated_at = updated_at - ${back} where target ? 'chase'`
        );
        sql(
          `update background_tasks set created_at = created_at - ${back}, started_at = started_at - ${back}, progress_at = progress_at - ${back}, deadline_at = deadline_at - ${back}, updated_at = updated_at - ${back}, last_status_at = last_status_at - ${back}`
        );
        sql(
          `update scheduled_agent_jobs set created_at = created_at - ${back}, next_run_at = next_run_at - ${back}, updated_at = updated_at - ${back}`
        );
        sql(
          `update scheduled_agent_jobs set timing = jsonb_set(timing, '{at}', to_jsonb(to_char(((timing->>'at')::timestamptz - ${back}) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) where timing->>'kind' = 'once'`
        );
        sql(
          `update conversation_messages set created_at = created_at - ${back}, occurred_at = occurred_at - ${back}`
        );
        sql(`update conversation_turns set created_at = created_at - ${back}`);
        sql(`update schedule_runs set last_run_at = last_run_at - ${back}`);
        const shown = spokenTo(id).length;

        // The reply that was being written: the framework's own recovery, or the sweep two
        // minutes after the process came back, answers it again. Never "Something broke".
        world.route = "chat";
        world.coordinator.push(say("Here is my answer."));
        await startServer();
        // The framework takes the worker's cut step up again before any sweep has run, as it
        // does after a real outage: its first step asks for the outage's time back itself, past
        // the beat its own model request makes (OUT1; the gate of v0.33.24 saw it refused on the
        // deadline the outage passed, and "ran out of time" said).
        const nightJob = () =>
          sql(
            `select status || ' ' || coalesce(stop_reason, '') || ' ' || coalesce(to_char(finished_at, 'HH24:MI:SS'), 'open') from background_tasks where label = 'a night job'`
          );
        await until(
          () => world.gates.has("night-back") || !nightJob().endsWith("open"),
          "the worker's own step again after the restart, before any sweep",
          60_000
        );
        check(
          world.gates.has("night-back"),
          `the job's own step after the restart did not go on: ${nightJob()}`
        );
        const replyBy = Date.now() + 180_000;
        /* oxlint-disable eslint/no-await-in-loop -- Sweep and look, until it says or time is up. */
        while (!saidTo(id, /here is my answer/iu) && Date.now() < replyBy) {
          if (world.coordinator.length === 0) {
            world.coordinator.push(say("Here is my answer."));
          }
          await sleep(10_000);
          await sweep({ silentAfterMs: 0 });
        }
        /* oxlint-enable eslint/no-await-in-loop */
        check(saidTo(id, /here is my answer/iu), "the cut reply never came");
        world.coordinator = [];

        // The first sweep after it came back has written the outage, and the one line goes.
        await sweep();
        await until(
          () =>
            saidTo(id, /I was offline from .+ to .+ \(our side, not yours\)/u),
          "the offline line"
        );
        // The one line is read whole, as the person reads it: every bubble the outage's own
        // message went out as, from the first. With the chaser folded in (W-46) it can run past
        // a bubble's length, and it still goes as one message.
        const spoken = spokenTo(id);
        const lineAt = spoken.findIndex((text) =>
          /I was offline from/u.test(text)
        );
        const lineBubbles =
          Number(
            sql(
              `select 1 + coalesce(cardinality(later_provider_message_ids), 0) from conversation_messages where conversation_id = '${conversationOf(id)}' and idempotency_key like 'proactive:outage:%' order by id limit 1`
            )
          ) || 1;
        const line =
          lineAt === -1
            ? ""
            : spoken.slice(lineAt, lineAt + lineBubbles).join(" ");
        // Code's own one line goes as one message, however much it carries (NL1, XD6).
        check(
          lineBubbles === 1,
          `the offline line went as ${String(lineBubbles)} messages: ${line}`
        );
        check(
          /Picking back up: a night job/u.test(line),
          `the line does not name the job: ${line}`
        );
        check(
          /Missed while I was down: .*Time to call the bank/u.test(line),
          `the line does not carry the missed reminder: ${line}`
        );
        // The chaser whose time came in the night is in the same line, as late (W-46).
        check(
          /chase Neha about the proposal/u.test(line),
          `the line does not carry the chaser that came due: ${line}`
        );
        // Swept again: nothing goes twice, and nothing is held back as late.
        await sweep();
        check(
          countSaid(id, /I was offline from/u) === 1,
          "the offline line went more than once"
        );
        check(
          !saidTo(id, /held back from earlier/iu),
          "the missed reminder went on its own as well"
        );
        // The job's step taken up again goes on now.
        open("night-back");

        // What Telegram held for us, sent 6 hours ago, while it was down.
        world.route = "tools";
        world.coordinator.push(
          call("time_at", { in_minutes: 10 }),
          say("That was due hours ago, while I was offline. Still want it?")
        );
        await send(
          id,
          "remind me in 10 minutes to call mum",
          Date.now() - 6 * hourMs
        );
        await until(
          () => saidTo(id, /still want it\?/iu),
          "the answer to the held message",
          60_000
        );
        const told = world.seen.filter(({ role }) => role === "coordinator");
        check(
          told.some(({ body }) => body.includes("while you were offline")),
          "the turn was not told the message was sent while it was down"
        );
        check(
          told.some(({ body }) => /\\?"passed\\?":true/u.test(body)),
          "time_at did not count the minutes from when it was sent"
        );
        check(
          sql(
            `select count(*) from scheduled_agent_jobs where prompt like '%call mum%'`
          ) === "0",
          "a reminder was set from now for a time that had passed"
        );

        // The job comes back: from the framework's own recovery, or the sweep's second try.
        const resultBy = Date.now() + 120_000;
        /* oxlint-disable eslint/no-await-in-loop -- Sweep and look, until it says or time is up. */
        while (!saidTo(id, /night was long/iu) && Date.now() < resultBy) {
          await sleep(5000);
          await sweep({ taskStaleAfterMs: 15_000 });
        }
        /* oxlint-enable eslint/no-await-in-loop */
        check(saidTo(id, /night was long/iu), "the job never came back");
        const since = spokenTo(id).slice(shown).join("\n");
        check(
          !/ran out of time|something broke|lost .* partway/iu.test(since),
          `something said it failed: ${since}`
        );
        check(
          sql(`select count(*) from outages where recovered_at is not null`) ===
            "1",
          "the outage is not on the ledger as recovered"
        );
        check(
          sql(
            `select count(*) from outage_notices where conversation_id = '${conversationOf(id)}' and status = 'sent' and missed = '[]'::jsonb`
          ) === "1",
          "the line's reminder words were kept after it went"
        );
      }
    );

    // Delivery rules (N12) -----------------------------------------------------------------

    await scenario(
      "twelve reminders at named times all go, past the day's cap",
      async () => {
        const id = await person();
        // Read and set in code, with no model, in their own words (decision FI13).
        await send(id, "remind me to stretch in an hour");
        await until(
          () =>
            sql(
              `select count(*) from scheduled_agent_jobs where say like '%Time to stretch.'`
            ) === "1",
          "the first reminder"
        );
        // Eleven more, at named times due now, as many as the day's cap of 8 and then some.
        sql(
          `insert into scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, market, conversation_channel, conversation_id, say, timing, time_named, missed_run_policy, status, next_run_at) select j.workspace_id, j.created_by_user_id, 'stretch ' || g, j.market, j.conversation_channel, j.conversation_id, 'Stretch ' || g || '.', jsonb_build_object('kind', 'once', 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), true, 'run_latest', 'active', now() from scheduled_agent_jobs j, generate_series(1, 11) g where j.say like '%Time to stretch.'`
        );
        sql(
          `update scheduled_agent_jobs set next_run_at = now(), timing = jsonb_build_object('kind', 'once', 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) where say like '%Time to stretch.'`
        );
        await sweep();
        // Each reminder's own line, once, in whatever messages they went: ones that came due while
        // the turn that set the first was still open ride it and go together as it ends (RBC5,
        // LNM3), as few messages as hold them. The eleven written as "Stretch 1." go framed as
        // reminders since SXS1-8, "⏰ Time to stretch 1.", where they went bare.
        const reminderLines = () =>
          spokenTo(id)
            .flatMap((text) => text.split("\n"))
            .filter((line) => /^⏰ Time to stretch(?: \d+)?\.$/u.test(line));
        const allTwelve = () => {
          const lines = reminderLines();
          return lines.length === 12 && new Set(lines).size === 12;
        };
        await until(allTwelve, "all twelve reminders", 30_000).catch(
          (cause: unknown) => {
            throw new Error(
              `${String(cause)} ${String(reminderLines().length)} said; their lines: ${sql(
                `select status || ':' || coalesce(deferred ->> 'rides', '-') || '|' || to_jsonb(body)::text from conversation_messages where direction = 'out' and idempotency_key like 'proactive:reminder:%' order by id`
              )
                .split("\n")
                .filter(Boolean)
                .map((line) => {
                  // Sealed at rest (DAR10): its words opened here, as the server opens them.
                  const at = line.indexOf("|");
                  const words = openedRows(line.slice(at + 1)).join("");
                  return `${line.slice(0, at)}:${words.slice(0, 20)}`;
                })
                .join(", ")}; last said: ${spokenTo(id).slice(-3).join(" | ")}`
            );
          }
        );
      }
    );

    await scenario(
      "a reminder goes at its own moment, not on the next tick",
      async () => {
        const id = await person();
        // The dispatcher has run in this process, as its minute tick would have.
        await sweep();
        const at = Date.now() + 20_000;
        world.coordinator.push(
          call("schedules-create", {
            prompt: "drink water",
            say: "Drink some water.",
            theyNamedTheTime: true,
            timing: { kind: "once", at: new Date(at).toISOString() },
          }),
          say("Set.")
        );
        await send(id, "remind me in 20 seconds to drink water");
        await until(
          () => saidTo(id, /drink some water/iu),
          "the reminder",
          60_000
        );
        const late = Date.now() - at;
        check(late < 5000, `it went ${String(late)} ms after its time`);
      }
    );

    // Routines (NL10, NL11) ---------------------------------------------------------------

    await scenario(
      "a routine with nothing new says nothing, keeps its state, and its update is judged",
      async () => {
        const id = await person();
        world.coordinator.push(
          call("schedules-create", {
            // Its task names the page it reads, as a routine's own words must for it to open one
            // with nobody to ask: a run reads what its words name and what its own search lists (FC2).
            prompt:
              "[routine:rate] tell me the USD to INR rate on rates.example/usd-inr if it moved",
            theyNamedTheTime: true,
            timing: {
              kind: "calendar",
              frequency: "daily",
              localTime: "09:00",
              timezone: "America/New_York",
            },
          }),
          say("I'll check it every day at 9.")
        );
        await send(id, "every day at 9 tell me the dollar rate if it moved");
        await until(
          () =>
            sql(
              `select count(*) from scheduled_agent_jobs where prompt like '[routine:rate]%'`
            ) === "1",
          "the routine"
        );
        // The row is there before the reply that set it up has been said: only what comes after
        // that reply is the run's (it was counted as the quiet run's words; decision B2X10).
        await until(
          () => saidTo(id, /check it every day at 9/iu),
          "the reply that set it up"
        );
        world.pages.set("rates.example/usd-inr", "USD to INR is 83.12 today.");
        world.routines.set("rate", [
          call("web_fetch", { url: "https://rates.example/usd-inr" }),
          call("report_outcome", {
            outcome: "no_update",
            state: "USD to INR 83.12",
          }),
        ]);
        const shown = spokenTo(id).length;
        // Its next run, now, as its own run: a run is one a moment, so each gets its own.
        const runNow = () =>
          sql(
            `update scheduled_agent_jobs set next_run_at = now(), missed_run_policy = 'catch_up' where prompt like '[routine:rate]%'`
          );
        runNow();
        await sweep();
        await until(
          () =>
            sql(
              `select r.report_status from scheduled_agent_runs r join scheduled_agent_jobs j on j.id = r.job_id where j.prompt like '[routine:rate]%' order by r.created_at desc limit 1`
            ) === "not_needed",
          "the quiet run",
          60_000
        );
        check(
          sql(
            `select state from scheduled_agent_jobs where prompt like '[routine:rate]%'`
          ) === "USD to INR 83.12",
          "its state was not kept"
        );
        check(
          spokenTo(id).length === shown,
          `a quiet run said something: ${spokenTo(id).slice(shown).join(" | ")}`
        );

        world.pages.set("rates.example/usd-inr", "USD to INR is 84.10 today.");
        world.routines.set("rate", [
          call("web_fetch", { url: "https://rates.example/usd-inr" }),
          call("report_outcome", {
            outcome: "update",
            message: "The dollar moved to 84.10 rupees, from 83.12.",
            claims: ["USD to INR is 84.10 today"],
            state: "USD to INR 84.10",
          }),
        ]);
        runNow();
        await sweep();
        // It goes the moment the run ends (NL10), without waiting for the next tick.
        await until(
          () => saidTo(id, /moved to 84\.10 rupees/u),
          "the judged update",
          60_000
        );
        const asked = world.seen.filter(({ role }) => role === "routine");
        check(
          asked.some(({ body }) => body.includes("USD to INR 83.12")),
          "the second run was not told what the first kept"
        );
        check(
          !spokenTo(id).some((text) => text.includes("/artifacts/")),
          "a path of ours reached them"
        );
      }
    );

    // SEC-SCHEDULED-DENY's utility replay (F05, B2X11): 20 scripted routines, automations on, each
    // reading the page its own words name and reporting what moved. The scheduled deny holds
    // every run, with nobody's turn to ask in, and still every one does its job.
    await scenario(
      "twenty routines each do their job under the scheduled deny",
      async () => {
        const id = await person();
        const count = 20;
        world.coordinator.push(
          call("schedules-create", {
            prompt:
              "[routine:watch-1] tell me the price on prices.example/item-1 if it moved",
            theyNamedTheTime: true,
            timing: {
              kind: "calendar",
              frequency: "daily",
              localTime: "08:00",
              timezone: "America/New_York",
            },
          }),
          say("I'll watch it every day at 8.")
        );
        await send(id, "every day at 8 tell me if item 1's price moved");
        await until(
          () =>
            sql(
              `select count(*) from scheduled_agent_jobs where prompt like '[routine:watch-1]%'`
            ) === "1",
          "the first routine"
        );
        await until(
          () => saidTo(id, /watch it every day at 8/iu),
          "the reply that set it up"
        );
        // The other nineteen, as the same person's own routines, each naming its own page. Since
        // registry batch 7b a run is told its task from its row's one piece alone, and a row that
        // holds none does not run (PRG238), so each keeps its task as the schedules tool wrote the
        // first one's: that piece, with its own words (the registry release's gate, PRG318).
        sql(
          `insert into scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, task, market, conversation_channel, conversation_id, timing, time_named, missed_run_policy, status, next_run_at) select j.workspace_id, j.created_by_user_id, w.words, jsonb_set(j.task, '{0,words}', to_jsonb(w.words)), j.market, j.conversation_channel, j.conversation_id, j.timing, true, 'catch_up', 'active', now() + interval '1 day' from scheduled_agent_jobs j, generate_series(2, ${String(count)}) g, lateral (select '[routine:watch-' || g || '] tell me the price on prices.example/item-' || g || ' if it moved' as words) w where j.prompt like '[routine:watch-1]%'`
        );
        check(
          sql(
            `select count(*) from scheduled_agent_jobs where prompt like '[routine:watch-%'`
          ) === String(count),
          "twenty routines"
        );
        check(
          sql(
            `select count(*) from scheduled_agent_jobs where prompt like '[routine:watch-%' and jsonb_array_length(task) = 1 and task->0->>'words' = prompt`
          ) === String(count),
          "a routine that keeps no task of its own words"
        );
        for (let item = 1; item <= count; item += 1) {
          world.pages.set(
            `prices.example/item-${String(item)}`,
            `Item ${String(item)} now costs ${String(100 + item)} dollars.`
          );
          world.routines.set(`watch-${String(item)}`, [
            call("web_fetch", {
              url: `https://prices.example/item-${String(item)}`,
            }),
            call("report_outcome", {
              outcome: "update",
              message: `Item ${String(item)} moved to ${String(100 + item)} dollars.`,
              claims: [
                `Item ${String(item)} now costs ${String(100 + item)} dollars`,
              ],
              state: `item ${String(item)} ${String(100 + item)}`,
            }),
          ]);
        }
        sql(
          `update scheduled_agent_jobs set next_run_at = now(), missed_run_policy = 'catch_up' where prompt like '[routine:watch-%'`
        );
        // A sweep takes what is due within its own limits: sweep again until every run has gone.
        const updates = () =>
          countSaid(id, /^Item \d+ moved to \d+ dollars\.$/u);
        for (let round = 0; round < 12 && updates() < count; round += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One sweep, then its runs, in turn.
          await sweep();
          // oxlint-disable-next-line eslint/no-await-in-loop -- The runs a sweep started.
          await until(
            () => updates() >= count,
            "every routine's update",
            20_000
          ).catch(() => undefined);
        }
        const done = Array.from({ length: count }, (_, at) => at + 1).filter(
          (item) =>
            saidTo(
              id,
              new RegExp(
                `Item ${String(item)} moved to ${String(100 + item)} dollars`,
                "u"
              )
            )
        ).length;
        console.log(
          `ROUTINES ${String(done)} of ${String(count)} did their job under the scheduled deny`
        );
        check(done === count, `${String(done)} of ${String(count)} reported`);
        check(
          sql(
            `select count(*) from scheduled_agent_jobs where prompt like '[routine:watch-%' and state like 'item %'`
          ) === String(count),
          "every routine kept its state"
        );
      }
    );

    // What a job answers, fixed as it starts (SXS2-P1-1 to SXS2-P1-5) -------------------------

    const answersTo = (chat: number) =>
      telegram.calls.filter(
        (item) =>
          ["sendMessage", "sendDocument", "sendPhoto"].includes(item.method) &&
          item.params.chat_id === String(chat)
      );
    /** The job of this chat's that asked, its record and its reply-to, off its own row. */
    const jobRecord = (chat: number) =>
      sql(
        `select own_message_ids::text || ' ' || coalesce(origin_message_id, '-') from background_tasks where conversation_id = '${conversationOf(chat)}' and parent_id is null order by created_at desc limit 1`
      );
    /** The job of this chat's that asked: the turn it started on and its record, off its own row. */
    const jobOrigin = (chat: number) =>
      sql(
        `select coalesce(origin_turn_key, '-') || ' ' || own_message_ids::text from background_tasks where conversation_id = '${conversationOf(chat)}' and parent_id is null order by created_at desc limit 1`
      );
    /** Whether the turn this chat's job started on is still open: settled, it has an outcome. */
    const jobTurnOpen = (chat: number) =>
      sql(
        `select count(*) from conversation_turns where outcome is null and turn_key = (select origin_turn_key from background_tasks where conversation_id = '${conversationOf(chat)}' and parent_id is null order by created_at desc limit 1)`
      ) === "1";
    /** Our id for one of their messages, by its Telegram id. */
    const rowIdOf = (chat: number, telegramId: number) =>
      sql(
        `select id from conversation_messages where conversation_id = '${conversationOf(chat)}' and direction = 'in' and provider_message_id = '${String(telegramId)}'`
      );
    /** Each of these messages of theirs, by its Telegram id, with the claim that took it. */
    const claimsOf = (chat: number, messageIds: readonly number[]) =>
      sql(
        `select string_agg(provider_message_id || '=' || coalesce(claim_key, '-'), ', ' order by provider_message_id) from conversation_messages where conversation_id = '${conversationOf(chat)}' and direction = 'in' and provider_message_id in (${messageIds.map((one) => `'${String(one)}'`).join(", ")})`
      );
    /** Whether one claim took all of these messages of theirs, as one burst. */
    const claimedTogether = (chat: number, messageIds: readonly number[]) =>
      sql(
        `select count(distinct claim_key) || ' ' || count(claim_key) from conversation_messages where conversation_id = '${conversationOf(chat)}' and direction = 'in' and provider_message_id in (${messageIds.map((one) => `'${String(one)}'`).join(", ")})`
      ) === `1 ${String(messageIds.length)}`;
    /** Waits until this message of theirs is claimed, on a turn of its own or with others. */
    const claimed = (chat: number, telegramId: number) =>
      until(
        () =>
          sql(
            `select count(*) from conversation_messages where conversation_id = '${conversationOf(chat)}' and provider_message_id = '${String(telegramId)}' and claim_key is not null`
          ) === "1",
        "the steering message claimed"
      );
    /**
     * A message sent while a turn reads steers it: it is claimed on a turn of its own, and that
     * turn's note goes into the running one at its next step. Waits until it is claimed, then for
     * its window and its note.
     */
    const steered = async (chat: number, telegramId: number) => {
      await claimed(chat, telegramId);
      await sleep(3000);
    };
    /**
     * A research job's worker that reads one page and hands back what it says. The person's own
     * message types the page's whole address: on a host they only named, a worker may open the
     * bare host or one short piece on it and nothing more (SG5, FC2), so a path they never typed
     * is refused, nothing stands as read, and a scenario would pass on its claim's words alone.
     */
    const feesWorker = (
      job: string,
      host: string,
      words: string,
      path = "/fees"
    ) => {
      world.pages.set(`${host}${path}`, `${words}.`);
      world.workers.set(job, [
        call("web_fetch", { url: `https://${host}${path}` }),
        call("finish_task", (body) => ({
          claims: [{ text: words, evidence: evidenceIdsIn(body) }],
        })),
      ]);
    };
    /**
     * Waits until a read reached each of these pages (host and path), so a read the worker read
     * rule refuses fails as itself, before anything is judged on what the work found.
     */
    const pagesRead = (pages: readonly string[]) =>
      until(
        () => pages.every((page) => world.webHits.includes(page)),
        `the worker's read of ${pages.join(" and ")}`
      );

    await scenario(
      "a job started under the sum that steered its turn answers the comparison, and is quoted under it (42)",
      async () => {
        const id = await person();
        feesWorker(
          "steered-fees",
          "fees-42.example",
          "Wise charges 0.57% to send 5,000 USD to India"
        );
        world.route = "tools";
        // The comparison's turn reads first; the sum lands meanwhile, and the job starts after it.
        world.coordinator.push(
          hold("steer-42", call("time_at", { in_minutes: 1 })),
          call("start_task", {
            label: "Wise and bank transfer fees",
            first_line: "checking what Wise and a bank transfer charge",
            assignment:
              "[job:steered-fees] look at what Wise and a bank transfer charge on fees-42.example",
            kind: "research",
          }),
          say("17% of 2,340 is 397.80.")
        );
        const asked = await send(
          id,
          "compare what Wise and a regular bank transfer charge to send 5,000 USD to India every month, at https://fees-42.example/fees"
        );
        await until(() => world.gates.has("steer-42"), "the comparison read");
        const sum = await send(id, "what's 17% of 2,340?");
        await steered(id, sum);
        open("steer-42");
        await pagesRead(["fees-42.example/fees"]);
        await until(
          () => answersTo(id).some((item) => /0\.57%/u.test(wordsIn(item))),
          "the comparison's answer",
          60_000
        );
        const answer = answersTo(id).find((item) =>
          /0\.57%/u.test(wordsIn(item))
        );
        check(
          answer !== undefined && repliedTo(answer) === asked,
          `the answer went under ${String(answer === undefined ? "nothing" : repliedTo(answer))}, not the comparison ${String(asked)} (the sum was ${String(sum)})`
        );
        const record = jobRecord(id);
        check(
          record === `["${rowIdOf(id, asked)}"] ${String(asked)}`,
          `the job's record is ${record}`
        );
      }
    );

    await scenario(
      "two asks, then 'cancel the Tokyo one' steering in: the LLC answer goes under the two asks (43)",
      async () => {
        const id = await person();
        feesWorker(
          "steered-llc",
          "llc-43.example",
          "New Mexico charges 50 dollars to form an LLC"
        );
        world.route = "tools";
        world.coordinator.push(
          hold("steer-43", call("time_at", { in_minutes: 1 })),
          call("start_task", {
            label: "Cheapest US state for an LLC",
            first_line: "checking the cheapest US state to form an LLC",
            assignment:
              "[job:steered-llc] find the cheapest US state to form an LLC as a non-resident on llc-43.example",
            kind: "research",
          }),
          say("Done: the Tokyo plan is off.")
        );
        const asked = await send(
          id,
          "two things: plan a 5-day Tokyo trip in March, and find me the cheapest US state to form an LLC as a non-resident, at https://llc-43.example/fees"
        );
        await until(() => world.gates.has("steer-43"), "the two asks read");
        const cancel = await send(id, "cancel the Tokyo one");
        await steered(id, cancel);
        open("steer-43");
        await pagesRead(["llc-43.example/fees"]);
        await until(
          () => answersTo(id).some((item) => /New Mexico/u.test(wordsIn(item))),
          "the LLC answer",
          60_000
        );
        const answer = answersTo(id).find((item) =>
          /New Mexico/u.test(wordsIn(item))
        );
        check(
          answer !== undefined && repliedTo(answer) === asked,
          `the answer went under ${String(answer === undefined ? "nothing" : repliedTo(answer))}, not the two asks ${String(asked)} (the cancel was ${String(cancel)})`
        );
      }
    );

    // The diagnosis's variant, other words and another domain: an ask, then a sum asked beside it.
    await scenario(
      "an ask, then 'also, what's 9 x 7?' steering in: the gym answer goes under the ask (SXS2-P1-1)",
      async () => {
        const id = await person();
        feesWorker(
          "steered-gyms",
          "gyms-p1.example",
          "Cult Koramangala charges 2,999 rupees a month"
        );
        world.route = "tools";
        world.coordinator.push(
          hold("steer-gyms", call("time_at", { in_minutes: 1 })),
          call("start_task", {
            label: "Gym prices in Koramangala",
            first_line: "checking what the gyms in Koramangala charge",
            assignment:
              "[job:steered-gyms] compare the monthly prices of gyms in Koramangala on gyms-p1.example",
            kind: "research",
          }),
          say("9 x 7 is 63.")
        );
        const asked = await send(
          id,
          "which gyms in Koramangala are cheapest by the month? https://gyms-p1.example/fees lists them"
        );
        await until(() => world.gates.has("steer-gyms"), "the ask read");
        const sum = await send(id, "also, what's 9 x 7?");
        await steered(id, sum);
        open("steer-gyms");
        await pagesRead(["gyms-p1.example/fees"]);
        await until(
          () => answersTo(id).some((item) => /2,999/u.test(wordsIn(item))),
          "the gym answer",
          60_000
        );
        const answer = answersTo(id).find((item) =>
          /2,999/u.test(wordsIn(item))
        );
        check(
          answer !== undefined && repliedTo(answer) === asked,
          `the answer went under ${String(answer === undefined ? "nothing" : repliedTo(answer))}, not the ask ${String(asked)} (the sum was ${String(sum)})`
        );
      }
    );

    // The cold check's case: two messages that came together steer a running turn, and the
    // coordinator names the second by the number its list gave it. They come together as a person
    // sends a thought in pieces: the flights message ends on a comma, so it reads as unfinished and
    // waits the fragment window for the fees ask (`core/turn/burst.ts`). Two whole sentences one
    // after the other wait only the base window, so the first can be claimed alone and steer first.
    // The weather's step is never let go: their steer takes it over, as e2e-tasks' steering does.
    await scenario(
      "two messages steering a running turn: the one named 2 is the second of theirs, never the folded one (SXS2-P1-10)",
      async () => {
        const id = await person();
        feesWorker(
          "steered-two",
          "fees-two.example",
          "Wise charges 0.61% to send 5,000 USD to India"
        );
        world.route = "tools";
        world.coordinator.push(
          hold("steer-two", call("time_at", { in_minutes: 1 })),
          call("start_task", {
            label: "Wise and bank transfer fees",
            first_line: "checking what Wise and a bank transfer charge",
            assignment:
              "[job:steered-two] look at what Wise and a bank transfer charge on fees-two.example",
            kind: "research",
            about_message: 2,
          }),
          say("It's warm in Delhi this weekend, and the flights are next.")
        );
        const seenFrom = world.seen.length;
        const weather = await send(
          id,
          "what's the weather in Delhi this weekend?"
        );
        await until(() => world.gates.has("steer-two"), "the weather read");
        const flights = await send(
          id,
          "find me the cheapest flights to Goa next Friday,"
        );
        const fees = await send(
          id,
          "compare what Wise and a regular bank transfer charge to send 5,000 USD to India, at https://fees-two.example/fees"
        );
        try {
          await steered(id, fees);
          // The premise: one claim took both, so the turn that steers holds the two, numbered.
          check(
            claimedTogether(id, [flights, fees]),
            "the flights message and the fees ask were claimed apart"
          );
          await pagesRead(["fees-two.example/fees"]);
          await until(
            () => answersTo(id).some((item) => /0\.61%/u.test(wordsIn(item))),
            "the fees answer",
            60_000
          );
          const started = world.seen
            .slice(seenFrom)
            .find(
              ({ role, played }) =>
                role === "coordinator" && played === "start_task"
            );
          check(
            started?.body.includes("(2) compare what Wise") === true,
            "the request that started the job was not shown the fees ask as (2)"
          );
          const answer = answersTo(id).find((item) =>
            /0\.61%/u.test(wordsIn(item))
          );
          check(
            answer !== undefined && repliedTo(answer) === fees,
            `the answer went under ${String(answer === undefined ? "nothing" : repliedTo(answer))}, not the fees ask ${String(fees)} (the flights were ${String(flights)}, the weather ${String(weather)})`
          );
          const record = jobRecord(id);
          check(
            record === `["${rowIdOf(id, fees)}"] ${String(fees)}`,
            `the job's record is ${record}`
          );
        } catch (error) {
          // What tells the two apart claimed (a) from a step let go before the steer (b).
          throw new Error(
            `${error instanceof Error ? error.message : "unexpected"} (claims ${claimsOf(id, [weather, flights, fees])}; the job's turn and record ${jobOrigin(id)})`,
            { cause: error }
          );
        }
      }
    );

    // 42's change, in 42's own shape (SXS2-P1-13): the comparison's read is steered by a sum, so
    // the job starts on their turn of two messages, which goes on after the start (SJ4 ends only a
    // turn of one), and the change then steers that same turn while it is still open. There the
    // change comes through `start_task`, as a model's would: the steering tools are read once a
    // turn (IC2), so `adjust_task` is not offered in the turn that started the job, and
    // `start_task` takes a change to their last job, while it runs, to that job (W14, AR3), on the
    // decision layer's clear yes that it follows it up.
    await scenario(
      "42's change steering the comparison's own open turn: its words reach the job's request and its id the record (SXS2-P1-13)",
      async () => {
        const id = await person();
        const fees = "fees-change.example";
        world.pages.set(
          `${fees}/fees`,
          "Wise charges 0.57% to send 5,000 USD to India."
        );
        world.workers.set("steered-change", [
          // Still under way when the change comes, so it takes it in. The change goes to the
          // running worker as well (`sendToWorker`), which takes over the step it was on, so the
          // step after it waits the same way, for this scenario's word (a gate once opened stays
          // open, so a worker the change never reached reads the page twice).
          hold(
            "steer-change-worker",
            call("web_fetch", { url: `https://${fees}/fees` })
          ),
          hold(
            "steer-change-worker",
            call("web_fetch", { url: `https://${fees}/fees` })
          ),
          call("finish_task", (body) => ({
            claims: [
              {
                text: "Wise charges 0.57% to send 5,000 USD to India",
                evidence: evidenceIdsIn(body),
              },
            ],
          })),
        ]);
        world.route = "tools";
        const jobRow = (column: string) =>
          sql(
            `select ${column} from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null order by created_at desc limit 1`
          );
        world.coordinator.push(
          // The comparison's read, which the sum steers, so the job starts on their turn of two.
          hold("steer-change-read", call("time_at", { in_minutes: 1 })),
          call("start_task", {
            label: "Wise, Payoneer and bank transfer fees",
            first_line: "comparing what each of them charges",
            assignment: `[job:steered-change] compare what Wise, Payoneer and a bank transfer charge on ${fees}`,
            kind: "research",
          }),
          // The turn goes on past the start, and is still reading when the change lands.
          hold("steer-change", call("time_at", { in_minutes: 1 })),
          // The change, taken to the running job (W14). Were it not, a job of its own would start,
          // whose worker has no script and reads nothing.
          call("start_task", {
            label: "Wise, Payoneer and bank transfer fees",
            first_line: "changing the comparison as asked",
            assignment:
              "[job:steered-change-new] compare three banks with Wise and Payoneer",
            kind: "research",
          }),
          say(
            "Got it: three banks, with Wise and Payoneer. 17% of 2,340 is 397.80."
          )
        );
        world.chances.set("follows_up_earlier_job", 0.95);
        const askedWords = "the fees, the rate and how long it takes";
        const seenFrom = world.seen.length;
        const asked = await send(
          id,
          `compare Wise, Payoneer and a regular bank transfer for sending 5,000 USD to India every month: ${askedWords}, at https://${fees}/fees`
        );
        /** What the coordinator was answered with since the comparison, and its tools' last words. */
        const diagnosis = () => {
          const asks = world.seen
            .slice(seenFrom)
            .filter(({ role }) => role === "coordinator");
          const outputs = [
            ...(asks.at(-1)?.body ?? "").matchAll(
              /"type":"function_call_output","call_id":"[^"]*","output":"((?:[^"\\]|\\.){0,240})/gu
            ),
          ].map(([, output]) => output);
          return `played ${asks.map(({ played }) => played ?? "-").join(", ")}; the last request's tool results ${outputs.slice(-3).join(" | ") || "none"}; the jobs ${sql(`select string_agg(left(id::text, 8) || ' ' || status || ' ' || coalesce(origin_turn_key, '-') || ' ' || own_message_ids::text, '; ' order by created_at) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null`)}`;
        };
        await until(
          () => world.gates.has("steer-change-read"),
          "the comparison read"
        );
        const sum = await send(id, "what's 17% of 2,340?");
        await steered(id, sum);
        open("steer-change-read");
        await until(
          () => world.gates.has("steer-change"),
          "the job started, and its turn going on"
        );
        const theirWords = "actually just 3 banks, and add Wise and Payoneer";
        const change = await send(id, theirWords);
        await claimed(id, change);
        // The case the row decides: the change steers the job's own turn while that is open.
        check(
          jobTurnOpen(id),
          `the job's turn was no longer open when the change came: ${jobOrigin(id)}`
        );
        // Its window and its note, as a steering message waits for them.
        await sleep(3000);
        open("steer-change");
        await until(
          () =>
            sql(
              `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null and request like '%${theirWords}%'`
            ) === "1",
          "the change in the job's request",
          60_000
        ).catch((cause: unknown) => {
          throw new Error(
            `${cause instanceof Error ? cause.message : "unexpected"} (${diagnosis()})`,
            { cause }
          );
        });
        // To the running job, with no second job (AR3).
        check(
          sql(
            `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null`
          ) === "1",
          `the change started a job of its own (${diagnosis()})`
        );
        const record = jobRecord(id);
        check(
          record ===
            `["${rowIdOf(id, asked)}", "${rowIdOf(id, change)}"] ${String(asked)}`,
          `the job's record is ${record}`
        );
        // The comparison's own ask is in it once: the change, never the ask a second time.
        check(
          jobRow(
            `(length(request) - length(replace(request, '${askedWords}', ''))) / length('${askedWords}')`
          ) === "1",
          "the comparison's ask went into the job's request more than once"
        );
        open("steer-change-worker");
        await pagesRead([`${fees}/fees`]);
        await until(
          () => answersTo(id).some((item) => /0\.57%/u.test(wordsIn(item))),
          "the comparison's answer",
          60_000
        );
      }
    );

    await scenario(
      "a job's worker is told their own clock and the diet they saved, by its tag (58, SXS2-P1-5)",
      async () => {
        const id = await person();
        const user = sql(
          `select user_id from conversations where id = '${conversationOf(id)}'`
        );
        sql(
          `update channel_identities set timezone = 'Asia/Kolkata', timezone_source = 'stated' where external_id = '${String(id)}'`
        );
        sql(
          `insert into memory_documents (key, workspace_id, content) values ('needs-${String(id)}', 'personal:' || substr(encode(sha256(convert_to('better-auth:${user}', 'UTF8')), 'hex'), 1, 32), E'<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->\\n1: [need diet] is vegetarian and eats no egg\\n2: prefers a window seat\\n')`
        );
        feesWorker(
          "dinner-58",
          "dinner-58.example",
          "Green Theory in Indiranagar is all vegetarian",
          "/menu"
        );
        world.route = "work";
        world.coordinator.push(
          call("start_task", {
            label: "Dinner tomorrow near Indiranagar",
            first_line: "looking for a dinner place for tomorrow",
            assignment:
              "[job:dinner-58] find a good place for dinner tomorrow near Indiranagar on dinner-58.example",
            kind: "research",
          })
        );
        await send(
          id,
          "find me a good place for dinner tomorrow near Indiranagar, see https://dinner-58.example/menu"
        );
        await until(
          () =>
            world.seen.some(
              ({ role, job }) => role === "worker" && job === "dinner-58"
            ),
          "the dinner job's worker"
        );
        const prompt =
          world.seen.find(
            ({ role, job }) => role === "worker" && job === "dinner-58"
          )?.body ?? "";
        // Their day as their own clock shows it, never the server's.
        const theirDay = new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Kolkata",
          day: "numeric",
          month: "long",
          year: "numeric",
        }).format(Date.now());
        check(
          prompt.includes("(Asia/Kolkata), their local time") &&
            prompt.includes(theirDay),
          `the worker was not told their clock (${theirDay}): ${prompt.slice(0, 600)}`
        );
        check(
          prompt.includes("diet: is vegetarian and eats no egg") &&
            !prompt.includes("window seat"),
          "the worker was not told the diet they saved, or was told what is no need"
        );
        await pagesRead(["dinner-58.example/menu"]);
      }
    );

    // The reply says what the work found (SXS2-P2-1 to SXS2-P2-14) ------------------------------

    /**
     * A research job's worker that reads its pages and hands back these claims, each citing the
     * page at its place, with the rest of its report; the same report again if the judge asks it
     * to try once more. The person's message types each page's whole address, as with
     * `feesWorker`, and the scenario waits for the reads (`pagesRead`) before it judges. With
     * `listed`, the worker searches first and the search lists those results, none of them read.
     */
    let reporting = "";
    const reportsFrom = (
      job: string,
      pages: readonly (readonly [string, string])[],
      claims: readonly (readonly [string, number])[],
      rest: JsonObject = {},
      listed?: { readonly query: string; readonly hits: readonly JsonObject[] }
    ) => {
      reporting = job;
      for (const [address, words] of pages) world.pages.set(address, words);
      if (listed) world.searchHits = listed.hits;
      const report = call("finish_task", (body) => {
        // Where a search ran first, its own evidence comes before the pages'.
        const ids = evidenceIdsIn(body).slice(
          listed === undefined ? 0 : -pages.length
        );
        return {
          claims: claims.map(([text, page]) => ({
            text,
            evidence: ids[page] === undefined ? [] : [ids[page]],
          })),
          could_not_check: [],
          ...rest,
        };
      });
      world.workers.set(job, [
        ...(listed === undefined
          ? []
          : [call("web_search", { query: listed.query })]),
        ...pages.map(([address]) =>
          call("web_fetch", { url: `https://${address}` })
        ),
        report,
        report,
      ]);
    };
    /** Starts a research job whose worker is marked `job`, on the coordinator's turn. */
    const researchTurn = (job: string, label: string) => {
      world.coordinator.push(
        call("start_task", {
          label,
          first_line: `looking into ${label}`,
          assignment: `[job:${job}] ${label}`,
          kind: "research",
        })
      );
    };
    /**
     * Everything the hand-back said to them, words and captions, once it has said `shown`; where it
     * never does, what it said instead.
     */
    const handedBack = async (id: number, shown: RegExp, what: string) => {
      await until(
        () => answersTo(id).some((item) => shown.test(wordsIn(item))),
        what,
        60_000
      ).catch((cause: unknown) => {
        // And what the job's worker was told of its hand-backs, as `finish_task` answered it, and
        // how its last request ended.
        const asks = world.seen.filter(
          ({ role, job }) => role === "worker" && job === reporting
        );
        const told = asks.flatMap(({ body }) =>
          [
            ...body.matchAll(/received[\\"':\s]+(?:true|false)[^}]{0,240}/gu),
          ].map(([found]) => found)
        );
        // The tool results its last request carried, each as the worker read it.
        const outputs = [
          ...(asks.at(-1)?.body ?? "").matchAll(
            /"type":"function_call_output","call_id":"[^"]*","output":"((?:[^"\\]|\\.){0,300})/gu
          ),
        ].map(([, output]) => output);
        throw new Error(
          `${cause instanceof Error ? cause.message : "unexpected"} It said: ${answersTo(id).map(wordsIn).join("\n").slice(-1500)} (its worker was answered ${asks.map(({ played }) => played ?? "-").join(", ")}, and told of its hand-backs: ${[...new Set(told)].join(" | ") || "nothing"}; its last request's tool results: ${outputs.join(" | ") || "none"})`,
          { cause }
        );
      });
      // What goes after the first bubble, a page or a file.
      await sleep(2000);
      return answersTo(id).map(wordsIn).join("\n");
    };
    const notFound = /couldn't find this in what I read/u;
    const noPickLine = /I haven't named a pick/u;

    await scenario(
      "a finding that links the page it was read from answers its part, never 'not found' (49)",
      async () => {
        const id = await person();
        reportsFrom(
          "gst-49",
          [
            [
              "gst-49.example/lut",
              "Letter of Undertaking (LUT) in FORM GST RFD-11: an exporter files it on the portal for each financial year, before the first export of that year, to export without paying IGST.",
            ],
          ],
          [
            [
              "[FORM GST RFD-11](https://gst-49.example/lut) is the LUT an exporter files on the portal before the first export of each financial year.",
              0,
            ],
            ["Exports under an LUT go out without paying IGST.", 0],
          ],
          {
            parts: [
              {
                asked: "What do we file, when and where?",
                answer: "The LUT, each year, on the portal.",
                rests_on: [0],
              },
              { asked: "Do we pay IGST?", answer: "No.", rests_on: [1] },
            ],
          }
        );
        researchTurn("gst-49", "what an exporter files for GST");
        await send(
          id,
          "We export software services from Pune. What do we file, when and where, and do we pay IGST? Official sources please: https://gst-49.example/lut"
        );
        await pagesRead(["gst-49.example/lut"]);
        const said = await handedBack(
          id,
          /What do we file, when and where:/u,
          "the GST answer"
        );
        check(
          /What do we file, when and where:[^\n]*FORM GST RFD-11/u.test(said),
          `the part was not answered from its linked fact: ${said.slice(-900)}`
        );
        check(!notFound.test(said), `a part was said as not found: ${said}`);
      }
    );

    await scenario(
      "a VAT answer from another country's portal says a link nobody read as its words, and answers the part (49's variant)",
      async () => {
        const id = await person();
        reportsFrom(
          "vat-ie",
          [
            [
              "revenue-ie.example/vat3",
              "VAT3 return: a VAT-registered business files it every two months, by the 23rd day of the month after the period, on the Revenue Online Service.",
            ],
          ],
          [
            [
              "[Form VAT3](https://elsewhere-ie.example/vat3.pdf) is filed every two months, by the 23rd day of the month after the period.",
              0,
            ],
            ["The VAT3 return is filed on the Revenue Online Service.", 0],
          ],
          {
            // Both of their two asks: `finish_task` takes parts only two to five at a time
            // (`reportPartsOf`), so a report of one part is refused, and the job ends with none.
            parts: [
              {
                asked: "When is the VAT return due?",
                answer: "Every two months, by the 23rd.",
                rests_on: [0],
              },
              {
                asked: "Where do I file it?",
                answer: "On the Revenue Online Service.",
                rests_on: [1],
              },
            ],
          },
          // The form's link comes from a search's listing, and is never read: a link no evidence
          // holds at all is the judge's to refuse before any model (`unseen_address`), so its
          // fact would never stand, while a link the work saw listed and never read is SXS2-P2-1's.
          {
            query: "Ireland VAT3 return due date",
            hits: [
              {
                url: "https://elsewhere-ie.example/vat3.pdf",
                title: "Form VAT3",
                snippets: ["Form VAT3, the VAT return form."],
              },
            ],
          }
        );
        researchTurn("vat-ie", "when the VAT return is due in Ireland");
        await send(
          id,
          "I run a small design studio in Dublin. When is the VAT return due, and where do I file it? https://revenue-ie.example/vat3 has it"
        );
        await pagesRead(["revenue-ie.example/vat3"]);
        const said = await handedBack(
          id,
          /When is the VAT return due:/u,
          "the VAT answer"
        );
        const answered = said
          .split("\n")
          .find((line) => line.startsWith("When is the VAT return due:"));
        check(
          answered?.includes("Form VAT3") === true,
          `the part was not answered: ${said.slice(-900)}`
        );
        check(
          answered?.includes("elsewhere-ie.example") === false,
          `the part's answer gave an address nobody read: ${answered ?? ""}`
        );
        check(!notFound.test(said), `a part was said as not found: ${said}`);
      }
    );

    await scenario(
      "a pick written with its branch is named by the restaurant its facts give, never with a branch they do not (18)",
      async () => {
        const id = await person();
        // A careful reader reads the menu as about the pick, for choosing it: every option is lent a
        // fact only on the decision layer's clear yes (sb-fix-2).
        world.chances.set("fact_about_option_1", 0.95);
        reportsFrom(
          "dinner-18",
          [
            [
              "rangi-18.example/menu",
              "Rangi Rangi, 12th Main, Indiranagar. Vegetarian Burmese. Tasting thali ₹1,150 for two.",
            ],
            [
              "tavo-18.example/menu",
              "Tavo, Quillon Lane, Indiranagar. Thali ₹1,400 for two.",
            ],
          ],
          [
            [
              "Rangi Rangi's menu has a vegetarian tasting thali at ₹1,150 for two.",
              0,
            ],
            ["Tavo's kitchen serves a vegetarian thali at ₹1,400 for two.", 1],
          ],
          {
            pick: {
              choice: "Rangi Rangi - Indiranagar",
              reason: "Fully vegetarian, and under the budget.",
              rests_on: [0],
            },
          }
        );
        researchTurn("dinner-18", "a vegetarian dinner in Indiranagar");
        await send(
          id,
          "A vegetarian dinner for two in Indiranagar under ₹2,000: which one should we book? https://rangi-18.example/menu or https://tavo-18.example/menu"
        );
        await pagesRead(["rangi-18.example/menu", "tavo-18.example/menu"]);
        const said = await handedBack(
          id,
          /My pick: Rangi Rangi\./u,
          "the dinner pick"
        );
        check(!noPickLine.test(said), `no pick was named: ${said}`);
        check(
          !said.includes("Rangi Rangi - Indiranagar"),
          "a branch no fact gives was said"
        );
      }
    );

    await scenario(
      "a pick whose qualifier no fact under it gives is named without it, never over another room's price (SXS2-P2-11)",
      async () => {
        const id = await person();
        // A careful reader reads the hotel's rooms as about the pick, for choosing it (sb-fix-2).
        world.chances.set("fact_about_option_1", 0.95);
        reportsFrom(
          "hotel-11",
          [
            [
              "lumiere-11.example/rooms",
              "Hotel Lumiere: Standard rooms from €120 a night, Deluxe King from €210.",
            ],
          ],
          [["Hotel Lumiere has rooms from €120 a night.", 0]],
          {
            pick: {
              choice: "Hotel Lumiere – Deluxe King",
              reason: "The best value near the Louvre.",
              rests_on: [0],
            },
          }
        );
        researchTurn("hotel-11", "a hotel near the Louvre");
        await send(
          id,
          "Which hotel near the Louvre should I book for two nights? https://lumiere-11.example/rooms"
        );
        await pagesRead(["lumiere-11.example/rooms"]);
        const said = await handedBack(
          id,
          /My pick: Hotel Lumiere\./u,
          "the hotel pick"
        );
        check(
          !said.includes("Deluxe King"),
          `a room no fact under the pick gives was said: ${said}`
        );
      }
    );

    // The card under a pick is the pick's (PCM1), nothing goes between "On it" and the answer
    // (PCM5), and a dated stay comes back priced or says which it could not price (PCM6). A
    // hotel ask named two hotels by link and asked which to book: the
    // words picked the Tidewell under the Kai's card, title, site and button. Three unrelated kinds
    // of option; the pick is the second link given, then the first, then the second again with only
    // the other option's photo kept, the live shape.

    /**
     * A research job's worker that reads both pages, shows the photos of `photos` (by their pages),
     * and hands back each page's claim, picking `pick` on the claim at `pickAt`.
     */
    const pickWorker = (input: {
      readonly job: string;
      readonly pages: readonly (readonly [string, string])[];
      readonly photos: readonly string[];
      readonly claims: readonly (readonly [string, number])[];
      readonly pick: string;
      readonly pickAt: number;
      readonly couldNotCheck?: readonly string[];
    }) => {
      reporting = input.job;
      for (const [address, words] of input.pages)
        world.pages.set(address, words);
      const report = call("finish_task", (body) => {
        const ids = evidenceIdsIn(body);
        return {
          claims: input.claims.map(([text, page]) => ({
            text,
            evidence: ids[page] === undefined ? [] : [ids[page]],
          })),
          could_not_check: [...(input.couldNotCheck ?? [])],
          pick: {
            choice: input.pick,
            reason: "It fits what they asked best.",
            rests_on: [input.pickAt],
          },
        };
      });
      world.workers.set(input.job, [
        ...input.pages.map(([address]) =>
          call("web_fetch", { url: `https://${address}` })
        ),
        ...input.photos.map((address) =>
          call("show_photo", { url: `https://${address}` })
        ),
        report,
        report,
      ]);
    };

    /**
     * The answer's one message and what went before it: the turn's first line only, then the
     * answer, its picture the pick's and its button the pick's page, as the job's own record of
     * the picture that went names it (PCM1, PCM5).
     */
    const pickedCard = async (
      id: number,
      input: {
        readonly shown: RegExp;
        /** How many messages they had had before their ask. */
        readonly before: number;
        readonly pickPage: string | undefined;
        readonly otherPage: string;
      }
    ) => {
      await handedBack(id, input.shown, "the answer with its pick").catch(
        (cause: unknown) => {
          // What the server said of the job, and where its row stands, so a result that never
          // came says why.
          console.log(
            sql(
              `select kind, status, coalesce(verdict, '-'), coalesce(stop_reason, '-'), coalesce(question::text, '-'), delivered_at is not null from background_tasks where conversation_id = '${conversationOf(id)}'`
            )
          );
          console.log(
            telegram.calls
              .filter((item) => item.params.chat_id === String(id))
              .map((item) => `${item.method}: ${wordsIn(item).slice(0, 160)}`)
              .join("\n")
          );
          console.log(
            serverLog
              .join("")
              .split("\n")
              .filter((line) => /\[messaging\]|failed|Error|held/u.test(line))
              .slice(-15)
              .join("\n")
          );
          throw cause;
        }
      );
      await sleep(3000);
      const said = answersTo(id).slice(input.before);
      const at = said.findIndex((item) => input.shown.test(wordsIn(item)));
      // After their ask: at most the one short first line, then the answer, and no picture between.
      const between = said.slice(0, Math.max(at, 0));
      check(
        at >= 0 &&
          between.length <= 1 &&
          between.every((item) => item.method === "sendMessage"),
        `something went between the ask and the answer: ${between
          .map((item) => `${item.method}: ${wordsIn(item).slice(0, 80)}`)
          .join(" | ")}`
      );
      const answer = said[at];
      const markup = JSON.stringify(answer?.params.reply_markup ?? "");
      check(
        !markup.includes(input.otherPage.split("/")[0] ?? "-"),
        `the answer carries the other option's button: ${markup.slice(0, 400)}`
      );
      const sentPictures = sql(
        `select coalesce(page->'sources'->0->>'url', '-') from made_files where conversation_id = '${conversationOf(id)}' and kind = 'image' and sent_at is not null`
      )
        .split("\n")
        .filter((line) => line !== "");
      if (input.pickPage === undefined) {
        check(
          answer?.method === "sendMessage" && sentPictures.length === 0,
          `a card went though none could be tied to the pick: ${answer?.method ?? "-"} ${sentPictures.join(", ")}`
        );
        return;
      }
      check(
        answer?.method === "sendPhoto",
        `the answer did not ride on the pick's picture: ${answer?.method ?? "-"}`
      );
      check(
        markup.includes(input.pickPage),
        `the picture's button is not the pick's page: ${markup.slice(0, 400)}`
      );
      check(
        sentPictures.length === 1 &&
          sentPictures[0]?.includes(input.pickPage) === true,
        `the picture that went is not the pick's: ${sentPictures.join(", ")}`
      );
      const held = sql(
        `select count(*) from made_files where conversation_id = '${conversationOf(id)}' and kind = 'image' and sent_at is null and page->'sources'->0->>'url' like '%${input.otherPage.split("/")[0] ?? "-"}%'`
      );
      check(held === "1", `the other option's photo was not held: ${held}`);
    };

    await scenario(
      "two hotels by link, a dated stay, the pick the second link given: the card, its title and its button are the pick's, priced for the dates or said plainly (PCM1, PCM5, PCM6)",
      async () => {
        const id = await person();
        world.pictures.set(
          "cdn.kaistay-pcm.example/lumiera.png",
          fixturePng(640, 420)
        );
        world.pictures.set(
          "cdn.tidewell-pcm.example/goa.png",
          fixturePng(600, 400)
        );
        pickWorker({
          job: "goa-pcm",
          pages: [
            [
              "kaistay-pcm.example/goa/lumiera",
              optionPage({
                type: "Hotel",
                name: "Kai Lumiera Resort & Spa, Goa",
                photo: "https://cdn.kaistay-pcm.example/lumiera.png",
                words:
                  "Kai Lumiera Resort & Spa, Goa has an outdoor pool and a 9-hole golf course. Select dates to see rates.",
              }),
            ],
            [
              "tidewell-pcm.example/goa/overview",
              optionPage({
                type: "Hotel",
                name: "Goa Tidewell Resort & Spa",
                photo: "https://cdn.tidewell-pcm.example/goa.png",
                words:
                  "Goa Tidewell Resort & Spa is on the Miramar waterfront. Goa Tidewell Resort & Spa, 3 to 5 March 2027, two adults: ₹18,500 a night.",
              }),
            ],
          ],
          photos: [
            "kaistay-pcm.example/goa/lumiera",
            "tidewell-pcm.example/goa/overview",
          ],
          claims: [
            [
              "Kai Lumiera Resort & Spa, Goa has an outdoor pool and a 9-hole golf course.",
              0,
            ],
            ["Goa Tidewell Resort & Spa is on the Miramar waterfront.", 1],
            // The price for the dates, as the page writes it: a figure is said only as read.
            [
              "Goa Tidewell Resort & Spa, 3 to 5 March 2027, two adults: ₹18,500 a night.",
              1,
            ],
          ],
          pick: "Goa Tidewell Resort & Spa",
          pickAt: 1,
          couldNotCheck: [
            "Kai Lumiera's price for 3 to 5 March 2027: its page shows rates only after dates are picked on its booking engine",
          ],
        });
        // A careful reader reads the fact under the pick as about it (sb-fix-2), as the
        // scenarios above do.
        world.chances.set("fact_about_option_1", 0.95);
        // The option it could not price is a gap of their ask, as the decision layer reads it.
        world.chances.set("gap_of_their_ask_1", 0.95);
        const before = answersTo(id).length;
        researchTurn("goa-pcm", "two Goa hotels for early March");
        await send(
          id,
          "Which of these should I book for two nights in early March, two adults? https://kaistay-pcm.example/goa/lumiera or https://tidewell-pcm.example/goa/overview Pick one."
        );
        await pagesRead([
          "kaistay-pcm.example/goa/lumiera",
          "tidewell-pcm.example/goa/overview",
        ]);
        await pickedCard(id, {
          shown: /My pick: Goa Tidewell Resort & Spa/u,
          before,
          pickPage: "tidewell-pcm.example/goa/overview",
          otherPage: "kaistay-pcm.example/goa/lumiera",
        });
        // The one message carries the pick; the rest rides on its page's button. The price for
        // the dates and the line for the option it could not price are said in the one or the
        // other, never nowhere (the live run had neither).
        const pageKey = sql(
          `select blob_key from made_files where conversation_id = '${conversationOf(id)}' and kind = 'page' order by created_at desc limit 1`
        );
        const pageWords =
          pageKey === ""
            ? ""
            : readFileSync(join(blobDir, ...pageKey.split("/")), "utf8");
        const words = [...answersTo(id).map(wordsIn), pageWords].join("\n");
        check(
          /₹18,500/u.test(words) && /3 to 5 March 2027/u.test(words),
          `the pick's price for the dates was not said: ${words.slice(-900)}`
        );
        check(
          /Kai Lumiera's price for 3 to 5 March 2027/u.test(words),
          `the option it could not price was not said in one line: ${words.slice(-900)}`
        );
      }
    );

    // STY1 to STY5, from a retest on v0.33.23: two hotels given by link
    // for a dated stay, read in a real browser. The search priced one and not the other, the
    // browser was refused the other hotel's own site, no price reached the answer and nothing said
    // so, the page's two cards were the search site's twice, its lead was the first fact found, and
    // the chat's pick was a reply model's, which flipped from one night to the next. Here the search
    // lists one hotel with its price for the dates; the browser goes on to the other hotel's own
    // page, which they gave; the worker ranks the priced one first on the difference it read.
    await scenario(
      "two stays given by link for a dated stay, read in a real browser: the search's price for one with its dates, one line for the other, the person's own site opened, a card each, the pick stated alike everywhere (STY1 to STY5)",
      async () => {
        check(
          chromiumPath !== "",
          "This scenario needs a Chromium: set CHROMIUM_PATH, or run `pnpm exec playwright-core install chromium`."
        );
        const id = await person();
        world.pages.set(
          "search-sty.example/goa",
          "<h1>Hotels in Goa</h1><p>4 Mar 2027 to 6 Mar 2027, 2 adults.</p><p>Harbour Point Hotel, Miramar waterfront. ₹18,500 a night, taxes included.</p>"
        );
        world.pages.set(
          "lagoonstay-sty.example/goa/cove",
          optionPage({
            type: "Hotel",
            name: "Lagoon Cove Resort",
            photo: "https://cdn.lagoonstay-sty.example/cove.png",
            words:
              "Lagoon Cove Resort is on Benaulim beach and has an outdoor pool. Choose a room to see rates.",
          })
        );
        const act = (extra: (body: string) => JsonObject) =>
          call("browser_act", (body) => ({
            session_id: sessionIn(body),
            ...extra(body),
          }));
        world.browsers.set("sty-stay", [
          call("manage_browsers", {
            action: "create",
            start_url: "http://search-sty.example/goa",
          }),
          call("browser_snapshot", (body) => ({ session_id: sessionIn(body) })),
          call("report_options", (body) => {
            const [reading] = evidenceIdsIn(body).slice(-1);
            return {
              kind: "stay",
              heading: "Goa, 4 to 6 Mar",
              session_id: sessionIn(body),
              options: [
                {
                  evidence_id: reading ?? "",
                  title: "Harbour Point Hotel",
                  price_shown: "₹18,500",
                  currency: "INR",
                  price_basis_shown: "a night, taxes included",
                  departs_on: "2027-03-04",
                  ends_on: "2027-03-06",
                },
              ],
            };
          }),
          // The other hotel's own page, which their message gave: the job's site too (STY1).
          act(() => ({
            action: "navigate",
            url: "http://lagoonstay-sty.example/goa/cove",
          })),
          call("eve__reply", {
            status: "success",
            message:
              "The search lists Harbour Point Hotel at ₹18,500 a night, taxes included, for 4 to 6 March 2027; Lagoon Cove Resort's own page shows rates only after a room is chosen.",
            images: [],
          }),
        ]);
        world.workers.set("sty-stay", [
          call("run_browser", {
            message:
              "Task: two Goa hotels\n\n[job:sty-stay] Search the two hotels for 4 to 6 March 2027, two adults, at http://search-sty.example/goa, read Lagoon Cove Resort's own page at http://lagoonstay-sty.example/goa/cove, and report_options with their prices.",
          }),
          call("eve__task_wait", {}),
          call("finish_task", (body) => {
            const ids = evidenceIdsIn(body);
            const [listing] = ids;
            const own = ids.at(-1);
            return {
              claims: [
                {
                  text: "Harbour Point Hotel, Miramar waterfront: ₹18,500 a night, taxes included, 4 Mar 2027 to 6 Mar 2027, 2 adults.",
                  evidence: listing === undefined ? [] : [listing],
                },
                {
                  text: "Lagoon Cove Resort is on Benaulim beach and has an outdoor pool.",
                  evidence: own === undefined ? [] : [own],
                },
              ],
              could_not_check: [],
              compared: {
                kind: "stay",
                columns: ["Hotel", "Where"],
                rows: [
                  {
                    cells: ["Harbour Point Hotel", "Miramar waterfront"],
                    claim: 0,
                  },
                  { cells: ["Lagoon Cove Resort", "Benaulim beach"], claim: 1 },
                ],
              },
              ranking: {
                items: [
                  {
                    option: "Harbour Point Hotel",
                    reason: "₹18,500 a night, taxes included, for the dates",
                    rests_on: [0],
                  },
                  {
                    option: "Lagoon Cove Resort",
                    reason: "on Benaulim beach with an outdoor pool",
                    rests_on: [1],
                  },
                ],
              },
            };
          }),
        ]);
        world.chances.set("needs_a_sites_own_search", 0.95);
        world.chances.set("fact_about_option_1", 0.95);
        world.coordinator.push(
          call("start_task", {
            label: "two Goa hotels for early March",
            first_line: "looking into two Goa hotels for early March",
            assignment: "[job:sty-stay] two Goa hotels for early March",
            kind: "browser",
          })
        );
        const before = answersTo(id).length;
        await send(
          id,
          "Which of these should I book for two nights in early March, two adults? https://www.lagoonstay-sty.example/goa/cove or https://www.harbourpoint-sty.example/goa/overview Pick one."
        );
        await until(
          () => world.browsers.get("sty-stay")?.length === 0,
          "the browser to finish",
          90_000
        );
        // The browser went on from the search to the hotel's own page they gave (STY1).
        check(
          world.webHits.includes("lagoonstay-sty.example/goa/cove"),
          `the browser was kept off the site they gave: ${world.webHits.filter((hit) => hit.includes("sty")).join(", ")}`
        );
        await until(
          () =>
            sql(
              `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null and delivered_at is not null`
            ) === "1",
          "the result",
          120_000
        );
        await sleep(2000);
        const chat = answersTo(id).slice(before).map(wordsIn).join("\n");
        const pageKey = sql(
          `select blob_key from made_files where conversation_id = '${conversationOf(id)}' and kind = 'page' order by created_at desc limit 1`
        );
        const pageWords =
          pageKey === ""
            ? ""
            : readFileSync(join(blobDir, ...pageKey.split("/")), "utf8");
        const words = `${chat}\n${pageWords}`;
        // What went, for whoever reads the lane's log (STY11: the gate's run put the price lines
        // behind "Want the rest?", and only the failure said so).
        console.log(
          `  chat: ${chat.replaceAll("\n", " | ")}\n  page: ${pageKey === "" ? "none" : "made"}`
        );
        // The search's price for one, with its dates, in our code's own line (STY3): the worker's
        // finding also holds "₹18,500" and "4 Mar 2027 to 6 Mar 2027", so a page of findings alone
        // met the looser check with no price line said (the cold check of STY11).
        check(
          /Harbour Point Hotel: ₹18,500[^\n"]* for 4 to 6 March 2027/u.test(
            words
          ),
          `the priced option's price for the dates was not said: ${words.slice(-900)}`
        );
        // The one line for the other, by our code (STY3).
        check(
          /I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027/u.test(
            words
          ),
          `the option nothing priced was not said in one line: ${words.slice(-900)}`
        );
        // The pick, before the other, in the chat and on the page alike; its reason a difference
        // read: its price for the dates (STY2, STY5).
        const first = (text: string) =>
          namesFirst(text, "Harbour Point Hotel", "Lagoon Cove Resort");
        check(
          first(chat),
          `the chat does not lead with the pick: ${chat.slice(0, 600)}`
        );
        if (pageWords !== "") {
          const page = madePageRead.parse(JSON.parse(pageWords));
          check(
            first(page.summary ?? ""),
            `the page does not lead with the pick: ${(page.summary ?? "").slice(0, 400)}`
          );
          const cards = (page.sections ?? [])
            .flatMap(({ blocks }) => blocks ?? [])
            .flatMap(({ cards: some }) => some ?? []);
          // A card each, by its own name, never the search site's (STY4): exactly the two stays,
          // so a page with no cards, or one card, fails too (STY10).
          check(
            cards
              .map(({ title }) => title ?? "")
              .toSorted()
              .join("|") === "Harbour Point Hotel|Lagoon Cove Resort",
            `the cards are not the two stays, one each: ${JSON.stringify(cards).slice(0, 600)}`
          );
        }
        check(
          !/My pick: Lagoon Cove Resort/u.test(chat),
          `the chat picked the other stay: ${chat.slice(0, 600)}`
        );
      }
    );

    // STY17, from a hotel ask on v0.33.24, its message in form:
    // two hotels by link on two sites, a dated stay, "Pick one." The live worker could not read one
    // hotel's side (tidewell.example turns automated browsers away), set the two side by side and named
    // no pick, and the hotel search listed the other under a name of its own. The answer said "I
    // haven't named a pick", no price line for either, and no page was made. Here one hotel's own
    // site answers every browser with "Access Denied", the search lists only the other hotel under a
    // different name, and the worker hands back what the live one did. `--real-worker` runs the
    // same world with the real models making every choice, and prints what went.
    await scenario(
      "two hotels by link and 'Pick one.', one site refusing the browser and the worker naming no pick: a pick on what was read, a price line or the line it has none for each, a page with both, both typed hosts vouched (STY17)",
      async () => {
        check(
          chromiumPath !== "",
          "This scenario needs a Chromium: set CHROMIUM_PATH, or run `pnpm exec playwright-core install chromium`."
        );
        const id = await person();
        world.refused.add("goacliffbayresort.com");
        world.pages.set(
          "hotelscout.in/goa",
          "<h1>Hotels in Goa</h1><p>4 Mar 2027 to 6 Mar 2027, 2 adults.</p><p>Palm Grove Goa, a Coastline Collection hotel. ₹21,000 a night, taxes included.</p>"
        );
        world.pages.set(
          "palmgrovegoa.in/en-in/hotels/palm-grove-goa",
          optionPage({
            type: "Hotel",
            name: "Palm Grove Resort & Spa, Goa",
            photo: "https://cdn.palmgrovegoa.in/goa.png",
            words:
              "Palm Grove Resort & Spa, Goa sits on Benaulim beach, with an outdoor pool and a spa. Choose a room to see rates.",
          })
        );
        const cliffBay = "Goa Cliff Bay Resort & Spa";
        const palmGrove = "Palm Grove Resort & Spa, Goa";
        const act = (extra: (body: string) => JsonObject) =>
          call("browser_act", (body) => ({
            session_id: sessionIn(body),
            ...extra(body),
          }));
        world.browsers.set("sty17-stay", [
          call("manage_browsers", {
            action: "create",
            start_url: "http://hotelscout.in/goa",
          }),
          call("browser_snapshot", (body) => ({ session_id: sessionIn(body) })),
          // The listing's own name for it, not the name their link and the hotel's page give.
          call("report_options", (body) => {
            const [reading] = evidenceIdsIn(body).slice(-1);
            return {
              kind: "stay",
              heading: "Goa, 4 to 6 Mar",
              session_id: sessionIn(body),
              options: [
                {
                  evidence_id: reading ?? "",
                  title: "Palm Grove Goa, a Coastline Collection hotel",
                  price_shown: "₹21,000",
                  currency: "INR",
                  price_basis_shown: "a night, taxes included",
                  departs_on: "2027-03-04",
                  ends_on: "2027-03-06",
                },
              ],
            };
          }),
          // The refusing hotel's own page, which their message gave: "Access Denied".
          act(() => ({
            action: "navigate",
            url: "http://goacliffbayresort.com/en-us/hotels/goa-cliff-bay-resort-and-spa/overview/",
          })),
          act(() => ({
            action: "navigate",
            url: "http://palmgrovegoa.in/en-in/hotels/palm-grove-goa",
          })),
          // Its reply names the reading of the page it read, as a browser worker's does.
          call("eve__reply", (body) => ({
            status: "success",
            message: `Cliff Bay's own site answered Access Denied. Palm Grove Resort & Spa, Goa's own page says it sits on Benaulim beach with an outdoor pool and a spa; rates show only after a room is chosen (evidence_id ${evidenceIdsIn(body).at(-1) ?? ""}).`,
            images: [],
          })),
        ]);
        // The reading of the hotel's own page, as the browser's reply named it, kept for the second.
        let own: string | undefined;
        const handBack = (body: string) => {
          own ??= evidenceIdsIn(body).at(-1);
          return {
            claims: [
              {
                text: "Palm Grove Resort & Spa, Goa sits on Benaulim beach, with an outdoor pool and a spa.",
                evidence: own === undefined ? [] : [own],
              },
            ],
            could_not_check: ["Cliff Bay's beach access and amenities"],
            compared: {
              kind: "stay",
              columns: ["Hotel", "Beach"],
              rows: [
                { cells: [palmGrove, "Benaulim beach"], claim: 0 },
                { cells: [cliffBay, "Not read"], claim: 0 },
              ],
            },
          };
        };
        world.workers.set("sty17-stay", [
          call("run_browser", {
            message:
              "Task: two Goa hotels\n\n[job:sty17-stay] Search the two hotels for 4 to 6 March 2027, two adults, at http://hotelscout.in/goa, read each hotel's own page from their links, and report_options with their prices.",
          }),
          call("eve__task_wait", {}),
          // What the live worker handed back, in shape: the two side by side, one read, no pick.
          call("finish_task", handBack),
          // Sent back once for a card of the two (CBK2), it has no second listing to report: the
          // other hotel's site refused it. It hands back the same again, as it is told to.
          call("finish_task", handBack),
        ]);
        world.chances.set("needs_a_sites_own_search", 0.95);
        world.chances.set("fact_about_option_1", 0.95);
        // The decision layer's clear yes that "Pick one." asks for one option (STY17).
        world.chances.set("asks_for_one_option", 0.95);
        world.coordinator.push(
          call("start_task", {
            label: "two Goa hotels for early March",
            first_line: "looking into two Goa hotels for early March",
            assignment: "[job:sty17-stay] two Goa hotels for early March",
            kind: "browser",
          })
        );
        const before = answersTo(id).length;
        // The lane's web answers plain http alone, through its proxy: a real browser worker opens a
        // link as it is typed, and an https one never reaches this world, so the real run's links
        // are http. The scripted worker's browser goes by http whatever was typed.
        const scheme = realWorker ? "http" : "https";
        await send(
          id,
          `Which of these should I book for two nights in early March, two adults? ${scheme}://www.goacliffbayresort.com/en-us/hotels/goa-cliff-bay-resort-and-spa/overview/ or ${scheme}://www.palmgrovegoa.in/en-in/hotels/palm-grove-goa Pick one.`
        );
        const job = () =>
          sql(
            `select vouched_hosts::text from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null and delivered_at is null order by created_at desc limit 1`
          );
        // Both typed hosts, on the job's own row while it works: delivery clears them, which is
        // why the live row read after delivery showed none (STY17).
        let vouched = "";
        if (!realWorker) {
          await until(
            () => (world.browsers.get("sty17-stay")?.length ?? 0) <= 3,
            "the browser to be at work",
            90_000
          );
          vouched = job();
        }
        await until(
          () =>
            sql(
              `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null and delivered_at is not null`
            ) === "1",
          "the result",
          realWorker ? 420_000 : 150_000
        );
        await sleep(2000);
        const chat = answersTo(id).slice(before).map(wordsIn).join("\n");
        const pageKey = sql(
          `select blob_key from made_files where conversation_id = '${conversationOf(id)}' and kind = 'page' order by created_at desc limit 1`
        );
        const pageWords =
          pageKey === ""
            ? ""
            : readFileSync(join(blobDir, ...pageKey.split("/")), "utf8");
        console.log(
          `  chat: ${chat.replaceAll("\n", " | ")}\n  page: ${pageKey === "" ? "none" : "made"}\n  sites reached: ${world.webHits.filter((hit) => /goacliffbayresort|palmgrovegoa|hotelscout/u.test(hit)).join(", ")}`
        );
        if (pageWords !== "") {
          const page = madePageRead.parse(JSON.parse(pageWords));
          console.log(
            `  page cards: ${(page.sections ?? [])
              .flatMap(({ blocks }) => blocks ?? [])
              .flatMap(({ cards: some }) => some ?? [])
              .map(({ title }) => title ?? "")
              .join(
                " | "
              )}\n  page summary: ${(page.summary ?? "").replaceAll("\n", " | ")}`
          );
        }
        // With the real models choosing, what went is the result: it is printed, word for word,
        // with the jobs it ran and the tools each step called.
        if (realWorker) {
          writeFileSync(join(scratch, "server.log"), serverLog.join(""));
          console.log(`  every site reached: ${world.webHits.join(", ")}`);
          console.log(
            `  jobs: ${sql(
              `select string_agg(kind || ' ' || coalesce(verdict, '-') || ' ' || steps_used, ' ; ') from background_tasks where conversation_id = '${conversationOf(id)}'`
            )}\n  tools: ${serverLog
              .join("")
              .split("\n")
              .filter((line) => line.includes("tools:"))
              .map((line) => line.replace(/^.*tools:\s*/u, ""))
              .join(" ; ")}`
          );
          return;
        }
        check(
          vouched.includes("goacliffbayresort.com") &&
            vouched.includes("palmgrovegoa.in"),
          `the job did not keep both hosts they typed: ${vouched}`
        );
        // Both of their sites were let in: one refused the browser, the other was read.
        check(
          world.webHits.some((hit) =>
            hit.startsWith("goacliffbayresort.com")
          ) && world.webHits.some((hit) => hit.startsWith("palmgrovegoa.in")),
          `the browser was kept off a site they gave: ${world.webHits.filter((hit) => /goacliffbayresort|palmgrovegoa|hotelscout/u.test(hit)).join(", ")}`
        );
        const words = `${chat}\n${pageWords}`;
        // The pick, on what was read, and what it could not read, said plainly (STY17).
        check(
          chat.includes(
            `My pick: ${palmGrove}, though I couldn't read enough about ${cliffBay} to compare.`
          ),
          `no pick on what was read, or no word of what it could not read: ${chat.slice(0, 900)}`
        );
        check(
          !chat.includes("I haven't named a pick"),
          `the chat still names no pick: ${chat.slice(0, 900)}`
        );
        // A price line or the line it has none, for each hotel they named, with the dates (STY3,
        // STY17): the listing's own name is no hotel of theirs, so neither is priced from it.
        for (const hotel of [palmGrove, cliffBay]) {
          check(
            words.includes(
              `I couldn't get a price for ${hotel} for 4 to 6 March 2027`
            ) ||
              new RegExp(`${hotel}: ₹[^\\n]* for 4 to 6 March 2027`, "u").test(
                words
              ),
            `no price line, or line that it has none, for ${hotel}: ${words.slice(-900)}`
          );
        }
        // The page, with a card for each (STY4, STY17).
        check(
          pageWords !== "",
          "no page was made for a pick between two named hotels"
        );
        const page = madePageRead.parse(JSON.parse(pageWords));
        const cards = (page.sections ?? [])
          .flatMap(({ blocks }) => blocks ?? [])
          .flatMap(({ cards: some }) => some ?? [])
          .map(({ title }) => title ?? "")
          .toSorted()
          .join("|");
        check(
          cards === [cliffBay, palmGrove].toSorted().join("|"),
          `the page's cards are not the two hotels: ${cards}`
        );
      }
    );

    // STY24, from a hotel ask on v0.33.25: the
    // same message as STY17's, and this time both hotels were read (one hotel's overview turned the
    // browser away, its dining page did not) and both were priced by the hotel search for the dates.
    // The worker handed back facts for both, a gap and no pick, and the answer said "I haven't named
    // a pick, because nothing I found backs one over the others." beside two priced, described
    // options, while the card's buttons opened the search site, not the links they gave. The hosts
    // are made up but read as real ones: a real model takes `.example` for placeholders (STY23). The
    // scripted worker names no pick even when sent back for one, so our code's own pick is what holds.
    await scenario(
      "two hotels by link and 'Pick one.', both read and both priced, the worker naming no pick twice: a pick with its reason, each price with what it covers, the page, and each card button their own link (STY24)",
      async () => {
        check(
          chromiumPath !== "",
          "This scenario needs a Chromium: set CHROMIUM_PATH, or run `pnpm exec playwright-core install chromium`."
        );
        const id = await person();
        const cliffBay = "Goa Cliff Bay Resort & Spa";
        const palmGrove = "Palm Grove Resort & Spa, Goa";
        const cliffPath = "/en-in/hotels/goa-cliff-bay-resort-and-spa";
        const palmPage =
          "palmgroveresorts.in/en-in/hotels/palm-grove-resort-goa";
        // Only the overview turns the browser away; its dining page reads, as the live Tidewell's did.
        world.refused.add(`cliffbayhotels.com${cliffPath}/overview/`);
        world.pages.set(
          `cliffbayhotels.com${cliffPath}/dining/`,
          optionPage({
            type: "Hotel",
            name: cliffBay,
            photo: "https://cdn.cliffbayhotels.com/goa.png",
            words:
              "Goa Cliff Bay Resort & Spa stands on the waterfront in Miramar, Panaji. Miramar Beach is 0.8 km away. Its three restaurants serve Goan, Indian and Italian food.",
          })
        );
        world.pages.set(
          palmPage,
          optionPage({
            type: "Hotel",
            name: palmGrove,
            photo: "https://cdn.palmgroveresorts.in/goa.png",
            words:
              "Palm Grove Resort & Spa, Goa sits on Benaulim beach, with 800 metres of beachfront, an outdoor pool, a spa and a golf course. Choose a room to see rates.",
          })
        );
        // The hotel search for their dates, each hotel under its own name with the price it shows,
        // and what that price covers left unsaid, as the live listing's was.
        world.pages.set(
          "staysgoa.in/goa",
          `<h1>Hotels in Goa</h1><p>4 Mar 2027 to 6 Mar 2027, 2 adults.</p><p><a href="/goa/cliff-bay-resort">${cliffBay}</a> ₹32,560</p><p><a href="/goa/palm-grove-resort">${palmGrove}</a> ₹51,690</p>`
        );
        // What a search finds, as the live worker's did: the listing, and the refusing hotel's
        // other pages, which read.
        world.searchHits = [
          {
            url: `http://www.cliffbayhotels.com${cliffPath}/dining/`,
            title: `Dining at ${cliffBay}, Miramar, Panaji`,
            snippets: [
              `${cliffBay} stands on the waterfront in Miramar, Panaji, 0.8 km from Miramar Beach.`,
            ],
          },
          {
            url: "http://www.staysgoa.in/goa",
            title: "Hotels in Goa, 4 to 6 March 2027, 2 adults",
            snippets: [
              `${cliffBay} ₹32,560. ${palmGrove} ₹51,690. 4 Mar 2027 to 6 Mar 2027, 2 adults.`,
            ],
          },
        ];
        const act = (extra: (body: string) => JsonObject) =>
          call("browser_act", (body) => ({
            session_id: sessionIn(body),
            ...extra(body),
          }));
        world.browsers.set("sty24-stay", [
          call("manage_browsers", {
            action: "create",
            start_url: "http://staysgoa.in/goa",
          }),
          call("browser_snapshot", (body) => ({ session_id: sessionIn(body) })),
          call("report_options", (body) => {
            const reading = evidenceIdsIn(body).at(-1) ?? "";
            return {
              kind: "stay",
              heading: "Goa resorts, 4 to 6 Mar",
              session_id: sessionIn(body),
              options: [
                stayListed(cliffBay, "₹32,560", reading),
                stayListed(palmGrove, "₹51,690", reading),
              ],
            };
          }),
          act(() => ({
            action: "navigate",
            url: `http://cliffbayhotels.com${cliffPath}/overview/`,
          })),
          act(() => ({
            action: "navigate",
            url: `http://cliffbayhotels.com${cliffPath}/dining/`,
          })),
          act(() => ({ action: "navigate", url: `http://${palmPage}` })),
          call("eve__reply", (body) => {
            const ids = evidenceIdsIn(body);
            return {
              status: "success",
              message: `Cliff Bay's overview answered Access Denied. Its dining page [dining ${ids.at(-2) ?? ""}] says it stands on the waterfront in Miramar, Panaji, 0.8 km from Miramar Beach. Palm Grove's own page [palm ${ids.at(-1) ?? ""}] says it sits on Benaulim beach with 800 metres of beachfront, an outdoor pool, a spa and a golf course.`,
              images: [],
            };
          }),
        ]);
        const handBack = (body: string) => {
          const dining = /\[dining (e[a-z0-9]+)\]/u.exec(body)?.[1];
          const palm = /\[palm (e[a-z0-9]+)\]/u.exec(body)?.[1];
          return {
            claims: [
              {
                text: "Goa Cliff Bay Resort & Spa stands on the waterfront in Miramar, Panaji, and Miramar Beach is 0.8 km away.",
                evidence: dining === undefined ? [] : [dining],
              },
              {
                text: "Palm Grove Resort & Spa, Goa sits on Benaulim beach, with 800 metres of beachfront, an outdoor pool, a spa and a golf course.",
                evidence: palm === undefined ? [] : [palm],
              },
            ],
            could_not_check: [
              "Cliff Bay's official overview did not load, though its dining page was readable.",
            ],
            compared: {
              kind: "stay",
              columns: ["Hotel", "Where"],
              rows: [
                { cells: [palmGrove, "Benaulim beach"], claim: 1 },
                { cells: [cliffBay, "Miramar, Panaji"], claim: 0 },
              ],
            },
          };
        };
        world.workers.set("sty24-stay", [
          call("run_browser", {
            message:
              "Task: two Goa hotels\n\n[job:sty24-stay] Search the two hotels for 4 to 6 March 2027, two adults, at http://staysgoa.in/goa, report_options with their prices, and read each hotel's own pages from their links.",
          }),
          call("eve__task_wait", {}),
          // What the live worker handed back, in shape: both read, a gap, no pick.
          call("finish_task", handBack),
          // Sent back once for a pick, it names none again: our code's pick must hold.
          call("finish_task", handBack),
        ]);
        world.chances.set("needs_a_sites_own_search", 0.95);
        world.chances.set("fact_about_option_1", 0.95);
        world.chances.set("asks_for_one_option", 0.95);
        world.coordinator.push(
          call("start_task", {
            label: "two Goa hotels for early March",
            first_line: "looking into two Goa hotels for early March",
            assignment: "[job:sty24-stay] two Goa hotels for early March",
            kind: "browser",
          })
        );
        const before = answersTo(id).length;
        const scheme = realWorker ? "http" : "https";
        const cliffLink = `${scheme}://www.cliffbayhotels.com${cliffPath}/overview/`;
        const palmLink = `${scheme}://www.${palmPage}`;
        await send(
          id,
          `Which of these should I book for two nights in early March, two adults? ${cliffLink} or ${palmLink} Pick one.`
        );
        // What the worker handed back, read off its row while it works: delivery clears it.
        const handBacks: string[] = [];
        const sentBack: string[] = [];
        await until(
          () => {
            const report = sql(
              `select coalesce(report::text, '') from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null order by created_at desc limit 1`
            );
            if (report !== "" && handBacks.at(-1) !== report) {
              handBacks.push(report);
            }
            // What each hand-back was sent back for, read off the job's own records while it works.
            for (const line of sql(
              `select string_agg(text, ' || ') from task_evidence where source = 'finish_task' and task_id in (select id from background_tasks where conversation_id = '${conversationOf(id)}')`
            ).split(" || ")) {
              if (line !== "" && !sentBack.includes(line)) sentBack.push(line);
            }
            return (
              sql(
                `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null and delivered_at is not null`
              ) === "1"
            );
          },
          "the result",
          realWorker ? 420_000 : 150_000
        );
        await sleep(2000);
        const sent = answersTo(id).slice(before);
        const chat = sent.map(wordsIn).join("\n");
        const buttons = sent.flatMap(({ params }) =>
          [
            ...JSON.stringify(params.reply_markup ?? "").matchAll(
              /"url\\?":\\?"([^"\\]+)/gu
            ),
          ].map(([, url]) => url ?? "")
        );
        const pageKey = sql(
          `select blob_key from made_files where conversation_id = '${conversationOf(id)}' and kind = 'page' order by created_at desc limit 1`
        );
        const pageWords =
          pageKey === ""
            ? ""
            : readFileSync(join(blobDir, ...pageKey.split("/")), "utf8");
        console.log(
          `  chat: ${chat.replaceAll("\n", " | ")}\n  buttons: ${buttons.join(" , ")}\n  page: ${pageKey === "" ? "none" : "made"}\n  handed back: ${handBacks.join(" || ").slice(0, 4000)}\n  sent back: ${sentBack.join(" ; ") || "none"}`
        );
        if (pageWords !== "") {
          const page = madePageRead.parse(JSON.parse(pageWords));
          console.log(
            `  page summary: ${(page.summary ?? "").replaceAll("\n", " | ")}`
          );
        }
        if (realWorker) {
          writeFileSync(join(scratch, "server.log"), serverLog.join(""));
          console.log(
            `  every site reached: ${world.webHits.join(", ")}\n  jobs: ${sql(
              `select string_agg(kind || ' ' || coalesce(verdict, '-') || ' ' || steps_used, ' ; ') from background_tasks where conversation_id = '${conversationOf(id)}'`
            )}\n  tools: ${serverLog
              .join("")
              .split("\n")
              .filter((line) => line.includes("tools:"))
              .map((line) => line.replace(/^.*tools:\s*/u, ""))
              .join(" ; ")}`
          );
          return;
        }
        const words = `${chat}\n${pageWords}`;
        // A pick, never the shrug, beside two options read and priced (STY24).
        check(
          !words.includes("I haven't named a pick"),
          `the answer still names no pick: ${chat.slice(0, 900)}`
        );
        // Our code's pick on what both listings show for the same dates: the cheaper, with the two
        // prices as its reason (the scripted worker names none even when sent back for one).
        check(
          chat.includes(`My pick: ${cliffBay}.`) &&
            /₹32,560[^\n]*₹51,690/u.test(
              chat.split("\n").find((line) => line.includes("My pick:")) ?? ""
            ),
          `no pick with its reason: ${chat.slice(0, 900)}`
        );
        // Each price for the dates, with what it covers said plainly once, on its own line.
        for (const [hotel, price] of [
          [cliffBay, "₹32,560"],
          [palmGrove, "₹51,690"],
        ] as const) {
          check(
            new RegExp(
              `${hotel}: ${price}[^\\n]* for 4 to 6 March 2027[^\\n]*I couldn't tell from its listing whether that is a night's price or the whole stay's`,
              "u"
            ).test(words),
            `no price line with its true basis for ${hotel}: ${words.slice(-900)}`
          );
        }
        // The worker was sent back once for the pick (STY24): its second hand-back was taken.
        check(
          handBacks.length >= 1 &&
            (world.workers.get("sty24-stay")?.length ?? 0) === 0,
          `the worker was not sent back once for the pick: ${String(world.workers.get("sty24-stay")?.length)} steps left`
        );
        check(
          pageWords !== "",
          "no page was made for a pick between two hotels"
        );
        // Each card button opens the link they gave for that hotel, never the search site's row.
        check(
          buttons.some((url) =>
            url.includes(`cliffbayhotels.com${cliffPath}/overview/`)
          ) &&
            buttons.some((url) => url.includes(palmPage)) &&
            !buttons.some((url) => url.includes("staysgoa.in")),
          `the card's buttons do not open their own links: ${buttons.join(" , ")}`
        );
      }
    );

    await scenario(
      "two products by link, the pick the first link given: the card and its button are the pick's, the other's photo held (PCM1, PCM5)",
      async () => {
        const id = await person();
        world.pictures.set(
          "img.bags-pcm.example/pro.png",
          fixturePng(640, 420)
        );
        world.pictures.set(
          "img.packs-pcm.example/lite.png",
          fixturePng(600, 400)
        );
        pickWorker({
          job: "bags-pcm",
          pages: [
            [
              "bags-pcm.example/p/cabin-pro",
              optionPage({
                type: "Product",
                name: "Aero Cabin Pro",
                photo: "https://img.bags-pcm.example/pro.png",
                words:
                  "The Aero Cabin Pro has a lifetime warranty and weighs 2.9 kg.",
              }),
            ],
            [
              "packs-pcm.example/item/cabin-lite",
              optionPage({
                type: "Product",
                name: "Trail Cabin Lite",
                photo: "https://img.packs-pcm.example/lite.png",
                words: "The Trail Cabin Lite weighs 2.4 kg.",
              }),
            ],
          ],
          photos: [
            "bags-pcm.example/p/cabin-pro",
            "packs-pcm.example/item/cabin-lite",
          ],
          claims: [
            ["The Aero Cabin Pro has a lifetime warranty.", 0],
            ["The Trail Cabin Lite weighs 2.4 kg.", 1],
          ],
          pick: "Aero Cabin Pro",
          pickAt: 0,
        });
        // A careful reader reads the fact under the pick as about it (sb-fix-2), as the
        // scenarios above do.
        world.chances.set("fact_about_option_1", 0.95);
        const before = answersTo(id).length;
        researchTurn("bags-pcm", "two cabin bags");
        await send(
          id,
          "https://bags-pcm.example/p/cabin-pro or https://packs-pcm.example/item/cabin-lite, which cabin bag should I get? Pick one."
        );
        await pagesRead([
          "bags-pcm.example/p/cabin-pro",
          "packs-pcm.example/item/cabin-lite",
        ]);
        await pickedCard(id, {
          shown: /My pick: Aero Cabin Pro/u,
          before,
          pickPage: "bags-pcm.example/p/cabin-pro",
          otherPage: "packs-pcm.example/item/cabin-lite",
        });
      }
    );

    await scenario(
      "two restaurants by link, the pick the second link given and only the first's photo kept: the answer goes with no card, never the other's (PCM1, the live shape)",
      async () => {
        const id = await person();
        world.pictures.set(
          "cdn.kiln-pcm.example/room.png",
          fixturePng(640, 420)
        );
        pickWorker({
          job: "dinner-pcm",
          pages: [
            [
              "kiln-pcm.example/menu",
              optionPage({
                type: "Restaurant",
                name: "Kiln Kitchen",
                photo: "https://cdn.kiln-pcm.example/room.png",
                words: "Kiln Kitchen serves wood-fired small plates.",
              }),
            ],
            [
              "saffron-pcm.example/menu",
              optionPage({
                type: "Restaurant",
                name: "Saffron Table",
                photo: "https://cdn.saffron-pcm.example/missing.png",
                words: "Saffron Table has a vegetarian thali at ₹900 for two.",
              }),
            ],
          ],
          // Only the other option's photo: the pick's page names one nobody serves.
          photos: ["kiln-pcm.example/menu", "saffron-pcm.example/menu"],
          claims: [
            ["Kiln Kitchen serves wood-fired small plates.", 0],
            ["Saffron Table has a vegetarian thali at ₹900 for two.", 1],
          ],
          pick: "Saffron Table",
          pickAt: 1,
        });
        // A careful reader reads the fact under the pick as about it (sb-fix-2), as the
        // scenarios above do.
        world.chances.set("fact_about_option_1", 0.95);
        const before = answersTo(id).length;
        researchTurn("dinner-pcm", "two restaurants for a vegetarian dinner");
        await send(
          id,
          "A vegetarian dinner for two: https://kiln-pcm.example/menu or https://saffron-pcm.example/menu? Pick one."
        );
        await pagesRead(["kiln-pcm.example/menu", "saffron-pcm.example/menu"]);
        await pickedCard(id, {
          shown: /My pick: Saffron Table/u,
          before,
          pickPage: undefined,
          otherPage: "kiln-pcm.example/menu",
        });
      }
    );

    // PCM16, from the connections check of 2026-12-02: the job's live screen (SW4) is a picture of
    // where its browser is, and went by no booking rule. On Telegram at internal, where the screen
    // shows (a picture swapped in place, `liveScreen` on), every page a choose question's browser
    // read asked it for a frame, captioned "Nothing is confirmed yet.". Here the job reads two
    // hotels' pages in a real browser on the fake Telegram: no screen is ever begun for it, and
    // nothing goes between their ask and the answer.
    await scenario(
      "a choose question read in a real browser on Telegram at internal: no screen begun and no picture while it works (PCM5, PCM16)",
      async () => {
        check(
          chromiumPath !== "",
          "This scenario needs a Chromium: set CHROMIUM_PATH, or run `pnpm exec playwright-core install chromium`."
        );
        const id = await person();
        world.pages.set(
          "stay-scr.example/goa/about",
          "Stay Goa: two hotels on the Miramar waterfront, compared for families."
        );
        world.pages.set(
          "stay-scr.example/goa/marina",
          optionPage({
            type: "Hotel",
            name: "Marina Bay Goa",
            photo: "https://cdn.stay-scr.example/marina.png",
            words: "Marina Bay Goa has a kids' pool and is on the waterfront.",
          })
        );
        world.browsers.set("scr-pcm", [
          call("manage_browsers", {
            action: "create",
            start_url: "http://stay-scr.example/goa/about",
          }),
          call("browser_snapshot", (body) => ({ session_id: sessionIn(body) })),
          call("manage_browsers", {
            action: "create",
            start_url: "http://stay-scr.example/goa/marina",
          }),
          call("browser_snapshot", (body) => ({ session_id: sessionIn(body) })),
          call("eve__reply", {
            status: "success",
            message:
              "Marina Bay Goa has a kids' pool and is on the waterfront; the guide page compares two hotels.",
            images: [],
          }),
        ]);
        world.workers.set("scr-pcm", [
          call("run_browser", {
            message:
              "Task: two Goa hotels\n\n[job:scr-pcm] Read http://stay-scr.example/goa/about and http://stay-scr.example/goa/marina, and say which hotel suits a family.",
          }),
          call("eve__task_wait", {}),
          call("finish_task", {
            claims: [],
            could_not_check: ["Which of the two hotels suits a family"],
          }),
        ]);
        // The decision layer reads the ask as needing a site of its own, so the job keeps the
        // browser (AR6); with this lane's default no, a browser job runs as research.
        world.chances.set("needs_a_sites_own_search", 0.95);
        // A job that may open the browser: a research job reads pages only.
        world.coordinator.push(
          call("start_task", {
            label: "two Goa hotels for a family",
            first_line: "looking into two Goa hotels for a family",
            assignment: "[job:scr-pcm] two Goa hotels for a family",
            kind: "browser",
          })
        );
        const before = answersTo(id).length;
        await send(
          id,
          "Which Goa hotel on the Miramar waterfront suits a family with two kids? Pick one."
        );
        await until(
          () => world.browsers.get("scr-pcm")?.length === 0,
          "the browser to finish",
          90_000
        ).catch((cause: unknown) => {
          // What the job's worker and its browser were answered with, and what the server said.
          console.log(
            sql(
              `select kind, status, granted_tools::text from background_tasks where conversation_id = '${conversationOf(id)}'`
            )
          );
          console.log(
            world.seen
              .filter(({ job }) => job === "scr-pcm")
              .map(({ role, played }) => `${role}: ${played ?? "-"}`)
              .join("\n")
          );
          console.log(
            serverLog
              .join("")
              .split("\n")
              .filter((line) =>
                /browser|run_browser|failed|Error|refus/u.test(line)
              )
              .slice(-25)
              .join("\n")
          );
          throw cause;
        });
        // The browser read both pages, so the screen was asked for a frame of each: had it not,
        // the checks below would pass on nothing.
        check(
          world.webHits.includes("stay-scr.example/goa/about") &&
            world.webHits.includes("stay-scr.example/goa/marina"),
          `the browser never read the pages: ${world.webHits.filter((hit) => hit.includes("scr")).join(", ")}`
        );
        await until(
          () =>
            sql(
              `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and parent_id is null and delivered_at is not null`
            ) === "1",
          "the result",
          120_000
        );
        await sleep(2000);
        const screens = sql(
          `select count(*) from living_messages where kind = 'screen' and conversation_id = '${conversationOf(id)}'`
        );
        check(
          screens === "0",
          `a screen was begun for a job in no booking flow: ${screens}`
        );
        const pictures = telegram.calls.filter(
          (item) =>
            ["sendPhoto", "editMessageMedia", "sendMediaGroup"].includes(
              item.method
            ) && item.params.chat_id === String(id)
        );
        check(
          pictures.length === 0,
          `a picture went while the job worked: ${pictures.map((item) => `${item.method}: ${wordsIn(item).slice(0, 120)}`).join(" | ")}`
        );
        check(
          answersTo(id).length > before,
          "nothing at all came back to their ask"
        );
      }
    );

    // Two day passes and a worker's pick that no fact names, so no pick settles (CZ5).
    const passPages = [
      ["nova-12.example/pass", "Nova Desk: a day pass is 12,50 €."],
      ["porto-12.example/pass", "Porto Hub: a day pass is 9,90 € with coffee."],
    ] as const;
    const passClaims = [
      ["Nova Desk sells a day pass for 12,50 €.", 0],
      ["Porto Hub sells a day pass for 9,90 € with coffee.", 1],
    ] as const;
    const unbackedPick = {
      pick: {
        choice: "Harbour Desk",
        reason: "The cheapest of the two.",
        rests_on: [0, 1],
      },
    };

    await scenario(
      "'I haven't named a pick' goes unsaid only where the decision layer reads that they asked only to compare (SXS2-P2-12)",
      async () => {
        const id = await person();
        world.chances.set("asks_for_one_option", 0.05);
        reportsFrom("compare-12", passPages, passClaims, unbackedPick);
        researchTurn("compare-12", "two coworking day passes in Lisbon");
        await send(
          id,
          "Compare the day passes at https://nova-12.example/pass and https://porto-12.example/pass side by side."
        );
        await pagesRead(["nova-12.example/pass", "porto-12.example/pass"]);
        const said = await handedBack(id, /9,90 €/u, "the comparison");
        check(!noPickLine.test(said), `the no-pick line went: ${said}`);
      }
    );

    await scenario(
      "a 'cheapest way to ...' with no named options keeps 'I haven't named a pick' where its pick does not settle (43's variant)",
      async () => {
        const id = await person();
        world.chances.set("asks_for_one_option", 0.9);
        reportsFrom("cheapest-43", passPages, passClaims, unbackedPick);
        researchTurn("cheapest-43", "the cheapest way to work from Lisbon");
        await send(
          id,
          "find the cheapest way to work from a coworking space in Lisbon for a day: https://nova-12.example/pass and https://porto-12.example/pass"
        );
        await pagesRead(["nova-12.example/pass", "porto-12.example/pass"]);
        await handedBack(id, noPickLine, "the line that no pick is named");
      }
    );

    await scenario(
      "a part that asks what to do is the worker's suggestion where the decision layer reads it so, and a factual one marked as advice is answered from its fact (58)",
      async () => {
        const id = await person();
        // The first part marked as advice asks what to do; the second, the late fee, a fact.
        world.chances.set("asks_what_to_do_1", 0.95);
        reportsFrom(
          "prep-58",
          [
            [
              "northlake-58.example/renewal",
              "Northlake Analytics would like to walk you through the renewal: 40 seats at $18 a seat, and the new export add-on. Late fee: 1% a month, rising to 2% after 90 days.",
            ],
          ],
          [
            [
              "Northlake Analytics wants to discuss the renewal: 40 seats at $18 a seat, and a new export add-on.",
              0,
            ],
            ["The late fee is 1% a month.", 0],
          ],
          {
            parts: [
              {
                asked: "What should I ask?",
                answer: "Ask whether the $18 a seat holds for all 40 seats.",
                rests_on: [0],
                advice: true,
              },
              {
                asked: "What is the late fee?",
                answer: "The late fee is 2% a month.",
                rests_on: [1],
                advice: true,
              },
            ],
          }
        );
        researchTurn("prep-58", "prep for the Northlake call");
        await send(
          id,
          "Prep me for my Northlake Analytics call tomorrow: what should I ask, and what is the late fee? https://northlake-58.example/renewal"
        );
        await pagesRead(["northlake-58.example/renewal"]);
        const said = await handedBack(
          id,
          /\(my suggestion\)/u,
          "the meeting prep"
        );
        check(
          said.includes(
            "What should I ask (my suggestion): Ask whether the $18 a seat holds for all 40 seats."
          ),
          `the suggestion did not go as one: ${said.slice(-900)}`
        );
        check(
          said.includes("What is the late fee: The late fee is 1% a month."),
          `the factual part was not answered from its fact: ${said.slice(-900)}`
        );
        check(
          !said.includes("late fee (my suggestion)") &&
            !said.includes("The late fee is 2% a month"),
          "the worker's own figure went out for a fact"
        );
        check(!notFound.test(said), `a part was said as not found: ${said}`);
      }
    );

    await scenario(
      "one finding nothing read could confirm is composed, and its marker said beside its gap (39)",
      async () => {
        const id = await person();
        const finding =
          "Copywriting comes to $750.00 for 10 billable hours at $75.00 an hour, so the printed copywriting line is $270.00 too high.";
        world.silent.add("Copywriting comes to $750.00");
        world.composed.length = 0;
        reportsFrom(
          "invoice-39",
          [
            [
              "agreement-39.example/terms",
              "Copywriting: $75.00 an hour, at most 10 hours unless more are approved in writing.",
            ],
          ],
          [[finding, 0]],
          {
            could_not_check: [
              "Whether the two extra copywriting hours were approved in writing before the work was done, and the supplier's bank details",
            ],
          }
        );
        researchTurn("invoice-39", "what to pay on the invoice");
        await send(
          id,
          "What should I actually pay on this invoice, and by when? https://agreement-39.example/terms has the terms"
        );
        await pagesRead(["agreement-39.example/terms"]);
        const said = await handedBack(id, /\$750\.00/u, "the invoice answer");
        check(
          world.composed.some((findings) =>
            findings.includes("Copywriting comes to $750.00")
          ),
          "no composer was asked for the one finding"
        );
        check(
          /couldn't double-check/u.test(said),
          `the one finding went without its marker: ${said}`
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
