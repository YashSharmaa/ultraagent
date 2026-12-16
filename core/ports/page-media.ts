/**
 * What a page says about the thing it is for: its name, its price, the store or place, and its own
 * pictures (wave 3d, T). Read from the page's markup by our own code, never by a model, so the
 * address of a picture we fetch is one the page itself named.
 *
 * Two readers feed one shape. A browser runs `readPageMedia` inside the page, which sees what the
 * page drew. A plain reader runs `rawMediaOfMarkup` over the markup it fetched. `pageMediaOf` turns
 * either into `PageMedia`. Every string here came from a site, so whoever shows one cleans it as
 * anything read from outside is cleaned.
 */
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "../control-plane/types";
import type { JsonObject, JsonValue } from "../control-plane/types";

/** One picture on the page, as the page has it. */
export interface RawImage {
  readonly src: string;
  readonly alt: string;
  /** Its own pixels, where known; 0 where not. */
  readonly width: number;
  readonly height: number;
  /** The size it is drawn at on the page, where known; 0 where not. */
  readonly shownWidth: number;
  readonly shownHeight: number;
  /**
   * For a small picture with no name of its own, the words of the row it sits in, as the page
   * lays them out, so a carrier's mark can be matched to the carrier named beside it.
   */
  readonly context?: string | undefined;
}

/**
 * The part of a cart or a checkout that matters, as the page lays it out (the cards round, CD3):
 * its order summary and the items beside it, in the page's own pixels from the top left of what is
 * in view, and how wide the view was. Only a box: no word of the page comes with it.
 */
export interface PageFocus {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
}

export interface RawPageMedia {
  readonly url: string;
  readonly title: string;
  /** `property`, `name` or `itemprop`, lower case, with its `content`. */
  readonly meta: readonly (readonly [string, string])[];
  /** The text of each `application/ld+json` script, capped. */
  readonly jsonLd: readonly string[];
  readonly images: readonly RawImage[];
  readonly links: readonly {
    readonly rel: string;
    readonly href: string;
    readonly sizes: string;
  }[];
  /** On a cart or a checkout, the part a picture of it should show (CD3). A browser alone reads it. */
  readonly focus?: PageFocus | undefined;
  /**
   * The page's own UPI payment links, `upi://` or Android's `intent://…;scheme=upi`, as its anchors
   * hold them, at most three (decision FN5). A browser alone reads them. Untrusted: a payment is
   * handed over only once its payee and amount are read and its amount is the page's total.
   */
  readonly payLinks?: readonly string[] | undefined;
  /**
   * Where the page shows its UPI payment only as a QR code (decision FS9): a picture of each square
   * element that could be one, at most three, as dark and light pixels, packed a bit a pixel row by
   * row and base64'd. A browser alone reads them, only on a page whose words name UPI or a QR code,
   * and never shows them to anyone: code reads the code in them, and what it holds is untrusted,
   * as a link is.
   */
  readonly payCodes?: readonly PayCodePicture[] | undefined;
}

/** A picture of an element that may be a payment QR code, as dark (1) and light (0) bits. */
export interface PayCodePicture {
  readonly width: number;
  readonly height: number;
  /** Rows from the top left, a bit a pixel, the first the highest bit, base64. */
  readonly bits: string;
}

/** The marker a page's possible payment QR codes carry while the browser pictures them. */
export const payCodeAttribute = "data-oi-paycode";

/**
 * Marks the elements of a payment page that could be its QR code (decision FS9), at most `most`:
 * an image, a canvas, an SVG or a box with a background picture, drawn square (within a sixth) and
 * between 64 and 800 pixels across, in view or not, biggest first. Only on a page whose own words
 * name UPI, a QR code or scanning to pay; anywhere else it marks nothing. Runs in the page.
 */
export function markPayCodes(argument: {
  readonly attribute: string;
  readonly most: number;
}): number {
  const { attribute, most } = argument;
  for (const old of document.querySelectorAll(`[${attribute}]`)) {
    old.removeAttribute(attribute);
  }
  const words = document.body.innerText.slice(0, 20_000);
  if (
    !/(?<![a-z])(?:upi|bhim|qr|scan(?:\s+(?:and|&|to))?\s+pay|scan\s+(?:this|the)\s+code)(?![a-z])/iu.test(
      words
    )
  ) {
    return 0;
  }
  const found: { element: Element; side: number }[] = [];
  for (const element of document.querySelectorAll(
    "img, canvas, svg, div, span, i, a"
  )) {
    const box = element.getBoundingClientRect();
    const side = Math.max(box.width, box.height);
    if (side < 64 || side > 800) continue;
    if (Math.abs(box.width - box.height) > side / 6) continue;
    const tag = element.tagName.toLowerCase();
    const picture =
      tag === "img" ||
      tag === "canvas" ||
      tag === "svg" ||
      (element instanceof HTMLElement &&
        /url\(/u.test(getComputedStyle(element).backgroundImage));
    if (!picture) continue;
    found.push({ element, side });
  }
  const chosen = found
    .toSorted((left, right) => right.side - left.side)
    .slice(0, most);
  for (const [index, { element }] of chosen.entries()) {
    element.setAttribute(attribute, String(index));
  }
  return chosen.length;
}

export type PageMediaKind = "product" | "hotel" | "place" | "page";

export interface PageMediaPrice {
  /** As a number in major units, as the page wrote it. */
  readonly amount: number;
  /** ISO 4217, upper case, when the page says. */
  readonly currency?: string | undefined;
  /** The lowest of several, so it reads "from". */
  readonly from?: boolean | undefined;
}

/** A small named picture, such as a carrier's or a store's logo beside its name. */
export interface PageLogo {
  /** Its own name, or the words of its row when `inRow`. */
  readonly name: string;
  readonly src: string;
  /** Named by the row it sits in, not by itself, so a match has to be the row's own carrier. */
  readonly inRow?: boolean | undefined;
}

export interface PageMedia {
  readonly kind: PageMediaKind;
  readonly url: string;
  readonly name?: string | undefined;
  readonly price?: PageMediaPrice | undefined;
  /** The store or site, as it names itself. */
  readonly store?: string | undefined;
  /** The main picture, best first, each an absolute http or https address. */
  readonly images: readonly string[];
  /**
   * The pictures the page itself declares for what it is about (its structured data's `image`,
   * `og:image` and the like), never the largest `<img>` in its body, which can be another
   * product's (CBK28). Only these may be a card row's photo; left out, there is none.
   */
  readonly declaredImages?: readonly string[] | undefined;
  /**
   * The same declared pictures in the order a link preview takes them (decision DDD7, CNX10): its
   * `og:image` and the like first, the structured data's own image after. A preview shows the
   * page's og:image, so whether a preview adds something is judged on that picture.
   */
  readonly previewImages?: readonly string[] | undefined;
  readonly logos: readonly PageLogo[];
  /** Out of five, where the page gives one. */
  readonly rating?: number | undefined;
  readonly reviews?: number | undefined;
  readonly address?: string | undefined;
  /** Whether it says it is in stock, where it says. */
  readonly inStock?: boolean | undefined;
  /**
   * The site's own mark, as its page links it (`apple-touch-icon`, else a raster `icon`): what a
   * product card shows beside the store's name (decision SC2). Never an SVG, and fetched on our
   * server like every picture.
   */
  readonly icon?: string | undefined;
  /**
   * How many things its markup is about (CBK14, CBK20): `one` where its structured data names
   * exactly one product, hotel or place and holds no list; `many` where it holds a list (an
   * `ItemList`, a catalogue, a collection or a search's results) or marks up two or more. Left
   * out where it cannot tell, and always where its structured data names nothing, whatever its
   * `og:type` says. Only an option's own row link to a page about `one` thing gives its row a
   * photo: a listing that leads with another venue gave that venue's photo to an option read on it.
   */
  readonly about?: "one" | "many" | undefined;
}

export interface ReadPageMediaOptions {
  readonly maxImages: number;
  readonly maxJsonLd: number;
  readonly maxJsonLdChars: number;
}

export const pageMediaReadOptions: ReadPageMediaOptions = Object.freeze({
  maxImages: 120,
  maxJsonLd: 8,
  maxJsonLdChars: 60_000,
});

/**
 * Runs inside the page, through `inPage` in `browser-page.ts`, so it uses nothing from outside
 * itself. It reads only the page's own markup and the size each picture is drawn at: no field, no
 * value anyone typed, nothing hidden.
 */
export function readPageMedia(options: ReadPageMediaOptions): RawPageMedia {
  const meta: [string, string][] = [];
  for (const element of document.querySelectorAll("meta")) {
    const key = (
      element.getAttribute("property") ??
      element.getAttribute("name") ??
      element.getAttribute("itemprop") ??
      ""
    )
      .trim()
      .toLowerCase();
    const content = (element.getAttribute("content") ?? "").trim();
    if (key !== "" && content !== "" && meta.length < 200) {
      meta.push([key, content.slice(0, 2000)]);
    }
  }
  const jsonLd: string[] = [];
  for (const script of document.querySelectorAll(
    'script[type="application/ld+json"]'
  )) {
    if (jsonLd.length >= options.maxJsonLd) break;
    jsonLd.push(script.textContent.slice(0, options.maxJsonLdChars));
  }
  const images: RawImage[] = [];
  // An engine sends this function's own source into the page, so its helpers live inside it.
  /** The words of the nearest row around a small unnamed picture, as laid out. */
  const rowWords = (element: Element) => {
    let at: Element | null = element.parentElement;
    for (let depth = 0; at && depth < 8; depth += 1) {
      const words =
        at instanceof HTMLElement ? at.innerText.trim() : at.textContent;
      if (words.length >= 12) return words.slice(0, 300);
      at = at.parentElement;
    }
    return undefined;
  };
  const small = (width: number, height: number) =>
    width >= 12 && height >= 12 && width <= 160 && height <= 160;
  for (const element of document.images) {
    if (images.length >= options.maxImages) break;
    const src = element.currentSrc || element.src;
    if (!src || src.startsWith("data:")) continue;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const shown =
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      Number(style.opacity) > 0.05;
    const alt = (element.alt || element.title || "").trim().slice(0, 200);
    images.push({
      src,
      alt,
      width: element.naturalWidth,
      height: element.naturalHeight,
      shownWidth: shown ? Math.round(box.width) : 0,
      shownHeight: shown ? Math.round(box.height) : 0,
      context:
        alt === "" && shown && small(box.width, box.height)
          ? rowWords(element)
          : undefined,
    });
  }
  // A mark drawn from a style, as some sites draw a carrier's: shown, small, and its first url.
  for (const element of document.querySelectorAll('[style*="url("]')) {
    if (images.length >= options.maxImages) break;
    const box = element.getBoundingClientRect();
    if (!small(box.width, box.height)) continue;
    const found = /url\((["']?)([^"')]+)\1\)/u.exec(
      element.getAttribute("style") ?? ""
    );
    const raw = found?.[2];
    if (!raw || raw.startsWith("data:")) continue;
    let src: string;
    try {
      src = new URL(raw, location.href).href;
    } catch {
      continue;
    }
    const alt = (
      element.getAttribute("aria-label") ??
      element.getAttribute("title") ??
      ""
    )
      .trim()
      .slice(0, 200);
    images.push({
      src,
      alt,
      width: 0,
      height: 0,
      shownWidth: Math.round(box.width),
      shownHeight: Math.round(box.height),
      context: alt === "" ? rowWords(element) : undefined,
    });
  }
  const links: { rel: string; href: string; sizes: string }[] = [];
  for (const element of document.querySelectorAll("link[rel][href]")) {
    const rel = (element.getAttribute("rel") ?? "").toLowerCase();
    if (!/icon|image_src/u.test(rel) || links.length >= 20) continue;
    if (element instanceof HTMLLinkElement) {
      links.push({ rel, href: element.href, sizes: element.sizes.value });
    }
  }
  // On a cart or a checkout, the box round its order summary and the items beside it (CD3): a
  // heading that names a summary or a total, the panel round it that shows an amount, then the row
  // that holds the panel and the items, all within what is in view. Only the box leaves the page.
  let focus: PageFocus | undefined;
  if (
    /cart|basket|bag|checkout|order|payment/iu.test(
      `${location.pathname} ${document.title}`
    )
  ) {
    const summary =
      /^(?:(?:order|cart|bag|basket|price|payment|bill|booking)\s+(?:summary|details|totals?)|summary|subtotal|order total|grand total|total payable|amount payable|to pay|your (?:cart|bag|basket|order))$/iu;
    const amount =
      /(?:₹|rs\.?|inr|\$|€|£|¥|aud|usd|eur|gbp)\s?\d|\d[\d,.]*\s?(?:₹|rs\b|inr|usd|aud|eur|gbp)/iu;
    const viewWidth = innerWidth;
    const viewHeight = innerHeight;
    let scanned = 0;
    for (const element of document.querySelectorAll(
      "h1,h2,h3,h4,h5,h6,legend,strong,b,p,span,div,td,th,label"
    )) {
      scanned += 1;
      if (scanned > 4000) break;
      let own = "";
      for (const node of element.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) own += node.textContent ?? "";
      }
      own = own.replaceAll(/\s+/gu, " ").trim().replace(/:$/u, "");
      if (own.length < 5 || own.length > 32 || !summary.test(own)) continue;
      const seen = element.getBoundingClientRect();
      if (seen.width === 0 || seen.bottom < 0 || seen.top > viewHeight)
        continue;
      let panel = element.parentElement;
      for (let depth = 0; panel && depth < 8; depth += 1) {
        const box = panel.getBoundingClientRect();
        if (
          box.width >= 220 &&
          box.height >= 120 &&
          box.width * box.height <= viewWidth * viewHeight * 0.8 &&
          panel instanceof HTMLElement &&
          amount.test(panel.innerText)
        ) {
          break;
        }
        panel = panel.parentElement;
      }
      if (!panel) continue;
      let row: Element = panel;
      for (let depth = 0; row.parentElement && depth < 6; depth += 1) {
        if (row.getBoundingClientRect().width >= viewWidth * 0.6) break;
        row = row.parentElement;
      }
      const wide = row.getBoundingClientRect();
      const box =
        wide.width >= viewWidth * 0.6 ? wide : panel.getBoundingClientRect();
      const top = Math.max(0, box.top);
      const bottom = Math.min(viewHeight, box.bottom);
      const left = Math.max(0, box.left);
      const right = Math.min(viewWidth, box.right);
      if (bottom - top >= 120 && right - left >= 200) {
        focus = {
          x: Math.round(left),
          y: Math.round(top),
          width: Math.round(right - left),
          height: Math.round(bottom - top),
          viewportWidth: viewWidth,
        };
        break;
      }
    }
  }
  const payLinks: string[] = [];
  for (const element of document.querySelectorAll("a[href]")) {
    const href = element.getAttribute("href") ?? "";
    if (payLinks.length >= 3) break;
    if (
      /^upi:/iu.test(href) ||
      (/^intent:/iu.test(href) && /scheme=upi/iu.test(href))
    ) {
      payLinks.push(href.slice(0, 1000));
    }
  }
  return {
    url: location.href,
    title: document.title.slice(0, 400),
    meta,
    jsonLd,
    images,
    links,
    focus,
    payLinks,
  };
}

// Markup, for a reader that cannot run the page ---------------------------------------------------

const entities: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

export function decodeEntities(text: string) {
  return text.replaceAll(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/giu,
    (whole, name: string) => {
      if (name.startsWith("#x") || name.startsWith("#X")) {
        const code = Number.parseInt(name.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code < 0x11_00_00
          ? String.fromCodePoint(code)
          : whole;
      }
      if (name.startsWith("#")) {
        const code = Number.parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x11_00_00
          ? String.fromCodePoint(code)
          : whole;
      }
      return entities.get(name.toLowerCase()) ?? whole;
    }
  );
}

/** The attributes of one tag, names lower case and values decoded. */
export function attributesOf(tag: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const inside = tag.replace(/^<[a-z]+/iu, "").replace(/\/?>$/u, "");
  for (const match of inside.matchAll(
    /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu
  )) {
    const name = (match[1] ?? "").toLowerCase();
    if (name === "" || found.has(name)) continue;
    found.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return found;
}

function sizeOf(value: string | undefined) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed < 100_000 ? parsed : 0;
}

function resolved(raw: string, base: string) {
  try {
    return new URL(raw.trim(), base).href;
  } catch {
    return undefined;
  }
}

/** What a picture's own markup says its address is, lazy loaders included. */
function imageSource(attributes: ReadonlyMap<string, string>) {
  const lazy =
    attributes.get("data-old-hires") ??
    attributes.get("data-src") ??
    attributes.get("data-lazy-src") ??
    attributes.get("data-original");
  const src = attributes.get("src");
  const fromSet = (attributes.get("srcset") ?? attributes.get("data-srcset"))
    ?.split(",")
    .map((part) => part.trim().split(/\s+/u))
    .findLast(([address]) => address !== undefined && address !== "")?.[0];
  for (const candidate of [lazy, src, fromSet]) {
    if (candidate && !candidate.startsWith("data:")) return candidate;
  }
  return undefined;
}

/** The same reading as `readPageMedia`, from markup a reader fetched, with no sizes as drawn. */
export function rawMediaOfMarkup(
  html: string,
  url: string,
  options: ReadPageMediaOptions = pageMediaReadOptions
): RawPageMedia {
  const cleaned = html.replaceAll(/<!--[\s\S]*?-->/gu, " ");
  const meta: [string, string][] = [];
  for (const [tag] of cleaned.matchAll(/<meta\b[^>]*>/giu)) {
    if (meta.length >= 200) break;
    const attributes = attributesOf(tag);
    const key = (
      attributes.get("property") ??
      attributes.get("name") ??
      attributes.get("itemprop") ??
      ""
    )
      .trim()
      .toLowerCase();
    const content = (attributes.get("content") ?? "").trim();
    if (key !== "" && content !== "") meta.push([key, content.slice(0, 2000)]);
  }
  const jsonLd: string[] = [];
  for (const match of cleaned.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu
  )) {
    if (jsonLd.length >= options.maxJsonLd) break;
    const type = attributesOf(`<script${match[1] ?? ""}>`).get("type");
    if (type?.trim().toLowerCase() !== "application/ld+json") continue;
    jsonLd.push((match[2] ?? "").slice(0, options.maxJsonLdChars));
  }
  const images: RawImage[] = [];
  const outside = cleaned.replaceAll(
    /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu,
    " "
  );
  for (const [tag] of outside.matchAll(/<img\b[^>]*>/giu)) {
    if (images.length >= options.maxImages) break;
    const attributes = attributesOf(tag);
    const source = imageSource(attributes);
    const src = source === undefined ? undefined : resolved(source, url);
    if (src === undefined) continue;
    images.push({
      src,
      alt: (attributes.get("alt") ?? attributes.get("title") ?? "")
        .trim()
        .slice(0, 200),
      width: sizeOf(attributes.get("width")),
      height: sizeOf(attributes.get("height")),
      shownWidth: 0,
      shownHeight: 0,
    });
  }
  const links: { rel: string; href: string; sizes: string }[] = [];
  for (const [tag] of cleaned.matchAll(/<link\b[^>]*>/giu)) {
    if (links.length >= 20) break;
    const attributes = attributesOf(tag);
    const rel = (attributes.get("rel") ?? "").toLowerCase();
    const href = attributes.get("href");
    if (!/icon|image_src/u.test(rel) || !href) continue;
    const absolute = resolved(href, url);
    if (absolute) {
      links.push({ rel, href: absolute, sizes: attributes.get("sizes") ?? "" });
    }
  }
  const title = /<title[^>]*>([^<]*)<\/title>/iu.exec(cleaned)?.[1];
  return {
    url,
    title: decodeEntities(title ?? "")
      .trim()
      .slice(0, 400),
    meta,
    jsonLd,
    images,
    links,
  };
}

// From either reading, what the page is for ----------------------------------------------------

/** A JSON-LD value, parsed as JSON at the boundary and read field by field through these schemas. */
type Value = JsonValue | undefined;
const listSchema = z.array(jsonValueSchema);
const stringSchema = z.string();
const finiteSchema = z.number();

function nodeOf(value: Value): JsonObject | undefined {
  return listSchema.safeParse(value).success
    ? undefined
    : jsonObjectSchema.safeParse(value).data;
}

function listOf(value: Value): readonly Value[] {
  return listSchema.safeParse(value).data ?? [value];
}

function parsedJson(text: string): Value {
  // Some sites wrap it in a CDATA comment; a document that does not parse says nothing.
  const body = text
    .trim()
    .replace(/^\/\/\s*<!\[CDATA\[/u, "")
    .replace(/\/\/\s*\]\]>$/u, "");
  try {
    return jsonValueSchema.parse(JSON.parse(body));
  } catch {
    return undefined;
  }
}

/** Every object node in a JSON-LD document, `@graph` and nested lists included, to a limit. */
function nodesOf(documents: readonly string[]) {
  const nodes: JsonObject[] = [];
  const visit = (value: Value, depth: number) => {
    if (value === undefined || depth > 4 || nodes.length > 200) return;
    const list = listSchema.safeParse(value).data;
    if (list) {
      for (const item of list) visit(item, depth + 1);
      return;
    }
    const node = nodeOf(value);
    if (!node) return;
    nodes.push(node);
    visit(node["@graph"], depth + 1);
    visit(node.mainEntity, depth + 1);
    visit(node.itemListElement, depth + 1);
    visit(node.item, depth + 1);
  };
  for (const document of documents) visit(parsedJson(document), 0);
  return nodes;
}

function typesOf(node: JsonObject) {
  return listOf(node["@type"]).flatMap(
    (item) => stringSchema.safeParse(item).data ?? []
  );
}

const hotelTypes: ReadonlySet<string> = new Set([
  "hotel",
  "lodgingbusiness",
  "resort",
  "motel",
  "hostel",
  "bedandbreakfast",
  "vacationrental",
  "apartment",
]);
const placeTypes: ReadonlySet<string> = new Set([
  "restaurant",
  "foodestablishment",
  "cafeorcoffeeshop",
  "barorpub",
  "localbusiness",
  "touristattraction",
  "place",
  "landmarksorhistoricalbuildings",
  "museum",
  "park",
  "store",
]);

function bareType(type: string) {
  return type.toLowerCase().replace(/^.*[/:]/u, "");
}

function kindOfType(type: string): PageMediaKind | undefined {
  const lower = bareType(type);
  if (lower === "product" || lower === "productgroup") return "product";
  if (hotelTypes.has(lower)) return "hotel";
  if (placeTypes.has(lower)) return "place";
  return undefined;
}

/** Markup that lists things rather than being about one: never one option's own page (CBK14). */
const listTypes: ReadonlySet<string> = new Set([
  "itemlist",
  "offercatalog",
  "collectionpage",
  "searchresultspage",
]);

/**
 * Whether a page's markup is about one product, hotel or place, or lists many (CBK14, CBK20; see
 * `PageMedia.about`). A breadcrumb trail is a list of the site's own sections, not of things. Its
 * structured data alone decides: an `og:type` says nothing of how many things a page holds (a
 * shop's collection is `product.group`, a directory `business.business`), so a page whose data
 * names nothing cannot tell, and a thing marked up with no name is not named.
 */
function aboutOf(nodes: readonly JsonObject[]): PageMedia["about"] {
  const listed = nodes.some((node) => {
    const types = typesOf(node).map(bareType);
    if (types.includes("breadcrumblist")) return false;
    return (
      types.some((type) => listTypes.has(type)) ||
      node.itemListElement !== undefined
    );
  });
  if (listed) return "many";
  const marked = nodes.filter((node) =>
    typesOf(node).some((type) => kindOfType(type) !== undefined)
  );
  const names = new Set(
    marked.flatMap((node) => textOf(node.name, 160)?.toLowerCase() ?? [])
  );
  const unnamed = marked.filter(
    (node) => textOf(node.name, 160) === undefined
  ).length;
  if (names.size + unnamed > 1) return "many";
  return names.size === 1 && unnamed === 0 ? "one" : undefined;
}

function textOf(value: Value, max = 200): string | undefined {
  const said =
    stringSchema.safeParse(value).data ??
    finiteSchema.safeParse(value).data?.toString();
  if (said !== undefined) {
    const cleaned = decodeEntities(said)
      .replaceAll(/<[^>]*>/gu, " ")
      .replaceAll(/\s+/gu, " ")
      .trim();
    return cleaned === "" ? undefined : cleaned.slice(0, max);
  }
  const list = listSchema.safeParse(value).data;
  if (list) return textOf(list[0], max);
  const node = nodeOf(value);
  return node ? textOf(node.name, max) : undefined;
}

function numberOf(value: Value): number | undefined {
  const number = finiteSchema.safeParse(value).data;
  if (number !== undefined) return number;
  const written = stringSchema.safeParse(value).data;
  if (written === undefined) return undefined;
  // "1,299.00", "1.299,00" and "₹ 1,299" all happen. Only plain forms are taken.
  const cleaned = written.replaceAll(/[^\d.,]/gu, "");
  if (cleaned === "") return undefined;
  const european = /^\d{1,3}(?:\.\d{3})*,\d{1,2}$/u.test(cleaned);
  const normal = european
    ? cleaned.replaceAll(".", "").replace(",", ".")
    : cleaned.replaceAll(",", "");
  const parsed = Number(normal);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function currencyOf(value: Value) {
  const code = stringSchema.safeParse(value).data?.trim().toUpperCase() ?? "";
  return /^[A-Z]{3}$/u.test(code) ? code : undefined;
}

/** Each address an `image` field holds, however the page wrote it. */
function imagesIn(value: Value): string[] {
  const written = stringSchema.safeParse(value).data;
  if (written !== undefined) return [written];
  const list = listSchema.safeParse(value).data;
  if (list) return list.flatMap((item) => imagesIn(item));
  const node = nodeOf(value);
  if (!node) return [];
  return [node.contentUrl, node.url, node.thumbnailUrl].flatMap(
    (item) => stringSchema.safeParse(item).data ?? []
  );
}

function priceOfOffers(value: Value): PageMediaPrice | undefined {
  const offers = listOf(value);
  const priced: { amount: number; currency?: string | undefined }[] = [];
  let lowest = false;
  for (const item of offers) {
    const offer = nodeOf(item);
    if (!offer) continue;
    const spec = nodeOf(offer.priceSpecification);
    const amount =
      numberOf(offer.price) ??
      numberOf(offer.lowPrice) ??
      numberOf(spec?.price);
    if (amount === undefined || amount <= 0) continue;
    // A range written as its lowest is "from" that, whatever else is offered.
    if (offer.price === undefined && offer.lowPrice !== undefined) {
      lowest = true;
    }
    priced.push({
      amount,
      currency:
        currencyOf(offer.priceCurrency) ?? currencyOf(spec?.priceCurrency),
    });
  }
  const [first] = priced;
  if (!first) return undefined;
  const currencies = new Set(priced.map(({ currency }) => currency));
  if (currencies.size > 1) return undefined;
  const least = priced.reduce(
    (low, next) => (next.amount < low.amount ? next : low),
    first
  );
  const differ = priced.some(({ amount }) => amount !== least.amount);
  return {
    amount: least.amount,
    currency: least.currency,
    from: lowest || differ ? true : undefined,
  };
}

function stockOf(value: Value): boolean | undefined {
  for (const item of listOf(value)) {
    const said = stringSchema
      .safeParse(nodeOf(item)?.availability)
      .data?.toLowerCase();
    if (said === undefined) continue;
    if (/instock|limitedavailability|onlineonly|instoreonly/u.test(said)) {
      return true;
    }
    if (/outofstock|soldout|discontinued/u.test(said)) return false;
  }
  return undefined;
}

function addressOf(value: Value): string | undefined {
  if (stringSchema.safeParse(value).success) return textOf(value, 160);
  const node = nodeOf(value);
  if (!node) return undefined;
  const parts = [
    node.streetAddress,
    node.addressLocality,
    node.addressRegion,
    node.postalCode,
  ].flatMap((part) => textOf(part, 80) ?? []);
  return parts.length === 0 ? undefined : parts.join(", ").slice(0, 160);
}

/** The page's own address without its fragment, or undefined when it does not parse. */
function pageItself(base: string) {
  try {
    const page = new URL(base);
    page.hash = "";
    return page.href;
  } catch {
    return undefined;
  }
}

/**
 * A picture's address made absolute. A blank one is no picture: `new URL("", base)` is the page
 * itself, and a browser reads `<img src="">` as the page too. So the page's own address is never
 * its picture (CO-1: one GET of a store's product page as its "photo" drew the store's 429).
 */
function absoluteImage(raw: string, base: string) {
  const given = raw.trim();
  if (given === "" || given.startsWith("data:")) return undefined;
  try {
    const url = new URL(given, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password) return undefined;
    url.hash = "";
    if (url.href === pageItself(base)) return undefined;
    return url.href.length <= 2000 ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Words in a picture's address or name that say it is chrome, not the thing itself. */
const notTheThing =
  /logo|icon|sprite|avatar|badge|banner|placeholder|blank|pixel|spinner|loader|flag|rating|star|payment|button|arrow/iu;

function areaOf(image: RawImage) {
  const shown = image.shownWidth * image.shownHeight;
  return shown > 0 ? shown : image.width * image.height;
}

/** The biggest picture on the page that looks like the thing, as a last resort. */
function largestPicture(images: readonly RawImage[]) {
  return images
    .filter((image) => {
      const width = image.shownWidth > 0 ? image.shownWidth : image.width;
      const height = image.shownHeight > 0 ? image.shownHeight : image.height;
      const ratio = width / Math.max(1, height);
      return (
        width >= 200 &&
        height >= 200 &&
        ratio < 3 &&
        ratio > 1 / 3 &&
        !notTheThing.test(`${image.src} ${image.alt}`) &&
        !/\.svg(?:$|\?)/iu.test(image.src)
      );
    })
    .toSorted((a, b) => areaOf(b) - areaOf(a))
    .slice(0, 3)
    .map(({ src }) => src);
}

/** Small pictures with a name: a carrier's mark beside its name, a store's beside its own. */
function logosOf(images: readonly RawImage[], base: string): PageLogo[] {
  const seen = new Set<string>();
  const logos: PageLogo[] = [];
  for (const image of images) {
    const width = image.shownWidth > 0 ? image.shownWidth : image.width;
    const height = image.shownHeight > 0 ? image.shownHeight : image.height;
    const own = image.alt.replaceAll(/\s+/gu, " ").trim();
    const inRow = own === "" && image.context !== undefined;
    const name = inRow ? (image.context ?? "").slice(0, 300) : own;
    if (name === "" || (!inRow && name.length > 80)) continue;
    // Unknown sizes are taken: a carrier's mark in plain markup rarely says its size.
    if (width > 200 || height > 200) continue;
    if (width > 0 && width < 10) continue;
    const src = absoluteImage(image.src, base);
    if (src === undefined) continue;
    const key = `${name.toLowerCase()}|${src}`;
    if (seen.has(key)) continue;
    seen.add(key);
    logos.push(inRow ? { name, src, inRow } : { name: name.slice(0, 80), src });
    if (logos.length >= 60) break;
  }
  return logos;
}

/** Pixels on a side an icon link says it has, the largest of its sizes, or 0 when it says none. */
function iconSide(sizes: string) {
  return Math.max(
    0,
    ...sizes
      .split(/\s+/u)
      .map((size) => Number(/^(\d+)x\d+$/iu.exec(size)?.[1] ?? 0))
  );
}

/** The site's mark: a touch icon first, it is the one drawn to be seen, then the largest raster icon. */
function iconOf(raw: RawPageMedia) {
  const usable = raw.links.flatMap(({ rel, href, sizes }) => {
    if (!/\bicon\b/u.test(rel)) return [];
    const src = absoluteImage(href, raw.url);
    if (src === undefined || /\.(?:svg|ico)(?:$|\?)/iu.test(src)) return [];
    return [
      { src, touch: rel.includes("apple-touch-icon"), side: iconSide(sizes) },
    ];
  });
  return usable.toSorted(
    (a, b) => Number(b.touch) - Number(a.touch) || b.side - a.side
  )[0]?.src;
}

function hostName(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** What the page is for, from what either reader found on it. */
/**
 * A product page's rating when its main node has none: a store's review app often writes its own
 * `Product` node holding only the `aggregateRating` (decision SH3). Taken only when exactly one
 * product node is rated and it names no other product than the page's own.
 */
function soleRatingOf(nodes: readonly JsonObject[], name: string | undefined) {
  const rated = nodes.filter(
    (node) =>
      typesOf(node).some((type) => kindOfType(type) === "product") &&
      nodeOf(node.aggregateRating) !== undefined
  );
  const [only] = rated;
  if (rated.length !== 1 || !only) return undefined;
  const named = textOf(only.name, 160);
  if (named !== undefined && name !== undefined && named !== name) {
    return undefined;
  }
  return nodeOf(only.aggregateRating);
}

export function pageMediaOf(raw: RawPageMedia): PageMedia {
  const meta = new Map<string, string>();
  for (const [key, value] of raw.meta) {
    if (!meta.has(key)) meta.set(key, value);
  }
  const nodes = nodesOf(raw.jsonLd);
  let main: JsonObject | undefined;
  let kind: PageMediaKind = "page";
  for (const node of nodes) {
    const found = typesOf(node)
      .map(kindOfType)
      .find((item) => item !== undefined);
    if (found) {
      main = node;
      kind = found;
      break;
    }
  }
  const ogType = (meta.get("og:type") ?? "").toLowerCase();
  if (kind === "page") {
    if (/product/u.test(ogType) || meta.has("product:price:amount")) {
      kind = "product";
    } else if (/hotel|lodging/u.test(ogType)) {
      kind = "hotel";
    } else if (/restaurant|place|business/u.test(ogType)) {
      kind = "place";
    }
  }
  const name =
    textOf(main?.name, 160) ??
    textOf(meta.get("og:title"), 160) ??
    textOf(meta.get("twitter:title"), 160) ??
    textOf(raw.title, 160);
  const metaAmount =
    numberOf(meta.get("product:price:amount")) ??
    numberOf(meta.get("og:price:amount"));
  const price =
    priceOfOffers(main?.offers) ??
    (metaAmount !== undefined && metaAmount > 0
      ? {
          amount: metaAmount,
          currency:
            currencyOf(meta.get("product:price:currency")) ??
            currencyOf(meta.get("og:price:currency")),
        }
      : undefined);
  const seller = textOf(nodeOf(nodeOf(main?.offers)?.seller)?.name, 80);
  const store =
    textOf(meta.get("og:site_name"), 80) ?? seller ?? hostName(raw.url);
  // What its tags declare for a shared link, in the order a link preview takes them.
  const shared = [
    ...[
      meta.get("og:image:secure_url"),
      meta.get("og:image"),
      meta.get("og:image:url"),
      meta.get("twitter:image"),
      meta.get("twitter:image:src"),
      meta.get("image"),
    ].flatMap((item) => (item === undefined ? [] : [item])),
    ...raw.links
      .filter(({ rel }) => rel === "image_src")
      .map(({ href }) => href),
  ];
  const declared = [...imagesIn(main?.image), ...shared];
  const images = [
    ...new Set(
      [...declared, ...largestPicture(raw.images)].flatMap(
        (item) => absoluteImage(item, raw.url) ?? []
      )
    ),
  ].slice(0, 4);
  const rated =
    nodeOf(main?.aggregateRating) ??
    (kind === "product" ? soleRatingOf(nodes, name) : undefined);
  const ratingValue = numberOf(rated?.ratingValue);
  const best = numberOf(rated?.bestRating) ?? 5;
  const reviews = numberOf(rated?.reviewCount) ?? numberOf(rated?.ratingCount);
  // Nobody has rated it yet: a "0" is no rating, and a card never shows one.
  const rating =
    ratingValue !== undefined &&
    ratingValue > 0 &&
    best > 0 &&
    ratingValue <= best &&
    reviews !== 0
      ? Math.round((ratingValue / best) * 5 * 10) / 10
      : undefined;
  return {
    kind,
    url: raw.url,
    name,
    price,
    store,
    images,
    declaredImages: [
      ...new Set(
        declared.flatMap((item) => absoluteImage(item, raw.url) ?? [])
      ),
    ].slice(0, 4),
    previewImages: [
      ...new Set(
        [...shared, ...imagesIn(main?.image)].flatMap(
          (item) => absoluteImage(item, raw.url) ?? []
        )
      ),
    ].slice(0, 4),
    logos: logosOf(raw.images, raw.url),
    rating,
    reviews:
      reviews === undefined || reviews < 0 ? undefined : Math.round(reviews),
    address: addressOf(main?.address),
    inStock: stockOf(main?.offers),
    icon: iconOf(raw),
    about: aboutOf(nodes),
  };
}
