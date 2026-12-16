/**
 * A kit learned from a team's own deck or Word file (field round 2, B9; TMK2 to TMK5): the twelve
 * scheme colours and both fonts from its theme part through the real document port, the logo from
 * its master and not the photo on one slide, a colour that does not read changed and named rather
 * than canonized, and a forbidden list that holds only their own quoted words.
 */
import { describe, expect, it } from "vitest";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { contrast } from "@core/design/color";
import { schemeSlots } from "@core/design/themes";
import { fontKindOf, quotedFrom, settleColors } from "@core/teams/kit";
import { learnKit, readTheme, slotsAgreeing } from "@core/teams/learn";
import {
  fixtureDeck,
  fixtureFonts,
  fixtureLogo,
  fixtureScheme,
  fixtureWordFile,
  themePart,
} from "@tests/helpers/brand-files";

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };
const limits = { logoBytes: 512 * 1024, themeChars: 200_000 };
const template = {
  format: "pptx",
  name: "kestrel-wren.pptx",
  ref: "0123456789abcdef",
} as const;

describe("learning a kit from a team's deck", () => {
  it("recovers at least 10 of 12 scheme colours and both fonts from a fixture .pptx", async () => {
    const parts = await port.readBrand?.(
      { format: "pptx", bytes: fixtureDeck() },
      limits,
      ctl
    );
    expect(parts?.themeXml).toBeDefined();
    const learned = learnKit({
      name: "Kestrel and Wren",
      themeXml: parts?.themeXml,
      template,
    });
    expect(learned.ok).toBe(true);
    if (!learned.ok) return;
    const recovered = slotsAgreeing(learned.kit.theirs, fixtureScheme);
    expect(recovered).toBeGreaterThanOrEqual(10);
    // In fact all twelve, the two system colours included.
    expect(recovered).toBe(12);
    expect(learned.kit.fonts).toEqual(fixtureFonts);
    // Every colour in the fixture reads, so the kit draws with theirs unchanged.
    expect(learned.kit.fixes).toEqual([]);
    expect(learned.kit.colors).toEqual(learned.kit.theirs);
  });

  it("takes the logo from the slide master, never the photo on one slide", async () => {
    const parts = await port.readBrand?.(
      { format: "pptx", bytes: fixtureDeck() },
      limits,
      ctl
    );
    expect(parts?.logo).toMatchObject({
      mediaType: "image/png",
      width: 120,
      height: 40,
    });
    expect(parts?.logo?.bytes).toEqual(fixtureLogo);
  });

  it("takes no logo bigger than the cap", async () => {
    const parts = await port.readBrand?.(
      { format: "pptx", bytes: fixtureDeck() },
      { ...limits, logoBytes: 10 },
      ctl
    );
    expect(parts?.logo).toBeUndefined();
  });

  it("learns from a Word file's theme and its header's logo the same way", async () => {
    const parts = await port.readBrand?.(
      { format: "docx", bytes: fixtureWordFile() },
      limits,
      ctl
    );
    const learned = learnKit({
      name: "Kestrel and Wren",
      themeXml: parts?.themeXml,
      template: { ...template, format: "docx", name: "letter.docx" },
    });
    expect(learned.ok && slotsAgreeing(learned.kit.theirs, fixtureScheme)).toBe(
      12
    );
    expect(parts?.logo?.bytes).toEqual(fixtureLogo);
  });

  it("refuses a file that is not an Office package, by its code", async () => {
    await expect(
      port.readBrand?.(
        { format: "pptx", bytes: new Uint8Array([1, 2, 3, 4]) },
        limits,
        ctl
      )
    ).rejects.toMatchObject({ code: "document.unreadable" });
  });

  it("names what it cannot read instead of filling it in", () => {
    const broken = themePart().replace(/<a:accent3>[\s\S]*?<\/a:accent3>/u, "");
    expect(learnKit({ name: "X Team", themeXml: broken, template })).toEqual({
      ok: false,
      why: "colors_unreadable",
      missing: ["accent3"],
    });
    const noFont = themePart().replace('typeface="Lato"', 'typeface=""');
    expect(
      learnKit({ name: "X Team", themeXml: noFont, template })
    ).toMatchObject({
      ok: false,
      why: "fonts_unreadable",
      missing: ["body"],
    });
    expect(
      learnKit({ name: "X Team", themeXml: undefined, template })
    ).toMatchObject({
      ok: false,
      why: "no_theme",
    });
  });

  it("reads the theme's name and the system colours' last values", () => {
    const read = readTheme(themePart());
    expect(read.name).toBe("Kestrel and Wren");
    expect(read.colors.dk1).toBe("000000");
    expect(read.colors.lt1).toBe("FFFFFF");
  });
});

describe("never canonize a defect", () => {
  it("brings an unreadable link and accent to a readable shade, names each, and keeps theirs", () => {
    const theirs = { ...fixtureScheme, hlink: "8FD3FE", accent1: "FFE45C" };
    const settled = settleColors(theirs);
    expect(settled.fixes.map((fix) => fix.slot).toSorted()).toEqual([
      "accent1",
      "hlink",
    ]);
    expect(
      contrast(settled.colors.hlink, settled.colors.lt1)
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(settled.colors.accent1, settled.colors.lt1)
    ).toBeGreaterThanOrEqual(3);
    for (const fix of settled.fixes) {
      expect(fix.theirs).toBe(theirs[fix.slot]);
      expect(fix.used).toBe(settled.colors[fix.slot]);
      expect(fix.why).toMatch(/:1/u);
    }
    // The rest stays theirs.
    const untouched = schemeSlots.filter(
      (slot) => slot !== "hlink" && slot !== "accent1"
    );
    for (const slot of untouched)
      expect(settled.colors[slot]).toBe(theirs[slot]);
  });

  it("puts every pairing a kit promises over its floor, for a hundred palettes", () => {
    let state = 7;
    const next = () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
    const hex = () =>
      Math.floor(next() * 0xff_ff_ff)
        .toString(16)
        .padStart(6, "0")
        .toUpperCase();
    for (let run = 0; run < 100; run += 1) {
      const theirs = {
        dk1: hex(),
        lt1: hex(),
        dk2: hex(),
        lt2: hex(),
        accent1: hex(),
        accent2: hex(),
        accent3: hex(),
        accent4: hex(),
        accent5: hex(),
        accent6: hex(),
        hlink: hex(),
        folHlink: hex(),
      };
      const { colors } = settleColors(theirs);
      expect(contrast(colors.dk1, colors.lt1)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors.lt1, colors.dk2)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors.accent1, colors.lt1)).toBeGreaterThanOrEqual(3);
      expect(contrast(colors.hlink, colors.lt1)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("their own words", () => {
  it("holds a forbidden item only when it is quoted from a message they sent", () => {
    const own = [
      "Never say “synergy” in our decks, and no stock photos of handshakes please",
    ];
    expect(quotedFrom("synergy", own)).toBe(true);
    expect(quotedFrom('"no stock photos of handshakes"', own)).toBe(true);
    expect(quotedFrom("no clip art", own)).toBe(false);
    expect(quotedFrom("x", own)).toBe(false);
  });

  it("tells a serif from a sans by its family", () => {
    expect(fontKindOf("Playfair Display")).toBe("serif");
    expect(fontKindOf("Source Serif Pro")).toBe("serif");
    expect(fontKindOf("PT Sans")).toBe("sans");
    expect(fontKindOf("Lato")).toBe("sans");
    expect(fontKindOf("Some Unknown Face")).toBe("sans");
  });
});
