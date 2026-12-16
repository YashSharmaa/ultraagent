import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * Jina Reader, the hosted fallback. Its region is unstated, so it runs only under
 * the public-web exception and is sent public URLs only.
 */
export const jinaDefinition: AdapterFor<"page-read"> = plannedAdapter({
  optionalEnv: ["JINA_API_KEY"],
  handling: {
    adapterId: "jina",
    port: "page-read",
    vendor: {
      kind: "third-party",
      name: "Jina",
      legalEntity: "Elastic",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Region is not stated.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "A 5-minute cache unless the DNT header is sent. Location is not stated.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: 1,
      zdr: {
        available: true,
        activeForUs: false,
        requiredParams: { DNT: "1" },
        carveOuts: [],
      },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "public-web",
        covers: ["processing", "atRest", "metadata"],
        note: "A public URL leaves for a vendor with no stated region.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "No training on API requests, 5-minute cache, DNT prevents caching or logging",
        url: "https://jina.ai/reader/",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
