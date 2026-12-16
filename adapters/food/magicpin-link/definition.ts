import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createMagicpinFoodLinkPort } from "./port";

/**
 * magicpin in India, whose food delivery runs on the ONDC network. It has no ordering API or MCP server for outside agents (read 2026-11-14), so the person's own account goes through the browser and this face opens magicpin on their phone. Its search page takes no query, so a search opens its restaurant list.
 */
export function magicpinFoodLinkDefinition(): OnDemandAdapterDefinition<"food"> {
  return defineOnDemandAdapter({
    family: "magicpin-link",
    vertical: "food",
    route: "link",
    requiredEnv: [],
    create: createMagicpinFoodLinkPort,
    handling: {
      adapterId: "magicpin-food-link",
      vendor: {
        kind: "third-party",
        name: "magicpin",
        legalEntity: "Samast Technologies Private Limited",
        parentJurisdiction: "IN",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. A link carries what it names to magicpin when the person taps it.",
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
          note: "Nothing leaves from here. A link carries what it names to magicpin when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["IN"],
        source: "Where magicpin delivers food, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "magicpin's public pages list restaurants by city, area and store id; no ordering API or MCP server for outside agents was found",
          url: "https://magicpin.in/",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
}
