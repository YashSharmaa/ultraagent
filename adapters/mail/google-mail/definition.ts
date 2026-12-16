import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleMailPort } from "./port";

/**
 * Gmail on the person's own Google account, through our own OAuth client. It needs that client
 * to be configured, because nobody can connect without it. What it reads is the person's own
 * data: the location is Google's, by their choice, and nothing read is kept here.
 */
export const mailGoogleDefinition: AdapterFor<"mail"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"],
  // Gmail's push through Cloud Pub/Sub (GPU4): wiring, not secrets. Push is on only with the first
  // three set; the fourth is one more check where set. Unset, mail is read as before.
  optionalEnv: [
    "GMAIL_PUSH_TOPIC",
    "GMAIL_PUSH_AUDIENCE",
    "GMAIL_PUSH_SERVICE_ACCOUNT",
    "GMAIL_PUSH_SUBSCRIPTION",
  ],
  create: createGoogleMailPort,
  handling: {
    adapterId: "google-mail",
    port: "mail",
    vendor: {
      kind: "third-party",
      name: "Google",
      legalEntity: "Google LLC",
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
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and it stays where they keep it.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "Workspace API user data stays in the person's account, under Google's API terms",
        url: "https://developers.google.com/terms/api-services-user-data-policy",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
