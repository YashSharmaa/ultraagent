import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSimulatorPort } from "./port";

/** A local stand-in for a messaging app. It never runs in production. */
export const simulatorDefinition: AdapterFor<"channel"> = defineAdapter({
  devOnly: true,
  probe: noFreeProbe.ownService,
  requiredEnv: ["SIMULATOR_WEBHOOK_SECRET"],
  // A stack rehearsal's harness, the one callback host besides loopback (decision HS6).
  optionalEnv: ["SIMULATOR_CALLBACK_HOST"],
  create: createSimulatorPort,
  handling: {
    adapterId: "simulator",
    port: "channel",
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
    atRest: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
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
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: 0,
      zdr: { available: true, activeForUs: true, carveOuts: [] },
      metadataDays: 0,
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [],
    features: { voiceReplies: {} },
    evidence: [],
    reviewBy: "2027-11-04",
  },
});
