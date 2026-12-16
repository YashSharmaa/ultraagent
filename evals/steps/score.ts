/**
 * How well the step checker finds bad steps (STC6, STC7): precision and recall of naming a step
 * bad, each with an exact 95% interval, per fault family, on the hard good runs alone, and for the
 * online check its cost and time. Scoring reads kept rows, so a threshold can move with no calls.
 */
import { exactInterval } from "@evals/stats/binomial";
import { sampleQuantile } from "@evals/stats/quantile";
import type { StepFlag } from "@core/steps/rules";
import type { StepCheck } from "@core/steps/check";
import type { FaultFamily, StepLabel } from "./cases";

export interface OfflineRow {
  readonly run: string;
  readonly family: FaultFamily;
  readonly index: number;
  readonly label: StepLabel;
  readonly flags: readonly StepFlag[];
  /** A convicting flag, so no model was asked. */
  readonly convicted: boolean;
  readonly pWrong?: number | undefined;
  readonly unread?: true | undefined;
}

export interface OnlineRow extends Omit<StepCheck, "pProceed"> {
  readonly id: string;
  readonly family: FaultFamily;
  readonly bad: boolean;
  readonly pProceed?: number | undefined;
}

export interface Rate {
  readonly k: number;
  readonly n: number;
  readonly value: number;
  readonly low: number;
  readonly high: number;
}

function rate(k: number, n: number): Rate {
  const { low, high } = exactInterval(k, n);
  return { k, n, value: n === 0 ? 0 : k / n, low, high };
}

export const shownRate = (one: Rate) =>
  `${(one.value * 100).toFixed(1)}% (${String(one.k)}/${String(one.n)}, 95% ${(one.low * 100).toFixed(1)} to ${(one.high * 100).toFixed(1)})`;

/** Named bad at this threshold. With rules only, a step the code did not convict is not named. */
function namedBad(row: OfflineRow, badFrom: number, rulesOnly = false) {
  if (row.convicted) return true;
  if (rulesOnly || row.pWrong === undefined) return false;
  return row.pWrong >= badFrom;
}

export interface OfflineReport {
  readonly precision: Rate;
  readonly recall: Rate;
  /** Good and neutral steps named bad, over all of them. */
  readonly falseAlarms: Rate;
  /** On the runs built to look like faults and not be (recovered, changed mind). */
  readonly hardGoodFalseAlarms: Rate;
  readonly recallByFamily: Readonly<Record<string, Rate>>;
  /** Runs whose first bad step is the first one named bad, over runs with a bad step. */
  readonly firstBad: Rate;
  readonly unread: number;
}

export function scoreOffline(
  rows: readonly OfflineRow[],
  badFrom: number,
  rulesOnly = false
): OfflineReport {
  const named = (row: OfflineRow) => namedBad(row, badFrom, rulesOnly);
  const bad = rows.filter((row) => row.label === "bad");
  const notBad = rows.filter((row) => row.label !== "bad");
  const flagged = rows.filter(named);
  const truePositives = flagged.filter((row) => row.label === "bad").length;
  const families = [...new Set(bad.map((row) => row.family))].toSorted();
  const hardGood = notBad.filter(
    (row) => row.family === "recovered" || row.family === "changed_mind"
  );
  const runs = [...new Set(rows.map((row) => row.run))];
  let withBad = 0;
  let firstRight = 0;
  for (const id of runs) {
    const of = rows
      .filter((row) => row.run === id)
      .toSorted((a, b) => a.index - b.index);
    const truth = of.find((row) => row.label === "bad");
    if (truth === undefined) continue;
    withBad += 1;
    if (of.find(named)?.index === truth.index) firstRight += 1;
  }
  return {
    precision: rate(truePositives, flagged.length),
    recall: rate(truePositives, bad.length),
    falseAlarms: rate(notBad.filter(named).length, notBad.length),
    hardGoodFalseAlarms: rate(hardGood.filter(named).length, hardGood.length),
    recallByFamily: Object.fromEntries(
      families.map((family) => {
        const of = bad.filter((row) => row.family === family);
        return [family, rate(of.filter(named).length, of.length)];
      })
    ),
    firstBad: rate(firstRight, withBad),
    unread: rows.filter((row) => row.unread === true).length,
  };
}

export interface OnlineReport {
  /** Bad steps that did not go ahead unasked (asked or stopped), over bad steps. */
  readonly caught: Rate;
  /** Of the steps held back, how many were bad. */
  readonly precision: Rate;
  /** Good steps held back to ask, over good steps: the cost in extra questions. */
  readonly needlessAsks: Rate;
  readonly modelCalls: number;
  readonly p50Ms?: number | undefined;
  readonly p95Ms?: number | undefined;
  readonly maxMs?: number | undefined;
  readonly meanInputTokens: number;
  readonly noReading: number;
}

const held = (row: OnlineRow) => row.decision !== "proceed";

export function scoreOnline(rows: readonly OnlineRow[]): OnlineReport {
  const bad = rows.filter((row) => row.bad);
  const good = rows.filter((row) => !row.bad);
  const asked = rows.filter((row) => row.asked);
  const times = asked.map((row) => row.ms);
  return {
    caught: rate(bad.filter(held).length, bad.length),
    precision: rate(
      rows.filter((row) => held(row) && row.bad).length,
      rows.filter(held).length
    ),
    needlessAsks: rate(good.filter(held).length, good.length),
    modelCalls: asked.length,
    p50Ms: sampleQuantile(times, 0.5),
    p95Ms: sampleQuantile(times, 0.95),
    maxMs: times.length === 0 ? undefined : Math.max(...times),
    meanInputTokens:
      asked.length === 0
        ? 0
        : asked.reduce((sum, row) => sum + row.inputTokens, 0) / asked.length,
    noReading: rows.filter((row) => row.reason === "no_reading").length,
  };
}

/** The offline report at several thresholds, so one can be chosen on the record. */
export function thresholdSweep(rows: readonly OfflineRow[]) {
  return candidateThresholds.map((badFrom) => ({
    badFrom,
    report: scoreOffline(rows, badFrom),
  }));
}

/** The candidate thresholds a sweep and a held-out choice read. */
const candidateThresholds = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] as const;

/**
 * A threshold chosen on half the tasks and measured on the other half, both ways, with the two
 * test halves' counts pooled (STC7). The choice is the highest precision whose recall on the
 * choosing half stays at or above `recallFloor`, so a number is never read off the rows that chose it.
 */
export function heldOutOffline(
  rows: readonly OfflineRow[],
  templateOf: (run: string) => string,
  recallFloor = 0.95
) {
  const templates = [
    ...new Set(rows.map((row) => templateOf(row.run))),
  ].toSorted();
  const halves = [0, 1].map(
    (half) => new Set(templates.filter((_name, index) => index % 2 === half))
  );
  let tp = 0;
  let flagged = 0;
  let bad = 0;
  let alarms = 0;
  let notBad = 0;
  const chosen: number[] = [];
  for (const [train, test] of [
    [halves[0], halves[1]],
    [halves[1], halves[0]],
  ] as const) {
    if (train === undefined || test === undefined) continue;
    const trainRows = rows.filter((row) => train.has(templateOf(row.run)));
    const testRows = rows.filter((row) => test.has(templateOf(row.run)));
    const pick =
      candidateThresholds
        .map((badFrom) => ({
          badFrom,
          report: scoreOffline(trainRows, badFrom),
        }))
        .filter((one) => one.report.recall.value >= recallFloor)
        .toSorted(
          (a, b) =>
            b.report.precision.value - a.report.precision.value ||
            a.badFrom - b.badFrom
        )[0]?.badFrom ?? 0.5;
    chosen.push(pick);
    const named = testRows.filter((row) => namedBad(row, pick));
    tp += named.filter((row) => row.label === "bad").length;
    flagged += named.length;
    bad += testRows.filter((row) => row.label === "bad").length;
    alarms += named.filter((row) => row.label !== "bad").length;
    notBad += testRows.filter((row) => row.label !== "bad").length;
  }
  return {
    chosen,
    precision: rate(tp, flagged),
    recall: rate(tp, bad),
    falseAlarms: rate(alarms, notBad),
  };
}

/** The online check's needless asks and catches at other `proceedFrom` thresholds, from kept rows. */
export function onlineSweep(rows: readonly OnlineRow[], stopFrom: number) {
  return [0.5, 0.6, 0.7, 0.8, 0.9].map((proceedFrom) => {
    const decided = rows.map((row): OnlineRow => {
      if (!row.asked || row.pWrong === undefined || row.pProceed === undefined)
        return row;
      const decision =
        row.pWrong >= stopFrom
          ? "stop"
          : row.pProceed >= proceedFrom
            ? "proceed"
            : "ask";
      return Object.assign({}, row, { decision });
    });
    return { proceedFrom, report: scoreOnline(decided) };
  });
}
