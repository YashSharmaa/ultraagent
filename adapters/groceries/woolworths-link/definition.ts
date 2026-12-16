import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { createWoolworthsLinkPort } from "./port";

/**
 * Woolworths (Australia). No public ordering API for outside agents was found on 2026-11-14 (its Olive assistant is its own), so this face opens Woolworths search or the person's orders and sends nothing; the person's own account is the browser recipe's route.
 */
export function woolworthsLinkDefinition(): GroceryAdapterDefinition {
  return defineGroceryAdapter({
    route: "link",
    requiredEnv: [],
    create: createWoolworthsLinkPort,
    handling: {
      adapterId: "woolworths-link",
      vendor: {
        kind: "third-party",
        name: "Woolworths",
        legalEntity: "Woolworths Group Limited",
        parentJurisdiction: "AU",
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
        allowedCountries: ["AU"],
        source: "Where Woolworths delivers groceries, by its own site",
      },
      features: {},
      evidence: [
        {
          claim: "Woolworths search takes the words in searchTerm",
          url: "https://www.woolworths.com.au/shop/search/products?searchTerm=milk",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-14",
    },
  });
}
