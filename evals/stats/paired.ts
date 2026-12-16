/**
 * Two readings of the same made-up rows, read as pairs, because a side-by-side of two totals throws
 * away what pairing knows (evaluation-science ES4). Only the rows that changed carry evidence: b,
 * right before and wrong now, and c, the other way. Exact McNemar on those (McNemar, Psychometrika
 * 1947), its mid-p (Fagerland, Lydersen and Laake, BMC Med Res Methodol 2013), Newcombe's interval
 * for the paired difference (Statistics in Medicine 1998, method 10), and Benjamini and Hochberg
 * across the rows read together (JRSS-B 1995). Pure: counts and ids in, lines out.
 */
import {
  binomialAtLeast,
  binomialCdf,
  binomialPmf,
  wilsonInterval,
} from "./binomial";

/** The four cells of a paired table. "Right" is whatever the row's decision calls right. */
export interface PairedCells {
  /** Right on both sides. */
  readonly both: number;
  /** Right in the baseline and wrong now: what a gate looks for (b). */
  readonly lost: number;
  /** Wrong in the baseline and right now (c). */
  readonly gained: number;
  /** Wrong on both sides. */
  readonly neither: number;
}

export interface Pairing {
  readonly cells: PairedCells;
  /** The rows that went from right to wrong, by key, for a person to read. */
  readonly lostKeys: readonly string[];
  readonly gainedKeys: readonly string[];
  /** Rows only one side has, which nothing can be said about. */
  readonly unpaired: number;
}

/** Joins two sides' outcomes by key. Each map says, per row, whether that side read it right. */
export function pairOutcomes(
  baseline: ReadonlyMap<string, boolean>,
  candidate: ReadonlyMap<string, boolean>
): Pairing {
  let both = 0;
  let neither = 0;
  let unpaired = 0;
  const lostKeys: string[] = [];
  const gainedKeys: string[] = [];
  for (const [key, before] of baseline) {
    const now = candidate.get(key);
    if (now === undefined) unpaired += 1;
    else if (before && now) both += 1;
    else if (before) lostKeys.push(key);
    else if (now) gainedKeys.push(key);
    else neither += 1;
  }
  for (const key of candidate.keys()) {
    if (!baseline.has(key)) unpaired += 1;
  }
  return {
    cells: {
      both,
      lost: lostKeys.length,
      gained: gainedKeys.length,
      neither,
    },
    lostKeys: lostKeys.toSorted(),
    gainedKeys: gainedKeys.toSorted(),
    unpaired,
  };
}

/**
 * Exact McNemar on b (lost) and c (gained). `harm` is one-sided, P(B ≥ b) with B ~ Bin(b + c, ½):
 * how surprising this many losses would be if the change did nothing. The two-sided figures are
 * for comparing two vendors, where neither side is the baseline.
 */
export function mcnemar(lost: number, gained: number) {
  const n = lost + gained;
  if (n === 0) return { harm: 1, twoSided: 1, midHarm: 1, midTwoSided: 1 };
  const smaller = Math.min(lost, gained);
  const tail = binomialCdf(smaller, n, 0.5);
  const harm = binomialAtLeast(lost, n, 0.5);
  return {
    harm,
    twoSided: Math.min(1, 2 * tail),
    midHarm: harm - 0.5 * binomialPmf(lost, n, 0.5),
    midTwoSided: Math.min(1, 2 * tail - binomialPmf(smaller, n, 0.5)),
  };
}

/**
 * The paired difference in the share right, now minus before, with Newcombe's hybrid score
 * interval (his method 10: Wilson's interval for each side and the correlation between them),
 * two-sided at 95% unless told 90%, whose ends are one-sided 95% bounds.
 */
export function pairedDifference(
  cells: PairedCells,
  confidence: Parameters<typeof wilsonInterval>[2] = 0.95
) {
  const { both, lost, gained, neither } = cells;
  const n = both + lost + gained + neither;
  if (n === 0) return { difference: 0, low: -1, high: 1 };
  const before = {
    share: (both + lost) / n,
    ...wilsonInterval(both + lost, n, confidence),
  };
  const now = {
    share: (both + gained) / n,
    ...wilsonInterval(both + gained, n, confidence),
  };
  const spread = Math.sqrt(
    (both + lost) * (gained + neither) * (both + gained) * (lost + neither)
  );
  const phi = spread === 0 ? 0 : (both * neither - lost * gained) / spread;
  // Newcombe states it for before minus now; the interval for now minus before is its mirror.
  const theta = before.share - now.share;
  const delta = Math.sqrt(
    (before.share - before.low) ** 2 -
      2 * phi * (before.share - before.low) * (now.high - now.share) +
      (now.high - now.share) ** 2
  );
  const epsilon = Math.sqrt(
    (before.high - before.share) ** 2 -
      2 * phi * (before.high - before.share) * (now.share - now.low) +
      (now.share - now.low) ** 2
  );
  return {
    difference: -theta,
    low: -(theta + epsilon),
    high: -(theta - delta),
  };
}

/** Benjamini and Hochberg's adjusted p values, in the order given. */
export function benjaminiHochberg(values: readonly number[]) {
  const order = values
    .map((value, index) => ({ value, index }))
    .toSorted((left, right) => left.value - right.value);
  const adjusted: number[] = values.map(() => 1);
  let running = 1;
  for (let rank = order.length; rank >= 1; rank -= 1) {
    const entry = order[rank - 1];
    if (entry) {
      running = Math.min(running, (entry.value * order.length) / rank);
      adjusted[entry.index] = Math.min(1, running);
    }
  }
  return adjusted;
}

function pValue(value: number) {
  if (value >= 0.001) return value.toFixed(value >= 0.1 ? 2 : 3);
  return value.toExponential(1);
}

function points(share: number) {
  return `${share >= 0 ? "+" : ""}${(share * 100).toFixed(1)}`;
}

export interface PairedRow {
  readonly name: string;
  readonly pairing: Pairing;
}

/**
 * The gate's reading of each row: it fails where losing this many rows by chance is less likely
 * than `alpha`, one-sided. Its own noise on the route (0.5% of rows move between identical calls)
 * fails it about 6 × 10⁻⁷ of the time, and a 5-point drop is found with power 0.88 at 0.01.
 */
export function gateVerdicts(rows: readonly PairedRow[], alpha: number) {
  return rows.map((row) => {
    const test = mcnemar(row.pairing.cells.lost, row.pairing.cells.gained);
    return { ...row, test, fails: test.harm < alpha };
  });
}

/** One line per row, for a gate (`baseline` against `now`) or for two sides compared. */
export function pairedTable(
  rows: readonly PairedRow[],
  how: { readonly mode: "gate" | "compare"; readonly alpha: number }
) {
  if (how.mode === "gate") {
    return [
      `| Decision | Pairs | Right before | Right now | Lost (right to wrong) | Gained | One-sided exact p | Verdict at ${String(how.alpha)} |`,
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...gateVerdicts(rows, how.alpha).map(({ name, pairing, test, fails }) => {
        const { both, lost, gained, neither } = pairing.cells;
        const n = both + lost + gained + neither;
        const moved = lost + gained > 0;
        return `| ${name} | ${String(n)} | ${String(both + lost)} | ${String(both + gained)} | ${String(lost)} | ${String(gained)} | ${pValue(test.harm)} | ${fails ? "**fails**" : moved ? "holds, moved" : "holds"} |`;
      }),
    ];
  }
  const tests = rows.map((row) =>
    mcnemar(row.pairing.cells.lost, row.pairing.cells.gained)
  );
  const adjusted = benjaminiHochberg(tests.map((test) => test.twoSided));
  return [
    "| Reading | Pairs | Right, first | Right, second | Only the first | Only the second | Exact p | Mid-p | Benjamini-Hochberg | Second minus first, points [95%] |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(({ name, pairing }, index) => {
      const { both, lost, gained, neither } = pairing.cells;
      const n = both + lost + gained + neither;
      const test = tests[index] ?? mcnemar(0, 0);
      const difference = pairedDifference(pairing.cells);
      return `| ${name} | ${String(n)} | ${String(both + lost)} | ${String(both + gained)} | ${String(lost)} | ${String(gained)} | ${pValue(test.twoSided)} | ${pValue(test.midTwoSided)} | ${pValue(adjusted[index] ?? 1)} | ${points(difference.difference)} [${points(difference.low)}, ${points(difference.high)}] |`;
    }),
  ];
}
