import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLocalFsBlobPort } from "./port";

/**
 * A folder on this machine, for development. Production refuses it on any market,
 * because replicas on other hosts could not reach it and a turn can run on any replica.
 */
export const localFsDefinition: AdapterFor<"blob"> = defineAdapter({
  devOnly: true,
  optionalEnv: ["BLOB_LOCAL_DIR"],
  create: createLocalFsBlobPort,
  handling: {
    adapterId: "local-fs",
    port: "blob",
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
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Files on this machine's disk, until the session that wrote them ends.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Nothing leaves this machine.",
    },
    humanAccess: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: 0,
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [],
    features: {},
    evidence: [],
    reviewBy: "2027-11-04",
  },
});
