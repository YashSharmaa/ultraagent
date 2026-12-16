import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://www.woolworths.com.au";

/** Woolworths's own pages, as https links that open its app where it is installed. */
export function createWoolworthsLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "woolworths-link",
    supplier: "Woolworths",
    hosts: ["woolworths.com.au"],
    templates: {
      search: {
        origin,
        path: "/shop/search/products",
        query: { searchTerm: "{text}" },
      },
      store: undefined,
      order: undefined,
      orders: { origin, path: "/shop/myaccount/myorders" },
    },
  });
}
