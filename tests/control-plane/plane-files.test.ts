/**
 * The files `config/control-plane.ts` reads its larger blocks from (decision HKA1, as the tools
 * table in WX2). Each has a cap of its own, as the control plane has in
 * `tests/compliance/markets.test.ts`, so none of them grows without notice either.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const caps = {
  // The feature switches every market starts from, and the sets a market's block adds.
  "config/features.ts": 18_000,
  // The vendor stacks and the ports each serves.
  "config/stacks.ts": 15_000,
};

describe("the control plane's own files (HKA1)", () => {
  it.each(Object.entries(caps))("%s stays under %d characters", (file, cap) => {
    expect(readFileSync(file, "utf8").length).toBeLessThan(cap);
  });

  it("are read into the control plane, not left beside it", () => {
    const plane = readFileSync("config/control-plane.ts", "utf8");
    expect(plane).toContain('from "./features";');
    expect(plane).toContain('import { stacks } from "./stacks";');
  });
});
