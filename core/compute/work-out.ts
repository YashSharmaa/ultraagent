/**
 * Arithmetic over figures a job read, worked out by our code and never a model's (decisions OWN58,
 * OWN85 to OWN92). A research or a records worker that needs a year's total for 25 users, a gap in
 * per cent or a total per currency names one operation from a closed list and the figures it
 * works on, each from one read by its evidence id, from their own request, or from an earlier
 * result by its own id. There is no formula and no plain number typed into one: "25 users" is an
 * input from where it is written, and twelve months a year is a conversion named as such. So every
 * result is a function of read figures under these operations, and nothing else.
 *
 * Units are held by code. Money adds only to money of the same currency; a ratio of two amounts in
 * one currency has none; nothing puts a currency on a number that had none; an amount over a per
 * cent or a count keeps its currency; two currencies divide only as a rate one read states. A
 * figure for a period (a month's price) converts to another period only by name, and sums only
 * with the same period. What each input is, and what the result is, is the worker's to say and the
 * decision layer's to confirm (`meaning.ts`); this file holds the arithmetic and the units.
 *
 * It also re-derives a figure a worker worked out itself (the founder's ruling of 2026-11-30, "we
 * want details and reliable, sometimes simple arithmetic llm can handle"): one or two of the same
 * operations over a handful of figures the job's reads and their request state, searched by code.
 * A figure that comes out more than a few ways is not re-derived, since then nothing says which.
 *
 * Pure.
 */
import { z } from "zod";
import {
  figureWritten,
  fraction,
  markOf,
  minus,
  over,
  plus,
  rounded,
  sameValue,
  sharedUnsettled,
  heldCurrency,
  times,
  tokensOf,
} from "./amounts";
import type { Figure, FigureKind, Fraction, Located, Period } from "./amounts";

/** The operations, by name: the only arithmetic there is. */
export const operations = [
  "sum",
  "difference",
  "product",
  "ratio",
  "share",
  "percent_change",
  "average",
  "convert",
  "count",
  "days_between",
] as const;
export type Operation = (typeof operations)[number];

/**
 * The operations worked over something other than figures (fd-fix, OWN195): `count`, the records a
 * structured read lists, counted by our code from the read's own list (`countListed`); and
 * `days_between`, the days from one date our reader reads to another (`daysBetween`). Neither takes
 * a figure as an operand, and no search over figures tries either.
 */
const overRecords: ReadonlySet<Operation> = new Set(["count", "days_between"]);

export { periods } from "./amounts";
export type { Period } from "./amounts";

/**
 * The periods a figure converts between, only along exact ratios (sb-fix-1, F4): an hour, a day
 * and a week are 1, 24 and 168 hours; a month, a quarter and a year are 1, 3 and 12 months. A week
 * is no exact part of a month or a year, nor a day of either, so no conversion crosses the two.
 */
const periodChain: Readonly<
  Record<
    Period,
    { readonly chain: "clock" | "calendar"; readonly size: bigint }
  >
> = {
  hour: { chain: "clock", size: 1n },
  day: { chain: "clock", size: 24n },
  week: { chain: "clock", size: 168n },
  month: { chain: "calendar", size: 1n },
  quarter: { chain: "calendar", size: 3n },
  year: { chain: "calendar", size: 12n },
};

/**
 * How many of `from` one `to` holds, exactly: a month's figure times 12 is a year's. Undefined
 * across the two chains. Within one, the factor is a whole number or one over a whole number.
 */
export function periodFactor(from: Period, to: Period): Fraction | undefined {
  const a = periodChain[from];
  const b = periodChain[to];
  return a.chain === b.chain ? fraction(b.size, a.size) : undefined;
}

/** "a month", "an hour": a period as a rate is said. */
const aPeriod = (per: Period) => (per === "hour" ? "an hour" : `a ${per}`);

/** A figure as written with its period, where it has one: "A$12.50 a month". */
export const withPeriod = (written: string, per: Period | undefined) =>
  per === undefined ? written : `${written} ${aPeriod(per)}`;

/**
 * What a figure or a result is, in words alone (OWN88): whose, of what, for which period. No digits,
 * so a label kept beside a working never writes a figure a claim could stand on.
 */
export const figureLabelSchema = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .regex(/^[^\p{N}]*$/u);

/** Why an operation was refused, as a closed code. */
export type WorkOutRefusal =
  | "operands"
  | "mixed_units"
  | "mixed_periods"
  | "no_period"
  | "inexact_period"
  | "divide_by_zero"
  | "rate_not_one_read"
  | "not_arithmetic"
  | "rounds_to_zero"
  /** A read whose words are no list of records our code can walk to where it was named (OWN195). */
  | "not_a_list"
  /**
   * A list our own code does not say is whole beside the read (fd-close, OWN196): a page of it, or
   * one nothing proves is all of it, never counted as all (OWN195).
   */
  | "list_cut"
  /**
   * A list too long for the decision layer to see every record of it whole (fd-close, OWN196), or
   * one whose counted records repeat one another, so its count is never given on less.
   */
  | "list_long"
  /**
   * A count of some of a list's records by a field, where a record of it holds no plain value in
   * that field (nx-figures, OWN211): a row the content screen held keeps only its row, ids, date
   * and notice, so whose it was is unknown, and it is never marked "not counted" on that.
   */
  | "field_unknown"
  /**
   * A count of some of a list's records by a value no record holds in that field (nx-figures,
   * OWN212), where our code cannot show the value was named exactly ("tom" of "Tom Smith
   * <tom@x.com>"): never a count of none that rests on the decision layer alone. The values the
   * field holds are handed back, so the worker counts again with one exactly as written.
   */
  | "no_match"
  /** A date without its year, or one written either way round ("12/11/2026") (OWN195). */
  | "inexact_date";

/**
 * A figure an operation works on: its normal form, the currency it is held to for adding (a
 * shared mark no attached code settled holds to its own read alone), the period it is for where
 * the worker says one, and the mark it was written with, to say a result in.
 */
export interface Operand {
  readonly name: string;
  readonly figure: Figure;
  /** Its currency for arithmetic: a code, or a shared mark with its read, "$@p1". */
  readonly unit: string | undefined;
  /** Where it came from: an evidence id, or `request`. */
  readonly from: string;
  readonly per?: Period | undefined;
  /** The mark it was written with, to say a result in: "A$". */
  readonly mark?: string | undefined;
  /** As its source wrote it, for the working shown. */
  readonly shown: string;
  /**
   * A rate's two currencies (an earlier result that divided two), held so a chain can use it: the
   * currency over the other, each power by its unit.
   */
  readonly units?: ReadonlyMap<string, number> | undefined;
  /**
   * The rate a read states as one ("US$1 = A$1.52") this figure is a side of (`Located.rate`): two
   * currencies divide only as the two sides of one such rate (sb-fix-1, F10).
   */
  readonly rate?: string | undefined;
}

/** The unit an operand is held to for arithmetic, from the figure as its read settled it. */
export function unitOf(figure: Located, from: string) {
  const held = heldCurrency(figure);
  if (held === undefined) return undefined;
  return sharedUnsettled(figure) ? `${held}@${from}` : held;
}

interface Valued {
  readonly value: Fraction;
  readonly kind: FigureKind | "rate";
  readonly units: ReadonlyMap<string, number>;
  readonly per: Period | undefined;
}

/** A refusal as `evaluate` hands it back: never thrown, so a search over many is cheap. */
class Refused {
  constructor(readonly refused: WorkOutRefusal) {}
}

const refusal = (why: WorkOutRefusal) => new Refused(why);

function unitsOf(operand: Operand): ReadonlyMap<string, number> {
  if (operand.units !== undefined) return operand.units;
  return operand.unit === undefined ? new Map() : new Map([[operand.unit, 1]]);
}

const sameUnits = (
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>
) =>
  a.size === b.size && [...a].every(([unit, power]) => b.get(unit) === power);

function joined(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
  sign: 1 | -1
) {
  const units = new Map(a);
  for (const [unit, power] of b) {
    const next = (units.get(unit) ?? 0) + sign * power;
    if (next === 0) units.delete(unit);
    else units.set(unit, next);
  }
  return units;
}

const kindOfOperand = (operand: Operand): FigureKind | "rate" =>
  operand.units !== undefined && operand.units.size > 1
    ? "rate"
    : operand.figure.kind;

/** Operands that add: the same kind, the same currency held, the same period. */
function alike(operands: readonly Operand[]): Operand | Refused {
  const [first] = operands;
  if (first === undefined) return refusal("operands");
  for (const each of operands) {
    if (kindOfOperand(each) !== kindOfOperand(first)) {
      return refusal("mixed_units");
    }
    if (!sameUnits(unitsOf(each), unitsOf(first))) {
      return refusal("mixed_units");
    }
    if (each.per !== first.per) return refusal("mixed_periods");
  }
  return first;
}

/** The kind a product or a ratio's units come to, or refused where no figure is that. */
function kindOfUnits(
  units: ReadonlyMap<string, number>,
  operands: readonly Operand[]
): FigureKind | "rate" | Refused {
  const powers = [...units.values()];
  if (powers.length === 0) {
    return operands.every((each) => each.figure.kind === "percent")
      ? "percent"
      : "count";
  }
  if (powers.length === 1 && powers[0] === 1) return "money";
  if (powers.length === 2 && powers.includes(1) && powers.includes(-1)) {
    return "rate";
  }
  return refusal("mixed_units");
}

/** What `evaluate`'s steps hand back: a value of theirs, or a refusal. */
type Stepped = Valued | Operand | Period | FigureKind | "rate" | undefined;

function isRefused(each: Stepped | Refused): each is Refused {
  return each instanceof Refused;
}

/**
 * The period a product's or a ratio's result is for (sb-fix-1, F5): the code cannot tell whether
 * the count beside a monthly price is of users (a month's total) or of months (no period), so the
 * result has none unless the worker says it is for the one period an operand has, and the decision
 * layer then reads the working with that period shown. Any other period is refused.
 */
function periodOfScaled(
  had: Period | undefined,
  said: Period | undefined
): Period | undefined | Refused {
  if (said === undefined) return undefined;
  return said === had ? had : refusal("mixed_periods");
}

function evaluate(
  operation: Operation,
  operands: readonly Operand[],
  to: Period | undefined,
  said: Period | undefined
): Valued | Refused {
  // A count of records or the days between two dates takes no figure (OWN195).
  if (overRecords.has(operation)) return refusal("operands");
  if (operands.some((each) => each.figure.kind === "time")) {
    return refusal("not_arithmetic");
  }
  const count = operands.length;
  const [a, b] = operands;
  if (a === undefined) return refusal("operands");
  const inherits = (per: Period | undefined) =>
    said === undefined || said === per ? per : refusal("mixed_periods");
  switch (operation) {
    case "sum":
    case "average": {
      if (count < 2 || count > 6) return refusal("operands");
      const first = alike(operands);
      if (isRefused(first)) return first;
      const per = inherits(first.per);
      if (isRefused(per)) return per;
      const total = operands
        .slice(1)
        .reduce(
          (sum, each) => plus(sum, each.figure.value),
          first.figure.value
        );
      return {
        value:
          operation === "sum"
            ? total
            : times(total, fraction(1n, BigInt(count))),
        kind: kindOfOperand(first),
        units: unitsOf(first),
        per,
      };
    }
    case "difference": {
      if (count !== 2 || b === undefined) return refusal("operands");
      const first = alike(operands);
      if (isRefused(first)) return first;
      const per = inherits(a.per);
      if (isRefused(per)) return per;
      return {
        value: minus(a.figure.value, b.figure.value),
        kind: kindOfOperand(a),
        units: unitsOf(a),
        per,
      };
    }
    case "product": {
      if (count < 2 || count > 3) return refusal("operands");
      const periodic = operands.filter((each) => each.per !== undefined);
      if (periodic.length > 1) return refusal("mixed_periods");
      const units = operands
        .slice(1)
        .reduce((sum, each) => joined(sum, unitsOf(each), 1), unitsOf(a));
      const kind = kindOfUnits(units, operands);
      if (isRefused(kind)) return kind;
      const per = periodOfScaled(periodic[0]?.per, said);
      if (isRefused(per)) return per;
      return {
        value: operands
          .slice(1)
          .reduce((sum, each) => times(sum, each.figure.value), a.figure.value),
        kind,
        units,
        per,
      };
    }
    case "ratio": {
      if (count !== 2 || b === undefined) return refusal("operands");
      const value = over(a.figure.value, b.figure.value);
      if (value === undefined) return refusal("divide_by_zero");
      if (b.per !== undefined && b.per !== a.per) {
        return refusal("mixed_periods");
      }
      const units = joined(unitsOf(a), unitsOf(b), -1);
      const kind = kindOfUnits(units, operands);
      if (isRefused(kind)) return kind;
      // Two currencies divide only as the two sides of a rate one read states as one, "US$1 =
      // A$1.52" (OWN88, sb-fix-1 F10): never two prices that merely stand in one page.
      if (
        kind === "rate" &&
        (a.from !== b.from || a.rate === undefined || a.rate !== b.rate)
      ) {
        return refusal("rate_not_one_read");
      }
      // A ratio of two figures for one period is for none; one of a figure for a period over a
      // count is for that period only where the worker says so (F5).
      const per =
        b.per === undefined ? periodOfScaled(a.per, said) : inherits(undefined);
      if (isRefused(per)) return per;
      return {
        value,
        kind: kind === "percent" ? "count" : kind,
        units,
        per,
      };
    }
    case "share":
    case "percent_change": {
      if (count !== 2 || b === undefined) return refusal("operands");
      const first = alike(operands);
      if (isRefused(first)) return first;
      if (kindOfOperand(a) === "rate") return refusal("mixed_units");
      if (said !== undefined) return refusal("mixed_periods");
      const value =
        operation === "share"
          ? over(a.figure.value, b.figure.value)
          : over(minus(b.figure.value, a.figure.value), a.figure.value);
      if (value === undefined) return refusal("divide_by_zero");
      return { value, kind: "percent", units: new Map(), per: undefined };
    }
    // The one left: "convert".
    default: {
      if (count !== 1 || to === undefined) return refusal("operands");
      if (a.per === undefined) return refusal("no_period");
      if (a.per === to) return refusal("operands");
      if (said !== undefined && said !== to) return refusal("mixed_periods");
      const kind = kindOfOperand(a);
      if (kind !== "money" && kind !== "count") {
        return refusal("not_arithmetic");
      }
      const factor = periodFactor(a.per, to);
      if (factor === undefined) return refusal("inexact_period");
      return {
        value: times(a.figure.value, factor),
        kind,
        units: unitsOf(a),
        per: to,
      };
    }
  }
}

/**
 * The working as a person reads it, every figure with its period (F5): "A$12.50 a month × 25",
 * "A$312.50 a month × 12 months a year". A conversion's factor is written as it is worked, exactly:
 * times a whole number, or over one (F4).
 */
function shownOf(
  operation: Operation,
  operands: readonly Operand[],
  to: Period | undefined
) {
  const each = operands.map((operand) =>
    withPeriod(operand.shown, operand.per)
  );
  switch (operation) {
    case "sum":
      return each.join(" + ");
    case "difference":
      return each.join(" − ");
    case "product":
      return each.join(" × ");
    case "ratio":
      return each.join(" ÷ ");
    case "average":
      return `(${each.join(" + ")}) ÷ ${String(each.length)}`;
    case "share":
      return `${each[0] ?? ""} ÷ ${each[1] ?? ""}, as a per cent`;
    case "percent_change":
      return `(${each[1] ?? ""} − ${each[0] ?? ""}) ÷ ${each[0] ?? ""}, as a per cent`;
    // Worked by `countListed` and `daysBetween`, never here.
    case "count":
    case "days_between":
      return each.join(", ");
    // The one left: "convert".
    default: {
      const from = operands[0]?.per;
      const factor =
        from === undefined || to === undefined
          ? undefined
          : periodFactor(from, to);
      if (from === undefined || to === undefined || factor === undefined) {
        return each.join("");
      }
      return factor.bottom === 1n
        ? `${each[0] ?? ""} × ${factor.top.toString()} ${from}s ${aPeriod(to)}`
        : `${each[0] ?? ""} ÷ ${factor.bottom.toString()} ${to}s ${aPeriod(from)}`;
    }
  }
}

/** A result: its normal form, its period, how it is written, and the working shown. */
export interface Worked {
  readonly figure: Figure;
  /** The currencies a rate is over, where it is one. */
  readonly units: ReadonlyMap<string, number>;
  readonly unit: string | undefined;
  readonly per: Period | undefined;
  readonly mark: string | undefined;
  /** "A$3,750". */
  readonly written: string;
  /** "A$312.50 a month × 12 months a year". */
  readonly shown: string;
}

type WorkOutOutcome =
  | ({ readonly worked: true } & Worked)
  | {
      readonly worked: false;
      readonly why: WorkOutRefusal;
      /**
       * Where code proved the working wrong by its units or periods ("$20 + US$15", a monthly
       * price summed with a yearly one, two currencies divided with no rate), the value it would
       * have come to with every unit and period set aside, in the first figure's currency: kept
       * as refused, so a claim that states it anyway is taken out (sb-fix-2).
       */
      readonly blind?: Figure | undefined;
    };

/**
 * The operations whose value, not only its label, is wrong where their periods differ: a sum of a
 * month's price and a year's. A product or a ratio of the wrong period has the right value under
 * another label, so none is kept for it.
 */
const combinesLikes: ReadonlySet<Operation> = new Set([
  "sum",
  "difference",
  "average",
  "share",
  "percent_change",
]);

/** The refusals that prove a working wrong by its units or periods alone. */
const unitLaws: ReadonlySet<WorkOutRefusal> = new Set([
  "mixed_units",
  "mixed_periods",
  "rate_not_one_read",
]);

/** A currency of a unit as a person reads it: "$@p1" is "$". */
const currencyName = (unit: string | undefined) =>
  (unit ?? "").replace(/@.*$/u, "");

/** How a rate is written: "0.6579 USD per AUD". */
function rateWritten(
  value: Fraction,
  units: ReadonlyMap<string, number>,
  decimals: number
) {
  const above = [...units].find(([, power]) => power === 1)?.[0];
  const under = [...units].find(([, power]) => power === -1)?.[0];
  return `${figureWritten({ kind: "count", value }, decimals)} ${currencyName(above)} per ${currencyName(under)}`;
}

/** The significant figures a value says at some decimals: "A$5,200" 2, "1%" 1, "A$9.50" 3. */
function significant(value: Fraction, decimals: number) {
  const said = rounded(value, decimals);
  const magnitude = said.top < 0n ? -said.top : said.top;
  const digits = (
    (magnitude * 10n ** BigInt(decimals)) /
    said.bottom
  ).toString();
  const shown = decimals === 0 ? digits.replace(/0+$/u, "") : digits;
  return magnitude === 0n ? 0 : shown.replace(/^0+/u, "").length;
}

/**
 * One operation over its operands, by our code (OWN86): the result's value exactly, its kind,
 * currency and period by the units held, written to `decimals` places (money keeps cents where it
 * has any, a per cent one place, a rate four), and never to fewer than two significant figures
 * where that drops part of it, so "3 of 500" is never "1%" (sb-fix-1). `per` is the period the
 * worker says the result is for, held against the operands' (F5). A non-zero result that would be
 * said as zero is refused.
 */
export function workOut(input: {
  readonly operation: Operation;
  readonly operands: readonly Operand[];
  readonly to?: Period | undefined;
  readonly decimals?: number | undefined;
  readonly per?: Period | undefined;
}): WorkOutOutcome {
  const names = new Set(input.operands.map(({ name }) => name));
  if (names.size !== input.operands.length) {
    return { worked: false, why: "operands" };
  }
  const valued = evaluate(input.operation, input.operands, input.to, input.per);
  if (isRefused(valued)) {
    return {
      worked: false,
      why: valued.refused,
      blind:
        unitLaws.has(valued.refused) &&
        (valued.refused !== "mixed_periods" ||
          combinesLikes.has(input.operation))
          ? blindOf(input)
          : undefined,
    };
  }
  return writtenOf(input, valued);
}

/** The value an operation comes to with every unit and period set aside, in its first currency. */
function blindOf(input: {
  readonly operation: Operation;
  readonly operands: readonly Operand[];
}): Figure | undefined {
  const [first] = input.operands;
  if (first === undefined) return undefined;
  const bare = input.operands.map((each): Operand => ({
    ...each,
    figure: {
      ...each.figure,
      kind: each.figure.kind === "percent" ? "percent" : "count",
      currency: undefined,
    },
    unit: undefined,
    units: undefined,
    per: undefined,
    rate: undefined,
  }));
  const valued = evaluate(input.operation, bare, undefined, undefined);
  if (isRefused(valued) || valued.kind === "rate") return undefined;
  return {
    kind:
      first.figure.kind === "money" && valued.kind === "count"
        ? "money"
        : valued.kind,
    value: valued.value,
    currency:
      first.figure.kind === "money" ? heldCurrency(first.figure) : undefined,
    decimals: 2,
  };
}

function writtenOf(
  input: {
    readonly operation: Operation;
    readonly operands: readonly Operand[];
    readonly to?: Period | undefined;
    readonly decimals?: number | undefined;
  },
  valued: Valued
): WorkOutOutcome {
  const whole = valued.value.bottom === 1n;
  // A count keeps no more places than it needs, up to two: "2.5", "0.33".
  const countPlaces = [0, 1, 2].find((places) =>
    sameValue(rounded(valued.value, places), valued.value)
  );
  const scale = valued.kind === "percent" ? fraction(100n) : fraction(1n);
  const said = times(valued.value, scale);
  let decimals = Math.min(
    Math.max(
      input.decimals ??
        (valued.kind === "percent"
          ? 1
          : valued.kind === "rate"
            ? 4
            : whole
              ? 0
              : valued.kind === "count"
                ? (countPlaces ?? 2)
                : 2),
      0
    ),
    4
  );
  // Two significant figures at least, where fewer would drop part of it (sb-fix-1).
  while (
    decimals < 4 &&
    !sameValue(rounded(said, decimals), said) &&
    significant(said, decimals) < 2
  ) {
    decimals += 1;
  }
  if (valued.kind === "money" && decimals === 1) decimals = 2;
  const [moneyUnit] = valued.kind === "money" ? [...valued.units.keys()] : [];
  const marked = input.operands.find(
    (each) => moneyUnit !== undefined && each.unit === moneyUnit
  );
  const currency =
    moneyUnit === undefined ? undefined : currencyName(moneyUnit);
  const figure: Figure = {
    kind: valued.kind === "rate" ? "count" : valued.kind,
    value: valued.value,
    currency,
    decimals,
  };
  if (valued.value.top !== 0n && rounded(said, decimals).top === 0n) {
    return { worked: false, why: "rounds_to_zero" };
  }
  return {
    worked: true,
    figure,
    units: valued.units,
    unit: moneyUnit,
    per: valued.per,
    mark: marked?.mark,
    written:
      valued.kind === "rate"
        ? rateWritten(valued.value, valued.units, decimals)
        : figureWritten(figure, decimals, marked?.mark),
    shown: shownOf(input.operation, input.operands, input.to),
  };
}

// Counting listed records and the days between two dates (fd-fix, OWN195) -------------------------

/**
 * The key our own connector read writes beside a vendor's words (fd-close, OWN196, the figures
 * verifier's high): the paths of the lists in it that our adapter's own code knows to be whole (a
 * mail search with no next page and every message read, `handedOverAll`). It is the only proof a
 * list is all of it: a list it does not name is never counted as all. A vendor's own key of that
 * name is taken out before ours is written (`withListedWhole`), and only a read our connector door
 * kept (`connectorReadSource`) is ever counted, so nothing a vendor or a sender writes can say it.
 */
const listedWholeKey = "listed_whole";

/** The source our connector door keeps a read under, the only read a count is made from (OWN196). */
export const connectorReadSource = "connector_read";

/**
 * A screened read as our connector door keeps it (fd-close, OWN196): any key of ours a vendor
 * wrote at its root taken out, then ours, naming the lists our code knows are whole, where there
 * are any. A read that is no object is kept as it is, and names none.
 */
export function withListedWhole(
  read: Json,
  whole: readonly string[] = []
): Json {
  const object = objectSchema.safeParse(read).data;
  if (object === undefined) return read;
  const own = Object.fromEntries(
    Object.entries(object).filter(([key]) => key !== listedWholeKey)
  );
  return whole.length === 0 ? own : { ...own, [listedWholeKey]: [...whole] };
}

/**
 * The keys a read's own list sets where it hands over one page of more (`more`, `nextPageToken`,
 * `has_more`, an OData next link): with one set, the list is a page and never all, and a count of
 * it is refused. Only ever a refusal, beside our own word that a list is whole (OWN196).
 */
const pagingKeys: ReadonlySet<string> = new Set([
  "more",
  "hasmore",
  "nextpagetoken",
  "nextpage",
  "nextcursor",
  "nextlink",
  "odatanextlink",
  "truncated",
  "cut",
]);

const pagingKey = (key: string) =>
  pagingKeys.has(key.toLowerCase().replaceAll(/[^a-z]/gu, ""));

/** A read's words parsed as JSON, our only reading of a structured read (OWN195). */
const jsonSchema = z.json();
type Json = z.infer<typeof jsonSchema>;
const listSchema = z.array(jsonSchema);
const objectSchema = z.record(z.string(), jsonSchema);
const plainSchema = z.union([z.string(), z.number(), z.boolean()]);
const wholeSchema = z.array(z.string());

/** A read's words as JSON, or undefined for words that are none (one cut short included). */
function jsonOf(read: string): Json | undefined {
  try {
    return jsonSchema.safeParse(JSON.parse(read)).data;
  } catch {
    return undefined;
  }
}

/** Whether an object says by one of its own keys that more follows what it handed over. */
function saysMore(holder: Json) {
  const object = objectSchema.safeParse(holder).data;
  if (object === undefined) return false;
  return Object.entries(object).some(
    ([key, value]) =>
      pagingKey(key) &&
      value !== false &&
      value !== null &&
      value !== "" &&
      value !== 0
  );
}

/**
 * The paths our own code names whole at a read's root (`listedWholeKey`, OWN196): each as keys,
 * "*" standing for any place in a list ("events.*.attendees").
 */
function wholePathsOf(parsed: Json): readonly (readonly string[])[] {
  const root = objectSchema.safeParse(parsed).data;
  const named = Object.entries(root ?? {}).find(
    ([key]) => key === listedWholeKey
  )?.[1];
  return (wholeSchema.safeParse(named).data ?? []).map((path) =>
    pathKeys(path)
  );
}

/** Whether a list's path is one our own code names whole (OWN196). */
function namedWhole(
  whole: readonly (readonly string[])[],
  path: readonly string[]
) {
  return whole.some(
    (named) =>
      named.length === path.length &&
      named.every((key, at) =>
        key === "*" ? /^\d+$/u.test(path[at] ?? "") : key === path[at]
      )
  );
}

/** A path's keys as the worker names them: "events.0.attendees"; "" is the read itself. */
export const pathKeys = (path: string) =>
  path.trim() === "" ? [] : path.trim().split(".");

/** What one key of a list or an object holds: a list by its place, an object by its own key. */
function stepInto(at: Json, key: string): Json | undefined {
  const list = listSchema.safeParse(at).data;
  if (list !== undefined) {
    return /^\d+$/u.test(key) ? list[Number(key)] : undefined;
  }
  const object = objectSchema.safeParse(at).data;
  return object === undefined
    ? undefined
    : Object.entries(object).find(([own]) => own === key)?.[1];
}

/** What a record's field holds, as words to compare, or undefined for anything but a plain value. */
function fieldOf(record: Json, keys: readonly string[]) {
  let at: Json | undefined = record;
  for (const key of keys) {
    if (at === undefined) return undefined;
    at = stepInto(at, key);
  }
  const plain = plainSchema.safeParse(at).data;
  return plain === undefined ? undefined : String(plain).trim().toLowerCase();
}

/** A listed record's count, as `countListed` hands it back. */
export interface Listed {
  /** How many records the list holds. */
  readonly records: number;
  /** How many of them the condition holds for: all of them where none is named. */
  readonly counted: number;
  /**
   * With a condition, how many records hold each value of its field, the most first, six at most;
   * every one where a count of none stands on the field's values all shown (OWN212).
   */
  readonly values: readonly (readonly [string, number])[];
  /** How a count of none by a condition stands, where it does (`noneStandsAs`, OWN212). */
  readonly none?: "named_elsewhere" | "every_value_shown" | undefined;
}

/**
 * The whole list a structured read holds at a path (fd-close, OWN196): the read's own words parsed
 * whole (one cut short is no list), walked by the keys named to an array, and only where our own
 * code names that list whole beside the read (`listedWholeKey`) and nothing on the way says more
 * follows. Never a page counted as all.
 */
function wholeListAt(
  read: string,
  path: readonly string[]
):
  | { readonly worked: true; readonly records: readonly Json[] }
  | { readonly worked: false; readonly why: "not_a_list" | "list_cut" } {
  const parsed = jsonOf(read);
  let at = parsed;
  let more = false;
  for (const key of path) {
    if (at === undefined) break;
    more ||= saysMore(at);
    at = stepInto(at, key);
  }
  if (at !== undefined) more ||= saysMore(at);
  const records = listSchema.safeParse(at).data;
  if (parsed === undefined || records === undefined) {
    return { worked: false, why: "not_a_list" };
  }
  if (more || !namedWhole(wholePathsOf(parsed), path)) {
    return { worked: false, why: "list_cut" };
  }
  return { worked: true, records };
}

/**
 * Which of a list's records a condition picks: all of them where none is named. Where one is
 * named and a record holds no plain value in its field (a row the content screen held, one that
 * leaves it out, one that holds a list or an object there), `field_unknown` (nx-figures, OWN211):
 * nothing says whether it would be counted, so it is never marked not counted.
 */
function pickedOf(
  records: readonly Json[],
  where: { readonly field: readonly string[]; readonly is: string } | undefined
): readonly boolean[] | "field_unknown" {
  if (where === undefined) return records.map(() => true);
  const wanted = where.is.trim().toLowerCase();
  const values = records.map((record) => fieldOf(record, where.field));
  if (values.some((value) => value === undefined)) return "field_unknown";
  return values.map((value) => value === wanted);
}

/** A value's words: its runs of letters and digits, lower case ("tom", "x", "com"). */
const wordsOfValue = (value: string) =>
  value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether every word of one run stands, in order and side by side, within another, its last word
 * as the start of the other's there (OWN233): "tom smith" and "smit" of "Tom Smith <tom@x.com>",
 * "accept" of "accepted".
 */
function runWithin(part: readonly string[], whole: readonly string[]) {
  if (part.length === 0 || part.length > whole.length) return false;
  const last = part.length - 1;
  return whole.some(
    (_, at) =>
      at + part.length <= whole.length &&
      part.every((word, step) =>
        step === last
          ? (whole[at + step] ?? "").startsWith(word)
          : whole[at + step] === word
      )
  );
}

/**
 * Whether a value named for a field is a part of one the field holds, or holds one, by its words
 * in order (nx-figures, OWN212): "tom", "tom@x.com" and "Tom Smith" of "Tom Smith <tom@x.com>".
 * Also by its letters and digits alone, whatever spaces, marks or case part them, one the start of
 * the other's (OWN233, the verifier's medium): "needs action" and "needs-action" of "needsAction",
 * "tomsmith" of "Tom Smith <tom@x.com>". Such a value is named loosely, so a count of none by it
 * says nothing. Only ever a refusal.
 */
const namedLoosely = (wanted: string, held: string) => {
  const own = wordsOfValue(wanted);
  const theirs = wordsOfValue(held);
  const ownJoined = own.join("");
  const theirJoined = theirs.join("");
  return (
    runWithin(own, theirs) ||
    runWithin(theirs, own) ||
    (ownJoined !== "" &&
      theirJoined !== "" &&
      (theirJoined.startsWith(ownJoined) || ownJoined.startsWith(theirJoined)))
  );
};

/**
 * The plain values a record holds in its fields other than one (nx-figures, OWN212): its own plain
 * fields and one level into an object, as a digest shows them (`recordDigestOf`), lower case.
 */
function otherValuesOf(record: Json, except: readonly string[]) {
  const object = objectSchema.safeParse(record).data;
  if (object === undefined) return [];
  const skipped = except.join(".");
  const values: string[] = [];
  for (const [key, value] of Object.entries(object)) {
    const inner = objectSchema.safeParse(value).data;
    const plains: (readonly [string, Json])[] =
      inner === undefined
        ? [[key, value]]
        : Object.entries(inner).map(([own, each]) => [`${key}.${own}`, each]);
    for (const [name, each] of plains) {
      if (name === skipped) continue;
      const written = fieldOf(each, []);
      if (written !== undefined && written !== "") values.push(written);
    }
  }
  return values;
}

/**
 * How a count of none by a value stands (nx-figures, OWN212, the figures verifier's low): never on
 * the decision layer alone. Only where the value is no part of any value the field holds, nor holds
 * one (`namedLoosely`), and either the list writes it exactly in another field of a record
 * (`named_elsewhere`: "tom@x.com" counted by from, where Tom is only ever a recipient), or the field
 * holds few enough values for every one to be shown beside the count (`every_value_shown`: none
 * "declined" where each is "accepted" or "needsaction"). Otherwise undefined, and refused.
 */
function noneStandsAs(
  records: readonly Json[],
  where: { readonly field: readonly string[]; readonly is: string },
  held: ReadonlyMap<string, number>
): "named_elsewhere" | "every_value_shown" | undefined {
  const wanted = where.is.trim().toLowerCase();
  if (wordsOfValue(wanted).length === 0) return undefined;
  if ([...held.keys()].some((value) => namedLoosely(wanted, value))) {
    return undefined;
  }
  if (
    records.some((record) =>
      otherValuesOf(record, where.field).includes(wanted)
    )
  ) {
    return "named_elsewhere";
  }
  return held.size <= countSearch.values ? "every_value_shown" : undefined;
}

/** A field's values across a list, the most first: six at most, or all of them where named so. */
function valuesShown(held: ReadonlyMap<string, number>, all: boolean) {
  return [...held]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, all ? countSearch.values : 6);
}

/**
 * The records a structured read lists at a path, counted by our code (fd-fix, OWN195; the founder's
 * ruling: "we want details and reliable"): the read's own words parsed whole (one cut short is no
 * list), walked by the keys the worker names to an array, and, where it names a field and a value,
 * the records whose field holds that value exactly, without regard to case. Refused where the read
 * is no list there (`not_a_list`), or where our own code does not name that list whole beside the
 * read, or the read says it is one page of more (`list_cut`, fd-close OWN196). Never a worker's
 * tally: the count is the list's own length.
 */
export function countListed(
  read: string,
  list: {
    readonly path: readonly string[];
    readonly where?:
      | { readonly field: readonly string[]; readonly is: string }
      | undefined;
  }
):
  | ({ readonly worked: true } & Listed)
  | {
      readonly worked: false;
      readonly why: "not_a_list" | "list_cut" | "field_unknown";
    }
  | {
      readonly worked: false;
      readonly why: "no_match";
      readonly values: Listed["values"];
    } {
  const whole = wholeListAt(read, list.path);
  if (!whole.worked) return whole;
  const { records } = whole;
  const { where } = list;
  const picked = pickedOf(records, where);
  // A record whose field nothing says is never marked not counted (OWN211).
  if (picked === "field_unknown") return { worked: false, why: picked };
  const counted = picked.filter(Boolean).length;
  if (where === undefined) {
    return { worked: true, records: records.length, counted, values: [] };
  }
  const tally = new Map<string, number>();
  for (const record of records) {
    const value = fieldOf(record, where.field);
    if (value !== undefined) tally.set(value, (tally.get(value) ?? 0) + 1);
  }
  // A count of none stands only as our code can show it (OWN212); otherwise the values the field
  // holds go back, so the worker counts again by one exactly as the list writes it.
  if (counted === 0) {
    const none = noneStandsAs(records, where, tally);
    if (none === undefined) {
      return {
        worked: false,
        why: "no_match",
        values: valuesShown(tally, false),
      };
    }
    return {
      worked: true,
      records: records.length,
      counted,
      values: valuesShown(tally, none === "every_value_shown"),
      none,
    };
  }
  return {
    worked: true,
    records: records.length,
    counted,
    values: valuesShown(tally, false),
  };
}

/**
 * How a count of none is shown beside its working and its records (OWN212): the value written
 * exactly in another field of the list, or every value the field holds, so the decision layer
 * reads the none on what our code showed and never on the worker's word.
 */
function noneShown(
  listed: Listed,
  where: { readonly field: string; readonly is: string } | undefined
) {
  if (where === undefined || listed.counted !== 0) return "";
  if (listed.none === "named_elsewhere") {
    return `; none of them holds it, and "${where.is}" is written in another field of this list`;
  }
  if (listed.none === "every_value_shown") {
    if (listed.values.length === 0) return "; the list holds no records";
    const held = listed.values
      .map(([value, many]) => `"${value}" (${String(many)})`)
      .join(", ");
    return `; none of them holds it, and every value its ${where.field} holds is ${held}`;
  }
  return "";
}

/** A count our code made, as a result: the records counted, written plainly. */
export function countWorked(
  listed: Listed,
  named: {
    readonly path: string;
    readonly where?:
      | { readonly field: string; readonly is: string }
      | undefined;
  }
): Worked {
  const under = named.path.trim() === "" ? "the read itself" : named.path;
  const value = fraction(BigInt(listed.counted));
  return {
    figure: { kind: "count", value, decimals: 0 },
    units: new Map(),
    unit: undefined,
    per: undefined,
    mark: undefined,
    written: figureWritten({ kind: "count", value }, 0),
    shown:
      named.where === undefined
        ? `the records listed under ${under}, counted`
        : `the records listed under ${under} whose ${named.where.field} is "${named.where.is}", counted${noneShown(listed, named.where)}`,
  };
}

/** A whole date, as `daysBetween` takes one: its year, month and day as written. */
export interface WholeDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/**
 * A date our reader read, as a whole date (OWN195): undefined where it writes no year, or could be
 * either way round ("12/11/2026"), so no year or order is ever taken from anywhere but its words.
 */
export function wholeDateOf(
  date:
    | {
        readonly year?: number | undefined;
        readonly month?: number | undefined;
        readonly day?: number | undefined;
        readonly either?: string | undefined;
      }
    | undefined
): WholeDate | undefined {
  if (date === undefined || date.either !== undefined) return undefined;
  const { year, month, day } = date;
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
    ? { year, month, day }
    : undefined;
}

const dayMs = 86_400_000;

/**
 * How the days between two dates are counted (nx-figures, OWN213, the figures verifier's low):
 * `nights`, the days after the first up to and including the second, the first not counted, as a
 * stay's nights or "due in 5 days" are; `both_ends`, both dates counted, as a trip's days are
 * counted including its first and its last. A trip from 3 to 7 December is 4 nights and 5 days.
 */
export const dayCounts = ["nights", "both_ends"] as const;
export type DayCount = (typeof dayCounts)[number];

/**
 * The days from one whole date to another, by the calendar (fd-fix, OWN195): "due in 5 days" from
 * today to a due date, "4 nights" from a check-in to a check-out, or, with `both_ends`, "5 days"
 * of a trip from the 3rd to the 7th (OWN213). Negative where the second is before the first. Both
 * are whole dates (`wholeDateOf`), so no year is ever assumed. The working says how they were
 * counted, so a yes is given on that.
 */
export function daysBetween(
  from: WholeDate,
  to: WholeDate,
  shown: { readonly from: string; readonly to: string },
  counting: DayCount = "nights"
): Worked {
  const apart =
    (Date.UTC(to.year, to.month - 1, to.day) -
      Date.UTC(from.year, from.month - 1, from.day)) /
    dayMs;
  // Both ends counted, either way round: the 7th back to the 3rd is 5 days too, said as negative.
  const days = counting === "nights" ? apart : apart + (apart < 0 ? -1 : 1);
  const value = fraction(BigInt(Math.round(days)));
  const count = figureWritten({ kind: "count", value }, 0);
  const how =
    counting === "both_ends"
      ? `both ${shown.from} and ${shown.to} counted`
      : `the first day not counted, as nights are: each day after ${shown.from} up to and including ${shown.to}`;
  return {
    figure: { kind: "count", value, decimals: 0 },
    units: new Map(),
    unit: undefined,
    per: undefined,
    mark: undefined,
    written: `${count} ${Math.abs(days) === 1 ? "day" : "days"}`,
    shown: `from ${shown.from} to ${shown.to}, ${how}`,
  };
}

/** A plain value as written, for a digest: its words, never lower-cased. */
function plainWritten(value: Json | undefined) {
  const plain = plainSchema.safeParse(value).data;
  return plain === undefined ? undefined : String(plain).trim();
}

/** A run with no space that is an id, a token or a hash ("18c2f0a9be41d7"): never shown in a digest. */
const idLike = (value: string) => /^[\p{L}\p{N}_-]{12,}$/u.test(value);

/**
 * One record's fields as our code shows them to the decision layer (fd-close, OWN196): the field
 * counted by first, then its own plain fields in their order, one level into an object ("from.name"),
 * each value cut to `valueChars`, an id-like run left out, all of it within `room`.
 */
function recordDigestOf(
  record: Json,
  first: readonly string[] | undefined,
  room: { readonly valueChars: number; readonly recordChars: number }
) {
  const cut = (value: string) =>
    value.length <= room.valueChars
      ? value
      : `${value.slice(0, room.valueChars - 1)}…`;
  const object = objectSchema.safeParse(record).data;
  if (object === undefined) return cut(plainWritten(record) ?? "");
  const fields: string[] = [];
  const firstKey = first?.join(".");
  if (first !== undefined) {
    let at: Json | undefined = record;
    for (const key of first)
      at = at === undefined ? undefined : stepInto(at, key);
    fields.push(`${firstKey ?? ""}: ${cut(plainWritten(at) ?? "none")}`);
  }
  for (const [key, value] of Object.entries(object)) {
    const inner = objectSchema.safeParse(value).data;
    const plains: (readonly [string, Json])[] =
      inner === undefined
        ? [[key, value]]
        : Object.entries(inner).map(([own, each]) => [`${key}.${own}`, each]);
    for (const [name, each] of plains) {
      const written = plainWritten(each);
      if (name === firstKey || written === undefined || written === "")
        continue;
      if (idLike(written)) continue;
      fields.push(`${name}: ${cut(written)}`);
    }
  }
  const line = fields.join("; ");
  return line.length <= room.recordChars
    ? line
    : `${line.slice(0, room.recordChars - 1)}…`;
}

/** The room a count's digest gives one field's value, and the fewest characters one record may have. */
const digestRoom = { valueChars: 48, recordAtLeast: 48 } as const;

/**
 * The words a list's count is read on by the decision layer (fd-fix, OWN195; fd-close, OWN196, the
 * figures verifier's medium): our code's own summary of the list, then every record of it, each
 * marked counted or not, by a few of its own fields (`recordDigestOf`), so a yes is given on what was
 * counted and never on the worker's description of it. Undefined where the list is too long to
 * show every record within what a reading screens and hands on whole, where it is no whole list
 * (`wholeListAt`), or where two counted records are the very same, which our code cannot tell
 * apart as two: such a count is refused, never read on less.
 */
export function listPassageOf(
  way: {
    readonly path: string;
    readonly where?:
      | { readonly field: string; readonly is: string }
      | undefined;
    readonly listed: Listed;
  },
  read: string,
  room: { readonly screenChars: number }
): { readonly records: string; readonly passage: string } | undefined {
  const whole = wholeListAt(read, pathKeys(way.path));
  if (!whole.worked) return undefined;
  const field = way.where === undefined ? undefined : pathKeys(way.where.field);
  const picked = pickedOf(
    whole.records,
    field === undefined || way.where === undefined
      ? undefined
      : { field, is: way.where.is }
  );
  // A record whose field nothing says is never shown as not counted (OWN211).
  if (picked === "field_unknown") return undefined;
  const counted = whole.records.filter((_, at) => picked[at] === true);
  // The very count asked about, from the very same list, or nothing is read.
  if (counted.length !== way.listed.counted) return undefined;
  const seen = new Set(counted.map((record) => JSON.stringify(record)));
  if (seen.size !== counted.length) return undefined;
  const many = whole.records.length;
  const records = `${String(many)} ${many === 1 ? "record" : "records"}`;
  const under = way.path.trim() === "" ? "the read itself" : way.path;
  const which =
    way.where === undefined
      ? "every one counted"
      : `counted: each whose ${way.where.field} is "${way.where.is}", ${String(counted.length)} of them${noneShown(way.listed, way.where)}`;
  const summary = `Listed under ${under}, whole by our own code: ${records}, each below; ${which}.`;
  const marks = whole.records.map((_, at) =>
    picked[at] === true ? "counted" : "not counted"
  );
  const fixed = marks.reduce(
    (sum, mark, at) => sum + ` ${String(at + 1)}. ${mark}: `.length,
    summary.length
  );
  const recordChars =
    many === 0 ? 0 : Math.floor((room.screenChars - fixed) / many);
  if (many > 0 && recordChars < digestRoom.recordAtLeast) return undefined;
  const lines = whole.records.map(
    (record, at) =>
      ` ${String(at + 1)}. ${marks[at] ?? ""}: ${recordDigestOf(record, field, {
        valueChars: digestRoom.valueChars,
        recordChars,
      })}`
  );
  const passage = `${summary}${lines.join("")}`;
  return passage.length <= room.screenChars ? { records, passage } : undefined;
}

/** One way a count of records comes out of a read: its path, its condition and its count. */
export interface CountWay {
  readonly path: string;
  readonly where?: { readonly field: string; readonly is: string } | undefined;
  readonly listed: Listed;
}

/** The deepest a search for a count walks into a read, and the most values a field may have. */
const countSearch = { depth: 4, values: 8, valueChars: 60 } as const;

/**
 * The ways a count comes out of a structured read (fd-fix, OWN195: where a worker states a count of
 * records without working it out, the re-derivation tries it): every list in it, to a few keys
 * deep, that our own code names whole beside the read (OWN196), and its records by each plain field
 * of theirs that holds a few short values. A read that says it is one page of more gives none. For
 * re-deriving one figure, never for saying one.
 */
export function countWaysIn(read: string): readonly CountWay[] {
  const parsed = jsonOf(read);
  if (parsed === undefined) return [];
  // Only a list our own code names whole beside the read (fd-close, OWN196).
  const whole = wholePathsOf(parsed);
  const ways: CountWay[] = [];
  const walk = (at: Json, path: readonly string[], cut: boolean) => {
    if (path.length > countSearch.depth) return;
    const more = cut || saysMore(at);
    const records = listSchema.safeParse(at).data;
    if (records === undefined) {
      const object = objectSchema.safeParse(at).data;
      for (const [key, each] of Object.entries(object ?? {})) {
        walk(each, [...path, key], more);
      }
      return;
    }
    if (!more && namedWhole(whole, path)) {
      ways.push(...waysOfList(records, path.join(".")));
    }
    for (const [place, each] of records.entries()) {
      walk(each, [...path, String(place)], more);
    }
  };
  walk(parsed, [], false);
  return ways;
}

/** The ways one whole list counts: all of it, and its records by each plain field's value. */
function waysOfList(records: readonly Json[], named: string): CountWay[] {
  const ways: CountWay[] = [
    {
      path: named,
      listed: { records: records.length, counted: records.length, values: [] },
    },
  ];
  const fields = new Map<string, Map<string, number>>();
  for (const record of records) {
    const object = objectSchema.safeParse(record).data;
    for (const [key, raw] of Object.entries(object ?? {})) {
      // A key with a dot in it is never one a path names whole.
      if (key.includes(".")) continue;
      const value = fieldOf(raw, []);
      if (value === undefined || value.length > countSearch.valueChars) {
        continue;
      }
      const tally = fields.get(key) ?? new Map<string, number>();
      tally.set(value, (tally.get(value) ?? 0) + 1);
      fields.set(key, tally);
    }
  }
  // Which records each condition picks: two conditions that pick the very same records, or one
  // that picks them all, are one way, never two ("from Tom" of a search for Tom's mail).
  const picked = new Set<string>([records.map((_, place) => place).join(",")]);
  for (const [field, tally] of fields) {
    if (tally.size > countSearch.values) continue;
    // A field some record holds no plain value in (one the screen held, one that leaves it out) is
    // never a way to count: nothing says whether that record would be counted (OWN211).
    let holding = 0;
    for (const many of tally.values()) holding += many;
    if (holding !== records.length) continue;
    const values = [...tally]
      .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6);
    for (const [value, counted] of tally) {
      const places = records
        .flatMap((record, place) =>
          fieldOf(record, [field]) === value ? [place] : []
        )
        .join(",");
      if (picked.has(places)) continue;
      picked.add(places);
      ways.push({
        path: named,
        where: { field, is: value },
        listed: { records: records.length, counted, values },
      });
    }
  }
  return ways;
}

/**
 * The one way a claimed count of records comes out of the reads a claim cites (fd-fix, OWN195), or
 * none: exactly one list, or one list's records by one field's value, counts to it. More ways than
 * one is none, since then nothing says which.
 */
export function rederiveCount(input: {
  readonly target: Pick<Located, "kind" | "value">;
  readonly reads: readonly { readonly id: string; readonly text: string }[];
}): readonly (CountWay & { readonly from: string })[] {
  const { target } = input;
  if (target.kind !== "count" || target.value.bottom !== 1n) return [];
  if (target.value.top <= 0n) return [];
  const found = input.reads.flatMap((read) =>
    countWaysIn(read.text).flatMap((way) =>
      BigInt(way.listed.counted) === target.value.top
        ? [{ ...way, from: read.id }]
        : []
    )
  );
  return found.length === 1 ? found : [];
}

// Re-deriving a worker's own figure ---------------------------------------------------------------

/** A figure a read or their request states, as the search may use it. */
export interface PoolFigure {
  readonly figure: Located;
  /** The evidence id it was read from, or `request`. */
  readonly from: string;
}

/** One step of a re-derivation: an operation over pool figures or the step before. */
interface Step {
  readonly operation: Operation;
  /** Places in the pool; -1 is the step before. */
  readonly of: readonly number[];
  /** A conversion's period, to the one the claim writes. */
  readonly to?: Period | undefined;
  /** The period a product or a ratio is said to be for (F5). */
  readonly per?: Period | undefined;
}

export interface Derivation {
  readonly steps: readonly Step[];
  /** Each step's working, as shown: "25 × A$12.50 a month = A$312.50 a month". */
  readonly shown: readonly string[];
  readonly result: Worked;
}

/** A step's working as shown: "A$12.50 a month × 25 = A$312.50 a month". */
const lineOf = (worked: Worked) =>
  `${worked.shown} = ${withPeriod(worked.written, worked.per)}`;

/**
 * The operations a search tries over two figures (sb-fix-1, F3): those whose units a person reads
 * one way. A ratio over a per cent ("A$9 ÷ 20%") and a difference of two per cents (points, not a
 * per cent) are no working the search offers.
 */
const binary: readonly Operation[] = [
  "sum",
  "difference",
  "product",
  "ratio",
  "share",
  "percent_change",
  "average",
];
const commutes: ReadonlySet<Operation> = new Set(["sum", "product", "average"]);

function searchable(operation: Operation, operands: readonly Operand[]) {
  const [, b] = operands;
  if (operation === "ratio" && b?.figure.kind === "percent") return false;
  return !(
    operation === "difference" &&
    operands.every(({ figure }) => figure.kind === "percent")
  );
}

function operandOf(pool: PoolFigure, name: string): Operand {
  return {
    name,
    figure: pool.figure,
    unit: unitOf(pool.figure, pool.from),
    from: pool.from,
    // A period only where the read writes it beside the figure (F3).
    per: pool.figure.per,
    mark: markOf(pool.figure),
    shown: pool.figure.written,
    rate: pool.figure.rate,
  };
}

/** A result as the next step's operand. */
function asOperand(worked: Worked, from: string): Operand {
  return {
    name: "step",
    figure: worked.figure,
    unit: worked.unit,
    from,
    per: worked.per,
    mark: worked.mark,
    shown: worked.written,
    units: worked.units.size > 1 ? worked.units : undefined,
  };
}

/** The periods a product or a ratio may be said to be for: none, or its operand's (F5). */
function sayable(operation: Operation, operands: readonly Operand[]) {
  const had = operands.find((each) => each.per !== undefined)?.per;
  return (operation === "product" || operation === "ratio") && had !== undefined
    ? [undefined, had]
    : [undefined];
}

/** A value the search came to: its kind, currency and period, before any words. */
interface Reached {
  readonly steps: readonly Step[];
  readonly operands: readonly (readonly Operand[])[];
  readonly valued: Valued;
}

/** Whether a value says this figure, to the places it is written to, in its currency and period. */
function reaches(valued: Valued, target: Located) {
  const kind = valued.kind === "rate" ? "rate" : valued.kind;
  if (kind !== target.kind) return false;
  const [unit] = valued.kind === "money" ? [...valued.units.keys()] : [];
  if (
    (unit === undefined ? undefined : currencyName(unit)) !==
    heldCurrency(target)
  ) {
    return false;
  }
  if (target.per !== undefined && valued.per !== target.per) return false;
  const scale = target.kind === "percent" ? fraction(100n) : fraction(1n);
  const decimals = Math.min(target.decimals, 4);
  return sameValue(
    rounded(times(valued.value, scale), decimals),
    rounded(times(target.value, scale), decimals)
  );
}

/** The figure one unit of its last written place either side: "A$3,749" and "A$3,751". */
function neighbours(target: Located): readonly Located[] {
  const scale = target.kind === "percent" ? 100n : 1n;
  const step = fraction(
    1n,
    10n ** BigInt(Math.min(target.decimals, 4)) * scale
  );
  return [plus(target.value, step), minus(target.value, step)].map(
    (value): Located => ({
      kind: target.kind,
      value,
      currency: target.currency,
      settled: target.settled,
      decimals: target.decimals,
      per: target.per,
      at: target.at,
      end: target.end,
      written: target.written,
    })
  );
}

/**
 * The one working of one closed operation over two figures of the pool, or a conversion, or the
 * one then the other, that comes to a figure a worker stated (OWN89, rebuilt on how specific a hit
 * is, sb-fix-1 F3). The pool is their request and the reads the claim cites. A conversion goes only
 * from a period a read writes beside its figure, or a working's, to the period the claim writes
 * beside the target, along an exact ratio, and only last. A target written to fewer
 * than two significant figures ("1%", "A$9") is never searched for, and a hit counts only where
 * no figure one unit of the target's last place either side comes out of the same pool too, since
 * then a hit is chance. More than `mostWays` ways is none, since then nothing says which.
 */
export function rederive(input: {
  readonly target: Located;
  readonly pool: readonly PoolFigure[];
  readonly mostWays: number;
}): readonly Derivation[] {
  const { target, pool } = input;
  if (target.kind !== "money" && target.kind !== "percent") return [];
  const scale = target.kind === "percent" ? fraction(100n) : fraction(1n);
  if (significant(times(target.value, scale), target.decimals) < 2) return [];
  const near = neighbours(target);
  const found = new Map<string, Reached>();
  // Whether a figure one unit beside the target came out too: then a hit is chance.
  const beside = { hit: false };
  // One working whatever the order of its steps: the figures it uses and the operations it names.
  const keyOf = (steps: readonly Step[]) =>
    [
      steps
        .flatMap((step) => step.of.filter((at) => at >= 0))
        .toSorted((a, b) => a - b)
        .join(","),
      steps
        .map((step) =>
          [
            step.operation,
            commutes.has(step.operation) || step.operation === "convert"
              ? ""
              : step.of.join(","),
            step.to ?? "",
          ].join(":")
        )
        .toSorted()
        .join("|"),
    ].join("/");
  const keep = (reached: Reached) => {
    if (near.some((each) => reaches(reached.valued, each))) beside.hit = true;
    if (!reaches(reached.valued, target)) return;
    // One working said for a period or for none is one working: kept as the claim says it.
    const key = keyOf(reached.steps);
    const before = found.get(key);
    if (before === undefined || reached.valued.per === target.per) {
      found.set(key, reached);
    }
  };
  const firsts: {
    step: Step;
    operands: readonly Operand[];
    valued: Valued;
  }[] = [];
  const tryStep = (step: Step, operands: readonly Operand[]) => {
    const valued = evaluate(step.operation, operands, step.to, step.per);
    return isRefused(valued) ? undefined : valued;
  };
  const to = target.per;
  // One step.
  for (const [i, first] of pool.entries()) {
    const a = operandOf(first, "a");
    if (to !== undefined && a.per !== undefined && a.per !== to) {
      const step: Step = { operation: "convert", of: [i], to };
      const valued = tryStep(step, [a]);
      if (valued !== undefined) {
        keep({ steps: [step], operands: [[a]], valued });
        firsts.push({ step, operands: [a], valued });
      }
    }
    for (const [j, second] of pool.entries()) {
      if (i === j) continue;
      const b = operandOf(second, "b");
      for (const operation of binary) {
        if (commutes.has(operation) && j < i) continue;
        if (!searchable(operation, [a, b])) continue;
        for (const per of sayable(operation, [a, b])) {
          const step: Step = { operation, of: [i, j], per };
          const valued = tryStep(step, [a, b]);
          if (valued === undefined) continue;
          keep({ steps: [step], operands: [[a, b]], valued });
          firsts.push({ step, operands: [a, b], valued });
        }
      }
    }
  }
  // A second step only converts the first's result to the period the claim writes, as a person
  // works it out last: never a further figure, so the search stays narrow enough that a hit says
  // something (F3).
  for (const { step, operands, valued } of firsts) {
    if (step.operation === "convert" || to === undefined) continue;
    const before = asOperand(
      {
        ...placeholder(),
        figure: {
          kind: valued.kind === "rate" ? "count" : valued.kind,
          value: valued.value,
          decimals: 4,
        },
        units: valued.units,
        unit: valued.kind === "money" ? [...valued.units.keys()][0] : undefined,
        per: valued.per,
      },
      "step"
    );
    if (before.per === undefined || before.per === to) continue;
    const next: Step = { operation: "convert", of: [-1], to };
    const result = tryStep(next, [before]);
    if (result !== undefined) {
      keep({
        steps: [step, next],
        operands: [operands, [before]],
        valued: result,
      });
    }
  }
  if (beside.hit || found.size === 0 || found.size > input.mostWays) return [];
  return [...found.values()].flatMap((reached) => {
    const lines: string[] = [];
    let last: Worked | undefined;
    for (const [place, step] of reached.steps.entries()) {
      const given = reached.operands[place] ?? [];
      const operands =
        last === undefined
          ? given
          : given.map((each) =>
              each.name === "step"
                ? asOperand(last ?? placeholder(), "step")
                : each
            );
      const outcome = workOut({
        operation: step.operation,
        operands,
        to: step.to,
        per: step.per,
      });
      if (!outcome.worked) return [];
      lines.push(lineOf(outcome));
      last = outcome;
    }
    return last === undefined
      ? []
      : [{ steps: reached.steps, shown: lines, result: last }];
  });
}

/** An empty result, for building a step's operand from a value alone. */
function placeholder(): Worked {
  return {
    figure: { kind: "count", value: fraction(0n), decimals: 0 },
    units: new Map(),
    unit: undefined,
    per: undefined,
    mark: undefined,
    written: "",
    shown: "",
  };
}

// A total said beside its parts (RPL6) -------------------------------------------------------------

/** A total a reply states that the parts it states beside it, summed by `workOut`, come close to. */
export interface TotalBesideParts {
  /** The total as written, and where in the text. */
  readonly total: Located;
  /** The parts, in the order said. */
  readonly parts: readonly Located[];
  /** Their sum, by our code. */
  readonly worked: Worked;
  /** The sum written as the total is written ("₹75,00,600"), or undefined where it cannot be. */
  readonly rewritten: string | undefined;
}

/**
 * The money figures of one paragraph, each with its place: a reply's total and its parts are said
 * together, so a run of parts never reaches over a blank line.
 */
function moneyByParagraph(text: string) {
  const paragraphs: Located[][] = [];
  let offset = 0;
  for (const paragraph of text.split(/(\n\s*\n)/u)) {
    const figures = tokensOf(paragraph).flatMap((token) =>
      token.class === "figure" && token.figure.kind === "money"
        ? [
            {
              ...token.figure,
              at: token.figure.at + offset,
              end: token.figure.end + offset,
            },
          ]
        : []
    );
    if (figures.length > 0) paragraphs.push(figures);
    offset += paragraph.length;
  }
  return paragraphs;
}

/** How far a sum may be from a total for it to be a total said wrong, not another figure: 1%. */
const nearTotalPercent = 1n;

/** A value's size, its sign dropped. */
const sizeOf = (value: Fraction) =>
  value.top < 0n ? { ...value, top: -value.top } : value;

/** |a - b| <= share x |b|, exactly. */
function within(a: Fraction, b: Fraction, share: Fraction) {
  const allowed = times(sizeOf(b), share);
  const left = sizeOf(minus(a, b));
  return left.top * allowed.bottom <= allowed.top * left.bottom;
}

/**
 * A figure's number as written ("21.6" in "₹21.6 lakh"), where in `written` it stands, its decimals,
 * and how much of the figure's value one of it is (100000 for "lakh", 1 for "₹21,60,000").
 */
function literalOf(figure: Pick<Located, "written" | "value">) {
  const digits = /\d[\d,]*(?:\.\d+)?/u.exec(figure.written);
  if (digits === null) return undefined;
  const [number] = digits;
  const [whole = "", part = ""] = number.replaceAll(",", "").split(".");
  const scale = over(
    sizeOf(figure.value),
    fraction(BigInt(`${whole}${part}`), 10n ** BigInt(part.length))
  );
  if (scale === undefined) return undefined;
  return { number, index: digits.index, places: part.length, scale };
}

/**
 * Half a unit of the last place a figure is written to, in its value: how far its rounding may have
 * moved it ("$33.33" may be a third of $100.00). Undefined where its number cannot be read.
 */
function roundingOf(figure: Pick<Located, "written" | "value">) {
  const literal = literalOf(figure);
  return literal === undefined
    ? undefined
    : times(literal.scale, fraction(5n, 10n ** BigInt(literal.places + 1)));
}

/**
 * Whether the rounding of a total and its parts, as written, could alone make the gap between the
 * total and their sum: "$100.00" beside "$33.33, $33.33 and $33.33" is no total said wrong, nor
 * "$4.07M" beside parts rounded to "$1.20M, $1.35M and $1.51M". A figure whose number cannot be read
 * could be rounded by any amount, so it counts as explained (the reply is left as written).
 */
function roundingExplains(
  total: Located,
  parts: readonly Located[],
  sum: Fraction
) {
  let slack = fraction(0n);
  for (const figure of [total, ...parts]) {
    const half = roundingOf(figure);
    if (half === undefined) return true;
    slack = plus(slack, half);
  }
  const gap = sizeOf(minus(sum, total.value));
  return gap.top * slack.bottom <= slack.top * gap.bottom;
}

/**
 * A sum written as the total was: its mark and words kept, in the total's own scale ("₹75.0 lakh"
 * stays in lakh), to its decimals, its digits grouped as it groups them.
 */
function writtenAsTotal(total: Located, value: Fraction): string | undefined {
  const literal = literalOf(total);
  if (literal === undefined) return undefined;
  const { number, places } = literal;
  const inScale = over(value, literal.scale);
  if (inScale === undefined) return undefined;
  const scaled = rounded(inScale, places);
  const exact = times(scaled, fraction(10n ** BigInt(places)));
  if (exact.top % exact.bottom !== 0n) return undefined;
  const whole = exact.top / exact.bottom;
  if (whole < 0n) return undefined;
  const all = whole.toString().padStart(places + 1, "0");
  const integer = all.slice(0, all.length - places);
  const fractionPart = places === 0 ? "" : `.${all.slice(all.length - places)}`;
  const groups = number.split(".")[0]?.split(",") ?? [];
  // Grouped in lakhs and crores where the total is ("74,97,600"), in thousands where it is, and
  // not at all where it is not.
  const lakhs =
    groups.length > 2 && groups.slice(1, -1).every((g) => g.length === 2);
  const grouped =
    groups.length < 2
      ? integer
      : lakhs
        ? integer.length <= 3
          ? integer
          : `${integer.slice(0, -3).replace(/\B(?=(\d{2})+$)/gu, ",")},${integer.slice(-3)}`
        : integer.replace(/\B(?=(\d{3})+$)/gu, ",");
  const start = literal.index;
  return `${total.written.slice(0, start)}${grouped}${fractionPart}${total.written.slice(start + number.length)}`;
}

/**
 * Each money figure a text states beside two to `mostParts` others of its paragraph, said one after
 * another in the same currency and period, whose sum by our code (`workOut`) is not the figure but
 * within 1% of it: a total said beside its parts and added up wrong, as "₹74,97,600 ... That's
 * ₹21,60,000, ₹24,84,000 and ₹28,56,600" (₹75,00,600; the replay of 3 December, S12). A figure
 * some run sums to exactly is backed and never one; a figure two runs come equally close to is
 * none, since then nothing says which. Code finds the candidates; that the figure is said as the
 * total of those parts is the decision layer's to read, and only then is it corrected. Pure.
 */
export function totalsBesideParts(
  text: string,
  mostParts = 6
): readonly TotalBesideParts[] {
  const found: TotalBesideParts[] = [];
  for (const figures of moneyByParagraph(text)) {
    for (const total of figures) {
      const others = figures.filter((each) => each !== total);
      const runs: { parts: Located[]; worked: Worked }[] = [];
      let backed = false;
      for (let from = 0; from < others.length && !backed; from += 1) {
        for (
          let to = from + 2;
          to <= Math.min(others.length, from + mostParts);
          to += 1
        ) {
          const parts = others.slice(from, to);
          if (
            parts.some(
              (part) =>
                heldCurrency(part) !== heldCurrency(total) ||
                part.per !== total.per
            )
          ) {
            continue;
          }
          const outcome = workOut({
            operation: "sum",
            operands: parts.map((part, at) => ({
              name: `p${String(at)}`,
              figure: part,
              unit: unitOf(part, "reply"),
              from: "reply",
              per: part.per,
              mark: markOf(part),
              shown: part.written,
            })),
          });
          if (!outcome.worked) continue;
          // A run it sums to exactly, or to within what the rounding of the figures as written can
          // make, backs it: "$100.00" beside three of "$33.33" is a total said right.
          if (
            sameValue(outcome.figure.value, total.value) ||
            roundingExplains(total, parts, outcome.figure.value)
          ) {
            backed = true;
            break;
          }
          if (
            within(
              outcome.figure.value,
              total.value,
              fraction(nearTotalPercent, 100n)
            )
          ) {
            runs.push({ parts, worked: outcome });
          }
        }
      }
      if (backed || runs.length === 0) continue;
      const distance = (run: (typeof runs)[number]) => {
        const gap = minus(run.worked.figure.value, total.value);
        return gap.top < 0n ? { ...gap, top: -gap.top } : gap;
      };
      const ordered = runs.toSorted((a, b) => {
        const left = distance(a);
        const right = distance(b);
        const diff = minus(left, right);
        return diff.top === 0n ? 0 : diff.top < 0n ? -1 : 1;
      });
      const [nearest, next] = ordered;
      if (nearest === undefined) continue;
      if (next !== undefined && sameValue(distance(nearest), distance(next))) {
        continue;
      }
      found.push({
        total,
        parts: nearest.parts,
        worked: nearest.worked,
        rewritten: writtenAsTotal(total, nearest.worked.figure.value),
      });
    }
  }
  return found;
}

/** The cache label of the question that reads a reply's totals beside their parts (RPL6). */
export const replyTotalsPromptCache = "reply-totals-v1";
