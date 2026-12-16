/** Ticketmaster Discovery, against a fake in its own shapes. Made-up events. */
import { describe, expect, it } from "vitest";
import { createTicketmasterPort } from "../port";

describe("a Discovery search", () => {
  it("reads what is on, links each event to its own page, and buys nothing", async () => {
    const seen: URL[] = [];
    const port = createTicketmasterPort({
      env: { TICKETMASTER_API_KEY: "k" },
      fetch: async (input) => {
        seen.push(new URL(new Request(input).url));
        return Response.json({
          _embedded: {
            events: [
              {
                id: "e1",
                name: "Sample Band",
                url: "https://www.ticketmaster.com/event/e1",
                dates: {
                  start: { localDate: "2026-12-05", localTime: "20:00:00" },
                },
                priceRanges: [{ min: 45.5, max: 90, currency: "USD" }],
                _embedded: {
                  venues: [{ name: "Sample Hall", city: { name: "Austin" } }],
                },
              },
            ],
          },
        });
      },
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    const found = await port.search(
      {
        keyword: "sample band",
        city: "Austin",
        countryCode: "US",
        from: "2026-12-01",
        maxResults: 3,
      },
      { market: "us", signal: new AbortController().signal }
    );
    expect(seen[0]?.pathname).toBe("/discovery/v2/events.json");
    expect(Object.fromEntries(seen[0]?.searchParams ?? [])).toMatchObject({
      apikey: "k",
      keyword: "sample band",
      city: "Austin",
      countryCode: "US",
      startDateTime: "2026-12-01T00:00:00Z",
      size: "3",
    });
    expect(found.offers[0]).toMatchObject({
      title: "Sample Band",
      price: { amountMinor: 4550, currency: "USD" },
      startsAt: "2026-12-05T20:00:00",
      where: "Sample Hall, Austin",
      link: "https://www.ticketmaster.com/event/e1",
      completion: "link",
    });
    expect(port.books).toBe(false);
  });
});
