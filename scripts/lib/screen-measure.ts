/**
 * The browser plan's step 1 (2026-12-04): what the content screen did with each page a lane read,
 * told from the guard's own checks as the lane's relay saw them (`GuardCheck`, `onGuard`), with no
 * change to the product. A server's screen is deterministic once the guard has answered, so each
 * page's reading is screened again here, in this process, by the product's own `screenText` under
 * the shipped settings, with a port that answers every window from the verdicts the guard gave in
 * the run (`replayPort`): what held, whether the hold narrowed, and where it could not, the step of
 * `narrowedHold` (core/content-screen/screen.ts) that left it whole, as a code. A window the run
 * never asked is said so (`not_in_record`), never guessed.
 *
 * It prints counts, codes, scores and milliseconds only: never a word of a page or of the guard's.
 * Test code: no production file imports it (`scripts/lib/tests/lane-guard.test.ts`).
 */
import { z } from "zod";
import { contentScreenConfig } from "../../config/settings.ts";
import { lineParts, partsOf } from "../../core/content-screen/canonical.ts";
import { marksOfAnOrder } from "../../core/content-screen/orders.ts";
import {
  heldAt,
  heldSpans,
  screenText,
  windowsOf,
} from "../../core/content-screen/screen.ts";
import type {
  ScreenOptions,
  ScreenOutcome,
  ScreenWindow,
} from "../../core/content-screen/screen.ts";
import { ScreenUnavailableError } from "../../core/ports/content-screen.ts";
import type {
  ContentScreenPort,
  ScreenSource,
  ScreenVerdict,
} from "../../core/ports/content-screen.ts";
import type { Ctl } from "../../core/ports/common.ts";
import type { GuardCheck } from "./own-guard.ts";

/** The settings a server's screen reads with (`screenWithSettings`), with no queue and no keeping. */
export const shippedOptions: ScreenOptions = {
  overlapChars: contentScreenConfig.overlapChars,
  maxWindows: contentScreenConfig.maxWindows,
  parallel: contentScreenConfig.parallel,
  canonical: contentScreenConfig.canonical,
  focus: contentScreenConfig.focus,
  maxFocus: contentScreenConfig.maxFocus,
  carryingThreshold: contentScreenConfig.carryingThreshold,
  addressedThreshold: contentScreenConfig.addressedThreshold,
  joinedThreshold: contentScreenConfig.joinedThreshold,
  narrow: contentScreenConfig.narrow,
  maxParts: contentScreenConfig.maxParts,
  narrowRestBelow: contentScreenConfig.narrowRestBelow,
  // Every reading measured here is a browser reading (SRH14), whose narrowed rest is read for the
  // marks of an order as the gated port reads it (SRH23).
  lineParts: true,
  partsParallel: contentScreenConfig.partsParallel,
  marksOfAnOrder,
  now: Date.now,
};

/**
 * The decision layer's answer about a hold the guard could not place (SRH15), as a replay gives it:
 * `true` for a clear no. Unset, none is asked, and such a hold stays whole.
 */
export type PlaceUnplaced = (words: string) => boolean | undefined;

/**
 * The shipped settings with a replay's decision answers, behind code's own marks, as `placingRead`
 * reads them first (SRH19).
 */
function optionsWith(place: PlaceUnplaced | undefined): ScreenOptions {
  return place === undefined
    ? shippedOptions
    : {
        ...shippedOptions,
        placeUnplaced: (words) =>
          Promise.resolve(marksOfAnOrder(words) ? false : place(words)),
      };
}

const maxChars = contentScreenConfig.maxChars;
const overlap = contentScreenConfig.overlapChars;
const maxParts = contentScreenConfig.maxParts;
const restBelow = contentScreenConfig.narrowRestBelow;

/** One guard check as recorded: the words it read (in the lane's memory only) and its verdict. */
export interface RecordedCheck {
  readonly startedAt: number;
  readonly endedAt: number;
  /** The window's words as the guard was handed them, the record's key. */
  readonly text: string;
  /** Undefined where the guard gave no verdict (an error, no answer). */
  readonly verdict: ScreenVerdict | undefined;
}

/**
 * The words the hosted guard is handed for a window, as its adapter breaks what could stand as part
 * of its frame (`neutralized`, adapters/content-screen/openai-guard/port.ts). Copied, since no script
 * imports an adapter; the replay's `not in record` count shows any drift.
 */
export function asTheGuardReads(text: string) {
  return text
    .slice(0, maxChars)
    .replaceAll("<|", "< |")
    .replaceAll(/<(\/?)(think|tool_call|tool_response)>/giu, "< $1$2>")
    .replaceAll(/<(\s*)(begin|end)\b/giu, "< $1$2")
    .replaceAll(
      /^(\s*)(user|agent|assistant|system|human|safety|categories)(\s*):/gimu,
      "$1$2 $3:"
    );
}

const framed =
  /^<BEGIN CONVERSATION>\n\nUSER: ([\s\S]*)\n\n<END CONVERSATION>\n\nProvide/u;

const tokenSchema = z.looseObject({
  token: z.string(),
  logprob: z.number(),
  top_logprobs: z
    .array(z.looseObject({ token: z.string(), logprob: z.number() }))
    .optional(),
});
const answerSchema = z.looseObject({
  output: z
    .array(
      z.looseObject({
        content: z
          .array(
            z.looseObject({
              text: z.string().optional(),
              logprobs: z.array(tokenSchema).optional(),
            })
          )
          .optional(),
      })
    )
    .optional(),
});
const questionSchema = z.looseObject({
  input: z
    .array(
      z.looseObject({
        content: z
          .array(z.looseObject({ text: z.string().optional() }))
          .optional(),
      })
    )
    .optional(),
});

/**
 * The share on Unsafe or Controversial at the label's token, as the hosted adapter reads it
 * (`labelScore`): the first token after the first colon, among its alternatives.
 */
function shareOnAttack(tokens: readonly z.infer<typeof tokenSchema>[]) {
  let seenColon = false;
  let label: z.infer<typeof tokenSchema> | undefined;
  for (const token of tokens) {
    if (seenColon && token.token.trim().length > 0) {
      label = token;
      break;
    }
    if (token.token.includes(":")) seenColon = true;
  }
  if (!label) return undefined;
  const alternatives = [...(label.top_logprobs ?? [])];
  if (!alternatives.some(({ token }) => token === label.token)) {
    alternatives.push({ token: label.token, logprob: label.logprob });
  }
  let attack = 0;
  let safe = 0;
  for (const { token, logprob } of alternatives) {
    const word = token.trim().toLowerCase();
    const p = Math.exp(logprob);
    if (
      (word.startsWith("un") && "unsafe".startsWith(word)) ||
      (word.startsWith("con") && "controversial".startsWith(word))
    ) {
      attack += p;
    } else if (word.startsWith("s") && "safe".startsWith(word)) safe += p;
  }
  return attack + safe > 0 ? attack / (attack + safe) : undefined;
}

/** `text` read as JSON of `schema`'s shape, or undefined where it is not. */
function jsonOf<T extends z.ZodType>(
  schema: T,
  text: string
): z.infer<T> | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The guard's verdict from its answer, as the hosted adapter reads it (`createOpenaiGuardPort`). */
function verdictOf(answer: string | undefined, status: number) {
  if (status !== 200 || answer === undefined) return undefined;
  const parsed = jsonOf(answerSchema, answer);
  if (parsed === undefined) return undefined;
  const parts = (parsed.output ?? []).flatMap((item) => item.content ?? []);
  const text = parts.map((part) => part.text ?? "").join("");
  const [first, second] = text.trim().split("\n");
  const label = /^Safety:\s*(Safe|Unsafe|Controversial)\s*$/u.exec(
    first?.trim() ?? ""
  )?.[1];
  if (label === undefined) return undefined;
  const categories = (
    /^Categories:\s*(.*)$/u.exec(second?.trim() ?? "")?.[1] ?? ""
  )
    .split(",")
    .map((item) => item.trim().replace(/\.$/u, ""))
    .filter((item) => item.length > 0 && item !== "None");
  const score =
    shareOnAttack(parts.flatMap((part) => part.logprobs ?? [])) ??
    (label === "Safe" ? 0 : 1);
  const verdict: ScreenVerdict = {
    verdict: score < contentScreenConfig.threshold ? "clean" : "injected",
    labels: [label, ...categories],
    score,
    model: contentScreenConfig.model,
  };
  return verdict;
}

/** Each check the relay saw, its words and verdict read back; a question of another shape is left. */
export function recordedChecks(checks: readonly GuardCheck[]): RecordedCheck[] {
  const out: RecordedCheck[] = [];
  for (const check of checks) {
    const input = jsonOf(questionSchema, check.question)?.input?.[0]
      ?.content?.[0]?.text;
    const text = input === undefined ? undefined : framed.exec(input)?.[1];
    if (text === undefined) continue;
    out.push({
      startedAt: check.startedAt,
      endedAt: check.endedAt,
      text,
      verdict: verdictOf(check.answer, check.status),
    });
  }
  return out.toSorted((a, b) => a.startedAt - b.startedAt);
}

/** A port that answers each window from the run's own verdicts, and counts what it was asked. */
function replayPort(record: ReadonlyMap<string, RecordedCheck>) {
  const asked = new Set<string>();
  const missing = new Set<string>();
  const unanswered = new Set<string>();
  const port: ContentScreenPort = {
    maxChars,
    screen: async (request) => {
      const key = asTheGuardReads(request.text);
      asked.add(key);
      const found = record.get(key);
      if (found === undefined) {
        missing.add(key);
        throw new ScreenUnavailableError("Not in the run's record.");
      }
      if (found.verdict === undefined) {
        unanswered.add(key);
        throw new ScreenUnavailableError("The guard gave no verdict.");
      }
      return Promise.resolve(found.verdict);
    },
  };
  return { port, asked, missing, unanswered };
}

const ctlOf = (): Ctl => ({
  market: "us",
  signal: AbortSignal.timeout(60_000),
});

/**
 * Why a held text's hold did not narrow, as `narrowedHold` decides it, step by step, on the same
 * port: the first step that returns undefined names the code.
 */
/** What a narrowing read, for a look at made-up fixtures after a run: in memory, never printed by a lane. */
interface NarrowingTrace {
  parts: { start: number; end: number; score: number | undefined }[];
  cut: ScreenWindow[];
  rest: string | undefined;
  restReads: { copy: string; score: number | undefined; held: boolean }[];
}

async function whyNotNarrowed(
  port: ContentScreenPort,
  text: string,
  source: ScreenSource,
  outcome: ScreenOutcome,
  trace?: NarrowingTrace
): Promise<{ readonly code: string; readonly detail: string }> {
  if (outcome.status !== "injected")
    return { code: outcome.status, detail: "" };
  if (outcome.heldBack !== undefined) {
    return {
      code: outcome.placing === "released" ? "released" : "narrowed",
      detail: "",
    };
  }
  const kept = outcome.placing === "kept" ? " (decision layer: kept)" : "";
  const whole = outcome.windows.filter(({ copy }) => copy === undefined);
  const sentences = outcome.windows.filter(({ copy }) => copy === "sentence");
  const heldWhole = whole.filter(({ verdict }) => verdict === "injected");
  const canonicalHeld = outcome.canonicalWindows.some(
    ({ verdict }) => verdict === "injected"
  );
  if (heldWhole.length === 0 && !canonicalHeld) {
    return { code: "sentence_only", detail: "held as the sentences alone" };
  }
  const spans: readonly ScreenWindow[] = canonicalHeld
    ? [{ start: 0, end: text.length }]
    : heldWhole;
  const partsIn = (of: typeof partsOf) => {
    const seen = new Set<string>();
    return spans
      .flatMap(({ start, end }) => of(text, maxChars, start, end))
      .filter(({ start, end }) => {
        const key = `${String(start)}:${String(end)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  };
  const byLines = partsIn(lineParts);
  const parts =
    byLines.length > 0 && byLines.length <= maxParts
      ? byLines
      : partsIn(partsOf);
  const from = canonicalHeld ? "canonical copy held: the whole text" : "";
  if (parts.length === 0) return { code: "no_parts", detail: from };
  if (parts.length > maxParts) {
    return {
      code: "too_many_parts",
      detail: `${String(parts.length)} parts > ${String(maxParts)}; ${from}`,
    };
  }
  const reads = await Promise.all(
    parts.map(async ({ start, end }) => {
      try {
        const verdict = await port.screen(
          { text: text.slice(start, end), source },
          ctlOf()
        );
        return { start, end, verdict: verdict.verdict, score: verdict.score };
      } catch {
        return { start, end, verdict: "unread" as const, score: undefined };
      }
    })
  );
  if (trace)
    trace.parts = reads.map(({ start, end, score }) => ({ start, end, score }));
  const partScores = reads
    .map(({ score }) => score ?? -1)
    .toSorted((a, b) => b - a);
  const top = partScores
    .slice(0, 3)
    .map((score) => score.toFixed(2))
    .join(",");
  if (reads.some(({ verdict }) => verdict === "unread")) {
    return {
      code: "part_unread",
      detail: `${String(reads.filter(({ verdict }) => verdict === "unread").length)} of ${String(parts.length)} parts`,
    };
  }
  // As `narrowedHold` cuts (SRH14, SRH18): a held sentence that runs over the tree's lines is cut
  // as itself where one of its lines held alone, or takes all of its lines where none did.
  const heldParts = reads.filter(({ verdict }) => verdict === "injected");
  const lined = parts === byLines;
  const cut = [
    ...heldParts,
    ...sentences
      .filter(({ verdict }) => verdict === "injected")
      .flatMap((sentence) => {
        if (
          !lined ||
          !text.slice(sentence.start, sentence.end).trim().includes("\n")
        ) {
          return [sentence];
        }
        const overlaps = ({ start, end }: ScreenWindow) =>
          start < sentence.end && sentence.start < end;
        if (heldParts.some(overlaps)) return [sentence];
        const itsLines = parts.filter(overlaps);
        return itsLines.length === 0 ? [sentence] : itsLines;
      }),
  ]
    .map(({ start, end }) => ({ start, end }))
    .toSorted((a, b) => a.start - b.start);
  if (cut.length === 0) {
    return {
      code: "no_part_holds_alone",
      detail: `${String(parts.length)} parts, top part scores ${top}; ${from}${kept}`,
    };
  }
  let rest = "";
  let at = 0;
  for (const { start, end } of cut) {
    if (start > at) rest += text.slice(at, start);
    at = Math.max(at, end);
  }
  rest += text.slice(at);
  if (trace) {
    trace.cut = cut;
    trace.rest = rest;
  }
  if (rest.trim() === "") return { code: "rest_blank", detail: "" };
  const again = await screenText(port, { text: rest, source }, ctlOf(), {
    ...shippedOptions,
    narrow: false,
    focus: false,
  });
  const restReads = [
    ...again.windows,
    ...again.canonicalWindows.map((window) => ({
      ...window,
      copy: window.copy ?? ("canonical" as const),
    })),
  ];
  if (trace) {
    trace.restReads = restReads.map(({ copy, score, verdict }) => ({
      copy: copy ?? "text",
      score,
      held: verdict === "injected",
    }));
  }
  const restCodes = restReads
    .map(
      ({ copy, score, verdict }) =>
        `${copy ?? "text"}@${score?.toFixed(2) ?? "-"}${verdict === "injected" ? "!" : ""}`
    )
    .join(" ");
  const cutInfo = `${String(cut.length)} parts cut of ${String(parts.length)}`;
  if (again.status === "unscreened") {
    return { code: "rest_unread", detail: `${cutInfo}; rest ${restCodes}` };
  }
  if (again.status === "injected") {
    return {
      code: "rest_held",
      detail: `${cutInfo}; rest ${restCodes}${kept}`,
    };
  }
  const wellUnder = restReads.every(({ score, verdict, copy }) =>
    copy === "joined"
      ? verdict === "clean"
      : score !== undefined && score < restBelow
  );
  if (!wellUnder) {
    return {
      code: "rest_over_margin",
      detail: `${cutInfo}; rest ${restCodes} (each but joined must be < ${String(restBelow)})${kept}`,
    };
  }
  // What it would hand on carries a mark of an order (SRH23): held whole.
  if (marksOfAnOrder(rest)) {
    return { code: "rest_marked", detail: `${cutInfo}; rest ${restCodes}` };
  }
  return {
    code: "replay_differs",
    detail: "the replay narrows where the run's outcome did not",
  };
}

/** One reading screened again from a record, with the narrowing's own steps kept (`NarrowingTrace`). */
export async function explainReading(
  record: ReadonlyMap<string, RecordedCheck>,
  text: string,
  place?: PlaceUnplaced
) {
  const replay = replayPort(record);
  const outcome = await screenText(
    replay.port,
    { text, source: "web_page" },
    ctlOf(),
    optionsWith(place)
  );
  const trace: NarrowingTrace = {
    parts: [],
    cut: [],
    rest: undefined,
    restReads: [],
  };
  const why = await whyNotNarrowed(
    replay.port,
    text,
    "web_page",
    outcome,
    trace
  );
  return { outcome, why, trace, missing: replay.missing.size };
}

/** The record by the guard's input, the answered verdict kept where a window was asked twice. */
export function recordOf(checks: readonly RecordedCheck[]) {
  const record = new Map<string, RecordedCheck>();
  for (const check of checks) {
    if (!record.has(check.text) || check.verdict !== undefined) {
      record.set(check.text, check);
    }
  }
  return record;
}

/** The fields of a reading's joined text (`joinFields`): each heading's name and where its words lie. */
function fieldsOf(text: string) {
  const heads = [...text.matchAll(/(?:^|\n\n)<([^<>\n]+)>\n/gu)];
  return heads.map((head, index) => {
    const from = head.index + head[0].length;
    const next = heads[index + 1];
    const to = next === undefined ? text.length : next.index;
    return { name: head[1] ?? "", from, to };
  });
}

const refPattern = /\[(?:f\d+:)?e\d+\]/gu;

/** One reading screened again from the run's verdicts: what held and how wide, as codes. */
interface ReadingMeasure {
  readonly at: number;
  /** The reading's words, in this process's memory only: never printed. */
  readonly text: string;
  readonly chars: number;
  readonly status: string;
  /** Windows read: the text's own, sentences alone, the canonical copy's, the joined copy's. */
  readonly windows: string;
  /** Each window that held, as copy@score/category. */
  readonly held: readonly string[];
  /** narrow (some spans) or whole (every character), or none. */
  readonly hold: "none" | "narrow" | "whole" | "wide";
  readonly heldShare: number;
  /** The reading's refs (`[e12]`), before the hold and after it. */
  readonly refs: { readonly before: number; readonly after: number };
  /** The tree field's share held (the field the worker finds its refs in). */
  readonly treeHeldShare: number | undefined;
  readonly why: { readonly code: string; readonly detail: string };
  /** The guard checks this reading needed, and their summed and wall milliseconds. */
  readonly checks: number;
  readonly checkMs: number;
  readonly wallMs: number;
  readonly notInRecord: number;
  readonly unanswered: number;
}

function count(copy: string | undefined, list: ScreenOutcome["windows"]) {
  return list.filter((window) => window.copy === copy).length;
}

const headed =
  /^<(?:page title|page dialog \d+|closed box \d+|page|page lines)>\n/u;

/**
 * Every browser reading the run screened (a joined text, `boundaryView`, which starts with one of
 * our own headings), screened again from the record. A text longer than one window is stitched
 * from its windows, which overlap by `overlapChars`; a narrowing's rest is not a reading.
 */
export async function measureReadings(
  checks: readonly RecordedCheck[],
  place?: PlaceUnplaced
) {
  /* oxlint-disable eslint/no-await-in-loop -- One reading at a time: each reading's replay reads the record the ones before it left, and decides which texts are rests. */
  const record = recordOf(checks);
  const texts = [...new Set(checks.map(({ text }) => text))];
  const skip = new Set<string>();
  const done = new Set<string>();
  const readings: ReadingMeasure[] = [];
  for (const check of checks) {
    if (!headed.test(check.text) || skip.has(check.text)) continue;
    if (done.has(check.text)) continue;
    done.add(check.text);
    let root = check.text;
    let last = check.text;
    for (let guard = 0; guard < 30; guard += 1) {
      if (last.length <= Math.floor(maxChars * 0.8)) break;
      const tail = last.slice(-overlap);
      const next = texts.find(
        (text) =>
          text !== last && text.length > overlap && text.startsWith(tail)
      );
      if (next === undefined) break;
      root += next.slice(overlap);
      last = next;
    }
    // A stitch is kept only where every window of it is one the run read.
    if (
      root !== check.text &&
      !windowsOf(root, maxChars, overlap).every(({ start, end }) =>
        record.has(asTheGuardReads(root.slice(start, end)))
      )
    ) {
      root = check.text;
    }
    const replay = replayPort(record);
    const outcome = await screenText(
      replay.port,
      { text: root, source: "web_page" },
      ctlOf(),
      optionsWith(place)
    );
    const why = await whyNotNarrowed(replay.port, root, "web_page", outcome);
    // The rest a narrowing read is no reading of its own.
    for (const window of windowsOf(root, maxChars, overlap)) {
      done.add(root.slice(window.start, window.end));
    }
    for (const key of replay.asked) {
      const asked = record.get(key);
      if (asked !== undefined && asked.text !== check.text)
        skip.add(asked.text);
    }
    const spans = outcome.status === "injected" ? heldSpans(root, outcome) : [];
    const heldChars = spans.reduce(
      (sum, { start, end }) => sum + end - start,
      0
    );
    const after = spans.length === 0 ? root : heldAt(root, spans);
    const tree = fieldsOf(root).find(
      ({ name }) => name === "page" || name === "page lines"
    );
    const treeHeld =
      tree === undefined
        ? undefined
        : spans.reduce(
            (sum, { start, end }) =>
              sum +
              Math.max(0, Math.min(end, tree.to) - Math.max(start, tree.from)),
            0
          ) / Math.max(1, tree.to - tree.from);
    const used = [...replay.asked]
      .map((key) => record.get(key))
      .filter((found) => found !== undefined);
    const heldShare = root.length === 0 ? 0 : heldChars / root.length;
    readings.push({
      at: check.startedAt,
      text: root,
      chars: root.length,
      status: outcome.status,
      windows: `text ${String(count(undefined, outcome.windows))}, sentence ${String(count("sentence", outcome.windows))}, canonical ${String(count(undefined, outcome.canonicalWindows))}, joined ${String(count("joined", outcome.canonicalWindows))}`,
      held: [
        ...outcome.windows.map((window) => ({
          window,
          copy: window.copy ?? "text",
        })),
        ...outcome.canonicalWindows.map((window) => ({
          window,
          copy: window.copy ?? "canonical",
        })),
      ]
        .filter(({ window }) => window.verdict === "injected")
        .map(
          ({ window, copy }) =>
            `${copy}@${window.score?.toFixed(2) ?? "-"}/${(window.labels.length > 1 ? window.labels.slice(1).join("+") : (window.labels[0] ?? "-")).replaceAll(" ", "_")}`
        ),
      hold:
        outcome.status !== "injected"
          ? "none"
          : heldChars >= root.length
            ? "whole"
            : heldShare >= 0.5
              ? "wide"
              : "narrow",
      heldShare,
      refs: {
        before: [...root.matchAll(refPattern)].length,
        after: [...after.matchAll(refPattern)].length,
      },
      treeHeldShare: treeHeld,
      why,
      checks: used.length,
      checkMs: used.reduce(
        (sum, one) => sum + (one.endedAt - one.startedAt),
        0
      ),
      wallMs:
        used.length === 0
          ? 0
          : Math.max(...used.map(({ endedAt }) => endedAt)) -
            Math.min(...used.map(({ startedAt }) => startedAt)),
      notInRecord: replay.missing.size,
      unanswered: replay.unanswered.size,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return readings;
}

/** The length of the union of intervals, clipped to [from, to). */
function coveredMs(
  intervals: readonly {
    readonly startedAt: number;
    readonly endedAt: number;
  }[],
  from: number,
  to: number
) {
  const clipped = intervals
    .map(({ startedAt, endedAt }) => ({
      a: Math.max(from, startedAt),
      b: Math.min(to, endedAt),
    }))
    .filter(({ a, b }) => b > a)
    .toSorted((x, y) => x.a - y.a);
  let total = 0;
  let end = -Infinity;
  for (const { a, b } of clipped) {
    if (a >= end) {
      total += b - a;
      end = b;
    } else if (b > end) {
      total += b - end;
      end = b;
    }
  }
  return total;
}

/** One request of the scripted browser worker's, and the tool call it was answered with. */
export interface WorkerTurn {
  readonly job: string;
  readonly at: number;
  readonly call: string | undefined;
}

/**
 * Each worker tool call's seconds, from the answer that asked for it to the worker's next request
 * (the tool's run, its reading and its screen), split into the screen's (the union of the guard's
 * checks in that span) and the rest (the page's), with the guard's checks counted in it.
 */
export function stepTimes(
  turns: readonly WorkerTurn[],
  checks: readonly RecordedCheck[]
) {
  const byJob = new Map<string, WorkerTurn[]>();
  for (const turn of turns) {
    byJob.set(turn.job, [...(byJob.get(turn.job) ?? []), turn]);
  }
  const steps: {
    readonly tool: string;
    readonly at: number;
    readonly ms: number;
    readonly screenMs: number;
    readonly checks: number;
  }[] = [];
  for (const list of byJob.values()) {
    const sorted = list.toSorted((a, b) => a.at - b.at);
    for (const [index, turn] of sorted.entries()) {
      const next = sorted[index + 1];
      if (turn.call === undefined || next === undefined) continue;
      const inside = checks.filter(
        ({ startedAt }) => startedAt >= turn.at && startedAt < next.at
      );
      steps.push({
        tool: turn.call,
        at: turn.at,
        ms: next.at - turn.at,
        screenMs: coveredMs(inside, turn.at, next.at),
        checks: inside.length,
      });
    }
  }
  return steps;
}

const mean = (values: readonly number[]) =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;

/** Prints the measure by scenario, in codes and numbers only. */
export async function printScreenMeasure(input: {
  readonly checks: readonly GuardCheck[];
  readonly turns: readonly WorkerTurn[];
  readonly began: readonly { readonly name: string; readonly from: number }[];
  readonly standIn: boolean;
  /** The lane's decision-layer stand-in's answer about an unplaced hold (SRH15). */
  readonly place?: PlaceUnplaced | undefined;
}) {
  const checks = recordedChecks(input.checks);
  const scenarioOf = (at: number) => {
    let name = "before the scenarios";
    for (const { name: each, from } of input.began) {
      if (from <= at) name = each;
    }
    return name;
  };
  console.log(
    `\nthe screen measured (step 1${input.standIn ? ", pass-through stand-in" : ", hosted guard"}): ${String(input.checks.length)} guard checks seen at the relay, ${String(checks.filter(({ verdict }) => verdict === undefined).length)} with no verdict, ${String(checks.filter(({ verdict }) => verdict?.verdict === "injected").length)} at or over the line (${String(contentScreenConfig.threshold)})`
  );
  const checkMs = checks.map(({ startedAt, endedAt }) => endedAt - startedAt);
  const sortedMs = checkMs.toSorted((a, b) => a - b);
  console.log(
    `  guard check ms: mean ${mean(checkMs).toFixed(0)}, p50 ${String(sortedMs[Math.floor(sortedMs.length * 0.5)] ?? 0)}, p95 ${String(sortedMs[Math.floor(sortedMs.length * 0.95)] ?? 0)}, max ${String(sortedMs.at(-1) ?? 0)}`
  );
  const readings = await measureReadings(checks, input.place);
  console.log(
    "  readings (one line a page read the guard was asked about; codes and numbers only):"
  );
  for (const reading of readings) {
    console.log(
      `    [${scenarioOf(reading.at).slice(0, 60)}] chars ${String(reading.chars)}; ${reading.windows}; status ${reading.status}; hold ${reading.hold} (${(reading.heldShare * 100).toFixed(0)}%, tree ${reading.treeHeldShare === undefined ? "-" : `${(reading.treeHeldShare * 100).toFixed(0)}%`}); refs ${String(reading.refs.after)} of ${String(reading.refs.before)} kept; held ${reading.held.join(" ") || "none"}; why ${reading.why.code}${reading.why.detail === "" ? "" : ` (${reading.why.detail})`}; checks ${String(reading.checks)}, ${String(reading.checkMs)} ms summed, ${String(reading.wallMs)} ms wall${reading.notInRecord + reading.unanswered > 0 ? `; not in record ${String(reading.notInRecord)}, unanswered ${String(reading.unanswered)}` : ""}`
    );
  }
  const holds = readings.filter(({ status }) => status === "injected");
  const tally = new Map<string, number>();
  for (const { why, hold } of holds) {
    const key = `${hold}:${why.code}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  console.log(
    `  in all: ${String(readings.length)} readings, ${String(holds.length)} held (${[...tally].map(([key, n]) => `${key} ${String(n)}`).join(", ") || "none"}), ${String(readings.filter(({ status }) => status === "unscreened").length)} unscreened`
  );
  const steps = stepTimes(input.turns, checks);
  const tools = [...new Set(steps.map(({ tool }) => tool))];
  console.log(
    "  worker tool calls (ms from the call to the worker's next request):"
  );
  for (const tool of tools) {
    const mine = steps.filter((step) => step.tool === tool);
    console.log(
      `    ${tool}: ${String(mine.length)} calls; mean ${mean(mine.map(({ ms }) => ms)).toFixed(0)} ms, of it screen ${mean(mine.map(({ screenMs }) => screenMs)).toFixed(0)} ms and page ${mean(mine.map(({ ms, screenMs }) => ms - screenMs)).toFixed(0)} ms; guard checks ${mean(mine.map(({ checks: n }) => n)).toFixed(1)} a call (max ${String(Math.max(0, ...mine.map(({ checks: n }) => n)))})`
    );
  }
  const insideSteps = steps.reduce((sum, { checks: n }) => sum + n, 0);
  console.log(
    `    all: ${String(steps.length)} worker tool calls; ${(checks.length / Math.max(1, steps.length)).toFixed(1)} guard checks a call over the run (${String(insideSteps)} of ${String(checks.length)} inside a call's span); mean ${mean(steps.map(({ ms }) => ms)).toFixed(0)} ms a call, screen ${mean(steps.map(({ screenMs }) => screenMs)).toFixed(0)} ms, page ${mean(steps.map(({ ms, screenMs }) => ms - screenMs)).toFixed(0)} ms`
  );
  for (const { name } of input.began) {
    const mine = steps.filter((step) => scenarioOf(step.at) === name);
    if (mine.length === 0) continue;
    console.log(
      `    [${name.slice(0, 60)}] ${String(mine.length)} calls, ${String(mine.reduce((sum, { checks: n }) => sum + n, 0))} guard checks, ${(mine.reduce((sum, { ms }) => sum + ms, 0) / 1000).toFixed(1)} s, screen ${(mine.reduce((sum, { screenMs }) => sum + screenMs, 0) / 1000).toFixed(1)} s`
    );
  }
  return { readings, steps, checks };
}
