import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSalesforceCrmPort } from "./port";

/**
 * A person's own Salesforce, read on demand with their own grant: the contacts, accounts and
 * opportunities a question needs, and a note or a task (a Task), a changed field or a new contact
 * only after their yes to exactly that. Nothing read is kept here, and nothing is copied in bulk.
 * The records stay in the person's company org, where that company chose; we choose nothing about
 * that. Off unless a market turns on `salesforceConnector` (decision B2SF4).
 *
 * What a user can read or change is what their own Salesforce profile allows; the org's admin
 * decides it, and the org's own API call limits apply.
 */
export const salesforceCrmDefinition: AdapterFor<"crm"> = defineAdapter({
  // A grant to use comes only from Salesforce's own connection, so without its client there is none.
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["SALESFORCE_OAUTH_CLIENT_ID", "SALESFORCE_OAUTH_CLIENT_SECRET"],
  create: createSalesforceCrmPort,
  handling: {
    adapterId: "salesforce",
    port: "crm",
    vendor: {
      kind: "third-party",
      name: "Salesforce",
      legalEntity: "Salesforce, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The records stay in the person's company org, on the instance that company's org runs on. Nothing read is kept here.",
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
      lastReviewed: "2026-11-21",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own org, and it stays where their company keeps it.",
      },
    ],
    features: { salesforceConnector: {} },
    evidence: [
      {
        claim:
          "parameterizedSearch takes q, fields and sobjects with a limit each, and answers searchRecords",
        url: "https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_search_parameterized_post.htm",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "TaskStatus lists each task status with ApiName, IsClosed, IsDefault and SortOrder",
        url: "https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/sforce_api_objects_taskstatus.htm",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
    ],
    reviewBy: "2027-02-21",
  },
});
