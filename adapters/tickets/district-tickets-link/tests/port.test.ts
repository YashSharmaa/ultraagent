/** District's link, from made-up words. */
import { describe, expect, it } from "vitest";
import { createDistrictLinkPort, districtLink } from "../port";

const ctl = { market: "in" as const, signal: new AbortController().signal };

describe("district-tickets-link", () => {
  it("opens the seller's own page, and books nothing", async () => {
    const port = createDistrictLinkPort();
    const found = await port.search(
      { keyword: "sample film", city: "Pune", maxResults: 3 },
      ctl
    );
    expect(found.offers[0]).toMatchObject({
      link: "https://www.district.in/search?query=sample+film+Pune",
      supplier: "District",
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
      districtLink(
        {
          keyword: "x@evil.example/#?a=b&host=evil",
          city: "../../evil",
          maxResults: 1,
        },
        "in"
      )
    );
    expect(link.host).toBe(
      new URL("https://www.district.in/search?query=sample+film+Pune").host
    );
  });
});
