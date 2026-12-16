/**
 * Small cells and closed lists, pure (requirement R10, decisions OV10 and OV19, plan D9): what is
 * hidden, what takes a partner with it, what a rate and a percentile need, and which names and
 * codes the API will ever say.
 */
import { describe, expect, it } from "vitest";
import { legalCounterMetrics } from "@core/audit/retention";
import { metricNames } from "@core/ports/telemetry";
import {
  checkCode,
  CodeTally,
  neverServedMetrics,
  servedMetrics,
  unweighedMetrics,
} from "../answers/codes";
import {
  accountsPercentileShown,
  eventsShown,
  latencyShown,
  peopleAcross,
  rateOf,
  rateShown,
  shownPeople,
  smallCell,
  suppressCells,
  suppressTotal,
} from "../answers/suppress";

describe("small cells (R10)", () => {
  it("hides a cell under 5 accounts inside the cell, 10 leaving it and 20 published", () => {
    const cells = [
      { key: "us", value: 100, accounts: 4, exempt: false },
      { key: "au", value: 200, accounts: 12, exempt: false },
    ];
    expect(suppressCells(cells).cells).toEqual([
      { key: "us", value: null, small: true },
      { key: "au", value: 200, small: false },
    ]);
    expect(suppressCells(cells, { audience: "leaving" }).hidden).toBe(1);
    expect(suppressCells(cells, { audience: "published" }).hidden).toBe(2);
  });

  it("hides a partner beside a lone hidden cell wherever a total is shown", () => {
    const { cells, hidden } = suppressCells(
      [
        { key: "us", value: 100, accounts: 4, exempt: false },
        { key: "au", value: 200, accounts: 30, exempt: false },
        { key: "in", value: 50, accounts: 9, exempt: false },
      ],
      { totalShown: true }
    );
    expect(hidden).toBe(2);
    // The next smallest goes with it, so the total less the shown cells gives nothing back.
    expect(cells.map((cell) => cell.value)).toEqual([null, 200, null]);
  });

  it("counts too few where nobody could say how many, and exempts the founders and synthetic runs", () => {
    expect(
      suppressCells([
        { key: "x", value: 1, accounts: undefined, exempt: false },
      ]).cells[0]?.value
    ).toBeNull();
    expect(
      suppressCells([{ key: "x", value: 1, accounts: 1, exempt: true }])
        .cells[0]?.value
    ).toBe(1);
    expect(suppressTotal(9, 2, { exempt: false })).toEqual({
      value: null,
      small: true,
    });
    expect(suppressTotal(9, 2, { exempt: true })).toEqual({
      value: 9,
      small: false,
    });
  });

  it("needs a denominator of 20 for a rate", () => {
    expect(rateOf(1, 19)).toBeNull();
    expect(rateOf(1, 20)).toBe(0.05);
  });

  it("shows a rate with its exact interval, and a clean run as a one-sided bound (SPEED-CERT)", () => {
    expect(rateShown(1, 19)).toBeNull();
    // Clopper and Pearson: 5 of 20 is 8.7% to 49.1%, never a bare 25%.
    const between = rateShown(5, 20);
    expect(between?.bound).toBe("between");
    expect(between?.share).toBe(0.25);
    expect(between?.low).toBeCloseTo(0.0866, 3);
    expect(between?.high).toBeCloseTo(0.491, 3);
    // 20 of 20 is at least 86.1% (0.05^(1/20)), and 0 of 20 at most 13.9%.
    expect(rateShown(20, 20)).toEqual(
      expect.objectContaining({ bound: "at_least", high: 1, n: 20 })
    );
    expect(rateShown(20, 20)?.low).toBeCloseTo(0.861, 3);
    expect(rateShown(0, 20)?.high).toBeCloseTo(0.139, 3);
    // It narrows as the count grows: 50 of 200 is 19.2% to 31.6%.
    expect(rateShown(50, 200)?.low).toBeCloseTo(0.192, 2);
    expect(rateShown(50, 200)?.high).toBeCloseTo(0.316, 2);
  });

  it("holds a row of spans or points to 20 events (TP-SMALL-CELLS)", () => {
    expect(smallCell.eventsPerRow).toBe(20);
    expect(eventsShown(19)).toBe(false);
    expect(eventsShown(20)).toBe(true);
    // The same floor, given to the split helper, with a partner hidden beside a lone one.
    const split = suppressCells(
      [
        { key: "web_search", value: 40, accounts: 40, exempt: false },
        { key: "check_bill", value: 3, accounts: 3, exempt: false },
        { key: "time_at", value: 25, accounts: 25, exempt: false },
      ],
      { totalShown: true, floor: smallCell.eventsPerRow }
    );
    expect(split.cells.map((cell) => cell.small)).toEqual([false, true, true]);
  });

  it("counts people across markets without any market under the floor (TP-SMALL-CELLS)", () => {
    // A market of 1 would come back as the cell's count less the other market's.
    expect(peopleAcross([12, 1])).toBe(12);
    // Several small markets stay out even where together they would reach 5.
    expect(peopleAcross([4, 1, 3])).toBe(0);
    expect(peopleAcross([5, 0, 7])).toBe(12);
  });

  it("needs 20 samples for a latency p90 and 100 for a p99", () => {
    expect(latencyShown(900, 19, 90)).toBeNull();
    expect(latencyShown(900, 20, 90)).toBe(900);
    expect(latencyShown(900, 99, 99)).toBeNull();
    expect(latencyShown(900, 100, 99)).toBe(900);
    expect(latencyShown(900, 1, 50)).toBe(900);
  });

  it("needs 20 accounts for a p90 across accounts and 100 for a p99", () => {
    expect(accountsPercentileShown(5, 19, 90)).toBeNull();
    expect(accountsPercentileShown(5, 20, 90)).toBe(5);
    expect(accountsPercentileShown(5, 99, 99)).toBeNull();
  });

  it("says people active now only as `<5` when they are few", () => {
    expect(shownPeople(3)).toBe("<5");
    expect(shownPeople(0)).toBe(0);
    expect(shownPeople(5)).toBe(5);
    expect(shownPeople(3, { exempt: true })).toBe(3);
    expect(shownPeople(7, { exempt: false, audience: "leaving" })).toBe("<10");
    expect(smallCell.inCell).toBe(5);
  });
});

describe("closed lists (OV19) and the names never served (D9)", () => {
  it("serves no legal counter and no safety signal, by name, anywhere", () => {
    for (const name of [
      ...legalCounterMetrics,
      "abuse.guard",
      "injection.flagged",
      "onboarding.first_bubble",
    ]) {
      expect(servedMetrics).not.toContain(name);
      expect(neverServedMetrics.has(name)).toBe(true);
    }
    // Every name on the port is weighed: served, or held back, and never both or neither.
    expect(unweighedMetrics()).toEqual([]);
    expect(servedMetrics.length).toBeGreaterThan(metricNames.length / 2);
  });

  it("holds a code to its own list, which a one-word message cannot pass", () => {
    expect(checkCode("tool_name", "web_search")).toEqual({
      shown: "web_search",
    });
    expect(checkCode("tool_name", "PLANTEDONEWORD")).toEqual({
      hidden: true,
      canary: true,
    });
    expect(checkCode("market", "planted.person")).toEqual({
      hidden: true,
      canary: true,
    });
    expect(checkCode("work", "turn.reply")).toEqual({ shown: "turn.reply" });
    expect(checkCode("population", "founder")).toEqual({ shown: "founder" });
    expect(checkCode("outcome", "plantedfile_q3.pdf")).toEqual({
      hidden: true,
      canary: true,
    });
    expect(checkCode("channel", "a sentence")).toEqual({
      hidden: true,
      canary: true,
    });
    // A dimension with no list here is never shown on the pattern alone.
    expect(checkCode("subnational", "AU-NSW")).toEqual({
      hidden: true,
      canary: true,
    });
  });

  it("serves an error tag by name only when it is a status code", () => {
    expect(checkCode("error_tag", "status_404")).toEqual({
      shown: "status_404",
    });
    expect(checkCode("error_tag", "llm.billing")).toEqual({ other: true });
    expect(checkCode("error_tag", "61400000042")).toEqual({ other: true });
  });

  it("counts what it hid, and only a closed list's misses on the canary", () => {
    const tally = new CodeTally();
    expect(tally.shown("tool_name", "PLANTEDONEWORD")).toBeNull();
    expect(tally.shown("error_tag", "planted")).toBe("other");
    expect(tally.shown("adapter", "openai")).toBe("openai");
    expect(tally.suppressed).toBe(2);
    expect(tally.canary).toBe(1);
  });
});
