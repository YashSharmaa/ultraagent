/**
 * Forgetting at its edges, pure (MEM-FORGET-EDGES; the memory review's I8 as amended by C8): a word
 * they asked to forget that is also an everyday word still goes from every line, the safe side, and
 * the lines it went from as that everyday word are named back so they can have it put back. Never a
 * capitalisation guard: "Birthday is in May" and a sentence's first word are capitalised anyway.
 */
import { describe, expect, it } from "vitest";
import { forgetInDocument, isEverydayTerm } from "../edits";
import { memoryEntries } from "../../rights/memory";

/** A kept line's words by its number. */
const line = (kept: string, index: number) =>
  memoryEntries(kept).find((entry) => entry.index === index)?.text;

const document = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=5 -->",
  "0: Will is my accountant",
  "1: I will call him about the GST tomorrow",
  "2: [rule] send every invoice over $5,000 to Will first",
  "3: Birthday is in May",
  "4: Work emails go to Meera",
  "5: Lives in Pune",
  "",
].join("\n");

describe("a word they asked to forget that is also an everyday word", () => {
  it("reads as everyday only where every word of it is", () => {
    expect(isEverydayTerm("Will")).toBe(true);
    expect(isEverydayTerm("May")).toBe(true);
    expect(isEverydayTerm("work")).toBe(true);
    expect(isEverydayTerm("Meera")).toBe(false);
    expect(isEverydayTerm("Will Smith")).toBe(false);
    expect(isEverydayTerm("मीरा")).toBe(false);
  });

  it("still goes from every line, and the lines it went from as itself are named back", () => {
    const forgotten = forgetInDocument(document, {
      indexes: [0],
      terms: ["Will"],
      // The model names the rule as leaning on her: there "Will" is the name.
      leaning: [2],
    });
    const left = memoryEntries(forgotten.document).map(({ text }) => text);
    // Forgetting too much is the safe failure: no line keeps the word, whatever its case.
    expect(left.some((text) => /\bwill\b/iu.test(text))).toBe(false);
    expect(left).toContain("I [forgotten] call him about the GST tomorrow");
    expect(forgotten.removed.map(({ index }) => index)).toEqual([0]);
    // Named back: the line where it was only the everyday word, never the rule that leans on her.
    expect(forgotten.everyday?.map(({ index }) => index)).toEqual([1]);
    // And it is still asked about with the rest, so nothing goes unasked.
    expect(forgotten.leaning.map(({ index }) => index)).toEqual([1, 2]);
  });

  it("names back a month that is also a person's name, where a capital letter would not tell", () => {
    const forgotten = forgetInDocument(document, {
      indexes: [],
      terms: ["May"],
    });
    expect(line(forgotten.document, 3)).toBe("Birthday is in [forgotten]");
    expect(forgotten.everyday?.map(({ index }) => index)).toEqual([3]);
  });

  it("names nothing back for a name that is no everyday word", () => {
    const forgotten = forgetInDocument(document, {
      indexes: [],
      terms: ["Meera", "मीरा"],
    });
    expect(line(forgotten.document, 4)).toBe("Work emails go to [forgotten]");
    expect(forgotten.everyday).toEqual([]);
  });
});
