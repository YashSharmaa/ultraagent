/**
 * Long polling for local development, so testing on a phone needs no public URL. Each
 * update goes into the real local route with the real secret, so everything past that
 * point is what a server would do. The offset is written after each update lands: a stop
 * or a crash resumes from there, and the route's own dedupe covers the one in flight.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { BotApiError } from "@compose/telegram-operator";
import type { TelegramOperator } from "@compose/telegram-operator";
import type { JsonObject } from "@core/control-plane/types";
import { webhookOwnerFile, webhookOwnerRefusal } from "./webhook-owner";

const secretHeader = "x-telegram-bot-api-secret-token";

const savedOffsetSchema = z.object({
  bot: z.string(),
  offset: z.number().int().positive(),
});

const updateIdSchema = z.looseObject({ update_id: z.number().int() });

const senderSchema = z.looseObject({
  message: z
    .looseObject({
      from: z.looseObject({ id: z.number() }).optional(),
      chat: z.looseObject({ type: z.string() }).optional(),
    })
    .optional(),
  callback_query: z
    .looseObject({ from: z.looseObject({ id: z.number() }) })
    .optional(),
});

/** Who wrote to the bot itself, as opposed to someone in a group it was added to. */
function directSender(update: JsonObject) {
  const sender = senderSchema.safeParse(update);
  const message = sender.data?.message;
  return message?.chat?.type === "private"
    ? message.from?.id
    : sender.data?.callback_query?.from.id;
}

/** The secret goes with every forward, so it goes to this machine and nowhere else. */
function isLoopbackUrl(value: string) {
  try {
    const { hostname, protocol } = new URL(value);
    return (
      protocol === "http:" &&
      (hostname === "127.0.0.1" ||
        hostname === "localhost" ||
        hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function readOffset(file: string, bot: string) {
  try {
    const saved = savedOffsetSchema.parse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    // Another bot counts its updates differently.
    return saved.bot === bot ? saved.offset : undefined;
  } catch {
    return undefined;
  }
}

/** Written whole or not at all, so a crash mid-write cannot lose the place. */
function writeOffset(file: string, bot: string, offset: number) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify({ bot, offset }));
  renameSync(temporary, file);
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish);
  });
}

export type PollEnd =
  | "stopped"
  | "bot_refused"
  | "route_refused"
  | "conflict"
  | "owned_elsewhere";

export async function pollTelegramUpdates(options: {
  readonly operator: Pick<
    TelegramOperator,
    "deleteWebhook" | "getUpdates" | "identity"
  >;
  readonly forwardTo: string;
  readonly secret: string;
  readonly offsetFile: string;
  readonly signal: AbortSignal;
  /** How a forward leaves. The poller's own calls go through the operator. */
  readonly fetch: typeof fetch;
  readonly print: (line: string) => void;
  /** Prints who sent each update, which is how an operator finds their own id. */
  readonly printSenderIds?: boolean;
  /**
   * Told once about each person writing directly to the bot who is not on this list. It
   * goes to whoever is running this, on this machine, and never into a chat.
   */
  readonly listedSenders?: ReadonlySet<string> | undefined;
  readonly onUnlistedSender?: ((id: string) => void) | undefined;
  readonly longPollSeconds?: number;
  readonly retryMs?: number;
  /**
   * The token the operator polls with. While the marker (`webhookOwnerFile`) says a hosted server
   * owns this bot, nothing here calls deleteWebhook or getUpdates (decision AH23).
   */
  readonly botToken?: string | undefined;
  readonly webhookOwnerFile?: string;
}): Promise<PollEnd> {
  const { operator, signal, print, offsetFile } = options;
  // A function, so a stop that lands during a wait is seen after it.
  const stopped = () => signal.aborted;
  const retryMs = options.retryMs ?? 2000;
  if (!isLoopbackUrl(options.forwardTo)) {
    throw new Error(
      "Updates can only be forwarded to this machine, because the webhook secret goes with them."
    );
  }

  const owned = webhookOwnerRefusal(
    options.botToken,
    options.webhookOwnerFile ?? webhookOwnerFile
  );
  if (owned !== undefined) {
    print(owned);
    return "owned_elsewhere";
  }

  let bot: string;
  try {
    const identity = await operator.identity();
    bot = identity.username ?? identity.first_name;
    // Telegram will not hand out updates while a webhook is set.
    await operator.deleteWebhook();
  } catch (cause) {
    if (cause instanceof BotApiError && cause.kind === "unauthorized") {
      print("Telegram refused the bot token. Check TELEGRAM_BOT_TOKEN.");
      return "bot_refused";
    }
    throw cause;
  }

  const toldAbout = new Set<string>();
  let offset = readOffset(offsetFile, bot);
  print(
    `reading updates for @${bot}${offset === undefined ? "" : `, from ${String(offset)}`}, into ${options.forwardTo}. Ctrl-C to stop.`
  );

  /* oxlint-disable eslint/no-await-in-loop -- One long poll at a time, and updates go in the order Telegram sent them. */
  while (!stopped()) {
    let updates: Awaited<ReturnType<typeof operator.getUpdates>>;
    try {
      updates = await operator.getUpdates(
        { offset, timeoutSeconds: options.longPollSeconds ?? 25 },
        signal
      );
    } catch (cause) {
      if (stopped()) break;
      if (cause instanceof BotApiError && cause.kind === "conflict") {
        print("Something else is reading this bot's updates. Stop it first.");
        return "conflict";
      }
      if (cause instanceof BotApiError && cause.kind === "unauthorized") {
        print("Telegram refused the bot token. Check TELEGRAM_BOT_TOKEN.");
        return "bot_refused";
      }
      const code = cause instanceof BotApiError ? cause.code : "unexpected";
      print(`could not read updates (${code}). Trying again.`);
      await pause(
        cause instanceof BotApiError && cause.retryAfterMs
          ? cause.retryAfterMs
          : retryMs,
        signal
      );
      continue;
    }

    for (const update of updates) {
      // What is already forwarded is safe to stop after, and nothing past it has gone.
      if (stopped()) break;
      const { update_id: updateId } = updateIdSchema.parse(update);
      if (options.printSenderIds) {
        const sender = senderSchema.safeParse(update);
        const id =
          sender.data?.message?.from?.id ??
          sender.data?.callback_query?.from.id;
        if (id !== undefined) print(`sender id: ${String(id)}`);
      }
      const direct = directSender(update);
      if (
        direct !== undefined &&
        options.listedSenders &&
        !options.listedSenders.has(String(direct)) &&
        !toldAbout.has(String(direct))
      ) {
        toldAbout.add(String(direct));
        options.onUnlistedSender?.(String(direct));
      }
      let status: number;
      try {
        // Not tied to `signal`, so a stop finishes the update it is on.
        const response = await options.fetch(options.forwardTo, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [secretHeader]: options.secret,
          },
          body: JSON.stringify(update),
          signal: AbortSignal.timeout(30_000),
        });
        status = response.status;
        await response.body?.cancel();
      } catch {
        print(
          `nothing is listening at ${options.forwardTo}. Is \`pnpm dev\` running?`
        );
        await pause(retryMs, signal);
        break;
      }
      if (status === 401) {
        print(
          "The local route refused the webhook secret. Is TELEGRAM_WEBHOOK_SECRET_TOKEN the same for both?"
        );
        return "route_refused";
      }
      if (status < 200 || status >= 300) {
        print(
          status === 404
            ? "The local route says this channel is closed. `pnpm ctl doctor` says why."
            : `The local route answered ${String(status)}. Trying again.`
        );
        await pause(retryMs, signal);
        break;
      }
      offset = updateId + 1;
      writeOffset(offsetFile, bot, offset);
      print(`update ${String(updateId)} forwarded (${String(status)})`);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  print("stopped.");
  return "stopped";
}
