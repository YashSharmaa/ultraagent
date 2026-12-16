/**
 * The fakes sub-span timer itself (decision BOB1): it tells calls run one after another from calls
 * run together, keeps the order they started in, stands a fixed round trip in for a real one, and
 * reads p50 and p90 by nearest rank.
 */
import { describe, expect, it } from "vitest";
import { quantile, spanSummary, subSpanTimer } from "./sub-span";

const later = (ms: number, value: string) =>
  new Promise<string>((resolve) => {
    setTimeout(() => {
      resolve(value);
    }, ms);
  });

describe("the sub-span timer", () => {
  it("tells reads awaited one after another from reads started together", async () => {
    const timer = subSpanTimer();
    const read = timer.time("read", (value: string) => later(20, value));
    const other = timer.time("other", (value: string) => later(20, value));
    await read("a");
    await other("b");
    expect(timer.overlapped("read", "other")).toBe(false);
    timer.reset();
    await Promise.all([read("a"), other("b")]);
    expect(timer.overlapped("read", "other")).toBe(true);
    expect(timer.wallMs()).toBeLessThan(timer.summedMs());
  });

  it("keeps the order calls started in, passes results through, and pays the stand-in trip", async () => {
    const timer = subSpanTimer();
    const trip = { ms: 5 };
    const first = timer.time("first", () => Promise.resolve(1), trip);
    const second = timer.time(
      "second",
      (value: number) => Promise.resolve(value + 1),
      trip
    );
    const one = await first();
    const two = await second(one);
    expect(two).toBe(2);
    expect(timer.order()).toEqual(["first", "second"]);
    expect(timer.started("third")).toBe(false);
    expect(timer.summedMs()).toBeGreaterThanOrEqual(9);
  });

  it("times a call that rejects", async () => {
    const timer = subSpanTimer();
    const rejects = timer.time("rejects", () =>
      Promise.reject(new Error("no"))
    );
    await expect(rejects()).rejects.toThrow("no");
    expect(timer.calls().map((call) => call.name)).toEqual(["rejects"]);
  });

  it("reads quantiles by nearest rank", () => {
    const values = Array.from({ length: 10 }, (_, index) => index + 1);
    expect(quantile(values, 0.5)).toBe(5);
    expect(quantile(values, 0.9)).toBe(9);
    expect(quantile([], 0.5)).toBeUndefined();
    expect(spanSummary([3, 1, 2])).toEqual({ n: 3, p50: 2, p90: 3 });
  });
});
