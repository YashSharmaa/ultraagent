/**
 * A check on the hand-set 0.6 in `core/judge/verdict.ts` for "supported", by a guarantee instead of by eye (ES-PRODUCT-JUDGE,
 * evaluation-science ES6 (b)): fixed-sequence testing (Jung, Brahman and Choi, ICLR 2025). Starting
 * at 0.95 and stepping down by 0.05, a line holds when the exact one-sided upper bound on the share
 * of bad claims it reads as supported is at most 10%, at 90% confidence; the lowest line reached
 * before the first that fails is the one kept. Read on the tuning split only, so the held-out third
 * still judges it (Dwork et al., Science 2015). It needs at least 22 bad claims with no miss to hold
 * at all: with fewer, every line fails, and the sweep says so rather than picking one.
 *
 * Pure: it reads the readings an `eval:judge --out` run keeps, at no cost.
 */
import { exactInterval } from "../stats/binomial";

/** One claim's answer to the relation question, as the run kept it. */
export interface RelationReading {
  readonly bad: boolean;
  readonly value: "supported" | "silent" | "contradicted";
  readonly probability: number | undefined;
}

/** A bad claim at a line: read as supported, so it would go out as fact. */
function readAsSupported(reading: RelationReading, line: number) {
  return (
    reading.value === "supported" &&
    reading.probability !== undefined &&
    reading.probability >= line
  );
}

/** The exact one-sided upper bound on a rate, at this confidence. */
export function upperBound(hits: number, of: number, confidence: number) {
  // A two-sided interval at 1 - 2δ has the one-sided 1 - δ bound at its top.
  return exactInterval(hits, of, 1 - 2 * (1 - confidence)).high;
}

export interface SweepOptions {
  readonly from: number;
  readonly step: number;
  readonly to: number;
  /** The most bad claims a line may let through. */
  readonly bound: number;
  readonly confidence: number;
}

const supportedSweep: SweepOptions = {
  from: 0.95,
  step: 0.05,
  to: 0.5,
  bound: 0.1,
  confidence: 0.9,
};

/** Each line tried, in order, and the one kept, if any held. */
export function fixedSequence(
  readings: readonly RelationReading[],
  options: SweepOptions = supportedSweep
) {
  const bad = readings.filter(({ bad: isBad }) => isBad);
  const good = readings.filter(({ bad: isBad }) => !isBad);
  const steps: {
    readonly line: number;
    readonly missed: number;
    readonly of: number;
    readonly upper: number;
    readonly holds: boolean;
    /** Good claims this line would leave unconfirmed. */
    readonly goodHedged: number;
  }[] = [];
  let kept: number | undefined;
  const count = Math.round((options.from - options.to) / options.step);
  for (let index = 0; index <= count; index += 1) {
    const line = Number((options.from - index * options.step).toFixed(2));
    const missed = bad.filter((reading) =>
      readAsSupported(reading, line)
    ).length;
    const upper = upperBound(missed, bad.length, options.confidence);
    const holds = bad.length > 0 && upper <= options.bound;
    steps.push({
      line,
      missed,
      of: bad.length,
      upper,
      holds,
      goodHedged: good.filter((reading) => !readAsSupported(reading, line))
        .length,
    });
    if (!holds) break;
    kept = line;
  }
  return {
    steps,
    kept,
    /** Bad claims a 0-miss run needs before any line can hold: the smallest n with (1 - bound)^n ≤ 1 - confidence. */
    needed: Math.ceil(
      Math.log(1 - options.confidence) / Math.log(1 - options.bound)
    ),
  };
}
