import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleDrivePort } from "./port";

/**
 * A person's own Google Docs, Sheets and Slides, through `drive.file` on their own Google grant
 * (wave 9, 9E, decisions WA1 to WA4). What crosses is a file we made for them, going into their
 * Drive, and the words of files this app made or they opened with it, read on demand and never
 * kept here. Google keeps the files on their own account.
 *
 * `drive.file` is non-sensitive, but it is not one of the client's first 9 scopes: the founders
 * add it in Google's console, and until `GOOGLE_OAUTH_ADDED_SCOPES` names it no link asks for it
 * (`google-oauth`'s `unaskable`), so this adapter serves no one before then.
 */
export const googleDriveDefinition: AdapterFor<"files"> = defineAdapter({
  requiredEnv: [],
  create: createGoogleDrivePort,
  handling: {
    adapterId: "google-drive",
    port: "files",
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
      note: "The files live in the person's own Drive, where they keep them. Nothing read is kept here.",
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
      lastReviewed: "2026-11-11",
    },
    namedExceptions: [
      {
        id: "user-connector",
        covers: ["processing", "atRest", "metadata"],
        note: "The person connected their own account, and their files stay where they keep them.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "drive.file reaches only files the app created or the user opened or shared with it, and is non-sensitive",
        url: "https://developers.google.com/workspace/drive/api/guides/api-specific-auth",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "files.create converts an upload into a Google Doc, Sheet or Slides when the metadata names that Google type; multipart uploads are for files up to 5 MB",
        url: "https://developers.google.com/workspace/drive/api/guides/manage-uploads",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "values.append with valueInputOption RAW stores input as typed and never parses formulas",
        url: "https://developers.google.com/workspace/sheets/api/reference/rest/v4/ValueInputOption",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
