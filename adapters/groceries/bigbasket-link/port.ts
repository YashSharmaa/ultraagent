import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";

const origin = "https://www.bigbasket.com";

/** BigBasket's own pages, as https links that open its app where it is installed. */
export function createBigbasketLinkPort(): GroceryPort {
  return createGroceryLinkPort({
    provider: "bigbasket-link",
    supplier: "BigBasket",
    hosts: ["bigbasket.com"],
    templates: {
      search: { origin, path: "/ps/", query: { q: "{text}" } },
      store: undefined,
      order: undefined,
      orders: { origin, path: "/order/list/" },
    },
  });
}
