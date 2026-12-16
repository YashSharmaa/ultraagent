/** Ticketek's Product Search, against a fake of its documented envelope. Made-up shows. */
import { describe, expect, it } from "vitest";
import { createTicketekPort } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

describe("a Ticketek search", () => {
  it("sends the key, the token and a fresh correlation id, reads each hit, and buys nothing", async () => {
    const seen: Request[] = [];
    const port = createTicketekPort({
      env: { TICKETEK_API_KEY: "key", TICKETEK_ACCESS_TOKEN: "token" },
      fetch: async (input, init) => {
        seen.push(new Request(input, init));
        return Response.json({
          status: { rid: "r1", "time-ms": 4 },
          hits: {
            found: 2,
            start: 0,
            hit: [
              {
                id: "SAMPLE26",
                fields: {
                  name: ["Sample Comedy Gala"],
                  venue: "Sample Theatre",
                  city: "Sydney",
                  start_date: "2026-12-05T19:30:00",
                  min_price: "59.90",
                  url: "https://premier.ticketek.com.au/shows/show.aspx?sh=SAMPLE26",
                },
              },
              { id: "NOFIELDS" },
            ],
          },
        });
      },
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    const found = await port.search(
      { keyword: "sample comedy", city: "Sydney", maxResults: 5 },
      ctl
    );
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/products/search");
    expect(url.searchParams.get("q")).toBe("sample comedy Sydney");
    expect(seen[0]?.headers.get("x-api-key")).toBe("key");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer token");
    expect(seen[0]?.headers.get("correlationid")).toMatch(/^[0-9a-f-]{36}$/u);
    expect(found.offers).toEqual([
      expect.objectContaining({
        id: "SAMPLE26",
        title: "Sample Comedy Gala",
        price: { amountMinor: 5990, currency: "AUD" },
        startsAt: "2026-12-05T19:30",
        where: "Sample Theatre, Sydney",
        completion: "link",
      }),
    ]);
    expect(port.books).toBe(false);
  });

  it("needs both the key and the token", async () => {
    const port = createTicketekPort({
      env: { TICKETEK_API_KEY: "key" },
      fetch: () => Promise.reject(new Error("never")),
      now: () => 0,
      routeFor: () => ({ model: "unused" }),
    });
    await expect(
      port.search({ keyword: "x", maxResults: 1 }, ctl)
    ).rejects.toMatchObject({ code: "tickets.missing_key" });
  });
});
