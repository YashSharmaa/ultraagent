import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createAttioOauthPort } from "./port";

/**
 * Connecting a person's own Attio workspace, on our own Attio app. What crosses here is an
 * authorization code and a token, never a record. The token is sealed under that person's own key
 * in our database, in the cell's region, and leaves it only to go back to Attio. Off unless a
 * market turns on `attioConnector`: on in `au` and `us` and for the founders at `internal`, and
 * not in India or Canada until Attio is cleared as a processor there (decision IV1).
 *
 * Nothing from a CRM is kept or learnt from. Attio documents no way for an app to take its own
 * token back, so disconnecting deletes it here and tells the person to remove the app in Attio.
 */
export const attioOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["ATTIO_OAUTH_CLIENT_ID", "ATTIO_OAUTH_CLIENT_SECRET"],
  create: createAttioOauthPort,
  handling: {
    adapterId: "attio-oauth",
    port: "connector",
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
      note: "Attio keeps the grant on the person's own workspace. Our copy of the token is sealed in our database.",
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
          "The authorize step at app.attio.com/authorize, and a form-encoded token endpoint at app.attio.com/oauth/token that takes the client's secret and a PKCE code_verifier and answers access_token and token_type",
        url: "https://docs.attio.com/docs/oauth/token",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
      {
        claim:
          "GET /v2/self answers active, scope, exp (null for a token with no expiry) and the workspace's name",
        url: "https://docs.attio.com/rest-api/endpoint-reference/meta/identify",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-07",
  },
});
