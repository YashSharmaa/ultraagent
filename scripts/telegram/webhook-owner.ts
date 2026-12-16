/**
 * Who owns the bot (decision AH23). Once a hosted server takes Telegram's webhook,
 * `deploy/au-host/host.sh webhook` writes a marker on the operator's machine naming it, with the
 * SHA-256 of the bot's token (never the token). A poller started there with that token would call
 * deleteWebhook and take the bot's messages into a development database, so `pnpm dev:telegram`
 * and `pnpm telegram:poll` refuse while the marker names its token. A lane's made-up token hashes
 * to something else and runs as before. Removing the marker, once the hosted server no longer
 * holds the webhook, lets a poller on this machine take the bot again.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

/** Where `host.sh webhook` writes the marker, outside every checkout. */
export const webhookOwnerFile = join(
  homedir(),
  ".config",
  "ultraagent",
  "telegram-webhook-owner.json"
);

const markerSchema = z.object({
  owner: z.string().min(1),
  url: z.string().min(1),
  tokenSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  since: z.string().min(1),
});

/**
 * Why a poller with `token` must not start, or undefined when it may. No marker: it may. A marker
 * that cannot be read as one refuses every token, since it cannot say whose it is (fail closed).
 */
export function webhookOwnerRefusal(
  token: string | undefined,
  file: string = webhookOwnerFile
): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
      return undefined;
    }
    return `${file} is there and could not be read, so no poller starts until it can: it says whether a hosted server owns the bot's webhook.`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const marker = markerSchema.safeParse(parsed);
  if (!marker.success) {
    return `${file} is not a webhook owner's marker, so no poller starts until it is fixed or removed.`;
  }
  if (token === undefined || token === "") return undefined;
  const hash = createHash("sha256").update(token).digest("hex");
  if (hash !== marker.data.tokenSha256) return undefined;
  return `This bot is served by ${marker.data.owner} since ${marker.data.since}, through its webhook ${marker.data.url}. Polling here would delete that webhook and take the bot's messages, so nothing started. To poll from this machine again, take the webhook off the hosted server first, then remove ${file}.`;
}
