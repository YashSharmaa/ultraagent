/**
 * A comparison's chat answer covers every option (decision DDD2): the founder's deep dive of
 * 2026-12-02 said five lines of Product Hunt and none of Hacker News, since the answer put each
 * option's worker's findings one after another and the room cut from the end. Every option's
 * findings, first of each then second of each, and a cut from the end takes from each alike. Made-up
 * findings on three unrelated subjects.
 */
import { describe, expect, it } from "vitest";
import { fullAnswer, interleaved } from "../fan-in";

/** One option's findings, as long as a real fact is. */
const findings = (option: string, count: number) =>
  Array.from(
    { length: count },
    (_, at) =>
      `${option} fact ${String(at + 1)}: ${"a sentence of what was read about it, ".repeat(3).trim()}.`
  );

const subjects: readonly (readonly string[])[] = [
  ["Product Hunt", "Hacker News"],
  ["Notion", "Obsidian", "Logseq"],
  ["Lisbon", "Berlin"],
];

describe("a comparison's chat answer covers every option (DDD2)", () => {
  for (const options of subjects) {
    it(`keeps every option's first finding when it is cut for room: ${options.join(" or ")}`, () => {
      // The first option's worker found many things, the others fewer, as on the live run.
      const lists = options.map((option, at) =>
        findings(option, at === 0 ? 8 : 3)
      );
      const { text, cut } = fullAnswer({
        opener: "Here is how they compare.",
        parts: [
          {
            ranked: [`My pick: ${options[0] ?? ""}.`],
            items: 0,
            table: [],
            facts: interleaved(lists),
            doubted: [],
            onPage: true,
          },
        ],
        readLines: [],
        most: 900,
        restOnPage: "The rest is on the page.",
      });
      expect(cut).toBe(true);
      for (const option of options) {
        expect(text).toContain(`${option} fact 1:`);
      }
    });
  }

  it("puts each list's first ahead of any list's second, in order, and drops nothing", () => {
    expect(interleaved([["a1", "a2", "a3"], ["b1"], ["c1", "c2"]])).toEqual([
      "a1",
      "b1",
      "c1",
      "a2",
      "c2",
      "a3",
    ]);
  });
});
