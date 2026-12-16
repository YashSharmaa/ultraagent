import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createDbTelemetryPort } from "./port";

/**
 * This cell's own Postgres, and the default. No vendor sees any of it, and what it holds is
 * closed names, durations and keyed hashes, kept on the retention schedule in section 14.
 */
export const dbTelemetryDefinition: AdapterFor<"telemetry"> = defineAdapter({
  create: createDbTelemetryPort,
  handling: {
    adapterId: "db",
    port: "telemetry",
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
      note: "Spans 35 days, metric points 35 days (a clocked series' 3), minute rollups 3 days, hour rollups 35 days, day rollups 25 months merged up past 35 days, cost 13 months.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
    },
    // Declared as it is (OV24, C2): the founders read /ops from wherever they are, so it is not
    // bound to the cell, and /trust says so. Nothing stronger than the evidence.
    humanAccess: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Operators, wherever they are, through /ops and pnpm ctl; each read is on the ledger.",
    },
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: 35,
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: 35,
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
