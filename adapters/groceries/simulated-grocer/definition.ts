import { defineGroceryAdapter } from "@core/ports/booking/groceries";
import type { GroceryAdapterDefinition } from "@core/ports/booking/groceries";
import { createSimulatedGrocerPort } from "./port";

/**
 * A made-up grocery provider for the dev market only (GRQ9): slots, substitutions and the whole
 * order lifecycle run in a test against `tests/helpers/grocery-replica.ts`, with no vendor.
 */
export function simulatedGrocerDefinition(): GroceryAdapterDefinition {
  return defineGroceryAdapter({
    route: "partner",
    devOnly: true,
    requiredEnv: [],
    create: createSimulatedGrocerPort,
    handling: {
      adapterId: "simulated-grocer",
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
