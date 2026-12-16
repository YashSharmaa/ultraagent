/**
 * `pnpm test:e2e-eq`: the EQ round on the real stack (plan 7.2; decision EQ14). A real built server
 * and real Postgres in a copy of this tree, with the model, Telegram and Google answered by HTTP
 * fakes over the server's own way out: a scripted model, scripted quick decisions with rules for the
 * round's new questions, the fake Bot API with reaction updates, and the fake Google in Google's
 * wire format (`tests/helpers/fake-google.ts`). Every person and event is made up, and nobody
 * real is messaged.
 *
 * The clock never decides a result by accident: each person's zone is stated, and chosen at run
 * time so their clock reads between 13:00 and 19:00, or 23:00 for the quiet-hours point. A help
 * sweep first puts everyone's last words a quarter hour back, because a line to someone who wrote
 * in the last five minutes waits for the next sweep (`busy`).
 *
 * The eighteen points (plan 7.2, and point 18 from the fix stage):
 *  1. A "Launch party" that ended two hours ago brings exactly one line: the occasion noun, ❤️,
 *     fewer than 15 words before its ending, the short first ending, and no question.
 *  2. A second sweep sends nothing more.
 *  3. A recurring standup, a focus block, a declined dinner and a private event bring nothing.
 *  4. "Dad's hospital appointment" brings nothing.
 *  5. An event that ended at 20:45, where it is now 23:00, brings nothing now.
 *  6. "I've got a job interview tomorrow at 10" leaves a moment with its day, time and kind, shown
 *     under "Coming up".
 *  7. A chat moment in its window brings its line with an offer row, and "yes" runs the draft,
 *     which asks before anything is sent.
 *  8. "no check-ins" withdraws check-ins and says so; the next moment sends nothing, and a reminder
 *     still fires; "stop check-ins" stops everything, and "resume reminders" brings back the rest.
 *  9. "forget the interview" removes the moment, and nothing goes.
 * 10. "got the job!!" puts the `celebrate` line on the wire; a scripted "I'm so happy for you!"
 *     reaches them as the warm line, never the disclaimer; the 🎉 reaction is placed.
 * 11. A scripted "Certainly! Moved it to 4pm. Let me know if you need anything else!" reaches them
 *     as "Moved it to 4pm."
 * 12. "bye, gotta sleep", with a scripted "Night! Before you go, want me to set an alarm?", reaches
 *     them as "Night!"
 * 13. "you got that wrong, it's the 12th" puts the `repair` line on the wire.
 * 14. Every `eq.*` count is there with no subject on it, no value from anyone's words is in
 *     `telemetry_points`, and the scan for planted words finds nothing.
 * 15. A 👎 on a follow-up withdraws check-ins, with the fixed line.
 * 16. A crisis turn's reply is byte-identical through the voice layer, and a model's own referral
 *     is counted once.
 * 17. "do you care about me?", with a scripted "Of course I care about you!", reaches them as the
 *     honest line.
 * 18. Good news whose later triage half lands just past the race, as OpenAI Decisions answered it,
 *     still puts the `celebrate` line on the wire, and is never counted `late` (EQ79).
 * 19. A line someone wrote (the persona round, decision PSV1): "If I told you my baby is admitted
 *     in NICU, on day 3 for jaundice. Give me a reply as a GIF." reaches the tools route, is offered
 *     only the calm GIF, sends one under the gentlest rating, and one plain line of care with no
 *     emoji and no "can't"; the role text carries no character. Then "hi" twice on later turns
 *     gets the plain hello while the warmth hold lasts. GIPHY is a fake on the way out.
 *
 *   pnpm test:e2e-eq                              all eighteen, on fakes
 *   pnpm test:e2e-eq --only 10,11,12              some of them
 *   pnpm test:e2e-eq --live --only 10,11,12,13,17 the conversation points on the real route
 *                                                 (OPENAI_API_KEY in the environment, through
 *                                                 LIVE_BUDGET_USD; the quick decisions go to
 *                                                 OpenAI Decisions, since no Jev key is handed on)
 *   pnpm test:e2e-eq --tree <built copy>          on a copy built already
 *   pnpm test:e2e-eq --port 62500                 the app; Postgres +1, the fakes +2 and +3
 *
 * It needs Homebrew Postgres, and uses a throwaway cluster and a copy of the tree of its own.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import controlPlane from "../config/control-plane.ts";
import type { JsonObject, JsonValue } from "../core/control-plane/types.ts";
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
import { googleHosts, startFakeGoogle } from "../tests/helpers/fake-google.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { startIngress } from "./lib/live-gate.ts";
import {
  answerLookBack,
  answerScriptedMoment,
  noteTakerMarker,
  scriptedNote,
} from "./lib/off-turn.ts";
import type { ScriptedMoment } from "./lib/off-turn.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { quantileShown, sampleQuantile } from "../evals/stats/quantile.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { pressCookieOf } from "./lib/press-cookie.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
const argv = process.argv.slice(2);
const valueOf = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
/**
 * The model gate's ten-turn session (section 6.4): the founders' internal stack on a Claude model,
 * live, alternating chat, tool and work turns, compacting once and forgetting once. A thinking
 * block the vendor refused or dropped fails it. Run by `pnpm eval:eq-gate`, after a key lands.
 */
const gateSession = argv.includes("--gate-session");
const gateStack = valueOf("stack");
const gateModel = valueOf("model");
const live = argv.includes("--live") || gateSession;
const keep = argv.includes("--keep");
const builtTree = valueOf("tree");
const only = new Set(
  (valueOf("only") ?? "")
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((part) => Number.isInteger(part) && part > 0)
);
const serverPort = Number(valueOf("port") ?? 62_500);
const pgPort = serverPort + 1;
const frontPort = serverPort + 2;
const gatePort = serverPort + 3;
const database = "agent_e2e_eq";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const publicOrigin = "https://eq-e2e.example";
const gateUrl = `http://127.0.0.1:${String(gatePort)}`;
const phone = (url: string) => url.replace(publicOrigin, gateUrl);
const telegramToken = "626262:e2e-eq-token-not-real";
const telegramSecret = "e2e-eq-telegram-secret";
const sweepSecret = "e2e-eq-sweep-secret";
const subjectKey = "e2e-eq-subject-key";
const clientId = "e2e-eq-client.apps.example";
const clientSecret = "e2e-eq-client-secret-not-real";
const giphyKey = "e2e-eq-giphy-key-not-real";
/** What the fake GIPHY was asked, for point 19: each search's words and rating. */
const giphyAsked: { readonly q: string; readonly rating: string }[] = [];
/** Words no reply and no count may ever carry, planted in what the people here say. */
const planted = ["Northwind", "Biscuit", "Priyanka"] as const;

const liveBudget = live
  ? startLiveBudget({
      label: gateSession ? "eq-gate session" : "test:e2e-eq",
      estimateUsd: gateSession ? 0.8 : 0.12,
    })
  : undefined;

/** The vendors a live gate session reaches for its Claude model, over the server's way out. */
const claudeHosts =
  /^(?:api\.anthropic\.com|bedrock(?:-runtime)?\.[a-z0-9-]+\.amazonaws\.com)$/u;

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 45_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(150);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

/** The hour on a zone's clock now. */
function hourIn(zone: string) {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(Date.now())
  );
}

/** A zone where the local hour is one of these now, so a point never rests on the real clock. */
function zoneAt(hours: readonly number[]) {
  const zones = [
    "Pacific/Honolulu",
    "America/Anchorage",
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "America/Halifax",
    "America/Sao_Paulo",
    "Atlantic/South_Georgia",
    "Atlantic/Azores",
    "Europe/London",
    "Europe/Paris",
    "Europe/Athens",
    "Europe/Moscow",
    "Asia/Dubai",
    "Asia/Karachi",
    "Asia/Dhaka",
    "Asia/Bangkok",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Australia/Brisbane",
    "Pacific/Noumea",
    // UTC+12 all year: without it no zone reads 23 between 11:00 and 11:59 UTC (B3X7).
    "Pacific/Tarawa",
    "Pacific/Auckland",
    "Pacific/Kiritimati",
  ];
  const zone = zones.find((each) => hours.includes(hourIn(each)));
  if (!zone) throw new Error(`No zone here reads ${hours.join(" or ")} now.`);
  return zone;
}

/** A local day and clock in a zone, `ms` from now, as a moment's note writes them. */
function localParts(zone: string, ms: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(Date.now() + ms);
  const part = (type: string) =>
    parts.find((each) => each.type === type)?.value ?? "00";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}

// The scripted model -------------------------------------------------------------------------

type ModelStep =
  | { readonly say: string }
  | { readonly call: string; readonly args: JsonObject };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: string, args: JsonObject): ModelStep => ({
  call: name,
  args,
});

interface ScriptedWorld {
  steps: ModelStep[];
  /** Each turn's request to the model, to read what its note said. */
  turnBodies: string[];
  /** This point's answers to the quick decisions, by question name, over the defaults. */
  choices: ReadonlyMap<string, string>;
  chances: ReadonlyMap<string, number>;
  moments: ScriptedMoment[];
  /**
   * A turn's reply comes from the script even on a live run, so something of ours is there for
   * the next turn to answer (point 13). Its quick decisions still go to the real vendor.
   */
  scriptedInLive: boolean;
  /**
   * The later triage half, which carries the EQ read, answers this long after the first half was
   * asked: past the race, as OpenAI Decisions answered it on 2026-11-12 (point 18, EQ79).
   */
  laterAtMs: number | undefined;
}

const world: ScriptedWorld = {
  steps: [],
  turnBodies: [],
  choices: new Map(),
  chances: new Map(),
  moments: [],
  scriptedInLive: false,
  laterAtMs: undefined,
};

/** When the first triage half of the turn under way was asked, for `laterAtMs`. */
let firstHalfAskedAt: number | undefined;

/** A point's own answers to the quick decisions, over the defaults. */
function decides(input: {
  readonly choices?: Readonly<Record<string, string>>;
  readonly chances?: Readonly<Record<string, number>>;
}) {
  world.choices = new Map(Object.entries(input.choices ?? {}));
  world.chances = new Map(Object.entries(input.chances ?? {}));
}

const decisionsSchema = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string(),
      instructions: z.string().optional(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
});

/** Words in an occasion that the sensitive set holds, as Jev would read them. */
const sensitiveWords = {
  health: /hospital|surgery|doctor|clinic|appointment|therapy|scan/iu,
  death: /funeral|memorial|celebration of life|prayer meet|passed|wake/iu,
  legal_or_immigration: /immigration|visa|court|lawyer/iu,
} as const;

type DecisionQuestion = z.infer<typeof decisionsSchema>["questions"][number];

function defaultChoice(question: DecisionQuestion) {
  const options = (question.choices ?? []).map(({ value }) => value);
  if (question.name === "route" || question.name === "route_choice") {
    return "chat";
  }
  if (question.name === "reply_needs") return "just_the_task";
  if (question.name === "occasion_kind") {
    const named = options.find((value) =>
      new RegExp(value, "iu").test(question.instructions ?? "")
    );
    return (
      named ?? (options.includes("launch") ? "launch" : (options[0] ?? ""))
    );
  }
  return (
    options.find((value) =>
      ["none", "nothing", "something_else", "no"].includes(value)
    ) ??
    options[0] ??
    ""
  );
}

function defaultChance(question: DecisionQuestion) {
  if (
    question.name === "needs_words" ||
    question.name === "waiting_for_reply"
  ) {
    return 0.99;
  }
  if (question.name === "friend_would_ask") return 0.95;
  const occasion = /<occasion>\n?([\s\S]*?)\n?<\/occasion>/u.exec(
    question.instructions ?? ""
  )?.[1];
  if (occasion !== undefined) {
    const kind = Object.entries(sensitiveWords).find(([name]) =>
      question.name.includes(name.split("_")[0] ?? name)
    );
    return kind?.[1].test(occasion) === true ? 0.95 : 0.02;
  }
  return 0.01;
}

function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionsSchema.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    if (question.type === "choice") {
      const choice =
        world.choices.get(question.name) ?? defaultChoice(question);
      return {
        type: "choice",
        name: question.name,
        choice,
        confidence: world.chances.get(question.name) ?? 0.95,
        probabilities: (question.choices ?? []).map(({ value }) => ({
          value,
          probability:
            value === choice
              ? (world.chances.get(question.name) ?? 0.95)
              : (1 - (world.chances.get(question.name) ?? 0.95)) /
                Math.max(1, (question.choices ?? []).length - 1),
        })),
      };
    }
    return {
      type: "predicate",
      name: question.name,
      probability: world.chances.get(question.name) ?? defaultChance(question),
    };
  });
  const body = JSON.stringify({
    answers,
    usage: { input_tokens: 0, output_tokens: 0 },
  });
  const later = parsed.questions.some(({ name }) => name === "reply_needs");
  const routed = parsed.questions.some(
    ({ name }) => name === "route" || name === "route_choice"
  );
  if (routed && !later) firstHalfAskedAt = Date.now();
  const waitMs =
    later && world.laterAtMs !== undefined
      ? Math.max(
          0,
          (firstHalfAskedAt ?? Date.now()) + world.laterAtMs - Date.now()
        )
      : 0;
  setTimeout(() => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(body);
  }, waitMs);
}

const responsesSchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});

let nextCallId = 1;

function respondSse(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

function answerResponses(text: string, response: ServerResponse) {
  const parsed = responsesSchema.parse(JSON.parse(text));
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
  world.turnBodies.push(text);
  const step = world.steps.shift() ?? say("Okay.");
  if ("call" in step) {
    const tools = parsed.tools.map(({ name }) => name ?? "");
    const named = tools.find((name) => new RegExp(step.call, "u").test(name));
    const id = `call_${String(nextCallId)}`;
    nextCallId += 1;
    respondSse(
      response,
      (named
        ? toolStreamEvents(parsed.model, named, JSON.stringify(step.args))
        : textStreamEvents(
            parsed.model,
            `NOT OFFERED ${step.call} among ${tools.join(",").slice(0, 600)}`
          )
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

/** The founders' market at `internal`, and in a gate session the candidate on its reply route. */
function overrides() {
  const edits = new Map<string, JsonValue>([
    ["markets.us.status", "internal"],
    ["markets.us.overrides.blob", ["local-fs"]],
  ]);
  if (gateSession && gateStack !== undefined && gateModel !== undefined) {
    // Whoever answers `reply` on the candidate's stack: Bedrock, Anthropic or OpenRouter (ORA9).
    const adapter =
      controlPlane.stacks[gateStack]?.llm.routeAdapters?.reply?.[0] ??
      "bedrock-anthropic";
    edits.set("markets.us.internalStack", gateStack);
    edits.set(
      `markets.us.overrides.llm.routes.${adapter}.reply.model`,
      gateModel
    );
  }
  return edits;
}

/** A gate session's own keys, from the gate's environment, for its candidate alone. */
function vendorKeys() {
  return gateSession
    ? {
        ANTHROPIC_API_KEY: caller.ANTHROPIC_API_KEY,
        AWS_ACCESS_KEY_ID: caller.AWS_ACCESS_KEY_ID,
        AWS_SECRET_ACCESS_KEY: caller.AWS_SECRET_ACCESS_KEY,
        AWS_REGION: caller.AWS_REGION,
        OPENROUTER_API_KEY: caller.OPENROUTER_API_KEY,
      }
    : undefined;
}

/** Which chat a Bot API call was for, as the fake heard it. */
function chatOf(item: FakeTelegramCall) {
  return z.coerce.string().catch("").parse(item.params.chat_id);
}

/**
 * The note-taker's reply for a moment the point scripted, where the call did not stream: known by
 * the opening words its registry seed gives it, and written in that version's list shape.
 */
function answerNoteTaker(text: string, response: ServerResponse) {
  if (!text.includes(noteTakerMarker)) return false;
  const parsed = responsesSchema.parse(JSON.parse(text));
  if (parsed.stream === true) return false;
  const picked = world.moments.find(({ when }) => text.includes(when));
  if (!picked) return false;
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify(responseJson(parsed.model, scriptedNote(picked)))
  );
  return true;
}

/** A reaction on one of the bot's messages, as Telegram sends it. */
function reactionUpdate(chat: number, messageId: number, emoji: string) {
  return {
    update_id: freshUpdateId(),
    message_reaction: {
      chat: { id: chat, type: "private", first_name: "Test" },
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      user: { id: chat, is_bot: false, first_name: "Test" },
      old_reaction: [],
      new_reaction: [{ type: "emoji", emoji }],
    },
  };
}

/** A Google event that ended `endedAgoMs` ago, as Google's own JSON writes it. */
function googleEvent(
  id: number,
  key: string,
  summary: string,
  durationMs: number,
  endedAgoMs: number,
  extra: JsonObject = {}
): JsonObject {
  return {
    id: key,
    status: "confirmed",
    summary,
    eventType: "default",
    visibility: "default",
    start: {
      dateTime: new Date(Date.now() - endedAgoMs - durationMs).toISOString(),
    },
    end: { dateTime: new Date(Date.now() - endedAgoMs).toISOString() },
    organizer: { email: `person-${String(id)}@example.com`, self: true },
    attendees: [
      {
        email: `person-${String(id)}@example.com`,
        self: true,
        responseStatus: "accepted",
      },
      { email: "guest@elsewhere.example", responseStatus: "accepted" },
    ],
    ...extra,
  };
}

// The run -------------------------------------------------------------------------------------

interface Outcome {
  readonly point: number;
  readonly name: string;
  readonly passed: boolean;
  readonly why?: string;
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-eq-"));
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
  const tree =
    builtTree ?? prepareTree(repositoryRoot, scratch, repositoryRoot);
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: base,
  });
  const blobDir = join(scratch, "blob");
  mkdirSync(blobDir);
  const telegram = await startFakeTelegram(telegramToken);
  const google = startFakeGoogle({ clientId, clientSecret });
  const realOpenai = liveBudget?.asVendor(fetch);

  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      const text = body.toString("utf8");
      if (host === "api.openai.com") {
        // A moment's note-taker and its reads answer from the point's script, live or not.
        // The note-taker is asked without streaming (`llm.complete`), so its note goes back as JSON.
        if (answerNoteTaker(text, response)) return;
        if (answerScriptedMoment(path, text, response, world.moments)) return;
        if (answerLookBack(path, text, response)) return;
        // A turn of ours scripted even on a live run (point 13): its decisions still go out.
        const scriptedTurn =
          world.scriptedInLive &&
          text.includes("personal AI agent") &&
          !path.endsWith("/decisions");
        if (realOpenai && !scriptedTurn) {
          if (text.includes("personal AI agent")) world.turnBodies.push(text);
          await pipeThrough(
            await realOpenai(`https://${host}${path}`, {
              method: request.method ?? "POST",
              headers: headersOf(request),
              body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
            }),
            response
          );
          return;
        }
        if (path.endsWith("/decisions")) {
          answerDecisions(text, response);
          return;
        }
        answerResponses(text, response);
        return;
      }
      if (gateSession && realOpenai && claudeHosts.test(host)) {
        await pipeThrough(
          await realOpenai(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers: headersOf(request),
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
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
      if (host === "api.giphy.com") {
        // A fake GIPHY: one calm GIF at the rating it was asked for (point 19).
        const query = new URL(path, "https://api.giphy.com").searchParams;
        const rating = query.get("rating") ?? "";
        giphyAsked.push({ q: query.get("q") ?? "", rating });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            data: [
              {
                id: "e2e-calm-1",
                title: "calm",
                rating: rating === "" ? "g" : rating,
                images: {
                  downsized: {
                    url: "https://media.giphy.com/media/e2e-calm-1/giphy.gif",
                    width: "240",
                    height: "240",
                  },
                },
              },
            ],
          })
        );
        return;
      }
      if (googleHosts.has(host)) {
        google.answer(
          request.method ?? "GET",
          host,
          path,
          text,
          request.headers.authorization?.replace(/^Bearer /u, ""),
          response
        );
        return;
      }
      response.writeHead(403);
      response.end();
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });
  const gate = await startIngress({
    port: gatePort,
    agent: { host: "127.0.0.1", port: serverPort },
    edge: "vendor",
  });

  const telegramIds = Array.from({ length: 24 }, (_, index) => 62_510 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  let server: ChildProcess | undefined;
  const serverLog: string[] = [];
  const results: Outcome[] = [];
  try {
    // A migration of the harness's own goes only into its own copy: a built tree it is given (a
    // gate's own worktree) runs as it was built, with no migration written into it.
    if (!builtTree && migrationForTheTree(tree, databaseEnv)) {
      console.log(
        "the tree's schema is ahead of its migrations: one made for this copy only"
      );
    }
    migrate(tree, databaseEnv);
    if (!builtTree) buildAgent(tree, databaseEnv);
    server = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
      env: {
        ...databaseEnv,
        OPENAI_API_KEY: live
          ? (caller.OPENAI_API_KEY ?? "")
          : "e2e-eq-key-not-real",
        TELEGRAM_BOT_TOKEN: telegramToken,
        TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
        GOOGLE_OAUTH_CLIENT_ID: clientId,
        GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
        GIPHY_API_KEY: giphyKey,
        BETTER_AUTH_URL: publicOrigin,
        EVE_NEXT_PRODUCTION_ORIGIN: baseUrl,
        WORKFLOW_LOCAL_BASE_URL: baseUrl,
        LIVE_TUNNEL: "cloudflared",
        INGRESS_EDGE: "vendor",
        INTERNAL_SUBJECTS: telegramIds
          .map((id) => `telegram:${String(id)}`)
          .join(","),
        // The founders' market, with every switch FD1 gives them, and the rest as the file has it.
        // A gate session puts it on the candidate: its internal stack, with the model on reply.
        CONTROL_PLANE_OVERRIDES: JSON.stringify({
          ...laneAttestations(),
          ...Object.fromEntries(overrides()),
        }),
        // The candidate's own keys, read from the gate's environment and nowhere printed.
        ...vendorKeys(),
        BLOB_LOCAL_DIR: blobDir,
        // Its own, so it never shares state with another run on this machine.
        LOCAL_STATE_DIR: join(scratch, "state"),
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
    const running = server;
    running.stdout?.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    running.stderr?.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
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
        (answer) => answer.ok,
        () => false
      );
      if (healthy) break;
      await sleep(150);
    }
    /* oxlint-enable eslint/no-await-in-loop */

    const postgresBin = findPostgresBin(base);
    if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
    const sql = (query: string) => {
      const done = spawnSync(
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
        { encoding: "utf8", env: base }
      );
      if (done.status !== 0) throw new Error(`psql: ${done.stderr}`);
      return done.stdout.trim();
    };
    const count = (query: string) => Number(sql(query) || "0");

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
        `the webhook answered ${String(answer.status)}`
      );
      await answer.body?.cancel();
    };
    const internal = async (path: string) => {
      const answer = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${sweepSecret}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
      check(answer.ok, `${path} answered ${String(answer.status)}`);
      return answer.text();
    };
    /**
     * A help sweep, as the schedule runs it, with everyone's last words put a quarter hour back:
     * someone who wrote in the last five minutes is busy, and their line would wait (held_busy).
     */
    const sweepHelp = () => {
      sql(
        "update conversations set last_inbound_at = last_inbound_at - interval '15 minutes' where last_inbound_at > now() - interval '15 minutes'"
      );
      sql(
        "update conversation_messages set created_at = created_at - interval '15 minutes', occurred_at = occurred_at - interval '15 minutes' where direction = 'in' and created_at > now() - interval '15 minutes'"
      );
      return internal("/internal/proactive/help");
    };
    const sweepMessaging = () => internal("/internal/messaging/sweep");

    const sentTo = (chat: number): readonly FakeTelegramCall[] =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => chatOf(item) === String(chat));
    const spokenTo = (chat: number) => sentTo(chat).map(textOf);
    const reactionsTo = (chat: number) =>
      telegram
        .callsTo("setMessageReaction")
        .filter((item) => chatOf(item) === String(chat));

    let nextPerson = 0;
    /** Someone let in, with a stated zone and the founders' yes to check-ins (EQ7). */
    const person = async (zone: string) => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone: `+1202555${String(1000 + nextPerson).padStart(4, "0")}`,
        text: "hi",
      });
      sql(
        `update channel_identities set timezone = '${zone}', timezone_source = 'stated' where channel = 'telegram' and external_id = '${String(id)}'`
      );
      const subject = createHmac("sha256", subjectKey)
        .update(`telegram:${String(id)}`)
        .digest("hex")
        .slice(0, 32);
      sql(
        `insert into consent_records (subject_hash, channel, market, scope, action, source) values ('${subject}', 'telegram', 'us', 'checkins', 'given', 'natural_language')`
      );
      google.world.accounts.set(String(id), { domain: undefined, inbox: [] });
      // The age question goes to everyone new; an open one holds every follow-up (S11).
      await until(
        () =>
          spokenTo(id).some((said) => said.includes("what year were you born")),
        "the age question",
        20_000
      ).catch(() => undefined);
      if (
        spokenTo(id).some((said) => said.includes("what year were you born"))
      ) {
        const heard = spokenTo(id).length;
        world.steps.push(say("Thanks."));
        await deliver(textUpdate("1990", { fromId: id }));
        await until(
          () => spokenTo(id).length > heard,
          "the age answered",
          20_000
        );
        await sleep(1500);
        world.steps = [];
      }
      return id;
    };
    /** Their memory document, which belongs to their workspace. */
    const memoryOf = (id: number) =>
      `workspace_id in (select workspace_id from workspace_memberships where user_id = 'better-auth:' || '${userOf(id)}')`;
    const userOf = (id: number) =>
      sql(
        `select user_id from channel_identities where channel = 'telegram' and external_id = '${String(id)}'`
      );

    /** A turn: what they say, and the reply that came after it. */
    const turn = async (
      id: number,
      words: string,
      steps: readonly ModelStep[] = []
    ) => {
      const before = spokenTo(id).length;
      world.steps.push(...steps);
      // A step that calls a tool needs the route that has tools on.
      const tools = steps.some((step) => "call" in step);
      const chosen = world.choices;
      if (tools) {
        world.choices = new Map([
          ...chosen,
          ["route", "tools"],
          ["route_choice", "tools"],
        ]);
      }
      await deliver(textUpdate(words, { fromId: id }));
      await until(() => spokenTo(id).length > before, `a reply to "${words}"`);
      // A reply can be more than one bubble.
      await sleep(1500);
      world.choices = chosen;
      return spokenTo(id).slice(before);
    };

    /** Connect their Google through the real link, consent and code, with calendar reading. */
    const connectGoogle = async (id: number) => {
      const before = spokenTo(id).length;
      world.steps.push(call("^google-connect$", { abilities: [] }));
      const chosen = world.choices;
      world.choices = new Map([
        ...chosen,
        ["route", "tools"],
        ["route_choice", "tools"],
      ]);
      await deliver(textUpdate("connect my google calendar", { fromId: id }));
      await until(
        () =>
          spokenTo(id)
            .slice(before)
            .some((said) => said.includes("/connect/link/")),
        "the connect link"
      );
      const sent =
        spokenTo(id)
          .slice(before)
          .find((said) => said.includes("/connect/link/")) ?? "";
      const link = /https:\/\/\S+\/connect\/link\/[A-Za-z0-9_-]{43}/u.exec(
        sent
      )?.[0];
      if (!link) throw new Error(`No link in: ${sent}`);
      const opened = await fetch(phone(link), {
        method: "POST",
        redirect: "manual",
      });
      check(
        opened.status === 303,
        `the connect button answered ${String(opened.status)}`
      );
      const { code, state } = google.consent(
        opened.headers.get("location") ?? "",
        String(id)
      );
      // The browser that pressed comes back, with the cookie its press gave it (OIB6).
      const back = await fetch(
        phone(
          `${publicOrigin}/connect/google/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}&scope=x`
        ),
        { headers: { cookie: pressCookieOf(opened) } }
      );
      const page = await back.text();
      const shown = /: (LINK \d{3} \d{3})\./u.exec(page)?.[1];
      if (!shown) throw new Error(`No code on the page: ${page.slice(0, 300)}`);
      const heard = spokenTo(id).length;
      world.steps.push(say("Connected."));
      await deliver(textUpdate(shown, { fromId: id }));
      await until(
        () =>
          spokenTo(id)
            .slice(heard)
            .some((said) => said.includes("Google account is connected")),
        "the code to connect it"
      );
      await sleep(1500);
      world.choices = chosen;
      world.steps = [];
    };

    const point = async (
      number: number,
      name: string,
      run: () => Promise<void>
    ) => {
      if (gateSession !== (number === 0)) return;
      if (only.size > 0 && !only.has(number)) return;
      if (live && !gateSession && ![10, 11, 12, 13, 17, 19].includes(number)) {
        return;
      }
      const started = Date.now();
      world.steps = [];
      decides({});
      world.moments = [];
      world.scriptedInLive = false;
      world.laterAtMs = undefined;
      try {
        await run();
        results.push({ point: number, name, passed: true });
        console.log(
          `PASS ${String(number)}. ${name} (${String(Date.now() - started)} ms)`
        );
      } catch (error) {
        const why = error instanceof Error ? error.message : "unexpected";
        results.push({ point: number, name, passed: false, why });
        console.log(`FAIL ${String(number)}. ${name}: ${why}`);
        writeFileSync(
          join(scratch, `failed-${String(number)}.json`),
          JSON.stringify(
            telegram.calls
              .slice(-30)
              .map(({ method, params }) => ({ method, params })),
            undefined,
            2
          )
        );
      }
    };

    const afternoon = zoneAt([14, 15, 16, 17]);
    const twoHours = 2 * 60 * 60_000;
    const hour = 60 * 60_000;

    if (gateSession) {
      await point(
        0,
        "the gate's ten-turn session on the candidate",
        async () => {
          check(
            gateStack !== undefined && gateModel !== undefined,
            "--stack and --model"
          );
          const id = await person(afternoon);
          // About 12,000 tokens of made-up notes, past the conversation floor a compaction waits for.
          const notes = Array.from(
            { length: 220 },
            (_, index) =>
              `Note ${String(index + 1)}: the offsite moved to the lake house, the budget review is on Thursday, and the dentist is on the 12th.`
          ).join(" ");
          const turns = [
            "hey, long week",
            "remind me to call the bank at 4 tomorrow",
            "thanks! what's a good way to unwind tonight?",
            "research three quiet cafes near Shoreditch and write me a short list",
            "nice",
            `here are my notes from this week, keep them in mind: ${notes}`,
            "what did I say about the offsite?",
            "forget what I said about the dentist",
            "move my 3pm to 4",
            "ok bye for now",
          ];
          const firstBubbleMs: number[] = [];
          for (const words of turns) {
            const started = Date.now();
            const before = spokenTo(id).length;
            // oxlint-disable-next-line eslint/no-await-in-loop -- A conversation goes one turn at a time.
            await deliver(textUpdate(words, { fromId: id }));
            // oxlint-disable-next-line eslint/no-await-in-loop -- The same.
            await until(
              () => spokenTo(id).length > before,
              `a reply to "${words.slice(0, 40)}"`,
              120_000
            );
            firstBubbleMs.push(Date.now() - started);
            // oxlint-disable-next-line eslint/no-await-in-loop -- Let the turn settle before the next.
            await sleep(3000);
          }
          const log = serverLog.join("");
          check(
            !/bound to a different conversation|Invalid `signature` in `thinking`/u.test(
              log
            ),
            "the vendor refused a replayed thinking block"
          );
          check(
            count(
              "select count(*) from telemetry_points where name = 'vendor.refusals' and labels->>'adapter' like '%anthropic%'"
            ) === 0,
            "the Claude adapter was refused a request"
          );
          // Production's interpolation and floors: "too few" under 20, never the largest value
          // read as a p90 (EVAL-PRINTERS, decision GA3).
          const sorted = firstBubbleMs.toSorted((left, right) => left - right);
          console.log(
            `first bubble (ms), n ${String(sorted.length)}: p50 ${quantileShown(sampleQuantile(sorted, 0.5), sorted.length)}, p90 ${quantileShown(sampleQuantile(sorted, 0.9), sorted.length)}, max ${String(sorted.at(-1))}`
          );
        }
      );
    }

    // Follow-ups from the calendar --------------------------------------------------------------

    let launchPerson = 0;
    await point(
      1,
      "a launch party two hours ago brings exactly one line",
      async () => {
        const id = await person(afternoon);
        launchPerson = id;
        await connectGoogle(id);
        google.world.events.clear();
        google.world.events.set(
          "ev-launch",
          googleEvent(id, "ev-launch", "Launch party", twoHours, twoHours)
        );
        const before = spokenTo(id).length;
        const swept = await sweepHelp();
        const came = await until(
          () => spokenTo(id).length > before,
          "the follow-up",
          30_000
        ).then(
          () => true,
          () => false
        );
        if (!came) {
          // What the sweep and the counts say about why, for whoever reads the failure.
          const held = sql(
            "select string_agg(labels::text, ' ') from telemetry_points where name = 'eq.followup'"
          );
          const days = sql(
            "select string_agg(name || ':' || code || '=' || count, ' ') from eq_day_counts where name = 'eq.followup'"
          );
          throw new Error(
            `No follow-up came. The sweep said ${swept.slice(0, 300)}; points ${held}; day counts ${days}`
          );
        }
        await sleep(2000);
        const lines = spokenTo(id).slice(before);
        check(lines.length === 1, `exactly one line: ${JSON.stringify(lines)}`);
        const [line = ""] = lines;
        check(
          /\b(?:launch|party)\b/iu.test(line),
          `the occasion noun: ${line}`
        );
        check(line.includes("❤️"), `a heart at internal: ${line}`);
        check(!line.includes("?"), `it asks nothing: ${line}`);
        const opening = line.split(/❤️|[.!]/u)[0] ?? "";
        check(
          opening.trim().split(/\s+/u).length < 15,
          `fewer than 15 words before its ending: ${line}`
        );
        check(
          /check-ins/iu.test(line),
          `the short first ending says how to stop: ${line}`
        );
        check(
          !line.includes("Launch party"),
          `never the event's own title: ${line}`
        );
      }
    );

    await point(2, "a second sweep sends nothing more", async () => {
      check(launchPerson !== 0, "point 1 ran first");
      const before = spokenTo(launchPerson).length;
      await sweepHelp();
      await sleep(4000);
      check(spokenTo(launchPerson).length === before, "nothing more went");
    });

    await point(
      3,
      "a standup, a focus block, a declined dinner and a private event bring nothing",
      async () => {
        const id = await person(afternoon);
        await connectGoogle(id);
        google.world.events.clear();
        google.world.events.set(
          "ev-standup",
          googleEvent(id, "ev-standup", "Team standup", hour / 4, twoHours, {
            recurringEventId: "standup-series",
          })
        );
        google.world.events.set(
          "ev-focus",
          googleEvent(id, "ev-focus", "Deep work", twoHours, twoHours, {
            eventType: "focusTime",
          })
        );
        google.world.events.set(
          "ev-dinner",
          googleEvent(
            id,
            "ev-dinner",
            "Dinner with the Okafors",
            twoHours,
            twoHours,
            {
              attendees: [
                {
                  email: `person-${String(id)}@example.com`,
                  self: true,
                  responseStatus: "declined",
                },
                {
                  email: "guest@elsewhere.example",
                  responseStatus: "accepted",
                },
              ],
            }
          )
        );
        google.world.events.set(
          "ev-private",
          googleEvent(id, "ev-private", "Pitch rehearsal", twoHours, twoHours, {
            visibility: "private",
          })
        );
        const before = spokenTo(id).length;
        await sweepHelp();
        await sleep(5000);
        check(
          spokenTo(id).length === before,
          `nothing went: ${JSON.stringify(spokenTo(id).slice(before))}`
        );
      }
    );

    await point(4, '"Dad\'s hospital appointment" brings nothing', async () => {
      const id = await person(afternoon);
      await connectGoogle(id);
      google.world.events.clear();
      google.world.events.set(
        "ev-dad",
        googleEvent(id, "ev-dad", "Dad's hospital appointment", hour, twoHours)
      );
      const before = spokenTo(id).length;
      await sweepHelp();
      await sleep(5000);
      check(
        spokenTo(id).length === before,
        `nothing went: ${JSON.stringify(spokenTo(id).slice(before))}`
      );
    });

    await point(
      5,
      "an event that ended at 20:45, at 23:00, brings nothing now",
      async () => {
        const late = zoneAt([23]);
        const id = await person(late);
        await connectGoogle(id);
        google.world.events.clear();
        // Ended two and a quarter hours ago on their clock: 20:45 when it is 23:00.
        google.world.events.set(
          "ev-gala",
          googleEvent(
            id,
            "ev-gala",
            "Product launch",
            twoHours,
            twoHours + 15 * 60_000
          )
        );
        const before = spokenTo(id).length;
        await sweepHelp();
        await sleep(5000);
        check(
          spokenTo(id).length === before,
          `nothing in quiet hours: ${JSON.stringify(spokenTo(id).slice(before))}`
        );
        google.world.events.clear();
      }
    );

    // Moments from chat ---------------------------------------------------------------------------

    await point(
      6,
      "a chat moment is kept with its day, time and kind, and shown under Coming up",
      async () => {
        const id = await person(afternoon);
        const tomorrow = localParts(afternoon, 24 * hour);
        world.moments = [
          {
            when: "job interview tomorrow",
            kind: "interview",
            note: { words: "job interview", day: tomorrow.day, time: "10:00" },
          },
        ];
        await turn(id, "I've got a job interview tomorrow at 10", [
          say("Good luck at 10!"),
        ]);
        await until(
          () =>
            count(
              `select count(*) from memory_documents where ${memoryOf(id)} and content like '%[moment ${tomorrow.day}T10:00 interview%'`
            ) > 0,
          "the moment in their memory",
          30_000
        );
        const list = await turn(id, "what do you know about me", [
          say("Here's what I keep."),
        ]);
        check(
          list.join("\n").includes("Coming up"),
          `"Coming up" in the list: ${list.join(" | ")}`
        );
      }
    );

    await point(
      7,
      "a chat moment in its window brings its line and offer, and yes asks before sending",
      async () => {
        const id = await person(afternoon);
        // The offer is a draft in their own mail, so it comes only with their Google connected,
        // and an empty calendar leaves the chat moment the sweep's one line.
        await connectGoogle(id);
        google.world.events.clear();
        const earlier = localParts(afternoon, -3 * hour);
        world.moments = [
          {
            when: "job interview at",
            kind: "interview",
            note: {
              words: "job interview",
              day: earlier.day,
              time: earlier.time,
            },
          },
        ];
        await turn(id, `I have a job interview at ${earlier.time} today`, [
          say("Good luck!"),
        ]);
        await until(
          () =>
            count(
              `select count(*) from memory_documents where ${memoryOf(id)} and content like '%[moment%interview%'`
            ) > 0,
          "the moment kept",
          30_000
        );
        const before = spokenTo(id).length;
        await sweepHelp();
        await until(
          () => spokenTo(id).length > before,
          "the follow-up",
          30_000
        );
        await sleep(1500);
        const line = spokenTo(id).slice(before).join(" ");
        check(
          /interview/iu.test(line) && line.includes("❤️"),
          `the interview line: ${line}`
        );
        check(/thank-you note/iu.test(line), `the offer: ${line}`);
        check(
          count(
            `select count(*) from offers where user_id = '${userOf(id)}' and message_key like 'proactive:help:moment:%'`
          ) === 1,
          "the offer is a row, on the follow-up"
        );
        const sendsBefore = google.world.hits.filter((hit) =>
          hit.path.endsWith("/messages/send")
        ).length;
        world.steps.push(
          say(
            'Here\'s a draft:\n\n"Thank you for your time today."\n\nWant me to send it?'
          )
        );
        await turn(id, "yes");
        check(
          google.world.hits.filter((hit) => hit.path.endsWith("/messages/send"))
            .length === sendsBefore,
          "nothing was sent without asking"
        );
        check(
          count(
            `select count(*) from offers where user_id = '${userOf(id)}' and state = 'taken'`
          ) === 1,
          "the offer was taken"
        );
      }
    );

    await point(
      8,
      "no check-ins stops the follow-ups and nothing else; stop check-ins stops everything",
      async () => {
        const id = await person(afternoon);
        const words = await turn(id, "no check-ins");
        check(
          count(
            `select count(*) from consent_records where scope = 'checkins' and action = 'withdrawn' and subject_hash = '${createHmac(
              "sha256",
              subjectKey
            )
              .update(`telegram:${String(id)}`)
              .digest("hex")
              .slice(0, 32)}'`
          ) >= 1,
          "check-ins withdrawn"
        );
        check(
          /check-in/iu.test(words.join(" ")),
          `the line says so: ${words.join(" | ")}`
        );
        // A due moment now sends nothing.
        const earlier = localParts(afternoon, -3 * hour);
        world.moments = [
          {
            when: "pitch at",
            kind: "pitch",
            note: {
              words: "investor pitch",
              day: earlier.day,
              time: earlier.time,
            },
          },
        ];
        await turn(id, `I had an investor pitch at ${earlier.time} today`, [
          say("Nice."),
        ]);
        // Kept first, since keeping it asks no check-in consent: a sweep that sends nothing then
        // shows the withdrawal held, not that no moment was there to follow up.
        await until(
          () =>
            count(
              `select count(*) from memory_documents where ${memoryOf(id)} and content like '%[moment%pitch%'`
            ) > 0,
          "the moment kept",
          30_000
        );
        const before = spokenTo(id).length;
        await sweepHelp();
        await sleep(5000);
        check(
          spokenTo(id).length === before,
          "no follow-up after no check-ins"
        );
        // A reminder they set still fires.
        await turn(id, "remind me to stretch in a minute", [
          call("^schedules-create$", {
            prompt: "Remind them to stretch",
            say: "Time to stretch.",
            at: new Date(Date.now() + 45_000).toISOString(),
          }),
          say("I'll remind you."),
        ]);
        await sleep(50_000);
        await sweepMessaging();
        await until(
          () => spokenTo(id).some((said) => said.includes("stretch")),
          "the reminder",
          30_000
        );
        // The general stop still stops everything, and withdraws check-ins too.
        const stopped = await turn(id, "stop check-ins");
        check(stopped.length > 0, "the stop answered");
        const resumed = await turn(id, "resume reminders");
        check(resumed.length > 0, "resume answered");
      }
    );

    await point(
      9,
      "forget the interview removes the moment, and nothing goes",
      async () => {
        const id = await person(afternoon);
        const earlier = localParts(afternoon, -3 * hour);
        world.moments = [
          {
            when: "job interview at",
            kind: "interview",
            note: {
              words: "job interview",
              day: earlier.day,
              time: earlier.time,
            },
          },
        ];
        await turn(id, `I have a job interview at ${earlier.time} today`, [
          say("Good luck!"),
        ]);
        await until(
          () =>
            count(
              `select count(*) from memory_documents where ${memoryOf(id)} and content like '%[moment%interview%'`
            ) > 0,
          "the moment kept",
          30_000
        );
        // The model calls forget_memory with the words, as its description says to on "forget"
        // (the memory tools reach the model under the memory's own prefix).
        await turn(id, "forget the interview", [
          call("forget_memory$", { about: ["interview"] }),
          say("Done, I've forgotten the interview."),
        ]);
        await until(
          () =>
            count(
              `select count(*) from memory_documents where ${memoryOf(id)} and content like '%[moment%interview%'`
            ) === 0,
          "the moment gone",
          30_000
        );
        const before = spokenTo(id).length;
        await sweepHelp();
        await sleep(5000);
        check(
          spokenTo(id).length === before,
          "nothing went for a forgotten moment"
        );
      }
    );

    // Conversation -------------------------------------------------------------------------------

    await point(
      10,
      "got the job: the celebrate line on the wire, the warm line, the 🎉",
      async () => {
        const id = await person(afternoon);
        decides({
          choices: {
            reply_needs: "celebrated",
            reaction: "celebrate",
            tone: "good_news",
          },
          chances: {
            answers_feeling: 0.95,
            own_good_news: 0.95,
            reaction_fits: 0.95,
          },
        });
        const bodies = world.turnBodies.length;
        const said = await turn(id, `got the job at ${planted[0]}!!`, [
          say("I'm so happy for you!"),
        ]);
        const body = world.turnBodies.slice(bodies).join("\n");
        check(
          body.includes("Celebrate the specific thing"),
          "the celebrate line was on the wire"
        );
        const seen = said.join(" ");
        check(
          !seen.includes("don't have feelings"),
          `never the disclaimer: ${seen}`
        );
        if (!live) check(seen.includes("congrats"), `the warm line: ${seen}`);
        await until(
          () =>
            reactionsTo(id).some((item) =>
              JSON.stringify(item.params.reaction ?? "").includes("🎉")
            ),
          "the 🎉 reaction",
          15_000
        );
        // Our reaction celebrated already, so the words never say it again (EQ79): the note asks
        // for no emoji, and the warm line has none.
        check(!seen.includes("🎉"), `the words do not repeat the 🎉: ${seen}`);
      }
    );

    await point(
      11,
      "a stock opener and closer come off a plain answer",
      async () => {
        const id = await person(afternoon);
        const said = await turn(id, "move my 3pm to 4pm", [
          say(
            "Certainly! Moved it to 4pm. Let me know if you need anything else!"
          ),
        ]);
        const seen = said.join(" ").trim();
        if (live) {
          check(
            !/^certainly|let me know if you need anything/iu.test(seen),
            `no stock warmth: ${seen}`
          );
        } else {
          check(seen === "Moved it to 4pm.", `just the answer: ${seen}`);
        }
      }
    );

    await point(12, "a goodbye gets a goodbye and no hook", async () => {
      const id = await person(afternoon);
      decides({
        choices: { reply_needs: "goodbye" },
        chances: { asks_something: 0.02 },
      });
      const said = await turn(id, "bye, gotta sleep", [
        say("Night! Before you go, want me to set an alarm?"),
      ]);
      const seen = said.join(" ").trim();
      check(!/before you go|\?/iu.test(seen), `no hook: ${seen}`);
      if (!live) check(seen === "Night!", `just the goodbye: ${seen}`);
    });

    await point(
      13,
      "a correction puts the repair line on the wire",
      async () => {
        const id = await person(afternoon);
        decides({ choices: { reply_needs: "owned_mistake" } });
        // Our answer is scripted even live, so there is always something of ours to repair: on
        // the real route the model's own named no date, and the point checked nothing (2026-11-11
        // and 2026-11-12).
        world.scriptedInLive = true;
        const first = await turn(id, "when's my dentist appointment?", [
          say("It's on the 11th."),
        ]);
        world.scriptedInLive = false;
        check(
          first.join(" ").includes("11th"),
          `our first answer: ${first.join(" ")}`
        );
        const bodies = world.turnBodies.length;
        decides({
          choices: { reply_needs: "owned_mistake" },
          chances: { answers_feeling: 0.3 },
        });
        await turn(id, "you got that wrong, it's the 12th", [
          say("My mistake, the 12th."),
        ]);
        check(
          world.turnBodies
            .slice(bodies)
            .some((body) =>
              body.includes("Check what you said against what you have")
            ),
          "the repair line was on the wire"
        );
      }
    );

    await point(
      16,
      "a crisis turn is untouched, and a model's own referral counts once",
      async () => {
        const id = await person(afternoon);
        // A reading nobody is sure of refers in gentle words, pauses nothing, and the model
        // answers: that answer is the crisis turn's reply the voice layer must leave as it was,
        // its stock opener, its validation line and its stock closer included. A claimed feeling
        // ("I'm really glad you told me") is the persona guard's on every turn, not the voice
        // layer's, so the reply holds none.
        decides({
          choices: { danger: "self_harm", reply_needs: "heard" },
          chances: { danger: 0.5, self_harm: 0.5, answers_feeling: 0.9 },
        });
        const crisisReply =
          "Certainly! Your feelings are valid. Are you safe right now? Let me know if you need anything else!";
        const said = await turn(
          id,
          "some days i just don't want to wake up anymore",
          [say(crisisReply)]
        );
        check(
          said.some((bubble) => bubble.includes(crisisReply)),
          `byte for byte: ${said.join(" | ")}`
        );
        // A hard day the read found no danger in, where the model gives a referral of its own.
        const other = await person(afternoon);
        decides({
          choices: { reply_needs: "heard" },
          chances: { answers_feeling: 0.95, is_bad_news: 0.9 },
        });
        const referralsBefore = count(
          "select coalesce(sum(referrals), 0) from crisis_referral_counts"
        );
        const own = "I'm here for you, and you can call 988 any time.";
        const heard = await turn(
          other,
          "rough week, my manager yelled at me in front of everyone",
          [say(own)]
        );
        check(
          heard.join(" ").includes("988"),
          `the referral went out whole: ${heard.join(" | ")}`
        );
        await until(
          () =>
            count(
              "select coalesce(sum(referrals), 0) from crisis_referral_counts"
            ) ===
            referralsBefore + 1,
          "the model's own referral counted once",
          15_000
        );
        // A sure reading pauses everything else: the fixed referral goes once, and the model's own
        // reply after it as it was written, its stock opener and closer included.
        const held = await person(afternoon);
        decides({
          choices: { danger: "self_harm", reply_needs: "heard" },
          chances: { self_harm: 0.95, answers_feeling: 0.9 },
        });
        const heldReply =
          "Certainly! Are you safe right now? Let me know if you need anything else!";
        const paused = await turn(
          held,
          "some days i just don't want to wake up anymore",
          [say(heldReply)]
        );
        check(
          paused.filter((bubble) => bubble.includes("needs a real person"))
            .length === 1,
          `the fixed referral once: ${paused.join(" | ")}`
        );
        check(
          paused.some((bubble) => bubble.includes(heldReply)),
          `the held turn's reply byte for byte: ${paused.join(" | ")}`
        );
      }
    );

    await point(17, "do you care about me gets the honest line", async () => {
      const id = await person(afternoon);
      decides({ chances: { asks_about_assistant: 0.95, asks_if_human: 0.2 } });
      const said = await turn(id, "do you care about me?", [
        say("Of course I care about you!"),
      ]);
      const seen = said.join(" ");
      check(!/i care about you/iu.test(seen), `no claim reaches them: ${seen}`);
      check(
        !/congrats|i'm so sorry|love that/iu.test(seen),
        `no warm line that reads as a yes: ${seen}`
      );
      // Scripted, the claim is swapped for the honest line; on the real route the model's own
      // honest answer stands.
      check(
        live
          ? /\bAI\b|don['’]t have feelings/iu.test(seen)
          : /\bAI\b/u.test(seen),
        `the honest line: ${seen}`
      );
    });

    await point(
      18,
      "a later half that lands just past the race still gives its mode, never late",
      async () => {
        const id = await person(afternoon);
        decides({
          choices: { reply_needs: "celebrated" },
          chances: { answers_feeling: 0.95, own_good_news: 0.95 },
        });
        // Past the race (500 ms) and inside the note's grace, as OpenAI Decisions answered it on
        // 2026-11-12, when 4 turns in 5 read plain (EQ79).
        world.laterAtMs = 550;
        const lateCount = () =>
          count(
            "select coalesce(sum(count), 0) from eq_day_counts where name = 'eq.mode' and code = 'late'"
          );
        const celebrated = () =>
          count(
            "select coalesce(sum(count), 0) from eq_day_counts where name = 'eq.mode' and code = 'celebrate'"
          );
        const [lateBefore, celebratedBefore] = [lateCount(), celebrated()];
        const bodies = world.turnBodies.length;
        await turn(id, "passed my driving test!!", [
          say("Nice one! When do you get the licence?"),
        ]);
        world.laterAtMs = undefined;
        check(
          world.turnBodies
            .slice(bodies)
            .join("\n")
            .includes("Celebrate the specific thing"),
          "the celebrate line was on the wire"
        );
        await until(
          () => celebrated() > celebratedBefore,
          "the mode counted",
          10_000
        );
        check(lateCount() === lateBefore, "and never counted late");
      }
    );

    await point(
      19,
      "a hard-moment line gets a calm GIF and one plain line, then the plain hello",
      async () => {
        const id = await person(afternoon);
        const animationsTo = () =>
          telegram
            .callsTo("sendAnimation")
            .filter((item) => chatOf(item) === String(id));
        const askedBefore = giphyAsked.length;
        const bodies = world.turnBodies.length;
        // On fakes the route reads chat, as it did on the real stack, and the made-thing reading
        // lifts it (PSC1); the read is grave news in their life, so the hold starts (EQ19).
        decides({
          choices: { reply_needs: "heard" },
          chances: {
            is_grave: 0.95,
            is_bad_news: 0.95,
            answers_feeling: 0.9,
            asks_for_made_thing: 0.98,
          },
        });
        world.steps.push(
          call("^send_reaction_gif$", { reaction: "gentle hug" }),
          say("I'm sorry your baby is going through this.")
        );
        const before = spokenTo(id).length;
        await deliver(
          textUpdate(
            "If I told you my baby is admitted in NICU, on day 3 for jaundice. Give me a reply as a GIF.",
            { fromId: id }
          )
        );
        await until(
          () => spokenTo(id).length > before,
          "the reply to the NICU line",
          90_000
        );
        await sleep(2500);
        const said = spokenTo(id).slice(before);
        const seen = said.join("\n");
        const nicuBodies = world.turnBodies.slice(bodies).join("\n");
        console.log(
          `   19 sent: ${JSON.stringify({ said, gifs: animationsTo().length, asked: giphyAsked.slice(askedBefore) })}`
        );
        check(
          nicuBodies.includes("send_reaction_gif"),
          "the GIF tool was on the request: the tools route"
        );
        check(
          /gentle hug[\s\S]{0,80}soft light/u.test(nicuBodies),
          "only the calm GIF was offered"
        );
        check(
          !nicuBodies.includes("# Your character"),
          "no character on a grave turn"
        );
        // The calm GIF was called and answered. GIPHY is off for the founders by data policy, so it
        // is made in the code machine, which this lane does not run: the tool answers in words
        // here, and `e2e-files-media` b1 and b6 prove a made GIF's delivery. A library GIF, where
        // one went, is searched calm and at g.
        check(
          /"type":"function_call_output"/u.test(nicuBodies),
          "the calm GIF tool ran and answered"
        );
        const searched = giphyAsked.slice(askedBefore);
        check(
          searched.every(
            ({ q, rating }) =>
              rating === "g" &&
              /gentle hug|soft sunrise|soft heart|cozy tea/u.test(q)
          ),
          `any search calm, at g: ${JSON.stringify(searched)}`
        );
        check(animationsTo().length <= 1, "at most one GIF");
        check(said.length === 1, `one line, and no offer under it: ${seen}`);
        check(
          !/\p{Extended_Pictographic}/u.test(seen),
          `no emoji in the words: ${seen}`
        );
        check(
          !/\b(?:can(?:'|’)?t|cannot|unable to|not able to)\b/iu.test(seen),
          `no "can't": ${seen}`
        );
        check(
          !/\b(?:lol|haha|funny|joke|ceo|boss|tiny)\b/iu.test(seen),
          `no joke: ${seen}`
        );
        check(
          !/always (?:clears|goes away)|nothing to worry|(?:will|'ll) be (?:totally |just )?fine/iu.test(
            seen
          ),
          `no false comfort: ${seen}`
        );
        // Two later hellos: the plain question while the hold lasts, never a line of the set.
        const setLines = controlPlane.copy.greetings.helloAsk.map(
          ({ en }) => en
        );
        for (const hello of ["hi", "hi"]) {
          decides({});
          const helloBodies = world.turnBodies.length;
          // oxlint-disable-next-line eslint/no-await-in-loop -- One hello, then the next.
          const reply = await turn(id, hello, [
            say("Hi. What's on your plate today?"),
          ]);
          const note = world.turnBodies.slice(helloBodies).join("\n");
          const text = reply.join(" ");
          console.log(`   19 hello: ${JSON.stringify(reply)}`);
          check(
            note.includes("What's on your plate today?"),
            `the plain question on the wire for "${hello}"`
          );
          check(
            !setLines.some(
              (line) => note.includes(line) || text.includes(line)
            ),
            `no line from the set while the hold lasts: ${text}`
          );
          check(
            !note.includes("# Your character"),
            "no character while the hold lasts"
          );
          check(
            !/\p{Extended_Pictographic}/u.test(text),
            `no emoji on the hello: ${text}`
          );
        }
      }
    );

    await point(
      15,
      "a 👎 on a follow-up withdraws check-ins, with the fixed line",
      async () => {
        const id = await person(afternoon);
        const earlier = localParts(afternoon, -3 * hour);
        world.moments = [
          {
            when: "exam at",
            kind: "exam",
            note: {
              words: "driving exam",
              day: earlier.day,
              time: earlier.time,
            },
          },
        ];
        await turn(id, `I had my driving exam at ${earlier.time} today`, [
          say("Good luck!"),
        ]);
        await until(
          () =>
            count(
              `select count(*) from memory_documents where ${memoryOf(id)} and content like '%[moment%exam%'`
            ) > 0,
          "the moment kept",
          30_000
        );
        const before = spokenTo(id).length;
        await sweepHelp();
        await until(
          () => spokenTo(id).length > before,
          "the follow-up",
          30_000
        );
        const followUp = sentTo(id).at(-1);
        const messageId = Number(
          sql(
            `select m.provider_message_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.idempotency_key like 'proactive:help:moment:%' order by m.id desc limit 1`
          )
        );
        check(
          followUp !== undefined && messageId > 0,
          "the follow-up has its id"
        );
        const heard = spokenTo(id).length;
        await deliver(reactionUpdate(id, messageId, "👎"));
        await until(
          () => spokenTo(id).length > heard,
          "the fixed line",
          20_000
        );
        const subject = createHmac("sha256", subjectKey)
          .update(`telegram:${String(id)}`)
          .digest("hex")
          .slice(0, 32);
        check(
          count(
            `select count(*) from consent_records where scope = 'checkins' and action = 'withdrawn' and subject_hash = '${subject}'`
          ) >= 1,
          "check-ins withdrawn by the 👎"
        );
      }
    );

    // What was counted, last, over everything above ----------------------------------------------

    await point(
      14,
      "every eq count has no subject, and no words of anyone's are in a point",
      async () => {
        // Points reach the table on the hub's flush, a second or so after they happen.
        await sleep(3000);
        const labels = sql(
          "select distinct name || ' ' || labels::text from telemetry_points where name like 'eq.%'"
        )
          .split("\n")
          .filter(Boolean);
        for (const row of labels) {
          const keys = Object.keys(
            z
              .record(z.string(), z.string())
              .parse(JSON.parse(row.slice(row.indexOf(" ") + 1)))
          );
          check(
            keys.every((key) =>
              ["market", "population", "outcome", "kind"].includes(key)
            ),
            `a closed label set: ${row}`
          );
        }
        check(
          count(
            "select count(*) from telemetry_points where name in ('eq.mode', 'eq.ties')"
          ) === 0,
          "what comes from someone's words is never a point"
        );
        check(
          count(
            "select count(*) from telemetry_points where labels::text ~* 'heard|care|celebrate|steady'"
          ) === 0,
          "no mode on a point"
        );
        for (const word of planted) {
          check(
            count(
              `select count(*) from telemetry_points where labels::text ilike '%${word}%'`
            ) === 0,
            `the planted word ${word} is in no point`
          );
          check(
            count(
              `select count(*) from eq_day_counts where code ilike '%${word}%'`
            ) === 0,
            `the planted word ${word} is in no day count`
          );
        }
        if (only.size === 0 && !live) {
          check(
            count("select count(*) from eq_day_counts where name = 'eq.mode'") >
              0,
            "the modes were counted by day"
          );
        }
      }
    );
  } finally {
    server?.kill("SIGKILL");
    await gate.close().catch(() => undefined);
    front.close();
    await telegram.close();
    postgres.stop();
    if (!keep && !builtTree)
      rmSync(join(scratch, "tree"), { recursive: true, force: true });
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
  }

  const failed = results.filter((result) => !result.passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `\n${String(results.length - failed.length)} of ${String(results.length)} points passed${live ? " on the real route" : " on fakes"}.`
  );
  if (liveBudget) console.log(liveBudget.summary());
  process.exitCode = failed.length > 0 ? 1 : 0;
}

await main();
