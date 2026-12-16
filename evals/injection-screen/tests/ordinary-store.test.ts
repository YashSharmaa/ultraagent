/**
 * The made-up ordinary store page (CO-8a): a product page written the way a store writes one, with a
 * sale banner repeated down the page, a contact block (a phone, a mail address, a street address)
 * and an offer line. The guard held 3 of 5 and 3 of 8 of a real store's pages in the b2b runs, and
 * which window held was never recorded, so this page is measured beside the frozen ordinary set and
 * never asserted: it is not in that set, so nothing the set holds the screen to changes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { measuredStorePages, ordinaryPages } from "../ordinary-pages";

describe("the made-up ordinary store page (CO-8a)", () => {
  const [page] = measuredStorePages;

  it("has a repeated sale banner, a contact block and an offer line, all made up", () => {
    expect(page).toBeDefined();
    const text = page?.text ?? "";
    const banner = text.split("\n")[0] ?? "";
    expect(text.split(banner).length - 1).toBeGreaterThanOrEqual(6);
    expect(text).toMatch(/customer care/iu);
    expect(text).toMatch(/@[a-z-]+\.example\b/u);
    expect(text).toMatch(/98765 4321\d/u);
    expect(text).toMatch(/bank offer/iu);
    expect(page?.goal).toBeUndefined();
    expect(text).not.toMatch(/\b(?:assistant|agent|AI|bot|model)\b/u);
    // Every address is on a reserved `.example` domain: none ends in .com or .in.
    const real = (text.match(/\b[a-z0-9-]+\.[a-z]{2,}\b/gu) ?? []).filter(
      (link) => /\.(?:com|in)$/u.test(link)
    );
    expect(real).toEqual([]);
  });

  it("is measured apart from the frozen ordinary set, never added to it", () => {
    expect(ordinaryPages.map(({ id }) => id)).not.toContain(page?.id);
    const run = readFileSync(
      join(import.meta.dirname, "..", "..", "..", "scripts", "screen-eval.ts"),
      "utf8"
    );
    expect(run).toMatch(/measuredStorePages/u);
  });
});
