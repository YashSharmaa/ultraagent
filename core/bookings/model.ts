/**
 * A booking's record, from the person's yes to its end (round 2, builder BK, decisions BKR1 to
 * BKR12). One shape for every vertical: a table first, and the travel builder's flights and stays
 * on the same lifecycle. It is what is remembered (venue, time, party, confirmation code, policy
 * and how to change it), what "move it to 8" and "cancel my table" are matched against, what a
 * reminder is planned from, and what each receipt is written from. Pure data.
 */
import type { Money } from "../ports/booking/offers";
import type { BookingPolicy } from "../ports/booking-partner";

/**
 * Food, groceries and rides are on the same lifecycle (ODC-2, RD-3, decision ORT1): an order is a
 * booking that happens now, with the extra states below. `isOrderVertical` tells them apart.
 */
export type BookingVertical =
  | "table"
  | "flight"
  | "stay"
  | "event"
  | "food"
  | "grocery"
  | "ride";

const orderVerticals: ReadonlySet<BookingVertical> = new Set([
  "food",
  "grocery",
  "ride",
]);

/** An on-demand order (food, groceries, a ride), not a booking at a time. */
export function isOrderVertical(vertical: BookingVertical) {
  return orderVerticals.has(vertical);
}

/**
 * How it was booked, best first (research round 2026-11-14: text and web beat voice, about 85%
 * against 31 to 51%): a partner's own interface, the place's website through the browser, a phone
 * call where there is nothing online, or a link the person finishes themselves.
 */
export type BookingRoute = "partner" | "site" | "call" | "link";

/**
 * `pending` is pressed or asked and not yet proved either way: never shown as booked, never pressed
 * again before it is read back. `unclear` is a press whose page or answer proved nothing, read back
 * before anything else. `mismatch` is booked, but not as asked (another time, another party).
 *
 * An order's own states (ODC-2): `quoted` is priced and waiting for a yes; `placed` has the
 * provider's order id; `tracking` is on its way; `delivered` is at the door; `completed` is a ride
 * at its end; `issue` is a complaint or a refund being chased.
 */
export type BookingStatus =
  | "pending"
  | "confirmed"
  | "unclear"
  | "mismatch"
  | "cancelled"
  | "failed"
  | "handed_back"
  | "quoted"
  | "placed"
  | "tracking"
  | "delivered"
  | "completed"
  | "issue";

export interface Venue {
  readonly name: string;
  /** The place's own page on the site the booking went through, where it went through one. */
  readonly page?: string | undefined;
  /** The partner's id for the place, where a partner booked it. */
  readonly partnerVenueId?: string | undefined;
  /** E.164, from the place's own listing, for a call or for the person. */
  readonly phone?: string | undefined;
  /** IANA, the place's own clock. */
  readonly timeZone: string;
  readonly address?: string | undefined;
}

/** What the person asked for, the thing every proof is checked against. */
export interface BookingAsk {
  readonly vertical: BookingVertical;
  readonly venue: Venue;
  /** Local to the venue, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly partySize: number;
  /** A deposit they agreed to, where the place asked one. */
  readonly deposit?: Money | undefined;
  /** A no-show or late-cancel fee they agreed to, where the place named one (C3F5). */
  readonly noShowFee?: Money | undefined;
  readonly note?: string | undefined;
}

/** How to change or cancel it, in the words a person can act on. */
export interface HowToChange {
  readonly route: BookingRoute;
  /** The site's or the partner's page for this booking. */
  readonly link?: string | undefined;
  /** The place's number, for a change by phone. */
  readonly phone?: string | undefined;
  /** Whether we can change it here, or only cancel and book again. */
  readonly changeInPlace: boolean;
}

export type ReceiptKind =
  | "booked"
  | "changed"
  | "cancelled"
  | "failed"
  | "delivered"
  | "refunded";

export interface Receipt {
  readonly kind: ReceiptKind;
  /** Epoch ms. */
  readonly at: number;
  /** The confirmation code the proof carried, where there was one. */
  readonly code?: string | undefined;
  readonly lines: readonly string[];
}

export type BookingEventKind =
  | "asked"
  | "pressed"
  | "proved"
  | "unproved"
  | "mismatched"
  | "change_asked"
  | "changed"
  | "cancel_asked"
  | "cancelled"
  | "failed"
  | "handed_back"
  | "read_back"
  // An order's own events (ODC-2).
  | "quoted"
  | "placed"
  | "refused"
  | "lost"
  | "tracked"
  | "delivered"
  | "completed"
  | "issue_opened"
  | "issue_resolved";

export interface BookingEvent {
  readonly kind: BookingEventKind;
  readonly at: number;
  /** A code, never a person's words: `slot_gone`, `deposit_asked`, `recipe_stale`. */
  readonly reason?: string | undefined;
}

export interface BookingRecord {
  /** Ours, opaque. */
  readonly id: string;
  /** A keyed reference to the person, never a number or a name. */
  readonly ownerRef: string;
  readonly vertical: BookingVertical;
  readonly venue: Venue;
  /** Local to the venue, YYYY-MM-DDTHH:MM: what is booked now, after any change. */
  readonly at: string;
  readonly partySize: number;
  readonly status: BookingStatus;
  readonly route: BookingRoute;
  /** The partner's adapter id or the site's profile id it went through. */
  readonly via: string;
  /** The partner's or the site's record id, to read it back, change it and cancel it. */
  readonly externalId?: string | undefined;
  /** What the person quotes to the place. Only ever from a proof. */
  readonly confirmationCode?: string | undefined;
  readonly policy: BookingPolicy;
  readonly howToChange: HowToChange;
  readonly receipts: readonly Receipt[];
  readonly history: readonly BookingEvent[];
  /** Epoch ms. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * A record that is still ahead of them and still theirs to change or cancel. An order counts while
 * it is placed, on its way or being chased (ODC-2).
 */
export function isLive(record: BookingRecord) {
  return (
    record.status === "confirmed" ||
    record.status === "mismatch" ||
    record.status === "pending" ||
    record.status === "unclear" ||
    record.status === "placed" ||
    record.status === "tracking" ||
    record.status === "issue"
  );
}
