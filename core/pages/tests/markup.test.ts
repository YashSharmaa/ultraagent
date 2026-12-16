/**
 * No markup reaches a caption or a summary (OS-2). The replay's S05 card showed a pipe table and a
 * literal "[Account](https://…)" as its caption. A table written as markup in a summary or in words
 * becomes a table block; a link written as markup keeps its label in the words and its address on
 * the page's sources. Made-up pages: a German price list, and a table with no border in Hindi.
 */
import { describe, expect, it } from "vitest";
import { assemblePage, tablesIn } from "../assemble";
import { pageInputSchema, storedPageSchema } from "../model";

const options = {
  checkedAt: 1,
  until: 2,
  madeBy: "made by Testbot",
  seen: new Map(),
  leftOff: { email: "[email left off]", number: "[number left off]" },
} as const;

describe("markup in a page's words (OS-2)", () => {
  it("turns a summary's pipe table into a table block, and keeps its words as the summary", () => {
    const page = assemblePage(
      pageInputSchema.parse({
        kind: "comparison",
        title: "Konten im Vergleich",
        summary:
          "Drei Konten, nach Gebühren.\n| Konto | Gebühr | Wechselkurs |\n|---|---|---|\n| Nordbank | 0 € | 1,2 % |\n| Alpenkasse | 4 € | 0,5 % |",
        sections: [
          {
            heading: "Einzelheiten",
            blocks: [{ type: "text", text: "Siehe unten." }],
          },
        ],
      }),
      options
    );
    expect(storedPageSchema.safeParse(page).success).toBe(true);
    expect(page.summary).toBe("Drei Konten, nach Gebühren.");
    expect(page.sections[0]?.blocks[0]).toEqual({
      type: "table",
      caption: undefined,
      columns: ["Konto", "Gebühr", "Wechselkurs"],
      rows: [
        ["Nordbank", "0 €", "1,2 %"],
        ["Alpenkasse", "4 €", "0,5 %"],
      ],
      highlight: undefined,
    });
  });

  it("turns a borderless table inside words into a table block, the words around it kept", () => {
    expect(
      tablesIn(
        "नीचे देखें:\nशहर | किराया | दूरी\nपुणे | ₹900 | 12 किमी\nनासिक | ₹1,400 | 30 किमी\nबस इतना ही।"
      )
    ).toEqual([
      { type: "text", text: "नीचे देखें:" },
      {
        type: "table",
        columns: ["शहर", "किराया", "दूरी"],
        rows: [
          ["पुणे", "₹900", "12 किमी"],
          ["नासिक", "₹1,400", "30 किमी"],
        ],
      },
      { type: "text", text: "बस इतना ही।" },
    ]);
  });

  it("turns a borderless table of two columns into a table block where a rule line marks it (OX16)", () => {
    expect(
      tablesIn("Fees:\nBank | Fee\n--- | ---\nWise | 0.6%\nHDFC | ₹1,250")
    ).toEqual([
      { type: "text", text: "Fees:" },
      {
        type: "table",
        columns: ["Bank", "Fee"],
        rows: [
          ["Wise", "0.6%"],
          ["HDFC", "₹1,250"],
        ],
      },
    ]);
  });

  it("leaves a lone pipe, or a line that is no table, as words", () => {
    expect(tablesIn("Open 9 | close 6")).toEqual([
      { type: "text", text: "Open 9 | close 6" },
    ]);
    expect(tablesIn("a | b | c")).toEqual([
      { type: "text", text: "a | b | c" },
    ]);
  });

  it("keeps a link's label in the words and its address among the sources", () => {
    const page = assemblePage(
      pageInputSchema.parse({
        kind: "research",
        title: "Accounts",
        summary:
          "Open the [startup account](https://bank.example/startup) first.",
        sections: [
          {
            heading: "Fees",
            blocks: [
              {
                type: "text",
                text: "See the [fee page](https://bank.example/fees).",
              },
            ],
          },
        ],
      }),
      options
    );
    expect(page.summary).toBe("Open the startup account first.");
    expect(JSON.stringify(page.sections)).not.toContain("](");
    expect(page.sources.map((source) => source.url)).toEqual([
      "https://bank.example/startup",
      "https://bank.example/fees",
    ]);
  });
});
