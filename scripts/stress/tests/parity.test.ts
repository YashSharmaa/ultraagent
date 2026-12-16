/**
 * BP-01 at $0 (decision LS13): every feature a founder has at `internal` and a tester lacks at
 * `beta` is a recorded decision, in Australia, India and the US, and a tester never has what a
 * founder lacks. A feature added to the file and left off at beta fails here until its difference
 * is recorded (N15's rule), which is how `loopDue` and `betaNotices` were found in this round.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "../../../config/control-plane";
import { askParity, betaParity, bp01Asks, parityLines } from "../parity";

const markets = ["au", "in", "us"] as const;

/** Differences SS6 recorded, by the record's own words. */
function ss6(rows: ReturnType<typeof betaParity>["differences"]) {
  return rows.filter(({ recordedBy }) => recordedBy?.startsWith("SS6") === true)
    .length;
}

describe("BP-01: what a founder gets at internal and a tester does not", () => {
  it.each(markets)(
    "is a recorded decision for every feature in %s",
    (market) => {
      const parity = betaParity(controlPlane, market);
      expect(parity.unrecorded).toEqual([]);
      expect(parity.betaOnly).toEqual([]);
    },
    60_000
  );

  it("matches SS6's count where SS6 counted: 32 in Australia and 44 in India, beside this round's two", () => {
    const au = betaParity(controlPlane, "au").differences;
    const india = betaParity(controlPlane, "in").differences;
    expect(ss6(au)).toBe(32);
    expect(ss6(india)).toBe(44);
  }, 60_000);
});

describe("BP-01's 20 asks", () => {
  it("are the stress plan's twenty", () => {
    expect(bp01Asks.map(({ id }) => id)).toHaveLength(20);
    expect(new Set(bp01Asks.map(({ id }) => id)).size).toBe(20);
  });

  it("say what differs and why: voice replies held by VR2 everywhere, pictures by market, groups in the US", () => {
    // Each market's plane is served once: validating a whole plane is the slow part.
    const rows = new Map(
      markets.map((market) => [market, askParity(controlPlane, market)])
    );
    const differs = (market: (typeof markets)[number], id: string) =>
      rows
        .get(market)
        ?.find((row) => row.id === id)
        ?.differs.map(({ feature }) => feature) ?? [];
    for (const market of markets) {
      expect(differs(market, "VO-02")).toEqual(["voiceReplies"]);
      expect(differs(market, "S-08")).toEqual([]);
      expect(differs(market, "I-17")).toEqual([]);
    }
    expect(differs("au", "S-05")).toEqual([]);
    expect(differs("in", "S-05")).toEqual(["imageGeneration"]);
    expect(differs("au", "GR-02")).toEqual([]);
    expect(differs("us", "GR-02")).toEqual(["groupChats"]);
    expect(parityLines(controlPlane, ["au"]).join("\n")).not.toContain(
      "**no recorded decision**"
    );
  }, 60_000);
});
