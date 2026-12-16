/**
 * A list line as the person wrote it ("2 litres of milk", "bananas x6") read into a name, a count
 * and a unit, and matched to a store's items (round 2b, builder GR, decision GRQ7).
 *
 * A match needs every word of the line's name in the item's name, and an item whose last word is
 * the line's last word comes first, so "milk" never becomes "milk chocolate" while any milk is
 * there; then the fewest extra words. The match is a proposal: the quote names every line before
 * the yes. Two or more equally plain matches at different
 * prices are `ambiguous`: the person picks, as Swiggy's own guide says to ask for a variant. Pure.
 */
import type { CatalogItem } from "../ports/booking/on-demand";

export interface ReadLine {
  readonly name: string;
  readonly quantity: number;
  readonly unit?: string | undefined;
}

const units = {
  l: "L",
  litre: "L",
  litres: "L",
  liter: "L",
  liters: "L",
  ml: "ml",
  kg: "kg",
  kgs: "kg",
  kilo: "kg",
  kilos: "kg",
  g: "g",
  gm: "g",
  grams: "g",
  gram: "g",
  lb: "lb",
  lbs: "lb",
  oz: "oz",
  pack: "pack",
  packs: "pack",
  dozen: "dozen",
} as const satisfies Record<string, string>;

const numberWords = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  dozen: 12,
} as const satisfies Record<string, number>;

/** A word's entry in one of the tables above, by its own key only. */
function entryOf<T>(
  table: Readonly<Record<string, T>>,
  word: string
): T | undefined {
  return Object.entries(table).find(([key]) => key === word)?.[1];
}

export function readLine(text: string): ReadLine {
  let rest = text.trim().replace(/\s+/gu, " ");
  let quantity = 1;
  let unit: string | undefined;
  const times = /\s*(?:x|×)\s*(\d+)$/iu.exec(rest);
  if (times?.[1]) {
    quantity = Number(times[1]);
    rest = rest.slice(0, times.index);
  }
  const lead = /^(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six)\s+/iu.exec(
    rest
  );
  if (lead?.[1]) {
    const said = lead[1].toLowerCase();
    quantity = entryOf(numberWords, said) ?? Number(said);
    rest = rest.slice(lead[0].length);
    const unitWord = /^([a-z]+)\s+(?:of\s+)?/iu.exec(rest);
    const mapped = unitWord?.[1]
      ? entryOf(units, unitWord[1].toLowerCase())
      : undefined;
    if (unitWord && mapped) {
      unit = mapped;
      rest = rest.slice(unitWord[0].length);
    }
  }
  return {
    name: rest.replace(/^of\s+/iu, "").trim(),
    quantity: quantity > 0 ? quantity : 1,
    unit,
  };
}

const tokens = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export type LineMatch =
  | { readonly kind: "matched"; readonly item: CatalogItem }
  | { readonly kind: "ambiguous"; readonly items: readonly CatalogItem[] }
  | { readonly kind: "unavailable"; readonly item: CatalogItem }
  | { readonly kind: "none" };

export function matchLine(
  line: ReadLine,
  items: readonly CatalogItem[]
): LineMatch {
  const wanted = tokens(line.name).map((token) => token.replace(/s$/u, ""));
  if (wanted.length === 0) return { kind: "none" };
  const scored = items
    .map((item) => {
      const have = tokens(item.name).map((token) => token.replace(/s$/u, ""));
      const all = wanted.every((token) => have.includes(token));
      // The last word names the thing: "milk chocolate" is chocolate, "lite milk" is milk.
      const head = have.at(-1) === wanted.at(-1);
      return { item, all, head, extra: have.length - wanted.length };
    })
    .filter((entry) => entry.all)
    .toSorted((a, b) => Number(b.head) - Number(a.head) || a.extra - b.extra);
  const first = scored[0];
  if (!first) return { kind: "none" };
  const plainest = scored
    .filter((entry) => entry.head === first.head && entry.extra === first.extra)
    .map((entry) => entry.item);
  const inStock = plainest.filter((item) => item.available);
  if (inStock.length === 0) return { kind: "unavailable", item: first.item };
  const prices = new Set(
    inStock.map(
      (item) => `${item.price.currency}${String(item.price.amountMinor)}`
    )
  );
  const [only] = inStock;
  if (only && prices.size === 1) return { kind: "matched", item: only };
  return { kind: "ambiguous", items: inStock.slice(0, 4) };
}
