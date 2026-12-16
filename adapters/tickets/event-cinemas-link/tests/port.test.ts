/** Event Cinemas's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createEventCinemasLinkPort, eventCinemasLink } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

describe("event-cinemas-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createEventCinemasLinkPort();
    const found = await port.search(
      { keyword: "sample film", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://www.eventcinemas.com.au/",
      supplier: "Event Cinemas",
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
      eventCinemasLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "au"
      )
    );
    expect(link.host).toBe(new URL("https://www.eventcinemas.com.au/").host);
  });
});
