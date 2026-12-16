/**
 * The most they said they would pay, in their own words: "under ₹70k", "below A$300", "max
 * ₹15,000", "no more than $500". A stage's total over it is said beside the total (decision PO2):
 * the live flight run reached a review page at ₹65,300 for a "under ₹70,000" ask and would have
 * said a total over their cap as plainly as one under it. Only an amount with its currency counts,
 * as everywhere a value is read (`core/actions/values.ts`): "under 70k" names no currency, so it
 * is no cap, and nothing is said rather than something wrong. Pure.
 */
import { amountsIn } from "../actions/values";
import type { ReadAmount } from "../actions/values";
import type { PriceBasis, PriceUnit } from "../ports/booking/offers";
import { perUnitMinor, wholeMinor } from "./price-basis";
import type { WholeOf } from "./price-basis";

/** Words just before an amount that make it a ceiling. */
const ceilingWords =
  /(?:^|[^\p{L}])(?:under|below|less than|lower than|cheaper than|within|at most|at max|no more than|not more than|not over|not above|max(?:imum)?|up ?to|upper limit(?: of)?|budget(?: of| is)?|cap(?:ped)?(?: at| of)?|tops|ke andar|se kam)\s*:?\s*(?:of\s+)?(?:about\s+|around\s+|roughly\s+)?$/iu;

/** How far back from an amount its ceiling word may be. */
const lookBack = 32;

/** How far round an amount the words that say what it is on may be: its unit, the whole, each. */
const unitBack = 48;
const unitAhead = 32;

/**
 * Words just after an amount that put it on one unit (decisions SXS2-P3b-2 and SXS2-P3b-7): "₹9,000 a
 * night", "₹9,000 per room per night", "₹9,000 for a night", "₹2,000 a head", "A$150 per person",
 * "$80/night", "₹1,500 pp", "₹699 per bed". Any other thing after "per" or "/" ("per room", "per
 * ticket") is a unit code cannot compare, and never a cap on the whole. A span of time ("a month",
 * "per year") stays as it was read before: a cap on the whole of what recurs, such as a fee.
 */
const unitAfter =
  /^\s*(?:(?:(?:\/\s*|per\s+|an?\s+)room\s*(?:,\s*)?)?(?:\/\s*|per\s+|an?\s+|each\s+|for\s+(?:a|one|the)\s+)(?:(night|nt)|(head|person|pax|adult|guest|diner|bed|bunk))\b|(nightly)\b|(p\.?p\.?)(?![a-z])|(?:\/\s*|per\s+)(?!(?:hour|day|week|month|year|annum)s?\b)([a-z]+)\b)/iu;

/**
 * Words just before an amount that put it on one unit: "a nightly budget of ₹9,000", "a per-night
 * cap of", "a per-head budget of ₹1,500", "a budget per night of" (decision SXS2-P3b-7).
 */
const unitBefore =
  /(?:^|[^\p{L}])(?:(?:(nightly|per[- ]night|a[- ]night|each[- ]night)|(per[- ](?:head|person|pax|adult|guest|diner|bed)|a[- ]head))\s+(?:budget|cap|limit|max(?:imum)?|spend)|(?:budget|cap|limit|max(?:imum)?|spend)\s+(?:per|a|each)\s+(?:(night)|(head|person|pax|adult|guest|diner|bed)))\b[^\d₹$€£¥]*$/iu;

/** Words that put a cap on the whole of what they asked: "a total under", "all in", "altogether". */
const wholeWords =
  /(?:^|[^\p{L}])(?:total|totals|overall|all[- ]in|altogether|combined|in all|whole|entire|everything)(?![\p{L}])/iu;

/** Words that put a cap on each of several things: "each under ₹10,000", "both below", "₹10,000 each". */
const eachBefore = /(?:^|[^\p{L}])(?:each|both)(?![\p{L}])/iu;
const eachAfter = /^\s*each(?![\p{L}])/iu;

/** Where one clause of their words ends and the next begins, made per call with its flags. */
const clauseBreak = String.raw`[.;!?\n]|,\s|\s(?:and|but|then|plus)\s`;

/** The clause an amount stands in, before it and after it. */
function clauseAround(text: string, at: number, end: number) {
  const before = text.slice(Math.max(0, at - unitBack), at);
  const breaks = [...before.matchAll(new RegExp(clauseBreak, "giu"))];
  const last = breaks.at(-1);
  const after = text.slice(end, end + unitAhead);
  const next = after.search(new RegExp(clauseBreak, "iu"));
  return {
    before:
      last === undefined ? before : before.slice(last.index + last[0].length),
    after: next === -1 ? after : after.slice(0, next),
  };
}

/** A cap they named, on the whole or on one unit of it. */
export interface SpendCap extends ReadAmount {
  /**
   * The cap is on one night or one person ("under ₹9,000 a night"), never on the whole; `other` is on
   * a unit code cannot compare ("per room"), so it is compared with nothing.
   */
  readonly per?: PriceUnit | "other" | undefined;
  /** Their words put it on the whole of what they asked: "a total under ₹50,000", "₹50,000 all in". */
  readonly whole?: true | undefined;
  /** Their words put it on each of several things: "each under ₹10,000", "₹10,000 each". */
  readonly each?: true | undefined;
}

/** The unit a match of `unitAfter` or `unitBefore` names. */
function unitOf(
  match: RegExpExecArray | null,
  night: readonly number[],
  person: readonly number[]
): SpendCap["per"] {
  if (match === null) return undefined;
  if (night.some((group) => match[group] !== undefined)) return "night";
  if (person.some((group) => match[group] !== undefined)) return "person";
  return "other";
}

/**
 * Every cap they named, in the order they wrote them, each with the unit it is on where their
 * words give one, before the amount or after it, and whether their words put it on the whole or on
 * each of several things. Read from their own words, never a model's.
 */
export function spendCapsIn(text: string): readonly SpendCap[] {
  const caps: SpendCap[] = [];
  let from = 0;
  for (const amount of amountsIn(text)) {
    const at = text.indexOf(amount.written, from);
    if (at === -1) continue;
    from = at + amount.written.length;
    if (!ceilingWords.test(text.slice(Math.max(0, at - lookBack), at))) {
      continue;
    }
    // A unit after the amount ("a night", "per room"), else one before it ("a nightly budget of").
    // "a beachside stay" names none: after "a" only a night or a person is a unit.
    const after = unitAfter.exec(text.slice(from, from + unitAhead));
    const before = unitBefore.exec(text.slice(Math.max(0, at - unitBack), at));
    const per = unitOf(after, [1, 3], [2, 4]) ?? unitOf(before, [1, 3], [2, 4]);
    const clause = clauseAround(text, at, from);
    const each = eachBefore.test(clause.before) || eachAfter.test(clause.after);
    const whole =
      !each &&
      per === undefined &&
      (wholeWords.test(clause.before) || wholeWords.test(clause.after));
    let cap: SpendCap = amount;
    if (per !== undefined) cap = { ...cap, per };
    if (whole) cap = { ...cap, whole: true };
    if (each) cap = { ...cap, each: true };
    caps.push(cap);
  }
  return caps;
}

/** The lowest of caps, the one a total must stay under. */
function lowestOf(caps: readonly SpendCap[]): ReadAmount | undefined {
  return caps.reduce<ReadAmount | undefined>(
    (lowest, cap) =>
      lowest === undefined || cap.minor < lowest.minor ? cap : lowest,
    undefined
  );
}

/**
 * Their cap on the whole of one job, the lowest when they named more than one ("under ₹70k, ideally
 * below ₹60k" is ₹60k), or none. A cap on one unit ("under ₹9,000 a night") or on a unit code cannot
 * compare ("per room") is never a cap on a whole total, which it was compared against before
 * (SXS2-P3b-2): a three-night stay's ₹24,000 read as over "₹9,000". A plan's parts and its total
 * read theirs with `partCapsIn` and `planCapIn` instead. Read from their own words, never a model's.
 */
export function spendCapIn(text: string): ReadAmount | undefined {
  return lowestOf(spendCapsIn(text).filter((cap) => cap.per === undefined));
}

/** Whether a part's own words name a cap of theirs: the same amount in the same money. */
function namesCap(words: string, cap: ReadAmount) {
  return amountsIn(words).some(
    (amount) => amount.currency === cap.currency && amount.minor === cap.minor
  );
}

/**
 * The caps of theirs one part of a plan answers to (decision SXS2-P3b-7): each cap their words
 * named, with its unit from their words, that this part's own assignment names and no other part's
 * does, or that their words put on each of several things; and any cap their words put on the
 * whole, which one option over is over too. Every part's row keeps their whole message, so every
 * cap in it was every part's: "flights under ₹20,000" marked a ₹21,000 stay over budget. A cap no
 * part names, or several do without "each", is no part's (fail closed): nothing is called over it.
 */
export function partCapsIn(
  request: string,
  own: string,
  all: readonly string[]
): readonly SpendCap[] {
  return spendCapsIn(request).filter((cap) => {
    if (cap.whole === true) return true;
    if (!namesCap(own, cap)) return false;
    if (cap.each === true) return true;
    return all.filter((words) => namesCap(words, cap)).length === 1;
  });
}

/**
 * A plan's cap on its total (decision SXS2-P3b-7): the lowest cap their words put on the whole ("a
 * total under ₹50,000", "₹50,000 all in"), never a cap of one part's: the acceptance run's flights
 * "under ₹20,000" were said to put a flights-and-stay total over budget.
 */
export function planCapIn(request: string): ReadAmount | undefined {
  return lowestOf(
    spendCapsIn(request).filter(
      (cap) => cap.whole === true && cap.per === undefined
    )
  );
}

/** The currency of the first cap they named, on the whole or on one unit, for where to search. */
export function capCurrencyIn(text: string) {
  return spendCapsIn(text)[0]?.currency;
}

/**
 * Whether an option's price is over a cap of theirs, compared in the cap's own unit (decision
 * SXS2-P3b-2): a cap "a head" against the price for one person, a cap "a night" against one night's,
 * and a cap on the whole against the whole, each worked out from the price's basis as the page
 * wrote it (`core/browser/price-basis.ts`). Only a cap in the price's own currency. Undefined where
 * the basis does not say for certain, so nothing is ever called over a budget on a guess: "₹2,500
 * for two" is ₹1,250 a head, under "₹2,000 a head", where the bare figures said it was over.
 */
export function overCapInItsUnit(
  price: { readonly amountMinor: number; readonly currency: string },
  basis: PriceBasis | undefined,
  cap: SpendCap,
  whole: WholeOf = {}
): boolean | undefined {
  if (price.currency !== cap.currency || cap.per === "other") return undefined;
  const amount =
    cap.per === undefined
      ? wholeMinor(price.amountMinor, basis, whole)
      : perUnitMinor(price.amountMinor, basis, cap.per);
  return amount === undefined ? undefined : amount > cap.minor;
}

/** A cap as it was kept, "₹70k", read back; none when it no longer reads as an amount. */
export function spendCapOf(written: string | undefined) {
  if (written === undefined || written === "") return undefined;
  return amountsIn(written)[0];
}

/**
 * Whether a total the page showed is over their cap: the same currency, read off the total's own
 * mark, and more than the cap by at least a unit. A total in another currency, or one with no
 * mark, is never compared, so nothing is said that might be wrong.
 */
export function overSpendCap(total: string, cap: ReadAmount) {
  const [shown] = amountsIn(total);
  if (shown === undefined || shown.currency !== cap.currency) return false;
  return shown.minor > cap.minor;
}
