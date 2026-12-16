/**
 * Our own link card for one product, hotel, place or page we name (the cards round, CD1): the
 * store's own photo on a plate at the top, then a band in a pastel taken from that photo with the
 * name in two lines at most, the site with its own icon, and chips for the price, the rating and
 * the delivery, each only as the page states it. It replaces the photo with lines of text under
 * it, and reads as a phone's thumbnail: everything a person needs is in the picture, and the link
 * goes beside it as a button or a bare link, never as text in the picture.
 *
 * Every word is the page's own, read by code from its markup and its visible text (CT1), a price
 * only where the page's own words show the markup's figure too (CD1), cleaned
 * as anything read from outside is (`cardText`), and escaped into one fixed template. A picture
 * goes in only as a PNG or JPEG we encoded ourselves, as a `data:` address, and the colours only as
 * the `#rrggbb` our palette worked out. Pure.
 */
import type { VisualMark } from "../brand/mark";
import { hostOfAddress, siteOf } from "../browser/domains";
import { deliveryLineOf, visibleRatingOf } from "../browser/read-options";
import type { PageMedia } from "../ports/page-media";
import { photoFacts } from "./caption";
import type { CardTone } from "./palette";
import {
  brandHtml,
  cardFontStack,
  cardPolicy,
  escapeHtml,
  isCardColour,
  isCardPicture,
  noBreakCss,
  starSvg,
  titleHtml,
} from "./look";
import { cardText } from "./text";

/** CSS pixels: the card is drawn at twice this for a sharp picture on a phone. */
export const linkCardWidthPx = 600;
const gutterPx = 24;
const plateWidthPx = linkCardWidthPx - 2 * gutterPx;

interface LinkChip {
  readonly kind: "price" | "rating" | "delivery" | "stock";
  readonly text: string;
  /** How many ratings, shown quieter beside a rating. */
  readonly count?: string | undefined;
}

export interface LinkCard {
  readonly title: string;
  /** The site as one registrant, as people say it: `decathlon.in`. */
  readonly domain: string;
  readonly chips: readonly LinkChip[];
  /** Where it opens, with trackers and anything personal taken off (`shownLink`). */
  readonly link?: string | undefined;
}

/** A delivery line never names a condition it hangs on: "above ₹999", "on orders over $50". */
const conditional =
  /\b(?:above|over|orders?\s+(?:of|above|over)|min(?:imum)?|eligible|select(?:ed)?|t\s*&\s*c|conditions?)\b|\*/iu;

/** The words a product page leads a delivery or dispatch line with. */
const deliveryLead =
  /^(?:free\s+)?(?:standard\s+|express\s+|fast\s+)?(?:delivery|shipping|dispatch(?:es|ed)?|ships?|get\s+it|delivered|arrives?)\b/iu;

/**
 * The delivery line a product's page shows for it, as written: the first short line that starts
 * as one does and names no condition and nowhere of theirs (`deliveryLineOf`: no postcode, no
 * "deliver to"). Nothing when the page shows none, so a card never says what the page did not.
 */
export function deliveryShownIn(pageText: string | undefined) {
  if (pageText === undefined) return undefined;
  for (const raw of pageText.split(/\n+/u).slice(0, 4000)) {
    const line = raw.replaceAll(/\s+/gu, " ").trim();
    if (line.length < 8 || line.length > 48) continue;
    if (!deliveryLead.test(line) || conditional.test(line)) continue;
    // "Delivery" alone, a heading, says nothing about this product.
    if (!/\d|free|today|tomorrow|express|next\s+day/iu.test(line)) continue;
    const kept = deliveryLineOf(line);
    if (kept !== undefined) return cardText(kept, 40);
  }
  return undefined;
}

/**
 * Whether the page's visible words show this figure, as a price a person would read: any number
 * there, its separators taken out ("₹ 34,999", "34999.00", "1,29,999" all count), equal to it.
 * A page whose markup says one price and whose words say another, or none, shows no price on our
 * card: the live Calineo page's markup said ₹34,999 while the page itself showed ₹23,999.
 */
export function priceShownIn(amount: number, pageText: string) {
  for (const found of pageText.matchAll(/\d[\d,.\u00a0\u202f ]*\d|\d/gu)) {
    const written = found[0].replaceAll(/[\u00a0\u202f ]/gu, "");
    // A last separator before one or two digits is a decimal point (SC9); the rest group digits.
    const decimal = /[.,](\d{1,2})$/u.exec(written);
    const whole = (
      decimal ? written.slice(0, decimal.index) : written
    ).replaceAll(/[.,]/gu, "");
    const value = Number(`${whole}.${decimal?.[1] ?? "0"}`);
    if (Number.isFinite(value) && Math.abs(value - amount) < 0.005) return true;
  }
  return false;
}

/** "decathlon.in" from any address on it; the host itself when it has no name to give. */
export function domainOf(url: string) {
  const host = hostOfAddress(url);
  if (host === undefined || host === "") return undefined;
  return siteOf(host);
}

/** The words on the button or beside the bare link: "Open on decathlon.in". */
export function openLabel(domain: string) {
  return `Open on ${domain}`;
}

/**
 * What the card says, from the page's own markup and visible text. Undefined when the page names
 * no one thing, as a photo needs (`worthAPhoto`). A hotel's price depends on dates, so it has none
 * (CT1), and a rating counts only when the markup gives it or the page is about this one product.
 */
export function linkCardOf(
  media: PageMedia,
  options: {
    /** The page's visible text, for a rating and a delivery line its markup does not give. */
    readonly pageText?: string | undefined;
    /**
     * The price the card of picks shows for this same page, which the photo says too, so the two
     * never differ (GAP-32, decision FI14): the card's was read and kept off the page's own words.
     */
    readonly cardPrice?: string | undefined;
  } = {}
): LinkCard | undefined {
  const facts = photoFacts(media);
  const domain = domainOf(media.url);
  const title = cardText(facts.name, 110);
  if (title === undefined || domain === undefined) return undefined;
  const shown =
    media.rating === undefined && media.kind === "product"
      ? visibleRatingOf(options.pageText ?? "")
      : undefined;
  const rating = media.rating ?? shown?.rating;
  const reviews = media.rating === undefined ? shown?.reviews : media.reviews;
  const delivery =
    media.kind === "product" ? deliveryShownIn(options.pageText) : undefined;
  // The markup's price, only where the page's own words show it too, when we have them.
  const price =
    options.cardPrice ??
    (facts.price !== undefined &&
    media.price !== undefined &&
    (options.pageText === undefined ||
      priceShownIn(media.price.amount, options.pageText))
      ? facts.price
      : undefined);
  const chips: LinkChip[] = [
    ...(price === undefined ? [] : [{ kind: "price" as const, text: price }]),
    ...(rating === undefined || rating <= 0 || rating > 5
      ? []
      : [
          {
            kind: "rating" as const,
            text: rating.toFixed(1),
            count:
              reviews === undefined || reviews <= 0
                ? undefined
                : `(${reviews.toLocaleString("en-US")})`,
          },
        ]),
    ...(delivery === undefined
      ? media.inStock === false
        ? [{ kind: "stock" as const, text: "Out of stock" }]
        : []
      : [{ kind: "delivery" as const, text: delivery }]),
  ];
  return { title, domain, chips, link: facts.link };
}

function toneCss(tone: CardTone) {
  const entries = Object.entries({
    band: tone.band,
    ink: tone.ink,
    muted: tone.muted,
    chip: tone.chip,
    "chip-ink": tone.chipInk,
    accent: tone.accent,
    "on-accent": tone.onAccent,
    plate: tone.plate,
  }).filter(([, value]) => isCardColour(value));
  return `:root{${entries.map(([name, value]) => `--${name}:${value}`).join(";")}}`;
}

/**
 * The photo's plate: as tall as the photo is, within a band that keeps the card a card. A photo
 * that fits its plate, or a scene, fills it; a thing on a plain backdrop that does not is shown
 * whole, on its own backdrop's colour, so nothing of it is cut off.
 */
function plateOf(width: number, height: number, plain: boolean) {
  const ratio = width > 0 && height > 0 ? height / width : 1;
  const [least, most] = plain ? [0.72, 1] : [0.62, 0.9];
  const shown = Math.min(most, Math.max(least, ratio));
  const fills = !plain || Math.abs(shown - ratio) / ratio <= 0.06;
  // Shown whole, a photo taller than its plate leaves bars at its sides; a wider one, above and below.
  return {
    height: Math.round(plateWidthPx * shown),
    fills,
    bars: ratio > shown ? ("sides" as const) : ("ends" as const),
  };
}

/**
 * The bars beside a photo shown whole, each the colours of the photo's edge it meets, shaded along
 * it as the photo is, so the photo runs on into its plate with no seam.
 */
function barsStyle(tone: CardTone, bars: "sides" | "ends") {
  const edges = tone.edges;
  if (edges === undefined) return "";
  const [first, second] =
    bars === "sides" ? [edges.left, edges.right] : [edges.top, edges.bottom];
  const along = bars === "sides" ? "to bottom" : "to right";
  const colours = [...first, ...second];
  if (colours.length === 0 || !colours.every(isCardColour)) return "";
  const gradient = (stops: readonly string[]) =>
    `linear-gradient(${along},${stops.join(",")})`;
  const [near, far] = bars === "sides" ? ["left", "right"] : ["top", "bottom"];
  const size = bars === "sides" ? "50% 100%" : "100% 50%";
  return ` style="background:${gradient(first)} ${near}/${size} no-repeat,${gradient(second)} ${far}/${size} no-repeat"`;
}

function chipHtml(chip: LinkChip) {
  if (chip.kind === "rating") {
    return `<span class="chip rating">${starSvg}<span>${escapeHtml(chip.text)}</span>${chip.count === undefined ? "" : `<span class="count">${escapeHtml(chip.count)}</span>`}</span>`;
  }
  return `<span class="chip ${chip.kind}">${escapeHtml(chip.text)}</span>`;
}

/** The site's own icon, as bytes we drew, or its first letter on the card's accent. */
function siteMark(domain: string, favicon: string | undefined) {
  if (favicon !== undefined && isCardPicture(favicon)) {
    return `<span class="favicon"><img alt="" src="${favicon}"></span>`;
  }
  const letter = /\p{L}|\p{N}/u.exec(domain)?.[0]?.toUpperCase() ?? "•";
  return `<span class="favicon letter">${escapeHtml(letter)}</span>`;
}

function linkCardCss(tone: CardTone, plate: number) {
  return `${toneCss(tone)}
${noBreakCss}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--band)}
body{font-family:${cardFontStack};color:var(--ink);-webkit-font-smoothing:antialiased;font-kerning:normal}
#card{width:${String(linkCardWidthPx)}px;padding:${String(gutterPx)}px ${String(gutterPx)}px 22px;background:var(--band)}
.plate{position:relative;width:${String(plateWidthPx)}px;height:${String(plate)}px;border-radius:30px;background:var(--plate);overflow:hidden;box-shadow:0 1px 2px rgba(17,24,39,.06),0 10px 30px -10px rgba(17,24,39,.22)}
.plate img{display:block;width:100%;height:100%}
.plate.whole img{object-fit:contain}
.plate.fill img{object-fit:cover}
.band{padding:26px 6px 0}
h1{font-size:34px;line-height:1.16;font-weight:640;letter-spacing:-.021em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.site{margin-top:13px;display:flex;align-items:center;gap:10px;font-size:22px;line-height:30px;font-weight:520;color:var(--muted);letter-spacing:-.005em}
.favicon{flex:none;width:30px;height:30px;border-radius:9px;overflow:hidden;background:#ffffff;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 1px rgba(17,24,39,.08)}
.favicon img{width:30px;height:30px;object-fit:contain}
.favicon.letter{background:var(--accent);color:var(--on-accent);font-size:17px;font-weight:700;box-shadow:none}
.chips{margin-top:20px;display:flex;flex-wrap:wrap;gap:10px}
.chip{display:inline-flex;align-items:center;gap:7px;height:44px;padding:0 18px;border-radius:22px;background:var(--chip);color:var(--chip-ink);font-size:21px;line-height:1;font-weight:600;white-space:nowrap}
.chip.price{background:var(--ink);color:var(--band);font-weight:650;letter-spacing:-.01em}
.chip svg{width:19px;height:19px;flex:none;fill:currentColor;margin-top:-1px}
.chip .count{font-weight:500}
.brand{display:flex;align-items:center;justify-content:flex-end;gap:7px;margin-top:22px;padding:0 4px;font-size:15px;line-height:1;color:var(--muted)}
.brand b{font-weight:700;color:var(--ink)}
.brand i{width:8px;height:8px;border-radius:4px;background:var(--accent);display:inline-block}
`;
}

/**
 * The card as HTML for our own Chromium to draw. `photo` is the store's photo as a `data:` address
 * we encoded, with its size; without one that passes, there is no card, as a card without its photo
 * is only words. `favicon` is the site's own icon, the same way, else its first letter.
 */
export function linkCardHtml(
  card: LinkCard,
  look: {
    readonly photo: string;
    readonly photoWidth: number;
    readonly photoHeight: number;
    readonly favicon?: string | undefined;
    readonly tone: CardTone;
  },
  brand?: VisualMark
): string | undefined {
  if (!isCardPicture(look.photo)) return undefined;
  const plate = plateOf(look.photoWidth, look.photoHeight, look.tone.plain);
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${cardPolicy}">`,
    `<style>${linkCardCss(look.tone, plate.height)}</style></head><body>`,
    '<div id="card" class="link">',
    `<div class="plate ${plate.fills ? "fill" : "whole"}"${plate.fills ? "" : barsStyle(look.tone, plate.bars)}><img alt="" src="${look.photo}"></div>`,
    '<div class="band">',
    `<h1>${titleHtml(card.title)}</h1>`,
    `<div class="site">${siteMark(card.domain, look.favicon)}<span>${escapeHtml(card.domain)}</span></div>`,
    card.chips.length === 0
      ? ""
      : `<div class="chips">${card.chips.map(chipHtml).join("")}</div>`,
    "</div>",
    brand === undefined ? "" : brandHtml(brand),
    "</div></body></html>",
  ].join("");
}

/** What the card shows, in words, for the record and for a reader that cannot see the picture. */
export function linkCardWords(card: LinkCard) {
  const chips = card.chips.map((chip) =>
    chip.kind === "rating"
      ? `★ ${chip.text}${chip.count === undefined ? "" : ` ${chip.count}`}`
      : chip.text
  );
  return [card.title, [card.domain, ...chips].join(" · ")].join("\n");
}
