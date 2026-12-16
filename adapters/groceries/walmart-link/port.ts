import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://www.walmart.com";

/** Walmart's own pages, as https links that open its app where it is installed. */
export function createWalmartLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "walmart-link",
    supplier: "Walmart",
    hosts: ["walmart.com"],
    templates: {
      search: { origin, path: "/search", query: { q: "{text}" } },
      store: { origin, path: "/store/{id}" },
      order: undefined,
      orders: { origin, path: "/orders" },
    },
  });
}
