import { createMessagingChannel } from "@agent/lib/messaging/channel";

/**
 * Telegram, on the one messaging channel. Everything about who gets in and what they see
 * is shared with the other channels, and the Bot API itself stays behind the adapter. On
 * a server Telegram posts here. For local development `scripts/telegram-poll.ts` reads
 * updates and posts each one here too, with the same secret.
 */
export default createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
});
