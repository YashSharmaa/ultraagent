/**
 * Hotels near a place on their dates, as Google Hotels' own search, opened on the person's phone or
 * by the browser worker (decision FS1). Nothing is sent from here, and nothing is booked.
 *
 * The address is Google Hotels' structured search: the place in `q`, and the dates and the guests in
 * `ts`, the protobuf its own results pages carry, read off them on 2026-11-10 (the dates set on its
 * own calendar, then the address it wrote decoded field by field) and written here with only the
 * fields a search needs, with the market's country, language and currency (`gl`, `hl`, `curr`).
 * Opened live the same day for Marina Bay (12 to 14 Dec, two adults) and Baga (20 to 22 Dec, one
 * adult): its own check-in and check-out boxes said those days, and its results were for that
 * place. The calendar it replaces cost the worker its calls on two live hotel asks (wave 6 leftover
 * 13), and a Maps search carries no dates at all.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { StayQuery, StaysPort } from "@core/ports/booking/verticals";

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

/** A length-delimited field: a message. */
const message = (field: number, bytes: readonly number[]) => [
  ...varint((field << 3) | 2),
  ...varint(bytes.length),
  ...bytes,
];
/** A varint field: a number. */
const numberField = (field: number, value: number) => [
  ...varint(field << 3),
  ...varint(value),
];

/** A day as its own year (1), month (2) and day (3). */
function day(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(iso);
  if (!match) return undefined;
  const [year, month, date] = [match[1], match[2], match[3]].map(Number);
  if (
    year === undefined ||
    month === undefined ||
    date === undefined ||
    month < 1 ||
    month > 12 ||
    date < 1 ||
    date > 31
  ) {
    return undefined;
  }
  return {
    fields: [
      ...numberField(1, year),
      ...numberField(2, month),
      ...numberField(3, date),
    ],
    at: Date.UTC(year, month - 1, date),
  };
}

/** The most nights and guests its own pickers take. */
const mostNights = 30;
const mostGuests = 12;

/**
 * The structured search its results pages carry, or undefined for dates it would not take: one
 * (1), the guests (2: an adult each as its own entry, 1 with 3, and no children, 2 with 0), the
 * stay (3, within it 2 and 2): check-in (1), check-out (2) and the nights (3), and, where given,
 * the currency (5, within it 1 and 7). Google Hotels prices in the currency this names and not
 * in its `curr` parameter, which it passed over for a browser in India: "SGD 568" with it, rupees
 * with only `curr=SGD` (read live on 2026-11-10).
 */
export function staySearchTs(query: StayQuery, currency?: string) {
  const checkIn = day(query.checkIn);
  const checkOut = day(query.checkOut);
  if (checkIn === undefined || checkOut === undefined) return undefined;
  const nights = Math.round((checkOut.at - checkIn.at) / 86_400_000);
  if (nights < 1 || nights > mostNights) return undefined;
  const adults = Math.min(mostGuests, Math.max(1, Math.trunc(query.guests)));
  const bytes = [
    ...numberField(1, 1),
    ...message(2, [
      ...Array.from({ length: adults }, () =>
        message(1, numberField(1, 3))
      ).flat(),
      ...numberField(2, 0),
    ]),
    ...message(
      3,
      message(
        2,
        message(2, [
          ...message(1, checkIn.fields),
          ...message(2, checkOut.fields),
          ...numberField(3, nights),
        ])
      )
    ),
    ...(currency === undefined
      ? []
      : message(
          5,
          message(1, message(7, [...new TextEncoder().encode(currency)]))
        )),
  ];
  return Buffer.from(bytes).toString("base64url");
}

/** The currency a market's people pay in, for the markets that search hotels here. */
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

/** The search's own address, on their dates, in the market's country, language and currency. */
export function hotelSearchLink(query: StayQuery, market?: string) {
  const url = new URL("https://www.google.com/travel/search");
  url.searchParams.set("q", `hotels near ${query.near.trim()}`);
  url.searchParams.set("hl", "en");
  const country = market?.toUpperCase();
  if (country !== undefined && /^[A-Z]{2}$/u.test(country)) {
    url.searchParams.set("gl", country);
  }
  // The currency their limit is in, where they named one, else their market's.
  const asked = query.currency?.toUpperCase();
  const currency =
    asked !== undefined && /^[A-Z]{3}$/u.test(asked)
      ? asked
      : country === undefined
        ? undefined
        : currencies.get(country);
  if (currency !== undefined) url.searchParams.set("curr", currency);
  const ts = staySearchTs(query, currency);
  if (ts !== undefined) url.searchParams.set("ts", ts);
  return url.href;
}

export function createGoogleHotelsLinkPort(): StaysPort {
  return {
    books: false,
    search: (query, ctl?: Ctl) => {
      const link = hotelSearchLink(query, ctl?.market);
      const dated = new URL(link).searchParams.has("ts");
      return Promise.resolve({
        offers: [
          {
            id: link,
            vertical: "stay",
            title: `Hotels near ${query.near}`,
            supplier: "Google Hotels",
            startsAt: query.checkIn,
            endsAt: query.checkOut,
            link,
            completion: "link",
            terms: dated
              ? "on its own page for those dates; book with the hotel or seller picked there"
              : "pick the dates on its own page",
          },
        ],
        partial: false,
        attributions: [{ text: "Google Hotels" }],
      });
    },
    book: () =>
      Promise.reject(new PortUnsupportedError("google-hotels-link", "booking")),
  };
}
