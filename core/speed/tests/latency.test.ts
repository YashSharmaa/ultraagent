/**
 * The latency book's quantiles and intervals (SPD6), the before-and-after comparison (SPD8), and the
 * latency-aware route (SPD7): it never widens the pin, never breaks a warm cache, and acts only on
 * a clear gap.
 */
import { describe, expect, it } from "vitest";
import { quantileDifference, readArm, shownQuantile } from "../compare";
import { LatencyBook, quantileInterval, readQuantile } from "../latency";
import { latencyRoute, routePreferences } from "../route";

const range = (n: number, from = 1) =>
  Array.from({ length: n }, (_, index) => from + index);

describe("quantiles with intervals", () => {
  it("reads a p50 and a p90 the way production does, with no p90 under 20 samples", () => {
    expect(readQuantile(range(19), 0.9).value).toBeUndefined();
    expect(readQuantile(range(21), 0.9).value).toBe(19);
    expect(readQuantile(range(21), 0.5).value).toBe(11);
  });

  it("brackets the quantile with order statistics at 95%", () => {
    // n = 20, median: ranks 6 and 15 (Bin(20, .5): P(B ≤ 5) = .0207, P(B ≥ 15) = .0207).
    expect(quantileInterval(range(20), 0.5)).toEqual({ low: 6, high: 15 });
    // n = 20, p90: P(B ≤ 14; 20, .9) = .0113 is the lower end; the upper end needs more samples.
    expect(quantileInterval(range(20), 0.9)).toEqual({
      low: 15,
      high: undefined,
    });
    expect(quantileInterval(range(60), 0.9).high).toBeDefined();
  });

  it("prints a reading with its interval, or why it has none", () => {
    expect(shownQuantile(readArm(range(20)).p50)).toBe("11 [6–15] n=20");
    expect(shownQuantile(readArm([]).p90)).toBe("too few (n=0)");
  });

  it("finds a real shift and none where there is none", () => {
    const before = range(30, 1000).map(
      (value, index) => value + (index % 7) * 40
    );
    const after = before.map((value) => value - 300);
    const shift = quantileDifference(before, after, 0.5);
    expect(shift.difference).toBe(-300);
    expect(shift.high).toBeLessThan(0);
    const none = quantileDifference(before, before, 0.5);
    expect(none.low).toBeLessThanOrEqual(0);
    expect(none.high).toBeGreaterThanOrEqual(0);
  });
});

describe("the latency book (SPD6)", () => {
  it("keeps counters only, inside its window, and counts a failure as a miss", () => {
    const book = new LatencyBook({ windowMinutes: 30, max: 50 });
    book.record("a", { at: 0, ok: true, firstTokenMs: 500 });
    book.record("a", { at: 40 * 60_000, ok: true, firstTokenMs: 900 });
    book.record("a", { at: 41 * 60_000, ok: false });
    expect(book.recent("a", 41 * 60_000)).toHaveLength(2);
    expect(book.within("a", "firstTokenMs", 1000, 41 * 60_000)).toMatchObject({
      n: 2,
      good: 1,
    });
    expect(book.quantile("a", "firstTokenMs", 0.5, 41 * 60_000).value).toBe(
      900
    );
  });

  it("forgets the oldest past its cap", () => {
    const book = new LatencyBook({ windowMinutes: 30, max: 3 });
    for (const ms of [1, 2, 3, 4])
      book.record("a", { at: 0, ok: true, totalMs: ms });
    expect(book.recent("a", 0).map(({ totalMs }) => totalMs)).toEqual([
      2, 3, 4,
    ]);
  });
});

function filled(fast: number, slow: number, n = 30) {
  const book = new LatencyBook({ windowMinutes: 30, max: 200 });
  for (let index = 0; index < n; index += 1) {
    book.record("vertex", { at: 0, ok: true, firstTokenMs: fast + index });
    book.record("bedrock", { at: 0, ok: true, firstTokenMs: slow + index });
  }
  return book;
}

describe("the latency-aware route (SPD7)", () => {
  const base = {
    enabled: true,
    pinned: ["bedrock", "vertex"],
    candidates: [{ provider: "bedrock" }, { provider: "vertex" }],
    targetOf: (provider: string) => provider,
    targetMs: 1500,
    minSamples: 20,
    costWeight: 0.1,
    cacheWarm: false,
    thresholds: true,
    now: 0,
  };

  it("names an order when one pinned provider is clearly faster", () => {
    const decision = latencyRoute({ ...base, book: filled(600, 2600) });
    expect(decision).toMatchObject({
      kind: "order",
      order: ["vertex", "bedrock"],
    });
    expect(routePreferences(decision, base.pinned)).toEqual({
      order: ["vertex", "bedrock"],
    });
  });

  it("keeps the default routing on a warm cache, which an order would lose", () => {
    expect(
      latencyRoute({ ...base, book: filled(600, 2600), cacheWarm: true })
    ).toEqual({ kind: "default", reason: "cache_warm" });
  });

  it("asks only for a threshold when the gap is not clear, and nothing when off or short of samples", () => {
    expect(latencyRoute({ ...base, book: filled(600, 650) })).toEqual({
      kind: "thresholds",
      preferredMaxLatency: { p90: 1.5 },
      reason: "no_clear_gap",
    });
    expect(
      latencyRoute({ ...base, book: filled(600, 2600), enabled: false }).kind
    ).toBe("default");
    expect(latencyRoute({ ...base, book: filled(600, 2600, 10) })).toEqual({
      kind: "default",
      reason: "too_few_samples",
    });
  });

  it("never names a provider outside the pin, even one that is faster", () => {
    const book = filled(600, 2600);
    for (let index = 0; index < 30; index += 1)
      book.record("elsewhere", { at: 0, ok: true, firstTokenMs: 100 });
    const decision = latencyRoute({
      ...base,
      book,
      candidates: [...base.candidates, { provider: "elsewhere" }],
    });
    expect(decision.kind === "order" && decision.order).not.toContain(
      "elsewhere"
    );
    expect(
      routePreferences(
        {
          kind: "order",
          order: ["elsewhere", "vertex"],
          reason: "clear_gap",
          chances: {},
        },
        base.pinned
      )
    ).toEqual({ order: ["vertex"] });
  });
});
