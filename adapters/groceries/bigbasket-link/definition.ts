import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { createBigbasketLinkPort } from "./port";

/**
 * BigBasket (India, groceries and BB Now). No public ordering API for outside agents was found on 2026-11-14, so this face opens BigBasket search and sends nothing; the person's own account is the browser recipe's route.
 */
export function bigbasketLinkDefinition(): GroceryAdapterDefinition {
  return defineGroceryAdapter({
    route: "link",
    requiredEnv: [],
    create: createBigbasketLinkPort,
    handling: {
      adapterId: "bigbasket-link",
      vendor: {
        kind: "third-party",
        name: "BigBasket",
        legalEntity: "Supermarket Grocery Supplies Private Limited",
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
        allowedCountries: ["IN"],
        source: "Where BigBasket delivers groceries, by its own site",
      },
      features: {},
      evidence: [
        {
          claim: "BigBasket search takes the words in q",
          url: "https://www.bigbasket.com/ps/?q=milk",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-14",
    },
  });
}
