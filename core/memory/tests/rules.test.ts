/**
 * MEM-RULE-SELECTIVITY's shadow, pure: which rules a job's assignment holds a detail of, what is
 * asked about each, and the band its answer falls in. Made-up lines.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { memoryEntries } from "../../rights/memory";
import {
  ruleAppliesEvidence,
  ruleAppliesQuestion,
  ruleInJobBand,
  rulesInAssignment,
} from "../rules";

const document = `<!-- eve-memory-file-v1 lastAllocatedIndex=6 -->
0: Meera is my accountant
1: [rule] [relies 0] any invoice over $5,000 goes to my accountant first
2: Lives in Indiranagar, Bangalore
3: [rule] always book aisle seats on flights
4: [rule] cc rahul@northwind.example on emails to clients
5: [inferred] seems to like short answers
6: Prefers window seats
`;
const entries = memoryEntries(document);

describe("the rules a job's assignment holds a detail of", () => {
  it("finds the accountant rule on a restaurant job that carries her name, as test 7's page did", () => {
    const found = rulesInAssignment(
      entries,
      "Find a restaurant in Gurgaon for Friday. Send the $6,200 Northwind invoice to Meera before paying."
    );
    expect(found.map(({ rule }) => rule.index)).toEqual([1]);
    expect(found[0]?.leansOn.map(({ text }) => text)).toEqual([
      "Meera is my accountant",
    ]);
  });

  it("finds one by its own number or address too", () => {
    expect(
      rulesInAssignment(entries, "Pay the invoices over $5,000 this week").map(
        ({ rule }) => rule.index
      )
    ).toEqual([1]);
    expect(
      rulesInAssignment(
        entries,
        "Email the client and copy rahul@northwind.example"
      ).map(({ rule }) => rule.index)
    ).toEqual([4]);
  });

  it("finds none where the job holds no detail of a rule, or only part of a word", () => {
    expect(
      rulesInAssignment(entries, "Find a restaurant in Gurgaon for Friday")
    ).toEqual([]);
    expect(rulesInAssignment(entries, "Ask Meeraj about the deck")).toEqual([]);
    expect(rulesInAssignment(entries, "Book an aisle seat")).toEqual([]);
  });

  it("asks about three at most", () => {
    const many = memoryEntries(
      `<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->\n${Array.from(
        { length: 5 },
        (_, index) =>
          `${String(index)}: [rule] invoices from Acme ${String(index)} go to Sam first\n`
      ).join("")}`
    );
    expect(rulesInAssignment(many, "Pay Acme's invoice")).toHaveLength(3);
  });
});

describe("what is asked, and what an answer comes to", () => {
  it("asks one yes or no with the rule, what it leans on and the job as its evidence", () => {
    const [found] = rulesInAssignment(entries, "Book dinner, and tell Meera");
    if (!found) throw new Error("No rule found.");
    expect(ruleAppliesEvidence(found, "Book dinner, and tell Meera")).toBe(
      "A rule they set: any invoice over $5,000 goes to my accountant first\nIt leans on: Meera is my accountant\nThe job: Book dinner, and tell Meera"
    );
    expect(ruleAppliesQuestion(seedPrompts)).toMatchObject({
      id: "rule_applies",
      kind: "predicate",
    });
  });

  it.each([
    [0.05, "not"],
    [0.29, "not"],
    [0.3, "unsure"],
    [0.69, "unsure"],
    [0.7, "applies"],
    [0.98, "applies"],
  ] as const)("reads a chance of %f as %s", (probability, band) => {
    expect(
      ruleInJobBand({ id: "rule_applies", value: true, probability })
    ).toBe(band);
  });

  it("reads no answer, a refusal or a value with no chance as unread, never as no", () => {
    expect(ruleInJobBand(undefined)).toBe("unread");
    expect(
      ruleInJobBand({ id: "rule_applies", value: false, refused: true })
    ).toBe("unread");
    expect(ruleInJobBand({ id: "rule_applies", value: false })).toBe("unread");
  });
});
