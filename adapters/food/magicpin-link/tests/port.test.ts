/**
 * magicpin's links (route 3): each opens the right page on its own https host, a person's
 * words never change the host or add a parameter, and nothing is ever ordered from here.
 */
import { describe, expect, it } from "vitest";
import { isProviderLink } from "@core/ports/booking/deep-link";
import type { Ctl } from "@core/ports/common";
import type { Quote } from "@core/ports/booking/on-demand";
import { createMagicpinFoodLinkPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const total = { amountMinor: 1150, currency: "USD" };
const quote: Quote = {
  quoteId: "q1",
  provider: "sample",
  vertical: "food",
  storeId: "s1",
  storeName: "Sample Curry House",
  lines: [
    {
      itemId: "d1",
      name: "Paneer tikka",
      quantity: 1,
      unitPrice: total,
      lineTotal: total,
    },
  ],
  subtotal: total,
  fees: [],
  taxes: [],
  promotions: [],
  total,
  cancel: { possible: true },
};

describe("magicpin-food-link", () => {
  const port = createMagicpinFoodLinkPort();

  it("opens a search, a restaurant, the usual and the order", () => {
    expect(port.link({ kind: "search", text: "paneer tikka" })).toBe(
      "https://magicpin.in/india/All/All/Restaurant/"
    );
    expect(
      port.link({
        kind: "store",
        storeId:
          "Bangalore/Koramangala/Restaurant/Sample-Curry-House/store/1a2b3",
      })
    ).toBe(
      "https://magicpin.in/Bangalore/Koramangala/Restaurant/Sample-Curry-House/store/1a2b3/"
    );
    expect(
      port.link({
        kind: "reorder",
        storeId:
          "Bangalore/Koramangala/Restaurant/Sample-Curry-House/store/1a2b3",
      })
    ).toBe(
      "https://magicpin.in/Bangalore/Koramangala/Restaurant/Sample-Curry-House/store/1a2b3/"
    );
    expect(port.link({ kind: "order", orderId: "a1b2c3" })).toBeNull();
    expect(
      port.link({ kind: "ride", query: { to: { address: "1 Sample Street" } } })
    ).toBeNull();
  });

  it("keeps a person's words inside the link", () => {
    const tricky = port.link({
      kind: "search",
      text: "naan/../../evil?x=1#y https://evil.example",
    });
    expect(
      tricky === null ||
        isProviderLink(tricky, [
          new URL("https://magicpin.in").hostname.replace(/^www\./u, ""),
        ])
    ).toBe(true);
    expect(
      port.link({ kind: "store", storeId: "../../evil.example" }) ??
        "https://magicpin.in/"
    ).toMatch(/^https:\/\/magicpin\.in\//u);
  });

  it("orders, tracks, cancels and chases nothing: every ability is off and each call says so", async () => {
    expect(Object.values(port.can).every((on) => !on)).toBe(true);
    await expect(
      port.place({ quote, approved: total, idempotencyKey: "k" }, ctl)
    ).rejects.toMatchObject({ name: "PortUnsupportedError" });
    await expect(port.cancel("o", "k", ctl)).rejects.toMatchObject({
      name: "PortUnsupportedError",
    });
  });
});
