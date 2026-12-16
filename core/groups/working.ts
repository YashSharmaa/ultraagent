/**
 * A split's working, written by code from the split's own figures (OM-4): each person's part of
 * each line, added up, then their part of the tax, service or tip, to the share they pay, such as
 * "Sam: 460 + 140 + 150 = 750, + 15% = ₹862.50". A figure a model never adds up is one a person
 * can check at a glance. Every figure is exact or says it is not: a part that is no whole paisa is
 * written as its division ("920 ÷ 3"), and a share rounded to the paisa is "≈". Pure.
 */
import { moneyIn } from "./cards";
import type { SplitResult } from "./split";

type Split = Extract<SplitResult, { readonly ok: true }>;

/** Most parts a person's working lists one by one; past this it says how many. */
const listedParts = 6;

/** An exact amount in minor units, as a fraction. */
interface Part {
  readonly top: bigint;
  readonly bottom: bigint;
}

function gcd(left: bigint, right: bigint): bigint {
  return right === 0n ? (left < 0n ? -left : left) : gcd(right, left % right);
}

function sumOf(parts: readonly Part[]): Part {
  const total = parts.reduce(
    (sum, part) => ({
      top: sum.top * part.bottom + part.top * sum.bottom,
      bottom: sum.bottom * part.bottom,
    }),
    { top: 0n, bottom: 1n }
  );
  const common = gcd(total.top, total.bottom) || 1n;
  return { top: total.top / common, bottom: total.bottom / common };
}

const whole = (part: Part) => part.top % part.bottom === 0n;
/** To the nearest minor unit, halves up. */
const rounded = (part: Part) =>
  Number((2n * part.top + part.bottom) / (2n * part.bottom));

/** A figure with no currency sign, as the bill shows it: 460, 862.50, 1,240. */
function plain(currency: string, minor: number) {
  return moneyIn(currency, minor).replace(/^[^\d-]+/u, "");
}

/** A rate of the items, in whole hundredths of a percent, or undefined when it is not one. */
function percentOf(charges: number, items: number) {
  if (items <= 0 || (charges * 10_000) % items !== 0) return undefined;
  return String((charges * 10_000) / items / 100);
}

export interface SplitWorking {
  /** One line a person, in the order of the shares. Undefined for one that has no plain sum. */
  readonly perPerson: readonly (string | undefined)[];
  /** The bill itself: its lines, its charges and its total. Undefined with no lines. */
  readonly total: string | undefined;
}

/**
 * Each share's working, from the split and the lines and charges it was made from. The shares are
 * the split's own, rounded by largest remainder, so a working ends on exactly what each one pays.
 */
export function splitWorking(input: {
  readonly split: Split;
  readonly lines: readonly {
    readonly amountMinor: number;
    readonly quantity?: number | undefined;
  }[];
  readonly charges: readonly {
    readonly label: string;
    readonly amountMinor: number;
  }[];
  readonly currency: string;
}): SplitWorking {
  const { split, lines, charges, currency } = input;
  const money = (minor: number) => moneyIn(currency, minor);
  const figure = (minor: number) => plain(currency, minor);
  const itemsMinor = lines.reduce((sum, line) => sum + line.amountMinor, 0);
  const chargesMinor = split.chargesMinor;
  const percent = percentOf(chargesMinor, itemsMinor);
  const chargeWords =
    charges.length === 0
      ? "the charges"
      : charges.map((charge) => charge.label).join(" and ");

  if (lines.length === 0) {
    const people = split.shares.length;
    const exact = split.totalMinor % people === 0;
    return {
      perPerson: split.shares.map(
        (share) =>
          `${share.name}: ${money(split.totalMinor)} ÷ ${String(people)} ${exact ? "=" : "≈"} ${money(share.amountMinor)}`
      ),
      total: undefined,
    };
  }

  const perPerson = split.shares.map((share) => {
    const parts: Part[] = [];
    const terms: string[] = [];
    for (const portion of share.portions) {
      const line = lines[portion.line];
      if (!line) return undefined;
      // Their part of the line before it is shared: how many of its count, or all of it.
      const before: Part = {
        top: BigInt(line.amountMinor) * BigInt(portion.quantity ?? 1),
        bottom: BigInt(line.quantity ?? 1),
      };
      const part: Part = {
        top: before.top,
        bottom: before.bottom * BigInt(portion.sharedBy),
      };
      parts.push(part);
      if (whole(part)) terms.push(figure(Number(part.top / part.bottom)));
      else if (whole(before)) {
        terms.push(
          `${figure(Number(before.top / before.bottom))} ÷ ${String(portion.sharedBy)}`
        );
      } else return undefined;
    }
    if (parts.length === 0) return undefined;
    const items = sumOf(parts);
    const itemsSign = whole(items) ? "=" : "≈";
    const itemsFigure = figure(rounded(items));
    const shown =
      terms.length <= listedParts
        ? terms.join(" + ")
        : `${String(terms.length)} parts`;
    const listed =
      terms.length === 1 ? shown : `${shown} ${itemsSign} ${itemsFigure}`;
    // Their share of the charges is in proportion to what they had: items × total ÷ all items.
    const exactShare = {
      top: items.top * BigInt(split.totalMinor),
      bottom: items.bottom * BigInt(Math.max(itemsMinor, 1)),
    };
    const sign =
      whole(exactShare) &&
      Number(exactShare.top / exactShare.bottom) === share.amountMinor
        ? "="
        : "≈";
    if (chargesMinor === 0) {
      return terms.length === 1 && sign === "="
        ? `${share.name}: ${money(share.amountMinor)}`
        : `${share.name}: ${shown} ${sign} ${money(share.amountMinor)}`;
    }
    const added =
      percent === undefined ? `their share of ${chargeWords}` : `${percent}%`;
    return `${share.name}: ${listed}, + ${added} ${sign} ${money(share.amountMinor)}`;
  });

  const total = `${
    lines.length <= listedParts * 2
      ? lines.map((line) => figure(line.amountMinor)).join(" + ")
      : `${String(lines.length)} lines`
  } = ${figure(itemsMinor)}${charges
    .map((charge) => `, + ${charge.label} ${figure(charge.amountMinor)}`)
    .join("")} = ${money(split.totalMinor)}`;
  return { perPerson, total };
}
