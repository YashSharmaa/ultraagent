/**
 * An order mail, read for its facts and nothing else (round 2b, builder PU, decisions PUX6 and
 * PUX7). The mail is read through the person's own connected mailbox and the existing mail port;
 * what is kept is the order's facts: the store, the order id, what kind of mail it is, the total,
 * the courier and tracking number, the dates, a return window or fee the mail states, a refund's
 * amount, and the mail's id as where it came from. No address, name, phone, body or link is kept,
 * apart from a Shopify order status page, which is the store's own page for that one order.
 *
 * A mail is a store's only when its sender's domain is the store's own (`stores.ts`); a lookalike
 * is nobody's. An order id is taken only when it reads whole as the store's own shape. What kind
 * of mail it is comes from the words first, as a pre-filter, and is settled only when the decision
 * layer's typed question agrees (the founders' rule: patterns only pre-filter, a verdict needs
 * positive proof). A late, refused or unsure answer leaves it `unknown`, which proves nothing and
 * moves no follow-up. Pure.
 */
import { asDecideQuestion } from "../../control-plane/registry/snapshot";
import type { RegistryView } from "../../control-plane/registry/snapshot";
import type { Money } from "../../ports/booking/offers";
import type { DecideAnswer, DecideQuestion } from "../../ports/llm";
import type { MailMessage } from "../../ports/mail";
import type { CourierId } from "../../ports/parcels";
import { chanceOfChosen } from "../../turn/chance";
import { cleanNumber, courierOfNumber, couriersNamedIn } from "./couriers";
import {
  afterSaleCountries,
  belongsTo,
  shopifyStatusPage,
  shopifyStoreKey,
  storeById,
  storeOfSender,
} from "./stores";
import type { AfterSaleCountry, StoreProfile } from "./stores";

export const orderMailKinds = [
  "placed",
  "shipped",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "return_started",
  "refund_issued",
] as const;
export type OrderMailKind = (typeof orderMailKinds)[number];

/** What one mail says about one order. Every field is the mail's own, never filled in. */
export interface OrderMailFacts {
  readonly mailId: string;
  readonly store: string;
  readonly country: AfterSaleCountry;
  readonly orderId: string;
  /** From the words alone, before the decision layer. */
  readonly kindByWords: OrderMailKind | "unknown";
  /** Settled: the words and the decision layer agree. Until then `unknown`. */
  readonly kind: OrderMailKind | "unknown";
  /** ISO 8601, the mail's own date. */
  readonly sentAt?: string | undefined;
  readonly total?: Money | undefined;
  readonly items?: readonly string[] | undefined;
  readonly carrier?: CourierId | undefined;
  readonly trackingNumber?: string | undefined;
  /** YYYY-MM-DD. */
  readonly estimatedDelivery?: string | undefined;
  /** YYYY-MM-DD, the last day a return is taken, as the mail states it. */
  readonly returnBy?: string | undefined;
  /** A return fee the mail states. A zero is a stated free return. */
  readonly returnFee?: Money | undefined;
  readonly returnId?: string | undefined;
  readonly refundAmount?: Money | undefined;
  /** A cancellation's own id or wording that it is done, with the order id beside it. */
  readonly cancelConfirmed?: boolean | undefined;
  /** Months of warranty the mail states, where it does. */
  readonly warrantyMonths?: number | undefined;
  /** A Shopify store's own status page for this order. */
  readonly statusPage?: string | undefined;
}

/** Why a mail gave no facts. Each is a reason to keep nothing. */
export type NotAnOrderMail = "not_a_store" | "no_order_id" | "lookalike_link";

const senderDomainOf = (from: string | undefined) => {
  const address = /<([^<>\s]+@[^<>\s]+)>/u.exec(from ?? "")?.[1] ?? from ?? "";
  const domain = /@([a-z0-9.-]+\.[a-z]{2,})\s*$/iu.exec(address.trim())?.[1];
  return domain?.toLowerCase();
};

/** The country a store's mail is from, by which of its own domains sent it. */
function countryOf(store: StoreProfile, sender: string): AfterSaleCountry {
  for (const country of afterSaleCountries) {
    const site = store.sites[country];
    if (site !== undefined && belongsTo(sender, site)) return country;
  }
  if (sender.endsWith(".in")) return "IN";
  if (sender.endsWith(".au")) return "AU";
  return store.countries[0] ?? "US";
}

const currencyOfCountry: Readonly<Record<AfterSaleCountry, string>> = {
  US: "USD",
  AU: "AUD",
  IN: "INR",
};

const symbol = String.raw`(US ?\$|USD|A\$|AU ?\$|AUD|₹|Rs\.?|INR|\$)`;
const amount = String.raw`([\d,]+(?:\.\d{1,2})?)`;

function moneyOf(
  sign: string | undefined,
  digits: string | undefined,
  country: AfterSaleCountry
): Money | undefined {
  if (sign === undefined || digits === undefined) return undefined;
  const value = Number(digits.replaceAll(",", ""));
  if (!Number.isFinite(value)) return undefined;
  const currency = /^(?:US ?\$|USD)$/u.test(sign)
    ? "USD"
    : /^(?:A\$|AU ?\$|AUD)$/u.test(sign)
      ? "AUD"
      : /^(?:₹|Rs\.?|INR)$/u.test(sign)
        ? "INR"
        : currencyOfCountry[country];
  return { amountMinor: Math.round(value * 100), currency };
}

function moneyAfter(
  text: string,
  label: string,
  country: AfterSaleCountry
): Money | undefined {
  const found = new RegExp(
    String.raw`${label}\s*(?:of|:|is|-)?\s*${symbol}\s?${amount}`,
    "iu"
  ).exec(text);
  return moneyOf(found?.[1], found?.[2], country);
}

const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;
const monthOf = (name: string | undefined) =>
  months.findIndex((each) => each === name?.toLowerCase()) + 1;

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * A date as an order mail prints one, as YYYY-MM-DD: "November 20, 2026", "20 Nov 2026",
 * "2026-11-20", "Thu, Nov 20". With no year, the one that puts it nearest after the mail.
 */
export function dateIn(text: string, sentAt?: string): string | undefined {
  const iso = /\b20\d{2}-\d{2}-\d{2}\b/u.exec(text)?.[0];
  if (iso !== undefined) return iso;
  const monthFirst =
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/iu.exec(
      text
    );
  const dayFirst =
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:,?\s+(20\d{2}))?\b/iu.exec(
      text
    );
  const picked =
    monthFirst && (!dayFirst || monthFirst.index <= dayFirst.index)
      ? {
          month: monthOf(monthFirst[1]),
          day: Number(monthFirst[2]),
          year: monthFirst[3],
        }
      : dayFirst
        ? {
            month: monthOf(dayFirst[2]),
            day: Number(dayFirst[1]),
            year: dayFirst[3],
          }
        : undefined;
  if (!picked || picked.month < 1 || picked.day < 1 || picked.day > 31) {
    return undefined;
  }
  const sent = sentAt === undefined ? Number.NaN : Date.parse(sentAt);
  let year = picked.year === undefined ? undefined : Number(picked.year);
  if (year === undefined) {
    if (Number.isNaN(sent)) return undefined;
    const sentDate = new Date(sent);
    year = sentDate.getUTCFullYear();
    const candidate = Date.UTC(year, picked.month - 1, picked.day);
    // A date with no year a month or more before the mail is next year's.
    if (candidate < sent - 31 * 86_400_000) year += 1;
  }
  return `${String(year)}-${pad(picked.month)}-${pad(picked.day)}`;
}

/**
 * The kind of mail by its words: the most specific wording wins, a refund over a return over a
 * delivery. A pre-filter: `settleKind` makes it a fact.
 */
export function kindByWords(text: string): OrderMailKind | "unknown" {
  const ordered: readonly [OrderMailKind, RegExp][] = [
    [
      "refund_issued",
      /\b(?:refund (?:has been |was )?(?:issued|processed|completed|credited|initiated)|(?:we(?:'|’)ve|we have|has been|was) refunded|your refund of)\b/iu,
    ],
    [
      "cancelled",
      // The whole order only: an item cancelled is not the order (cold audit 102).
      /\b(?:order(?:\s+(?:no\.?\s*|number\s*)?#?[\w-]{3,40})?\s+(?:has been |was |is )?(?:successfully )?cancell?ed|cancell?ation (?:is )?(?:confirmed|complete|processed|successful))\b/iu,
    ],
    [
      "return_started",
      /\b(?:return (?:request )?(?:has been |was |is )?(?:started|initiated|created|approved|accepted|requested|confirmed)|your return label|drop[- ]off code|pickup (?:is )?scheduled for your return)\b/iu,
    ],
    ["out_for_delivery", /\bout for delivery\b/iu],
    [
      "delivered",
      /\b(?:(?:has been|was|got) delivered|delivered today|your (?:package|order|parcel|item) (?:has )?arrived)\b/iu,
    ],
    [
      "shipped",
      /\b(?:(?:has|have) (?:been )?(?:shipped|dispatched)|(?:is|are) on (?:its|their|the) way|shipment (?:is )?on the way|your order shipped|dispatched)\b/iu,
    ],
    [
      "placed",
      /\b(?:order (?:confirmation|confirmed|received|placed)|thanks? (?:you )?for your (?:order|purchase)|we(?:'|’)ve received your order)\b/iu,
    ],
  ];
  return ordered.find(([, words]) => words.test(text))?.[0] ?? "unknown";
}

function orderIdIn(text: string, store: StoreProfile) {
  const labelled =
    /\border\s*(?:number|no\.?|id|#)?\s*[:#]?\s*(#?[A-Z0-9][A-Z0-9_-]{2,30}[A-Z0-9])/giu;
  for (const match of text.matchAll(labelled)) {
    const found = match[1]?.replace(/^#/u, "");
    if (found !== undefined && store.orderId.test(found)) return found;
  }
  // A store whose ids have a shape nobody else's has (Amazon's 3-7-7, Flipkart's OD...) is read
  // anywhere in the mail, as its subject often carries it bare.
  const unlabelled =
    store.id === "amazon"
      ? /\b\d{3}-\d{7}-\d{7}\b/u
      : store.id === "flipkart"
        ? /\bOD\d{15,21}\b/u
        : store.id === "bestbuy"
          ? /\bBBY01-\d{9,12}\b/u
          : store.id === "ebay"
            ? /\b\d{2}-\d{5}-\d{5}\b/u
            : undefined;
  const bare = unlabelled?.exec(text)?.[0];
  return bare !== undefined && store.orderId.test(bare) ? bare : undefined;
}

function trackingIn(text: string) {
  const trackingLabel =
    /\b(?:tracking\s*(?:number|no\.?|id|#)|AWB(?:\s*(?:number|no\.?))?|waybill(?:\s*(?:number|no\.?))?|consignment\s*(?:number|no\.?)?)\s*[:#]?\s*([A-Z0-9][A-Z0-9 -]{7,34}[A-Z0-9])/giu;
  const named = couriersNamedIn(text);
  for (const match of text.matchAll(trackingLabel)) {
    const printed = match[1] ?? "";
    // The label's number ends at the first word that is not part of it.
    const number = cleanNumber(
      /^[A-Z0-9]+(?:[ -][A-Z0-9]+)*/u.exec(printed)?.[0] ?? ""
    );
    const carrier = courierOfNumber(number, named);
    if (carrier !== undefined) return { carrier, trackingNumber: number };
    // A label's number may run into the next word: try its first piece alone.
    const first = cleanNumber(printed.split(/[ ]/u)[0] ?? "");
    const firstCarrier = courierOfNumber(first, named);
    if (firstCarrier !== undefined) {
      return { carrier: firstCarrier, trackingNumber: first };
    }
  }
  for (const [token] of text.matchAll(
    /\b(?:1Z[0-9A-Z]{16}|[A-Z]{2}\d{9}(?:US|AU))\b/gu
  )) {
    const carrier = courierOfNumber(token, named);
    if (carrier !== undefined) return { carrier, trackingNumber: token };
  }
  return undefined;
}

function itemsIn(text: string) {
  const found = [
    ...text.matchAll(
      /^\s*(?:item|product)\s*:\s*(.{3,120})$|^\s*(?:\d{1,2})\s*[x×]\s+(.{3,120})$/gimu
    ),
  ]
    .map((match) => (match[1] ?? match[2] ?? "").trim().slice(0, 80))
    .filter((name) => name.length > 0);
  return found.length === 0 ? undefined : found.slice(0, 5);
}

/** The facts of one order mail, or why there are none. */
export function readOrderMail(
  mail: Pick<MailMessage, "id" | "from" | "subject" | "date" | "body">
): OrderMailFacts | { readonly none: NotAnOrderMail } {
  const sender = senderDomainOf(mail.from);
  if (sender === undefined) return { none: "not_a_store" };
  const text = `${mail.subject ?? ""}\n${mail.body}`.slice(0, 40_000);
  let store = storeOfSender(sender);
  // The key the order is kept under: the store's id, or one Shopify shop's own (cold audit 103).
  let key = store?.id;
  let statusPage: string | undefined;
  if (store === undefined) {
    // A Shopify store sends from its own domain, or through Shopify's mailer, and links its own
    // status page. The page must be on the sender's own domain, unless Shopify sent it.
    for (const [address] of text.matchAll(/https:\/\/[^\s"'<>)]+/gu)) {
      const page = shopifyStatusPage(address);
      if (!page) continue;
      if (!belongsTo(sender, "shopify.com") && !belongsTo(page.host, sender)) {
        return { none: "lookalike_link" };
      }
      store = storeById("shopify");
      key = shopifyStoreKey(page.host);
      statusPage = page.href;
      break;
    }
  }
  if (store === undefined || key === undefined) return { none: "not_a_store" };
  const country = countryOf(store, sender);
  const orderId = orderIdIn(text, store);
  if (orderId === undefined) return { none: "no_order_id" };
  const tracking = trackingIn(text);
  const byWords = kindByWords(text);
  const returnSentence =
    /\b(?:return(?:s)? (?:window )?(?:closes|ends|open until|eligible until|by)|eligible for (?:a )?(?:return|refund|replacement) (?:until|through|till|by)|return (?:it )?(?:by|before|until))\b[^.\n]{0,40}/iu.exec(
      text
    )?.[0];
  const deliverySentence =
    /\b(?:arriving|estimated delivery|expected (?:delivery|by|on)|delivery by|will be delivered by|guaranteed delivery)\b[^.\n]{0,40}/iu.exec(
      text
    )?.[0];
  const freeReturn = /\bfree returns?\b/iu.test(text);
  const returnFee =
    moneyAfter(
      text,
      String.raw`(?:restocking fee|return (?:shipping|postage|pickup) fee|return fee)`,
      country
    ) ??
    (freeReturn
      ? { amountMinor: 0, currency: currencyOfCountry[country] }
      : undefined);
  const warranty =
    /\b(\d{1,2})[- ](year|month)s?\b[^.\n]{0,20}\bwarranty\b|\bwarranty\b[^.\n]{0,20}\b(\d{1,2})[- ](year|month)s?\b/iu.exec(
      text
    );
  const warrantyMonths = warranty
    ? Number(warranty[1] ?? warranty[3]) *
      ((warranty[2] ?? warranty[4])?.toLowerCase() === "year" ? 12 : 1)
    : undefined;
  return {
    mailId: mail.id,
    store: key,
    country,
    orderId,
    kindByWords: byWords,
    kind: "unknown",
    sentAt: mail.date,
    total: moneyAfter(
      text,
      String.raw`(?:order total|grand total|total paid|amount paid|total)`,
      country
    ),
    items: itemsIn(mail.body),
    carrier: tracking?.carrier,
    trackingNumber: tracking?.trackingNumber,
    estimatedDelivery:
      deliverySentence === undefined
        ? undefined
        : dateIn(deliverySentence, mail.date),
    returnBy:
      returnSentence === undefined
        ? undefined
        : dateIn(returnSentence, mail.date),
    returnFee,
    returnId:
      /\b(?:return|RMA)\s*(?:id|number|no\.?|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,30})/iu.exec(
        text
      )?.[1],
    refundAmount: moneyAfter(
      text,
      String.raw`(?:refund(?:ed)?(?: amount)?|we(?:'|’)ve refunded|has been refunded)`,
      country
    ),
    cancelConfirmed: byWords === "cancelled" ? true : undefined,
    warrantyMonths:
      warrantyMonths !== undefined &&
      warrantyMonths > 0 &&
      warrantyMonths <= 120
        ? warrantyMonths
        : undefined,
    statusPage,
  };
}

export const orderMailQuestionId = "order_mail_kind";
/** Sure enough of the kind to let it move a follow-up. */
const kindFrom = 0.7;

/** Asked over the mail's subject and its first words, built per call. */
export function orderMailQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(orderMailArtifact))];
}

/** Its seed (decision PRG70). */
export const orderMailArtifact = "question/order-mail.kind";

/** What the question is asked over: the subject and the first words, never the whole mail. */
export function orderMailState(mail: Pick<MailMessage, "subject" | "body">) {
  return {
    mail: `${mail.subject ?? ""}\n${mail.body.slice(0, 1500)}`,
  };
}

/**
 * The kind, settled: the words and the decision layer name the same kind, and the layer is sure
 * enough. Anything else is `unknown`, which proves nothing (fail closed).
 */
export function settleKind(
  facts: OrderMailFacts,
  answers: readonly DecideAnswer[]
): OrderMailFacts {
  const answer = answers.find((each) => each.id === orderMailQuestionId);
  const chance = chanceOfChosen(answer);
  const agreed =
    facts.kindByWords !== "unknown" &&
    answer?.value === facts.kindByWords &&
    chance !== undefined &&
    chance >= kindFrom;
  return { ...facts, kind: agreed ? facts.kindByWords : "unknown" };
}

/** The mail search that finds a person's order mail, for the existing mail tools. */
export function orderMailSearch(store?: StoreProfile) {
  const senders = (store ? [store] : [])
    .flatMap((each) => each.senders)
    .map((domain) => `from:${domain}`);
  const scope = senders.length > 0 ? `(${senders.join(" OR ")}) ` : "";
  return `${scope}(order OR shipped OR delivered OR refund OR return OR cancelled)`;
}

/**
 * A return's or a cancel's terms as the store's own page states them, read before the final
 * press: the last day, a fee, or free in words. Nothing the page does not state.
 */
export function pageTermsIn(
  text: string,
  country: AfterSaleCountry,
  today: string
) {
  const windowSentence =
    /\b(?:return (?:window )?(?:closes|ends)|eligible for (?:a )?(?:return|refund|replacement) (?:until|through|till|by)|return (?:it )?(?:by|before|until)|returnable (?:until|through|till|by))\b[^.\n]{0,40}/iu.exec(
      text
    )?.[0];
  const fee = moneyAfter(
    text,
    String.raw`(?:restocking fee|return (?:shipping|postage|pickup) fee|return fee|cancell?ation fee|convenience fee)`,
    country
  );
  return {
    returnBy:
      windowSentence === undefined ? undefined : dateIn(windowSentence, today),
    fee,
    free:
      fee === undefined &&
      /\bfree returns?\b|\breturn is free\b|\bno (?:return )?fee\b/iu.test(
        text
      ),
  };
}
