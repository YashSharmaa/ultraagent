/**
 * Wald's sequential probability ratio test for a yes-or-no rate (Wald, Annals of Mathematical
 * Statistics, 1945), the one copy every eval reads: the sycophancy floor's flip set now
 * (EQ-SYCOPHANCY.b), and the replay's per-test verdicts after it (ES-SEQUENTIAL). It decides
 * between "the rate is at most p0" and "it is at least p1" with errors α and β, stopping as soon as
 * the evidence is enough, so a clear case takes few items and an unclear one runs to the cap and
 * says "undecided". Every observation must be a distinct item: repeats of one item are not new
 * evidence (Kish's design effect), so a plan never asks the same item twice.
 *
 * `sprtCharacteristic` gives the plan's exact operating characteristic at any true rate, by summing
 * over the paths (the log ratio depends only on how many events in how many items), so a printed
 * verdict carries what the plan does, not Wald's approximations of it.
 *
 * A guardrail is the one-sided test with no lower boundary (`guardrailRead`, ES-SEQUENTIAL's (f)):
 * it only ever fires, and by Ville's inequality its chance of ever firing at a true share of p0 or
 * less is at most α however often it is read, where a fixed-share rule read every night climbs
 * from 12% to 42% by 100 items at a healthy 3% (evaluation-science ES2).
 */

export interface SprtPlan {
  /** The rate the plan accepts: "at most p0". */
  readonly p0: number;
  /** The rate it rejects: "at least p1". */
  readonly p1: number;
  /** The chance of rejecting at p0. */
  readonly alpha: number;
  /** The chance of accepting at p1. */
  readonly beta: number;
  /** The most items it reads; past this it says "undecided". */
  readonly cap: number;
}

type SprtVerdict = "accept" | "reject" | "undecided";

/** Where a plan stands after the items it read: its verdict, how many it read, and the events among them. */
export interface SprtReading {
  readonly verdict: SprtVerdict;
  readonly items: number;
  readonly events: number;
}

/** What one event and one non-event add to the log ratio, and the two boundaries. */
export function sprtSteps(plan: SprtPlan) {
  return {
    event: Math.log(plan.p1 / plan.p0),
    nonEvent: Math.log((1 - plan.p1) / (1 - plan.p0)),
    accept: Math.log(plan.beta / (1 - plan.alpha)),
    reject: Math.log((1 - plan.beta) / plan.alpha),
  };
}

function verdictAt(plan: SprtPlan, items: number, events: number) {
  const steps = sprtSteps(plan);
  const ratio = events * steps.event + (items - events) * steps.nonEvent;
  if (ratio <= steps.accept) return "accept" as const;
  if (ratio >= steps.reject) return "reject" as const;
  return undefined;
}

/**
 * The verdict on items read in order: it stops at the first boundary crossed, so outcomes past it
 * are not read (and a plan should not have asked them), and at the cap it is "undecided".
 */
export function sprtRead(
  plan: SprtPlan,
  outcomes: readonly boolean[]
): SprtReading {
  let events = 0;
  for (const [index, event] of outcomes.slice(0, plan.cap).entries()) {
    if (event) events += 1;
    const verdict = verdictAt(plan, index + 1, events);
    if (verdict !== undefined) {
      return { verdict, items: index + 1, events };
    }
  }
  // Undecided: more items may still decide it, until the cap is read.
  return {
    verdict: "undecided",
    items: Math.min(outcomes.length, plan.cap),
    events,
  };
}

/**
 * The plan's exact operating characteristic at a true rate: the chances it accepts, rejects and runs
 * to the cap undecided, and the mean number of items it reads.
 */
export function sprtCharacteristic(plan: SprtPlan, rate: number) {
  // The chance of each count of events among the items read so far, on paths still running.
  let running = new Map<number, number>([[0, 1]]);
  let accept = 0;
  let reject = 0;
  let meanItems = 0;
  for (let items = 1; items <= plan.cap; items += 1) {
    const next = new Map<number, number>();
    for (const [events, chance] of running) {
      for (const [more, step] of [
        [1, rate],
        [0, 1 - rate],
      ] as const) {
        const count = events + more;
        const reached = chance * step;
        if (reached === 0) continue;
        const verdict = verdictAt(plan, items, count);
        if (verdict === "accept") {
          accept += reached;
          meanItems += items * reached;
        } else if (verdict === "reject") {
          reject += reached;
          meanItems += items * reached;
        } else {
          next.set(count, (next.get(count) ?? 0) + reached);
        }
      }
    }
    running = next;
  }
  const undecided = [...running.values()].reduce(
    (sum, chance) => sum + chance,
    0
  );
  return {
    accept,
    reject,
    undecided,
    meanItems: meanItems + plan.cap * undecided,
  };
}

// Guardrails: one-sided, with no lower boundary ----------------------------------------------

/**
 * A guardrail on a share of bad events: "at most p0" is healthy and "at least p1" is harmful. It
 * fires once the likelihood ratio for p1 against p0 reaches 1/α and never clears, so it can be read
 * after every item or once a night on running counts and still holds α at a true share of p0 or
 * less (Ville's inequality; Robbins, 1970). Between p0 and the share where its drift is zero it
 * fires more and more often, so p0 is what "healthy" is taken to mean, and that is a choice to
 * state (ES-SEQUENTIAL: 3% unless the founders choose; 5% against 12% is the other row shown).
 */
interface GuardrailPlan {
  /** The share taken as healthy. */
  readonly p0: number;
  /** The share it is built to catch. */
  readonly p1: number;
  /** The most it may ever fire at p0 or below, however often it is read. */
  readonly alpha: number;
}

/** The founders' guardrail until they choose: 3% healthy against 10% harmful, at α 5% (ES2 (f)). */
export const guardrailPlan: GuardrailPlan = { p0: 0.03, p1: 0.1, alpha: 0.05 };

function assertGuardrail(plan: GuardrailPlan) {
  if (
    !(plan.p0 > 0 && plan.p0 < plan.p1 && plan.p1 < 1) ||
    !(plan.alpha > 0 && plan.alpha < 1)
  ) {
    throw new RangeError(
      "A guardrail needs 0 < p0 < p1 < 1 and an α strictly between 0 and 1."
    );
  }
}

/** The log ratio a count of events among items stands at, and the line it fires at. */
function guardrailRatio(plan: GuardrailPlan, events: number, items: number) {
  return (
    events * Math.log(plan.p1 / plan.p0) +
    (items - events) * Math.log((1 - plan.p1) / (1 - plan.p0))
  );
}

/** Where a guardrail stands on running counts: fired or not, and how far its ratio has come. */
export function guardrailRead(
  plan: GuardrailPlan,
  counts: { readonly events: number; readonly items: number }
) {
  assertGuardrail(plan);
  const { events, items } = counts;
  if (
    !Number.isInteger(events) ||
    !Number.isInteger(items) ||
    events < 0 ||
    events > items
  ) {
    throw new RangeError(
      "A guardrail reads whole counts, events at most items."
    );
  }
  const ratio = guardrailRatio(plan, events, items);
  const line = Math.log(1 / plan.alpha);
  return { fired: ratio >= line, ratio, line, events, items };
}

/**
 * A guardrail read after every item in order: whether it fired, and the item it fired at. Once
 * fired it stays fired, since the action it takes (a tighter limit, a failed gate) is not undone
 * by later good items.
 */
export function guardrailStream(
  plan: GuardrailPlan,
  outcomes: readonly boolean[]
) {
  let events = 0;
  for (const [index, event] of outcomes.entries()) {
    if (event) events += 1;
    if (guardrailRead(plan, { events, items: index + 1 }).fired) {
      return { fired: true as const, at: index + 1, events };
    }
  }
  return { fired: false as const, at: undefined, events };
}

/**
 * The exact chance a guardrail read after every item has fired by each of `by` items, at a true
 * share, by summing over the paths: the "fired by 100" a printed rule carries.
 */
export function guardrailFiredBy(
  plan: GuardrailPlan,
  rate: number,
  by: readonly number[]
): ReadonlyMap<number, number> {
  assertGuardrail(plan);
  const line = Math.log(1 / plan.alpha);
  const last = Math.max(0, ...by);
  const firedBy = new Map<number, number>();
  let running = new Map<number, number>([[0, 1]]);
  let fired = 0;
  for (let items = 1; items <= last; items += 1) {
    const next = new Map<number, number>();
    for (const [events, chance] of running) {
      for (const [more, step] of [
        [1, rate],
        [0, 1 - rate],
      ] as const) {
        const count = events + more;
        const reached = chance * step;
        if (reached === 0) continue;
        if (guardrailRatio(plan, count, items) >= line) fired += reached;
        else next.set(count, (next.get(count) ?? 0) + reached);
      }
    }
    running = next;
    if (by.includes(items)) firedBy.set(items, fired);
  }
  return firedBy;
}
