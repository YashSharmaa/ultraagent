import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLocalDocumentsPort } from "./port";

/**
 * PDF, Word, spreadsheet, slides, calendar and CSV files, made and read back in this process, and
 * a team's deck or Word file read for its theme part and logo (field round 2, TMK2). No vendor sees
 * any of it, and nothing is kept here: the bytes go back to the caller, which stores them as the
 * person's own data with its retention and erasure (a team kit in `brand_kits`).
 */
export const localDocumentsDefinition: AdapterFor<"document"> = defineAdapter({
  create: createLocalDocumentsPort,
  handling: {
    adapterId: "local-documents",
    port: "document",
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
      note: "A file exists in memory while it is made and read back, and is handed to the caller.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
    tlsTermination: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Nothing leaves this process.",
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
      lastReviewed: "2026-11-06",
    },
    namedExceptions: [],
    features: {},
    evidence: [],
    reviewBy: "2027-11-06",
  },
});
