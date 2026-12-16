/**
 * The design lint over files read back by a parser that had no part in writing them (field round 1,
 * B3; decisions DLT1 to DLT4). Ten files seeded with one fault each, drawn by the same libraries
 * our renderers use, and ten clean files from our own renderers: the lint must catch at least 9 of
 * the broken and raise at most 1 false alarm on the clean.
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  TextRun,
} from "docx";
import PptxGenJS from "pptxgenjs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { designLint } from "@config/settings";
import { hardFindings, lintDesign } from "@core/design/lint";
import type { DesignFindingCode } from "@core/design/lint";
import { documentSpecSchema, themeIds } from "@core/ports/document";
import type { DocumentFormat, DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };
const createdAt = Date.parse("2026-11-15T10:00:00Z");

const deckClass = z.custom<typeof PptxGenJS>(
  (value) => value instanceof Function
);
function Deck() {
  const direct = deckClass.safeParse(PptxGenJS);
  const Made = direct.success
    ? direct.data
    : deckClass.parse(
        z.looseObject({ default: z.unknown() }).parse(PptxGenJS).default
      );
  const deck = new Made();
  deck.layout = "LAYOUT_WIDE";
  return deck;
}

async function deckBytes(build: (deck: PptxGenJS) => void) {
  const deck = Deck();
  build(deck);
  const written = await deck.write({ outputType: "uint8array" });
  if (!(written instanceof Uint8Array)) throw new TypeError("no bytes");
  return written;
}

async function lintOf(
  format: DocumentFormat,
  bytes: Uint8Array,
  specHeadings?: number[]
) {
  const back = await port.readBack({ format, bytes }, ctl);
  return lintDesign(
    { text: back.text, layout: back.layout, specHeadings },
    designLint
  );
}

const title = (slide: PptxGenJS.Slide, text = "Quarterly plan") =>
  slide.addText(text, {
    x: 0.6,
    y: 0.4,
    w: 12,
    h: 0.9,
    fontSize: 32,
    bold: true,
    color: "1A1A1A",
  });

const longLine =
  "We will reach every customer in the region with a weekly visit, a written summary, and a follow-up call within two working days of each meeting";

/** Ten files, one fault each, and the code each should raise. */
const broken: readonly {
  readonly name: string;
  readonly expect: DesignFindingCode;
  readonly make: () => Promise<{
    format: DocumentFormat;
    bytes: Uint8Array;
    specHeadings?: number[];
  }>;
}[] = [
  {
    name: "text overflowing its box",
    expect: "overflow",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        title(slide);
        slide.addText(`${longLine}. ${longLine}. ${longLine}.`, {
          x: 0.6,
          y: 1.5,
          w: 5,
          h: 1,
          fontSize: 20,
          color: "1A1A1A",
          valign: "top",
        });
      }),
    }),
  },
  {
    name: "a box past the slide's edge",
    expect: "off_slide",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        title(slide);
        slide.addText("Revenue by month", {
          x: 9.5,
          y: 2,
          w: 6,
          h: 1,
          fontSize: 20,
          color: "1A1A1A",
        });
      }),
    }),
  },
  {
    name: "two text boxes overlapping",
    expect: "overlap",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        title(slide);
        slide.addText("Our three goals for the spring", {
          x: 0.6,
          y: 1.6,
          w: 8,
          h: 1,
          fontSize: 24,
          color: "1A1A1A",
        });
        slide.addText("Hire two engineers before March", {
          x: 1.2,
          y: 1.8,
          w: 8,
          h: 1,
          fontSize: 24,
          color: "1A1A1A",
        });
      }),
    }),
  },
  {
    name: "body text at 3:1",
    expect: "contrast",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        title(slide);
        // #949494 on white is about 3.0:1.
        slide.addText(
          [
            {
              text: "Visit every customer weekly",
              options: { bullet: true, breakLine: true },
            },
            {
              text: "Write a summary after each call",
              options: { bullet: true },
            },
          ],
          {
            x: 0.6,
            y: 1.6,
            w: 12,
            h: 3,
            fontSize: 16,
            color: "949494",
            valign: "top",
          }
        );
      }),
    }),
  },
  {
    name: "nine bullets on one slide",
    expect: "too_many_bullets",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        title(slide);
        slide.addText(
          Array.from({ length: 9 }, (_, at) => ({
            text: `Point ${String(at + 1)}`,
            options: { bullet: true, breakLine: true },
          })),
          {
            x: 0.6,
            y: 1.5,
            w: 12,
            h: 5.4,
            fontSize: 16,
            color: "1A1A1A",
            valign: "top",
          }
        );
      }),
    }),
  },
  {
    name: "leftover Lorem in a Word file",
    expect: "placeholder",
    make: async () => ({
      format: "docx",
      bytes: new Uint8Array(
        await Packer.toBuffer(
          new Document({
            sections: [
              {
                children: [
                  new Paragraph({
                    text: "Project brief",
                    heading: HeadingLevel.HEADING_1,
                  }),
                  new Paragraph({
                    children: [
                      new TextRun(
                        "Lorem ipsum dolor sit amet, consectetur adipiscing elit."
                      ),
                    ],
                  }),
                ],
              },
            ],
          })
        )
      ),
    }),
  },
  {
    name: "an h2 skipping to an h4",
    expect: "heading_skip",
    make: async () => ({
      format: "docx",
      bytes: new Uint8Array(
        await Packer.toBuffer(
          new Document({
            sections: [
              {
                children: [
                  new Paragraph({
                    text: "Overview",
                    heading: HeadingLevel.HEADING_1,
                  }),
                  new Paragraph({
                    text: "Scope",
                    heading: HeadingLevel.HEADING_2,
                  }),
                  new Paragraph({
                    text: "Out of scope",
                    heading: HeadingLevel.HEADING_4,
                  }),
                  new Paragraph({
                    children: [new TextRun("Anything outside the city.")],
                  }),
                ],
              },
            ],
          })
        )
      ),
    }),
  },
  {
    name: "a side stripe beside a block",
    expect: "side_stripe",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        title(slide);
        slide.addShape("rect", {
          x: 0.6,
          y: 1.6,
          w: 0.08,
          h: 2,
          fill: { color: "2A5BD7" },
          line: { color: "2A5BD7", width: 0 },
        });
        slide.addText(
          "We visit every customer each week, and write it up the same day.",
          {
            x: 0.8,
            y: 1.6,
            w: 11,
            h: 2,
            fontSize: 20,
            color: "1A1A1A",
            valign: "top",
          }
        );
      }),
    }),
  },
  {
    name: "a kicker label above the title",
    expect: "kicker",
    make: async () => ({
      format: "pptx",
      bytes: await deckBytes((deck) => {
        const slide = deck.addSlide();
        slide.addText("STRATEGY 2027", {
          x: 0.6,
          y: 0.3,
          w: 6,
          h: 0.4,
          fontSize: 12,
          bold: true,
          color: "2A5BD7",
          charSpacing: 2,
        });
        slide.addText("Where we grow next", {
          x: 0.6,
          y: 0.8,
          w: 12,
          h: 1,
          fontSize: 36,
          bold: true,
          color: "1A1A1A",
        });
      }),
    }),
  },
  {
    name: "body contrast too low in a Word table cell",
    expect: "contrast",
    make: async () => ({
      format: "docx",
      bytes: new Uint8Array(
        await Packer.toBuffer(
          new Document({
            sections: [
              {
                children: [
                  new Paragraph({
                    text: "Notes",
                    heading: HeadingLevel.HEADING_1,
                  }),
                  new Paragraph({
                    shading: {
                      type: ShadingType.CLEAR,
                      color: "auto",
                      fill: "1F1F1F",
                    },
                    children: [
                      new TextRun({
                        text: "Call the supplier on Monday about the late order.",
                        color: "555555",
                      }),
                    ],
                  }),
                ],
              },
            ],
          })
        )
      ),
    }),
  },
];

/** Ten clean files from our own renderers, as the model would ask for them. */
const clean: readonly DocumentSpecInput[] = [
  {
    format: "pptx",
    title: "Spring sales plan",
    slides: [
      {
        title: "Where we are",
        bullets: [
          "Three new accounts since January",
          "Two renewals due in April",
          "One open hire",
        ],
      },
      {
        title: "What we do next",
        bullets: [
          "Visit every account each month",
          "Send a written summary after each call",
        ],
      },
    ],
  },
  {
    format: "pptx",
    title: "Trip to Lisbon",
    slides: [
      {
        title: "The plan",
        bullets: [
          "Fly out on Friday morning",
          "Two nights in Alfama",
          "Back on Sunday evening",
        ],
      },
      {
        title: "Costs",
        bullets: ["Flights", "Hotel", "Food and trams"],
        chart: {
          kind: "bar",
          title: "Costs",
          categories: ["Flights", "Hotel", "Food"],
          series: [{ name: "EUR", values: [180, 240, 120] }],
        },
      },
    ],
  },
  {
    format: "pptx",
    title: "Team offsite",
    slides: [
      {
        title: "Agenda",
        bullets: [
          "Morning: the year so far",
          "Lunch by the river",
          "Afternoon: next year's bets",
          "Dinner together",
        ],
      },
      {
        title: "What to bring",
        bullets: ["A laptop", "Walking shoes"],
        notes: "Mention parking.",
      },
      { title: "Questions", bullets: [] },
    ],
  },
  {
    format: "docx",
    title: "Meeting notes",
    blocks: [
      { type: "heading", text: "Decisions", level: 1 },
      { type: "bullets", items: ["Ship the beta in May", "Hire a designer"] },
      { type: "heading", text: "Next steps", level: 2 },
      {
        type: "paragraph",
        text: "Sam drafts the plan by Friday and shares it with the team.",
      },
    ],
  },
  {
    format: "docx",
    title: "Supplier comparison",
    blocks: [
      { type: "heading", text: "Summary", level: 1 },
      {
        type: "paragraph",
        text: "Both suppliers deliver on time; the second is cheaper on large orders.",
      },
      {
        type: "table",
        columns: ["Supplier", "Lead time", "Notes"],
        rows: [
          ["North", "5 days", "Reliable"],
          ["South", "7 days", "Cheaper in bulk"],
        ],
      },
      { type: "note", text: "Checked with each supplier by phone." },
    ],
  },
  {
    format: "pdf",
    title: "Reading list",
    blocks: [
      { type: "heading", text: "Books", level: 1 },
      {
        type: "bullets",
        items: [
          "A short history of nearly everything",
          "The design of everyday things",
        ],
      },
      { type: "heading", text: "Articles", level: 2 },
      {
        type: "paragraph",
        text: "Two essays on writing clearly, both free to read online.",
      },
    ],
  },
  {
    format: "pdf",
    title: "Packing list",
    blocks: [
      { type: "heading", text: "Clothes", level: 1 },
      { type: "bullets", items: ["Rain jacket", "Two jumpers", "Boots"] },
    ],
  },
  {
    format: "xlsx",
    title: "Monthly budget",
    sheets: [
      {
        name: "Budget",
        columns: [{ header: "Item" }, { header: "Amount", kind: "money" }],
        rows: [
          ["Rent", 1200],
          ["Food", 400],
          ["Transport", 90],
        ],
        tones: [{ row: 0, tone: "ok" }],
      },
    ],
  },
  {
    format: "xlsx",
    title: "Reading tracker",
    sheets: [
      {
        name: "Books",
        columns: [
          { header: "Title" },
          { header: "Pages", kind: "number" },
          { header: "Done" },
        ],
        rows: [
          ["Dune", 412, "yes"],
          ["Emma", 474, "no"],
        ],
        flagged: [{ row: 1, reason: "Due back at the library" }],
      },
    ],
  },
  {
    format: "pptx",
    title: "Hiring update",
    slides: [
      {
        title: "Open roles",
        bullets: [
          "Designer",
          "Support lead",
          "Two engineers",
          "A part-time accountant",
          "An office manager",
        ],
      },
    ],
  },
];

describe("the design lint on seeded broken files", () => {
  it("catches at least 9 of 10, each by the fault it was seeded with", async () => {
    const results = await Promise.all(
      broken.map(async (item) => {
        const file = await item.make();
        const found = hardFindings(
          await lintOf(file.format, file.bytes, file.specHeadings)
        );
        return {
          name: item.name,
          caught: found.some((one) => one.code === item.expect),
        };
      })
    );
    const missed = results.filter((one) => !one.caught).map((one) => one.name);
    expect(results.length - missed.length).toBeGreaterThanOrEqual(9);
    // The pass line is 9; today every one is caught, so a regression shows here first.
    expect(missed).toEqual([]);
  });
});

describe("the design lint on clean files from our renderers", () => {
  it("raises at most 1 false alarm in 10", async () => {
    const alarms = (
      await Promise.all(
        clean.map(async (input) => {
          const spec = documentSpecSchema.parse(input);
          const file = await port.render(
            {
              spec,
              author: "Testbot",
              createdAt,
              label: "made by Testbot, an AI agent",
            },
            ctl
          );
          const headings =
            spec.format === "pdf"
              ? spec.blocks.flatMap((block) =>
                  block.type === "heading" ? [block.level] : []
                )
              : undefined;
          const found = hardFindings(
            await lintOf(file.format, file.bytes, headings)
          );
          return found.map(
            (one) => `${spec.title}: ${one.code} (${one.where}: ${one.detail})`
          );
        })
      )
    ).filter((one) => one.length > 0);
    expect(alarms.length).toBeLessThanOrEqual(1);
    // The pass line allows 1; today there are none.
    expect(alarms).toEqual([]);
  });
});

describe("copy tells", () => {
  it("are advisory and never block a file on their own", async () => {
    const bytes = await deckBytes((deck) => {
      const slide = deck.addSlide();
      title(slide, "A seamless way to leverage synergy");
      slide.addText(
        [
          {
            text: "It's not a tool. It's a partner — and more — always — for you.",
            options: { bullet: true, breakLine: true },
          },
          {
            text: "We empower teams to unlock robust, cutting-edge growth.",
            options: { bullet: true },
          },
        ],
        {
          x: 0.6,
          y: 1.6,
          w: 12,
          h: 3,
          fontSize: 20,
          color: "1A1A1A",
          valign: "top",
        }
      );
    });
    const found = await lintOf("pptx", bytes);
    const codes = found.map((one) => one.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "copy_buzzwords",
        "copy_not_x_y",
        "copy_em_dashes",
      ])
    );
    expect(hardFindings(found)).toEqual([]);
  });
});

describe("a Word file's left rule", () => {
  it("reads as a side stripe", async () => {
    const bytes = new Uint8Array(
      await Packer.toBuffer(
        new Document({
          sections: [
            {
              children: [
                new Paragraph({
                  alignment: AlignmentType.LEFT,
                  border: {
                    left: {
                      style: BorderStyle.SINGLE,
                      size: 24,
                      color: "2A5BD7",
                      space: 8,
                    },
                  },
                  children: [new TextRun("A quote set off with a stripe.")],
                }),
              ],
            },
          ],
        })
      )
    );
    expect(
      hardFindings(await lintOf("docx", bytes)).map((one) => one.code)
    ).toContain("side_stripe");
  });
});

describe("what the lint reads", () => {
  it("is every box our deck renderer placed, with its words, size and colour", async () => {
    const spec = documentSpecSchema.parse(clean[0]);
    const file = await port.render({ spec, author: "Testbot", createdAt }, ctl);
    const back = await port.readBack(
      { format: file.format, bytes: file.bytes },
      ctl
    );
    expect(back.layout?.format).toBe("pptx");
    const slides = back.layout?.format === "pptx" ? back.layout.slides : [];
    expect(slides.length).toBe(back.slides);
    const words = slides.flatMap((slide) =>
      slide.boxes.flatMap((box) => box.paragraphs)
    );
    const said = words.find((paragraph) =>
      paragraph.text.includes("Three new accounts")
    );
    expect(said?.sizePt).toBeGreaterThanOrEqual(14);
    expect(said?.color).toMatch(/^[0-9A-F]{6}$/u);
    expect(said?.bullet).toBe(true);
    expect(
      slides.every((slide) =>
        slide.boxes.every((box) => box.w > 0 && box.h > 0)
      )
    ).toBe(true);
  });

  it("is a Word file's heading levels, in order", async () => {
    const spec = documentSpecSchema.parse(clean[3]);
    const file = await port.render({ spec, author: "Testbot", createdAt }, ctl);
    const back = await port.readBack(
      { format: file.format, bytes: file.bytes },
      ctl
    );
    expect(
      back.layout?.format === "docx"
        ? back.layout.headings.filter((level) => level > 0)
        : []
    ).toEqual([1, 2]);
  });
});

describe("every theme our renderers draw", () => {
  it("passes the hard checks as a deck, a Word file and a sheet", async () => {
    // A deck, a Word file and a sheet from the clean set.
    const formats = [0, 3, 7].flatMap((at) => {
      const input = clean[at];
      return input ? [input] : [];
    });
    const alarms = (
      await Promise.all(
        themeIds.flatMap((theme) =>
          formats.map(async (input) => {
            const spec = documentSpecSchema.parse({ ...input, theme });
            const file = await port.render(
              { spec, author: "Testbot", createdAt },
              ctl
            );
            const found = hardFindings(await lintOf(file.format, file.bytes));
            return found.map(
              (one) =>
                `${theme} ${spec.format}: ${one.code} (${one.where}: ${one.detail})`
            );
          })
        )
      )
    ).flat();
    expect(alarms).toEqual([]);
  });
});
