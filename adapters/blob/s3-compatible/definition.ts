import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createS3BlobPort } from "./port";

/**
 * The operator's own bucket on any S3-compatible service. Where it sits is a setting in
 * an account the code cannot read, so the cell claim rests on an attestation: until
 * someone has checked the bucket and recorded it, no market with `requireNoTraining`
 * can use this. Which service it is, and what terms it runs on, belongs in that check.
 */
export const s3CompatibleDefinition: AdapterFor<"blob"> = defineAdapter({
  probe: noFreeProbe.signed,
  requiredEnv: [
    "BLOB_S3_ENDPOINT",
    "BLOB_S3_BUCKET",
    "BLOB_S3_REGION",
    "BLOB_S3_ACCESS_KEY_ID",
    "BLOB_S3_SECRET_ACCESS_KEY",
  ],
  create: createS3BlobPort,
  handling: {
    adapterId: "s3-compatible",
    port: "blob",
    vendor: {
      kind: "first-party",
      hostedIn: "operator-account",
      name: "The operator's own bucket",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "config-flag",
      note: "Bytes are only stored and read back here. True only for a bucket in the cell's region.",
    },
    atRest: {
      geo: "CELL",
      scope: "country",
      enforcement: "config-flag",
      note: "True only for a bucket in the cell's region, which the attestation records.",
    },
    metadata: { geo: "CELL", scope: "country", enforcement: "config-flag" },
    tlsTermination: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Depends on the service behind the endpoint. Shown, and gated only where a market lists TLS locations.",
    },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "country",
      enforcement: "none",
      note: "Depends on the service behind the endpoint.",
    },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    requiredAttestations: [
      {
        id: "blob-bucket-in-cell",
        check:
          "the bucket named by BLOB_S3_BUCKET: private, in the cell's at-rest region, with a lifecycle rule expiring objects within 7 days, on a service whose terms bar using stored content",
        expected: "Yes",
      },
    ],
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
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
    reviewBy: "2027-02-02",
  },
});
