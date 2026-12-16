import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createVendorStubPort } from "./port";

/** Stands where a certified vendor will. It has no vendor yet, and it establishes nothing. */
export const ageVendorStubDefinition: AdapterFor<"age"> = defineAdapter({
  ageMethod: "verify",
  create: createVendorStubPort,
  handling: {
    adapterId: "age-vendor-stub",
    port: "age",
    vendor: {
      kind: "first-party",
      name: "This deployment",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    atRest: {
      geo: "NONE",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "It reads nothing and keeps nothing.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    humanAccess: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: 0,
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-05",
    },
    namedExceptions: [],
    features: {},
    evidence: [],
    reviewBy: "2027-02-03",
  },
});
