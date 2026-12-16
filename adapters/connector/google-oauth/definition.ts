import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleOauthPort } from "./port";

/**
 * Connecting a person's own Google account, on our own OAuth client. What crosses here is an
 * authorization code and tokens, never mail. The tokens are sealed under that person's own key
 * in our database, in the cell's region, and leave it only to go back to Google.
 *
 * Reading Gmail needs a restricted scope, so before more than a hundred people can connect,
 * Google has to verify the client and a yearly security assessment (CASA) has to pass.
 * Calendar and contacts are sensitive scopes, which need verification too. Until then Google
 * shows an unverified-app screen.
 */
export const googleOauthDefinition: AdapterFor<"connector"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"],
  // The scopes the founders have added to the client in Google's console beyond its first 9
  // (`drive.file`, `tasks`). Unset, nothing beyond those 9 is ever asked for (decision WA2).
  // Google's Picker, for a pasted Drive folder (field round 2, DFO3), runs on the web client
  // your Google OAuth web client, the same client as above (AF1). Unset, no Picker link is ever made. The
  // secret is kept for a code exchange a live run may show the Picker needs; nothing reads it yet.
  optionalEnv: [
    "GOOGLE_OAUTH_ADDED_SCOPES",
    "GOOGLE_PICKER_CLIENT_ID",
    "GOOGLE_PICKER_CLIENT_SECRET",
  ],
  create: createGoogleOauthPort,
  handling: {
    adapterId: "google-oauth",
    port: "connector",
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
      note: "Google keeps the grant on the person's own account. Our copy of the tokens is sealed in our database.",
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
      lastReviewed: "2026-11-06",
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
          "Gmail read scopes are restricted, and restricted scopes need verification and a yearly security assessment",
        url: "https://developers.google.com/workspace/gmail/api/auth/scopes",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "drive.file is a non-sensitive scope that reaches only the files the app created or the person opened with it",
        url: "https://developers.google.com/workspace/drive/api/guides/api-specific-auth",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
