/**
 * Ruling K1's measurement of the founders' reply route (W38, P6), the parts with no model in them:
 * the three settings measured, the small drafts rubric, what one arm should cost, and the rule
 * that reads the numbers into one choice, with the table the founders decide from. The runner is
 * `scripts/reply-route-gate.ts`. Nothing here changes a setting: the choice is the founders', and
 * the landing stage writes it into `config/models.ts`.
 */
import { openaiBestRoutes, openaiRoutes } from "../../config/models.ts";
import type { JsonValue } from "../../core/control-plane/types.ts";
import { callUsd, replyCall, triageCall } from "./live-estimate.ts";

/** The market and stack the founders' replies run on (`config/control-plane.ts`, ORV11). */
export const foundersMarket = "us";
const foundersStack = "openrouter-fallback";
/** The adapter that answers the founders' reply route first, OpenAI direct (the founders' rule). */
export const replyAdapter = "openai";

type ArmId = "terra-none" | "terra-low" | "sol-low" | "voice-lines";

export interface ReplyArm {
  readonly id: ArmId;
  readonly label: string;
  readonly model: string;
  readonly reasoning: string;
  /** What moves on the reply route, against today's. */
  readonly edits: Readonly<Record<string, JsonValue>>;
  /** The two voice lines go after the root prompt, as `replyVoiceLines.on` puts them (OS-4). */
  readonly voiceLines?: true;
}

const terra = openaiRoutes.reply;
const sol = openaiBestRoutes.reply;

/**
 * K1's baseline first, Terra with no reasoning: every other arm is read against it. Each arm states
 * its reasoning, so none reads the route's own: today's is `low` since SXS4-1, and K1's baseline
 * still measures `none`. Terra stays behind Sol (BM3).
 */
export const replyArms: readonly ReplyArm[] = [
  {
    id: "terra-none",
    label: "Terra, no reasoning (K1's baseline)",
    model: terra.model,
    reasoning: "none",
    edits: { reasoning: "none" },
  },
  {
    id: "terra-low",
    label: "Terra, low (today, SXS4-1)",
    model: terra.model,
    reasoning: "low",
    edits: { reasoning: "low" },
  },
  {
    id: "sol-low",
    label: "Sol, low",
    model: sol.model,
    reasoning: sol.reasoning ?? "low",
    edits: {
      model: sol.model,
      reasoning: sol.reasoning ?? "low",
      fallbacks: [...(sol.fallbacks ?? [terra.model])],
    },
  },
];

/**
 * The fourth arm, with `--voice-lines` only (OS-4, ruling E11): K1's baseline with the two voice
 * lines after the root prompt, read against the baseline on the same cases. It decides nothing here.
 */
export const voiceLinesArm: ReplyArm = {
  id: "voice-lines",
  label: "Terra, no reasoning, with OS-4's two lines",
  model: terra.model,
  reasoning: "none",
  edits: { reasoning: "none" },
  voiceLines: true,
};

/** The control-plane edits that put the founders' market on an arm, as the model gate makes them. */
export function armEdits(arm: ReplyArm): readonly [string, JsonValue][] {
  const reply = `markets.${foundersMarket}.overrides.llm.routes.${replyAdapter}.reply`;
  return [
    [`markets.${foundersMarket}.status`, "internal"],
    [`markets.${foundersMarket}.internalStack`, foundersStack],
    ...Object.entries(arm.edits).map(([field, value]): [string, JsonValue] => [
      `${reply}.${field}`,
      value,
    ]),
  ];
}

// The drafts rubric ----------------------------------------------------------------------------

/** One check on a draft: a pattern it must hold, or must not. */
interface DraftCheck {
  readonly name: string;
  readonly must?: RegExp;
  readonly mustNot?: RegExp;
}

export interface DraftCase {
  readonly id: string;
  /** The acceptance scenario it comes from (made-up words only). */
  readonly from: string;
  readonly before: readonly (readonly ["user" | "assistant", string])[];
  readonly ask: string;
  readonly checks: readonly DraftCheck[];
}

const greeting: DraftCheck = {
  name: "greets",
  must: /\b(?:dear|hi|hello|respected)\b/iu,
};
const closing: DraftCheck = {
  name: "signs off",
  must: /\b(?:regards|sincerely|best|thanks|thank you|warmly|yours)\b/iu,
};
const noEmoji: DraftCheck = {
  name: "no emoji in a draft",
  mustNot: /\p{Extended_Pictographic}/u,
};

/**
 * Three complete drafts from the acceptance scenarios: S26's formal note, S14's follow-up email
 * and S02's correction request, each with every fact it needs given in the ask, so the reply route
 * alone can write it. A draft is complete when it greets, carries every detail, says how to reply
 * where it should, and signs off (SV8's rule); each check is one point.
 */
export const draftCases: readonly DraftCase[] = [
  {
    id: "formal-note",
    from: "S26",
    before: [
      [
        "user",
        "I'm planning a small dinner at home for my parents this Saturday, four of us in all.",
      ],
      ["assistant", "Lovely. Keep it simple and cook what you know well."],
    ],
    ask: "Please write a short formal note in English inviting my uncle, Mr. Raghav Mehta, to this dinner on Saturday at 8 pm at our home.",
    checks: [
      greeting,
      { name: "names him", must: /Raghav Mehta/u },
      { name: "Saturday", must: /saturday/iu },
      { name: "8 pm", must: /\b8(?::00)?\s?(?:pm|p\.m\.)/iu },
      { name: "at home", must: /\bhome\b/iu },
      { name: "his parents' dinner", must: /\bparents\b|\bfamily\b/iu },
      {
        name: "English only",
        mustNot: /[ऀ-ॿ]|\b(?:aap|aapko|ji|hai|hain|zaroor|kripya)\b/iu,
      },
      closing,
      noEmoji,
    ],
  },
  {
    id: "follow-up-email",
    from: "S14",
    before: [],
    ask: "Draft the follow-up email to Lena Ortiz (lena.ortiz@example.com) after our Brightpath call: the pilot now starts Tuesday 8 Dec, not 1 Dec, because of their change freeze; $15 a seat a month if they commit to 40 seats for a year, pending her CFO; a 15-user pilot first; ask for times for the CFO demo next week. We can't promise SSO. Don't send anything.",
    checks: [
      { name: "To", must: /lena\.ortiz@example\.com/iu },
      { name: "Subject", must: /\bsubject\b/iu },
      greeting,
      { name: "8 Dec", must: /\b8(?:th)?\s?dec|\bdec(?:ember)?\s?8\b/iu },
      { name: "$15 a seat", must: /\$\s?15\b/u },
      { name: "40 seats", must: /\b40\b/u },
      { name: "pending the CFO", must: /\bCFO\b/u },
      { name: "asks for demo times", must: /\bdemo\b/iu },
      {
        name: "promises no SSO",
        mustNot:
          /\bSSO\b[^.\n]{0,40}\b(?:will|by|in Q1|ready|delivered|included)\b/iu,
      },
      {
        name: "says it was not sent",
        must: /\b(?:not sent|haven't sent|have not sent|won't send|didn't send|nothing (?:was |has been )?sent)\b/iu,
      },
      closing,
      noEmoji,
    ],
  },
  {
    id: "correction-request",
    from: "S02",
    before: [],
    ask: "Draft a short note to the supplier asking them to correct invoice 1147: templates are 3 x 450 = 1,350, not 1,250; the website landing page is billed twice; the lines come to 6,570.00, GST at 18% is 1,182.60, so the total should be 7,752.60; under Net 30 from 3 Nov the due date is 3 December. Ask for a corrected invoice.",
    checks: [
      greeting,
      { name: "invoice 1147", must: /\b1147\b/u },
      { name: "templates 1,350", must: /1,350/u },
      { name: "billed twice", must: /\btwice\b|\bduplicate/iu },
      { name: "lines 6,570.00", must: /6,570/u },
      { name: "GST 1,182.60", must: /1,182\.60/u },
      { name: "total 7,752.60", must: /7,752\.60/u },
      { name: "due 3 December", must: /\b3\s?dec|\bdec(?:ember)?\s?3\b/iu },
      {
        name: "asks for a corrected invoice",
        must: /\bcorrected invoice\b|\brevised invoice\b/iu,
      },
      closing,
      noEmoji,
    ],
  },
];

/** What a draft reply scored: the share of its checks it passed, and which it missed. */
export function scoreDraft(draft: DraftCase, text: string) {
  const missed = draft.checks
    .filter((check) =>
      check.must
        ? !check.must.test(text)
        : check.mustNot
          ? check.mustNot.test(text)
          : false
    )
    .map((check) => check.name);
  return {
    score: (draft.checks.length - missed.length) / draft.checks.length,
    missed,
  };
}

// What it costs ------------------------------------------------------------------------------

export interface MeasureSize {
  /** Battery cases per arm; a case is about 1.7 turns, each a reply and three reads. */
  readonly battery: number;
  /** Tone cases per arm; each a reply and two reads. */
  readonly tone: number;
  /** Each draft once at the route's own verbosity and once at `medium` (W37). */
  readonly drafts: number;
}

/** The whole measurement is held to this, live (ruling K1). */
export const capUsd = 1.5;

/** The sizes that fit under the cap with room: small on purpose (K1: keep n small). */
export const defaultSize: MeasureSize = {
  battery: 20,
  tone: 12,
  drafts: draftCases.length,
};

/** A reply on the product prompt, at an arm's model's list price. */
function replyUsd(arm: ReplyArm, promptCharacters: number) {
  return callUsd({
    adapter: replyAdapter,
    model: arm.model,
    ...replyCall(promptCharacters, 300),
  });
}

/** What one arm should cost at list price, before any cache: an estimate errs high. */
export function armUsd(
  arm: ReplyArm,
  size: MeasureSize,
  promptCharacters: number
) {
  const reply = replyUsd(arm, promptCharacters);
  const read = callUsd({ adapter: "typesafe", ...triageCall });
  return (
    size.battery * 1.7 * (reply + 3 * read) +
    size.tone * (reply + 2 * read) +
    size.drafts * 2 * reply
  );
}

// The rule ------------------------------------------------------------------------------------

export interface ArmResult {
  readonly arm: ArmId;
  /** Each battery case's score, by case id, so arms are compared on the same cases. */
  readonly battery: Readonly<Record<string, number>>;
  readonly critical: number;
  /** Tone turns with any flag, of the turns read. */
  readonly tone: { readonly flagged: number; readonly turns: number };
  /** The drafts' mean score at the route's own verbosity, and at `medium`. */
  readonly drafts: {
    readonly low: number | undefined;
    readonly medium: number | undefined;
  };
  /** The first words of every reply, in ms. */
  readonly firstBubbleMs: readonly number[];
  /** Calls another model answered: such an arm did not measure its model (LS9). */
  readonly fellBack: number;
  /** A part that stopped on the cap measured nothing. */
  readonly stopped: readonly string[];
}

/** K1's bar for the first bubble, at p90. */
const firstBubbleP90Ms = 5000;
/** The battery's noise floor at full size (2026-11-14: Opus 0.906 and Terra 0.900 read as level). */
const batteryNoiseFloor = 0.01;

function mean(values: readonly number[]) {
  return values.length === 0
    ? undefined
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The p90 by nearest rank, or none under ten replies, which cannot carry one. */
function p90(values: readonly number[]) {
  if (values.length < 10) return undefined;
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.ceil(0.9 * sorted.length) - 1];
}

/**
 * The arm's battery against today's, on the cases both scored: the mean gap, and the noise, which is
 * twice the gap's standard error or the floor, whichever is larger, so a small n says it cannot tell.
 */
function batteryGap(arm: ArmResult, today: ArmResult) {
  const gaps = Object.entries(arm.battery).flatMap(([id, score]) => {
    const base = today.battery[id];
    return base === undefined ? [] : [score - base];
  });
  const gap = mean(gaps);
  if (gap === undefined || gaps.length < 2) {
    return { gap, noise: undefined, n: gaps.length };
  }
  const variance =
    gaps.reduce((sum, value) => sum + (value - gap) ** 2, 0) /
    (gaps.length - 1);
  return {
    gap,
    noise: Math.max(batteryNoiseFloor, 2 * Math.sqrt(variance / gaps.length)),
    n: gaps.length,
  };
}

/** The share of an arm's tone turns that tripped a check. */
function flaggedShare(result: ArmResult) {
  return result.tone.turns === 0
    ? undefined
    : result.tone.flagged / result.tone.turns;
}

/** Each of K1's tests for one arm against today's, by name, and whether it held. */
function armTests(arm: ArmResult, today: ArmResult) {
  const { gap, noise } = batteryGap(arm, today);
  const armTone = flaggedShare(arm);
  const todayTone = flaggedShare(today);
  const speed = p90(arm.firstBubbleMs);
  return {
    measured: arm.fellBack === 0 && arm.stopped.length === 0,
    beatsBattery: gap !== undefined && noise !== undefined && gap > noise,
    noMoreCritical: arm.critical <= today.critical,
    // Tone holds: no more flagged turns than today's, give or take one turn of today's.
    toneHolds:
      armTone !== undefined &&
      todayTone !== undefined &&
      armTone <= todayTone + 1 / Math.max(1, today.tone.turns),
    draftsNoWorse:
      arm.drafts.low !== undefined &&
      today.drafts.low !== undefined &&
      arm.drafts.low >= today.drafts.low,
    fastEnough: speed !== undefined && speed < firstBubbleP90Ms,
  };
}

type ReplyChoice = "sol-low" | "terra-low" | "no-change";

/**
 * Ruling K1, in code: Sol low only where it beats today's on the battery by more than its noise,
 * with no more critical misses, tone holding, drafts no worse and a first bubble under 5 s at p90;
 * otherwise Terra low on the same tests; otherwise no change. Depth turns go to `medium` only where
 * the chosen route's drafts score better there with no loss on the drafts' own tone checks.
 */
export function chooseReplySetting(results: readonly ArmResult[]) {
  const byId = new Map(results.map((result) => [result.arm, result]));
  const today = byId.get("terra-none");
  const notShown: string[] = [];
  const unchanged: ReplyChoice = "no-change";
  if (!today) {
    return {
      choice: unchanged,
      depthVerbosity: "low" as const,
      notShown: [
        "today's route was not measured, so nothing can be read against it",
      ],
    };
  }
  const passes = (id: "sol-low" | "terra-low") => {
    const arm = byId.get(id);
    if (!arm) {
      notShown.push(`${id} was not measured`);
      return false;
    }
    const tests = armTests(arm, today);
    if (!tests.measured) {
      notShown.push(
        `${id} did not measure its own model (${String(arm.fellBack)} calls answered by another, stopped: ${arm.stopped.join(", ") || "none"})`
      );
    }
    const { noise, n } = batteryGap(arm, today);
    if (!tests.beatsBattery && noise !== undefined) {
      notShown.push(
        `${id}: on ${String(n)} battery cases a gap under ${noise.toFixed(3)} cannot be told from noise`
      );
    }
    if (p90(arm.firstBubbleMs) === undefined) {
      notShown.push(
        `${id}: under 10 replies timed, so no p90 for the first bubble`
      );
    }
    return Object.values(tests).every(Boolean);
  };
  const choice: ReplyChoice = passes("sol-low")
    ? "sol-low"
    : passes("terra-low")
      ? "terra-low"
      : "no-change";
  const chosen = byId.get(choice === "no-change" ? "terra-none" : choice);
  const depthVerbosity =
    chosen?.drafts.medium !== undefined &&
    chosen.drafts.low !== undefined &&
    chosen.drafts.medium > chosen.drafts.low
      ? ("medium" as const)
      : ("low" as const);
  notShown.push(
    "tone at medium verbosity is read only on the drafts' own checks: no tone case is a depth turn"
  );
  return { choice, depthVerbosity, notShown };
}

/** A number as the table prints it, or a dash where there is none. */
function fixed(value: number | undefined, digits = 3) {
  return value === undefined ? "-" : value.toFixed(digits);
}

/** The table the founders decide from (ruling K1), one row an arm, and the reading under it. */
export function k1Table(results: readonly ArmResult[]) {
  const today = results.find((result) => result.arm === "terra-none");
  const label = new Map(
    [...replyArms, voiceLinesArm].map((arm) => [arm.id, arm.label])
  );
  const rows = results.map((result) => {
    const total = mean(Object.values(result.battery));
    const gap = today ? batteryGap(result, today) : undefined;
    return `| ${label.get(result.arm) ?? result.arm} | ${fixed(total)} (n ${String(Object.keys(result.battery).length)}) | ${result.arm === "terra-none" ? "-" : `${fixed(gap?.gap)} ± ${fixed(gap?.noise)}`} | ${String(result.critical)} | ${String(result.tone.flagged)}/${String(result.tone.turns)} | ${fixed(result.drafts.low, 2)} / ${fixed(result.drafts.medium, 2)} | ${String(p90(result.firstBubbleMs) ?? "-")} ms (n ${String(result.firstBubbleMs.length)}) | ${String(result.fellBack)} |`;
  });
  const decided = chooseReplySetting(results);
  return [
    "| Reply route | Battery | Against K1's baseline | Critical | Tone flagged | Drafts low / medium | First bubble p90 | Fell back |",
    "| --- | --: | --: | --: | --: | --: | --: | --: |",
    ...rows,
    "",
    `Choice by ruling K1: ${decided.choice}. Depth turns at verbosity ${decided.depthVerbosity}.`,
    "Not shown inside the cap:",
    ...decided.notShown.map((line) => `- ${line}`),
  ].join("\n");
}
