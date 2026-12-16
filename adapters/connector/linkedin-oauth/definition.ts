import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLinkedinOauthPort } from "./port";

/**
 * Connecting a person's own LinkedIn through its self-serve products, Sign In with LinkedIn and
 * Share on LinkedIn (GAP-91). What crosses here is an authorization code and a token, never a
 * post or a profile of anyone else. The token is sealed under that person's own key in our
 * database. Off at every status, the founders' included, until the founders confirm N21: built
 * and tested on fakes only (decision IV11).
 */
export const linkedinOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["LINKEDIN_OAUTH_CLIENT_ID", "LINKEDIN_OAUTH_CLIENT_SECRET"],
  create: createLinkedinOauthPort,
  handling: {
    adapterId: "linkedin-oauth",
    port: "connector",
    vendor: {
      kind: "third-party",
      name: "LinkedIn",
      legalEntity: "LinkedIn Corporation",
      parentJurisdiction: "US",
    },
    processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
    atRest: {
      geo: "GLOBAL",
      scope: "global",
      enforcement: "none",
      note: "LinkedIn keeps the grant on the member's own account. Our copy of the token is sealed in our database.",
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
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: { linkedinConnector: {} },
    evidence: [
      {
        claim:
          "Share on LinkedIn needs w_member_social, added to an app through the Developer Portal's Products tab, and a member may make 150 requests a day",
        url: "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-07",
  },
});
