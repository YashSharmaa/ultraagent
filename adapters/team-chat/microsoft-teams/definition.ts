import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createMicrosoftTeamsPort } from "./port";

/**
 * A person's own Microsoft Teams, on the same Microsoft sign-in as their Outlook, through Graph
 * with their own delegated token. What it reads is what they can read already (their chats, and
 * the names of their teams and channels), and nothing read is kept here. A post goes out as them,
 * only after their yes to its exact words and place. Work and school accounts only. It serves a
 * call only where a market turns on both `outlookConnector`, which every Microsoft call needs, and
 * `microsoftTeamsConnector`.
 */
export const microsoftTeamsDefinition: AdapterFor<"team-chat"> = defineAdapter({
  probe: noFreeProbe.oauthClient,
  requiredEnv: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"],
  create: createMicrosoftTeamsPort,
  handling: {
    adapterId: "microsoft-teams",
    port: "team-chat",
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
      note: "The person's own organization's account. We read on demand and keep nothing here.",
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
        note: "The person connected their own account, and it stays where their organization keeps it.",
      },
    ],
    features: { outlookConnector: {}, microsoftTeamsConnector: {} },
    evidence: [
      {
        claim:
          "A delegated token with Chat.Read lists the signed-in person's own chats and their messages",
        url: "https://learn.microsoft.com/en-us/graph/api/chat-list-messages",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "Sending a message in a chat or a channel takes ChatMessage.Send or ChannelMessage.Send, delegated, in the person's name",
        url: "https://learn.microsoft.com/en-us/graph/api/chatmessage-post",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
      {
        claim:
          "Reading a channel's messages needs ChannelMessage.Read.All, which requires an administrator's consent",
        url: "https://learn.microsoft.com/en-us/graph/permissions-reference",
        sourceType: "FP",
        retrieved: "2026-11-21",
      },
    ],
    reviewBy: "2027-02-19",
  },
});
