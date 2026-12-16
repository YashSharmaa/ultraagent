/**
 * What a conversation carries from a partner's search to the person's yes (round 3b, W5; decision
 * WTP1). A search keeps each partner offer it showed, by the offer's own id, so `book_travel` books
 * the offer the partner gave and never one a model wrote out. An approval keeps the desk's ask by
 * its call id, so the yes binds the exact subject the question was built from, and `execute` acts
 * on that and nothing else. A booking keeps the conversation it was made in, so the hold sweep can
 * take back its reminders. Every row lapses: an offer when the partner's own offer does (two hours
 * at most), an ask when its yes does, a trip a day after it ends. Pure.
 */
import { z } from "zod";
import type { Offer } from "../ports/booking/offers";
import type { TravelOffer } from "../ports/travel-partner";
import type { BookAsk, CancelAsk, ChangeAsk, PayAsk } from "./lifecycle";
import type { TravelReminder } from "./reminders";

/** The desk's ask a yes is given to, by what it does. */
export type TripAsk =
  | { readonly kind: "book"; readonly ask: BookAsk }
  | { readonly kind: "pay_hold"; readonly ask: PayAsk }
  | { readonly kind: "change"; readonly ask: ChangeAsk }
  | { readonly kind: "cancel"; readonly ask: CancelAsk };

/** Where a booking's reminders live: the person's own schedules in that conversation. */
export interface TripHome {
  readonly conversationId: string;
  readonly market: string;
  /** The schedules' owner, as the agent keeps it. Data, opaque here. */
  readonly owner: unknown;
}

export interface TravelOfferStore {
  keepOffers(input: {
    readonly conversationId: string;
    readonly ownerRef: string;
    readonly offers: readonly TravelOffer[];
    readonly now: number;
  }): Promise<void>;
  /** An offer this conversation was shown and that has not lapsed. */
  offer(
    conversationId: string,
    offerId: string,
    now: number
  ): Promise<TravelOffer | undefined>;
  keepAsk(input: {
    readonly conversationId: string;
    readonly ownerRef: string;
    readonly callId: string;
    readonly ask: TripAsk;
  }): Promise<void>;
  /** The ask a call's question was built from, until its yes lapses. */
  ask(
    conversationId: string,
    callId: string,
    now: number
  ): Promise<TripAsk | undefined>;
  keepTrip(input: {
    readonly bookingId: string;
    readonly ownerRef: string;
    readonly home: TripHome;
    readonly until: number;
  }): Promise<void>;
  trip(bookingId: string): Promise<TripHome | undefined>;
  /** Every row of one person: a forget, a disconnect. */
  forget(ownerRef: string): Promise<void>;
  /** Rows past their lapse go. Returns how many. */
  sweep(now: number): Promise<number>;
}

const hour = 3_600_000;
const day = 24 * hour;

/** A partner offer is kept no longer than this, whatever it says, and never past its own lapse. */
const offerKeptMs = 2 * hour;

/** What marks a shown offer as a partner's: it names one, and carries the partner's rules. */
const partnerOfferMark = z.looseObject({
  id: z.string().min(1),
  partner: z.enum([
    "duffel-orders",
    "amadeus",
    "expedia-rapid",
    "booking-demand",
  ]),
  price: z.looseObject({ amountMinor: z.number(), currency: z.string() }),
  rules: z.looseObject({
    refund: z.looseObject({}),
    change: z.looseObject({}),
    payment: z.string(),
  }),
});

export function isTravelOffer(offer: Offer): offer is TravelOffer {
  return partnerOfferMark.safeParse(offer).success;
}

export function offerUntil(offer: TravelOffer, now: number) {
  const own =
    offer.expiresAt === undefined ? Number.NaN : Date.parse(offer.expiresAt);
  return Number.isNaN(own)
    ? now + offerKeptMs
    : Math.min(own, now + offerKeptMs);
}

export function askUntil(ask: TripAsk) {
  const at = Date.parse(ask.ask.approval.expiresAt);
  return Number.isNaN(at) ? 0 : at;
}

/** A trip's home is kept a day past its end, or a year when it says no end. */
export function tripUntil(
  booking: {
    readonly endsAt?: string | undefined;
    readonly startsAt?: string | undefined;
  },
  now: number
) {
  const end = Date.parse(booking.endsAt ?? booking.startsAt ?? "");
  return Number.isNaN(end) ? now + 365 * day : Math.max(end, now) + day;
}

const reminderKinds: readonly TravelReminder["kind"][] = [
  "hold_lapses",
  "free_cancel_ends",
  "trip_starts",
];

/**
 * A reminder's key: one per booking and kind, so a re-plan replaces it (BT item 4). The booking's
 * id comes first, then `|`, as every booking reminder's does, so "forget my bookings" finds it by
 * the same mark (CRT4; decision WTP4).
 */
export function tripReminderKey(
  bookingId: string,
  kind: TravelReminder["kind"]
) {
  return `${bookingId}|travel:${kind}`;
}

/** Every key a booking's reminders can have, for a change, a cancel or a lapse to take back. */
export function tripReminderKeys(bookingId: string) {
  return reminderKinds.map((kind) => tripReminderKey(bookingId, kind));
}
