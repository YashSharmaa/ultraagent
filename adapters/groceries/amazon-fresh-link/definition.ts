import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { createAmazonFreshLinkPort } from "./port";

/**
 * Amazon Fresh (US). Amazon offers no ordering API to outside agents, and its Conditions of Use bar robots and data gathering, so this face opens Amazon Fresh search or the order's page and sends nothing; a browser recipe for the person's own account stays off unless its terms are found to allow it.
 */
export function amazonFreshLinkDefinition(): GroceryAdapterDefinition {
  return defineGroceryAdapter({
    route: "link",
    requiredEnv: [],
    create: createAmazonFreshLinkPort,
    handling: {
      adapterId: "amazon-fresh-link",
      vendor: {
        kind: "third-party",
        name: "Amazon Fresh",
        legalEntity: "Amazon.com, Inc.",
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
          note: "Nothing leaves from here. A link carries what it names to the store when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["US"],
        source: "Where Amazon Fresh delivers groceries, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Amazon search takes the words in k and the Amazon Fresh department as i=amazonfresh",
          url: "https://www.amazon.com/s?k=milk&i=amazonfresh",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-14",
    },
  });
}
