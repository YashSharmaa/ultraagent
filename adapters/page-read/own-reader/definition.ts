import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOwnReaderPort } from "./port";

/** Our own reader: plain HTTP from this deployment. No third party sees the URL. */
export const ownReaderDefinition: AdapterFor<"page-read"> = defineAdapter({
  create: createOwnReaderPort,
  handling: {
    adapterId: "own-reader",
    port: "page-read",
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
      note: "Pages are read in memory and not kept by the reader.",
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
    namedExceptions: [
      {
        id: "public-web",
        covers: [],
        note: "The site being read sees the request, wherever it is hosted.",
      },
    ],
    features: {},
    evidence: [],
    reviewBy: "2027-11-04",
  },
});
