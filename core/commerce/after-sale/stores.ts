/**
 * The stores a purchase follow-up knows (round 2b, builder PU, decisions PUX1 and PUX4): where each
 * sells, which mail is its own, where its order and returns pages are, and what it usually allows.
 * A store's usual return window and fees are a hint and never what the person is told as fact: the
 * window and any fee they say yes to come from their own order mail or the store's own page for
 * that order, read before the yes, because a store's window differs by item (checked 2026-11-14:
 * Flipkart 2 to 10 days by category, Amazon India 7, 10 or 30 by item, Myntra by listing).
 *
 * Hosts are bare registrable names, as `siteOf` gives them, and paths are paths: an address is put
 * together only where it is used. Pure data and pure functions.
 */
import type { Money } from "../../ports/booking/offers";

export const afterSaleCountries = ["US", "AU", "IN"] as const;
export type AfterSaleCountry = (typeof afterSaleCountries)[number];

/** The words the store's own pages use for each step, on the replica and in its recipes. */
export interface StoreLabels {
  /** The link or button that opens one order from the orders list, before its id. */
  readonly openOrder: string;
  readonly trackButton: string;
  readonly cancelButton: string;
  /** The final press that sends a cancel request. A commit. */
  readonly cancelConfirm: string;
  readonly returnButton: string;
  /** The final press that sends a return request. A commit. */
  readonly returnConfirm: string;
  readonly reasonField: string;
}

/** Whether a store's terms, as read, allow software acting in the person's own account. */
export type AutomationTerms =
  /**
   * Software acting in a buyer's own account waits for counsel's reading of the store's terms.
   * Amazon's bar robots and data gathering tools in words; the others are still to be read.
   */
  | "counsel_first"
  /** The store opens an interface for apps acting for a buyer. */
  | "api_for_buyers"
  /** Each store's own terms decide (a platform of many stores). */
  | "per_store";

export interface StoreProfile {
  readonly id: string;
  readonly name: string;
  readonly countries: readonly AfterSaleCountry[];
  /** Registrable sites, bare. The first is where its links go for the country it is listed in. */
  readonly sites: Readonly<Partial<Record<AfterSaleCountry, string>>>;
  /** Registrable domains its own order mail comes from. Anything else is not its mail. */
  readonly senders: readonly string[];
  /** Where its orders list is, a path. */
  readonly ordersPath: string;
  /** One order's own page, a path with the order id in it, where the store has one. */
  readonly orderPath?: ((orderId: string) => string) | undefined;
  /** Where a return starts for one order, a path, where the store has one. */
  readonly returnPath?: ((orderId: string) => string) | undefined;
  /** Its order ids, whole. A mail's id is taken only when it reads as one of these. */
  readonly orderId: RegExp;
  /** How the orders list labels one order: the link a recipe presses. */
  readonly orderLabel: (orderId: string) => string;
  readonly labels: StoreLabels;
  readonly cancel: {
    /** Until when the store lets a buyer cancel. */
    readonly until: "shipped" | "seller_accepts";
    /** A fee the store may take to cancel, in its own words, or none known. */
    readonly feeNote?: string | undefined;
  };
  readonly returns: {
    /** The usual window in days from delivery, or null where it has no one usual window. */
    readonly usualDays: number | null;
    /** True where the window differs by item, so only the order's own page or mail can say. */
    readonly differsByItem: boolean;
    /** What a return may cost, in the store's words as read. */
    readonly feeNote: string;
    /** A fee the store states as a flat amount on some items, where it does. */
    readonly knownFee?: Money | undefined;
  };
  readonly refund: {
    /** Business days the store says a refund takes once it has the item back, at most. */
    readonly usualBusinessDays: number;
  };
  /** Where the store's buyer protection or the law beyond it sits, for a refund that stalls. */
  readonly escalation: string;
  /** The routes it has, best first (the founders' route rule). */
  readonly routes: {
    /** The store's own interface for a buyer's order, by the adapter id that speaks it. */
    readonly api?: string | undefined;
    /** Our browser in the person's own account, with a recipe per flow. */
    readonly browser: boolean;
    /** A link to its own order page, for one tap. Every store has one. */
    readonly link: true;
  };
  readonly terms: AutomationTerms;
}

const commonLabels: StoreLabels = Object.freeze({
  openOrder: "View order",
  trackButton: "Track package",
  cancelButton: "Cancel items",
  cancelConfirm: "Request cancellation",
  returnButton: "Return items",
  returnConfirm: "Submit return",
  reasonField: "Reason",
});

const usEscalation =
  "the store's help team first, then a dispute with the card issuer (within 60 days of the statement, under the Fair Credit Billing Act)";
const auEscalation =
  "the store's help team first, then a chargeback with the card issuer, then the state's fair trading office (consumer guarantees under the Australian Consumer Law have no fixed end date)";
// e-Daakhil's filing has been e-Jagriti's since 1 January 2025 (esc-windows, ESW13).
const inEscalation =
  "the store's help team first, then the National Consumer Helpline (1915, or the NCH app), then a complaint on e-Jagriti";

export const stores: readonly StoreProfile[] = [
  {
    id: "amazon",
    name: "Amazon",
    countries: ["US", "AU", "IN"],
    sites: { US: "amazon.com", AU: "amazon.com.au", IN: "amazon.in" },
    senders: ["amazon.com", "amazon.com.au", "amazon.in"],
    ordersPath: "/your-orders/orders",
    orderPath: (id) =>
      `/gp/your-account/order-details?orderID=${encodeURIComponent(id)}`,
    returnPath: (id) => `/spr/returns/cart?orderId=${encodeURIComponent(id)}`,
    orderId: /^\d{3}-\d{7}-\d{7}$/u,
    orderLabel: (id) => `View order details ${id}`,
    labels: {
      ...commonLabels,
      returnButton: "Return or replace items",
      returnConfirm: "Confirm your return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 30,
      differsByItem: true,
      feeNote:
        "most items return free; some charge return postage or a restocking fee, which the returns page shows before it is sent. In India many items are replacement only, 7 or 10 days",
    },
    refund: { usualBusinessDays: 10 },
    escalation: "the store's A-to-z Guarantee, then the card issuer",
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "flipkart",
    name: "Flipkart",
    countries: ["IN"],
    sites: { IN: "flipkart.com" },
    senders: ["flipkart.com"],
    ordersPath: "/account/orders",
    orderPath: (id) => `/rv/orderDetails?order_id=${encodeURIComponent(id)}`,
    orderId: /^OD\d{15,21}$/u,
    orderLabel: (id) => `Order ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel",
      cancelConfirm: "Confirm cancellation",
      returnButton: "Return",
      returnConfirm: "Confirm return",
    },
    cancel: {
      until: "shipped",
      feeNote:
        "Flipkart may take a cancellation fee on some orders, no more than what it bears, shown on the cancel page",
    },
    returns: {
      usualDays: 7,
      differsByItem: true,
      feeNote:
        "the window runs 2 to 10 days by category and some items take no returns; the order page decides",
    },
    refund: { usualBusinessDays: 7 },
    escalation: inEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "myntra",
    name: "Myntra",
    countries: ["IN"],
    sites: { IN: "myntra.com" },
    senders: ["myntra.com"],
    ordersPath: "/my/orders",
    orderId: /^\d{7}-\d{7}-\d{7}$/u,
    orderLabel: (id) => `Order ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel",
      cancelConfirm: "Confirm cancellation",
      returnButton: "Return",
      returnConfirm: "Confirm return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 14,
      differsByItem: true,
      feeNote:
        "14 days is usual and some listings take 10 or none; a convenience fee applies to some accounts with many returns",
    },
    refund: { usualBusinessDays: 7 },
    escalation: inEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "meesho",
    name: "Meesho",
    countries: ["IN"],
    sites: { IN: "meesho.com" },
    senders: ["meesho.com"],
    ordersPath: "/my-orders",
    orderId: /^\d{9,20}(?:_\d{1,3})?$/u,
    orderLabel: (id) => `Order ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel order",
      cancelConfirm: "Confirm cancellation",
      returnButton: "Return / Exchange",
      returnConfirm: "Confirm return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 7,
      differsByItem: true,
      feeNote: "Meesho states 7 days from delivery and no fee to the buyer",
    },
    refund: { usualBusinessDays: 7 },
    escalation: inEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "walmart",
    name: "Walmart",
    countries: ["US"],
    sites: { US: "walmart.com" },
    senders: ["walmart.com"],
    ordersPath: "/orders",
    orderPath: (id) => `/orders/${encodeURIComponent(id)}`,
    orderId: /^\d{7}-\d{8}$|^\d{13,15}$/u,
    orderLabel: (id) => `View details ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel items",
      cancelConfirm: "Cancel selected items",
      returnButton: "Start a return",
      returnConfirm: "Submit return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 90,
      differsByItem: true,
      feeNote:
        "90 days for most items and 30 for some electronics, usually free; the order page decides",
    },
    refund: { usualBusinessDays: 10 },
    escalation: usEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "target",
    name: "Target",
    countries: ["US"],
    sites: { US: "target.com" },
    senders: ["target.com"],
    ordersPath: "/orders",
    orderPath: (id) => `/orders/${encodeURIComponent(id)}`,
    orderId: /^\d{12,16}$/u,
    orderLabel: (id) => `View order ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel order",
      cancelConfirm: "Cancel items",
      returnButton: "Start a return",
      returnConfirm: "Submit return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 90,
      differsByItem: true,
      feeNote:
        "90 days for most items, 30 for some electronics, a year for Target's own brands, usually free",
    },
    refund: { usualBusinessDays: 10 },
    escalation: usEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "bestbuy",
    name: "Best Buy",
    countries: ["US"],
    sites: { US: "bestbuy.com" },
    senders: ["bestbuy.com"],
    ordersPath: "/profile/ss/orders",
    orderPath: (id) =>
      `/profile/ss/orders/order-details/${encodeURIComponent(id)}/view`,
    orderId: /^BBY01-\d{9,12}$/u,
    orderLabel: (id) => `View details ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel item",
      cancelConfirm: "Cancel item",
      returnButton: "Return or exchange",
      returnConfirm: "Submit return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 15,
      differsByItem: true,
      feeNote:
        "15 days (60 for paid members); a $45 restocking fee on activatable phones and 15% on some opened items such as drones, cameras and projectors, where state law allows",
      knownFee: { amountMinor: 4500, currency: "USD" },
    },
    refund: { usualBusinessDays: 10 },
    escalation: usEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "ebay",
    name: "eBay",
    countries: ["US", "AU"],
    sites: { US: "ebay.com", AU: "ebay.com.au" },
    senders: ["ebay.com", "ebay.com.au"],
    ordersPath: "/mye/myebay/purchase",
    orderPath: (id) =>
      `/vod/FetchOrderDetails?orderId=${encodeURIComponent(id)}`,
    orderId: /^\d{2}-\d{5}-\d{5}$/u,
    orderLabel: (id) => `View order details ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel this order",
      cancelConfirm: "Submit cancellation request",
      returnButton: "Return this item",
      returnConfirm: "Send return request",
    },
    cancel: { until: "seller_accepts" },
    returns: {
      usualDays: 30,
      differsByItem: true,
      feeNote:
        "each seller sets none, 30 or 60 days and who pays return postage; eBay's Money Back Guarantee covers an item not as described",
    },
    refund: { usualBusinessDays: 5 },
    escalation:
      "eBay's Money Back Guarantee (ask eBay to step in), then the card issuer",
    routes: { api: "ebay-post-order", browser: true, link: true },
    terms: "api_for_buyers",
  },
  {
    id: "jbhifi",
    name: "JB Hi-Fi",
    countries: ["AU"],
    sites: { AU: "jbhifi.com.au" },
    senders: ["jbhifi.com.au"],
    ordersPath: "/account",
    orderId: /^(?=[A-Z]*\d)[A-Z0-9]{6,14}$/u,
    orderLabel: (id) => `Order ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel order",
      cancelConfirm: "Confirm cancellation",
      returnButton: "Request a return",
      returnConfirm: "Submit return request",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: null,
      differsByItem: true,
      feeNote:
        "change of mind is at the store's discretion; a faulty item is covered by the consumer guarantees, with no fixed window",
    },
    refund: { usualBusinessDays: 10 },
    escalation: auEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "kmart-au",
    name: "Kmart",
    countries: ["AU"],
    sites: { AU: "kmart.com.au" },
    senders: ["kmart.com.au"],
    ordersPath: "/my-account/orders",
    orderId: /^(?=[A-Z]*\d)[A-Z0-9]{8,14}$/u,
    orderLabel: (id) => `Order ${id}`,
    labels: {
      ...commonLabels,
      cancelButton: "Cancel order",
      cancelConfirm: "Confirm cancellation",
      returnButton: "Return items",
      returnConfirm: "Submit return",
    },
    cancel: { until: "shipped" },
    returns: {
      usualDays: 30,
      differsByItem: true,
      feeNote:
        "change of mind within the store's stated days with proof of purchase, free in store; faults under the consumer guarantees",
    },
    refund: { usualBusinessDays: 10 },
    escalation: auEscalation,
    routes: { browser: true, link: true },
    terms: "counsel_first",
  },
  {
    id: "shopify",
    name: "A Shopify store",
    countries: ["US", "AU", "IN"],
    // Each store answers on its own domain, taken from its order status link (`shopifyStatusPage`).
    sites: {},
    senders: [],
    ordersPath: "/account",
    orderId: /^#?(?=[A-Z-]*\d)[A-Z0-9-]{3,20}$/u,
    orderLabel: (id) => `Order ${id}`,
    labels: {
      ...commonLabels,
      trackButton: "Track shipment",
      cancelButton: "Contact store",
      cancelConfirm: "Send message",
      returnButton: "Start a return",
      returnConfirm: "Request return",
    },
    cancel: { until: "seller_accepts" },
    returns: {
      usualDays: null,
      differsByItem: true,
      feeNote: "each store sets its own return window and fees",
    },
    refund: { usualBusinessDays: 10 },
    escalation:
      "the store first, then the card issuer or the payment's own dispute",
    routes: { browser: true, link: true },
    terms: "per_store",
  },
];

/** One Shopify shop's key: its status page's host, lower-case, with no `www.`. */
const shopKey =
  /^shopify:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

/**
 * The store a kept order's key names: a store's own id, or `shopify:<host>` for one Shopify shop,
 * which is the Shopify profile (cold audit 103, A2D6). A key whose host is not a host names none.
 */
export function storeById(id: string) {
  const own = shopKey.test(id) ? "shopify" : id;
  return stores.find((store) => store.id === own);
}

/**
 * The key a Shopify order is kept under: one per shop, by its status page's host. Every shop numbers
 * its orders from #1001, so under one key two shops' orders were one record (cold audit 103).
 */
export function shopifyStoreKey(host: string) {
  return `shopify:${bare(host)}`;
}

/**
 * Whether a fact's store is the order's: the same key, or an order kept as "shopify" before keys
 * named the shop, which takes a `shopify:<host>` fact only where the two status hosts agree
 * (`sameStatusHost`, checked beside this wherever a fact is folded or proves).
 */
export function sameStore(held: string, said: string) {
  return held === said || (held === "shopify" && shopKey.test(said));
}

/** Lower-case, bare, with no `www.`. */
const bare = (host: string) => host.toLowerCase().replace(/^www\./u, "");

/** Whether `host` is `domain` or one of its own subdomains. A lookalike is neither. */
export function belongsTo(host: string, domain: string) {
  const name = bare(host);
  return name === domain || name.endsWith(`.${domain}`);
}

/** The store whose own mail this sender's domain is, and none for anybody else. */
export function storeOfSender(senderDomain: string) {
  return stores.find((store) =>
    store.senders.some((domain) => belongsTo(senderDomain, domain))
  );
}

/**
 * Whether a fact's status page is on the host the order's own is on. Every Shopify shop numbers its
 * orders from #1001, and an order kept as "shopify" before keys named the shop holds any of them, so
 * a mail from another shop's status host about its own #1001 is not this order's (cold audit 103).
 * Either side with no page says nothing either way.
 */
export function sameStatusHost(
  held: string | undefined,
  said: string | undefined
) {
  if (held === undefined || said === undefined) return true;
  return statusHostOf(held) === statusHostOf(said);
}

const statusHostOf = (page: string) =>
  URL.canParse(page) ? new URL(page).host.toLowerCase() : undefined;

/** The store's own address for an order in a country: its order page, or its orders list. */
export function orderPageOf(
  store: StoreProfile,
  country: AfterSaleCountry,
  orderId: string,
  origin?: string
) {
  const page = statusPageLink(store, origin);
  if (page !== undefined) return page;
  const base = origin ?? siteAddress(store, country);
  if (!base) return undefined;
  return new URL(store.orderPath?.(orderId) ?? store.ordersPath, base).href;
}

/**
 * A status page given in full, for a store with no order or return path of its own (Shopify's
 * tokened order page), is the link itself: resolving the orders list against it lands on the
 * shop's sign-in and drops the token that opens the order (cold audit 285).
 */
function statusPageLink(store: StoreProfile, origin: string | undefined) {
  return origin !== undefined &&
    store.orderPath === undefined &&
    store.returnPath === undefined &&
    URL.canParse(origin) &&
    new URL(origin).pathname !== "/"
    ? origin
    : undefined;
}

/** Where a return starts for an order, or its order page where the store has no returns page. */
export function returnPageOf(
  store: StoreProfile,
  country: AfterSaleCountry,
  orderId: string,
  origin?: string
) {
  const page = statusPageLink(store, origin);
  if (page !== undefined) return page;
  const base = origin ?? siteAddress(store, country);
  if (!base) return undefined;
  const path = store.returnPath?.(orderId) ?? store.orderPath?.(orderId);
  return new URL(path ?? store.ordersPath, base).href;
}

/** The store's own origin in a country, put together here and nowhere earlier. */
export function siteAddress(store: StoreProfile, country: AfterSaleCountry) {
  const site = store.sites[country];
  return site === undefined ? undefined : originOfSite(site);
}

/** A bare site's own origin, as its links use it. */
export function originOfSite(site: string) {
  const scheme = "https:";
  return `${scheme}//www.${site}`;
}

/**
 * A Shopify order status page, from its address alone: the store's own domain, with a shop id and
 * an order token in the path. The token lets the person see that one order without signing in,
 * so the address is kept as theirs, and is opened only on their own device or in their own run.
 */
export function shopifyStatusPage(address: string) {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  const match = /^\/(\d{4,20})\/orders\/([0-9a-f]{16,64})\/?$/u.exec(
    url.pathname
  );
  if (!match) return undefined;
  return { host: bare(url.hostname), origin: url.origin, href: url.href };
}
