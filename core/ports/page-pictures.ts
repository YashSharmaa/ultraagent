/**
 * Every picture a page lists, each once, at the largest size it lists it, with every other size
 * beside it and the words the page gives it (plan 2, "browse and pick images"; decisions HX93 and
 * HX121). A reader that sees markup fills `ReadablePage.images` from this, so a worker can pick the
 * one picture they meant and `bring_page_file` can fetch it by an address the page itself names.
 *
 * "Listed" is what the page's own markup and its own data name, read as text and never run:
 * - an `<img>`'s `src`, its lazy loaders' attributes and every size in its `srcset`, and a
 *   `<picture>`'s `<source>` sizes, whose words are the `alt` (or `title`) the picture gives;
 * - an `og:image` or `twitter:image`;
 * - a picture a gallery's script keeps as data, as a lazy carousel does (`{"src": …, "srcset": …,
 *   "alt": …}`): the addresses in one object are one picture, each address in a list is a picture
 *   of its own, and an object's `alt`, `caption`, `title`, `name` or `label` is its words. Nothing in
 *   a script is run, and an address there is a picture's only by its file name (`.jpg`, `.jpeg`,
 *   `.png`, `.webp`, `.avif` or `.gif`).
 *
 * The largest size is the widest `w` in a `srcset`, else the highest `x`, else a lazy loader's
 * address over a plain `src` (often a placeholder), else the last named. Addresses are resolved
 * against the page, kept to http and https with no fragment, and each is named once.
 */
import { attributesOf } from "./page-media";
import type { PageImage } from "./page-read";

export const pagePictureLimits = {
  /** Pictures on one page, each with its sizes. */
  maxPictures: 60,
  /** Addresses in all, every size counted. */
  maxAddresses: 600,
  /** How much of a page's scripts is read for a gallery's data. */
  maxScriptChars: 500_000,
  /** A picture's words. */
  maxWordChars: 200,
} as const;

/** An address whose file name says it is a picture. */
const pictureFile = /\.(?:jpe?g|png|webp|avif|gif)(?:$|[?#])/iu;

/** The keys a gallery's data gives a picture's words under, most telling first. */
const wordKeys: readonly string[] = [
  "alt",
  "caption",
  "title",
  "name",
  "label",
];

/** How sure an address is to be the picture's largest: a srcset's size, a lazy loader's, a plain one. */
const tiers = { plain: 0, lazy: 1, sized: 2 } as const;

interface Size {
  readonly url: string;
  readonly tier: number;
  /** Its `w` in a srcset, its `x` in thousandths, or 0. */
  readonly rank: number;
  /** Where it was named, so the last named wins a tie. */
  readonly order: number;
  /** Its own width, from a `w`. */
  readonly width: number;
}

interface Found {
  readonly sizes: Size[];
  words: string | undefined;
  /** Which of `wordKeys` the words came from; a lower one replaces them. */
  wordRank: number;
  /** The markup's own width and height, where it says. */
  readonly width: number;
  readonly height: number;
}

const found = (
  sizes: Size[],
  words?: string,
  width = 0,
  height = 0
): Found => ({
  sizes,
  words,
  wordRank: words === undefined ? wordKeys.length : -1,
  width,
  height,
});

function addressOf(raw: string, page: string) {
  const trimmed = raw.trim();
  if (trimmed === "" || /^(?:data|blob|javascript):/iu.test(trimmed)) {
    return undefined;
  }
  try {
    const url = new URL(trimmed, page);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function sizeAttribute(value: string | undefined) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed < 100_000 ? parsed : 0;
}

/**
 * Each address in a srcset with the size it says. From a script, every address must be a picture's
 * by its file name, or the value is not a srcset at all (a caption like "Suite for 2x" is not one).
 */
function srcsetSizes(
  value: string,
  page: string,
  order: () => number,
  fromScript: boolean
) {
  const sizes: Size[] = [];
  for (const part of value.split(/,\s+|,(?=[^\s,]+\s+\d)/u)) {
    const [raw = "", descriptor = ""] = part.trim().split(/\s+/u);
    if (fromScript && !pictureFile.test(raw)) return [];
    const url = addressOf(raw, page);
    if (url === undefined) continue;
    const w = /^(\d{1,6})w$/iu.exec(descriptor)?.[1];
    const x = /^(\d{1,3}(?:\.\d+)?)x$/iu.exec(descriptor)?.[1];
    sizes.push({
      url,
      tier: w === undefined && x === undefined ? tiers.plain : tiers.sized,
      rank:
        w === undefined
          ? x === undefined
            ? 0
            : Math.round(Number(x) * 1000)
          : Number(w),
      order: order(),
      width: w === undefined ? 0 : Number(w),
    });
  }
  return sizes;
}

/** Whether a value names sizes as a srcset does: an address and a `w` or `x`, comma separated. */
function looksLikeSrcset(value: string) {
  return /\S+\s+\d+(?:\.\d+)?[wx]\s*(?:,|$)/iu.test(value);
}

/** One quoted string's text, from its opening quote, and where it ends. */
function stringAt(script: string, start: number) {
  const quote = script[start] ?? "";
  let at = start + 1;
  let text = "";
  while (at < script.length && script[at] !== quote) {
    const char = script[at] ?? "";
    if (char === "\\") {
      const escaped = script[at + 1] ?? "";
      const hex = script.slice(at + 2, at + 6);
      if (escaped === "u" && /^[0-9a-f]{4}$/iu.test(hex)) {
        text += String.fromCodePoint(Number.parseInt(hex, 16));
        at += 6;
        continue;
      }
      text += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
      at += 2;
      continue;
    }
    // A plain quote does not run past its line; a template string may.
    if (quote !== "`" && char === "\n") break;
    text += char;
    at += 1;
  }
  return { text, end: at + 1 };
}

/**
 * A script's quoted strings, each with what holds it (an object or a list, by where it opened) and
 * the key it is under, read with a small tokenizer that skips comments and never runs anything.
 */
function scriptValues(script: string) {
  const values: {
    readonly holder:
      | { readonly at: number; readonly list: boolean }
      | undefined;
    readonly key: string | undefined;
    readonly value: string;
  }[] = [];
  const holders: { readonly at: number; readonly list: boolean }[] = [];
  let key: string | undefined;
  const colonAt = (from: number) => {
    let look = from;
    while (look < script.length && /\s/u.test(script[look] ?? "")) look += 1;
    return script[look] === ":";
  };
  let at = 0;
  while (at < script.length) {
    const char = script[at] ?? "";
    if (char === "/" && (script[at + 1] === "/" || script[at + 1] === "*")) {
      const end =
        script[at + 1] === "/"
          ? script.indexOf("\n", at)
          : script.indexOf("*/", at + 2);
      at = end === -1 ? script.length : end + (script[at + 1] === "/" ? 0 : 2);
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const { text, end } = stringAt(script, at);
      if (colonAt(end)) key = text;
      else {
        values.push({ holder: holders.at(-1), key, value: text });
        key = undefined;
      }
      at = end;
      continue;
    }
    if (char === "{" || char === "[") holders.push({ at, list: char === "[" });
    else if (char === "}" || char === "]") holders.pop();
    else if (char === "," || char === ";") key = undefined;
    else if (/[A-Za-z_$]/u.test(char)) {
      let end = at + 1;
      while (end < script.length && /[\w$]/u.test(script[end] ?? "")) end += 1;
      if (colonAt(end)) key = script.slice(at, end);
      at = end;
      continue;
    }
    at += 1;
  }
  return values;
}

/** The pictures a page's scripts keep as data: one per object, and one per address in a list. */
function scriptPictures(
  scripts: readonly string[],
  page: string,
  order: () => number
): Found[] {
  const pictures: Found[] = [];
  for (const script of scripts) {
    const byObject = new Map<number, Found>();
    for (const { holder, key, value } of scriptValues(script)) {
      const named = key?.toLowerCase();
      const wordRank = named === undefined ? -1 : wordKeys.indexOf(named);
      // The object it sits in, if it sits in one and not in a list.
      const object =
        holder === undefined || holder.list ? undefined : holder.at;
      if (wordRank !== -1 && !pictureFile.test(value)) {
        if (object === undefined || value.trim() === "") continue;
        const group = byObject.get(object) ?? found([]);
        if (wordRank < group.wordRank) {
          group.words = value.trim().slice(0, pagePictureLimits.maxWordChars);
          group.wordRank = wordRank;
        }
        byObject.set(object, group);
        continue;
      }
      const sizes = looksLikeSrcset(value)
        ? srcsetSizes(value, page, order, true)
        : pictureFile.test(value)
          ? [addressOf(value, page)]
              .filter((url) => url !== undefined)
              .map((url) => ({
                url,
                tier: tiers.plain,
                rank: 0,
                order: order(),
                width: 0,
              }))
          : [];
      if (sizes.length === 0) continue;
      if (object === undefined) {
        // An address in a list, or loose in the script, is a picture of its own.
        for (const size of sizes) pictures.push(found([size]));
        continue;
      }
      const group = byObject.get(object) ?? found([]);
      group.sizes.push(...sizes);
      byObject.set(object, group);
    }
    for (const group of byObject.values()) {
      if (group.sizes.length > 0) pictures.push(group);
    }
  }
  return pictures;
}

const lazyAttributes: readonly string[] = [
  "data-old-hires",
  "data-src",
  "data-lazy-src",
  "data-original",
];

/** The markup's own pictures: each `<img>` with its `<picture>`'s sources, and the page's own. */
function markupPictures(markup: string, page: string, order: () => number) {
  const pictures: Found[] = [];
  let sources: Size[] = [];
  for (const match of markup.matchAll(
    /<(img|source|\/picture|meta)\b[^>]*>/giu
  )) {
    const name = (match[1] ?? "").toLowerCase();
    if (name === "/picture") {
      if (sources.length > 0) pictures.push(found(sources));
      sources = [];
      continue;
    }
    const attributes = attributesOf(match[0]);
    if (name === "meta") {
      const key = (attributes.get("property") ?? attributes.get("name") ?? "")
        .trim()
        .toLowerCase();
      const url = addressOf(attributes.get("content") ?? "", page);
      if (
        url !== undefined &&
        /^(?:og:image(?::url|:secure_url)?|twitter:image(?::src)?)$/u.test(key)
      ) {
        pictures.push(
          found([{ url, tier: tiers.plain, rank: 0, order: order(), width: 0 }])
        );
      }
      continue;
    }
    const sizes = ["srcset", "data-srcset"].flatMap((attribute) => {
      const value = attributes.get(attribute);
      return value === undefined ? [] : srcsetSizes(value, page, order, false);
    });
    if (name === "source") {
      sources.push(...sizes);
      continue;
    }
    for (const attribute of ["src", ...lazyAttributes]) {
      const url = addressOf(attributes.get(attribute) ?? "", page);
      if (url === undefined) continue;
      sizes.push({
        url,
        tier: attribute === "src" ? tiers.plain : tiers.lazy,
        rank: 0,
        order: order(),
        width: 0,
      });
    }
    const words = (attributes.get("alt") ?? attributes.get("title") ?? "")
      .trim()
      .slice(0, pagePictureLimits.maxWordChars);
    pictures.push(
      found(
        [...sources, ...sizes],
        words === "" ? undefined : words,
        sizeAttribute(attributes.get("width")),
        sizeAttribute(attributes.get("height"))
      )
    );
    sources = [];
  }
  return pictures;
}

/** The sizes a picture is named at, its largest first, the last named on a tie. */
function largestFirst(sizes: readonly Size[]) {
  return sizes.toSorted(
    (a, b) => b.tier - a.tier || b.rank - a.rank || b.order - a.order
  );
}

/**
 * Every picture the page lists, in its own order (its markup's, then its scripts' data, the ones
 * with words first), each once by its largest address, with the others it names it at in `also`.
 */
export function picturesOfMarkup(html: string, pageUrl: string): PageImage[] {
  const cleaned = html.replaceAll(/<!--[\s\S]*?-->/gu, " ");
  const scripts: string[] = [];
  let scriptChars = 0;
  for (const match of cleaned.matchAll(
    /<script\b[^>]*>([\s\S]*?)<\/script\s*>/giu
  )) {
    const body = match[1] ?? "";
    if (scriptChars + body.length > pagePictureLimits.maxScriptChars) break;
    scriptChars += body.length;
    scripts.push(body);
  }
  // Markup outside scripts, styles and templates; a `<noscript>`'s pictures are the page's too.
  const markup = cleaned.replaceAll(
    /<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu,
    " "
  );
  let counter = 0;
  const order = () => {
    counter += 1;
    return counter;
  };
  const claimed = new Set<string>();
  const pictures: PageImage[] = [];
  let addresses = 0;
  // A script's pictures with words of their own (a gallery's) before its loose addresses (a
  // bundle's icons), so a page's own photos are never pushed past the limit by its code's assets.
  const fromScripts = scriptPictures(scripts, pageUrl, order);
  for (const picture of [
    ...markupPictures(markup, pageUrl, order),
    ...fromScripts.filter((each) => each.words !== undefined),
    ...fromScripts.filter((each) => each.words === undefined),
  ]) {
    if (pictures.length >= pagePictureLimits.maxPictures) break;
    const sizes = largestFirst(picture.sizes).filter((size) => {
      if (claimed.has(size.url)) return false;
      claimed.add(size.url);
      return true;
    });
    const [largest, ...others] = sizes;
    if (largest === undefined) continue;
    if (addresses + sizes.length > pagePictureLimits.maxAddresses) break;
    addresses += sizes.length;
    const sized = largest.width > 0;
    pictures.push({
      src: largest.url,
      alt: picture.words,
      width: sized ? largest.width : picture.width,
      height: sized ? 0 : picture.height,
      also: others.length === 0 ? undefined : others.map((size) => size.url),
    });
  }
  return pictures;
}
