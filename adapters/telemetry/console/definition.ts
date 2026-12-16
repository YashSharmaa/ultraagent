import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createConsoleTelemetryPort } from "./port";

/**
 * Spans and metrics printed where a developer can see them. Never in production, and off
 * unless asked for, because it is loud. `TELEMETRY_CONSOLE=1` turns it on.
 */
export const consoleTelemetryDefinition: AdapterFor<"telemetry"> =
  defineAdapter({
    devOnly: true,
    probe: noFreeProbe.local,
    requiredEnv: ["TELEMETRY_CONSOLE"],
    usableEnv: { TELEMETRY_CONSOLE: (value) => value === "1" },
    create: createConsoleTelemetryPort,
    handling: {
      adapterId: "console",
      port: "telemetry",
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
        geo: "NONE",
        scope: "country",
        enforcement: "endpoint-bound",
        note: "A terminal keeps what a terminal keeps.",
      },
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
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: 0,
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
