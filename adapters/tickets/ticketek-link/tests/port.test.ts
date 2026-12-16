/** Ticketek's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createTicketekLinkPort, ticketekLink } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

describe("ticketek-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createTicketekLinkPort();
    const found = await port.search(
      { keyword: "sample comedy", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://premier.ticketek.com.au/search/SearchResults.aspx?k=sample+comedy",
      supplier: "Ticketek",
      completion: "link",
    });
    expect(port.books).toBe(false);
    await expect(
      port.book(
        {
          offerId: "x",
          travellers: [],
          approved: { amountMinor: 1, currency: "USD" },
          idempotencyKey: "k",
          payFromBalance: false,
        },
        ctl
      )
    ).rejects.toThrow("does not support booking");
  });

  it("keeps a person's words inside the link: they never change its host", () => {
    const link = new URL(
      ticketekLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "au"
      )
    );
    expect(link.host).toBe(
      new URL(
        "https://premier.ticketek.com.au/search/SearchResults.aspx?k=sample+comedy"
      ).host
    );
  });
});
