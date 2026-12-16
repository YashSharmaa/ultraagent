import { defineOnDemandAdapter } from "@core/ports/booking/on-demand";
import type { OnDemandAdapterDefinition } from "@core/ports/booking/on-demand";
import { createSimulatedOrdersPort } from "./port";

/**
 * A made-up on-demand provider for the dev market only (ODC9): the whole order lifecycle runs in a
 * test against the replica in `tests/helpers/on-demand-replica.ts`, with no vendor. It is also the
 * shape a real partner API adapter copies: search, items, quote, place with an idempotency key,
 * track, cancel quote, cancel and issue, each mapped to the port's words.
 */
export function simulatedOrdersDefinition(): OnDemandAdapterDefinition<"food"> {
  return defineOnDemandAdapter({
    vertical: "food",
    route: "partner",
    devOnly: true,
    requiredEnv: [],
    create: createSimulatedOrdersPort,
    handling: {
      adapterId: "simulated-orders",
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
      atRest: { geo: "NONE", scope: "country", enforcement: "endpoint-bound" },
      metadata: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
      },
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
        zdr: { available: true, activeForUs: true, carveOuts: [] },
        metadataDays: 0,
      },
      dpa: { url: null, signed: false, transferMechanisms: [] },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-14",
      },
      namedExceptions: [],
      features: {},
      evidence: [],
      reviewBy: "2027-11-14",
    },
  });
}
