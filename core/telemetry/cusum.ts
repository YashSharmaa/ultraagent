/**
 * The sequential charts behind the operators' slower alarms (BG4-A; consolidated plan 3.5), pure.
 * Each answers "has this moved?" from counts and sums only, with a known false-alarm rate, so a
 * page or a ticket means more than one noisy window crossing a line.
 *
 * - **A smoothed pace** (`ewmaPace`; TP-AL1-EWMA, telemetry-privacy I2): money spent an hour, as an
 *   exponentially weighted mean of the last hours with a half-life in hours (Roberts, Technometrics
 *   1959; Lucas and Saccucci, Technometrics 1990). One busy hour no longer reads as a month's pace.
 * - **A Bernoulli CUSUM** (`bernoulliCusum`; EQ-STOP-CUSUM, eq A3b): Page's chart (Biometrika 1954)
 *   for a share rising from `p0` to `p1`, with each batch of trials adding its log-likelihood ratio
 *   and the sum floored at zero. It alarms at `h`, which sets the run length between false alarms.
 * - **A two-sample bound valid at every look** (`shareDrift`; DC-DRIFT-ALARM, decisions 5): the
 *   share since a change against a reference taken before it. The watch side is the normal-mixture
 *   confidence sequence for the mean of [0, 1] values (Howard, Ramdas, McAuliffe and Sekhon, Annals
 *   of Statistics 2021), which holds at every turn at once by Ville's inequality; the reference side
 *   is its exact Clopper–Pearson interval (`exactIntervalAt`), because a reference week of 350
 *   turns carries about ±0.05 of its own (the decisions review). A share is past the bound only
 *   when the two intervals no longer meet, so a false alarm needs one of them to fail: at most
 *   `alpha` in all, ever, while the stream is steady.
 *
 * Nothing here holds state: a caller hands in what it counted and gets the reading back.
 */

import { exactIntervalAt } from "./binomial";

/**
 * Spend an hour as a smoothed pace (TP-AL1-EWMA): an exponentially weighted mean of hourly sums,
 * `hourly[0]` the hour just past and each one before it worth 2^(−1/halfLife) of the one after.
 * The weights are scaled to sum to one over the hours given, so a steady rate reads as itself; an
 * hour with nothing spent counts as nothing spent. The research's model put the busiest ordinary
 * sliding hour at 2.1 times the day's mean, past AL1's line two to five times a day, and this
 * pace's sd at 0.24 of one hour's (λ = 0.109 an hour at a 6-hour half-life).
 */
export function ewmaPace(hourly: readonly number[], halfLifeHours: number) {
  if (hourly.length === 0 || !(halfLifeHours > 0)) return 0;
  const decay = 2 ** (-1 / halfLifeHours);
  let weighted = 0;
  let weights = 0;
  let weight = 1;
  for (const spent of hourly) {
    weighted += weight * Math.max(0, spent);
    weights += weight;
    weight *= decay;
  }
  return weighted / weights;
}

/** The hours `ewmaPace` reads: enough that what is left past them weighs under 2% at 6 hours. */
export const paceHours = 36;

/** A one-sided Bernoulli CUSUM: the share it watches at rest, the share it looks for, its line. */
export interface BernoulliChart {
  readonly p0: number;
  readonly p1: number;
  readonly h: number;
}

/** What one event and one non-event add: ln(p1/p0) and ln((1 − p1)/(1 − p0)). */
function stepsOf(chart: BernoulliChart) {
  return {
    hit: Math.log(chart.p1 / chart.p0),
    miss: Math.log((1 - chart.p1) / (1 - chart.p0)),
  };
}

/** One batch on: `trials` looked at, `events` of them the thing watched for, floored at zero. */
export function cusumStep(
  statistic: number,
  batch: { readonly trials: number; readonly events: number },
  chart: BernoulliChart
) {
  const trials = Math.max(0, Math.floor(batch.trials));
  // An event counted beside more than were tried (a stop folded on a day after its line) is at
  // most one per trial, so a batch never reads as more than all of it.
  const events = Math.min(trials, Math.max(0, Math.floor(batch.events)));
  const { hit, miss } = stepsOf(chart);
  return Math.max(0, statistic + events * hit + (trials - events) * miss);
}

/**
 * Page's CUSUM over batches in order, oldest first: the statistic after the last, whether it is at
 * or past the line now, and the first batch at which it reached it. Nothing resets it after a
 * crossing: while the share stays high it stays past the line, and once the share is back at rest
 * it falls under it by itself (at 2% against 6%, about 0.019 a line).
 */
export function bernoulliCusum(
  batches: readonly { readonly trials: number; readonly events: number }[],
  chart: BernoulliChart
) {
  let statistic = 0;
  let firstAlarm: number | undefined;
  for (const [index, batch] of batches.entries()) {
    statistic = cusumStep(statistic, batch, chart);
    if (firstAlarm === undefined && statistic >= chart.h) firstAlarm = index;
  }
  return { statistic, alarmed: statistic >= chart.h, firstAlarm };
}

/**
 * The radius around a running mean of `t` values in [0, 1] that holds at every t at once with
 * chance 1 − `alpha`: the two-sided normal-mixture boundary with V_t = t/4 and mixing precision
 * `rho`, √(2(V + ρ)·ln(√((V + ρ)/ρ)/α))/t (Howard et al. 2021). A small ρ is tight near t ≈ 4ρ to
 * 100 turns. At ρ = 12.5 and α = 0.05 it is 0.438, 0.163 and 0.049 at 25, 100 and 1,000 turns, as
 * the decisions review recomputed.
 */
export function mixtureRadius(t: number, alpha: number, rho: number) {
  if (t <= 0) return Number.POSITIVE_INFINITY;
  const spread = t / 4 + rho;
  return Math.sqrt(2 * spread * Math.log(Math.sqrt(spread / rho) / alpha)) / t;
}

/** A count of how many of some trials were the thing measured. */
export interface ShareCount {
  readonly n: number;
  readonly k: number;
}

/**
 * The two-sample bound for one share against a fixed reference (DC-DRIFT-ALARM): the reference's
 * exact interval at `alpha × (1 − watchShare)`, computed once, and a reading of any watch count
 * against it. A watch is past the bound when its running share, widened by `mixtureRadius` at
 * `alpha × watchShare`, no longer meets that interval, either way. `gap` is the watch's share less
 * the reference's, for the line, and `margin` how far past the bound it is (negative: inside).
 */
export function driftBound(input: {
  readonly reference: ShareCount;
  readonly alpha: number;
  /** The part of `alpha` the watch's sequence takes; the reference's interval takes the rest. */
  readonly watchShare: number;
  readonly rho: number;
}) {
  const { reference } = input;
  const watchAlpha = input.alpha * input.watchShare;
  const { low, high } = exactIntervalAt(
    reference.k,
    reference.n,
    input.alpha - watchAlpha
  );
  const point = reference.n > 0 ? reference.k / reference.n : 0;
  return (watch: ShareCount) => {
    if (reference.n <= 0 || watch.n <= 0) {
      return { drifted: false, gap: 0, margin: Number.NEGATIVE_INFINITY };
    }
    const radius = mixtureRadius(watch.n, watchAlpha, input.rho);
    const share = watch.k / watch.n;
    const margin = Math.max(share - radius - high, low - (share + radius));
    return { drifted: margin > 0, gap: share - point, margin };
  };
}

/** One share's reading against its reference: `driftBound` read once. */
export function shareDrift(input: {
  readonly reference: ShareCount;
  readonly watch: ShareCount;
  readonly alpha: number;
  readonly watchShare: number;
  readonly rho: number;
}) {
  return driftBound(input)(input.watch);
}

/** One minute's trials and the events among them, as a window-limited chart reads it. */
export interface MinuteCount {
  readonly trials: number;
  readonly events: number;
}

/** A seeded stream of uniforms in [0, 1) (mulberry32), so one history always gives one line. */
function seededUniforms(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The line of a window-limited Bernoulli CUSUM, set by a moving-block bootstrap of the history it
 * watches (AL5's CUSUM, `TP-AL5-ALIVE.2`; telemetry-privacy I1 step 2 and I4; decision DOP3). An
 * estimated rate leaves the achieved false-alarm rate random and often far under nominal (Jones,
 * Champ and Rigdon 2004), and `vendor.errors` is over-dispersed (D = 1.78 a minute, wanted-features),
 * so the Poisson model's h is too low: Gandy and Kvaløy (2013) bootstrap the threshold instead.
 * Each replicate is `windowMinutes` of the history put back together from blocks of
 * `blockMinutes` taken at random, so a burst stays a burst, and its reading is the highest the
 * chart reaches inside it, started at nothing. The line is the replicates' upper
 * `windowFalseShare` quantile, never under `floor` (the nominal h), so a bursty vendor raises its
 * own line and a quiet one keeps the nominal. Pure and seeded: the same history and seed give the
 * same line.
 */
export function bootstrapCusumLine(input: {
  readonly history: readonly MinuteCount[];
  readonly chart: Omit<BernoulliChart, "h">;
  readonly windowMinutes: number;
  readonly blockMinutes: number;
  readonly replicates: number;
  readonly windowFalseShare: number;
  readonly floor: number;
  readonly seed: number;
}) {
  const { history, windowMinutes } = input;
  const block = Math.max(1, Math.min(input.blockMinutes, history.length));
  if (history.length === 0 || windowMinutes <= 0 || input.replicates <= 0) {
    return input.floor;
  }
  const chart: BernoulliChart = { ...input.chart, h: input.floor };
  const random = seededUniforms(input.seed);
  const starts = history.length - block + 1;
  const highest: number[] = [];
  for (let replicate = 0; replicate < input.replicates; replicate += 1) {
    let statistic = 0;
    let most = 0;
    let filled = 0;
    while (filled < windowMinutes) {
      const from = Math.floor(random() * starts);
      for (
        let offset = 0;
        offset < block && filled < windowMinutes;
        offset += 1, filled += 1
      ) {
        const minute = history[from + offset];
        if (minute) statistic = cusumStep(statistic, minute, chart);
        if (statistic > most) most = statistic;
      }
    }
    highest.push(most);
  }
  highest.sort((left, right) => left - right);
  const index = Math.min(
    highest.length - 1,
    Math.ceil((1 - input.windowFalseShare) * highest.length) - 1
  );
  return Math.max(input.floor, highest[Math.max(0, index)] ?? input.floor);
}
