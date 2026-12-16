import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createLinkedinSocialPort } from "./port";

/**
 * A member's own LinkedIn through Share on LinkedIn: their name, and a text post in exactly the
 * words they approved, after their yes (GAP-91, W-38). Nothing read is kept, and nothing of anyone
 * else is read. Off at every status, the founders' included, until the founders confirm N21
 * (decision IV11): built and tested on fakes only.
 */
export const linkedinSocialDefinition: AdapterFor<"social"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["LINKEDIN_OAUTH_CLIENT_ID", "LINKEDIN_OAUTH_CLIENT_SECRET"],
  create: createLinkedinSocialPort,
  handling: {
    adapterId: "linkedin",
    port: "social",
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
      note: "A post is the member's, on their own LinkedIn. Nothing is kept here but its link, in their chat.",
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
          "A text share is POST https://api.linkedin.com/v2/ugcPosts with X-Restli-Protocol-Version 2.0.0, author as the member's person URN, and is answered 201 Created with the post in X-RestLi-Id",
        url: "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin",
        sourceType: "FP",
        retrieved: "2026-11-10",
      },
    ],
    reviewBy: "2027-02-07",
  },
});
