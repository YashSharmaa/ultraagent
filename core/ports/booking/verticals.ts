/** One query per vertical, and the port each vertical is reached through. */
import type { BookingPartnerPort } from "../booking-partner";
import type { BookingPort } from "./offers";

interface Point {
  readonly latitude: number;
  readonly longitude: number;
}

export interface FlightQuery {
  /** IATA airport or city codes. */
  readonly from: string;
  readonly to: string;
  /** YYYY-MM-DD, local to the departure airport. */
  readonly departOn: string;
  readonly returnOn?: string | undefined;
  readonly adults: number;
  readonly cabin?: "economy" | "premium_economy" | "business" | "first";
  /** Zero for direct only. */
  readonly maxStops?: number | undefined;
}

export interface StayQuery {
  /** A place in words, for a link, and its point, for a vendor that searches by radius. */
  readonly near: string;
  readonly point?: Point | undefined;
  readonly checkIn: string;
  readonly checkOut: string;
  readonly guests: number;
  readonly rooms: number;
  /**
   * The currency their limit is in (ISO 4217), shown instead of their market's where the search
   * takes one: "under SGD 250 a night" from India searched in rupees on the final audit run of
   * 2026-11-10, and the worker went looking for Singapore dollars elsewhere (FS1).
   */
  readonly currency?: string | undefined;
}

export interface TableQuery {
  /** The restaurant, when one is chosen, or what kind of place. */
  readonly name: string;
  readonly near?: string | undefined;
  /** The vendor's own id for the place, when another vendor found it. */
  readonly placeId?: string | undefined;
  readonly partySize: number;
  /** Local date and time, YYYY-MM-DDTHH:MM, with no offset: the restaurant's own clock. */
  readonly at: string;
}

export interface PlaceQuery {
  readonly text: string;
  readonly near?: Point | undefined;
  readonly openNow?: boolean | undefined;
  readonly maxResults: number;
  /** ISO 3166 alpha-2, so results lean to the market. */
  readonly regionCode?: string | undefined;
}

export interface RideQuery {
  readonly to: { readonly address: string; readonly point?: Point | undefined };
  /** Left out, the ride app starts from wherever the phone is. */
  readonly from?:
    | { readonly address: string; readonly point?: Point | undefined }
    | undefined;
}

export interface EventQuery {
  readonly keyword: string;
  readonly city?: string | undefined;
  readonly countryCode?: string | undefined;
  /** YYYY-MM-DD. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly maxResults: number;
}

export type FlightsPort = BookingPort<FlightQuery>;
export type StaysPort = BookingPort<StayQuery>;
export type ReservationsPort = BookingPort<TableQuery> & {
  /**
   * Where the adapter is also a partner's own booking interface, the lifecycle drives it through
   * this (decision BKR1): a search here is only the chain's read; booking goes through the desk.
   */
  readonly partner?: BookingPartnerPort | undefined;
};
export type PlacesPort = BookingPort<PlaceQuery>;
export type RidesPort = BookingPort<RideQuery>;
export type TicketsPort = BookingPort<EventQuery>;
