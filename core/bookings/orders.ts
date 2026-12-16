/**
 * The on-demand states of the booking lifecycle (round 2b, builder ODC, decisions ODC1 to ODC10):
 * food, groceries and rides, which happen now rather than at a time. BK's lifecycle in
 * `core/bookings/model.ts` holds a booking from the yes to its end; an order adds the states a
 * booking never has (quoted, placed, tracking, delivered or completed, issue) and keeps its
 * routes, receipts and events. Field round 2 (ODC-2, decision ORT1) folded them into
 * `BookingStatus` and `BookingVertical`: an `OrderRecord` is a `BookingRecord`.
 *
 * Pure: every function takes a record and returns the next one, with nothing stored here.
 *
 * Fail closed throughout: a quote that does not add up is never put to a yes; a yes binds the exact
 * total; nothing is called placed without the provider's own order id; a lost answer is read back,
 * never sent again, unless the provider honours our idempotency key; a duplicate is read back.
 */
import type { Money } from "../ports/booking/offers";
import type { RideOption } from "../ports/booking/rides";
import type {
  Cart,
  CancelQuote,
  IssueKind,
  IssueOutcome,
  OnDemandAbilities,
  OnDemandRoute,
  OnDemandVertical,
  OrderRefusal,
  ProviderOrder,
  ProviderOrderState,
  Quote,
} from "../ports/booking/on-demand";
import type {
  BookingEvent,
  BookingEventKind,
  BookingRecord,
  BookingStatus,
  Receipt,
  ReceiptKind,
} from "./model";
import { isOrderVertical } from "./model";

/**
 * An order's statuses, events and receipts are BK's own (ODC-2, decision ORT1): one lifecycle.
 * These name the part of each an order uses, derived from `core/bookings/model.ts`.
 */
export type OrderStatus = Extract<
  BookingStatus,
  | "quoted"
  | "placed"
  | "tracking"
  | "delivered"
  | "completed"
  | "issue"
  | "cancelled"
  | "failed"
  | "unclear"
  | "handed_back"
>;

export type OrderEventKind = Extract<
  BookingEventKind,
  | "quoted"
  | "placed"
  | "refused"
  | "lost"
  | "tracked"
  | "delivered"
  | "completed"
  | "cancel_asked"
  | "cancelled"
  | "issue_opened"
  | "issue_resolved"
  | "read_back"
  | "handed_back"
>;

/**
 * An order is a booking record (ODC-2, RD-3): kept in the same ledger, listed with the rest, and
 * forgotten with them. What a booking has that an order fills in from its quote: the venue is the
 * store (or a ride's type), `at` is when it was priced, the party is one, the policy is the
 * quote's cancel terms, and `externalId` and `confirmationCode` follow the provider's order id and
 * reference. What only an order has sits beside them.
 */
export interface OrderRecord extends BookingRecord {
  readonly vertical: OnDemandVertical;
  readonly route: OnDemandRoute;
  readonly status: OrderStatus;
  /** The provider's adapter id (also `via`). */
  readonly provider: string;
  readonly supplier: string;
  readonly quote: Quote;
  /** What the person said yes to, exactly. */
  readonly approved?: Money | undefined;
  /** The idempotency key the place went with, kept so a read-back or a retry uses the same. */
  readonly placeKey?: string | undefined;
  /** The provider's own order id: only ever from its answer. */
  readonly orderId?: string | undefined;
  readonly reference?: string | undefined;
  readonly providerState?: ProviderOrderState | undefined;
  readonly etaMinutes?: number | undefined;
  readonly trackLink?: string | undefined;
  readonly issue?:
    | { readonly kind: IssueKind; readonly outcome?: IssueOutcome | undefined }
    | undefined;
  /**
   * Every state the person has been told about, so tracking says each change once however often
   * it is read (decision ORT6).
   */
  readonly told?: readonly ProviderOrderState[] | undefined;
  /** The cart it was priced from, so a fresh quote before the place prices the same (ORT2). */
  readonly cart?: Cart | undefined;
  /** A ride's chosen option: its fare kind and cancel steps, for the place and the cancel. */
  readonly rideOption?: RideOption | undefined;
}

/** A booking record that is an order, or undefined: the ledger holds both (ODC-2). */
export function asOrder(record: BookingRecord): OrderRecord | undefined {
  if (!isOrderVertical(record.vertical) || !("quote" in record))
    return undefined;
  // SAFETY: only `startOrder` and `step` below write a record with an order vertical and a quote.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Checked by the two fields.
  return record as OrderRecord;
}

// Money ---------------------------------------------------------------------

function sum(amounts: readonly Money[]) {
  return amounts.reduce((total, money) => total + money.amountMinor, 0);
}

/** "USD 12.50", from minor units; a currency without cents is shown whole. */
export function formatMoney(money: Money) {
  const digits = zeroDecimal.has(money.currency) ? 0 : 2;
  const value = (money.amountMinor / 10 ** digits).toFixed(digits);
  return `${money.currency} ${value}`;
}

const zeroDecimal: ReadonlySet<string> = new Set([
  "JPY",
  "KRW",
  "VND",
  "CLP",
  "ISK",
]);

function sameMoney(a: Money, b: Money) {
  return a.currency === b.currency && a.amountMinor === b.amountMinor;
}

// Quote ---------------------------------------------------------------------

export type QuoteFault =
  | "mixed_currency"
  | "line_total"
  | "subtotal"
  | "total"
  | "negative"
  | "empty"
  | "surge_unpriced";

/**
 * Whether a quote adds up, line by line: each line is its unit price times its quantity, the
 * subtotal is the lines, and the total is the subtotal plus fees, taxes and tip, less promotions.
 * A quote that fails is never put to a yes (ODC2).
 */
export function checkQuote(quote: Quote): readonly QuoteFault[] {
  const faults = new Set<QuoteFault>();
  const currency = quote.total.currency;
  const all: Money[] = [
    quote.subtotal,
    quote.total,
    ...quote.lines.flatMap((line) => [line.unitPrice, line.lineTotal]),
    ...quote.fees.map((fee) => fee.amount),
    ...quote.taxes.map((tax) => tax.amount),
    ...quote.promotions.map((promo) => promo.amount),
    ...(quote.tip ? [quote.tip] : []),
    ...(quote.surge ? [quote.surge.amount] : []),
  ];
  if (all.some((money) => money.currency !== currency))
    faults.add("mixed_currency");
  if (
    all.some(
      (money) => money.amountMinor < 0 || !Number.isInteger(money.amountMinor)
    )
  ) {
    faults.add("negative");
  }
  if (quote.lines.length === 0) faults.add("empty");
  for (const line of quote.lines) {
    if (
      line.quantity <= 0 ||
      line.lineTotal.amountMinor !== line.unitPrice.amountMinor * line.quantity
    ) {
      faults.add("line_total");
    }
  }
  const lines = sum(quote.lines.map((line) => line.lineTotal));
  if (lines !== quote.subtotal.amountMinor) faults.add("subtotal");
  const expected =
    quote.subtotal.amountMinor +
    sum(quote.fees.map((fee) => fee.amount)) +
    sum(quote.taxes.map((tax) => tax.amount)) +
    (quote.tip?.amountMinor ?? 0) -
    sum(quote.promotions.map((promo) => promo.amount));
  if (expected !== quote.total.amountMinor) faults.add("total");
  const surge = quote.surge;
  if (surge && surge.amount.amountMinor > 0) {
    const named = quote.fees.some((fee) => sameMoney(fee.amount, surge.amount));
    if (!named) faults.add("surge_unpriced");
  }
  return [...faults];
}

/** The quote as short lines, every charge named, for the person to say yes or no to. */
export function quoteLines(quote: Quote): readonly string[] {
  const lines = quote.lines.map(
    (line) =>
      `${String(line.quantity)} × ${line.name}: ${formatMoney(line.lineTotal)}`
  );
  for (const dropped of quote.dropped ?? [])
    lines.push(`Not available: ${dropped.itemId} (${dropped.why})`);
  lines.push(`Items: ${formatMoney(quote.subtotal)}`);
  for (const fee of quote.fees)
    lines.push(`${fee.label}: ${formatMoney(fee.amount)}`);
  if (quote.surge) {
    lines.push(
      `Busy-time price ×${String(quote.surge.multiplier)} (in the fees above)`
    );
  }
  for (const tax of quote.taxes)
    lines.push(`${tax.label}: ${formatMoney(tax.amount)}`);
  if (quote.tip) lines.push(`Tip: ${formatMoney(quote.tip)}`);
  for (const promo of quote.promotions)
    lines.push(`${promo.label}: −${formatMoney(promo.amount)}`);
  lines.push(`Total: ${formatMoney(quote.total)}`);
  if (quote.etaMinutes !== undefined)
    lines.push(`About ${String(quote.etaMinutes)} min`);
  lines.push(cancelLine(quote));
  return lines;
}

function cancelLine(quote: Quote) {
  const { cancel } = quote;
  if (!cancel.possible) return "Can't be cancelled once placed";
  if (cancel.freeUntil && cancel.feeAfter) {
    return `Free to cancel until ${cancel.freeUntil}, then ${formatMoney(cancel.feeAfter)}`;
  }
  if (cancel.feeAfter)
    return `Cancelling costs ${formatMoney(cancel.feeAfter)}`;
  return "Free to cancel until it's accepted";
}

// Lifecycle -----------------------------------------------------------------

function step(
  record: OrderRecord,
  now: number,
  kind: OrderEventKind,
  change: Partial<OrderRecord>,
  reason?: string
): OrderRecord {
  const event: BookingEvent = { kind, at: now, reason };
  const next = { ...record, ...change };
  return {
    ...next,
    // BK's own fields follow the provider's proof, so "my bookings" reads an order as it is.
    externalId: next.orderId,
    confirmationCode: next.reference,
    howToChange: { ...next.howToChange, link: next.trackLink },
    history: [...record.history, event],
    updatedAt: now,
  };
}

/** YYYY-MM-DDTHH:MM on that clock; UTC where the zone is unknown. */
function localMinute(now: number, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const part = (type: string) =>
      parts.find((one) => one.type === type)?.value ?? "00";
    return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
  } catch {
    return new Date(now).toISOString().slice(0, 16);
  }
}

export function startOrder(input: {
  readonly id: string;
  readonly ownerRef: string;
  readonly supplier: string;
  readonly route: OnDemandRoute;
  readonly quote: Quote;
  readonly now: number;
  /** IANA, the person's own clock, for `at`; left out, UTC. */
  readonly timeZone?: string | undefined;
}): OrderRecord {
  const timeZone = input.timeZone ?? "UTC";
  const { cancel } = input.quote;
  return {
    id: input.id,
    ownerRef: input.ownerRef,
    vertical: input.quote.vertical,
    provider: input.quote.provider,
    supplier: input.supplier,
    route: input.route,
    via: input.quote.provider,
    venue: { name: input.quote.storeName, timeZone },
    at: localMinute(input.now, timeZone),
    partySize: 1,
    policy: {
      cancelBy: cancel.freeUntil,
      noShowFee: cancel.feeAfter,
      terms: cancel.terms,
    },
    howToChange: { route: input.route, changeInPlace: false },
    status: "quoted",
    quote: input.quote,
    receipts: [],
    history: [{ kind: "quoted", at: input.now }],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export type PlaceCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "not_quoted"
        | "quote_faulty"
        | "quote_expired"
        | "not_what_was_approved"
        | "cannot_place";
    };

/**
 * Whether this record may be placed now with this yes: still quoted, a quote that adds up and has
 * not lapsed, a provider that places, and a yes bound to the exact total (ODC3).
 */
export function mayPlace(
  record: OrderRecord,
  approved: Money,
  can: OnDemandAbilities,
  now: number
): PlaceCheck {
  if (record.status !== "quoted") return { ok: false, reason: "not_quoted" };
  if (!can.place) return { ok: false, reason: "cannot_place" };
  if (checkQuote(record.quote).length > 0)
    return { ok: false, reason: "quote_faulty" };
  if (record.quote.expiresAt && Date.parse(record.quote.expiresAt) <= now) {
    return { ok: false, reason: "quote_expired" };
  }
  if (!sameMoney(approved, record.quote.total)) {
    return { ok: false, reason: "not_what_was_approved" };
  }
  return { ok: true };
}

/**
 * A fresh quote for the same cart, before a yes or after a refusal that asks for one: the record
 * is quoted again, with no yes, and the next place needs a yes to this quote (ORT2).
 */
export function requote(record: OrderRecord, quote: Quote, now: number) {
  return step(
    record,
    now,
    "quoted",
    { status: "quoted", quote, approved: undefined, placeKey: undefined },
    "requoted"
  );
}

/** The yes is recorded with the key the place goes with, before anything is sent. */
export function markApproved(
  record: OrderRecord,
  approved: Money,
  placeKey: string,
  now: number
) {
  return step(record, now, "quoted", { approved, placeKey }, "approved");
}

/**
 * The provider's answer to a place. Its order id is the proof; a total other than the yes is
 * chased as an issue at once, never let stand (ODC3).
 */
export function applyPlaced(
  record: OrderRecord,
  order: ProviderOrder,
  now: number
): OrderRecord {
  if (!order.orderId.trim()) return applyLost(record, now);
  const approved = record.approved ?? record.quote.total;
  const base = {
    orderId: order.orderId,
    reference: order.reference,
    providerState: order.state,
    etaMinutes: order.etaMinutes,
    trackLink: order.trackLink,
  };
  if (!sameMoney(order.total, approved)) {
    return step(
      record,
      now,
      "issue_opened",
      { ...base, status: "issue", issue: { kind: "overcharged" } },
      "total_mismatch"
    );
  }
  const placed = step(record, now, "placed", { ...base, status: "placed" });
  return addReceipt(placed, "booked", now, [
    `${record.supplier}: ${record.quote.storeName}`,
    ...record.quote.lines.map(
      (line) => `${String(line.quantity)} × ${line.name}`
    ),
    `Total ${formatMoney(order.total)}`,
    `Order ${order.reference}`,
  ]);
}

/** What happens after a refusal: the lifecycle answers each one differently (ODC5). */
export type AfterRefusal =
  | "requote"
  | "other_store"
  | "payment"
  | "read_back"
  | "hand_back"
  // Offer other delivery slots and a new quote; never place without one (GR-2).
  | "reslot";

const nextAfter: Readonly<Record<OrderRefusal, AfterRefusal>> = {
  item_unavailable: "requote",
  price_changed: "requote",
  quote_expired: "requote",
  store_closed: "other_store",
  out_of_range: "other_store",
  payment_declined: "payment",
  duplicate: "read_back",
  not_found: "read_back",
  too_late: "hand_back",
  not_allowed: "hand_back",
  slot_gone: "reslot",
};

export function afterRefusal(refusal: OrderRefusal): AfterRefusal {
  return nextAfter[refusal];
}

export function applyRefused(
  record: OrderRecord,
  refusal: OrderRefusal,
  now: number
) {
  const next = afterRefusal(refusal);
  if (next === "read_back")
    return step(record, now, "refused", { status: "unclear" }, refusal);
  if (next === "hand_back")
    return step(record, now, "handed_back", { status: "handed_back" }, refusal);
  return step(record, now, "refused", { status: "failed" }, refusal);
}

/** A place whose answer never came: it may exist, so it is read back before anything else. */
export function applyLost(record: OrderRecord, now: number) {
  return step(record, now, "lost", { status: "unclear" }, "no_answer");
}

/** Whether a lost place may be sent again: only with the same key, to a provider that honours it. */
export function mayResend(record: OrderRecord, can: OnDemandAbilities) {
  return (
    record.status === "unclear" &&
    can.idempotentPlace &&
    record.placeKey !== undefined
  );
}

const tracking: ReadonlySet<ProviderOrderState> = new Set([
  "placed",
  "accepted",
  "preparing",
  "driver_assigned",
  "picked_up",
  "on_the_way",
  "arriving",
]);

function statusFor(
  state: ProviderOrderState,
  vertical: OnDemandVertical
): OrderStatus {
  if (state === "placed") return "placed";
  if (tracking.has(state)) return "tracking";
  if (state === "delivered")
    return vertical === "ride" ? "completed" : "delivered";
  if (state === "completed")
    return vertical === "ride" ? "completed" : "delivered";
  return state === "cancelled" ? "cancelled" : "failed";
}

/**
 * A read of the order. It moves the record on and says, in one short line, what changed, or
 * nothing when nothing a person would care about did, so updates stay few (ODC6). A read of an
 * order the provider does not have, after a lost place, is a failure; it was never placed.
 */
/** A read of an order: the record moved on, and the one line to tell the person, if any. */
export interface TrackedRead {
  readonly record: OrderRecord;
  readonly update: string | null;
}

export function applyTracked(
  record: OrderRecord,
  order: ProviderOrder | null,
  now: number
): TrackedRead {
  if (order === null) {
    if (record.status === "unclear") {
      return {
        record: step(
          record,
          now,
          "read_back",
          { status: "failed" },
          "never_placed"
        ),
        update: null,
      };
    }
    return {
      record: step(record, now, "read_back", {}, "not_found"),
      update: null,
    };
  }
  if (record.status === "issue" || record.status === "cancelled") {
    return {
      record: step(record, now, "tracked", { providerState: order.state }),
      update: null,
    };
  }
  const status = statusFor(order.state, record.vertical);
  const kind: OrderEventKind =
    status === "delivered"
      ? "delivered"
      : status === "completed"
        ? "completed"
        : "tracked";
  const moved = step(
    record,
    now,
    record.status === "unclear" ? "read_back" : kind,
    {
      status,
      orderId: order.orderId,
      reference: order.reference,
      providerState: order.state,
      etaMinutes: order.etaMinutes,
      trackLink: order.trackLink ?? record.trackLink,
    }
  );
  const changed = order.state !== record.providerState;
  const withReceipt =
    (status === "delivered" || status === "completed") && changed
      ? addReceipt(moved, "delivered", now, [
          `${record.supplier}: ${record.quote.storeName}`,
          `Total ${formatMoney(order.total)}`,
          `Order ${order.reference}`,
        ])
      : moved;
  return {
    record: withReceipt,
    update: changed ? updateLine(record, order) : null,
  };
}

function updateLine(record: OrderRecord, order: ProviderOrder): string | null {
  const who = record.quote.storeName;
  const eta =
    order.etaMinutes === undefined
      ? ""
      : `, about ${String(order.etaMinutes)} min`;
  const courier = order.courier?.name ?? "Your driver";
  const ride = record.vertical === "ride";
  const lines: Readonly<Record<ProviderOrderState, string | null>> = {
    placed: null,
    accepted: `${who} has your order${eta}`,
    preparing:
      record.vertical === "grocery"
        ? `Your groceries are being packed${eta}`
        : `${who} is making it${eta}`,
    driver_assigned: `${courier} is on the way to pick up${eta}`,
    picked_up: ride ? `${courier} is on the way${eta}` : `On its way${eta}`,
    on_the_way: ride ? `${courier} is on the way${eta}` : `On its way${eta}`,
    arriving: ride ? `${courier} is almost there` : "Almost at your door",
    delivered: "Delivered",
    completed: ride ? "You've arrived" : "Delivered",
    cancelled: `${record.supplier} cancelled it`,
    failed: `${record.supplier} couldn't complete it`,
  };
  return lines[order.state];
}

/** What a cancel would take, before it is asked: a hand-back, a fee to agree, or free (ODC7). */
export type CancelPlan =
  | { readonly kind: "free" }
  | { readonly kind: "fee"; readonly fee: Money }
  | { readonly kind: "too_late"; readonly why?: string | undefined }
  | { readonly kind: "hand_back"; readonly link?: string | undefined };

export function planCancel(
  record: OrderRecord,
  can: OnDemandAbilities,
  quoteNow: CancelQuote | null,
  link?: string
): CancelPlan {
  const live =
    record.status === "placed" ||
    record.status === "tracking" ||
    record.status === "unclear";
  if (!live) return { kind: "too_late", why: record.status };
  if (!can.cancel) return { kind: "hand_back", link };
  if (!quoteNow) {
    // No word on the fee: never cancel blind if the quote said a fee may apply.
    if (
      record.quote.cancel.feeAfter &&
      record.quote.cancel.feeAfter.amountMinor > 0
    ) {
      return { kind: "fee", fee: record.quote.cancel.feeAfter };
    }
    return record.quote.cancel.possible
      ? { kind: "free" }
      : { kind: "too_late" };
  }
  if (!quoteNow.possible) return { kind: "too_late", why: quoteNow.why };
  if (quoteNow.fee && quoteNow.fee.amountMinor > 0)
    return { kind: "fee", fee: quoteNow.fee };
  return { kind: "free" };
}

export function applyCancelled(
  record: OrderRecord,
  order: ProviderOrder,
  now: number,
  fee?: Money
) {
  if (order.state !== "cancelled") {
    return step(
      record,
      now,
      "cancel_asked",
      { providerState: order.state },
      "not_cancelled"
    );
  }
  const cancelled = step(record, now, "cancelled", {
    status: "cancelled",
    providerState: "cancelled",
  });
  return addReceipt(cancelled, "cancelled", now, [
    `${record.supplier}: ${record.quote.storeName}`,
    fee && fee.amountMinor > 0
      ? `Cancellation fee ${formatMoney(fee)}`
      : "No cancellation fee",
    `Order ${order.reference}`,
  ]);
}

export function openIssue(record: OrderRecord, kind: IssueKind, now: number) {
  return step(
    record,
    now,
    "issue_opened",
    { status: "issue", issue: { kind } },
    kind
  );
}

export function applyIssueOutcome(
  record: OrderRecord,
  outcome: IssueOutcome,
  now: number
) {
  const kind = record.issue?.kind ?? "other";
  const done = outcome.status === "refunded" || outcome.status === "credited";
  const next = step(
    record,
    now,
    outcome.status === "handed_back" ? "handed_back" : "issue_resolved",
    {
      issue: { kind, outcome },
      status: done
        ? record.vertical === "ride"
          ? "completed"
          : "delivered"
        : "issue",
    },
    outcome.status
  );
  if (!done || !outcome.amount) return next;
  return addReceipt(next, "refunded", now, [
    `${record.supplier}: ${outcome.status === "refunded" ? "refund" : "credit"} ${formatMoney(outcome.amount)}`,
    ...(outcome.caseId ? [`Case ${outcome.caseId}`] : []),
  ]);
}

function addReceipt(
  record: OrderRecord,
  kind: ReceiptKind,
  now: number,
  lines: readonly string[]
): OrderRecord {
  const receipt: Receipt = {
    kind,
    at: now,
    code: record.reference,
    lines,
  };
  return { ...record, receipts: [...record.receipts, receipt] };
}

/** An order still theirs to track, cancel or chase. */
export function isOpen(record: OrderRecord) {
  return (
    record.status === "placed" ||
    record.status === "tracking" ||
    record.status === "unclear" ||
    record.status === "issue"
  );
}

// The usual -------------------------------------------------------------------

export interface Usual {
  readonly provider: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly lines: readonly {
    readonly itemId: string;
    readonly name: string;
    readonly quantity: number;
  }[];
  /** How many past orders it is, out of those looked at. */
  readonly times: number;
}

/**
 * "The usual", from their own past orders: the same store and the same lines, most often, then
 * most recent (ODC8). It is only ever a cart to price again: prices and stock change, so a reorder
 * goes through a fresh quote and a fresh yes, never straight to a place.
 */
export function theUsual(
  records: readonly OrderRecord[],
  filter: {
    readonly vertical: OnDemandVertical;
    readonly provider?: string | undefined;
    readonly storeId?: string | undefined;
  }
): Usual | null {
  const done = records.filter(
    (record) =>
      record.vertical === filter.vertical &&
      (record.status === "delivered" || record.status === "completed") &&
      (!filter.provider || record.provider === filter.provider) &&
      (!filter.storeId || record.quote.storeId === filter.storeId)
  );
  const groups = new Map<string, { usual: Usual; last: number }>();
  for (const record of done) {
    const lines = record.quote.lines
      .map((line) => ({
        itemId: line.itemId,
        name: line.name,
        quantity: line.quantity,
      }))
      .toSorted((a, b) => a.itemId.localeCompare(b.itemId));
    const key = JSON.stringify([
      record.provider,
      record.quote.storeId,
      lines.map((l) => [l.itemId, l.quantity]),
    ]);
    const seen = groups.get(key);
    groups.set(key, {
      usual: {
        provider: record.provider,
        storeId: record.quote.storeId,
        storeName: record.quote.storeName,
        lines,
        times: (seen?.usual.times ?? 0) + 1,
      },
      last: Math.max(seen?.last ?? 0, record.createdAt),
    });
  }
  const best = [...groups.values()].toSorted(
    (a, b) => b.usual.times - a.usual.times || b.last - a.last
  )[0];
  return best?.usual ?? null;
}
