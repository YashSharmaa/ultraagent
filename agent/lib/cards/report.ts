/**
 * Options a worker read off pages, kept only as far as those pages show them (decision RV3), for
 * both readers: the browser worker's `report_options` and the research worker's (decision SC1). The
 * model copies each field as the page writes it, with the reading's `evidence_id`, and code keeps
 * what that reading shows. A product also gets its own photo and its store's mark, from the page's
 * own markup (CT1, SC2), fetched on our server when the card is drawn and never sent as a link.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import {
  checkReadOptions,
  mostReadOptions,
  ratingsPerRow,
  readOptionAddedFields,
  readOptionSchemaWith,
  sameName,
  withoutRepeats,
} from "@core/browser/read-options";
import type { CheckedOptions, ReadPage } from "@core/browser/read-options";
import {
  evidenceIdOf,
  fromListing,
  keptOptionsSchema,
  listingMark,
} from "@core/orchestration/report";
import type { EvidenceItem, KeptOptions } from "@core/orchestration/report";
import { theirLinkOf } from "@core/orchestration/pick";
import type { OptionsView } from "@core/commerce/options";
import type { PageMedia } from "@core/ports/page-media";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { asUntrustedData } from "@core/safety/untrusted";
import {
  overCapInItsUnit,
  partCapsIn,
  spendCapsIn,
} from "@core/browser/spend-cap";
import { nightsBetween, partyIn } from "@core/browser/price-basis";
import controlPlane from "@config/control-plane";
import { db } from "@db";
import {
  evidenceOfTask,
  personWordsOf,
  readTask,
  workersOfTask,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { planKindsOfJob } from "@db/services/errands";
import { logFailure } from "@agent/lib/messaging/trace";
import { exitResult } from "@agent/lib/orchestration/exit";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { toolWords } from "@agent/lib/registry/define";

const reportedKinds = ["flight", "stay", "event", "place", "product"] as const;

/** Words that make a heading a caveat rather than a name for what the options are (RR7). */
const caveatWords =
  /(?<![\p{L}\p{N}])(?:needed|needs|required|requires|confirm(?:ation|ed)?|unconfirmed|unverified|verif(?:y|ied|ication)|check(?:ing)?|pending|note|caveat|warning|may|might|maybe|tbc|tbd|unknown|unclear|missing|approx(?:imate(?:ly)?)?|subject to)(?![\p{L}\p{N}])|\?/iu;

/** The registry's words for a reading's fields (`tool/report-options`), as both readers' schema. */
const optionWords = toolWords("tool/report-options");

export const reportOptionsInput = z.object({
  kind: z
    .enum(reportedKinds)
    .describe(
      "What these are. product for things sold by a store, read off the store's own pages."
    ),
  heading: z
    .string()
    .trim()
    .min(2)
    .max(120)
    // What the options are, and never a caveat: "Gurgaon PIN confirmation needed" went out as a
    // card's heading on a live cot-shopping run (decision RR7).
    .refine((heading) => !caveatWords.test(heading), {
      message:
        "The heading names what the options are, such as DEL to SYD, Fri 5 Dec, or Baby cots under ₹15,000, and never a caveat. Put anything to confirm in your claims or could_not_check.",
    })
    .describe(
      "A few words naming what the options are, such as DEL to SYD, Fri 5 Dec, or Baby cots under ₹15,000. Never a caveat or a note."
    ),
  // The fields past `core/browser/read-options.ts`'s own take their words from the registry
  // (SXS2-P3b-2): what each price is for, and when a stay ends.
  options: z
    .array(
      readOptionSchemaWith({
        priceBasis: readOptionAddedFields.priceBasis.describe(
          optionWords.parameter("options.price_basis_shown")
        ),
        endsOn: readOptionAddedFields.endsOn.describe(
          optionWords.parameter("options.ends_on")
        ),
      })
    )
    .min(1)
    .max(mostReadOptions),
});
export type ReportOptionsInput = z.infer<typeof reportOptionsInput>;

type ToolContext = Pick<SessionContext, "session"> & {
  readonly callId?: string | undefined;
};

/**
 * An option the check dropped from a reading that has an address: by its number from one, with
 * the name and price the model copied and the page it said they were on (BA-CARD-RECHECK).
 */
export interface MissedOption {
  readonly number: number;
  readonly title: string;
  readonly priceShown: string;
  readonly url: string;
}

export type KeptReading =
  | { readonly outcome: "not_a_job" }
  | {
      readonly outcome: "kept";
      readonly kept: KeptOptions;
      readonly evidenceId: string | undefined;
      readonly dropped: ReturnType<typeof checkReadOptions>["dropped"];
      /** Their own words of the job, where the links they typed are read (STY24); "" if none. */
      readonly theirWords: string;
    };

/**
 * Their caps a job's options answer to, from their own words (decisions SXS2-P3b-2, SXS2-P3b-7): every
 * cap in them for a job of its own or a part of one kind's job; for one part of a plan, only the caps
 * its own assignment names and no other part's does (or that their words put on each), and any their
 * words put on the whole. Every part's row keeps their whole message, so every cap in it was every
 * part's: "flights under ₹20,000" marked a stay over budget, and "a nightly budget of ₹9,000" a flight.
 */
async function capsOfTask(task: TaskRow) {
  if (task.parentId === null) return spendCapsIn(task.request);
  const kinds = await planKindsOfJob(db, task.rootId);
  if (kinds === undefined) return spendCapsIn(task.request);
  const parts = (await workersOfTask(db, task.rootId)).filter(
    (worker) => worker.parentId !== null
  );
  return partCapsIn(
    task.request,
    task.assignment,
    parts.map(({ assignment }) => assignment)
  );
}

/** What the job's own readings show of these options, written down for the judge. */
export async function keepReadOptions(
  context: ToolContext,
  input: ReportOptionsInput,
  /** A product's own photo and store mark, by the address of the page it was read on. */
  mediaOf?: (url: string) => Promise<PageMedia | undefined>,
  /**
   * Each option's own link, by its id, read by code off the page it was listed on (decision BR7),
   * for options that would otherwise all carry that one page's address. Undefined keeps the page.
   */
  rowLinks?: (
    offers: CheckedOptions["offers"]
  ) => Promise<ReadonlyMap<string, string>>,
  /**
   * Each dropped option's own row, read by code off the live page that reading was of, by the
   * option's number (BA-CARD-RECHECK). Undefined reads no page again.
   */
  rowsOf?: (
    missed: readonly MissedOption[]
  ) => Promise<ReadonlyMap<number, string>>
): Promise<KeptReading> {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return { outcome: "not_a_job" };
  const [evidence, task] = await Promise.all([
    evidenceOfTask(db, identity.taskId),
    Promise.resolve()
      .then(() => readTask(db, identity.taskId))
      .catch(() => undefined),
  ]);
  // Their caps, each in its own unit, from their own words (SXS2-P3b-2), and for a plan's part only
  // its own (SXS2-P3b-7). A job that cannot be read compares nothing, and no option is called over
  // a budget.
  const caps =
    task === undefined
      ? []
      : await capsOfTask(task).catch((cause: unknown) => {
          logFailure("options caps", cause);
          return [];
        });
  // What a whole is for these options, by their own words and each stay's own dates (SXS2-P3b-7).
  const party = task === undefined ? undefined : partyIn(task.request);
  const pages = new Map<string, ReadPage>(
    evidence
      .filter((item) => item.kind === "page")
      .map((item) => [item.id, { id: item.id, url: item.url, text: item.text }])
  );
  // A flight's fares may come from the job's own search listings, each held to one listing (W20).
  const options =
    input.kind === "flight"
      ? onListings(input.options, evidence, pages)
      : input.options;
  const read = await recheckedRows(
    context,
    { ...input, options },
    pages,
    checkReadOptions(input.kind, options, pages),
    rowsOf
  );
  const ownLinks =
    rowLinks === undefined
      ? undefined
      : await rowLinks(read.offers).catch(() => undefined);
  const linkedRead =
    ownLinks === undefined || ownLinks.size === 0
      ? read
      : {
          ...read,
          offers: read.offers.map((offer) => linked(offer, ownLinks)),
        };
  // The same row read twice is drawn once, so the card and its numbers never list it twice (C3).
  const checked = {
    ...linkedRead,
    offers: withoutRepeats(linkedRead.offers),
  };
  const own = ownPageKind[input.kind];
  const pictured =
    own !== undefined && mediaOf !== undefined
      ? await productPictures(checked.offers, mediaOf, own, {
          shared: sharedLinks(options, pages, checked.offers),
          rowLinked: new Set(ownLinks?.values() ?? []),
          readOn: new Set(
            options.flatMap(
              (option) => pages.get(option.evidence_id)?.url ?? []
            )
          ),
        })
      : new Map<string, ProductPictures>();
  // The exit check (RSA85): the card's heading is the worker's own words, drawn on the card and
  // said as its caption, so it goes through the one test every other word of a worker's passes,
  // against what the job has read so far. One the steering explains, or a job whose record cannot
  // be read, gets our own heading: the rows under it are each still found on their page by code.
  const heading =
    task === undefined
      ? controlPlane.copy.tasks.optionsHeldHeading
      : await headingChecked(task, evidence, input.heading);
  const kept = keptOptionsSchema.parse({
    heading: asUntrustedData(heading),
    vertical: input.kind,
    // Each row's own rating, never the store's one rating on every row (F70).
    offers: ratingsPerRow(
      checked.offers.map((offer) => ({
        ...offer,
        title: asUntrustedData(offer.title),
        supplier: asUntrustedData(offer.supplier),
        // Read from a search's listing: as that site showed it, never checked on it (W20).
        where:
          listingWhere(offer) ??
          (offer.where === undefined
            ? undefined
            : asUntrustedData(offer.where)),
        delivery:
          offer.delivery === undefined
            ? undefined
            : asUntrustedData(offer.delivery),
        // Over a cap of theirs, compared in the cap's own unit from the price's basis, and only
        // where the basis says for certain (SXS2-P3b-2).
        overBudget:
          offer.price !== undefined &&
          caps.some(
            (cap) =>
              overCapInItsUnit(
                offer.price ?? { amountMinor: 0, currency: "" },
                offer.priceBasis,
                cap,
                {
                  stay: input.kind === "stay",
                  nights:
                    input.kind === "stay"
                      ? nightsBetween(
                          offer.startsAt,
                          offer.endsAt?.slice(0, 10)
                        )
                      : undefined,
                  people: party,
                }
              ) === true
          )
            ? (true as const)
            : undefined,
        photo:
          offer.link === undefined
            ? undefined
            : pictured.get(offer.link)?.photo,
        logo:
          offer.link === undefined ? undefined : pictured.get(offer.link)?.logo,
        ...ratingOfOffer(offer, pictured),
      }))
    ),
  });
  const evidenceId =
    kept.offers.length === 0
      ? undefined
      : await recordEvidence(context, {
          kind: "options",
          source: "report_options",
          url: kept.offers[0]?.link,
          text: JSON.stringify(kept),
        });
  if (checked.dropped.length > 0) {
    // What did not match, for the judge and for whoever reads the job's record: the names the
    // worker gave and why each went, never a figure that did not stand.
    await recordEvidence(context, {
      kind: "tool_result",
      source: "report_options",
      text: [
        `report_options kept ${String(kept.offers.length)} of ${String(input.options.length)}.`,
        ...checked.dropped.map(
          ({ number, why }) =>
            `Dropped ${String(number)}, "${asUntrustedData(input.options[number - 1]?.title ?? "")}": ${why}.`
        ),
      ].join("\n"),
      id: `${evidenceId ?? "options"}-dropped-${String(Date.now())}`,
    });
  }
  return {
    outcome: "kept",
    kept,
    evidenceId,
    dropped: checked.dropped,
    theirWords: task === undefined ? "" : (personWordsOf(task) ?? ""),
  };
}

/**
 * The options a reading's window left out, checked again against the live page (BA-CARD-RECHECK;
 * the browser-agent review's improvement 7). An option is checked against the reading its
 * evidence_id names: the title and the first 6,000 characters of the page's text, whatever the
 * scroll, while the model read the tree around the screen. So on a listing with a 2,500-character
 * header and 400-character rows, an option the model scrolled to past the eighth row was always
 * dropped as "the page does not show that name". Each dropped option whose reading has an address
 * gets its own row from the live page, read by code (`rowsOf`: `find_text`, which presses nothing
 * and offers nothing a person cannot see, then the box around the match, at most 300 characters),
 * kept as a reading of its own at that address, and is checked again by the same check. A row that
 * shows its name only where a person cannot see it is never found, so it stays dropped.
 */
async function recheckedRows(
  context: ToolContext,
  input: ReportOptionsInput,
  pages: Map<string, ReadPage>,
  read: CheckedOptions,
  rowsOf:
    | ((
        missed: readonly MissedOption[]
      ) => Promise<ReadonlyMap<number, string>>)
    | undefined
): Promise<CheckedOptions> {
  if (rowsOf === undefined || read.dropped.length === 0) return read;
  const missed = read.dropped.flatMap(({ number }): MissedOption[] => {
    const option = input.options[number - 1];
    const url = option ? pages.get(option.evidence_id)?.url : undefined;
    return option === undefined || url === undefined
      ? []
      : [
          {
            number,
            title: option.title,
            priceShown: option.price_shown,
            url,
          },
        ];
  });
  if (missed.length === 0) return read;
  const rows: ReadonlyMap<number, string> = await rowsOf(missed).catch(
    () => new Map<number, string>()
  );
  if (rows.size === 0) return read;
  const moved = new Map<number, string>();
  for (const { number, url } of missed) {
    const row = rows.get(number);
    if (row === undefined) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each row its own reading, in order.
    const id = await recordEvidence(context, {
      id: evidenceIdOf(
        `report_options:${context.callId ?? ""}:${String(number)}`
      ),
      kind: "page",
      source: "report_options",
      url,
      text: asUntrustedData(row),
    });
    if (id === undefined) continue;
    pages.set(id, { id, url, text: asUntrustedData(row) });
    moved.set(number, id);
  }
  if (moved.size === 0) return read;
  return checkReadOptions(
    input.kind,
    input.options.map((option, index) => {
      const row = moved.get(index + 1);
      return row === undefined ? option : { ...option, evidence_id: row };
    }),
    pages
  );
}

/** An offer read from a search's listing, said as that site showed it (W20); else none. */
function listingWhere(offer: {
  readonly id: string;
  readonly link?: string | undefined;
}) {
  if (!fromListing(offer.id) || offer.link === undefined) return undefined;
  return controlPlane.copy.commerce.listingShown.replaceAll(
    "{{site}}",
    siteOf(hostOfAddress(offer.link) ?? "")
  );
}

/**
 * Each listing of the job's own searches, as `web_search` kept them: an address on a line of its
 * own, then its title and what it says, one line each (W20, KX10).
 */
function listingsOf(search: { readonly id: string; readonly text: string }) {
  const listings: ReadPage[] = [];
  let current: { url: string; lines: string[] } | undefined;
  const close = () => {
    if (current === undefined) return;
    listings.push({
      id: `${listingMark}${search.id}~${String(listings.length + 1)}`,
      url: current.url,
      text: current.lines.join("\n"),
    });
  };
  for (const line of search.text.split("\n")) {
    if (/^https?:\/\/\S+$/u.test(line.trim())) {
      close();
      current = { url: line.trim(), lines: [] };
    } else if (current !== undefined && current.lines.length < 2) {
      // A listing is its title and its words, two lines: the search's own summary answer after
      // the last listing is no listing's words (decision KX10).
      current.lines.push(line);
    }
  }
  close();
  return listings;
}

/**
 * A flight's options that cite one of the job's own searches, each held to the one listing of that
 * search that shows its name with its price (W20): the listing is kept as a reading of its own, at
 * its own address, and the check that follows decides as for any page. An option no listing shows
 * is held to the first, so the check drops it saying why. Nothing that cites a page changes.
 */
function onListings(
  options: ReportOptionsInput["options"],
  evidence: readonly {
    readonly id: string;
    readonly kind: string;
    readonly text: string;
  }[],
  pages: Map<string, ReadPage>
): ReportOptionsInput["options"] {
  const searches = new Map(
    evidence
      .filter((item) => item.kind === "search")
      .map((item) => [item.id, listingsOf(item)])
  );
  return options.map((option) => {
    const listings = searches.get(option.evidence_id);
    if (listings === undefined || listings.length === 0) return option;
    const shown =
      listings.find(
        (listing) =>
          checkReadOptions(
            "flight",
            [{ ...option, evidence_id: listing.id }],
            new Map([[listing.id, listing]])
          ).offers.length === 1
      ) ?? listings[0];
    if (shown === undefined) return option;
    pages.set(shown.id, shown);
    return { ...option, evidence_id: shown.id };
  });
}

/** An option with its own link from the page in place of the page's (BR7), when one was read. */
function linked(
  offer: CheckedOptions["offers"][number],
  own: ReadonlyMap<string, string>
): CheckedOptions["offers"][number] {
  const link = own.get(offer.id);
  return link === undefined ? offer : { ...offer, link };
}

interface ProductPictures {
  readonly photo?: string | undefined;
  readonly logo?: string | undefined;
  /**
   * Out of five, from the page's own structured `aggregateRating` of the one product it names,
   * on a page about this one product (CBK25).
   */
  readonly rating?: number | undefined;
  readonly reviews?: number | undefined;
}

type CheckedOffer = ReturnType<typeof checkReadOptions>["offers"][number];

/**
 * A product's rating wherever its own page shows one (decision SH3): as the worker copied it and
 * code found it beside the row; else the structured `aggregateRating` of the one product the
 * option's own page names (`productPictures`). Never the stars a page's words show (CBK25): on a
 * page read for one option those can be another product's ("Customers also viewed"), and on the
 * row-link path the words read are the listing's, not the row's page, so neither is per option.
 * Only the run of 2026-11-08 that read ratings off the listing had them.
 */
function ratingOfOffer(
  offer: CheckedOffer,
  pictured: ReadonlyMap<string, ProductPictures>
): Pick<CheckedOffer, "rating" | "reviews"> {
  if (offer.rating !== undefined) {
    return { rating: offer.rating, reviews: offer.reviews };
  }
  if (offer.vertical !== "product" || offer.link === undefined) return {};
  const media = pictured.get(offer.link);
  return media?.rating !== undefined && media.rating > 0
    ? { rating: media.rating, reviews: media.reviews }
    : {};
}

/**
 * The kind of page that is about one option of each kind, so its own photo is that option's: a
 * product's page, a hotel's, or a place's such as a coworking space or a restaurant (CBK4). A
 * flight or an event has none, and keeps its carrier's or venue's mark.
 */
const ownPageKind: Partial<
  Record<ReportOptionsInput["kind"], PageMedia["kind"]>
> = {
  product: "product",
  stay: "hotel",
  place: "place",
};

/**
 * Each option's own page photo and its store's or site's mark. A row has a photo (and a product
 * its page rating) only from a link no other option has, to a page whose structured data names
 * exactly one product, hotel or place of the option's kind (`PageMedia.about`; CBK7, CBK20), and
 * that link is one of two:
 * - its own row link (BR7: a link code read off the listing for that one row), never a page an
 *   option was read on; or
 * - the page it was read on, where it alone was read (`shared` counts the options read on each
 *   page) and the one thing the page's data names is the option's name exactly (`sameName`,
 *   CBK23; with `about` one, `PageMedia.name` is that thing's own name in the data).
 * No contains match and no `og:type` alone: "iPhone 15" took the "Apple iPhone 15 Pro Max" page's
 * photo, and a shop's collection page marked `product.group` read as one product. A listing names
 * many things or none, so it gives none. No picture beats a wrong one, so every other row has its
 * mark or its badge. Read side by side, and a page that cannot be read just has none.
 */
async function productPictures(
  offers: readonly CheckedOffer[],
  mediaOf: (url: string) => Promise<PageMedia | undefined>,
  own: PageMedia["kind"],
  links: {
    /** Pages more than one option was read on, or links two options share (CBK7). */
    readonly shared: ReadonlySet<string>;
    /** Links code read off each option's own row on a listing (BR7). */
    readonly rowLinked: ReadonlySet<string>;
    /** The pages the options were read on: never a row link, and a photo only by name (CBK23). */
    readonly readOn: ReadonlySet<string>;
  }
) {
  const named = new Map<string, { count: number; title: string }>();
  for (const offer of offers) {
    if (offer.link === undefined) continue;
    named.set(offer.link, {
      count: (named.get(offer.link)?.count ?? 0) + 1,
      title: offer.title,
    });
  }
  const found = new Map<string, ProductPictures>();
  await Promise.all(
    [...named].map(async ([link, { count, title }]) => {
      const media = await mediaOf(link).catch(() => undefined);
      if (!media) return;
      // Its own row's link, or the one page it alone was read on whose data names it (CBK23).
      // A row link is already bound to its row by its own exact name and price (CBK24).
      const ownLink = links.rowLinked.has(link) && !links.readOn.has(link);
      const ownPage =
        links.readOn.has(link) &&
        !links.rowLinked.has(link) &&
        sameName(media.name, title);
      const aboutIt =
        media.kind === own &&
        media.about === "one" &&
        count === 1 &&
        !links.shared.has(link) &&
        (ownLink || ownPage);
      const oneProduct = own === "product" && aboutIt;
      found.set(link, {
        photo: aboutIt ? media.declaredImages?.[0] : undefined,
        logo: media.icon,
        rating: oneProduct ? media.rating : undefined,
        reviews: oneProduct ? media.reviews : undefined,
      });
    })
  );
  return found;
}

/**
 * The addresses that are no one option's own page (CBK7): a reading that two options or more were
 * read on, as the worker cited them, or a link two kept options or more share. A listing of three
 * venues gave every one of them that listing's address as its link, and a listing marked up as
 * one place gave all three that place's photo. An option keeps a photo only from a link of its
 * own: one code read off its row (BR7), or a page it alone was read on. No picture beats a wrong
 * one, so a row with none gets its mark or its badge.
 */
function sharedLinks(
  options: ReportOptionsInput["options"],
  pages: ReadonlyMap<string, ReadPage>,
  offers: CheckedOptions["offers"]
): ReadonlySet<string> {
  const shared = new Set<string>();
  const count = (links: readonly (string | undefined)[]) => {
    const seen = new Set<string>();
    for (const link of links) {
      if (link === undefined) continue;
      if (seen.has(link)) shared.add(link);
      seen.add(link);
    }
  };
  count(options.map((option) => pages.get(option.evidence_id)?.url));
  count(offers.map((offer) => offer.link));
  return shared;
}

/**
 * A card's heading through the exit check (RSA85): as written where nothing explains it, else our
 * own heading. A check that fails is the closed side.
 */
async function headingChecked(
  task: TaskRow,
  evidence: readonly EvidenceItem[],
  heading: string
) {
  const explained = await exitResult({
    market: task.market,
    subject: task.subjectHash,
    traceId: task.traceId,
    request: task.request,
    evidence,
    taskId: task.id,
    pieces: [heading],
    where: "card",
  }).catch((cause: unknown) => {
    logFailure("card heading exit", cause);
    return new Set([heading]);
  });
  return explained.has(heading)
    ? controlPlane.copy.tasks.optionsHeldHeading
    : heading;
}

/** The kept options as the card and the numbered list are drawn from. */
export function viewOfKept(kept: KeptOptions, theirWords = ""): OptionsView {
  return {
    heading: kept.heading,
    offers: kept.offers.map(({ overBudget: _over, ...offer }) => ({
      ...offer,
      // The card is the option's (PCM1): a row they gave by link opens their link, never the row
      // of the search it was priced on (STY24: both buttons opened google.com). Only the card's own
      // link: the price is still said as the listing showed it, where it was kept.
      link:
        theirLinkOf(
          offer.title,
          theirWords,
          kept.offers.map(({ title }) => title)
        ) ?? offer.link,
      vertical: kept.vertical,
      completion: "link" as const,
    })),
    // Over a cap of theirs in its own unit, as code compared each when it kept them (SXS2-P3b-2).
    overBudget: kept.offers.flatMap((offer, index) =>
      offer.overBudget === true ? [index + 1] : []
    ),
    partial: false,
    // Every kept option's name and price was found on its page by `checkReadOptions` (F70), and
    // none read from a search's listing, which is never checked on the site itself (W20).
    checked: kept.offers.every((offer) => !fromListing(offer.id)),
  };
}

/** What the worker hears back about what was kept. */
export function droppedNote(dropped: KeptReading & { outcome: "kept" }) {
  return dropped.dropped.length > 0
    ? "Dropped ones did not match the page as written. Copy them exactly from the latest reading and send them again if they matter."
    : undefined;
}
