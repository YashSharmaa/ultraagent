/**
 * The conductor's machine (wave 8, 8A; decisions CH3 to CH5): what a chain does next, read from
 * its rows alone, so a process killed in the middle of one loses nothing. The conductor applies
 * each move through what is built (a task for a leg, a monitor for a watch, an offer for an ask,
 * `reachPerson` for a tell) and writes the result back on the step; then it asks again. Findings
 * are diffed here too: "only new" and "only if it moved" are code, never a model's promise. Pure.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import { buttonKinds } from "../ports/channel";
import { priceText } from "../turn/disclosure";
import type { ChainPlan, ChainStep } from "./plan";

// Rows, as the machine reads them -----------------------------------------------------------------

export const chainStatuses = [
  /** Said back, waiting on their [Start]. */
  "planned",
  "running",
  /** Waiting on them: an ask, a budget, a payment. */
  "waiting",
  /** Waiting on a time: a wait step, or the next round. */
  "sleeping",
  "paused",
  "done",
  "failed",
  "cancelled",
] as const;
export type ChainStatus = (typeof chainStatuses)[number];

const chainEnds: ReadonlySet<ChainStatus> = new Set([
  "done",
  "failed",
  "cancelled",
]);

export function chainHasEnded(status: ChainStatus) {
  return chainEnds.has(status);
}

/**
 * Whether a step's watch is live with it: a running step's, and one handed to a step not yet
 * started by the chain's own mail (ae-fix, AE84), so it is paused and stopped with the chain.
 */
export function holdsWatch(status: (typeof chainStepStatuses)[number]) {
  return status === "running" || status === "pending";
}

export const chainStepStatuses = [
  "pending",
  "running",
  "waiting",
  "done",
  "skipped",
  "failed",
  "cancelled",
] as const;
type ChainStepStatus = (typeof chainStepStatuses)[number];

/**
 * How a step ended. A leg: `done`, `incomplete` (the judge found it short), `limit` (time, steps
 * or its budget) or `failed`. An ask: `yes`, `no` or `lapsed`. A watch: `hit`. An act: `done`,
 * `asked` (it waits on their yes), `refused` (a bound did not hold) or `failed`. A tell:
 * `told` or `nothing_new`.
 */
export const chainStepOutcomes = [
  "done",
  "incomplete",
  "limit",
  "failed",
  "yes",
  "no",
  "lapsed",
  "hit",
  "asked",
  "refused",
  "told",
  "nothing_new",
] as const;
type ChainStepOutcome = (typeof chainStepOutcomes)[number];

interface ChainStepFacts {
  readonly place: number;
  readonly status: ChainStepStatus;
  readonly legs: number;
  readonly outcome?: ChainStepOutcome | undefined;
  /** Epoch ms a wait step wakes. */
  readonly wakeAt?: number | undefined;
  /** It found something, so a leg that failed later still has what to say. */
  readonly found?: boolean | undefined;
}

export interface ChainFacts {
  readonly status: ChainStatus;
  /** The step it is on, from 1. One past the last is the end of a round. */
  readonly cursor: number;
  readonly round: number;
  readonly plan: ChainPlan;
  readonly steps: readonly ChainStepFacts[];
  readonly now: number;
  readonly endsAt: number;
  /** What is left of the errand's envelope, in micros (N11). */
  readonly budgetLeftMicros: number;
  /** When the next round starts, for a chain that repeats, while it is still before `endsAt`. */
  readonly nextRoundAt?: number | undefined;
}

/** What the conductor does next. One look gives one move, and asks again once it is applied. */
export type ChainMove =
  | { readonly do: "start_leg"; readonly place: number; readonly leg: number }
  | { readonly do: "arm_watch"; readonly place: number }
  | { readonly do: "ask"; readonly place: number }
  | { readonly do: "act"; readonly place: number }
  | { readonly do: "make"; readonly place: number }
  | { readonly do: "tell"; readonly place: number }
  | { readonly do: "sleep"; readonly place: number; readonly until: number }
  | { readonly do: "wait_paid"; readonly place: number }
  | { readonly do: "complete"; readonly place: number }
  | { readonly do: "advance"; readonly to: number }
  | { readonly do: "ask_budget"; readonly place: number }
  | { readonly do: "next_round"; readonly at: number }
  | { readonly do: "wait" }
  | {
      readonly do: "finish";
      readonly outcome: "done" | "failed" | "cancelled";
      readonly why:
        | "finished"
        | "declined"
        | "lapsed"
        | "expired"
        | "failed"
        | "refused";
    };

/** What a leg of this step could cost, by its kind, for the envelope (N11). */
export type LegCost = (step: ChainStep) => number;

/** A step that has run its course one way or another. */
function settled(step: ChainStepFacts) {
  return (
    step.status === "done" ||
    step.status === "skipped" ||
    step.status === "failed" ||
    step.status === "cancelled"
  );
}

/** The step's own legs are not all used, and the envelope still holds one more. */
function mayTakeAnotherLeg(
  facts: ChainFacts,
  spec: ChainStep,
  step: ChainStepFacts,
  legCost: LegCost
) {
  return (
    spec.kind === "job" &&
    step.legs < spec.legs &&
    facts.budgetLeftMicros >= legCost(spec)
  );
}

/**
 * What a chain does next, from its rows. Nothing when it waits on something outside it: a leg, a
 * watch's hit, their answer. A step's own end is written by whatever ended it (the leg's
 * delivery, the sweep's hit, their tap); this reads it and moves on.
 */
export function chainMoves(facts: ChainFacts, legCost: LegCost): ChainMove {
  if (
    facts.status === "planned" ||
    facts.status === "paused" ||
    chainHasEnded(facts.status)
  ) {
    return { do: "wait" };
  }
  if (facts.now >= facts.endsAt) {
    return { do: "finish", outcome: "done", why: "expired" };
  }
  const spec = facts.plan.steps[facts.cursor - 1];
  const step = facts.steps.find(({ place }) => place === facts.cursor);
  if (spec === undefined || step === undefined) {
    // The end of a round: the next one, or done.
    if (
      facts.plan.repeat !== undefined &&
      facts.nextRoundAt !== undefined &&
      facts.nextRoundAt < facts.endsAt
    ) {
      return { do: "next_round", at: facts.nextRoundAt };
    }
    return { do: "finish", outcome: "done", why: "finished" };
  }
  const place = facts.cursor;
  if (step.status === "pending") {
    switch (spec.kind) {
      case "job":
        return facts.budgetLeftMicros >= legCost(spec)
          ? { do: "start_leg", place, leg: 1 }
          : { do: "ask_budget", place };
      case "watch":
        return { do: "arm_watch", place };
      case "wait":
        if (spec.for === "paid") return { do: "wait_paid", place };
        return {
          do: "sleep",
          place,
          until:
            spec.until === undefined
              ? facts.now + (spec.hours ?? 0) * 3_600_000
              : Date.parse(spec.until),
        };
      case "ask":
        return { do: "ask", place };
      case "act":
        return { do: "act", place };
      case "make":
        return spec.what === "draft" || facts.budgetLeftMicros >= legCost(spec)
          ? { do: "make", place }
          : { do: "ask_budget", place };
      case "tell":
        return { do: "tell", place };
    }
  }
  if (step.status === "running" || step.status === "waiting") {
    // A wait on the clock ends on the clock; everything else ends from outside.
    if (
      spec.kind === "wait" &&
      spec.for === undefined &&
      step.wakeAt !== undefined &&
      step.wakeAt <= facts.now
    ) {
      return { do: "complete", place };
    }
    return { do: "wait" };
  }
  if (step.status === "cancelled") {
    return { do: "finish", outcome: "cancelled", why: "declined" };
  }
  if (step.outcome === "no") {
    return { do: "finish", outcome: "cancelled", why: "declined" };
  }
  if (step.outcome === "lapsed") {
    return { do: "finish", outcome: "cancelled", why: "lapsed" };
  }
  if (step.outcome === "refused") {
    return { do: "finish", outcome: "failed", why: "refused" };
  }
  if (
    settled(step) &&
    (step.outcome === "incomplete" ||
      step.outcome === "limit" ||
      step.outcome === "failed") &&
    spec.kind === "job"
  ) {
    if (mayTakeAnotherLeg(facts, spec, step, legCost)) {
      return { do: "start_leg", place, leg: step.legs + 1 };
    }
    if (step.legs < spec.legs && facts.budgetLeftMicros < legCost(spec)) {
      return { do: "ask_budget", place };
    }
    if (step.outcome === "failed" && step.found !== true) {
      return { do: "finish", outcome: "failed", why: "failed" };
    }
  } else if (step.status === "failed") {
    return { do: "finish", outcome: "failed", why: "failed" };
  }
  return { do: "advance", to: place + 1 };
}

// Findings ------------------------------------------------------------------------------------------

/** One thing a step found, with the key it is told by, so it is told once. */
const chainItemSchema = z.strictObject({
  key: z.string().min(1).max(300),
  title: z.string().min(1).max(200),
  site: z.string().max(120).optional(),
  link: z.string().max(2000).optional(),
  priceMinor: z.number().int().nonnegative().optional(),
  currency: z.string().max(3).optional(),
  /**
   * Its price as a card shows it, the figure and currency the page or the hit gave (`shownPrice`),
   * kept with the item where it was found, so a card made of it later reads our record's own words
   * and no price is worded at the card (the cold check on batch 7b's fixes). An item kept before
   * holds its figure alone.
   */
  price: z.string().max(40).optional(),
  /** A fare's day, a bill's due date. */
  date: formats.isoDate().optional(),
  /** "09:40", where the page wrote one. */
  time: z.string().max(5).optional(),
  /** An airline and its stops, a delivery line: as the page wrote it, cleaned. */
  note: z.string().max(160).optional(),
});
export type ChainItem = z.infer<typeof chainItemSchema>;

/** Where a checkout got to, by code off the browser's pages (VC2), for the grant's last check. */
const checkoutSchema = z.strictObject({
  stage: z.string().max(20),
  site: z.string().max(120).optional(),
  totalMinor: z.number().int().nonnegative().optional(),
  currency: z.string().max(3).optional(),
  refundable: z.boolean().optional(),
  /** The page it stopped on, for the hand-back. */
  link: z.string().max(2000).optional(),
});

export const chainFindingsSchema = z.strictObject({
  items: z.array(chainItemSchema).max(20).default([]),
  /** A single figure: a price, a rate, a fare, in minor units. */
  value: z
    .strictObject({
      minor: z.number().int().nonnegative(),
      currency: z.string().max(3).optional(),
      was: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /** What a leg's judged answer kept, in code's hands: its claims' words, for a tell. */
  summary: z.string().max(1500).optional(),
  /**
   * What the leg's judged answer found that nothing read could confirm and nothing found wrong, its
   * claims' words: a tell says it after its marker, as any job's answer does (ANA1, LNM2), and never
   * as checked.
   */
  doubted: z.string().max(1500).optional(),
  /**
   * The first thing the leg said it could not check, as it was settled for a person to read, so a
   * chain that runs once and has nothing else to tell says why it stopped (HX86).
   */
  gap: z.string().max(300).optional(),
  checkout: checkoutSchema.optional(),
});
export type ChainFindings = z.infer<typeof chainFindingsSchema>;

/** A figure in minor units and its currency as a card shows it: "₹42,000", "$39.50". */
export function shownPrice(minor: number, currency: string | undefined) {
  if (currency === undefined) return "";
  return priceText({ amountMinor: minor, currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

/**
 * What a step found, laid out as data for a worker: its summary, then each item on a line of its
 * own, numbered, its price, date, site, page and note as the record keeps them, cut at 3,000
 * characters. An item kept before its price was kept as shown has it shown from its figure, as
 * then.
 */
export function findingsText(findings: ChainFindings | undefined) {
  if (!findings) return undefined;
  const lines = findings.items.map((item, index) =>
    [
      `${String(index + 1)}. ${item.title}`,
      item.price ??
        (item.priceMinor === undefined
          ? undefined
          : shownPrice(item.priceMinor, item.currency)),
      item.date,
      item.site,
      item.link,
      item.note,
    ]
      .filter((part) => part !== undefined && part !== "")
      .join(" | ")
  );
  return [findings.summary, ...lines].filter(Boolean).join("\n").slice(0, 3000);
}

// Lines it owes them ------------------------------------------------------------------------------

/**
 * A line a chain owes them (decision CH16). Quiet hours, a meeting, the day's cap or their talking
 * held it back, so it goes again from the chain's row at its time, by its own key, and goes once.
 * A question goes only while its offer stands, and a line about a leg under way only while it is.
 */
const chainOwedLineSchema = z.strictObject({
  key: z.string().min(1).max(300),
  text: z.string().min(1).max(4000),
  /** Epoch ms: when to try it again. */
  at: z.number().int().nonnegative(),
  /** Epoch ms: when it was first meant to go, so one that goes late says so. */
  since: z.number().int().nonnegative(),
  /** A time they named, or an answer to what they said a moment ago. */
  named: z.boolean(),
  /** The question's offer: asked only while it stands. */
  offerId: z.string().max(64).optional(),
  /** The step whose leg it is about: said only while that step still runs. */
  whileRunning: z.number().int().positive().optional(),
  /** The leg whose made files go with this line once it is said: a code leg's csv (F83). */
  filesOf: z.string().max(64).optional(),
  buttons: z
    .array(
      z
        .array(
          z.strictObject({
            kind: z.enum(buttonKinds),
            label: z.string().min(1).max(64),
            value: z.string().min(1).max(200),
          })
        )
        .max(4)
    )
    .max(3)
    .optional(),
});
export type ChainOwedLine = z.infer<typeof chainOwedLineSchema>;

/** At most this many lines are owed at once; past it the oldest gives way. */
const owedAtMost = 12;

/** What it owes, as read off its row: a line that does not read as one is not said. */
export function owedOf(
  lines: readonly ChainOwedLine[] | null | undefined
): readonly ChainOwedLine[] {
  if (lines === null || lines === undefined) return [];
  return lines.flatMap((each) => {
    const line = chainOwedLineSchema.safeParse(each);
    return line.success ? [line.data] : [];
  });
}

/** The lines owed, with this one in place of any by its key. */
export function owing(
  owed: readonly ChainOwedLine[],
  line: ChainOwedLine
): readonly ChainOwedLine[] {
  return [...owed.filter(({ key }) => key !== line.key), line].slice(
    -owedAtMost
  );
}

/** When the first of them is due; undefined when it owes nothing. */
export function owedDueAt(owed: readonly ChainOwedLine[]) {
  return owed.length === 0 ? undefined : Math.min(...owed.map(({ at }) => at));
}

/** An address with its query and fragment gone, lower-cased host: one listing is one key. */
function plainLink(link: string) {
  try {
    const url = new URL(link);
    return `${url.hostname.toLowerCase().replace(/^www\./u, "")}${url.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return undefined;
  }
}

/** The key a found thing is told by: its page, or its name, site and date. */
export function itemKey(item: {
  readonly title: string;
  readonly link?: string | undefined;
  readonly site?: string | undefined;
  readonly date?: string | undefined;
}) {
  const link = item.link === undefined ? undefined : plainLink(item.link);
  if (link !== undefined && link !== "") return link.slice(0, 300);
  return [
    item.title.toLowerCase().replaceAll(/\s+/gu, " ").trim(),
    item.site,
    item.date,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join("|")
    .slice(0, 300);
}

/** What is new against what was told before, in order, each once. */
export function newFindings(
  items: readonly ChainItem[],
  told: ReadonlySet<string>
): readonly ChainItem[] {
  const seen = new Set(told);
  return items.filter((item) => {
    if (seen.has(item.key)) return false;
    seen.add(item.key);
    return true;
  });
}

/** Whether a figure moved by at least this share since it was last told (0.5 unless said). */
export function movedEnough(input: {
  readonly toldMinor: number | undefined;
  readonly nowMinor: number;
  readonly percent?: number | undefined;
}) {
  if (input.toldMinor === undefined) return true;
  if (input.toldMinor === 0) return input.nowMinor !== 0;
  const moved = Math.abs(input.nowMinor - input.toldMinor) / input.toldMinor;
  return moved * 100 >= (input.percent ?? 0.5) - 1e-9;
}

/**
 * What a page said of a refund, by code: `false` where it says it is not refundable, `true` where
 * it says it is or that cancelling is free, and nothing where it says neither (CH6).
 */
export function refundableIn(text: string): boolean | undefined {
  if (
    /(?<![\p{L}\p{N}])(?:non[- ]?refundable|not refundable|no refunds?|cannot be refunded|can't be refunded)(?![\p{L}\p{N}])/iu.test(
      text
    )
  ) {
    return false;
  }
  if (
    /(?<![\p{L}\p{N}])(?:fully refundable|refundable|free cancell?ation|cancel for free|free to cancel|full refund)(?![\p{L}\p{N}])/iu.test(
      text
    )
  ) {
    return true;
  }
  return undefined;
}
