/** BookMyShow's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createBookMyShowLinkPort, bookMyShowLink } from "../port";

const ctl = { market: "in" as const, signal: new AbortController().signal };

describe("bookmyshow-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createBookMyShowLinkPort();
    const found = await port.search(
      { keyword: "sample film", city: "Navi Mumbai", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://in.bookmyshow.com/explore/home/navi-mumbai",
      supplier: "BookMyShow",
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
      bookMyShowLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "in"
      )
    );
    expect(link.host).toBe(
      new URL("https://in.bookmyshow.com/explore/home/navi-mumbai").host
    );
  });
});
