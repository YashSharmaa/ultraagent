/**
 * Who has the app open (wave 9, 9D; decisions AP1 to AP3). It opens for its own person only, two
 * ways:
 * - Telegram's signed opening (`initData`), from the chat's menu button or a one-time link's
 *   button inside Telegram, checked by the adapter that holds the bot's token (`verifyAppOpen`):
 *   fresh, Telegram's, and, for a link, the very account the link was sent to;
 * - a one-time link opened anywhere else (iMessage, a browser), spent once by its press and then
 *   confirmed by the code the page shows, sent from the owner's own chat (`link_confirmations`,
 *   the vault's and the memory page's pattern, FX15).
 * Either way the person must be through the door: admitted, not paused by an age check or a
 * deletion, in a market whose `miniApp` feature is on, as they must be for a connect page's button
 * that opens the app to finish a connection (`agent/lib/app/finish-connect.ts`, SXSY4-6). The
 * session lasts 30 minutes from when it opened, lives in the page's memory alone, and every call
 * carries it in a header, never a cookie, so Telegram Web's frame holds it as well as a phone does
 * (XC5).
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import { db } from "@db";
import { claimAppLink, openAppSession, readAppSession } from "@db/services/app";
import { holdForConfirmation, shownCode } from "@db/services/confirmations";
import { findChannelIdentity } from "@db/services/messaging";
import { findOnboarding } from "@db/services/onboarding";
import { erasureUnderway } from "@db/services/rights";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";

/** Whoever the session is for, as every read and write of the app takes it. */
export interface AppPerson {
  readonly sessionId: string;
  readonly userId: string;
  readonly channel: ChannelId;
  readonly externalId: string;
  readonly subjectHash: string;
  readonly market: string;
  /** Where the link that opened it pointed, if one did. */
  readonly opening: string | undefined;
  readonly expiresAt: number;
}

export async function planeNow() {
  return (await productionComposition.source.effective()).plane;
}

/** Whether the market has the app on, with the founders' overlay (FD1) already in the plane. */
export function appOn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features.miniApp === true;
}

/** Why an opening was turned away, as a code: never what anyone sent. */
type OpenRefusal =
  | "malformed"
  | "not_telegram"
  | "unknown"
  | "not_admitted"
  | "paused"
  | "off"
  | "spent";

export type OpenOutcome =
  | {
      readonly ok: true;
      readonly token: string;
      readonly expiresAt: number;
      readonly opening: string | undefined;
    }
  | {
      readonly ok: "code";
      readonly token: string;
      readonly code: string;
      readonly minutes: number;
      readonly channel: ChannelId;
    }
  | { readonly ok: false; readonly code: OpenRefusal };

/** The Telegram account a signed opening names, read only to find whose it is. The adapter checks it. */
function openerOf(initData: string) {
  const raw = new URLSearchParams(initData).get("user");
  if (!raw) return undefined;
  try {
    const parsed = z
      .object({ id: z.union([z.number().int(), z.string().regex(/^\d+$/u)]) })
      .safeParse(JSON.parse(raw));
    return parsed.success ? String(parsed.data.id) : undefined;
  } catch {
    return undefined;
  }
}

/** What Telegram says the link that opened it carried, `startapp`'s value. Checked by the caller. */
function startParameterOf(initData: string) {
  const value = new URLSearchParams(initData).get("start_param");
  return value === null || value.length > 64 ? undefined : value;
}

/**
 * Whether this person is through the door for anything on the web: admitted, and not since
 * revoked, not held by an age check, and not being deleted. The web sign-in asks this too (FCO2).
 */
export async function throughTheDoor(identity: {
  readonly channel: string;
  readonly externalId: string;
  readonly userId: string;
  readonly ageStatus: string;
}): Promise<"not_admitted" | "paused" | undefined> {
  const subject = subjectHash(identity.channel, identity.externalId);
  const [door, erasing] = await Promise.all([
    findOnboarding(db, identity.channel, subject),
    erasureUnderway(db, identity.userId),
  ]);
  if (door?.stage !== "admitted" || door.revokedAt !== null) {
    return "not_admitted";
  }
  if (identity.ageStatus === "minor" || erasing) return "paused";
  return undefined;
}

/**
 * Whether this person may have the app: through the door, and in a market where it is on. Every way
 * the app opens asks it, a connect page's button's finish too (`finishConnectFromApp`, SXSY4-6).
 */
export async function mayOpen(identity: {
  readonly channel: string;
  readonly externalId: string;
  readonly userId: string;
  readonly market: string;
  readonly ageStatus: string;
}): Promise<"not_admitted" | "paused" | "off" | undefined> {
  const refused = await throughTheDoor(identity);
  if (refused) return refused;
  if (!appOn(await planeNow(), identity.market)) return "off";
  return undefined;
}

/**
 * The menu button's opening, or a one-time link's button inside Telegram. A link is spent only by
 * the account it was sent to, so a stranger who opens a forwarded one spends nothing and sees
 * nothing (CX19's rule, kept for links).
 */
export async function openFromTelegram(input: {
  readonly initData: string;
  readonly linkToken?: string | undefined;
  readonly now: number;
}): Promise<OpenOutcome> {
  const opener = openerOf(input.initData);
  if (opener === undefined) return { ok: false, code: "malformed" };
  const identity = await findChannelIdentity(db, "telegram", opener);
  if (!identity) return { ok: false, code: "unknown" };
  const subject = subjectHash("telegram", opener);
  const verdict = await productionComposition
    .stackFor(identity.market)
    .channel.verifyAppOpen?.(
      {
        channel: "telegram",
        initData: input.initData,
        expectedUserId: opener,
        now: input.now,
      },
      {
        market: identity.market,
        signal: AbortSignal.timeout(3000),
        // Whose opening this is, so a market that serves only some people serves them (LB2).
        correlationHash: subject,
      }
    )
    .catch((cause: unknown) => {
      logFailure("app open", cause);
      return undefined;
    });
  if (verdict?.ok !== true) return { ok: false, code: "malformed" };
  const refused = await mayOpen(identity);
  if (refused) return { ok: false, code: refused };
  let opening = startParameterOf(input.initData);
  if (input.linkToken !== undefined) {
    const link = await claimAppLink(db, input.linkToken, new Date(input.now), {
      channel: "telegram",
      externalId: opener,
    });
    if (!link || link.userId !== identity.userId) {
      return { ok: false, code: "spent" };
    }
    opening = link.opening;
  }
  const session = await openAppSession(db, {
    userId: identity.userId,
    channel: "telegram",
    externalId: opener,
    subjectHash: subject,
    market: identity.market,
    via: input.linkToken === undefined ? "menu" : "link",
    opening,
    now: input.now,
  });
  return {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt.getTime(),
    opening,
  };
}

/**
 * A one-time link opened with nothing to say who opened it: spent by this press, and holding a
 * session that opens nothing until its code comes back from the owner's own chat.
 */
export async function openFromLink(input: {
  readonly linkToken: string;
  readonly now: number;
}): Promise<OpenOutcome> {
  const link = await claimAppLink(db, input.linkToken, new Date(input.now));
  if (!link) return { ok: false, code: "spent" };
  const channel = channelIdSchema.safeParse(link.channel);
  if (!channel.success) return { ok: false, code: "unknown" };
  const identity = await findChannelIdentity(db, channel.data, link.externalId);
  if (!identity || identity.userId !== link.userId) {
    return { ok: false, code: "unknown" };
  }
  const refused = await mayOpen(identity);
  if (refused) return { ok: false, code: refused };
  const session = await openAppSession(db, {
    userId: identity.userId,
    channel: channel.data,
    externalId: link.externalId,
    subjectHash: subjectHash(channel.data, link.externalId),
    market: identity.market,
    via: "code",
    opening: link.opening,
    now: input.now,
  });
  const held = await holdForConfirmation(db, {
    id: session.id,
    userId: identity.userId,
    kind: "vault",
    now: input.now,
  });
  return {
    ok: "code",
    token: session.token,
    code: shownCode(held.code),
    minutes: held.minutes,
    channel: channel.data,
  };
}

export type SessionCheck =
  | { readonly ok: true; readonly person: AppPerson }
  | { readonly ok: false; readonly code: "gone" | "waiting" | "off" };

/** The person a session token stands for, while it lasts, is confirmed, and the app is on. */
export async function sessionOf(
  token: string,
  now: number
): Promise<SessionCheck> {
  const found = await readAppSession(db, token, new Date(now));
  if (!found) return { ok: false, code: "gone" };
  if (!found.confirmed) return { ok: false, code: "waiting" };
  const { row } = found;
  const channel = channelIdSchema.safeParse(row.channel);
  if (!channel.success) return { ok: false, code: "gone" };
  if (!appOn(await planeNow(), row.market)) return { ok: false, code: "off" };
  // Still through the door, as at the opening: an age stop, a stop or a deletion since it opened
  // ends what this session can do, as they were told it stopped (A2B6).
  const identity = await findChannelIdentity(db, row.channel, row.externalId);
  if (!identity || (await throughTheDoor(identity)) !== undefined) {
    return { ok: false, code: "off" };
  }
  return {
    ok: true,
    person: {
      sessionId: row.id,
      userId: row.userId,
      channel: channel.data,
      externalId: row.externalId,
      subjectHash: row.subjectHash,
      market: row.market,
      opening: row.opening ?? undefined,
      expiresAt: row.expiresAt.getTime(),
    },
  };
}
