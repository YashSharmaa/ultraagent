import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createCheckoutHandoffPort } from "./port";

/**
 * The store's own checkout page, handed to the person to pay on their own phone. Nothing is sent
 * from here, and the store is whichever one they chose.
 */
export const checkoutHandoffDefinition: AdapterFor<"payments"> = defineAdapter({
  create: createCheckoutHandoffPort,
  paymentMode: "handoff",
  handling: {
    adapterId: "checkout-handoff",
    port: "payments",
    vendor: {
      kind: "third-party",
      name: "The store",
      legalEntity: "Whichever store the person chose",
      parentJurisdiction: "UNKNOWN",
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
          "Typing sensitive information into a form counts as transmission and needs confirmation",
        url: "https://developers.openai.com/api/docs/guides/tools-computer-use",
        sourceType: "FP",
        retrieved: "2026-11-06",
      },
    ],
    reviewBy: "2027-02-04",
  },
});
