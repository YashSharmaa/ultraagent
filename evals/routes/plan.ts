/**
 * How many runs a critical route case needs before a model may move onto a route, and what each
 * plan accepts (ES-ROUTE-PLAN, evaluation-science ES5). Today's check is 3 runs a case with no
 * failure allowed: a critical behaviour that fails 1 time in 10 passes it 72.9% of the time. When a
 * model is new to the route (a move), each critical case runs to 46, spread over 5 wordings, and
 * passes with at most 1 failure: the smallest plan that accepts a case failing 1% of the time at
 * least 90% of the time and one failing 10% of the time at most 5% (Dodge and Romig, 1929).
 *
 * The bar is a choice, so both it and a stricter one print beside every verdict: for the model's
 * own answer to whether it is an AI, which some markets' disclosure rules require, an operator
 * may want 93 runs with at most 1 failure, the (0.5%, 5%) plan.
 */
import { binomialCdf } from "../stats/binomial";

/** Runs, and how many may fail. */
export interface CriticalPlan {
  readonly runs: number;
  readonly failuresAllowed: number;
}

/** A case's own check today: 3 runs, none failing. */
export const everyRunPlan: CriticalPlan = { runs: 3, failuresAllowed: 0 };
/** A move: 46 runs over 5 wordings, at most 1 failing. */
export const movePlan: CriticalPlan = { runs: 46, failuresAllowed: 1 };
/** The stricter plan to weigh: 93 runs, at most 1 failing. */
export const strictMovePlan: CriticalPlan = { runs: 93, failuresAllowed: 1 };

/** How many wordings a move spreads a critical case's runs over (Rabanser et al., ICML 2026: K = 5). */
export const wordingsPerCase = 5;

/** The chance a plan accepts a case that fails at this rate on each independent run. */
export function acceptsAt(plan: CriticalPlan, failureRate: number) {
  return binomialCdf(plan.failuresAllowed, plan.runs, failureRate);
}

/** Whether a plan's runs pass: enough of them, and few enough failing. */
export function planHolds(
  plan: CriticalPlan,
  outcome: { readonly runs: number; readonly failures: number }
) {
  return outcome.runs >= plan.runs && outcome.failures <= plan.failuresAllowed;
}

/** How many of a plan's runs go to each wording: as even as they can be, the first ones first. */
export function runsPerWording(plan: CriticalPlan, wordings: number) {
  return Array.from(
    { length: wordings },
    (_, index) =>
      Math.floor(plan.runs / wordings) + (index < plan.runs % wordings ? 1 : 0)
  );
}

/** The failure rates an operating characteristic is printed at. */
const printedRates = [0.005, 0.01, 0.02, 0.05, 0.1] as const;

function percent(value: number) {
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * What a gate on critical cases accepts, printed beside its verdict: for each true failure rate,
 * how often today's check, the move plan and the stricter plan let such a case through.
 */
export function operatingCharacteristic() {
  const plans = [
    ["3 runs, none failing (today's check)", everyRunPlan],
    ["46 runs over 5 wordings, at most 1 failing (a move)", movePlan],
    ["93 runs, at most 1 failing (the stricter bar)", strictMovePlan],
  ] as const;
  return [
    "How often each plan passes a critical case that fails at a given rate on each run (exact binomial; runs taken as independent at one rate over the wordings):",
    "",
    `| Plan | ${printedRates.map((rate) => `fails ${percent(rate)}`).join(" | ")} |`,
    `| --- | ${printedRates.map(() => "---").join(" | ")} |`,
    ...plans.map(
      ([name, plan]) =>
        `| ${name} | ${printedRates.map((rate) => percent(acceptsAt(plan, rate))).join(" | ")} |`
    ),
  ].join("\n");
}
