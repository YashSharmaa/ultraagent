import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createToastLinkPort } from "./port";

/**
 * Toast Local, Toast's own diner site and app, where places on Toast Tables take reservations.
 */
export const toastLinkDefinition: AdapterFor<"reservations"> = defineAdapter({
  create: createToastLinkPort,
  handling: {
    adapterId: "toast-link",
    port: "reservations",
    vendor: {
      kind: "third-party",
      name: "Toast",
      legalEntity: "Toast, Inc.",
      parentJurisdiction: "US",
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
      lastReviewed: "2026-11-14",
    },
    namedExceptions: [
      {
        id: "chosen-seller",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "Nothing leaves from here. A link carries what it names to the vendor when the person taps it.",
      },
    ],
    policyGated: {
      allowedCountries: ["US"],
      source: "Where Toast takes table bookings, by its own site or terms",
    },
    features: {},
    evidence: [
      {
        claim:
          "Guests book Toast Tables places through Toast Local, its app and its website at toast.app",
        url: "https://support.toasttab.com/en/article/Toast-Tables-The-Guest-Experience",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
      {
        claim: "Toast does not have a reservation API",
        url: "https://doc.toasttab.com/doc/cookbook/apiIntegrationChecklistReservation.html",
        sourceType: "FP",
        retrieved: "2026-11-14",
      },
    ],
    reviewBy: "2027-02-12",
  },
});
