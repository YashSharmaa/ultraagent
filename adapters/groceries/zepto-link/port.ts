import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://www.zeptonow.com";

/** Zepto's own pages, as https links that open its app where it is installed. */
export function createZeptoLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "zepto-link",
    supplier: "Zepto",
    hosts: ["zeptonow.com", "zepto.com"],
    templates: {
      search: { origin, path: "/search", query: { query: "{text}" } },
      store: undefined,
      order: undefined,
      orders: { origin, path: "/account/orders" },
    },
  });
}
