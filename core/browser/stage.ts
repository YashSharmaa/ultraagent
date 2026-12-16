/**
 * Where a booking got to, read by code off the browser's own page readings and never from what a
 * model wrote (decision VC2): the stage, the site, the total and its currency as the page shows
 * them, and what is left. The task worker and the message a person reads say it plainly ("reached
 * the review page on trip.com, total $612.00, nothing booked"), so where it stopped no longer
 * rests on a free-text claim the judge may hold back. Nothing here holds a stand-in. Pure.
 */
import { z } from "zod";
import type { PageElement, PageSnapshot } from "../ports/browser";
import { asUntrustedData } from "../safety/untrusted";
import {
  accountActionOf,
  addsToCart,
  cartTotalIn,
  commits,
  onlyInforms,
  plainNavigation,
  sellerOf,
  shownAmount,
  totalIn,
  linesMakeTotal,
  priceLinesIn,
  linesOf,
  sameAmount,
  slotOf,
  towardCheckout,
} from "./commit";
import { hostOfAddress, siteOf } from "./domains";
import { overSpendCap } from "./spend-cap";
import type { ReadAmount } from "../actions/values";
import { carriesStandIn, maskStandIns, showsMaskedStandIn } from "./stand-ins";
import { personalKindOf } from "./steps";

const browserStages = [
  "search",
  "cart",
  "details",
  "review",
  "confirmed",
  "unconfirmed",
] as const;

export const stageOutcomeSchema = z.object({
  stage: z.enum(browserStages),
  /** The site, as one registrant: `trip.com`. */
  merchant: z.string().min(1).max(120),
  /** The total as the page shows it, or null when it shows none. */
  total: z.string().max(60).nullable(),
  /** An ISO code, only when the page makes it plain. */
  currency: z.string().length(3).nullable(),
  /** What is left, in our words. */
  what_is_left: z.string().min(1).max(240),
  /** The label of the button a bound press pressed, for confirmed and unconfirmed. */
  pressed: z.string().min(1).max(120).optional(),
  /** A short quote of what the page said after it, for unconfirmed. */
  page_says: z.string().min(1).max(160).optional(),
  /** What a cart's or a review page's total is made of, line by line, as it says (leftover 11). */
  lines: z.array(z.string().min(1).max(100)).max(5).optional(),
  /**
   * The times a reservation page offers as its own buttons, in its order (F28): "7:30 PM", "8:00
   * PM". Read at the options only, so a yes to one is asked on the page that books it (RR3).
   */
  slots: z.array(z.string().min(1).max(12)).max(6).optional(),
  /**
   * What the content screen said of the page it was read off, where it was not clean (SCV-PV4):
   * `held`, so the row carries none of the page's free words; `unscreened`, so its words were read
   * by no screen and are data only. A field of the row, never a prefix, so the row stays JSON.
   */
  screen: z.enum(["held", "unscreened"]).optional(),
});
export type StageOutcome = z.infer<typeof stageOutcomeSchema>;

/** How far each stage is. A press's outcome is final, whatever is read after it. */
const rank: Readonly<Record<StageOutcome["stage"], number>> = {
  search: 0,
  cart: 1,
  details: 2,
  review: 3,
  unconfirmed: 4,
  confirmed: 4,
};

/** A field that takes who someone is, by its markup or its label. */
const personalLabel =
  /\b(?:full name|first name|last name|surname|given name|name as on|e-?mail|phone|mobile|address|passport|date of birth|birthday)\b/iu;

function personalField(element: PageElement) {
  if (element.role !== "textbox" && element.role !== "combobox") return false;
  if (element.secret === true) return false;
  return (
    personalKindOf(element.fieldKind, "") !== undefined ||
    personalLabel.test(element.name)
  );
}

/** A control whose words say it opens a seller's own site, as a list of prices names each one. */
const opensASellersSite =
  /(?<![\p{L}\p{N}])(?:visit (?:the )?(?:site|website)|view (?:the )?(?:site|website|deals?|prices?)|go to (?:the )?(?:site|website)|official (?:site|website)|(?:get|check|see|compare) (?:the )?(?:price|prices|deals?|rates?))(?![\p{L}\p{N}])/iu;

/**
 * A button or link whose own words commit them: "Pay now", "Book", "Place order", read whole by the
 * floor's words. Not by `railActionOf`, which names what a press did by the start of a word, so
 * "Find bookings" and "My orders" would make a site's front page with a price on it a review page
 * (decision BR10: the live flight run of 2026-11-09 read trip.com's front page as one).
 */
function commitControl(element: PageElement) {
  if (element.role !== "button" && element.role !== "link") return false;
  if (element.disabled === true) return false;
  // "Learn more about booking options" tells about booking and commits nobody, and "What you'll
  // pay" only shows prices another way (RR2: both made a list of options a review page live).
  if (onlyInforms(element.name, element.role)) return false;
  if (plainNavigation(element.name, element.role)) return false;
  // An account's own buttons ("Create account" in a header) are never a booking's final step: the
  // live hotel run read agoda.com's front page as "the review page, total rs.565" by one (RR6).
  if (accountActionOf(element.name) !== undefined) return false;
  // A seller's row that opens its own site ("Booking.com SGD 157 Visit site", "ibis Official Site
  // SGD 178") is choosing where to buy, never a final step: Google Hotels' prices for one hotel
  // were "the review page, total SGD 157" on the live Marina Bay run of 2026-11-10 (FS13).
  if (opensASellersSite.test(element.name)) return false;
  return commits({ role: element.role, name: element.name });
}

/** A short, clean piece of page words, or undefined when it would carry a stand-in. */
function pageWords(text: string, most: number) {
  const plain = asUntrustedData(maskStandIns(text))
    .replace(/\s+/gu, " ")
    .trim();
  if (plain === "" || carriesStandIn(plain) || showsMaskedStandIn(plain)) {
    return undefined;
  }
  if (plain.length <= most) return plain;
  const cut = plain.slice(0, most - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > most / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The ISO code of a total, from its own mark, or from the page when only one code is named. */
export function currencyOf(total: string, pageText: string) {
  const marks: readonly (readonly [RegExp, string])[] = [
    [/\bUSD\b|US\$/u, "USD"],
    [/\bAUD\b|A\$|AU\$/u, "AUD"],
    [/\bCAD\b|C\$|CA\$/u, "CAD"],
    [/\bSGD\b|S\$/u, "SGD"],
    [/\bNZD\b|NZ\$/u, "NZD"],
    [/\bEUR\b|€/u, "EUR"],
    [/\bGBP\b|£/u, "GBP"],
    [/\bINR\b|₹|\bRs\.?(?=\s?\d)/u, "INR"],
    [/\bJPY\b|円/u, "JPY"],
  ];
  const own = marks.find(([mark]) => mark.test(total));
  if (own) return own[1];
  if (!total.includes("$")) return null;
  // A bare dollar is plain only when the page names one dollar and no other.
  const named = new Set(
    marks
      .filter(([, code]) => code.endsWith("D"))
      .filter(([mark]) => mark.test(pageText))
      .map(([, code]) => code)
  );
  if (/\bUS dollars?\b/iu.test(pageText)) named.add("USD");
  if (/\bAustralian dollars?\b/iu.test(pageText)) named.add("AUD");
  return named.size === 1 ? ([...named][0] ?? null) : null;
}

/** What goes before a bare dollar to say whose it is. */
const dollarMarks: ReadonlyMap<string, string> = new Map([
  ["USD", "US"],
  ["AUD", "A"],
  ["CAD", "C"],
  ["SGD", "S"],
  ["NZD", "NZ"],
]);

/** The total as a person reads it: with its currency where the page leaves a bare dollar. */
export function shownTotal(stage: Pick<StageOutcome, "total" | "currency">) {
  if (stage.total === null) return undefined;
  const total = shownAmount(stage.total);
  if (stage.currency === null || !total.startsWith("$")) return total;
  const mark = dollarMarks.get(stage.currency);
  return mark === undefined ? total : `${mark}${total}`;
}

/**
 * The seed of what is left at each stage, as `leftAt` words it with no button (registry batch 7b,
 * decision PRG243): what a resumed job's note places, from its view, for the stage its record
 * holds. The record itself keeps `leftAt`'s words, which the judge and the person's message read.
 */
const leftSeeds = {
  search: "message/stage.left.search",
  cart: "message/stage.left.cart",
  details: "message/stage.left.details",
  review: "message/stage.left.review",
  confirmed: "message/stage.left.confirmed",
  unconfirmed: "message/stage.left.unconfirmed",
} as const satisfies Readonly<
  Record<StageOutcome["stage"], `message/${string}`>
>;

/** A review's left with the button its page named, as `leftAt` words it. */
const reviewLeft =
  /^only the final step, "(?<button>.+)", which needs their yes; nothing booked$/su;

/**
 * What is left, as a stage's record holds it, read back as the seed that words it (PRG243): the
 * stage's own sentence's seed, or for a review, the button its page named, whose words the reader
 * frames as the record's for `message/stage.left.review-button`. Undefined where the words are
 * none of `leftAt`'s, as a stage an older version kept.
 */
export function leftOfStage(
  stage: Pick<StageOutcome, "stage" | "what_is_left">
):
  | { readonly seed: (typeof leftSeeds)[StageOutcome["stage"]] }
  | { readonly button: string }
  | undefined {
  if (stage.what_is_left === leftAt(stage.stage)) {
    return { seed: leftSeeds[stage.stage] };
  }
  if (stage.stage !== "review") return undefined;
  const button = reviewLeft.exec(stage.what_is_left)?.groups?.button;
  return button === undefined || leftAt("review", button) !== stage.what_is_left
    ? undefined
    : { button };
}

/** What is left at each stage, in our words. */
function leftAt(stage: StageOutcome["stage"], button?: string) {
  switch (stage) {
    case "search":
      return "choosing an option, their details and the final step; nothing booked";
    case "cart":
      return "the checkout, their details and the final step; nothing bought";
    case "details":
      return "their details, then the review page and the final step; nothing booked";
    case "review":
      return button === undefined
        ? "only the final step, which needs their yes; nothing booked"
        : `only the final step, "${button}", which needs their yes; nothing booked`;
    case "confirmed":
      return "nothing; the site confirmed it";
    case "unconfirmed":
      return "checking on the site whether it went through, before anything is tried again";
  }
  return "unknown";
}

/**
 * What a page is, before anything is read off it as a result (decision RR1): a page that answers
 * the browser (`ok`), a site turning it away (`blocked`), a site's own error page (`error`), a
 * check that a person has to pass (`challenge`), or a page with nothing on it, or one saying it
 * found nothing (`empty`). Read off the page's own words, its title and one of its lines standing
 * alone, never a sentence that only mentions them, and off what the adapter saw: the status and
 * the challenge widgets. A page that is not `ok` is never a milestone captioned as results, never a
 * stage ("Stopped at the options"), and never options for a card. Pure.
 */
const pageVerdicts = ["ok", "blocked", "error", "challenge", "empty"] as const;
type PageVerdictKind = (typeof pageVerdicts)[number];

export interface PageVerdict {
  readonly verdict: PageVerdictKind;
  /** The page's own words that told, short and cleaned, for the worker. Untrusted. */
  readonly said?: string | undefined;
}

type VerdictReading = Pick<PageSnapshot, "url" | "title" | "text"> &
  Partial<Pick<PageSnapshot, "elements" | "signals" | "status" | "lines">>;

/** "Please try again", "Try again later" or "Reload the page", after an error's own words. */
const tryAgain = String.raw`(?:[.!,:;]?\s*(?:please\s+)?(?:try\s+again|retry|reload|refresh)(?:\s+(?:later|in\s+a\s+(?:few\s+)?(?:moment|minute)s?|the\s+page|this\s+page))?)?`;

/** What may open a line that is the page saying one of these: "Oops,", "Sorry,", "Error:". */
const aloneBefore = String.raw`^(?:oops[,!.]?\s*|sorry[,!.]?\s*|uh[- ]oh[,!.]?\s*|error[:!.]?\s*)?(?:`;
/** And what may close it: its own stop, and a retry aside (`tryAgain`). */
const aloneAfter = String.raw`)[.!…]*${tryAgain}[.!…]*$`;

/** The site turning the browser away: Cloudflare, Akamai, Imperva, PerimeterX and the like. */
const blockedWords = new RegExp(
  aloneBefore +
    [
      String.raw`attention required!?(?:\s*\|\s*cloudflare)?`,
      String.raw`sorry,?\s+you\s+have\s+been\s+blocked`,
      String.raw`you\s+have\s+been\s+blocked`,
      String.raw`access\s+denied`,
      String.raw`access\s+to\s+this\s+page\s+has\s+been\s+denied`,
      String.raw`you\s+don['’]t\s+have\s+permission\s+to\s+access\b.{0,160}`,
      String.raw`the\s+request\s+(?:is|was)\s+blocked`,
      String.raw`request\s+(?:blocked|unsuccessful)\b.{0,80}`,
      String.raw`(?:error\s+)?(?:1005|1006|1007|1008|1020)(?::?\s+access\s+denied)?`,
      String.raw`(?:403\s+)?forbidden`,
      String.raw`your\s+access\s+to\s+this\s+site\s+has\s+been\s+limited\b.{0,80}`,
      String.raw`this\s+website\s+is\s+using\s+a\s+security\s+service\s+to\s+protect\s+itself\s+from\s+online\s+attacks`,
    ].join("|") +
    aloneAfter,
  "iu"
);

/** A check the site puts up before letting anyone in, which only a person passes. */
const challengeWords = new RegExp(
  aloneBefore +
    [
      String.raw`just\s+a\s+moment(?:\.{3}|…)?`,
      String.raw`checking\s+(?:if\s+the\s+site\s+connection\s+is\s+secure|your\s+browser(?:\s+before\s+accessing\b.{0,80})?)`,
      String.raw`verify(?:ing)?\s+(?:that\s+)?(?:you\s+are|you['’]re)\s+(?:a\s+)?human\b.{0,80}`,
      String.raw`please\s+verify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human\b.{0,40}`,
      String.raw`(?:please\s+)?(?:complete|solve)\s+the\s+(?:security\s+check|captcha)\b.{0,60}`,
      String.raw`are\s+you\s+a\s+(?:robot|human)\??`,
      String.raw`press\s+(?:&|and)\s+hold(?:\s+to\s+confirm\s+you\s+are\s+(?:a\s+)?human)?`,
      String.raw`pardon\s+our\s+interruption`,
      String.raw`enable\s+javascript\s+and\s+cookies\s+to\s+continue`,
    ].join("|") +
    aloneAfter,
  "iu"
);

/** A site's own error page, or the browser's: "Oops, something went wrong.", a 5xx, a 404. */
const errorWords = new RegExp(
  aloneBefore +
    [
      String.raw`something\s+went\s+wrong`,
      String.raw`something\s+has\s+gone\s+wrong`,
      String.raw`we['’]re\s+sorry,?\s+(?:but\s+)?something\s+went\s+wrong`,
      String.raw`(?:an?\s+)?(?:unexpected\s+)?error\s+(?:has\s+)?occurred`,
      String.raw`there\s+was\s+(?:a\s+problem|an\s+error)(?:\s+(?:loading|with)\s+this\s+(?:page|request))?`,
      String.raw`this\s+page\s+isn['’]t\s+working`,
      String.raw`this\s+site\s+can['’]t\s+be\s+reached`,
      String.raw`(?:500\s+)?internal\s+server\s+error`,
      String.raw`(?:502\s+)?bad\s+gateway`,
      String.raw`(?:503\s+)?service\s+(?:temporarily\s+)?unavailable`,
      String.raw`(?:504\s+)?gateway\s+time-?out`,
      String.raw`(?:404\s*[-–:|]?\s*)?page\s+not\s+found`,
      String.raw`404\s*[-–:|]?\s*not\s+found`,
      String.raw`this\s+page\s+(?:could\s+not|couldn['’]t)\s+be\s+found`,
      String.raw`we\s+can['’]t\s+find\s+(?:the|that)\s+page(?:\s+you['’]re\s+looking\s+for)?`,
      // A site's own words for its fault, as BookMyShow's "Some issue from our side" (2026-11-09).
      String.raw`(?:some|an?)\s+issue\s+(?:from|on|at)\s+our\s+(?:side|end)`,
      String.raw`sorry\s+for\s+(?:the\s+)?(?:bug-?ging|inconvenience|trouble)`,
      String.raw`we(?:['’]re|\s+are)\s+(?:having|experiencing|facing)\s+(?:some\s+)?(?:technical\s+)?(?:issues|problems|difficulties|trouble)\b.{0,60}`,
      String.raw`(?:a\s+)?technical\s+(?:issue|problem|glitch|error|difficulty|difficulties)`,
    ].join("|") +
    aloneAfter,
  "iu"
);

/** A results page saying it found nothing for what was searched. */
const nothingFound = new RegExp(
  aloneBefore +
    [
      String.raw`no\s+(?:results|matches|flights|hotels|trains|buses|shows|events|products|items|options)\s+(?:were\s+)?(?:found|available|match(?:ed)?)\b.{0,80}`,
      String.raw`0\s+results(?:\s+(?:found|for)\b.{0,60})?`,
      String.raw`(?:sorry,?\s+)?we\s+(?:couldn['’]t|could\s+not|can['’]t)\s+find\s+any\b.{0,80}`,
      String.raw`your\s+search\s+(?:did\s+not|didn['’]t)\s+match\s+any\b.{0,60}`,
    ].join("|") +
    aloneAfter,
  "iu"
);

/** The page's lines, as it breaks them, tidied, and short enough to stand alone. */
function shortLines(text: string) {
  return text
    .split(/\n+/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => line !== "" && line.length <= 200);
}

/** The words of a page with its title left out, to tell a page with nothing on it. */
function wordsBeyondTitle(page: VerdictReading) {
  const title = page.title.trim();
  return page.text
    .replace(/\s+/gu, " ")
    .replace(title === "" ? /$^/u : title, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Which of the page's own lines, or its title, says this: its lines as the page breaks them where
 * the reading kept them (BA-LINES-FIELD), since the flat text runs a page into one line, and an
 * error past the menu stood alone on no line of it.
 */
function sayingOf(page: VerdictReading, words: RegExp) {
  const title = page.title.replace(/\s+/gu, " ").trim();
  if (title !== "" && words.test(title)) return title;
  return shortLines(page.lines ?? page.text).find((line) => words.test(line));
}

export function pageVerdict(page: VerdictReading): PageVerdict {
  const said = (line: string | undefined) =>
    line === undefined ? undefined : pageWords(line, 120);
  if (/^chrome-error:/iu.test(page.url)) {
    return { verdict: "error", said: said(page.title) };
  }
  if (page.signals?.captcha === true) {
    return {
      verdict: "challenge",
      said: said(sayingOf(page, challengeWords)),
    };
  }
  const blocked = sayingOf(page, blockedWords);
  if (
    blocked !== undefined ||
    page.signals?.legalNotice === true ||
    // A 401, 403 or 429 with next to nothing on it is the site saying no in its own way.
    (page.signals?.blocked === true && wordsBeyondTitle(page).length < 400)
  ) {
    return { verdict: "blocked", said: said(blocked ?? page.title) };
  }
  const challenge = sayingOf(page, challengeWords);
  if (challenge !== undefined) {
    return { verdict: "challenge", said: said(challenge) };
  }
  const error = sayingOf(page, errorWords);
  if (
    error !== undefined ||
    (page.status !== undefined && page.status >= 500)
  ) {
    return { verdict: "error", said: said(error ?? page.title) };
  }
  const nothing = sayingOf(page, nothingFound);
  if (nothing !== undefined) return { verdict: "empty", said: said(nothing) };
  const reachable = (page.elements ?? []).filter(
    (element) => element.role === "button" || element.role === "link"
  ).length;
  if (wordsBeyondTitle(page).length < 12 && reachable === 0) {
    return { verdict: "empty" };
  }
  return { verdict: "ok" };
}

/**
 * Whether a page lists sellers to choose between (RR2): every commit control on it names a seller
 * ("Book with Air India", `sellerOf`), and they name two or more, or the one there is opens the
 * seller's own site, as a link does. Google's booking options and a hotel's rates list one a seller,
 * each with its own price, which is choosing where to buy and not a review page.
 */
function listsSellers(elements: readonly PageElement[]) {
  const controls = elements.filter(commitControl);
  if (controls.length === 0) return false;
  const sellers = controls.map((element) => sellerOf(element.name));
  if (sellers.some((seller) => seller === undefined)) return false;
  return (
    new Set(sellers).size >= 2 ||
    (controls.length === 1 && controls[0]?.role === "link")
  );
}

/** A page saying a cart holds something: "(1) Item in your cart", "Your bag", "Cart subtotal". */
const cartHolds =
  /(?<![\p{L}\p{N}])(?:\(?\d+\)?\s*items?\s+in\s+(?:your|the)\s+(?:cart|bag|basket)|(?:your|shopping)\s+(?:cart|bag|basket)|(?:cart|bag|basket)\s+(?:sub)?total|added\s+to\s+(?:your\s+)?(?:cart|bag|basket))(?![\p{L}\p{N}])/iu;

/**
 * The page's own lines, from its reading's tree where there is one: the browser's flat text runs a
 * page into one line, so a review page's "Cabin Pro suitcase A$249.00" and "Shipping A$12.00" were
 * no lines at all (FS7). Each tree line's ref and tag go, so only the page's words are left.
 */
function linesOfPage(snapshot: Pick<PageSnapshot, "text" | "tree">) {
  if (snapshot.tree === undefined || snapshot.tree.trim() === "") {
    return snapshot.text;
  }
  return snapshot.tree
    .split("\n")
    .map((line) =>
      line.replace(/^\s*(?:\[[^\]\n]{1,40}\])?\s*(?:<[^>\n]{1,200}>)?\s*/u, "")
    )
    .filter((line) => !/^\[(?:Start|End) of page\]$/u.test(line))
    .join("\n");
}

/** An address that says the page is a checkout's own: its checkout, review, payment or summary. */
const reviewAddress =
  /(?:^|[/_.-])(?:checkout|check-out|review|payments?|order[-_]?summary|booking[-_]?summary|place[-_]?order|confirm(?:ation)?)(?:$|[/_.?#-])/iu;

/**
 * A list of options to choose from, each with its own button to book it: two or more of the same
 * commit button, "Reserve" under each room, on a page whose address and title do not say it is a
 * checkout (F28). A checkout that repeats its final button in a sticky bar says so in its address.
 */
function listsChoices(
  snapshot: Pick<PageSnapshot, "url" | "elements"> &
    Partial<Pick<PageSnapshot, "title">>
) {
  const path = URL.canParse(snapshot.url) ? new URL(snapshot.url).pathname : "";
  if (reviewAddress.test(path)) return false;
  if (snapshot.title !== undefined && reviewTitle.test(snapshot.title)) {
    return false;
  }
  const labels = snapshot.elements
    .filter(commitControl)
    .map((element) => element.name.trim().toLowerCase());
  return labels.some(
    (label, at) => label !== "" && labels.indexOf(label) !== at
  );
}

/** What a checkout's own page is headed: "Review your trip", "Order summary", "Checkout". */
const reviewHeading =
  /^(?:(?:secure )?checkout|review(?! (?:score|rating)s?\b)(?: (?:your )?(?:order|booking|trip|purchase|cart|stay|reservation|details|itinerary)| (?:and|&) (?:pay|book|confirm))?|order summary|booking summary|trip summary|payment(?: details| method)?|confirm (?:and|&) pay|place (?:your )?order)(?![\p{L}\p{N}])/iu;

/** The same words anywhere in a title, less the bare ones a product's own title could hold. */
const reviewTitle =
  /(?<![\p{L}\p{N}])(?:(?:secure )?checkout|review (?:your )?(?:order|booking|trip|purchase|cart|stay|reservation)|order summary|booking summary|trip summary|confirm (?:and|&) pay|place (?:your )?order)(?![\p{L}\p{N}])/iu;

/** A line of a reading's tree that is a control's or the reading's own mark, not the page's words. */
const notPageWords =
  /^(?:\*?\[[^\]\n]{1,40}\]\s*<|\||…|\[(?:Start of page|End of page|reading cut)\b)/u;

/**
 * The page's own lines of words, from its reading's tree where there is one: the browser's flat
 * text runs a page into one line, so a review page's heading was no line of its own there (XJ5).
 * A control's line is left out, so a header's "Checkout" link is never a heading.
 */
function wordLinesOf(
  snapshot: Pick<PageSnapshot, "text"> & Partial<Pick<PageSnapshot, "tree">>
) {
  const lines =
    snapshot.tree === undefined || snapshot.tree.trim() === ""
      ? snapshot.text.split("\n")
      : snapshot.tree
          .split("\n")
          .filter((line) => !notPageWords.test(line.trim()));
  return lines.map((line) => line.trim()).filter((line) => line !== "");
}

/**
 * Whether the page itself says it is a checkout's review: in its address, its title, or a heading
 * among its first lines of words. A total and a button are not enough: a product page's advert tile
 * became "only the final step" at its price on the live Flipkart run (XD10).
 */
function saysItReviews(
  snapshot: Pick<PageSnapshot, "url" | "text"> &
    Partial<Pick<PageSnapshot, "title" | "tree">>
) {
  const path = URL.canParse(snapshot.url) ? new URL(snapshot.url).pathname : "";
  if (reviewAddress.test(path)) return true;
  if (snapshot.title !== undefined && reviewTitle.test(snapshot.title)) {
    return true;
  }
  return wordLinesOf(snapshot)
    .slice(0, 6)
    .some((line) => line.length <= 60 && reviewHeading.test(line));
}

/** A control that is a time and nothing else: "7:30 PM", "19:30", "8 pm". */
const slotTime =
  /^(?:(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s?(?:am|pm|a\.m\.|p\.m\.)|(?:[01]?\d|2[0-3]):[0-5]\d)$/iu;

/**
 * The times a reservation page offers, each its own enabled button or link, in the page's order,
 * once each (F28): a table site's "7:30 PM 8:00 PM 8:30 PM" row. A disabled one is taken.
 */
function openSlotsOf(elements: readonly PageElement[]) {
  const seen = new Set<string>();
  const slots: string[] = [];
  for (const element of elements) {
    if (element.role !== "button" && element.role !== "link") continue;
    if (element.disabled === true) continue;
    const name = element.name.replace(/\s+/gu, " ").trim();
    if (!slotTime.test(name)) continue;
    const key = name.toLowerCase().replaceAll(/[\s.]/gu, "");
    if (seen.has(key)) continue;
    seen.add(key);
    slots.push(name.toUpperCase().replace(/\s?(AM|PM)$/u, " $1"));
    if (slots.length >= 6) break;
  }
  return slots;
}

/** A line that names the place a booking is at: "Reservation at Pepperleaf", "Your table at ...". */
const bookingPlace =
  /^(?:your\s+)?(?:reservation|booking|table|table\s+booking)\s+at\s+(?<place>[^\n|•·]{2,60}?)\s*$/iu;

/** What a details or review page shows of the booking it holds (decision RSA110). */
export interface BookingShown {
  /** The place, from a line of its own that says the booking is at it. */
  place?: string;
  /** The day, time and party as its summary shows them, at most three lines. */
  slot?: readonly string[];
}

/**
 * What a details or review page shows of the booking it holds (decisions RSA110, RSA127), read off
 * that page's words as the content screen read and passed them: the page row of the worker's own
 * evidence (`bookingShownOfEvidence` in `core/orchestration/recovery.ts`), never the browser's
 * reading, so the stage row keeps exactly what it kept (SCV-PV14, SCV-PV16). The place from a line
 * of its own that says the booking is at it; the day, time and party by the reader the yes question
 * names them by (`slotOf`, BA-SLOT-BIND), around the total's line, or else the place's, or else
 * the page's last line, where a details page writes its control on. Each only where the page shows
 * it, as the page writes it; undefined where it shows neither.
 */
export function bookingShownIn(text: string): BookingShown | undefined {
  // The page's lines as `slotOf` reads them: a page's flat text breaks at a sentence's end too.
  const lines = linesOf(text).map((line) => line.trim());
  const placeLine = lines
    .filter((line) => line.length <= 120)
    .find((line) => bookingPlace.test(line));
  const place = pageWords(
    bookingPlace.exec(placeLine ?? "")?.groups?.place ?? "",
    80
  );
  const slot = slotOf(text, placeLine ?? lines.at(-1) ?? "").flatMap(
    (line) => pageWords(line, 80) ?? []
  );
  if (place === undefined && slot.length === 0) return undefined;
  const shown: BookingShown = {};
  if (place !== undefined) shown.place = place;
  if (slot.length > 0) shown.slot = slot;
  return shown;
}

/**
 * Where a reading of a page puts a booking, before any press that commits them. Read off the
 * reading as the browser wrote it; `quoted` is what each of the page's own words the row quotes
 * goes out as (its lines and its button), or nothing to leave it out (SCV-PV3: a page the screen
 * held quotes none). The stage, the total and the slots are code's shapes and always kept.
 */
export function stageOfPage(
  snapshot: Pick<PageSnapshot, "url" | "text" | "elements"> &
    Partial<Pick<PageSnapshot, "title" | "signals" | "status" | "tree">>,
  quoted: (words: string) => string | undefined = (words) => words
): StageOutcome | undefined {
  const host = hostOfAddress(snapshot.url);
  if (host === undefined || host === "") return undefined;
  // A block, an error or a check is no stage: never "Stopped at the options" on it (RR1).
  if (
    pageVerdict({ ...snapshot, title: snapshot.title ?? "" }).verdict !== "ok"
  ) {
    return undefined;
  }
  const merchant = siteOf(host);
  // A list of sellers, each with its own price, is choosing where to buy: the options, with no
  // total, and never a review page (RR2: Google's "Book with …" page read as one, at ₹65,300).
  // So is a list of rooms, each with its own "Reserve" (F28: agoda.com's room list, under its
  // "Review score" line, read as the review page at its cheapest room's Rs.578).
  const sellers = listsSellers(snapshot.elements) || listsChoices(snapshot);
  const total = sellers ? "" : totalIn(snapshot.text);
  const fields = snapshot.elements.filter(personalField);
  const empty = fields.some(
    (field) => field.value === undefined || field.value.trim() === ""
  );
  const control = sellers ? undefined : snapshot.elements.find(commitControl);
  // A cart that holds it, with its total and at most a way on to the checkout, is the cart and not
  // a review page: Cradleworks's drawer, "(1) Item in your cart … Estimated Total ₹8,498 … Check
  // Out", was "Stopped at the options" on the live cot run of 2026-11-09 (RR4).
  // Only the cart's own total line, never a price the page shows: a store's header says "Your Cart"
  // on every page, and the live cot's product page read as a cart with a price as its total (XB8).
  const cartTotal = cartHolds.test(snapshot.text)
    ? cartTotalIn(snapshot.text)
    : "";
  const cart =
    cartTotal !== "" && (control === undefined || towardCheckout(control.name));
  const stage: StageOutcome["stage"] =
    fields.length > 0 && empty
      ? "details"
      : cart
        ? "cart"
        : total !== "" && control !== undefined && saysItReviews(snapshot)
          ? "review"
          : fields.length > 0
            ? "details"
            : "search";
  const shownButton =
    stage === "review" && control !== undefined
      ? pageWords(control.name, 60)
      : undefined;
  const button = shownButton === undefined ? undefined : quoted(shownButton);
  // A search page's figure is no total: only a cart's own total line, or the one due on a details
  // or review page, is one. Amazon's cart read as a search at a suggested lotion's ₹999 M.R.P. (XJ6).
  const shown = stage === "cart" ? cartTotal : stage === "search" ? "" : total;
  const lines =
    (stage === "cart" || stage === "review") && shown !== ""
      ? priceLinesIn(linesOfPage(snapshot), shown).flatMap((line) => {
          const words = pageWords(line, 100);
          const said = words === undefined ? undefined : quoted(words);
          return said === undefined ? [] : [said];
        })
      : [];
  const slots = stage === "search" ? openSlotsOf(snapshot.elements) : [];
  const read: StageOutcome = {
    stage,
    merchant,
    total: shown === "" ? null : shown,
    currency: shown === "" ? null : currencyOf(shown, snapshot.text),
    what_is_left: leftAt(stage, button),
  };
  const outcome = slots.length >= 2 ? { ...read, slots } : read;
  return lines.length > 0 ? { ...outcome, lines } : outcome;
}

/** Where a bound press left it: confirmed only with a receipt, otherwise unconfirmed (VC1). */
export function stageAfterPress(input: {
  readonly url: string;
  readonly button: string;
  readonly total: string;
  readonly pageText: string;
  readonly confirmed: boolean;
  readonly quote?: string | undefined;
}): StageOutcome {
  const host = hostOfAddress(input.url) ?? "";
  const stage = input.confirmed ? "confirmed" : "unconfirmed";
  const pressed = pageWords(input.button, 120);
  // Its own last full stop goes, since the line around it closes the quote.
  const quote =
    input.quote === undefined
      ? undefined
      : pageWords(input.quote.replace(/[.。]+\s*$/u, ""), 160);
  const outcome: StageOutcome = {
    stage,
    merchant: siteOf(host) || "the site",
    total: input.total === "" ? null : input.total,
    currency:
      input.total === "" ? null : currencyOf(input.total, input.pageText),
    what_is_left: leftAt(stage),
  };
  return stageOutcomeSchema.parse({
    ...outcome,
    pressed,
    page_says: input.confirmed ? undefined : quote,
  });
}

/**
 * The stage a run is at after a new one is read: a press's outcome stands for the rest of the run,
 * and otherwise the furthest stage reached, a fresher reading at the same stage replacing it.
 */
export function furthestStage(
  had: StageOutcome | undefined,
  now: StageOutcome | undefined
) {
  if (now === undefined) return had;
  if (had === undefined) return now;
  if (had.stage === "confirmed" || had.stage === "unconfirmed") {
    return now.stage === "confirmed" || now.stage === "unconfirmed" ? now : had;
  }
  return rank[now.stage] >= rank[had.stage] ? now : had;
}

/** A page's own way past its menu, which a press can bring into view and which says nothing. */
const skipLink = /^skip to\b/iu;
/**
 * A page's script, where a frame gives its source as text: never what the page said to them. A
 * checkout's frame was quoted as "(function () { if (location.hash === '#no-network') …" on the
 * live audit of 2026-11-10 (decision FS11).
 */
const readsAsCode =
  /\bfunction\s*\(|=>\s*[{(]|\b(?:document|window|location)\.[a-z]|\b(?:const|let|var)\s+[\w$]+\s*=|[;{}]\s*(?:if|for|return|const|let|var)\b/u;
/** A line about the cart a press filled: what is in it, what it comes to, where it is. */
const cartLine =
  /(?<![\p{L}\p{N}])(?:cart|bag|basket|trolley|added|subtotal|items?|warenkorb|panier|carrello|carrito|carrinho|winkelwagen|sepet|कार्ट)(?![\p{L}\p{N}])|カート|购物车|購物車/iu;

/**
 * What a bound press's page says, in a short quote for the person: the first line it newly shows
 * that reads as a failure or not done yet; for a press that adds to a cart, the first new line
 * about the cart, what is in it or what it comes to (decision BR6: a store's menu once came back
 * as what changed); else the first new line that is not the page's own skip link; else its title.
 */
export function pageSaysOf(input: {
  readonly added: string;
  readonly title: string;
  readonly flagged: (line: string) => boolean;
  /** The button pressed, so a cart's press is said by what the cart shows. */
  readonly button?: string | undefined;
}) {
  const lines = input.added
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        /[\p{L}\p{N}]/u.test(line) &&
        !skipLink.test(line) &&
        !readsAsCode.test(line)
    );
  const cart =
    input.button !== undefined && addsToCart({ name: input.button })
      ? lines.find((line) => cartLine.test(line))
      : undefined;
  const line = lines.find(input.flagged) ?? cart ?? lines[0] ?? input.title;
  return pageWords(line, 140);
}

/** The words of the person-facing line for a stage, by the copy's templates, or none. */
export function stageWords(
  copy: {
    readonly stageSearch: string;
    readonly stageCart: string;
    readonly stageCartNoTotal: string;
    readonly stageDetails: string;
    readonly stageReview: string;
    readonly stageReviewNoTotal: string;
    readonly pressUnconfirmed: string;
    readonly pressUnconfirmedNoQuote: string;
    /** Said after a total over the cap they named, "That's over your {{cap}}." (PO2). */
    readonly stageOverCap?: string | undefined;
    /** The times a reservation page offers, after its options line (F28). */
    readonly stageSlots: string;
  },
  stage: StageOutcome,
  /** The price on the card they said yes to, for a pick taken up from one (XB8). */
  cardPrice?: string,
  /** The most they said they would pay, in their own words, "under ₹70k" (PO2). */
  cap?: ReadAmount
):
  | {
      readonly template: string;
      readonly values: ReadonlyMap<string, string>;
    }
  | undefined {
  const total = shownTotal(stage);
  const values = new Map([["merchant", stage.merchant]]);
  if (total !== undefined) values.set("total", total);
  values.set("button", stage.pressed ?? "the button");
  if (stage.page_says !== undefined) values.set("quote", stage.page_says);
  // A total that is not the card's price says both, so neither reads as a mistake (XB8): the live
  // cot run said a cart total of ₹12,996 against a card of ₹9,298, and explained neither.
  const differs =
    cardPrice !== undefined &&
    total !== undefined &&
    !sameAmount(cardPrice, total);
  if (differs) values.set("card", cardPrice);
  // A total over the cap they named is said beside it, never left for them to work out (PO2).
  const over =
    cap !== undefined &&
    total !== undefined &&
    copy.stageOverCap !== undefined &&
    overSpendCap(total, cap);
  if (over) values.set("cap", cap.written);
  // The total explained line by line where the page says what it is made of (leftover 11), and
  // only where those lines come to it: lines that do not are left out, whoever reported them (XD9).
  const explained = (template: string) =>
    `${
      stage.lines === undefined ||
      total === undefined ||
      !linesMakeTotal(stage.lines, total)
        ? template
        : `${template} It's made of: ${stage.lines.join("; ").replaceAll("{{", "{ {")}.`
    }${differs ? " The card showed {{card}} for it." : ""}${
      over ? ` ${copy.stageOverCap ?? ""}` : ""
    }`;
  switch (stage.stage) {
    case "search":
      // The times the page offers, so the one they asked for can be taken to its booking (F28).
      if (stage.slots !== undefined && stage.slots.length >= 2) {
        values.set("slots", stage.slots.join(", "));
        return {
          template: `${copy.stageSearch} ${copy.stageSlots}`,
          values,
        };
      }
      return { template: copy.stageSearch, values };
    case "cart":
      return {
        template:
          total === undefined
            ? copy.stageCartNoTotal
            : explained(copy.stageCart),
        values,
      };
    case "details":
      return { template: copy.stageDetails, values };
    case "review":
      return {
        template:
          total === undefined
            ? copy.stageReviewNoTotal
            : explained(copy.stageReview),
        values,
      };
    case "unconfirmed":
      return {
        template:
          stage.page_says === undefined
            ? copy.pressUnconfirmedNoQuote
            : copy.pressUnconfirmed,
        values,
      };
    case "confirmed":
      return undefined;
  }
  return undefined;
}
