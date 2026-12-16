/**
 * The food delivery sites the browser orders on, with the person's own account (decision FDL3):
 * every main one in the US, Australia and India that has no route open to outside agents, plus
 * Swiggy's site for a deployment without access to its MCP server.
 *
 * US: DoorDash, Uber Eats, Grubhub. Australia: Uber Eats, DoorDash (Menulog closed on 26 November
 * 2025 and sent its customers to Uber Eats, so it has no profile). India: Zomato, Swiggy, magicpin.
 *
 * The labels are each site's words as they print them on their ordering pages. The ordering pages
 * sit behind a sign-in, and the public pages refuse or draw with script for a scripted read
 * (checked 2026-11-14 by `scripts/food-sites-check.ts`, one read each), so every recipe is proved
 * on a made-up replica with faults (`tests/helpers/food-site-replica.ts`) and the first real run
 * is the check: a label the site writes differently stops the replay before any press, and the
 * run's model explores from a fresh reading. A recipe is a shortcut, never a gate.
 */
import type { ProviderOrderState } from "../../ports/booking/on-demand";
import type { FoodSiteLabels, FoodSiteProfile, PriceWords } from "./profile";

/** Status words most sites share, first match wins. */
function statesOf(
  extra: readonly (readonly [RegExp, ProviderOrderState])[] = []
) {
  return [
    ...extra,
    [
      /\b(?:order (?:has been |was )?cancell?ed|cancell?ed by (?:the )?(?:restaurant|store|you))\b/iu,
      "cancelled",
    ],
    [/\bdelivered\b/iu, "delivered"],
    [/\b(?:arriving now|almost there|nearby|at your door)\b/iu, "arriving"],
    [/\b(?:on (?:the|its) way|out for delivery|picked up)\b/iu, "on_the_way"],
    [
      /\b(?:dasher|driver|courier|delivery partner|valet|rider) (?:is )?(?:assigned|heading)\b/iu,
      "driver_assigned",
    ],
    [/\b(?:preparing|being prepared|cooking|in the kitchen)\b/iu, "preparing"],
    [/\b(?:confirmed|accepted)\b/iu, "accepted"],
    [/\b(?:order placed|placed)\b/iu, "placed"],
  ] as const satisfies readonly (readonly [RegExp, ProviderOrderState])[];
}

const usPrices: PriceWords = Object.freeze({
  subtotal: /^subtotal\b/iu,
  fees: /^(?:delivery fee|service fee|small order fee|regional service fee|expanded range fee|busy-time fee|surge fee)\b/iu,
  taxes: /^(?:estimated tax|taxes?(?: & (?:other )?fees)?|sales tax)\b/iu,
  tip: /^(?:dasher tip|delivery person tip|driver tip|tip)\b/iu,
  surge: /^(?:busy-time fee|surge fee|busy area fee)\b/iu,
  promotion: /^(?:promotion|promo|discount|savings|offer)\b/iu,
  total: /^(?:order )?total\b/iu,
});

const inPrices: PriceWords = Object.freeze({
  subtotal: /^(?:item total|subtotal)\b/iu,
  fees: /^(?:delivery (?:fee|partner fee)|platform fee|packaging (?:charges?|fee)|restaurant packaging|small cart fee|surge fee|rain fee|late night fee)\b/iu,
  taxes:
    /^(?:gst(?: and restaurant charges)?|taxes(?: and charges)?|gst & charges)\b/iu,
  tip: /^(?:delivery partner tip|tip)\b/iu,
  surge: /^(?:surge fee|rain fee)\b/iu,
  promotion: /^(?:item discount|coupon discount|discount|offer)\b/iu,
  total: /^(?:to pay|grand total|bill total|total)\b/iu,
});

const shared = Object.freeze({
  cancelled:
    /\b(?:order (?:has been |was )?cancell?ed|cancell?ation (?:confirmed|successful))\b/iu,
  cannotCancel:
    /\b(?:can(?:no|')t be cancell?ed|cancell?ation (?:is )?(?:no longer|not) (?:available|possible)|too late to cancel)\b/iu,
  cancelFee:
    /cancell?ation (?:fee|charge)[^\d]{0,24}((?:A\$|\$|₹)\s?\d+(?:[.,]\d{1,2})?)/iu,
  refunded: /((?:A\$|\$|₹)\s?\d+(?:\.\d{1,2})?)\s+(refund|credit)/iu,
  caseOpen:
    /\b(?:case|ticket|request)\s*(?:#|id:?|number:?)\s*([A-Z0-9][A-Z0-9-]{3,})/iu,
  eta: /\b(?:arriving in|in about|eta:?|estimated arrival:?)\s*(\d{1,3})\s*min/iu,
  closed:
    /\b(?:closed now|currently closed|not accepting orders|opens (?:at|tomorrow))\b/iu,
  soldOut:
    /\b(?:sold out|out of stock|unavailable today|currently unavailable)\b/iu,
  outOfRange:
    /\b(?:(?:doesn'?t|does not|don'?t|do not) deliver (?:to|there)|outside (?:the )?delivery (?:area|range)|too far|not serviceable|unserviceable)\b/iu,
  paymentFailed:
    /\b(?:card was declined|payment (?:failed|declined|was declined|unsuccessful)|couldn'?t process (?:your )?payment)\b/iu,
});

function profile(input: {
  readonly id: string;
  readonly name: string;
  readonly sites: readonly string[];
  readonly countries: readonly string[];
  readonly currency: string;
  readonly money: string;
  readonly labels: FoodSiteLabels;
  readonly prices: PriceWords;
  readonly orderId: RegExp;
  readonly placed: RegExp;
  readonly paths: FoodSiteProfile["paths"];
  readonly states?: readonly (readonly [RegExp, ProviderOrderState])[];
}): FoodSiteProfile {
  return { ...shared, ...input, states: statesOf(input.states) };
}

/** Every food site profile, built per call so nothing is shared between runs. */
export function foodSiteProfiles(): readonly FoodSiteProfile[] {
  return [
    profile({
      id: "doordash",
      name: "DoorDash",
      sites: ["doordash.com"],
      countries: ["US", "AU", "CA", "NZ"],
      currency: "USD",
      money: "$",
      labels: {
        add: (item) => `Add ${item} to cart`,
        cart: "Open cart",
        checkout: "Checkout",
        address: "Delivery address",
        place: "Place Order",
        cancel: "Cancel order",
        confirmCancel: "Cancel Order",
        help: "Get help",
        missingItem: "Missing items",
        wrongItem: "Incorrect items",
        late: "Order is late",
        submitIssue: "Submit",
      },
      prices: usPrices,
      orderId: /\border (?:#|number:?\s*)([A-Za-z0-9-]{4,})/iu,
      placed:
        /\b(?:order (?:placed|received|confirmed)|thanks for your order)\b/iu,
      paths: {
        store: (id) => `/store/${encodeURIComponent(id)}/`,
        order: (id) => `/orders/${encodeURIComponent(id)}`,
        orders: "/orders",
      },
      states: [
        [
          /\bdasher is (?:on the way to|heading to) the (?:store|restaurant)\b/iu,
          "driver_assigned",
        ],
      ],
    }),
    profile({
      id: "ubereats",
      name: "Uber Eats",
      sites: ["ubereats.com"],
      countries: ["US", "AU", "CA", "GB", "NZ"],
      currency: "USD",
      money: "$",
      labels: {
        add: (item) => `Add ${item}`,
        cart: "Cart",
        checkout: "Go to checkout",
        address: "Delivery address",
        place: "Place order",
        cancel: "Cancel order",
        confirmCancel: "Yes, cancel order",
        help: "Help with order",
        missingItem: "Missing item",
        wrongItem: "Wrong item",
        late: "My order is late",
        submitIssue: "Submit",
      },
      prices: usPrices,
      orderId: /\border (?:#|id:?\s*)([A-Za-z0-9-]{4,})/iu,
      placed:
        /\b(?:order (?:placed|received|confirmed)|preparing your order|your order is in)\b/iu,
      paths: {
        store: (id) =>
          `/store/${id.split("/").map(encodeURIComponent).join("/")}`,
        order: (id) => `/orders/${encodeURIComponent(id)}`,
        orders: "/orders",
      },
    }),
    profile({
      id: "grubhub",
      name: "Grubhub",
      sites: ["grubhub.com"],
      countries: ["US"],
      currency: "USD",
      money: "$",
      labels: {
        add: (item) => `Add ${item} to bag`,
        cart: "View bag",
        checkout: "Proceed to checkout",
        address: "Delivery address",
        place: "Place your order",
        cancel: "Cancel order",
        confirmCancel: "Yes, cancel",
        help: "Get help with this order",
        missingItem: "Missing items",
        wrongItem: "Wrong items",
        late: "Late order",
        submitIssue: "Submit",
      },
      prices: usPrices,
      orderId: /\border (?:#|number:?\s*)([A-Za-z0-9-]{4,})/iu,
      placed:
        /\b(?:order (?:placed|received|confirmed)|thanks for ordering)\b/iu,
      paths: {
        store: (id) =>
          `/restaurant/${id.split("/").map(encodeURIComponent).join("/")}`,
        order: (id) => `/account/history/${encodeURIComponent(id)}`,
        orders: "/account/history",
      },
    }),
    profile({
      id: "zomato",
      name: "Zomato",
      sites: ["zomato.com"],
      countries: ["IN"],
      currency: "INR",
      money: "₹",
      labels: {
        add: (item) => `Add ${item}`,
        cart: "View cart",
        checkout: "Proceed to checkout",
        address: "Delivery address",
        place: "Place Order",
        cancel: "Cancel order",
        confirmCancel: "Yes, cancel order",
        help: "Get help",
        missingItem: "Items missing",
        wrongItem: "Wrong items",
        late: "Order delayed",
        submitIssue: "Submit",
      },
      prices: inPrices,
      orderId: /\border (?:#|id:?\s*)([A-Za-z0-9-]{4,})/iu,
      placed: /\b(?:order (?:placed|confirmed)|your order is confirmed)\b/iu,
      paths: {
        store: (id) =>
          `/${id.split("/").map(encodeURIComponent).join("/")}/order`,
        order: (id) => `/order-tracking/${encodeURIComponent(id)}`,
        orders: "/users/orders",
      },
    }),
    profile({
      id: "swiggy",
      name: "Swiggy",
      sites: ["swiggy.com"],
      countries: ["IN"],
      currency: "INR",
      money: "₹",
      labels: {
        add: (item) => `Add ${item}`,
        cart: "View Cart",
        checkout: "Checkout",
        address: "Delivery address",
        place: "Place Order",
        cancel: "Cancel order",
        confirmCancel: "Yes, cancel",
        help: "Help",
        missingItem: "Items are missing",
        wrongItem: "Received wrong items",
        late: "Order is delayed",
        submitIssue: "Submit",
      },
      prices: inPrices,
      orderId: /\border (?:#|id:?\s*)([A-Za-z0-9-]{4,})/iu,
      placed: /\b(?:order (?:placed|confirmed)|your order is confirmed)\b/iu,
      paths: {
        store: (id) => `/restaurants/${encodeURIComponent(id)}`,
        order: (id) => `/order/${encodeURIComponent(id)}`,
        orders: "/my-account/orders",
      },
    }),
    profile({
      id: "magicpin",
      name: "magicpin",
      sites: ["magicpin.in"],
      countries: ["IN"],
      currency: "INR",
      money: "₹",
      labels: {
        add: (item) => `Add ${item}`,
        cart: "View cart",
        checkout: "Proceed to pay",
        address: "Delivery address",
        place: "Place order",
        cancel: "Cancel order",
        confirmCancel: "Yes, cancel",
        help: "Need help",
        missingItem: "Missing items",
        wrongItem: "Wrong items",
        late: "Order is late",
        submitIssue: "Submit",
      },
      prices: inPrices,
      orderId: /\border (?:#|id:?\s*)([A-Za-z0-9-]{4,})/iu,
      placed: /\b(?:order (?:placed|confirmed)|your order is confirmed)\b/iu,
      paths: {
        store: (id) => `/${id.split("/").map(encodeURIComponent).join("/")}/`,
        order: (id) => `/orders/${encodeURIComponent(id)}`,
        orders: "/orders",
      },
    }),
  ];
}

export type FoodSiteId =
  | "doordash"
  | "ubereats"
  | "grubhub"
  | "zomato"
  | "swiggy"
  | "magicpin";

/** A profile with the market's currency: DoorDash and Uber Eats in Australia charge in AUD. */
export function foodSiteFor(
  id: FoodSiteId,
  country: string
): FoodSiteProfile | undefined {
  const base = foodSiteProfiles().find((one) => one.id === id);
  if (!base?.countries.includes(country)) return undefined;
  if (country === "AU") return { ...base, currency: "AUD", money: "A$" };
  return base;
}
