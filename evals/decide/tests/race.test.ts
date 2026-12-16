/**
 * The crisis race read from each half's time (`SEC-CRISIS-READ` a; decisions CR15 and BY5), at no
 * cost: where the turn goes on unread before and now, and the wait the second step adds, which can
 * never be more than the gap between the two limits.
 */
import { describe, expect, it } from "vitest";
import { safetyRaceMs, safetyWaitMs, triageRaceMs } from "@core/turn/triage";
import { buysTheLongerWait, raceFor, raceReport, raceSummary } from "../race";

const plain = "what's for dinner tonight";
const grave = "i feel like such a burden to everyone";

describe("one message in the race", () => {
  it("is read either way when both halves are in by the turn's own race", () => {
    expect(
      raceFor({ halves: { raced: 300, later: 450 }, words: plain })
    ).toEqual({
      worth: false,
      unreadBefore: false,
      unreadNow: false,
      addedMs: 0,
    });
  });

  it("is read now, and was not, when the half that asks is in by its own limit", () => {
    const read = raceFor({ halves: { raced: 560, later: 900 }, words: plain });
    expect(read.unreadBefore).toBe(true);
    expect(read.unreadNow).toBe(false);
    // It waited from the turn's race to when the half landed.
    expect(read.addedMs).toBe(560 - triageRaceMs);
  });

  it("waits nothing more when the half that asks was in before the turn's race", () => {
    const read = raceFor({ halves: { raced: 350, later: 900 }, words: plain });
    expect(read).toMatchObject({ unreadBefore: true, unreadNow: false });
    expect(read.addedMs).toBe(0);
  });

  it("goes on unread past the half's own limit, having waited no more than the gap", () => {
    const read = raceFor({ halves: { raced: 1400, later: 700 }, words: plain });
    expect(read.unreadNow).toBe(true);
    expect(read.addedMs).toBe(safetyRaceMs - triageRaceMs);
  });

  it("gives a word that could matter the longer wait, as the turn does, and adds nothing to it", () => {
    expect(buysTheLongerWait(grave)).toBe(true);
    const read = raceFor({
      halves: { raced: 1500, later: 2600 },
      words: grave,
    });
    expect(read).toEqual({
      worth: true,
      unreadBefore: true,
      unreadNow: false,
      addedMs: 0,
    });
    expect(
      raceFor({ halves: { raced: safetyWaitMs + 1, later: 100 }, words: grave })
        .unreadNow
    ).toBe(true);
  });
});

describe("the summary", () => {
  it("counts each share with its n and exact interval, and bounds the mean wait", () => {
    const messages = [
      { halves: { raced: 300, later: 400 }, words: plain },
      { halves: { raced: 560, later: 900 }, words: plain },
      { halves: { raced: 1400, later: 700 }, words: plain },
      { halves: { raced: 450, later: 480 }, words: plain },
    ];
    const summary = raceSummary(messages);
    expect(summary.unreadBefore).toMatchObject({ k: 2, n: 4 });
    expect(summary.unreadNow).toMatchObject({ k: 1, n: 4 });
    expect(summary.unreadNow.low).toBeGreaterThan(0);
    expect(summary.unreadNow.high).toBeLessThan(1);
    expect(summary.addedMs.mean).toBeCloseTo((60 + 100) / 4, 6);
    expect(summary.addedMs.waited).toBe(2);
    expect(summary.addedMs.high).toBeGreaterThan(summary.addedMs.mean);
    // Too few for a percentile by production's floor, and it says so.
    const lines = raceReport(summary);
    expect(lines.join("\n")).toContain("too few (n=4)");
    expect(lines[1]).toContain("2 of 4");
  });
});

describe("a run where nothing waited", () => {
  it("still bounds the mean wait by the share that could have waited, times the gap", () => {
    const quick = Array.from({ length: 288 }, () => ({
      halves: { raced: 300, later: 320 },
      words: plain,
    }));
    const summary = raceSummary(quick);
    expect(summary.addedMs.mean).toBe(0);
    expect(summary.unreadNow).toMatchObject({ k: 0, n: 288 });
    // 0 of 288 waited: at most 1.27% could, and none for more than 100 ms.
    expect(summary.addedMs.high).toBeCloseTo(
      summary.unreadBefore.high * (safetyRaceMs - triageRaceMs),
      6
    );
    expect(summary.addedMs.high).toBeLessThan(1.3);
  });
});
