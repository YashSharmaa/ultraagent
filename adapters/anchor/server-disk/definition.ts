import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createServerDiskAnchorPort } from "./port";

/**
 * Kept on this server, outside the database; no copy off the server (decision OPH28, the
 * founder's "no paid bucket use server" of 2026-11-30). Each checkpoint's signed copy is a file on
 * the host's own disk, in a folder of its own on a volume the database's container does not mount,
 * written once, read back and left read-only. So it shows a change to or a loss of the ledger
 * inside the database, and nothing more: it does not survive the loss of this server, and anyone
 * with root on it can change the folder and the database together. An Object Lock bucket in
 * another account (`s3-object-lock`, first in the chain) is the copy that holds against those, and
 * it serves the moment one is set up. Production takes this one only where the cell names its
 * folder (`AUDIT_ANCHOR_SERVER_DIR`, which `deploy/au-host/compose.tunnel.yaml` sets beside the
 * volume it mounts); development keeps `local-file`.
 */
export const serverDiskAnchorDefinition: AdapterFor<"anchor"> = defineAdapter({
  probe: {
    kind: "none",
    why: "Its one setting names a folder on this server's own disk, not a key any vendor could refuse; the store itself refuses a folder that is missing, open to all or not its own.",
  },
  requiredEnv: ["AUDIT_ANCHOR_SERVER_DIR"],
  create: createServerDiskAnchorPort,
  handling: {
    adapterId: "server-disk",
    port: "anchor",
    vendor: {
      kind: "first-party",
      hostedIn: "self",
      name: "This server's own disk",
      legalEntity: "Operator",
      parentJurisdiction: "Cell",
    },
    processing: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Written and read on this server alone. Nothing goes over a network.",
    },
    atRest: {
      geo: "CELL",
      scope: "country",
      enforcement: "endpoint-bound",
      note: "Kept on this server, outside the database; no copy off the server. It shows a change to or a loss of the ledger inside the database, not the loss of this server or a change by someone with root on it. Checkpoints' hashes and counts, and the list of deletions: random ids, keyed hashes, codes and times. No number, name or words.",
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
      note: "Whoever has root on this server.",
    },
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-30",
    },
    namedExceptions: [],
    features: {},
    evidence: [],
    reviewBy: "2027-02-28",
  },
});
