/**
 * Zomato opened on the person's phone (route 3, decision FDL4): a search, a restaurant, an
 * order or "the usual" again, as an https link that opens the Zomato app where it is
 * installed and its site where it is not. It sends nothing and orders nothing: every ability is
 * off, and each call that would reach Zomato says so.
 */
import { PortUnsupportedError } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { linkOnly } from "@core/ports/booking/on-demand";
import type { LinkTarget, OnDemandPort } from "@core/ports/booking/on-demand";

/** The site the browser route orders on, for the food site driver (FD-6). */
export const origin = "https://www.zomato.com";

/** Zomato addresses a restaurant as `city/slug`, and its ordering page is under it. */
function storeLink(storeId: string) {
  const [city, slug] = storeId.split("/");
  if (!city || !slug) return null;
  return buildDeepLink(
    { origin, path: "/{city}/{slug}/order" },
    { city, slug }
  );
}

/** Every call that would reach the vendor, refused: this face only builds links. */
function no(what: string) {
  return Promise.reject(new PortUnsupportedError("zomato-food-link", what));
}

function link(target: LinkTarget): string | null {
  switch (target.kind) {
    case "search":
      return buildDeepLink(
        { origin, path: "/search", query: { q: "{text}" } },
        { text: target.text }
      );
    case "store":
    case "reorder":
      return storeLink(target.storeId);
    case "order":
      return buildDeepLink({ origin, path: "/users/orders" }, {});
    default:
      return null;
  }
}

export function createZomatoFoodLinkPort(): OnDemandPort {
  return {
    provider: "zomato-food-link",
    supplier: "Zomato",
    vertical: "food",
    route: "link",
    can: linkOnly,
    search: () => no("search"),
    menu: () => no("menu"),
    quote: () => no("quote"),
    place: () => no("place"),
    track: () => no("track"),
    cancelQuote: () => no("cancelQuote"),
    cancel: () => no("cancel"),
    reportIssue: () => no("reportIssue"),
    link,
  };
}
