/**
 * The way an operator's script reaches Telegram's account calls. They are not a port:
 * nothing on a person's turn needs them, and no other channel has this shape.
 */
import { createTelegramOperator } from "@adapters/channel/telegram/operator";
import type {
  TelegramBotProfile,
  TelegramOperator,
} from "@adapters/channel/telegram/operator";

export { BotApiError } from "@adapters/channel/telegram/operator";
export type { TelegramBotProfile, TelegramOperator };

export function telegramOperator(input: {
  readonly readEnv: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
}): TelegramOperator {
  return createTelegramOperator({
    token: input.readEnv("TELEGRAM_BOT_TOKEN"),
    webhookSecret: input.readEnv("TELEGRAM_WEBHOOK_SECRET_TOKEN"),
    fetch: input.fetch,
  });
}
