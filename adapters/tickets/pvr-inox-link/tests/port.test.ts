/** PVR INOX's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createPvrInoxLinkPort, pvrInoxLink } from "../port";

const ctl = { market: "in" as const, signal: new AbortController().signal };

describe("pvr-inox-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createPvrInoxLinkPort();
    const found = await port.search(
      { keyword: "sample film", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://www.pvrcinemas.com/",
      supplier: "PVR INOX",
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
      pvrInoxLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "in"
      )
    );
    expect(link.host).toBe(new URL("https://www.pvrcinemas.com/").host);
  });
});
