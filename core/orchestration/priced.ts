/**
 * A priced ask's options, each priced for its dates or said in one line (decision STY3). A hotel
 * ask named two hotels by link and asked which to book for two nights in early March: the browser searched the dates and nothing priced reached the answer, and nothing
 * said so. The worker was told to put each option it could not price in `could_not_check`, which is
 * a model's choice and, where it did, one gap said at most. Now our code writes it: where the job
 * searched a stay for dates (the hotel search's own dates, as `manage_browsers` recorded them) or a
 * search route kept priced options for it, each option the answer weighs is priced by a finding that
 * stood or by a price our code kept off a listing, or gets one line that it could not be priced and
 * why. The why is ours: nothing we read without signing in or booking showed one for that option.
 * A price is tied to its option and its dates by code alone (STY10, the cold check): a name the
 * listing gives the option as its own, the dates the listing kept or the job's one search's. Pure.
 */
import { z } from "zod";
import { hostOfAddress, siteOf } from "../browser/domains";
import { figuresIn } from "../compute/amounts";
import { priceText } from "../turn/disclosure";
import type { PriceBasis } from "../ports/booking/offers";
import { keptOptionsSchema } from "./report";
import { carriedByLink, carriedByTheirLink, theirLinks } from "./pick";
import type { SettledLead } from "./pick";
import type {
  EvidenceItem,
  KeptOptions,
  WorkerClaim,
  WorkerReport,
} from "./report";

/** The source a hotel search's own dates are recorded under, by `manage_browsers`. */
export const staySearchSource = "hotel_search";

/** A stay's dates, as the hotel search was asked for them: YYYY-MM-DD each. */
export interface StayDates {
  readonly checkIn: string;
  readonly checkOut: string;
}

/** What `manage_browsers` records of a hotel search it opened, as the evidence's text. */
export function staySearchEvidence(search: {
  readonly place: string;
  readonly checkIn: string;
  readonly checkOut: string;
  readonly adults: number;
}) {
  return JSON.stringify({
    search: "stay",
    place: search.place,
    checkIn: search.checkIn,
    checkOut: search.checkOut,
    adults: search.adults,
  });
}

const isoDay = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * The dates of the job's first hotel search our code recorded, else of the first stay a listing
 * showed with both its days, as code kept it off the page (`read-options.ts`); or none.
 */
export function datesOfSearch(
  evidence: readonly EvidenceItem[]
): StayDates | undefined {
  const searched = searchedDates(evidence);
  return searched.length > 0
    ? onlyOne(searched)
    : onlyOne(
        keptOffers(evidence).flatMap(({ vertical, offer }) => {
          const own = vertical === "stay" ? ownStay(offer) : undefined;
          return own === undefined ? [] : [own];
        })
      );
}

/** The one set of dates these all are, or none where they are not all one (STY10). */
function onlyOne(all: readonly StayDates[]): StayDates | undefined {
  const [first] = all;
  return first !== undefined && all.every((dates) => sameDates(dates, first))
    ? first
    : undefined;
}

function sameDates(a: StayDates, b: StayDates) {
  return a.checkIn === b.checkIn && a.checkOut === b.checkOut;
}

/** A kept stay's own days, as code kept them off its listing, where both are whole and in order. */
function ownStay(offer: KeptOffer): StayDates | undefined {
  const checkIn = offer.startsAt?.slice(0, 10);
  const checkOut = offer.endsAt?.slice(0, 10);
  return checkIn !== undefined &&
    checkOut !== undefined &&
    isoDay.test(checkIn) &&
    isoDay.test(checkOut) &&
    checkOut > checkIn
    ? { checkIn, checkOut }
    : undefined;
}

/** What `staySearchEvidence` writes, read back: its dates only. */
const staySearchRead = z.object({
  search: z.literal("stay"),
  checkIn: z.string().regex(isoDay),
  checkOut: z.string().regex(isoDay),
});

/** Every hotel search's dates our code recorded on this job, in order. */
function searchedDates(
  evidence: readonly EvidenceItem[]
): readonly StayDates[] {
  return evidence.flatMap((item) => {
    if (item.source !== staySearchSource) return [];
    try {
      const read = staySearchRead.safeParse(JSON.parse(item.text));
      return read.success
        ? [{ checkIn: read.data.checkIn, checkOut: read.data.checkOut }]
        : [];
    } catch {
      // Not one of ours.
      return [];
    }
  });
}

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function partsOf(day: string) {
  const [year = "", month = "", date = ""] = day.split("-");
  return {
    year,
    month: months[Number(month) - 1] ?? "",
    date: String(Number(date)),
  };
}

/** "15 January 2027": one day, as a flight leaves on it. */
function dayInWords(day: string) {
  const { date, month, year } = partsOf(day);
  return `${date} ${month} ${year}`;
}

/** "15 to 17 January 2027", "30 January to 1 February 2027", "30 December 2026 to 2 January 2027". */
function datesInWords(dates: StayDates) {
  const from = partsOf(dates.checkIn);
  const to = partsOf(dates.checkOut);
  const end = `${to.date} ${to.month} ${to.year}`;
  if (from.year !== to.year) {
    return `${from.date} ${from.month} ${from.year} to ${end}`;
  }
  if (from.month !== to.month) return `${from.date} ${from.month} to ${end}`;
  return `${from.date} to ${end}`;
}

type KeptOffer = KeptOptions["offers"][number];

/**
 * The kinds of option a search route prices for a person to choose between (STY3, STY10): a stay,
 * a flight, a product. A table, a place, a ride or an event kept off a listing owes no price line:
 * "I couldn't get a price for" a restaurant was said of every table search's options.
 */
const pricedKinds: ReadonlySet<KeptOptions["vertical"]> = new Set([
  "stay",
  "flight",
  "product",
]);

/** A kept offer with its kind and the address of the listing it was kept off. */
interface ListedOffer {
  readonly vertical: KeptOptions["vertical"];
  readonly offer: KeptOffer;
  readonly listedAt?: string | undefined;
}

/** Every option of a priced kind our code kept off a search route's listing on this job. */
function keptOffers(evidence: readonly EvidenceItem[]): readonly ListedOffer[] {
  return evidence.flatMap((item) => {
    if (item.kind !== "options") return [];
    try {
      const kept: KeptOptions = keptOptionsSchema.parse(JSON.parse(item.text));
      return pricedKinds.has(kept.vertical)
        ? kept.offers.map((offer) => ({
            vertical: kept.vertical,
            offer,
            listedAt: item.url,
          }))
        : [];
    } catch {
      return [];
    }
  });
}

/** A finding that states an amount of money. */
function statesMoney(text: string) {
  return figuresIn([text]).some((figure) => figure.kind === "money");
}

/**
 * Where a kept offer was listed, by its site: the address code kept for it, else the listing's own
 * page; its seller's name only where code kept neither, which a listing it read never is.
 */
function siteOfOffer(offer: KeptOffer, listedAt: string | undefined) {
  const host = [offer.link, listedAt]
    .map((address) =>
      address === undefined ? undefined : hostOfAddress(address)
    )
    .find((found) => found !== undefined);
  return host === undefined ? offer.supplier : siteOf(host);
}

/**
 * The price a kept offer carries: its amount as code kept it, then what it is for in the page's own
 * words where code kept those beside it ("a night, taxes included"), as its card shows it
 * (`core/commerce/options.ts`). The words are what it covers, never the amount: said alone they
 * dropped the figure (the STY cold check: "Kai: per night for 4 to 6 March 2027").
 */
function priceOfOffer(offer: KeptOffer) {
  if (offer.price === undefined) return undefined;
  const amount = priceText(offer.price);
  const covers = offer.priceBasis?.shown.trim() ?? "";
  return covers === "" ? amount : `${amount} ${covers}`;
}

/** A name as one identity: one case, "&" as "and", letters and digits alone, no leading "the". */
function identityOfName(name: string) {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("&", " and ")
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^the /u, "");
}

/** A name and its name before a qualifier ("Lagoon Cove Resort" of "Lagoon Cove Resort, Goa"). */
function formsOfName(name: string) {
  const head = name.split(/\s+[-–—|·]\s+|,\s+|\s*\(/u)[0] ?? name;
  return [...new Set([name, head].map(identityOfName))].filter(
    (form) => form !== ""
  );
}

/** Whether `long` holds `short` whole, word for word, with two words to it at least. */
function holdsWhole(long: string, short: string) {
  return short.split(" ").length >= 2 && ` ${long} `.includes(` ${short} `);
}

/**
 * The one kept offer that is this option, by code (STY10): its name, or its name before a qualifier,
 * the same as the option's; else the one offer whose name holds the option's whole or is held whole
 * in it, two words at least. Two that are it at two prices, or none, is none: "Taj" is never
 * "Taj Fort Aguada", and one room's price is never said as another's.
 */
function offerOfOption(option: string, offers: readonly ListedOffer[]) {
  const own = formsOfName(option);
  const priced = offers.filter(({ offer }) => offer.price !== undefined);
  const same = priced.filter(({ offer }) =>
    formsOfName(offer.title).some((form) => own.includes(form))
  );
  const held =
    same.length > 0
      ? same
      : priced.filter(({ offer }) =>
          formsOfName(offer.title).some((form) =>
            own.some((mine) => holdsWhole(form, mine) || holdsWhole(mine, form))
          )
        );
  const [first] = held;
  if (first === undefined) return undefined;
  const shown = priceOfOffer(first.offer);
  return held.every(({ offer }) => priceOfOffer(offer) === shown)
    ? first
    : undefined;
}

function filled(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** A price our code kept off a listing for an option, as a pick on prices compares it (STY24). */
export interface ListedPrice {
  readonly amountMinor: number;
  readonly currency: string;
  /** The amount as the price line says it: "₹32,560.00". */
  readonly shown: string;
  /**
   * Where two prices must agree to be weighed one against the other: the kind of option, the site
   * whose listing showed it and the dates it was kept for.
   */
  readonly listed: string;
  /**
   * What it covers as kept, which `sameBasis` weighs as the card's cheapest does (`extremesOf`,
   * SXS2-P3b-2): a night's price is never weighed against a stay's. None where the page said none.
   */
  readonly priceBasis: PriceBasis | undefined;
}

/**
 * The price our code kept off a listing for an option (`offerOfOption`), for the dates it was kept
 * for (`whenOf`), as a pick on prices weighs it (decision STY24); undefined where none was kept or
 * its dates are not certain.
 */
export function listedPrices(evidence: readonly EvidenceItem[]) {
  const dates = datesOfSearch(evidence);
  const offers = keptOffers(evidence);
  return (option: string): ListedPrice | undefined => {
    const kept = offerOfOption(option, offers);
    const price = kept?.offer.price;
    if (kept === undefined || price === undefined) return undefined;
    const when = whenOf(kept, dates);
    if (when === undefined) return undefined;
    return {
      amountMinor: price.amountMinor,
      currency: price.currency,
      shown: priceText(price),
      listed: [
        kept.vertical,
        siteOfOffer(kept.offer, kept.listedAt),
        when,
      ].join("|"),
      priceBasis: kept.offer.priceBasis,
    };
  };
}

/** Whether the job searched a stay for dates or kept options off a listing: a priced ask (STY3). */
export function pricedBySearch(evidence: readonly EvidenceItem[]) {
  return searchedDates(evidence).length > 0 || keptOffers(evidence).length > 0;
}

/**
 * The lines our code owes a priced ask: for each option the answer weighs, the price our code kept
 * off a search route's listing for that very option (`offerOfOption`), with the dates it was kept
 * for and what it covers (STY10); else nothing where a finding that stood names it with an amount of
 * money; else one line that it could not be priced for those dates. None unless the job searched a
 * stay for dates or kept a stay, flight or product off a listing, and none for one option alone:
 * only a choice between options owes each its price.
 */
export function priceLines(input: {
  /** The options the answer weighs, as code settled them. */
  readonly options: readonly string[];
  /** The findings that stood. */
  readonly kept: readonly WorkerClaim[];
  readonly evidence: readonly EvidenceItem[];
  /** Whether a text names this option, as the caller reads names. */
  readonly names: (option: string, text: string) => boolean;
  readonly words: {
    /** `{{option}}`, `{{when}}`: one option that could not be priced. */
    readonly priceNotFound: string;
    /** `{{option}}`, `{{price}}`, `{{when}}`, `{{site}}`: a price code kept off a listing. */
    readonly pricedAs: string;
    /**
     * The same, for a stay whose listing's price came with no words of what it covers (STY24): said
     * plainly once, on its line, that a night's price or the stay's is not known. Left out, `pricedAs`.
     */
    readonly pricedAsUncovered?: string | undefined;
  };
}): readonly string[] {
  const options = [...new Set(input.options)];
  if (options.length < 2) return [];
  if (!pricedBySearch(input.evidence)) return [];
  const dates = datesOfSearch(input.evidence);
  const offers = keptOffers(input.evidence);
  const when = dates === undefined ? "" : ` for ${datesInWords(dates)}`;
  const unpriced: string[] = [];
  const priced: string[] = [];
  for (const option of options) {
    // A price code kept off a listing for this very option, said for the dates it was kept for.
    const kept = offerOfOption(option, offers);
    const price = kept === undefined ? undefined : priceOfOffer(kept.offer);
    const said = kept === undefined ? undefined : whenOf(kept, dates);
    if (kept !== undefined && price !== undefined && said !== undefined) {
      const uncovered =
        kept.vertical === "stay" &&
        (kept.offer.priceBasis?.shown.trim() ?? "") === "" &&
        input.words.pricedAsUncovered !== undefined;
      priced.push(
        filled(
          uncovered
            ? (input.words.pricedAsUncovered ?? "")
            : input.words.pricedAs,
          {
            option,
            price,
            when: said,
            site: siteOfOffer(kept.offer, kept.listedAt),
          }
        )
      );
      continue;
    }
    const stated = input.kept.some(
      ({ text }) => input.names(option, text) && statesMoney(text)
    );
    if (stated) continue;
    unpriced.push(filled(input.words.priceNotFound, { option, when }));
  }
  return [...unpriced, ...priced];
}

/**
 * The dates a kept offer's price is said for (STY10): a stay's own days where code kept them, and
 * the job's one search's where it kept none; a flight's own day; nothing for a product. A stay whose
 * own days are not the days the job searched is said for neither (undefined): which dates its price
 * is for is then not known for certain, and a price is never said for other dates than its own.
 */
function whenOf(
  kept: ListedOffer,
  searched: StayDates | undefined
): string | undefined {
  if (kept.vertical === "stay") {
    const own = ownStay(kept.offer);
    if (
      own !== undefined &&
      searched !== undefined &&
      !sameDates(own, searched)
    ) {
      return undefined;
    }
    const dates = own ?? searched;
    return dates === undefined ? "" : ` for ${datesInWords(dates)}`;
  }
  if (kept.vertical === "flight") {
    const day = kept.offer.startsAt?.slice(0, 10);
    return day !== undefined && isoDay.test(day)
      ? ` for ${dayInWords(day)}`
      : "";
  }
  return "";
}

/**
 * The options an answer weighs, as our code settled them, each once: the pick, every ranked option
 * and the one to skip, and the table's rows; and, where the pick could not be named, the options the
 * worker compared, ranked or picked that a finding which stood names, so a name nothing read gives
 * is never said (STY3), or that a link they typed carries, so the name is theirs (STY17). Where the
 * lead weighs a pick and they gave the options by link, each link no option is yet tied to is an
 * option too, named by its site (STY17): a hotel ask named two hotels by link and got no price
 * line for either, as no finding about one of them stood.
 */
export function optionsWeighed(
  lead: SettledLead | undefined,
  report: WorkerReport,
  /** Whether a finding that stood names this option. */
  named: (option: string) => boolean,
  /** Their own words, where the options they gave by link are read. */
  request = ""
): readonly string[] {
  const pick = lead?.pick;
  const settled = [
    ...(pick === undefined || pick === "unsettled" ? [] : [pick.choice]),
    ...(lead?.ranking?.items ?? []).flatMap(({ option }) =>
      option === undefined ? [] : [option]
    ),
    ...(lead?.ranking?.skip === undefined ? [] : [lead.ranking.skip.option]),
    ...(lead?.table?.rows ?? []).flatMap(([name]) =>
      name === undefined || name === "" ? [] : [name]
    ),
  ];
  const given = [
    ...(report.compared?.rows ?? []).flatMap(({ cells: [name] }) =>
      name === undefined ? [] : [name]
    ),
    ...(report.ranking?.items ?? []).flatMap(({ option }) =>
      option === undefined ? [] : [option]
    ),
    ...(report.ranking?.skip === undefined ? [] : [report.ranking.skip.option]),
    ...(report.pick === undefined ? [] : [report.pick.choice]),
  ].filter((option) => named(option) || carriedByTheirLink(option, request));
  const seen = new Set<string>();
  const weighed = [...settled, ...given].filter((option) => {
    const key = option.toLowerCase().replaceAll(/\s+/gu, " ").trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // The options they gave by link, where the lead weighs a pick: one no name is tied to is said
  // by its site, never left out (STY17).
  const links = pick === undefined ? [] : theirLinks(request);
  if (links.length < 2) return weighed;
  const untied = links
    .filter(
      ({ link }) => !weighed.some((option) => carriedByLink(option, link))
    )
    .map(({ site }) => site);
  return [...weighed, ...untied.filter((site) => !seen.has(site))];
}

/**
 * A lead with the options it weighs (STY4) and its price lines (STY3): unchanged where it weighs
 * fewer than two, and made where there was none only to carry price lines.
 */
export function withWeighed(
  lead: SettledLead | undefined,
  weighed: {
    readonly options: readonly string[];
    readonly prices: readonly string[];
  }
): SettledLead | undefined {
  // Options alone make no lead: a job whose answer leads with nothing still leads with nothing.
  if (
    weighed.options.length < 2 ||
    (lead === undefined && weighed.prices.length === 0)
  ) {
    return lead;
  }
  return {
    ...lead,
    options: weighed.options,
    prices: weighed.prices.length === 0 ? undefined : weighed.prices,
  };
}
