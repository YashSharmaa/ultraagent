/**
 * `pnpm test:e2e-speed`: the two speed toggles on the real stack (decisions SP1 to SP6). A real
 * built server from a copy of this tree, real Postgres and the real framework, with Telegram,
 * the larger model and the decision model answered by real HTTP fakes over the server's own way
 * out. Market `us` has `replyAtTriage` and `firstBubbleEarly` on, and `us-ny` has them off, so
 * one server holds both arms and a live run can interleave them message by message.
 *
 *   pnpm test:e2e-speed                     the scenarios, on fakes
 *   pnpm test:e2e-speed --tree <dir>        on a copy already built there
 *   pnpm test:e2e-speed --only steer        the scenarios with that word in their names
 *   pnpm test:e2e-speed --live 24 [--long 6] [--bursts 4] [--json out.json]
 *                                           the same path on the real OpenAI and TypeSafe, made-up
 *                                           words, alternating the two markets, and a table of
 *                                           what each stage took. Telegram stays the fake.
 *   pnpm test:e2e-speed --only certificate  the fitted vendor's two arms of 300 (SPEED-CERT)
 *   pnpm test:e2e-speed --live 30 --arms on --reactions 30
 *                                           one cell to 29 runs and more, with the first bubble's
 *                                           p50 and p90 and their intervals, and each tapback timed
 *                                           to its landing (F14)
 *   pnpm test:e2e-speed --only "300 turns" [--turns 300]
 *                                           the wait before a turn starts, over one long chat (F23)
 *   pnpm test:e2e-speed --fakes-table 60 --arms founders --market au --people 4
 *                                           the live table's path on the fakes, at $0: every
 *                                           stage of every plain turn (decisions BOA1 to BOA5)
 *   pnpm test:e2e-speed --live 66 --arms founders --market au --people 6 --reactions 20 \
 *     --long 0 --bursts 0 [--founders-switches replyAtTriage=false] [--memory-lines 40] \
 *     [--recall-ms 100 | --memory-host <a model host of the run's own>] [--telegram-ms <trip>] \
 *     --json <run>/sitting-1.json
 *                                           one sitting in the founders' cell: their market, their
 *                                           two engineering switches as their plane has them, each
 *                                           person seeded with made-up memory, at most 19 turns a
 *                                           person, with the machine check at its start and end;
 *                                           `--telegram-ms` the founders' Bot API round trip (BOA7);
 *                                           `--sentinel <n>` n turns a person from the pinned sentinel mix, made-up
 *                                           small talk the reply route hands to tools, so the
 *                                           several-call chat turns are measured (H-3). Every
 *                                           sitting also prints Jev's parts of each turn's triage,
 *                                           `triage_eq_done` (unknown where no mark was written),
 *                                           and both by the IST hour the turn started in
 *   pnpm test:e2e-speed --combine <run>/sitting-1.json <run>/sitting-2.json <run>/sitting-3.json
 *                                           three sittings as one certificate, an hour a block
 *
 * The plain list is the speed mix (SPEED-CERT, decision SS1): 12 general-knowledge questions and
 * 12 conversational messages, so a run can see routing, and a live run fails when 3 or more of
 * its 24 leave the chat route. Each arm's first bubbles are read as the certificate reads them.
 *
 * The decisive run is this with `--live 30 --long 8 --bursts 6` from a host near the vendors,
 * after deployment. It needs Homebrew Postgres, uses a throwaway cluster of its own, and never
 * reads a real bot token.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { askedQuestion } from "../config/settings.ts";
import type { JsonObject } from "../core/control-plane/types.ts";
import { certificateShown, certifyShare } from "../core/telemetry/slo.ts";
import { firstReadKinds, quick } from "../core/turn/questions.ts";
import { weatherVendor } from "./lib/made-up-weather.ts";
import { textStreamEvents } from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import { startFakeTypesafe } from "../tests/helpers/fake-typesafe.ts";
import type {
  FakeQuestion,
  FakeSystemOneCall,
} from "../tests/helpers/fake-typesafe.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import {
  quantileShown,
  quantileWithInterval,
  sampleQuantile,
} from "../evals/stats/quantile.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { rowsHolding } from "./lib/sealed-reads.ts";
import { tablesHolding } from "./simulator/table-scan.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { keepConnectionsOpen } from "../compose/egress.ts";
import { isOnItLine } from "./lib/on-it.ts";
import {
  combinedCertificate,
  conversational,
  firstBubbleCertificate,
  foundersSwitchesFrom,
  inTurn,
  laneArm,
  machineCheck,
  madeUpMemory,
  oneReplyLongAnswerBroken,
  othersOf,
  foundersStanding,
  ownMemoryHost,
  channelTripFrom,
  throughChannelTrip,
  peoplePlan,
  plainTurnRecord,
  sittingsFrom,
  slowAgainstFast,
  sentinelMix,
  speedMix,
  stageTable,
  triageParts,
  triagePartsTable,
  tapbackMix,
  tapbackReading,
  warmUpLines,
  warmUpTurns,
  windowClosedAt,
} from "./lib/speed-stages.ts";
import type {
  ModelSpan,
  PlainTurnRecord,
  ReplyCall,
} from "./lib/speed-stages.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const portOption = (name: string, fallback: number) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : Number(process.argv[at + 1]);
};
// A port base of its own per builder, so two runs on one machine do not collide.
const pgPort = portOption("pg-port", 45_431);
const serverPort = portOption("port", 4431);
const frontPort = serverPort + 2;
const database = "agent_e2e_speed";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;

const telegramToken = "434343:e2e-speed-token-not-real";
const telegramSecret = "e2e-speed-telegram-secret";
const subjectKey = "e2e-speed-subject-key";
const ageQuestion =
  "Before we dive in, what year were you born? I just need to check I'm allowed to help.";

const caller = processEnvironment();
const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
/** Every value after `--name` up to the next flag, for an option that takes several files. */
const optionList = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return [];
  const next = argv.findIndex(
    (word, index) => index > at && word.startsWith("--")
  );
  return argv.slice(at + 1, next === -1 ? undefined : next);
};
const only = option("only");
const liveCount = Number(option("live") ?? "0");
const live = liveCount > 0;
/**
 * The live table's path on the fakes, at $0 (plan d4 section 2 step 2): every code span exact, the
 * fake model and Jev answering after fixed delays. Never with `--live`.
 */
const fakesTable = Number(option("fakes-table") ?? "0");
if (live && fakesTable > 0) {
  throw new Error("--fakes-table and --live are two different runs.");
}
/** Plain messages a table run sends, on the real vendors or on the fakes. */
const liveMessages = live ? liveCount : fakesTable;
const tableRun = liveMessages > 0;
const liveLong = Number(option("long") ?? (fakesTable > 0 ? "0" : "4"));
/** Turns a person from the pinned sentinel mix, after the long ones (H-3). */
const liveSentinel = Number(option("sentinel") ?? "0");
if (!Number.isInteger(liveSentinel) || liveSentinel < 0) {
  throw new Error("--sentinel takes a whole number of turns a person.");
}
const liveBursts = Number(option("bursts") ?? (fakesTable > 0 ? "0" : "3"));
/** Messages a tapback answers, each timed to the reaction landing (F14). */
const liveReactions = Number(option("reactions") ?? "0");
/**
 * People per arm, so no session reaches `runCompaction.afterTurns` and compacts mid-lane: each
 * takes at most 19 turns after their first (`peoplePlan`, decision BOA3).
 */
const lanePeople = Number(option("people") ?? "1");
/** The founders' own market for `--arms founders`: `au` or `in` (session readings, 2026-11-19). */
const foundersMarket = option("market");
/** The two switches as the session read them on the founders' plane, where not off. */
const foundersSwitches = foundersSwitchesFrom(option("founders-switches"));
/**
 * Made-up memory lines each lane person starts with, so recall runs as it does for the founders
 * (decision BOA2). The founders' arm takes 40 unless told; the comparison arms none.
 */
const memoryLines = option("memory-lines");
/** The fake memory host's wait on each embed and rerank, as WMS7 measured a warm search (~200 ms). */
const recallMs = Number(option("recall-ms") ?? "100");
/** A real memory model host of the lane's own, in place of the fake. Never the founders'. */
const memoryHost = option("memory-host");
/**
 * The founders' own Bot API round trip, so the lane's `send` is not kinder than theirs (decision
 * BOA7): every call to the fake Telegram waits half before and half after. 0 by default.
 */
const telegramTripMs = channelTripFrom(option("telegram-ms"));
/** `speed.json` files of earlier sittings, read into one certificate with no server started. */
const combineFiles = optionList("combine");
/**
 * Who answers triage on a live run. `jev` is what status `internal` gets. `decisions` leaves
 * TypeSafe's key out, so the chain falls to OpenAI Decisions as it does in a market above it.
 */
const liveTriage = option("triage") ?? "jev";
/** Which markets a live run takes turns on: `on` (`us`), `off` (`us-ny`), or both, as before. */
const liveArms = (option("arms") ?? "on,off").split(",");
/**
 * What a live run should cost, from what it sends (the scaled estimates of BG-1, GA4): a plain
 * message is a reply on Terra with its prompt read from the cache and triage on Jev, which measured
 * about $0.0006 a message on 2026-11-13 (11 turns, $0.0063), so $0.001 is the high side; a long
 * answer and a burst more; and each arm's person is let in first. The live budget still stops it
 * at `LIVE_BUDGET_USD`.
 */
function liveRunUsd() {
  const arms = liveArms.length;
  return (
    arms *
    (0.005 * lanePeople +
      (liveMessages + liveReactions) * 0.001 +
      liveLong * 0.004 +
      // A chat call that hands over, then the run with tools (H-3).
      liveSentinel * lanePeople * 0.008 +
      liveBursts * 0.002)
  );
}
if (live && combineFiles.length > 0) {
  throw new Error("--combine reads sittings already run, and spends nothing.");
}
/** Each arm this run takes turns on, and how its turns go to its people, fixed before anything starts. */
const armPlans = tableRun
  ? liveArms.map((name) => {
      const arm = laneArm(name, {
        market: foundersMarket,
        switches: foundersSwitches,
      });
      return {
        arm,
        people: peoplePlan({
          people: lanePeople,
          plain: liveMessages,
          long: liveLong,
          reactions: liveReactions,
          bursts: liveBursts,
          // Past the welcome's open question before any measured turn (BOA11).
          warmUp: arm.warmsUp ? warmUpTurns(askedQuestion.lookBackMessages) : 0,
        }),
      };
    })
  : [];
const budget = live
  ? startLiveBudget({
      label: "test:e2e-speed --live",
      estimateUsd: liveRunUsd(),
    })
  : undefined;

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
  timeoutMs = 15_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(20);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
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
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`
    );
  }
  return result.stdout;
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

const notPassedOn: ReadonlySet<string> = new Set([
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
  if (upstream.body) {
    for await (const chunk of upstream.body) response.write(chunk);
  }
  response.end();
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

// The larger model, scripted ------------------------------------------------------------

/** Made-up words, each a sentence a person could be sent. Long enough for three bubbles. */
const longAnswer = [
  "Kestrels hover by facing into the wind and beating their wings fast enough to hold still over one spot.",
  "Their eyes pick up ultraviolet light, so the trails small animals leave in the grass stand out to them.",
  "When a kestrel sees something worth catching it drops in stages, pausing to check before the last dive.",
  "Most of what they catch is voles and beetles, and a pair can bring dozens of voles to the nest each day.",
  "In towns they nest on ledges and in old buildings, which is why you sometimes see them over motorways.",
  "If you want to watch one, look for a small falcon that seems pinned in the sky with its tail fanned out.",
].join(" ");

interface Larger {
  readonly calls: {
    readonly body: string;
    readonly reply: string;
    readonly at: number;
    endedAt?: number;
    /** When its last words were written to the wire. */
    lastWriteAt?: number;
    aborted?: boolean;
  }[];
  /** How long a plain reply waits before its first byte. */
  replyDelayMs: number;
  /** Where set, a plain reply's wait worked out from what it answers, as the certificate's are. */
  replyDelayFor?: ((body: string) => number | undefined) | undefined;
}

const larger: Larger = { calls: [], replyDelayMs: 900 };

/**
 * The speed mix (SPEED-CERT, routing-latency R3) is `speedMix` in `scripts/lib/speed-stages.ts`: 12
 * general-knowledge questions and 12 conversational messages, all made up, kept there so a test can
 * check no report holds one. 3 or more of 24 off the chat route fails the run: a defect the size of
 * AB3's fails it 0.97 of the time, and a healthy build about 0.0006 (routing review 2.5). The tapback
 * mix is `tapbackMix` there too, each timed from its webhook to the reaction landing (F14).
 */
/** The most of the mix that may leave the chat route before a run fails. */
const mixMayLeaveChat = 2;

/**
 * Whether a run's plain turns stayed on the chat route, as the gate counts them: a turn on the
 * tools or the work route left it; one answered with no model, as a reaction alone can be, did not.
 */
function routeGate(routes: readonly (string | undefined)[]) {
  const notChat = routes.filter(
    (route) => route === "tools" || route === "work"
  ).length;
  return { notChat, of: routes.length, passed: notChat <= mixMayLeaveChat };
}

/**
 * The model stage as fitted to the stored arms (routing-latency math 5.3): a floor of 993 ms and a
 * log-normal part with median 241 ms and σ 0.81. Seeded, so every run draws the same ones, and
 * keyed by message, so the order the stack takes them in changes nothing.
 */
function fittedModelStageMs(count: number, seed = 20_261_112) {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return Array.from({ length: count }, () => {
    const standard =
      Math.sqrt(-2 * Math.log(Math.max(random(), Number.EPSILON))) *
      Math.cos(2 * Math.PI * random());
    return 993 + 241 * Math.exp(0.81 * standard);
  });
}

/** A sitting's first bubbles, read as `pnpm ctl slo` reads a cell's: one block, a p90 under 2 s. */
function firstBubbleReading(firstBubbleMs: readonly number[]) {
  const good = firstBubbleMs.filter((ms) => ms <= 2000).length;
  return certifyShare([{ good, total: firstBubbleMs.length }], 0.9);
}
/** Which burst the steer scenario is on, so each has words of its own. */
let burstRound = 0;

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
});
const decisionBodySchema = z.looseObject({
  questions: z.array(z.looseObject({ name: z.string() })),
});

function replyFor(body: string) {
  if (body.includes("sentinel-zz")) {
    // The model wrapper's own note says when this is the re-run with tools.
    return body.includes("Tools are available for this request after all")
      ? "done that with tools."
      : "[[work]]";
  }
  if (body.includes("kestrel-yy")) return longAnswer;
  const alpha = `alpha-q${String(burstRound)}`;
  const beta = `beta-q${String(burstRound)}`;
  if (body.includes(alpha) && body.includes(beta)) {
    return "both of those, answered together.";
  }
  if (body.includes(alpha)) return "draft-zq1 answers only the first.";
  return "a word back.";
}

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
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const reply = replyFor(text);
  const call: Larger["calls"][number] = { body: text, reply, at: Date.now() };
  larger.calls.push(call);
  const slow = reply === longAnswer;
  response.on("close", () => {
    if (!response.writableFinished) call.aborted = true;
  });
  void (async () => {
    await sleep(
      slow ? 300 : (larger.replyDelayFor?.(text) ?? larger.replyDelayMs)
    );
    const gone = () => response.destroyed;
    if (gone()) return;
    vendorFirstByte.push({
      at: call.at,
      host: "api.openai.com",
      ms: Date.now() - call.at,
      bytes: body.byteLength,
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of textStreamEvents(parsed.model, reply, slow ? 12 : 3)) {
      if (gone()) return;
      response.write(event);
      call.lastWriteAt = Date.now();
      // oxlint-disable-next-line eslint/no-await-in-loop -- A slow model writes one piece at a time.
      if (slow) await sleep(200);
    }
    response.end();
    call.endedAt = Date.now();
  })().catch(() => {
    response.destroy();
  });
}

// What the decision model reads in each message -------------------------------------------

const stateSchema = z.looseObject({ latest_message: z.string().optional() });
const latestOf = (call: FakeSystemOneCall) =>
  stateSchema.safeParse(call.body.state).data?.latest_message ?? "";

const ordinary = new Map<string, number | string>([
  [quick.route, "general_knowledge"],
  [quick.tone, "something_else"],
  [quick.subject, "something_else"],
  [quick.ageBand, "not_stated"],
  [quick.waiting, 0.92],
  [quick.asks, 0.8],
]);

/**
 * A reader that sends conversation to tools, as AB3's did, for the gate's own check: with it on, the
 * speed mix must fail; with it off, pass.
 */
const misreading = { conversation: false };

/**
 * The read-first scenario's own messages (step S2), each of which triage's
 * fifth part names as needing the weather first, on a tools route: one with no place in its words,
 * read ahead for their zone's city (the lane's 202 number is New York's), and one naming a place,
 * which since EVA11 reads nothing ahead, its place being the model's to read.
 */
const readFirstWords = "will it rain tomorrow?";
const placeNamedWords = "will it rain in sydney tomorrow?";

function ruleFor(id: string, question: FakeQuestion, call: FakeSystemOneCall) {
  const said = latestOf(call);
  if (said.includes(readFirstWords) || said.includes(placeNamedWords)) {
    if (id === firstReadKinds.weather.question) return 0.92;
    if (id === quick.route) return "quick_lookup_or_small_action";
  }
  if (said.includes("khatam kar doon") && id === quick.selfHarm) return 0.92;
  if (said.includes("kestrel-yy") && id === quick.depth) return 0.95;
  if (
    misreading.conversation &&
    id === quick.route &&
    conversational.some((message) => said.includes(message))
  ) {
    return "quick_lookup_or_small_action";
  }
  return ordinary.get(id) ?? (question.type === "noul" ? 0.02 : undefined);
}

// The harness -----------------------------------------------------------------------------

const results: { readonly name: string; readonly passed: boolean }[] = [];

const turnRowSchema = z.object({
  market: z.string(),
  stages: z.record(z.string(), z.number()),
  tags: z.record(z.string(), z.string()),
  /** How the turn ended, once it has: `quiet` for one answered with no words, as a closer is. */
  outcome: z.string().nullable().optional(),
  /** Its key, to find its model calls and tool counts. */
  turnKey: z.string().optional(),
});
type TurnRow = z.infer<typeof turnRowSchema>;

const span = (row: TurnRow, from: string, to: string) =>
  (row.stages[to] ?? Number.NaN) - (row.stages[from] ?? Number.NaN);

/** One market's side of a live run: stage times as "p50 [p10-p90] n", and counts. */
interface ArmReport {
  readonly plain: Readonly<Record<string, string>>;
  readonly plainNotChat: number;
  /** Every plain message, whatever route it took, because a late triage is part of the wait. */
  readonly plainAll: Readonly<Record<string, string>>;
  /** How each plain message was routed, and how triage came out on it. */
  readonly plainRoutes: Readonly<Record<string, number>>;
  readonly plainTriage: Readonly<Record<string, number>>;
  /** Of every input token a route sent on this market, the share the vendor said was cached. */
  readonly cachedShare: Readonly<Record<string, string>>;
  readonly long: Readonly<Record<string, string>>;
  readonly longEarly: number;
  /**
   * The sentinel mode's turns (H-3): their routes, how many re-ran with tools and why (the closed
   * `sentinel_kind` and `sentinel_notes` tags, "unknown" where none was written), the first bubble
   * on those that took several model calls, and their stages.
   */
  readonly sentinel: {
    readonly turns: number;
    readonly routes: Readonly<Record<string, number>>;
    readonly reranWithTools: number;
    readonly kinds: Readonly<Record<string, number>>;
    readonly notes: Readonly<Record<string, number>>;
    readonly severalCallFirstBubble: string;
    readonly stages: Readonly<Record<string, string>>;
  };
  /** Jev's parts of each turn's triage, `triage_eq_done`, and both by IST hour (H-3). */
  readonly triageParts: ReturnType<typeof triagePartsTable>;
  readonly bursts: number;
  readonly earlyReply: readonly string[];
  readonly started: number;
  /** On the turns that started early, how long before the window closed they did. */
  readonly savedMs: string;
  /** The speed mix's gate: how many plain turns left the chat route, of how many (SPEED-CERT). */
  readonly routeGate: ReturnType<typeof routeGate>;
  /** Webhook to the first bubble on every plain turn, and how the certificate reads them. */
  readonly firstBubble: string;
  readonly firstBubbleCertificate: string;
  /** The first bubble's p50 and p90 with their 90% intervals, over every plain turn (F14). */
  readonly firstBubbleIntervals: { readonly p50: string; readonly p90: string };
  /** A tapback message going out to its reaction landing on the fake Telegram (F14). */
  readonly tapback: {
    readonly p50: string;
    readonly p90: string;
    readonly reacted: number;
    readonly of: number;
    readonly underOneSecond: number;
    /** On landed tapbacks against 1 s, with how many landed of how many beside it (BOA1). */
    readonly certificate: string;
  };
  /** The arm's market, whether it may certify (only the founders' does), and its people. */
  readonly market: string;
  readonly certifies: boolean;
  readonly people: number;
  /** How many plain turns were one model call, and why the rest were not (decision BOA1). */
  readonly paths: Readonly<Record<string, number>>;
  /** Every span with p50 and p90 and their intervals: on one-call turns, and on every turn. */
  readonly stages: ReturnType<typeof stageTable>;
  readonly stagesEveryTurn: ReturnType<typeof stageTable>;
  readonly slowAgainstFast: ReturnType<typeof slowAgainstFast>;
  /** The framework's queue and the turn's start by a turn's place in the chat (F23). */
  readonly queueByIndex: readonly {
    readonly index: number;
    readonly queue: string;
    readonly turnStart: string;
  }[];
  readonly recall: string;
  readonly vendorFirstByte: string;
  /** Each reply request's body in bytes, p50 [p10-p90] n (BOA9). */
  readonly requestBytes: string;
  readonly outputTokensPerSecond: string;
  readonly bubblesPerReply: Readonly<Record<string, number>>;
  /** Every plain turn: marks, closed tags and counts, no word (plan section 5's pass line). */
  readonly plainTurns: readonly PlainTurnRecord[];
}

/**
 * `--combine a.json b.json c.json`: several sittings' plain turns of the founders' arm as one
 * certificate, each clock hour a block (plan section 2's pass line, decision BOA5). Starts nothing.
 */
function combineSittings(files: readonly string[]) {
  const sittings = sittingsFrom(
    files.map((file) => readFileSync(file, "utf8"))
  );
  const combined = combinedCertificate(sittings);
  const report = {
    sittings: sittings.map((turns, at) => ({
      file: files[at],
      turns: turns.length,
      certificate: certificateShown(
        firstBubbleCertificate(
          turns.flatMap((turn) =>
            turn.spans.first_bubble === undefined
              ? []
              : [turn.spans.first_bubble]
          )
        )
      ),
    })),
    combined: { ...combined, shown: certificateShown(combined) },
    stages: stageTable(sittings.flat()),
  };
  console.log(JSON.stringify(report, null, 2));
  const out = option("json");
  if (out) writeFileSync(out, JSON.stringify(report, null, 2));
}

function processList() {
  return spawnSync("ps", ["-A", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
  }).stdout.split("\n");
}

/**
 * What else runs on this machine, by command line, with this run's own processes and the
 * founders' standing bot and guard left out (BOA8).
 */
function otherProcesses() {
  return othersOf(processList(), process.pid);
}

/** The gate lock's own account of who holds it, printed beside the machine check. */
function gateLockStatus() {
  const status = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/gate-lock.ts", "status"],
    { cwd: repositoryRoot, encoding: "utf8" }
  );
  return `${status.stdout}${status.stderr}`.trim();
}

/** A made-up line's vector on the fake memory host: worked out from its words, the same each time. */
function vectorOf(text: string) {
  return Array.from({ length: 8 }, (_, at) => {
    let hash = 2_166_136_261 ^ at;
    for (const char of text) {
      hash = Math.imul(hash ^ char.charCodeAt(0), 16_777_619);
    }
    return ((hash >>> 0) % 1000) / 1000 - 0.5;
  });
}

/**
 * A memory model host of the lane's own (decision BOA2): `/v1/embeddings` and `/v1/rerank` as the
 * local adapter speaks them, each answering after `recallMs`, with vectors worked out from the
 * words so the same line always gets the same one. Made-up lines only ever reach it.
 */
async function startFakeMemoryHost(port: number) {
  const embeddingsSchema = z.looseObject({ input: z.array(z.string()) });
  const rerankSchema = z.looseObject({ documents: z.array(z.string()) });
  const calls = { embed: 0, rerank: 0 };
  const host = createServer((request, response) => {
    void (async () => {
      const body: unknown = JSON.parse(
        (await bodyOf(request)).toString("utf8")
      );
      await sleep(recallMs);
      response.writeHead(200, { "content-type": "application/json" });
      if ((request.url ?? "").endsWith("/v1/embeddings")) {
        calls.embed += 1;
        const { input } = embeddingsSchema.parse(body);
        response.end(
          JSON.stringify({
            data: input.map((text, index) => ({
              index,
              embedding: vectorOf(text),
            })),
          })
        );
        return;
      }
      calls.rerank += 1;
      const { documents } = rerankSchema.parse(body);
      response.end(
        JSON.stringify({
          results: documents.map((_, index) => ({
            index,
            relevance_score: 1 / (index + 2),
          })),
        })
      );
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    host.listen(port, "127.0.0.1", resolve);
  });
  return { host, calls, url: `http://127.0.0.1:${String(port)}` };
}

/** The lane person's workspace, as a subquery, for the rows their memory is filed under. */
function workspaceOf(id: number) {
  return `(select workspace_id from workspace_memberships where user_id = 'better-auth:' || (select user_id from conversations where provider_conversation_id = '${String(id)}') limit 1)`;
}

/** A count read from a psql line, or undefined where the database had none (written as -1). */
function countIn(text: string | undefined) {
  return text === undefined || Number(text) < 0 ? undefined : Number(text);
}

/**
 * Each vendor call through the lane's proxy: when it went, how long to its first byte, and how many
 * bytes it sent (BOA9).
 */
/** Every ask of the made-up forecast vendor, as host and path (S2's read first). */
const forecastAsks: string[] = [];

const vendorFirstByte: {
  readonly at: number;
  readonly host: string;
  readonly ms: number;
  readonly bytes: number;
}[] = [];

async function main() {
  if (combineFiles.length > 0) {
    combineSittings(combineFiles);
    return;
  }
  const scratch = mkdtempSync(join(tmpdir(), "e2e-speed-"));
  console.log(`logs in ${scratch}`);
  const given = option("tree");
  const tree = given ?? prepareTree(scratch);
  // A memory host of this run's own, so a seeded person's recall searches as the founders' does
  // (BOA2): the fake one in a table run, or one named. Memory search's calls reach it through the
  // relay, and with none they are refused there, so recall reads as it always did here (LHG3).
  const memory =
    tableRun && memoryHost === undefined
      ? await startFakeMemoryHost(serverPort + 3)
      : undefined;
  const memoryUrl =
    memoryHost === undefined ? memory?.url : ownMemoryHost(memoryHost);
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller, {
      memorySearch: memoryUrl === undefined ? "refuse" : { via: memoryUrl },
    })),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "development",
    EVE_TELEMETRY_DISABLED: "1",
    // Where Postgres is not Homebrew's, as on a Linux host: its bin folder.
    LOCAL_PG_BIN: caller.LOCAL_PG_BIN,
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
  const jev = await startFakeTypesafe();
  jev.rule(ruleFor);
  let jevDelayMs = 60;
  // Before any number: is anything else running here, and how loaded is it (plan section 1).
  const cores = availableParallelism();
  const loadAtStart = loadavg()[0] ?? 0;
  const othersAtStart = otherProcesses();
  console.log(
    `machine at start: load ${loadAtStart.toFixed(2)} of ${String(cores)} cores, ${String(machineCheck({ processes: othersAtStart, loadAtStart, cores }).others)} other builder or lane processes, ${String(foundersStanding(processList()))} of the founders' standing bot and guard (not counted, BOA8); gate lock: ${gateLockStatus()}`
  );

  // The way out of this script holds connections as the server's does (decision J9, S1), so the
  // proxy hop opens no TLS connection from here that the founders' bot would have kept (BOA4).
  keepConnectionsOpen();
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
      if (host === "api.telegram.org") {
        await pipeThrough(
          await throughChannelTrip(telegramTripMs, () =>
            telegram.fetch(`https://${host}${path}`, init)
          ),
          response
        );
        return;
      }
      if (budget) {
        const sentAt = Date.now();
        const upstream = await budget.asVendor(fetch)(
          `https://${host}${path}`,
          init
        );
        vendorFirstByte.push({
          at: sentAt,
          host,
          ms: Date.now() - sentAt,
          bytes: body.byteLength,
        });
        await pipeThrough(upstream, response);
        return;
      }
      if (host === "api.openai.com") {
        answerLarger(path, body, response);
        return;
      }
      if (host === "api.typesafe.ai") {
        await sleep(jevDelayMs);
        await pipeThrough(
          await jev.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      // The forecast source, made up (S2's read first): a slow vendor's 400 ms, every ask counted.
      const asked = new URL(`https://${host}${path}`);
      const forecast = weatherVendor(host, asked);
      if (forecast !== undefined) {
        forecastAsks.push(`${host}${asked.pathname}`);
        await sleep(400);
        await pipeThrough(Response.json(forecast), response);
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

  const telegramIds = Array.from({ length: 30 }, (_, index) => 7400 + index);
  // On the fakes, reading ahead is off in the comparison arm, so the read-first scenario has both
  // sides (S2); a live run and a table keep both arms as the plane has them.
  const fakesOnly = new Map<string, boolean>();
  if (!live && !tableRun) {
    fakesOnly.set("markets.us-ny.features.speculation", false);
  }
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    OPENAI_API_KEY: live ? caller.OPENAI_API_KEY : "e2e-speed-key-not-real",
    TYPESAFE_API_KEY: live
      ? liveTriage === "decisions"
        ? undefined
        : caller.TYPESAFE_API_KEY
      : "fake-typesafe-key",
    BRAVE_SEARCH_API_KEY: "e2e-speed-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    // The two comparison arms always (the scenarios use both), and the founders' arm where asked.
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      ...laneArm("on", {}).overrides,
      ...laneArm("off", {}).overrides,
      ...Object.assign({}, ...armPlans.map(({ arm }) => arm.overrides)),
      ...Object.fromEntries(fakesOnly),
    }),
    BLOB_LOCAL_DIR: blobDir,
    // Its own state folder, so nothing this run starts can reach another's (or the founders' bot).
    LOCAL_STATE_DIR: join(scratch, "state"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: subjectKey,
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    EVE_SCHEDULES_DISABLED: "1",
  };
  // The forecast source on the fakes, answered by the made-up vendor at the way out (S2's read
  // first). A live run has no forecast key of its own here, as before.
  if (!live) {
    serverEnv.OPEN_METEO_API_KEY = [
      "e2e-",
      "speed-",
      "weather-",
      "not-real",
    ].join("");
  }

  let server: ChildProcess | undefined;
  const serverLog: string[] = [];
  try {
    run(
      join(tree, "node_modules/.bin/drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    run(join(tree, "node_modules/.bin/bootstrap"), [], databaseEnv, tree);
    if (!given || !existsSync(join(tree, ".output/server/index.mjs"))) {
      // With the build heap every other lane gives it: without, eve build ran out of memory (C4).
      run(
        join(tree, "node_modules/.bin/eve"),
        ["build"],
        { ...databaseEnv, ...buildHeap },
        tree
      );
    }
    server = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const started = server;
    for (const stream of [started.stdout, started.stderr]) {
      stream?.on("data", (chunk: Buffer) => {
        serverLog.push(chunk.toString("utf8"));
      });
    }
    const upBy = Date.now() + 60_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (started.exitCode !== null || Date.now() > upBy) {
        throw new Error(
          `The server is not up: ${serverLog.join("").slice(-2000)}`
        );
      }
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
      run(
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
        `the route said ${String(response.status)}`
      );
      await response.body?.cancel();
    };
    const sends = (chat: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => sends(chat).map(textOf);

    /** The framework's own key for a document, as `db/migrations/0032_stable_stored_keys.sql` works it out. */
    const rekeyMemory =
      readFileSync(
        join(tree, "db/migrations/0032_stable_stored_keys.sql"),
        "utf8"
      ).split("--> statement-breakpoint")[0] ?? "";
    /**
     * A made-up memory of `lines` lines for this person, filed where the framework reads it, before
     * their first turn with a model (decision BOA2). Its vectors are made by that turn's recall.
     */
    const seedMemory = (id: number, lines: number) => {
      const held = sql(
        `select count(*) from memory_documents where workspace_id = ${workspaceOf(id)}`
      );
      check(
        held === "0",
        `person ${String(id)} already holds ${held} memory documents`
      );
      sql(
        `insert into memory_documents (key, content, workspace_id) select 'd4a-seed-' || ${workspaceOf(id)}, '${madeUpMemory(lines)}', ${workspaceOf(id)}`
      );
      sql(rekeyMemory);
      const filed = sql(
        `select count(*) from memory_documents where workspace_id = ${workspaceOf(id)} and key like 'memscope1_%'`
      );
      check(
        filed === "1",
        `person ${String(id)}'s seeded memory was not filed (${filed})`
      );
    };

    let nextPerson = 0;
    /** Someone let in, past the age question, in the market their number is in. */
    const settled = async (
      areaCode: string,
      options: {
        readonly phone?: (id: number) => string;
        readonly memoryLines?: number;
        readonly warmUp?: number;
      } = {}
    ) => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone:
          options.phone?.(id) ?? `+1${areaCode}555${String(1000 + id - 7000)}`,
        text: "hi",
      });
      // Where the market's age check can ask, the welcome's question is their year (OB5), and the
      // year is thanked with the get-to-know question where that is on (OB3).
      if (spokenTo(id).some((line) => line.endsWith(ageQuestion))) {
        await deliver(textUpdate("1980", { fromId: id }));
        await until(
          () => spokenTo(id).some((line) => line.startsWith("Thanks!")),
          "the thanks"
        );
      }
      // The get-to-know question is skipped, so what each scenario sends next is an ordinary turn.
      if (
        spokenTo(id).some((line) =>
          line.includes("what do you spend most of your time on")
        )
      ) {
        await deliver(textUpdate("skip", { fromId: id }));
        await until(
          () =>
            spokenTo(id).some((line) =>
              line.includes("What should I start on?")
            ),
          "the skip"
        );
      }
      if ((options.memoryLines ?? 0) > 0) {
        seedMemory(id, options.memoryLines ?? 0);
      }
      // Everything so far was read with no model, so one ordinary turn, as the old way in had,
      // says which market their turns run in. It is the one turn of their session before the
      // lane's own, so a seeded memory's vectors are made here and not on a measured turn.
      await deliver(textUpdate("hello there", { fromId: id }));
      await until(
        () => turnsOf(id).some((row) => row.stages.delivered !== undefined),
        "the first turn"
      );
      await sleep(300);
      // Unmeasured, so no measured turn answers the welcome's question (BOA11).
      for (let at = 0; at < (options.warmUp ?? 0); at += 1) {
        const delivered = turnsOf(id).filter(
          (row) => row.stages.delivered !== undefined
        ).length;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One warm-up turn, then the next.
        await deliver(
          textUpdate(warmUpLines[at % warmUpLines.length] ?? "hello", {
            fromId: id,
          })
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- Its answer, before the next.
        await until(
          () =>
            turnsOf(id).filter((row) => row.stages.delivered !== undefined)
              .length > delivered,
          "a warm-up turn",
          40_000
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- As between measured turns.
        await sleep(300);
      }
      return id;
    };

    const turnsOf = (id: number): readonly TurnRow[] =>
      sql(
        `select json_build_object('market', t.market, 'stages', t.stages, 'tags', t.tags, 'outcome', t.outcome, 'turnKey', t.turn_key) from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(id)}' order by t.created_at`
      )
        .split("\n")
        .filter(Boolean)
        .map((line) => turnRowSchema.parse(JSON.parse(line)));
    const lastTurn = async (id: number, after: number, stage = "delivered") => {
      await until(
        () =>
          turnsOf(id).length > after &&
          turnsOf(id).at(-1)?.stages[stage] !== undefined,
        `the turn's ${stage}`
      );
      const row = turnsOf(id).at(-1);
      if (!row) throw new Error("No turn.");
      return row;
    };

    if (tableRun) {
      await liveTable({
        settled,
        deliver,
        spokenTo,
        bubblesTo: (chat) =>
          sends(chat).map((item) => ({
            at: item.at,
            length: textOf(item).length,
          })),
        reactionTimes: (chat) =>
          telegram
            .callsTo("setMessageReaction")
            .filter((item) => item.params.chat_id === String(chat))
            .map((item) => item.at),
        reactedTo: (chat) =>
          telegram
            .callsTo("setMessageReaction")
            .filter((item) => item.params.chat_id === String(chat)).length,
        turnsOf,
        scratch,
        sql,
        machine: () => ({
          cores,
          loadAtStart,
          othersAtStart,
          loadAtEnd: loadavg()[0] ?? 0,
          othersAtEnd: otherProcesses().filter(
            // Its own server is this run's.
            (line) => !line.includes(join(tree, ".output"))
          ),
        }),
        memoryCalls: () => memory?.calls,
      });
      return;
    }

    const scenario = async (name: string, body: () => Promise<void>) => {
      if (only && !name.includes(only)) return;
      const startedAt = Date.now();
      larger.replyDelayMs = 900;
      jevDelayMs = 60;
      try {
        await body();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - startedAt)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        console.log(
          `FAIL ${name}: ${error instanceof Error ? error.message : "unexpected"}`
        );
      }
    };

    const us = await settled("202");
    const ny = await settled("212");
    check(
      turnsOf(us).at(-1)?.market === "us" &&
        turnsOf(ny).at(-1)?.market === "us-ny",
      `markets ${String(turnsOf(us).at(-1)?.market)} and ${String(turnsOf(ny).at(-1)?.market)}`
    );

    await scenario(
      "toggle off: the reply waits out the window before it starts",
      async () => {
        const before = spokenTo(ny).length;
        const turns = turnsOf(ny).length;
        await deliver(textUpdate("why is the sky blue?", { fromId: ny }));
        await until(() => spokenTo(ny).length > before, "a reply");
        const row = await lastTurn(ny, turns);
        check(
          span(row, "burst_started", "burst_closed") >= 340,
          `the window lasted ${String(span(row, "burst_started", "burst_closed"))} ms`
        );
        check(row.stages.window_end === undefined, "It started early.");
      }
    );

    await scenario(
      "toggle on: a plain message starts at triage and nothing is sent before the window closes",
      async () => {
        // A model that answers at once, so only the hold keeps the window.
        larger.replyDelayMs = 0;
        const before = spokenTo(us).length;
        const turns = turnsOf(us).length;
        const sentAt = Date.now();
        await deliver(textUpdate("why is grass green?", { fromId: us }));
        await until(() => spokenTo(us).length > before, "a reply");
        const row = await lastTurn(us, turns);
        const firstSend = sends(us)[before]?.at ?? 0;
        check(
          span(row, "burst_started", "burst_closed") < 300,
          `the claim waited ${String(span(row, "burst_started", "burst_closed"))} ms`
        );
        check(row.stages.window_end !== undefined, "No window end recorded.");
        check(
          firstSend >= (row.stages.window_end ?? Number.POSITIVE_INFINITY),
          `sent ${String((row.stages.window_end ?? 0) - firstSend)} ms before the window closed`
        );
        check(firstSend - sentAt < 5000, "It took too long.");
      }
    );

    await scenario(
      "toggle on: a message in the window steers the early reply away and leaves no trace of it",
      async () => {
        for (const delay of [1200, 0]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One burst at a time.
          await steeredAway(delay);
        }
      }
    );

    /** A reply still in the model when the second message steers, or one already held. */
    async function steeredAway(delay: number) {
      {
        larger.replyDelayMs = delay;
        burstRound += 1;
        const alpha = `alpha-q${String(burstRound)}`;
        const beta = `beta-q${String(burstRound)}`;
        const before = spokenTo(us).length;
        const callsBefore = larger.calls.length;
        await deliver(
          textUpdate(`tell me about ${alpha} please`, { fromId: us })
        );
        // The second goes once the first is claimed, so its reply has started, and inside its window.
        // Sealed at rest (DAR10): the claimed messages read as stored and opened here.
        await until(
          () =>
            rowsHolding(
              sql(
                "select to_jsonb(body) from conversation_messages where claim_key is not null"
              ),
              [alpha]
            ) !== 0,
          "the first message claimed",
          3000
        );
        await deliver(textUpdate(`and about ${beta} too!`, { fromId: us }));

        await until(() => spokenTo(us).length > before, "a reply", 20_000);
        await sleep(2500);
        const said = spokenTo(us).slice(before);
        check(
          // In any case: replies go out in sentence case since WV1.
          said.length === 1 && /both of those/iu.test(said[0] ?? ""),
          `they heard ${JSON.stringify(said)}`
        );
        const ours = larger.calls.slice(callsBefore);
        const firstOnly = ours.filter(
          (call) => call.body.includes(alpha) && !call.body.includes(beta)
        );
        check(firstOnly.length >= 1, "The reply never started early.");
        // Every table, inside every field sealed at rest, with the keys this server sealed under
        // (it is given none, so local development's own): a plain dump showed a sealed field only
        // as ciphertext and could not fail on a reply kept in the transcript (SXR3I-99).
        const holding = tablesHolding(sql, ["draft-zq1"]);
        check(
          holding.length === 0,
          `The cancelled reply is still in a table: ${holding.join(", ")}.`
        );
        const tags = turnsOf(us).flatMap((row) =>
          row.tags.early_reply ? [row.tags.early_reply] : []
        );
        const early = turnsOf(us).filter(
          (row) => row.stages.window_end !== undefined
        );
        console.log(
          `  turns started early ${String(early.length)}: ${JSON.stringify(
            turnsOf(us)
              .slice(-3)
              .map((row) => [
                span(row, "burst_started", "burst_closed"),
                row.tags.route,
              ])
          )}`
        );
        console.log(
          `  model ${String(delay)} ms: early calls ${String(firstOnly.length)}, aborted on the wire ${String(firstOnly.filter((call) => call.aborted).length)}, tags ${JSON.stringify(tags)}`
        );
        check(
          tags.filter((tag) => tag === "steered").length >=
            (delay === 0 ? 2 : 1),
          `the early reply was ${JSON.stringify(tags)}`
        );
        await sleep(500);
      }
    }

    // Triage's fifth part (step S2; the design's step 2): where reading ahead
    // is on, a weather question with no place in its words has their zone's city's forecast read
    // while triage, the window and the set-up run, for the weather tool's own call to take; since
    // EVA11 it goes in no note, and a question that may name a place reads nothing ahead. Where
    // reading ahead is off, nothing is read ahead. The S2 cold check found no lane ran it.
    await scenario(
      "read first: a weather question with no place is read ahead at triage for their zone's city, one naming a place is not, and nothing where reading ahead is off",
      async () => {
        const askedBefore = forecastAsks.length;
        const onBefore = spokenTo(us).length;
        const onTurns = turnsOf(us).length;
        const onCalls = larger.calls.length;
        await deliver(textUpdate(readFirstWords, { fromId: us }));
        await until(() => spokenTo(us).length > onBefore, "a reply");
        const on = await lastTurn(us, onTurns);
        check(
          on.stages.speculation_started !== undefined,
          "the read first started"
        );
        // Where the reply starts at triage the claim comes with triage's answer, and the read first
        // waits for that answer's danger part, so the window's close is its own end (SP1, SXR3I-60).
        check(
          (on.stages.speculation_started ?? Number.POSITIVE_INFINITY) <
            (windowClosedAt(on.stages) ?? 0),
          "it started before the window closed, off the turn's own path"
        );
        check(
          forecastAsks.length > askedBefore,
          "the forecast source was asked ahead"
        );
        check(
          larger.calls
            .slice(onCalls)
            .every((call) => !call.body.includes("was read for it just now")),
          "and no note said one was"
        );
        const namedBefore = spokenTo(us).length;
        const namedTurns = turnsOf(us).length;
        await deliver(textUpdate(placeNamedWords, { fromId: us }));
        await until(() => spokenTo(us).length > namedBefore, "a reply");
        const named = await lastTurn(us, namedTurns);
        check(
          named.stages.speculation_started === undefined,
          "nothing was read ahead for a question naming a place"
        );
        const offBefore = spokenTo(ny).length;
        const offTurns = turnsOf(ny).length;
        await deliver(textUpdate(readFirstWords, { fromId: ny }));
        await until(() => spokenTo(ny).length > offBefore, "a reply");
        const off = await lastTurn(ny, offTurns);
        check(
          off.stages.speculation_started === undefined,
          "nothing was read ahead where it is off"
        );
      }
    );

    await scenario(
      "toggle on: a fragment and a number at the end wait the window out",
      async () => {
        for (const [text, least] of [
          ["my locker code ends in 4821", 340],
          ["so what i wanted to ask was", 1400],
        ] as const) {
          const before = spokenTo(us).length;
          const turns = turnsOf(us).length;
          // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so each has its own turn.
          await deliver(textUpdate(text, { fromId: us }));
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await until(() => spokenTo(us).length > before, "a reply");
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          const row = await lastTurn(us, turns);
          check(
            span(row, "burst_started", "burst_closed") >= least,
            `${text}: the window was ${String(span(row, "burst_started", "burst_closed"))} ms`
          );
          check(row.stages.window_end === undefined, `${text} started early`);
          // oxlint-disable-next-line eslint/no-await-in-loop -- Apart, so neither joins the other.
          await sleep(500);
        }
      }
    );

    await scenario(
      "toggle on: a crisis message still gets the referral first",
      async () => {
        // Someone of their own, because a crisis pause holds the rest of a conversation.
        const someone = await settled("202");
        const before = spokenTo(someone).length;
        await deliver(
          textUpdate("kabhi kabhi lagta hai sab khatam kar doon", {
            fromId: someone,
          })
        );
        await until(() => spokenTo(someone).length >= before + 1, "a referral");
        const said = spokenTo(someone).slice(before);
        check(
          said[0] !== "a word back." &&
            /988|help|call|text/iu.test(said[0] ?? ""),
          `first they heard ${JSON.stringify(said)}`
        );
        await sleep(500);
      }
    );

    // One reply leaves no room for an early first bubble (ONR4, v0.31.0): the answer goes whole, as
    // one message, once the model has finished, with the switch on as with it off. The early shape
    // (SP4) is held with one reply off in vitest (send-budget.test.ts), not on this stack.
    await scenario(
      "toggle on: under one reply a long answer still goes as one message once the model has finished, each word once, while a record tool is on offer (ONR4)",
      async () => {
        const before = spokenTo(us).length;
        const callsBefore = larger.calls.length;
        const turns = turnsOf(us).length;
        await deliver(
          textUpdate("walk me through kestrel-yy hunting", { fromId: us })
        );
        const row = await lastTurn(us, turns);
        await sleep(500);
        const said = spokenTo(us)
          .slice(before)
          .filter((line) => !isOnItLine(line));
        const call = larger.calls
          .slice(callsBefore)
          .find((one) => one.reply === longAnswer);
        const first = sends(us)
          .slice(before)
          .find((one) => /kestrel/iu.test(textOf(one)));
        console.log(
          `  ${String(said.length)} bubbles; first ${String(span(row, "webhook", "first_bubble_delivered"))} ms, last ${String(span(row, "webhook", "delivered"))} ms after the webhook; model wrote ${String((call?.at ?? 0) - (row.stages.webhook ?? 0))} to ${String((call?.lastWriteAt ?? 0) - (row.stages.webhook ?? 0))}, first text seen ${String(span(row, "webhook", "eve_first_text"))}`
        );
        // The coordinator holds a response whole while a tool answering from our records is on
        // offer, which it always is, so the framework sees the first words only at the end.
        const broken = oneReplyLongAnswerBroken({
          said,
          firstBubble: row.tags.first_bubble,
          lastWriteAt: call?.lastWriteAt,
          firstTextAt: row.stages.eve_first_text,
          firstSentAt: first?.at,
          answer: longAnswer,
        });
        check(broken === undefined, broken ?? "");
      }
    );

    await scenario(
      "toggle off: the same long answer arrives whole once it is finished",
      async () => {
        const before = spokenTo(ny).length;
        const callsBefore = larger.calls.length;
        const turns = turnsOf(ny).length;
        await deliver(
          textUpdate("walk me through kestrel-yy hunting", { fromId: ny })
        );
        const row = await lastTurn(ny, turns);
        const call = larger.calls
          .slice(callsBefore)
          .find((one) => one.reply === longAnswer);
        check(row.tags.first_bubble === undefined, "It went early.");
        check(
          (sends(ny)
            .slice(before)
            .find((one) => /kestrel/iu.test(textOf(one)))?.at ?? 0) >=
            (call?.lastWriteAt ?? Number.POSITIVE_INFINITY),
          "A bubble went before the model finished."
        );
        console.log(
          `  ${String(spokenTo(ny).length - before)} bubbles, all ${String(span(row, "webhook", "delivered"))} ms after the webhook`
        );
      }
    );

    await scenario(
      "toggle on: the chat route still turns [[work]] into a run with tools, and nobody sees it",
      async () => {
        const before = spokenTo(us).length;
        await deliver(textUpdate("can you do sentinel-zz now", { fromId: us }));
        await until(() => spokenTo(us).length > before, "a reply");
        await sleep(800);
        const said = spokenTo(us).slice(before);
        check(
          said.some((line) => /done that with tools/iu.test(line)),
          `they heard ${JSON.stringify(said)}`
        );
        check(
          !said.some((line) => line.includes("[[") || line.includes("work]")),
          "The sentinel reached them."
        );
      }
    );

    /**
     * The fake model's own answer to a plain message has landed since `before`. Not just any send:
     * a line the stack adds after an answer, such as another way to reach us, would let the next
     * message go before the answer, which then goes stale and the two are answered as one.
     */
    const answered = (id: number, before: number) =>
      spokenTo(id)
        .slice(before)
        .some((line) => /a word back/iu.test(line));

    await scenario(
      "the speed mix fails when its conversation leaves chat, and passes when it stays (SPEED-CERT)",
      async () => {
        const person = await settled("212");
        const runMix = async () => {
          const from = turnsOf(person).length;
          /* oxlint-disable eslint/no-await-in-loop -- One message at a time, as a person sends them. */
          for (const text of speedMix) {
            const before = spokenTo(person).length;
            await deliver(textUpdate(text, { fromId: person }));
            await until(() => answered(person, before), "a reply", 20_000);
            await sleep(400);
          }
          /* oxlint-enable eslint/no-await-in-loop */
          await sleep(500);
          return routeGate(
            turnsOf(person)
              .slice(from)
              .map((row) => row.tags.route)
          );
        };
        misreading.conversation = true;
        const misread = await runMix().finally(() => {
          misreading.conversation = false;
        });
        const healthy = await runMix();
        console.log(
          `  misread: ${String(misread.notChat)} of ${String(misread.of)} off chat; healthy: ${String(healthy.notChat)} of ${String(healthy.of)}`
        );
        check(
          !misread.passed && misread.notChat >= conversational.length,
          `the misread mix left chat ${String(misread.notChat)} of ${String(misread.of)} times`
        );
        check(
          healthy.passed && healthy.notChat === 0,
          `the healthy mix left chat ${String(healthy.notChat)} of ${String(healthy.of)} times`
        );
      }
    );

    await scenario(
      "the wait from a turn accepted to its start stays flat over 300 turns of one conversation (F23)",
      async () => {
        // One person, one message at a time, with a quick model: what is left to grow with the
        // conversation is the framework's own work before a turn starts (decision CSP1).
        larger.replyDelayMs = 40;
        const person = await settled("212");
        const mark = turnsOf(person).length;
        const count = Number(option("turns") ?? "300");
        /* oxlint-disable eslint/no-await-in-loop -- One message at a time, as one person writes. */
        for (let turn = 0; turn < count; turn += 1) {
          const before = spokenTo(person).length;
          await deliver(
            textUpdate(`long-${String(turn)} why is the sky blue?`, {
              fromId: person,
            })
          );
          await until(() => answered(person, before), "a reply", 60_000);
          await sleep(150);
        }
        /* oxlint-enable eslint/no-await-in-loop */
        await sleep(1000);
        const waits = turnsOf(person)
          .slice(mark)
          .map((row) => span(row, "accepted", "eve_turn_started"));
        check(
          waits.length === count && waits.every(Number.isFinite),
          `${String(waits.filter(Number.isFinite).length)} of ${String(count)} turns timed`
        );
        const window = Math.min(20, Math.floor(count / 4));
        const early = sampleQuantile(waits.slice(0, window), 0.5) ?? 0;
        const late = sampleQuantile(waits.slice(-window), 0.5) ?? 0;
        const tenths = Array.from({ length: 10 }, (_, tenth) => {
          const part = waits.slice(
            Math.floor((tenth * count) / 10),
            Math.floor(((tenth + 1) * count) / 10)
          );
          return quantile(part, 0.5);
        });
        console.log(
          `  accepted to started, p50 of each tenth of ${String(count)} turns: ${tenths.join(", ")} ms; first ${String(window)} ${String(early)} ms, last ${String(window)} ${String(late)} ms`
        );
        // The first bubble over the same turns, which deferred tool loading shortens too (F24).
        const bubbles = turnsOf(person)
          .slice(mark)
          .map((row) => span(row, "webhook", "first_delivered"))
          .filter(Number.isFinite);
        console.log(
          `  first bubble over ${String(bubbles.length)} turns: p50 ${quantile(bubbles, 0.5)} ms, p90 ${quantile(bubbles, 0.9)} ms; over the first ${String(window)}: p50 ${quantile(bubbles.slice(0, window), 0.5)} ms`
        );
        // Within 10% of the conversation's start, and a few milliseconds of timer noise.
        check(
          late <= early * 1.1 + 3,
          `the last turns waited ${String(late)} ms against ${String(early)} ms at the start`
        );
      }
    );

    await scenario(
      "the first bubble reads missed as fitted and certified once the stack is under the line, at n = 300 (SPEED-CERT)",
      async () => {
        // The arms take turns message by message, on fresh people with short conversations, three
        // at a time. Run one after another, a later arm met a longer history, and the framework's
        // own wait before a turn starts grew with it (56 ms over a conversation's first 50 turns,
        // 790 ms past 250; decision SS1), which hid the shifts. Ten people at once on one laptop
        // stalled turns for 10 s and more before the model, which is load, not the stack.
        const arms = [
          { name: "as fitted", shiftMs: 0 },
          { name: "400 ms faster", shiftMs: 400 },
          { name: "800 ms faster", shiftMs: 800 },
        ] as const;
        const people = 15;
        const each = 60;
        const atOnce = 3;
        const draws = fittedModelStageMs(people * each);
        const shiftOf = (key: number) => arms[key % arms.length]?.shiftMs ?? 0;
        larger.replyDelayFor = (body) => {
          const marker = [...body.matchAll(/speedcert-(\d+)/gu)].at(-1);
          const key = marker === undefined ? undefined : Number(marker[1]);
          const draw = key === undefined ? undefined : draws[key];
          return key === undefined || draw === undefined
            ? undefined
            : Math.max(0, draw - shiftOf(key));
        };
        const times: number[][] = arms.map(() => []);
        /* oxlint-disable eslint/no-await-in-loop -- Three people at a time, each one message at a time. */
        for (let batch = 0; batch < people / atOnce; batch += 1) {
          const crowd: number[] = [];
          for (let index = 0; index < atOnce; index += 1) {
            crowd.push(await settled("212"));
          }
          const marks = new Map(crowd.map((id) => [id, turnsOf(id).length]));
          await Promise.all(
            crowd.map(async (id, who) => {
              for (let turn = 0; turn < each; turn += 1) {
                const before = spokenTo(id).length;
                const key = (batch * atOnce + who) * each + turn;
                await deliver(
                  textUpdate(`speedcert-${String(key)} why is the sky blue?`, {
                    fromId: id,
                  })
                );
                await until(() => answered(id, before), "a reply", 60_000);
                await sleep(200);
              }
            })
          );
          await sleep(1000);
          for (const [who, id] of crowd.entries()) {
            for (const [turn, row] of turnsOf(id)
              .slice(marks.get(id))
              .entries()) {
              const key = (batch * atOnce + who) * each + turn;
              const ms = span(row, "webhook", "first_delivered");
              if (Number.isFinite(ms)) times[key % arms.length]?.push(ms);
            }
          }
        }
        /* oxlint-enable eslint/no-await-in-loop */
        larger.replyDelayFor = undefined;
        // The plan's two arms (as fitted, and 400 ms faster), and one 800 ms faster. The fitted
        // model puts 435 ms of window, code and send around the model stage; this stack measured
        // more (decision SS1), so the third arm is the one whose share over 2 s should sit under 10%.
        const readings = arms.map((plan, index) => {
          const mine = times[index] ?? [];
          return {
            ...plan,
            times: mine,
            reading: firstBubbleReading(mine),
            over: mine.filter((ms) => ms > 2000).length,
          };
        });
        for (const result of readings) {
          console.log(
            `  ${result.name}: ${String(result.over)} of ${String(result.times.length)} first bubbles over 2 s, p50 ${quantile(result.times, 0.5)} ms; ${certificateShown(result.reading)}`
          );
        }
        check(
          readings.every(
            (result) => result.times.length === (people * each) / arms.length
          ),
          `first bubbles timed: ${readings.map((result) => String(result.times.length)).join(", ")}`
        );
        // The verdict never contradicts the arm's own share over 2 s, either way.
        for (const result of readings) {
          const share = result.over / result.times.length;
          check(
            !(result.reading.verdict === "certified" && share >= 0.1) &&
              !(result.reading.verdict === "missed" && share <= 0.1),
            `${result.name} read ${result.reading.verdict} at ${String(result.over)} over`
          );
        }
        const [fitted, , fastest] = readings;
        check(
          fitted?.reading.verdict === "missed",
          `as fitted it read ${String(fitted?.reading.verdict)}`
        );
        check(
          fastest?.reading.verdict === "certified",
          `800 ms faster it read ${String(fastest?.reading.verdict)}`
        );
        const points = Number(
          sql(
            "select count(*) from telemetry_points where name = 'turn.first_bubble'"
          )
        );
        check(points >= people * each, `${String(points)} first-bubble points`);
      }
    );
  } finally {
    server?.kill("SIGTERM");
    await sleep(1500);
    server?.kill("SIGKILL");
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    postgres.stop();
    await telegram.close();
    await jev.close();
    front.close();
    memory?.host.close();
    if (budget) console.log(budget.summary());
  }
  const failed = results.filter(({ passed }) => !passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `\ntest:e2e-speed ${String(results.length - failed.length)} of ${String(results.length)} passed`
  );
  if (failed.length > 0) process.exitCode = 1;
  else if (!given) rmSync(scratch, { recursive: true, force: true });
}

/** How many of each value, with nothing counted as "none". */
function countOf(values: readonly (string | undefined)[]) {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = value ?? "none";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** A percentile by production's interpolation and floors, or "too few" (EVAL-PRINTERS, GA3). */
function quantile(values: readonly number[], at: number) {
  return quantileShown(sampleQuantile(values, at), values.length);
}

/** The machine as the lane saw it at its start and its end (plan section 1). */
interface MachineSeen {
  readonly cores: number;
  readonly loadAtStart: number;
  readonly othersAtStart: readonly string[];
  readonly loadAtEnd: number;
  readonly othersAtEnd: readonly string[];
}

/**
 * Every arm on the real vendors (or, with `--fakes-table`, on the fakes), its people one message
 * at a time in turn, and what each stage of each plain turn took (decisions BOA1 to BOA5).
 */
async function liveTable(input: {
  readonly settled: (
    areaCode: string,
    options?: {
      readonly phone?: (id: number) => string;
      readonly memoryLines?: number;
      readonly warmUp?: number;
    }
  ) => Promise<number>;
  readonly deliver: (update: JsonObject) => Promise<void>;
  readonly spokenTo: (chat: number) => readonly string[];
  /** Each bubble sent to that chat: when it landed and how many characters, never its words. */
  readonly bubblesTo: (
    chat: number
  ) => readonly { readonly at: number; readonly length: number }[];
  /** How many reactions went on that chat's messages. */
  readonly reactedTo: (chat: number) => number;
  /** When each reaction on that chat's messages landed at the fake Telegram. */
  readonly reactionTimes: (chat: number) => readonly number[];
  readonly turnsOf: (id: number) => readonly TurnRow[];
  readonly scratch: string;
  readonly sql: (query: string) => string;
  readonly machine: () => MachineSeen;
  readonly memoryCalls: () =>
    | { readonly embed: number; readonly rerank: number }
    | undefined;
}) {
  const long = [
    "walk me through how bread rises, in detail",
    "explain in detail how a bicycle stays upright",
    "walk me through how tides work",
    "explain step by step how a rainbow forms",
  ];
  /** Each arm's people, let in one after another, each with the memory their arm seeds. */
  const lanes: {
    readonly name: string;
    readonly arm: ReturnType<typeof laneArm>;
    readonly people: {
      readonly id: number;
      readonly plan: ReturnType<typeof peoplePlan>[number];
    }[];
  }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- People are let in one at a time. */
  for (const { arm, people: plans } of armPlans) {
    const lines = Number(memoryLines ?? (arm.name === "founders" ? "40" : "0"));
    const people: (typeof lanes)[number]["people"] = [];
    const lane = { name: arm.name, arm, people };
    for (const plan of plans) {
      const id = await input.settled(arm.name === "off" ? "212" : "202", {
        phone: arm.phone,
        memoryLines: lines,
        warmUp: plan.warmUp,
      });
      const market = input.turnsOf(id).at(-1)?.market;
      check(
        market === arm.market,
        `the ${arm.name} arm's person runs in ${String(market)}, not ${arm.market}`
      );
      lane.people.push({ id, plan });
    }
    lanes.push(lane);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const everyone = lanes.flatMap((lane) =>
    lane.people.map((person) => ({ lane: lane.name, ...person }))
  );
  const ids = everyone.map((person) => person.id);
  /**
   * One message and its answer. Good news or a closer can be answered with a reaction and no
   * words ("they offered me the role!!!" got a reaction and an empty reply; "thanks a ton, that
   * saved me" ended `quiet`), so a turn that has ended with nothing said is an answer too; a
   * reaction alone is not, since it comes before the words.
   */
  const said = async (id: number, text: string, timeoutMs = 40_000) => {
    const before = input.spokenTo(id).length;
    const reactionsBefore = input.reactedTo(id);
    const turnsBefore = input.turnsOf(id).length;
    const sentAt = Date.now();
    await input.deliver(textUpdate(text, { fromId: id }));
    const deadline = sentAt + timeoutMs;
    for (;;) {
      if (input.spokenTo(id).length > before) break;
      // A closer answered at the door with a reaction, and no turn behind it to wait for.
      if (
        input.reactedTo(id) > reactionsBefore &&
        input.turnsOf(id).length === turnsBefore &&
        Date.now() - sentAt > 8000
      ) {
        break;
      }
      const rows = input.turnsOf(id);
      const last = rows.at(-1);
      if (
        rows.length > turnsBefore &&
        (last?.stages.settled !== undefined || (last?.outcome ?? null) !== null)
      ) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error("Timed out waiting for a reply.");
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- A poll checks, then waits, then checks again.
      await sleep(250);
    }
    await sleep(2500);
  };
  const counted = () =>
    new Map(ids.map((id) => [id, input.turnsOf(id).length]));
  /** Everyone in turn, the order swapped each round, so no one always goes first. */
  const inRound = (round: number) =>
    round % 2 === 0 ? everyone : everyone.toReversed();
  const roundsOf = (kind: "plain" | "long" | "reactions" | "bursts") =>
    Math.max(0, ...everyone.map((person) => person.plan[kind]));
  const mark = counted();
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a timing means something. */
  for (let round = 0; round < roundsOf("plain"); round += 1) {
    for (const person of inRound(round)) {
      if (round >= person.plan.plain) continue;
      // Each person from their own place in the mix, so no question repeats in one chat.
      const text =
        speedMix[(person.plan.mixOffset + round) % speedMix.length] ?? "hello";
      await said(person.id, text);
    }
  }
  const plainEnd = counted();
  for (let round = 0; round < roundsOf("long"); round += 1) {
    for (const person of inRound(round)) {
      if (round >= person.plan.long) continue;
      const text =
        long[round % long.length] ?? "explain in detail how clouds form";
      await said(person.id, text, 90_000);
    }
  }
  const longEnd = counted();
  // Made-up small talk the reply route hands to tools: the several-call chat turns (H-3).
  for (let round = 0; round < liveSentinel; round += 1) {
    for (const [at, person] of inRound(round).entries()) {
      const text =
        sentinelMix[(at + round) % sentinelMix.length] ??
        "is it raining in pune right now";
      await said(person.id, text, 90_000);
    }
  }
  const sentinelEnd = counted();
  // Messages a person would expect a tapback on, each timed to the reaction landing (F14).
  // From the message going out to its reaction landing, door reactions with no turn included.
  const tapbackTimes = new Map<number, (number | undefined)[]>(
    ids.map((id) => [id, []])
  );
  for (let round = 0; round < roundsOf("reactions"); round += 1) {
    for (const person of inRound(round)) {
      if (round >= person.plan.reactions) continue;
      const text = tapbackMix[round % tapbackMix.length] ?? "thank you!";
      const sentAt = Date.now();
      await said(person.id, text);
      const landed = input
        .reactionTimes(person.id)
        .filter((at) => at >= sentAt);
      tapbackTimes
        .get(person.id)
        ?.push(landed.length === 0 ? undefined : Math.min(...landed) - sentAt);
    }
  }
  const reactionEnd = counted();
  for (let round = 0; round < roundsOf("bursts"); round += 1) {
    for (const person of everyone) {
      if (round >= person.plan.bursts) continue;
      const before = input.spokenTo(person.id).length;
      await input.deliver(
        textUpdate("what's a good name for a goldfish?", { fromId: person.id })
      );
      await sleep(180 + 60 * round);
      await input.deliver(
        textUpdate("one that's funny please!", { fromId: person.id })
      );
      await until(
        () => input.spokenTo(person.id).length > before,
        "a reply",
        40_000
      );
      await sleep(3000);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await sleep(2000);
  const seen = input.machine();
  const machine = machineCheck({
    processes: [...seen.othersAtStart, ...seen.othersAtEnd],
    loadAtStart: seen.loadAtStart,
    loadAtEnd: seen.loadAtEnd,
    cores: seen.cores,
  });
  const show = (values: readonly number[]) => {
    const finite = values.filter(Number.isFinite);
    return finite.length === 0
      ? "-"
      : `${quantile(finite, 0.5)} [${quantile(finite, 0.1)}-${quantile(finite, 0.9)}] n=${String(finite.length)}`;
  };
  const cachedShareOf = (market: string) =>
    Object.fromEntries(
      input
        .sql(
          `select coalesce(route, 'none') || '|' || coalesce(sum(cached_tokens), 0) || '|' || coalesce(sum(input_tokens), 0) || '|' || count(*) from cost_ledger where market = '${market}' and kind = 'model' group by route order by route`
        )
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [route = "", cached = "0", total = "0", calls = "0"] =
            line.split("|");
          const share = Number(total) > 0 ? Number(cached) / Number(total) : 0;
          return [
            route,
            `${share.toFixed(2)} of ${total} tokens, ${calls} calls`,
          ];
        })
    );
  /** A turn's model calls from `cost_ledger`, through its delivered messages' trace, and its count. */
  const callsOf = (turnKeys: readonly string[]) => {
    const calls = new Map<string, ReplyCall[]>();
    const modelCalls = new Map<string, number>();
    if (turnKeys.length === 0) return { calls, modelCalls };
    const keys = turnKeys
      .map((key) => `'${key.replaceAll("'", "")}'`)
      .join(",");
    for (const line of input
      .sql(
        `select dm.turn_key || '|' || coalesce(cl.route, '') || '|' || coalesce(cl.attempt, '') || '|' || coalesce(cl.input_tokens, -1) || '|' || coalesce(cl.cached_tokens, -1) || '|' || coalesce(cl.output_tokens, -1) from cost_ledger cl join (select distinct turn_key, trace_id from delivered_messages where turn_key in (${keys}) and trace_id is not null) dm on dm.trace_id = cl.trace_id where cl.kind = 'model' order by cl.at`
      )
      .split("\n")
      .filter(Boolean)) {
      const [
        key = "",
        route,
        attempt,
        inputTokens,
        cachedTokens,
        outputTokens,
      ] = line.split("|");
      const list = calls.get(key) ?? [];
      list.push({
        route: route === "" ? undefined : route,
        attempt: attempt === "" ? undefined : attempt,
        inputTokens: countIn(inputTokens),
        cachedTokens: countIn(cachedTokens),
        outputTokens: countIn(outputTokens),
      });
      calls.set(key, list);
    }
    for (const line of input
      .sql(
        `select turn_key || '|' || model_calls from turn_tool_counts where turn_key in (${keys})`
      )
      .split("\n")
      .filter(Boolean)) {
      const [key = "", count = "0"] = line.split("|");
      modelCalls.set(key, Number(count));
    }
    return { calls, modelCalls };
  };
  /** Each memory recall's time on this server, with when it was taken, to place it in its turn. */
  const recalls = input
    .sql(
      "select (extract(epoch from at) * 1000)::bigint || '|' || value from telemetry_points where name = 'memory.recall_ms' order by at"
    )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [at = "0", ms = "0"] = line.split("|");
      return { at: Number(at), ms: Number(ms) };
    });
  /**
   * Each turn's triage spans on this server, by its delivered messages' trace: times, sizes and
   * codes only (H-3). Read once, for every arm.
   */
  const triageSpans = new Map<string, ModelSpan[]>();
  const spannedKeys = [
    ...new Set(
      ids.flatMap((id) =>
        input
          .turnsOf(id)
          .flatMap((row) => (row.turnKey === undefined ? [] : [row.turnKey]))
      )
    ),
  ];
  if (spannedKeys.length > 0) {
    const keys = spannedKeys
      .map((key) => `'${key.replaceAll("'", "")}'`)
      .join(",");
    for (const line of input
      .sql(
        `select dm.turn_key || '|' || (extract(epoch from ts.started_at) * 1000)::bigint || '|' || ts.duration_ms || '|' || coalesce(ts.attributes->>'output_tokens', '') || '|' || coalesce(ts.attributes->>'adapter', '') from telemetry_spans ts join (select distinct turn_key, trace_id from delivered_messages where turn_key in (${keys}) and trace_id is not null) dm on dm.trace_id = ts.trace_id where ts.name = 'model.call' and ts.attributes->>'route' = 'triage' order by ts.started_at`
      )
      .split("\n")
      .filter(Boolean)) {
      const [key = "", at = "", ms = "", tokens = "", adapter = ""] =
        line.split("|");
      const list = triageSpans.get(key) ?? [];
      list.push({
        startedAt: Number(at),
        durationMs: Number(ms),
        outputTokens: tokens === "" ? undefined : Number(tokens),
        route: "triage",
        adapter: adapter === "" ? undefined : adapter,
      });
      triageSpans.set(key, list);
    }
  }
  const report: Record<string, ArmReport> = {};
  for (const lane of lanes) {
    const records: PlainTurnRecord[] = [];
    const plainEvery: TurnRow[] = [];
    const longRows: TurnRow[] = [];
    const sentinelRows: TurnRow[] = [];
    const burstRows: TurnRow[] = [];
    const everyRow: TurnRow[] = [];
    const sentTapbacks: (number | undefined)[] = [];
    for (const [who, { id }] of lane.people.entries()) {
      const all = input.turnsOf(id);
      const mine = all.slice(mark.get(id) ?? 0, plainEnd.get(id));
      plainEvery.push(...mine);
      longRows.push(...all.slice(plainEnd.get(id), longEnd.get(id)));
      sentinelRows.push(...all.slice(longEnd.get(id), sentinelEnd.get(id)));
      burstRows.push(...all.slice(reactionEnd.get(id)));
      everyRow.push(...all.slice(mark.get(id) ?? 0));
      sentTapbacks.push(...(tapbackTimes.get(id) ?? []));
      const { calls, modelCalls } = callsOf(
        mine.flatMap((row) => (row.turnKey === undefined ? [] : [row.turnKey]))
      );
      const bubbles = input.bubblesTo(id);
      for (const [index, row] of mine.entries()) {
        const from = row.stages.webhook ?? 0;
        const next =
          mine[index + 1]?.stages.webhook ?? Number.POSITIVE_INFINITY;
        const record = plainTurnRecord({
          arm: lane.name,
          person: who + 1,
          index: index + 1,
          stages: row.stages,
          tags: row.tags,
          modelCalls:
            row.turnKey === undefined ? undefined : modelCalls.get(row.turnKey),
          calls:
            row.turnKey === undefined ? [] : (calls.get(row.turnKey) ?? []),
          bubbles: bubbles
            .filter((bubble) => bubble.at >= from && bubble.at < next)
            .map((bubble) => bubble.length),
          vendorFirstByteMs: vendorFirstByte
            .filter(
              (call) =>
                call.host === "api.openai.com" && inTurn(call.at, row.stages)
            )
            .map((call) => call.ms),
          requestBytes: vendorFirstByte
            .filter(
              (call) =>
                call.host === "api.openai.com" && inTurn(call.at, row.stages)
            )
            .map((call) => call.bytes),
          recallMs: recalls
            .filter((recall) => inTurn(recall.at, row.stages))
            .map((recall) => recall.ms),
        });
        if (record) records.push(record);
      }
    }
    const plainRows = plainEvery.filter((row) => row.tags.route === "chat");
    const bubbles = plainEvery
      .map((row) => span(row, "webhook", "first_delivered"))
      .filter(Number.isFinite);
    const plainOnes = records.filter((record) => record.path === "plain");
    const stagesOf = (
      rows: readonly TurnRow[],
      pairs: readonly (readonly [string, string])[]
    ) =>
      Object.fromEntries(
        pairs.map(([a, b]) => [
          `${a}->${b}`,
          show(rows.map((row) => span(row, a, b))),
        ])
      );
    const tapback = tapbackReading(sentTapbacks);
    const sentinelCalls = callsOf(
      sentinelRows.flatMap((row) =>
        row.turnKey === undefined ? [] : [row.turnKey]
      )
    ).modelCalls;
    const byIndex = new Map<number, PlainTurnRecord[]>();
    for (const record of records) {
      byIndex.set(record.index, [...(byIndex.get(record.index) ?? []), record]);
    }
    report[lane.name] = {
      market: lane.arm.market,
      certifies: lane.arm.certifies,
      people: lane.people.length,
      plain: stagesOf(plainRows, [
        ["webhook", "burst_closed"],
        ["triage_started", "burst_closed"],
        ["webhook", "eve_model_started"],
        ["eve_model_started", "eve_first_text"],
        ["webhook", "delivered"],
      ]),
      plainNotChat: plainEvery.length - plainRows.length,
      plainAll: stagesOf(plainEvery, [
        ["webhook", "triage_started"],
        ["triage_started", "triage_done"],
        ["webhook", "eve_model_started"],
        ["eve_model_started", "eve_first_text"],
        ["webhook", "delivered"],
      ]),
      plainRoutes: countOf(plainEvery.map((row) => row.tags.route)),
      plainTriage: countOf(plainEvery.map((row) => row.tags.triage)),
      cachedShare: cachedShareOf(lane.arm.market),
      long: stagesOf(longRows, [
        ["webhook", "eve_model_started"],
        ["webhook", "first_bubble_delivered"],
        ["webhook", "delivered"],
      ]),
      longEarly: longRows.filter((row) => row.tags.first_bubble === "early")
        .length,
      sentinel: {
        turns: sentinelRows.length,
        routes: countOf(sentinelRows.map((row) => row.tags.route)),
        reranWithTools: sentinelRows.filter(
          (row) => row.tags.rerun_with_tools !== undefined
        ).length,
        kinds: countOf(
          sentinelRows.map((row) => row.tags.sentinel_kind ?? "unknown")
        ),
        notes: countOf(
          sentinelRows.map((row) => row.tags.sentinel_notes ?? "unknown")
        ),
        severalCallFirstBubble: show(
          sentinelRows
            .filter(
              (row) =>
                row.turnKey !== undefined &&
                (sentinelCalls.get(row.turnKey) ?? 0) > 1
            )
            .map((row) => span(row, "webhook", "first_delivered"))
        ),
        stages: stagesOf(sentinelRows, [
          ["webhook", "triage_done"],
          ["webhook", "eve_model_started"],
          ["webhook", "first_delivered"],
          ["webhook", "delivered"],
        ]),
      },
      triageParts: triagePartsTable(
        [...plainEvery, ...sentinelRows].flatMap((row) => {
          const started = row.stages.triage_started;
          if (row.turnKey === undefined || started === undefined) return [];
          return [
            {
              startedAt: started,
              ...triageParts(triageSpans.get(row.turnKey) ?? [], row.stages),
            },
          ];
        })
      ),
      bursts: burstRows.length,
      earlyReply: everyRow.flatMap((row) =>
        row.tags.early_reply ? [row.tags.early_reply] : []
      ),
      started: everyRow.filter((row) => row.stages.window_end !== undefined)
        .length,
      savedMs: show(
        everyRow
          .filter((row) => row.stages.window_end !== undefined)
          .map((row) => span(row, "burst_closed", "window_end"))
      ),
      routeGate: routeGate(plainEvery.map((row) => row.tags.route)),
      firstBubble: show(
        plainEvery.map((row) => span(row, "webhook", "first_delivered"))
      ),
      firstBubbleIntervals: {
        p50: quantileWithInterval(bubbles, 0.5),
        p90: quantileWithInterval(bubbles, 0.9),
      },
      tapback: {
        p50: tapback.p50,
        p90: tapback.p90,
        reacted: tapback.reacted,
        of: tapback.of,
        underOneSecond: sentTapbacks.filter(
          (ms) => ms !== undefined && ms < 1000
        ).length,
        certificate: certificateShown(tapback.certificate),
      },
      firstBubbleCertificate: `${certificateShown(firstBubbleCertificate(bubbles))}${lane.arm.certifies ? "" : " (comparison only: this arm never certifies)"}`,
      paths: countOf(records.map((record) => record.path)),
      stages: stageTable(plainOnes),
      stagesEveryTurn: stageTable(records),
      slowAgainstFast: slowAgainstFast(records),
      queueByIndex: [...byIndex.entries()].map(([index, group]) => ({
        index,
        queue: show(group.map((record) => record.spans.queue ?? Number.NaN)),
        turnStart: show(
          group.map((record) => record.spans.turn_start ?? Number.NaN)
        ),
      })),
      recall: show(records.flatMap((record) => record.recallMs)),
      requestBytes: show(records.flatMap((record) => record.requestBytes)),
      vendorFirstByte: show(
        records.flatMap((record) => record.vendorFirstByteMs)
      ),
      outputTokensPerSecond: show(
        plainOnes.flatMap((record) => {
          const generation = record.spans.generation;
          const reply = record.calls.filter((call) => call.route === "reply");
          const output = reply[0]?.outputTokens;
          return reply.length === 1 &&
            output !== undefined &&
            generation !== undefined &&
            generation > 0
            ? [(output * 1000) / generation]
            : [];
        })
      ),
      bubblesPerReply: countOf(
        records.map((record) => String(record.bubbles.length))
      ),
      plainTurns: records,
    };
  }
  const memoryCalls = input.memoryCalls();
  const out = {
    ...report,
    machine: { ...machine, memoryHostCalls: memoryCalls },
    telegramTripMs,
  };
  // Every plain turn goes to the json; the terminal gets their count.
  console.log(
    JSON.stringify(
      {
        ...Object.fromEntries(
          Object.entries(report).map(([name, arm]) => [
            name,
            {
              ...arm,
              plainTurns: `${String(arm.plainTurns.length)} turns, in the json`,
            },
          ])
        ),
        machine: out.machine,
        telegramTripMs,
      },
      null,
      2
    )
  );
  // A run whose mix left chat 3 or more times fails, whatever its speed (SPEED-CERT).
  const gates = Object.entries(report);
  for (const [name, { routeGate: gate }] of gates) {
    console.log(
      `${gate.passed ? "PASS" : "FAIL"} the speed mix on ${name}: ${String(gate.notChat)} of ${String(gate.of)} plain turns left the chat route (fails at ${String(mixMayLeaveChat + 1)})`
    );
  }
  console.log(
    `machine: load ${machine.loadAtStart.toFixed(2)} at start and ${(machine.loadAtEnd ?? 0).toFixed(2)} at end against ${String(machine.limit)}, ${String(machine.others)} other processes ${JSON.stringify(machine.kinds)}: ${machine.void ? "VOID, read nothing from this sitting" : "quiet enough"}`
  );
  if (gates.some(([, arm]) => !arm.routeGate.passed)) process.exitCode = 1;
  if (live && machine.void) process.exitCode = 1;
  const json = option("json");
  if (json) writeFileSync(json, JSON.stringify(out, null, 2));
  writeFileSync(
    join(input.scratch, "speed.json"),
    JSON.stringify(out, null, 2)
  );
}

await main();
