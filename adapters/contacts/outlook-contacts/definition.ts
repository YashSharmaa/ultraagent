import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createOutlookContactsPort } from "./port";

/**
 * Outlook contacts on the person's own Microsoft account, through Microsoft Graph and our own
 * client (decision OWN68). What it reads is the person's own data, and nothing read is kept here.
 * Off unless a market turns on `outlookConnector`, and asked for by no link until the founders add
 * `Contacts.Read` to the Entra app (`MICROSOFT_OAUTH_ADDED_SCOPES`).
 */
export const outlookContactsDefinition: AdapterFor<"contacts"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"],
  create: createOutlookContactsPort,
  handling: {
    adapterId: "outlook-contacts",
    port: "contacts",
    vendor: {
      kind: "third-party",
      name: "Microsoft",
      legalEntity: "Microsoft Corporation",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "The person's own account. We read on demand and keep nothing here.",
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
      lastReviewed: "2026-11-30",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: { outlookConnector: {} },
    evidence: [
      {
        claim:
          "A contact list is read with Contacts.Read, a delegated permission the person consents to",
        url: "https://learn.microsoft.com/en-us/graph/api/user-list-contacts",
        sourceType: "FP",
        retrieved: "2026-11-30",
      },
    ],
    reviewBy: "2027-02-28",
  },
});
