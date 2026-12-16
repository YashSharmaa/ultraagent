/**
 * Stores that would not be read on a job (decision SH4): one that answered 429, or was being left
 * alone because it had a moment ago, one that turned the reader away (401, 403, 451 or a challenge
 * page) and our real browser after it (SXSY3-1), and one whose page stood behind a check only a
 * person can pass, which nothing here answers (`check`, SXSY3-1). No reader works round any of them
 * (decision 14, SH2 as SXSY3-1 amends it). The person is told plainly, with the store's link, so
 * they can look themselves: every store they named, and two more at most (SXSY3-4). Code writes
 * the record and the words; a model writes neither. Pure.
 */
import { z } from "zod";
import { carriesStandIn } from "../browser/stand-ins";
import type { EvidenceItem } from "../orchestration/report";
import { readSiteOf } from "../research/read-set";

export type StoreRefusal = "rate_limited" | "turned_away" | "check";

const refusalSchema = z.object({
  site: z.string().min(1).max(120),
  why: z.enum(["rate_limited", "turned_away", "check"]),
});

export interface RefusedStore {
  /** The store, as one registrant: "babyhug.in". */
  readonly site: string;
  readonly why: StoreRefusal;
  /** Where they can look themselves: the page asked for, with no query or fragment. */
  readonly link: string;
}

/**
 * The link said beside a refused store: the page's own address without its query or fragment,
 * which can carry a session or a search, and never one that carries a stand-in.
 */
export function storeLinkOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    const link = `${parsed.origin}${parsed.pathname}`;
    return carriesStandIn(link) ? undefined : link;
  } catch {
    return undefined;
  }
}

/** What a refused read is written down as: the store and why, never the page's words. */
export function refusalRecord(url: string, why: StoreRefusal) {
  const link = storeLinkOf(url);
  if (link === undefined) return undefined;
  return {
    url: link,
    text: JSON.stringify({ site: readSiteOf(new URL(link).hostname), why }),
  };
}

/**
 * Each store a job could not read, once, with the first page it was asked for. A store it read
 * after all, such as one whose limit had passed by its next read, is not one: what it found there
 * is on the card.
 */
export function refusedStoresOf(
  evidence: readonly EvidenceItem[]
): readonly RefusedStore[] {
  const readSites = new Set(
    evidence.flatMap((item) => {
      if (item.kind !== "page" || item.source !== "web_fetch") return [];
      const link = item.url === undefined ? undefined : storeLinkOf(item.url);
      return link === undefined ? [] : [readSiteOf(new URL(link).hostname)];
    })
  );
  const found = new Map<string, RefusedStore>();
  for (const item of evidence) {
    if (item.kind !== "refused" || item.url === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(item.text);
    } catch {
      continue;
    }
    const record = refusalSchema.safeParse(parsed).data;
    const link = storeLinkOf(item.url);
    if (!record || link === undefined) continue;
    if (found.has(record.site) || readSites.has(record.site)) continue;
    found.set(record.site, { site: record.site, why: record.why, link });
  }
  return [...found.values()];
}

export interface RefusedStoreCopy {
  readonly storeRateLimited: string;
  readonly storeTurnedAway: string;
  readonly storeCheck: string;
}

/**
 * The most stores said that they did not name: the rest are a detail nobody needs in a text. A
 * store they named is always said (SXSY3-4): run 12's answer had room for two and they had named
 * three.
 */
const mostRefusedSaid = 2;

/** One plain line a store, in fixed words, with its link: those they named first. */
export function refusedStoreLines(
  copy: RefusedStoreCopy,
  stores: readonly RefusedStore[],
  fill: (template: string, values: Readonly<Record<string, string>>) => string,
  named: ReadonlySet<string> = new Set()
): readonly string[] {
  const theirs = stores.filter(({ site }) => named.has(site));
  const others = stores
    .filter(({ site }) => !named.has(site))
    .slice(0, mostRefusedSaid);
  return [...theirs, ...others].map((store) =>
    fill(
      store.why === "rate_limited"
        ? copy.storeRateLimited
        : store.why === "check"
          ? copy.storeCheck
          : copy.storeTurnedAway,
      { store: store.site, link: store.link }
    )
  );
}
