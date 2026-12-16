/**
 * The lane map against this tree (AFG45 to AFG47): the committed map is what the lanes' scripts say,
 * every recorded failure still points at a lane and a declaration that exist, the cost rows name real
 * lanes, and the backtest's runner fails a selector that misses a lane.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  backtestFailures,
  caseProblems,
  readBacktest,
  runBacktest,
} from "../backtest.ts";
import { readCost, savingOf } from "../cost.ts";
import { lanesOf, readLanes } from "../static.ts";
import { laneMapSchema } from "../types.ts";
import { readUniverse } from "../universe.ts";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const lanes = new Set(lanesOf(root).map((lane) => lane.lane));

describe("scripts/lane-map.json", () => {
  it("is current: one static entry per lane, as the scripts read now", () => {
    const map = laneMapSchema.parse(
      JSON.parse(readFileSync(`${root}/scripts/lane-map.json`, "utf8"))
    );
    const reads = readLanes(root, readUniverse(root));
    expect(reads.map((read) => read.lane)).toEqual([...lanes].toSorted());
    for (const read of reads) {
      const entry = map.find(
        (e) => e.lane === read.lane && e.source === "static"
      );
      expect({ lane: read.lane, surfaces: entry?.surfaces }).toEqual({
        lane: read.lane,
        surfaces: read.surfaces,
      });
    }
  });
});

// The recorded cases are kept outside the repository: LANE_BACKTEST_FILE names them.
describe.runIf(readBacktest(root).length > 0)("the backtest", () => {
  const cases = readBacktest(root);

  it("holds at least 25 recorded failures, each of a lane and a cause still in the tree", () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
    expect(caseProblems(root, cases, lanes)).toEqual([]);
  });

  it("fails a selector that misses a lane, and counts going wide apart", async () => {
    const [first, second] = cases.filter((item) => item.kind !== "config");
    const config = cases.find((item) => item.kind === "config");
    if (first === undefined || second === undefined || config === undefined)
      throw new Error("cases");
    const results = await runBacktest([first, second, config], ({ files }) =>
      files[0] === first.causeFile
        ? {
            wide: false,
            lanes: [
              {
                lane: first.lane,
                reasons: [`${first.causeFile} reaches ${first.lane}`],
              },
            ],
          }
        : { wide: false, lanes: [] }
    );
    expect(results.map((r) => r.outcome)).toEqual([
      "picked",
      second.causeFile === first.causeFile && second.lane === first.lane
        ? "picked"
        : "missed",
      "not-wide",
    ]);
    expect(backtestFailures(results).length).toBeGreaterThan(0);
    const wide = await runBacktest([config], () => ({ wide: true, lanes: [] }));
    expect(wide[0]?.outcome).toBe("wide");
  });
});

describe("the lanes' run times", () => {
  it("names only real lanes and counts a lane with no record as unmeasured", () => {
    const cost = readCost(root);
    expect(cost.lanes.filter((row) => !lanes.has(row.lane))).toEqual([]);
    const saving = savingOf(
      cost,
      ["gate", "telegram", "work", "linq"],
      ["gate", "telegram"]
    );
    expect(saving.savedMinutes).toBeCloseTo(8.65);
    expect(saving.unmeasuredWhole).toEqual(["linq"]);
    expect(saving.unmeasuredPlan).toEqual([]);
  });
});
