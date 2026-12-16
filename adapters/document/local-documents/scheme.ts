/**
 * Adapted from anthropics/skills skills/pptx/scripts/apply_theme.js at 1780c5e (Apache-2.0),
 * changed for our in-process renderer: TypeScript over bytes with fflate instead of JSZip on a
 * file, the theme handed in from the vetted table (decision THM8), and the same refusals.
 *
 * pptxgenjs sets the theme's two fonts but writes Office's own palette, so scheme colours resolve
 * to Office blue and orange until the deck's twelve colours are written into ppt/theme/theme1.xml.
 * This does that, and while it has the deck open it also mends or refuses the faults pptxgenjs
 * writes that make PowerPoint offer to repair a deck, and drops the folder entries that a cloud
 * co-editing service reported trouble with.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { schemeSlots } from "@core/ports/document";
import type { SchemeColors } from "@core/ports/document";
import { xmlText } from "./text";

const dashes: ReadonlySet<string> = new Set([
  "solid",
  "dot",
  "dash",
  "lgDash",
  "dashDot",
  "lgDashDot",
  "lgDashDotDot",
  "sysDash",
  "sysDot",
  "sysDashDot",
  "sysDashDotDot",
]);

const themePart = "ppt/theme/theme1.xml";

interface DeckTheme {
  readonly name: string;
  readonly colors: SchemeColors;
  /** A team kit's font pair, written into the font scheme (TMK7). */
  readonly fonts?:
    | { readonly heading: string; readonly body: string }
    | undefined;
  /** A team's own theme part, which the deck starts from in place of the writer's (TMK7). */
  readonly base?: string | undefined;
}

/** The first latin typeface of a major or minor font, set to this one. */
function withFont(xml: string, which: "majorFont" | "minorFont", face: string) {
  return xml.replace(
    new RegExp(
      `(<a:${which}>[\\s\\S]*?<a:latin\\b[^>]*?\\btypeface=")[^"]*"`,
      "u"
    ),
    (_, head: string) => `${head}${xmlText(face)}"`
  );
}

/** theme1.xml with the deck's own colour scheme, and the theme and its fonts named for it. */
function themeXml(xml: string, theme: DeckTheme) {
  const name = xmlText(theme.name);
  for (const slot of schemeSlots) {
    if (!/^[0-9A-Fa-f]{6}$/u.test(theme.colors[slot])) {
      throw new TypeError(`Theme colour ${slot} is not six hex digits.`);
    }
  }
  const scheme = `<a:clrScheme name="${name}">${schemeSlots
    .map(
      (slot) =>
        `<a:${slot}><a:srgbClr val="${theme.colors[slot].toUpperCase()}"/></a:${slot}>`
    )
    .join("")}</a:clrScheme>`;
  const start =
    theme.base !== undefined &&
    /<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/u.test(theme.base)
      ? theme.base
      : xml;
  const fonted = theme.fonts
    ? withFont(
        withFont(start, "majorFont", theme.fonts.heading),
        "minorFont",
        theme.fonts.body
      )
    : start;
  const out = fonted
    .replace(/<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/u, () => scheme)
    .replaceAll(
      /(<a:(?:theme|fontScheme)\b[^>]*?\bname=")[^"]*"/gu,
      (_, head: string) => `${head}${name}"`
    );
  if (!out.includes(scheme)) {
    throw new TypeError(`${themePart} has no colour scheme to replace.`);
  }
  return out;
}

/** The deck with its theme written in, or a throw that names what pptxgenjs got wrong. */
export function applyTheme(
  deck: Uint8Array,
  theme: DeckTheme,
  /** Epoch ms, written as every entry's time, so the same request makes the same file. */
  createdAt: number
): Uint8Array {
  const entries = unzipSync(deck);
  const part = entries[themePart];
  if (!part) throw new TypeError(`The deck has no ${themePart}.`);
  const out: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(entries)) {
    // A folder's own entry is not a part (the source's co-editing fix).
    if (name.endsWith("/")) continue;
    if (name === themePart) {
      out[name] = strToU8(themeXml(strFromU8(data), theme));
      continue;
    }
    if (!name.endsWith(".xml")) {
      out[name] = data;
      continue;
    }
    let xml = strFromU8(data);
    // A scheme colour given to an option that takes hex only is written as a colour it is not.
    const bad = /<a:srgbClr val="((?![0-9A-Fa-f]{6}")[^"]*)"/u.exec(xml);
    if (bad) {
      throw new TypeError(
        `${name} has a colour that is not six hex digits (${(bad[1] ?? "").slice(0, 20)}).`
      );
    }
    for (const match of xml.matchAll(/<a:prstDash val="([^"]*)"/gu)) {
      if (!dashes.has((match[1] ?? "").trim())) {
        throw new TypeError(
          `${name} has a line dash that is not a dash style.`
        );
      }
    }
    // <c:crossesAt> takes a number; the word belongs in <c:crosses>, where it means the same.
    xml = xml.replaceAll(
      '<c:crossesAt val="autoZero"/>',
      '<c:crosses val="autoZero"/>'
    );
    out[name] = strToU8(xml);
  }
  // A zip holds dates from 1980 to 2099 only.
  const time = Math.min(
    Math.max(createdAt, Date.UTC(1980, 0, 2)),
    Date.UTC(2099, 11, 30)
  );
  return zipSync(out, { level: 6, mtime: new Date(time) });
}
