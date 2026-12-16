/**
 * A Google Flights search, opened on the person's phone. Nothing is sent from here: the address
 * carries the airports, dates, travellers, cabin and stops, and their phone sends it when they tap.
 * It books nothing, so they choose and pay with the seller they pick there.
 *
 * The address is Google Flights' own structured search (`tfs`, decision RR8), the protobuf its own
 * results pages carry, read off them and written here field by field, with the market's country,
 * language and currency (`gl`, `hl`, `curr`). The free-text `q` form it replaces answered "Oops,
 * something went wrong." to a browser some of the time (the live audit of 2026-11-09, row 26).
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { FlightQuery, FlightsPort } from "@core/ports/booking/verticals";

/** A protobuf varint. */
function varint(value: number) {
  const out: number[] = [];
  let left = value;
  while (left > 0x7f) {
    out.push((left & 0x7f) | 0x80);
    left >>>= 7;
  }
  out.push(left);
  return out;
}

/** A length-delimited field: a message or a string. */
const message = (field: number, bytes: readonly number[]) => [
  ...varint((field << 3) | 2),
  ...varint(bytes.length),
  ...bytes,
];
/** A varint field: a number or an enum. */
const numberField = (field: number, value: number) => [
  ...varint(field << 3),
  ...varint(value),
];
const utf8 = (text: string) => [...new TextEncoder().encode(text)];

/** Its cabins, as its own enum numbers them. */
const seats: Readonly<Record<NonNullable<FlightQuery["cabin"]>, number>> = {
  economy: 1,
  premium_economy: 2,
  business: 3,
  first: 4,
};

/**
 * One leg of the search: its date (field 2), the most stops (5), and the airports it is from (13)
 * and to (14), each an airport message with its code in field 2.
 */
function leg(on: string, from: string, to: string, maxStops?: number) {
  return message(3, [
    ...message(2, utf8(on)),
    ...(maxStops === undefined ? [] : numberField(5, maxStops)),
    ...message(13, message(2, utf8(from))),
    ...message(14, message(2, utf8(to))),
  ]);
}

/** The structured search a results page carries: legs (3), travellers (8), cabin (9), trip (19). */
export function flightSearchTfs(query: FlightQuery) {
  const from = query.from.trim().toUpperCase();
  const to = query.to.trim().toUpperCase();
  const bytes = [
    ...leg(query.departOn, from, to, query.maxStops),
    ...(query.returnOn === undefined
      ? []
      : leg(query.returnOn, to, from, query.maxStops)),
    // One adult each: Google's own pages write every traveller as their own entry.
    ...Array.from({ length: Math.max(1, query.adults) }, () =>
      numberField(8, 1)
    ).flat(),
    ...numberField(9, seats[query.cabin ?? "economy"]),
    // A round trip is 1, one way 2.
    ...numberField(19, query.returnOn === undefined ? 2 : 1),
  ];
  return Buffer.from(bytes).toString("base64url");
}

/** The currency a market's people pay in, for the markets that search flights here. */
const currencies: ReadonlyMap<string, string> = new Map([
  ["IN", "INR"],
  ["AU", "AUD"],
  ["US", "USD"],
  ["GB", "GBP"],
  ["CA", "CAD"],
  ["NZ", "NZD"],
  ["SG", "SGD"],
  ["AE", "AED"],
  ["IE", "EUR"],
]);

/** The search's own address, in the market's country, language and currency. */
export function flightSearchLink(query: FlightQuery, market?: string) {
  const url = new URL("https://www.google.com/travel/flights/search");
  url.searchParams.set("tfs", flightSearchTfs(query));
  url.searchParams.set("hl", "en");
  const country = market?.toUpperCase();
  if (country !== undefined && /^[A-Z]{2}$/u.test(country)) {
    url.searchParams.set("gl", country);
    const currency = currencies.get(country);
    if (currency !== undefined) url.searchParams.set("curr", currency);
  }
  return url.href;
}

export function createGoogleFlightsLinkPort(): FlightsPort {
  return {
    books: false,
    search: (query, ctl?: Ctl) => {
      const link = flightSearchLink(query, ctl?.market);
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "flight",
            title: `Flights ${query.from} to ${query.to}`,
            supplier: "Google Flights",
            startsAt: query.departOn,
            link,
            completion: "link",
          },
        ],
        partial: false,
        attributions: [],
      });
    },
    book: () =>
      Promise.reject(
        new PortUnsupportedError("google-flights-link", "booking")
      ),
  };
}
