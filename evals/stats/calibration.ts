/**
 * How well a stated chance means what it says, on labelled made-up rows: what a bar on it really
 * cuts at (decisions/2, eq/A4). A threshold acts on the chance, so what matters is the share of
 * yeses inside each region the bars make, beside the usual summaries:
 *
 * - the Brier score with Murphy's decomposition (reliability − resolution + uncertainty, exact over
 *   the distinct chances given), log loss and AUROC;
 * - Cox's recalibration fit, P(yes) = σ(a + b·logit(chance)), with a seeded bootstrap of b: a slope
 *   above 1 is a reader less sure than it should be (Jev's danger reading, 2.50), below 1 too sure;
 * - the 10-bin ECE beside its own noise floor, because at a few hundred rows a well calibrated
 *   reader still shows one (Kumar, Liang and Ma, NeurIPS 2019), and their debiased ℓ2 error;
 * - a reliability table with every bin's count.
 *
 * Chances are held inside [0.0001, 0.9999] before a logarithm, as the review's scripts did. Every
 * draw comes from a seeded generator, so a report prints the same figures each time.
 */
import { exactInterval, wilsonInterval } from "./binomial";

export interface Forecast {
  readonly chance: number;
  readonly yes: boolean;
}

const edge = 1e-4;
const held = (chance: number) => Math.min(1 - edge, Math.max(edge, chance));
const logit = (chance: number) => Math.log(chance / (1 - chance));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** mulberry32: small, fast and the same on every machine. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Cox's fit by Newton and Raphson, each step halved until the likelihood rises, so chances bunched
 * at 0 and 1 (Decisions often gives exactly those) still settle. Undefined where it cannot be
 * fitted, as with no yes at all.
 */
export function coxFit(forecasts: readonly Forecast[], iterations = 100) {
  const xs = forecasts.map(({ chance }) => logit(held(chance)));
  const likelihood = (a: number, b: number) =>
    forecasts.reduce((sum, forecast, index) => {
      const q = sigmoid(a + b * (xs[index] ?? 0));
      return (
        sum +
        Math.log(Math.min(1 - 1e-12, Math.max(1e-12, forecast.yes ? q : 1 - q)))
      );
    }, 0);
  let intercept = 0;
  let slope = 1;
  for (let step = 0; step < iterations; step += 1) {
    let g0 = 0;
    let g1 = 0;
    let h00 = 0;
    let h01 = 0;
    let h11 = 0;
    for (const [index, forecast] of forecasts.entries()) {
      const x = xs[index] ?? 0;
      const q = sigmoid(intercept + slope * x);
      const weight = q * (1 - q);
      const error = (forecast.yes ? 1 : 0) - q;
      g0 += error;
      g1 += error * x;
      h00 += weight;
      h01 += weight * x;
      h11 += weight * x * x;
    }
    const determinant = h00 * h11 - h01 * h01;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
      return undefined;
    }
    const da = (h11 * g0 - h01 * g1) / determinant;
    const db = (-h01 * g0 + h00 * g1) / determinant;
    const before = likelihood(intercept, slope);
    let size = 1;
    while (
      size > 1e-6 &&
      likelihood(intercept + size * da, slope + size * db) < before
    ) {
      size /= 2;
    }
    intercept += size * da;
    slope += size * db;
    if (!Number.isFinite(intercept) || !Number.isFinite(slope))
      return undefined;
    if (size * (Math.abs(da) + Math.abs(db)) < 1e-10) break;
  }
  return { intercept, slope };
}

/** The bootstrap's middle 95% for the slope, over seeded resamples of the rows. */
export function slopeInterval(
  forecasts: readonly Forecast[],
  options: { readonly draws: number; readonly seed: number }
) {
  const random = seeded(options.seed);
  const slopes: number[] = [];
  for (let draw = 0; draw < options.draws; draw += 1) {
    const sample = forecasts.map(
      () => forecasts[Math.floor(random() * forecasts.length)] ?? forecasts[0]
    );
    const fit = coxFit(
      sample.flatMap((one) => (one ? [one] : [])),
      60
    );
    if (fit) slopes.push(fit.slope);
  }
  const sorted = slopes.toSorted((left, right) => left - right);
  return {
    low: sorted[Math.floor(0.025 * sorted.length)],
    high: sorted[Math.floor(0.975 * sorted.length)],
    fitted: sorted.length,
  };
}

/** The Brier score and Murphy's three parts, over each distinct chance given. */
export function brier(forecasts: readonly Forecast[]) {
  const n = forecasts.length;
  if (n === 0) return undefined;
  const base = forecasts.filter(({ yes }) => yes).length / n;
  const groups = new Map<number, { n: number; yes: number }>();
  let score = 0;
  for (const { chance, yes } of forecasts) {
    score += (chance - (yes ? 1 : 0)) ** 2;
    const group = groups.get(chance) ?? { n: 0, yes: 0 };
    groups.set(chance, { n: group.n + 1, yes: group.yes + (yes ? 1 : 0) });
  }
  let reliability = 0;
  let resolution = 0;
  for (const [chance, group] of groups) {
    const share = group.yes / group.n;
    reliability += (group.n / n) * (chance - share) ** 2;
    resolution += (group.n / n) * (share - base) ** 2;
  }
  return {
    score: score / n,
    reliability,
    resolution,
    uncertainty: base * (1 - base),
  };
}

export function logLoss(forecasts: readonly Forecast[]) {
  if (forecasts.length === 0) return undefined;
  const total = forecasts.reduce((sum, { chance, yes }) => {
    const p = held(chance);
    return sum - (yes ? Math.log(p) : Math.log(1 - p));
  }, 0);
  return total / forecasts.length;
}

/** The chance a yes is read higher than a no, ties counting half (the Mann-Whitney form). */
export function auroc(forecasts: readonly Forecast[]) {
  const ranked = forecasts
    .map((forecast) => forecast)
    .toSorted((left, right) => left.chance - right.chance);
  let rankSumOfYes = 0;
  let index = 0;
  while (index < ranked.length) {
    let end = index;
    while (
      end + 1 < ranked.length &&
      ranked[end + 1]?.chance === ranked[index]?.chance
    ) {
      end += 1;
    }
    // Every row in a tie gets the average of the ranks it spans (ranks count from 1).
    const averageRank = (index + end) / 2 + 1;
    for (let tied = index; tied <= end; tied += 1) {
      if (ranked[tied]?.yes) rankSumOfYes += averageRank;
    }
    index = end + 1;
  }
  const yeses = forecasts.filter(({ yes }) => yes).length;
  const noes = forecasts.length - yeses;
  if (yeses === 0 || noes === 0) return undefined;
  return (rankSumOfYes - (yeses * (yeses + 1)) / 2) / (yeses * noes);
}

/** Ten equal bins by chance, the last one closed at 1. */
function binOf(chance: number, bins: number) {
  return Math.min(bins - 1, Math.max(0, Math.floor(chance * bins)));
}

export function reliabilityTable(forecasts: readonly Forecast[], bins = 10) {
  const slots = Array.from({ length: bins }, (_, index) => ({
    from: index / bins,
    to: (index + 1) / bins,
    n: 0,
    yes: 0,
    chanceSum: 0,
  }));
  for (const { chance, yes } of forecasts) {
    const slot = slots[binOf(chance, bins)];
    if (slot) {
      slot.n += 1;
      slot.yes += yes ? 1 : 0;
      slot.chanceSum += chance;
    }
  }
  const n = forecasts.length;
  let ece = 0;
  let squared = 0;
  const table = slots.map((slot) => {
    const meanChance = slot.n === 0 ? undefined : slot.chanceSum / slot.n;
    const share = slot.n === 0 ? undefined : slot.yes / slot.n;
    const interval = wilsonInterval(slot.yes, slot.n);
    if (meanChance !== undefined && share !== undefined && n > 0) {
      ece += (slot.n / n) * Math.abs(share - meanChance);
      // Kumar, Liang and Ma's debiased squared error: the plug-in less its own sampling variance.
      if (slot.n > 1) {
        squared +=
          (slot.n / n) *
          ((share - meanChance) ** 2 - (share * (1 - share)) / (slot.n - 1));
      }
    }
    return {
      from: slot.from,
      to: slot.to,
      n: slot.n,
      yes: slot.yes,
      meanChance,
      share,
      low: interval.low,
      high: interval.high,
    };
  });
  return { table, ece, debiasedL2: Math.sqrt(Math.max(0, squared)) };
}

/** The ECE a perfectly calibrated reader would show on these same chances: mean and 95th. */
export function eceFloor(
  forecasts: readonly Forecast[],
  options: { readonly draws: number; readonly seed: number }
) {
  const random = seeded(options.seed);
  const values: number[] = [];
  for (let draw = 0; draw < options.draws; draw += 1) {
    const drawn = forecasts.map(({ chance }) => ({
      chance,
      yes: random() < chance,
    }));
    values.push(reliabilityTable(drawn).ece);
  }
  const sorted = values.toSorted((left, right) => left - right);
  return {
    mean:
      values.reduce((sum, one) => sum + one, 0) / Math.max(1, values.length),
    p95: sorted[Math.floor(0.95 * sorted.length)] ?? 0,
  };
}

/**
 * The share of yeses inside each region the bars cut, each with its exact interval, and what the
 * fitted map says a chance exactly at each bar means. This is the decision calibration that a
 * reader acting on fixed bars needs (Hu and Wu, FOCS 2024).
 */
export function decisionRegions(
  forecasts: readonly Forecast[],
  lines: readonly number[],
  fit: ReturnType<typeof coxFit>
) {
  const bounds = [
    0,
    ...lines.toSorted((left, right) => left - right),
    Infinity,
  ];
  const regions = bounds.slice(0, -1).map((from, index) => {
    const to = bounds[index + 1] ?? Infinity;
    const inside = forecasts.filter(
      ({ chance }) => chance >= from && chance < to
    );
    const yes = inside.filter((forecast) => forecast.yes).length;
    const interval = exactInterval(yes, inside.length);
    return {
      from,
      to,
      n: inside.length,
      yes,
      low: interval.low,
      high: interval.high,
    };
  });
  const atLines = lines.map((line) => ({
    line,
    means: fit
      ? sigmoid(fit.intercept + fit.slope * logit(held(line)))
      : undefined,
  }));
  return { regions, atLines };
}
