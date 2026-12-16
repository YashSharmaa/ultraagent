/**
 * Splitting a list across stores when one lacks items (round 2b, builder GR, decision GRQ6).
 *
 * Given what each store has for each list line, it chooses the fewest stores that cover the most
 * lines, then the cheapest, counting each store's delivery fee and any small-order shortfall
 * below its minimum. With up to eight stores every combination is weighed; above that the stores
 * are added greedily. A line no store has is named, never dropped quietly. Each line goes to the
 * cheapest store in the chosen set that has it. Pure.
 */
import type { Money } from "../ports/booking/offers";

export interface StoreOffer {
  readonly provider: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly currency: string;
  readonly deliveryFeeMinor: number;
  /** Below it, the store charges the shortfall or refuses. */
  readonly minimumOrderMinor?: number | undefined;
  /** By list line index: the item it would send and its price for the line's quantity. */
  readonly lines: Readonly<
    Record<
      number,
      {
        readonly itemId: string;
        readonly name: string;
        readonly priceMinor: number;
      }
    >
  >;
}

export interface SplitPart {
  readonly provider: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly lines: readonly {
    readonly index: number;
    readonly itemId: string;
    readonly name: string;
    readonly priceMinor: number;
  }[];
  readonly itemsMinor: number;
  readonly deliveryFeeMinor: number;
  readonly shortfallMinor: number;
}

export interface SplitPlan {
  readonly parts: readonly SplitPart[];
  /** List line indexes no store has. */
  readonly missing: readonly number[];
  readonly total: Money | null;
}

const exhaustiveUpTo = 8;

function plan(
  stores: readonly StoreOffer[],
  lineCount: number
): SplitPlan & { cost: number } {
  const parts = new Map<
    string,
    { offer: StoreOffer; lines: SplitPart["lines"][number][] }
  >();
  const missing: number[] = [];
  for (let index = 0; index < lineCount; index += 1) {
    let best:
      | { offer: StoreOffer; priceMinor: number; itemId: string; name: string }
      | undefined;
    for (const offer of stores) {
      const line = offer.lines[index];
      if (line && (!best || line.priceMinor < best.priceMinor))
        best = { offer, ...line };
    }
    if (!best) {
      missing.push(index);
      continue;
    }
    const part = parts.get(best.offer.storeId) ?? {
      offer: best.offer,
      lines: [],
    };
    part.lines.push({
      index,
      itemId: best.itemId,
      name: best.name,
      priceMinor: best.priceMinor,
    });
    parts.set(best.offer.storeId, part);
  }
  const built: SplitPart[] = [...parts.values()].map(({ offer, lines }) => {
    const itemsMinor = lines.reduce(
      (total, line) => total + line.priceMinor,
      0
    );
    return {
      provider: offer.provider,
      storeId: offer.storeId,
      storeName: offer.storeName,
      lines,
      itemsMinor,
      deliveryFeeMinor: offer.deliveryFeeMinor,
      shortfallMinor: Math.max(0, (offer.minimumOrderMinor ?? 0) - itemsMinor),
    };
  });
  const cost = built.reduce(
    (total, part) =>
      total + part.itemsMinor + part.deliveryFeeMinor + part.shortfallMinor,
    0
  );
  const currency = stores[0]?.currency;
  return {
    parts: built,
    missing,
    total: currency && built.length ? { amountMinor: cost, currency } : null,
    cost,
  };
}

function better(a: ReturnType<typeof plan>, b: ReturnType<typeof plan>) {
  if (a.missing.length !== b.missing.length)
    return a.missing.length < b.missing.length;
  if (a.parts.length !== b.parts.length) return a.parts.length < b.parts.length;
  return a.cost < b.cost;
}

/** The best split of `lineCount` list lines over these stores. Stores in another currency are left out. */
export function splitList(
  offers: readonly StoreOffer[],
  lineCount: number
): SplitPlan {
  const currency = offers[0]?.currency;
  const stores = offers.filter((offer) => offer.currency === currency);
  if (stores.length === 0) {
    return {
      parts: [],
      missing: Array.from({ length: lineCount }, (_, index) => index),
      total: null,
    };
  }
  let best = plan([], lineCount);
  if (stores.length <= exhaustiveUpTo) {
    for (let mask = 1; mask < 1 << stores.length; mask += 1) {
      const chosen = stores.filter((_, index) => mask & (1 << index));
      const candidate = plan(chosen, lineCount);
      if (better(candidate, best)) best = candidate;
    }
  } else {
    const chosen: StoreOffer[] = [];
    for (;;) {
      let step:
        | { offer: StoreOffer; result: ReturnType<typeof plan> }
        | undefined;
      for (const offer of stores) {
        if (chosen.includes(offer)) continue;
        const result = plan([...chosen, offer], lineCount);
        if (
          result.missing.length < best.missing.length &&
          (!step || better(result, step.result))
        ) {
          step = { offer, result };
        }
      }
      if (!step) break;
      chosen.push(step.offer);
      best = step.result;
    }
  }
  return { parts: best.parts, missing: best.missing, total: best.total };
}
