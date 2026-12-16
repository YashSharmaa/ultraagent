/** HOYTS's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createHoytsLinkPort, hoytsLink } from "../port";

const ctl = { market: "au" as const, signal: new AbortController().signal };

describe("hoyts-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createHoytsLinkPort();
    const found = await port.search(
      { keyword: "sample film", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://www.hoyts.com.au/",
      supplier: "HOYTS",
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
      hoytsLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "au"
      )
    );
    expect(link.host).toBe(new URL("https://www.hoyts.com.au/").host);
  });
});
