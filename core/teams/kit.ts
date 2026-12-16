/**
 * A team's brand kit (field round 2, B9; decisions TMK1 to TMK12), in the DESIGN.md shape: colour
 * roles, a font pair, a logo, the template file it came from, a voice and a forbidden list quoting
 * the person's own words. A kit is learned from a deck or a Word file a person sends, never typed
 * as free hex, and every renderer draws from the look it settles to here.
 *
 * Impeccable's documenter rule holds throughout: never canonize a defect. A colour in their file
 * that cannot be read on its ground is not written into the kit as the rule; the readable shade
 * of it is, and what was changed and why is kept beside it so the skill can say so (TMK4). Pure.
 */
import { z } from "zod";
import {
  clampBrandColor,
  contrast,
  contrastFloor,
  normalHex,
} from "../design/color";
import { schemeSlots } from "../design/themes";
import type { SchemeColors } from "../design/themes";

/**
 * The colour roles a kit names, each one of an Office theme's twelve slots, so a deck, a Word
 * file, a PDF and a page all read the same role from the same place.
 */
export const colorRoles = {
  ink: "dk1",
  paper: "lt1",
  deep: "dk2",
  panel: "lt2",
  accent: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  link: "hlink",
  visited: "folHlink",
} as const satisfies Record<string, (typeof schemeSlots)[number]>;

const hex = z.string().regex(/^[0-9A-F]{6}$/u, "six upper-case hex digits");

const schemeSchema = z.strictObject({
  dk1: hex,
  lt1: hex,
  dk2: hex,
  lt2: hex,
  accent1: hex,
  accent2: hex,
  accent3: hex,
  accent4: hex,
  accent5: hex,
  accent6: hex,
  hlink: hex,
  folHlink: hex,
}) satisfies z.ZodType<SchemeColors>;

/** A font name as a theme writes it: letters, digits, spaces and a few marks, nothing else. */
const fontName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{N} .'&+-]+$/u, "a font name");

const logoMediaTypes = ["image/png", "image/jpeg"] as const;

/** One change made to their colours so the kit reads, never the defect itself (TMK4). */
const fixSchema = z.strictObject({
  slot: z.enum(schemeSlots),
  theirs: hex,
  used: hex,
  why: z.string().max(200),
});
type KitFix = z.infer<typeof fixSchema>;

/** The kit as it is kept: what their file said, what we draw with, and where it came from. */
export const brandKitSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  /** The twelve colours as their file had them. Kept so a person can see what was changed. */
  theirs: schemeSchema,
  /** The twelve colours every renderer draws with: theirs, or the readable shade of one. */
  colors: schemeSchema,
  fixes: z.array(fixSchema).max(12),
  fonts: z.strictObject({ heading: fontName, body: fontName }),
  logo: z
    .strictObject({
      mediaType: z.enum(logoMediaTypes),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .optional(),
  /** The file it was learned from: a reference only, never its words (TMK3). */
  template: z
    .strictObject({
      format: z.enum(["pptx", "docx"]),
      name: z.string().trim().min(1).max(120),
      /** sha-256 prefix of the file, so a second send of the same file is the same template. */
      ref: z.string().regex(/^[0-9a-f]{16}$/u),
    })
    .optional(),
  /** How their documents sound, in their words. */
  voice: z.string().trim().max(400).optional(),
  /** Words and things never to use, each quoted from a message they sent (TMK5). */
  forbidden: z.array(z.string().trim().min(1).max(160)).max(20),
});
export type BrandKit = z.infer<typeof brandKitSchema>;

/**
 * The words in a kit that came from the person who set it (its template's name, its voice and
 * what it must never use), which a forget by word reads (F2Y7b, RTP1). The kit's name is the
 * team's, not theirs, and its colours and fonts say nothing of anyone.
 */
export function kitWordsOf(kit: BrandKit): readonly string[] {
  return [
    ...(kit.template ? [kit.template.name] : []),
    ...(kit.voice ? [kit.voice] : []),
    ...kit.forbidden,
  ];
}

/** What a renderer needs from a kit: colours, the font pair, their kinds, and the logo's bytes. */
export interface BrandLook {
  readonly name: string;
  readonly colors: SchemeColors;
  readonly fonts: { readonly heading: string; readonly body: string };
  /** The bundled face a PDF draws for each, since a PDF cannot use a font it does not carry. */
  readonly kinds: {
    readonly heading: "sans" | "serif";
    readonly body: "sans" | "serif";
  };
  readonly logo?:
    | {
        readonly mediaType: (typeof logoMediaTypes)[number];
        readonly bytes: Uint8Array;
        readonly width: number;
        readonly height: number;
      }
    | undefined;
  /**
   * The theme part of the team's own deck (ppt/theme/theme1.xml), so a deck we make starts from
   * their theme, its effects and its font scheme, with the kit's colours written in (TMK7).
   */
  readonly baseTheme?: string | undefined;
}

const serifFamilies =
  /\b(serif|times|georgia|garamond|cambria|baskerville|bodoni|caslon|didot|palatino|book antiqua|century schoolbook|minion|merriweather|lora|playfair|crimson|libre baskerville|pt serif|source serif|noto serif|roboto slab|slab|constantia|sitka)\b/iu;

/** Whether a font is a serif, by its family name; a name we do not know draws as a sans. */
export function fontKindOf(name: string): "sans" | "serif" {
  if (/\bsans\b/iu.test(name)) return "sans";
  return serifFamilies.test(name) ? "serif" : "sans";
}

/** The kit as renderers take it. */
export function lookOfKit(
  kit: BrandKit,
  extras: {
    readonly logo?: Uint8Array | undefined;
    readonly baseTheme?: string | undefined;
  } = {}
): BrandLook {
  return {
    name: kit.name,
    colors: kit.colors,
    fonts: kit.fonts,
    kinds: {
      heading: fontKindOf(kit.fonts.heading),
      body: fontKindOf(kit.fonts.body),
    },
    logo:
      kit.logo && extras.logo ? { ...kit.logo, bytes: extras.logo } : undefined,
    baseTheme: extras.baseTheme,
  };
}

/**
 * Each pairing a kit promises, in the order it is settled: what is drawn on what, the floor, and
 * which of the two moves when it fails. The ground never moves except where the ground is the
 * thing being drawn against a fixed ink (the soft panel).
 */
const pairings = [
  { moves: "dk1", on: "lt1", floor: contrastFloor.body, role: "body text" },
  {
    moves: "lt2",
    on: "dk1",
    floor: contrastFloor.body,
    role: "the soft panel behind body text",
  },
  {
    moves: "dk2",
    on: "lt1",
    floor: contrastFloor.body,
    role: "the dark ground under light text",
  },
  {
    moves: "accent1",
    on: "lt1",
    floor: contrastFloor.large,
    role: "the accent",
  },
  { moves: "hlink", on: "lt1", floor: contrastFloor.body, role: "a link" },
  {
    moves: "folHlink",
    on: "lt1",
    floor: contrastFloor.large,
    role: "a visited link",
  },
] as const;

/**
 * Their twelve colours brought to the floors our themes meet (core/design/color.ts), each change
 * recorded and none hidden. A colour that cannot be brought there in its own hue becomes the plain
 * ink or paper that reads, and says so. The ground must be light: a kit is drawn on paper.
 */
export function settleColors(theirs: SchemeColors) {
  const colors: Record<(typeof schemeSlots)[number], string> = { ...theirs };
  const fixes: KitFix[] = [];
  if (contrast(colors.lt1, "000000") < contrastFloor.body * 2) {
    fixes.push({
      slot: "lt1",
      theirs: theirs.lt1,
      used: "FFFFFF",
      why: "Their page colour is too dark to print and read on, so pages are white.",
    });
    colors.lt1 = "FFFFFF";
  }
  for (const pair of pairings) {
    const now = colors[pair.moves];
    const ground = colors[pair.on];
    if (contrast(now, ground) >= pair.floor) continue;
    const clamped = clampBrandColor({ color: now, ground, floor: pair.floor });
    const used = clamped.ok
      ? clamped.color
      : contrast("111111", ground) >= pair.floor
        ? "111111"
        : "FFFFFF";
    fixes.push({
      slot: pair.moves,
      theirs: theirs[pair.moves],
      used,
      why: clamped.ok
        ? `${theirs[pair.moves]} reads ${contrast(now, ground).toFixed(2)}:1 as ${pair.role}, under ${String(pair.floor)}:1, so a deeper shade of it is used.`
        : `${theirs[pair.moves]} cannot reach ${String(pair.floor)}:1 as ${pair.role} in its own hue, so plain ${used === "111111" ? "ink" : "paper"} is used.`,
    });
    colors[pair.moves] = used;
  }
  return { colors, fixes };
}

/** Twelve colours from a parsed theme, each six hex digits, or the slots it could not read. */
export function schemeFrom(
  found: Partial<Record<(typeof schemeSlots)[number], string>>
) {
  const missing = schemeSlots.filter((slot) => !normalHex(found[slot] ?? ""));
  const parsed = schemeSchema.safeParse(
    Object.fromEntries(
      schemeSlots.map((slot) => [slot, normalHex(found[slot] ?? "")])
    )
  );
  return { colors: parsed.success ? parsed.data : undefined, missing };
}

const plain = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’]/gu, "'")
    .replaceAll(/[“”]/gu, '"')
    .replaceAll(/\s+/gu, " ")
    .trim();

/**
 * Whether a forbidden item is a quote of something they wrote: its words, in order, in one of
 * their own messages. A page, a forwarded message or a model's paraphrase is not their word (TMK5).
 */
export function quotedFrom(quote: string, own: readonly string[]) {
  const wanted = plain(quote).replaceAll(/^["']+|["'.!]+$/gu, "");
  if (wanted.length < 2) return false;
  return own.some((body) => plain(body).includes(wanted));
}
