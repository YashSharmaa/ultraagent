import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createMicrosoftOauthPort } from "./port";

/**
 * Connecting a person's own Microsoft account (Outlook mail and calendar), on our own client in
 * Microsoft Entra. What crosses here is an authorization code and tokens, never mail. The tokens
 * are sealed under that person's own key in our database, in the cell's region, and leave it
 * only to go back to Microsoft. Off unless a market turns on `outlookConnector`.
 *
 * Mail.Read and Calendars.Read are delegated permissions a person can consent to themselves. A
 * work account's organization can require an admin's consent instead, which Microsoft shows them.
 * Until the app is publisher-verified, Microsoft marks it unverified on the consent screen.
 */
export const microsoftOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"],
  optionalEnv: ["MICROSOFT_OAUTH_ADDED_SCOPES"],
  create: createMicrosoftOauthPort,
  handling: {
    adapterId: "microsoft-oauth",
    port: "connector",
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
      note: "Microsoft keeps the grant on the person's own account. Our copy of the tokens is sealed in our database.",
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
      lastReviewed: "2026-11-08",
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
          "The authorization code flow with PKCE and a client secret, and the refresh grant, on the common endpoint",
        url: "https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
