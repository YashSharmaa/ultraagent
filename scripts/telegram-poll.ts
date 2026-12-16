/**
 * `pnpm telegram:poll`: talk to the bot from a phone with no public URL. It removes any
 * webhook, reads updates and posts each one to the local server.
 *
 *   pnpm telegram:poll                      into http://localhost:3000/webhooks/telegram
 *   pnpm telegram:poll --url <local url>    somewhere else on this machine
 *   pnpm telegram:poll --print-sender-ids   and say who wrote, to find your own id
 *   pnpm telegram:poll --offset-file <path> keep its place somewhere else
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { telegramOperator } from "@compose/telegram-operator";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { onStopSignals } from "./lib/stop-signals";
import { pollTelegramUpdates } from "./telegram/poll";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

const { values } = parseArgs({
  options: {
    url: {
      type: "string",
      default: "http://localhost:3000/webhooks/telegram",
    },
    "print-sender-ids": { type: "boolean", default: false },
    "offset-file": {
      type: "string",
      default: join(
        repositoryRoot,
        "..",
        ".local",
        "telegram-poll-offset.json"
      ),
    },
  },
});

const secret = readEnvironmentVariable("TELEGRAM_WEBHOOK_SECRET_TOKEN");
if (!readEnvironmentVariable("TELEGRAM_BOT_TOKEN") || !secret) {
  process.stderr.write(
    "Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET_TOKEN in .env.local first.\n"
  );
  process.exit(2);
}

const stop = new AbortController();
// One press reaches this more than once, from the terminal and again from pnpm, so only a
// press after the first one's moment stops it in the middle of an update.
onStopSignals(["SIGINT", "SIGTERM"], {
  first: () => {
    process.stdout.write("Stopping after this update. Again to stop now.\n");
    stop.abort();
  },
  again: () => {
    process.exit(130);
  },
});

const end = await pollTelegramUpdates({
  operator: telegramOperator({ readEnv: readEnvironmentVariable, fetch }),
  forwardTo: values.url,
  secret,
  offsetFile: values["offset-file"],
  signal: stop.signal,
  fetch,
  print: (line) => {
    process.stdout.write(`${line}\n`);
  },
  printSenderIds: values["print-sender-ids"],
  botToken: readEnvironmentVariable("TELEGRAM_BOT_TOKEN"),
});
process.exitCode = end === "stopped" ? 0 : 1;
