import { noFreeProbe, withProbe } from "@core/ports/common";
import { defineStoreOrdersAdapter } from "@core/ports/store-orders";
import type { StoreOrdersAdapterDefinition } from "@core/ports/store-orders";
import { createEbayPostOrderPort } from "./port";

/**
 * eBay's Post-Order API, acting for a buyer with their own eBay grant (decision PUX3). Sent: the
 * order's ids, a return reason and the person's own words for it, to the marketplace already
 * holding the order. Off until the founders hold a production keyset and each person connects eBay.
 */
export function ebayPostOrderDefinition(): StoreOrdersAdapterDefinition {
  return withProbe(
    defineStoreOrdersAdapter({
      requiredEnv: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"],
      optionalEnv: ["EBAY_ENVIRONMENT"],
      create: createEbayPostOrderPort,
      handling: {
        adapterId: "ebay-post-order",
        port: "store-orders",
        vendor: {
          kind: "third-party",
          name: "eBay",
          legalEntity: "eBay Inc.",
          parentJurisdiction: "US",
        },
        processing: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "eBay does not state a region for the Post-Order API.",
        },
        atRest: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
          note: "eBay keeps the order, the cancellation and the return as the marketplace of record.",
        },
        metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
        tlsTermination: {
          geo: "UNKNOWN",
          scope: "global",
          enforcement: "none",
        },
        humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
        training: {
          usesContentByDefault: "unknown",
          disabledBy: "not-applicable",
        },
        retention: {
          defaultContentDays: "unknown",
          zdr: { available: false, activeForUs: false, carveOuts: [] },
          metadataDays: "unknown",
        },
        dpa: { url: null, signed: false, transferMechanisms: [] },
        subProcessors: {
          listUrl: null,
          noticeDays: null,
          lastReviewed: "2026-11-14",
        },
        namedExceptions: [
          {
            id: "chosen-seller",
            covers: ["processing", "atRest", "metadata", "training"],
            note: "eBay is the marketplace the person bought on: it is sent only that order's ids and their reason, with their own grant.",
          },
        ],
        features: {},
        evidence: [
          {
            claim:
              "Post-Order call index: cancellation, return, case management",
            url: "https://developer.ebay.com/Devzone/post-order/index.html",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim:
              "A buyer's cancellation is approved or rejected by the seller",
            url: "https://developer.ebay.com/api-docs/user-guides/static/post-order-user-guide/post-order-resolutions.html",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
          {
            claim: "Release notes: calls removed on 2026-01-20 and 2026-03-16",
            url: "https://developer.ebay.com/devzone/post-order/ReleaseNotes.html",
            sourceType: "FP",
            retrieved: "2026-11-14",
          },
        ],
        reviewBy: "2027-02-12",
      },
    }),
    noFreeProbe.unconfirmed
  );
}
