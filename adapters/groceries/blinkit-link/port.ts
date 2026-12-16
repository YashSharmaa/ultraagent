import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://blinkit.com";

/** Blinkit's own pages, as https links that open its app where it is installed. */
export function createBlinkitLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "blinkit-link",
    supplier: "Blinkit",
    hosts: ["blinkit.com"],
    templates: {
      search: { origin, path: "/s/", query: { q: "{text}" } },
      store: undefined,
      order: undefined,
      orders: { origin, path: "/account/orders" },
    },
  });
}
