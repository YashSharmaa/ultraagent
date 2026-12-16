/**
 * The EQ battery's noise floor: the smallest gap between two models' totals that is more than
 * noise (the research round, item 7; arXiv 2604.17849, arXiv 2608.22331; decision SX8). Two
 * sources of noise, each measured where it can be:
 *
 * - **Which cases**: the battery is a sample of the conversations people have. Its standard error
 *   is the case-level one, because turns of one conversation move together: a cluster bootstrap
 *   over cases where per-turn scores are kept, and where only a run's summary is kept (as for the
 *   model gate of 14 November), two bounds that need nothing else: below, the between-group
 *   variance the summary itself shows; above, the most a score in [0, 1] with this mean can vary
 *   (Bhatia and Davis 2000), over the cases, not the turns.
 * - **Which run**: the same code asked twice gives different replies and different judge readings.
 *   Where two passes are kept, their totals' spread; where none is, the judge's own rerun spread
 *   from the stored crisis reruns, as a floor on what a rerun moves.
 *
 * The floor is the 95% half-width of the difference of two independent totals; the minimum gap
 * the battery can detect is that at 80% power. Paired on the same cases, the gap is read with a
 * cluster bootstrap of the per-case differences, which is tighter.
 */
import { seeded } from "@core/conformal/recalibrate";

const z95 = 1.959_963_984_540_054;
const z80 = 0.841_621_233_572_914_3;

interface GroupSummary {
  readonly n: number;
  readonly total: number;
}

interface SummaryFloor {
  readonly mean: number;
  readonly turns: number;
  readonly cases: number;
  /** The per-turn variance, bounded from the summary alone. */
  readonly varianceLow: number;
  readonly varianceHigh: number;
  /** The standard error of one run's total, from the lower variance over the turns to the upper over the cases. */
  readonly seLow: number;
  readonly seHigh: number;
  /** The 95% half-width of the difference of two runs' totals, low and high. */
  readonly floorLow: number;
  readonly floorHigh: number;
  /** The smallest gap seen at 80% power, low and high. */
  readonly detectableLow: number;
  readonly detectableHigh: number;
}

export function floorFromSummary(input: {
  readonly groups: readonly GroupSummary[];
  readonly cases: number;
}): SummaryFloor {
  const turns = input.groups.reduce((sum, group) => sum + group.n, 0);
  const mean =
    turns === 0
      ? 0
      : input.groups.reduce((sum, group) => sum + group.n * group.total, 0) /
        turns;
  const varianceLow =
    turns === 0
      ? 0
      : input.groups.reduce(
          (sum, group) => sum + group.n * (group.total - mean) ** 2,
          0
        ) / turns;
  const varianceHigh = mean * (1 - mean);
  const seLow = turns === 0 ? 0 : Math.sqrt(varianceLow / turns);
  const seHigh = input.cases === 0 ? 0 : Math.sqrt(varianceHigh / input.cases);
  return {
    mean,
    turns,
    cases: input.cases,
    varianceLow,
    varianceHigh,
    seLow,
    seHigh,
    floorLow: z95 * Math.SQRT2 * seLow,
    floorHigh: z95 * Math.SQRT2 * seHigh,
    detectableLow: (z95 + z80) * Math.SQRT2 * seLow,
    detectableHigh: (z95 + z80) * Math.SQRT2 * seHigh,
  };
}

interface TurnScore {
  readonly caseId: string;
  readonly score: number;
}

function meanOf(values: readonly number[]) {
  return values.length === 0
    ? 0
    : values.reduce((sum, one) => sum + one, 0) / values.length;
}

function percentile(sorted: readonly number[], share: number) {
  return (
    sorted[
      Math.min(
        sorted.length - 1,
        Math.max(0, Math.floor(share * sorted.length))
      )
    ] ?? 0
  );
}

function byCase(turns: readonly TurnScore[]) {
  const cases = new Map<string, number[]>();
  for (const turn of turns)
    cases.set(turn.caseId, [...(cases.get(turn.caseId) ?? []), turn.score]);
  return cases;
}

/** One pass's total (the mean over turns) and its cluster-bootstrap standard error over cases. */
export function clusterBootstrap(
  turns: readonly TurnScore[],
  options: {
    readonly draws?: number | undefined;
    readonly seed?: number | undefined;
  } = {}
) {
  const cases = [...byCase(turns).values()];
  const random = seeded(options.seed ?? 20_261_114);
  const draws = options.draws ?? 2000;
  const totals: number[] = [];
  for (let draw = 0; draw < draws; draw += 1) {
    let sum = 0;
    let n = 0;
    for (const _ of cases) {
      const scores = cases[Math.floor(random() * cases.length)] ?? [];
      for (const score of scores) sum += score;
      n += scores.length;
    }
    totals.push(n === 0 ? 0 : sum / n);
  }
  const centre = meanOf(totals);
  const se = Math.sqrt(meanOf(totals.map((total) => (total - centre) ** 2)));
  return {
    total: meanOf(turns.map(({ score }) => score)),
    se,
    cases: cases.length,
    turns: turns.length,
  };
}

/**
 * The floor from kept per-turn scores: item noise by the cluster bootstrap, and, with two or more
 * passes of the same model, the run-to-run variance of their totals beside it.
 */
export function floorFromPasses(passes: readonly (readonly TurnScore[])[]) {
  const each = passes.map((pass) => clusterBootstrap(pass));
  const itemSe = Math.sqrt(meanOf(each.map(({ se }) => se ** 2)));
  const totals = each.map(({ total }) => total);
  const runVariance =
    totals.length < 2
      ? undefined
      : totals.reduce((sum, total) => sum + (total - meanOf(totals)) ** 2, 0) /
        (totals.length - 1);
  // Item noise already holds some run noise, so the two are not simply added: the larger stands.
  const se = Math.sqrt(Math.max(itemSe ** 2, runVariance ?? 0));
  return {
    passes: passes.length,
    totals,
    itemSe,
    runSd: runVariance === undefined ? undefined : Math.sqrt(runVariance),
    floor: z95 * Math.SQRT2 * se,
    detectable: (z95 + z80) * Math.SQRT2 * se,
  };
}

/** Two models on the same cases: the per-case mean difference, with its cluster-bootstrap 95%. */
export function pairedGap(
  one: readonly TurnScore[],
  two: readonly TurnScore[],
  options: {
    readonly draws?: number | undefined;
    readonly seed?: number | undefined;
  } = {}
) {
  const left = byCase(one);
  const right = byCase(two);
  const shared = [...left.keys()].filter((id) => right.has(id));
  const differences = shared.map(
    (id) => meanOf(left.get(id) ?? []) - meanOf(right.get(id) ?? [])
  );
  const random = seeded(options.seed ?? 20_261_114);
  const draws = options.draws ?? 4000;
  const means: number[] = [];
  for (let draw = 0; draw < draws; draw += 1) {
    let sum = 0;
    for (const _ of differences) {
      sum += differences[Math.floor(random() * differences.length)] ?? 0;
    }
    means.push(differences.length === 0 ? 0 : sum / differences.length);
  }
  const sorted = means.toSorted((a, b) => a - b);
  const gap = meanOf(differences);
  const low = percentile(sorted, 0.025);
  const high = percentile(sorted, 0.975);
  return { cases: shared.length, gap, low, high, real: low > 0 || high < 0 };
}

/**
 * What a rerun alone moves: the same rows read twice. The share whose verdict flips at each line,
 * and the spread of the chance's change, which is the judge's own noise on one item.
 */
export function rerunNoise(
  pairs: readonly { readonly one: number; readonly two: number }[],
  lines: readonly number[]
) {
  const changes = pairs.map(({ one, two }) => two - one);
  const sd = Math.sqrt(
    meanOf(changes.map((change) => change ** 2)) - meanOf(changes) ** 2
  );
  return {
    n: pairs.length,
    meanAbsChange: meanOf(changes.map(Math.abs)),
    /** The standard deviation of one reading from rerun noise alone: the change's over √2. */
    itemSd: sd / Math.SQRT2,
    flips: lines.map((line) => ({
      line,
      flipped: pairs.filter(({ one, two }) => one >= line !== two >= line)
        .length,
    })),
  };
}

/** Whether a stated gap between two totals clears the floor: inside it, the gap is noise. */
export function readGap(
  gap: number,
  floor: { readonly floorLow: number; readonly floorHigh: number }
) {
  const size = Math.abs(gap);
  if (size <= floor.floorLow) return "noise" as const;
  if (size > floor.floorHigh) return "real" as const;
  return "unsure" as const;
}
