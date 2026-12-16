/** SeatGeek's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createSeatGeekLinkPort, seatGeekLink } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

describe("seatgeek-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createSeatGeekLinkPort();
    const found = await port.search(
      { keyword: "sample band", city: "Austin", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://seatgeek.com/search?search=sample+band+Austin",
      supplier: "SeatGeek",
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
      seatGeekLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "us"
      )
    );
    expect(link.host).toBe(
      new URL("https://seatgeek.com/search?search=sample+band+Austin").host
    );
  });
});
