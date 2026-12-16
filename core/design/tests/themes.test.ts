/**
 * The vetted themes (decisions THM1 to THM3): each passes the contrast floor, names only fonts
 * Office and Google Docs both have, and is picked by id. A spec with no theme still gets one, from
 * its mode, and different files get different looks.
 */
import { describe, expect, it } from "vitest";
import { documentSpecSchema, lookOf } from "@core/ports/document";
import type { DocumentSpecInput } from "@core/ports/document";
import { themeContrasts } from "../color";
import {
  designModes,
  officeFonts,
  pickTheme,
  schemeSlots,
  themeIds,
  themes,
} from "../themes";

describe("the vetted themes", () => {
  it("has 14 themes, one per id, each with twelve scheme colours in six hex digits", () => {
    expect(themeIds).toHaveLength(14);
    expect([...themes.keys()]).toEqual([...themeIds]);
    for (const theme of themes.values()) {
      expect(Object.keys(theme.colors)).toEqual([...schemeSlots]);
      for (const slot of schemeSlots) {
        expect(theme.colors[slot]).toMatch(/^[0-9A-F]{6}$/u);
      }
      expect(officeFonts).toContain(theme.fonts.heading);
      expect(officeFonts).toContain(theme.fonts.body);
      expect(theme.mood.length).toBeGreaterThan(0);
      expect(theme.bestFor.length).toBeGreaterThan(0);
      expect(theme.modes.length).toBeGreaterThan(0);
    }
  });

  it("meets body contrast 4.5:1 and large-text contrast 3:1 on every pairing it promises", () => {
    const misses = [...themes.values()].flatMap((theme) =>
      themeContrasts(theme.colors)
        .filter((each) => each.ratio < each.floor)
        .map((each) => `${theme.id}: ${each.pair} ${each.ratio.toFixed(2)}`)
    );
    expect(misses).toEqual([]);
  });

  it("offers at least two themes in every mode, so a mode's files can differ", () => {
    for (const mode of designModes) {
      const pool = [...themes.values()].filter((theme) =>
        theme.modes.includes(mode)
      );
      expect(pool.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("ships no real company's design system", () => {
    const brands =
      /\b(?:stripe|apple|nike|google|microsoft|airbnb|spotify|uber|netflix|amazon|meta|facebook|coca|pepsi|ibm|tesla|slack|notion|linear|vercel|figma|adobe|samsung)\b/iu;
    for (const theme of themes.values()) {
      expect(
        `${theme.id} ${theme.name} ${theme.mood} ${theme.bestFor}`
      ).not.toMatch(brands);
    }
  });
});

/** One made-up request with no theme; a personal moment says so with its mode. */
function fixture(format: string, title: string): DocumentSpecInput {
  const personal = /birthday|luck|thank|wedding/iu.test(title);
  const mode = personal ? ("experience" as const) : undefined;
  switch (format) {
    case "pptx":
      return {
        format,
        title,
        mode,
        slides: [{ title: "First", bullets: ["A point"] }],
      };
    case "xlsx":
      return {
        format,
        title,
        mode,
        sheets: [
          { name: "Rows", columns: [{ header: "Item" }], rows: [["Row"]] },
        ],
      };
    case "docx":
      return {
        format,
        title,
        mode,
        blocks: [{ type: "paragraph", text: "Hello" }],
      };
    default:
      return {
        format: "pdf",
        title,
        mode,
        blocks: [{ type: "paragraph", text: "Hello" }],
      };
  }
}

/** Twenty made-up requests across topics, none naming a theme. */
const fixtures: readonly DocumentSpecInput[] = [
  fixture("pptx", "Seed round pitch for a climate startup"),
  fixture("pptx", "Quarterly business review for the sales team"),
  fixture("pptx", "Kick-off for the new product launch"),
  fixture("pptx", "Board update on hiring and runway"),
  fixture("pptx", "Workshop on onboarding new customers"),
  fixture("pdf", "Call notes with the Acme buyer"),
  fixture("pdf", "Research brief on battery recycling"),
  fixture("pdf", "Itinerary for the Lisbon offsite"),
  fixture("docx", "Proposal for the bakery's new website"),
  fixture("docx", "Meeting minutes for the parents' committee"),
  fixture("docx", "Cover letter for the design role"),
  fixture("xlsx", "Sales pipeline tracker"),
  fixture("xlsx", "Household budget for 2027"),
  fixture("xlsx", "Inventory count for the cafe"),
  fixture("pdf", "Birthday card for Maya turning seven"),
  fixture("pdf", "Good luck note for Leo's soccer final"),
  fixture("docx", "Thank-you letter to the volunteers"),
  fixture("pptx", "Wedding slideshow for Sam and Priya"),
  fixture("pdf", "Investor memo on the Series A"),
  fixture("docx", "Report on the warehouse safety audit"),
];

describe("picking a theme", () => {
  it("gives 20 requests across topics at least 6 distinct themes, the same each time", () => {
    const picked = fixtures.map(
      (input) => lookOf(documentSpecSchema.parse(input)).theme.id
    );
    const again = fixtures.map(
      (input) => lookOf(documentSpecSchema.parse(input)).theme.id
    );
    expect(again).toEqual(picked);
    const distinct = new Set(picked);
    expect(fixtures).toHaveLength(20);
    expect(distinct.size).toBeGreaterThanOrEqual(6);
  });

  it("picks only themes that suit the mode, and the one asked for when there is one", () => {
    for (const input of fixtures) {
      const look = lookOf(documentSpecSchema.parse(input));
      expect(look.theme.modes).toContain(look.mode);
    }
    expect(
      pickTheme({ theme: "celebration", mode: "operate", seed: "x" }).id
    ).toBe("celebration");
  });

  it("accepts no free hex from the model: a colour as a theme, or a colour field, is refused", () => {
    const deck = { format: "pptx", title: "Deck", slides: [{ title: "One" }] };
    for (const theme of [
      "#1E2761",
      "1E2761",
      "rgb(30,39,97)",
      "navy",
      "Ocean depths",
    ]) {
      expect(documentSpecSchema.safeParse({ ...deck, theme }).success).toBe(
        false
      );
    }
    expect(
      documentSpecSchema.safeParse({ ...deck, color: "1E2761" }).success
    ).toBe(false);
    expect(
      documentSpecSchema.safeParse({ ...deck, colors: { dk1: "000000" } })
        .success
    ).toBe(false);
    expect(
      documentSpecSchema.safeParse({
        ...deck,
        slides: [{ title: "One", color: "FF0000" }],
      }).success
    ).toBe(false);
    expect(
      documentSpecSchema.safeParse({ ...deck, theme: "ocean-depths" }).success
    ).toBe(true);
  });
});
