/**
 * Recalibrating Jev's chances per market (the research round, item 7; arXiv 2601.13284: decision
 * models drift overconfident, and a simple map fixes it; decision SX4). Two maps:
 *
 * - **Platt** (Platt 1999; as Cox's fit): P(yes) = σ(a + b·logit(chance)). Two numbers, so it
 *   holds on a few dozen rows. b below 1 means the reader is too sure.
 * - **Isotonic** (pool adjacent violators; Zadrozny and Elkan 2002): any rising step map. It needs
 *   more rows, so it is chosen only where cross-fitting says it beats Platt.
 *
 * A map is chosen per market and question by k-fold cross-fitting: each fold's rows are mapped by
 * a map fitted on the other folds, so the before and after figures are never read on rows the map
 * was fitted to. Where nothing beats leaving the chance alone, or there are too few rows, the map
 * is the identity: a market with no labelled rows keeps Jev's own chance, never someone else's.
 * Pure, with no state.
 */
import { z } from "zod";

const edge = 1e-4;
const held = (chance: number) => Math.min(1 - edge, Math.max(edge, chance));
const logit = (chance: number) => Math.log(chance / (1 - chance));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

const calibrationMapSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("identity") }),
  z.object({
    kind: z.literal("platt"),
    intercept: z.number(),
    slope: z.number(),
  }),
  z.object({
    kind: z.literal("isotonic"),
    /** Ascending chances, and what each maps to (rising). Between two, the line joining them. */
    at: z.array(z.number().min(0).max(1)).min(1),
    to: z.array(z.number().min(0).max(1)).min(1),
  }),
]);
export type CalibrationMap = z.infer<typeof calibrationMapSchema>;

export interface Labelled {
  readonly chance: number;
  readonly yes: boolean;
}

/** Platt's fit by Newton and Raphson, each step halved until the likelihood rises. */
export function fitPlatt(rows: readonly Labelled[]): CalibrationMap {
  const xs = rows.map(({ chance }) => logit(held(chance)));
  const likelihood = (a: number, b: number) =>
    rows.reduce((sum, row, index) => {
      const q = sigmoid(a + b * (xs[index] ?? 0));
      const p = row.yes ? q : 1 - q;
      return sum + Math.log(Math.min(1 - 1e-12, Math.max(1e-12, p)));
    }, 0);
  let a = 0;
  let b = 1;
  for (let step = 0; step < 100; step += 1) {
    let g0 = 0;
    let g1 = 0;
    let h00 = 1e-9;
    let h01 = 0;
    let h11 = 1e-9;
    for (const [index, row] of rows.entries()) {
      const x = xs[index] ?? 0;
      const q = sigmoid(a + b * x);
      const weight = q * (1 - q);
      const error = (row.yes ? 1 : 0) - q;
      g0 += error;
      g1 += error * x;
      h00 += weight;
      h01 += weight * x;
      h11 += weight * x * x;
    }
    const determinant = h00 * h11 - h01 * h01;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) break;
    const da = (h11 * g0 - h01 * g1) / determinant;
    const db = (-h01 * g0 + h00 * g1) / determinant;
    const before = likelihood(a, b);
    let size = 1;
    while (size > 1e-6 && likelihood(a + size * da, b + size * db) < before) {
      size /= 2;
    }
    a += size * da;
    b += size * db;
    if (size * (Math.abs(da) + Math.abs(db)) < 1e-10) break;
  }
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { kind: "identity" };
  // A slope at or below 0 would turn the order of the chances around: no map does that.
  if (b <= 0) return { kind: "identity" };
  return { kind: "platt", intercept: a, slope: b };
}

/** Pool adjacent violators over the rows sorted by chance, with ties pooled first. */
export function fitIsotonic(rows: readonly Labelled[]): CalibrationMap {
  if (rows.length === 0) return { kind: "identity" };
  const sorted = rows.toSorted((left, right) => left.chance - right.chance);
  const blocks: { at: number; sum: number; n: number }[] = [];
  for (const row of sorted) {
    const last = blocks.at(-1);
    if (last && last.at === row.chance) {
      last.sum += row.yes ? 1 : 0;
      last.n += 1;
    } else blocks.push({ at: row.chance, sum: row.yes ? 1 : 0, n: 1 });
  }
  const pooled: { from: number; to: number; sum: number; n: number }[] = [];
  for (const block of blocks) {
    pooled.push({ from: block.at, to: block.at, sum: block.sum, n: block.n });
    while (pooled.length > 1) {
      const top = pooled.at(-1);
      const below = pooled.at(-2);
      if (!top || !below || below.sum / below.n <= top.sum / top.n) break;
      pooled.splice(-2, 2, {
        from: below.from,
        to: top.to,
        sum: below.sum + top.sum,
        n: below.n + top.n,
      });
    }
  }
  const at: number[] = [];
  const to: number[] = [];
  for (const block of pooled) {
    const value = block.sum / block.n;
    at.push(block.from);
    to.push(value);
    if (block.to !== block.from) {
      at.push(block.to);
      to.push(value);
    }
  }
  return { kind: "isotonic", at, to };
}

/** A map applied to one chance, always inside [0, 1] and never turning the order around. */
export function applyMap(map: CalibrationMap, chance: number): number {
  if (!Number.isFinite(chance)) return chance;
  switch (map.kind) {
    case "identity": {
      return chance;
    }
    case "platt": {
      return sigmoid(map.intercept + map.slope * logit(held(chance)));
    }
    case "isotonic": {
      const { at, to } = map;
      const first = at[0] ?? 0;
      if (chance <= first) return to[0] ?? chance;
      const lastIndex = at.length - 1;
      if (chance >= (at[lastIndex] ?? 1)) return to[lastIndex] ?? chance;
      for (let index = 1; index < at.length; index += 1) {
        const right = at[index] ?? 1;
        if (chance <= right) {
          const left = at[index - 1] ?? 0;
          const low = to[index - 1] ?? 0;
          const high = to[index] ?? 1;
          const span = right - left;
          return span <= 0
            ? high
            : low + ((chance - left) / span) * (high - low);
        }
      }
      return chance;
    }
    default: {
      return chance;
    }
  }
}

/** The 10-bin expected calibration error, the last bin closed at 1. */
export function ece(rows: readonly Labelled[], bins = 10) {
  if (rows.length === 0) return 0;
  const slots = Array.from({ length: bins }, () => ({ n: 0, yes: 0, sum: 0 }));
  for (const { chance, yes } of rows) {
    const slot =
      slots[Math.min(bins - 1, Math.max(0, Math.floor(chance * bins)))];
    if (!slot) continue;
    slot.n += 1;
    slot.yes += yes ? 1 : 0;
    slot.sum += chance;
  }
  return slots.reduce(
    (total, slot) =>
      slot.n === 0
        ? total
        : total +
          (slot.n / rows.length) *
            Math.abs(slot.yes / slot.n - slot.sum / slot.n),
    0
  );
}

function brierScore(rows: readonly Labelled[]) {
  if (rows.length === 0) return 0;
  return (
    rows.reduce(
      (sum, { chance, yes }) => sum + (chance - (yes ? 1 : 0)) ** 2,
      0
    ) / rows.length
  );
}

function logLoss(rows: readonly Labelled[]) {
  if (rows.length === 0) return 0;
  return (
    -rows.reduce(
      (sum, { chance, yes }) =>
        sum + Math.log(yes ? held(chance) : 1 - held(chance)),
      0
    ) / rows.length
  );
}

/** mulberry32: the same draws on every machine, so a fold split is the same each run. */
export function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Folds stratified by label, so every fold sees yeses and noes in the set's own share. */
function stratifiedFolds(rows: readonly Labelled[], k: number, seed: number) {
  const random = seeded(seed);
  const fold = Array.from({ length: rows.length }, () => 0);
  for (const label of [true, false]) {
    const indices = rows.flatMap((row, index) =>
      row.yes === label ? [index] : []
    );
    const shuffled = indices
      .map((index) => ({ index, key: random() }))
      .toSorted((left, right) => left.key - right.key);
    for (const [position, { index }] of shuffled.entries())
      fold[index] = position % k;
  }
  return fold;
}

type MapKind = CalibrationMap["kind"];

export interface CrossFit {
  readonly n: number;
  readonly yes: number;
  /** Every candidate's out-of-fold figures, the identity first. */
  readonly candidates: readonly {
    readonly kind: MapKind;
    readonly ece: number;
    readonly brier: number;
    readonly logLoss: number;
  }[];
  readonly chosen: MapKind;
  /** The chosen kind fitted on every row, which is what a turn applies. */
  readonly map: CalibrationMap;
}

interface CrossFitOptions {
  readonly folds?: number | undefined;
  readonly seed?: number | undefined;
  /** Fewer rows than this, or fewer than `minEach` of either label: the identity. */
  readonly minRows?: number | undefined;
  readonly minEach?: number | undefined;
  /** Isotonic is a candidate only from this many rows. */
  readonly isotonicFrom?: number | undefined;
}

/**
 * Chooses a map by out-of-fold log loss (a proper score, so it cannot be gamed by sharpening), and
 * keeps a map only where it beats the identity by more than a hair, so noise moves nothing.
 */
export function crossFit(
  rows: readonly Labelled[],
  options: CrossFitOptions = {}
): CrossFit {
  const k = options.folds ?? 5;
  const seed = options.seed ?? 20_261_114;
  const yes = rows.filter((row) => row.yes).length;
  const enough =
    rows.length >= (options.minRows ?? 40) &&
    Math.min(yes, rows.length - yes) >= (options.minEach ?? 8);
  const identity: CrossFit["candidates"][number] = {
    kind: "identity",
    ece: ece(rows),
    brier: brierScore(rows),
    logLoss: logLoss(rows),
  };
  if (!enough) {
    return {
      n: rows.length,
      yes,
      candidates: [identity],
      chosen: "identity",
      map: { kind: "identity" },
    };
  }
  const fold = stratifiedFolds(rows, k, seed);
  type Fitter = readonly [
    MapKind,
    (part: readonly Labelled[]) => CalibrationMap,
  ];
  const fitters: readonly Fitter[] = [
    ["platt", fitPlatt],
    ...(rows.length >= (options.isotonicFrom ?? 150)
      ? [["isotonic", fitIsotonic] as const]
      : []),
  ];
  const candidates: CrossFit["candidates"][number][] = [identity];
  for (const [kind, fitter] of fitters) {
    const mapped: Labelled[] = [];
    for (let index = 0; index < k; index += 1) {
      const train = rows.filter((_, at) => fold[at] !== index);
      const test = rows.filter((_, at) => fold[at] === index);
      const map = fitter(train);
      for (const row of test)
        mapped.push({ chance: applyMap(map, row.chance), yes: row.yes });
    }
    candidates.push({
      kind,
      ece: ece(mapped),
      brier: brierScore(mapped),
      logLoss: logLoss(mapped),
    });
  }
  const best = candidates.reduce((left, right) =>
    right.logLoss < left.logLoss - 0.002 ? right : left
  );
  const chosen = best.kind;
  const fitter = fitters.find(([kind]) => kind === chosen)?.[1];
  return {
    n: rows.length,
    yes,
    candidates,
    chosen,
    map: fitter ? fitter(rows) : { kind: "identity" },
  };
}

export const marketMapsSchema = z.record(
  z.string(),
  z.record(z.string(), calibrationMapSchema)
);
export type MarketMaps = z.infer<typeof marketMapsSchema>;

/**
 * The map for this question under the first key that has one, else the identity. Keys are a market
 * id or `lang:<code>` for a map fitted on one language's rows; a caller passes the market first,
 * then the turn's language. Never a map fitted on someone else's rows when neither has one.
 */
export function recalibrated(
  maps: MarketMaps,
  keys: readonly string[],
  question: string,
  chance: number
) {
  for (const key of keys) {
    const map = maps[key]?.[question];
    if (map) return applyMap(map, chance);
  }
  return chance;
}
