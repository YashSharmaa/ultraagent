/** Moshtix's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createMoshtixLinkPort, moshtixLink } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

describe("moshtix-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createMoshtixLinkPort();
    const found = await port.search(
      { keyword: "sample gig", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://www.moshtix.com.au/v2/search?query=sample+gig",
      supplier: "Moshtix",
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
      moshtixLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "au"
      )
    );
    expect(link.host).toBe(
      new URL("https://www.moshtix.com.au/v2/search?query=sample+gig").host
    );
  });
});
