import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createShopifyCartPort } from "./port";

/**
 * A Shopify cart permalink to the store's own checkout, paid on the person's own phone. Nothing is
 * sent from here.
 */
export const shopifyCartDefinition: AdapterFor<"payments"> = defineAdapter({
  create: createShopifyCartPort,
  paymentMode: "handoff",
  handling: {
    adapterId: "shopify-cart",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "Shopify",
      legalEntity: "Shopify Inc.",
      parentJurisdiction: "CA",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Nothing is sent from here. The person's own phone opens the link.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: { usesContentByDefault: "unknown", disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "unknown",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-06",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "A cart permalink of the form /cart/{variant_id}:{quantity} opens checkout with that cart",
        url: "https://help.shopify.com/en/manual/products/details/cart-permalink",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
