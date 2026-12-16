import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://www.coles.com.au";

/** Coles's own pages, as https links that open its app where it is installed. */
export function createColesLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "coles-link",
    supplier: "Coles",
    hosts: ["coles.com.au"],
    templates: {
      search: { origin, path: "/search/products", query: { q: "{text}" } },
      store: undefined,
      order: undefined,
      orders: { origin, path: "/account/orders" },
    },
  });
}
