import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createGoogleTasksPort } from "./port";

/**
 * A person's own Google Tasks, on their own Google grant (wave 9, 9E, decision WA6). What crosses
 * is their lists and tasks, read on demand and never kept here, and a task they asked to add,
 * tick off or delete. Google keeps the lists on their own account.
 *
 * `tasks` is a sensitive scope and not one of the client's first 9: the founders add it in
 * Google's console, and until `GOOGLE_OAUTH_ADDED_SCOPES` names it no link asks for it, so this
 * adapter serves no one before then (WA2).
 */
export const googleTasksDefinition: AdapterFor<"tasks"> = defineAdapter({
  requiredEnv: [],
  create: createGoogleTasksPort,
  handling: {
    adapterId: "google-tasks",
    port: "tasks",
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
      note: "The lists live in the person's own Google account. Nothing read is kept here.",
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
        note: "The person connected their own account, and their lists stay where they keep them.",
      },
    ],
    features: {},
    evidence: [
      {
        claim:
          "A task's due field records only the date; the time portion is discarded",
        url: "https://developers.google.com/workspace/tasks/reference/rest/v1/tasks",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
      {
        claim:
          "https://www.googleapis.com/auth/tasks creates, edits, organizes and deletes tasks; tasks.readonly views them",
        url: "https://developers.google.com/workspace/tasks/auth",
        sourceType: "FP",
        retrieved: "2026-11-11",
      },
    ],
    reviewBy: "2027-02-09",
  },
});
