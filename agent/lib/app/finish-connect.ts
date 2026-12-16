/**
 * A connection finished from Telegram's own signed opening, with nothing sent in the chat as theirs
 * (decision SXSY4-3, minimal onboarding with as few taps as possible, which amends FX15 for this
 * one way in). The code page's button opens the
 * bot's own app in their chat with the code as its start parameter (`sendCodeLink`, where BotFather
 * has a Main Mini App and their chat's market has the app on), and the app's page posts what
 * Telegram handed it (`initData`) here.
 *
 * It finishes only where all of this holds, and nothing is spent or said otherwise:
 * - the opening is Telegram's, for this bot: its HMAC under the key the bot's token derives, checked
 *   by the adapter that holds the token (`verifyAppOpen`), fresh within 10 minutes of its
 *   `auth_date`, and naming the account that opened it;
 * - that account is someone through the door (admitted, not paused, not being deleted), in a market
 *   whose app is on (`features.miniApp`, AP1), the one condition every way the app opens asks
 *   (`mayOpen`, SXSY4-6): in a market with it off nothing finishes here, and its code pages keep
 *   the start link;
 * - the code it carries waits for that person, for a link sent to that very chat: the held row's
 *   chat is this account's own (`waitingCodeState`), so a code for a link sent to another chat of
 *   theirs finishes only there.
 * A code that is none of theirs counts against what waits, as one sent in the chat does (FX15).
 *
 * Then the code goes on as theirs from that chat, through the same steps as a code sent there
 * (`acceptInboundMessage`): the grant is confirmed once by `confirmByCode`, "connected" rides the
 * turn that runs on it, the call their link named goes on its answer (MZ1), and the turn picks
 * their ask back up (RH5). Telegram's own chat shows nothing from them, so "/start" never appears.
 *
 * Why the code still travels: the opening proves who has the chat, not who signed in at the vendor.
 * A link forwarded to someone else is signed in to there, so only the code shown on the page their
 * sign-in returned to can carry it to the chat. An opening made at the link itself, before the
 * sign-in, would let a link's owner hand that page on and take the account of whoever signs in.
 *
 * Nothing here logs an opening, a code or anything the page posts.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import {
  confirmByCode,
  startPayloadOf,
  waitingCodeState,
} from "@db/services/confirmations";
import { findChannelIdentity } from "@db/services/messaging";
import { acceptInboundMessage } from "../messaging/inbound";
import type { TurnSender } from "../messaging/inbound";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { mayOpen } from "./session";

/** A start parameter that carries a code, as the code page's button makes it (`startPayloadOf`). */
const codePayload = /^LINK-(\d{6})$/u;

/** Why an opening finished nothing, as a code: never what anyone sent. */
type FinishRefusal =
  | "malformed"
  | "unknown"
  | "unproven"
  | "not_admitted"
  | "paused"
  | "off"
  | "ended"
  | "wrong_code"
  | "other_chat"
  | "closed";

const openerSchema = z.object({
  id: z.union([z.number().int(), z.string().regex(/^\d+$/u)]),
});

/**
 * Who an opening names, the code its start parameter carries and its signature, read only to find
 * whose it is: the adapter checks all of it before anything is done.
 */
function openingOf(initData: string) {
  const params = new URLSearchParams(initData);
  const user = params.get("user");
  const code = codePayload.exec(params.get("start_param") ?? "")?.[1];
  const signature = params.get("hash") ?? "";
  if (!user || code === undefined || !/^[0-9a-f]{64}$/u.test(signature)) {
    return undefined;
  }
  try {
    const opener = openerSchema.safeParse(JSON.parse(user));
    return opener.success
      ? { opener: String(opener.data.id), code, signature }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Finish what the code in a signed opening of the bot's own app was shown for. `work` is the code's
 * turn, for the caller to run beside its answer; undefined where the code's own steps already
 * answered it (a copy of an opening already taken).
 */
export async function finishConnectFromApp(input: {
  readonly initData: string;
  readonly now: number;
  /** How a turn starts in their chat with no webhook in hand. */
  readonly sender: (conversationId: string) => TurnSender;
}): Promise<
  | { readonly ok: true; readonly work: (() => Promise<void>) | undefined }
  | { readonly ok: false; readonly code: FinishRefusal }
> {
  const opened = openingOf(input.initData);
  if (!opened) return { ok: false, code: "malformed" };
  const identity = await findChannelIdentity(db, "telegram", opened.opener);
  if (!identity) return { ok: false, code: "unknown" };
  const subject = subjectHash("telegram", opened.opener);
  const verdict = await productionComposition
    .stackFor(identity.market)
    .channel.verifyAppOpen?.(
      {
        channel: "telegram",
        initData: input.initData,
        expectedUserId: opened.opener,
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
      logFailure("app finish", cause);
      return undefined;
    });
  if (verdict?.ok !== true) return { ok: false, code: "unproven" };
  // Before any code is read: where the app is off, nothing waits here to be spent or counted.
  const refused = await mayOpen(identity);
  if (refused !== undefined) return { ok: false, code: refused };
  const now = new Date(input.now);
  const waiting = await waitingCodeState(db, {
    userId: identity.userId,
    code: opened.code,
    now,
  });
  if (waiting.state === "none") return { ok: false, code: "ended" };
  if (waiting.state === "other") {
    // None of theirs: a miss against what waits, as a code sent in the chat is (FX15).
    await confirmByCode(db, {
      userId: identity.userId,
      code: opened.code,
      now,
    });
    return { ok: false, code: "wrong_code" };
  }
  if (waiting.subjectHash !== subject) return { ok: false, code: "other_chat" };
  const door = await openDoor(productionComposition, "telegram");
  if (!door) return { ok: false, code: "closed" };
  // One opening is one message: a copy of the same post is the same event, answered once.
  const id = `app-start-${createHash("sha256").update(opened.signature).digest("hex").slice(0, 32)}`;
  const conversation = {
    channel: "telegram" as const,
    conversationId: opened.opener,
  };
  const work = await acceptInboundMessage({
    door,
    message: {
      type: "message.in",
      conversation,
      eventId: id,
      occurredAt: now.toISOString(),
      message: { conversation, messageId: id },
      senderId: opened.opener,
      transport: "telegram",
      text: `/start ${startPayloadOf(opened.code)}`,
      attachments: [],
    },
    sender: input.sender,
    receivedAt: input.now,
  });
  return { ok: true, work };
}
