/**
 * What an operator does to the bot's account from a terminal: its profile, its webhook,
 * and reading updates for local development. None of it runs on a person's turn. The
 * token stays in `wire.ts`, and what a caller gets back here never holds it.
 */
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import { telegramAllowedUpdates } from "./inbound";
import { createBotApi } from "./wire";

export { BotApiError } from "./wire";

const accepted = z.unknown();
const callLimit = () => AbortSignal.timeout(20_000);
const profileName = z.looseObject({ name: z.string() });
const profileDescription = z.looseObject({ description: z.string() });
const profileShortDescription = z.looseObject({
  short_description: z.string(),
});
const commandSchema = z.looseObject({
  command: z.string(),
  description: z.string(),
});
const webhookInfoSchema = z.looseObject({
  url: z.string(),
  pending_update_count: z.number().optional(),
  allowed_updates: z.array(z.string()).optional(),
});

/** What Telegram allows in `secret_token`. */
const secretPattern = /^[\w-]{1,256}$/u;

export interface TelegramBotProfile {
  readonly name: string;
  readonly description: string;
  readonly about: string;
  readonly commands: readonly {
    readonly command: string;
    readonly description: string;
  }[];
}

export function createTelegramOperator(deps: {
  readonly token: string | undefined;
  readonly webhookSecret: string | undefined;
  readonly fetch: typeof fetch;
}) {
  const api = createBotApi({ token: deps.token, fetch: deps.fetch });

  return {
    allowedUpdates: telegramAllowedUpdates,

    identity: () =>
      api.call(
        "getMe",
        {},
        z.looseObject({
          username: z.string().optional(),
          first_name: z.string(),
        }),
        callLimit()
      ),

    async readProfile(): Promise<TelegramBotProfile> {
      const [name, description, about, commands] = await Promise.all([
        api.call("getMyName", {}, profileName, callLimit()),
        api.call("getMyDescription", {}, profileDescription, callLimit()),
        api.call(
          "getMyShortDescription",
          {},
          profileShortDescription,
          callLimit()
        ),
        api.call("getMyCommands", {}, z.array(commandSchema), callLimit()),
      ]);
      return {
        name: name.name,
        description: description.description,
        about: about.short_description,
        commands: commands.map((command) => ({
          command: command.command,
          description: command.description,
        })),
      };
    },

    async setName(name: string) {
      await api.call("setMyName", { name }, accepted, callLimit());
    },
    async setDescription(description: string) {
      await api.call(
        "setMyDescription",
        { description },
        accepted,
        callLimit()
      );
    },
    async setAbout(about: string) {
      await api.call(
        "setMyShortDescription",
        { short_description: about },
        accepted,
        callLimit()
      );
    },
    async setCommands(commands: TelegramBotProfile["commands"]) {
      await api.call(
        "setMyCommands",
        {
          commands: commands.map(({ command, description }) => ({
            command,
            description,
          })),
        },
        accepted,
        callLimit()
      );
    },

    webhookInfo: () =>
      api.call("getWebhookInfo", {}, webhookInfoSchema, callLimit()),

    async setWebhook(url: string) {
      const secret = deps.webhookSecret;
      if (!secret || !secretPattern.test(secret)) {
        throw new Error(
          "TELEGRAM_WEBHOOK_SECRET_TOKEN must be set, and only letters, digits, _ and - are allowed."
        );
      }
      await api.call(
        "setWebhook",
        {
          url,
          secret_token: secret,
          allowed_updates: [...telegramAllowedUpdates],
        },
        accepted,
        callLimit()
      );
    },

    /** Pending updates stay. They are for whatever reads next. */
    async deleteWebhook() {
      await api.call("deleteWebhook", {}, accepted, callLimit());
    },

    /** Each update as Telegram sent it, ready to be forwarded unchanged. */
    getUpdates: (
      request: {
        readonly offset?: number | undefined;
        readonly timeoutSeconds: number;
      },
      abort: AbortSignal
    ) =>
      api.call(
        "getUpdates",
        {
          offset: request.offset,
          timeout: request.timeoutSeconds,
          allowed_updates: [...telegramAllowedUpdates],
        },
        z.array(jsonObjectSchema),
        abort
      ),
  };
}

export type TelegramOperator = ReturnType<typeof createTelegramOperator>;
