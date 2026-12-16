import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOtlpTelemetryPort } from "./port";

/**
 * Whichever collector an operator points this at. Where that is and on what terms is a fact
 * about their account, which the code cannot see, so the claim rests on an attestation: until
 * someone has checked the collector and recorded it, no market with `requireNoTraining` can
 * use this, and it goes on the sub-processor list as the operator's choice. What it receives
 * has already been through the allow-list, and a market's policy is asked per market.
 */
export const otlpTelemetryDefinition: AdapterFor<"telemetry"> = defineAdapter({
  probe: noFreeProbe.ownService,
  requiredEnv: ["TELEMETRY_OTLP_ENDPOINT"],
  optionalEnv: ["TELEMETRY_OTLP_HEADERS"],
  create: createOtlpTelemetryPort,
  handling: {
    adapterId: "otlp",
    port: "telemetry",
    vendor: {
      kind: "first-party",
      hostedIn: "operator-account",
      name: "The operator's own collector",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "config-flag",
      note: "True only for a collector in the cell's region, which the attestation records.",
    },
    atRest: {
      geo: "CELL",
      scope: "country",
      enforcement: "config-flag",
      note: "True only for a collector in the cell's region, which the attestation records.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "config-flag" },
    tlsTermination: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Depends on what is behind the endpoint.",
    },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Depends on what is behind the endpoint.",
    },
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    requiredAttestations: [
      {
        id: "otlp-collector-reviewed",
        check:
          "the collector at TELEMETRY_OTLP_ENDPOINT: in the cell's at-rest region, on terms that bar using what it receives, listed as a sub-processor if a third party runs it",
        expected: "Yes",
      },
    ],
    retention: {
      defaultContentDays: "unknown",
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
