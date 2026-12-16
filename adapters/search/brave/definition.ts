import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createBravePort } from "./port";

/**
 * Brave Search. Its location is unverified, so every location claim is UNKNOWN
 * and the adapter runs only where a market lists the public-web exception.
 * The no-training promise rests on terms of use: the DPA excludes query data.
 */
export const braveDefinition: AdapterFor<"search"> = defineAdapter({
  probe: noFreeProbe.metered,
  requiredEnv: ["BRAVE_SEARCH_API_KEY"],
  create: createBravePort,
  // $5 per thousand, from its pricing page on 2026-11-04.
  pricing: (usage) =>
    usage.calls === undefined ? undefined : usage.calls * 5000,
  handling: {
    adapterId: "brave",
    port: "search",
    vendor: {
      kind: "third-party",
      name: "Brave",
      legalEntity: "Brave Software Inc",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Runs on infrastructure Brave operates. Location is not stated.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Self-serve query logs last 90 days. Location is not stated.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: 90,
      zdr: {
        available: true,
        activeForUs: false,
        carveOuts: ["legal-obligations"],
      },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://trust.brave.app/resources",
      signed: false,
      transferMechanisms: [],
    },
    subProcessors: {
      listUrl: "https://trust.brave.app/resources",
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "public-web",
        covers: ["processing", "atRest", "metadata"],
        note: "A sanitized query leaves for a vendor with no stated location.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "90-day query logs, queries never shared or trained on, queries may be personal data",
        url: "https://api-dashboard.search.brave.com/documentation/resources/privacy-notice",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim: "Self-serve terms bar caching results beyond transient storage",
        url: "https://api-dashboard.search.brave.com/documentation/resources/terms-of-service",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
