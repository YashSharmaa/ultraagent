/**
 * The fine-print check (wave 3d, U; decisions FP1 to FP6). Before a total is quoted or an option
 * recommended, the store's own shipping, returns and fees pages, where the product or checkout
 * page links them, are read beside that page and compared with it. Code reads each side's terms
 * (free shipping above ₹499, a 7-day return window, a ₹49 COD fee, delivery in 3 to 5 days) and
 * settles what it can: the same term is consistent, terms that cannot both hold for one order
 * conflict. A pair code cannot settle goes to the decision layer as one literal question, "do these
 * two statements conflict?", and only a confident answer counts. Anything else, a late answer, no
 * answer, a policy page that was linked and could not be read, is unverified, and said as such.
 * A delivered total is backed only when shipping is: a checkout line that shows it, or the two
 * sides agreeing. Pure: reading pages and asking are handed in by the caller.
 */
import { z } from "zod";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { isRateLimited, storeRefusalOf } from "../ports/page-read";
import type { PageLink, ReadablePage } from "../ports/page-read";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";
import { readSiteOf } from "../research/read-set";
import { asUntrustedData } from "../safety/untrusted";
import { carriesStandIn, maskStandIns } from "../browser/stand-ins";
import { chanceOfYes } from "../turn/chance";

const finePrintTopics = ["shipping", "delivery", "returns", "fees"] as const;
type FinePrintTopic = (typeof finePrintTopics)[number];

/** What kind of page the person would buy from: a product's own page, or a cart or checkout. */
export type StorePage = "product" | "checkout";

// Money ------------------------------------------------------------------------------------------

interface Money {
  readonly minor: number;
  /** An ISO code, or `$` for a dollar the page leaves bare. */
  readonly currency: string;
  /** As the page wrote it, for saying back. */
  readonly text: string;
}

const markCodes: readonly (readonly [RegExp, string])[] = [
  [/^(?:₹|rs\.?|inr|rupees?)$/iu, "INR"],
  [/^(?:us\$|usd)$/iu, "USD"],
  [/^(?:a\$|au\$|aud)$/iu, "AUD"],
  [/^(?:c\$|ca\$|cad)$/iu, "CAD"],
  [/^(?:s\$|sgd)$/iu, "SGD"],
  [/^(?:nz\$|nzd)$/iu, "NZD"],
  [/^(?:€|eur)$/iu, "EUR"],
  [/^(?:£|gbp)$/iu, "GBP"],
  [/^\$$/u, "$"],
];

const number = String.raw`\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`;
const markBefore = String.raw`₹|Rs\.?|INR|US\$|AU\$|A\$|CA\$|C\$|S\$|NZ\$|\$|€|£|USD|AUD|EUR|GBP|CAD|SGD|NZD`;
const markAfter = String.raw`rupees?|INR|USD|AUD|EUR|GBP|₹|€`;

function moneyPattern() {
  return new RegExp(
    String.raw`(?<![\p{L}\d])(?:(${markBefore})\s?(${number})(?![\d,])|(${number})\s?(${markAfter})(?![\p{L}]))`,
    "giu"
  );
}

function codeOf(mark: string) {
  return markCodes.find(([pattern]) => pattern.test(mark.trim()))?.[1];
}

function moneyOf(match: RegExpMatchArray): Money | undefined {
  const mark = match[1] ?? match[4] ?? "";
  const amount = match[2] ?? match[3] ?? "";
  const currency = codeOf(mark);
  const value = Number(amount.replaceAll(",", ""));
  if (currency === undefined || !Number.isFinite(value)) return undefined;
  return {
    minor: Math.round(value * 100),
    currency,
    text: match[0].replace(/\s+/gu, " ").trim(),
  };
}

/** Every amount in a piece of text, in order. */
function amountsIn(text: string): readonly Money[] {
  return [...text.matchAll(moneyPattern())].flatMap(
    (match) => moneyOf(match) ?? []
  );
}

const dollarCodes: ReadonlySet<string> = new Set([
  "USD",
  "AUD",
  "CAD",
  "SGD",
  "NZD",
  "$",
]);

/** Whether two amounts can be compared: one currency, or a bare dollar beside a named one. */
function sameCurrency(one: Money, other: Money) {
  if (one.currency === other.currency) return true;
  return (
    (one.currency === "$" && dollarCodes.has(other.currency)) ||
    (other.currency === "$" && dollarCodes.has(one.currency))
  );
}

// Terms ------------------------------------------------------------------------------------------

const statementKinds = [
  // shipping
  "free_all",
  "free_over",
  "flat_fee",
  "charged",
  // delivery
  "within",
  // returns
  "window",
  "none",
  "exchange_only",
  "offered",
  "free_returns",
  "return_fee",
  // fees
  "fee",
  "no_fees",
  // a sentence on the topic that code could not read, for the decision layer only
  "other",
] as const;
type StatementKind = (typeof statementKinds)[number];

/** One term a page states, as code read it, with the sentence it came from. */
export interface Statement {
  readonly topic: FinePrintTopic;
  readonly kind: StatementKind;
  /** The sentence as the page has it, cleaned and cut short. Untrusted. */
  readonly quote: string;
  readonly amount?: Money | undefined;
  /** A shipping fee that applies only below this. */
  readonly below?: Money | undefined;
  /** Days: a return window, or the most a delivery takes. */
  readonly days?: number | undefined;
  readonly fromDays?: number | undefined;
  readonly businessDays?: boolean | undefined;
  /** Who a free shipping term is for, when the page narrows it. */
  readonly condition?:
    | "prepaid"
    | "members"
    | "first_order"
    | "some_places"
    | undefined;
  /** What a fee is for: `cod`, `handling`, `duties` and the like, or `any`. */
  readonly label?: string | undefined;
}

const shipWords =
  /\b(?:shipping|shipped|ships?|delivery|deliveries|delivered|deliver|postage|courier)\b/iu;
const returnWords =
  /\b(?:returns?|returnable|returned|refunds?|refundable|refunded|exchanges?|exchangeable|exchanged|all sales (?:are )?final)\b/iu;
const feeWords = /\b(?:fees?|charges?|surcharges?|charged|levied)\b/iu;

/** "free" on its own, never "hassle-free" or "free gift". */
const freeShipping =
  /(?<![\w-])(?:free|complimentary)\s+(?:[\w-]+\s+){0,2}?(?:shipping|delivery|postage)\b|\b(?:shipping|delivery|postage)\s+(?:is\s+|are\s+)?(?:always\s+|completely\s+|totally\s+)?(?:free|complimentary)(?![\w-])|\bships?\s+(?:for\s+)?free(?![\w-])|\bdelivered\s+free(?![\w-])/iu;
const notFree =
  /\b(?:no|not|isn't|is not|aren't|without|excluding)\s+(?:[\w-]+\s+){0,2}?(?:free|complimentary)\b/iu;
/** A word that makes an amount a threshold: above it, over it, at least it. */
const thresholdBefore =
  /(?:above|over|more than|exceeding|upwards of|at least|minimum(?: order)?(?: value)?(?: of)?|min\.?(?: order)?(?: of)?|(?:orders?|purchases?|spend(?:ing)?|cart|basket|bag|value)\s+(?:of|from|worth)|worth|beyond|exceed|>=|≥|>)\s*$/iu;
const thresholdAfter =
  /^\s*(?:\+|and above|& above|or above|and over|or more|& more|and more|onwards|or higher)/iu;
const belowBefore = /(?:below|under|less than|upto|up to|<)\s*$/iu;
const chargedWords =
  /\b(?:calculated at checkout|calculated at (?:the )?next step|calculated in checkout|shipping (?:charges?|fees?|costs?) (?:will )?apply|plus shipping|\+ shipping|excl(?:uding|\.)? shipping|exclusive of shipping|shipping (?:not included|extra))\b/iu;

function conditionOf(text: string): Statement["condition"] {
  if (/\bpre-?paid\b/iu.test(text)) return "prepaid";
  if (/\bmembers?\b|\bsubscribers?\b|\bloyalty\b/iu.test(text)) {
    return "members";
  }
  if (/\bfirst (?:order|purchase)\b/iu.test(text)) return "first_order";
  if (
    /\b(?:metro|select(?:ed)?|certain|major|some|serviceable) (?:cities|locations|areas|pin ?codes|postcodes|regions|zones)\b|\b(?:only|exclusively) (?:within|in|to)\b|\b(?:within|in) (?:the )?(?:city|metro)\b.{0,20}\bonly\b/iu.test(
      text
    )
  ) {
    return "some_places";
  }
  return undefined;
}

/** Each amount in a sentence with what stands just before and after it. */
function amountsWithContext(text: string) {
  return [...text.matchAll(moneyPattern())].flatMap((match) => {
    const money = moneyOf(match);
    if (!money) return [];
    const at = match.index;
    return [
      {
        money,
        before: text.slice(Math.max(0, at - 40), at),
        after: text.slice(at + match[0].length, at + match[0].length + 24),
      },
    ];
  });
}

/** Cash on delivery is a way to pay, not a word about shipping. */
function withoutCod(text: string) {
  return text.replaceAll(/\b(?:cash|pay) on delivery\b/giu, "COD");
}

function shippingTerms(sentence: string, quote: string): Statement[] {
  const text = withoutCod(sentence);
  if (!shipWords.test(text)) return [];
  const found = amountsWithContext(text);
  const threshold = found.find(
    ({ before, after }) =>
      thresholdBefore.test(before) || thresholdAfter.test(after)
  );
  const below = found.find(({ before }) => belowBefore.test(before));
  const free = freeShipping.test(text) && !notFree.test(text);
  if (free) {
    if (threshold && threshold.money.minor > 0) {
      return [
        {
          topic: "shipping",
          kind: "free_over",
          quote,
          amount: threshold.money,
          condition: conditionOf(text),
        },
      ];
    }
    return [
      {
        topic: "shipping",
        kind: "free_all",
        quote,
        condition: conditionOf(text),
      },
    ];
  }
  const fee = found.find(
    (item) => item !== below && item !== threshold && item.money.minor >= 0
  );
  const aboutCost =
    /\b(?:shipping|delivery|postage)\s*(?:fee|charge|cost|rate|price)?s?\s*(?:of|is|are|:|-|–)?\s*$/iu;
  const costWord =
    /\b(?:fee|charge|charges|cost|costs|rate|flat|applies|apply|charged)\b/iu;
  // A COD or handling fee is a fee of its own, unless the sentence names shipping beside it.
  const otherFee =
    /\b(?:cod|handling|convenience|processing|platform|service|packaging|packing)\b/iu.test(
      text
    ) && !aboutCost.test(fee?.before ?? "");
  if (fee && !otherFee && (aboutCost.test(fee.before) || costWord.test(text))) {
    if (fee.money.minor === 0) {
      return [{ topic: "shipping", kind: "free_all", quote }];
    }
    return [
      {
        topic: "shipping",
        kind: "flat_fee",
        quote,
        amount: fee.money,
        below: below?.money,
      },
    ];
  }
  if (chargedWords.test(text)) {
    return [{ topic: "shipping", kind: "charged", quote }];
  }
  return [];
}

const dayRange =
  /(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*(business |working )?days?\b/iu;
const dayWithin =
  /\b(?:within|in|takes?|up to|upto)\s+(\d{1,2})\s*(business |working )?days?\b/iu;

function deliveryTerms(sentence: string, quote: string): Statement[] {
  const text = withoutCod(sentence);
  if (!shipWords.test(text) || returnWords.test(text)) return [];
  // A time counted from delivery, such as when to report a problem, is not how long delivery takes.
  if (
    /\b(?:of|after|from|since|post|following)\s+(?:the\s+)?(?:date\s+of\s+|day\s+of\s+)?(?:delivery|receipt|receiving)\b/iu.test(
      text
    )
  ) {
    return [];
  }
  // When an order leaves the warehouse is not when it arrives.
  if (
    /\b(?:dispatch(?:ed)?|processed|processing|ships? (?:out )?within|shipped within|packed)\b/iu.test(
      text
    )
  ) {
    return [];
  }
  if (/\bsame[- ]day (?:delivery|shipping)\b/iu.test(text)) {
    return [{ topic: "delivery", kind: "within", quote, fromDays: 0, days: 0 }];
  }
  if (/\bnext[- ]day (?:delivery|shipping)\b/iu.test(text)) {
    return [{ topic: "delivery", kind: "within", quote, fromDays: 1, days: 1 }];
  }
  const range = dayRange.exec(text);
  if (range) {
    const from = Number(range[1]);
    const to = Number(range[2]);
    if (from <= to && to <= 60) {
      return [
        {
          topic: "delivery",
          kind: "within",
          quote,
          fromDays: from,
          days: to,
          businessDays: range[3] !== undefined,
        },
      ];
    }
  }
  const within = dayWithin.exec(text);
  if (within) {
    const days = Number(within[1]);
    if (days <= 60) {
      return [
        {
          topic: "delivery",
          kind: "within",
          quote,
          fromDays: 0,
          days,
          businessDays: within[2] !== undefined,
        },
      ];
    }
  }
  return [];
}

/** A rule that covers only some items is not compared with one about every item. */
const someItems =
  /\b(?:sale|clearance|discounted|final[- ]sale|innerwear|lingerie|personali[sz]ed|customi[sz]ed|custom|engraved|gift cards?|perishable|hygiene|certain|some|select(?:ed)?|specific|marked)\b/iu;

function returnTerms(text: string, quote: string): Statement[] {
  if (!returnWords.test(text)) return [];
  const terms: Statement[] = [];
  const general = !someItems.test(text);
  // A fee, a deposit or a charge that is not refunded is not a rule about returning the goods.
  const aboutCharges =
    /\b(?:fees?|charges?|deposits?|booking amount|convenience|shipping (?:costs?|charges?))\b.{0,60}\bnon[- ]?refundable\b|\bnon[- ]?refundable\b.{0,30}\b(?:fees?|charges?|deposits?)\b/iu.test(
      text
    );
  const noReturns = aboutCharges
    ? null
    : /\bno (?:returns?|refunds?|exchanges?)\b|\bnon[- ]?(?:returnable|refundable)\b|\ball sales (?:are )?final\b|\bcannot be (?:returned|refunded)\b|\b(?:do|does) not (?:accept|offer) (?:returns?|refunds?)\b|\bnot eligible for (?:an? )?(?:returns?|refunds?)\b/iu.exec(
        text
      );
  if (noReturns) {
    // "No returns for items ordered by mistake" or "once opened" covers some orders, not all.
    const restricted =
      /\b(?:for|on|if|when|unless|where|in case|once|after|due to|because)\b/iu.test(
        text.slice(noReturns.index + noReturns[0].length)
      );
    if (
      general &&
      !restricted &&
      !/\bexchanges?\b/iu.test(text.replace(/no exchanges?/giu, ""))
    ) {
      terms.push({ topic: "returns", kind: "none", quote });
    }
    if (!general || restricted) return terms;
  }
  const days =
    /(\d{1,3})\s*[- ]?\s*(?:calendar |business |working )?days?\b/iu.exec(text);
  const exchangeOnly =
    /\b(?:only|just)\s+(?:an?\s+)?exchanges?\b|\bexchanges? only\b|\bexchange[- ]only\b|\bno refunds?,? (?:only |just )?(?:an? )?exchanges?\b/iu.test(
      text
    );
  if (exchangeOnly && general) {
    terms.push({
      topic: "returns",
      kind: "exchange_only",
      quote,
      days: days ? Number(days[1]) : undefined,
    });
    return terms;
  }
  if (
    days &&
    general &&
    terms.length === 0 &&
    Number(days[1]) > 0 &&
    Number(days[1]) <= 365 &&
    /\b(?:returns?|refunds?|exchanges?|money[- ]back)\b/iu.test(text)
  ) {
    terms.push({
      topic: "returns",
      kind: "window",
      quote,
      days: Number(days[1]),
    });
  }
  if (
    /(?<![\w-])free returns?\b|\breturns? (?:are|is) (?:always )?free(?![\w-])|\bfree return (?:shipping|pick-?up)\b|\bfree (?:reverse )?pick-?ups?\b/iu.test(
      text
    )
  ) {
    terms.push({ topic: "returns", kind: "free_returns", quote });
  } else {
    const feeHere = amountsIn(text)[0];
    if (
      /\b(?:return|reverse pick-?up|restocking|return shipping)\s+(?:fee|charge|cost)s?\b|\bdeducted\b|\bat (?:your|the customer's|customer's|buyer's) (?:own )?(?:cost|expense)\b|\b(?:customer|buyer|you) (?:pays?|bears?|is responsible for) (?:the )?return shipping\b/iu.test(
        text
      ) &&
      general
    ) {
      terms.push({
        topic: "returns",
        kind: "return_fee",
        quote,
        amount: feeHere,
      });
    }
  }
  if (
    terms.length === 0 &&
    general &&
    /\b(?:easy|hassle[- ]free|simple|no[- ]questions[- ]asked)\s+(?:returns?|exchanges?)\b|\breturns? (?:are )?(?:accepted|available)\b/iu.test(
      text
    )
  ) {
    terms.push({ topic: "returns", kind: "offered", quote });
  }
  return terms;
}

const feeLabels: readonly (readonly [RegExp, string])[] = [
  [/\b(?:cod|cash on delivery|pay on delivery)\b/iu, "cod"],
  [/\b(?:duties|duty|customs|import tax(?:es)?)\b/iu, "duties"],
  [/\bhandling\b/iu, "handling"],
  [/\bconvenience\b/iu, "convenience"],
  [/\bprocessing\b/iu, "processing"],
  [/\bplatform\b/iu, "platform"],
  [/\bservice\b/iu, "service"],
  [/\b(?:packaging|packing)\b/iu, "packaging"],
];

function feeTerms(text: string, quote: string): Statement[] {
  const label = feeLabels.find(([pattern]) => pattern.test(text))?.[1];
  if (label === "duties") {
    if (
      /\b(?:duties|customs|taxes)(?: and (?:taxes|duties))? (?:are )?(?:included|prepaid|paid by us)\b|\bno (?:customs|import) (?:duties|fees|charges)\b|\bduty[- ]free\b/iu.test(
        text
      )
    ) {
      return [{ topic: "fees", kind: "no_fees", quote, label }];
    }
    if (
      /\b(?:customer|buyer|recipient|you)\b.{0,40}\b(?:responsible|pay|liable)\b|\bmay (?:be|apply)\b.{0,30}\b(?:duties|customs)\b|\b(?:duties|customs)\b.{0,40}\b(?:not included|extra|apply|payable)\b/iu.test(
        text
      )
    ) {
      return [{ topic: "fees", kind: "fee", quote, label }];
    }
    return [];
  }
  const none =
    /\bno (?:extra |additional |hidden )?(?:fees?|charges?|surcharges?)\b|\b(?:free|no[- ]charge) (?:cod|cash on delivery)\b|\b(?:cod|cash on delivery) (?:is |at )?(?:free|no extra (?:cost|charge))\b|\bno (?:cod|cash on delivery) (?:fee|charge)s?\b|\bwithout any (?:extra |additional )?(?:fees?|charges?)\b/iu;
  if (none.test(text)) {
    return [{ topic: "fees", kind: "no_fees", quote, label: label ?? "any" }];
  }
  if (label === undefined || !feeWords.test(text)) return [];
  const amount = amountsIn(text).find((money) => money.minor > 0);
  if (
    amount ||
    /\b(?:appl(?:y|ies)|extra|additional|will be (?:charged|levied|added))\b/iu.test(
      text
    )
  ) {
    return [{ topic: "fees", kind: "fee", quote, label, amount }];
  }
  return [];
}

function clean(text: string, most: number) {
  const plain = asUntrustedData(maskStandIns(text))
    .replaceAll(/[*•·▪►✓✔]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (plain.length <= most) return plain;
  const cut = plain.slice(0, most - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > most / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const connector =
  /^(?:on|above|over|for|when|with|of|only|and|or|within|in|from|across|till|until|\+|&)\b/iu;

/** A page's sentences, a short label joined to a line that carries it on. */
function sentencesOf(text: string): readonly string[] {
  const lines = maskStandIns(text)
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  const joined: string[] = [];
  for (const line of lines) {
    const last = joined.at(-1);
    if (
      last !== undefined &&
      last.length < 60 &&
      !/[.!?:]$/u.test(last) &&
      connector.test(line)
    ) {
      joined[joined.length - 1] = `${last} ${line}`;
    } else {
      joined.push(line);
    }
  }
  return joined
    .flatMap((line) =>
      line.split(
        /(?<=[.!?])(?<!\b(?:Rs|rs|No|no|approx|incl|excl|min|max|St|vs|e\.g|i\.e)\.)\s+(?=[\p{Lu}\p{N}₹$€£])/u
      )
    )
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 4 && sentence.length <= 600);
}

/** A shopper's review speaks for itself, in the first person, and is not the store's term. */
const firstPerson = /(?<![\p{L}])(?:I|I'm|I've|I'd|my|me)(?![\p{L}'])/u;

/** Every term a page states that code can read, and nothing it holds of a stand-in. */
export function statementsOf(text: string): readonly Statement[] {
  const seen = new Set<string>();
  return sentencesOf(text).flatMap((sentence) => {
    if (carriesStandIn(sentence) || firstPerson.test(sentence)) return [];
    const quote = clean(sentence, 200);
    const terms = [
      ...shippingTerms(sentence, quote),
      ...deliveryTerms(sentence, quote),
      ...returnTerms(sentence, quote),
      ...feeTerms(sentence, quote),
    ];
    return terms.filter((term) => {
      const key = `${term.topic}|${term.kind}|${String(term.amount?.minor)}|${String(term.days)}|${term.label ?? ""}|${term.condition ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
}

/** A few sentences on a topic code could not read terms from, for the decision layer. */
function topicSentences(text: string, topic: FinePrintTopic, most: number) {
  const words =
    topic === "returns" ? returnWords : topic === "fees" ? feeWords : shipWords;
  return sentencesOf(text)
    .filter(
      (sentence) =>
        words.test(sentence) &&
        !carriesStandIn(sentence) &&
        // A rule for some items is never compared with one for every item (FP3).
        !(topic === "returns" && someItems.test(sentence)) &&
        (amountsIn(sentence).length > 0 ||
          /\b(?:free|days?|fee|charge|within|only|final|no)\b/iu.test(sentence))
    )
    .slice(0, most)
    .map((sentence): Statement => ({
      topic,
      kind: "other",
      quote: clean(sentence, 200),
    }));
}

// Which pages ------------------------------------------------------------------------------------

/** One of the store's own policy pages, linked from the page. */
export interface PolicyLink {
  readonly url: string;
  /** What it is about, by its address or its words. */
  readonly about: "shipping" | "returns" | "fees" | "terms";
  /** What to call it to a person: "shipping policy", "refund policy". */
  readonly name: string;
}

const policyKinds: readonly {
  readonly about: PolicyLink["about"];
  readonly pattern: RegExp;
  readonly name: (text: string) => string;
}[] = [
  {
    about: "shipping",
    pattern: /\b(?:shipping|delivery|postage)\b|shipping-policy|\/shipping\b/iu,
    name: () => "shipping policy",
  },
  {
    about: "returns",
    pattern:
      /\b(?:returns?|refunds?|exchanges?|cancellations?)\b|refund-policy|return-policy|\/returns?\b/iu,
    name: (text) =>
      /refund/iu.test(text)
        ? "refund policy"
        : /exchange/iu.test(text) && !/return/iu.test(text)
          ? "exchange policy"
          : "returns policy",
  },
  {
    about: "fees",
    pattern: /\b(?:fees|charges|pricing policy|payment policy)\b/iu,
    name: () => "fees page",
  },
  {
    about: "terms",
    pattern:
      /\bterms(?: of (?:service|sale|use)| (?:and|&) conditions)?\b|terms-of-service|\/terms\b|\bt&c\b|\b(?:our|store|shop) policies\b/iu,
    name: (text) =>
      /\b(?:our|store|shop) policies\b/iu.test(text)
        ? "policies page"
        : "terms",
  },
];

/** The most policy pages one check reads. */
const mostPolicyPages = 3;

/**
 * A link to their own orders or account, never a policy, however its words read: Amazon's header
 * "Returns & Orders" opens /gp/css/order-history, a sign-in page, and was taken for its returns
 * policy on the live cot run (XJ7). Its whole /gp/css/ area is the account's.
 */
const accountLink =
  /(?<![\p{L}\p{N}])(?:(?:your|my) orders?|orders|(?:your |my )?account|sign ?in|log ?in)(?![\p{L}\p{N}])/iu;
const accountPath =
  /(?:order[-_]?history|(?:your|my)[-_]?orders?|\/gp\/css\/|\/account\b|\/sign[-_]?in\b|\/log[-_]?in\b)/iu;

/** Words that make a link the store's own page about a policy, over a header's way in. */
const policyPageWords =
  /(?<![\p{L}\p{N}])(?:polic(?:y|ies)|returns? cent(?:re|er)|help|faq)(?![\p{L}\p{N}])/iu;

/**
 * The store's own shipping, returns and fees pages a page links to: on the same site, over http or
 * https, one for each, and the terms only when there is room. An address that carries a stand-in,
 * or one off the store's site, is never one of them.
 */
export function policyLinksOf(
  pageUrl: string,
  links: readonly PageLink[]
): readonly PolicyLink[] {
  let site: string;
  try {
    site = readSiteOf(new URL(pageUrl).hostname);
  } catch {
    return [];
  }
  const found = new Map<
    PolicyLink["about"],
    PolicyLink & { readonly policyPage: boolean }
  >();
  for (const link of links) {
    let target: URL;
    try {
      target = new URL(link.href, pageUrl);
    } catch {
      continue;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") continue;
    if (readSiteOf(target.hostname) !== site) continue;
    if (carriesStandIn(target.href)) continue;
    target.hash = "";
    let path = target.pathname;
    try {
      path = decodeURIComponent(target.pathname);
    } catch {
      // An address that does not decode is read as written.
    }
    const words = `${link.text ?? ""} ${path.replaceAll(/[-_/]+/gu, " ")} ${target.pathname}`;
    if (
      /\b(?:blog|news|article|collections?|products?|search|account|login|cart)\b/iu.test(
        target.pathname
      ) ||
      accountPath.test(target.pathname) ||
      accountLink.test(link.text ?? "")
    ) {
      continue;
    }
    // A link that names itself a policy, a returns centre or help replaces a plainer one found
    // first for the same thing, such as a header's "Returns" (XJ7).
    const policyPage = policyPageWords.test(words);
    const kind = policyKinds.find(
      ({ about, pattern }) =>
        (!found.has(about) ||
          (policyPage && found.get(about)?.policyPage === false)) &&
        pattern.test(words)
    );
    if (!kind) continue;
    if (target.href === new URL(pageUrl).href) continue;
    found.set(kind.about, {
      url: target.href,
      about: kind.about,
      name: kind.name(words),
      policyPage,
    });
  }
  const order: readonly PolicyLink["about"][] = [
    "shipping",
    "returns",
    "fees",
    "terms",
  ];
  return order
    .flatMap((about) => {
      const link = found.get(about);
      return link === undefined
        ? []
        : [{ url: link.url, about: link.about, name: link.name }];
    })
    .slice(0, mostPolicyPages);
}

const productWords =
  /\b(?:add to (?:cart|bag|basket|trolley)|buy (?:it )?now|add to wishlist|in stock|out of stock|sold out|pre-?order now)\b/iu;
const checkoutWords =
  /\b(?:order summary|subtotal|sub-total|place (?:your )?order|proceed to (?:checkout|payment)|continue to (?:shipping|payment)|your cart|shopping (?:cart|bag)|estimated total|total due)\b/iu;

/** Whether a page is one a person would buy from, and which: by its address and its words. */
export function storePageOf(url: string, text: string): StorePage | undefined {
  if (amountsIn(text).length === 0) return undefined;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return undefined;
  }
  if (
    /\/(?:checkouts?|cart|basket|bag|payment|order-review)(?:\/|$)/iu.test(
      path
    ) ||
    (checkoutWords.test(text) && !productWords.test(text))
  ) {
    return "checkout";
  }
  return productWords.test(text) ? "product" : undefined;
}

/**
 * What to read for the page's own links without its cookies: the product page's address with no
 * query, or for a cart or checkout, which is a session of its own, the store's front page.
 */
export function linkSourceOf(url: string, kind: StorePage) {
  try {
    const parsed = new URL(url);
    return kind === "checkout"
      ? `${parsed.origin}/`
      : `${parsed.origin}${parsed.pathname}`;
  } catch {
    return undefined;
  }
}

/** A checkout's own shipping line, which backs a delivered total whatever a policy says of it. */
export function shippingShownIn(text: string) {
  return sentencesOf(text).some(
    (line) =>
      /^(?:shipping|delivery|postage)(?:\s+(?:fee|charge|cost))?\b/iu.test(
        line
      ) &&
      !/calculated|next step|enter (?:your )?(?:address|pin|postcode)/iu.test(
        line
      ) &&
      (amountsIn(line).length > 0 || /\bfree\b/iu.test(line))
  );
}

// Comparing --------------------------------------------------------------------------------------

type Verdict = "consistent" | "conflict" | "unclear";

/** Business days, read as calendar days with the weekends, for a comparison that is fair to both. */
function calendarDays(days: number, business: boolean | undefined) {
  return business === true ? Math.ceil(days * 1.4) : days;
}

function amountsDiffer(one: Money | undefined, other: Money | undefined) {
  if (!one || !other) return undefined;
  if (!sameCurrency(one, other)) return undefined;
  return one.minor !== other.minor;
}

/**
 * What code can settle about two terms on one topic, one from the page and one from the policy.
 * Undefined when they are about different things, such as two different fees, and not compared.
 */
export function compareTerms(
  page: Statement,
  policy: Statement
): Verdict | undefined {
  if (page.topic !== policy.topic) return undefined;
  if (page.kind === "other" || policy.kind === "other") return "unclear";
  const pair = `${page.kind}|${policy.kind}`;
  switch (page.topic) {
    case "shipping": {
      if (pair === "free_all|free_all") {
        return page.condition === policy.condition ? "consistent" : "unclear";
      }
      if (pair === "free_all|free_over" || pair === "free_over|free_all") {
        return "conflict";
      }
      if (pair === "free_over|free_over") {
        const differ = amountsDiffer(page.amount, policy.amount);
        return differ === undefined
          ? "unclear"
          : differ
            ? "conflict"
            : "consistent";
      }
      if (pair === "free_all|flat_fee" || pair === "flat_fee|free_all") {
        return "conflict";
      }
      if (pair === "flat_fee|flat_fee") {
        const differ = amountsDiffer(page.amount, policy.amount);
        if (differ === undefined) return "unclear";
        if (differ) return "conflict";
        return amountsDiffer(page.below, policy.below) === true
          ? "conflict"
          : "consistent";
      }
      if (pair === "free_over|flat_fee" || pair === "flat_fee|free_over") {
        // A fee below the threshold is the same rule seen from the other side, and a fee that stops
        // lower is one tier of it. Only a fee on orders the other side calls free conflicts.
        const free = page.kind === "free_over" ? page : policy;
        const fee = page.kind === "flat_fee" ? page : policy;
        if (fee.below === undefined || free.amount === undefined) {
          return "unclear";
        }
        if (!sameCurrency(free.amount, fee.below)) return "unclear";
        return fee.below.minor > free.amount.minor ? "conflict" : "consistent";
      }
      if (pair === "charged|charged") return "consistent";
      return "unclear";
    }
    case "delivery": {
      if (pair !== "within|within") return "unclear";
      const pageTo = calendarDays(page.days ?? 0, page.businessDays);
      const pageFrom = calendarDays(page.fromDays ?? 0, page.businessDays);
      const policyTo = calendarDays(policy.days ?? 0, policy.businessDays);
      const policyFrom = calendarDays(
        policy.fromDays ?? 0,
        policy.businessDays
      );
      return pageTo < policyFrom || policyTo < pageFrom
        ? "conflict"
        : "consistent";
    }
    case "returns": {
      if (pair === "window|window") {
        return page.days === policy.days ? "consistent" : "conflict";
      }
      if (pair === "none|none") return "consistent";
      if (page.kind === "none" || policy.kind === "none") {
        const other = page.kind === "none" ? policy : page;
        return other.kind === "return_fee" || other.kind === "exchange_only"
          ? "unclear"
          : "conflict";
      }
      if (
        pair === "free_returns|return_fee" ||
        pair === "return_fee|free_returns"
      ) {
        return "conflict";
      }
      if (pair === "free_returns|free_returns") return "consistent";
      if (pair === "return_fee|return_fee") {
        const differ = amountsDiffer(page.amount, policy.amount);
        return differ === true ? "conflict" : "consistent";
      }
      if (pair === "offered|window" || pair === "window|offered") {
        return "consistent";
      }
      if (pair === "offered|offered") return "consistent";
      if (pair === "exchange_only|exchange_only") {
        return page.days !== undefined &&
          policy.days !== undefined &&
          page.days !== policy.days
          ? "conflict"
          : "consistent";
      }
      // A free return or a fee says nothing of how long, and a window nothing of the cost.
      if (
        (page.kind === "window" || page.kind === "offered") &&
        (policy.kind === "free_returns" || policy.kind === "return_fee")
      ) {
        return undefined;
      }
      if (
        (policy.kind === "window" || policy.kind === "offered") &&
        (page.kind === "free_returns" || page.kind === "return_fee")
      ) {
        return undefined;
      }
      return "unclear";
    }
    case "fees": {
      const labels = [page.label ?? "any", policy.label ?? "any"];
      if (labels[0] !== labels[1] && !labels.includes("any")) return undefined;
      if (pair === "no_fees|no_fees") return "consistent";
      if (pair === "fee|fee") {
        if (labels[0] !== labels[1]) return undefined;
        const differ = amountsDiffer(page.amount, policy.amount);
        return differ === true ? "conflict" : "consistent";
      }
      if (labels.includes("any")) return "unclear";
      return "conflict";
    }
  }
  return "unclear";
}

// Asking -----------------------------------------------------------------------------------------

/** The call's cache key while its question is the seed's; a reworded row's set makes its own. */
const finePrintCacheKey = "fine-print-v1";
/** At least this sure, either way, or it is unverified. */
const finePrintSureFrom = 0.7;
/** The most questions one check asks, all in one call. */
const mostFinePrintQuestions = 6;

/** What the decision layer is told the questions are about. No person's words are in it. */
export function finePrintInput(prompts: RegistryView): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/fine-print"),
        },
      ],
    },
  ];
}

/** The conflict question's seed, which frames both statements as data (decision PRG82). */
const conflictArtifact = "question/fine-print.conflict";

/** One literal question: can a shopper rely on both of these at once? */
export function conflictQuestion(
  prompts: RegistryView,
  id: string,
  where: StorePage,
  page: Pick<Statement, "quote">,
  policyName: string,
  policy: Pick<Statement, "quote">
): DecideQuestion {
  return asDecideQuestion(
    prompts.question(conflictArtifact, {
      where,
      page_quote: asUntrustedData(page.quote),
      policy_name: asUntrustedData(policyName),
      policy_quote: asUntrustedData(policy.quote),
    }),
    { id }
  );
}

/** The unsettled pairs asked in one call; undefined where the words or the call failed. */
async function askConflicts(
  deps: FinePrintDeps,
  where: StorePage,
  asked: readonly { readonly pair: Pair; readonly index: number }[]
) {
  try {
    const prompts = await deps.prompts();
    const questions = asked.map(({ pair, index }) =>
      conflictQuestion(
        prompts,
        `pair_${String(index)}`,
        where,
        pair.page,
        pair.link.name,
        pair.policy
      )
    );
    return await deps.ask(
      questions,
      prompts.cacheKeyOf(finePrintCacheKey, [conflictArtifact]),
      prompts
    );
  } catch {
    return undefined;
  }
}

/**
 * A confident yes, a confident no, or neither. Neither is unverified (fail closed), and so is a value
 * with no chance (decision QQ1): read as certain, a bare `false` from the fallback said the page and
 * the policy were consistent.
 */
export function readConflict(answer: DecideAnswer | undefined): Verdict {
  if (answer?.value !== true && answer?.value !== false) return "unclear";
  const yes = chanceOfYes(answer);
  if (yes === undefined) return "unclear";
  if (yes >= finePrintSureFrom) return "conflict";
  if (yes <= 1 - finePrintSureFrom) return "consistent";
  return "unclear";
}

// Notices ----------------------------------------------------------------------------------------

/**
 * A clause that changes what they would pay whatever the two sides say (F69): the price charged is
 * the one on the day of delivery, the difference collected or refunded then (as one coffee subscription's terms put it),
 * or a fee for paying cash on delivery (₹80 on Bombay Shaving Company), which was read before only
 * when the page stated a fee too. Said on its own line, never compared.
 */
const noticeKinds = ["price_at_delivery", "cod_fee"] as const;

const priceAtDelivery =
  /\bprices?\b.{0,80}?\b(?:(?:on|at|as on|as of|prevailing (?:on|at))\s+(?:the\s+)?(?:date|day|time)\s+of\s+(?:the\s+)?(?:delivery|dispatch|shipment|shipping|invoic(?:e|ing))|(?:may|might|could|can|will|is|are)\s+(?:be\s+)?(?:subject to\s+)?chang(?:e|es|ed)\s+(?:until|till|up to|before)\s+(?:the\s+(?:date|day|time)\s+of\s+)?(?:delivery|dispatch|shipment))\b|\bdifference\b.{0,60}?\b(?:collected|charged|refunded|paid)\b.{0,40}?\b(?:on|at|upon)\s+(?:the\s+(?:date|time)\s+of\s+)?(?:delivery|dispatch)\b/iu;

/** A clause of either kind on one page, as code read it. */
function noticesIn(text: string): readonly {
  readonly kind: (typeof noticeKinds)[number];
  readonly quote: string;
  readonly amount?: string | undefined;
}[] {
  const found: {
    kind: (typeof noticeKinds)[number];
    quote: string;
    amount?: string | undefined;
  }[] = [];
  for (const sentence of sentencesOf(text)) {
    if (carriesStandIn(sentence) || firstPerson.test(sentence)) continue;
    if (
      !found.some(({ kind }) => kind === "price_at_delivery") &&
      priceAtDelivery.test(sentence)
    ) {
      found.push({ kind: "price_at_delivery", quote: clean(sentence, 200) });
    }
    if (!found.some(({ kind }) => kind === "cod_fee")) {
      const fee = feeTerms(sentence, clean(sentence, 200)).find(
        (term) => term.kind === "fee" && term.label === "cod"
      );
      if (fee) {
        found.push({
          kind: "cod_fee",
          quote: fee.quote,
          amount: fee.amount?.text,
        });
      }
    }
  }
  return found;
}

// The result -------------------------------------------------------------------------------------

const flagSchema = z.object({
  topic: z.enum(finePrintTopics),
  /** `conflict` the two cannot both hold; `unverified` it could not be settled either way. */
  verdict: z.enum(["conflict", "unverified"]),
  /** How it was settled: by code, by the decision layer, or not at all. */
  by: z.enum(["code", "decision", "unanswered", "unread"]),
  /** The page's term, in our words where code read it, or its own words in quotes. */
  page_says: z.string().min(1).max(240),
  /** The policy's term, the same way. Absent for a policy page that could not be read. */
  policy_says: z.string().min(1).max(240).optional(),
  policy: z.string().min(1).max(60),
  policy_url: z.string().min(1).max(2000),
});
type FinePrintFlag = z.infer<typeof flagSchema>;

export const finePrintSchema = z.object({
  /** The store, as one registrant. */
  site: z.string().min(1).max(120),
  page: z.enum(["product", "checkout"]),
  page_url: z.string().min(1).max(2000),
  /** The policy pages read, and those linked that could not be. */
  read: z
    .array(
      z.object({
        about: z.string().min(1).max(20),
        name: z.string().min(1).max(60),
        url: z.string().min(1).max(2000),
      })
    )
    .max(mostPolicyPages),
  unread: z
    .array(
      z.object({
        about: z.string().min(1).max(20),
        name: z.string().min(1).max(60),
        url: z.string().min(1).max(2000),
      })
    )
    .max(mostPolicyPages),
  flags: z.array(flagSchema).max(12),
  /**
   * The store asked us to slow down, turned the reader away, or our own budget for it was spent,
   * while its policy pages were being read, so the rest were never asked for (decision SH2). Said
   * as "couldn't check the policy", never retried.
   */
  refused: z.enum(["rate_limited", "turned_away", "paced"]).optional(),
  /**
   * Said where a policy page read for this check could not be screened for instructions aimed at
   * an assistant (WGD3, decision SCZ7): the screen's own note, in the caller's words. Absent where
   * every one was read, and on a record written before it.
   */
  screen: z.string().min(1).max(400).optional(),
  /** Topics where the page and the policy were compared and agree. */
  consistent: z.array(z.enum(finePrintTopics)).max(4),
  /** Whether a delivered total can be stated: shipping shown on the checkout, or agreed. */
  shipping: z.enum(["backed", "unbacked"]),
  /**
   * A clause that changes what they would pay, read off the page or a policy page it links (F69):
   * the price taken on the day of delivery, or a cash-on-delivery fee. Absent on a record written
   * before it.
   */
  notices: z
    .array(
      z.object({
        kind: z.enum(noticeKinds),
        quote: z.string().min(1).max(240),
        amount: z.string().min(1).max(40).optional(),
        /** Where it was read: the page itself, or the policy page by its name. */
        where: z.string().min(1).max(60),
      })
    )
    .max(2)
    .optional(),
});
export type FinePrintResult = z.infer<typeof finePrintSchema>;

/** A term in a few plain words for a person, or its own words in quotes where code read none. */
function termWords(term: Statement): string {
  const amount = term.amount?.text ?? "";
  switch (term.kind) {
    case "free_all":
      return term.condition === "prepaid"
        ? "free shipping on prepaid orders"
        : term.condition === "members"
          ? "free shipping for members"
          : term.condition === "first_order"
            ? "free shipping on a first order"
            : term.condition === "some_places"
              ? "free shipping only to some places"
              : /\b(?:all|every|any)\s+orders?\b/iu.test(term.quote)
                ? "free shipping on all orders"
                : "free shipping";
    case "free_over":
      return `free shipping only above ${amount}${term.condition === "prepaid" ? " on prepaid orders" : ""}`;
    case "flat_fee":
      return `a ${amount} shipping fee${term.below ? ` below ${term.below.text}` : ""}`;
    case "charged":
      return "shipping is charged at checkout";
    case "within": {
      const unit = term.businessDays === true ? "business days" : "days";
      if (term.days === 0) return "same-day delivery";
      if (term.days === 1 && term.fromDays === 1) return "next-day delivery";
      return term.fromDays !== undefined && term.fromDays > 0
        ? `delivery in ${String(term.fromDays)} to ${String(term.days)} ${unit}`
        : `delivery within ${String(term.days)} ${unit}`;
    }
    case "window":
      return `${String(term.days)}-day returns`;
    case "none":
      return "no returns";
    case "exchange_only":
      return term.days === undefined
        ? "exchanges only, no refunds"
        : `exchanges only, within ${String(term.days)} days`;
    case "offered":
      return "returns are accepted";
    case "free_returns":
      return "free returns";
    case "return_fee":
      return amount === ""
        ? "you pay for return shipping"
        : `a ${amount} return fee`;
    case "fee": {
      const label =
        term.label === "cod"
          ? "COD"
          : term.label === "duties"
            ? "customs duty"
            : (term.label ?? "");
      if (term.label === "duties") return "customs duties are extra";
      return amount === "" ? `a ${label} fee` : `a ${amount} ${label} fee`;
    }
    case "no_fees":
      return term.label === "cod"
        ? "no COD fee"
        : term.label === "duties"
          ? "duties are included"
          : "no extra fees";
    case "other":
      return `"${clean(term.quote, 120)}"`;
  }
  return `"${clean(term.quote, 120)}"`;
}

export interface FinePrintInput {
  readonly pageUrl: string;
  readonly pageText: string;
  readonly page: StorePage;
  readonly links: readonly PolicyLink[];
}

export interface FinePrintDeps {
  /**
   * Reads one policy page, or undefined when it could not be read. One that rejects with a rate
   * limit or a refusal (`storeRefusalOf`) stops the check reading that store (SH2).
   */
  readonly read: (url: string) => Promise<ReadablePage | undefined>;
  /**
   * The registry's view the questions are worded by (decision PRG80). One that cannot be read
   * leaves every pair unclear, as a call that did not answer does.
   */
  readonly prompts: () => RegistryView | Promise<RegistryView>;
  /**
   * Asks the decision layer, or undefined when it did not answer, under the cache key of the
   * version that worded the questions (decision PRG70's rule), with the system texts read from that
   * same view (`finePrintInput`, registry batch 2), so one call never mixes versions.
   */
  readonly ask: (
    questions: readonly DecideQuestion[],
    promptCacheKey: string,
    prompts: RegistryView
  ) => Promise<readonly DecideAnswer[] | undefined>;
}

interface Pair {
  readonly page: Statement;
  readonly policy: Statement;
  readonly link: PolicyLink;
  readonly verdict: Verdict | undefined;
  /** A second look at a policy sentence code could not read: a yes flags, and a no clears. */
  readonly secondLook: boolean;
}

/** What a policy page that could not be read leaves open: only what it is chiefly about. */
function chieflyAbout(about: PolicyLink["about"]): readonly FinePrintTopic[] {
  switch (about) {
    case "shipping":
      return ["shipping", "delivery"];
    case "returns":
      return ["returns"];
    case "fees":
      return ["fees"];
    case "terms":
      return [];
  }
  return [];
}

function sentenceKey(sentence: string) {
  return sentence
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}₹$€£]+/gu, " ")
    .trim();
}

/** Every sentence of the page someone would buy from, which a policy page that repeats is chrome. */
function siteChrome(pageText: string): ReadonlySet<string> {
  return new Set(sentencesOf(pageText).map(sentenceKey));
}

/** A policy page's own words: what it says that the product or checkout page does not. */
function withoutChrome(policyText: string, chrome: ReadonlySet<string>) {
  return sentencesOf(policyText)
    .filter((sentence) => !chrome.has(sentenceKey(sentence)))
    .join("\n");
}

function describedLink(link: PolicyLink) {
  return { about: link.about, name: link.name, url: link.url };
}

/**
 * The whole check: read the linked policy pages, read terms off each side, settle what code can,
 * ask about the rest in one call, and say what came of it. Undefined when the page links no
 * policy page, since there is nothing to compare.
 */
export async function checkFinePrint(
  input: FinePrintInput,
  deps: FinePrintDeps
): Promise<FinePrintResult | undefined> {
  if (input.links.length === 0) return undefined;
  let site: string;
  try {
    site = readSiteOf(new URL(input.pageUrl).hostname);
  } catch {
    return undefined;
  }
  // A bare "free delivery" badge beside the page's own threshold is shorthand for that threshold.
  const allTerms = statementsOf(input.pageText);
  const hasThreshold = allTerms.some(({ kind }) => kind === "free_over");
  const pageTerms = allTerms.filter(
    (term) =>
      !(
        hasThreshold &&
        term.kind === "free_all" &&
        term.condition === undefined &&
        !/\b(?:all|every|any)\s+orders?\b/iu.test(term.quote)
      )
  );
  const chrome = siteChrome(input.pageText);
  // One page at a time, so a store that says 429 to the first is never asked for the next: four
  // product pages of one store read side by side once had its firewall shut us out (SH2). The
  // reads are cached and shared, so the next product page of the same store costs it nothing.
  const pages: { link: PolicyLink; page: ReadablePage | undefined }[] = [];
  let refused: FinePrintResult["refused"];
  for (const link of input.links) {
    if (refused !== undefined) {
      pages.push({ link, page: undefined });
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, stopping at a refusal.
    const page = await deps.read(link.url).catch((cause: unknown) => {
      refused =
        storeRefusalOf(cause) ?? (isRateLimited(cause) ? "paced" : undefined);
      return undefined;
    });
    pages.push({ link, page });
  }
  const read = pages.flatMap(({ link, page }) =>
    page !== undefined && page.text.trim() !== "" ? [{ link, page }] : []
  );
  const unread = pages
    .filter(({ page }) => page === undefined || page.text.trim() === "")
    .map(({ link }) => link);

  const pairs: Pair[] = [];
  for (const { link, page } of read) {
    // A returns page often says what shipping costs too, and that is as much the store's word.
    const topics = finePrintTopics;
    // The store's banner and footer are on its policy pages too, and are not the policy.
    const policyText = withoutChrome(page.text, chrome);
    const policyTerms = statementsOf(policyText).filter((term) =>
      topics.includes(term.topic)
    );
    for (const topic of topics) {
      const ours = pageTerms.filter((term) => term.topic === topic);
      if (ours.length === 0) continue;
      const theirs = policyTerms.filter((term) => term.topic === topic);
      if (theirs.length > 0) {
        for (const pageTerm of ours) {
          for (const policyTerm of theirs) {
            const verdict = compareTerms(pageTerm, policyTerm);
            if (verdict !== undefined) {
              pairs.push({
                page: pageTerm,
                policy: policyTerm,
                link,
                verdict,
                secondLook: false,
              });
            }
          }
        }
      } else if (
        link.about === "terms" ||
        chieflyAbout(link.about).includes(topic)
      ) {
        // The policy is about this, and code read no term of it: the decision layer looks.
        const [first] = ours;
        if (first === undefined) continue;
        for (const other of topicSentences(policyText, topic, 2)) {
          pairs.push({
            page: first,
            policy: other,
            link,
            verdict: "unclear",
            secondLook: true,
          });
        }
      }
    }
  }

  // Unsettled pairs go in one call, the plain-term ones first.
  const unsettled = pairs
    .map((pair, index) => ({ pair, index }))
    .filter(({ pair }) => pair.verdict === "unclear")
    .toSorted(
      (one, other) =>
        Number(one.pair.secondLook) - Number(other.pair.secondLook)
    );
  const asked = unsettled.slice(0, mostFinePrintQuestions);
  const answers =
    asked.length === 0 ? [] : await askConflicts(deps, input.page, asked);
  const answered = new Map<number, Verdict>(
    asked.map(({ index }) => [
      index,
      readConflict(
        answers?.find((answer) => answer.id === `pair_${String(index)}`)
      ),
    ])
  );

  const flags: FinePrintFlag[] = [];
  const flagged = new Set<string>();
  const agreed = new Set<FinePrintTopic>();
  const addFlag = (flag: FinePrintFlag) => {
    const key = `${flag.topic}|${flag.page_says}|${flag.policy_says ?? ""}`;
    if (flagged.has(key) || flags.length >= 12) return;
    flagged.add(key);
    flags.push(flag);
  };
  pairs.forEach((pair, index) => {
    const settled =
      pair.verdict === "unclear" ? answered.get(index) : pair.verdict;
    const by =
      pair.verdict === "unclear"
        ? answers === undefined || !answered.has(index)
          ? "unanswered"
          : "decision"
        : "code";
    if (settled === "consistent") {
      if (!pair.secondLook) agreed.add(pair.page.topic);
      return;
    }
    if (settled === "conflict") {
      addFlag({
        topic: pair.page.topic,
        verdict: "conflict",
        by,
        page_says: termWords(pair.page),
        policy_says: termWords(pair.policy),
        policy: pair.link.name,
        policy_url: pair.link.url,
      });
      return;
    }
    // Unclear, unanswered or never asked: said as unverified, never as consistent.
    addFlag({
      topic: pair.page.topic,
      verdict: "unverified",
      by: by === "code" ? "unanswered" : by,
      page_says: termWords(pair.page),
      policy_says: termWords(pair.policy),
      policy: pair.link.name,
      policy_url: pair.link.url,
    });
  });
  // A policy page that was linked and could not be read leaves what the page says of it open.
  for (const link of unread) {
    for (const topic of chieflyAbout(link.about)) {
      const term = pageTerms.find((candidate) => candidate.topic === topic);
      if (!term) continue;
      addFlag({
        topic,
        verdict: "unverified",
        by: "unread",
        page_says: termWords(term),
        policy: link.name,
        policy_url: link.url,
      });
    }
  }
  // A conflict on a topic outranks an unverified one, and a topic with either is not agreed.
  const conflictTopics = new Set(
    flags
      .filter(({ verdict }) => verdict === "conflict")
      .map(({ topic }) => topic)
  );
  const kept = flags.filter(
    (flag) => flag.verdict === "conflict" || !conflictTopics.has(flag.topic)
  );
  for (const flag of kept) agreed.delete(flag.topic);
  const shippingFlagged = kept.some(
    ({ topic }) => topic === "shipping" || topic === "fees"
  );
  const shippingUnread = unread.some(
    ({ about }) => about === "shipping" || about === "fees"
  );
  const shipping =
    !shippingFlagged &&
    !shippingUnread &&
    ((input.page === "checkout" && shippingShownIn(input.pageText)) ||
      agreed.has("shipping"))
      ? "backed"
      : "unbacked";
  // What changes the price whatever the two sides say: the page first, then each policy read.
  const notices: {
    kind: (typeof noticeKinds)[number];
    quote: string;
    amount?: string | undefined;
    where: string;
  }[] = [];
  for (const [where, text] of [
    [
      input.page === "checkout" ? "checkout page" : "product page",
      input.pageText,
    ] as const,
    ...read.map(
      ({ link, page }) => [link.name, withoutChrome(page.text, chrome)] as const
    ),
  ]) {
    for (const notice of noticesIn(text)) {
      if (notices.some(({ kind }) => kind === notice.kind)) continue;
      notices.push({ ...notice, where: where.slice(0, 60) });
    }
  }
  return finePrintSchema.parse({
    site,
    page: input.page,
    page_url: input.pageUrl.slice(0, 2000),
    read: read.map(({ link }) => describedLink(link)),
    unread: unread.map(describedLink),
    flags: kept.map((flag): FinePrintFlag => ({
      topic: flag.topic,
      verdict: flag.verdict,
      by: flag.by,
      page_says: clean(flag.page_says, 240),
      policy_says:
        flag.policy_says === undefined
          ? undefined
          : clean(flag.policy_says, 240),
      policy: flag.policy,
      policy_url: flag.policy_url,
    })),
    consistent: [...agreed],
    shipping,
    refused,
    notices: notices.length > 0 ? notices : undefined,
  });
}

// Saying it --------------------------------------------------------------------------------------

const topicNames: Readonly<Record<FinePrintTopic, string>> = {
  shipping: "shipping cost",
  delivery: "delivery time",
  returns: "returns terms",
  fees: "extra fees",
};

function listed(items: readonly string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

/** The copy the person-facing lines are made from, from the control plane. */
export interface FinePrintCopy {
  readonly finePrintConflict: string;
  readonly finePrintShipping: string;
  readonly finePrintUnverified: string;
  readonly finePrintRefused: string;
  /** The two notices that change a total (F69). */
  readonly finePrintPriceAtDelivery: string;
  readonly finePrintCodFee: string;
  readonly finePrintCodFeeUnstated: string;
}

/** The most conflicts said in one message. The rest are in the result file. */
const mostConflictLines = 2;

/**
 * What a person reads about the fine print, in fixed words: each conflict plainly, the shipping
 * one saying the delivered total is not confirmed, then one line for what could not be settled.
 * Nothing when everything compared agrees.
 */
export function finePrintLines(
  copy: FinePrintCopy,
  results: readonly FinePrintResult[],
  fill: (template: string, values: Readonly<Record<string, string>>) => string,
  /** Stores already said as not read on this job (SH4), whose stopped check needs no line. */
  saidRefused: ReadonlySet<string> = new Set()
): readonly string[] {
  const lines: string[] = [];
  const unverified = new Set<FinePrintTopic>();
  const unverifiedAt: string[] = [];
  // One line a topic for each store: the first conflict found on a store says it, and the rest
  // are in the evidence. Each line names its store (decision FP6), so two stores in conflict on
  // the same topic are two different heads-ups, where "the store's" read as one said twice (SH5).
  const said = new Set<string>();
  for (const result of results) {
    const where = result.page === "checkout" ? "checkout page" : "product page";
    const conflicts = result.flags.filter(
      ({ verdict }) => verdict === "conflict"
    );
    for (const flag of conflicts) {
      if (lines.length >= mostConflictLines) break;
      const topicHere = `${result.site}\u0000${flag.topic}`;
      if (said.has(topicHere)) continue;
      said.add(topicHere);
      lines.push(
        fill(
          flag.topic === "shipping"
            ? copy.finePrintShipping
            : copy.finePrintConflict,
          {
            policy: flag.policy,
            policySays: flag.policy_says ?? "something else",
            where,
            pageSays: flag.page_says,
            merchant: result.site,
          }
        )
      );
    }
    for (const flag of result.flags) {
      // A store that stopped the check is said once, below, not as each page it left unread.
      if (result.refused !== undefined && flag.by === "unread") continue;
      if (flag.verdict !== "unverified") continue;
      unverified.add(flag.topic);
      if (!unverifiedAt.includes(result.site)) unverifiedAt.push(result.site);
    }
  }
  const refused = [
    ...new Set(
      results.flatMap(({ refused: why, site }) =>
        why === undefined || saidRefused.has(site) ? [] : [site]
      )
    ),
  ];
  if (refused.length > 0) {
    lines.push(fill(copy.finePrintRefused, { merchant: listed(refused) }));
  }
  // What changes the total whatever the two sides say, once a kind for each store (F69).
  for (const result of results) {
    for (const notice of result.notices ?? []) {
      const template =
        notice.kind === "price_at_delivery"
          ? copy.finePrintPriceAtDelivery
          : notice.amount === undefined
            ? copy.finePrintCodFeeUnstated
            : copy.finePrintCodFee;
      lines.push(
        fill(template, {
          merchant: result.site,
          where: notice.where,
          amount: notice.amount ?? "",
        })
      );
    }
  }
  if (unverified.size > 0) {
    lines.push(
      fill(copy.finePrintUnverified, {
        what: listed(
          finePrintTopics
            .filter((topic) => unverified.has(topic))
            .map((topic) => topicNames[topic])
        ),
        merchant: listed(unverifiedAt),
      })
    );
  }
  return lines;
}

/** The same for a model that is about to answer: what it must say, and what it must not. */
export function finePrintNote(result: FinePrintResult) {
  const where =
    result.page === "checkout" ? "this checkout page" : "this product page";
  const conflicts = result.flags
    .filter(({ verdict }) => verdict === "conflict")
    .map(
      (flag) =>
        `${result.site}'s ${flag.policy} says ${flag.policy_says ?? "something else"}, but ${where} says ${flag.page_says}`
    );
  const unverified = [
    ...new Set(
      result.flags
        .filter(({ verdict }) => verdict === "unverified")
        .map(({ topic }) => topicNames[topic])
    ),
  ];
  return {
    checked: result.read.map(({ name }) => name),
    conflicts,
    unverified,
    delivered_total:
      result.shipping === "backed" ? "can be stated" : "not confirmed",
    instruction: [
      `Code compared this page with ${result.site}'s own policy pages. Name ${result.site} when you say a conflict.`,
      result.refused === undefined
        ? undefined
        : "The store would not let its policy pages be read just now, so they were left alone: never read them yourself, and say its delivery and returns terms are unconfirmed.",
      conflicts.length > 0
        ? "Before quoting a total or recommending this, say each conflict plainly, in one short clause each."
        : undefined,
      unverified.length > 0
        ? `Say that the ${listed(unverified)} could not be confirmed.`
        : undefined,
      result.shipping === "backed"
        ? undefined
        : "Never state a delivered total, or that shipping is free for this order: shipping is not confirmed.",
      result.notices?.some(({ kind }) => kind === "price_at_delivery")
        ? "The store charges the price on the day of delivery, so say the total could change."
        : undefined,
      result.notices?.some(({ kind }) => kind === "cod_fee")
        ? "The store charges a fee for cash on delivery: never leave it out of a cash-on-delivery total."
        : undefined,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

// The evidence, and what it holds back ------------------------------------------------------------

/** The latest check for each store and kind of page, as code recorded it. */
export function finePrintsOf(
  evidence: readonly EvidenceItem[]
): readonly FinePrintResult[] {
  const latest = new Map<string, FinePrintResult>();
  for (const item of evidence) {
    if (item.kind !== "fine_print") continue;
    try {
      const parsed = finePrintSchema.safeParse(JSON.parse(item.text));
      if (parsed.success) {
        latest.set(`${parsed.data.site}|${parsed.data.page}`, parsed.data);
      }
    } catch {
      // Not one this version wrote.
    }
  }
  // A checkout's check outranks the product page's on the same store: it is what they would pay.
  const results = [...latest.values()];
  return results.filter(
    (result) =>
      result.page === "checkout" ||
      !results.some(
        (other) => other.site === result.site && other.page === "checkout"
      )
  );
}

const topicMentions: Readonly<Record<FinePrintTopic, RegExp>> = {
  shipping:
    /\b(?:shipping|postage|delivery (?:fee|charge|cost)s?|free delivery|delivered free|ships? free)\b/iu,
  delivery:
    /\b(?:deliver(?:y|ed|s)? (?:in|within|by)|arriv(?:e|es|al)|(?:\d+)\s*(?:-|–|to)\s*\d+\s*(?:business |working )?days)\b/iu,
  returns:
    /\b(?:returns?|returnable|refunds?|refundable|exchanges?|money[- ]back)\b/iu,
  fees: /\b(?:fees?|surcharges?|cod|cash on delivery|duties|customs)\b/iu,
};

/** A total said with shipping in it: "₹1,299 delivered", "₹1,348 including shipping". */
const deliveredTotal =
  /\b(?:delivered|landed|all-in|to your door|incl(?:uding|\.)?\s+(?:shipping|delivery|postage)|with (?:shipping|delivery)|(?:shipping|delivery) included|total (?:cost|price)? ?(?:with|including) (?:shipping|delivery))\b/iu;

/**
 * Whether a claim says something the fine print leaves open: a term on a topic that was flagged,
 * or a delivered total where shipping is not backed. Such a claim is said as unconfirmed, never as
 * fact, whatever the judge made of it.
 */
export function heldByFinePrint(
  claim: Pick<WorkerClaim, "text" | "evidence">,
  results: readonly FinePrintResult[],
  evidence: readonly EvidenceItem[] = []
) {
  // A claim that cites pages of some stores is held only by what was found on those stores.
  const cited = new Set(claim.evidence);
  const sites = new Set(
    evidence.flatMap((item) => {
      if (!cited.has(item.id) || item.url === undefined) return [];
      try {
        return [readSiteOf(new URL(item.url).hostname)];
      } catch {
        return [];
      }
    })
  );
  const bearing =
    sites.size === 0
      ? results
      : results.filter((result) => sites.has(result.site));
  return bearing.some((result) => {
    const flaggedTopic = result.flags.some(({ topic }) =>
      topicMentions[topic].test(claim.text)
    );
    if (flaggedTopic) return true;
    return (
      result.shipping === "unbacked" &&
      deliveredTotal.test(claim.text) &&
      amountsIn(claim.text).length > 0
    );
  });
}
