/**
 * Food, grocery and ride orders from chat, from the search to the receipt (field round 2, C1;
 * ODC-3, ODC-4, FD-6, GR-3, GR-7, RD-4; decisions ORT1 to ORT9). BK's desk does this for tables;
 * this is its on-demand twin, on the same ledger and the same lifecycle (`OrderRecord` is a
 * `BookingRecord`, ODC-2), with the market's providers for each vertical handed in.
 *
 * Fail closed throughout:
 * - a quote that does not add up is never put to a yes (`checkQuote`);
 * - a place needs a yes bound to the store, the items, the charges, the total and the quote's
 *   binding (`yesCovers`), and a fresh quote with the same binding: a price that moved asks again;
 * - one quote is pressed at most once, across retries, restarts and a second yes, by an attempt
 *   claimed atomically before anything is sent (the drivers' `beforePress` journal, ORT3);
 * - an answer that was lost is read back, never sent again; nothing is placed without the
 *   provider's own order id;
 * - a cancel with a fee needs a yes to that fee;
 * - tracking tells each piece of news once (`order-pace.ts`).
 */
import type { Money } from "../ports/booking/offers";
import { OrderRefusedError } from "../ports/booking/on-demand";
import type {
  Cart,
  CatalogItem,
  IssueKind,
  OnDemandPort,
  OnDemandQuery,
  OnDemandVertical,
  OrderRefusal,
  Quote,
  Store,
} from "../ports/booking/on-demand";
import { isRidePort } from "../ports/booking/rides";
import type { Rider, RideOption } from "../ports/booking/rides";
import type { RideQuery } from "../ports/booking/verticals";
import { outcomeUnknown } from "../ports/acting";
import type { Ctl } from "../ports/common";
import { rankRideOptions } from "../rides/fares";
import {
  applyRidePlaced,
  applyRideReadBack,
  applyRideStatus,
  cancelPlanLine,
  planRideCancel,
  stageOf,
} from "../rides/lifecycle";
import type { BookingLedger } from "./ledger";
import { orderBinding, quoteChanges, sameBinding } from "./order-binding";
import type { OrderPace } from "./order-pace";
import { markTold, newsOf, nextCheckAt, untold } from "./order-pace";
import {
  afterRefusal,
  applyCancelled,
  applyIssueOutcome,
  applyLost,
  applyPlaced,
  applyRefused,
  applyTracked,
  asOrder,
  checkQuote,
  formatMoney,
  isOpen,
  markApproved,
  mayPlace,
  openIssue,
  planCancel,
  quoteLines,
  requote,
  startOrder,
  theUsual,
} from "./orders";
import type {
  CancelPlan,
  OrderRecord,
  PlaceCheck,
  QuoteFault,
  TrackedRead,
  Usual,
} from "./orders";

export interface OrderDeskDeps {
  readonly ledger: BookingLedger;
  /** The market's providers for a vertical now, each call decided by the gate. */
  readonly ports: (
    vertical: OnDemandVertical,
    ctl: Ctl
  ) => Promise<readonly OnDemandPort[]>;
  readonly now: () => number;
  readonly newId: () => string;
  /** A short check of a binding, shown in the question and handed back with the yes. */
  readonly checkOf: (binding: string) => string;
  readonly pace: OrderPace;
}

/** What a yes to a place covers, as the question said it (ORT2). */
export interface PlaceYes {
  readonly store: string;
  /** "2 × Garlic naan", in the quote's order. */
  readonly items: readonly string[];
  readonly total: Money;
  /** `checkOf(binding)` from the quote the person saw. */
  readonly check: string;
  /** The framework's id for the approved call. */
  readonly approvalId: string;
}

export interface CancelYes {
  /** The fee the person agreed to; absent or zero is free only. */
  readonly fee?: Money | undefined;
  readonly approvalId: string;
}

/** The items of a quote as the question says them, in its order. */
export function itemWords(quote: Quote): readonly string[] {
  return quote.lines.map((line) => `${String(line.quantity)} × ${line.name}`);
}

/** Whether the yes the person gave covers this record's quote exactly. */
export function yesCovers(
  record: OrderRecord,
  yes: PlaceYes,
  checkOf: (binding: string) => string
) {
  const items = itemWords(record.quote);
  return (
    yes.store === record.quote.storeName &&
    yes.items.length === items.length &&
    yes.items.every((item, index) => item === items[index]) &&
    yes.total.currency === record.quote.total.currency &&
    yes.total.amountMinor === record.quote.total.amountMinor &&
    yes.check === checkOf(orderBinding(record.quote, record.cart))
  );
}

export interface FindResult {
  readonly found: readonly {
    readonly provider: string;
    readonly supplier: string;
    readonly route: OnDemandPort["route"];
    readonly stores: readonly Store[];
  }[];
  /** Providers that only hand over: their own app or site, where the person finishes it. */
  readonly links: readonly {
    readonly supplier: string;
    readonly link: string;
  }[];
  readonly unavailable: readonly string[];
}

export type QuoteResult =
  | {
      readonly kind: "quoted";
      readonly record: OrderRecord;
      readonly lines: readonly string[];
      readonly check: string;
    }
  | { readonly kind: "faulty"; readonly faults: readonly QuoteFault[] }
  | { readonly kind: "link"; readonly link: string | null }
  | {
      readonly kind: "refused";
      readonly refusal: OrderRefusal;
      readonly next: ReturnType<typeof afterRefusal>;
    }
  | { readonly kind: "unavailable" };

export type PlaceResult =
  | {
      readonly kind: "placed";
      readonly record: OrderRecord;
      readonly receipt: readonly string[];
    }
  | {
      /** The price or the cart moved since the quote: a fresh one, to ask again (ORT2). */
      readonly kind: "needs_yes";
      readonly why: "changed" | "not_what_was_asked";
      readonly record: OrderRecord;
      readonly changes: readonly string[];
      readonly lines: readonly string[];
      readonly check: string;
    }
  | {
      /** This quote was already pressed: read back, never pressed again (ORT3). */
      readonly kind: "already";
      readonly record: OrderRecord;
    }
  | { readonly kind: "unclear"; readonly record: OrderRecord }
  | { readonly kind: "overcharged"; readonly record: OrderRecord }
  | {
      readonly kind: "refused";
      readonly record: OrderRecord;
      readonly refusal: OrderRefusal | "never_placed";
    }
  | { readonly kind: "handed_back"; readonly record: OrderRecord }
  | {
      readonly kind: "not_allowed";
      readonly reason: Extract<PlaceCheck, { ok: false }>["reason"];
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "unavailable" };

export interface TrackResult {
  readonly record: OrderRecord;
  /** One line to tell them, or null: nothing new, or already told (ORT6). */
  readonly update: string | null;
  /** When to look again, epoch ms, or null: it is over. */
  readonly nextAt: number | null;
}

export type CancelResult =
  | {
      readonly kind: "cancelled";
      readonly record: OrderRecord;
      readonly receipt: readonly string[];
    }
  | { readonly kind: "needs_yes"; readonly fee: Money; readonly line: string }
  | { readonly kind: "too_late"; readonly line: string }
  | { readonly kind: "hand_back"; readonly line: string }
  | { readonly kind: "already"; readonly record: OrderRecord }
  | { readonly kind: "not_cancelled"; readonly record: OrderRecord }
  /** Its answer lost (ONP10): it may be cancelled, and is never said to be still on. */
  | { readonly kind: "cancel_unclear"; readonly record: OrderRecord }
  | { readonly kind: "not_found" }
  | { readonly kind: "unavailable" };

const minuteMs = 60_000;

export class OrderDesk {
  readonly #deps: OrderDeskDeps;

  constructor(deps: OrderDeskDeps) {
    this.#deps = deps;
  }

  async #port(vertical: OnDemandVertical, provider: string, ctl: Ctl) {
    const ports = await this.#deps.ports(vertical, ctl);
    return ports.find((port) => port.provider === provider);
  }

  async #mine(ownerRef: string, id: string) {
    const kept = await this.#deps.ledger.record(id);
    const record = kept ? asOrder(kept) : undefined;
    return record?.ownerRef === ownerRef ? record : undefined;
  }

  #attemptKey(record: OrderRecord, what: string) {
    // The owner first, as BK's keys are (`DbBookingLedger.keepAttempt` reads it back).
    return `${record.ownerRef}|order|${record.id}:${what}`;
  }

  async #claim(record: OrderRecord, what: string) {
    return this.#deps.ledger.claimAttempt({
      key: this.#attemptKey(record, what),
      state: "pressed",
      recordId: record.id,
      at: this.#deps.now(),
    });
  }

  async #settle(record: OrderRecord, what: string) {
    await this.#deps.ledger.keepAttempt({
      key: this.#attemptKey(record, what),
      state: "settled",
      recordId: record.id,
      at: this.#deps.now(),
    });
  }

  /** Stores (or ride types) from every provider the market may use, and links from the rest. */
  async find(input: {
    readonly vertical: OnDemandVertical;
    readonly query: OnDemandQuery;
    readonly ctl: Ctl;
  }): Promise<FindResult> {
    const ports = await this.#deps.ports(input.vertical, input.ctl);
    const found: FindResult["found"][number][] = [];
    const links: { supplier: string; link: string }[] = [];
    const unavailable: string[] = [];
    await Promise.all(
      ports.map(async (port) => {
        if (!port.can.search) {
          const link = port.link(
            "text" in input.query
              ? { kind: "search", text: input.query.text, to: input.query.to }
              : "items" in input.query
                ? {
                    kind: "search",
                    text: input.query.items.join(", "),
                    to: input.query.to,
                  }
                : { kind: "ride", query: input.query }
          );
          if (link) links.push({ supplier: port.supplier, link });
          return;
        }
        try {
          const stores = await port.search(input.query, input.ctl);
          found.push({
            provider: port.provider,
            supplier: port.supplier,
            route: port.route,
            stores,
          });
        } catch {
          unavailable.push(port.supplier);
        }
      })
    );
    return { found, links, unavailable };
  }

  async menu(input: {
    readonly vertical: OnDemandVertical;
    readonly provider: string;
    readonly storeId: string;
    readonly ctl: Ctl;
  }): Promise<readonly CatalogItem[] | null> {
    const port = await this.#port(input.vertical, input.provider, input.ctl);
    if (!port?.can.menu) return null;
    return port.menu(input.storeId, input.ctl);
  }

  /** Every ride type from every ride partner the market may use, ranked (RD-4). */
  async rideOptions(input: {
    readonly query: RideQuery;
    readonly by: "cheapest" | "soonest";
    readonly ctl: Ctl;
  }): Promise<{
    readonly options: readonly RideOption[];
    readonly links: readonly {
      readonly supplier: string;
      readonly link: string;
    }[];
  }> {
    const ports = await this.#deps.ports("ride", input.ctl);
    const options: RideOption[] = [];
    const links: { supplier: string; link: string }[] = [];
    await Promise.all(
      ports.map(async (port) => {
        if (!isRidePort(port) || !port.can.quote) {
          const link = port.link({ kind: "ride", query: input.query });
          if (link) links.push({ supplier: port.supplier, link });
          return;
        }
        try {
          options.push(...(await port.options(input.query, input.ctl)));
        } catch {
          const link = port.link({ kind: "ride", query: input.query });
          if (link) links.push({ supplier: port.supplier, link });
        }
      })
    );
    return { options: rankRideOptions(options, input.by), links };
  }

  /** Prices a cart honestly and keeps it as a quoted order: nothing is ordered here. */
  async quote(input: {
    readonly ownerRef: string;
    readonly provider: string;
    readonly cart: Cart;
    readonly timeZone?: string | undefined;
    readonly rideOption?: RideOption | undefined;
    readonly ctl: Ctl;
  }): Promise<QuoteResult> {
    const port = await this.#port(
      input.cart.vertical,
      input.provider,
      input.ctl
    );
    if (!port) return { kind: "unavailable" };
    if (!port.can.quote) {
      return {
        kind: "link",
        link: port.link({ kind: "store", storeId: input.cart.storeId }),
      };
    }
    let quote: Quote;
    try {
      quote = await port.quote(input.cart, input.ctl);
    } catch (cause) {
      if (cause instanceof OrderRefusedError) {
        return {
          kind: "refused",
          refusal: cause.refusal,
          next: afterRefusal(cause.refusal),
        };
      }
      return { kind: "unavailable" };
    }
    const faults = checkQuote(quote);
    if (faults.length > 0) return { kind: "faulty", faults };
    const record: OrderRecord = {
      ...startOrder({
        id: this.#deps.newId(),
        ownerRef: input.ownerRef,
        supplier: port.supplier,
        route: port.route,
        quote,
        now: this.#deps.now(),
        timeZone: input.timeZone,
      }),
      cart: input.cart,
      rideOption: input.rideOption,
    };
    await this.#deps.ledger.keep(record);
    return this.#quoted(record);
  }

  #quoted(record: OrderRecord) {
    return {
      kind: "quoted" as const,
      record,
      lines: quoteLines(record.quote),
      check: this.#deps.checkOf(orderBinding(record.quote, record.cart)),
    };
  }

  /** A fresh quote for the record's cart, kept, to ask again with what changed (ORT2). */
  async #askAgain(
    record: OrderRecord,
    fresh: Quote,
    why: "changed" | "not_what_was_asked"
  ): Promise<PlaceResult> {
    const again = requote(record, fresh, this.#deps.now());
    await this.#deps.ledger.keep(again);
    const quoted = this.#quoted(again);
    return {
      kind: "needs_yes",
      why,
      record: again,
      changes: quoteChanges(record.quote, fresh),
      lines: quoted.lines,
      check: quoted.check,
    };
  }

  /**
   * Places an order the person said yes to. Only ever on a yes that covers the quote exactly,
   * a fresh quote with the same binding, and a claim on this quote that nobody made before.
   */
  async place(input: {
    readonly ownerRef: string;
    readonly orderRef: string;
    readonly yes: PlaceYes;
    readonly rider?: Rider | undefined;
    readonly paymentRef?: string | undefined;
    readonly ctl: Ctl;
  }): Promise<PlaceResult> {
    const { ctl } = input;
    const found = await this.#mine(input.ownerRef, input.orderRef);
    if (!found) return { kind: "not_found" };
    if (found.status !== "quoted") return { kind: "already", record: found };
    const port = await this.#port(found.vertical, found.provider, ctl);
    if (!port) return { kind: "unavailable" };
    if (!yesCovers(found, input.yes, this.#deps.checkOf)) {
      const { lines, check } = this.#quoted(found);
      return {
        kind: "needs_yes",
        why: "not_what_was_asked",
        record: found,
        changes: [],
        lines,
        check,
      };
    }
    // A fresh price before the press: a quote that moved since the yes asks again (ORT2).
    let record = found;
    if (found.cart && port.can.quote) {
      let fresh: Quote;
      try {
        fresh = await port.quote(found.cart, ctl);
      } catch (cause) {
        if (cause instanceof OrderRefusedError) {
          const refused = applyRefused(found, cause.refusal, this.#deps.now());
          await this.#deps.ledger.keep(refused);
          return this.#placed(refused, cause.refusal);
        }
        return { kind: "unavailable" };
      }
      if (checkQuote(fresh).length > 0) return { kind: "unavailable" };
      if (
        !sameBinding(orderBinding(found.quote, found.cart), fresh, found.cart)
      )
        return this.#askAgain(found, fresh, "changed");
      record = { ...found, quote: fresh };
    }
    const now = this.#deps.now();
    const check = mayPlace(record, input.yes.total, port.can, now);
    if (!check.ok) return { kind: "not_allowed", reason: check.reason };
    // The journal: one press per quote, claimed before anything is sent (ORT3).
    const what = `${found.quote.quoteId}:place`;
    if (!(await this.#claim(record, what))) return { kind: "already", record };
    const placeKey = `${record.id}:${found.quote.quoteId}`;
    const approved = markApproved(record, input.yes.total, placeKey, now);
    await this.#deps.ledger.keep(approved);
    const request = {
      quote: approved.quote,
      approved: input.yes.total,
      idempotencyKey: placeKey,
      paymentRef: input.paymentRef,
    };
    let next: OrderRecord;
    let refusal: OrderRefusal | undefined;
    try {
      const order = isRidePort(port)
        ? await port.request({ ...request, rider: input.rider }, ctl)
        : await port.place(request, ctl);
      next =
        isRidePort(port) && approved.rideOption
          ? applyRidePlaced(
              approved,
              order,
              approved.rideOption.fare,
              this.#deps.now()
            )
          : applyPlaced(approved, order, this.#deps.now());
    } catch (cause) {
      if (cause instanceof OrderRefusedError) {
        if (afterRefusal(cause.refusal) === "requote" && record.cart) {
          // The provider says the price moved: price it again and ask, never place blind.
          const fresh = await port.quote(record.cart, ctl).catch(() => null);
          await this.#settle(record, what);
          if (fresh && checkQuote(fresh).length === 0)
            return this.#askAgain(approved, fresh, "changed");
        }
        refusal = cause.refusal;
        next = applyRefused(approved, cause.refusal, this.#deps.now());
      } else {
        next = await this.#readBack(
          applyLost(approved, this.#deps.now()),
          port,
          ctl
        );
      }
    }
    await this.#deps.ledger.keep(next);
    await this.#settle(next, what);
    return this.#placed(next, refusal);
  }

  /** After a lost answer: the order this quote became, from the provider, never sent again. */
  async #readBack(
    record: OrderRecord,
    port: OnDemandPort,
    ctl: Ctl
  ): Promise<OrderRecord> {
    const now = this.#deps.now();
    // A provider that cannot list the account's rides proves nothing by an empty list: handed
    // back with its own page, never called never made (RDE5, cold audit 24).
    if (
      isRidePort(port) &&
      port.listsRecent !== true &&
      record.status === "unclear"
    ) {
      return {
        ...record,
        status: "handed_back",
        updatedAt: now,
        history: [
          ...record.history,
          { kind: "handed_back", at: now, reason: "cannot_list" },
        ],
      };
    }
    try {
      if (isRidePort(port))
        return applyRideReadBack(record, await port.recent(ctl), now);
      if (port.readBack) {
        return applyTracked(record, await port.readBack(record.quote, ctl), now)
          .record;
      }
    } catch {
      // Still unclear: read back again on the next look, never sent again.
    }
    return record;
  }

  #placed(record: OrderRecord, refusal?: OrderRefusal): PlaceResult {
    switch (record.status) {
      case "placed":
      case "tracking":
        return {
          kind: "placed",
          record,
          receipt: record.receipts.at(-1)?.lines ?? [],
        };
      case "issue":
        return { kind: "overcharged", record };
      case "unclear":
        return { kind: "unclear", record };
      case "handed_back":
        return { kind: "handed_back", record };
      default:
        return {
          kind: "refused",
          record,
          refusal: refusal ?? "never_placed",
        };
    }
  }

  /** A look at an open order: the record moved on, and at most one line per piece of news. */
  async track(input: {
    readonly ownerRef: string;
    readonly orderRef: string;
    readonly ctl: Ctl;
  }): Promise<TrackResult | null> {
    const { ctl } = input;
    const record = await this.#mine(input.ownerRef, input.orderRef);
    if (!record) return null;
    const port = await this.#port(record.vertical, record.provider, ctl);
    const now = this.#deps.now();
    if (!port || !isOpen(record)) {
      return { record, update: null, nextAt: null };
    }
    let read: TrackedRead;
    try {
      if (record.status === "unclear" || !record.orderId) {
        read = {
          record: await this.#readBack(record, port, ctl),
          update: null,
        };
      } else if (isRidePort(port)) {
        read = applyRideStatus(
          record,
          await port.status(record.orderId, ctl),
          now
        );
      } else {
        read = applyTracked(record, await port.track(record.orderId, ctl), now);
      }
    } catch {
      return {
        record,
        update: null,
        nextAt: nextCheckAt(record, now, this.#deps.pace),
      };
    }
    let next = read.record;
    let update: string | null = null;
    const state = next.providerState;
    if (read.update !== null && state !== undefined && untold(record, state)) {
      // Claimed in the ledger, so two looks at once tell it once (ORT6).
      const news = newsOf(state, record.vertical);
      if (await this.#claim(record, `told:${news}`)) {
        next = markTold(next, state);
        update = read.update;
      }
    }
    await this.#deps.ledger.keep(next);
    return {
      record: next,
      update,
      nextAt: nextCheckAt(next, now, this.#deps.pace),
    };
  }

  /** What a cancel would take now, said before any yes: free, a fee, too late, or the app. */
  async cancelPlan(input: {
    readonly ownerRef: string;
    readonly orderRef: string;
    readonly ctl: Ctl;
  }): Promise<{
    readonly record: OrderRecord;
    readonly plan: CancelPlan;
    readonly line: string;
  } | null> {
    const { ctl } = input;
    const record = await this.#mine(input.ownerRef, input.orderRef);
    if (!record) return null;
    const port = await this.#port(record.vertical, record.provider, ctl);
    const link = record.orderId
      ? (port?.link({ kind: "order", orderId: record.orderId }) ?? undefined)
      : undefined;
    if (!port) {
      const plan: CancelPlan = { kind: "hand_back", link };
      return { record, plan, line: cancelPlanLine(plan, record.supplier) };
    }
    const quoted =
      port.can.cancelQuote && record.orderId
        ? await port.cancelQuote(record.orderId, ctl).catch(() => null)
        : null;
    let plan: CancelPlan;
    if (isRidePort(port) && record.rideOption) {
      const status = record.orderId
        ? await port.status(record.orderId, ctl).catch(() => null)
        : null;
      plan = planRideCancel({
        record,
        can: port.can,
        stage: status?.stage ?? stageOf(record.providerState),
        option: record.rideOption,
        quoted,
        link,
      });
    } else {
      plan = planCancel(record, port.can, quoted, link);
    }
    return { record, plan, line: cancelPlanLine(plan, record.supplier) };
  }

  /** Cancels on a yes that covers the fee it costs now; a fee above that yes asks again. */
  async cancel(input: {
    readonly ownerRef: string;
    readonly orderRef: string;
    readonly yes: CancelYes;
    readonly ctl: Ctl;
  }): Promise<CancelResult> {
    const planned = await this.cancelPlan(input);
    if (!planned) return { kind: "not_found" };
    const { record, plan, line } = planned;
    if (plan.kind === "too_late") return { kind: "too_late", line };
    if (plan.kind === "hand_back") return { kind: "hand_back", line };
    const agreed = input.yes.fee;
    if (
      plan.kind === "fee" &&
      (!agreed ||
        agreed.currency !== plan.fee.currency ||
        agreed.amountMinor < plan.fee.amountMinor)
    ) {
      return { kind: "needs_yes", fee: plan.fee, line };
    }
    const port = await this.#port(record.vertical, record.provider, input.ctl);
    if (!port || !record.orderId) return { kind: "unavailable" };
    // Claimed per yes: the same yes never sends it twice, and a cancel that failed can be asked
    // again. The provider's own key stays per order, so a resend is harmless (cold audit 97, A2D3).
    const claim = `cancel:${input.yes.approvalId}`;
    if (!(await this.#claim(record, claim))) return { kind: "already", record };
    const fee = plan.kind === "fee" ? plan.fee : undefined;
    let next: OrderRecord;
    try {
      const order = await port.cancel(
        record.orderId,
        `${record.id}:cancel`,
        input.ctl
      );
      next = applyCancelled(record, order, this.#deps.now(), fee);
    } catch (cause) {
      // A lost cancel is read back on the next look; it is never sent twice under this yes, and
      // only their own next yes sends it again. Its answer lost, it may be cancelled (ONP10).
      await this.#settle(record, claim);
      return outcomeUnknown(cause)
        ? { kind: "cancel_unclear", record }
        : { kind: "not_cancelled", record };
    }
    await this.#deps.ledger.keep(next);
    await this.#settle(next, claim);
    if (next.status !== "cancelled")
      return { kind: "not_cancelled", record: next };
    return {
      kind: "cancelled",
      record: next,
      receipt: next.receipts.at(-1)?.lines ?? [],
    };
  }

  /** Takes a missing, wrong or late order to the provider once, or hands back its own page. */
  async issue(input: {
    readonly ownerRef: string;
    readonly orderRef: string;
    readonly kind: IssueKind;
    readonly itemIds?: readonly string[] | undefined;
    readonly note?: string | undefined;
    readonly ctl: Ctl;
  }) {
    const record = await this.#mine(input.ownerRef, input.orderRef);
    if (!record?.orderId) return { kind: "not_found" as const };
    const port = await this.#port(record.vertical, record.provider, input.ctl);
    if (!port?.can.issue) {
      return {
        kind: "hand_back" as const,
        link: port?.link({ kind: "order", orderId: record.orderId }) ?? null,
      };
    }
    const what = `issue:${input.kind}`;
    if (!(await this.#claim(record, what)))
      return { kind: "already" as const, record };
    const opened = openIssue(record, input.kind, this.#deps.now());
    await this.#deps.ledger.keep(opened);
    try {
      const outcome = await port.reportIssue(
        {
          orderId: record.orderId,
          kind: input.kind,
          itemIds: input.itemIds,
          note: input.note,
          idempotencyKey: `${record.id}:${what}`,
        },
        input.ctl
      );
      const next = applyIssueOutcome(opened, outcome, this.#deps.now());
      await this.#deps.ledger.keep(next);
      await this.#settle(next, what);
      return { kind: "reported" as const, record: next, outcome };
    } catch (cause) {
      // Settled either way, so this report never goes twice. Its answer lost, it may have been
      // reported (ONP10): never said as not reported.
      await this.#settle(opened, what);
      return outcomeUnknown(cause)
        ? { kind: "issue_unclear" as const, record: opened }
        : { kind: "unavailable" as const };
    }
  }

  /** Their orders on the ledger, newest first. */
  async ordersOf(ownerRef: string): Promise<readonly OrderRecord[]> {
    const records = await this.#deps.ledger.recordsOf(ownerRef);
    return records.flatMap((record) => asOrder(record) ?? []);
  }

  /** "The usual", from their own finished orders: only a cart to price again (ODC8, GR-7). */
  async usual(input: {
    readonly ownerRef: string;
    readonly vertical: OnDemandVertical;
    readonly provider?: string | undefined;
  }): Promise<(Usual & { readonly cart?: Cart | undefined }) | null> {
    const orders = await this.ordersOf(input.ownerRef);
    const usual = theUsual(orders, input);
    if (!usual) return null;
    // The cart it was last ordered with: the same address and extras, priced again.
    const last = orders.find(
      (order) =>
        order.provider === usual.provider &&
        order.quote.storeId === usual.storeId &&
        order.cart !== undefined
    );
    return { ...usual, cart: last?.cart };
  }
}

/** The quote's total as one line, for a question. */
export function totalWords(quote: Quote) {
  return formatMoney(quote.total);
}

/** How long until an order should be looked at, in whole minutes, for a schedule. */
export function minutesUntil(at: number, now: number) {
  return Math.max(1, Math.ceil((at - now) / minuteMs));
}
