/**
 * The stores a person named in their ask (decisions SXSY3-1, SXSY3-4 and SXSY3-9). A store they
 * named is one a job may still read in a real browser when the plain reader is turned away from it,
 * and each is said in the answer in one line whatever came of it, so a store they asked about never
 * goes unmentioned: acceptance run 12 asked for Amazon India, Flipkart and Croma, and the
 * answer named two refusals and never Amazon.
 *
 * Only a shop is one (SXSY3-9): a site of a store on the known list (`stores`) or of a shop below,
 * whose own name their words spell ("Croma" for croma.com, "Reliance Digital" for
 * reliancedigital.in) or whose address they typed. A site whose name is only a word of theirs is
 * none: step y3's cold check found run 12's own words naming sony.co.in, headphones.com, india.com
 * and stock.com from its search's listings, and a research ask naming granola.ai, slack.com and
 * google.com, a pasted news page and "what does Reddit say". A site on neither list never is,
 * whatever they wrote: it fails closed. Read by code from their own words and the job's own record,
 * never from a model's. Pure.
 */
import { readSiteOf } from "../research/read-set";
import { stores } from "./after-sale/stores";

/** A store's name shorter than this is too easily a word of theirs that is no store. */
const shortestName = 4;

/**
 * Store names that are everyday words too ("my target is ₹20,000", "the best buy for me",
 * "training for a decathlon"): named only where they wrote the name with a capital.
 */
const everydayNames: ReadonlySet<string> = new Set([
  "bestbuy",
  "decathlon",
  "target",
]);

/**
 * The shops a person may name beyond the known list of `stores`, by the country each sells in,
 * checked by hand on 2026-11-27: each a registrable site whose first label is the shop's own name
 * run together ("reliancedigital.in" for Reliance Digital). Only a shop whose name means the shop:
 * a maker's own store is the product's name as often as a shop's ("Sony" in "Sony WH-1000XM5"), so
 * none is here. A shop missing here is never a store they named: on a shopping job its page is still
 * read in our own browser, never on the hosted one, and a refusal there is said as any refused
 * store's is (SH4).
 */
const moreShops = {
  IN: [
    "croma.com",
    "reliancedigital.in",
    "vijaysales.com",
    "tatacliq.com",
    "nykaa.com",
    "ajio.com",
    "snapdeal.com",
    "jiomart.com",
    "bigbasket.com",
    "firstcry.com",
    "pepperfry.com",
    "lenskart.com",
    "decathlon.in",
  ],
  AU: [
    "harveynorman.com.au",
    "thegoodguys.com.au",
    "bigw.com.au",
    "officeworks.com.au",
    "bunnings.com.au",
  ],
  US: ["costco.com", "homedepot.com", "lowes.com", "newegg.com"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Two-letter endings that are sold to anyone and say nothing of a country. */
const vanityEndings: ReadonlySet<string> = new Set([
  "ai",
  "cc",
  "co",
  "fm",
  "gg",
  "io",
  "ly",
  "me",
  "to",
  "tv",
  "ws",
]);

/** A country's words, as their ask names one beside a store ("Amazon India"). */
const countryWords: ReadonlyMap<string, string> = new Map([
  ["india", "IN"],
  ["australia", "AU"],
  ["us", "US"],
  ["usa", "US"],
  ["america", "US"],
]);

/** The site a host or an address belongs to: "www.croma.com" and its pages are "croma.com". */
function siteOfAny(raw: string) {
  const host = URL.canParse(raw) ? new URL(raw).hostname : raw;
  return readSiteOf(host);
}

/** A store's own name as their words would spell it: its site's first label, "flipkart". */
export function storeLabelOf(site: string) {
  return siteOfAny(site).split(".")[0] ?? "";
}

interface Shop {
  /** Its own name as their words would spell it, its sites' first label: "reliancedigital". */
  readonly name: string;
  /** Its site in each country it sells in, by the country's code: "IN" to "amazon.in". */
  readonly sites: ReadonlyMap<string, string>;
}

/**
 * Every shop a person may name, by its own name: the known list's, then the ones above. Made for
 * each reading, so nothing is held between calls: it is 35 sites.
 */
function knownShops(): ReadonlyMap<string, Shop> {
  const byName = new Map<string, Map<string, string>>();
  const add = (country: string, site: string) => {
    const name = storeLabelOf(site);
    const sites = byName.get(name) ?? new Map<string, string>();
    if (!sites.has(country)) sites.set(country, site);
    byName.set(name, sites);
  };
  for (const store of stores) {
    for (const [country, site] of Object.entries(store.sites)) {
      add(country, site);
    }
  }
  for (const [country, sites] of Object.entries(moreShops)) {
    for (const site of sites) add(country, site);
  }
  return new Map(
    [...byName].map(([name, sites]): [string, Shop] => [name, { name, sites }])
  );
}

/** The shop this very site is, a site of its exactly: undefined for any other site. */
function shopOf(shops: ReadonlyMap<string, Shop>, site: string) {
  const own = siteOfAny(site);
  const shop = shops.get(storeLabelOf(own));
  return shop !== undefined && [...shop.sites.values()].includes(own)
    ? shop
    : undefined;
}

interface Word {
  readonly text: string;
  readonly capital: boolean;
}

/** Their words, each with whether it was written with a capital. */
function wordsOf(request: string): readonly Word[] {
  return [...request.matchAll(/[\p{L}\p{N}]+/gu)].map(([word]) => ({
    text: word.toLowerCase(),
    capital: /^\p{Lu}/u.test(word),
  }));
}

/** Where in their words a spelling first comes. */
interface Spelled {
  /** The place of its first word. */
  readonly at: number;
  /** The place of the word after it, which may name a country ("Amazon India"). */
  readonly after: number;
  /** Whether it was written with a capital anywhere. */
  readonly capital: boolean;
}

/**
 * Where in their words each spelling first comes, as a word or two or three run together, so
 * "Reliance Digital" spells "reliancedigital" and "JB Hi-Fi" spells "jbhifi".
 */
function spellingsOf(request: string) {
  const words = wordsOf(request);
  const found = new Map<string, Spelled>();
  for (let at = 0; at < words.length; at += 1) {
    const capital = words[at]?.capital === true;
    let joined = "";
    for (let span = 0; span < 3 && at + span < words.length; span += 1) {
      joined += words[at + span]?.text ?? "";
      const before = found.get(joined);
      if (before === undefined) {
        found.set(joined, { at, after: at + span + 1, capital });
      } else if (capital && !before.capital) {
        found.set(joined, { ...before, capital });
      }
    }
  }
  return { words, found };
}

/** Where in their words this shop's name comes, or undefined where they do not name it. */
function namedAt(spellings: ReturnType<typeof spellingsOf>, name: string) {
  if (name.length < shortestName) return undefined;
  const found = spellings.found.get(name);
  if (found === undefined) return undefined;
  if (everydayNames.has(name) && !found.capital) return undefined;
  return found;
}

/**
 * Whether this site is a store they named (SXSY3-9): a site of a shop above or on the known list,
 * whose own name their words spell ("Flipkart" names flipkart.com), or one of whose addresses they
 * typed (`typed`: the hosts they typed in the messages the job answers). Any other site never is.
 */
export function namesStore(
  request: string,
  site: string,
  typed: readonly string[] = []
) {
  const shop = shopOf(knownShops(), site);
  if (shop === undefined) return false;
  const own = siteOfAny(site);
  return (
    namedAt(spellingsOf(request), shop.name) !== undefined ||
    typed.some((host) => siteOfAny(host) === own)
  );
}

/**
 * Whether a site's own name is a shop's, on any address ("croma" for croma.com): the gate's own
 * check before a hosted browser opens a page (SXSY3-9), beside `namesStore`'s exact one, so the
 * page of a site that is no shop never reaches one, whatever asked for it.
 */
export function hasShopName(site: string) {
  return knownShops().has(storeLabelOf(site));
}

/**
 * The country a shop sells in, upper case, for the way out its page is read through (SXSY3-2): its
 * address's own country, else where the shops above or the known list have it, else the person's
 * own. Undefined where none of those says.
 */
export function shopCountryOf(site: string, theirs: string | undefined) {
  const own = siteOfAny(site);
  const ending = own.split(".").at(-1) ?? "";
  if (/^[a-z]{2}$/u.test(ending) && !vanityEndings.has(ending)) {
    return ending === "uk" ? "GB" : ending.toUpperCase();
  }
  for (const [country, listed] of shopOf(knownShops(), own)?.sites ?? []) {
    if (listed === own) return country;
  }
  return theirs?.toUpperCase();
}

/** The sites of some addresses, in their order, each as `siteOfAny` gives it. */
function sitesOf(addresses: readonly string[]) {
  return addresses
    .filter((address) => address.trim() !== "")
    .map((address) => siteOfAny(address));
}

/**
 * The sites of the stores they named, in the order they named them, each shop once: a shop whose
 * name their words spell, at its site for the country they named beside it ("Amazon India"), else
 * the one of its sites the job went to, else the one for their own country, else one its searches
 * listed. A shop with none of those is left out. A site is only ever the site of a shop they named:
 * no site the job went to or a search listed is one by its own name (SXSY3-9).
 */
export function namedStoresOf(input: {
  readonly request: string;
  /** The person's own country, upper case: where a shop sells for them. */
  readonly country: string | undefined;
  /** Every address the job went to, read or refused, in its record's order. */
  readonly went: readonly string[];
  /** Every address its searches listed, in order. */
  readonly listed?: readonly string[] | undefined;
}): readonly string[] {
  const spellings = spellingsOf(input.request);
  const went = sitesOf(input.went);
  const listed = sitesOf(input.listed ?? []);
  const theirs = input.country?.toUpperCase();
  const named = [...knownShops().values()].flatMap((shop) => {
    const spelled = namedAt(spellings, shop.name);
    if (spelled === undefined) return [];
    const beside = spellings.words[spelled.after]?.text;
    const country = beside === undefined ? undefined : countryWords.get(beside);
    const sites = new Set(shop.sites.values());
    const site =
      (country === undefined ? undefined : shop.sites.get(country)) ??
      went.find((one) => sites.has(one)) ??
      (theirs === undefined ? undefined : shop.sites.get(theirs)) ??
      listed.find((one) => sites.has(one));
    return site === undefined ? [] : [{ site, at: spelled.at }];
  });
  return named
    .toSorted((left, right) => left.at - right.at)
    .map(({ site }) => site);
}
