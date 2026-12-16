/**
 * The investor beta's sector watch packs (decision TV8), as data: public https
 * pages only, each with words to watch for and the day our own reader last read it, and a pack's
 * hook quotable only where one of its pages read whole. Whether each verdict still holds is read
 * from the real sites by `tests/live/watch-packs.test.ts`, when asked.
 */
import { describe, expect, it } from "vitest";
import { watchPacks } from "@config/watch-packs";
import { quotablePacks } from "@core/control-plane/watch-packs";

const pages = watchPacks.flatMap((pack) => pack.pages);

describe("the sector watch packs (G10, TV8)", () => {
  it("are public https pages, each with words to watch for and the day it was read", () => {
    expect(pages.length).toBeGreaterThanOrEqual(10);
    for (const page of pages) {
      const url = new URL(page.url);
      expect(url.protocol).toBe("https:");
      expect(url.username + url.password).toBe("");
      expect(page.words.length).toBeGreaterThan(0);
      expect(page.verdict.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      // A page not read whole says why, and one read whole needs no reason.
      expect(page.verdict.why === undefined).toBe(page.verdict.readable);
    }
    expect(new Set(watchPacks.map((pack) => pack.id)).size).toBe(
      watchPacks.length
    );
  });

  it("quotes a pack's hook only where a page of it read whole", () => {
    const quoted = quotablePacks(watchPacks).map((pack) => pack.id);
    expect(quoted).toEqual([
      "fintech-in",
      "fintech-au",
      "health-bio-in",
      "climate-energy-us",
    ]);
    // The US fintech hook is held back: the CFPB turned our reader away on its last read.
    expect(quoted).not.toContain("fintech-us");
  });
});
