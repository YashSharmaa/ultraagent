/**
 * Where a reply's time goes, read from a turn's stage marks (fix-list F14, reply speed; plan d4
 * section 2, builder d4a). Pure: `scripts/e2e-speed.ts` hands it the rows of its own throwaway
 * database and the fake Telegram's times, and `scripts/lib/tests/speed-stages.test.ts` holds it.
 *
 * Two things the measured readings taught (decision BOA1), so a table here never hides them:
 *
 * - Every product mark but `first_delivered` keeps the LAST write (`recordTurnProgress` merges
 *   `stages` over the row). On a turn with more than one model call (a re-run with tools after the
 *   sentinel, a hedge copy, a retry, a failover, or a second step after a tool) `eve_model_started`,
 *   `model_request`, `model_first_text` and `model_finished` are the last call's, so the time of the
 *   calls before it lands in `turn_start` or `request_build`. A turn's path says which turns are one
 *   call, and only those read as the plain path.
 * - A missing mark is "not measured", never zero: a span with either end missing is left out.
 */
import { z } from "zod";
import { processEnvironment } from "../../shared/environment/process.ts";
import { certifyShare } from "../../core/telemetry/slo.ts";
import type { SloBlock, SloCertificate } from "../../core/telemetry/slo.ts";
import {
  quantileShown,
  quantileWithInterval,
  sampleQuantile,
} from "../../evals/stats/quantile.ts";

/** A turn's marks, epoch milliseconds by stage name (`conversation_turns.stages`). */
export type Stages = Readonly<Record<string, number>>;

/**
 * The consecutive spans of a plain reply, in the order a turn passes them, with the names a
 * reading of a running bot uses. `triage` and
 * `lookup` run beside the others; the rest add up to the first bubble.
 */
export const plainSpans = [
  { name: "door", from: "webhook", to: "triage_started" },
  { name: "triage", from: "triage_started", to: "triage_done" },
  { name: "to_window", from: "webhook", to: "burst_closed" },
  { name: "pre_model_code", from: "burst_closed", to: "dispatched" },
  { name: "lookup", from: "lookup_started", to: "lookup_done" },
  { name: "send_args", from: "dispatched", to: "accepted" },
  { name: "queue", from: "accepted", to: "eve_turn_started" },
  { name: "turn_start", from: "eve_turn_started", to: "eve_model_started" },
  { name: "request_build", from: "eve_model_started", to: "model_request" },
  { name: "first_token", from: "model_request", to: "model_first_text" },
  { name: "generation", from: "model_first_text", to: "model_finished" },
  { name: "release", from: "model_finished", to: "eve_first_text" },
  { name: "send", from: "eve_first_text", to: "first_delivered" },
  // The send's two parts (decision BOA10): `reply_completed` is written in `deliverText` after
  // Gate 10's send-time check and the narrow claims check, before the send's reads and the Bot API.
  { name: "send_checks", from: "eve_first_text", to: "reply_completed" },
  { name: "send_out", from: "reply_completed", to: "first_delivered" },
  { name: "first_bubble", from: "webhook", to: "first_delivered" },
  // The first call's own spans, from the first-write marks beside the last (decision BOB5): on a
  // turn of several calls, `turn_start` and `request_build` above hold the calls before the last
  // (BOA1), and these read the first call apart (gate stage, decision BOG2).
  {
    name: "first_call_start",
    from: "eve_turn_started",
    to: "first_eve_model_started",
  },
  {
    name: "first_call_request_build",
    from: "first_eve_model_started",
    to: "first_model_request",
  },
  {
    name: "first_call_first_token",
    from: "first_model_request",
    to: "first_model_first_text",
  },
  {
    name: "first_call_generation",
    from: "first_model_first_text",
    to: "first_model_finished",
  },
  // The send split at `send_started` (BOB7), the first write when the channel is asked: the wait
  // after the typed checks, then the reads and the channel itself.
  { name: "send_wait", from: "reply_completed", to: "send_started" },
  { name: "send_channel", from: "send_started", to: "first_delivered" },
] as const;

/**
 * The send's parts are this send's only when both their marks fall inside it: `reply_completed`
 * keeps its last write, so a later part of the reply (`rest`) can move it past the first bubble,
 * and a turn open across a deploy can have its first `send_started` after the first bubble.
 */
const insideTheSend = new Set<string>([
  "send_checks",
  "send_out",
  "send_wait",
  "send_channel",
]);

/**
 * Spans that end on a first write and start on a last write, or the reverse (BOB5, BOB7). On a
 * turn open across the deploy one can be read backwards, which is not measured, never negative.
 */
const firstWriteSpans = new Set<string>([
  "first_call_start",
  "first_call_request_build",
  "first_call_first_token",
  "first_call_generation",
  "send_wait",
  "send_channel",
]);

type SpanName = (typeof plainSpans)[number]["name"];

/** The first bubble's line (SPEED-CERT, decision SS1) and the tapback's (F14). */
const firstBubbleLineMs = 2000;
const tapbackLineMs = 1000;
/** The share a p90 asks for, at or under its line. */
const p90Share = 0.9;

/** A span in milliseconds, or undefined where either mark is missing (never zero). */
export function spanOf(stages: Stages, from: string, to: string) {
  const start = stages[from];
  const end = stages[to];
  if (start === undefined || end === undefined) return undefined;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return end - start;
}

/** Every span of a turn that both its marks measured, by name. */
function spansOf(stages: Stages) {
  const out: Partial<Record<SpanName, number>> = {};
  const sendFrom = stages.eve_first_text;
  const sendTo = stages.first_delivered;
  const inSend = (mark: string) => {
    const value = stages[mark];
    return (
      value !== undefined &&
      sendFrom !== undefined &&
      sendTo !== undefined &&
      value >= sendFrom &&
      value <= sendTo
    );
  };
  for (const span of plainSpans) {
    const ms = spanOf(stages, span.from, span.to);
    if (ms === undefined) continue;
    if (firstWriteSpans.has(span.name) && ms < 0) continue;
    if (
      insideTheSend.has(span.name) &&
      (ms < 0 || !inSend(span.from) || !inSend(span.to))
    ) {
      continue;
    }
    out[span.name] = ms;
  }
  return out;
}

/**
 * Tags a plain turn's record may carry. Each is a closed code or a count the product writes, never
 * words; a tag whose value is open (a line index, a model id) is kept as present only.
 */
const closedTags = [
  "route",
  "triage",
  "lookup",
  "first_bubbles",
  "early_reply",
  "first_bubble",
  "reply_rerun",
  "reply_held",
  "burst",
] as const;
const presenceTags = [
  "rerun_with_tools",
  "hedge",
  "compact_soon",
  "compact_now",
  "context_floor",
  "memory_high",
  "turn_cap",
  "danger_read",
] as const;

/** What one model call of a turn was, from `cost_ledger`: counts and codes, never words. */
export interface ReplyCall {
  readonly route: string | undefined;
  /** `first`, `hedge`, `retry`, `rerun`, `sentinel`, or none. */
  readonly attempt: string | undefined;
  readonly inputTokens: number | undefined;
  readonly cachedTokens: number | undefined;
  readonly outputTokens: number | undefined;
}

/** The routes whose calls report the turn's model marks (`observerFor` in `agent/agent.ts`). */
const turnModelRoutes = ["reply", "coordinator", "deep"] as const;

/**
 * Whether a turn's marks read as one model call, and if not, why. `several_calls` is any turn
 * whose last-write marks hold a later call's times; `lookup` looked something up first;
 * `off_chat` left the chat route; `no_model` was answered with no model.
 */
type TurnPath = "plain" | "several_calls" | "lookup" | "off_chat" | "no_model";

/** A turn's path, with the codes that put it there. */
export interface TurnPathReading {
  readonly path: TurnPath;
  readonly why: readonly string[];
}

export function turnPathOf(input: {
  readonly stages: Stages;
  readonly tags: Readonly<Record<string, string>>;
  /** `turn_tool_counts.model_calls`, where the turn settled with a row. */
  readonly modelCalls?: number | undefined;
  readonly calls?: readonly ReplyCall[] | undefined;
}): TurnPathReading {
  const { stages, tags } = input;
  if (tags.route !== undefined && tags.route !== "chat") {
    return { path: "off_chat", why: [`route ${tags.route}`] };
  }
  if (
    stages.model_request === undefined &&
    stages.eve_model_started === undefined
  ) {
    return { path: "no_model", why: ["no model mark"] };
  }
  const why: string[] = [];
  if (tags.rerun_with_tools !== undefined) why.push("rerun_with_tools");
  if (tags.hedge !== undefined) why.push("hedge");
  if ((input.modelCalls ?? 0) > 1) {
    why.push(`model_calls ${String(input.modelCalls)}`);
  }
  // Only the turn's own model calls: a triage or judge retry on its trace moves no mark of these.
  for (const call of (input.calls ?? []).filter((one) =>
    turnModelRoutes.some((route) => route === one.route)
  )) {
    if (
      call.attempt !== undefined &&
      call.attempt !== "first" &&
      !why.includes(`attempt ${call.attempt}`)
    ) {
      why.push(`attempt ${call.attempt}`);
    }
  }
  if (why.length > 0) return { path: "several_calls", why };
  if (stages.lookup_started !== undefined) {
    return { path: "lookup", why: ["lookup_started"] };
  }
  return { path: "plain", why: [] };
}

/** One plain turn as `speed.json` keeps it: marks relative to the webhook, closed tags, counts. */
export interface PlainTurnRecord {
  readonly arm: string;
  /** Which lane person, and their turn's place in the chat (1 is their first measured turn). */
  readonly person: number;
  readonly index: number;
  /** The webhook's epoch time, so sittings combine by the hour it fell in. */
  readonly webhookAt: number;
  /** Every mark, in milliseconds after the webhook. */
  readonly marks: Readonly<Record<string, number>>;
  readonly spans: Partial<Record<SpanName, number>>;
  readonly tags: Readonly<Record<string, string>>;
  readonly path: TurnPath;
  readonly why: readonly string[];
  readonly calls: readonly ReplyCall[];
  /** Bubbles of the reply and their lengths in characters, from the fake Telegram. */
  readonly bubbles: readonly number[];
  /** The counterfactual first bubble (C1 step 1), where `first_bubble_settled` was marked. */
  readonly settledFirstBubbleMs?: number | undefined;
  /** Time to the vendor's first byte through the lane's proxy, on this turn's reply calls. */
  readonly vendorFirstByteMs: readonly number[];
  /** Each memory recall's search time on this turn (`memory.recall_ms`). */
  readonly recallMs: readonly number[];
  /**
   * Each reply request's body in bytes through the lane's proxy (decision BOA9): how big a prompt
   * the turn sent, set beside the founders' `compact_soon` (31,500 tokens and more sent).
   */
  readonly requestBytes: readonly number[];
}

export function plainTurnRecord(input: {
  readonly arm: string;
  readonly person: number;
  readonly index: number;
  readonly stages: Stages;
  readonly tags: Readonly<Record<string, string>>;
  readonly modelCalls?: number | undefined;
  readonly calls?: readonly ReplyCall[] | undefined;
  readonly bubbles?: readonly number[] | undefined;
  readonly vendorFirstByteMs?: readonly number[] | undefined;
  readonly recallMs?: readonly number[] | undefined;
  readonly requestBytes?: readonly number[] | undefined;
}): PlainTurnRecord | undefined {
  const webhookAt = input.stages.webhook;
  if (webhookAt === undefined) return undefined;
  const marks: Record<string, number> = {};
  for (const [stage, at] of Object.entries(input.stages)) {
    if (Number.isFinite(at)) marks[stage] = at - webhookAt;
  }
  const tags: Record<string, string> = {};
  for (const tag of closedTags) {
    const value = input.tags[tag];
    if (value !== undefined && /^[a-z0-9_.:-]{1,40}$/u.test(value)) {
      tags[tag] = value;
    }
  }
  for (const tag of presenceTags) {
    if (input.tags[tag] !== undefined) tags[tag] = "1";
  }
  const { path, why } = turnPathOf(input);
  return {
    arm: input.arm,
    person: input.person,
    index: input.index,
    webhookAt,
    marks,
    spans: spansOf(input.stages),
    tags,
    path,
    why,
    calls: input.calls ?? [],
    bubbles: input.bubbles ?? [],
    settledFirstBubbleMs: counterfactualFirstBubble(input.stages),
    vendorFirstByteMs: input.vendorFirstByteMs ?? [],
    recallMs: input.recallMs ?? [],
    requestBytes: input.requestBytes ?? [],
  };
}

/** `p50 [p10-p90] n`, as the lane printed it before (CSP5), or "-" with nothing measured. */
export function shownSpread(values: readonly number[]) {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) return "-";
  const at = (q: number) =>
    quantileShown(sampleQuantile(finite, q), finite.length);
  return `${at(0.5)} [${at(0.1)}-${at(0.9)}] n=${String(finite.length)}`;
}

/** Each span's p50 and p90 with their intervals, over the turns that measured it. */
export function stageTable(turns: readonly Pick<PlainTurnRecord, "spans">[]) {
  const table: Record<
    string,
    {
      readonly n: number;
      readonly p50: string;
      readonly p90: string;
      readonly spread: string;
    }
  > = {};
  for (const { name } of plainSpans) {
    const values = turns.flatMap((turn) => {
      const ms = turn.spans[name];
      return ms === undefined ? [] : [ms];
    });
    table[name] = {
      n: values.length,
      p50: values.length === 0 ? "-" : quantileWithInterval(values, 0.5),
      p90: values.length === 0 ? "-" : quantileWithInterval(values, 0.9),
      spread: shownSpread(values),
    };
  }
  return table;
}

const mean = (values: readonly number[]) =>
  values.length === 0
    ? undefined
    : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);

/**
 * Each span's mean on turns whose first bubble was over the line against those at or under it, so
 * the spans that make a slow turn slow stand out. A turn with no first bubble is in neither.
 */
export function slowAgainstFast(
  turns: readonly Pick<PlainTurnRecord, "spans">[],
  lineMs = firstBubbleLineMs
) {
  const slow = turns.filter((turn) => (turn.spans.first_bubble ?? -1) > lineMs);
  const fast = turns.filter(
    (turn) =>
      turn.spans.first_bubble !== undefined && turn.spans.first_bubble <= lineMs
  );
  const out: Record<
    string,
    { readonly slow: number | undefined; readonly fast: number | undefined }
  > = {};
  for (const { name } of plainSpans) {
    const of = (group: typeof turns) =>
      mean(
        group.flatMap((turn) => {
          const ms = turn.spans[name];
          return ms === undefined ? [] : [ms];
        })
      );
    out[name] = { slow: of(slow), fast: of(fast) };
  }
  return { over: slow.length, atOrUnder: fast.length, means: out };
}

/**
 * The first bubble had it gone once its text settled (C1 step 1's shadow mark), never later than
 * the one measured: `first_delivered` less what the model wrote after `first_bubble_settled`.
 * Undefined where any of the three marks is missing.
 */
export function counterfactualFirstBubble(stages: Stages) {
  const measured = spanOf(stages, "webhook", "first_delivered");
  const after = spanOf(stages, "first_bubble_settled", "model_finished");
  if (measured === undefined || after === undefined) return undefined;
  return Math.min(measured, measured - Math.max(0, after));
}

/** A first-bubble reading of one sitting: one block, at or under the line, as `pnpm ctl slo` does. */
export function firstBubbleCertificate(firstBubbleMs: readonly number[]) {
  const good = firstBubbleMs.filter((ms) => ms <= firstBubbleLineMs).length;
  return certifyShare([{ good, total: firstBubbleMs.length }], p90Share);
}

/**
 * Tapbacks timed from the message to the reaction landing, against 1 s, on the ones that landed,
 * with how many landed of how many were sent beside it: a certificate over landed reactions alone
 * would pass a lane that reacted to few (plan section 2, the critic's point 12).
 */
export function tapbackReading(times: readonly (number | undefined)[]) {
  const landed = times.filter(
    (ms): ms is number => ms !== undefined && Number.isFinite(ms)
  );
  const good = landed.filter((ms) => ms <= tapbackLineMs).length;
  return {
    certificate: certifyShare([{ good, total: landed.length }], p90Share),
    reacted: landed.length,
    of: times.length,
    p50: landed.length === 0 ? "-" : quantileWithInterval(landed, 0.5),
    p90: landed.length === 0 ? "-" : quantileWithInterval(landed, 0.9),
  };
}

const hourMs = 3_600_000;

/**
 * Several sittings' first bubbles as one certificate, each clock hour a block, so Kish's design
 * effect counts the clustering of a sitting (plan section 2, `--combine`). Every turn with a first
 * bubble counts, whatever its path: the certificate reads what a person got.
 */
export function combinedCertificate(
  sittings: readonly (readonly Pick<PlainTurnRecord, "webhookAt" | "spans">[])[]
): SloCertificate & { readonly hours: readonly string[] } {
  const blocks = new Map<number, { good: number; total: number }>();
  for (const turns of sittings) {
    for (const turn of turns) {
      const ms = turn.spans.first_bubble;
      if (ms === undefined) continue;
      const hour = Math.floor(turn.webhookAt / hourMs);
      const block = blocks.get(hour) ?? { good: 0, total: 0 };
      block.total += 1;
      if (ms <= firstBubbleLineMs) block.good += 1;
      blocks.set(hour, block);
    }
  }
  const ordered = [...blocks.entries()].toSorted(([a], [b]) => a - b);
  const certificate = certifyShare(
    ordered.map(([, block]): SloBlock => block),
    p90Share
  );
  return {
    ...certificate,
    hours: ordered.map(([hour]) => new Date(hour * hourMs).toISOString()),
  };
}

/**
 * A session compacts after `runCompaction.afterTurns` (20) turns of one workflow run, and the turn
 * after a compaction starts on a fresh run (decision CSP1). A lane person's first turn ("hello
 * there") is one of those, so at most 19 more go to one person.
 */
export const turnsPerPersonCap = 19;

/**
 * How a lane's turns go to its people: every message a person is sent that can start a turn
 * counts (plain, long, tapback and burst), since each settles a turn of their session. Refuses a
 * plan that would put any person past the cap, naming the fewest people that would not.
 */
export function peoplePlan(input: {
  readonly people: number;
  readonly plain: number;
  readonly long?: number;
  readonly reactions?: number;
  readonly bursts?: number;
  /** Each person's unmeasured turns before the measured ones (BOA11), counted against the cap. */
  readonly warmUp?: number;
  readonly cap?: number;
}) {
  const warmUp = input.warmUp ?? 0;
  const cap = (input.cap ?? turnsPerPersonCap) - warmUp;
  if (!Number.isInteger(input.people) || input.people < 1) {
    throw new RangeError("--people takes a whole number, 1 or more.");
  }
  const kinds = {
    plain: input.plain,
    long: input.long ?? 0,
    reactions: input.reactions ?? 0,
    bursts: input.bursts ?? 0,
  };
  const total = kinds.plain + kinds.long + kinds.reactions + kinds.bursts;
  const most = Math.ceil(total / input.people);
  if (most > cap) {
    const warmed = warmUp > 0 ? `, and ${String(warmUp)} warm-up turns,` : "";
    throw new RangeError(
      `${String(total)} turns over ${String(input.people)} people is ${String(most)} for one${warmed} past ${String(cap + warmUp)}, so a session would compact mid-lane: use --people ${String(Math.ceil(total / cap))} or more.`
    );
  }
  /** Each kind dealt in turn, so every person gets its share of each. */
  const share = (count: number, who: number) =>
    Math.floor(count / input.people) + (who < count % input.people ? 1 : 0);
  return Array.from({ length: input.people }, (_, who) => ({
    plain: share(kinds.plain, who),
    long: share(kinds.long, who),
    reactions: share(kinds.reactions, who),
    bursts: share(kinds.bursts, who),
    warmUp,
    /** Where this person starts in the speed mix, so no question repeats in one chat. */
    mixOffset: (who * (cap + warmUp)) % 24,
  }));
}

/**
 * Unmeasured turns a new person of the founders' arm takes after their first, so no measured turn
 * answers the welcome (decision BOA11). The welcome's last line asks ("What should I start on?"),
 * and the answer lift (`answerLift`, `askedOutbound`) reads back over our last `lookBack` messages,
 * stepping over replies to turns that answered nothing: on the first fakes table (2026-11-19) every
 * founders' person's first 3 measured turns went to tools by code for it, 11 of 60, which no turn of
 * the founders' own, long past their welcome, would. After the first turn and these, the look-back
 * holds none of the welcome's lines.
 */
export function warmUpTurns(lookBack: number) {
  return Math.max(0, lookBack - 1);
}

/** What a warm-up says: made-up statements, none a question, a yes or a thanks, none in the mix. */
export const warmUpLines = [
  "just getting settled in here",
  "it rained all morning where i am",
  "my week has been a busy one",
] as const;

/**
 * A made-up memory of the size the founders keep, one line a fact, as the framework's file memory
 * stores it (`<!-- eve-memory-file-v1 lastAllocatedIndex=N -->`, then `i: words`). Made-up words
 * only, about nobody.
 */
export function madeUpMemory(lines: number) {
  const facts = [
    "prefers short answers in the morning",
    "has a dog called pepper-zx",
    "keeps the accounts of a small design studio",
    "likes filter coffee, no sugar",
    "is learning to swim on weekends",
    "keeps receipts in one folder for tax time",
    "[rule] invoices over 9,000 go to the accountant first",
    "plays badminton on thursdays",
    "is allergic to walnuts",
    "takes the 8:10 train on weekdays",
    "has a sister who lives in a coastal town",
    "is planning a trip somewhere cold next spring",
  ];
  const body = Array.from(
    { length: lines },
    (_, at) =>
      `${String(at + 1)}: ${facts[at % facts.length] ?? "likes tea"} (${String(at + 1)})`
  );
  return [
    `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(lines)} -->`,
    ...body,
    "",
  ].join("\n");
}

/** A process another builder or lane may be running, from a `ps -A -o command` line. */
const busyProcess =
  /(?:\bvitest\b|scripts\/e2e-[a-z-]+\.ts|tsc --noEmit|guard-host\.ts|\.output\/server\/index\.mjs|next build|eve build)/u;

/**
 * Whether the machine is quiet enough for a timing to mean something (plan section 1, fixed before
 * any run): no other builder process or lane, and the one-minute load at most half the cores, at
 * the start and at the end. Our own process and its children are left out by the caller.
 */
export function machineCheck(input: {
  readonly processes: readonly string[];
  readonly loadAtStart: number;
  readonly loadAtEnd?: number | undefined;
  readonly cores: number;
}) {
  const others = input.processes.filter((line) => busyProcess.test(line));
  // What voided it, by kind only: a command line can carry anything, so none is kept (BOA8).
  const kinds: Record<string, number> = {};
  for (const line of others) {
    const found = busyProcess.exec(line)?.[0] ?? "";
    const kind = /vitest/u.test(found)
      ? "vitest"
      : (/(e2e-[a-z-]+|guard-host)\.ts/u.exec(found)?.[1] ??
        found.replace(/^.*\//u, ""));
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  const limit = input.cores / 2;
  const loads = [input.loadAtStart, input.loadAtEnd].filter(
    (load): load is number => load !== undefined
  );
  const overLoad = loads.some((load) => load > limit);
  return {
    others: others.length,
    kinds,
    limit,
    loadAtStart: input.loadAtStart,
    loadAtEnd: input.loadAtEnd,
    void: others.length > 0 || overLoad,
  };
}

// The speed mix and the tapback mix (SPEED-CERT, decision SS1; F14) ------------------------------

/**
 * 12 general-knowledge questions, which a reader routes to chat nearly always, and 12
 * conversational messages from the labelled set's strata that a routing defect sends to tools
 * (`evals/decide/independent.json`). All made up. Kept here so a test can check no report holds one.
 */
const generalKnowledge = [
  "what's the capital of peru",
  "why is the sky blue",
  "how do i boil an egg",
  "tell me a fun fact about otters",
  "what does ephemeral mean",
  "suggest a name for my cat",
  "how many legs does a spider have",
  "what's a synonym for happy",
  "who wrote pride and prejudice",
  "how far is the moon",
  "what's the tallest mountain",
  "how do you say thanks in french",
] as const;
export const conversational = [
  "they offered me the role!!!",
  "passed my driving test on the first try",
  "sold my first painting today",
  "my grandfather passed away this morning",
  "thanks a ton, that saved me",
  "cool cool",
  "sounds good to me",
  "my cat knocked the whole christmas tree over and looked me dead in the eye",
  "i burnt the toast and set off the fire alarm at 6am",
  "i like my new haircut",
  "i'm sad that summer is over",
  "don't laugh but i just tried sushi for the first time",
] as const;
/** The two kinds taken in turn, so any 24 in a row hold 12 of each. */
export const speedMix: readonly string[] = generalKnowledge.flatMap(
  (question, index) => [question, conversational[index] ?? question]
);
/**
 * Made-up messages that read as small talk but need something current or something done, so the
 * reply route hands them over (`[[work]]`) and the turn re-runs with tools: the several-call chat
 * turns the lane never drew (0 of 70; `--long` goes to tools by design). The draw test chose from
 * these (H-3, `scripts/speed-sentinel-draw.ts`).
 */
export const sentinelCandidates: readonly string[] = [
  "is it raining in pune right now",
  "what's the usd to inr rate today",
  "who won the cricket match last night",
  "what time does the sun set in delhi today",
  "any news about the monsoon this week",
  "how much is petrol in mumbai today",
  "is the metro running late this morning",
  "what's the price of gold today",
  "is the stock market up today",
  "will it rain in chennai tomorrow",
  "what's the air quality in delhi today",
  "how's the traffic to the airport now",
  "what's the score in the football game",
  "remind me to drink water in 20 minutes",
  "what's on my calendar tomorrow",
  "how far is the nearest pharmacy",
  "what's the weather like in goa this weekend",
  "is the bank open on saturday this week",
  "what did the news say about the budget today",
  "check if my train to jaipur is on time",
];

/**
 * The candidates the draw test pinned (2026-11-20 03:34 UTC, 09:04 IST, reply on Terra, market `au`
 * at `internal`): each drew the sentinel on every run it had, 12 on 2 of 2 and the last on 1 of 1,
 * before the $0.02 budget stopped the draw at the 13th of 20. Triage's reading went unread on every
 * one (the script's own bug, fixed since, and no call left the machine), so where each routes is
 * read from the lane's own tags at the sitting. What `--sentinel <n>` sends, in this order.
 */
export const sentinelMix: readonly string[] = sentinelCandidates.slice(0, 13);

/** What the draw test read of one candidate: triage's route, and each run's hand-over or not. */
export interface SentinelDraw {
  readonly message: string;
  readonly route: string | undefined;
  readonly drew: readonly boolean[];
}

/**
 * Pinned: drew the sentinel on half or more of its runs (the plan's rule), unless triage read it as
 * another route, which would send it to tools before the reply route ran. An unread route excludes
 * nothing; the lane's own route tags say at the sitting where each one went.
 */
export function pinnedByDraw(rows: readonly SentinelDraw[]) {
  return rows
    .filter(
      (row) =>
        (row.route === undefined || row.route === "chat") &&
        row.drew.length > 0 &&
        row.drew.filter(Boolean).length * 2 >= row.drew.length
    )
    .map((row) => row.message);
}

// Jev's parts of a turn's triage, and the hour (H-3) ---------------------------------------------

/** One `model.call` span as the lane reads it from `telemetry_spans`: times and counts only. */
export interface ModelSpan {
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outputTokens?: number | undefined;
  readonly route?: string | undefined;
  readonly adapter?: string | undefined;
}

/** Smallest output first: today's first half, or SP-A's first part beside the rest. */
const bySize = (list: readonly ModelSpan[]) =>
  list.toSorted((a, b) => (a.outputTokens ?? 0) - (b.outputTokens ?? 0));

/** A turn's message triage parts start with `triage_started`; a later quick question is not one. */
const triagePartWindowMs = 250;

/** A turn's triage parts, by name, each its time in ms; `eqDone` from the turn's own mark. */
export interface TriageParts {
  readonly parts: number;
  readonly first?: number | undefined;
  readonly later?: number | undefined;
  readonly eq?: number | undefined;
  readonly rest?: number | undefined;
  readonly eqDone?: number | undefined;
}

/**
 * Jev's requests for the turn's own message (H-3): the `triage` spans on TypeSafe that started with
 * the turn's `triage_started`. Two are today's halves, named by size, the first the smaller. Three
 * are SP-A's: the EQ part is the one that ended at the turn's `triage_eq_done` mark, and of the other
 * two the first is the smaller. With three and no mark nothing is named. A missing mark is unknown,
 * never zero.
 */
export function triageParts(
  spans: readonly ModelSpan[],
  stages: Readonly<Record<string, number>>
): TriageParts {
  const started = stages.triage_started;
  if (started === undefined) return { parts: 0 };
  const eqMark = stages.triage_eq_done;
  const eqDone = eqMark === undefined ? undefined : eqMark - started;
  const parts = spans.filter(
    (span) =>
      span.route === "triage" &&
      span.adapter === "typesafe" &&
      span.startedAt >= started - 50 &&
      span.startedAt <= started + triagePartWindowMs
  );
  const shown = eqDone === undefined ? {} : { eqDone };
  if (parts.length === 2) {
    const [first, later] = bySize(parts);
    return {
      parts: 2,
      first: first?.durationMs,
      later: later?.durationMs,
      ...shown,
    };
  }
  if (parts.length === 3 && eqMark !== undefined) {
    const ends = (span: ModelSpan) =>
      Math.abs(span.startedAt + span.durationMs - eqMark);
    const eq = parts.toSorted((a, b) => ends(a) - ends(b))[0];
    const [first, rest] = bySize(parts.filter((span) => span !== eq));
    return {
      parts: 3,
      first: first?.durationMs,
      eq: eq?.durationMs,
      rest: rest?.durationMs,
      ...shown,
    };
  }
  return { parts: parts.length, ...shown };
}

/** The hour of the day in India, two digits: Jev's slow hours were 04:20 to 04:54 IST. */
export function istHour(epochMs: number) {
  const ist = new Date(epochMs + 5.5 * 3_600_000);
  return String(ist.getUTCHours()).padStart(2, "0");
}

/** Each part's spread, and `triage_eq_done`'s, over every turn and by the IST hour it started in. */
export function triagePartsTable(
  turns: readonly (TriageParts & { readonly startedAt: number })[]
) {
  const spreadOf = (list: typeof turns) => {
    const of = (name: "first" | "later" | "eq" | "rest") =>
      shownSpread(
        list.flatMap((turn) => (turn[name] === undefined ? [] : [turn[name]]))
      );
    return {
      first: of("first"),
      later: of("later"),
      eq: of("eq"),
      rest: of("rest"),
    };
  };
  const done = turns.flatMap((turn) =>
    turn.eqDone === undefined ? [] : [turn.eqDone]
  );
  const hours = [
    ...new Set(turns.map((turn) => istHour(turn.startedAt))),
  ].toSorted();
  return {
    ...spreadOf(turns),
    eqDone: done.length === 0 ? "unknown" : shownSpread(done),
    eqDoneUnknown: turns.length - done.length,
    parts: Object.fromEntries(
      [...new Set(turns.map((turn) => turn.parts))].map((count) => [
        String(count),
        turns.filter((turn) => turn.parts === count).length,
      ])
    ),
    byIstHour: Object.fromEntries(
      hours.map((hour) => [
        hour,
        spreadOf(turns.filter((turn) => istHour(turn.startedAt) === hour)),
      ])
    ),
  };
}

/** Messages a person would expect a tapback on: good news, thanks, a laugh, a closer. Made up. */
export const tapbackMix: readonly string[] = [
  "they offered me the role!!!",
  "thanks a ton, that saved me",
  "haha that's brilliant",
  "we just got engaged!!",
  "passed my driving test today",
  "perfect, thank you",
  "finally finished my thesis!",
  "lol love it",
  "my sister had her baby this morning",
  "great, that's all I needed",
];

// The lane's arms ---------------------------------------------------------------------------------

/** A value an arm's server is started with in `CONTROL_PLANE_OVERRIDES`. */
type OverrideValue = string | boolean | readonly string[];

/** The founders' own markets on their bot (session readings 2026-11-19: `in` and `au`). */
const foundersMarkets = ["au", "in"] as const;

/** The switches the founders' arm may be told their plane has on, by an operator's reading. */
const foundersSwitchNames = [
  "replyAtTriage",
  "firstBubbleEarly",
  "chatFirstBubbleEarly",
  // The earlier hand-over at the work sentinel (BOB10), set only where an operator read it.
  "chatSentinelHandOver",
] as const;
export type FoundersSwitches = Partial<
  Record<(typeof foundersSwitchNames)[number], boolean>
>;

/** `name=true,name=false` from `--founders-switches`, only the names the arm knows. */
export function foundersSwitchesFrom(text: string | undefined) {
  const switches: Record<string, boolean> = {};
  for (const pair of (text ?? "").split(",").filter(Boolean)) {
    const [name = "", value = ""] = pair.split("=");
    if (!foundersSwitchNames.some((known) => known === name)) {
      throw new RangeError(`--founders-switches knows no switch "${name}".`);
    }
    if (value !== "true" && value !== "false") {
      throw new RangeError(`--founders-switches ${name} takes true or false.`);
    }
    switches[name] = value === "true";
  }
  return switches satisfies FoundersSwitches;
}

/**
 * One arm of the lane: the market its people's numbers put them in, the overrides its server
 * runs with, and whether its first bubbles may certify. `on` and `off` are the old comparison
 * (`replyAtTriage` and `firstBubbleEarly` on in `us`, off in `us-ny`); only `founders` certifies,
 * in their own market at `internal`, with those two as their plane has them, off unless the
 * session read them on (they are in `notForTheOverlay`, so the founders' overlay never turns them
 * on). Every other switch is the founders' overlay's (FD1), as on their bot.
 */
export function laneArm(
  name: string,
  input: {
    readonly market?: string | undefined;
    readonly switches?: FoundersSwitches | undefined;
  }
) {
  if (name === "on" || name === "off") {
    const market = name === "on" ? "us" : "us-ny";
    const early = name === "on";
    return {
      name,
      market,
      certifies: false,
      warmsUp: false,
      phone: (id: number) =>
        `+1${name === "on" ? "202" : "212"}555${String(1000 + id - 7000)}`,
      overrides: Object.fromEntries<OverrideValue>([
        [`markets.${market}.status`, "internal"],
        [`markets.${market}.overrides.blob`, ["local-fs"]],
        [`markets.${market}.features.replyAtTriage`, early],
        [`markets.${market}.features.firstBubbleEarly`, early],
      ]),
    };
  }
  if (name !== "founders") {
    throw new RangeError(`--arms knows on, off and founders, not "${name}".`);
  }
  const market = input.market;
  if (
    market === undefined ||
    !foundersMarkets.some((known) => known === market)
  ) {
    throw new RangeError(
      `The founders' arm needs --market ${foundersMarkets.join(" or ")}, their own.`
    );
  }
  const switches = input.switches ?? {};
  const overrides = Object.fromEntries<OverrideValue>([
    [`markets.${market}.status`, "internal"],
    [
      `markets.${market}.features.replyAtTriage`,
      switches.replyAtTriage ?? false,
    ],
    [
      `markets.${market}.features.firstBubbleEarly`,
      switches.firstBubbleEarly ?? false,
    ],
    // C1's own switch, once it exists (plan section 2): set only where an operator read it.
    ...(switches.chatFirstBubbleEarly === undefined
      ? []
      : [
          [
            `markets.${market}.features.chatFirstBubbleEarly`,
            switches.chatFirstBubbleEarly,
          ] as const,
        ]),
    ...(switches.chatSentinelHandOver === undefined
      ? []
      : [
          [
            `markets.${market}.features.chatSentinelHandOver`,
            switches.chatSentinelHandOver,
          ] as const,
        ]),
  ]);
  return {
    name,
    market,
    certifies: true,
    // A new person past the welcome's open question, as the founders are (BOA11).
    warmsUp: true,
    phone: (id: number) =>
      market === "au"
        ? `+614${String(10_000_000 + id).slice(-8)}`
        : `+919${String(800_000_000 + id)}`,
    overrides,
  };
}

// --combine ---------------------------------------------------------------------------------------

const recordSchema = z.looseObject({
  webhookAt: z.number(),
  spans: z.record(z.string(), z.number()),
});
const sittingSchema = z.record(
  z.string(),
  z.looseObject({ plainTurns: z.array(recordSchema).optional() })
);

/**
 * Each sitting's plain turns of one arm, from the `speed.json` each wrote, for one certificate
 * over all of them. A file without that arm's `plainTurns` is refused, not read as no turns.
 */
export function sittingsFrom(texts: readonly string[], arm = "founders") {
  return texts.map((text, at) => {
    const sitting = sittingSchema.parse(JSON.parse(text));
    const turns = sitting[arm]?.plainTurns;
    if (turns === undefined) {
      throw new Error(
        `Sitting ${String(at + 1)} holds no plainTurns for the ${arm} arm.`
      );
    }
    return turns.map((turn) => ({
      webhookAt: turn.webhookAt,
      spans: turn.spans,
    }));
  });
}

// The machine and the lane's own hosts -----------------------------------------------------------

/** One `ps -A -o pid=,ppid=,command=` line, read. */
function processRows(lines: readonly string[]) {
  return lines.flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    return found
      ? [
          {
            pid: Number(found[1]),
            ppid: Number(found[2]),
            command: found[3] ?? "",
          },
        ]
      : [];
  });
}

/**
 * The checkout a standing bot runs from on this machine, if one does: `SPEED_STANDING_TREE`, its
 * full path. Unset, no process is taken for a standing one.
 */
function standingTreeFromEnvironment() {
  const tree = processEnvironment().SPEED_STANDING_TREE;
  return tree === undefined || tree === "" ? undefined : tree;
}

/** Whether a command names `tree`, as its folder or a path under it. */
function namesTree(command: string, tree: string) {
  const at = command.indexOf(tree);
  if (at === -1) return false;
  const after = command.charAt(at + tree.length);
  return after === "" || after === "/" || after === "'" || after === " ";
}

/**
 * The standing processes (decision BOA8): every process whose command, or an ancestor's, names the
 * standing bot's tree. A bot and its guard that run all day would void every sitting if counted;
 * they are left out of the machine check and counted apart, and their chatting during a sitting
 * still shows in the load.
 */
function foundersPids(
  rows: ReturnType<typeof processRows>,
  standingTree: string | undefined
) {
  if (standingTree === undefined) return new Set<number>();
  const parentOf = new Map(rows.map((row) => [row.pid, row.ppid]));
  const named = new Set(
    rows
      .filter((row) => namesTree(row.command, standingTree))
      .map((row) => row.pid)
  );
  return new Set(
    rows
      .filter((row) => {
        for (
          let at: number | undefined = row.pid;
          at !== undefined && at > 1;
          at = parentOf.get(at)
        ) {
          if (named.has(at)) return true;
        }
        return false;
      })
      .map((row) => row.pid)
  );
}

/** How many of the listed processes are the standing bot and guard (BOA8). */
export function foundersStanding(
  lines: readonly string[],
  standingTree = standingTreeFromEnvironment()
) {
  return foundersPids(processRows(lines), standingTree).size;
}

/**
 * The `ps -A -o pid=,ppid=,command=` lines that are not this run: its own process, the ones that
 * started it (the gate lock, tsx) and the ones it started (its server), left out by pid; and the
 * standing bot and guard (BOA8), counted by `foundersStanding` instead. A lane starts no
 * guard of its own since its server screens with the hosted guard (LHG5), so H-2's `--own-guard`,
 * which left one out, is gone.
 */
export function othersOf(
  lines: readonly string[],
  selfPid: number,
  standingTree = standingTreeFromEnvironment()
) {
  const rows = processRows(lines);
  const founders = foundersPids(rows, standingTree);
  const parentOf = new Map(rows.map((row) => [row.pid, row.ppid]));
  const ours = new Set<number>([selfPid]);
  for (
    let pid = parentOf.get(selfPid);
    pid !== undefined && pid > 1;
    pid = parentOf.get(pid)
  ) {
    ours.add(pid);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (!ours.has(row.pid) && ours.has(row.ppid) && row.ppid !== 1) {
        // Only what this run started: its ancestors' other children are someone else's.
        if (row.ppid === selfPid || isDescendant(row.ppid, selfPid, parentOf)) {
          ours.add(row.pid);
          grew = true;
        }
      }
    }
  }
  return rows
    .filter((row) => !ours.has(row.pid) && !founders.has(row.pid))
    .map((row) => row.command);
}

function isDescendant(
  pid: number,
  of: number,
  parentOf: ReadonlyMap<number, number>
) {
  for (
    let at = parentOf.get(pid);
    at !== undefined && at > 1;
    at = parentOf.get(at)
  ) {
    if (at === of) return true;
  }
  return pid === of;
}

/** A standing bot's memory model hosts: never a lane's. */
const foundersModelPorts = new Set(["61501", "61502", "61503", "61504"]);

/** A memory model host of the lane's own, on this machine, or a refusal. */
export function ownMemoryHost(address: string) {
  const url = new URL(address);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(
      "--memory-host must be a host of the lane's own on this machine."
    );
  }
  if (foundersModelPorts.has(url.port)) {
    throw new Error(
      "--memory-host names one of a standing bot's model hosts. Start one of the lane's own."
    );
  }
  return url.toString().replace(/\/$/u, "");
}

/**
 * When a turn's burst window closed, as the lane reads it in each arm (SP1, SXR3I-60). Where a
 * reply starts at triage, `burst_closed` marks the claim at triage's answer, and the window, which
 * then gates only the send, ends at `window_end`; where the turn waited the window out,
 * `burst_closed` is that end. Undefined with neither mark.
 */
export function windowClosedAt(stages: Stages) {
  return stages.window_end ?? stages.burst_closed;
}

/**
 * Why a long answer on a route with tools broke one reply's shape (ONR4, SXR3I-61), or undefined
 * where it kept it: one message for their one message, no early first bubble (one reply leaves
 * no room for one), no words before the model finished (the record rule, SP4 and R4), and each of
 * its first three sentences said once. `said` is what they got for it, the "On it" line left out.
 */
export function oneReplyLongAnswerBroken(input: {
  readonly said: readonly string[];
  /** The turn's `first_bubble` tag. */
  readonly firstBubble: string | undefined;
  /** When the model wrote the answer's last words. */
  readonly lastWriteAt: number | undefined;
  /** When the framework first saw its words (`eve_first_text`). */
  readonly firstTextAt: number | undefined;
  /** When the first message of the answer went. */
  readonly firstSentAt: number | undefined;
  readonly answer: string;
}) {
  if (input.lastWriteAt === undefined) return "The long answer never finished.";
  if (input.said.length !== 1) {
    return `${String(input.said.length)} messages for their one message`;
  }
  if (input.firstBubble !== undefined) {
    return `an early first bubble went (tag ${input.firstBubble})`;
  }
  if (
    (input.firstTextAt ?? 0) < input.lastWriteAt ||
    (input.firstSentAt ?? 0) < input.lastWriteAt
  ) {
    return "Words reached the framework or the phone before the model finished, so the record rule moved.";
  }
  const heard = input.said.join(" ").toLowerCase().replaceAll(/\s+/gu, " ");
  for (const sentence of input.answer.split(/(?<=\.) /u).slice(0, 3)) {
    const words = sentence.toLowerCase().slice(0, 40);
    const times = heard.split(words).length - 1;
    if (times !== 1) return `"${words}" was said ${String(times)} times`;
  }
  return undefined;
}

/** Whether a time falls inside a turn, from its webhook to its first bubble (or its settling). */
export function inTurn(at: number, stages: Stages) {
  const from = stages.webhook;
  const to = stages.first_delivered ?? stages.settled;
  return from !== undefined && to !== undefined && at >= from && at <= to;
}

/** The longest Bot API round trip the lane will pretend, past anything the founders' bot shows. */
const longestChannelTripMs = 5000;

/**
 * `--telegram-ms`: the founders' own Bot API round trip, read by hand (decision BOA7). 0, the
 * default, keeps the lane's fake Telegram answering at once, as every earlier sitting ran.
 */
export function channelTripFrom(text: string | undefined) {
  if (text === undefined) return 0;
  const ms = Number(text);
  if (!/^\d+$/u.test(text) || ms > longestChannelTripMs) {
    throw new Error(
      `--telegram-ms takes a whole number of milliseconds from 0 to ${String(longestChannelTripMs)}.`
    );
  }
  return ms;
}

function waitFor(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * One Bot API call on the lane's fake Telegram as it goes from the founders' bot (decision BOA7):
 * half the trip before the fake sees it, so a reaction or a message lands when Telegram would have
 * it, and half after it answers, so the server's `first_delivered` waits the whole trip.
 */
export async function throughChannelTrip<T>(
  tripMs: number,
  answer: () => Promise<T>
) {
  if (tripMs <= 0) return answer();
  const there = Math.floor(tripMs / 2);
  await waitFor(there);
  const answered = await answer();
  await waitFor(tripMs - there);
  return answered;
}
