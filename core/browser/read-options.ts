/**
 * Options the browser read off a page, in the shape every booking search hands back (`Offer`), so
 * they are shown as the same numbered card a vendor's would be (decision RV3). The worker's model
 * copies each option from the page it read, field by field, as the page writes it, and code keeps
 * only what that page's own text shows: the name, the price as written, the times, the stops and
 * the duration. A field the page does not show is dropped, and an option whose name or price the
 * page does not show is dropped whole, so a card never carries a figure the browser did not see.
 * The link is always the page the option was read on, never an address the model wrote.
 *
 * Pure: the page text comes from the evidence the reading tool recorded.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import type { Offer } from "../ports/booking/offers";
import type { ElementTarget } from "../ports/browser";
import { marksOtherCurrency, opensAnotherPage } from "./commit";
import { hostOfAddress, siteOf } from "./domains";
import { priceBasisOf } from "./price-basis";

/** At most this many options a reading, as a card carries. */
export const mostReadOptions = 6;

/**
 * The most of a field an option keeps, and the limit each field's description states to the model.
 * A store's product name runs past it (cot3, 2026-11-19: a 198-character Amazon name failed the
 * whole report_options call's type validation, so no card was made). So a longer field is cut at
 * a word, never refused (decision BOD6): what is kept is how the page begins it, which the check
 * below still finds on the page, so the cut adds nothing the page does not show.
 */
export const shownLimit = 160;

/** Separators a cut can leave at the end: "... Safety Belt |" reads as "... Safety Belt". */
const trailingSeparators = /[\s|,;:/&+\-\u2010-\u2015·•]+$/u;
/** The same at the start of a name's end, so "head … | Swing Cradle" reads "head … Swing Cradle". */
const leadingSeparators = /^[\s|,;:/&+\-\u2010-\u2015·•]+/u;

/**
 * `text` cut to at most `limit` characters at the last space within it, with any separator left at
 * the end taken off (BOD6). A text with no space in its second half is cut at the limit itself.
 */
export function cutAtWord(text: string, limit: number) {
  if (text.length <= limit) return text;
  const reach = text.slice(0, limit + 1);
  const space = Math.max(reach.lastIndexOf(" "), reach.lastIndexOf("\n"));
  const cut =
    space >= limit / 2
      ? reach.slice(0, space).replace(trailingSeparators, "")
      : wholeCharacters(text, limit);
  return cut === "" ? wholeCharacters(text, limit) : cut;
}

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * At most `limit` UTF-16 units of `text`, in whole characters as a person sees them: never half an
 * emoji's pair (BOV8), and never one part of an emoji joined from several, such as a family (BOV13).
 */
function wholeCharacters(text: string, limit: number) {
  let end = 0;
  for (const { index, segment } of characters.segment(text)) {
    if (index + segment.length > limit) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

/**
 * A field as the page writes it, never refused (BOD6): an empty one, or one past `shownLimit`, is
 * read as not given, so one blank or long field never refuses the whole call (BOV8). A long one is
 * left out whole rather than cut, because a cut keeps how a line begins and could hide how it ends:
 * "... currently unavailable for 560001", which `deliveryLineOf` drops when it reads the whole line
 * (decision BOG1). Only the name is cut, and the card marks its cut (`toldApart`).
 */
const shown = z
  .string()
  .trim()
  .transform((text) =>
    text === "" || text.length > shownLimit ? undefined : text
  );

/**
 * The price as the page writes it, which is never cut: a cut could keep a struck-out figure alone
 * ("MRP ₹19,999 ₹6,799"). One past `shownLimit` is not one price as a page writes it, so
 * `checkReadOptions` drops that option, and the rest of the call stands (BOD6). An empty one drops
 * that option too, never the call (BOV8).
 */
const priceText = z.string().trim();

/**
 * The most of a whole name kept beside its cut (BOV8): far past any store's product name, and only
 * ever shown once the page shows it whole beside that option's price.
 */
const wholeTitleLimit = 400;

/** What each field's description adds, so the model knows the limit (BOD6). */
const cutNote = ` Up to ${String(shownLimit)} characters: a longer one is cut at a word.`;

const readOptionFields = z.object({
  evidence_id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("The evidence_id of the reading that shows this option."),
  title: z
    .string()
    .trim()
    .describe(
      `The option as the page names it: the airline and flight, the hotel, the product.${cutNote}`
    ),
  supplier: shown
    .optional()
    .describe("Who sells it, as the page names them, if it does."),
  price_shown: priceText.describe(
    "The price exactly as the page writes it, symbol and all, such as ₹45,210 or A$1,204.50. Only the price, never cut."
  ),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .describe("ISO 4217, such as INR or AUD."),
  departs_shown: shown
    .optional()
    .describe(
      "The departure or start time as the page writes it, such as 9:40 PM."
    ),
  arrives_shown: shown
    .optional()
    .describe("The arrival or end time as the page writes it."),
  departs_on: formats
    .isoDate()
    .optional()
    .describe("The date it departs or starts, from the search."),
  duration_shown: shown
    .optional()
    .describe("The duration as the page writes it, such as 13 hr 5 min."),
  stops_shown: shown
    .optional()
    .describe("The stops as the page writes them, such as Nonstop or 1 stop."),
  where: shown.optional().describe("Where it is, as the page writes it."),
  rating_shown: shown
    .optional()
    .describe(
      "A product's or a place's rating as the page writes it, such as 4.3 out of 5 or 4.3 (1,234 ratings)."
    ),
  delivery_shown: shown
    .optional()
    .describe(
      "A product's delivery or stock line as the page writes it, such as Delivery by Tue, 12 Nov or In stock."
    ),
});

/**
 * The fields a reading carries past the ones above (decision SXS2-P3b-2), with no words: their
 * description is the prompt registry's (`tool/report-options`), which this pure module cannot read,
 * so whoever builds the schema describes each where it reads those words (`agent/lib/cards/report.ts`),
 * and `local-registry/no-unregistered-model-text` reads them there (the registry release's second
 * merge with v0.33.20, PRG311).
 */
export const readOptionAddedFields = {
  /** `price_basis_shown`: what the price is for, as the page writes it. */
  priceBasis: shown.optional(),
  /** `ends_on`: the date it ends, from the search, such as a stay's check-out. */
  endsOn: formats.isoDate().optional(),
} as const;

/** Those fields, each described by the caller with the registry's words. */
export interface ReadOptionAddedFields {
  readonly priceBasis: typeof readOptionAddedFields.priceBasis;
  readonly endsOn: typeof readOptionAddedFields.endsOn;
}

/**
 * One option as the model reported it. The name is cut at a word to `shownLimit` (BOD6); a longer
 * one is also kept whole (to `wholeTitleLimit`) as `wholeTitle`, which is shown only to tell apart
 * two variants the cut makes one name, and only where the page shows it beside that price (BOV8).
 * An empty name stays empty, and `checkReadOptions` drops that option alone. The fields this
 * module's own words describe come first, in their order, and the registry's after them.
 */
export function readOptionSchemaWith(added: ReadOptionAddedFields) {
  return readOptionFields
    .extend({
      price_basis_shown: added.priceBasis,
      ends_on: added.endsOn,
    })
    .transform(({ title, ...rest }): ReadOption => {
      const option: ReadOption = {
        ...rest,
        title: cutAtWord(title, shownLimit),
      };
      return title.length > shownLimit
        ? { ...option, wholeTitle: cutAtWord(title, wholeTitleLimit) }
        : option;
    });
}
export type ReadOption = Omit<z.infer<typeof readOptionFields>, "title"> & {
  readonly title: string;
  readonly wholeTitle?: string | undefined;
  /** What the price is for, as the page writes it: "per night", "for two" (SXS2-P3b-2). */
  readonly price_basis_shown?: string | undefined;
  /** The date it ends, from the search: a stay's check-out (SXS2-P3b-1). */
  readonly ends_on?: string | undefined;
};

export interface ReadPage {
  readonly id: string;
  readonly url?: string | undefined;
  readonly text: string;
}

/** Text compared as a person reads it: case, spaces and the kinds of space and dash set aside. */
function plain(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/[\u00a0\u202f\u2009\s]+/gu, " ")
      .replaceAll(/[\u2010-\u2015]/gu, "-")
      // "₹ 7,298" and "₹7,298", "Rs. 9,990" and "Rs.9,990" are one price, however a store spaces it
      // (the live baby-cot run, decision SC1).
      .replaceAll(/([₹$€£¥]|\brs\.?|\binr) (?=\d)/gu, "$1")
      .trim()
  );
}

function shows(page: string, words: string | undefined) {
  if (words === undefined) return false;
  const wanted = plain(words);
  return wanted !== "" && page.includes(wanted);
}

function indicesOf(page: string, words: string) {
  const wanted = plain(words);
  const found: number[] = [];
  if (wanted === "") return found;
  for (
    let at = page.indexOf(wanted);
    at !== -1;
    at = page.indexOf(wanted, at + 1)
  ) {
    found.push(at);
  }
  return found;
}

/** Something written as a price: a currency sign or code beside a figure. */
const priceLike =
  /(?:[₹$€£¥]|\b(?:rs\.?|inr|aud|usd|eur|gbp|cad|sgd|nzd))\s?\d|\d\s?(?:€|\b(?:inr|aud|usd|eur|gbp)\b)/u;

/** How far a name and its price may sit apart, and how far round them the rest of a row reaches. */
const rowSpan = 400;
const rowBefore = 100;
const rowAfter = 30;
/**
 * A product's page puts its rating above the price and its delivery line below it, further than a
 * flight's row runs. So for a product a rating may sit a little before the row, and a delivery line
 * a little after it, but only with no other price between, so a neighbour's rating on a listing
 * never counts as this one's (decision SC1).
 */
const productBefore = 250;
const productAfter = 400;

/**
 * A price a store prints beside its own as what it was, not as another product's: "MRP ₹19,999",
 * "M.R.P.: ₹19,999", "Save ₹7,000". These do not split a product's name from its price.
 */
const labelledPriceSource =
  /\b(?:mrp|m\.r\.p\.?|list price|regular price|was|you save|save)\s*:?\s*(?:[₹$€£¥]|\b(?:rs\.?|inr|aud|usd|eur|gbp)\b)\s?\d[\d,.]*/u;

/** The text with those labelled prices taken out, for telling two rows apart. */
function withoutLabelledPrices(text: string) {
  return text.replaceAll(new RegExp(labelledPriceSource.source, "gu"), " ");
}

interface Row {
  /** The row as a flight's is read: just round its name and price. */
  readonly text: string;
  /** Where its name and price sit, first to last. */
  readonly from: number;
  readonly to: number;
}

/**
 * The stretch of the page that is this option's own row: from a little before its name or price,
 * whichever comes first, to just after the other, for the pair that sits closest. Every other
 * field is looked for there alone, so a figure from the next row is never taken for this one's.
 */
function rowOf(
  page: string,
  title: string,
  price: string,
  product = false
): Row | undefined {
  const titles = indicesOf(page, title);
  const prices = indicesOf(page, price);
  let best: Row | undefined;
  let gap = Number.POSITIVE_INFINITY;
  for (const at of titles) {
    for (const cost of prices) {
      const distance = Math.abs(cost - at);
      if (distance > rowSpan || distance >= gap) continue;
      // Another price between them means the name and this price are on two rows.
      const between =
        at < cost
          ? page.slice(at + plain(title).length, cost)
          : page.slice(cost + plain(price).length, at);
      if (priceLike.test(product ? withoutLabelledPrices(between) : between)) {
        continue;
      }
      gap = distance;
      const first = Math.min(at, cost);
      const last = Math.max(
        at + plain(title).length,
        cost + plain(price).length
      );
      best = {
        text: page.slice(Math.max(0, first - rowBefore), last + rowAfter),
        from: first,
        to: last,
      };
    }
  }
  return best;
}

/**
 * Whether a product's field is its own: in its row, or a little before it (a rating) or after it
 * (a delivery line) with no other price in between.
 */
function nearRow(
  page: string,
  row: Row,
  words: string | undefined,
  side: "before" | "after"
) {
  if (words === undefined) return false;
  const length = plain(words).length;
  return indicesOf(page, words).some((at) =>
    at >= row.from && at + length <= row.to + rowAfter
      ? true
      : side === "before"
        ? at < row.from &&
          row.from - at <= productBefore &&
          !priceLike.test(page.slice(at + length, row.from))
        : at >= row.to &&
          at - row.to <= productAfter &&
          !priceLike.test(withoutLabelledPrices(page.slice(row.to, at)))
  );
}

/** Minor units in a currency: none for yen and won, two for nearly all the rest. */
const noMinor: ReadonlySet<string> = new Set([
  "JPY",
  "KRW",
  "VND",
  "CLP",
  "ISK",
]);

/** The amount a price as written says, in minor units, or nothing when it says no one amount. */
export function amountOf(priceShown: string, currency: string) {
  const figures = priceShown.match(/\d[\d,.\s\u00a0\u202f]*/gu) ?? [];
  const [figure] = figures;
  if (figure === undefined || figures.length !== 1) return undefined;
  const raw = figure.replaceAll(/[\s\u00a0\u202f]/gu, "");
  // A last separator followed by one or two digits is a decimal point, as 1,204.50, 1.204,50 or
  // a store's 9356.4; three digits after one are thousands.
  const decimal = /[.,](\d{1,2})$/u.exec(raw);
  const whole = (
    decimal ? raw.slice(0, -1 - (decimal[1] ?? "").length) : raw
  ).replaceAll(/[.,]/gu, "");
  if (!/^\d{1,9}$/u.test(whole)) return undefined;
  const cents = (decimal?.[1] ?? "00").padEnd(2, "0");
  if (noMinor.has(currency)) return decimal ? undefined : Number(whole);
  return Number(whole) * 100 + Number(cents);
}

/** Minutes in a duration as written: 13 hr 5 min, 13h 05m, 1 day 2 hr. */
export function minutesOf(durationShown: string) {
  const text = plain(durationShown);
  const days = /(\d+)\s*(?:d|day|days)\b/u.exec(text);
  const hours = /(\d+)\s*(?:h|hr|hrs|hour|hours)\b/u.exec(text);
  const minutes = /(\d+)\s*(?:m|min|mins|minute|minutes)\b/u.exec(text);
  if (!days && !hours && !minutes) return undefined;
  return (
    Number(days?.[1] ?? 0) * 1440 +
    Number(hours?.[1] ?? 0) * 60 +
    Number(minutes?.[1] ?? 0)
  );
}

/**
 * A rating as written, out of five: "4.3 out of 5", "4.3★", "4.3/5 (1,234 ratings)". The first
 * figure of at most five with a decimal or alone is the rating, a scale other than five is turned
 * to five, and a figure in brackets or before "ratings" or "reviews" is how many there are.
 */
export function ratingOf(ratingShown: string) {
  const text = plain(ratingShown);
  const scored = /(\d(?:[.,]\d)?)\s*(?:\/|out of)\s*(\d{1,2})\b/u.exec(text);
  const bare = /(?:^|[^\d.,])(\d(?:[.,]\d)?)(?![\d.,])/u.exec(text);
  const value = Number((scored?.[1] ?? bare?.[1] ?? "").replace(",", "."));
  const scale = Number(scored?.[2] ?? 5);
  if (!Number.isFinite(value) || value <= 0 || scale <= 0 || value > scale) {
    return undefined;
  }
  const rating = Math.round((value / scale) * 5 * 10) / 10;
  const counted =
    /\(\s*([\d,.]+[kK]?)\s*\)|([\d,.]+[kK]?)\s*(?:ratings?|reviews?|global ratings)/u.exec(
      text
    );
  const raw = (counted?.[1] ?? counted?.[2])?.replaceAll(",", "");
  const reviews =
    raw === undefined
      ? undefined
      : /k$/iu.test(raw)
        ? Math.round(Number(raw.slice(0, -1)) * 1000)
        : Number(raw);
  return {
    rating,
    reviews:
      reviews !== undefined && Number.isSafeInteger(reviews) && reviews > 0
        ? reviews
        : undefined,
  };
}

/** A rating a product page writes for itself: "4.4 out of 5 stars", "4.3/5", "4.5★", "Rated 4.6". */
const visibleRatings = () =>
  /(?:\brated\s+)?(?<![\d.,])(\d(?:[.,]\d{1,2})?)\s*(?:out of\s*5\b(?:\s*stars?)?|\/\s*5\b|★|\s?stars?\b)|\brated\s+(\d(?:[.,]\d{1,2})?)\b|★\s*(\d[.,]\d{1,2})\b/gu;
/** How many rated it, just after the rating: "(1,234)", "1,234 ratings", "based on 87 reviews". */
const ratedBy =
  /^[^\d\n]{0,24}?\(?\s*([\d,]{1,9})\s*(?:\)|(?:(?:global|customer|verified)\s+)?(?:ratings?|reviews?)\b)/u;

/**
 * A product's rating as its own page shows it, for a card when the page's markup gives none
 * (decision SH3). Only a page about one product is read, and only when every rating on it says
 * the same: a page whose "you may also like" rates other things, or that lists each review's own
 * stars, gives none rather than a neighbour's. A whole number alone, with nobody counted, could be
 * one review's five stars, so it needs a count beside it.
 */
export function visibleRatingOf(
  pageText: string
): { readonly rating: number; readonly reviews?: number } | undefined {
  const text = plain(pageText);
  const found: { value: number; decimal: boolean; reviews?: number }[] = [];
  for (const match of text.matchAll(visibleRatings())) {
    const written = match[1] ?? match[2] ?? match[3];
    if (written === undefined) continue;
    const value = Number(written.replace(",", "."));
    if (!Number.isFinite(value) || value <= 0 || value > 5) continue;
    const end = match.index + match[0].length;
    const after = text.slice(end, end + 60);
    const counted = ratedBy.exec(after)?.[1]?.replaceAll(",", "");
    const reviews = counted === undefined ? undefined : Number(counted);
    found.push({
      value: Math.round(value * 10) / 10,
      decimal: /[.,]/u.test(written),
      reviews:
        reviews !== undefined && Number.isSafeInteger(reviews) && reviews > 0
          ? reviews
          : undefined,
    });
    if (found.length > 40) break;
  }
  const values = new Set(found.map(({ value }) => value));
  const [value] = values;
  if (values.size !== 1 || value === undefined) return undefined;
  const reviews = found.find((item) => item.reviews !== undefined)?.reviews;
  if (!found.some(({ decimal }) => decimal) && reviews === undefined) {
    return undefined;
  }
  return reviews === undefined ? { rating: value } : { rating: value, reviews };
}

/**
 * A delivery or stock line a card may carry: as the page wrote it, and never one that names where
 * it would go. A postcode in it ("Deliver to Bengaluru 560034") is somewhere of theirs, so the line
 * is left off whole (VD2's rule, nothing personal on a card).
 */
export function deliveryLineOf(deliveryShown: string) {
  const line = deliveryShown.replaceAll(/\s+/gu, " ").trim();
  if (
    line === "" ||
    /\b\d{5,6}\b/u.test(line) ||
    /\bdeliver(?:ing)? to\b/iu.test(line)
  ) {
    return undefined;
  }
  return line;
}

/** Stops as written: nonstop or direct is none, otherwise the number before "stop". */
export function stopsOf(stopsShown: string) {
  const text = plain(stopsShown);
  if (/\b(?:non-?stop|direct)\b/u.test(text)) return 0;
  const count = /(\d+)\s*stops?\b/u.exec(text);
  return count ? Number(count[1]) : undefined;
}

/** A clock time as written, as HH:MM in 24 hours: 9:40 PM, 21:40, 9:40pm. */
export function clockOf(timeShown: string) {
  const match = /\b(\d{1,2})[:.](\d{2})\s*([ap]\.?m\.?)?/iu.exec(timeShown);
  if (!match) return undefined;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const half = match[3]?.toLowerCase().replaceAll(".", "");
  if (half === "pm" && hours < 12) hours += 12;
  if (half === "am" && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return undefined;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** The store a row's link is on, as one registrant, or empty. */
function storeOfLink(link: string | undefined) {
  const host = link === undefined ? undefined : hostOfAddress(link);
  return host === undefined ? "" : siteOf(host);
}

/**
 * Each product row's own rating, never one rating the store shows for itself (F70): the shop6 card
 * gave three headphones "★ 4.7 (19,542)" each, the one store-wide rating the page shows once. Two
 * different products of one store with the same rating over the same count of reviews are that
 * store's rating, and it goes from all of them; a count of reviews two products share exactly is
 * no product's. Without a count, the same stars on two products is ordinary and stays.
 */
export function ratingsPerRow<
  T extends {
    readonly title: string;
    readonly link?: string | undefined;
    readonly rating?: number | undefined;
    readonly reviews?: number | undefined;
  },
>(offers: readonly T[]): readonly T[] {
  const keyOf = (offer: T) =>
    offer.rating === undefined || offer.reviews === undefined
      ? undefined
      : `${storeOfLink(offer.link)}|${String(offer.rating)}|${String(offer.reviews)}`;
  const titles = new Map<string, Set<string>>();
  for (const offer of offers) {
    const key = keyOf(offer);
    if (key === undefined) continue;
    const seen = titles.get(key) ?? new Set<string>();
    seen.add(offer.title.trim().toLowerCase());
    titles.set(key, seen);
  }
  return offers.map((offer) => {
    const key = keyOf(offer);
    return key !== undefined && (titles.get(key)?.size ?? 0) >= 2
      ? { ...offer, rating: undefined, reviews: undefined }
      : offer;
  });
}

export interface CheckedOptions {
  readonly offers: readonly Offer[];
  /** Each option left out, by its number from one, and why, in a few words. */
  readonly dropped: readonly {
    readonly number: number;
    readonly why: string;
  }[];
}

type Vertical = Offer["vertical"];

/**
 * Keep what the pages show. `pages` are the task's own readings, by evidence id; an option that
 * names a reading this task does not have is dropped.
 */
export function checkReadOptions(
  vertical: Vertical,
  options: readonly ReadOption[],
  pages: ReadonlyMap<string, ReadPage>
): CheckedOptions {
  const offers: Offer[] = [];
  const dropped: { number: number; why: string }[] = [];
  /** Each kept offer's whole name, where the page shows it whole beside that price (BOV8). */
  const wholes: (string | undefined)[] = [];
  /** Whether each kept offer's name was cut (BOG1). */
  const cut: boolean[] = [];
  for (const [index, option] of options.slice(0, mostReadOptions).entries()) {
    const number = index + 1;
    const page = pages.get(option.evidence_id);
    if (!page) {
      dropped.push({ number, why: "no reading of this job has that id" });
      continue;
    }
    // A price is never cut (`priceText`): one this long is not one price, so only this option goes.
    if (option.price_shown.length > shownLimit) {
      dropped.push({
        number,
        why: "that is not one price as a page writes it",
      });
      continue;
    }
    const whole = plain(page.text);
    if (!shows(whole, option.title)) {
      dropped.push({ number, why: "the page does not show that name" });
      continue;
    }
    // A price is in the currency its own mark names, whatever the reading claimed (cold audit 101).
    if (marksOtherCurrency(option.price_shown, option.currency)) {
      dropped.push({
        number,
        why: "the price's mark names another currency",
      });
      continue;
    }
    const amount = amountOf(option.price_shown, option.currency);
    const product = vertical === "product";
    const row =
      amount === undefined
        ? undefined
        : rowOf(whole, option.title, option.price_shown, product);
    if (amount === undefined || row === undefined) {
      dropped.push({
        number,
        why: "the page does not show that price beside that name",
      });
      continue;
    }
    const { text } = row;
    const departs =
      option.departs_shown !== undefined && shows(text, option.departs_shown)
        ? clockOf(option.departs_shown)
        : undefined;
    const arrives =
      option.arrives_shown !== undefined && shows(text, option.arrives_shown)
        ? clockOf(option.arrives_shown)
        : undefined;
    const duration =
      option.duration_shown !== undefined && shows(text, option.duration_shown)
        ? minutesOf(option.duration_shown)
        : undefined;
    const stops =
      option.stops_shown !== undefined && shows(text, option.stops_shown)
        ? stopsOf(option.stops_shown)
        : undefined;
    const supplier =
      option.supplier !== undefined && shows(text, option.supplier)
        ? option.supplier
        : undefined;
    const rated =
      option.rating_shown !== undefined &&
      (product
        ? nearRow(whole, row, option.rating_shown, "before")
        : shows(text, option.rating_shown))
        ? ratingOf(option.rating_shown)
        : undefined;
    const delivery =
      product &&
      option.delivery_shown !== undefined &&
      nearRow(whole, row, option.delivery_shown, "after")
        ? deliveryLineOf(option.delivery_shown)
        : undefined;
    // What the price is for, kept only where every piece of it, as the page writes it, is in this
    // option's own row or just under its price (SXS2-P3b-2, SXS2-P3b-7): "₹2,000" read against
    // "₹2,000 a head" was for two (the acceptance run's 18). Anywhere on the page was not enough: a
    // heading's "for two", a filter's "per night" or the next row's words passed for this price's.
    const others = options
      .filter((other) => other !== option)
      .map(({ title }) => title);
    const priceBasis =
      option.price_basis_shown !== undefined &&
      basisPieces(option.price_basis_shown).every((piece) =>
        inOwnRow(whole, row, piece, others)
      )
        ? priceBasisOf(option.price_basis_shown)
        : undefined;
    // Its last day, from the search, for what lasts days (a stay's check-out), never before its first.
    const endsOn =
      vertical !== "flight" &&
      option.ends_on !== undefined &&
      option.departs_on !== undefined &&
      option.ends_on > option.departs_on
        ? option.ends_on
        : undefined;
    // A product is sold by the store it was read on, unless its row names another seller.
    const store =
      product && page.url !== undefined
        ? siteOf(hostOfAddress(page.url) ?? "") || undefined
        : undefined;
    wholes.push(
      option.wholeTitle !== undefined &&
        rowOf(whole, option.wholeTitle, option.price_shown, product) !==
          undefined
        ? option.wholeTitle
        : undefined
    );
    cut.push(option.wholeTitle !== undefined);
    offers.push({
      id: `${page.id}:${String(number)}`,
      vertical,
      title: option.title,
      // Who sells it as the page names them, or else the option's own name (an airline, a
      // hotel), never the site it was read on: the card's logo and badge are drawn from this.
      supplier: supplier ?? store ?? option.title,
      price: { amountMinor: amount, currency: option.currency },
      startsAt:
        option.departs_on && departs
          ? `${option.departs_on}T${departs}`
          : option.departs_on,
      endsAt:
        arrives && option.departs_on
          ? `${option.departs_on}T${arrives}`
          : endsOn,
      durationMinutes: duration,
      stops,
      where:
        option.where !== undefined && shows(text, option.where)
          ? option.where
          : undefined,
      rating: rated?.rating,
      reviews: rated?.reviews,
      delivery,
      priceBasis,
      link: page.url,
      completion: "link",
    });
  }
  return { offers: toldApart(offers, wholes, cut), dropped };
}

/** How far under a row's price a note of what it is for may stand: "+ ₹605 taxes & fees". */
const basisAfter = 80;

/** Whether words found at a place on the page stand there whole, not inside another word. */
function wholeWordAt(page: string, at: number, words: string) {
  const edge = /[\p{L}\p{N}]/u;
  const before = page[at - 1];
  const after = page[at + words.length];
  return (
    (!edge.test(words.at(0) ?? "") ||
      before === undefined ||
      !edge.test(before)) &&
    (!edge.test(words.at(-1) ?? "") || after === undefined || !edge.test(after))
  );
}

/**
 * Whether a piece of what a price is for is this option's own (decision SXS2-P3b-7): written whole,
 * never inside another word ("pp" in "app"), in its own row, or just under it with no other price
 * and no other option's name between. A heading over every row, a filter's label, a page's note on
 * all its prices and the next row's words are no row's own, so none is ever read as this price's.
 */
function inOwnRow(
  page: string,
  row: Row,
  piece: string,
  others: readonly string[]
) {
  const wanted = plain(piece);
  return indicesOf(page, piece).some((at) => {
    if (!wholeWordAt(page, at, wanted)) return false;
    if (at >= row.from && at + wanted.length <= row.to + rowAfter) return true;
    if (at < row.to || at - row.to > basisAfter) return false;
    const between = page.slice(row.to, at);
    return (
      !priceLike.test(withoutLabelledPrices(between)) &&
      !others.some((title) => shows(between, title))
    );
  });
}

/**
 * A basis as its pieces, each of which a page writes on its own: "per night, + ₹605 taxes & fees" is
 * "per night" beside the price and the taxes just under it, so each is looked for there.
 */
function basisPieces(basis: string) {
  return basis
    .split(/[,;·|•]+/u)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "");
}

/**
 * A kept offer whose name was cut at `shownLimit` shows how its whole name ends, as `head … end`
 * within the limit, where the page shows that whole name beside the offer's own price: so a name
 * that ends "(Renewed)" keeps it (decision BOG1), and two variants the cut makes one name ("...
 * 0-12 Months (Grey)" and "... (Pink)") are told apart (BOV8). Where the page does not show the
 * whole name beside that price (one that paired a variant's name with another's price), the cut
 * name is kept with " …" after it, so it reads as cut and never shows a variant it does not have.
 */
function toldApart(
  offers: readonly Offer[],
  wholes: readonly (string | undefined)[],
  cut: readonly boolean[]
) {
  return offers.map((offer, at) => {
    if (cut[at] !== true) return offer;
    const name = wholes[at];
    if (name === undefined) {
      return {
        ...offer,
        title: `${cutAtWord(offer.title, shownLimit - cutMark.length)}${cutMark}`,
      };
    }
    const from = name.indexOf(" ", Math.max(0, name.length - endChars));
    const end = (
      from === -1 ? name.slice(-endChars) : name.slice(from + 1)
    ).replace(leadingSeparators, "");
    const head = cutAtWord(name, shownLimit - end.length - 3);
    return { ...offer, title: `${head} … ${end}` };
  });
}

/** What follows a cut name the card cannot end as the page does (BOG1). */
const cutMark = " …";

/**
 * The offers with any that repeats an earlier one in everything a card or an answer shows of it
 * left out, the first kept (C3): the acceptance run's card drew the same Air India nonstop at $547
 * twice (28). Only an id our code made apart; an offer that differs in anything at all stays.
 */
export function withoutRepeats(offers: readonly Offer[]): readonly Offer[] {
  const seen = new Set<string>();
  return offers.filter((offer) => {
    const { id: _id, ...drawn } = offer;
    // Its fields in one order, and a field set to nothing left out as JSON leaves it, so a field
    // left out and one set to nothing are the same row.
    const key = JSON.stringify(
      Object.fromEntries(
        Object.entries(drawn).toSorted(([a], [b]) => a.localeCompare(b))
      )
    );
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** How much of a whole name's end tells two variants apart (BOV8). */
const endChars = 40;

// Each option's own link (decision BR7) -------------------------------------------------------

/**
 * The refs of the links among `find_text`'s matches, in the page's order. Its lines read
 * `[e12]<a>Cabin Pro (in "...")`; only an `a` is a link of its own.
 */
export function linkRefsOf(lines: readonly string[]) {
  return lines.flatMap((line) => {
    const found = /^\[((?:f\d{1,3}:)?e\d{1,6})\]<a>/u.exec(line);
    return found?.[1] === undefined ? [] : [found[1]];
  });
}

/**
 * A name as `sameName` compares it: Unicode NFKC, case folded, spaces dropped, and punctuation
 * dropped except where it is part of a number (CBK26): a mark between two digits (spaces aside),
 * so "1.5L" is never "15L", "1/2" never "12" and "2,5 kg" never "25 kg", and a decimal point,
 * comma or Arabic decimal separator just before a digit with no letter, mark or digit before it,
 * as in ".5L". A hyphen between a letter and a digit still drops: "WH-1000XM5" is "WH1000XM5".
 */
function nameKey(text: string) {
  return text
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFKC")
    .replaceAll(
      /[\p{Z}\s]|(?!(?<=\p{Nd}[\p{Z}\s]*)\p{P}(?=[\p{Z}\s]*\p{Nd}))(?!(?<![\p{L}\p{M}\p{N}])[.,\u066B]\p{Nd})\p{P}/gu,
      ""
    );
}

/**
 * Whether two names are one name (decision CBK23): equal once each is put in Unicode NFKC, case
 * folded, and has its spaces and its punctuation (but a number's own, CBK26) dropped, so "Sony
 * WH-1000XM5" is "Sony WH1000XM5" and "1.5L" is not "15L".
 * Equal and nothing less: no subset, prefix or contains match, so "iPhone 15" is never "Apple
 * iPhone 15 Pro Max". Letters, digits, marks and symbols all count: an accent or a Devanagari
 * vowel sign is part of the name, and "iPhone 15+" is not "iPhone 15". A name with nothing left
 * once dropped is no one's.
 */
export function sameName(one: string | undefined, other: string | undefined) {
  if (one === undefined || other === undefined) return false;
  const key = nameKey(one);
  return key !== "" && key === nameKey(other);
}

/**
 * An option's own link on the listing it was read from, read by code off the page (BR7): a link
 * whose own name is the option's name (`sameName`, CBK23), on the same site, that opens another
 * page and does nothing more (`opensAnotherPage`), and whose box shows the option's price. A near
 * name ("Cabin Pro Max" for "Cabin Pro") or a box without the price gives none, there is no
 * fallback to the first link the name finds, and two different links that both pass give none
 * (CBK27). Undefined when the page has none, so the option keeps
 * the page it was read on, and never an address a model wrote.
 */
export function rowLinkOf(input: {
  readonly pageUrl: string;
  readonly title: string;
  readonly priceShown: string;
  readonly targets: readonly Pick<
    ElementTarget,
    | "role"
    | "name"
    | "origin"
    | "topOrigin"
    | "path"
    | "search"
    | "goesTo"
    | "nearText"
  >[];
}) {
  const page = URL.parse(input.pageUrl);
  if (!page) return undefined;
  const site = siteOf(page.hostname);
  const links = input.targets.flatMap((target) => {
    if (!opensAnotherPage(target) || target.goesTo === undefined) return [];
    const link = URL.parse(target.goesTo, target.origin);
    if (
      link === null ||
      (link.protocol !== "https:" && link.protocol !== "http:") ||
      siteOf(link.hostname) !== site ||
      `${link.pathname}${link.search}` === `${page.pathname}${page.search}` ||
      !sameName(target.name, input.title) ||
      !shows(plain(target.nearText ?? ""), input.priceShown)
    ) {
      return [];
    }
    return [link.href];
  });
  // Two different links with the exact name and the price are variants code cannot tell apart,
  // so neither is the row's (CBK27); one link written twice, its picture and its name, is one.
  const [only, ...others] = new Set(links);
  return others.length === 0 ? only : undefined;
}
