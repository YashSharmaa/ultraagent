/**
 * Route 3 for every grocery provider (GRQ2): a link to its own search, and to the person's orders,
 * on its own https host, with the person's words encoded so they can never add a parameter or move
 * the host. Every other ability is off and refuses, so nothing is sent.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { amazonFreshLinkDefinition } from "@adapters/groceries/amazon-fresh-link/definition";
import { bigbasketLinkDefinition } from "@adapters/groceries/bigbasket-link/definition";
import { blinkitLinkDefinition } from "@adapters/groceries/blinkit-link/definition";
import { colesLinkDefinition } from "@adapters/groceries/coles-link/definition";
import { walmartLinkDefinition } from "@adapters/groceries/walmart-link/definition";
import { woolworthsLinkDefinition } from "@adapters/groceries/woolworths-link/definition";
import { zeptoLinkDefinition } from "@adapters/groceries/zepto-link/definition";

const deps: AdapterDeps = {
  env: {},
  fetch: () => Promise.reject(new Error("no call may be made")),
  now: () => 0,
  routeFor: () => ({ model: "unused" }),
};
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const expected: readonly [GroceryAdapterDefinition, string, string][] = [
  [
    walmartLinkDefinition(),
    "https://www.walmart.com/search?q=oat+milk+%26+eggs",
    "https://www.walmart.com/orders",
  ],
  [
    amazonFreshLinkDefinition(),
    "https://www.amazon.com/s?k=oat+milk+%26+eggs&i=amazonfresh",
    "https://www.amazon.com/gp/your-account/order-details?orderID=112-0000000-0000000",
  ],
  [
    woolworthsLinkDefinition(),
    "https://www.woolworths.com.au/shop/search/products?searchTerm=oat+milk+%26+eggs",
    "https://www.woolworths.com.au/shop/myaccount/myorders",
  ],
  [
    colesLinkDefinition(),
    "https://www.coles.com.au/search/products?q=oat+milk+%26+eggs",
    "https://www.coles.com.au/account/orders",
  ],
  [
    blinkitLinkDefinition(),
    "https://blinkit.com/s/?q=oat+milk+%26+eggs",
    "https://blinkit.com/account/orders",
  ],
  [
    zeptoLinkDefinition(),
    "https://www.zeptonow.com/search?query=oat+milk+%26+eggs",
    "https://www.zeptonow.com/account/orders",
  ],
  [
    bigbasketLinkDefinition(),
    "https://www.bigbasket.com/ps/?q=oat+milk+%26+eggs",
    "https://www.bigbasket.com/order/list/",
  ],
];

describe("GR route 3: a link for every grocery provider", () => {
  it.each(
    expected.map(
      ([definition, search, order]) =>
        [definition.id, definition, search, order] as const
    )
  )(
    "%s opens its own search and orders on its own host",
    async (_id, definition, search, order) => {
      expect(definition.route).toBe("link");
      expect(definition.requiredEnv).toEqual([]);
      const port = definition.create(deps);
      expect(port.vertical).toBe("grocery");
      expect(port.link({ kind: "search", text: "oat milk & eggs" })).toBe(
        search
      );
      expect(port.link({ kind: "order", orderId: "112-0000000-0000000" })).toBe(
        order
      );
      expect(port.link({ kind: "search", text: " " })).toBeNull();
      expect(Object.values(port.can).some(Boolean)).toBe(false);
      expect(Object.values(port.groceryCan).some(Boolean)).toBe(false);
      await expect(port.track("any", ctl)).rejects.toMatchObject({
        refusal: "not_allowed",
      });
      await expect(
        port.listLink({ title: "t", lines: [{ name: "milk" }] }, ctl)
      ).rejects.toMatchObject({ refusal: "not_allowed" });
    }
  );

  it("never lets a person's words move the host", () => {
    const port = walmartLinkDefinition().create(deps);
    const link = port.link({ kind: "search", text: "milk#@evil.example/?q=x" });
    expect(new URL(link ?? "").hostname).toBe("www.walmart.com");
  });
});
