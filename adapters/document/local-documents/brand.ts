/**
 * What a deck or a Word file holds for a team's kit (field round 2, B9; TMK2): its theme part and
 * its logo. The logo is the image the file's masters, layouts or headers place, since that is the
 * picture on every slide or page; with none there, an image placed on two or more slides; and with
 * neither, no logo, rather than a photo from one slide that would read as theirs. Our own code.
 */
import { strFromU8, unzipSync } from "fflate";
import { PortError } from "@core/ports/common";
import { fontKind } from "@core/ports/document";
import type { BrandLook, BrandParts, Theme } from "@core/ports/document";

const layout = {
  pptx: {
    theme: "ppt/theme/theme1.xml",
    media: /^ppt\/media\/[^/]+$/u,
    // Masters and layouts place what every slide shows.
    everywhere:
      /^ppt\/(?:slideMasters|slideLayouts)\/_rels\/[^/]+\.xml\.rels$/u,
    slides: /^ppt\/slides\/_rels\/[^/]+\.xml\.rels$/u,
    base: "ppt",
  },
  docx: {
    theme: "word/theme/theme1.xml",
    media: /^word\/media\/[^/]+$/u,
    // A header or footer is on every page.
    everywhere: /^word\/_rels\/(?:header|footer)\d*\.xml\.rels$/u,
    slides: /^$/u,
    base: "word",
  },
} as const;

/** Width and height of a PNG or a baseline or progressive JPEG, or nothing for anything else. */
function imageSize(bytes: Uint8Array):
  | {
      readonly mediaType: "image/png" | "image/jpeg";
      readonly width: number;
      readonly height: number;
    }
  | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length >= 24 &&
    view.getUint32(0) === 0x89_50_4e_47 &&
    view.getUint32(12) === 0x49_48_44_52
  ) {
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0
      ? { mediaType: "image/png", width, height }
      : undefined;
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xff_d8) return undefined;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    const length = view.getUint16(at + 2);
    // SOF0 to SOF15, apart from DHT (C4), JPG (C8) and DAC (CC).
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      const height = view.getUint16(at + 5);
      const width = view.getUint16(at + 7);
      return width > 0 && height > 0
        ? { mediaType: "image/jpeg", width, height }
        : undefined;
    }
    at += 2 + length;
  }
  return undefined;
}

/** The media parts a set of relationship parts point at, by their package path. */
function targetsOf(
  entries: Readonly<Record<string, Uint8Array>>,
  rels: RegExp,
  base: string
) {
  const counts = new Map<string, number>();
  for (const [name, data] of Object.entries(entries)) {
    if (!rels.test(name)) continue;
    const xml = strFromU8(data);
    const seen = new Set<string>();
    for (const match of xml.matchAll(
      /<Relationship\b[^>]*\bTarget="([^"]+)"[^>]*>/gu
    )) {
      const tag = match[0];
      if (!/\/image"/u.test(tag) || /TargetMode="External"/u.test(tag))
        continue;
      const target = (match[1] ?? "").replace(/^(?:\.\.\/)+/u, "");
      const path = target.startsWith(`${base}/`) ? target : `${base}/${target}`;
      seen.add(path);
    }
    for (const path of seen) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return counts;
}

export function readBrand(
  file: { readonly format: "pptx" | "docx"; readonly bytes: Uint8Array },
  limits: { readonly logoBytes: number; readonly themeChars: number }
): BrandParts {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(file.bytes);
  } catch (cause) {
    throw new PortError(
      "document.unreadable",
      "That file is not a deck or a Word file.",
      {
        cause,
      }
    );
  }
  const parts = layout[file.format];
  const theme = entries[parts.theme];
  const themeXml =
    theme && theme.byteLength <= limits.themeChars
      ? strFromU8(theme)
      : undefined;
  const usable = (path: string) => {
    const bytes = entries[path];
    if (
      !bytes ||
      !parts.media.test(path) ||
      bytes.byteLength > limits.logoBytes
    )
      return undefined;
    const size = imageSize(bytes);
    return size ? { ...size, bytes } : undefined;
  };
  const everywhere = [
    ...targetsOf(entries, parts.everywhere, parts.base).keys(),
  ]
    .map(usable)
    .filter((one) => one !== undefined);
  const repeated = [...targetsOf(entries, parts.slides, parts.base)]
    .filter(([, count]) => count >= 2)
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([path]) => usable(path))
    .find((one) => one !== undefined);
  // Of several on the masters, the smallest file: a logo, not a full-bleed background picture.
  const logo =
    everywhere
      .toSorted((a, b) => a.bytes.byteLength - b.bytes.byteLength)
      .at(0) ?? repeated;
  return { format: file.format, themeXml, logo };
}

/**
 * The look a renderer draws with: a vetted theme, or a team's kit in its place (TMK7). The fonts
 * are names any Office file can carry; `kinds` says which bundled face a PDF draws for each.
 */
export interface DrawTheme {
  readonly id?: string | undefined;
  readonly name: string;
  readonly colors: Theme["colors"];
  readonly fonts: { readonly heading: string; readonly body: string };
  readonly kinds: {
    readonly heading: "sans" | "serif";
    readonly body: "sans" | "serif";
  };
  readonly logo?: BrandLook["logo"];
  readonly base?: string | undefined;
}

export function drawThemeOf(
  theme: Theme,
  brand: BrandLook | undefined
): DrawTheme {
  if (!brand) {
    return {
      id: theme.id,
      name: theme.name,
      colors: theme.colors,
      fonts: theme.fonts,
      kinds: {
        heading: fontKind[theme.fonts.heading],
        body: fontKind[theme.fonts.body],
      },
    };
  }
  return {
    name: brand.name,
    colors: brand.colors,
    fonts: brand.fonts,
    kinds: brand.kinds,
    logo: brand.logo,
    base: brand.baseTheme,
  };
}

/** A logo's box inside a frame, its own shape kept: the largest that fits, in the frame's units. */
export function logoBox(
  logo: { readonly width: number; readonly height: number },
  frame: { readonly w: number; readonly h: number }
) {
  const scale = Math.min(frame.w / logo.width, frame.h / logo.height);
  return { w: logo.width * scale, h: logo.height * scale };
}
