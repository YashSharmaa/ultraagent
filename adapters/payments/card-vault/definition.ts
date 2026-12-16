import { plannedAdapter } from "@core/ports/common";
import { vendorNotChosen } from "@core/control-plane/types";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * The slot for saved cards through a certified tokenising vendor, with no card data in our
 * systems. Off until a QSA has given a written view and a vendor is chosen (decision 21).
 */
export const cardVaultDefinition: AdapterFor<"payments"> = plannedAdapter({
  paymentMode: "stored_card",
  handling: {
    adapterId: "card-vault",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "A certified tokenising vendor",
      legalEntity: vendorNotChosen,
      parentJurisdiction: "UNKNOWN",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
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
        note: "What goes is a query with nothing of the person in it, or what they approved for this seller.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "A vault filling cards makes the operator a PCI service provider, and the code on the back may not be kept for future purchases",
        url: "https://www.pcisecuritystandards.org/faqs/1280/",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
