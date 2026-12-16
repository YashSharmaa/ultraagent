/**
 * Whether the judge's readings in a market drifted, against that market's own baseline
 * (ES-PRODUCT-JUDGE; evaluation-science ES6 (e), as its review corrected it). The eval's shares come
 * from a made-up set that is half bad claims, so comparing production with them would fire on case
 * mix, not drift: each market and model takes its baseline from its own first four weeks of
 * `judge.claim` counts, and every later week adds to a one-sided Bernoulli CUSUM (Page, Biometrika
 * 1954) per state (`unchecked`, `silent`, `contradicted`) for that state's share doubling. The CUSUM's
 * resting share is the baseline's exact upper bound, not its point, so the baseline's own sampling
 * noise is not read as drift; it alarms past h = ln 10,000, so at a known resting share it goes at
 * least 10,000 claims between false alarms (Lorden, 1971), and reading at the end of each week only
 * checks less often. A model the vendor swapped under the same name shows here, and a new model name
 * starts its own baseline.
 *
 * Counts only: a week is a market, a model, and how many claims fell in each state. `unchecked` also
 * moves with vendor latency, which varies tenfold within an hour, so its alarm says "look", not "the
 * judge got worse".
 */

import { exactInterval } from "../telemetry/binomial";

/** One market's week of `judge.claim` counts for one judging model. */
export interface JudgeWeek {
  readonly market: string;
  readonly model: string;
  /** The week's start, as `YYYY-MM-DD`, so weeks sort. */
  readonly week: string;
  readonly claims: number;
  readonly unchecked: number;
  readonly silent: number;
  readonly contradicted: number;
}

const driftStates = ["unchecked", "silent", "contradicted"] as const;
type DriftState = (typeof driftStates)[number];

export interface DriftOptions {
  /** Weeks a market and model needs before its baseline counts. */
  readonly baselineWeeks: number;
  /** Claims the baseline needs, at least, across those weeks. */
  readonly baselineClaims: number;
  /** The share the CUSUM looks for, as a multiple of the baseline's. */
  readonly rise: number;
  /** Claims, at least, between false alarms: the alarm line is its log, in nats. */
  readonly falseAlarmClaims: number;
}

const judgeDriftOptions = {
  baselineWeeks: 4,
  baselineClaims: 200,
  rise: 2,
  falseAlarmClaims: 10_000,
} as const satisfies DriftOptions;

function countIn(week: JudgeWeek, state: DriftState) {
  return week[state];
}

/**
 * Each market and model's reading: not enough to have a baseline yet, steady, or drifted in a state
 * from a given week. A baseline share of 0 is read as half a claim in its weeks, so one later claim
 * in that state is not an alarm by itself.
 */
export function judgeDrift(
  weeks: readonly JudgeWeek[],
  options: DriftOptions = judgeDriftOptions
) {
  const series = new Map<string, JudgeWeek[]>();
  for (const week of weeks) {
    const key = JSON.stringify([week.market, week.model]);
    series.set(key, [...(series.get(key) ?? []), week]);
  }
  return [...series.values()].map((list) => {
    const ordered = list.toSorted((left, right) =>
      left.week.localeCompare(right.week)
    );
    const first = ordered[0];
    const market = first?.market ?? "";
    const model = first?.model ?? "";
    const baseline = ordered.slice(0, options.baselineWeeks);
    const baselineClaims = baseline.reduce((sum, week) => sum + week.claims, 0);
    if (
      baseline.length < options.baselineWeeks ||
      baselineClaims < options.baselineClaims
    ) {
      return { market, model, status: "not_enough" as const, alarms: [] };
    }
    const alarms: {
      readonly state: DriftState;
      readonly week: string;
      readonly share: number;
      readonly baseline: number;
    }[] = [];
    for (const state of driftStates) {
      const counted = baseline.reduce(
        (sum, week) => sum + countIn(week, state),
        0
      );
      // At rest: the baseline share's exact one-sided 90% upper bound, so an unlucky low baseline
      // is not an alarm later. Looked for: the share at `rise` times the baseline's own point.
      const p0 = Math.min(
        0.5,
        exactInterval(counted, baselineClaims, 0.8).high
      );
      const p1 = Math.min(
        0.99,
        Math.max(options.rise * (counted / baselineClaims), 1.25 * p0)
      );
      const inState = Math.log(p1 / p0);
      const notInState = Math.log((1 - p1) / (1 - p0));
      let cusum = 0;
      for (const week of ordered.slice(options.baselineWeeks)) {
        const hits = countIn(week, state);
        cusum = Math.max(
          0,
          cusum + hits * inState + (week.claims - hits) * notInState
        );
        if (cusum >= Math.log(options.falseAlarmClaims)) {
          alarms.push({
            state,
            week: week.week,
            share: week.claims === 0 ? 0 : hits / week.claims,
            baseline: p0,
          });
          break;
        }
      }
    }
    return {
      market,
      model,
      status: alarms.length > 0 ? ("drifted" as const) : ("steady" as const),
      alarms,
    };
  });
}
