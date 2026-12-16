/**
 * magicpin opened on the person's phone (route 3, decision FDL4): a search, a restaurant, an
 * order or "the usual" again, as an https link that opens the magicpin app where it is
 * installed and its site where it is not. It sends nothing and orders nothing: every ability is
 * off, and each call that would reach magicpin says so.
 */
import { PortUnsupportedError } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { linkOnly } from "@core/ports/booking/on-demand";
import type { LinkTarget, OnDemandPort } from "@core/ports/booking/on-demand";

/** The site the browser route orders on, for the food site driver (FD-6). */
export const origin = "https://magicpin.in";

/** magicpin addresses a store as `City/Area/Restaurant/Name/store/id`, every part a segment. */
function storeLink(storeId: string) {
  const parts = storeId.split("/");
  if (parts.length !== 6 || parts[2] !== "Restaurant" || parts[4] !== "store")
    return null;
  const [city, area, , name, , id] = parts;
  return buildDeepLink(
    { origin, path: "/{city}/{area}/Restaurant/{name}/store/{id}/" },
    { city, area, name, id }
  );
}

/** Every call that would reach the vendor, refused: this face only builds links. */
function no(what: string) {
  return Promise.reject(new PortUnsupportedError("magicpin-food-link", what));
}

function link(target: LinkTarget): string | null {
  switch (target.kind) {
    case "search":
      return buildDeepLink({ origin, path: "/india/All/All/Restaurant/" }, {});
    case "store":
    case "reorder":
      return storeLink(target.storeId);
    case "order":
      return null;
    default:
      return null;
  }
}

export function createMagicpinFoodLinkPort(): OnDemandPort {
  return {
    provider: "magicpin-food-link",
    supplier: "magicpin",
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
