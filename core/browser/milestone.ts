/**
 * Where the browser is, in our own words, so a person watching a job sees it browse (decision
 * VS1): the search results, the product or fare page, the cart or checkout, and the last step
 * before payment. Read by code off the page's address, its title and its controls, never from
 * what a model wrote, and said only as where the browser is: a picture at each of these is the
 * proof, and the words claim no step was taken. The page's own words reach the line only as its
 * name, cleaned as a card's are (`cardText`), so no stand-in, email address or phone number can,
 * and a link only for a page anyone could open: never a cart's, a checkout's or a payment's,
 * which are a session of their own. When unsure what a page is, it is no milestone. Pure.
 */
import type { PageElement, PageSnapshot } from "../ports/browser";
import type { FileLink } from "../ports/channel";
import { shownLink } from "../cards/caption";
import { cardText } from "../cards/text";
import { storePageOf } from "../commerce/fine-print";
import { shownAmount, totalIn } from "./commit";
import { hostOfAddress, siteOf } from "./domains";
import { stageOfPage } from "./stage";
import type { StageOutcome } from "./stage";

const milestoneKinds = [
  "results",
  "product",
  "fare",
  "cart",
  "checkout",
  "payment",
] as const;
type MilestoneKind = (typeof milestoneKinds)[number];

/** One picture for each of these a job: results, the thing, the cart, the step before paying. */
type MilestoneGroup = "results" | "item" | "cart" | "payment";

const groupOf: Readonly<Record<MilestoneKind, MilestoneGroup>> = {
  results: "results",
  product: "item",
  fare: "item",
  cart: "cart",
  checkout: "cart",
  payment: "payment",
};

export interface PageMilestone {
  readonly kind: MilestoneKind;
  readonly group: MilestoneGroup;
  /** The site, as one registrant: `valisetta.example`. */
  readonly site: string;
  /** What the page calls itself, cleaned, or nothing when it says nothing safe to show. */
  readonly name?: string | undefined;
  /** "On valisetta.example, the product page for Cabin Pro." */
  readonly line: string;
  /** Where it can be opened, only for results and the thing itself. */
  readonly link?: string | undefined;
  /** The total the page shows, only at the step before payment. */
  readonly total?: string | undefined;
}

type PageReadingOf = Pick<PageSnapshot, "url" | "title" | "text" | "elements">;

/** Parameters a site's search writes what was searched into. */
const searchKeys: ReadonlySet<string> = new Set([
  "q",
  "k",
  "s",
  "query",
  "search",
  "searchterm",
  "search_query",
  "keyword",
  "keywords",
  "term",
  "text",
  "st",
]);

function parsed(url: string) {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

function pressable(element: PageElement) {
  return (
    (element.role === "button" || element.role === "link") &&
    element.disabled !== true
  );
}

const addToCart =
  /\b(?:add to (?:cart|bag|basket|trolley)|buy (?:it )?now)\b/iu;

/**
 * A press that pays or places the order, by its own words. "Buy now" and "Add to cart" are a
 * product page's, so they are not this.
 */
// "Pay" alone, never a wallet's name that ends in it ("Amazon Pay" in a store's top bar, F03's
// live cot run of 2026-11-16).
const payControl =
  /\b(?:pay(?: now| securely| ₹| \$| €| £| rs\.?)|^pay$|place (?:your )?order|complete (?:your )?(?:order|purchase|booking|payment)|confirm (?:and|&) pay|proceed to pay(?:ment)?|make (?:a )?payment|continue to payment)\b/iu;

const paymentPath =
  /\/(?:checkouts?|payments?|pay|review|order-review|confirm(?:ation)?)(?:\/|$)/iu;
const checkoutPath =
  /\/(?:checkouts?|shipping|delivery|address(?:es)?|information)(?:\/|$)/iu;
const cartPath = /\/(?:cart|basket|bag|trolley)(?:\/|$|\.)/iu;
const resultsPath =
  /\/(?:search|s|find|results|catalogsearch|collections?|category|categories)(?:\/|$)/iu;
const farePath =
  /\/(?:booking|fares?|flights?\/booking|select-?fare)(?:\/|$)/iu;
const fareWords =
  /\b(?:booking options|(?:select|choose) (?:your )?fare|fare (?:summary|details|type|rules|breakdown))\b/iu;

function searched(address: URL) {
  return searchedFor(address) !== undefined;
}

/** What the address says was searched, if it says. */
function searchedFor(address: URL) {
  for (const [key, value] of address.searchParams) {
    if (searchKeys.has(key.toLowerCase()) && value.trim() !== "") {
      return value.trim();
    }
  }
  return undefined;
}

/** What a page's own search box holds, if it has one that holds words. */
function searchBoxWords(page: PageReadingOf) {
  return page.elements
    .find(
      (element) =>
        /^(?:textbox|combobox|searchbox)$/u.test(element.role) &&
        /\bsearch\b/iu.test(element.name) &&
        (element.value ?? "").trim() !== ""
    )
    ?.value?.trim();
}

function alnum(text: string) {
  return text.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");
}

/** The part of a title that names the page, with the site's own name and its search words off. */
export function pageName(title: string, site: string) {
  const label = site.split(".")[0]?.toLowerCase() ?? "";
  const parts = title
    .split(/\s+[|｜–—:-]\s+|\s+[|｜]\s*|(?<=\p{L})[–—:-]\s+(?=\p{L})/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const own = parts.find(
    (part) =>
      label === "" ||
      (!alnum(part).startsWith(label) && alnum(part) !== alnum(site))
  );
  return cardText(own ?? parts[0], 80);
}

function kindOf(page: PageReadingOf, address: URL): MilestoneKind | undefined {
  const path = address.pathname;
  const pressables = page.elements.filter(pressable);
  const total = totalIn(page.text);
  const pays = pressables.some((element) => payControl.test(element.name));
  // A one-page checkout shows its [Pay now] beside the details still to fill: while those are
  // empty it is the details form, never the last step before payment (a live one-page checkout).
  const stage = stageOfPage(page)?.stage;
  // A product page is never it, whatever its words say of payments: Amazon's "Includes initial
  // monthly payment" beside its EMI breakdown captioned a cot's page "the last step before
  // payment, total ₹6,760.04" (F03's live cot run of 2026-11-16).
  if (
    pays &&
    total !== "" &&
    stage !== "details" &&
    stage !== "search" &&
    (paymentPath.test(path) || /\bpayment\b/iu.test(page.text))
  ) {
    return "payment";
  }
  if (
    checkoutPath.test(path) ||
    (paymentPath.test(path) && total !== "") ||
    stage === "details"
  ) {
    return "checkout";
  }
  // A cart drawer open over a product page, holding the pick with its own total line, is the cart
  // (decision FS3): read before the page's own search box or its tiles can make it "the results
  // for …", as Cradleworks's drawer was captioned on the live cot run of 2026-11-09 (6D).
  if (
    cartPath.test(path) ||
    /^(?:your )?(?:shopping )?(?:cart|basket)\b/iu.test(page.title) ||
    stage === "cart"
  ) {
    return "cart";
  }
  const buys = pressables.filter((element) => addToCart.test(element.name));
  if (searched(address) || resultsPath.test(path)) return "results";
  // A front page shows products too, and is no milestone, unless its own search box holds what
  // was searched and the page shows prices: a store's search that opens over the page it is on.
  if (path === "/" || path === "") {
    return searchBoxWords(page) !== undefined &&
      /[₹$€£¥]\s?\d|\b(?:Rs\.?|INR|USD|AUD|CAD|EUR|GBP)\s?\d/u.test(page.text)
      ? "results"
      : undefined;
  }
  if (buys.length > 2) return "results";
  if (
    (farePath.test(path) || fareWords.test(page.text)) &&
    total !== "" &&
    buys.length === 0
  ) {
    return "fare";
  }
  if (buys.length > 0 && storePageOf(page.url, page.text) === "product") {
    return "product";
  }
  return undefined;
}

function lineOf(
  kind: MilestoneKind,
  site: string,
  name: string | undefined,
  total: string | undefined
) {
  switch (kind) {
    case "results":
      return name === undefined
        ? `On ${site}, the search results.`
        : `On ${site}, the results for "${name}".`;
    case "product":
      return name === undefined
        ? `On ${site}, a product's page.`
        : `On ${site}, the product page for ${name}.`;
    case "fare":
      return name === undefined
        ? `On ${site}, the fare page.`
        : `On ${site}, the fare page: ${name}.`;
    case "cart":
      return `On ${site}, the cart.`;
    case "checkout":
      return `On ${site}, the checkout page.`;
    case "payment":
      return total === undefined
        ? `On ${site}, the last step before payment.`
        : `On ${site}, the last step before payment, total ${total}.`;
  }
  return `On ${site}.`;
}

/** Which milestone a reading of a page is, if it is one. */
export function milestoneOfPage(
  page: PageReadingOf,
  /** A product's own name, from its page's markup (`PageMedia.name`), over its title's words. */
  markupName?: string
): PageMilestone | undefined {
  const address = parsed(page.url);
  if (address === undefined || !/^https?:$/u.test(address.protocol)) {
    return undefined;
  }
  const host = hostOfAddress(page.url);
  if (host === undefined || host === "") return undefined;
  const kind = kindOf(page, address);
  if (kind === undefined) return undefined;
  const site = siteOf(host);
  const group = groupOf[kind];
  // A cart's or a checkout's title is often the person's own ("Hi Sam, your bag"), so only the
  // results and the thing itself are named.
  const own =
    group === "item" && markupName !== undefined
      ? cardText(markupName.split(/\s+[|｜]\s+/u)[0], 80)
      : undefined;
  // Results are named by what was searched, as the address or the page's own search box holds
  // it, cleaned as everything here is; a page's title says only which page it is.
  const words =
    group === "results"
      ? cardText(searchedFor(address) ?? searchBoxWords(page), 60)
      : undefined;
  const name =
    group === "item"
      ? (own ?? pageName(page.title, site))
      : group === "results"
        ? (words ?? pageName(page.title, site))
        : undefined;
  const total =
    kind === "payment"
      ? cardText(shownAmount(totalIn(page.text)), 24)
      : undefined;
  return {
    kind,
    group,
    site,
    name,
    line: lineOf(kind, site, name, total),
    // A front page opens none of what was found, so it is no link.
    link:
      (group === "results" || group === "item") &&
      !(address.pathname === "/" && address.search === "")
        ? shownLink(page.url)
        : undefined,
    total,
  };
}

/**
 * The same milestone naming the page by `name`, or by nothing (SCV-PV7): the name is the one word
 * of the page's a caption quotes, so a page the screen held, or could not read, is captioned
 * without it, by its kind and its site.
 */
export function milestoneNamed(
  milestone: PageMilestone,
  name: string | undefined
): PageMilestone {
  return {
    ...milestone,
    name,
    line: lineOf(milestone.kind, milestone.site, name, milestone.total),
  };
}

/**
 * The caption under its picture: where it is, and that nothing is confirmed. Its link goes beside
 * it as a button (`milestoneLinks`), never as its words, whatever its length (SXS2-P3-3, SXR2I-2):
 * the acceptance run's 19 put a 300-character search link in the caption, whose underscores a chat
 * app may read as marks, and a link of about 1,100 characters pushed a caption past what a channel
 * takes with a picture, so it went as a second message and the screen's last frame cut it (C3's
 * cold check, SXS2-C3-11).
 */
export function milestoneCaption(milestone: PageMilestone, pressed: boolean) {
  const after =
    milestone.kind === "payment"
      ? "Nothing is paid or confirmed yet."
      : "Nothing is confirmed yet.";
  return [milestone.line, pressed ? undefined : after]
    .filter((line): line is string => line !== undefined && line !== "")
    .join("\n");
}

/**
 * Where its picture opens, as the button beside it (SXS2-P3-3): the page's own link, whole and
 * byte for byte as code read it, however long (C3), for results and the thing itself; none for a
 * cart, a checkout or a payment, which are a session of their own. `label` names the site, from
 * the product's words ("Open on {{site}}").
 */
export function milestoneLinks(
  milestone: PageMilestone,
  label: string
): readonly FileLink[] {
  return milestone.link === undefined
    ? []
    : [
        {
          label: label.replaceAll("{{site}}", milestone.site),
          url: milestone.link,
        },
      ];
}

/** The points of a job a worker may ask a picture of (`capture_browser_image`). */
export const chosenMilestones = [
  "options",
  "details",
  "review",
  "result",
  "stopped",
] as const;

/**
 * The caption under a picture a worker asked for, in our words: where the browser is and nothing
 * it cannot know. The worker names the point; code says whether the page is one (decision PO3): a
 * review page is said only where code read one off this very page, since a worker's own picture of
 * a store's checkout was captioned "review page" with its details still empty (the wave 8 stress
 * lane). Anything else it names as the review is said as where the browser is.
 */
export function chosenMilestoneCaption(input: {
  readonly milestone: (typeof chosenMilestones)[number];
  readonly site: string;
  readonly pressed: boolean;
  /** The stage code read off the page the picture shows. */
  readonly stage: StageOutcome["stage"] | undefined;
}) {
  const { site } = input;
  const reviewRead =
    input.stage === "review" ||
    input.stage === "confirmed" ||
    input.stage === "unconfirmed";
  const milestone =
    input.milestone === "review" && !reviewRead ? "details" : input.milestone;
  const where = {
    options: `What ${site} offers right now.`,
    details: `Where I am on ${site}.`,
    review: `${site}'s review page.`,
    result: `What ${site} shows now.`,
    stopped: `Where it stopped on ${site}.`,
  }[milestone];
  return input.pressed ? where : `${where} Nothing is confirmed yet.`;
}
