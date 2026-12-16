import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createAttioCrmPort } from "./port";

/**
 * A person's own Attio workspace, read on demand with their own grant: the people, companies and
 * deals a question needs, and a note, a task, a changed field or a new person only after their yes
 * to exactly that. Nothing read is kept here, and nothing is copied in bulk. Attio keeps the
 * records where the workspace's account chose; we choose nothing about that. Off unless a market
 * turns on `attioConnector` (decision IV1).
 *
 * Attio's records, attributes, notes and tasks endpoints and their scopes were read from
 * docs.attio.com on 2026-11-10. Two shapes were not on the pages read and are as the adapter sends
 * them until the founders' own Attio app runs (decision IV10): the `record_id` and record-reference
 * filters in `records/query`, and the query parameters of `GET /v2/notes` and `GET /v2/tasks`.
 */
export const attioCrmDefinition: AdapterFor<"crm"> = defineAdapter({
  // A grant to use comes only from Attio's own connection, so without its client there is none.
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["ATTIO_OAUTH_CLIENT_ID", "ATTIO_OAUTH_CLIENT_SECRET"],
  create: createAttioCrmPort,
  handling: {
    adapterId: "attio",
    port: "crm",
    vendor: {
      kind: "third-party",
      name: "Attio",
      legalEntity: "Attio Ltd",
      parentJurisdiction: "GB",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The records stay in the person's own Attio workspace. Nothing read is kept here.",
    },
    metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "not-applicable",
    },
    retention: {
      defaultContentDays: "until-deleted",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: { url: null, signed: false, transferMechanisms: [] },
    subProcessors: {
      listUrl: null,
      noticeDays: null,
      lastReviewed: "2026-11-10",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own workspace, and it stays where they keep it.",
      },
    ],
    features: { attioConnector: {} },
    evidence: [
      {
        claim:
          "POST /v2/objects/{object}/records/query takes filter, sorts, limit and offset, and answers records whose values are arrays keyed by attribute slug, with active_from, active_until and attribute_type",
        url: "https://docs.attio.com/rest-api/endpoint-reference/records/list-records",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
      {
        claim:
          "Reading records needs record_permission:read and object_configuration:read; writing them record_permission:read-write; tasks task:read-write and user_management:read",
        url: "https://docs.attio.com/rest-api/endpoint-reference/tasks/create-a-task",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-07",
  },
});
