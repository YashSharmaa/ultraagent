/**
 * A booking partner's own interface, for the whole life of a booking: find a slot, book it after
 * the person's yes, read it back, change it and cancel it (round 2, builder BK, decisions BKR1 to
 * BKR6). A restaurant first; the travel builder's flights and stays use the same lifecycle in
 * `core/bookings`. No vendor nouns live here: each partner is an adapter under
 * `adapters/booking-partners/<partner>/`, OFF until the founders sign its agreement and add its key.
 *
 * Every write carries an idempotency key, one per approved action, so a retry never books twice,
 * and every answer that says a booking exists carries the partner's own confirmation code, the
 * positive proof `core/bookings/proof.ts` checks before anything is called booked.
 */
import type { Money, Traveller } from "./booking/offers";
import type { Ctl } from "./common";

/** What a partner's interface can do. A partner that cannot book still reads a booking back. */
export interface PartnerAbilities {
  readonly availability: boolean;
  readonly book: boolean;
  /** Moves a booking in place. Without it a change is a new booking, then the old one cancelled. */
  readonly change: boolean;
  readonly cancel: boolean;
  readonly lookup: boolean;
  /**
   * The partner honours our idempotency key, so a book whose answer was lost may be sent again
   * with the same key. Without it, a lost answer is never sent again: it is `unclear` until read.
   */
  readonly idempotentBook: boolean;
}

/** A place as one partner knows it. */
export interface PartnerVenue {
  /** The partner's own id for the place: a restaurant id, a merchant id, a venue id. */
  readonly venueId: string;
  readonly name?: string | undefined;
  /** IANA, the place's own clock. */
  readonly timeZone?: string | undefined;
}

/** The rules a booking comes with, as the partner states them. */
export interface BookingPolicy {
  /** A deposit or card guarantee taken or held to book, per booking. */
  readonly deposit?: Money | undefined;
  /** What a no-show or a late cancel costs, per booking. */
  readonly noShowFee?: Money | undefined;
  /** The last moment it can be cancelled free, ISO 8601. */
  readonly cancelBy?: string | undefined;
  /** The last moment it can be changed, ISO 8601, where the partner says. */
  readonly changeBy?: string | undefined;
  /** The partner's own words, briefly. Untrusted. */
  readonly terms?: string | undefined;
}

export interface SlotQuery {
  readonly venueId: string;
  /** Local, YYYY-MM-DDTHH:MM, the place's own clock. */
  readonly at: string;
  readonly partySize: number;
  /** How far either side of `at` a slot may be, in minutes. */
  readonly windowMinutes: number;
  /** IANA, the place's own clock, for a partner that counts time in seconds since the epoch. */
  readonly timeZone?: string | undefined;
}

export interface PartnerSlot {
  readonly venueId: string;
  /** Local, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly partySize: number;
  /** The partner's token for this slot, where it gives one (a config id, an access rule). */
  readonly token?: string | undefined;
  /** A slot token or a hold lapses then. */
  readonly expiresAt?: string | undefined;
  readonly policy: BookingPolicy;
  /** A table type or an experience, where the place offers more than one. */
  readonly kind?: string | undefined;
  /** IANA, the place's own clock, where the partner needs it to book. */
  readonly timeZone?: string | undefined;
}

export type PartnerBookingStatus =
  | "confirmed"
  /** The place still has to accept it, or a guarantee is still to be given. Not yet booked. */
  | "pending"
  | "cancelled"
  | "refused";

export interface PartnerBooking {
  /** The partner's own record of it, used to read it back, change it and cancel it. */
  readonly bookingId: string;
  /** What the person quotes to the place. Often the same as `bookingId`. */
  readonly confirmationCode: string;
  readonly venueId: string;
  /** Local, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly partySize: number;
  readonly status: PartnerBookingStatus;
  readonly policy: BookingPolicy;
  /** A page the person can open to see or manage it, where the partner gives one. */
  readonly manageLink?: string | undefined;
  /** A guarantee the person has to complete on the partner's own page, where one is asked. */
  readonly guaranteeLink?: string | undefined;
}

export interface PartnerBookRequest {
  readonly slot: PartnerSlot;
  readonly guest: Traveller;
  /** What the person said yes to, a deposit included. A slot that asks for more is refused. */
  readonly approvedDeposit?: Money | undefined;
  /** One per approved action, so a retry never books twice. */
  readonly idempotencyKey: string;
  /** Their note to the place, in their words. Untrusted on the other side. */
  readonly note?: string | undefined;
}

export interface PartnerChangeRequest {
  readonly booking: PartnerBooking;
  readonly to: PartnerSlot;
  readonly idempotencyKey: string;
}

export interface PartnerCancelRequest {
  readonly booking: PartnerBooking;
  readonly idempotencyKey: string;
}

/**
 * Why a partner said no, as data: the lifecycle answers each one differently. A transport fault is
 * a thrown `PortError`, after which the lifecycle reads the booking back before anything is tried
 * again.
 */
export type PartnerRefusal =
  | "slot_gone"
  | "deposit_changed"
  | "double_booking"
  | "already_cancelled"
  | "not_found"
  | "too_late"
  | "not_allowed";

export class PartnerRefusedError extends Error {
  readonly refusal: PartnerRefusal;
  constructor(refusal: PartnerRefusal, message: string) {
    super(message);
    this.name = "PartnerRefusedError";
    this.refusal = refusal;
  }
}

export interface BookingPartnerPort {
  /** The partner's adapter id, for the record and the doctor. */
  readonly partner: string;
  /** How the partner names itself, for the receipt and its attribution. */
  readonly supplier: string;
  readonly can: PartnerAbilities;
  availability(query: SlotQuery, ctl: Ctl): Promise<readonly PartnerSlot[]>;
  book(request: PartnerBookRequest, ctl: Ctl): Promise<PartnerBooking>;
  /** Null when the partner has no such booking. */
  lookup(
    bookingId: string,
    venueId: string,
    ctl: Ctl
  ): Promise<PartnerBooking | null>;
  change(request: PartnerChangeRequest, ctl: Ctl): Promise<PartnerBooking>;
  cancel(request: PartnerCancelRequest, ctl: Ctl): Promise<PartnerBooking>;
}
