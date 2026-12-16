/**
 * Learning a kit from a deck or a Word file they sent (field round 2, B9; TMK2 to TMK4): the twelve
 * scheme colours and the two fonts from its theme part, the logo the document port picked, and the
 * file's own reference. The XML is read with patterns over the theme part alone, the one part
 * whose shape the Office Open XML standard fixes (ECMA-376 part 1, 20.1.6), so nothing in it runs.
 * What cannot be read is named, never guessed. Pure.
 */
import { schemeSlots } from "../design/themes";
import type { SchemeColors } from "../design/themes";
import { brandKitSchema, schemeFrom, settleColors } from "./kit";
import type { BrandKit } from "./kit";

/** Office's system colours a theme names instead of hex, with the value Office falls back to. */
function systemColor(name: string | undefined) {
  switch (name) {
    case "windowText":
    case "btnText":
      return "000000";
    case "window":
    case "highlightText":
      return "FFFFFF";
    case "btnFace":
      return "F0F0F0";
    case "highlight":
      return "0078D7";
    default:
      return undefined;
  }
}

const attribute = (tag: string, name: string) =>
  new RegExp(`\\b${name}="([^"]*)"`, "u").exec(tag)?.[1];

/** One slot's colour: its srgbClr, or a sysClr's last colour (or Office's own for that name). */
function slotColor(xml: string, slot: string) {
  const body = new RegExp(`<a:${slot}>([\\s\\S]*?)</a:${slot}>`, "u").exec(
    xml
  )?.[1];
  if (body === undefined) return undefined;
  const rgb = /<a:srgbClr\b[^>]*>/u.exec(body)?.[0];
  if (rgb) return attribute(rgb, "val");
  const system = /<a:sysClr\b[^>]*>/u.exec(body)?.[0];
  if (system) {
    return (
      attribute(system, "lastClr") ?? systemColor(attribute(system, "val"))
    );
  }
  return undefined;
}

function latinFont(xml: string, which: "majorFont" | "minorFont") {
  const block = new RegExp(`<a:${which}>([\\s\\S]*?)</a:${which}>`, "u").exec(
    xml
  )?.[1];
  const tag = block ? /<a:latin\b[^>]*>/u.exec(block)?.[0] : undefined;
  const face = tag ? attribute(tag, "typeface")?.trim() : undefined;
  return face && face !== "" ? face : undefined;
}

/** What a theme part says: its name, its twelve colours as far as read, and its two fonts. */
export function readTheme(xml: string) {
  const scheme = /<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/u.exec(xml)?.[0] ?? "";
  const colors: Partial<Record<(typeof schemeSlots)[number], string>> = {};
  for (const slot of schemeSlots) {
    const value = slotColor(scheme, slot);
    if (value !== undefined) colors[slot] = value.toUpperCase();
  }
  const themeTag = /<a:theme\b[^>]*>/u.exec(xml)?.[0];
  return {
    name: themeTag ? attribute(themeTag, "name") : undefined,
    colors,
    fonts: {
      heading: latinFont(xml, "majorFont"),
      body: latinFont(xml, "minorFont"),
    },
  };
}

export type LearnedKit =
  | { readonly ok: true; readonly kit: BrandKit }
  | {
      readonly ok: false;
      readonly why:
        | "no_theme"
        | "colors_unreadable"
        | "fonts_unreadable"
        | "invalid";
      readonly missing: readonly string[];
    };

/**
 * A kit from a file's theme part and the logo the port found. Colours it cannot read refuse the
 * kit rather than fill in a default that would read as theirs; a font it cannot read does too.
 */
export function learnKit(input: {
  readonly name: string;
  readonly themeXml?: string | undefined;
  readonly logo?:
    | {
        readonly mediaType: "image/png" | "image/jpeg";
        readonly width: number;
        readonly height: number;
      }
    | undefined;
  readonly template: {
    readonly format: "pptx" | "docx";
    readonly name: string;
    readonly ref: string;
  };
  readonly voice?: string | undefined;
  readonly forbidden?: readonly string[] | undefined;
}): LearnedKit {
  if (!input.themeXml) return { ok: false, why: "no_theme", missing: [] };
  const read = readTheme(input.themeXml);
  const scheme = schemeFrom(read.colors);
  if (!scheme.colors) {
    return { ok: false, why: "colors_unreadable", missing: scheme.missing };
  }
  const { heading, body } = read.fonts;
  if (!heading || !body) {
    return {
      ok: false,
      why: "fonts_unreadable",
      missing: [
        heading ? undefined : "heading",
        body ? undefined : "body",
      ].filter((one): one is string => one !== undefined),
    };
  }
  const settled = settleColors(scheme.colors);
  const kit = brandKitSchema.safeParse({
    name: input.name,
    theirs: scheme.colors,
    colors: settled.colors,
    fixes: settled.fixes,
    fonts: { heading, body },
    logo: input.logo,
    template: input.template,
    voice: input.voice,
    forbidden: input.forbidden ?? [],
  });
  return kit.success
    ? { ok: true, kit: kit.data }
    : {
        ok: false,
        why: "invalid",
        missing: kit.error.issues.map((issue) => issue.path.join(".")),
      };
}

/** How many of twelve slots two schemes agree on: the measure the learning test holds. */
export function slotsAgreeing(a: SchemeColors, b: Partial<SchemeColors>) {
  return schemeSlots.filter((slot) => a[slot] === b[slot]?.toUpperCase())
    .length;
}
