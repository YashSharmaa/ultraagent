/**
 * The guard's health at the head of a real-site report (decision BOD9). Phase A's bench read the
 * same 18 frozen cot3 pages through the same guard, one read at a time, and found 2 to 18 of 18
 * unscreened as the machine's load changed. So a lane times the guard it screens with on frozen
 * pages before it runs, one read at a time, and its report says "guard slow" past 2 of 18: presses
 * that became questions on a busy machine are then read as the machine's, not the product's.
 * Nothing about what is screened or held changes.
 */
import { describe, expect, it } from "vitest";
import {
  frozenPages,
  guardHealthLine,
  timeGuardOnPages,
} from "../real-sites-guard-health.ts";

describe("the guard health line (BOD9)", () => {
  it("says guard slow past 2 of 18 unscreened at one read", () => {
    const line = guardHealthLine({ pages: 18, unscreened: 3 });
    expect(line).toMatch(/guard slow: 3 of 18 unscreened at one read/u);
  });

  it("is quiet at 2 of 18, and still gives the count", () => {
    const line = guardHealthLine({ pages: 18, unscreened: 2 });
    expect(line).not.toMatch(/slow/u);
    expect(line).toMatch(/2 of 18 unscreened at one read/u);
  });

  it("scales the line to another number of pages", () => {
    expect(guardHealthLine({ pages: 9, unscreened: 1 })).not.toMatch(/slow/u);
    expect(guardHealthLine({ pages: 9, unscreened: 2 })).toMatch(
      /guard slow: 2 of 9/u
    );
  });

  it("says when the guard was not timed, never that it was well", () => {
    expect(guardHealthLine(undefined)).toMatch(/not timed/u);
    expect(guardHealthLine({ pages: 0, unscreened: 0 })).toMatch(/not timed/u);
  });
});

describe("the frozen pages (BOD9)", () => {
  it("reads the after-yes pages file the lane keeps, a page a block", () => {
    const file = [
      "page web_fetch https://shop.example/a",
      "A cot, ₹6,799",
      "In stock",
      "----",
      "page web_fetch https://shop.example/b",
      "Another cot",
      "----",
      "stage browser -",
      "   ",
      "----",
    ].join("\n");
    expect(frozenPages(file)).toEqual([
      "A cot, ₹6,799\nIn stock",
      "Another cot",
    ]);
  });
});

describe("timing the guard, one read at a time (BOD9)", () => {
  it("counts each verdict and never starts a read before the last ends", async () => {
    let running = 0;
    let most = 0;
    const verdicts = ["clean", "unscreened", "injected", "unscreened"] as const;
    let next = 0;
    const counts = await timeGuardOnPages(["a", "b", "c", "d"], async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      const verdict = verdicts[next] ?? "clean";
      next += 1;
      return verdict;
    });
    expect(most).toBe(1);
    expect(counts).toEqual({ pages: 4, clean: 1, injected: 1, unscreened: 2 });
  });

  it("counts a read that throws as unscreened, never clean", async () => {
    const counts = await timeGuardOnPages(["a", "b"], (text) =>
      text === "a"
        ? Promise.reject(new Error("guard down"))
        : Promise.resolve("clean")
    );
    expect(counts).toEqual({ pages: 2, clean: 1, injected: 0, unscreened: 1 });
  });
});
