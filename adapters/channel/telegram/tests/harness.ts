import type {
  ConversationActivity,
  ConversationRef,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import { createTelegramPort } from "../port";

export const token = "123456:test-bot-token-never-to-appear";
export const secret = "test-webhook-secret";

export const ctl: Ctl = { market: "us", signal: new AbortController().signal };

export const direct: ConversationRef = {
  channel: "telegram",
  conversationId: "4242",
};

export const group: ConversationRef = {
  channel: "telegram",
  conversationId: "-100123",
};

export function messageIn(conversation: ConversationRef, messageId = "55") {
  return { conversation, messageId };
}

export async function fakeBotApi() {
  return startFakeTelegram(token);
}

/** A real port on the fake's way out. A new one is a new process's worth of memory. */
export function portOn(
  fake: Awaited<ReturnType<typeof fakeBotApi>>,
  options: {
    readonly now?: () => number;
    readonly conversationActivity?: (
      conversation: ConversationRef
    ) => Promise<ConversationActivity | undefined>;
    readonly withoutSecret?: boolean;
  } = {}
) {
  return createTelegramPort({
    env: {
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_WEBHOOK_SECRET_TOKEN: options.withoutSecret ? undefined : secret,
    },
    fetch: fake.fetch,
    now: options.now ?? Date.now,
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
    conversationActivity: options.conversationActivity,
  });
}
