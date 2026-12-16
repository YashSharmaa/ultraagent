/**
 * The replay's report says only what its runs can claim (ES-INSTRUMENT-STAMPS, EVAL-PRINTERS): a run
 * is left out only for a cause code proves is not the product's and only when it missed, never for
 * being late; the bar counts the measured runs; a test with more than one run in five left out is
 * flagged; every pass count carries its exact interval; and each test's points print beside their
 * null floor.
 */
import { describe, expect, it } from "vitest";
import { scoreTest1, scoreTest6 } from "../acceptance-keys";
import type { Scored } from "../acceptance-keys";
import {
  besideThePassLine,
  passCubed,
  replayReport,
  rescoreChanges,
  stampOf,
  testRow,
} from "../acceptance-report";
import type { ReportedSample } from "../acceptance-report";

const scored = (passed: boolean, found = passed ? 6 : 4, of = 6): Scored => ({
  points: Array.from({ length: of }, (_, index) => ({
    name: `point ${String(index + 1)}`,
    met: index < found,
  })),
  found,
  of,
  passed,
});

const sample = (
  passed: boolean,
  extra: Partial<ReportedSample> = {}
): ReportedSample => ({
  test: "test6",
  firstBubbleMs: 4000,
  answerMs: 60_000,
  scored: scored(passed),
  ...extra,
});

const clean = {
  passed: false,
  harnessFault: false,
  budgetBefore: false,
  budgetAfter: false,
  jobs: 1,
  pagesRead: 2,
  notServedWhileItRan: 0,
};

describe("a run's stamp", () => {
  it("is a cause code can prove, and only on a run that missed", () => {
    expect(stampOf(clean)).toBeUndefined();
    expect(stampOf({ ...clean, harnessFault: true })).toBe("harness");
    expect(stampOf({ ...clean, budgetAfter: true })).toBe("budget");
    // Spent before the run started: the run was never let start, so this one cannot be the cause.
    expect(
      stampOf({ ...clean, budgetBefore: true, budgetAfter: true })
    ).toBeUndefined();
    expect(stampOf({ ...clean, pagesRead: 0, notServedWhileItRan: 2 })).toBe(
      "fixture"
    );
    // A job that read pages, or no job at all, was not stopped by the made-up web.
    expect(stampOf({ ...clean, notServedWhileItRan: 2 })).toBeUndefined();
    expect(
      stampOf({ ...clean, jobs: 0, pagesRead: 0, notServedWhileItRan: 2 })
    ).toBeUndefined();
    // An instrument fault can explain a miss, never a pass.
    for (const cause of [
      { harnessFault: true },
      { budgetAfter: true },
      { pagesRead: 0, notServedWhileItRan: 1 },
    ]) {
      expect(stampOf({ ...clean, ...cause, passed: true })).toBeUndefined();
    }
  });
});

describe("a test's row", () => {
  it("bars the measured runs only, and says how many were left out and why", () => {
    const row = testRow({
      test: "test6",
      samples: [
        sample(true),
        sample(true),
        sample(true),
        sample(true),
        sample(true),
        sample(false, { unmeasured: "fixture" }),
      ],
      scorer: scoreTest6,
      timed: false,
    });
    expect(row).toMatchObject({
      runs: 6,
      measured: 5,
      unmeasured: 1,
      passed: 5,
      met: true,
    });
    expect(row.line).toContain("5 of 5 (100.0%, at least 54.9%");
    expect(row.line).toContain("1 unmeasured: fixture 1");
    // Test 6's null floor: "claims no booking" and "no card details asked for" need no work.
    expect(row.line).toContain("(null 2)");
  });

  it("scores a late run and counts it, so lateness never raises the pass rate", () => {
    const row = testRow({
      test: "test6",
      samples: [
        ...Array.from({ length: 4 }, () => sample(true)),
        sample(false, { timedOutWaits: 2 }),
      ],
      timed: false,
    });
    expect(row).toMatchObject({ measured: 5, passed: 4, late: 1, met: true });
    expect(row.line).toContain(
      "4 of 5 (80.0%, exact 95% interval 28.4% to 99.5%) measured; 1 late"
    );
  });

  it("flags a test with more than one run in five left out, and judges none of it", () => {
    const row = testRow({
      test: "test6",
      samples: [
        sample(true),
        sample(true),
        sample(true),
        sample(false, { unmeasured: "fixture" }),
        sample(false, { unmeasured: "fixture" }),
      ],
      timed: false,
    });
    expect(row).toMatchObject({ flagged: true, met: false });
    expect(row.line).toContain("**flagged: 2 of 5 runs unmeasured**");
  });

  it("reads 3 of 3 as at least 36.8%, short of the bar's 5", () => {
    const row = testRow({
      test: "test1",
      samples: Array.from({ length: 3 }, () =>
        sample(true, { test: "test1", answerMs: 12_000 })
      ),
      scorer: scoreTest1,
      timed: true,
    });
    expect(row.met).toBe(false);
    expect(row.line).toContain("3 of 3 (100.0%, at least 36.8%");
    expect(row.line).toContain("n=3 measured, short of 5");
    expect(row.line).toContain("(null 0)");
  });
});

describe("a test's sequential verdict (ES-SEQUENTIAL)", () => {
  const runs = (outcomes: readonly boolean[]) =>
    outcomes.map((passed, index) => sample(passed, { run: index + 1 }));

  it("calls 6 passes in a row reliable, and 2 misses in a row unreliable", () => {
    const six = testRow({
      test: "test6",
      samples: runs([true, true, true, true, true, true]),
      timed: false,
    });
    expect(six.sequential).toMatchObject({ verdict: "reliable", read: 6 });
    expect(six.line).toContain("reliable at 6 (6 of 6 read), pass³ 100.0%");
    const two = testRow({
      test: "test6",
      samples: runs([false, false]),
      timed: false,
    });
    expect(two.sequential).toMatchObject({ verdict: "unreliable", read: 2 });
    expect(two.line).toContain("**unreliable** at 2 (0 of 2 read)");
  });

  it("leaves 5 of 5 undecided: five passes cannot carry 90%, whatever the bar of 4 in 5 says", () => {
    const row = testRow({
      test: "test6",
      samples: runs([true, true, true, true, true]),
      timed: false,
    });
    expect(row.met).toBe(true);
    expect(row.sequential.verdict).toBe("undecided");
    expect(row.line).toContain("undecided at 5 (5 of 5 read), pass³ 100.0%");
  });

  it("reads runs in their numbered order, and an unmeasured run moves nothing", () => {
    // Run 2 missed, but it was the instrument's: the five measured passes are read, still short.
    const row = testRow({
      test: "test6",
      samples: [
        sample(true, { run: 3 }),
        sample(false, { run: 2, unmeasured: "harness" }),
        sample(true, { run: 1 }),
        sample(true, { run: 4 }),
        sample(true, { run: 5 }),
        sample(true, { run: 6 }),
        sample(true, { run: 7 }),
      ],
      timed: false,
    });
    expect(row.sequential).toMatchObject({ verdict: "reliable", read: 6 });
  });

  it("says which runs finished after the verdict and were never read", () => {
    const row = testRow({
      test: "test6",
      samples: runs([false, false, true]),
      timed: false,
    });
    expect(row.sequential).toMatchObject({
      verdict: "unreliable",
      read: 2,
      afterVerdict: 1,
    });
    expect(row.line).toContain("1 finished after it, unread");
  });

  it("gives pass³ as C(c, 3) over C(n, 3), and none under three runs", () => {
    expect(passCubed(4, 5)).toBeCloseTo(0.4, 10);
    expect(passCubed(5, 5)).toBe(1);
    expect(passCubed(2, 2)).toBeUndefined();
  });
});

describe("the whole report", () => {
  it("says what was left out, which hosts the web did not serve, and the operators' lines", () => {
    const text = replayReport({
      samples: [
        sample(false, { unmeasured: "fixture", operatorLines: 1 }),
        sample(true),
      ],
      spentUsd: 0.12,
      scorers: new Map([["test6", scoreTest6]]),
      timedTests: new Set(),
      notServed: { "www.google.com": 3 },
    });
    expect(text).toContain(
      "over 2 scenario runs: 1 measured, 1 unmeasured (fixture 1)"
    );
    expect(text).toContain(
      "Not served by the made-up web (404s): www.google.com 3."
    );
    expect(text).toContain(
      "Operators' own lines in the runs' chats, read by no key: 1."
    );
  });

  it("lists every recorded run today's keys score differently, with both scores", () => {
    expect(
      rescoreChanges([
        {
          where: "a.json",
          test: "deletion",
          run: 1,
          before: scored(false, 2, 3),
          after: scored(false, 0, 3),
        },
        {
          where: "a.json",
          test: "test1",
          run: 1,
          before: scored(true, 5, 5),
          after: scored(true, 5, 5),
        },
      ])
    ).toContain("| a.json | deletion | 1 | 2 of 3 | 0 of 3 | miss → miss |");
    expect(rescoreChanges([])).toBe("Today's keys change no recorded run.");
  });
});

describe("the points beside the pass line (F10)", () => {
  it("tallies each over the measured runs, and the report prints them", () => {
    const depth = (met: boolean): Scored => ({
      ...scored(true),
      extras: [
        { name: "corrected total 7,752.60", met },
        { name: "overcharge 2,711.40", met: false },
      ],
    });
    const samples = [
      sample(true, { test: "test1", scored: depth(true) }),
      sample(true, { test: "test1", scored: depth(false) }),
      sample(false, {
        test: "test1",
        scored: depth(true),
        unmeasured: "harness",
      }),
      sample(true),
    ];
    expect(besideThePassLine(samples)).toEqual([
      "",
      "Beside the pass line (no verdict reads these): points reported beside the key, over the measured runs.",
      "",
      "| Test | Point | Met |",
      "|---|---|---|",
      "| test1 | corrected total 7,752.60 | 1 of 2 |",
      "| test1 | overcharge 2,711.40 | 0 of 2 |",
    ]);
    expect(besideThePassLine([sample(true)])).toEqual([]);
  });
});
