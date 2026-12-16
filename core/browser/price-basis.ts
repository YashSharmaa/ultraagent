/**
 * What a price on a page is for, as the page writes it (decision SXS2-P3b-2): "per night", "for
 * two", "₹15,120 total for 3 nights, taxes included", "round trip for 2 adults". The acceptance run's
 * 18 showed "₹2,000" against "around ₹2,000 a head" where the listing's price was for two, and its
 * 19 gave four hotels' prices with no word on whether each was a night's, and no total.
 *
 * Code reads from those words only what it can read for certain: the unit the price is for (a
 * night, a person, or a person and a night at once), how many nights and people the words name,
 * whether taxes are in or out, and whether the words call it a total. Anything else is kept as
 * written and read as nothing, and two readings that disagree read as none, so no figure is ever
 * worked out from a basis code could not read. A total is worked out only where every part of it is
 * known (`wholeOf`), with the reason where it is not, so the words that say there is none say why
 * truly (decision SXS2-P3b-7), and a budget is compared only in its own unit (`perUnitMinor`). Pure.
 */
import type { PriceBasis, PriceUnit } from "../ports/booking/offers";

/** A count up to twelve, as a figure or a word: "2", "two", "a couple of" is no count. */
const counts: ReadonlyMap<string, number> = new Map<string, number>([
  ["one", 1],
  ["two", 2],
  ["three", 3],
  ["four", 4],
  ["five", 5],
  ["six", 6],
  ["seven", 7],
  ["eight", 8],
  ["nine", 9],
  ["ten", 10],
  ["eleven", 11],
  ["twelve", 12],
]);
const countWord = String.raw`(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;

function countOf(word: string | undefined) {
  if (word === undefined) return undefined;
  const value = counts.get(word) ?? Number(word);
  return Number.isSafeInteger(value) && value >= 1 && value <= 30
    ? value
    : undefined;
}

/** Words for a person a price may be for or name. */
const personWords = String.raw`(?:person|persons|people|head|heads|adult|adults|guest|guests|traveller|travellers|traveler|travelers|passenger|passengers|pax|diners?)`;
/**
 * What a price may be "per" that is one person's: a person, or a hostel's dorm bed or bunk, one to
 * each of them (decision SXS2-P3b-7; the brief's train-and-hostel variant). "2 beds" is no count of
 * people, so a bed counts only after "per", "a", "each" or "/".
 */
const perPersonWords = String.raw`(?:${personWords}|beds?|bunks?)`;

/** "per night", "a night", "each night", "/night", "/nt", "nightly", in words `plain` spaced once. */
const perNight = /(?:\bper |\ba |\beach |\/ ?)(?:night|nt)\b|\bnightly\b/u;
/** "per person", "a head", "/person", "per bed", "pp", "p.p.", "per pax", "each person". */
const perPerson = new RegExp(
  String.raw`(?:\bper |\ba |\beach |\/ ?)${perPersonWords}\b|\bp\.?p\.?(?![a-z])|\bper pax\b`,
  "u"
);
/** "for 3 nights", "3 nights", "a 3-night stay". */
const nightsNamed = String.raw`\b${countWord}[ -]nights?\b`;
/** "2 adults", "4 guests", "two people", "a 2-person room", "4 of us". */
const peopleNamed = String.raw`\b${countWord}(?:[ -]${personWords}\b| of us\b)`;
/**
 * "for two", "table for 4 at 8", "for 2 adults", "a trip for two:": a count after "for" only where
 * it ends the words or a clause, a word for people follows it, or a word that starts what comes
 * next ("and", "at", "on"). "for 1 room" and "for 3 nights" name no people.
 */
const forCount = String.raw`\bfor ${countWord}\b(?= ?(?:$|[,;:.)·|]|${personWords}\b|of us\b|(?:and|at|on|in|from|with|this|next)\b))`;
/** A child counted on their own: their words then name no one count of the people there are. */
const childWords =
  /\b(?:kids?|children|child|infants?|babies|baby|toddlers?)\b/u;
const taxesIn =
  /\b(?:incl(?:uding|usive of|\.)?|inc\.|with)\s+(?:all\s+)?(?:taxes|tax|gst|vat)\b|\b(?:taxes|tax|gst|vat)\s+(?:included|incl\.?|inclusive)\b|\ball[- ]in\b/u;
const taxesOut =
  /\b(?:excl(?:uding|usive of|\.)?|plus|before|without|\+)\s*(?:all\s+)?(?:taxes|tax|gst|vat)\b|\b(?:taxes|tax|gst|vat)\s+(?:extra|excluded|not included|apply)\b|\+\s*(?:[₹$€£]|rs\.?|inr)\s?[\d,.]+\s*(?:taxes|tax|gst|vat)\b/u;
const totalWords = /\btotal\b|\bin all\b|\bfor all\b|\bwhole stay\b/u;

/** The words as they are read: one case, the kinds of space and dash set aside. */
function plain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[   \s]+/gu, " ")
    .replaceAll(/[‐-―]/gu, "-")
    .trim();
}

/**
 * What the words say a price is for, as far as code can read it for certain, or nothing when the
 * words are empty. A basis whose words name both units after "per" ("per person per night", "per
 * bed per night") is the price for one person for one night (`mixed`), with the counts it names.
 */
export function priceBasisOf(
  shown: string | undefined
): PriceBasis | undefined {
  if (shown === undefined) return undefined;
  const written = shown.replaceAll(/\s+/gu, " ").trim();
  if (written === "") return undefined;
  const text = plain(written);
  const night = perNight.test(text);
  const person = perPerson.test(text);
  const per: PriceUnit | undefined =
    night && !person ? "night" : person && !night ? "person" : undefined;
  const both = night && person;
  const nights = countOf(new RegExp(nightsNamed, "u").exec(text)?.[1]);
  const named = countOf(new RegExp(peopleNamed, "u").exec(text)?.[1]);
  const forPeople = countOf(new RegExp(forCount, "u").exec(text)?.[1]);
  // Two counts of people that disagree ("for 2, 4 guests") are no count at all.
  const people =
    named !== undefined && forPeople !== undefined && named !== forPeople
      ? undefined
      : (named ?? forPeople);
  const inTaxes = taxesIn.test(text);
  const outTaxes = taxesOut.test(text);
  return {
    shown: written,
    per: both ? undefined : per,
    nights,
    people,
    taxes:
      inTaxes && !outTaxes
        ? "included"
        : outTaxes && !inTaxes
          ? "excluded"
          : undefined,
    total: totalWords.test(text) && !both ? true : undefined,
    mixed: both ? true : undefined,
  };
}

/**
 * Whether a basis is per a person and a night at once ("per person per night"): its whole needs both
 * counts, and no one unit's price is read from it (`perUnitMinor`).
 */
function mixed(basis: PriceBasis) {
  return basis.mixed === true;
}

/**
 * A price in one unit (a night, a person), in minor units, or nothing where the basis does not say
 * for certain: the price itself where it is "per" that unit, or split evenly over the count it
 * names ("₹2,000 for two" is ₹1,000 a person; "₹15,120 for 3 nights" is ₹5,040 a night), and only
 * where it is "per" nothing else.
 */
export function perUnitMinor(
  amountMinor: number,
  basis: PriceBasis | undefined,
  unit: PriceUnit
): number | undefined {
  if (basis === undefined || mixed(basis)) return undefined;
  if (basis.per === unit) return amountMinor;
  if (basis.per !== undefined) return undefined;
  const count = unit === "night" ? basis.nights : basis.people;
  if (count === undefined) return undefined;
  return Math.round(amountMinor / count);
}

/** What a whole trip or stay is, as code knows it: its nights and its people, where known. */
export interface WholeOf {
  readonly nights?: number | undefined;
  readonly people?: number | undefined;
  /**
   * It is a stay, whose price may be a night's: then a price whose words name no nights and no
   * total is the whole stay's only where the stay is one night (decision SXS2-P3b-7).
   */
  readonly stay?: boolean | undefined;
}

/**
 * Why a price's whole is not known, each said in words of its own (decision SXS2-P3b-7): `unread`,
 * no basis code could read; `nights`, a night's price whose nights are not known; `people`, a
 * person's price whose people are not known; `nightOrStay`, a stay's price whose words say not
 * whether it is a night's or the whole stay's; `counts`, a basis whose nights or people are not the
 * whole's.
 */
export type WholeMissing =
  | "unread"
  | "nights"
  | "people"
  | "nightOrStay"
  | "counts";

/**
 * A price for the whole of what it is for (every night of the stay, every person on the trip), in
 * minor units, or why that is not known: "per night" needs the stay's nights, "per person" its
 * people, "per person per night" both, and a price "per" nothing must be named as the whole of it,
 * by "total" or by naming the nights and people it covers, each the same as the whole's where both
 * are known. A bare price is never taken as a total: a hotel's listing price is often one night's.
 * A stay's price per person, or for its people, with no word on its nights is the whole stay's
 * only for one night: over three it was counted as a night's people alone (₹650 for two gave ₹1,300).
 */
export function wholeOf(
  amountMinor: number,
  basis: PriceBasis | undefined,
  whole: WholeOf
): { readonly minor: number } | { readonly missing: WholeMissing } {
  if (basis === undefined) return { missing: "unread" };
  if (
    (basis.nights !== undefined &&
      whole.nights !== undefined &&
      basis.nights !== whole.nights) ||
    (basis.people !== undefined &&
      whole.people !== undefined &&
      basis.people !== whole.people)
  ) {
    return { missing: "counts" };
  }
  const nights = basis.nights ?? whole.nights;
  const people = basis.people ?? whole.people;
  const stay = whole.stay === true;
  // The words name the whole they are for: a total, or the nights it covers.
  const named = basis.total === true || basis.nights !== undefined;
  if (mixed(basis)) {
    if (nights === undefined) return { missing: "nights" };
    if (people === undefined) return { missing: "people" };
    return { minor: amountMinor * nights * people };
  }
  if (basis.per === "night") {
    return nights === undefined
      ? { missing: "nights" }
      : { minor: amountMinor * nights };
  }
  if (basis.per === "person") {
    if (people === undefined) return { missing: "people" };
    if (stay && !named && nights !== 1) return { missing: "nightOrStay" };
    return { minor: amountMinor * people };
  }
  if (named) return { minor: amountMinor };
  // A price for a number of people is the whole for those people where nothing here has nights (a
  // flight, a table), and a stay's whole only for one night.
  if (basis.people !== undefined) {
    return !stay || nights === 1
      ? { minor: amountMinor }
      : { missing: "nightOrStay" };
  }
  return { missing: "unread" };
}

/** `wholeOf`'s figure alone, where it is known. */
export function wholeMinor(
  amountMinor: number,
  basis: PriceBasis | undefined,
  whole: WholeOf
): number | undefined {
  const worked = wholeOf(amountMinor, basis, whole);
  return "minor" in worked ? worked.minor : undefined;
}

/** Each distinct count a pattern finds in their words. */
function countsIn(text: string, pattern: string) {
  return new Set(
    [...text.matchAll(new RegExp(pattern, "gu"))].flatMap((match) => {
      const count = countOf(match[1]);
      return count === undefined ? [] : [count];
    })
  );
}

/**
 * How many people their own words say the whole is for ("a trip for two:", "flights for 4 adults",
 * "3 of us"), only where every count they name agrees and none is a child's, which no one figure
 * here counts (decision SXS2-P3b-7). Never another part's price basis: a room's "2 adults" said
 * nothing of four travellers. Read from their own words, never a model's.
 */
export function partyIn(words: string): number | undefined {
  const text = plain(words);
  if (childWords.test(text)) return undefined;
  const known = new Set([
    ...countsIn(text, peopleNamed),
    ...countsIn(text, forCount),
  ]);
  const [only] = known;
  return known.size === 1 ? only : undefined;
}

/** The nights their own words name ("a 3-night stay"), only where they name one count of them. */
export function nightsIn(words: string): number | undefined {
  const known = countsIn(plain(words), nightsNamed);
  const [only] = known;
  return known.size === 1 ? only : undefined;
}

/** A day written YYYY-MM-DD, at its UTC midnight in milliseconds, or nothing. */
function dayOf(text: string | undefined) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(text ?? "");
  if (match === null) return undefined;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(at) ? undefined : at;
}

/** The nights between a stay's first and last day, both as YYYY-MM-DD, or nothing. */
export function nightsBetween(
  from: string | undefined,
  to: string | undefined
): number | undefined {
  const start = dayOf(from);
  const end = dayOf(to);
  if (start === undefined || end === undefined || end <= start)
    return undefined;
  const nights = Math.round((end - start) / 86_400_000);
  return nights >= 1 && nights <= 60 ? nights : undefined;
}

/**
 * The basis's own words, short enough for a card's line under the price: as the page wrote them
 * where they fit, else nothing, so a card never shows words cut into another meaning.
 */
export function basisNote(basis: PriceBasis | undefined, most: number) {
  if (basis === undefined) return undefined;
  return basis.shown.length <= most ? basis.shown : undefined;
}

/**
 * Whether two options' prices are for the same thing, so one can be called the cheaper: the same
 * unit and the same counts, or neither with a basis at all.
 */
export function sameBasis(
  one: PriceBasis | undefined,
  other: PriceBasis | undefined
) {
  if (one === undefined || other === undefined) return one === other;
  if (mixed(one) || mixed(other)) return false;
  return (
    one.per === other.per &&
    one.nights === other.nights &&
    one.people === other.people &&
    one.taxes === other.taxes
  );
}
