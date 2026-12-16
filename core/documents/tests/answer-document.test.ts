/**
 * OWN49: an ask that needs detail gets its whole answer as a document, in order: what was asked,
 * the recommendation first, each question under its own heading with its fuller answer, the
 * plan's steps, what it rests on with its sources' numbers, what could not be confirmed of their
 * ask, and the sources at the end. A judgment is said as ours once. A made-up product and figures.
 */
import { describe, expect, it } from "vitest";
import { heldTableLine } from "../../compute/figures";
import { documentSpecSchema } from "../../ports/document";
import type { SettledLead } from "../../orchestration/pick";
import type { EvidenceItem } from "../../orchestration/report";
import { answerDocument } from "../answer-document";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled: "I haven't named a pick.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
  rankingLead: "Where I'd start, best first:",
  rankingItem: "{{n}}. {{option}}: {{reason}}",
  rankingItemDoubt: "{{n}}. {{option}} (unchecked): {{reason}}",
  rankingRow: "{{n}}. {{line}} {{reason}}",
  rankingSkip: "I'd skip {{option}}: {{reason}}",
  rankingSkipDoubt: "I'd skip {{option}} (unchecked): {{reason}}",
  caveatLine: "One thing I couldn't see: {{caveat}}",
  planLead: "Here's what I'd do: {{recommendation}}",
  adviceLead: "These are my own suggestions:",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
});

const evidence: EvidenceItem[] = [
  {
    id: "p1",
    kind: "page",
    source: "web_fetch",
    url: "https://loomhand.example/",
    text: "Loomhand\nFills cancelled wheel slots from your waitlist. £29 a month.",
  },
];
const kept = [
  { text: "Studios in Leeds pay £29 a month for Loomhand.", evidence: ["p1"] },
];
const lead: SettledLead = {
  plan: {
    recommendation:
      "Start with the 3 studios in Leeds that already use Loomhand.",
    steps: [
      "Ask each studio for a short quote.",
      "Post that quote where studio owners talk.",
    ],
  },
  parts: [
    {
      asked: "What is our value prop?",
      answer: "Cancelled wheel slots filled from the waitlist.",
      detail:
        "Owners chase waitlists by hand today. Loomhand does it for £29 a month.",
      advice: true,
    },
    {
      asked: "Who do we target?",
      answer: "Owners who run a waitlist.",
      advice: true,
    },
    { asked: "What do rivals charge?" },
  ],
};

/** The plane's own copy for what nothing read could confirm, as the page says it (DDD3, JN5). */
const unconfirmed = {
  doubted:
    "I couldn't double-check these a second way, so take them as my best reading:",
  gap: "I couldn't find out: {{gap}}.",
};

function made(over: Partial<Parameters<typeof answerDocument>[0]> = {}) {
  return answerDocument({
    title: "Loomhand outreach strategy",
    request: "How do we get our first closed beta studios?",
    lead,
    words,
    kept,
    hedged: [],
    couldNotCheck: [],
    evidence,
    checkedAt: Date.UTC(2026, 10, 30),
    unchecked: false,
    unconfirmed,
    ...over,
  });
}

/** Each block as one line: a heading as "# words", any other by its words. */
function outline(spec: ReturnType<typeof made>["spec"]) {
  return spec.blocks.map((block) =>
    block.type === "heading"
      ? `# ${block.text}`
      : block.type === "bullets"
        ? block.items.join(" | ")
        : block.type === "table"
          ? block.columns.join(" | ")
          : block.text
  );
}

describe("the whole answer as a document (OWN49)", () => {
  it("puts the recommendation first, each question under its own heading, the steps, what it rests on and the sources last", () => {
    const { spec } = made();
    expect(documentSpecSchema.safeParse(spec).success).toBe(true);
    expect(outline(spec)).toEqual([
      "What was asked: How do we get our first closed beta studios?",
      "# Recommendation",
      "Start with the 3 studios in Leeds that already use Loomhand.",
      "What I suggest here is my own read of what I found and what you told me. The findings it rests on are listed below with their sources.",
      "# What is our value prop",
      "Cancelled wheel slots filled from the waitlist.",
      "Owners chase waitlists by hand today. Loomhand does it for £29 a month.",
      "# Who do we target",
      "Owners who run a waitlist.",
      "# What do rivals charge",
      "What do rivals charge: I couldn't find this in what I read.",
      "# The plan, step by step",
      "1. Ask each studio for a short quote. | 2. Post that quote where studio owners talk.",
      "# What this rests on",
      "Studios in Leeds pay £29 a month for Loomhand. [1]",
      "# Sources",
      "[1] Loomhand: https://loomhand.example/",
      "Checked on 2026-11-30 against the sources listed, as they read that day. Sources change.",
    ]);
  });

  it("says a judgment as ours once, and labels no line", () => {
    const text = outline(made().spec).join("\n");
    expect(text.match(/my own read/gu)).toHaveLength(1);
    expect(text).not.toContain("(my suggestion)");
  });

  it("says only what is so where nothing it holds rests on a page (d30-check)", () => {
    // A plan resting on what they told us alone: no finding is listed and no source was read, so
    // the document claims neither findings below nor a check against sources.
    const lines = outline(made({ kept: [] }).spec);
    expect(lines).toContain(
      "What I suggest here is my own read of what I found and what you told me."
    );
    expect(lines.join("\n")).not.toContain("listed below");
    expect(lines.join("\n")).not.toContain("against the sources listed");
    expect(lines.at(-1)).toBe(
      "Made on 2026-11-30. Nothing in it rests on a page I read."
    );
  });

  it("says what could not be found out of their ask as one line, never a list under its own heading (DDD3)", () => {
    expect(outline(made().spec)).not.toContain("couldn't");
    const said = outline(
      made({
        couldNotCheck: [
          "What rivals charge studios in Leeds.",
          "Rent in Bradford",
        ],
      }).spec
    );
    expect(said).not.toContain("# What I couldn't confirm");
    expect(said).toContain(
      "I couldn't find out: What rivals charge studios in Leeds."
    );
    // One line: the second gap is not listed.
    expect(said).not.toContain("Rent in Bradford");
  });

  it("says the doubted findings' lead-in and the gap in the market's own copy, the page's key (JN5)", () => {
    const said = outline(
      made({
        hedged: [{ text: "Its launch day may be full.", evidence: [] }],
        couldNotCheck: ["What rivals charge studios in Leeds."],
        unconfirmed: {
          doubted: "Read once only, so hold these loosely:",
          gap: "Still open: {{gap}}.",
        },
      }).spec
    );
    expect(said).toContain("Read once only, so hold these loosely:");
    expect(said).toContain("Still open: What rivals charge studios in Leeds.");
    expect(said.join("\n")).not.toContain("double-check these");
    expect(said.join("\n")).not.toContain("I couldn't find out");
  });

  it("says the gap the message says, never our own figure check's line ahead of it (CNX1)", () => {
    const said = outline(
      made({
        couldNotCheck: [heldTableLine, "What rivals charge studios in Leeds."],
      }).spec
    );
    expect(said).toContain(
      "I couldn't find out: What rivals charge studios in Leeds."
    );
    expect(said.join("\n")).not.toContain("do not add up");
  });

  it("leads with a ranking's first item or a pick where no plan stood, and draws a comparison as a table", () => {
    const ranked = made({
      lead: {
        ranking: {
          items: [
            { option: "Leeds studios", reason: "They already pay." },
            { option: "Forum owners", reason: "They chase by hand." },
          ],
        },
        table: {
          columns: ["Where", "Price"],
          rows: [
            ["Leeds", "£29"],
            ["Forum", "£0"],
          ],
        },
      },
    });
    const lines = outline(ranked.spec);
    expect(lines.slice(1, 3)).toEqual([
      "# Recommendation",
      "Leeds studios: They already pay.",
    ]);
    expect(lines).toContain("Where | Price");
    expect(documentSpecSchema.safeParse(ranked.spec).success).toBe(true);
  });

  it("says the pick with what it turns on, and that none can be called, as the chat and the page do (CNX2)", () => {
    const picked = outline(
      made({
        lead: {
          pick: {
            choice: "Product Hunt",
            reason: "Product Hunt lets people try it the moment they land.",
            facts: ["Product Hunt lets people try it the moment they land."],
            doubts: [],
            condition: "Show HN rules out a waitlist.",
          },
        },
      }).spec
    );
    expect(picked.slice(1, 3)).toEqual([
      "# Recommendation",
      "My pick: Product Hunt. Product Hunt lets people try it the moment they land. It turns on this: Show HN rules out a waitlist.",
    ]);
    const none = made({
      lead: { pick: "unsettled", noCall: true, compared: true },
    });
    expect(outline(none.spec).slice(1, 3)).toEqual([
      "# Recommendation",
      words.pickNoCall,
    ]);
    expect(none.mustHold).toContain(words.pickNoCall);
  });

  it("says that the things compared were ours, where they named none (DDD1, CNX6)", () => {
    const lines = outline(
      made({
        lead: {
          derived: true,
          compared: true,
          table: { columns: ["Where", "Price"], rows: [["Leeds", "£29"]] },
        },
      }).spec
    );
    expect(lines).toContain(words.pickDerived);
    // With no table and no pick's reason, nothing compared is shown, and it is not said (PBU11).
    const held = outline(
      made({ lead: { derived: true, compared: true, pickHeld: true } }).spec
    );
    expect(held).not.toContain(words.pickDerived);
  });

  it("keeps a row with nothing in it in its own table, not found, as the page's table does (PBU9)", () => {
    const spec = made({
      lead: {
        compared: true,
        table: {
          columns: ["Option", "Price"],
          rows: [
            ["Leeds", "£29"],
            ["York", "Not found"],
          ],
          saysNothing: [1],
        },
      },
    }).spec;
    expect(JSON.stringify(spec)).toContain('["York","Not found"]');
  });

  it("says the doubt under a pick, marked, as the chat does (CNX2)", () => {
    const lines = outline(
      made({
        lead: {
          pick: {
            choice: "Product Hunt",
            reason: "Product Hunt lets people try it now.",
            facts: ["Product Hunt lets people try it now."],
            doubts: ["Its launch day may be full"],
          },
        },
      }).spec
    );
    expect(lines).toContain(
      "I couldn't double-check this part a second way: Its launch day may be full."
    );
  });

  it("names the words a made copy has to read back as holding", () => {
    expect(made().mustHold).toEqual([
      "Start with the 3 studios in Leeds that already use Loomhand.",
      "Cancelled wheel slots filled from the waitlist.",
      "Owners who run a waitlist.",
      "Ask each studio for a short quote.",
      "Post that quote where studio owners talk.",
    ]);
  });
});
