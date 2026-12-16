/**
 * A product's price read off the words a browser drew, for a store whose markup states none
 * (GAP-20, decision WT1): Amazon India's page names its price six times and its M.R.P., EMI and
 * warranty plans once or twice each, and none of it in JSON-LD. Code reads it with no model: every
 * price written on the page, less those a label before it says are not the price (an M.R.P., a
 * "was", an EMI, a plan "for ₹1,599"), counted, with those just after the product's own name
 * counting for more. The price is the one written most; a page where no price stands out is
 * unreadable, never a guess. Pure.
 */
import { amountOf } from "../browser/read-options";
import { shownWords } from "./check";

/** A price as a store writes it, with its sign or its code. Made per call: a /g keeps its place. */
const priceToken = () =>
  /(?:₹|Rs\.?\s?|INR\s?|A\$|AU\$|US\$|C\$|NZ\$|S\$|\$|€|£|AUD\s?|USD\s?|EUR\s?|GBP\s?)\s?\d[\d,]*(?:\.\d{1,2})?/gu;

/**
 * Whether a price as written is in this currency, by its sign or code: ₹ and Rs. only rupees, € euros,
 * £ pounds, and a bare $ any dollar, since an Australian store writes its dollars so too. A sign this
 * does not know says nothing either way.
 */
export function inCurrency(written: string, currency: string) {
  const text = written.trim().toUpperCase();
  const code = currency.toUpperCase();
  if (/^(?:₹|RS\.?|INR)/u.test(text)) return code === "INR";
  if (/^(?:A\$|AU\$|AUD)/u.test(text)) return code === "AUD";
  if (/^(?:C\$|CA\$|CAD)/u.test(text)) return code === "CAD";
  if (/^(?:NZ\$|NZD)/u.test(text)) return code === "NZD";
  if (/^(?:S\$|SGD)/u.test(text)) return code === "SGD";
  if (/^(?:US\$|USD)/u.test(text)) return code === "USD";
  if (/^(?:€|EUR)/u.test(text)) return code === "EUR";
  if (/^(?:£|GBP)/u.test(text)) return code === "GBP";
  if (/^(?:AED)/u.test(text)) return code === "AED";
  if (text.startsWith("$")) return code.endsWith("D");
  return true;
}

/** Words before a price that say it is not what this costs now. */
const notThePrice =
  /(?:\bm\.?\s?r\.?\s?p\b|\blist price\b|\bwas\b|\byou save\b|\bsave\b|\bemi\b|\bper month\b|\/\s?mo\b|\bwarrant(?:y|ies)\b|\bprotection\b|\bplan\b|\bcashback\b|\bcoupon\b|\bbank offer\b|\bstarts? at\b|\bdelivery\b|\bshipping\b|\bexchange\b|\bupto\b|\bup to\b|\bfor\s*$)/iu;

/** A line that is only a label, such as "M.R.P.:", which names the price on the next line. */
const labelLine = /^[\p{L}.\s]{2,30}:?\s*$/u;

/** How near the product's own name a price counts for more: the buy box sits there. */
const nearNameLines = 40;
const nearNameWeight = 2;

interface TextPrice {
  readonly amountMinor: number;
  /** How often it was written, and whether one of those was just after the product's name. */
  readonly count: number;
  readonly nearName: boolean;
}

function plainName(text: string) {
  return text.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

/** The first few words of a product's name, as a page's title starts with it. */
function nameStart(title: string | undefined) {
  const name = title?.split(/\s[|:–—-]\s|:\s/u)[0]?.trim();
  if (!name || name.length < 8) return undefined;
  return plainName(name).slice(0, 60);
}

/**
 * Every price on the page, labelled ones left out, counted. Where the product's name is on the
 * page, a price in the lines after it counts double, so the buy box beats a "customers also
 * viewed" row that happens to repeat.
 */
function pricesInText(input: {
  readonly text: string;
  readonly title?: string | undefined;
  readonly currency: string;
}) {
  const lines = input.text
    .split(/\n+/u)
    .map((line) => line.replaceAll(/\s+/gu, " ").trim())
    .filter((line) => line !== "");
  const name = nameStart(input.title);
  const nameAt =
    name === undefined
      ? -1
      : lines.findIndex((line) => plainName(line).startsWith(name));
  const found = new Map<number, { count: number; nearName: boolean }>();
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(priceToken())) {
      const before = line.slice(0, match.index);
      const previous = lines[index - 1] ?? "";
      const labelled =
        notThePrice.test(before) ||
        (before.trim() === "" &&
          labelLine.test(previous) &&
          notThePrice.test(previous));
      if (labelled || !inCurrency(match[0], input.currency)) continue;
      const amount = amountOf(match[0], input.currency);
      if (amount === undefined || amount === 0) continue;
      const near =
        nameAt !== -1 && index > nameAt && index - nameAt <= nearNameLines;
      const seen = found.get(amount) ?? { count: 0, nearName: false };
      found.set(amount, {
        count: seen.count + 1,
        nearName: seen.nearName || near,
      });
    }
  }
  return [...found.entries()]
    .map(([amountMinor, seen]): TextPrice => ({
      amountMinor,
      count: seen.count,
      nearName: seen.nearName,
    }))
    .toSorted(
      (one, other) =>
        weightOf(other) - weightOf(one) || one.amountMinor - other.amountMinor
    );
}

function weightOf(price: TextPrice) {
  return price.count + (price.nearName ? nearNameWeight : 0);
}

/** Words a page uses for in stock and not. */
const outOfStock =
  /\b(?:out of stock|currently unavailable|sold out|temporarily unavailable|notify me when available)\b/iu;
const inStock = /\b(?:in stock|add to cart|add to bag|buy now)\b/iu;

/**
 * The price a page's words state, or nothing when none stands out: the most written, and it has
 * to beat the next by its weight, or be just after the product's name, so two prices written as
 * often as each other are never a coin toss.
 */
export function priceFromText(input: {
  readonly text: string;
  readonly title?: string | undefined;
  readonly currency: string;
}):
  | {
      readonly amountMinor: number;
      readonly inStock?: boolean | undefined;
      readonly name?: string | undefined;
    }
  | undefined {
  const [first, second] = pricesInText(input);
  if (!first) return undefined;
  const clear =
    second === undefined ||
    weightOf(first) > weightOf(second) ||
    (first.nearName && !second.nearName);
  if (!clear || (first.count < 2 && !first.nearName)) return undefined;
  return {
    amountMinor: first.amountMinor,
    inStock: outOfStock.test(input.text)
      ? false
      : inStock.test(input.text)
        ? true
        : undefined,
    name: shownWords(input.title?.split(/\s[|:]\s|\s:\s/u)[0], 120),
  };
}
