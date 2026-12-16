/**
 * Telegram Mini Apps, for the live view (decision BW12). A page opened from a `web_app` button
 * gets `initData` from Telegram, signed with a key only this bot's token can make, so a page
 * posting it proves which Telegram account opened it. Checked here, because only this adapter
 * holds the token: the HMAC, that it is fresh, and that it is the account the link went to.
 *
 * The check is Telegram's own published algorithm
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
 * secret = HMAC_SHA256(key "WebAppData", bot token); hash = HMAC_SHA256(secret, the sorted
 * `key=value` lines except `hash`, joined by newlines). Nothing here keeps or logs the payload.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { AppOpenProof, AppOpenVerdict } from "@core/ports/channel";

/** An opening older than this is refused, so a captured payload cannot be replayed later. */
const appOpenMaxAgeMs = 10 * 60_000;
/** A phone's clock a little ahead is fine; a payload from the future is not. */
const futureSlackMs = 60_000;

/** An address a Mini App's button or a chat's menu button may open: https, in 2048 characters. */
export function httpsAppUrl(url: string) {
  if (url.length > 2048) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** Where Telegram's own apps frame a Mini App. Telegram Web; the phone apps use a webview. */
export const telegramAppFrameOrigins = ["https://web.telegram.org"] as const;

function dataCheckString(params: URLSearchParams) {
  return [...params.entries()]
    .filter(([key]) => key !== "hash")
    .map(([key, value]) => `${key}=${value}`)
    .toSorted()
    .join("\n");
}

/** The signature Telegram would put on these fields for this bot. */
export function initDataHash(params: URLSearchParams, botToken: string) {
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  return createHmac("sha256", secret)
    .update(dataCheckString(params))
    .digest("hex");
}

const userSchema = z.object({ id: z.union([z.number().int(), z.string()]) });

function userIdOf(params: URLSearchParams) {
  const raw = params.get("user");
  if (!raw) return undefined;
  try {
    const parsed = userSchema.safeParse(JSON.parse(raw));
    return parsed.success ? String(parsed.data.id) : undefined;
  } catch {
    return undefined;
  }
}

export function verifyInitData(
  proof: AppOpenProof,
  botToken: string
): AppOpenVerdict {
  if (proof.initData.length === 0 || proof.initData.length > 4096) {
    return { ok: false, code: "malformed" };
  }
  const params = new URLSearchParams(proof.initData);
  const given = params.get("hash") ?? "";
  if (!/^[0-9a-f]{64}$/u.test(given)) return { ok: false, code: "malformed" };
  const expected = initDataHash(params, botToken);
  if (
    !timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"))
  ) {
    return { ok: false, code: "bad_signature" };
  }
  const authDate = Number(params.get("auth_date"));
  if (!Number.isSafeInteger(authDate)) return { ok: false, code: "malformed" };
  const at = authDate * 1000;
  if (proof.now - at > appOpenMaxAgeMs || at - proof.now > futureSlackMs) {
    return { ok: false, code: "stale" };
  }
  if (userIdOf(params) !== proof.expectedUserId) {
    return { ok: false, code: "wrong_user" };
  }
  return { ok: true };
}
