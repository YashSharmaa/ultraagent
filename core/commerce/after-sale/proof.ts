/**
 * What proves a follow-up done (round 2b, builder PU, decision PUX9). Nothing is called tracked,
 * cancelled, returned or refunded on our own say: each needs the store's or the courier's own
 * word for this order. A request a seller still has to accept is `requested`, never done. A page
 * proves something only on the store's own site, naming this order, in words that say it is done
 * and none that say it failed. Positive proof or nothing (the founders' rule). Pure.
 */
import type { RefundResult } from "../../ports/mandate-payments";
import type { ParcelReading } from "../../ports/parcels";
import type {
  RefundReading,
  StoreActionResult,
} from "../../ports/store-orders";
import type { OrderRecord } from "./follow-ups";
import type { OrderMailFacts } from "./order-mail";
import {
  afterSaleCountries,
  belongsTo,
  sameStatusHost,
  sameStore,
  storeById,
} from "./stores";

export type FollowUpAction = "track" | "cancel" | "return" | "refund";

export type Evidence =
  | { readonly kind: "parcel"; readonly reading: ParcelReading }
  | { readonly kind: "store_api"; readonly result: StoreActionResult }
  | { readonly kind: "refund_api"; readonly reading: RefundReading }
  | { readonly kind: "mail"; readonly facts: OrderMailFacts }
  | { readonly kind: "page"; readonly url: string; readonly text: string }
  /**
   * A refund on our own rail, for a purchase made through us (PU-12, decision AST7): the rail's
   * own refund id, settled. A pending or failed one proves nothing.
   */
  | { readonly kind: "rail_refund"; readonly result: RefundResult };

export type ProofVerdict =
  | { readonly proven: "done"; readonly proof: string }
  | { readonly proven: "requested"; readonly proof: string }
  | { readonly proven: "no"; readonly why: string };

const doneWords: Readonly<Record<Exclude<FollowUpAction, "track">, RegExp>> = {
  cancel:
    /\b(?:(?:has been|was|is|been) cancell?ed|cancell?ation (?:is )?(?:confirmed|complete|successful|processed)|cancell?ed successfully)\b/iu,
  return:
    /\b(?:return (?:request )?(?:has been |was |is )?(?:created|started|submitted|approved|accepted|confirmed|initiated)|your return label|drop[- ]off code|pickup (?:is )?scheduled)\b/iu,
  refund:
    /\b(?:refund (?:has been |was )?(?:issued|processed|completed|credited)|(?:has been|was) refunded)\b/iu,
};

const requestedWords =
  /\b(?:cancell?ation (?:request )?(?:sent|submitted|requested)|request (?:has been )?sent to the seller|waiting for the seller)\b/iu;

const failedWords =
  /\b(?:could ?n[o']t|unable to|not able to|something went wrong|try again|error|declined|not eligible|no longer eligible|failed)\b/iu;

/** Whether a page is the store's own, for this order, as the store answers on it. */
function onStoresOwnSite(order: OrderRecord, url: string) {
  const store = storeById(order.store);
  if (!store) return false;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  if (store.id === "shopify") {
    if (!order.statusPage) return false;
    return belongsTo(
      host,
      new URL(order.statusPage).hostname.replace(/^www\./u, "")
    );
  }
  return afterSaleCountries.some((country) => {
    const site = store.sites[country];
    return site !== undefined && belongsTo(host, site);
  });
}

const sameOrder = (order: OrderRecord, facts: OrderMailFacts) =>
  sameStore(order.store, facts.store) &&
  facts.orderId === order.orderId &&
  sameStatusHost(order.statusPage, facts.statusPage);

/** Whether this evidence proves this follow-up on this order. */
export function proves(
  action: FollowUpAction,
  order: OrderRecord,
  evidence: Evidence
): ProofVerdict {
  switch (evidence.kind) {
    case "parcel": {
      const { reading } = evidence;
      if (action !== "track")
        return {
          proven: "no",
          why: "a parcel reading proves only where it is",
        };
      if (reading.trackingNumber !== order.trackingNumber) {
        return { proven: "no", why: "another parcel" };
      }
      if (reading.stage === "unknown" && reading.events.length === 0) {
        return { proven: "no", why: "the courier has nothing on it yet" };
      }
      return {
        proven: "done",
        proof: `${reading.source}: ${reading.stage}${reading.events[0]?.at ? ` at ${reading.events[0].at}` : ""}`,
      };
    }
    case "store_api": {
      const { result } = evidence;
      if (action !== "cancel" && action !== "return") {
        return {
          proven: "no",
          why: "a store answer proves a cancel or a return",
        };
      }
      if (result.storeRef === undefined || result.storeRef.trim() === "") {
        return { proven: "no", why: "the store gave no id for it" };
      }
      if (result.state === "refused") {
        return {
          proven: "no",
          why: `the store said no${result.says ? `: ${result.says.slice(0, 160)}` : ""}`,
        };
      }
      // A return is started once the store gives its id; a cancel is done only when it says so.
      if (action === "return" || result.state === "done") {
        return { proven: "done", proof: `store id ${result.storeRef}` };
      }
      return {
        proven: "requested",
        proof: `request ${result.storeRef}, waiting for the seller`,
      };
    }
    case "refund_api": {
      const { reading } = evidence;
      if (action !== "refund")
        return { proven: "no", why: "a refund reading proves a refund" };
      if (reading.state === "issued" && reading.amount !== undefined) {
        return {
          proven: "done",
          proof:
            `refund ${reading.storeRef ?? ""} issued ${reading.issuedAt ?? ""}`
              .replace(/\s+/gu, " ")
              .trim(),
        };
      }
      return { proven: "no", why: `the refund is ${reading.state}` };
    }
    case "mail": {
      const { facts } = evidence;
      if (!sameOrder(order, facts))
        return { proven: "no", why: "a mail about another order" };
      const wanted: Readonly<Record<FollowUpAction, readonly string[]>> = {
        track: ["shipped", "out_for_delivery", "delivered"],
        cancel: ["cancelled"],
        return: ["return_started"],
        refund: ["refund_issued"],
      };
      if (!wanted[action].includes(facts.kind)) {
        return {
          proven: "no",
          why:
            facts.kind === "unknown"
              ? "the mail's kind is not settled"
              : `the mail says ${facts.kind}`,
        };
      }
      if (action === "refund" && facts.refundAmount === undefined) {
        return { proven: "no", why: "the refund mail names no amount" };
      }
      if (
        action === "track" &&
        facts.trackingNumber === undefined &&
        facts.kind === "shipped"
      ) {
        return { proven: "no", why: "shipped, with no tracking number" };
      }
      return { proven: "done", proof: `the store's own mail ${facts.mailId}` };
    }
    case "rail_refund": {
      const { result } = evidence;
      if (action !== "refund")
        return { proven: "no", why: "a rail refund proves a refund" };
      if (result.providerRefundId.trim() === "") {
        return { proven: "no", why: "the rail gave no id for it" };
      }
      if (result.status !== "succeeded") {
        return { proven: "no", why: `the rail's refund is ${result.status}` };
      }
      return {
        proven: "done",
        proof: `rail refund ${result.providerRefundId}`,
      };
    }
    case "page": {
      if (action === "track")
        return { proven: "no", why: "tracking is read from the courier" };
      if (!onStoresOwnSite(order, evidence.url)) {
        return { proven: "no", why: "not the store's own site" };
      }
      const text = evidence.text.slice(0, 20_000);
      if (!text.includes(order.orderId)) {
        return { proven: "no", why: "the page does not name this order" };
      }
      if (failedWords.test(text)) {
        return { proven: "no", why: "the page says it did not go through" };
      }
      if (action === "cancel" && requestedWords.test(text)) {
        return { proven: "requested", proof: `${evidence.url}: request sent` };
      }
      if (!doneWords[action].test(text)) {
        return { proven: "no", why: "the page does not say it is done" };
      }
      if (
        action === "return" &&
        !/\b(?:return (?:id|number|#)|RMA|label|drop[- ]off code|QR code|pickup)\b/iu.test(
          text
        )
      ) {
        return {
          proven: "no",
          why: "no return id, label or pickup on the page",
        };
      }
      return { proven: "done", proof: evidence.url };
    }
    default:
      return { proven: "no", why: "unknown evidence" };
  }
}
