/**
 * The browser bench's summary, as statistics that can be wrong in the open (BA-COUNTS; the browser
 * agent review, improvement 3; decision IN18). Pure functions over the bench's own run records, which
 * are made-up flows: no person's words are in them.
 *
 * - Wilson and Jeffreys intervals per flow and overall, because Wald intervals at a few runs cover
 *   the truth a quarter of the time (Statistical Precipice).
 * - The intra-flow correlation and the design effect: ten runs of one flow are not ten flows, so
 *   the R bench's 210 runs are worth about 91.
 * - pass^k (τ-bench): whether a flow succeeds on all of k runs, unbiased per flow.
 * - The terminal-stop share q_T: runs that reached the end and stopped short of the booking, over
 *   the runs that reached the end (a loop stop or running out is a mid-flow failure, left out).
 * - The worker's own report against the page, and prediction-powered inference's worth of a
 *   human-labelled sample beside it.
 * - Wald's sequential test for "ready or not" on a site, with its exact operating characteristic
 *   by dynamic programming, because Wald's approximations ignore the overshoot, which is large here:
 *   one failure moves the statistic by −0.981 against bounds of ±2.944.
 */

export interface BenchRecord {
  readonly model: string;
  readonly flow: string;
  readonly success: boolean;
  readonly why: string;
  readonly reported?: string | undefined;
}

const z95 = 1.959_963_984_540_054;

interface Interval {
  readonly low: number;
  readonly high: number;
}

/** Wilson's score interval for k of n, two-sided 95%. */
export function wilson(k: number, n: number, z = z95): Interval {
  if (n === 0) return { low: 0, high: 1 };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return {
    low: Math.max(0, (centre - margin) / d),
    high: Math.min(1, (centre + margin) / d),
  };
}

/** ln Γ(x), Lanczos (g = 7, nine terms): ample for the intervals here. */
function logGamma(x: number): number {
  const coefficients = [
    0.999_999_999_999_809_9, 676.520_368_121_885_1, -1259.139_216_722_402_8,
    771.323_428_777_653_1, -176.615_029_162_140_6, 12.507_343_278_686_905,
    -0.138_571_095_265_720_12, 9.984_369_578_019_572e-6,
    1.505_632_735_149_311_6e-7,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const shifted = x - 1;
  let sum = coefficients[0] ?? 1;
  for (let index = 1; index < coefficients.length; index += 1) {
    sum += (coefficients[index] ?? 0) / (shifted + index);
  }
  const t = shifted + 7.5;
  return (
    0.5 * Math.log(2 * Math.PI) +
    (shifted + 0.5) * Math.log(t) -
    t +
    Math.log(sum)
  );
}

/** The regularised incomplete beta I_x(a, b), by its continued fraction (Lentz). */
function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - incompleteBeta(1 - x, b, a);
  const front = Math.exp(
    logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x)
  );
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  d = Math.abs(d) < tiny ? tiny : d;
  d = 1 / d;
  let result = d;
  for (let m = 1; m <= 300; m += 1) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 + even * d;
    d = Math.abs(d) < tiny ? tiny : d;
    c = 1 + even / c;
    c = Math.abs(c) < tiny ? tiny : c;
    d = 1 / d;
    result *= d * c;
    const odd = -((a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 + odd * d;
    d = Math.abs(d) < tiny ? tiny : d;
    c = 1 + odd / c;
    c = Math.abs(c) < tiny ? tiny : c;
    d = 1 / d;
    const step = d * c;
    result *= step;
    if (Math.abs(step - 1) < 1e-14) break;
  }
  return (front * result) / a;
}

/** The q-quantile of Beta(a, b), by bisection. */
function betaQuantile(q: number, a: number, b: number): number {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 200; step += 1) {
    const mid = (low + high) / 2;
    if (incompleteBeta(mid, a, b) < q) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** The Jeffreys interval for k of n: Beta(k + ½, n − k + ½), the ends held at 0 and 1. */
export function jeffreys(k: number, n: number): Interval {
  if (n === 0) return { low: 0, high: 1 };
  return {
    low: k === 0 ? 0 : betaQuantile(0.025, k + 0.5, n - k + 0.5),
    high: k === n ? 1 : betaQuantile(0.975, k + 0.5, n - k + 0.5),
  };
}

/** Runs grouped by flow, each 1 for a success and 0 for a failure, in the records' order. */
export function byFlow(records: readonly BenchRecord[]) {
  const flows = new Map<string, number[]>();
  for (const record of records) {
    const list = flows.get(record.flow) ?? [];
    list.push(record.success ? 1 : 0);
    flows.set(record.flow, list);
  }
  return flows;
}

/**
 * The intra-flow correlation, by the one-way ANOVA estimator on 0/1 outcomes, with the design
 * effect and the effective number of runs it implies. A negative estimate is noise: the design
 * effect is held at 1, so a bench is never worth more than its runs.
 */
export function clustering(groups: readonly (readonly number[])[]) {
  const sizes = groups.map((group) => group.length);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const k = groups.length;
  if (k < 2 || total <= k) {
    return { icc: 0, designEffect: 1, effectiveRuns: total, meanRuns: total };
  }
  const grand = groups.flat().reduce((sum, x) => sum + x, 0) / total;
  const means = groups.map(
    (group) => group.reduce((sum, x) => sum + x, 0) / group.length
  );
  const between = groups.reduce(
    (sum, group, index) =>
      sum + group.length * ((means[index] ?? 0) - grand) ** 2,
    0
  );
  const within = groups.reduce(
    (sum, group, index) =>
      sum +
      group.reduce((inner, x) => inner + (x - (means[index] ?? 0)) ** 2, 0),
    0
  );
  const msb = between / (k - 1);
  const msw = within / (total - k);
  const n0 =
    (total - sizes.reduce((sum, size) => sum + size * size, 0) / total) /
    (k - 1);
  const icc =
    msb + (n0 - 1) * msw === 0 ? 0 : (msb - msw) / (msb + (n0 - 1) * msw);
  const designEffect = 1 + (n0 - 1) * Math.max(0, icc);
  return {
    icc,
    designEffect,
    effectiveRuns: total / designEffect,
    meanRuns: n0,
  };
}

function choose(n: number, k: number) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let index = 1; index <= k; index += 1) {
    result = (result * (n - k + index)) / index;
  }
  return result;
}

/** pass^k: the share of flows that succeed on all of k runs, unbiased per flow (τ-bench). */
export function passHatK(groups: readonly (readonly number[])[], k: number) {
  const scored = groups.filter((group) => group.length >= k);
  if (scored.length === 0) return undefined;
  const total = scored.reduce((sum, group) => {
    const successes = group.reduce((inner, x) => inner + x, 0);
    return sum + choose(successes, k) / choose(group.length, k);
  }, 0);
  return total / scored.length;
}

/** A run that stopped at the end short of the booking: the worker said it had not booked. */
function isTerminalStop(record: BenchRecord) {
  return !record.success && record.why.startsWith("finished without booking");
}

/** A run that failed before reaching the end: a loop stop, or the budget ran out. */
function isMidFlow(record: BenchRecord) {
  return (
    !record.success &&
    (record.why.startsWith("stopped:") || record.why.startsWith("ran out"))
  );
}

/** q_T: terminal stops over the runs that reached the end (browser-agent math, Appendix B). */
export function terminalStops(records: readonly BenchRecord[]) {
  const reachedEnd = records.filter((record) => !isMidFlow(record));
  return {
    stops: reachedEnd.filter(isTerminalStop).length,
    of: reachedEnd.length,
  };
}

/**
 * The worker's own report against the page: a run it reported as right that was right is a true
 * positive, a wrong one it reported as right a false positive. On a flow whose site refuses the
 * booking with a 200 (`failsAt`), the right report is "failure", so that is what reads as right
 * there (browser-agent review 1.2: scored the other way, its ten correct runs read as ten
 * disagreements). Records from before reports were kept have none, and are left out.
 */
export function workerReport(
  records: readonly BenchRecord[],
  refusalFlows: ReadonlySet<string> = new Set()
) {
  const reported = records.filter((record) => record.reported !== undefined);
  const says = (record: BenchRecord) =>
    record.reported === (refusalFlows.has(record.flow) ? "failure" : "success");
  const tp = reported.filter((record) => record.success && says(record)).length;
  const fn = reported.filter(
    (record) => record.success && !says(record)
  ).length;
  const fp = reported.filter(
    (record) => !record.success && says(record)
  ).length;
  const tn = reported.filter(
    (record) => !record.success && !says(record)
  ).length;
  return {
    tp,
    fn,
    fp,
    tn,
    sensitivity: tp + fn === 0 ? undefined : tp / (tp + fn),
    specificity: fp + tn === 0 ? undefined : tn / (fp + tn),
    /** Prediction-powered inference: a human verdict's worth, beside the report, as N grows. */
    ppiWorth: ppiWorthOf(
      reported.map((record) => (says(record) ? 1 : 0)),
      reported.map((record) => (record.success ? 1 : 0))
    ),
  };
}

/** p(1 − p) / Var(f − Y): how many automatic verdicts one human-labelled run is worth. */
function ppiWorthOf(f: readonly number[], y: readonly number[]) {
  const n = y.length;
  if (n === 0) return undefined;
  const differences = f.map((value, index) => value - (y[index] ?? 0));
  const mean = differences.reduce((sum, x) => sum + x, 0) / n;
  const variance = differences.reduce((sum, x) => sum + (x - mean) ** 2, 0) / n;
  const py = y.reduce((sum, x) => sum + x, 0) / n;
  return variance === 0 ? Number.POSITIVE_INFINITY : (py * (1 - py)) / variance;
}

// The sequential site verdict -------------------------------------------------------------

interface SprtDesign {
  /** "Not ready" at or below this success rate, "ready" at or above `p1`. */
  readonly p0: number;
  readonly p1: number;
  readonly alpha: number;
  readonly beta: number;
}

/** The review's design: not ready at 60%, ready at 85%, 5% errors each way. */
export const siteVerdict: SprtDesign = {
  p0: 0.6,
  p1: 0.85,
  alpha: 0.05,
  beta: 0.05,
};

function steps(design: SprtDesign) {
  return {
    up: Math.log((1 - design.beta) / design.alpha),
    down: Math.log(design.beta / (1 - design.alpha)),
    success: Math.log(design.p1 / design.p0),
    failure: Math.log((1 - design.p1) / (1 - design.p0)),
  };
}

type SprtVerdict = "ready" | "not_ready" | "undecided";

/** Where a site stands after its runs so far, and how many runs that took. */
interface SprtReading {
  readonly verdict: SprtVerdict;
  readonly runs: number;
}

/** Wald's verdict after these runs, in order: ready, not ready, or not yet. */
export function sprtVerdict(
  outcomes: readonly boolean[],
  design: SprtDesign = siteVerdict
): SprtReading {
  const { up, down, success, failure } = steps(design);
  let llr = 0;
  for (let index = 0; index < outcomes.length; index += 1) {
    llr += outcomes[index] ? success : failure;
    if (llr >= up) return { verdict: "ready", runs: index + 1 };
    if (llr <= down) return { verdict: "not_ready", runs: index + 1 };
  }
  return { verdict: "undecided", runs: outcomes.length };
}

/**
 * The exact operating characteristic at a true success rate `p`: the chance of "not ready", and the
 * mean and standard deviation of the runs it takes, by dynamic programming over (successes,
 * failures). What is left undecided past `mostRuns` is below 10⁻¹² here.
 */
export function sprtExact(
  p: number,
  design: SprtDesign = siteVerdict,
  mostRuns = 3000
) {
  const { up, down, success, failure } = steps(design);
  let open = new Map<number, number>([[0, 1]]);
  let notReady = 0;
  let ready = 0;
  let mean = 0;
  let square = 0;
  for (let n = 1; n <= mostRuns && open.size > 0; n += 1) {
    const next = new Map<number, number>();
    // Keyed by successes; failures follow from n − 1 − successes.
    for (const [successes, mass] of open) {
      const failures = n - 1 - successes;
      for (const [won, chance] of [
        [true, p],
        [false, 1 - p],
      ] as const) {
        const s = successes + (won ? 1 : 0);
        const f = failures + (won ? 0 : 1);
        const llr = s * success + f * failure;
        const weight = mass * chance;
        if (llr >= up) {
          ready += weight;
          mean += n * weight;
          square += n * n * weight;
        } else if (llr <= down) {
          notReady += weight;
          mean += n * weight;
          square += n * n * weight;
        } else {
          next.set(s, (next.get(s) ?? 0) + weight);
        }
      }
    }
    open = next;
    let left = 0;
    for (const mass of open.values()) left += mass;
    if (left < 1e-15) break;
  }
  return {
    notReady,
    ready,
    meanRuns: mean,
    sdRuns: Math.sqrt(Math.max(0, square - mean * mean)),
  };
}

/** A small seeded generator (mulberry32), so a simulation reads the same every time. */
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Simulated runs of the verdict at a true rate `p`: the share "not ready" and the mean runs. */
export function sprtSimulated(
  p: number,
  trials: number,
  seed: number,
  design: SprtDesign = siteVerdict
) {
  const random = seededRandom(seed);
  const { up, down, success, failure } = steps(design);
  let notReady = 0;
  let runs = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    let llr = 0;
    let n = 0;
    while (llr > down && llr < up) {
      n += 1;
      llr += random() < p ? success : failure;
    }
    if (llr <= down) notReady += 1;
    runs += n;
  }
  return { notReady: notReady / trials, meanRuns: runs / trials };
}

// The summary ----------------------------------------------------------------------------

const passKs = [1, 2, 3, 5, 8, 10] as const;

/** A share as a percentage to one place. */
function percent(value: number) {
  return `${(100 * value).toFixed(1)}%`;
}

/** Every line of the summary for one set of records, as it is printed. */
export function summaryLines(
  label: string,
  records: readonly BenchRecord[],
  refusalFlows: ReadonlySet<string> = new Set()
) {
  const groups = [...byFlow(records).values()];
  const n = records.length;
  const k = records.filter((record) => record.success).length;
  const overall = wilson(k, n);
  const jeffreysOverall = jeffreys(k, n);
  const clustered = clustering(groups);
  const effective = wilson(
    (k / Math.max(1, n)) * clustered.effectiveRuns,
    clustered.effectiveRuns
  );
  const stops = terminalStops(records);
  const stopInterval = wilson(stops.stops, stops.of);
  const report = workerReport(records, refusalFlows);
  const lines = [
    `${label}: ${String(k)} of ${String(n)} (${percent(k / Math.max(1, n))}), Wilson ${percent(overall.low)} to ${percent(overall.high)}, Jeffreys ${percent(jeffreysOverall.low)} to ${percent(jeffreysOverall.high)}`,
    `${label}: ${String(groups.length)} flows, ICC ${clustered.icc.toFixed(3)}, design effect ${clustered.designEffect.toFixed(2)}, worth ${clustered.effectiveRuns.toFixed(1)} runs: Wilson ${percent(effective.low)} to ${percent(effective.high)}`,
    `${label}: pass^k ${passKs
      .map((size) => {
        const value = passHatK(groups, size);
        return value === undefined
          ? `k=${String(size)} n/a`
          : `k=${String(size)} ${value.toFixed(3)}`;
      })
      .join(", ")}`,
    `${label}: terminal stops q_T ${String(stops.stops)} of ${String(stops.of)} (${percent(stops.stops / Math.max(1, stops.of))}), Wilson ${percent(stopInterval.low)} to ${percent(stopInterval.high)}`,
  ];
  if (report.tp + report.fn + report.fp + report.tn > 0) {
    lines.push(
      `${label}: worker's report TP ${String(report.tp)} FN ${String(report.fn)} FP ${String(report.fp)} TN ${String(report.tn)}, sensitivity ${report.sensitivity?.toFixed(3) ?? "n/a"}, specificity ${report.specificity?.toFixed(3) ?? "n/a"}, a human verdict worth ${report.ppiWorth === undefined ? "n/a" : report.ppiWorth.toFixed(2)} of its reports`
    );
  }
  for (const [flow, group] of byFlow(records)) {
    const wins = group.reduce((sum, x) => sum + x, 0);
    const interval = wilson(wins, group.length);
    lines.push(
      `  ${flow}: ${String(wins)}/${String(group.length)}, Wilson ${percent(interval.low)} to ${percent(interval.high)}`
    );
  }
  return lines;
}
