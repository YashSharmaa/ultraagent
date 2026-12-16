/**
 * How much work can run for a person and a market, and what it may spend, pure. The ceiling is the
 * point: threads that only read a total each see the same one, and twelve of them spent 360,144
 * micros on a ceiling of 100,000 (decision G34). So work has its money put aside before it starts,
 * under a lock on the person, and what is put aside is what the next task sees as gone.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { SpendConfig } from "../control-plane/types";
import type { RegisteredText } from "../ports/registered-text";
import type { SpendTotal } from "../telemetry/spend";
import type { TaskStopReason } from "./task";

export interface TaskLimits {
  /** Workers running for one person at once. The rest wait their turn in the queue. */
  readonly workersPerPerson: number;
  /** Workers running in one market at once, on this deployment. */
  readonly workersPerMarket: number;
  /** Open tasks one person can have, past which a new one is refused. */
  readonly openPerPerson: number;
  /** The share of a ceiling work may not touch, so someone can still get an answer in chat. */
  readonly chatHeadroom: number;
  /** Less than this cannot get anywhere, so it is refused and not started and starved. */
  readonly minBudgetMicros: number;
  /** What one more model call could cost, so a worker stops before it goes past its budget. */
  readonly stepMarginMicros: number;
}

export type ReservationDecision =
  | {
      readonly outcome: "granted";
      readonly budgetMicros: number;
      /** What the ceiling had left before this, where there is one (`partsMoneyHolds`). */
      readonly leftMicros?: number | undefined;
    }
  | { readonly outcome: "refused"; readonly reason: "ceiling" };

/**
 * What this much work gets. With no ceiling on the market it gets what it asked. With one, it gets
 * what is left once what has been spent, what is spoken for and a little for chat are taken off,
 * and an unknown cost counts as the market says it does, because unknown is not zero.
 */
export function decideReservation(input: {
  readonly askedMicros: number;
  readonly ceiling: SpendConfig | undefined;
  readonly spent: SpendTotal;
  /** What running work has been given and not used yet. */
  readonly spokenForMicros: number;
  readonly limits: Pick<TaskLimits, "chatHeadroom" | "minBudgetMicros">;
}): ReservationDecision {
  const { askedMicros, ceiling, spent, spokenForMicros, limits } = input;
  if (!ceiling) return { outcome: "granted", budgetMicros: askedMicros };
  const counted =
    spent.knownMicros + spent.unknownCalls * ceiling.unknownCallMicros;
  const usable = Math.floor(ceiling.ceilingMicros * (1 - limits.chatHeadroom));
  const left = usable - counted - spokenForMicros;
  if (left < limits.minBudgetMicros) {
    return { outcome: "refused", reason: "ceiling" };
  }
  return {
    outcome: "granted",
    budgetMicros: Math.min(askedMicros, left),
    leftMicros: left,
  };
}

/** A share each, so one part of a job cannot spend what another one needs. */
export function shareOfBudget(budgetMicros: number, parts: number) {
  return Math.floor(budgetMicros / Math.max(1, parts));
}

/**
 * The fewest calls a part can do anything with: one to read, and the card or `finish_task` after
 * it (orchestration math I11, k_min).
 */
const leastCallsPerPart = 3;

/**
 * How many parts the money a ceiling has left can run side by side (OR-ADMISSION-WAIT (g)): each
 * part at least three of its kind's first calls, so n_max = max(1, ⌊left / (3 · c₁)⌋). A 4-part
 * research job at India's old $0.25 ceiling was given 225,000 micros, a share of 56,250 a part:
 * two calls, one of them the hand-back, so each part read once and handed back little. Refused
 * instead, with the number that fits, so the job starts again as parts that can work. With no
 * ceiling nothing is left over, and a job's own reservation always holds its parts.
 */
export function partsMoneyHolds(input: {
  readonly leftMicros: number;
  readonly parts: number;
  /** The kind's first-call estimate (decision CC8). */
  readonly firstStepMicros: number;
  readonly stepMarginMicros: number;
}):
  | { readonly outcome: "granted" }
  | { readonly outcome: "refused"; readonly mostParts: number } {
  const step = Math.max(input.firstStepMicros, input.stepMarginMicros, 1);
  const mostParts = Math.max(
    1,
    Math.floor(input.leftMicros / (leastCallsPerPart * step))
  );
  return input.parts > mostParts
    ? { outcome: "refused", mostParts }
    : { outcome: "granted" };
}

export interface StepFacts {
  readonly now: number;
  /** Model calls this worker has made before this one. */
  readonly stepsUsed: number;
  readonly stepLimit: number;
  readonly deadlineAt: number;
  readonly spentMicros: number;
  readonly budgetMicros: number;
  readonly stepMarginMicros: number;
  /** How long a worker is given to write up what it has, once it has to. */
  readonly wrapUpMs: number;
  /**
   * Model calls its hand-back still needs, one tool a call: `finish_task`, and a shopping job's
   * card and photo while they are still to make (`handBackOwed`). Unknown counts as the whole of a
   * shopping hand-back, so a caller that cannot say is left room for all of it (SC11).
   */
  readonly handBackCalls?: number | undefined;
  /**
   * What the kind's first call is likely to cost, before any call is measured (`firstStepMicros`,
   * decision CC8). Left out, the market's margin prices it, as before.
   */
  readonly firstStepMicros?: number | undefined;
  /**
   * What its last step cost, searches and pages included (OJ-3). On a model whose context grows a
   * step costs more than the one before it, so the average of the earlier, cheaper ones prices the
   * next too low: the replay's research steps reached about 100k each, and its jobs spent 434k to
   * 616k against 320k before their hand-back. Left out, the average alone prices it, as before.
   */
  readonly lastStepMicros?: number | undefined;
}

/** A shopping hand-back from nothing: the card, the photo and `finish_task`, a call each. */
const wholeHandBack = 3;

export type StepDecision =
  | { readonly action: "go" }
  /** One more call, and all it can do is say what it has. */
  | { readonly action: "wrap_up" }
  | { readonly action: "stop"; readonly reason: TaskStopReason };

/**
 * What one more step of this worker is likely to cost: what its steps have cost so far, searches
 * and all, or the market's margin when that is more. The cot-shopping run had a 10k margin
 * against steps of 25k with their searches, so a worker went from "go" straight past
 * its budget and handed back nothing (decision SC6).
 */
export function stepCostMicros(
  facts: Pick<
    StepFacts,
    | "stepsUsed"
    | "spentMicros"
    | "stepMarginMicros"
    | "firstStepMicros"
    | "lastStepMicros"
  >
) {
  const measured =
    facts.stepsUsed > 0
      ? Math.ceil(facts.spentMicros / facts.stepsUsed)
      : (facts.firstStepMicros ?? 0);
  // The larger of the average and the last step: a growing context is priced as it now is (OJ-3).
  return Math.max(facts.stepMarginMicros, measured, facts.lastStepMicros ?? 0);
}

/**
 * How many model calls a budget holds at the kind's first-step estimate, for the plan a worker is
 * given before it starts (decision CC8): a small budget then reads in one call and keeps the rest
 * for the card and `finish_task`, rather than finding out from its second call that it cannot.
 */
export function callsBudgetHolds(input: {
  readonly budgetMicros: number;
  readonly firstStepMicros: number;
  readonly stepMarginMicros: number;
}) {
  const step = Math.max(input.firstStepMicros, input.stepMarginMicros, 1);
  return Math.floor(input.budgetMicros / step);
}

/** A budget that holds fewer calls than this gets a plan for them; more, and it reads as it likes. */
const plannedBelow = 8;

/**
 * The plan a worker is given when its budget is small (decision CC8), so the card and the hand-back
 * still fit: read in as few calls as it can, several pages a call, and keep the last for the card
 * and `finish_task`. A shopping job's photo is made for it by `finish_task` when it has none (SC10),
 * so it costs no call of its own. Nothing for a budget that holds a full job.
 */
export function budgetPlanLine(
  prompts: RegistryView,
  kind: string,
  calls: number
): RegisteredText | undefined {
  if (calls >= plannedBelow) return undefined;
  const reading = Math.max(1, calls - 2);
  const cardKind = kind === "shopping" || kind === "flight";
  // Its words are the registry's (registry batch 7, PRG221); the numbers are code's.
  return prompts.text(cardKind ? "message/job.plan.card" : "message/job.plan", {
    calls,
    reading,
  });
}

/**
 * Whether a worker gets another model call. The framework asks before every one, so this is the
 * place a limit holds whatever a model does. A worker near a limit is left the calls its hand-back
 * needs, because most of an answer beats an apology: near is when that many of its own steps, as
 * measured, would reach its budget or its step limit (two at the least, for a step that costs more
 * than the last), and only a budget wholly spent stops it with nothing (SC6, SC11).
 */
export function decideStep(facts: StepFacts): StepDecision {
  if (facts.now >= facts.deadlineAt) {
    return { action: "stop", reason: "deadline" };
  }
  if (facts.stepsUsed >= facts.stepLimit) {
    return { action: "stop", reason: "steps" };
  }
  if (facts.spentMicros >= facts.budgetMicros) {
    return { action: "stop", reason: "budget" };
  }
  const handBack = Math.max(1, facts.handBackCalls ?? wholeHandBack);
  const nearSteps = facts.stepsUsed + handBack >= facts.stepLimit;
  const nearTime = facts.now + facts.wrapUpMs >= facts.deadlineAt;
  // Each call of the hand-back is made only while something is left, so the last of them needs
  // the budget not yet reached: spent + calls x step, with this call one of them, stays under it.
  // A first call with nothing spent is never wrapped up for money: with nothing read there is
  // nothing to hand back, and the plan it was given already sized its reading to the budget (CC8).
  const nearMoney =
    (facts.stepsUsed > 0 || facts.spentMicros > 0) &&
    facts.spentMicros + Math.max(2, handBack) * stepCostMicros(facts) >=
      facts.budgetMicros;
  return nearSteps || nearTime || nearMoney
    ? { action: "wrap_up" }
    : { action: "go" };
}

// Errands' envelopes and legs (wave 8, 8A; decisions CH4 and CH8) -----------------------------------

/**
 * A leg of a chain's job is an ordinary worker, at most this long, so every safeguard of one holds
 * (`decideStep`, the judge) however long the errand runs. The next leg carries what this one found.
 */
const legMostMs = 15 * 60_000;

/** How long one leg of this kind gets: its own deadline, never past a leg's. */
export function legDeadlineMs(kindDeadlineMs: number) {
  return Math.min(kindDeadlineMs, legMostMs);
}

export type EnvelopeDecision =
  | { readonly outcome: "granted"; readonly budgetMicros: number }
  | { readonly outcome: "refused"; readonly reason: "envelope" };

/**
 * What the next leg of an errand may put aside: what its kind asks, within what is left of the
 * budget they agreed for the whole errand (N11). Less than a worker can get anywhere on is refused,
 * so the chain asks before it spends more rather than starting a leg that starves. The market's own
 * ceiling still applies on top, through `decideReservation`, as for any job.
 */
export function envelopeReservation(input: {
  readonly envelopeMicros: number;
  readonly spentMicros: number;
  readonly askedMicros: number;
  readonly minBudgetMicros: number;
}): EnvelopeDecision {
  const left = input.envelopeMicros - input.spentMicros;
  if (left < input.minBudgetMicros) {
    return { outcome: "refused", reason: "envelope" };
  }
  return {
    outcome: "granted",
    budgetMicros: Math.min(input.askedMicros, left),
  };
}
