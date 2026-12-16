/**
 * DoorDash opened on the person's phone (route 3, decision FDL4): a search, a restaurant, an
 * order or "the usual" again, as an https link that opens the DoorDash app where it is
 * installed and its site where it is not. It sends nothing and orders nothing: every ability is
 * off, and each call that would reach DoorDash says so.
 */
import { PortUnsupportedError } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { linkOnly } from "@core/ports/booking/on-demand";
import type { LinkTarget, OnDemandPort } from "@core/ports/booking/on-demand";

/** The site the browser route orders on, for the food site driver (FD-6). */
export const origin = "https://www.doordash.com";

/** Every call that would reach the vendor, refused: this face only builds links. */
function no(what: string) {
  return Promise.reject(new PortUnsupportedError("doordash-food-link", what));
}

function link(target: LinkTarget): string | null {
  switch (target.kind) {
    case "search":
      return buildDeepLink(
        { origin, path: "/search/store/{text}/" },
        { text: target.text }
      );
    case "store":
    case "reorder":
      return buildDeepLink(
        { origin, path: "/store/{id}/" },
        { id: target.storeId }
      );
    case "order":
      return buildDeepLink(
        { origin, path: "/orders/{id}" },
        { id: target.orderId }
      );
    default:
      return null;
  }
}

export function createDoordashFoodLinkPort(): OnDemandPort {
  return {
    provider: "doordash-food-link",
    supplier: "DoorDash",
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
