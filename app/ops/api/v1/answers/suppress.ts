/**
 * Small cells, suppressed on the server and not merely marked (decisions OV2 and OV10; review
 * finding B1). A value with fewer than 5 accounts behind it inside the cell is `null` with
 * `small: true`, 10 once it leaves the cell, and 20 where it is published. Wherever a total is
 * shown, a second cell is hidden beside a lone hidden one, so the hidden one cannot be had by
 * subtraction (complementary suppression, as the ABS guide does it). A rate needs a denominator
 * of 20, a latency p90 20 samples and a p99 100, and a spread across accounts 20 accounts for a
 * p90 and 100 for a p99. A split row drawn from spans or points, which name nobody, needs 20
 * events behind it, and so does any `max`, `sum` or percentile, which over a few events is one
 * event's own value (TP-SMALL-CELLS). The founders' own figures and synthetic runs are exempt:
 * nobody in them needs hiding from the founders. Pure, so `pnpm ctl` applies exactly what the API
 * applies. A rate is shown with its exact interval, as every eval prints one (EVAL-PRINTERS).
 */
import { cleanRunBound, exactInterval } from "@core/telemetry/binomial";

export const smallCell = {
  inCell: 5,
  leavingCell: 10,
  published: 20,
  rateDenominator: 20,
  latencyP90Samples: 20,
  latencyP99Samples: 100,
  accountsP90: 20,
  accountsP99: 100,
  eventsPerRow: 20,
} as const;

/** Where a value is going: shown inside the cell, leaving it (chat, mail, `--json`), or published. */
export type Audience = "cell" | "leaving" | "published";

const floors: Readonly<Record<Audience, number>> = {
  cell: smallCell.inCell,
  leaving: smallCell.leavingCell,
  published: smallCell.published,
};

function floorFor(audience: Audience) {
  return floors[audience];
}

/** A rate, or nothing when its denominator is too small for it to describe anyone but one person. */
export function rateOf(numerator: number, denominator: number) {
  return denominator >= smallCell.rateDenominator
    ? numerator / denominator
    : null;
}

/**
 * A rate with how far off it could be (SPEED-CERT's `rateOf` interval; telemetry-privacy I6), or
 * nothing under the same denominator of 20. Clopper and Pearson's exact 95% interval between the
 * edges, and where every one went one way the exact one-sided bound: "20 of 20" is at least
 * 86.1%, never "100%", and "0 of 20" at most 13.9%. The interval is about what the next people
 * would do; for those counted it is a census.
 */
export function rateShown(numerator: number, denominator: number) {
  if (denominator < smallCell.rateDenominator) return null;
  const share = numerator / denominator;
  if (numerator === denominator) {
    return {
      share,
      low: cleanRunBound(denominator),
      high: 1,
      bound: "at_least" as const,
      n: denominator,
    };
  }
  if (numerator === 0) {
    return {
      share,
      low: 0,
      high: 1 - cleanRunBound(denominator),
      bound: "at_most" as const,
      n: denominator,
    };
  }
  const { low, high } = exactInterval(numerator, denominator);
  return { share, low, high, bound: "between" as const, n: denominator };
}

/** Whether a row drawn from spans or points has enough events behind it to say anything. */
export function eventsShown(events: number) {
  return events >= smallCell.eventsPerRow;
}

const fewestSamples: Readonly<Record<50 | 90 | 95 | 99, number>> = {
  50: 1,
  90: smallCell.latencyP90Samples,
  95: smallCell.latencyP90Samples,
  99: smallCell.latencyP99Samples,
};

/** The fewest samples a latency percentile needs before it says anything. */
function samplesFor(percentile: 50 | 90 | 95 | 99) {
  return fewestSamples[percentile];
}

/** A latency percentile over this many samples, or nothing ("too few"). */
export function latencyShown(
  value: number | undefined | null,
  samples: number,
  percentile: 50 | 90 | 95 | 99
) {
  return value === undefined ||
    value === null ||
    samples < samplesFor(percentile)
    ? null
    : value;
}

/** A percentile of a spread across accounts, which over a few accounts is one person's number. */
export function accountsPercentileShown(
  value: number | undefined | null,
  accounts: number,
  percentile: 50 | 90 | 99
) {
  const needs =
    percentile === 99
      ? smallCell.accountsP99
      : percentile === 90
        ? smallCell.accountsP90
        : smallCell.inCell;
  return value === undefined || value === null || accounts < needs
    ? null
    : value;
}

/**
 * How many people, as shown: under the floor it says only that it is under the floor. Exempt
 * (the founders alone, or synthetic runs) says the number.
 */
export function shownPeople(
  count: number,
  options: { readonly exempt: boolean; readonly audience?: Audience } = {
    exempt: false,
  }
): number | string {
  const floor = floorFor(options.audience ?? "cell");
  if (options.exempt || count === 0 || count >= floor) return count;
  return `<${String(floor)}`;
}

/**
 * How many testers and public are here across several markets, as a view of them all may say it:
 * each market's own count where it reaches the floor, and never one under it, so no market's few
 * come back by subtracting one view from another (TP-SMALL-CELLS).
 */
export function peopleAcross(counts: readonly number[]) {
  return counts
    .filter((count) => count >= smallCell.inCell)
    .reduce((sum, count) => sum + count, 0);
}

/** One cell of a split: its value, and how many accounts outside the exempt groups are behind it. */
export interface Cell<T> {
  readonly key: string;
  readonly value: T;
  /** Undefined when nobody could say, which counts as too few. */
  readonly accounts: number | undefined;
  /** Only the founders, or only synthetic runs, are behind it. */
  readonly exempt: boolean;
}

interface Suppressed<T> {
  readonly key: string;
  readonly value: T | null;
  readonly small: boolean;
}

function tooSmall(cell: Cell<unknown>, floor: number) {
  return !cell.exempt && (cell.accounts === undefined || cell.accounts < floor);
}

/**
 * The cells of one split, with each one too small hidden. With `totalShown`, a lone hidden cell
 * takes the next smallest with it, so the total cannot give it back. What is hidden is `null`,
 * never 0, and `small` says why.
 */
export interface SuppressedSplit<T> {
  readonly cells: readonly Suppressed<T>[];
  readonly hidden: number;
}

export function suppressCells<T>(
  cells: readonly Cell<T>[],
  options: {
    readonly audience?: Audience;
    readonly totalShown?: boolean;
    /** A floor of its own, for a split held to events rather than accounts. */
    readonly floor?: number;
  } = {}
): SuppressedSplit<T> {
  const floor = options.floor ?? floorFor(options.audience ?? "cell");
  const hidden = new Set(
    cells.filter((cell) => tooSmall(cell, floor)).map((cell) => cell.key)
  );
  if (options.totalShown === true && hidden.size === 1) {
    const partner = cells
      .filter((cell) => !hidden.has(cell.key) && !cell.exempt)
      .toSorted(
        (left, right) =>
          (left.accounts ?? 0) - (right.accounts ?? 0) ||
          left.key.localeCompare(right.key)
      )[0];
    if (partner) hidden.add(partner.key);
  }
  return {
    cells: cells.map((cell) =>
      hidden.has(cell.key)
        ? { key: cell.key, value: null, small: true }
        : { key: cell.key, value: cell.value, small: false }
    ),
    hidden: hidden.size,
  };
}

/** A total over cells, hidden too when everything behind it is too few. */
export function suppressTotal<T>(
  total: T,
  accounts: number | undefined,
  options: { readonly exempt: boolean; readonly audience?: Audience }
): { readonly value: T | null; readonly small: boolean } {
  const floor = floorFor(options.audience ?? "cell");
  return !options.exempt && (accounts === undefined || accounts < floor)
    ? { value: null, small: true }
    : { value: total, small: false };
}
