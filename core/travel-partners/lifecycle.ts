/**
 * One travel booking's whole life through a partner's own API: find, ask, hold or book after a
 * yes, prove it from the partner's own record, remember it, plan its reminders, pay a hold, change
 * it, cancel it, and write each receipt (round 2, BT; decisions TV2-1 to TV2-10).
 *
 * - Every act is asked first, with the change and cancel terms in the question, and acts only on a
 *   yes to that exact subject, before it lapses (TV2-3, TV2-4).
 * - The offer is read again just before it is booked. A new price, new rules or a lapsed offer books
 *   nothing and asks again (TV2-5).
 * - A hold is never paid at or past its lapse, less a margin, and a lapsed hold is marked so and
 *   never booked (TV2-7).
 * - Nothing is called held, booked, changed or cancelled until the partner's own record, read back,
 *   says so with the same reference and total. Otherwise it is `unclear` and never sent again on
 *   the same yes (TV2-8). One yes acts once: its key is remembered on the booking.
 * - A step whose answer was lost (`connector.outcome_unknown`, ONP9) may have gone through: it is
 *   `unclear`, never refused, and nothing here sends it again. A later look (`lookAgain`) reads the
 *   partner's own record and settles it either way where an order is known (ONP11).
 */
import type { Traveller } from "../ports/booking/offers";
import { outcomeUnknown } from "../ports/acting";
import type { Ctl } from "../ports/common";
import { PortError } from "../ports/common";
import type { FlightQuery, StayQuery } from "../ports/booking/verticals";
import type {
  AnyPartnerPort,
  CancelQuote,
  ChangeQuote,
  FlightPartnerPort,
  OrderRef,
  PartnerId,
  PartnerStatus,
  StayPartnerPort,
  TravelChange,
  TravelOffer,
  TravelOfferList,
  TravelOrderState,
  TravelQuote,
  TravelReceipt,
} from "../ports/travel-partner";
import { sameMoney } from "../ports/travel-partner";
import type { TravelApproval, TravelYes } from "./approval";
import {
  bindingText,
  cancelApproval,
  changeApproval,
  offerApproval,
  payHoldApproval,
  refundLine,
  yesHolds,
} from "./approval";
import type {
  TravelBooking,
  TravelBookings,
  TravelEvent,
  TravelReceiptNote,
} from "./record";
import { remindersFor } from "./reminders";
import type { TravelReminder } from "./reminders";
import { moneyText, rulesText } from "./rules";
import { partnerAllowed } from "./settings";
import type { TravelPartnerSettings } from "./settings";
import { wordsFor } from "./words";
import type { TravelWord } from "./words";

export interface TravelDeskDeps {
  readonly flights: readonly FlightPartnerPort[];
  readonly stays: readonly StayPartnerPort[];
  readonly bookings: TravelBookings;
  readonly settings: TravelPartnerSettings;
  readonly now: () => number;
  readonly newId: () => string;
}

type DeskRefusal =
  | "partner_off"
  | "not_found"
  | "not_approved"
  | "yes_lapsed"
  | "price_changed"
  | "terms_changed"
  | "offer_expired"
  | "partial_offer"
  | "hold_expired"
  | "not_held"
  | "needs_payment"
  | "travellers"
  | "not_supported"
  | "partner_refused";

export type DeskResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly refusal: DeskRefusal;
      /** The partner's own refusal code, where it gave one. */
      readonly code?: string | undefined;
      readonly booking?: TravelBooking | undefined;
    };

export interface BookAsk {
  readonly quote: TravelQuote;
  readonly action: "hold" | "book";
  readonly approval: TravelApproval;
}

export interface PayAsk {
  readonly bookingId: string;
  readonly approval: TravelApproval;
}

export interface ChangeAsk {
  readonly bookingId: string;
  readonly quote: ChangeQuote;
  readonly approval: TravelApproval;
}

export interface CancelAsk {
  readonly bookingId: string;
  readonly quote: CancelQuote;
  readonly approval: TravelApproval;
}

export interface DeskDone {
  readonly booking: TravelBooking;
  /** The receipt for this step, from the record. Absent when nothing was proved. */
  readonly receipt?: string | undefined;
  readonly reminders: readonly TravelReminder[];
}

type Proof =
  | { readonly kind: "proved"; readonly state: TravelOrderState }
  | {
      readonly kind: "unproved";
      readonly reason: string;
      readonly state?: TravelOrderState | undefined;
    };

const minute = 60_000;

function refused<T>(
  refusal: DeskRefusal,
  extra: { code?: string; booking?: TravelBooking } = {}
): DeskResult<T> {
  return { ok: false, refusal, ...extra };
}

function whenText(booking: Pick<TravelBooking, "startsAt" | "endsAt">) {
  const start = booking.startsAt?.slice(0, 16).replace("T", " ");
  const end = booking.endsAt?.slice(0, 16).replace("T", " ");
  if (start === undefined) return "";
  return end === undefined ? start : `${start} to ${end}`;
}

function receiptLines(booking: TravelBooking, head: string) {
  return [
    head,
    wordsFor("receiptSupplier", { supplier: booking.supplier }),
    // A cancelled booking has no terms left to act on.
    ...(booking.status === "cancelled"
      ? []
      : [
          wordsFor("receiptRules", {
            rules: rulesText(booking.rules, booking.supplier).replace(
              /\.$/u,
              ""
            ),
          }),
        ]),
    ...(booking.mode === "test" ? [wordsFor("testMode")] : []),
  ].join(" ");
}

/** The partner's own record, read back, must say what was asked, with the same reference. */
async function prove(
  port: AnyPartnerPort,
  order: OrderRef,
  expected: PartnerStatus,
  reference: string | undefined,
  total: TravelBooking["total"] | undefined,
  ctl: Ctl
): Promise<Proof> {
  let state: TravelOrderState;
  try {
    state = await port.retrieve(order, ctl);
  } catch {
    return { kind: "unproved", reason: "read_back_failed" };
  }
  if (state.status !== expected) {
    return { kind: "unproved", reason: `status_${state.status}`, state };
  }
  // A cancelled order may no longer be found by its partner at all, which is its proof.
  if (expected !== "cancelled" && state.reference.trim() === "") {
    return { kind: "unproved", reason: "no_reference", state };
  }
  if (
    reference !== undefined &&
    reference !== "" &&
    state.reference !== reference
  ) {
    return { kind: "unproved", reason: "reference_differs", state };
  }
  if (
    total !== undefined &&
    state.total !== undefined &&
    !sameMoney(state.total, total)
  ) {
    return { kind: "unproved", reason: "total_differs", state };
  }
  return { kind: "proved", state };
}

export function createTravelDesk(deps: TravelDeskDeps) {
  const { settings } = deps;
  const yesWindowMs = settings.yesMinutes * minute;
  const holdMarginMs = settings.holdMarginMinutes * minute;

  const portFor = (partner: PartnerId): AnyPartnerPort | undefined =>
    [...deps.flights, ...deps.stays].find((port) => port.partner === partner);

  const usable = (partner: PartnerId) => {
    const port = portFor(partner);
    if (port === undefined) return undefined;
    return partnerAllowed(settings, partner, port.mode).allowed
      ? port
      : undefined;
  };

  const event = (kind: TravelEvent["kind"], reason?: string): TravelEvent => ({
    kind,
    at: deps.now(),
    reason,
  });

  const save = async (
    booking: TravelBooking,
    change: Partial<TravelBooking>,
    events: readonly TravelEvent[],
    note?: TravelReceiptNote
  ) => {
    const next: TravelBooking = {
      ...booking,
      ...change,
      history: [...booking.history, ...events],
      receipts: note ? [...booking.receipts, note] : booking.receipts,
      updatedAt: deps.now(),
    };
    await deps.bookings.put(next);
    return next;
  };

  /**
   * A step sent and not proved either way: its answer was lost, or the partner's record did not
   * say so. Unclear, with a receipt that says it may have gone and where to look (ONP11).
   */
  const unclearAfter = (
    booking: TravelBooking,
    words: TravelWord,
    reason: string,
    change: Partial<TravelBooking> = {}
  ) =>
    save(
      booking,
      { ...change, status: "unclear" },
      [event("unproved", reason)],
      {
        kind: "unclear",
        at: deps.now(),
        text: wordsFor(words, {
          title: booking.title,
          supplier: booking.supplier,
        }),
      }
    );

  /** What a step's failure leaves: unclear where its answer was lost, refused otherwise. */
  const failedStep = async (
    booking: TravelBooking,
    words: TravelWord,
    cause: unknown,
    refusedChange: Partial<TravelBooking> = {}
  ): Promise<DeskResult<DeskDone>> => {
    const code = cause instanceof PortError ? cause.code : "unknown";
    if (outcomeUnknown(cause)) {
      // It may have gone through (ONP9): never refused, never sent again on this yes.
      const unclear = await unclearAfter(booking, words, code);
      return { ok: true, value: { booking: unclear, reminders: [] } };
    }
    const after = await save(booking, refusedChange, [event("refused", code)]);
    return refused("partner_refused", { code, booking: after });
  };

  /**
   * The same yes, taken by another run of its call at once: what that run has written, and never
   * a second call to the partner (R3Y1).
   */
  const already = async (
    idempotencyKey: string
  ): Promise<DeskResult<DeskDone>> => {
    const first = await deps.bookings.byKey(idempotencyKey);
    return first === undefined
      ? refused("not_found")
      : { ok: true, value: { booking: first, reminders: [] } };
  };

  const owned = async (bookingId: string, ownerRef: string) => {
    const booking = await deps.bookings.get(bookingId);
    return booking?.ownerRef === ownerRef ? booking : undefined;
  };

  const lapse = (booking: TravelBooking) =>
    save(booking, { status: "expired" }, [event("expired", "hold_expired")]);

  const holdLapsed = (payBy: string | undefined, now: number) => {
    if (payBy === undefined) return true;
    const at = Date.parse(payBy);
    return Number.isNaN(at) || now + holdMarginMs >= at;
  };

  const chooseAction = (
    offer: TravelOffer,
    port: AnyPartnerPort
  ): "hold" | "book" | undefined => {
    if (offer.rules.payment === "at_property") return "book";
    if (offer.rules.payment === "hold" && offer.holdable && port.can.hold) {
      return "hold";
    }
    return settings.payFromBalance ? "book" : undefined;
  };

  return {
    /** Every flight partner that may serve, at once. One that fails leaves the list partial. */
    async findFlights(query: FlightQuery, ctl: Ctl): Promise<TravelOfferList> {
      const ports = deps.flights.filter((port) => usable(port.partner));
      const reads = await Promise.allSettled(
        ports.map((port) => port.search(query, ctl))
      );
      return merged(reads);
    },

    async findStays(query: StayQuery, ctl: Ctl): Promise<TravelOfferList> {
      const ports = deps.stays.filter((port) => usable(port.partner));
      const reads = await Promise.allSettled(
        ports.map((port) => port.search(query, ctl))
      );
      return merged(reads);
    },

    /** Read the offer again and build the question, its terms in it. */
    async askToBook(
      offer: TravelOffer,
      ownerRef: string,
      ctl: Ctl
    ): Promise<DeskResult<BookAsk>> {
      const port = usable(offer.partner);
      if (port === undefined) return refused("partner_off");
      const quote = await port.quote(offer, ctl);
      if (quote.offer.partial) return refused("partial_offer");
      const now = deps.now();
      if (
        quote.offer.expiresAt !== undefined &&
        Date.parse(quote.offer.expiresAt) <= now
      ) {
        return refused("offer_expired");
      }
      const action = chooseAction(quote.offer, port);
      if (action === undefined) return refused("needs_payment");
      return {
        ok: true,
        value: {
          quote,
          action,
          approval: offerApproval({
            quote,
            action,
            ownerRef,
            now,
            windowMs: yesWindowMs,
            testMode: port.mode === "test",
          }),
        },
      };
    },

    /** Hold or book on their yes, prove it, remember it and plan its reminders. */
    async book(
      input: {
        readonly ask: BookAsk;
        readonly yes: TravelYes | undefined;
        readonly ownerRef: string;
        readonly travellers: readonly Traveller[];
        readonly idempotencyKey: string;
      },
      ctl: Ctl
    ): Promise<DeskResult<DeskDone>> {
      const done = await deps.bookings.byKey(input.idempotencyKey);
      if (done !== undefined) {
        return { ok: true, value: { booking: done, reminders: [] } };
      }
      const { ask } = input;
      const held = yesHolds(ask.approval, input.yes, deps.now());
      if (held !== "ok") return refused(held);
      const offer = ask.quote.offer;
      const port = usable(offer.partner);
      if (port === undefined) return refused("partner_off");
      if (input.travellers.length !== offer.travellers) {
        return refused("travellers");
      }
      // Read it once more: a new price or new rules is a new question, never this yes.
      const fresh = await port.quote(offer, ctl);
      const now = deps.now();
      if (
        fresh.offer.expiresAt !== undefined &&
        Date.parse(fresh.offer.expiresAt) <= now
      ) {
        return refused("offer_expired");
      }
      if (!sameMoney(fresh.offer.price, offer.price)) {
        return refused("price_changed");
      }
      if (bindingText(fresh) !== bindingText(ask.quote)) {
        return refused("terms_changed");
      }
      if (
        ask.action === "hold" &&
        holdLapsed(fresh.offer.rules.holdUntil, now)
      ) {
        return refused("hold_expired");
      }
      let booking: TravelBooking = {
        id: deps.newId(),
        ownerRef: input.ownerRef,
        partner: offer.partner,
        vertical: offer.vertical,
        mode: port.mode,
        title: offer.title,
        supplier: offer.supplier,
        status: "unclear",
        total: offer.price,
        fees: offer.fees,
        rules: fresh.offer.rules,
        payBy: ask.action === "hold" ? fresh.offer.rules.holdUntil : undefined,
        startsAt: offer.startsAt,
        endsAt: offer.endsAt,
        travellers: offer.travellers,
        keys: [input.idempotencyKey],
        history: [event("asked")],
        receipts: [],
        createdAt: now,
        updatedAt: now,
      };
      // Written before the partner is asked, so a crash mid-call leaves it unclear, not unknown,
      // and claimed: of several runs of this yes at once, only the first asks the partner (R3Y1).
      if (!(await deps.bookings.claim(booking))) {
        return already(input.idempotencyKey);
      }
      let receipt: TravelReceipt;
      try {
        receipt = await port.place(
          {
            quote: fresh,
            travellers: input.travellers,
            approved: offer.price,
            idempotencyKey: input.idempotencyKey,
            action: ask.action,
          },
          ctl
        );
      } catch (cause) {
        return failedStep(booking, "receiptUnclear", cause, {
          status: "failed",
        });
      }
      booking = await save(booking, { order: receipt.order }, [
        event(ask.action === "hold" ? "held" : "booked"),
      ]);
      const expected = ask.action === "hold" ? "held" : "confirmed";
      const proof = await prove(
        port,
        receipt.order,
        expected,
        receipt.reference,
        offer.price,
        ctl
      );
      if (proof.kind === "unproved") {
        booking = await unclearAfter(booking, "receiptUnclear", proof.reason);
        return { ok: true, value: { booking, reminders: [] } };
      }
      const { state } = proof;
      const proved: TravelBooking = {
        ...booking,
        status: expected,
        reference: state.reference,
        payBy: state.payBy ?? receipt.payBy ?? booking.payBy,
        startsAt: state.startsAt ?? booking.startsAt,
        endsAt: state.endsAt ?? booking.endsAt,
      };
      const text = receiptLines(
        proved,
        ask.action === "hold"
          ? wordsFor("receiptHeld", {
              title: proved.title,
              when: whenText(proved),
              reference: state.reference,
              total: moneyText(proved.total),
              payBy: proved.payBy?.slice(0, 16).replace("T", " ") ?? "",
            })
          : wordsFor("receiptBooked", {
              title: proved.title,
              when: whenText(proved),
              reference: state.reference,
              total: moneyText(proved.total),
            })
      );
      booking = await save(proved, {}, [event("proved")], {
        kind: ask.action === "hold" ? "held" : "booked",
        at: deps.now(),
        reference: state.reference,
        text,
      });
      return {
        ok: true,
        value: {
          booking,
          receipt: text,
          reminders: remindersFor(booking, deps.now()),
        },
      };
    },

    /** Ask to pay a hold, at the total the partner's record holds now. */
    async askToPayHold(
      bookingId: string,
      ownerRef: string,
      ctl: Ctl
    ): Promise<DeskResult<PayAsk>> {
      const booking = await owned(bookingId, ownerRef);
      if (booking === undefined) return refused("not_found");
      if (booking.status !== "held" || booking.order === undefined) {
        return refused("not_held", { booking });
      }
      const port = usable(booking.partner);
      if (port === undefined) return refused("partner_off");
      if (!port.can.payHold) return refused("not_supported", { booking });
      const now = deps.now();
      if (holdLapsed(booking.payBy, now)) {
        return refused("hold_expired", { booking: await lapse(booking) });
      }
      if (!settings.payFromBalance)
        return refused("needs_payment", { booking });
      const state = await port.retrieve(booking.order, ctl);
      if (state.status !== "held") {
        return refused(
          state.status === "expired" ? "hold_expired" : "not_held",
          {
            booking:
              state.status === "expired" ? await lapse(booking) : booking,
          }
        );
      }
      const payBy = state.payBy ?? booking.payBy;
      if (payBy === undefined || holdLapsed(payBy, now)) {
        return refused("hold_expired", { booking: await lapse(booking) });
      }
      return {
        ok: true,
        value: {
          bookingId,
          approval: payHoldApproval({
            ownerRef,
            bookingId,
            title: booking.title,
            supplier: booking.supplier,
            reference: booking.reference ?? state.reference,
            total: state.total ?? booking.total,
            payBy,
            rules: booking.rules,
            now,
            windowMs: yesWindowMs,
            testMode: port.mode === "test",
          }),
        },
      };
    },

    /** Pay a hold on their yes. A hold at or past its lapse is never paid, and never booked. */
    async payHold(
      input: {
        readonly ask: PayAsk;
        readonly yes: TravelYes | undefined;
        readonly ownerRef: string;
        readonly idempotencyKey: string;
      },
      ctl: Ctl
    ): Promise<DeskResult<DeskDone>> {
      const done = await deps.bookings.byKey(input.idempotencyKey);
      if (done !== undefined) {
        return { ok: true, value: { booking: done, reminders: [] } };
      }
      const held = yesHolds(input.ask.approval, input.yes, deps.now());
      if (held !== "ok") return refused(held);
      let booking = await owned(input.ask.bookingId, input.ownerRef);
      if (booking === undefined) return refused("not_found");
      if (booking.status !== "held" || booking.order === undefined) {
        return refused("not_held", { booking });
      }
      const port = usable(booking.partner);
      if (port === undefined) return refused("partner_off");
      if (holdLapsed(booking.payBy, deps.now())) {
        return refused("hold_expired", { booking: await lapse(booking) });
      }
      const state = await port.retrieve(booking.order, ctl);
      if (
        state.status !== "held" ||
        holdLapsed(state.payBy ?? booking.payBy, deps.now())
      ) {
        return refused("hold_expired", { booking: await lapse(booking) });
      }
      const amount = input.ask.approval.amount;
      if (
        amount === undefined ||
        !sameMoney(state.total ?? booking.total, amount)
      ) {
        return refused("price_changed", { booking });
      }
      // One run of this yes pays; any other at once reads what it did (R3Y1).
      if (!(await deps.bookings.claimKey(booking.id, input.idempotencyKey))) {
        return already(input.idempotencyKey);
      }
      booking = await save(
        booking,
        { keys: [...booking.keys, input.idempotencyKey] },
        []
      );
      try {
        await port.payHold(
          {
            order: booking.order ?? state.order,
            approved: amount,
            idempotencyKey: input.idempotencyKey,
          },
          ctl
        );
      } catch (cause) {
        return failedStep(booking, "receiptPayUnclear", cause);
      }
      const proof = await prove(
        port,
        state.order,
        "confirmed",
        booking.reference,
        amount,
        ctl
      );
      if (proof.kind === "unproved") {
        booking = await unclearAfter(
          booking,
          "receiptPayUnclear",
          proof.reason
        );
        return { ok: true, value: { booking, reminders: [] } };
      }
      const paid: TravelBooking = {
        ...booking,
        status: "confirmed",
        total: amount,
        payBy: undefined,
        // Paid: what remains of the rules is the cancel and change terms.
        rules: { ...booking.rules, payment: "now", holdUntil: undefined },
        reference: proof.state.reference,
      };
      const text = receiptLines(
        paid,
        wordsFor("receiptPaid", {
          title: paid.title,
          when: whenText(paid),
          reference: proof.state.reference,
          total: moneyText(amount),
        })
      );
      booking = await save(paid, {}, [event("paid"), event("proved")], {
        kind: "paid",
        at: deps.now(),
        reference: proof.state.reference,
        text,
      });
      return {
        ok: true,
        value: {
          booking,
          receipt: text,
          reminders: remindersFor(booking, deps.now()),
        },
      };
    },

    /** Price a change of dates with the partner, and build the question. */
    async askToChange(
      bookingId: string,
      ownerRef: string,
      change: TravelChange,
      ctl: Ctl
    ): Promise<DeskResult<ChangeAsk>> {
      const booking = await owned(bookingId, ownerRef);
      if (booking === undefined) return refused("not_found");
      if (booking.status !== "confirmed" || booking.order === undefined) {
        return refused("not_found", { booking });
      }
      const port = usable(booking.partner);
      if (port === undefined) return refused("partner_off");
      if (!port.can.change || booking.rules.change.allowed === false) {
        return refused("not_supported", { booking });
      }
      const quote = await port.quoteChange(booking.order, change, ctl);
      if (quote.difference.amountMinor > 0 && !settings.payFromBalance) {
        return refused("needs_payment", { booking });
      }
      return {
        ok: true,
        value: {
          bookingId,
          quote,
          approval: changeApproval({
            ownerRef,
            bookingId,
            title: booking.title,
            supplier: booking.supplier,
            reference: booking.reference ?? "",
            quote,
            now: deps.now(),
            windowMs: yesWindowMs,
            testMode: port.mode === "test",
          }),
        },
      };
    },

    async change(
      input: {
        readonly ask: ChangeAsk;
        readonly yes: TravelYes | undefined;
        readonly ownerRef: string;
        readonly idempotencyKey: string;
      },
      ctl: Ctl
    ): Promise<DeskResult<DeskDone>> {
      const done = await deps.bookings.byKey(input.idempotencyKey);
      if (done !== undefined) {
        return { ok: true, value: { booking: done, reminders: [] } };
      }
      const held = yesHolds(input.ask.approval, input.yes, deps.now());
      if (held !== "ok") return refused(held);
      let booking = await owned(input.ask.bookingId, input.ownerRef);
      if (booking?.order === undefined) return refused("not_found");
      const port = usable(booking.partner);
      if (port === undefined) return refused("partner_off");
      const { quote } = input.ask;
      if (
        quote.expiresAt !== undefined &&
        Date.parse(quote.expiresAt) <= deps.now()
      ) {
        return refused("offer_expired", { booking });
      }
      // One run of this yes asks the partner; any other at once reads what it did (R3Y1).
      if (!(await deps.bookings.claimKey(booking.id, input.idempotencyKey))) {
        return already(input.idempotencyKey);
      }
      booking = await save(
        booking,
        { keys: [...booking.keys, input.idempotencyKey] },
        [event("change_asked")]
      );
      let receipt: TravelReceipt;
      try {
        receipt = await port.confirmChange(
          {
            quote,
            approved: quote.difference,
            idempotencyKey: input.idempotencyKey,
          },
          ctl
        );
      } catch (cause) {
        return failedStep(booking, "receiptChangeUnclear", cause);
      }
      const proof = await prove(
        port,
        receipt.order,
        "confirmed",
        undefined,
        quote.newTotal,
        ctl
      );
      if (proof.kind === "unproved") {
        booking = await unclearAfter(
          booking,
          "receiptChangeUnclear",
          proof.reason,
          { order: receipt.order }
        );
        return { ok: true, value: { booking, reminders: [] } };
      }
      const { state } = proof;
      const changed: TravelBooking = {
        ...booking,
        order: receipt.order,
        status: "confirmed",
        reference: state.reference,
        total: quote.newTotal,
        rules: state.rules ?? quote.rules ?? booking.rules,
        startsAt: state.startsAt ?? quote.newStartsAt ?? booking.startsAt,
        endsAt: state.endsAt ?? quote.newEndsAt ?? booking.endsAt,
        lastChange: quote.change,
      };
      const text = receiptLines(
        changed,
        wordsFor("receiptChanged", {
          title: changed.title,
          when: whenText(changed),
          reference: state.reference,
          total: moneyText(quote.newTotal),
        })
      );
      booking = await save(changed, {}, [event("changed"), event("proved")], {
        kind: "changed",
        at: deps.now(),
        reference: state.reference,
        text,
      });
      return {
        ok: true,
        value: {
          booking,
          receipt: text,
          reminders: remindersFor(booking, deps.now()),
        },
      };
    },

    /** Ask what cancelling gives back, and build the question. */
    async askToCancel(
      bookingId: string,
      ownerRef: string,
      ctl: Ctl
    ): Promise<DeskResult<CancelAsk>> {
      const booking = await owned(bookingId, ownerRef);
      if (booking?.order === undefined) return refused("not_found");
      if (
        booking.status !== "confirmed" &&
        booking.status !== "held" &&
        booking.status !== "unclear"
      ) {
        return refused("not_found", { booking });
      }
      const port = usable(booking.partner);
      if (port === undefined) return refused("partner_off");
      if (!port.can.cancel) return refused("not_supported", { booking });
      const quote = await port.quoteCancel(booking.order, ctl);
      return {
        ok: true,
        value: {
          bookingId,
          quote,
          approval: cancelApproval({
            ownerRef,
            bookingId,
            title: booking.title,
            supplier: booking.supplier,
            reference: booking.reference ?? "",
            quote,
            now: deps.now(),
            windowMs: yesWindowMs,
            testMode: port.mode === "test",
          }),
        },
      };
    },

    async cancel(
      input: {
        readonly ask: CancelAsk;
        readonly yes: TravelYes | undefined;
        readonly ownerRef: string;
        readonly idempotencyKey: string;
      },
      ctl: Ctl
    ): Promise<DeskResult<DeskDone>> {
      const done = await deps.bookings.byKey(input.idempotencyKey);
      if (done !== undefined) {
        return { ok: true, value: { booking: done, reminders: [] } };
      }
      const held = yesHolds(input.ask.approval, input.yes, deps.now());
      if (held !== "ok") return refused(held);
      let booking = await owned(input.ask.bookingId, input.ownerRef);
      if (booking?.order === undefined) return refused("not_found");
      const port = usable(booking.partner);
      if (port === undefined) return refused("partner_off");
      const { quote } = input.ask;
      if (
        quote.expiresAt !== undefined &&
        Date.parse(quote.expiresAt) <= deps.now()
      ) {
        return refused("offer_expired", { booking });
      }
      // One run of this yes asks the partner; any other at once reads what it did (R3Y1).
      if (!(await deps.bookings.claimKey(booking.id, input.idempotencyKey))) {
        return already(input.idempotencyKey);
      }
      booking = await save(
        booking,
        { keys: [...booking.keys, input.idempotencyKey] },
        [event("cancel_asked")]
      );
      try {
        await port.confirmCancel(quote, ctl);
      } catch (cause) {
        return failedStep(booking, "receiptCancelUnclear", cause);
      }
      const proof = await prove(
        port,
        booking.order ?? quote.order,
        "cancelled",
        undefined,
        undefined,
        ctl
      );
      if (proof.kind === "unproved") {
        booking = await unclearAfter(
          booking,
          "receiptCancelUnclear",
          proof.reason
        );
        return { ok: true, value: { booking, reminders: [] } };
      }
      const cancelled: TravelBooking = {
        ...booking,
        status: "cancelled",
        payBy: undefined,
      };
      const text = receiptLines(
        cancelled,
        wordsFor("receiptCancelled", {
          title: cancelled.title,
          reference: cancelled.reference ?? proof.state.reference,
          refund: refundLine(quote, cancelled.supplier),
        })
      );
      booking = await save(
        cancelled,
        {},
        [event("cancelled"), event("proved")],
        {
          kind: "cancelled",
          at: deps.now(),
          reference: cancelled.reference,
          text,
        }
      );
      return { ok: true, value: { booking, receipt: text, reminders: [] } };
    },

    /**
     * An unclear booking read again from the partner's own record, and settled to what it says:
     * held, booked, cancelled or lapsed (ONP11). Undefined where nothing was settled: it is not
     * unclear, no order is known to read (a placing whose answer was lost), the partner is off, or
     * its record does not say. It sends nothing.
     */
    async lookAgain(
      bookingId: string,
      ownerRef: string,
      ctl: Ctl
    ): Promise<DeskDone | undefined> {
      const booking = await owned(bookingId, ownerRef);
      if (booking?.status !== "unclear" || booking.order === undefined) {
        return undefined;
      }
      const port = usable(booking.partner);
      if (port === undefined) return undefined;
      let state: TravelOrderState;
      try {
        state = await port.retrieve(booking.order, ctl);
      } catch {
        return undefined;
      }
      const read = event("read_back", state.status);
      if (state.status === "expired") {
        const lapsed = await save(booking, { status: "expired" }, [read]);
        return { booking: lapsed, reminders: [] };
      }
      if (state.status === "cancelled") {
        const cancelled: TravelBooking = {
          ...booking,
          status: "cancelled",
          payBy: undefined,
        };
        const text = receiptLines(
          cancelled,
          wordsFor("receiptCancelledRead", {
            title: cancelled.title,
            reference: cancelled.reference ?? state.reference,
            supplier: cancelled.supplier,
          })
        );
        const settled = await save(cancelled, {}, [read], {
          kind: "cancelled",
          at: deps.now(),
          reference: cancelled.reference,
          text,
        });
        return { booking: settled, receipt: text, reminders: [] };
      }
      if (
        (state.status !== "held" && state.status !== "confirmed") ||
        state.reference.trim() === ""
      ) {
        return undefined;
      }
      // Called held or booked only where the record holds what they approved (TV2-8): never where
      // a read of it already said otherwise, and, but after a change (whose new reference and total
      // it was not told), never at another reference or total.
      const unproved = booking.history.findLast((e) => e.kind === "unproved");
      const step = booking.history.findLast(
        (e) =>
          e.kind === "asked" ||
          e.kind === "change_asked" ||
          e.kind === "cancel_asked"
      );
      const differs =
        step?.kind !== "change_asked" &&
        ((booking.reference !== undefined &&
          booking.reference !== "" &&
          state.reference !== booking.reference) ||
          (state.total !== undefined &&
            !sameMoney(state.total, booking.total)));
      if (
        unproved?.reason === "total_differs" ||
        unproved?.reason === "reference_differs" ||
        differs
      ) {
        return undefined;
      }
      const now = deps.now();
      const payBy = state.payBy ?? booking.payBy;
      if (state.status === "held" && holdLapsed(payBy, now)) {
        const lapsed = await save(booking, { status: "expired" }, [
          read,
          event("expired", "hold_expired"),
        ]);
        return { booking: lapsed, reminders: [] };
      }
      const rules =
        state.rules ??
        (state.status === "confirmed" && booking.rules.payment === "hold"
          ? { ...booking.rules, payment: "now" as const, holdUntil: undefined }
          : booking.rules);
      const standing: TravelBooking = {
        ...booking,
        status: state.status,
        reference: state.reference,
        total: state.total ?? booking.total,
        payBy: state.status === "held" ? payBy : undefined,
        rules,
        startsAt: state.startsAt ?? booking.startsAt,
        endsAt: state.endsAt ?? booking.endsAt,
      };
      const text = receiptLines(
        standing,
        state.status === "held"
          ? wordsFor("receiptHeld", {
              title: standing.title,
              when: whenText(standing),
              reference: state.reference,
              total: moneyText(standing.total),
              payBy: payBy?.slice(0, 16).replace("T", " ") ?? "",
            })
          : wordsFor("receiptBooked", {
              title: standing.title,
              when: whenText(standing),
              reference: state.reference,
              total: moneyText(standing.total),
            })
      );
      const settled = await save(standing, {}, [read, event("proved")], {
        kind: state.status === "held" ? "held" : "booked",
        at: now,
        reference: state.reference,
        text,
      });
      return {
        booking: settled,
        receipt: text,
        reminders: remindersFor(settled, now),
      };
    },

    /** Mark every hold past its lapse as expired, so none of them is ever paid or booked. */
    async lapseHolds(): Promise<readonly TravelBooking[]> {
      const now = deps.now();
      const due = (await deps.bookings.held()).filter(
        (booking) =>
          booking.status === "held" &&
          holdLapsed(booking.payBy, now - holdMarginMs)
      );
      return Promise.all(due.map((booking) => lapse(booking)));
    },

    /** Everything of one person goes: a forget or a disconnect (trust and forgetting). */
    forget(ownerRef: string) {
      return deps.bookings.forget(ownerRef);
    },

    /** The latest receipt for a booking, from the record. */
    async receiptOf(bookingId: string, ownerRef: string) {
      const booking = await owned(bookingId, ownerRef);
      return booking?.receipts.at(-1)?.text;
    },
  };
}

function merged(
  reads: readonly PromiseSettledResult<TravelOfferList>[]
): TravelOfferList {
  const offers = reads.flatMap((read) =>
    read.status === "fulfilled" ? read.value.offers : []
  );
  return {
    offers: offers.toSorted(
      (a, b) => a.price.amountMinor - b.price.amountMinor
    ),
    partial: reads.some(
      (read) => read.status === "rejected" || read.value.partial
    ),
    attributions: reads.flatMap((read) =>
      read.status === "fulfilled" ? read.value.attributions : []
    ),
  };
}
