import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://www.amazon.com";

/** Amazon Fresh's own pages, as https links that open its app where it is installed. */
export function createAmazonFreshLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "amazon-fresh-link",
    supplier: "Amazon Fresh",
    hosts: ["amazon.com"],
    templates: {
      search: { origin, path: "/s", query: { k: "{text}", i: "amazonfresh" } },
      store: undefined,
      order: {
        origin,
        path: "/gp/your-account/order-details",
        query: { orderID: "{id}" },
      },
      orders: { origin, path: "/gp/css/order-history" },
    },
  });
}
