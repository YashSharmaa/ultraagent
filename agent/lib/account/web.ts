/**
 * The web account (the face round, decisions FCO1 to FCO12): who a number belongs to, sending its
 * sign-in code to their own chat, and who a signed-in browser is. A browser is someone only through
 * a Better Auth session that is confirmed (by a one-time link's code from their chat, or by the
 * code their chat was sent, typed into that same browser), and only while they are through the
 * door: admitted, not paused, not being deleted. Nothing here logs a number, a code or a token.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import { waitlistAnswer } from "@core/compliance/blocks";
import { marketStanding } from "@core/compliance/ladder";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import { fillName } from "@core/turn/entry";
import { accountCopy } from "@config/copy";
import { db } from "@db";
import { getAuthSession } from "@db/services/auth/session";
import { sessionConfirmed } from "@db/services/confirmations";
import { latestDirectConversationOf } from "@db/services/proactive-help";
import { spentPlaceHolds } from "@db/services/beta";
import {
  homeMarketOf,
  ownMarketTakesTesters,
  seatHolds,
} from "@core/beta/invite";
import { subjectHash as keyedHash } from "@shared/identity/subject-hash";
import {
  firstIdentityOf,
  provenIdentitiesOfNumber,
} from "@db/services/web-sign-in";
import { throughTheDoor } from "../app/session";
import type { AppPerson } from "../app/session";
import { deliverWorkResult } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";

/**
 * Where the number's country stands, which anyone may know: it says nothing about an account. A
 * country that is not open says whether its market keeps a list, the /waitlist page's own answer
 * (`waitlistAnswer`), so the sign-in offers a list and a rollout only where there is one (UIV3).
 */
type NumberMarket =
  | { readonly open: true; readonly market: string }
  | { readonly open: false; readonly list: boolean };

/**
 * Whether the number's country is one the product serves at all. A market at `internal` or `beta`
 * still serves the people it lists, so only a market closed to everyone answers `false` (FCO5); who
 * is listed is the account's own gate, and that is never said before sign-in.
 */
export async function numberMarketOf(e164: string): Promise<NumberMarket> {
  const { plane, signoffs } = await productionComposition.source.effective();
  const resolved = resolveMarketForPhone(plane, e164);
  if (resolved.outcome !== "market") return { open: false, list: false };
  const world = { plane, signoffs, now: Date.now() };
  const standing = marketStanding(world, resolved.market).status;
  if (
    standing === "live" ||
    ownMarketTakesTesters(plane, resolved.market, standing)
  ) {
    return { open: true, market: resolved.market };
  }
  // A number seated in the market of places alone signs in there, while its seat holds (CBA12):
  // its own country's market takes nobody, and the account's own gate still decides who is in.
  const home = homeMarketOf(plane);
  if (
    home !== undefined &&
    seatHolds(plane, home, resolved.market) &&
    (await spentPlaceHolds(db, {
      numberHash: keyedHash("waitlist", e164),
      market: home,
    }).catch(() => false))
  ) {
    return { open: true, market: home };
  }
  return {
    open: false,
    list: waitlistAnswer(world, resolved.market) === "keep",
  };
}

/**
 * Whose account a sign-in with this number opens: the first person behind it, by a number their
 * own chat proved, who is through the door. Undefined for anyone else, and the page that asked is
 * told exactly the same either way.
 */
export async function numberOwnerOf(e164: string) {
  const identities = await provenIdentitiesOfNumber(db, e164);
  for (const identity of identities) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Oldest first, and the first through wins.
    const refused = await throughTheDoor(identity);
    if (refused === undefined) return identity.userId;
  }
  return undefined;
}

/** The words each kind of code goes in, keyed as its delivery is. */
const codeCopyOf = {
  "sign-in": accountCopy.chatCode,
  erase: accountCopy.chatEraseCode,
  "console-sign-in": accountCopy.consoleChatCode,
} as const;

/**
 * What a code is for. The yes to delete an account says so whatever door asked (ACW5), and a
 * founder's sign-in to the operator console says it is one (PRG117).
 */
function codeUseOf(input: {
  readonly purpose?: "sign-in" | "erase";
  readonly door?: "account" | "console" | undefined;
}): keyof typeof codeCopyOf {
  if (input.purpose === "erase") return "erase";
  return input.door === "console" ? "console-sign-in" : "sign-in";
}

/**
 * The code, into the chat they last wrote in that is theirs alone, as an answer to what they just
 * asked for: quiet hours and the day's cap do not hold it, and what stops any word to them does. A
 * founder's code for the operator console says what it is for, in words of its own, so it is never
 * mistaken for a sign-in to their own account (decision PRG117).
 */
export async function sendSignInCode(input: {
  readonly userId: string;
  readonly attemptId: string;
  readonly code: string;
  readonly minutes: number;
  /** What the code is for: signing in, or the yes to delete their account (ACW5). */
  readonly purpose?: "sign-in" | "erase";
  /** Where a sign-in code opens: their own account, or a founder's operator console (PRG117). */
  readonly door?: "account" | "console" | undefined;
}) {
  const conversationId = await latestDirectConversationOf(db, input.userId);
  if (conversationId === undefined) return false;
  const { plane } = await productionComposition.source.effective();
  const use = codeUseOf(input);
  const text = fillName(plane, codeCopyOf[use])
    .replaceAll("{{code}}", `${input.code.slice(0, 3)} ${input.code.slice(3)}`)
    .replaceAll("{{minutes}}", String(input.minutes));
  const reached = await deliverWorkResult({
    conversationId,
    key: `${use}:${input.attemptId}`,
    text,
    requestedAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("sign-in code", cause);
    return undefined;
  });
  return reached !== undefined && "outcome" in reached
    ? reached.outcome === "sent"
    : false;
}

/** A signed-in browser's person, as the Mini App's actions take one, with whose chat it is. */
export interface WebPerson extends AppPerson {
  /** The session's own token, for a fresh sign-in to replace it (FCO4). */
  readonly sessionToken: string;
  readonly chat: {
    readonly channel: ChannelId;
    readonly phoneE164: string | null;
  };
}

/**
 * Who a request's browser is: a confirmed session, for a person still through the door. Anything
 * else, including a session still waiting for its code, is nobody.
 */
export async function webPersonOf(
  headers: Headers
): Promise<WebPerson | undefined> {
  const found = await sessionOfHeaders(headers);
  if (!found) return undefined;
  const { id: sessionId, token, expiresAt } = found.session;
  if (!(await sessionConfirmed(db, sessionId))) return undefined;
  const identity = await firstIdentityOf(db, found.user.id);
  if (!identity) return undefined;
  const channel = channelIdSchema.safeParse(identity.channel);
  if (!channel.success) return undefined;
  if ((await throughTheDoor(identity)) !== undefined) return undefined;
  return {
    sessionId,
    sessionToken: token,
    userId: identity.userId,
    channel: channel.data,
    externalId: identity.externalId,
    subjectHash: subjectHash(channel.data, identity.externalId),
    market: identity.market,
    opening: undefined,
    expiresAt: expiresAt.getTime(),
    chat: { channel: channel.data, phoneE164: identity.phoneE164 },
  };
}

/** What Better Auth says of a session, read for the parts the account uses. */
const sessionSchema = z
  .object({
    user: z.object({ id: z.string().min(1) }).loose(),
    session: z
      .object({
        id: z.string().min(1),
        token: z.string().min(1),
        expiresAt: z.coerce.date(),
      })
      .loose(),
  })
  .loose();

async function sessionOfHeaders(headers: Headers) {
  const found = await getAuthSession(headers).catch(() => null);
  const parsed = sessionSchema.safeParse(found);
  return parsed.success ? parsed.data : undefined;
}

/** The browser's session, confirmed or not, for a sign-in to replace or a sign-out to end. */
export async function webSessionOf(headers: Headers) {
  const found = await sessionOfHeaders(headers);
  return found === undefined
    ? undefined
    : { userId: found.user.id, token: found.session.token };
}
