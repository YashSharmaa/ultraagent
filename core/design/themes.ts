/**
 * The vetted looks a file can take when nobody has a brand kit (field round 1, decision THM1).
 *
 * Adapted from anthropics/skills theme-factory and the pptx skill's palettes at 1780c5e
 * (Apache-2.0), changed for our renderers: each source palette became twelve Office scheme
 * colours checked for contrast, a font pair present in both Office and Google Docs, a mood, what
 * it is best for and the modes it suits. Three are our own (ink-and-paper, celebration, harbour).
 *
 * The model picks a theme by its id from an enum and never writes a colour: nothing here can be
 * set from a spec as free hex. Every theme passes the same floor (core/design/tests/themes.test.ts):
 * body text 4.5:1 on its ground and on its soft panel, light text 4.5:1 on its dark ground, and
 * the first accent 3:1 on the ground, the large-text floor.
 */

/** The surface being made decides the mode, not the product (Impeccable's modes, THM2). */
export const designModes = [
  "persuade",
  "read",
  "operate",
  "experience",
] as const;
export type DesignMode = (typeof designModes)[number];

/** How much goes on a slide or a page before it splits (THM4). */
export const designDensities = ["light", "standard", "dense"] as const;
export type DesignDensity = (typeof designDensities)[number];

/** Every theme id, in the order the table lists them. B1's design skill lists the same ids. */
export const themeIds = [
  "ocean-depths",
  "sunset-boulevard",
  "forest-canopy",
  "modern-minimalist",
  "golden-hour",
  "arctic-frost",
  "desert-rose",
  "tech-innovation",
  "botanical-garden",
  "midnight-galaxy",
  "midnight-executive",
  "coral-energy",
  "ink-and-paper",
  "celebration",
] as const;
export type ThemeId = (typeof themeIds)[number];

/** The twelve colour slots of an Office theme, in the order theme1.xml writes them. */
export const schemeSlots = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
] as const;
type SchemeSlot = (typeof schemeSlots)[number];
/** Six hex digits, upper case, no "#": what theme1.xml and every renderer here take. */
export type SchemeColors = Readonly<Record<SchemeSlot, string>>;

/**
 * Fonts present in both Microsoft Office and Google Docs, so a file converted in Drive keeps its
 * look (plan risk 1). A PDF draws the bundled OFL face of the same kind (THM5).
 */
export const officeFonts = [
  "Arial",
  "Georgia",
  "Verdana",
  "Trebuchet MS",
  "Times New Roman",
] as const;
export type OfficeFont = (typeof officeFonts)[number];
export const fontKind: Readonly<Record<OfficeFont, "sans" | "serif">> = {
  Arial: "sans",
  Georgia: "serif",
  Verdana: "sans",
  "Trebuchet MS": "sans",
  "Times New Roman": "serif",
};

export interface Theme {
  readonly id: ThemeId;
  readonly name: string;
  readonly mood: string;
  readonly bestFor: string;
  /** The modes it is picked from when the spec names none (THM3). */
  readonly modes: readonly DesignMode[];
  /**
   * dk1 is body text and lt1 its ground; dk2 is the dark ground of a title, section or closing
   * slide; lt2 is the soft panel behind a table header or a side column; accent1 is the one
   * accent, accent2 to 6 follow it in charts.
   */
  readonly colors: SchemeColors;
  readonly fonts: { readonly heading: OfficeFont; readonly body: OfficeFont };
  /** Where the palette came from, for the notices. */
  readonly source: "theme-factory" | "pptx-skill" | "ours";
}

const table: readonly Theme[] = [
  {
    id: "ocean-depths",
    name: "Ocean depths",
    mood: "Calm, professional, trustworthy",
    bestFor:
      "Corporate decks, financial reports, consulting, anything that must earn trust",
    modes: ["persuade", "read"],
    colors: {
      dk1: "1A2332",
      lt1: "FFFFFF",
      dk2: "1A2332",
      lt2: "E3F2F2",
      accent1: "1F7A7A",
      accent2: "457B9D",
      accent3: "A8DADC",
      accent4: "1D3557",
      accent5: "E9C46A",
      accent6: "6C7A89",
      hlink: "1D5F8C",
      folHlink: "5B4B8A",
    },
    fonts: { heading: "Arial", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "sunset-boulevard",
    name: "Sunset boulevard",
    mood: "Warm, vibrant, energetic",
    bestFor: "Creative pitches, marketing, events, lifestyle brands",
    modes: ["persuade", "experience"],
    colors: {
      dk1: "1F2D33",
      lt1: "FFFDF9",
      dk2: "264653",
      lt2: "FBEFE3",
      accent1: "C4502F",
      accent2: "F4A261",
      accent3: "E9C46A",
      accent4: "2A9D8F",
      accent5: "264653",
      accent6: "8D5A97",
      hlink: "9C3B1F",
      folHlink: "6A4C93",
    },
    fonts: { heading: "Georgia", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "forest-canopy",
    name: "Forest canopy",
    mood: "Grounded, natural, steady",
    bestFor:
      "Sustainability, outdoors, wellness, environmental and agricultural work",
    modes: ["read", "persuade"],
    colors: {
      dk1: "1F2A1E",
      lt1: "FAF9F6",
      dk2: "2D4A2B",
      lt2: "ECEEE4",
      accent1: "3F6B3B",
      accent2: "7D8471",
      accent3: "A4AC86",
      accent4: "C98B3B",
      accent5: "5B7F95",
      accent6: "8C6E54",
      hlink: "2E5E2A",
      folHlink: "6B5B3E",
    },
    fonts: { heading: "Georgia", body: "Verdana" },
    source: "theme-factory",
  },
  {
    id: "modern-minimalist",
    name: "Modern minimalist",
    mood: "Clean, quiet, contemporary",
    bestFor:
      "Tech, architecture, design showcases, operational sheets and trackers",
    modes: ["operate", "read", "persuade"],
    colors: {
      dk1: "222B31",
      lt1: "FFFFFF",
      dk2: "36454F",
      lt2: "EEF0F2",
      accent1: "4F6272",
      accent2: "708090",
      accent3: "A7B4BF",
      accent4: "2F7F86",
      accent5: "C08A3E",
      accent6: "8A6F9E",
      hlink: "2F5D7C",
      folHlink: "5E5A80",
    },
    fonts: { heading: "Arial", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "golden-hour",
    name: "Golden hour",
    mood: "Rich, warm, autumnal",
    bestFor: "Hospitality, food, artisan brands, a warm proposal",
    modes: ["persuade", "experience"],
    colors: {
      dk1: "3A312C",
      lt1: "FFFCF6",
      dk2: "4A403A",
      lt2: "F3EADC",
      accent1: "A45F12",
      accent2: "C1666B",
      accent3: "D4B896",
      accent4: "F4A900",
      accent5: "6B8F71",
      accent6: "7A5C8E",
      hlink: "8A4B0E",
      folHlink: "6A4A6E",
    },
    fonts: { heading: "Georgia", body: "Trebuchet MS" },
    source: "theme-factory",
  },
  {
    id: "arctic-frost",
    name: "Arctic frost",
    mood: "Cool, crisp, precise",
    bestFor: "Healthcare, technology, clean tech, research briefs",
    modes: ["read", "operate"],
    colors: {
      dk1: "1E2A3A",
      lt1: "FAFAFA",
      dk2: "2C3E5C",
      lt2: "E4EEF9",
      accent1: "3F6596",
      accent2: "7FA7D9",
      accent3: "A9B4C2",
      accent4: "2E8B9A",
      accent5: "9C7BB3",
      accent6: "5E6B7A",
      hlink: "2F5A8F",
      folHlink: "5B4F8A",
    },
    fonts: { heading: "Arial", body: "Verdana" },
    source: "theme-factory",
  },
  {
    id: "desert-rose",
    name: "Desert rose",
    mood: "Soft, sophisticated, gentle",
    bestFor: "Fashion, beauty, interiors, weddings and personal notes",
    modes: ["experience", "persuade"],
    colors: {
      dk1: "3A2230",
      lt1: "FFFBF8",
      dk2: "5D2E46",
      lt2: "F4E8DE",
      accent1: "9C5A4B",
      accent2: "D4A5A5",
      accent3: "E8D5C4",
      accent4: "5D2E46",
      accent5: "8E9A7B",
      accent6: "B98B5E",
      hlink: "7D3F56",
      folHlink: "5B4A6E",
    },
    fonts: { heading: "Georgia", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "tech-innovation",
    name: "Tech innovation",
    mood: "Bold, modern, high energy",
    bestFor: "Startup pitches, product launches, software and AI",
    modes: ["persuade"],
    colors: {
      dk1: "1E1E1E",
      lt1: "FFFFFF",
      dk2: "1E1E1E",
      lt2: "EAF2FF",
      accent1: "0057D9",
      accent2: "00A3B4",
      accent3: "5B8DEF",
      accent4: "FF8A3D",
      accent5: "7B61FF",
      accent6: "4A4A4A",
      hlink: "0050C8",
      folHlink: "5A3FC0",
    },
    fonts: { heading: "Arial", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "botanical-garden",
    name: "Botanical garden",
    mood: "Fresh, organic, lively",
    bestFor: "Gardens, food, natural products, community events",
    modes: ["experience", "read"],
    colors: {
      dk1: "24302A",
      lt1: "FBFAF6",
      dk2: "2F4A36",
      lt2: "EFEDE3",
      accent1: "3F6B4C",
      accent2: "F9A620",
      accent3: "B7472A",
      accent4: "7BA05B",
      accent5: "D98E73",
      accent6: "5E7D8C",
      hlink: "2F5E3E",
      folHlink: "7A3E2A",
    },
    fonts: { heading: "Georgia", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "midnight-galaxy",
    name: "Midnight galaxy",
    mood: "Dramatic, cosmic, imaginative",
    bestFor: "Entertainment, gaming, nightlife, a launch with a reveal",
    modes: ["persuade", "experience"],
    colors: {
      dk1: "241A33",
      lt1: "FCFBFF",
      dk2: "2B1E3E",
      lt2: "ECEAF8",
      accent1: "4A4E8F",
      accent2: "A490C2",
      accent3: "6E5BA8",
      accent4: "D6A2E8",
      accent5: "3F8FA6",
      accent6: "8A7F9E",
      hlink: "4A4E8F",
      folHlink: "6E3F8F",
    },
    fonts: { heading: "Trebuchet MS", body: "Arial" },
    source: "theme-factory",
  },
  {
    id: "midnight-executive",
    name: "Midnight executive",
    mood: "Confident, formal, board-ready",
    bestFor: "Board updates, investor decks, strategy and sales proposals",
    modes: ["persuade", "read"],
    colors: {
      dk1: "141A3A",
      lt1: "FFFFFF",
      dk2: "1E2761",
      lt2: "E8EEFC",
      accent1: "2F3C8F",
      accent2: "7A93D6",
      accent3: "CADCFC",
      accent4: "C9A227",
      accent5: "4F9D9A",
      accent6: "707A99",
      hlink: "2A3A9C",
      folHlink: "5B3F8F",
    },
    fonts: { heading: "Georgia", body: "Arial" },
    source: "pptx-skill",
  },
  {
    id: "coral-energy",
    name: "Coral energy",
    mood: "Upbeat, friendly, bright",
    bestFor: "Team kick-offs, community updates, invitations, consumer pitches",
    modes: ["experience", "persuade"],
    colors: {
      dk1: "1F2547",
      lt1: "FFFFFF",
      dk2: "2F3C7E",
      lt2: "FDF6D8",
      accent1: "D63F45",
      accent2: "F96167",
      accent3: "F9E795",
      accent4: "2F3C7E",
      accent5: "3FA7A3",
      accent6: "8C6BB1",
      hlink: "2F3C7E",
      folHlink: "6B3F8F",
    },
    fonts: { heading: "Trebuchet MS", body: "Arial" },
    source: "pptx-skill",
  },
  {
    id: "ink-and-paper",
    name: "Ink and paper",
    mood: "Plain, literate, unhurried",
    bestFor:
      "Reports, briefs, call notes, letters and anything meant to be read through",
    modes: ["read", "operate"],
    colors: {
      dk1: "1C1C1C",
      lt1: "FFFFFF",
      dk2: "2B2B2B",
      lt2: "F2F1EE",
      accent1: "8A3B12",
      accent2: "3D5A80",
      accent3: "98A6B5",
      accent4: "6B8F71",
      accent5: "C08A3E",
      accent6: "6E6E6E",
      hlink: "1F4E79",
      folHlink: "5B3F7A",
    },
    fonts: { heading: "Georgia", body: "Georgia" },
    source: "ours",
  },
  {
    id: "celebration",
    name: "Celebration",
    mood: "Joyful, personal, warm",
    bestFor:
      "Birthdays, a kid's game, thank-yous, invitations and personal moments",
    modes: ["experience"],
    colors: {
      dk1: "2A1F3D",
      lt1: "FFFDF7",
      dk2: "3B2A5A",
      lt2: "FFF1D6",
      accent1: "C2185B",
      accent2: "FFB300",
      accent3: "26A69A",
      accent4: "5C6BC0",
      accent5: "FF7043",
      accent6: "8D6E63",
      hlink: "6A1B9A",
      folHlink: "AD1457",
    },
    fonts: { heading: "Trebuchet MS", body: "Verdana" },
    source: "ours",
  },
];

export const themes: ReadonlyMap<ThemeId, Theme> = new Map(
  table.map((each) => [each.id, each])
);

export function theme(id: ThemeId): Theme {
  const found = themes.get(id);
  if (!found) throw new RangeError(`No theme ${id}.`);
  return found;
}

/** A file with no mode reads as what its format usually is (back-compat, THM3). */
export const defaultModeFor = {
  pdf: "read",
  docx: "read",
  xlsx: "operate",
  csv: "operate",
  pptx: "persuade",
  ics: "experience",
  vcf: "operate",
} as const satisfies Record<string, DesignMode>;

/** A small, stable hash, so the same title always gets the same look. */
function seedOf(text: string) {
  let hash = 2_166_136_261;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

/**
 * The look a file gets: the one asked for, or, with none, one of the mode's themes picked from
 * the title, so different files differ and the same file stays the same (THM3).
 */
export function pickTheme(input: {
  readonly theme?: ThemeId | undefined;
  readonly mode: DesignMode;
  readonly seed: string;
}): Theme {
  if (input.theme) return theme(input.theme);
  const pool = table.filter((each) => each.modes.includes(input.mode));
  return (
    pool[seedOf(`${input.mode}:${input.seed}`) % pool.length] ??
    theme("ink-and-paper")
  );
}

/**
 * What a density allows (THM4), from the pptx skill's type floors (Apache-2.0): body at 14 pt or
 * more on a slide, at most about 4 to 6 points, and a slide split rather than its type shrunk.
 */
export const densityRules = {
  light: { bulletsPerSlide: 4, slideBodyPt: 22, pageBodyPt: 11.5 },
  standard: { bulletsPerSlide: 6, slideBodyPt: 20, pageBodyPt: 10.5 },
  dense: { bulletsPerSlide: 8, slideBodyPt: 16, pageBodyPt: 9.5 },
} as const satisfies Record<
  DesignDensity,
  { bulletsPerSlide: number; slideBodyPt: number; pageBodyPt: number }
>;

/** No body text on a slide is ever drawn smaller than this. */
export const slideBodyFloorPt = 14;
