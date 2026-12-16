import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLocalFileAnchorPort } from "./port";

/**
 * A folder on this machine, for development. It keeps the shape of the real thing, writing
 * each file once and read-only, and it proves nothing: anyone on the machine can change it.
 * Production refuses it.
 */
export const localFileAnchorDefinition: AdapterFor<"anchor"> = defineAdapter({
  devOnly: true,
  optionalEnv: ["AUDIT_ANCHOR_DIR"],
  create: createLocalFileAnchorPort,
  handling: {
    adapterId: "local-file",
    port: "anchor",
    vendor: {
      kind: "first-party",
      name: "This machine",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    atRest: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Checkpoints' hashes and counts, and the list of deletions: random ids, keyed hashes, codes and times, each kept 32 days. No number, name or words.",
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
      defaultContentDays: "until-deleted",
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
