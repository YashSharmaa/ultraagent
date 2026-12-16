/** SeatGeek's Platform API, against a fake in its documented shapes. Made-up events. */
import { describe, expect, it } from "vitest";
import type { JsonValue } from "@core/control-plane/types";
import { createSeatGeekPort } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

function portAnswering(body: JsonValue, status = 200) {
  const seen: URL[] = [];
  const port = createSeatGeekPort({
    env: { SEATGEEK_CLIENT_ID: "client" },
    fetch: async (input) => {
      seen.push(new URL(new Request(input).url));
      return Response.json(body, { status });
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("a SeatGeek search", () => {
  it("reads what is on, its lowest price and venue, links each event, and buys nothing", async () => {
    const { port, seen } = portAnswering({
      events: [
        {
          id: 101,
          title: "Sample Band",
          url: "https://seatgeek.com/sample-band-tickets/austin/101",
          datetime_local: "2026-12-05T20:00:00",
          datetime_tbd: false,
          venue: {
            name: "Sample Hall",
            city: "Austin",
            timezone: "America/Chicago",
            location: { lat: 30.26, lon: -97.74 },
          },
          stats: { lowest_price: 48 },
        },
        {
          id: 102,
          title: "Sample Band (date to be announced)",
          datetime_local: "2027-01-10T03:30:00",
          datetime_tbd: true,
          stats: { lowest_price: null },
        },
        { title: "no id, skipped" },
      ],
    });
    const found = await port.search(
      {
        keyword: "sample band",
        city: "Austin",
        countryCode: "us",
        from: "2026-12-01",
        to: "2026-12-31",
        maxResults: 5,
      },
      ctl
    );
    expect(seen[0]?.pathname).toBe("/2/events");
    expect(Object.fromEntries(seen[0]?.searchParams ?? [])).toMatchObject({
      client_id: "client",
      q: "sample band",
      "venue.city": "Austin",
      "venue.country": "US",
      "datetime_local.gte": "2026-12-01T00:00:00",
      "datetime_local.lte": "2026-12-31T23:59:59",
      per_page: "5",
    });
    expect(found.offers).toHaveLength(2);
    expect(found.offers[0]).toMatchObject({
      id: "101",
      title: "Sample Band",
      price: { amountMinor: 4800, currency: "USD" },
      startsAt: "2026-12-05T20:00",
      where: "Sample Hall, Austin",
      point: { latitude: 30.26, longitude: -97.74 },
      completion: "link",
    });
    // A time still to be announced is a day, not a made-up clock.
    expect(found.offers[1]).toMatchObject({
      startsAt: "2027-01-10",
      price: undefined,
    });
    expect(found.attributions).toEqual([{ text: "SeatGeek" }]);
    expect(port.books).toBe(false);
  });

  it("says plainly when it has no key or SeatGeek answers wrong", async () => {
    const keyless = createSeatGeekPort({
      env: {},
      fetch: () => Promise.reject(new Error("never")),
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    await expect(
      keyless.search({ keyword: "x", maxResults: 1 }, ctl)
    ).rejects.toMatchObject({ code: "tickets.missing_key" });
    await expect(
      portAnswering({}, 429).port.search({ keyword: "x", maxResults: 1 }, ctl)
    ).rejects.toMatchObject({ code: "tickets.status" });
    await expect(
      portAnswering({ nope: 1 }).port.search(
        { keyword: "x", maxResults: 1 },
        ctl
      )
    ).rejects.toMatchObject({ code: "tickets.unreadable" });
  });
});
