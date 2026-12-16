import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createUpiLinkPort } from "./port";

/**
 * A UPI payment link that opens the person's own UPI app, India only. Nothing is sent from here.
 */
export const upiLinkDefinition: AdapterFor<"payments"> = defineAdapter({
  create: createUpiLinkPort,
  paymentMode: "upi_link",
  handling: {
    adapterId: "upi-link",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "NPCI",
      legalEntity: "National Payments Corporation of India",
      parentJurisdiction: "IN",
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
    policyGated: {
      allowedCountries: ["IN"],
      source: "Where NPCI serves this, by its own terms or site",
    },
    features: {},
    evidence: [
      {
        claim:
          "UPI deep links carry pa, pn, am, cu, tn and tr, and the payer approves in their own app",
        url: "https://www.npci.org.in/what-we-do/upi/product-overview",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
