/**
 * "The usual" for groceries (round 2b, builder GR, decision GRQ5). Food's `theUsual` repeats one
 * identical cart; a weekly shop is never identical, so the grocery usual is the items bought in
 * most recent shops, each at its typical quantity, merged with a list the person saved in memory.
 *
 * - A saved list always wins: what they said is their usual is their usual.
 * - From history, an item counts when it is in at least `minShare` of the last `lastShops`
 *   delivered or completed grocery orders, at the median quantity it was bought in.
 * - Items they took off the usual stay off.
 * Pure: the records come from the order store, the saved list from memory.
 */
import type { OrderRecord } from "../bookings/orders";

export interface UsualLine {
  readonly name: string;
  readonly quantity: number;
  /** The provider's item id, where it came from one store's history. */
  readonly itemId?: string | undefined;
  /** How it got on the list. */
  readonly from: "saved" | "history";
  /** In how many of the shops looked at, for "you get this most weeks". */
  readonly times?: number | undefined;
}

export interface UsualOptions {
  readonly lastShops?: number | undefined;
  readonly minShare?: number | undefined;
  readonly provider?: string | undefined;
  /** What they said is their usual, kept in memory. */
  readonly saved?:
    | readonly {
        readonly name: string;
        readonly quantity?: number | undefined;
      }[]
    | undefined;
  /** Names they took off the usual. */
  readonly dropped?: readonly string[] | undefined;
}

const key = (name: string) =>
  name.toLowerCase().normalize("NFKC").replace(/\s+/gu, " ").trim();

function median(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2
      ? (sorted[mid] ?? 1)
      : ((sorted[mid - 1] ?? 1) + (sorted[mid] ?? 1)) / 2;
  return Math.max(1, Math.round(value));
}

export function groceryUsual(
  records: readonly OrderRecord[],
  options: UsualOptions = {}
): UsualLine[] {
  const lastShops = options.lastShops ?? 6;
  const minShare = options.minShare ?? 0.5;
  const dropped = new Set((options.dropped ?? []).map(key));
  const shops = records
    .filter(
      (record) =>
        record.vertical === "grocery" &&
        (record.status === "delivered" || record.status === "completed") &&
        (!options.provider || record.provider === options.provider)
    )
    .toSorted((a, b) => b.createdAt - a.createdAt)
    .slice(0, lastShops);
  const seen = new Map<
    string,
    { name: string; itemId: string; quantities: number[] }
  >();
  for (const shop of shops) {
    const once = new Set<string>();
    for (const line of shop.quote.lines) {
      const name = key(line.name);
      if (once.has(name)) continue;
      once.add(name);
      const entry = seen.get(name) ?? {
        name: line.name,
        itemId: line.itemId,
        quantities: [],
      };
      entry.quantities.push(line.quantity);
      seen.set(name, entry);
    }
  }
  const out: UsualLine[] = [];
  const onList = new Set<string>();
  for (const line of options.saved ?? []) {
    const name = key(line.name);
    if (dropped.has(name) || onList.has(name)) continue;
    onList.add(name);
    out.push({ name: line.name, quantity: line.quantity ?? 1, from: "saved" });
  }
  const needed = Math.max(1, Math.ceil(shops.length * minShare));
  const fromHistory = [...seen.entries()]
    .filter(
      ([name, entry]) =>
        !dropped.has(name) &&
        !onList.has(name) &&
        entry.quantities.length >= needed
    )
    .toSorted(
      (a, b) =>
        b[1].quantities.length - a[1].quantities.length ||
        a[0].localeCompare(b[0])
    );
  for (const [, entry] of fromHistory) {
    out.push({
      name: entry.name,
      quantity: median(entry.quantities),
      itemId: entry.itemId,
      from: "history",
      times: entry.quantities.length,
    });
  }
  return out;
}
