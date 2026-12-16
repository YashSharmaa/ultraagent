import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createUbereatsFoodLinkPort } from "./port";

/**
 * Uber Eats in the US and Australia (where Menulog's customers were sent when it closed on 26 November 2025). Uber's own Eats connector only browses and sends checkout to the app, and the Marketplace APIs are for restaurants (read 2026-11-14), so the person's own account goes through the browser and this face opens Uber Eats on their phone.
 */
export function ubereatsFoodLinkDefinition(): OnDemandAdapterDefinition<"food"> {
  return defineOnDemandAdapter({
    family: "ubereats-link",
    vertical: "food",
    route: "link",
    requiredEnv: [],
    create: createUbereatsFoodLinkPort,
    handling: {
      adapterId: "ubereats-food-link",
      vendor: {
        kind: "third-party",
        name: "Uber Eats",
        legalEntity: "Uber Technologies, Inc.",
        parentJurisdiction: "US",
      },
      processing: {
        geo: "UNKNOWN",
        scope: "global",
        enforcement: "none",
        note: "Nothing is sent from here. A link carries what it names to Uber Eats when the person taps it.",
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
          note: "Nothing leaves from here. A link carries what it names to Uber Eats when the person taps it.",
        },
      ],
      policyGated: {
        allowedCountries: ["US", "AU"],
        source: "Where Uber Eats delivers food, by its own site",
      },
      features: {},
      evidence: [
        {
          claim:
            "Uber's own Uber Eats connector shows restaurants and menus only; checkout happens in the Uber Eats app",
          url: "https://agentman.ai/agentskills/connections/mcp-server/uber-eats",
          sourceType: "W",
          retrieved: "2026-11-14",
        },
        {
          claim:
            "Uber Eats' Marketplace APIs are for partners managing stores, menus and orders, with written approval",
          url: "https://developer.uber.com/docs/eats/introduction",
          sourceType: "FP",
          retrieved: "2026-11-14",
        },
      ],
      reviewBy: "2027-02-12",
    },
  });
}
