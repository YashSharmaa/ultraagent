import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createGrubhubFoodLinkPort } from "./port";

/**
 * Grubhub in the US. Ordering from outside apps is by partnership only (read 2026-11-14), so the person's own account goes through the browser and this face opens Grubhub on their phone.
 */
export function grubhubFoodLinkDefinition(): OnDemandAdapterDefinition<"food"> {
  return defineOnDemandAdapter({
    family: "grubhub-link",
    vertical: "food",
    route: "link",
    requiredEnv: [],
    create: createGrubhubFoodLinkPort,
    handling: {
      adapterId: "grubhub-food-link",
      vendor: {
        kind: "third-party",
        name: "Grubhub",
        legalEntity: "Grubhub Holdings Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. A link carries what it names to Grubhub when the person taps it.",
      },
      atRest: {
        geo: "NONE",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent, so nothing is stored by the vendor through us.",
      },
      metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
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
          note: "Nothing leaves from here. A link carries what it names to Grubhub when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["US"],
        source: "Where Grubhub delivers food, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Grubhub ordering for outside apps is by partnership (Eater, Beli, Alexa+); its public API serves restaurants and point-of-sale vendors",
          url: "https://www.nrn.com/restaurant-delivery/diners-can-now-order-grubhub-on-eater-beli-and-more",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
}
