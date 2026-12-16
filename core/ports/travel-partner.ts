/**
 * The travel-partner port: one booking's whole life with a partner that books on its own API
 * (find, quote, hold or book, prove it, pay a hold, change, cancel). No vendor nouns live here.
 * Each partner adapter (`adapters/flights/duffel-orders`, `adapters/flights/amadeus`,
 * `adapters/stays/expedia-rapid`, `adapters/stays/booking-demand`) implements it from the partner's
 * public documentation, and is also an ordinary booking port, so the existing search and
 * `book_travel` chain can list it. The lifecycle in `core/travel-partners/lifecycle.ts` is the
 * caller that binds a yes to the rules (decisions TV2-1 to TV2-10).
 */
import type {
  BookingPort,
  FeeLine,
  Money,
  Offer,
  OfferList,
  Traveller,
} from "./booking/offers";
import type { FlightQuery, StayQuery } from "./booking/verticals";
import type { Ctl } from "./common";

export type PartnerId =
  | "duffel-orders"
  | "amadeus"
  | "expedia-rapid"
  | "booking-demand";

/** `test` is the partner's own test mode or sandbox, where nothing real is booked or paid. */
export type PartnerMode = "test" | "live";

/**
 * One side of a fare's or a room's rules: may it be cancelled (refunded) or changed, for what,
 * and until when. `unknown` is what a partner that says nothing gets, and it is shown as such.
 */
export interface RuleSide {
  readonly allowed: boolean | "unknown";
  /** What it costs when allowed, where the partner says. Absent with `allowed: true` is unknown. */
  readonly fee?: Money | undefined;
  /** Allowed only until this moment, ISO 8601. */
  readonly until?: string | undefined;
}

/** A step in a cancellation schedule: from this moment, cancelling costs this much. */
export interface PenaltyStep {
  readonly from: string;
  readonly fee: Money;
}

/** How the person pays, and so what a yes moves. */
export type PaymentTiming =
  /** Paid now, from our account with the partner. Needs `bookingFromBalance` (BK4). */
  | "now"
  /** Held now and paid by `holdUntil`, or it lapses. */
  | "hold"
  /** Paid by the person at the hotel itself: nothing moves through us. */
  | "at_property";

/** The fare or room rules a person sees before any yes, built by the adapter from the partner. */
export interface TravelRules {
  readonly refund: RuleSide;
  readonly change: RuleSide;
  /** The last moment it can be cancelled with nothing charged, where the partner says. */
  readonly freeCancelUntil?: string | undefined;
  /** The cancellation schedule, oldest step first, where the partner gives one. */
  readonly penalties?: readonly PenaltyStep[] | undefined;
  readonly payment: PaymentTiming;
  /** For `hold`: the hold lapses unless paid by this moment. */
  readonly holdUntil?: string | undefined;
  /** A short excerpt of the partner's own words on penalties, where it gives only words. */
  readonly partnerWords?: string | undefined;
}

export interface TravelOffer extends Offer {
  readonly vertical: "flight" | "stay";
  readonly partner: PartnerId;
  readonly price: Money;
  readonly rules: TravelRules;
  /** The partner lets this be held without paying. */
  readonly holdable: boolean;
  /** How many travellers or guests the partner needs named. */
  readonly travellers: number;
  /** Whatever the adapter needs to price and book it again. Opaque here, never shown. */
  readonly handle?: string | undefined;
}

export interface TravelOfferList extends OfferList {
  readonly offers: readonly TravelOffer[];
}

/** An offer re-read from the partner just now: the price and rules a yes is asked for. */
export interface TravelQuote {
  readonly offer: TravelOffer;
  /** Epoch ms of the read. */
  readonly quotedAt: number;
}

/** Where a booking stands with the partner, read back from its own record. */
export type PartnerStatus =
  | "held"
  | "confirmed"
  | "cancelled"
  | "expired"
  | "unknown";

/** Our handle on a partner order: its id and whatever the adapter needs to reach it again. */
export interface OrderRef {
  readonly orderId: string;
  /** Opaque, never shown or logged: a token-bearing link, a pin code. */
  readonly handle?: string | undefined;
}

export interface TravelBookRequest {
  readonly quote: TravelQuote;
  readonly travellers: readonly Traveller[];
  /** Exactly what the person said yes to. Anything else is refused by the partner call. */
  readonly approved: Money;
  readonly idempotencyKey: string;
  /** `hold` keeps it unpaid until `holdUntil`; `book` confirms it, paid now or at the hotel. */
  readonly action: "hold" | "book";
}

/** What a partner says it did. Nothing is called booked without one of these and its proof. */
export interface TravelReceipt {
  readonly partner: PartnerId;
  readonly order: OrderRef;
  /** What the person quotes to the airline or hotel. */
  readonly reference: string;
  readonly status: PartnerStatus;
  readonly total: Money;
  readonly payBy?: string | undefined;
  readonly supplier: string;
  readonly fees?: readonly FeeLine[] | undefined;
  readonly mode: PartnerMode;
}

/** The partner's own record of an order, read back: the proof a receipt rests on. */
export interface TravelOrderState {
  readonly order: OrderRef;
  readonly reference: string;
  readonly status: PartnerStatus;
  readonly total?: Money | undefined;
  readonly payBy?: string | undefined;
  readonly startsAt?: string | undefined;
  readonly endsAt?: string | undefined;
  readonly rules?: TravelRules | undefined;
  /** The partner's own status word, kept for the record. */
  readonly partnerStatus: string;
  readonly mode: PartnerMode;
}

/** New dates. A flight takes `departOn` and `returnOn`, a stay `checkIn` and `checkOut`. */
export interface TravelChange {
  readonly departOn?: string | undefined;
  readonly returnOn?: string | undefined;
  readonly checkIn?: string | undefined;
  readonly checkOut?: string | undefined;
}

export interface ChangeQuote {
  readonly id: string;
  readonly order: OrderRef;
  readonly change: TravelChange;
  /** What the partner charges for making the change, where it says. */
  readonly penalty?: Money | undefined;
  /** What the person pays (positive) or gets back (negative) on top of what they paid. */
  readonly difference: Money;
  readonly newTotal: Money;
  readonly newStartsAt?: string | undefined;
  readonly newEndsAt?: string | undefined;
  /** The change offer lapses at this moment. */
  readonly expiresAt?: string | undefined;
  /** The rules of what it becomes, where the partner says. */
  readonly rules?: TravelRules | undefined;
  readonly handle?: string | undefined;
}

export interface CancelQuote {
  readonly id: string;
  readonly order: OrderRef;
  /** What comes back. Undefined is unknown, and is shown as such. */
  readonly refund?: Money | undefined;
  /** What is kept or charged for cancelling, where the partner says. */
  readonly fee?: Money | undefined;
  /** Where a refund goes: the card used, a voucher, airline credit. */
  readonly refundTo?: string | undefined;
  /** Nothing was paid yet (a hold, or pay at the hotel), so there is nothing to refund. */
  readonly nothingPaid: boolean;
  readonly expiresAt?: string | undefined;
  readonly handle?: string | undefined;
}

export interface CancelReceipt {
  readonly order: OrderRef;
  readonly status: PartnerStatus;
  readonly refund?: Money | undefined;
  readonly refundTo?: string | undefined;
}

export interface TravelPartnerPort<TQuery> extends BookingPort<TQuery> {
  readonly partner: PartnerId;
  readonly vertical: "flight" | "stay";
  readonly mode: PartnerMode;
  readonly can: {
    readonly hold: boolean;
    readonly payHold: boolean;
    readonly change: boolean;
    readonly cancel: boolean;
  };
  search(query: TQuery, ctl: Ctl): Promise<TravelOfferList>;
  /** Re-read one offer now, with its full rules. */
  quote(offer: TravelOffer, ctl: Ctl): Promise<TravelQuote>;
  /** Hold or book a quoted offer for exactly the approved total. */
  place(request: TravelBookRequest, ctl: Ctl): Promise<TravelReceipt>;
  /** Pay for a held order, for exactly the approved total. */
  payHold(
    request: {
      readonly order: OrderRef;
      readonly approved: Money;
      readonly idempotencyKey: string;
    },
    ctl: Ctl
  ): Promise<TravelReceipt>;
  retrieve(order: OrderRef, ctl: Ctl): Promise<TravelOrderState>;
  quoteChange(
    order: OrderRef,
    change: TravelChange,
    ctl: Ctl
  ): Promise<ChangeQuote>;
  confirmChange(
    request: {
      readonly quote: ChangeQuote;
      readonly approved: Money;
      readonly idempotencyKey: string;
    },
    ctl: Ctl
  ): Promise<TravelReceipt>;
  quoteCancel(order: OrderRef, ctl: Ctl): Promise<CancelQuote>;
  confirmCancel(quote: CancelQuote, ctl: Ctl): Promise<CancelReceipt>;
}

/**
 * A flights or stays adapter that is a partner's own order interface (TV2-1): the composition reads
 * its partners by this, and marks its calls that act (ONP9) by it.
 */
export function isTravelPartner<TQuery>(
  instance: BookingPort<TQuery>
): instance is TravelPartnerPort<TQuery> {
  return "place" in instance && "quote" in instance && "retrieve" in instance;
}

export type FlightPartnerPort = TravelPartnerPort<FlightQuery>;
export type StayPartnerPort = TravelPartnerPort<StayQuery>;
export type AnyPartnerPort = FlightPartnerPort | StayPartnerPort;

// Wire money -------------------------------------------------------------------------------------

/** How many minor units a currency has: 2 for USD, 0 for JPY, 3 for KWD. */
export function currencyDigits(currency: string) {
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** A partner's decimal amount, text or number, in minor units. Text is read exactly. */
export function minorOf(amount: string | number, currency: string) {
  const digits = currencyDigits(currency);
  const text = String(amount);
  const negative = text.trim().startsWith("-");
  const [whole = "0", fraction = ""] = text
    .trim()
    .replace(/^[-+]/u, "")
    .split(".");
  const minor = Number(
    `${whole}${fraction.padEnd(digits, "0").slice(0, digits)}`
  );
  return negative ? -minor : minor;
}

/** Minor units as the decimal text a partner takes. */
export function decimalOf(amountMinor: number, currency: string) {
  const digits = currencyDigits(currency);
  return (amountMinor / 10 ** digits).toFixed(digits);
}

export function money(amount: string | number, currency: string): Money {
  return { amountMinor: minorOf(amount, currency), currency };
}

export function sameMoney(a: Money | undefined, b: Money | undefined) {
  return (
    a !== undefined &&
    b !== undefined &&
    a.amountMinor === b.amountMinor &&
    a.currency === b.currency
  );
}
