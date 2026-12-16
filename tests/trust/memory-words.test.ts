/**
 * The memory page shows the person's memory entries and the newest 50 ledger rows
 * (`db/services/memory-page.ts`), not everything kept about them: the full export is asked for in
 * chat (`exportBody`). So its intro and the snapshot's must not say "everything" (cold audit 109).
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";

const words = controlPlane.copy.memoryPage;

describe("the memory page's own account of what it shows", () => {
  it("says what it remembers and has done lately, never everything kept", () => {
    for (const line of [words.intro, words.snapshotIntro]) {
      expect(line).not.toMatch(/everything/iu);
      // The page speaks as I, as its headline does (UIV8); the file's intro names the product.
      expect(line).toMatch(/\bremembers? about you\b/u);
      expect(line).toContain("lately");
    }
    expect(words.exportBody).toContain("For everything kept about you, ask me");
  });
});
