/**
 * The figures of a made file, as the simple design reads them (decisions MFF1 to MFF5): their own
 * figures however they write them, the files they sent as theirs, a Word file's or a PDF's prose
 * traced section by section, and how many figures stood, for the line a marked file ends on.
 * Matching a read stays the base's digest. Made-up figures throughout.
 */
import { describe, expect, it } from "vitest";
import {
  groundNumbers,
  groundingFindings,
  numberGroupsOfSpec,
} from "@core/design/grounding";
import type { NumberSources } from "@core/design/grounding";
import { documentSpecSchema } from "@core/ports/document";
import { everyTheirFileIn } from "@agent/lib/orchestration/their-files";
import type { SentToCoordinator } from "@agent/lib/orchestration/their-files";
import { documentFrameClose, documentFrameOpen } from "@core/media/notes";

const told = (
  own: string,
  more: Partial<NumberSources> = {}
): NumberSources => ({
  own,
  forwarded: "",
  heard: "",
  inRead: () => false,
  readAnything: false,
  unseen: false,
  ...more,
});

const budget = [
  { where: "sheet Budget", texts: ["Item", "Amount"], values: [1200, 400] },
];

const unbacked = (result: ReturnType<typeof groundNumbers>) =>
  [...result.invented, ...result.unchecked].map((item) => item.shown);

describe("their own figures in any writing (MFF4)", () => {
  it.each([
    ["a German budget", "Miete 1.200 €, Essen 400 €"],
    ["a space-grouped one", "rent 1 200, food 400"],
    ["a no-break-space one", "rent 1 200, food 400"],
    ["a Hindi one in Devanagari digits", "किराया १२००, खाना ४००"],
  ])("%s is theirs", (_case, words) => {
    const result = groundNumbers(budget, told(words));
    expect(unbacked(result)).toEqual([]);
    expect(result.backed).toBe(2);
  });

  it("a forward's and a voice note's figures are theirs too", () => {
    const result = groundNumbers(
      budget,
      told("make it a sheet", { forwarded: "Rent 1.200", heard: "food 400" })
    );
    expect(unbacked(result)).toEqual([]);
  });

  it("an English decimal still reads as it is", () => {
    const result = groundNumbers(
      [{ where: "the slide", texts: ["Growth 1.2%"] }],
      told("growth was 1.2%")
    );
    expect(result.backed).toBe(1);
  });
});

describe("a file they sent is theirs (MFF2)", () => {
  it("its cells, comma against comma, back the sheet made from it", () => {
    const result = groundNumbers(
      [
        {
          where: "sheet Spending",
          texts: ["Item"],
          values: [320, 410, 385, 1115],
        },
      ],
      told("chart my spending", {
        files: ["Item,Jan,Feb,Mar\nGroceries,320,410,385"],
        unseen: true,
        readAnything: true,
      })
    );
    expect(unbacked(result)).toEqual([]);
    expect(result.backed).toBe(4);
  });

  it("every send's files, not only the newest, and never a tool's result", () => {
    const file = (name: string, words: string) =>
      `They attached a PDF called "${name}".\n${documentFrameOpen}\n${words}\n${documentFrameClose}`;
    const messages: SentToCoordinator = [
      {
        role: "user",
        content: [{ type: "text", text: file("bill.pdf", "Total 1,200") }],
      },
      { role: "assistant", content: [{ type: "text", text: "Got it." }] },
      {
        role: "user",
        content: [{ type: "text", text: file("menu.pdf", "Soup 12") }],
      },
      { role: "assistant", content: [{ type: "text", text: "Noted." }] },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "read-1",
            toolName: "web_fetch",
            output: { type: "json", value: { text: file("page.pdf", "999") } },
          },
        ],
      },
      {
        role: "user",
        content: [{ type: "text", text: "Make a sheet of the bill" }],
      },
    ];
    const files = everyTheirFileIn(messages);
    expect(files).toEqual(["Total 1,200", "Soup 12"]);
  });
});

describe("a Word file's or a PDF's prose is traced (MFF5)", () => {
  const spec = documentSpecSchema.parse({
    format: "pdf",
    title: "Made-up report",
    blocks: [
      { type: "paragraph", text: "Sales reached $4,210 in March." },
      { type: "heading", text: "Example", level: 2 },
      {
        type: "paragraph",
        text: "Illustrative figures only: churn of 12% on $9,800.",
      },
      { type: "heading", text: "Costs", level: 2 },
      { type: "bullets", items: ["Travel $640"] },
      {
        type: "table",
        columns: ["Item", "Cost"],
        rows: [
          ["Hosting", 1250],
          ["See [the plan 77](https://example.com/plan/99999)", null],
        ],
      },
    ],
  });

  it("a section to each heading, its lists, its table's cells and link labels; an illustrative one excused", () => {
    const groups = numberGroupsOfSpec(spec);
    expect(groups.map((group) => group.where)).toEqual([
      "the document",
      'the section "Example"',
      'the section "Costs"',
    ]);
    const result = groundNumbers(groups, told("sales were $4,210 in March"));
    expect(unbacked(result)).toEqual(["$640", "77", "1250"]);
    expect(result.backed).toBe(1);
  });

  it("a Word file the same way", () => {
    const word = documentSpecSchema.parse({ ...spec, format: "docx" });
    expect(numberGroupsOfSpec(word)).toHaveLength(3);
    expect(numberGroupsOfSpec(word)).toEqual(numberGroupsOfSpec(spec));
  });
});

describe("a long unbroken text is read in time (the bound)", () => {
  it("400,000 characters of one run in a file of theirs and in their words, and a figure after it still stands", () => {
    const run = "9".repeat(200_000) + "a".repeat(200_000);
    const started = performance.now();
    const result = groundNumbers(
      [{ where: "the slide", texts: ["Rent 1200"] }],
      told(run, { files: [`${run} Rent,1200`] })
    );
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result.backed).toBe(1);
  });
});

// The fix round's cases (decisions MFF6 to MFF13): each failed on e833689fc.

describe("their own numbers in more ways they write them (MFF6)", () => {
  it.each([
    [
      "a negative cell from a typed figure",
      "salary 5000, rent 1200, food 400",
      { texts: [], values: [5000, -1200, -400, 3400] },
      [],
    ],
    [
      "a csv debit they sent",
      "make a sheet of my bank file",
      { texts: [], values: [-1200.5, -45.2] },
      ["Date,Item,Amount\n1 May,Rent,-1200.50\n2 May,Food,-45.20"],
    ],
    [
      "a percent column",
      "margin 42% and 38%",
      { texts: [], values: [0.42, 0.38] },
      [],
    ],
    [
      "a Japanese budget, digits against letters",
      "家賃1200円、食費400円",
      { texts: [], values: [1200, 400] },
      [],
    ],
    [
      "full-width digits and comma",
      "家賃１，２００円",
      { texts: [], values: [1200] },
      [],
    ],
    ["a Thai one", "ค่าเช่า1200บาท", { texts: [], values: [1200] }, []],
    [
      "a Swiss apostrophe",
      "Miete 1'200 CHF",
      { texts: [], values: [1200] },
      [],
    ],
    [
      "a typographic apostrophe",
      "Miete 1’200 CHF",
      { texts: [], values: [1200] },
      [],
    ],
    ["a thin space", "rent 1 200", { texts: [], values: [1200] }, []],
    [
      "Arabic digits and separator",
      "الإيجار ١٬٢٠٠",
      { texts: [], values: [1200] },
      [],
    ],
    [
      "an Arabic decimal sign",
      "النسبة ١٢٫٥",
      { texts: ["12.5%"], values: [] },
      [],
    ],
    [
      "a German decimal comma",
      "Zinssatz 12,5 und Gebühr 3,75",
      { texts: ["12.5%", "3.75"], values: [] },
      [],
    ],
    ["euros and cents", "Kosten 12,50 €", { texts: ["12.50"], values: [] }, []],
    [
      "a typed comma list",
      "my costs: 1200,400,90",
      { texts: [], values: [1200, 400, 90] },
      [],
    ],
    [
      "a typed list of three",
      "Groceries 320,410,385",
      { texts: [], values: [320, 410, 385] },
      [],
    ],
    [
      "their figure the file writes the German way",
      "rent 1200",
      { texts: ["Miete: 1.200 €"], values: [] },
      [],
    ],
    [
      "their figure the file writes the French way",
      "rent 1200",
      { texts: ["Loyer : 1 200 €"], values: [] },
      [],
    ],
    [
      "their rate the file writes with a decimal comma",
      "rate 12.5%",
      { texts: ["Taux : 12,5 %"], values: [] },
      [],
    ],
  ])("%s", (_case, own, sheet, files) => {
    const result = groundNumbers(
      [{ where: "sheet Budget", ...sheet }],
      told(own, { files })
    );
    expect(result.invented).toEqual([]);
    expect(result.unchecked).toEqual([]);
  });

  it("a figure nobody gave is still told, written any way", () => {
    const result = groundNumbers(
      [{ where: "the slide", texts: ["Taux : 14,5 %", "Loyer : 1 900 €"] }],
      told("rate 12.5%, rent 1200")
    );
    expect(result.invented.map((item) => item.shown)).toEqual(["14", "900"]);
  });
});

describe("a date is not a figure (MFF7)", () => {
  const pdf = (blocks: readonly unknown[]) =>
    numberGroupsOfSpec(
      documentSpecSchema.parse({ format: "pdf", title: "Made", blocks })
    );
  const paragraph = (text: string) => ({ type: "paragraph", text });

  it.each([
    [
      "an ordinal they typed, the file writes the day",
      "offsite on the 15th of March, starts 9am",
      [
        { type: "heading", text: "Offsite agenda", level: 1 },
        paragraph("Saturday 15 March, from 9am."),
      ],
    ],
    [
      "a bare ordinal they typed",
      "dinner on the 19th",
      [paragraph("Dinner is on Friday 19 December")],
    ],
    [
      "a letter's date",
      "write me a cover letter",
      [paragraph("12 December 2026"), paragraph("December 12, 2026")],
    ],
    [
      "an itinerary's days",
      "plan my tokyo trip",
      [
        { type: "heading", text: "Tokyo, 14 to 17 March", level: 1 },
        paragraph("15 March: Asakusa"),
        paragraph("16th March: Shibuya"),
        paragraph("Mar 17: fly home"),
      ],
    ],
    [
      "a trip's day numbers",
      "Plan a 14-day trip",
      [paragraph("Day 12: Kyoto temples. Day 14: fly home. Night 3 in Nara.")],
    ],
    [
      "a range written short",
      "make a summary of the trip",
      [paragraph("Melbourne, 12 to 15 Dec, and 3-5 Jan.")],
    ],
    // No month beside it, so only the weekday reads it as a date (the fix check's CF1-3).
    [
      "a weekday and its day, with no month",
      "book dinner this week",
      [paragraph("Dinner is on Friday 19, at the usual place.")],
    ],
    // Their words are read once more with a day in words kept, so their day backs a made count
    // (MFF7); the made file's own days are never read so.
    [
      "their day beside a month backs the same number in the file",
      "dinner on 15 March",
      [paragraph("We are 15 at the table.")],
    ],
  ])("%s", (_case, own, blocks) => {
    const result = groundNumbers(pdf(blocks), told(own));
    expect(unbacked(result)).toEqual([]);
  });

  it("their 21st backs a caption's 21 March, and a count beside a word that is no month stays a figure", () => {
    const result = groundNumbers(
      [
        { where: "the caption", texts: ["Your invite for 21 March"] },
        {
          where: "the document",
          texts: ["She scored 12 marks and 15 junk mails."],
        },
      ],
      told("the party is on March 21st")
    );
    expect(unbacked(result)).toEqual(["12", "15"]);
  });

  it("a head count nobody gave is still told", () => {
    const result = groundNumbers(
      pdf([
        paragraph("Held on 3 March. Attendees: 14. Next meeting 17 March."),
      ]),
      told("minutes of today's meeting")
    );
    expect(unbacked(result)).toEqual(["14"]);
  });
});

describe("a total worked from the file's own figures, in the caption or another section (MFF8)", () => {
  it("a caption's total of a sheet's backed rows is backed", () => {
    const result = groundNumbers(
      [
        { where: "sheet Budget", texts: [], values: [1850, 600, 45, 30] },
        {
          where: "the caption",
          texts: ["Your monthly budget: $2,525 in all"],
          prose: true,
        },
      ],
      told("rent 1850, groceries 600, phone 45, gym 30")
    );
    expect(unbacked(result)).toEqual([]);
    expect(result.backed).toBe(5);
  });

  it("a Word file's summary of its costs table is backed", () => {
    const groups = numberGroupsOfSpec(
      documentSpecSchema.parse({
        format: "docx",
        title: "Budget",
        blocks: [
          { type: "heading", text: "Costs", level: 2 },
          {
            type: "table",
            columns: ["Item", "Cost"],
            rows: [
              ["Rent", 1200],
              ["Food", 400],
            ],
          },
          { type: "heading", text: "Summary", level: 2 },
          { type: "paragraph", text: "Altogether that is $1,600 a month." },
        ],
      })
    );
    const result = groundNumbers(groups, told("rent 1200, food 400"));
    expect(unbacked(result)).toEqual([]);
  });

  it("a slide's figure worked from another slide's is never backed, only untraced; a growth nobody gave stays told", () => {
    const result = groundNumbers(
      [
        { where: "the slide A", texts: ["Rent 1200", "Food 400"] },
        { where: "the slide B", texts: ["In all 1600"] },
        {
          where: "the caption",
          texts: ["Revenue up 12% to $53,760"],
          prose: true,
        },
      ],
      told("rent 1200, food 400, revenue 48000")
    );
    expect(result.unchecked.map((item) => item.shown)).toEqual(["1600"]);
    expect(result.invented.map((item) => item.shown)).toEqual([
      "12%",
      "$53,760",
    ]);
  });
});

describe("only a line that says its figures are illustrative excuses a section (MFF9)", () => {
  it("a bare 'not hypothetical' excuses nothing; 'Illustrative figures' does", () => {
    const section = (text: string) =>
      numberGroupsOfSpec(
        documentSpecSchema.parse({
          format: "pdf",
          title: "Q3",
          blocks: [
            { type: "paragraph", text: "Revenue grew 37% to $4.2m in Q3." },
            { type: "paragraph", text },
          ],
        })
      );
    expect(
      unbacked(
        groundNumbers(
          section("The churn risk is not hypothetical."),
          told("write it up")
        )
      )
    ).toEqual(["37%", "$4.2m"]);
    expect(
      unbacked(
        groundNumbers(
          section("Illustrative figures only."),
          told("write it up")
        )
      )
    ).toEqual([]);
  });

  it("the words told name the place's own kind, never a slide on a page or a caption", () => {
    const findings = groundingFindings(
      groundNumbers(
        [
          { where: 'the section "Summary"', texts: ["$1,700"], prose: true },
          { where: "the caption", texts: ["$1,800"], prose: true },
        ],
        told("write it up")
      )
    );
    expect(findings.map((item) => item.detail).join(" ")).not.toMatch(
      /slide|illustrative/u
    );
  });
});

describe("their files many and long are matched in time (MFF10)", () => {
  it("20 full csv files and 2,000 made figures nothing backs", () => {
    const file = Array.from(
      { length: 1600 },
      (_, at) => `2026-05-01,Item ${String(at)},${String(1000 + at * 7)}.25`
    ).join("\n");
    const values = Array.from({ length: 2000 }, (_, at) => 900_001 + at * 13);
    const started = performance.now();
    const result = groundNumbers(
      [{ where: "sheet Big", texts: [], values }],
      told("make a sheet", { files: Array.from({ length: 20 }, () => file) })
    );
    expect(performance.now() - started).toBeLessThan(600);
    expect(result.invented).toHaveLength(2000);
  });
});
