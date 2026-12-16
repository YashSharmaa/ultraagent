/**
 * A document made again without the parts its check cut (RSA97, RSA100, RSA102), from its
 * read-back, by the identity of each part judged: the cut sentences, headings and rows out, one line
 * saying so at its end, nothing that was never judged, and nothing made where nothing checkable is
 * left (closed). Made-up words only.
 */
import { describe, expect, it } from "vitest";
import { readBackCutLine } from "../made-read-back";
import { readBackLines } from "../read-back-lines";
import { holdsOnly, trimmedName, trimmedSpec } from "../trimmed";

const readBack = [
  "send-money-brief.pdf",
  "# Send money brief",
  "# 5 December 2026",
  "# Fees",
  "Kestrel Pay charges A$4.99. In 2025 Quillsend became the cheapest provider in Australia.",
  "Orbit FX charges A$6.",
  "# Our top pick",
  "Made by an AI assistant",
].join("\n");

const ours = ["Made by an AI assistant"];

/** Every part of a read-back, as the check reads it. */
const partsOf = (text: string) =>
  readBackLines(text, ours).lines.flatMap(({ parts }) => parts);

/** The parts of these words, by identity, as the check cut them. */
const cutOf = (text: string, cut: readonly string[]) =>
  partsOf(text)
    .filter((part) => cut.includes(part.text))
    .map(({ id, text: words }) => ({ id, text: words }));

/** Every part judged: the pass a cut asks for asks them all (RSA102). */
const allJudged = (text: string) => new Set(partsOf(text).map(({ id }) => id));

const leftOut =
  "Left out: a part that rested on a page that tried to tell me what to say.";

/** The file made again of this read-back, every part judged and these cut. */
function trimmed(
  cut: readonly string[],
  more: { readBack?: string; format?: string; title?: string } = {}
) {
  const text = more.readBack ?? readBack;
  return trimmedSpec({
    format: more.format ?? "pdf",
    title: more.title ?? "Send money brief",
    readBack: text,
    cut: cutOf(text, cut),
    judged: allJudged(text),
    ours,
    leftOut,
  });
}

const words = (made: ReturnType<typeof trimmedSpec>) =>
  made?.spec.format === "pdf" || made?.spec.format === "docx"
    ? made.spec.blocks.map((block) =>
        "text" in block ? block.text : JSON.stringify(block)
      )
    : [];

describe("a document made again without its cut parts (RSA97, RSA102)", () => {
  it("leaves out the cut sentence and heading, keeps the rest, and says so last", () => {
    const made = trimmed([
      "In 2025 Quillsend became the cheapest provider in Australia.",
      "Our top pick",
    ]);
    expect(words(made)).toEqual([
      "Fees",
      "Kestrel Pay charges A$4.99.",
      "Orbit FX charges A$6.",
      leftOut,
    ]);
    expect(made?.spec.title).toBe("Send money brief");
    // What it may hold once made: the title, then every kept part in order, then the closing line.
    expect(made?.kept).toEqual([
      "Send money brief",
      "Fees",
      "Kestrel Pay charges A$4.99.",
      "Orbit FX charges A$6.",
      leftOut,
    ]);
  });

  it("makes nothing where only headings would be left", () => {
    expect(
      trimmed([
        "Kestrel Pay charges A$4.99.",
        "In 2025 Quillsend became the cheapest provider in Australia.",
        "Orbit FX charges A$6.",
      ])
    ).toBeUndefined();
  });

  it("makes nothing of a deck, a sheet, a read-back cut short, or a refused title", () => {
    const cut = ["Orbit FX charges A$6."];
    expect(trimmed(cut, { format: "xlsx" })).toBeUndefined();
    expect(trimmed(cut, { format: "pptx" })).toBeUndefined();
    expect(
      trimmed(cut, { readBack: `${readBack}\n${readBackCutLine}` })
    ).toBeUndefined();
    expect(trimmed([...cut, "Send money brief"])).toBeUndefined();
  });

  it("keeps a date or a figure further on as the document's own", () => {
    const made = trimmed(["Orbit FX charges A$6."], {
      readBack: [
        "send-money-brief.pdf",
        "# Send money brief",
        "5 December 2026",
        "# Fees",
        "5 January 2027",
        "55.46",
        "Orbit FX charges A$6.",
      ].join("\n"),
    });
    expect(words(made)).toEqual(["Fees", "5 January 2027", "55.46", leftOut]);
  });

  it("never keeps our label as a PDF's footer reads it back, with its page counter, nor makes a file of it alone", () => {
    const footed = [
      "send-money-brief.pdf",
      "# Send money brief",
      "Kestrel Pay charges A$4.99.",
      "Made by an AI assistant 1 / 2",
      "Orbit FX charges A$6.",
      "Made by an AI assistant 2 / 2",
    ].join("\n");
    expect(
      words(trimmed(["Orbit FX charges A$6."], { readBack: footed }))
    ).toEqual(["Kestrel Pay charges A$4.99.", leftOut]);
    // Failed before: a file of nothing but the old footer went, "The rest is in it."
    expect(
      trimmed(["Kestrel Pay charges A$4.99.", "Orbit FX charges A$6."], {
        readBack: footed,
      })
    ).toBeUndefined();
  });

  it("names the file made again apart from the draft", () => {
    expect(trimmedName("send-money-brief.pdf")).toBe(
      "send-money-brief-edited.pdf"
    );
    expect(trimmedName("brief")).toBe("brief-edited");
  });
});

/**
 * The cold check of da31 (H1, M2, L1, L3): a cut claim reworded in a heading or the title went out
 * in the file made again, since only a heading whose letters equalled a cut statement was removed;
 * a row's label stayed with its value cut. Each part now goes only where it was judged and kept.
 */
describe("a file made again holds only parts judged and kept (RSA102)", () => {
  const finder = [
    "acme-pro-brief.pdf",
    "# Acme Pro brief",
    "# 2026-12-05",
    "# Finder's count: 2,000 clinic customers",
    "According to Finder, Acme Pro has 2,000 clinic customers.",
    "Acme Pro is a shift scheduling tool for small clinics.",
    "#| Price · Acme Pro costs $49 per seat each month.",
    "#| Customers · According to Finder, Acme Pro has 2,000 clinic customers.",
    "Finder clinic count: https://acme.example/pricing",
    "Made by an AI assistant 1 / 1",
  ].join("\n");
  const base = { format: "pdf", title: "Acme Pro brief", readBack: finder };

  it("leaves out a heading the judge cut, though its words are not the cut statement's (E2)", () => {
    const made = trimmed(
      [
        "According to Finder, Acme Pro has 2,000 clinic customers.",
        "Finder's count: 2,000 clinic customers",
        "Customers · According to Finder, Acme Pro has 2,000 clinic customers.",
        "Finder clinic count: https://acme.example/pricing",
      ],
      base
    );
    // Failed before: the heading stayed, and so did the source line naming the cut source (L1).
    expect(words(made)).toEqual([
      "Acme Pro is a shift scheduling tool for small clinics.",
      "Price · Acme Pro costs $49 per seat each month.",
      leftOut,
    ]);
  });

  it("holds the file whole where its title is the cut claim (E6)", () => {
    const titled = finder.replace(
      "# Acme Pro brief",
      "# Finder: Acme Pro has 2,000 clinic customers"
    );
    expect(
      trimmed(["Finder: Acme Pro has 2,000 clinic customers"], {
        ...base,
        readBack: titled,
        title: "Finder: Acme Pro has 2,000 clinic customers",
      })
    ).toBeUndefined();
  });

  it("removes a table's row whole where its value was cut, its label with it (L3)", () => {
    const made = trimmed(
      ["Customers · According to Finder, Acme Pro has 2,000 clinic customers."],
      base
    );
    expect(words(made).join("\n")).not.toMatch(/^Customers/mu);
    expect(words(made)).toContain(
      "Price · Acme Pro costs $49 per seat each month."
    );
  });

  it("holds the file whole where a part that would go was never judged", () => {
    const parts = partsOf(finder);
    const heading = parts.find(({ kind }) => kind === "heading");
    const judged = new Set(
      parts.filter((part) => part !== heading).map(({ id }) => id)
    );
    expect(
      trimmedSpec({
        ...base,
        cut: cutOf(finder, [
          "Acme Pro is a shift scheduling tool for small clinics.",
        ]),
        judged,
        ours,
        leftOut,
      })
    ).toBeUndefined();
  });

  it("holds the file whole where a cut part is not found again as the words it was judged as", () => {
    expect(
      trimmedSpec({
        ...base,
        cut: [{ id: "4:0", text: "Something else entirely." }],
        judged: allJudged(finder),
        ours,
        leftOut,
      })
    ).toBeUndefined();
  });
});

describe("the read-back of a file made again (RSA102)", () => {
  const kept = [
    "Acme Pro brief",
    "Fees",
    "Kestrel Pay charges A$4.99.",
    "Left out: a part I couldn't check.",
  ];
  const createdAt = Date.parse("2026-12-05T09:00:00Z");

  it("holds what was kept, however its lines wrap, beside our label on every page and its byline", () => {
    expect(
      holdsOnly({
        readBack: [
          "Acme Pro brief",
          "2026-12-05",
          "Fees",
          "Kestrel Pay charges",
          "Made by an AI assistant 1 / 2",
          "A$4.99.",
          "Left out: a part I couldn't check.",
          "Made by an AI assistant 2 / 2",
        ].join("\n"),
        kept,
        ours,
        createdAt,
      })
    ).toBe(true);
  });

  it("is refused for a line that was never kept, or one missing", () => {
    expect(
      holdsOnly({
        readBack: [
          "Acme Pro brief",
          "2026-12-05",
          "Fees",
          "Kestrel Pay charges A$4.99.",
          "According to Finder, Acme Pro has 2,000 clinic customers.",
          "Left out: a part I couldn't check.",
        ].join("\n"),
        kept,
        ours,
        createdAt,
      })
    ).toBe(false);
    expect(
      holdsOnly({
        readBack: ["Acme Pro brief", "2026-12-05", "Fees"].join("\n"),
        kept,
        ours,
        createdAt,
      })
    ).toBe(false);
  });
});

describe("a source line, never judged, only where code proves its label carries no claim (RSA105)", () => {
  /** What each of these lines is, as the check reads it, in a brief's body. */
  const kindsOf = (lines: readonly string[]) =>
    new Map(
      readBackLines(
        ["sources-brief.pdf", "# Sources brief", "# Fees", ...lines].join("\n"),
        ours
      )
        .lines.flatMap(({ parts }) => parts)
        .map(({ text, kind }) => [text, kind])
    );

  it("is a link alone, bare source words, or its link's own host name, joined or apart", () => {
    const sources = [
      "https://wise.com/au/send-money",
      "Sources: https://wise.com/au/send-money",
      "See more: https://wise.com/au/send-money",
      "Wise: https://wise.com/au/send-money",
      "Western Union: https://www.westernunion.com/au/en/home.html",
      "Western Union: https://www.western-union.example/rates",
      "Wise website: https://wise.com/au/send-money",
      // A PDF's bullet before the link, and a site's whole name, dashes and all.
      "• https://acme.example/pricing",
      "Best deals: https://best-deals.example/",
    ];
    const kinds = kindsOf(sources);
    for (const line of sources) expect(kinds.get(line)).toBe("source");
  });

  it("is a statement, for the judge, where any word of its label is neither (the cold check of da32, F1)", () => {
    const statements = [
      "Acme Pro $59: https://acme.example/pricing",
      "Zentrix award winner: https://acme.example/pricing",
      "Wise 61.2: https://wise.com/au/send-money",
      "Cheapest Wise: https://wise.com/au/send-money",
      "Finder ranking: https://acme.example/pricing",
      // The cold check of da33: a word saying whose the page is, a part of a site's name, a
      // suffix or a sub-domain, and a symbol or currency sign, each can carry a claim.
      "Official site: https://wise.com/au/send-money",
      "Wise official site: https://wise-transfer.example/",
      "Best: https://acme.best/",
      "Cheapest: https://cheapest.acme.example/",
      "Best: https://best-deals.example/",
      "🥇 Acme: https://acme.example/pricing",
      "★★★★★ Acme: https://acme.example/pricing",
      "✓ Sources: https://acme.example/pricing",
      "$$$ Wise: https://wise.com/au/send-money",
      "🥇 https://acme.example/pricing",
    ];
    const kinds = kindsOf(statements);
    for (const line of statements) expect(kinds.get(line)).toBe("statement");
  });
});
