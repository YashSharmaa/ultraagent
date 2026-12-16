import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createTelegramPort } from "./port";

/**
 * Telegram Bot API. Telegram is an independent party the user already chose, and
 * nothing here keeps a message in region. It runs only as a named exception that
 * the market lists and that must be disclosed.
 */
export const telegramDefinition: AdapterFor<"channel"> = defineAdapter({
  probe: {
    kind: "status-call",
    proves: ["TELEGRAM_BOT_TOKEN"],
    // getMe: the bot's own profile, free, and about nobody.
    request: (env) => ({
      url: `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN ?? ""}/getMe`,
    }),
  },
  requiredEnv: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET_TOKEN"],
  create: createTelegramPort,
  handling: {
    adapterId: "telegram",
    port: "channel",
    vendor: {
      kind: "third-party",
      name: "Telegram",
      legalEntity: "Telegram",
      parentJurisdiction: "UNKNOWN",
    },
    processing: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "Bot chats are cloud chats that Telegram can technically hold.",
    },
    atRest: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      note: "UK and EEA sign-ups are stored in the Netherlands. Other markets are not stated.",
    },
    metadata: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      // The warm request (decision BOB11): what the one call made for speed alone tells Telegram.
      note: "A message that arrives after 45 seconds with no Bot API call makes one getMe call, the bot's own profile, to open the connection: it names no chat or person, carries nothing anyone said, and sends nothing to any chat.",
    },
    tlsTermination: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    humanAccess: {
      geo: "UNKNOWN",
      scope: "global",
      enforcement: "none",
      conditions: [
        "May disclose IP and phone number on a valid judicial order",
      ],
    },
    training: {
      usesContentByDefault: "unknown",
      disabledBy: "impossible",
    },
    retention: {
      defaultContentDays: "unknown",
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
        id: "channel-platform",
        covers: ["processing", "atRest", "metadata", "training"],
        note: "The user's own messaging platform. It stays outside our data policy and must be disclosed.",
      },
    ],
    features: { voiceReplies: {} },
    evidence: [
      {
        claim:
          "Storage in the Netherlands for UK and EEA, bots receive messages, disclosure on judicial order",
        url: "https://telegram.org/privacy",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim: "Bot developer terms: explicit consent, deletion on request",
        url: "https://telegram.org/tos/bot-developers",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
      {
        claim:
          "Bot API: updates, webhook secret, reactions, file limits and flood control",
        url: "https://core.telegram.org/bots/api",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
  },
});
