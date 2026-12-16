/**
 * HEDGE's kill rule as a reading (SS3, decision LS14): nothing is said before 753 hedged calls; a
 * hedge that costs past 0.5% of its route's spend while under 0.5% of calls hang is dropped; any
 * other is kept.
 */
import { describe, expect, it } from "vitest";
import { callsToRead, hedgeLines, hedgeVerdict } from "../hedge";

describe("HEDGE's kill rule", () => {
  it("says nothing either way before 753 hedged calls, and how far there is to go", () => {
    const ledger = {
      route: "reply",
      calls: 2000,
      hedged: 44,
      hedgeMicros: 9000,
      routeMicros: 600_000,
    };
    expect(hedgeVerdict(ledger).verdict).toBe("not_enough");
    // At 2.2% of calls hedged (F7's hour), 753 hedged calls take 34,228 calls.
    expect(callsToRead(ledger)).toBe(34_228);
    expect(hedgeLines([ledger])[0]).toContain("not enough to read");
  });

  it("drops a hedge that costs past 0.5% of the route while under 0.5% of calls hang", () => {
    expect(
      hedgeVerdict({
        route: "reply",
        calls: 200_000,
        hedged: 800,
        hedgeMicros: 6000,
        routeMicros: 1_000_000,
      }).verdict
    ).toBe("drop");
  });

  it("keeps one whose calls hang often enough, or that costs little", () => {
    expect(
      hedgeVerdict({
        route: "coordinator",
        calls: 40_000,
        hedged: 800,
        hedgeMicros: 60_000,
        routeMicros: 1_000_000,
      }).verdict
    ).toBe("keep");
    expect(
      hedgeVerdict({
        route: "reply",
        calls: 200_000,
        hedged: 800,
        hedgeMicros: 1000,
        routeMicros: 1_000_000,
      }).verdict
    ).toBe("keep");
  });
});
