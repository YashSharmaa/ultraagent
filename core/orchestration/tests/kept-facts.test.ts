/**
 * What they keep with us, as a plan for them is grounded on it (decision OWN47): only lines they
 * said themselves that still hold, newest first, capped, and no health fact, standing need, moment
 * or guess. Made-up lines.
 */
import { describe, expect, it } from "vitest";
import { memoryEntries } from "../../rights/memory";
import { keptFactsLimits, keptFactsOf } from "../kept-facts";

const document = (lines: readonly string[]) =>
  `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(lines.length)} -->\n${lines.map((line, at) => `${String(at + 1)}: ${line}\n`).join("")}`;

describe("what they keep with us, for a plan (OWN47)", () => {
  it("keeps what they said that still holds, newest first, and nothing else", () => {
    const entries = memoryEntries(
      document([
        "runs a bakery called Crumbline in Leeds",
        "[health] is diabetic",
        "[need budget] keeps dinners under 40 pounds",
        "[moment 2026-12-14 family_day] sister's birthday",
        "[inferred] seems to like early starts",
        "is hiring a second baker [until 2026-11-01]",
        "sells mostly to cafes",
      ])
    );
    expect(keptFactsOf(entries, "2026-11-30")).toEqual([
      "sells mostly to cafes",
      "runs a bakery called Crumbline in Leeds",
    ]);
  });

  it("holds to its cap of lines, and cuts a long line at a word", () => {
    const many = Array.from(
      { length: keptFactsLimits.lines + 5 },
      (_, at) => `fact number ${String(at)} about their shop`
    );
    expect(
      keptFactsOf(memoryEntries(document(many)), "2026-11-30")
    ).toHaveLength(keptFactsLimits.lines);
    const long = `sells ${"sourdough and rye ".repeat(40)}`;
    const [cut = ""] = keptFactsOf(
      memoryEntries(document([long])),
      "2026-11-30"
    );
    expect(cut.length).toBeLessThanOrEqual(keptFactsLimits.chars);
    expect(long.startsWith(cut)).toBe(true);
    expect(cut.endsWith(" ")).toBe(false);
  });
});
