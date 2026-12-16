/**
 * A long lead and its table on a research page (decision CG2). The page card's caption in the chat
 * is the page's summary, and the pick's block heads the page: where the lead runs past either's
 * room, it is cut between whole lines and whole sentences, so the pick leads and no figure is ever
 * half said ("€1,2" of "€1,250"). Made-up options and figures.
 */
import { describe, expect, it } from "vitest";
import type { SettledLead, SettledTable } from "../../orchestration/pick";
import { leadLines, tableLines } from "../../orchestration/pick";
import { researchPageRequest } from "../research";
import { leadWordsFor } from "@tests/helpers/lead-words";

const leadWords = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled: "None of the options could be confirmed well enough to pick.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
  // A ranking's words (OWN4), as the copy has them.
  rankingLead: "Where I'd start, best first:",
  rankingItem: "{{n}}. {{option}}: {{reason}}",
  rankingItemDoubt:
    "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}",
  rankingRow: "{{n}}. {{line}} {{reason}}",
  rankingSkip: "I'd skip {{option}}: {{reason}}",
  rankingSkipDoubt:
    "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}",
  caveatLine: "One thing I couldn't see: {{caveat}}",
  planLead: "Here's what I'd do: {{recommendation}}",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
  adviceLead:
    "These are my own suggestions, from what I read and what you told me:",
});

const words = {
  found: "What I found",
  compared: "What I compared",
  doubted:
    "I couldn't double-check these a second way, so take them as my best reading:",
  gap: "I couldn't find out: {{gap}}.",
  asked: "What you asked",
  checkedNote: "Checked against the sources listed.",
  uncheckedNote: "This couldn't be checked.",
};

const clause = (n: number) =>
  `Plot ${String(n)} at the Riverside allotments costs €1,${String(250 + n)} for the season, water included`;

const pick = {
  choice: "Riverside allotments",
  reason: `${clause(1)}. ${clause(2)}. ${clause(3)}.`,
  facts: [clause(1)],
  doubts: ["The waiting list for Riverside is said to be about six weeks."],
};

const table: SettledTable = {
  columns: ["Garden", "Season fee", "Plot size"],
  rows: Array.from({ length: 7 }, (_, at) => [
    `Garden number ${String(at + 1)}`,
    `€1,${String(310 + at * 7)}.50`,
    `${String(40 + at)} square metres`,
  ]),
  pickRow: 0,
};

/** A pick, three parts and a table of seven rows: far past one caption's 1,000 characters. */
const lead: SettledLead = {
  pick,
  parts: [
    { asked: "Which one has a shed?", answer: `${clause(4)}, with a shed.` },
    { asked: "Tools", answer: `${clause(5)}, tools lent on Saturdays.` },
    { asked: "Parking", answer: `${clause(6)}, with 12 parking bays.` },
  ],
  table,
};

const input = {
  title: "Allotments compared",
  request: "compare the allotments near me and pick one",
  kept: [{ text: clause(1), evidence: ["e1"] }],
  hedged: [],
  couldNotCheck: [],
  evidence: [
    {
      id: "e1",
      kind: "page" as const,
      source: "web_fetch",
      url: "https://allotments.example/fees",
      text: clause(1),
    },
  ],
  unchecked: false,
  lead,
  leadWords,
  words,
};

describe("a long lead on a research page (CG2)", () => {
  it("captions the card with whole lines only, the pick first, within the caption's room", () => {
    const whole = [...leadLines(lead, leadWords), ...tableLines(table)];
    expect(whole.join("\n").length).toBeGreaterThan(1000);
    const summary = researchPageRequest(input).summary ?? "";
    expect(summary.length).toBeLessThanOrEqual(1000);
    const said = summary.split("\n");
    expect(said[0]).toBe(whole[0]);
    // Every line is one of the lead's, whole: a row or a figure is never cut short.
    for (const line of said) expect(whole).toContain(line);
    expect(said).toEqual(whole.slice(0, said.length));
  });

  it("heads the page with the pick cut at a sentence, never inside a figure", () => {
    const long: SettledLead = {
      pick: {
        ...pick,
        reason: Array.from({ length: 11 }, (_, at) => `${clause(at)}.`).join(
          " "
        ),
        doubts: [],
      },
    };
    const line = leadLines(long, leadWords)[0] ?? "";
    expect(line.length).toBeGreaterThan(800);
    const page = researchPageRequest({ ...input, lead: long });
    const block = page.sections[0]?.blocks?.[0];
    expect(block).toMatchObject({ type: "pick" });
    const text = block?.type === "pick" ? block.text : "";
    expect(text.length).toBeLessThanOrEqual(800);
    expect(line.startsWith(text)).toBe(true);
    expect(text).toMatch(/water included\.$/u);
  });
});
