/**
 * Splitting a bill to the paisa (decision GR11), in whole minor units and never a model's sums.
 * Each line of the bill is shared equally by everyone who had it, so "Riya didn't drink" leaves her
 * out of the drinks, and "Sam only had the butter chicken, 2 naan and a lassi" gives Sam those and
 * leaves the rest of each line to everyone else (W6); tax, service and a tip are shared in
 * proportion to what each person had; and
 * the shares are rounded by largest remainder, so they always add up to the bill exactly. A paisa
 * left over by rounding goes to someone who owes it before the one who paid. Pure.
 */
import { currencyDigits } from "../turn/disclosure";

/** One line of the bill as printed, in the currency's smallest units (paise, cents, won). */
interface SplitLine {
  readonly description: string;
  readonly amountMinor: number;
  /** How many the line is for, as printed ("Butter Naan 4"). Unknown: it is one thing. */
  readonly quantity?: number | undefined;
}

/** A line someone had, by its place in `lines`, and how many of it when they had only some. */
interface HadLine {
  readonly line: number;
  readonly quantity?: number | undefined;
}

/** A charge on top of the lines: tax, service, a tip. Shared in proportion to what each had. */
interface SplitCharge {
  readonly label: string;
  readonly amountMinor: number;
}

interface SplitPerson {
  /** A first name the person gave, as a label. */
  readonly name: string;
  /** The lines this person did not have, by their place in `lines`. */
  readonly skips?: readonly number[] | undefined;
  /**
   * Everything this person had, when they had only these ("Sam only had ..."): whole lines, or
   * how many of a line. Their `skips` are then everything else. A line someone named here goes to
   * those who named it, and what is left of a line counted out goes to everyone with no `had`.
   */
  readonly had?: readonly HadLine[] | undefined;
}

export interface SplitAsk {
  readonly people: readonly SplitPerson[];
  /** Who paid the bill, by their place in `people`. Unknown: nobody is owed. */
  readonly payer?: number | undefined;
  /** The bill's lines. Without them, the total is shared equally. */
  readonly lines?: readonly SplitLine[] | undefined;
  readonly charges?: readonly SplitCharge[] | undefined;
  /** The total as stated or printed. With lines, it has to match them. */
  readonly totalMinor?: number | undefined;
}

/** What of one line is in a share: how many of it, when the line is counted, and among how many. */
interface SplitPortion {
  readonly line: number;
  /** How many of the line this part covers before it is shared, when the line has a count. */
  readonly quantity?: number | undefined;
  /** How many people share this part equally. */
  readonly sharedBy: number;
}

interface SplitShare {
  readonly name: string;
  readonly amountMinor: number;
  /** The lines in this share, by their place in the bill. Empty for an equal split. */
  readonly lines: readonly number[];
  /** What of each line is in this share. Empty for an equal split. */
  readonly portions: readonly SplitPortion[];
  readonly paid: boolean;
}

export type SplitResult =
  | {
      readonly ok: true;
      readonly totalMinor: number;
      readonly chargesMinor: number;
      readonly shares: readonly SplitShare[];
      /** The one who paid, by place, when someone did. */
      readonly payer?: number | undefined;
      /**
       * A total was stated or printed and the lines came to it exactly, so "the total checks out"
       * is code's to say. The shares always add up to `totalMinor`.
       */
      readonly checked: boolean;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "no_people"
        | "too_many_people"
        | "no_total"
        | "line_unshared"
        | "lines_off_total"
        | "bad_amount"
        | "had_unknown_line"
        | "quantity_unknown"
        | "quantity_needed"
        | "quantity_over";
      /** What the lines came to, when they did not match the stated total. */
      readonly computedMinor?: number | undefined;
      /** The line nobody had, or the one a count did not fit, by place. */
      readonly line?: number | undefined;
    };

/** The most people one split card can carry with a button each (Telegram draws 20 a message). */
export const maxSplitPeople = 8;
/** The most lines a bill can have here: more is a receipt to read twice, not a split. */
export const maxSplitLines = 60;
/** A crore of rupees, or ten million dollars: past this it is a misreading. */
const mostMinor = 1_000_000_000;

function isAmount(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= mostMinor;
}

function gcdBig(left: bigint, right: bigint): bigint {
  return right === 0n ? left : gcdBig(right, left % right);
}

function lcm(values: readonly bigint[]) {
  return values.reduce((acc, value) => (acc / gcdBig(acc, value)) * value, 1n);
}

/** A count on a bill or in "2 naan": a whole number, at least one. */
function isCount(value: number | undefined) {
  return (
    value === undefined ||
    (Number.isSafeInteger(value) && value > 0 && value <= 1000)
  );
}

/** One person's part of one line: a fraction of it, `parts` over `of`. */
interface LinePart {
  readonly person: number;
  readonly parts: bigint;
  readonly of: bigint;
  readonly portion: SplitPortion;
}

type LineParts =
  | { readonly ok: true; readonly parts: readonly LinePart[] }
  | {
      readonly ok: false;
      readonly reason:
        | "line_unshared"
        | "quantity_unknown"
        | "quantity_needed"
        | "quantity_over";
    };

/**
 * Who had what of one line. A count someone had goes to them; a line someone had whole goes to
 * those who had it; the rest goes equally to everyone with no `had` who did not skip it. Nothing
 * of a line with an amount is left over: a part nobody had refuses (fail closed). On a line the
 * bill counts more than one of, a `had` with no quantity is not read as the whole line: code never
 * guesses how many, so it goes back for the count from their words (decision SX21). Those who each
 * give the line's full count share the whole line.
 */
function partsOfLine(
  line: SplitLine,
  place: number,
  people: readonly SplitPerson[]
): LineParts {
  const counted: { person: number; quantity: number }[] = [];
  const whole: number[] = [];
  for (const [person, { had }] of people.entries()) {
    const mine = (had ?? []).filter((entry) => entry.line === place);
    if (mine.length === 0) continue;
    if (mine.some((entry) => entry.quantity === undefined)) whole.push(person);
    else {
      counted.push({
        person,
        quantity: mine.reduce((sum, entry) => sum + (entry.quantity ?? 0), 0),
      });
    }
  }
  const open = people.flatMap((person, index) =>
    person.had === undefined && !(person.skips ?? []).includes(place)
      ? [index]
      : []
  );
  const equally = (who: readonly number[], quantity?: number): LinePart[] =>
    who.map((person) => ({
      person,
      parts: 1n,
      of: BigInt(who.length),
      portion: { line: place, quantity, sharedBy: who.length },
    }));
  if (whole.length > 0 && (line.quantity ?? 1) > 1) {
    return { ok: false, reason: "quantity_needed" };
  }
  const of = line.quantity;
  // Each gave the line's full count: they had the whole line between them.
  if (
    counted.length > 1 &&
    of !== undefined &&
    counted.every(({ quantity }) => quantity === of)
  ) {
    return {
      ok: true,
      parts: equally(
        counted.map(({ person }) => person),
        of
      ),
    };
  }
  if (counted.length === 0) {
    const who = whole.length > 0 ? whole : open;
    if (who.length === 0) {
      return line.amountMinor > 0
        ? { ok: false, reason: "line_unshared" }
        : { ok: true, parts: [] };
    }
    return { ok: true, parts: equally(who, line.quantity) };
  }
  if (of === undefined) return { ok: false, reason: "quantity_unknown" };
  const claimed = counted.reduce((sum, { quantity }) => sum + quantity, 0);
  if (claimed > of) return { ok: false, reason: "quantity_over" };
  const left = of - claimed;
  const rest = [...whole, ...open];
  if (left > 0 && rest.length === 0)
    return { ok: false, reason: "line_unshared" };
  const mine: LinePart[] = counted.map(({ person, quantity }) => ({
    person,
    parts: BigInt(quantity),
    of: BigInt(of),
    portion: { line: place, quantity, sharedBy: 1 },
  }));
  const theirs: LinePart[] =
    left === 0
      ? []
      : rest.map((person) => ({
          person,
          parts: BigInt(left),
          of: BigInt(of) * BigInt(rest.length),
          portion: { line: place, quantity: left, sharedBy: rest.length },
        }));
  return { ok: true, parts: [...mine, ...theirs] };
}

/**
 * Exact shares with a common denominator, rounded down, then the units left over to the largest
 * remainders. Ties go to whoever owes before whoever paid, then in the order given.
 */
function largestRemainder(
  numerators: readonly bigint[],
  denominator: bigint,
  total: number,
  payer: number | undefined
) {
  const parts = numerators.map((numerator, index) => ({
    index,
    floor: numerator / denominator,
    remainder: numerator % denominator,
  }));
  const given = parts.reduce((sum, { floor }) => sum + floor, 0n);
  const left = Number(BigInt(total) - given);
  const order = parts.toSorted((one, other) => {
    if (one.remainder !== other.remainder) {
      return other.remainder > one.remainder ? 1 : -1;
    }
    const owes = Number(one.index === payer) - Number(other.index === payer);
    return owes === 0 ? one.index - other.index : owes;
  });
  const topped = new Set(order.slice(0, left).map(({ index }) => index));
  return parts.map(
    ({ index, floor }) => Number(floor) + (topped.has(index) ? 1 : 0)
  );
}

/** Each person's share of the bill, to the minor unit, adding up to it exactly. */
export function splitBill(ask: SplitAsk): SplitResult {
  const people = ask.people;
  if (people.length < 2) return { ok: false, reason: "no_people" };
  if (people.length > maxSplitPeople) {
    return { ok: false, reason: "too_many_people" };
  }
  const payer =
    ask.payer !== undefined &&
    Number.isInteger(ask.payer) &&
    ask.payer >= 0 &&
    ask.payer < people.length
      ? ask.payer
      : undefined;
  const lines = ask.lines ?? [];
  const charges = ask.charges ?? [];
  if (
    lines.length > maxSplitLines ||
    lines.some(({ amountMinor }) => !isAmount(amountMinor)) ||
    charges.some(({ amountMinor }) => !isAmount(amountMinor)) ||
    (ask.totalMinor !== undefined && !isAmount(ask.totalMinor))
  ) {
    return { ok: false, reason: "bad_amount" };
  }
  const chargesMinor = charges.reduce(
    (sum, { amountMinor }) => sum + amountMinor,
    0
  );
  const paidOf = (index: number) => index === payer;

  if (lines.length === 0) {
    const total = ask.totalMinor;
    if (total === undefined || total <= 0) {
      return { ok: false, reason: "no_total" };
    }
    const shares = largestRemainder(
      people.map(() => BigInt(total)),
      BigInt(people.length),
      total,
      payer
    );
    return {
      ok: true,
      totalMinor: total,
      chargesMinor: 0,
      payer,
      checked: false,
      shares: people.map((person, index) => ({
        name: person.name,
        amountMinor: shares[index] ?? 0,
        lines: [],
        portions: [],
        paid: paidOf(index),
      })),
    };
  }

  if (lines.some(({ quantity }) => !isCount(quantity))) {
    return { ok: false, reason: "bad_amount" };
  }
  const named = people.flatMap(({ had }) => had ?? []);
  const offBill = named.find(
    ({ line }) => !Number.isInteger(line) || line < 0 || line >= lines.length
  );
  if (offBill !== undefined) {
    return { ok: false, reason: "had_unknown_line", line: offBill.line };
  }
  if (named.some(({ quantity }) => !isCount(quantity))) {
    return { ok: false, reason: "bad_amount" };
  }
  const byLine: (readonly LinePart[])[] = [];
  for (const [place, line] of lines.entries()) {
    const parts = partsOfLine(line, place, people);
    if (!parts.ok) return { ok: false, reason: parts.reason, line: place };
    byLine.push(parts.parts);
  }
  const itemsMinor = lines.reduce(
    (sum, { amountMinor }) => sum + amountMinor,
    0
  );
  const totalMinor = itemsMinor + chargesMinor;
  if (totalMinor <= 0) return { ok: false, reason: "no_total" };
  if (ask.totalMinor !== undefined && ask.totalMinor !== totalMinor) {
    return {
      ok: false,
      reason: "lines_off_total",
      computedMinor: totalMinor,
    };
  }
  // Each line in units of 1/L of a minor unit, so every part of every line is whole.
  const unit = lcm(byLine.flatMap((parts) => parts.map(({ of }) => of)));
  const itemParts = people.map((_, index) =>
    byLine.reduce(
      (sum, parts, place) =>
        parts
          .filter(({ person }) => person === index)
          .reduce(
            (inner, { parts: count, of }) =>
              inner +
              BigInt(lines[place]?.amountMinor ?? 0) * count * (unit / of),
            sum
          ),
      0n
    )
  );
  // A share of the charges in proportion to the lines: parts × (items + charges) / (L × items).
  const numerators = itemParts.map((parts) => parts * BigInt(totalMinor));
  const denominator = unit * BigInt(Math.max(itemsMinor, 1));
  const shares =
    itemsMinor === 0
      ? largestRemainder(
          people.map(() => BigInt(totalMinor)),
          BigInt(people.length),
          totalMinor,
          payer
        )
      : largestRemainder(numerators, denominator, totalMinor, payer);
  return {
    ok: true,
    totalMinor,
    chargesMinor,
    payer,
    checked: ask.totalMinor !== undefined,
    shares: people.map((person, index) => {
      const portions = byLine.flatMap((parts) =>
        parts
          .filter(({ person: who }) => who === index)
          .map(({ portion }) => portion)
      );
      return {
        name: person.name,
        amountMinor: shares[index] ?? 0,
        lines: [...new Set(portions.map(({ line }) => line))],
        portions,
        paid: paidOf(index),
      };
    }),
  };
}

const partWords: ReadonlyMap<number, string> = new Map([
  [2, "half the"],
  [3, "a third of the"],
  [4, "a quarter of the"],
]);

/**
 * What a share holds, a line at a time, as a person would say it: "Butter Chicken", "2 Butter
 * Naan", "half the Paneer Tikka". Code's words over code's figures, so the reply lists what each
 * person had without a model adding anything up (W6).
 */
export function itemsOf(
  share: Pick<SplitShare, "portions">,
  lines: readonly Pick<SplitLine, "description" | "quantity">[]
): readonly string[] {
  return share.portions.map(({ line, quantity, sharedBy }) => {
    const description = lines[line]?.description ?? `line ${String(line + 1)}`;
    const count = quantity ?? 1;
    if (count % sharedBy === 0) {
      const each = count / sharedBy;
      return each === 1 && (lines[line]?.quantity ?? 1) === 1
        ? description
        : `${String(each)} ${description}`;
    }
    if (count === 1) {
      return `${partWords.get(sharedBy) ?? `1/${String(sharedBy)} of the`} ${description}`;
    }
    return `${String(count)} ${description} shared ${String(sharedBy)} ways`;
  });
}

/**
 * An amount as the currency's own smallest units: paise and cents for rupees and dollars, whole won
 * and yen, and fils for dinars, which have three places (ISO 4217, as `Intl` knows it). Each share
 * of a split is then a figure someone can pay: no half a won.
 */
export function minorOf(amount: number, currency: string) {
  return Math.round(amount * 10 ** currencyDigits(currency));
}

/**
 * Whether a figure is in these words, as a person would write it: "4850", "4,850", "4850.00" or
 * "₹4,850". A split's total in a group has to be the person's own (GR11), never the room's.
 */
export function figureIsIn(
  words: string,
  amountMinor: number,
  currency: string
) {
  const digits = currencyDigits(currency);
  const places = String(Math.max(digits, 2));
  const figure = new RegExp(
    `\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d{1,${places}})?|\\d+(?:\\.\\d{1,${places}})?`,
    "gu"
  );
  return [...words.matchAll(figure)].some(([found]) => {
    // Exactly that many smallest units: "333.5" is no figure in won, which have none smaller.
    const units = Number(found.replaceAll(",", "")) * 10 ** digits;
    return (
      Math.round(units) === amountMinor && Math.abs(units - amountMinor) < 1e-3
    );
  });
}
