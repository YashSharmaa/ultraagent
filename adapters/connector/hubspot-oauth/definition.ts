import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createHubspotOauthPort } from "./port";

/**
 * Connecting a person's own HubSpot, on our own public HubSpot app. What crosses here is an
 * authorization code and tokens, never a record. The tokens are sealed under that person's own key
 * in our database, in the cell's region, and leave it only to go back to HubSpot. Off unless a
 * market turns on `hubspotConnector`: on in `au` and `us` and for the founders at `internal`, and
 * not in India until HubSpot is cleared as a processor there (decision WK1).
 *
 * HubSpot's acceptable use for public apps bars using its customers' data to train a model except
 * for that one customer's own use, which is all this does: nothing from a CRM is kept or learnt
 * from. Until the app is listed, HubSpot shows it as unlisted on
 * the consent screen.
 */
export const hubspotOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["HUBSPOT_OAUTH_CLIENT_ID", "HUBSPOT_OAUTH_CLIENT_SECRET"],
  // The marketing scopes the founders added to the app (B2HSM2). Unset, none is asked for.
  optionalEnv: ["HUBSPOT_OAUTH_ADDED_SCOPES"],
  create: createHubspotOauthPort,
  handling: {
    adapterId: "hubspot-oauth",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "HubSpot",
      legalEntity: "HubSpot, Inc.",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "HubSpot keeps the grant on the person's own account. Our copy of the tokens is sealed in our database.",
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
      lastReviewed: "2026-11-09",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: { hubspotConnector: {} },
    evidence: [
      {
        claim:
          "The authorize step at app.hubspot.com/oauth/authorize with scope and optional_scope, and form-encoded token requests answered with the scopes granted",
        url: "https://developers.hubspot.com/docs/api-reference/auth-oauth-v3/guide",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
      {
        claim:
          "The date-versioned token endpoint takes code_verifier for PKCE, and the revoke endpoint takes the refresh token form-encoded",
        url: "https://developers.hubspot.com/docs/api-reference/latest/authentication/oauth-tokens/revoke-token",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
    ],
    reviewBy: "2027-02-06",
  },
});
