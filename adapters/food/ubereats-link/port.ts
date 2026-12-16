/**
 * Uber Eats opened on the person's phone (route 3, decision FDL4): a search, a restaurant, an
 * order or "the usual" again, as an https link that opens the Uber Eats app where it is
 * installed and its site where it is not. It sends nothing and orders nothing: every ability is
 * off, and each call that would reach Uber Eats says so.
 */
import { PortUnsupportedError } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { linkOnly } from "@core/ports/booking/on-demand";
import type { LinkTarget, OnDemandPort } from "@core/ports/booking/on-demand";

/** The site the browser route orders on, for the food site driver (FD-6). */
export const origin = "https://www.ubereats.com";

/** Uber Eats addresses a store as `slug/uuid`, each part a path segment of its own. */
function storeLink(storeId: string) {
  const [slug, id] = storeId.split("/");
  if (!slug || !id) return null;
  return buildDeepLink({ origin, path: "/store/{slug}/{id}" }, { slug, id });
}

/** Every call that would reach the vendor, refused: this face only builds links. */
function no(what: string) {
  return Promise.reject(new PortUnsupportedError("ubereats-food-link", what));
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
      return buildDeepLink(
        { origin, path: "/orders/{id}" },
        { id: target.orderId }
      );
    default:
      return null;
  }
}

export function createUbereatsFoodLinkPort(): OnDemandPort {
  return {
    provider: "ubereats-food-link",
    supplier: "Uber Eats",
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
