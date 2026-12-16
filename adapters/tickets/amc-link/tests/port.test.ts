/** AMC Theatres's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createAmcLinkPort, amcLink } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

describe("amc-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createAmcLinkPort();
    const found = await port.search(
      { keyword: "sample film", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://www.amctheatres.com/movies",
      supplier: "AMC Theatres",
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
      amcLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "us"
      )
    );
    expect(link.host).toBe(new URL("https://www.amctheatres.com/movies").host);
  });
});
