/**
 * The replay's queue is interleaved and sequential (ES-SEQUENTIAL; evaluation-science ES2, as its
 * review amends it). The fakes are the plan's own proof: a scenario stub with a known pass rate and
 * no model, through the same queue and the same workers, 10,000 series at 60% and at 90%, must call
 * the 60% test reliable 0.078 ± 0.010 of the time and the 90% test unreliable 0.056 ± 0.010 (the
 * binomial standard error at 10,000 series is about 0.27 points). Each series' verdict is also
 * checked against Wald's test read on its own outcomes in run order, so the queue cannot drift from
 * the rule.
 */
import { describe, expect, it } from "vitest";
import { sprtCharacteristic, sprtRead } from "../../../evals/stats/sprt";
import {
  drainQueue,
  perTestPlan,
  readTest,
  sequentialQueue,
} from "../acceptance-queue";
import type { RunOutcome } from "../acceptance-queue";

/** A seeded generator (mulberry32), so a failing series can be replayed. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Run every series through the real queue and workers, with a stub that passes at `rate`. */
async function simulate(input: {
  readonly rate: number;
  readonly series: number;
  readonly testsPerQueue: number;
  readonly workers: number;
  readonly seed: number;
}) {
  const random = seeded(input.seed);
  const verdicts = { reliable: 0, unreliable: 0, undecided: 0 };
  let runs = 0;
  let mismatches = 0;
  for (let done = 0; done < input.series; done += input.testsPerQueue) {
    const tests = Array.from(
      { length: Math.min(input.testsPerQueue, input.series - done) },
      (_, index) => `t${String(index)}`
    );
    const queue = sequentialQueue({ tests });
    // oxlint-disable-next-line eslint/no-await-in-loop -- One queue at a time, as one replay runs.
    await drainQueue({
      queue,
      workers: input.workers,
      run: async (next) => {
        // A scenario takes some time, so workers overlap and runs finish out of order.
        await Promise.resolve();
        runs += 1;
        return [
          {
            test: next.test,
            run: next.run,
            measured: true,
            passed: random() < input.rate,
          },
        ];
      },
    });
    for (const reading of queue.readings()) {
      verdicts[reading.verdict] += 1;
      const own = queue
        .outcomes()
        .filter((outcome) => outcome.test === reading.test)
        .toSorted((a, b) => a.run - b.run)
        .map((outcome) => outcome.passed);
      const wald = sprtRead(perTestPlan, own);
      const expected =
        wald.verdict === "reject"
          ? "reliable"
          : wald.verdict === "accept"
            ? "unreliable"
            : "undecided";
      if (expected !== reading.verdict || wald.items !== reading.read) {
        mismatches += 1;
      }
    }
  }
  return {
    reliable: verdicts.reliable / input.series,
    unreliable: verdicts.unreliable / input.series,
    undecided: verdicts.undecided / input.series,
    meanRuns: runs / input.series,
    mismatches,
  };
}

/** `count` measured passes of a test, numbered from `from`. */
const passes = (test: string, count: number, from = 1): RunOutcome[] =>
  Array.from({ length: count }, (_, index) => ({
    test,
    run: from + index,
    measured: true,
    passed: true,
  }));

describe("ES-SEQUENTIAL's fakes: 10,000 series through the queue", () => {
  it("calls a 60% test reliable 0.078 ± 0.010 of the time, and a 90% test unreliable 0.056 ± 0.010", async () => {
    const atSixty = await simulate({
      rate: 0.6,
      series: 10_000,
      testsPerQueue: 11,
      workers: 5,
      seed: 6,
    });
    const atNinety = await simulate({
      rate: 0.9,
      series: 10_000,
      testsPerQueue: 11,
      workers: 5,
      seed: 9,
    });
    expect(Math.abs(atSixty.reliable - 0.078)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(atNinety.unreliable - 0.056)).toBeLessThanOrEqual(0.01);
    // The exact characteristic beside it: 0.078 and 0.056, 6.89 and 8.53 runs a test.
    expect(sprtCharacteristic(perTestPlan, 0.6).reject).toBeCloseTo(0.078, 3);
    expect(sprtCharacteristic(perTestPlan, 0.9).accept).toBeCloseTo(0.056, 3);
    expect(atSixty.meanRuns).toBeCloseTo(6.89, 0);
    expect(atNinety.meanRuns).toBeCloseTo(8.53, 0);
    // Every verdict is Wald's own on the series, read in run order: the queue adds nothing.
    expect(atSixty.mismatches).toBe(0);
    expect(atNinety.mismatches).toBe(0);
  }, 60_000);
});

describe("the queue", () => {
  it("interleaves: run r of every test goes out before run r + 1 of any", () => {
    const queue = sequentialQueue({ tests: ["a", "b", "c"] });
    const order: string[] = [];
    for (let step = 0; step < 6; step += 1) {
      const next = queue.take();
      if (!next) break;
      order.push(`${next.test}${String(next.run)}`);
      queue.settle([{ ...next, measured: true, passed: true }]);
    }
    expect(order).toEqual(["a1", "b1", "c1", "a2", "b2", "c2"]);
  });

  it("keeps one run of a test in flight at a time unless told otherwise", () => {
    const queue = sequentialQueue({ tests: ["test1"] });
    expect(queue.take()).toEqual({ test: "test1", run: 1 });
    expect(queue.take()).toBeUndefined();
    expect(queue.done()).toBe(false);
    const wider = sequentialQueue({ tests: ["test1"], inFlightPerTest: 3 });
    expect([wider.take(), wider.take(), wider.take(), wider.take()]).toEqual([
      { test: "test1", run: 1 },
      { test: "test1", run: 2 },
      { test: "test1", run: 3 },
      undefined,
    ]);
  });

  it("lets a decided test leave: 2 misses in a row end it, 6 passes in a row end it", () => {
    const queue = sequentialQueue({ tests: ["bad", "good"] });
    for (let step = 0; step < 40; step += 1) {
      const next = queue.take();
      if (!next) break;
      queue.settle([{ ...next, measured: true, passed: next.test === "good" }]);
    }
    expect(queue.done()).toBe(true);
    expect(queue.readings()).toEqual([
      {
        test: "bad",
        verdict: "unreliable",
        read: 2,
        passed: 0,
        afterVerdict: 0,
      },
      {
        test: "good",
        verdict: "reliable",
        read: 6,
        passed: 6,
        afterVerdict: 0,
      },
    ]);
  });

  it("stops at the cap of measured runs, undecided", () => {
    // Three passes then a miss, over and over, sits between the two lines for good: the ratio
    // swings between -0.51 and 1.22 and never reaches ±2.197.
    const queue = sequentialQueue({ tests: ["mid"] });
    let count = 0;
    for (let next = queue.take(); next; next = queue.take()) {
      count += 1;
      queue.settle([{ ...next, measured: true, passed: count % 4 !== 0 }]);
    }
    expect(count).toBe(perTestPlan.cap);
    expect(queue.readings()[0]).toMatchObject({
      verdict: "undecided",
      read: perTestPlan.cap,
    });
  });

  it("does not count an unmeasured run, and takes at most a fifth more runs for them", () => {
    const queue = sequentialQueue({ tests: ["flaky"] });
    let count = 0;
    for (let next = queue.take(); next; next = queue.take()) {
      count += 1;
      queue.settle([{ ...next, measured: false, passed: false }]);
    }
    expect(count).toBe(perTestPlan.cap + Math.ceil(perTestPlan.cap / 5));
    expect(queue.readings()[0]).toMatchObject({
      verdict: "undecided",
      read: 0,
    });
  });

  it("keeps a parent in the queue while an extra it carries is undecided, and fills a run the extra missed", () => {
    const queue = sequentialQueue({
      tests: ["test2"],
      extras: new Map([["test2", ["test9"]]]),
    });
    const settled: RunOutcome[][] = [];
    for (let next = queue.take(); next; next = queue.take()) {
      // Test 2 always passes; test 9 never comes on run 1, then alternates pass and miss.
      const own = { ...next, measured: true, passed: true };
      const extra =
        next.run === 1
          ? []
          : [
              {
                test: "test9",
                run: next.run,
                measured: true,
                passed: next.run % 2 === 0,
              },
            ];
      settled.push([own, ...extra]);
      queue.settle([own, ...extra]);
    }
    const [parent, rider] = queue.readings();
    expect(parent).toMatchObject({ test: "test2", verdict: "reliable" });
    // The parent was decided at 6, and still ran while its extra had not decided.
    expect(settled.length).toBeGreaterThan(6);
    expect(rider?.test).toBe("test9");
    expect(rider?.verdict).not.toBe("reliable");
    // Run 1's missing extra is unmeasured, so run 2's onward are still read.
    expect(readTest("test9", queue.outcomes()).read).toBeGreaterThan(0);
  });

  it("reads runs in their numbered order, waiting for a run that has not come back", () => {
    const outcomes: RunOutcome[] = [
      { test: "t", run: 2, measured: true, passed: false },
      { test: "t", run: 3, measured: true, passed: false },
    ];
    // Runs 2 and 3 missed, but run 1 is still out: nothing is read yet.
    expect(readTest("t", outcomes)).toMatchObject({
      verdict: "undecided",
      read: 0,
    });
    outcomes.push({ test: "t", run: 1, measured: true, passed: true });
    expect(readTest("t", outcomes)).toMatchObject({
      verdict: "unreliable",
      read: 3,
    });
  });

  describe("a series continued over a second lane (--continue, decision BOC3)", () => {
    it("numbers on from the first lane's runs and reads both lanes as one series", () => {
      const queue = sequentialQueue({
        tests: ["test4"],
        prior: passes("test4", 4),
      });
      // Four passes are already in: two more make six in a row, across the two lanes.
      expect(queue.take()).toEqual({ test: "test4", run: 5 });
      queue.settle([{ test: "test4", run: 5, measured: true, passed: true }]);
      expect(queue.take()).toEqual({ test: "test4", run: 6 });
      queue.settle([{ test: "test4", run: 6, measured: true, passed: true }]);
      expect(queue.take()).toBeUndefined();
      expect(queue.done()).toBe(true);
      expect(queue.readings()[0]).toEqual({
        test: "test4",
        verdict: "reliable",
        read: 6,
        passed: 6,
        afterVerdict: 0,
      });
    });

    it("counts the first lane's measured runs against the cap, and its unmeasured ones against the fifth more", () => {
      // Pass, pass, pass, miss, over and over never decides: 14 of them leave room for one.
      const wavering = Array.from({ length: 14 }, (_, index) => ({
        test: "test7",
        run: index + 1,
        measured: true,
        passed: (index + 1) % 4 !== 0,
      }));
      const queue = sequentialQueue({ tests: ["test7"], prior: wavering });
      expect(queue.take()).toEqual({ test: "test7", run: 15 });
      queue.settle([{ test: "test7", run: 15, measured: true, passed: true }]);
      expect(queue.take()).toBeUndefined();
      expect(queue.readings()[0]).toMatchObject({
        verdict: "undecided",
        read: 15,
      });
      // Eighteen runs dispatched in all is the most, however many were unmeasured.
      const unmeasured = Array.from({ length: 18 }, (_, index) => ({
        test: "test7",
        run: index + 1,
        measured: false,
        passed: false,
      }));
      expect(
        sequentialQueue({ tests: ["test7"], prior: unmeasured }).take()
      ).toBeUndefined();
    });

    it("takes nothing for a test the first lane already decided", () => {
      const queue = sequentialQueue({
        tests: ["test5"],
        prior: [
          { test: "test5", run: 1, measured: true, passed: false },
          { test: "test5", run: 2, measured: true, passed: false },
        ],
      });
      expect(queue.take()).toBeUndefined();
      expect(queue.done()).toBe(true);
      expect(queue.readings()[0]).toMatchObject({ verdict: "unreliable" });
    });

    it("keeps a parent open for an extra the first lane left undecided", () => {
      const queue = sequentialQueue({
        tests: ["test7"],
        extras: new Map([["test7", ["deletion"]]]),
        prior: [
          ...passes("test7", 6),
          ...passes("deletion", 3),
          { test: "deletion", run: 4, measured: true, passed: false },
          ...passes("deletion", 2, 5),
        ],
      });
      expect(queue.readings()[0]).toMatchObject({ verdict: "reliable" });
      expect(queue.take()).toEqual({ test: "test7", run: 7 });
    });
  });

  it("stops starting runs when told the money is spent, and every worker ends", async () => {
    const queue = sequentialQueue({ tests: ["a", "b", "c"] });
    let started = 0;
    await drainQueue({
      queue,
      workers: 3,
      mayStart: () => started < 4,
      run: async (next) => {
        started += 1;
        await Promise.resolve();
        return [{ ...next, measured: true, passed: true }];
      },
    });
    expect(started).toBeLessThanOrEqual(6);
    expect(
      queue.readings().every(({ verdict }) => verdict === "undecided")
    ).toBe(true);
  });
});
