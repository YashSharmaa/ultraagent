/** Eventbrite's API, against a fake in its documented shapes. A made-up event. */
import { describe, expect, it } from "vitest";
import type { JsonValue } from "@core/control-plane/types";
import { createEventbritePort, eventIdIn } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

function portAnswering(body: JsonValue, status = 200) {
  const seen: Request[] = [];
  const port = createEventbritePort({
    env: { EVENTBRITE_API_TOKEN: "token" },
    fetch: async (input, init) => {
      seen.push(new Request(input, init));
      return Response.json(body, { status });
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, seen };
}

describe("an Eventbrite event in hand", () => {
  it("finds the id in a pasted link and reads the event, its cheapest ticket and its place", async () => {
    expect(
      eventIdIn(
        "https://www.eventbrite.com.au/e/sample-comedy-night-tickets-987654321098?aff=x"
      )
    ).toBe("987654321098");
    expect(eventIdIn("987654321098")).toBe("987654321098");
    expect(eventIdIn("comedy in sydney")).toBeUndefined();
    const { port, seen } = portAnswering({
      id: "987654321098",
      name: { text: "Sample Comedy Night" },
      url: "https://www.eventbrite.com.au/e/sample-comedy-night-tickets-987654321098",
      start: { local: "2026-12-05T19:30:00", timezone: "Australia/Sydney" },
      end: { local: "2026-12-05T22:00:00" },
      venue: {
        name: "Sample Hall",
        latitude: "-33.87",
        longitude: "151.21",
        address: { city: "Sydney" },
      },
      ticket_availability: {
        is_sold_out: false,
        minimum_ticket_price: { currency: "AUD", value: 2500 },
      },
    });
    const found = await port.search(
      {
        keyword:
          "https://www.eventbrite.com.au/e/sample-comedy-night-tickets-987654321098",
        maxResults: 1,
      },
      ctl
    );
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/v3/events/987654321098/");
    expect(url.searchParams.get("expand")).toBe("venue,ticket_availability");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer token");
    expect(found.offers[0]).toMatchObject({
      title: "Sample Comedy Night",
      price: { amountMinor: 2500, currency: "AUD" },
      startsAt: "2026-12-05T19:30",
      where: "Sample Hall, Sydney",
      point: { latitude: -33.87, longitude: 151.21 },
      completion: "link",
    });
  });

  it("leaves words to the link adapter, says sold out, and reads a missing event as none", async () => {
    const { port, seen } = portAnswering({});
    await expect(
      port.search({ keyword: "comedy in sydney", maxResults: 3 }, ctl)
    ).rejects.toThrow("does not support search by words");
    expect(seen).toHaveLength(0);
    const soldOut = portAnswering({
      id: "1",
      name: { text: "Sample" },
      ticket_availability: { is_sold_out: true, minimum_ticket_price: null },
    });
    const read = await soldOut.port.search(
      { keyword: "123456789012", maxResults: 1 },
      ctl
    );
    expect(read.offers[0]?.terms).toBe("sold out");
    const gone = await portAnswering({ error: "NOT_FOUND" }, 404).port.search(
      { keyword: "123456789012", maxResults: 1 },
      ctl
    );
    expect(gone.offers).toEqual([]);
  });
});
