/**
 * The purchase follow-up matrix (round 2b, builder PU, decision PUX14): for each store and each
 * courier, every follow-up and the routes that serve it, best first, and what the founders must do
 * to switch each on. A row with a gap fails its test, so no store is half covered. Pure.
 */
import type { CourierId } from "../../ports/parcels";
import { couriers } from "./couriers";
import { afterSaleRecipe, afterSaleFlows } from "./recipes";
import type { AfterSaleFlow } from "./recipes";
import { originOfSite, stores } from "./stores";
import type { AfterSaleCountry, StoreProfile } from "./stores";

export type RouteKind = "api" | "browser" | "link" | "mail";

export interface FollowUpCell {
  /** Routes that serve it, best first. Empty is a gap. */
  readonly routes: readonly RouteKind[];
  /** What proves it done. */
  readonly proof: string;
}

export interface StoreRow {
  readonly store: string;
  readonly name: string;
  readonly countries: readonly AfterSaleCountry[];
  readonly track: FollowUpCell;
  readonly cancel: FollowUpCell;
  readonly return: FollowUpCell;
  readonly refundChase: FollowUpCell;
  readonly receipt: FollowUpCell;
  readonly warranty: FollowUpCell;
  /** The adapter for the store's own interface, where it has one. */
  readonly apiAdapter?: string | undefined;
  /** The recipe for each flow, by its flow name, where the browser route exists. */
  readonly recipes: Readonly<Partial<Record<AfterSaleFlow, string>>>;
  /** Mail is read only from these domains (a Shopify store's own, from its status page). */
  readonly senders: readonly string[] | "store_domain";
  readonly terms: StoreProfile["terms"];
  /** What the founders must do for each route to come on. */
  readonly switchOn: readonly string[];
}

export interface CourierRow {
  readonly courier: CourierId;
  readonly name: string;
  readonly countries: readonly AfterSaleCountry[];
  /** The courier's own API adapter, or why there is none for a buyer's parcel. */
  readonly direct: { readonly adapter: string } | { readonly none: string };
  /** One key, many couriers. */
  readonly aggregator: string;
  readonly link: string;
  readonly switchOn: readonly string[];
}

/** Couriers whose own API reads any parcel by its number, and the adapter for each. */
const directAdapters: Readonly<Partial<Record<CourierId, string>>> = {
  usps: "usps-tracking",
  ups: "ups-tracking",
  fedex: "fedex-tracking",
  dhl: "dhl-tracking",
};

/** Why a courier's own API is no route for a buyer's parcel, as read on 2026-11-14. */
const noDirect: Readonly<Partial<Record<CourierId, string>>> = {
  auspost:
    "its Shipping and Tracking API is for parcel-contract customers (eParcel or StarTrack) and the items they lodge",
  delhivery:
    "its tracking API takes a shipper's token and reads that shipper's own waybills",
  bluedart:
    "its tracking API takes a login id and licence key from a Blue Dart account manager, for that account's shipments",
};

const courierSwitchOn: Readonly<Record<CourierId, string>> = {
  usps: "a USPS developer app (free) and its client id and secret, USPS_CLIENT_ID and USPS_CLIENT_SECRET",
  ups: "a UPS developer app (free) with the Tracking product, UPS_CLIENT_ID and UPS_CLIENT_SECRET",
  fedex:
    "a FedEx developer project with Basic Integrated Visibility (Track), FEDEX_CLIENT_ID and FEDEX_CLIENT_SECRET",
  dhl: "a DHL developer app with Shipment Tracking - Unified, DHL_API_KEY",
  auspost:
    "AFTERSHIP_API_KEY (the aggregator); a parcel contract only if we ship ourselves",
  delhivery: "AFTERSHIP_API_KEY (the aggregator)",
  bluedart: "AFTERSHIP_API_KEY (the aggregator)",
};

export function storeRows(): readonly StoreRow[] {
  return stores.map((store) => {
    const country = store.countries[0] ?? "US";
    const origin =
      store.id === "shopify" ? originOfSite("shop.example") : undefined;
    const recipes = Object.fromEntries(
      afterSaleFlows.flatMap((flow) => {
        const recipe = store.routes.browser
          ? afterSaleRecipe(store, country, flow, origin)
          : undefined;
        return recipe ? [[flow, recipe.flow]] : [];
      })
    );
    const apiFirst = (rest: readonly RouteKind[]): readonly RouteKind[] =>
      store.routes.api ? ["api", ...rest] : rest;
    const browserThenLink: readonly RouteKind[] = store.routes.browser
      ? ["browser", "link"]
      : ["link"];
    const switchOn = [
      ...(store.routes.api
        ? [
            "an eBay developer account and a production keyset, EBAY_CLIENT_ID and EBAY_CLIENT_SECRET, and each person's own consent through eBay sign-in",
          ]
        : []),
      store.terms === "counsel_first"
        ? `counsel to clear acting in a person's own ${store.name} account under its terms, then the browser route per market`
        : store.terms === "per_store"
          ? "counsel to clear acting on a store's own order pages, per store's terms"
          : "nothing beyond the API keys",
      "the person's own Gmail or Outlook connected, for their order mail",
    ];
    return {
      store: store.id,
      name: store.name,
      countries: store.countries,
      track: {
        routes: ["mail", "api", "browser", "link"],
        proof:
          "the courier's own reading for the order's tracking number, or the store's own shipping mail",
      },
      cancel: {
        routes: apiFirst(browserThenLink),
        proof:
          "the store's own cancellation id, page or mail naming the order; a seller's pending request is only requested",
      },
      return: {
        routes: apiFirst(browserThenLink),
        proof:
          "the store's return id, label, pickup or drop-off code for the order, on its own page, mail or interface",
      },
      refundChase: {
        routes: store.routes.api ? ["mail", "api"] : ["mail"],
        proof:
          "the store's own refund mail with the amount, or the store's interface saying issued, or the person saying it landed",
      },
      receipt: {
        routes: ["mail"],
        proof: "the order mail's id, kept as the receipt trail",
      },
      warranty: {
        routes: ["mail"],
        proof: "the warranty length the order mail states; never guessed",
      },
      apiAdapter: store.routes.api,
      recipes,
      senders: store.id === "shopify" ? "store_domain" : store.senders,
      terms: store.terms,
      switchOn,
    };
  });
}

export function courierRows(): readonly CourierRow[] {
  return couriers.map((courier) => {
    const adapter = directAdapters[courier.id];
    return {
      courier: courier.id,
      name: courier.name,
      countries: courier.countries,
      direct: adapter
        ? { adapter }
        : { none: noDirect[courier.id] ?? "no public tracking API" },
      aggregator: "aftership-tracking",
      link: "courier-link",
      switchOn: [courierSwitchOn[courier.id]],
    };
  });
}

/** Every gap in a store's row. An empty list is a complete row. */
export function storeRowGaps(row: StoreRow): readonly string[] {
  const gaps: string[] = [];
  const cells = {
    track: row.track,
    cancel: row.cancel,
    return: row.return,
    refundChase: row.refundChase,
    receipt: row.receipt,
    warranty: row.warranty,
  };
  for (const [name, cell] of Object.entries(cells)) {
    if (cell.routes.length === 0) gaps.push(`${name}: no route`);
    if (cell.proof.trim() === "") gaps.push(`${name}: no proof`);
  }
  for (const name of ["cancel", "return"] as const) {
    if (!row[name].routes.includes("link")) gaps.push(`${name}: no link route`);
  }
  if (row.countries.length === 0) gaps.push("no market");
  if (row.senders !== "store_domain" && row.senders.length === 0) {
    gaps.push("no mail senders");
  }
  for (const flow of afterSaleFlows) {
    if (row.recipes[flow] === undefined) gaps.push(`no ${flow} recipe`);
  }
  if (row.switchOn.length === 0) gaps.push("no switch-on step");
  return gaps;
}

/** Every gap in a courier's row. */
export function courierRowGaps(row: CourierRow): readonly string[] {
  const gaps: string[] = [];
  if ("none" in row.direct && row.direct.none.trim() === "") {
    gaps.push("no direct route and no reason");
  }
  if (row.aggregator === "") gaps.push("no aggregator");
  if (row.link === "") gaps.push("no link");
  if (row.switchOn.length === 0) gaps.push("no switch-on step");
  return gaps;
}
