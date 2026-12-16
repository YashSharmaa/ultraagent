import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSelfDeclarePort } from "./port";

/**
 * A question in the thread, with no vendor. It is off wherever a market asks for more than
 * this, and a market that does still takes its word that someone is a minor.
 */
export const selfDeclareDefinition: AdapterFor<"age"> = defineAdapter({
  ageMethod: "self_declare",
  create: createSelfDeclarePort,
  handling: {
    adapterId: "self-declare",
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
      note: "What someone answers is read and not kept. The result is kept, with its method and date.",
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
