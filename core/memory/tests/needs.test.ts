/**
 * The kept needs a job's hand-back is read against (decision SXR3I-92): a fact about their health
 * by its tag or, for a line kept before the tag, the word list's floor; a diet and a way of getting
 * about by theirs; never a budget, a line worked out and never said, a line past its day, or a
 * moment; their own saved words, newest first, three at most. Made-up lines.
 */
import { describe, expect, it } from "vitest";
import { memoryEntries } from "../../rights/memory";
import { healthNeedsOf, standingNeedsOf } from "../needs";

const today = "2026-11-28";

function entries(lines: readonly string[]) {
  return memoryEntries(
    `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(lines.length)} -->\n${lines
      .map((line, at) => `${String(at + 1)}: ${line}`)
      .join("\n")}\n`
  );
}

describe("their kept health needs, for a hand-back (SXR3I-92)", () => {
  it("reads a health fact, a diet and a way of getting about, by their tags, newest first", () => {
    expect(
      healthNeedsOf(
        entries([
          "[health] I'm allergic to peanuts.",
          "[need budget] keeps dinners under ₹1,500",
          "[need diet] eats no gluten",
          "works at Northwind",
          "[need access] uses a wheelchair",
        ]),
        today
      )
    ).toEqual([
      "uses a wheelchair",
      "eats no gluten",
      "I'm allergic to peanuts.",
    ]);
  });

  it("keeps a health line saved with a need tag of its own once, as their words", () => {
    expect(
      healthNeedsOf(
        entries(["[health] [need diet] I'm allergic to peanuts."]),
        today
      )
    ).toEqual(["I'm allergic to peanuts."]);
  });

  it("reads an untagged line the word list takes for a health fact, as a floor", () => {
    expect(
      healthNeedsOf(entries(["has a severe peanut allergy"]), today)
    ).toEqual(["has a severe peanut allergy"]);
  });

  it("leaves out what was worked out, a line past its day, a moment and a budget", () => {
    expect(
      healthNeedsOf(
        entries([
          "[inferred] [health] may be lactose intolerant",
          "[health] broke a wrist [until 2026-11-20]",
          "[moment 2026-12-02 family_day] Asha's birthday",
          "[need budget] keeps dinners under ₹1,500",
        ]),
        today
      )
    ).toEqual([]);
  });

  it("holds a line still on its day, and at most three, the newest", () => {
    expect(
      healthNeedsOf(
        entries([
          "[health] has asthma",
          "[health] broke a wrist [until 2026-11-28]",
          "[need diet] eats no gluten",
          "[health] I'm allergic to peanuts.",
        ]),
        today
      )
    ).toEqual(["I'm allergic to peanuts.", "eats no gluten", "broke a wrist"]);
  });

  it("is a subset of what the worker was handed, by the same tags", () => {
    const kept = entries([
      "[health] I'm allergic to peanuts.",
      "[need diet] eats no gluten",
    ]);
    const handed = standingNeedsOf(kept, today);
    // A worker is handed each need as a line of its kind with their saved words (PRG307 (3)): each
    // kept health need is one of them, in the same words, under a health or a diet or access tag.
    for (const need of healthNeedsOf(kept, today)) {
      expect(
        handed.some(
          (line) =>
            line.words === need &&
            (line.kind === "health" ||
              (line.kind === "need" &&
                (line.need === "diet" || line.need === "access")))
        )
      ).toBe(true);
    }
  });
});
