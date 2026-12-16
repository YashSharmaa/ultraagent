import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createSalesforceOauthPort } from "./port";

/**
 * Connecting a person's own Salesforce, on our own external client app. What crosses here is an
 * authorization code and tokens, never a record. The tokens, each with its org's address in front,
 * are sealed under that person's own key in our database, in the cell's region, and leave it only
 * to go back to that org. Off unless a market turns on `salesforceConnector`: on for the founders
 * at `internal` only (FD1), until the app is packaged so another company's admin can install it
 * (decision B2SF4).
 *
 * Salesforce decides which edition may use an app (Enterprise, Unlimited, Performance and
 * Developer include API access) and whether a company's admin must approve it first. Nothing
 * from an org is kept or learnt from here.
 */
export const salesforceOauthDefinition: AdapterFor<"connector"> = defineAdapter(
  {
    probe: noFreeProbe.oauthClient,
    requiredEnv: [
      "SALESFORCE_OAUTH_CLIENT_ID",
      "SALESFORCE_OAUTH_CLIENT_SECRET",
    ],
    create: createSalesforceOauthPort,
    handling: {
      adapterId: "salesforce-oauth",
      port: "connector",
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
        note: "Salesforce keeps the grant on the person's own org. Our copy of the tokens is sealed in our database.",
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
            "The web server flow: authorize at login.salesforce.com with PKCE, and a form-encoded token request answered with instance_url, id and scope",
          url: "https://help.salesforce.com/s/articleView?id=sf.remoteaccess_oauth_web_server_flow.htm",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "The token answer carries no expires_in; the introspection endpoint returns active and exp",
          url: "https://help.salesforce.com/s/articleView?id=sf.remoteaccess_oauth_token_introspection.htm",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "A token is revoked by a form-encoded POST to /services/oauth2/revoke on the org's own address",
          url: "https://help.salesforce.com/s/articleView?id=sf.remoteaccess_revoke_token.htm",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
      ],
      reviewBy: "2027-02-21",
    },
  }
);
