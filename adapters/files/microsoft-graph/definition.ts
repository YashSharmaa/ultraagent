import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createMicrosoftGraphFilesPort } from "./port";

/**
 * A person's own OneDrive, and a SharePoint or OneDrive folder someone shared with them, through
 * Microsoft Graph on their own Microsoft grant (field round 1, B6, decisions GRF1 to GRF8). What
 * crosses is a file we made for them, going into their drive or the folder their link opened, and
 * the words of a file read on demand and never kept here. Microsoft keeps the files on their own
 * account or their organization's.
 *
 * `Files.ReadWrite` is a delegated permission a person can consent to themselves on a personal
 * account. An organization's default consent policy can hold `Files.ReadWrite.All` for an admin.
 * Until `MICROSOFT_OAUTH_ADDED_SCOPES` names one of them, `microsoft-oauth` never asks for it, so
 * this adapter serves no one before then. Off unless a market turns on `outlookConnector`, as
 * Outlook's mail and calendar are, and registered only once field round 2 wires it.
 */
export const microsoftGraphFilesDefinition: AdapterFor<"files"> = defineAdapter(
  {
    probe: noFreeProbe.oauthClient,
    requiredEnv: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"],
    create: createMicrosoftGraphFilesPort,
    handling: {
      adapterId: "microsoft-graph",
      port: "files",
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
        note: "The files live in the person's own OneDrive or their organization's SharePoint, where they keep them. Nothing read is kept here.",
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
        lastReviewed: "2026-11-15",
      },
      namedExceptions: [
        {
          id: "user-connector",
          covers: ["processing", "atRest", "metadata"],
          note: "The person connected their own account, and their files stay where they keep them.",
        },
      ],
      features: { outlookConnector: {} },
      evidence: [
        {
          claim:
            "A sharing URL is encoded as u! plus unpadded base64url of its bytes; GET /shares/{id}/driveItem with Prefer: redeemSharingLink grants the caller durable access; Files.ReadWrite is the least privileged delegated permission",
          url: "https://learn.microsoft.com/en-us/graph/api/shares-get",
          sourceType: "FP",
          retrieved: "2026-11-15",
        },
        {
          claim:
            "createUploadSession takes conflictBehavior fail, replace or rename; byte ranges in multiples of 320 KiB under 60 MiB; no Authorization header on the PUTs to the upload URL",
          url: "https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession",
          sourceType: "FP",
          retrieved: "2026-11-15",
        },
        {
          claim:
            "The simple upload PUT /items/{parent-id}:/{filename}:/content supports files up to 250 MB",
          url: "https://learn.microsoft.com/en-us/graph/api/driveitem-put-content",
          sourceType: "FP",
          retrieved: "2026-11-15",
        },
        {
          claim:
            "The approot special folder is the app's own folder, usually /Apps/{Application Name}, made the first time an app writes to it; Files.ReadWrite reaches it on both account kinds",
          url: "https://learn.microsoft.com/en-us/graph/api/drive-get-specialfolder",
          sourceType: "FP",
          retrieved: "2026-11-15",
        },
      ],
      reviewBy: "2027-02-13",
    },
  }
);
