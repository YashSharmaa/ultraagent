/**
 * One series over two lanes (`--continue`, decision BOC3), declared before the first lane ran, as
 * tests 4 and 7 are over two $1.00 lanes: the first lane's runs are read first by today's keys,
 * count against the same `--n`, and the second lane numbers on from them. Only the same tests:
 * a file of another plan cannot be continued, since older series are not pooled (ES2).
 */
import { describe, expect, it } from "vitest";
import { scoreTest10, scoreTest4 } from "../acceptance-keys";
import type { Scored, Transcript } from "../acceptance-keys";
import { continueSeries } from "../acceptance-report";

const empty: Transcript = { askedAt: 0, bubbles: [], files: [], facts: {} };
const scorers = new Map<string, (transcript: Transcript) => Scored>([
  ["test4", scoreTest4],
  ["test10", scoreTest10],
]);
const extras = new Map([["test7", ["deletion"]]]);
const sample = (test: string, run: number, transcript = empty) => ({
  test,
  run,
  // As stored by an older key: 7 of 7, whatever today's says.
  scored: { points: [], found: 7, of: 7, passed: true },
  transcript,
});

describe("continuing a series (BOC3)", () => {
  it("reads the first lane by today's keys and counts what it measured", () => {
    const said: Transcript = {
      ...empty,
      facts: {
        setupReply:
          "Every weekday at 9 I'll send the USD to INR rate if it moved more than 0.5%. Stretch reminder in 2 minutes.",
      },
    };
    const series = continueSeries({
      file: "a.json",
      samples: [
        sample("test10", 1, said),
        { ...sample("test10", 2), unmeasured: "harness" as const },
      ],
      cap: 15,
      runs: 15,
      tests: ["test10"],
      extras,
      scorers,
    });
    // Today's key gives the stored "7 of 7" a 3 of 6 miss (said back, the 0.5%, no false claim;
    // nothing stored, nothing fired): rescored, and counted as changed.
    expect(series.samples[0]?.scored).toMatchObject({
      found: 3,
      of: 6,
      passed: false,
    });
    expect(series.changed).toBe(2);
    expect(series.measured.get("test10")).toBe(1);
    // Each run's outcome, measured as its run was.
    expect(series.outcomes).toEqual([
      { test: "test10", run: 1, measured: true, passed: false },
      { test: "test10", run: 2, measured: false, passed: false },
    ]);
  });

  it("keeps a run that never reached its key as it was stored", () => {
    const threw = {
      ...sample("test4", 1),
      scored: {
        points: [{ name: "the scenario ran: the server went", met: false }],
        found: 0,
        of: 1,
        passed: false,
      },
      error: "the server went",
    };
    const series = continueSeries({
      file: "a.json",
      samples: [threw],
      cap: 15,
      runs: 15,
      tests: ["test4"],
      extras,
      scorers,
    });
    expect(series.samples[0]?.scored).toBe(threw.scored);
    expect(series.changed).toBe(0);
  });

  it("refuses a file of other tests, a test it has no run of, or another --n", () => {
    const base = {
      file: "a.json",
      cap: 15,
      runs: 15,
      extras,
      scorers,
    };
    expect(() =>
      continueSeries({
        ...base,
        samples: [sample("test4", 1), sample("test5", 1)],
        tests: ["test4"],
      })
    ).toThrow(/holds test5/u);
    expect(() =>
      continueSeries({
        ...base,
        samples: [sample("test4", 1)],
        tests: ["test4", "test10"],
      })
    ).toThrow(/no run of test10/u);
    expect(() =>
      continueSeries({
        ...base,
        cap: 12,
        samples: [sample("test4", 1)],
        tests: ["test4"],
      })
    ).toThrow(/--n 12, not 15/u);
    // An extra rides in its parent's file: deletion with test 7 is the same series.
    expect(
      continueSeries({
        ...base,
        samples: [sample("test7", 1), sample("deletion", 1)],
        tests: ["test7"],
      }).samples
    ).toHaveLength(2);
  });
});
