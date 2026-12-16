/**
 * Field round 1, B2: a structured deck on a vetted theme (decisions THM1, THM3, THM7 to THM9).
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  documentSpecSchema,
  lookOf,
  schemeSlots,
  slideBodyFloorPt,
  slideSchema,
  theme,
  themeIds,
} from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { createLocalDocumentsPort } from "../port";
import { slidesFor } from "../pptx";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };

async function deck(input: DocumentSpecInput) {
  const spec = documentSpecSchema.parse(input);
  const file = await port.render(
    {
      spec,
      author: "Zephyr",
      createdAt: Date.parse("2026-11-15T10:00:00Z"),
      label: "Made by Zephyr & Co, an AI agent",
    },
    ctl
  );
  const back = await port.readBack({ format: "pptx", bytes: file.bytes }, ctl);
  const parts = unzipSync(file.bytes);
  const xml = (name: string) => strFromU8(parts[name] ?? new Uint8Array());
  return { spec, file, back, parts, xml };
}

/** The layout each slide sits on, by its name in the file, in slide order. */
function layoutsOf(parts: Record<string, Uint8Array>) {
  const text = (name: string) => strFromU8(parts[name] ?? new Uint8Array());
  const slides = Object.keys(parts)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
    .toSorted(
      (a, b) =>
        Number(/(\d+)\.xml$/u.exec(a)?.[1]) -
        Number(/(\d+)\.xml$/u.exec(b)?.[1])
    );
  return slides.map((slide) => {
    const rels = text(slide.replace("slides/", "slides/_rels/") + ".rels");
    const target = /Target="\.\.\/slideLayouts\/(slideLayout\d+\.xml)"/u.exec(
      rels
    )?.[1];
    const layout = text(`ppt/slideLayouts/${target ?? ""}`);
    return /<p:cSld name="([^"]*)"/u.exec(layout)?.[1] ?? "?";
  });
}

type SlideInput = z.input<typeof slideSchema>;

const sixBullets = ["One", "Two", "Three", "Four", "Five", "Six"];

describe("a themed deck", () => {
  it("writes the chosen theme's twelve colours into theme1.xml and reads back cleanly", async () => {
    const { xml, back } = await deck({
      format: "pptx",
      title: "Quarterly review",
      theme: "midnight-executive",
      slides: [
        { title: "Where we are", bullets: ["Revenue up", "Churn flat"] },
        {
          title: "Revenue",
          bullets: ["Up in every region"],
          chart: {
            kind: "bar",
            title: "Revenue",
            categories: ["Q1", "Q2"],
            series: [{ name: "Revenue", values: [4, 6] }],
          },
        },
        {
          title: "Net revenue retention",
          stat: {
            value: "118%",
            label: "Net revenue retention",
            note: "From the finance export",
          },
          bullets: ["Expansion led"],
        },
        {
          title: "Options",
          columns: [
            { heading: "Build", bullets: ["Slower"] },
            { heading: "Buy", bullets: ["Faster"] },
          ],
        },
        {
          title: "Plan",
          table: {
            columns: ["Step", "Owner"],
            rows: [
              ["Hire", "Ana"],
              ["Ship", "Raj"],
            ],
          },
        },
        {
          title: "Thank you",
          layout: "closing",
          bullets: ["Questions welcome"],
        },
      ],
    });
    const themeXml = xml("ppt/theme/theme1.xml");
    const chosen = theme("midnight-executive");
    for (const slot of schemeSlots) {
      expect(themeXml).toContain(
        `<a:${slot}><a:srgbClr val="${chosen.colors[slot]}"/></a:${slot}>`
      );
    }
    expect(themeXml).toContain('<a:clrScheme name="Midnight executive">');
    expect(themeXml).toContain('typeface="Georgia"');
    expect(back.slides).toBe(7);
    for (const words of [
      "Revenue up",
      "118%",
      "Faster",
      "Raj",
      "Questions welcome",
    ]) {
      expect(back.text).toContain(words);
    }
  });
});

describe("every theme on a deck", () => {
  it("puts each of the 14 themes' twelve colours in theme1.xml, and each deck reads back", async () => {
    const decks = await Promise.all(
      themeIds.map(async (id) => ({
        id,
        made: await deck({
          format: "pptx",
          title: `Deck in ${id}`,
          theme: id,
          slides: [{ title: "One", bullets: ["A point"] }],
        }),
      }))
    );
    for (const {
      id,
      made: { xml, back },
    } of decks) {
      const themeXml = xml("ppt/theme/theme1.xml");
      const found = schemeSlots.filter((slot) =>
        themeXml.includes(
          `<a:${slot}><a:srgbClr val="${theme(id).colors[slot]}"/></a:${slot}>`
        )
      );
      expect(found).toHaveLength(12);
      expect(back.slides).toBe(2);
    }
    expect(decks).toHaveLength(14);
  });
});

/** The longest run of one layout, by its name in the file. */
function longestRun(names: readonly string[]) {
  let best = 0;
  let run = 0;
  names.forEach((name, index) => {
    run = index > 0 && names[index - 1] === name ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
}

const kinds = [
  "bullets",
  "chart",
  "stat",
  "two-column",
  "table",
  "section",
] as const;
const one = (kind: (typeof kinds)[number], title: string): SlideInput => {
  switch (kind) {
    case "chart":
      return {
        title,
        chart: {
          title,
          categories: ["A", "B"],
          series: [{ name: "S", values: [1, 2] }],
        },
      };
    case "stat":
      return { title, stat: { value: "42%", label: "Share" } };
    case "two-column":
      return { title, columns: [{ bullets: ["L"] }, { bullets: ["R"] }] };
    case "table":
      return { title, table: { columns: ["A"], rows: [["1"]] } };
    case "section":
      return { title, layout: "section" };
    default:
      return { title, bullets: ["P"] };
  }
};

describe("the deck's rhythm", () => {
  it("never puts one layout on three slides running, in a deck of eight bullet slides", async () => {
    const { parts } = await deck({
      format: "pptx",
      title: "All bullets",
      slides: Array.from({ length: 8 }, (_, index) => ({
        title: `Point ${String(index + 1)}`,
        bullets: ["One", "Two"],
      })),
    });
    const names = layoutsOf(parts);
    expect(names).toHaveLength(9);
    expect(longestRun(names)).toBeLessThan(3);
    expect(new Set(names)).toEqual(
      new Set(["TITLE", "BULLETS", "BULLETS_SIDE"])
    );
  });

  it("holds over 40 made-up decks of 5 to 12 slides with layouts asked in long runs", async () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const specs = Array.from({ length: 40 }, (_, round) => {
      const count = 5 + Math.floor(next() * 8);
      // Runs of the same kind, three to five long, so the rule has work to do.
      const slides: SlideInput[] = [];
      while (slides.length < count) {
        const kind = kinds[Math.floor(next() * kinds.length)] ?? "bullets";
        const run = 3 + Math.floor(next() * 3);
        for (let index = 0; index < run && slides.length < count; index += 1) {
          slides.push(one(kind, `${kind} ${String(slides.length)}`));
        }
      }
      return {
        format: "pptx" as const,
        title: `Deck ${String(round)}`,
        slides,
      };
    });
    const made = await Promise.all(specs.map((spec) => deck(spec)));
    const runs = made.map(({ parts }) => layoutsOf(parts));
    expect(runs).toHaveLength(40);
    expect(runs.filter((names) => names.length < 5)).toEqual([]);
    expect(runs.filter((names) => longestRun(names) >= 3)).toEqual([]);
  });
});

describe("density", () => {
  it("splits points past the limit onto a continuation slide, evenly, and never below 14 pt", async () => {
    const twelve = Array.from(
      { length: 12 },
      (_, index) => `Point ${String(index + 1)}`
    );
    const cases = [
      ["light", 3],
      ["standard", 2],
      ["dense", 2],
    ] as const;
    const made = await Promise.all(
      cases.map(([density]) =>
        deck({
          format: "pptx",
          title: "Long list",
          density,
          slides: [
            { title: "Everything", bullets: twelve, notes: "Say it slowly" },
          ],
        })
      )
    );
    expect(made.map(({ back }) => back.slides)).toEqual(
      cases.map(([, slides]) => 1 + slides)
    );
    for (const { parts, back } of made) {
      for (const words of twelve) expect(back.text).toContain(words);
      expect(back.text).toContain("Everything (continued)");
      const sizes = Object.entries(parts)
        .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
        .flatMap(([, data]) =>
          [...strFromU8(data).matchAll(/<a:rPr [^>]*?sz="(\d+)"/gu)].map(
            (match) => Number(match[1])
          )
        );
      expect(sizes.length).toBeGreaterThan(0);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(slideBodyFloorPt * 100);
    }
  });

  it("splits 7 points at 6 a slide into 4 and 3, not 6 and 1", () => {
    const drawn = slidesFor(
      slideSchema.parse({ title: "Seven", bullets: [...sixBullets, "Seven"] }),
      "standard"
    );
    expect(drawn.map((slide) => slide.bullets.length)).toEqual([4, 3]);
  });
});

describe("old specs", () => {
  it("still render with no theme, mode or density, on the mode's default theme", async () => {
    const input: DocumentSpecInput = {
      format: "pptx",
      title: "Bank fees",
      slides: [
        {
          title: "Monthly fee",
          bullets: ["A charges 5", "B charges none"],
          notes: "Say B first",
          chart: {
            kind: "bar",
            title: "Fee",
            categories: ["A", "B"],
            series: [{ name: "Fee", values: [5, 0] }],
          },
        },
      ],
    };
    const { spec, xml, back } = await deck(input);
    const look = lookOf(spec);
    expect(look.mode).toBe("persuade");
    expect(look.density).toBe("standard");
    expect(look.theme.modes).toContain("persuade");
    expect(xml("ppt/theme/theme1.xml")).toContain(
      `<a:accent1><a:srgbClr val="${look.theme.colors.accent1}"/></a:accent1>`
    );
    expect(back.slides).toBe(2);
    expect(back.text).toContain("B charges none");
  });

  it("render as pdf, docx and xlsx too, each defaulting by its format's mode", async () => {
    const blocks = [
      { type: "heading" as const, text: "Summary", level: 1 as const },
      { type: "paragraph" as const, text: "It went well." },
      { type: "table" as const, columns: ["Item", "Cost"], rows: [["Tea", 3]] },
    ];
    const inputs = [
      { format: "pdf", title: "Old note", blocks },
      { format: "docx", title: "Old note", blocks },
      {
        format: "xlsx",
        title: "Old sheet",
        sheets: [
          { name: "Rows", columns: [{ header: "Item" }], rows: [["Tea"]] },
        ],
      },
    ] as const satisfies readonly DocumentSpecInput[];
    const read = await Promise.all(
      inputs.map(async (input) => {
        const spec = documentSpecSchema.parse(input);
        const file = await port.render(
          { spec, author: "Zephyr", createdAt: 0 },
          ctl
        );
        const back = await port.readBack(
          { format: file.format, bytes: file.bytes },
          ctl
        );
        return { mode: lookOf(spec).mode, words: back.text.length };
      })
    );
    expect(read.map((each) => each.mode)).toEqual(["read", "read", "operate"]);
    expect(read.filter((each) => each.words === 0)).toEqual([]);
  });
});
