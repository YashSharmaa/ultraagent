/**
 * What every booking port shares: an option someone can choose, the list it comes in, and what a
 * rail hands back once something is booked. No vendor nouns live here. A vendor's own name for
 * itself arrives as data from its adapter, for the attribution its terms ask for.
 */
import type { Ctl } from "../common";

/**
 * `product` is something sold by a store, read off the store's own page (wave 3d follow-up, decision
 * SC1). It is never booked through a rail here: it only ever goes as a card and a link.
 */
type Vertical =
  | "flight"
  | "stay"
  | "table"
  | "place"
  | "ride"
  | "event"
  | "product"
  // An appointment's slot at a provider (round 2b, AP-3).
  | "appointment";

/**
 * How far this option can be taken from here. `api` books on the vendor's own interface, and
 * `link` opens the vendor's page on the person's phone, where they finish it themselves.
 */
type Completion = "api" | "link";

/** The one unit a price can be for, where the words say "per". */
export type PriceUnit = "night" | "person";

export interface PriceBasis {
  /** As the page writes it, checked on that page: "for two", "per night, taxes extra". */
  readonly shown: string;
  /** The price is for one of these, where the words say so ("per night", "a head", "pp"). */
  readonly per?: PriceUnit | undefined;
  /** The nights the words name ("for 3 nights", "3 nights"). */
  readonly nights?: number | undefined;
  /** The people the words name ("for two", "2 adults", "4 guests"). */
  readonly people?: number | undefined;
  /** Whether taxes are in the price, where the words say. */
  readonly taxes?: "included" | "excluded" | undefined;
  /** The words call it the whole of it ("total", "in all"). */
  readonly total?: true | undefined;
  /**
   * The words name two units at once ("per person per night", "per bed per night"): the price is for
   * one person for one night, so its whole needs both counts (decision SXS2-P3b-7), and no one
   * unit's price is read from it.
   */
  readonly mixed?: true | undefined;
}

export interface Money {
  /** In the currency's minor units: cents, pence, paise. */
  readonly amountMinor: number;
  /** ISO 4217, upper case. */
  readonly currency: string;
}

/** What a vendor's terms say has to be shown with what it supplied. */
export interface Attribution {
  readonly text: string;
  readonly url?: string | undefined;
}

/** A charge that cannot be left out, already counted in the total it sits under. */
export interface FeeLine {
  readonly label: string;
  readonly amount: Money;
}

export interface Offer {
  /** The vendor's own id for this option, opaque here. A link-only option uses its link. */
  readonly id: string;
  readonly vertical: Vertical;
  /** One line a person can read: a flight number and carrier, a hotel or a restaurant. */
  readonly title: string;
  /** Who supplies it, as the vendor names itself. */
  readonly supplier: string;
  /**
   * The carrier's or the store's logo, an http or https address its vendor gave. We fetch it on
   * our server for a card, and a phone never asks for it. Without one, the card draws a badge.
   */
  readonly logo?: string | undefined;
  /** A short code a badge can show in place of a logo, such as an airline's IATA code. */
  readonly code?: string | undefined;
  /**
   * What the person pays in all, every mandatory fee included, so options compare on what they
   * would really pay. A fee paid at the place itself counts too.
   */
  readonly price?: Money | undefined;
  /**
   * What `price` is for, as the page or the vendor writes it (decision SXS2-P3b-2): a night, a
   * person, the whole stay, with taxes or without. Code works a figure out from it only where it
   * reads it for certain (`core/browser/price-basis.ts`).
   */
  readonly priceBasis?: PriceBasis | undefined;
  /** The mandatory fees inside `price`, named, such as a resort fee or a tax paid at the hotel. */
  readonly fees?: readonly FeeLine[] | undefined;
  /** The last moment it can be cancelled for a full refund, ISO 8601, where the vendor says. */
  readonly cancelBy?: string | undefined;
  /** ISO 8601 with the local offset, as the vendor gave it. */
  readonly startsAt?: string | undefined;
  readonly endsAt?: string | undefined;
  readonly durationMinutes?: number | undefined;
  /** Changes of plane on the way. Zero is direct. */
  readonly stops?: number | undefined;
  readonly where?: string | undefined;
  /** Where it is, for a search that goes on from it, such as a hotel near it or a ride to it. */
  readonly point?:
    | { readonly latitude: number; readonly longitude: number }
    | undefined;
  /** Out of five, where the vendor gives one. */
  readonly rating?: number | undefined;
  /** How many ratings or reviews that is, where the page says. */
  readonly reviews?: number | undefined;
  /**
   * A product's own photo, the one its page's markup names (CT1): an http or https address we
   * fetch on our server for the card's thumbnail. A phone never asks for it.
   */
  readonly photo?: string | undefined;
  /** A product's delivery or stock line, as the page writes it: "Delivery by Tue 12 Nov". */
  readonly delivery?: string | undefined;
  /** Opens the vendor's own page for this option, on the person's phone. */
  readonly link?: string | undefined;
  readonly completion: Completion;
  /** A priced option stops being bookable at this price after this. */
  readonly expiresAt?: string | undefined;
  /** Refunds, changes, what a hold means. In the vendor's terms, briefly. */
  readonly terms?: string | undefined;
  /**
   * The vendor gave only part of an itinerary, such as one way of a return, which is priced
   * once the rest is chosen. It can be shown and cannot be booked as it stands.
   */
  readonly partial?: boolean | undefined;
}

export interface OfferList {
  readonly offers: readonly Offer[];
  /** Not every supplier answered in time, so a better option may be missing. */
  readonly partial: boolean;
  readonly attributions: readonly Attribution[];
}

/** Someone travelling or staying, as the vendor needs them to book. */
export interface Traveller {
  readonly givenName: string;
  readonly familyName: string;
  readonly bornOn?: string | undefined;
  readonly title?: "mr" | "ms" | "mrs" | "miss" | "dr" | undefined;
  readonly gender?: "m" | "f" | undefined;
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
}

export interface BookRequest {
  readonly offerId: string;
  readonly travellers: readonly Traveller[];
  /** What the person said yes to. A rail that would charge anything else must refuse. */
  readonly approved: Money;
  /** One per approved action, so a retry never books twice. */
  readonly idempotencyKey: string;
  /** Whether this market lets a rail pay from our own account balance. Off, it only holds. */
  readonly payFromBalance: boolean;
  /**
   * The free-cancellation moment they were shown. A rail whose terms no longer give a full refund
   * until then must refuse, as it does for a changed price.
   */
  readonly approvedCancelBy?: string | undefined;
}

/** What a rail says it did. Nothing is called booked without one of these. */
export interface BookingReceipt {
  /** The vendor's own record of it. */
  readonly orderId: string;
  /** What the person quotes to the airline or hotel. */
  readonly reference: string;
  /** `held` keeps the price or seat and takes no money yet. */
  readonly status: "confirmed" | "held";
  readonly total: Money;
  /** For a hold, when it lapses unless paid. */
  readonly payBy?: string | undefined;
  readonly supplier: string;
  /** The mandatory fees inside `total`, such as what is paid at the hotel, where the rail says. */
  readonly fees?: readonly FeeLine[] | undefined;
  /** The last moment for a full refund, where the rail says. */
  readonly cancelBy?: string | undefined;
}

/** Every booking vertical searches the same way and books the same way, if it can book at all. */
export interface BookingPort<TQuery> {
  /** Whether this adapter can book at all, or only hand someone a link. */
  readonly books: boolean;
  search(query: TQuery, ctl: Ctl): Promise<OfferList>;
  /** A link-only adapter throws `PortUnsupportedError`, so the chain moves on. */
  book(request: BookRequest, ctl: Ctl): Promise<BookingReceipt>;
}
