/**
 * The stores a shopping job could not use, and why, in one line (SH-13, F09), such as "…unavailable
 * for your pin, Flipkart was out of stock. Amazon, Reliance and JioMart couldn't be verified." Read
 * by code off each store job's own record when the job ends, never from a model's words: a store
 * whose last page read says it is sold out with no way to buy, one whose page says it does not
 * deliver to their PIN, and one a job set out to use and ended without reading. A store on the card
 * is never one of them, and a store said already as refusing the reader (SH4) is said there, with
 * its link. Pure.
 */
import type { z } from "zod";
import type { taskCopySchema } from "../control-plane/types";
import type { EvidenceItem } from "../orchestration/report";
import { readSiteOf } from "../research/read-set";
import { carriesStandIn } from "../browser/stand-ins";

type StoreMiss = "out_of_stock" | "no_delivery" | "unchecked";

export interface MissedStore {
  /** The store, as one registrant: "firstcry.com". */
  readonly site: string;
  readonly why: StoreMiss;
}

/** One store job as it ended: its record, and whether it failed before it handed anything back. */
export interface StoreJob {
  readonly evidence: readonly EvidenceItem[];
  readonly failed: boolean;
  /** The store it was sent to, from its assignment, when it named one. */
  readonly site?: string | undefined;
}

const soldOut =
  /(?<![\p{L}])(?:out of stock|sold out|currently unavailable|not in stock|no longer available|temporarily unavailable)(?![\p{L}])/iu;
/** A way to buy still on the page: a sold-out size beside it is no miss of the product. */
const canBuy =
  /(?<![\p{L}])(?:add to (?:cart|bag|basket)|buy (?:it )?now|in stock)(?![\p{L}])/iu;
const noDelivery =
  /(?<![\p{L}])(?:(?:not|isn't|is not|cannot be|can't be) (?:deliverable|serviceable|delivered|available for delivery)|unserviceable|(?:doesn't|does not|do not|don't|cannot|can't|we don't) (?:deliver|ship)|no delivery|delivery (?:is )?(?:not|un)available)(?![\p{L}])[^.\n]{0,60}(?<![\p{L}])(?:pin ?codes?|pincodes?|postcodes?|zip(?: codes?)?|your (?:location|area|address))(?![\p{L}])|(?<![\p{L}])(?:pin ?code|pincode|postcode|zip(?: code)?)(?![\p{L}])[^.\n]{0,40}(?<![\p{L}])(?:not (?:deliverable|serviceable)|unserviceable|is not serviced|isn't serviced)(?![\p{L}])/iu;

function siteOfUrl(url: string | undefined) {
  if (url === undefined || !URL.canParse(url)) return undefined;
  return readSiteOf(new URL(url).hostname);
}

/** What one page says about buying it there, or undefined when it says nothing against it. */
function missOnPage(text: string): Exclude<StoreMiss, "unchecked"> | undefined {
  if (carriesStandIn(text)) return undefined;
  if (noDelivery.test(text)) return "no_delivery";
  if (soldOut.test(text) && !canBuy.test(text)) return "out_of_stock";
  return undefined;
}

/**
 * Each store the jobs could not use, once, by why: what its last page read said, or a job that
 * ended failed with no page read of the store it was sent to. Stores on the card, and stores said
 * as refusing the reader, are left out.
 */
export function missedStoresOf(
  jobs: readonly StoreJob[],
  leaveOut: ReadonlySet<string>
): readonly MissedStore[] {
  const lastPage = new Map<string, string>();
  for (const job of jobs) {
    for (const item of job.evidence) {
      // A photo kept from a page is not a read of what it says (OPA2's `page_picture` with it).
      if (
        item.kind !== "page" ||
        item.source === "show_photo" ||
        item.source === "page_picture"
      ) {
        continue;
      }
      const site = siteOfUrl(item.url);
      if (site !== undefined) lastPage.set(site, item.text);
    }
  }
  const found = new Map<string, StoreMiss>();
  for (const [site, text] of lastPage) {
    if (leaveOut.has(site)) continue;
    const miss = missOnPage(text);
    if (miss !== undefined) found.set(site, miss);
  }
  for (const job of jobs) {
    if (!job.failed || job.site === undefined) continue;
    const site = readSiteOf(job.site);
    if (leaveOut.has(site) || found.has(site) || lastPage.has(site)) continue;
    found.set(site, "unchecked");
  }
  return [...found].map(([site, why]) => ({ site, why }));
}

/** The line's words, from the copy's `tasks.storesMissed*` (F09). */
type StoreMissCopy = Pick<
  z.infer<typeof taskCopySchema>,
  | "storesMissedLead"
  | "storesMissedOutOfStock"
  | "storesMissedNoDelivery"
  | "storesMissedUnchecked"
>;

function listed(items: readonly string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

/** The most stores named in the line; the card is the detail. */
const mostNamed = 4;

/**
 * One line naming the stores they named that the job never got to (SXSY3-4), in fixed words:
 * neither on the card, nor said as refusing us, nor in the line above. Undefined when there are
 * none. Run 12 asked for Amazon India, Flipkart and Croma, and Amazon was never said.
 */
export function unreachedStoresLine(
  sites: readonly string[],
  copy: Pick<z.infer<typeof taskCopySchema>, "storesNotReached">
) {
  if (sites.length === 0) return undefined;
  return copy.storesNotReached.replaceAll(
    "{{stores}}",
    listed(sites.slice(0, mostNamed))
  );
}

/**
 * The honest line of a shopping job nothing of which stood, naming the stores whose pages it read
 * (the round-2 diagnosis's y3 fold-in), in fixed words: the stores' own sites, as the lines that
 * say the rest name them. Undefined where it read none, and the line it had says that instead.
 */
export function triedStoresLine(
  sites: readonly string[],
  copy: Pick<z.infer<typeof taskCopySchema>, "honestStoresRead">
) {
  if (sites.length === 0) return undefined;
  return copy.honestStoresRead.replaceAll(
    "{{stores}}",
    listed(sites.slice(0, mostNamed))
  );
}

/**
 * One line naming each store that could not be used and why, in this order: not delivering,
 * out of stock, then not checked. Undefined when every store was used.
 */
export function missedStoresLine(
  stores: readonly MissedStore[],
  copy: StoreMissCopy
): string | undefined {
  const words: Readonly<Record<StoreMiss, string>> = {
    out_of_stock: copy.storesMissedOutOfStock,
    no_delivery: copy.storesMissedNoDelivery,
    unchecked: copy.storesMissedUnchecked,
  };
  const named = stores.slice(0, mostNamed);
  const clauses = (["no_delivery", "out_of_stock", "unchecked"] as const)
    .map((why) => {
      const sites = named
        .filter((store) => store.why === why)
        .map(({ site }) => site);
      if (sites.length === 0) return undefined;
      const many = sites.length > 1;
      return words[why]
        .replaceAll("{{stores}}", listed(sites))
        .replaceAll("{{was}}", many ? "were" : "was")
        .replaceAll("{{does}}", many ? "do" : "does");
    })
    .filter((clause) => clause !== undefined);
  if (clauses.length === 0) return undefined;
  return `${copy.storesMissedLead}${listed(clauses)}.`;
}
