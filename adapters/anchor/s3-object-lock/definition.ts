import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createS3ObjectLockAnchorPort } from "./port";

/**
 * A bucket with Object Lock in compliance mode, in a different cloud account from this
 * deployment, so that even a stolen root login here cannot delete a checkpoint. Every part of
 * that is a setting in an account the code cannot read, so it rests on an attestation. Tested
 * against a fake built from AWS's documentation, because no bucket exists: it has never met
 * the real service. What it stores is checkpoints' hashes and counts, and the list of deletions
 * that outlives a restore (decision RBA1): random ids, keyed hashes, codes and times.
 */
export const s3ObjectLockAnchorDefinition: AdapterFor<"anchor"> = defineAdapter(
  {
    probe: noFreeProbe.signed,
    requiredEnv: [
      "AUDIT_ANCHOR_S3_ENDPOINT",
      "AUDIT_ANCHOR_S3_BUCKET",
      "AUDIT_ANCHOR_S3_REGION",
      "AUDIT_ANCHOR_S3_ACCESS_KEY_ID",
      "AUDIT_ANCHOR_S3_SECRET_ACCESS_KEY",
    ],
    create: createS3ObjectLockAnchorPort,
    handling: {
      adapterId: "s3-object-lock",
      port: "anchor",
      vendor: {
        kind: "first-party",
        hostedIn: "operator-account",
        name: "The operator's own locked bucket",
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
        note: "Depends on the service behind the endpoint.",
      },
      humanAccess: {
        geo: "UNKNOWN",
        scope: "country",
        enforcement: "none",
        note: "Depends on the service behind the endpoint.",
      },
      training: { usesContentByDefault: false, disabledBy: "not-applicable" },
      requiredAttestations: [
        {
          id: "anchor-bucket-object-lock",
          check:
            "the bucket named by AUDIT_ANCHOR_S3_BUCKET: Object Lock on in compliance mode, in a cloud account separate from this deployment, in the cell's at-rest region, and the credentials here can write and read but not change its settings",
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
        lastReviewed: "2026-11-05",
      },
      namedExceptions: [],
      features: {},
      evidence: [],
      reviewBy: "2027-02-03",
    },
  }
);
