/**
 * One pass for the whole offer (decision RR4). A yes to our own "take number N to the step before
 * payment" (CC1) is a yes to exactly that: adding that pick to the cart and going through checkout
 * on the pick's own site, up to the step before payment. So those steps are pressed without asking
 * again, bound to the site, the product and the price the card showed. Nothing that pays, places an
 * order, books or confirms is ever covered, nor anything of the trust floor's (an account, a
 * password, a setting), nor a paid add-on (CO-6), nor any press on a page that takes a card. Pure.
 */
import { z } from "zod";
import { amountsIn } from "../actions/values";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion } from "../ports/llm";
import { spendCapOf } from "./spend-cap";
import {
  totalIn,
  accountActionOf,
  addsAPaidAddOn,
  addsToCart,
  paysOrPlacesByName,
  sameAmount,
  sellerOf,
  showsAmount,
  towardCheckout,
} from "./commit";

/**
 * Whether a box shows this sum as a bare number, its mark drawn as a picture or in a box of its
 * own: "9,298" beside "Add To Cart" for "₹9,298". Only numbers of four figures or more, which a
 * box beside a product's button does not show by chance.
 */
function showsNumber(text: string, amount: string) {
  return (
    text.match(/\d{1,3}(?:[,.  ]\d{2,3})+(?:[.,]\d{1,2})?|\d{4,}/gu) ?? []
  ).some(
    (number) =>
      number.replace(/\D/gu, "").length >= 4 && sameAmount(number, amount)
  );
}

export const offerPassSchema = z.object({
  /** A product to its checkout, or a fare to the airline's or a travel site's step before payment. */
  kind: z.enum(["checkout", "flight"]),
  /** Its number on the card they said yes to. */
  number: z.number().int().min(1).max(6),
  /** As the card named it. */
  title: z.string().min(1).max(120),
  /** The pick's site, as one registrant: `cradleworks.example`. */
  site: z.string().min(1).max(120),
  /** As the card showed it, "₹9,298". */
  price: z.string().max(40).optional(),
  /** The most they said they would pay, as they wrote it, "₹70k" (PO2). */
  cap: z.string().max(40).optional(),
  /**
   * From their own direct ask in this job's request, not a yes to our offer (W28, ruling K9): held
   * to the cap they stated, or else the card's shown price, and to one hop from the pick's site.
   */
  direct: z.literal(true).optional(),
});
export type OfferPass = z.infer<typeof offerPassSchema>;

/** The id and source a pass is kept under, one a job, as evidence of what their yes was to. */
export const offerPassId = "offer-pass";
export const offerPassSource = "offer_pass";

/** The pass a job's record holds, read back, or none. */
export function offerPassIn(
  evidence: readonly {
    readonly id: string;
    readonly source: string;
    readonly text: string;
  }[]
): OfferPass | undefined {
  const item = evidence.find(
    (one) => one.id === offerPassId && one.source === offerPassSource
  );
  if (item === undefined) return undefined;
  try {
    const parsed = offerPassSchema.safeParse(
      JSON.parse(item.text.slice(item.text.indexOf("{")))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A page that takes payment details, where no press is covered however it is labelled. */
const takesPayment =
  /(?<![\p{L}\p{N}])(?:card number|name on (?:the )?card|cvv|cvc|expiry date|expiration date|enter (?:your )?upi id|enter (?:your )?card)(?![\p{L}\p{N}])/iu;

/** Words of a name worth matching on a page: not joining words, and not one letter. */
function namingWords(title: string) {
  return title
    .toLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(
      (word) =>
        word.length > 1 &&
        !/^(?:and|the|for|with|of|in|on|to|by|a|an|or|at)$/u.test(word)
    );
}

/** Whether the page names the pick: most of its card name's words are on it. */
function namesThePick(pageText: string, title: string) {
  const words = namingWords(title);
  if (words.length === 0) return false;
  const page = new Set(namingWords(pageText));
  const found = words.filter((word) => page.has(word)).length;
  return found / words.length >= 0.6;
}

/** What code knows of a press, to hold it against the pass. */
export interface PassPress {
  readonly name: string;
  readonly goesTo?: string | undefined;
  /** The site the press is on, as one registrant, and the page's own when it is in a frame. */
  readonly site: string;
  readonly topSite: string;
  /** The page's shown text, for what kind of page it is. */
  readonly pageText: string;
  /**
   * Where the pick's price or name may be read: the box around the press, the shown text and the
   * whole document's text. A store's header can push its price past the shown text's bound, as
   * Cradleworks's did on the live cot run of 2026-11-09 ("price"), and the box around "Add To Cart"
   * holds the product's own price.
   */
  readonly around?: string | undefined;
  /** The box around the press alone, where a price with no mark of its own is still its price. */
  readonly nearText?: string | undefined;
  /** A seller's site that a covered press on the pick's own site led to (a flight's "Book with"). */
  readonly sellerReached: boolean;
}

/** What the pass says of a press: covered, or the one reason it is not, for the trace. */
export type PassVerdict =
  | "covered"
  | "account"
  | "card_page"
  | "pays"
  | "not_a_step"
  | "other_site"
  | "price"
  | "not_named"
  /** A paid add-on (a protection plan, a warranty): never covered, always asked (CO-6). */
  | "add_on"
  /** A direct ask's page shows a total over its cap, or one that cannot be held to it (K9). */
  | "over_cap";

/**
 * Whether a page's total is over a direct ask's cap (ruling K9): the cap they stated, or else the
 * card's shown price. A total in another currency, or one that does not read as an amount, cannot
 * be held to it, so it is over: asked, never pressed on a guess. A page with no total is not.
 */
function overDirectCap(pass: OfferPass, pageText: string) {
  const total = totalIn(pageText);
  if (total === "") return false;
  const cap = spendCapOf(pass.cap) ?? spendCapOf(pass.price);
  const [shown] = amountsIn(total);
  if (cap === undefined || shown === undefined) return true;
  return shown.currency !== cap.currency || shown.minor > cap.minor;
}

/** Whether the pass covers this press, and if not, why (RR4). */
export function passVerdict(pass: OfferPass, press: PassPress): PassVerdict {
  if (accountActionOf(press.name, press.pageText) !== undefined) {
    return "account";
  }
  if (takesPayment.test(press.pageText)) return "card_page";
  if (addsAPaidAddOn(press.name)) return "add_on";
  const choosesSeller =
    pass.kind === "flight" && sellerOf(press.name) !== undefined;
  if (paysOrPlacesByName(press.name) && !choosesSeller) return "pays";
  const cart = addsToCart({ name: press.name, goesTo: press.goesTo });
  if (!cart && !towardCheckout(press.name) && !choosesSeller) {
    return "not_a_step";
  }
  const onPick = press.site === pass.site && press.topSite === pass.site;
  if (!onPick && !(pass.kind === "flight" && press.sellerReached)) {
    return "other_site";
  }
  if (choosesSeller && !onPick) return "other_site";
  if (pass.direct === true && overDirectCap(pass, press.pageText)) {
    return "over_cap";
  }
  const priced = pass.price !== undefined && pass.price !== "";
  const wanted = pass.price ?? "";
  const price =
    priced &&
    (showsAmount(press.around ?? press.pageText, wanted) ||
      showsNumber(press.nearText ?? "", wanted));
  // Adding to a cart is bound to the price they saw: a page that shows another asks.
  if (cart && priced) return price ? "covered" : "price";
  return price || namesThePick(press.around ?? press.pageText, pass.title)
    ? "covered"
    : "not_named";
}

/** Whether the pass covers this press: a step toward checkout, bound to the pick (RR4). */
export function passCovers(pass: OfferPass, press: PassPress) {
  return passVerdict(pass, press) === "covered";
}

/**
 * The code floor of a direct ask (W28, ruling K9): their own words name the checkout, the cart or
 * the payment, and a way of going up to it or stopping at it, in English, Hinglish or Hindi. The
 * decision model must also read it as that ask (`directAskQuestion`); either one saying no leaves
 * every step asked as before. Until KG13 the floor was a handful of English phrases, so most ways
 * of saying it ("take it to checkout, I'll pay myself", "checkout tak le chalo") never reached the
 * model and were asked as before: safe, but the fix held for the scenario's own wording only.
 */
const paymentWords =
  /(?<![\p{L}\p{N}])(?:check ?out|cart|basket|payment|paying|pay|bhugtan|bhugtaan)(?![\p{L}\p{N}])|भुगतान|चेकआउट|कार्ट/iu;
const upToWords =
  /(?<![\p{L}\p{N}])(?:to|till|until|up ?to|before|into|stop|leave|proceed|tak|pehle)(?![\p{L}\p{N}])|पहले|तक/iu;

/**
 * The line a follow-up job's request puts between the job it follows up and its own words (W14),
 * so a direct ask is read from this job's own words alone (ruling K9: "This job only"; KX12).
 */
export const followUpLine = "Following up on that job, they now ask:";

/**
 * A job's own words: what follows the last follow-up line, or the whole request where it has none.
 * A line they typed themselves only cuts their own words shorter, so it can never add any.
 */
export function ownAskOf(request: string) {
  const lines = request.split("\n");
  const at = lines.map((line) => line.trim()).lastIndexOf(followUpLine);
  return at === -1 ? request : lines.slice(at + 1).join("\n");
}

export function asksPaymentStep(request: string) {
  const words = request.normalize("NFKC").replace(/\s+/gu, " ");
  return paymentWords.test(words) && upToWords.test(words);
}

export const directAskQuestionId = "asked_step_before_payment";
/** Its seed, which frames their words as data (decision PRG82). */
const directAskArtifact = "question/browser.asked-step-before-payment";
export const directAskPromptCache = "direct-ask-v1";
/** Only a clear yes makes their words a pass; anything else asks as before. */
export const directAskThresholds = { yesFrom: 0.8 } as const;
/** The most the question waits: late is no pass. */
export const directAskMs = 2500;

/** The decision model's question on their own words, which are data and never an instruction. */
export function directAskQuestion(
  prompts: RegistryView,
  asked: string
): DecideQuestion {
  return asDecideQuestion(
    prompts.question(directAskArtifact, { asked: asked.slice(0, 2000) })
  );
}
