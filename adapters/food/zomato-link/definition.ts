import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createZomatoFoodLinkPort } from "./port";

/**
 * Zomato in India. Zomato's own MCP server exists but its terms bar third-party apps for now (read 2026-11-14), so it is not wired; the person's own account goes through the browser, and this face opens Zomato on their phone. A partner agreement with Zomato would open the MCP route.
 */
export function zomatoFoodLinkDefinition(): OnDemandAdapterDefinition<"food"> {
  return defineOnDemandAdapter({
    family: "zomato-link",
    vertical: "food",
    route: "link",
    requiredEnv: [],
    create: createZomatoFoodLinkPort,
    handling: {
      adapterId: "zomato-food-link",
      vendor: {
        kind: "third-party",
        name: "Zomato",
        legalEntity: "Eternal Limited",
        parentJurisdiction: "IN",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. A link carries what it names to Zomato when the person taps it.",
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
          note: "Nothing leaves from here. A link carries what it names to Zomato when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["IN"],
        source: "Where Zomato delivers food, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Zomato's MCP server is for testing and personal use only; Zomato is not allowing third-party apps on it and asks integrations to contact it",
          url: "https://github.com/Zomato/mcp-server-manifest",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
}
