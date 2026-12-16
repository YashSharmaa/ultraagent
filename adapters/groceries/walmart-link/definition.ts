import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { createWalmartLinkPort } from "./port";

/**
 * Walmart (US groceries, pickup and delivery). No public ordering API for outside agents was found on 2026-11-14 (Walmart's Developer Portal is for marketplace sellers, its affiliate API for product links), so this face opens Walmart's own search, store or orders page and sends nothing; the person's own signed-in account is the browser recipe's route (`core/groceries/sites.ts`).
 */
export function walmartLinkDefinition(): GroceryAdapterDefinition {
  return defineGroceryAdapter({
    route: "link",
    requiredEnv: [],
    create: createWalmartLinkPort,
    handling: {
      adapterId: "walmart-link",
      vendor: {
        kind: "third-party",
        name: "Walmart",
        legalEntity: "Walmart Inc.",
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
        source: "Where Walmart delivers groceries, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Walmart's site search takes the words in q, and orders are listed at /orders",
          url: "https://www.walmart.com/search?q=milk",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-14",
    },
  });
}
