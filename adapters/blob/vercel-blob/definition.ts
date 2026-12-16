import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

/**
 * The private Vercel Blob store older versions kept browser images in. Declared and not built:
 * the SDK takes no fetch, so it would step around the composition's egress path. Only erasure and
 * retention call Blob directly, to delete images left from those versions.
 */
export const vercelBlobDefinition: AdapterFor<"blob"> = plannedAdapter({
  requiredEnv: ["BLOB_READ_WRITE_TOKEN"],
  handling: {
    adapterId: "vercel-blob",
    port: "blob",
    vendor: {
      kind: "third-party",
      name: "Vercel",
      legalEntity: "Vercel Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Each store lives in one region chosen at creation, which this code cannot read.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "A store's region is fixed at creation. The CDN caches near users, so a private store's behaviour needs checking.",
    },
    metadata: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://vercel.com/legal/dpa",
      signed: false,
      transferMechanisms: [],
    },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [],
    features: {},
    evidence: [
      {
        claim: "Each store lives in one region, and that region is immutable",
        url: "https://vercel.com/docs/vercel-blob",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
