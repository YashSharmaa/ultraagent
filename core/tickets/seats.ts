/**
 * Choosing seats (decision TKX5): the person picks them, or gives a rule ("two together, middle,
 * under ₹800") and the seats that fit it best are picked from the seller's own seat map. What is
 * picked is always shown before the yes, row and number, with the price. A rule nothing fits is
 * said plainly, with the closest there is, and nothing is picked in its place. Pure.
 */
import { z } from "zod";
import type { Money } from "../ports/booking/offers";

export interface Seat {
  /** The page's own ref for the seat's control, opaque here. */
  readonly ref: string;
  /** The row as the seller prints it: "F", "AA", "12". */
  readonly row: string;
  readonly number: number;
  readonly section?: string | undefined;
  /** For one ticket in this seat, before booking fees, where the map says. */
  readonly price?: Money | undefined;
  readonly available: boolean;
  readonly accessible?: boolean | undefined;
  /** The seat's label on the page, as the person would read it: "F12". */
  readonly label: string;
}

const moneySchema = z.strictObject({
  amountMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/u),
});

export const seatRuleSchema = z.strictObject({
  count: z.number().int().min(1).max(12),
  /** Side by side in one row. On by default for more than one. */
  together: z.boolean().default(true),
  position: z
    .enum(["middle", "aisle", "front", "back", "any"])
    .default("middle"),
  /** Each ticket at most this, before booking fees. */
  maxEach: moneySchema.optional(),
  /** All of them together at most this, before booking fees. */
  maxTotal: moneySchema.optional(),
  /** A section or price band by the seller's own name, such as "Recliner" or "Gold". */
  section: z.string().min(1).max(60).optional(),
  accessible: z.boolean().optional(),
});
export type SeatRule = z.infer<typeof seatRuleSchema>;

export type SeatPick =
  | {
      readonly kind: "picked";
      readonly seats: readonly Seat[];
      readonly total?: Money | undefined;
    }
  | {
      readonly kind: "none";
      readonly why: "not_enough" | "not_together" | "over_price" | "no_section";
      /** The nearest fit there is, to offer instead. Never booked without a yes. */
      readonly closest?: readonly Seat[] | undefined;
    };

/** A count in words, "two" or "a pair", as a number. */
function countOfWord(word: string) {
  const plain = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
  ];
  const at = plain.indexOf(word);
  if (at > 0) return at;
  if (word === "a" || word === "single") return 1;
  if (word === "pair" || word === "couple") return 2;
  return 1;
}

/** The currency a sign or a code names, or the market's own. */
function currencyOfSign(sign: string, marketCurrency: string) {
  if (sign === "₹" || sign === "rs" || sign === "inr") return "INR";
  if (sign === "a$" || sign === "aud") return "AUD";
  if (sign === "usd") return "USD";
  if (sign === "$" || sign.startsWith("dollar"))
    return marketCurrency === "AUD" ? "AUD" : "USD";
  return marketCurrency;
}

/**
 * A rule from the person's words, for the turn to show back. The model may pass the rule itself;
 * this is the reading when it passes words. "Under 800" is each ticket, and "under 1600 total" or
 * "in all" is the whole order. A bare dollar sign takes the market's own dollar.
 */
export function readSeatRule(words: string, marketCurrency: string): SeatRule {
  const text = words.toLowerCase();
  const digits =
    /\b(\d{1,2})\s*(?:tickets?|seats?|of us|people|together\b)/u.exec(text);
  const worded =
    /\b(one|a|single|two|pair|couple|three|four|five|six|seven|eight|nine|ten)\b(?=\s+(?:tickets?|seats?|together|of us|people|adults?)|\s*,)/u.exec(
      text
    );
  const count = digits
    ? Number(digits[1])
    : worded
      ? countOfWord(worded[1] ?? "")
      : 1;
  const position = /\baisle\b/u.test(text)
    ? "aisle"
    : /\b(?:front|close to the screen|near the stage)\b/u.test(text)
      ? "front"
      : /\b(?:back|rear|last rows?)\b/u.test(text)
        ? "back"
        : /\b(?:middle|centre|center|central)\b/u.test(text)
          ? "middle"
          : "any";
  const price =
    /\b(?:under|below|less than|max(?:imum)?|up to|no more than|within)\s*(₹|rs\.?|inr|a\$|aud|usd|\$)?\s*([\d,]+(?:\.\d{1,2})?)\s*(₹|rs|inr|aud|usd|dollars?)?\s*(total|in all|altogether|all in|for (?:both|all|the lot)|each|per (?:ticket|seat|person|head))?/u.exec(
      text
    );
  let maxEach: Money | undefined;
  let maxTotal: Money | undefined;
  if (price) {
    const sign = (price[1] ?? price[3] ?? "").replace(".", "");
    const currency = currencyOfSign(sign, marketCurrency);
    const amountMinor = Math.round(
      Number((price[2] ?? "0").replace(/,/gu, "")) * 100
    );
    const scope = price[4] ?? "";
    if (/total|all|altogether|both|lot/u.test(scope)) {
      maxTotal = { amountMinor, currency };
    } else {
      maxEach = { amountMinor, currency };
    }
  }
  return seatRuleSchema.parse({
    count,
    together:
      count > 1 &&
      !/\b(?:apart|separate|don'?t need to be together|anywhere)\b/u.test(text),
    position,
    maxEach,
    maxTotal,
    accessible: /\b(?:wheelchair|accessible|step[- ]free)\b/u.test(text)
      ? true
      : undefined,
  });
}

/** A row's place front to back: A before B, Z before AA, 1 before 2. */
function rowKey(row: string) {
  return /^\d+$/u.test(row)
    ? Number(row)
    : row
        .toUpperCase()
        .split("")
        .reduce((total, letter) => total * 27 + (letter.charCodeAt(0) - 64), 0);
}

/** Rows in the order the venue prints them, front first. */
function rowOrder(rows: readonly string[]) {
  return [...new Set(rows)].toSorted(
    (left, right) => rowKey(left) - rowKey(right)
  );
}

const sum = (seats: readonly Seat[]) => {
  const priced = seats.filter((seat) => seat.price !== undefined);
  if (priced.length !== seats.length || priced.length === 0) return undefined;
  const currency = priced[0]?.price?.currency ?? "";
  if (priced.some((seat) => seat.price?.currency !== currency))
    return undefined;
  return {
    amountMinor: priced.reduce(
      (all, seat) => all + (seat.price?.amountMinor ?? 0),
      0
    ),
    currency,
  };
};

function withinPrice(seats: readonly Seat[], rule: SeatRule) {
  if (rule.maxEach) {
    const cap = rule.maxEach;
    for (const seat of seats) {
      // A seat with no price shown cannot be held to a price rule: fail closed.
      if (!seat.price || seat.price.currency !== cap.currency) return false;
      if (seat.price.amountMinor > cap.amountMinor) return false;
    }
  }
  if (rule.maxTotal) {
    const total = sum(seats);
    if (!total || total.currency !== rule.maxTotal.currency) return false;
    if (total.amountMinor > rule.maxTotal.amountMinor) return false;
  }
  return true;
}

interface Candidate {
  readonly seats: readonly Seat[];
  readonly score: number;
}

interface Row {
  readonly key: string;
  readonly index: number;
  /** Every seat in the row, sold or not, in number order. */
  readonly seats: readonly Seat[];
}

/** A lower score is a better fit for where they want to sit. */
function placeScore(
  first: number,
  last: number,
  row: Row,
  rows: number,
  rule: SeatRule
) {
  const width = row.seats.length;
  const across =
    Math.abs((first + last) / 2 - (width - 1) / 2) / Math.max(1, width);
  const depth = rows <= 1 ? 0 : row.index / (rows - 1);
  switch (rule.position) {
    case "front":
      return depth * 10 + across;
    case "back":
      return (1 - depth) * 10 + across;
    case "aisle":
      return (
        (first === 0 || last === width - 1 ? 0 : 10) + Math.abs(depth - 0.6)
      );
    case "any":
    case "middle":
      // The middle of the row, two thirds of the way back: where people say the view is best.
      return across * 4 + Math.abs(depth - 0.6) * 2;
  }
  return 0;
}

const free = (seat: Seat, rule: SeatRule) =>
  seat.available &&
  (rule.accessible !== true || seat.accessible === true) &&
  (rule.section === undefined ||
    seat.section?.toLowerCase() === rule.section.toLowerCase());

export function pickSeats(all: readonly Seat[], rule: SeatRule): SeatPick {
  const sectioned =
    rule.section === undefined
      ? all
      : all.filter(
          (seat) => seat.section?.toLowerCase() === rule.section?.toLowerCase()
        );
  if (sectioned.length === 0) return { kind: "none", why: "no_section" };
  const order = rowOrder(sectioned.map((seat) => seat.row));
  const byRow = new Map<string, Seat[]>();
  for (const seat of sectioned) {
    const key = `${seat.section ?? ""}|${seat.row}`;
    byRow.set(key, [...(byRow.get(key) ?? []), seat]);
  }
  const rows: Row[] = [...byRow.entries()].map(([key, seats]) => ({
    key,
    index: order.indexOf(key.split("|")[1] ?? ""),
    seats: seats.toSorted((left, right) => left.number - right.number),
  }));
  const open = sectioned.filter((seat) => free(seat, rule));
  if (open.length < rule.count) {
    return { kind: "none", why: "not_enough", closest: open };
  }

  const candidates: Candidate[] = [];
  if (rule.together && rule.count > 1) {
    for (const row of rows) {
      for (let start = 0; start + rule.count <= row.seats.length; start += 1) {
        const block = row.seats.slice(start, start + rule.count);
        // Side by side means next to each other on the map, with no seat between them.
        if (!block.every((seat) => free(seat, rule))) continue;
        candidates.push({
          seats: block,
          score: placeScore(
            start,
            start + rule.count - 1,
            row,
            order.length,
            rule
          ),
        });
      }
    }
    if (candidates.length === 0) {
      const scattered = pickSeats(all, { ...rule, together: false });
      return {
        kind: "none",
        why: "not_together",
        closest: scattered.kind === "picked" ? scattered.seats : undefined,
      };
    }
  } else {
    const scored = rows
      .flatMap((row) =>
        row.seats
          .filter((seat) => free(seat, rule))
          .map((seat) => {
            const at = row.seats.indexOf(seat);
            return { seat, score: placeScore(at, at, row, order.length, rule) };
          })
      )
      .toSorted((left, right) => left.score - right.score);
    candidates.push({
      seats: scored.slice(0, rule.count).map((one) => one.seat),
      score: 0,
    });
    // Cheapest seats that still fit, when the best placed ones are over the price.
    const cheapest = scored
      .toSorted(
        (left, right) =>
          (left.seat.price?.amountMinor ?? Infinity) -
            (right.seat.price?.amountMinor ?? Infinity) ||
          left.score - right.score
      )
      .slice(0, rule.count)
      .map((one) => one.seat);
    candidates.push({ seats: cheapest, score: 1 });
  }
  const fitting = candidates
    .filter((candidate) => withinPrice(candidate.seats, rule))
    .toSorted(
      (left, right) =>
        left.score - right.score ||
        (sum(left.seats)?.amountMinor ?? 0) -
          (sum(right.seats)?.amountMinor ?? 0)
    );
  const best = fitting[0];
  if (!best) {
    const cheapest = candidates.toSorted(
      (left, right) =>
        (sum(left.seats)?.amountMinor ?? Infinity) -
        (sum(right.seats)?.amountMinor ?? Infinity)
    )[0];
    return { kind: "none", why: "over_price", closest: cheapest?.seats };
  }
  return { kind: "picked", seats: best.seats, total: sum(best.seats) };
}

/** Seats the person named themselves, by their labels on the map: "F7 and F8". */
export function seatsNamed(all: readonly Seat[], words: string) {
  const wanted = [
    ...words.toUpperCase().matchAll(/\b([A-Z]{1,2})\s?-?\s?(\d{1,3})\b/gu),
  ].map((match) => `${match[1] ?? ""}${match[2] ?? ""}`);
  const found = wanted.map((label) =>
    all.find(
      (seat) => `${seat.row}${String(seat.number)}`.toUpperCase() === label
    )
  );
  const missing = wanted.filter((_label, index) => found[index] === undefined);
  return {
    seats: found.filter((seat): seat is Seat => seat?.available === true),
    missing,
    taken: found.filter((seat): seat is Seat => seat?.available === false),
  };
}

/** "F7 and F8", "F7, F8 and F9". */
export function seatWords(seats: readonly Seat[]) {
  const labels = seats.map((seat) => `${seat.row}${String(seat.number)}`);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1) ?? ""}`;
}
