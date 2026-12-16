import { describe, expect, it } from "vitest";
import { cobrowsePace, cobrowseStep } from "../browser-live";

describe("co-browse's pace", () => {
  it("lets the first action go, holds the next to 10 s after it, and counts pages only", () => {
    const first = cobrowseStep(
      { lastActionAt: undefined, pages: 0 },
      "page",
      1000
    );
    expect(first).toEqual({
      outcome: "go",
      next: { lastActionAt: 1000, pages: 1 },
    });
    expect(cobrowseStep({ lastActionAt: 1000, pages: 1 }, "act", 4000)).toEqual(
      {
        outcome: "wait",
        waitMs: 7000,
      }
    );
    expect(
      cobrowseStep({ lastActionAt: 1000, pages: 1 }, "act", 11_000)
    ).toEqual({
      outcome: "go",
      next: { lastActionAt: 11_000, pages: 1 },
    });
  });

  it("ends a session at 30 pages, while an action on the open page can still wait its turn", () => {
    const full = { lastActionAt: 0, pages: cobrowsePace.maxPages };
    expect(cobrowseStep(full, "page", 60_000)).toEqual({
      outcome: "over",
      pages: 30,
    });
    expect(cobrowseStep(full, "act", 60_000).outcome).toBe("go");
    expect(cobrowsePace).toEqual({ minGapMs: 10_000, maxPages: 30 });
  });
});
