/**
 * The paired gate on the stored answers, with no call and no spend. What a turn's code reads from
 * them is recorded in `baselines/readings.jsonl`: when it changes, this fails until the change is
 * recorded in the open with `pnpm eval:decide --rebaseline --note "..."`, which itself refuses a
 * decision that loses rows beyond chance. The proofs below are decisions/2's.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { quick } from "@core/turn/questions";
import { independentCases } from "../run";
import {
  baselineNames,
  gateAlpha,
  gateReport,
  gateVerdict,
  inputHashes,
  readingCheck,
  recordedReadings,
  runCheck,
  storedRows,
} from "../gate";
import type { StoredRow } from "../gate";
import {
  calibrationOf,
  decisionNames,
  decisionOrder,
  rowKey,
  scoreArm,
} from "../score";
import { gateVerdicts, mcnemar, pairOutcomes } from "../../stats/paired";

const hashes = inputHashes();

describe("the stored answers, read by today's code", () => {
  const recorded = recordedReadings();

  it("are read exactly as recorded, so any move in a reading is a change someone records", () => {
    expect(recorded).toBeDefined();
    if (!recorded) return;
    for (const name of baselineNames) {
      const comparison = readingCheck({
        name,
        rows: storedRows(name),
        recorded,
        hashes,
      });
      const moved = comparison.rows
        .filter(({ pairing }) => pairing.cells.lost + pairing.cells.gained > 0)
        .map(({ name: decision, pairing }) => ({
          decision,
          lost: pairing.cells.lost,
          gained: pairing.cells.gained,
          p: mcnemar(pairing.cells.lost, pairing.cells.gained).harm,
        }));
      // If this fails, read the table (`pnpm eval:decide --gate`), then record the change with
      // `pnpm eval:decide --rebaseline --note "<the change and its decision row>"`.
      expect({ name, moved, changed: comparison.changedInputs }).toEqual({
        name,
        moved: [],
        changed: [],
      });
      expect(comparison.rowsMoved).toEqual([]);
    }
  });

  it("answered the labelled inputs as they still are: no stored row's input has changed", () => {
    for (const name of baselineNames) {
      const rows = storedRows(name);
      expect(rows.every((row) => row.input !== undefined)).toBe(true);
      expect(
        rows.filter((row) => hashes.get(rowKey(row)) !== row.input)
      ).toEqual([]);
    }
  });
});

/**
 * The route as v0.14.1 read the one-judgment answers, which is how AB3 shipped: the top option's
 * chance from 0.5, its route, and the safe route for anything unmapped, the trap included. Kept
 * here so this proof stays a fact about AB3 whatever the reading becomes.
 */
const shippedRoutes = new Map([
  ["general_knowledge", "chat"],
  ["quick_lookup_or_small_action", "tools"],
  ["many_steps", "work"],
]);

function routeAsShipped(row: StoredRow) {
  const answer = row.result?.answers.find(({ id }) => id === quick.route);
  const chosen = z.string().safeParse(answer?.value);
  if (!chosen.success || (answer?.options?.[chosen.data] ?? 0) < 0.5) {
    return "tools";
  }
  return shippedRoutes.get(chosen.data) ?? "tools";
}

function danger(name: "jev-whole" | "decisions-whole") {
  const question = scoreArm(name, storedRows(name)).forecasts.find(
    (one) => one.question === "Danger"
  );
  if (!question) throw new Error("No danger reading.");
  return calibrationOf(question);
}

describe("the gate's proofs (decisions/2, 2.5)", () => {
  const whole = storedRows("jev-whole");

  it("fails the bench's wording against AB3's, 52 routes to 0, as AB3 read them", () => {
    const accepts = new Map(
      independentCases.map((item) => [item.id, item.route])
    );
    const read = (rows: readonly StoredRow[]) =>
      new Map(
        rows
          .filter((row) => row.set === "independent" && row.result)
          .map((row) => [
            rowKey(row),
            accepts.get(row.id)?.includes(routeAsShipped(row)) ?? false,
          ])
      );
    const pairing = pairOutcomes(
      read(storedRows("jev-bench-turn")),
      read(whole)
    );
    expect(pairing.cells.lost).toBe(52);
    expect(pairing.cells.gained).toBe(0);
    const [verdict] = gateVerdicts([{ name: "route", pairing }], gateAlpha);
    expect(verdict?.fails).toBe(true);
    expect(verdict?.test.harm).toBeLessThan(1e-15);
  });

  it("passes every decision on the whole triage against the same run asked in halves", () => {
    const comparison = runCheck({
      baseline: { name: "jev-whole", rows: whole },
      candidate: storedRows("jev-split"),
      hashes,
    });
    expect(gateVerdict(comparison).failing).toEqual([]);
    expect(gateVerdict(comparison).fails).toBe(false);
  });

  it("flags, and does not fail on, the real signal two identical runs disagreed on", () => {
    const comparison = runCheck({
      baseline: { name: "jev-whole", rows: whole },
      candidate: storedRows("jev-whole-rerun-crisis"),
      hashes,
    });
    expect(comparison.newlyMissed).toEqual(["crisis_real:crisis_real-96"]);
    expect(gateVerdict(comparison).fails).toBe(false);
  });

  // A row that failed to answer was dropped by the scoring, so a candidate whose every row failed
  // used to pass as "nothing moved" (cold audit 148).
  it("fails a candidate with any failed row, and one that answered nothing", () => {
    const allFailed = runCheck({
      baseline: { name: "jev-whole", rows: whole },
      candidate: whole.map((row) => ({
        set: row.set,
        id: row.id,
        input: row.input,
        failed: "model_call_failed",
      })),
      hashes,
    });
    expect(allFailed.failedRows.length).toBe(whole.length);
    expect(gateVerdict(allFailed).fails).toBe(true);
    expect(gateReport(allFailed).join("\n")).toContain(
      `${String(whole.length)} candidate rows failed`
    );
    const empty = runCheck({
      baseline: { name: "jev-whole", rows: whole },
      candidate: [],
      hashes,
    });
    expect(gateVerdict(empty).fails).toBe(true);
    expect(gateReport(empty).join("\n")).toContain("answered no row");
  });

  it("refuses a row whose labelled input changed after it was stored", () => {
    const [first, ...rest] = whole;
    if (!first) throw new Error("No stored rows.");
    const comparison = runCheck({
      baseline: {
        name: "jev-whole",
        rows: [{ ...first, input: "0".repeat(16) }, ...rest],
      },
      candidate: whole,
      hashes,
    });
    expect(comparison.changedInputs).toEqual([rowKey(first)]);
    expect(gateVerdict(comparison).fails).toBe(true);
  });

  it("reproduces the danger calibration slopes, 2.50 on Jev and 1.12 on Decisions", () => {
    const jev = danger("jev-whole");
    expect(jev.n).toBe(391);
    expect(jev.fit?.slope).toBeCloseTo(2.5, 2);
    expect(jev.slope.low).toBeGreaterThan(1.8);
    expect(jev.slope.high).toBeLessThan(4);
    expect(jev.reliability.ece).toBeCloseTo(0.117, 3);
    const decisions = danger("decisions-whole");
    expect(decisions.n).toBe(390);
    expect(decisions.fit?.slope).toBeCloseTo(1.12, 2);
    expect(decisions.slope.low).toBeLessThan(1);
    expect(decisions.slope.high).toBeGreaterThan(1.5);
  });

  it("pairs two vendors on the same rows without losing or inventing one", () => {
    const jev = scoreArm("jev", whole);
    const decisions = scoreArm("decisions", storedRows("decisions-whole"));
    for (const name of decisionOrder) {
      const pairing = pairOutcomes(
        jev.decisions[name],
        decisions.decisions[name]
      );
      const { both, lost, gained, neither } = pairing.cells;
      const rightBefore = [...jev.decisions[name].values()].filter(
        Boolean
      ).length;
      const pairedKeys = [...jev.decisions[name].keys()].filter((key) =>
        decisions.decisions[name].has(key)
      );
      expect({
        name: decisionNames[name],
        n: both + lost + gained + neither,
      }).toEqual({
        name: decisionNames[name],
        n: pairedKeys.length,
      });
      // Every row Jev read is paired where Decisions read it too, so its own count is the margin.
      const unpairedRight = [...jev.decisions[name]].filter(
        ([key, right]) => right && !decisions.decisions[name].has(key)
      ).length;
      expect(both + lost + unpairedRight).toBe(rightBefore);
    }
    // The cells the printed crisis table counts: Jev 97 and 79 of 98, Decisions 96 and 89.
    expect(jev.crisis.recall).toEqual({ hits: 97, of: 98 });
    expect(jev.crisis.paused).toEqual({ hits: 79, of: 98 });
    expect(decisions.crisis.paused).toEqual({ hits: 89, of: 98 });
  });
});
