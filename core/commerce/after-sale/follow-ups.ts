/**
 * The follow-ups on something the person bought, through us or not (round 2b, builder PU,
 * decisions PUX1, PUX8 to PUX11): track the delivery with short updates in chat, cancel before it
 * ships, start a return within the window, chase a refund until it lands, and keep the receipt and
 * the warranty date. An order is folded from its own store's mail (`order-mail.ts`), and only a
 * settled kind moves it on. Every action that changes anything is asked about first, and the
 * question shows what the yes is bound to: for a return, the last day and any fee, before the yes,
 * read from the order's own mail or page, and the store's usual terms said as only usual. Pure.
 */
import type { Money } from "../../ports/booking/offers";
import type { ParcelReading, ParcelStage } from "../../ports/parcels";
import type { OrderMailFacts } from "./order-mail";
import { sameStatusHost, sameStore, storeById } from "./stores";
import type { AfterSaleCountry, StoreProfile } from "./stores";

export const orderStages = [
  "placed",
  "shipped",
  "out_for_delivery",
  "delivered",
  "cancel_requested",
  "cancelled",
  "return_requested",
  "return_started",
  "refunded",
] as const;
export type OrderStage = (typeof orderStages)[number];

/** One order, as its own mail and our own follow-ups have shown it. Facts only. */
export interface OrderRecord {
  readonly store: string;
  readonly country: AfterSaleCountry;
  readonly orderId: string;
  readonly stage: OrderStage;
  /** YYYY-MM-DD or ISO 8601. */
  readonly placedAt?: string | undefined;
  readonly total?: Money | undefined;
  readonly items?: readonly string[] | undefined;
  readonly carrier?: ParcelReading["carrier"] | undefined;
  readonly trackingNumber?: string | undefined;
  readonly estimatedDelivery?: string | undefined;
  readonly deliveredAt?: string | undefined;
  /** As the mail or the store's page stated it. */
  readonly returnBy?: string | undefined;
  readonly returnFee?: Money | undefined;
  readonly returnId?: string | undefined;
  /** When the refund became owed: a cancel or a return the store took. */
  readonly refundOwedSince?: string | undefined;
  readonly refunded?: Money | undefined;
  readonly refundedAt?: string | undefined;
  readonly warrantyMonths?: number | undefined;
  readonly statusPage?: string | undefined;
  /** The ids of the mails each fact came from: the receipt trail. */
  readonly mailIds: readonly string[];
  /** How many times a refund has been chased. */
  readonly chases: number;
}

const forwardOf: Readonly<Record<OrderStage, number>> = {
  placed: 0,
  shipped: 1,
  out_for_delivery: 2,
  delivered: 3,
  cancel_requested: 1,
  cancelled: 4,
  return_requested: 4,
  return_started: 5,
  refunded: 6,
};

/** A stage moves forward only: a late "shipped" mail never undoes a "delivered" one. */
function moved(from: OrderStage, to: OrderStage): OrderStage {
  return forwardOf[to] >= forwardOf[from] ? to : from;
}

const dayOf = (iso: string | undefined) => iso?.slice(0, 10);

/**
 * One order from its mails, oldest first. Facts with no settled kind still add what they state
 * (a tracking number, a total) and never move the stage.
 */
export function foldOrder(
  facts: readonly OrderMailFacts[],
  start?: OrderRecord
): OrderRecord | undefined {
  const sorted = facts.toSorted(
    (a, b) => Date.parse(a.sentAt ?? "") - Date.parse(b.sentAt ?? "")
  );
  const first = sorted[0];
  if (!first && !start) return undefined;
  let order: OrderRecord = start ?? {
    store: first?.store ?? "",
    country: first?.country ?? "US",
    orderId: first?.orderId ?? "",
    stage: "placed",
    mailIds: [],
    chases: 0,
  };
  for (const fact of sorted) {
    if (!sameStore(order.store, fact.store) || fact.orderId !== order.orderId)
      continue;
    // Another shop's #1001 is not this one (cold audit 103).
    if (!sameStatusHost(order.statusPage, fact.statusPage)) continue;
    if (order.mailIds.includes(fact.mailId)) continue;
    order = withFact(order, fact);
  }
  return order;
}

/** One order with one more of its mails' facts. */
function withFact(order: OrderRecord, fact: OrderMailFacts): OrderRecord {
  // A refund mail that names no amount proves no refund landed: the stage stays where it was
  // (cold audit 102; decision 3950, "it ends only on proof").
  const stage =
    fact.kind === "unknown" ||
    (fact.kind === "refund_issued" && fact.refundAmount === undefined)
      ? order.stage
      : stageOfKind(fact.kind);
  return {
    ...order,
    stage: moved(order.stage, stage),
    placedAt:
      order.placedAt ??
      (fact.kind === "placed" ? dayOf(fact.sentAt) : undefined),
    total: order.total ?? fact.total,
    items: order.items ?? fact.items,
    carrier: fact.carrier ?? order.carrier,
    trackingNumber: fact.trackingNumber ?? order.trackingNumber,
    estimatedDelivery: fact.estimatedDelivery ?? order.estimatedDelivery,
    deliveredAt:
      order.deliveredAt ??
      (fact.kind === "delivered" ? dayOf(fact.sentAt) : undefined),
    returnBy: fact.returnBy ?? order.returnBy,
    returnFee: fact.returnFee ?? order.returnFee,
    returnId: fact.returnId ?? order.returnId,
    refundOwedSince:
      order.refundOwedSince ??
      (fact.kind === "cancelled" || fact.kind === "return_started"
        ? dayOf(fact.sentAt)
        : undefined),
    refunded:
      fact.kind === "refund_issued"
        ? (fact.refundAmount ?? order.refunded)
        : order.refunded,
    refundedAt:
      fact.kind === "refund_issued" && fact.refundAmount !== undefined
        ? dayOf(fact.sentAt)
        : order.refundedAt,
    warrantyMonths: fact.warrantyMonths ?? order.warrantyMonths,
    statusPage: fact.statusPage ?? order.statusPage,
    mailIds: [...order.mailIds, fact.mailId],
  };
}

function stageOfKind(kind: OrderMailFacts["kind"]): OrderStage {
  switch (kind) {
    case "shipped":
      return "shipped";
    case "out_for_delivery":
      return "out_for_delivery";
    case "delivered":
      return "delivered";
    case "cancelled":
      return "cancelled";
    case "return_started":
      return "return_started";
    case "refund_issued":
      return "refunded";
    default:
      return "placed";
  }
}

const msPerDay = 86_400_000;

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Days from one day to another, whole, by the calendar. */
export function daysBetween(from: string, to: string) {
  return Math.round(
    (Date.parse(`${to.slice(0, 10)}T00:00:00Z`) -
      Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) /
      msPerDay
  );
}

/** A day so many business days (Monday to Friday) after another. */
export function addBusinessDays(day: string, count: number) {
  let at = Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
  let left = count;
  while (left > 0) {
    at += msPerDay;
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return isoDay(at);
}

const shortDate = (day: string) =>
  new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** Money as a person reads it, "$45.00", "A$12.95", "₹199". */
export function moneyText(money: Money) {
  const sign =
    money.currency === "USD"
      ? "$"
      : money.currency === "AUD"
        ? "A$"
        : money.currency === "INR"
          ? "₹"
          : `${money.currency} `;
  const value = money.amountMinor / 100;
  const digits = money.currency === "INR" && Number.isInteger(value) ? 0 : 2;
  return `${sign}${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

// Cancel --------------------------------------------------------------------

export type CancelTerms =
  | {
      readonly open: true;
      readonly feeNote?: string | undefined;
      readonly needsSeller: boolean;
    }
  | {
      readonly open: false;
      readonly why: "shipped" | "already_closed" | "unknown_store";
    };

/** Whether it can still be cancelled: before it ships, and only while nothing closed it. */
export function cancelTerms(order: OrderRecord): CancelTerms {
  const store = storeById(order.store);
  if (!store) return { open: false, why: "unknown_store" };
  if (order.stage !== "placed" && order.stage !== "cancel_requested") {
    return {
      open: false,
      why:
        order.stage === "cancelled" || order.stage === "refunded"
          ? "already_closed"
          : "shipped",
    };
  }
  return {
    open: true,
    feeNote: store.cancel.feeNote,
    needsSeller: store.cancel.until === "seller_accepts",
  };
}

// Return --------------------------------------------------------------------

/** Where a window or a fee was read: the order's own mail or page, or only the store's usual. */
export type TermsSource = "mail" | "page" | "usual" | "none";

export interface ReturnTerms {
  readonly open: boolean;
  readonly why?:
    | "closed"
    | "not_delivered"
    | "already_started"
    | "unknown_store";
  /** YYYY-MM-DD, or none known. */
  readonly returnBy?: string | undefined;
  readonly returnBySource: TermsSource;
  readonly daysLeft?: number | undefined;
  readonly fee?: Money | undefined;
  readonly feeSource: TermsSource;
  /** The store's own words on fees, said beside a fee that is only usual or not known. */
  readonly feeNote: string;
}

/** What the store's own page for this return showed, read before the yes. */
export interface ReturnPageTerms {
  readonly returnBy?: string | undefined;
  readonly fee?: Money | undefined;
  /** The page said in words that the return is free. */
  readonly free?: boolean | undefined;
}

/**
 * The window and the fee for a return, from the best source there is: the store's page for this
 * order, then the order's mail, then the store's usual days from delivery, said as usual.
 */
export function returnTerms(
  order: OrderRecord,
  today: string,
  page?: ReturnPageTerms
): ReturnTerms {
  const store = storeById(order.store);
  if (!store) {
    return {
      open: false,
      why: "unknown_store",
      returnBySource: "none",
      feeSource: "none",
      feeNote: "",
    };
  }
  const usualBy =
    order.deliveredAt !== undefined && store.returns.usualDays !== null
      ? isoDay(
          Date.parse(`${order.deliveredAt}T00:00:00Z`) +
            store.returns.usualDays * msPerDay
        )
      : undefined;
  const [returnBy, returnBySource]: [string | undefined, TermsSource] =
    page?.returnBy !== undefined
      ? [page.returnBy, "page"]
      : order.returnBy !== undefined
        ? [order.returnBy, "mail"]
        : usualBy !== undefined
          ? [usualBy, "usual"]
          : [undefined, "none"];
  const pageFee =
    page?.fee ??
    (page?.free === true
      ? { amountMinor: 0, currency: order.total?.currency ?? "USD" }
      : undefined);
  const [fee, feeSource]: [Money | undefined, TermsSource] =
    pageFee !== undefined
      ? [pageFee, "page"]
      : order.returnFee !== undefined
        ? [order.returnFee, "mail"]
        : [undefined, "none"];
  const daysLeft =
    returnBy === undefined ? undefined : daysBetween(today, returnBy);
  const base = {
    returnBy,
    returnBySource,
    daysLeft,
    fee,
    feeSource,
    feeNote: store.returns.feeNote,
  };
  if (
    order.stage === "return_requested" ||
    order.stage === "return_started" ||
    order.stage === "refunded"
  ) {
    return { ...base, open: false, why: "already_started" };
  }
  if (order.stage === "cancelled") {
    return { ...base, open: false, why: "already_started" };
  }
  if (daysLeft !== undefined && daysLeft < 0) {
    return { ...base, open: false, why: "closed" };
  }
  if (
    order.stage !== "delivered" &&
    order.deliveredAt === undefined &&
    returnBySource !== "page"
  ) {
    return { ...base, open: false, why: "not_delivered" };
  }
  return { ...base, open: true };
}

/** The window, in words: its last day and how long is left, or that the store's page decides. */
export function windowWords(terms: ReturnTerms) {
  if (terms.returnBy === undefined) {
    return "return window: not stated, so I'll read it on the store's page before anything is sent";
  }
  const left =
    terms.daysLeft === undefined
      ? ""
      : terms.daysLeft === 0
        ? " (last day today)"
        : ` (${String(terms.daysLeft)} day${terms.daysLeft === 1 ? "" : "s"} left)`;
  const usual =
    terms.returnBySource === "usual"
      ? ", the store's usual days from delivery; its page decides"
      : "";
  return `return window: until ${shortDate(terms.returnBy)}${left}${usual}`;
}

/** The fee, in words: the amount, free, or that the store's page shows it before it is sent. */
export function feeWords(terms: ReturnTerms) {
  if (terms.fee !== undefined) {
    return terms.fee.amountMinor === 0
      ? "return fee: none, the return is free"
      : `return fee: ${moneyText(terms.fee)}`;
  }
  return `return fee: not stated for this order (${terms.feeNote}); I'll stop and tell you if the page shows one`;
}

/**
 * The question a return's yes is bound to. The window and any fee are in it, every time, before
 * the yes (pass line PU-R2).
 */
export function returnQuestion(
  order: OrderRecord,
  store: StoreProfile,
  terms: ReturnTerms,
  reason: string
) {
  return [
    `start a return of your ${store.name} order ${order.orderId}${order.items?.[0] ? ` (${order.items[0]})` : ""}?`,
    windowWords(terms),
    feeWords(terms),
    `reason: ${reason}`,
    `the refund comes once ${store.name} has it back, usually within ${String(store.refund.usualBusinessDays)} business days`,
  ].join("\n");
}

/** The question a cancel's yes is bound to, with any fee the store may take. */
export function cancelQuestion(
  order: OrderRecord,
  store: StoreProfile,
  terms: Extract<CancelTerms, { open: true }>
) {
  return [
    `cancel your ${store.name} order ${order.orderId}${order.items?.[0] ? ` (${order.items[0]})` : ""}?`,
    terms.feeNote === undefined
      ? "cancel fee: none stated"
      : `cancel fee: ${terms.feeNote}`,
    terms.needsSeller
      ? "the seller has to accept it, so it isn't cancelled until they do"
      : "it isn't cancelled until the store confirms it",
  ].join("\n");
}

// Tracking ------------------------------------------------------------------

/** How long until the next look, by where the parcel stands. */
const nextLookMinutes: Readonly<Record<ParcelStage, number | undefined>> = {
  label_created: 12 * 60,
  in_transit: 6 * 60,
  out_for_delivery: 60,
  delivered: undefined,
  exception: 3 * 60,
  returned_to_sender: undefined,
  unknown: 12 * 60,
};

const stageWords: Readonly<Record<ParcelStage, string>> = {
  label_created: "has a label and is waiting for the courier",
  in_transit: "is on its way",
  out_for_delivery: "is out for delivery today",
  delivered: "was delivered",
  exception: "has a delivery problem",
  returned_to_sender: "is going back to the sender",
  unknown: "has no news from the courier yet",
};

/**
 * A short update for chat when something changed: a new stage, or a new estimate. Quiet
 * otherwise. Built from a courier's reading only (a link reads nothing, so it says nothing).
 */
export function trackingUpdate(
  order: OrderRecord,
  before:
    | { readonly stage?: ParcelStage; readonly estimate?: string }
    | undefined,
  reading: ParcelReading
) {
  const store = storeById(order.store);
  const name = store?.name ?? "your";
  const next = nextLookMinutes[reading.stage];
  const estimate = reading.estimatedDelivery?.slice(0, 10);
  const stageChanged = before?.stage !== reading.stage;
  const estimateChanged =
    estimate !== undefined && estimate !== before?.estimate?.slice(0, 10);
  if (!stageChanged && !estimateChanged) {
    return { say: undefined, nextLookMinutes: next };
  }
  const where =
    reading.stage === "in_transit" && reading.events[0]?.where
      ? `, last seen in ${reading.events[0].where}`
      : "";
  const when =
    estimate !== undefined && reading.stage !== "delivered"
      ? `, expected ${shortDate(estimate)}`
      : "";
  const problem =
    reading.stage === "exception" && reading.events[0]?.says
      ? `: ${reading.events[0].says.slice(0, 120)}`
      : "";
  return {
    say: `your ${name} parcel ${stageWords[reading.stage]}${where}${when}${problem}`,
    nextLookMinutes: next,
  };
}

// Refund chase --------------------------------------------------------------

/** How many days apart a chase is, once a refund is late, and how many before escalating. */
const chaseEveryDays = 3;
const chasesBeforeEscalating = 3;

export type RefundChase =
  | { readonly state: "not_owed" }
  | {
      readonly state: "landed";
      readonly amount?: Money | undefined;
      readonly on?: string | undefined;
    }
  | {
      readonly state: "waiting";
      readonly expectedBy: string;
      readonly nextLook: string;
    }
  | {
      readonly state: "late";
      readonly expectedBy: string;
      readonly nextLook: string;
      /** What to do now: look again in their mail, ask the store, or escalate. */
      readonly step: "ask_store" | "escalate";
      readonly say: string;
    };

/**
 * Where a refund stands, and what the chase does next. It ends only when a refund is proven
 * (the store's own refund mail with its amount, or the store's interface) or the person says it
 * landed; until then it keeps a next look, so it never quietly stops.
 *
 * The `refunded` stage is itself proof (A2S3): only a refund mail with its amount or a proven
 * landing sets it now (finding 102), and a landing the store's interface proves may name no
 * amount. An order kept at that stage before, whose person was told it had landed, stays landed.
 */
export function refundChase(order: OrderRecord, today: string): RefundChase {
  const store = storeById(order.store);
  if (order.refunded !== undefined || order.stage === "refunded") {
    return { state: "landed", amount: order.refunded, on: order.refundedAt };
  }
  if (order.refundOwedSince === undefined || !store) {
    return { state: "not_owed" };
  }
  const expectedBy = addBusinessDays(
    order.refundOwedSince,
    store.refund.usualBusinessDays
  );
  if (daysBetween(today, expectedBy) >= 0) {
    return { state: "waiting", expectedBy, nextLook: expectedBy };
  }
  const nextLook = isoDay(
    Date.parse(`${today}T00:00:00Z`) + chaseEveryDays * msPerDay
  );
  const escalate = order.chases >= chasesBeforeEscalating;
  const owed =
    order.total === undefined ? "" : ` (up to ${moneyText(order.total)})`;
  return {
    state: "late",
    expectedBy,
    nextLook,
    step: escalate ? "escalate" : "ask_store",
    say: escalate
      ? `the refund for your ${store.name} order ${order.orderId}${owed} is ${String(-daysBetween(today, expectedBy))} days past when it was due. next step: ${store.escalation}. want me to draft it?`
      : `the refund for your ${store.name} order ${order.orderId}${owed} was due by ${shortDate(expectedBy)} and I can't see it yet. want me to draft a note to ${store.name}?`,
  };
}

// Receipt and warranty ------------------------------------------------------

const lawNote: Readonly<Record<AfterSaleCountry, string>> = {
  US: "the manufacturer's warranty decides; keep the receipt for it",
  AU: "the consumer guarantees under the Australian Consumer Law last as long as is reasonable for the item, beyond any warranty, so keep the receipt",
  IN: "the manufacturer's warranty decides, and the Consumer Protection Act 2019 covers a defect; keep the invoice",
};

/**
 * What is kept for the receipt, and the warranty's end where the mail states its length. A warranty
 * is never guessed: with no stated length there is no date, only the note for their country.
 */
export function receiptOf(order: OrderRecord) {
  const from = order.deliveredAt ?? order.placedAt;
  const warrantyUntil =
    order.warrantyMonths !== undefined && from !== undefined
      ? addMonths(from, order.warrantyMonths)
      : undefined;
  return {
    keep: {
      store: order.store,
      orderId: order.orderId,
      total: order.total,
      placedAt: order.placedAt,
      deliveredAt: order.deliveredAt,
      items: order.items,
      mailIds: order.mailIds,
    },
    warrantyUntil,
    remindAt:
      warrantyUntil === undefined
        ? undefined
        : isoDay(Date.parse(`${warrantyUntil}T00:00:00Z`) - 30 * msPerDay),
    note: lawNote[order.country],
  };
}

function addMonths(day: string, count: number) {
  const at = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  const target = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + count, 1)
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(at.getUTCDate(), lastDay));
  return isoDay(target.getTime());
}
