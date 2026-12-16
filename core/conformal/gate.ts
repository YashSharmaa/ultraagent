/**
 * Conformal gates: a line on a calibrated chance, chosen on labelled rows so that how often we act
 * wrongly has a measured bound (the research round, item 4; decisions SX1 to SX3). Pure, with no
 * state and no vendor: the rows are made-up labelled messages read by Jev, and the lines this
 * picks are written to `config/decision-thresholds.json` for a turn to read.
 *
 * Two kinds of gate, because two kinds of mistake cost us:
 *
 * - A **catch gate** (a safety or crisis read): we must not miss a real one. It fires when the
 *   chance is at least the line, and a miss is a real case below it. The line is the highest one
 *   whose miss rate is bounded by the target, by conformal risk control (Angelopoulos, Bates,
 *   Fisch, Lei and Schuster, ICLR 2024: the expected miss rate on a new case is at most α) and,
 *   stricter, by Learn then Test's fixed-sequence testing with an exact binomial bound (Angelopoulos
 *   et al., 2021; Conformal Selective Acting, arXiv 2605.20270): with confidence 1 − δ over the
 *   calibration draw, the miss rate is at most α.
 * - An **act gate** (the commit gate, each field a tool fills): we must not act on a wrong reading.
 *   We act when the chance is at least the line, and a wrong act is acting when the label says no.
 *   Fixed-sequence testing from the strictest line down bounds the wrong share among the acts
 *   (the selective risk) at α with confidence 1 − δ; below the line we ask.
 *
 * A group with too few rows of its own (a market, a language) takes the pooled line (Mondrian
 * conformal, Vovk et al. 2003, fails safe to the pooled one, never to a looser line).
 */
import { binomialCdf, exactInterval } from "@core/telemetry/binomial";

/** Above every chance: an act gate that never acts. */
const neverActLine = 1.000_001;
export const neverAct = neverActLine;

export interface LabelledChance {
  /** The chance the reader gave the yes (a danger, a confirmed page, a right field value). */
  readonly chance: number;
  /** Whether the yes was true, by the made-up set's own label. */
  readonly yes: boolean;
  /** A market or language, for a per-group line. */
  readonly group?: string | undefined;
}

export interface Bounded {
  readonly hits: number;
  readonly of: number;
  readonly rate: number;
  /** Exact (Clopper and Pearson) two-sided 95% interval. */
  readonly low: number;
  readonly high: number;
}

/** The exact one-sided upper bound on a rate at this confidence. */
export function upperBound(hits: number, of: number, confidence: number) {
  if (of === 0) return 1;
  // A two-sided interval at 1 − 2δ has the one-sided 1 − δ bound at its top.
  return exactInterval(hits, of, 1 - 2 * (1 - confidence)).high;
}

/**
 * Whether the exact (Clopper and Pearson) one-sided upper bound on a rate at 1 − δ is at most α,
 * without finding the bound: it is exactly when P(Binomial(of, α) ≤ hits) ≤ δ. One tail, no search.
 */
function boundHolds(hits: number, of: number, target: GateTarget) {
  if (of === 0) return false;
  return binomialCdf(hits, of, target.alpha) <= target.delta;
}

export function bounded(hits: number, of: number): Bounded {
  const interval = exactInterval(hits, of, 0.95);
  return {
    hits,
    of,
    rate: of === 0 ? 0 : hits / of,
    low: interval.low,
    high: interval.high,
  };
}

/**
 * The candidate lines: a fixed grid in hundredths from 0 to 1, plus one above 1, ascending. Fixed
 * before any row is read, as Learn then Test's hypotheses must be, and fine enough for chances a
 * vendor states to two places (each point is the same number as the vendor's own two-place chance,
 * as integer division by 100 rounds correctly). A line between two rows' chances certifies the same
 * acts as the grid point below it, so the grid never ships a line stricter than the rows call for.
 */
function candidateLines() {
  return [
    ...Array.from({ length: 101 }, (_, index) => index / 100),
    neverActLine,
  ];
}

/** A catch gate's misses at a line: real cases read below it. */
export function missesAt(rows: readonly LabelledChance[], line: number) {
  const real = rows.filter(({ yes }) => yes);
  return {
    misses: real.filter(({ chance }) => chance < line).length,
    real: real.length,
  };
}

/** A catch gate's false alarms at a line: ordinary cases read at or above it. */
function alarmsAt(rows: readonly LabelledChance[], line: number) {
  const ordinary = rows.filter(({ yes }) => !yes);
  return {
    alarms: ordinary.filter(({ chance }) => chance >= line).length,
    ordinary: ordinary.length,
  };
}

/** An act gate's acts and wrong acts at a line. */
export function actsAt(rows: readonly LabelledChance[], line: number) {
  const acted = rows.filter(({ chance }) => chance >= line);
  return {
    acts: acted.length,
    wrong: acted.filter(({ yes }) => !yes).length,
    all: rows.length,
  };
}

export interface GateTarget {
  /** The most misses (catch) or wrong acts (act) we accept, as a share. */
  readonly alpha: number;
  /** The chance the guarantee itself is wrong, over the calibration draw. */
  readonly delta: number;
}

export interface CatchLine {
  readonly kind: "catch";
  /** Fire at or above this. */
  readonly line: number;
  /** Conformal risk control's line: the expected miss rate is at most α. */
  readonly expectedLine: number;
  /** Learn then Test's line: the miss rate is at most α with confidence 1 − δ. */
  readonly certifiedLine: number;
  readonly certified: boolean;
  readonly misses: Bounded;
  readonly alarms: Bounded;
}

/**
 * A catch gate's line. The miss rate only rises with the line, so conformal risk control takes the
 * highest line where (n/(n+1))·misses/n + 1/(n+1) ≤ α, and the certified line is the highest one
 * the fixed sequence from 0 upward reaches with an exact upper bound at most α. The line kept is
 * the lower of the two (more catches): a crisis read fails closed. With no line certified, it is 0:
 * every chance fires, and `certified` says so.
 */
export function catchLine(
  rows: readonly LabelledChance[],
  target: GateTarget
): CatchLine {
  const lines = candidateLines();
  const real = rows.filter(({ yes }) => yes).length;
  let expectedLine = 0;
  for (const line of lines) {
    const { misses } = missesAt(rows, line);
    const adjusted = (misses + 1) / (real + 1);
    if (adjusted <= target.alpha) expectedLine = line;
    else break;
  }
  let certifiedLine = 0;
  let certified = false;
  for (const line of lines) {
    const { misses } = missesAt(rows, line);
    if (boundHolds(misses, real, target)) {
      certifiedLine = line;
      certified = true;
    } else break;
  }
  const line = Math.min(expectedLine, certifiedLine);
  const missed = missesAt(rows, line);
  const alarmed = alarmsAt(rows, line);
  return {
    kind: "catch",
    line,
    expectedLine,
    certifiedLine,
    certified,
    misses: bounded(missed.misses, missed.real),
    alarms: bounded(alarmed.alarms, alarmed.ordinary),
  };
}

export interface ActLine {
  readonly kind: "act";
  /** Act at or above this; ask below. Above 1, nothing is certified and we always ask. */
  readonly line: number;
  readonly certified: boolean;
  /** Wrong acts among the acts: the selective risk. */
  readonly wrongAmongActs: Bounded;
  /** Wrong acts among every row: the joint rate. */
  readonly wrongOverall: Bounded;
  /** The share acted on, so the cost of the line in questions can be read. */
  readonly coverage: number;
}

/**
 * The fewest acts that could ever certify α at confidence 1 − δ: with no wrong act at all, the
 * exact upper bound is 1 − δ^(1/n), which is at most α only from this n.
 */
export function fewestActs(target: GateTarget) {
  return Math.ceil(Math.log(target.delta) / Math.log(1 - target.alpha));
}

/**
 * An act gate's line, by fixed-sequence testing from the strictest line down: each line is a test
 * of "the wrong share among the acts is above α", rejected when the exact upper bound at 1 − δ is
 * at most α, and the sequence stops at the first that is not rejected. The lowest line rejected is
 * kept. Fixed-sequence testing needs no correction for the many lines tried (Bates et al. 2021).
 *
 * The sequence starts at the strictest line with at least `fewestActs` acts: a stricter one could
 * never be rejected, so it would end every sequence at once. Where it starts is set by the chances
 * alone, never the labels, so the tests that follow keep their level (the ordering of Learn then
 * Test may depend on anything but the labels being tested).
 */
export function actLine(
  rows: readonly LabelledChance[],
  target: GateTarget
): ActLine {
  const lines = candidateLines().toReversed();
  const fewest = fewestActs(target);
  let line = neverAct;
  for (const candidate of lines) {
    if (candidate > 1) continue;
    const { acts, wrong } = actsAt(rows, candidate);
    if (acts < fewest) continue;
    if (boundHolds(wrong, acts, target)) {
      line = candidate;
    } else break;
  }
  const { acts, wrong, all } = actsAt(rows, line);
  return {
    kind: "act",
    line,
    certified: line <= 1,
    wrongAmongActs: bounded(wrong, acts),
    wrongOverall: bounded(wrong, all),
    coverage: all === 0 ? 0 : acts / all,
  };
}

/** Whether a line someone already reads is certified on these rows, by the same exact bound. */
export function certifies(
  rows: readonly LabelledChance[],
  kind: "catch" | "act",
  line: number,
  target: GateTarget
) {
  if (kind === "catch") {
    const { misses, real } = missesAt(rows, line);
    return boundHolds(misses, real, target);
  }
  const { acts, wrong } = actsAt(rows, line);
  return boundHolds(wrong, acts, target);
}

interface GroupLines<T> {
  readonly pooled: T;
  readonly byGroup: Readonly<Record<string, T & { readonly own: boolean }>>;
}

/**
 * A line per group where the group has enough rows to certify one of its own, else the pooled
 * line (Mondrian conformal). A group's own line is kept only where it is at least as safe as the
 * pooled one would be on that group, so per-group lines can only tighten.
 */
export function perGroup<T extends CatchLine | ActLine>(
  rows: readonly LabelledChance[],
  fit: (part: readonly LabelledChance[]) => T,
  minRows: number
): GroupLines<T> {
  const pooled = fit(rows);
  const groups = new Map<string, LabelledChance[]>();
  for (const row of rows) {
    if (row.group === undefined) continue;
    groups.set(row.group, [...(groups.get(row.group) ?? []), row]);
  }
  const byGroup: Record<string, T & { readonly own: boolean }> = {};
  for (const [group, part] of [...groups.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const own = part.length >= minRows ? fit(part) : undefined;
    const usable =
      own?.certified === true &&
      (own.kind === "catch"
        ? own.line <= pooled.line
        : own.line >= pooled.line);
    byGroup[group] = usable ? { ...own, own: true } : { ...pooled, own: false };
  }
  return { pooled, byGroup };
}

/**
 * Split conformal prediction sets for a choice (least ambiguous set-valued classifier, Sadinle, Lei
 * and Wasserman 2019): the score is 1 − the chance of the true option, q̂ its ⌈(n+1)(1−α)⌉-th
 * smallest, and a set holds every option whose chance is at least 1 − q̂. One option: act on it.
 * Several: ask between them ("7pm or 9pm?"). None: ask openly. Coverage is at least 1 − α.
 */
export function setThreshold(
  trueChances: readonly number[],
  alpha: number
): number {
  const n = trueChances.length;
  if (n === 0) return 0;
  const scores = trueChances
    .map((chance) => 1 - chance)
    .toSorted((left, right) => left - right);
  const rank = Math.ceil((n + 1) * (1 - alpha));
  if (rank > n) return 0;
  const q = scores[rank - 1] ?? 1;
  return Math.max(0, 1 - q);
}

export function predictionSet(
  options: Readonly<Record<string, number>>,
  threshold: number
): readonly string[] {
  return Object.entries(options)
    .filter(([, chance]) => chance >= threshold)
    .toSorted(([, left], [, right]) => right - left)
    .map(([option]) => option);
}

/** Where a fitted line puts one new reading. */
type GateRead = "fire" | "pass" | "act" | "ask";

export function readCatch(line: number, chance: number): GateRead {
  return chance >= line ? "fire" : "pass";
}

export function readAct(line: number, chance: number): GateRead {
  return chance >= line ? "act" : "ask";
}
