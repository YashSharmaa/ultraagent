/**
 * Signing in on the web with a number and a code sent to the person's own chat (the face round,
 * decisions FCO1 to FCO6). A browser asks with a number; this keeps one attempt for it, held in
 * Better Auth's own `verification` table (no new table, FCO3): the hash of the number, whose account
 * it is (or nobody's, kept exactly like a real one, so nothing tells the two apart), and the hash of
 * the code. The browser holds the attempt's token in a cookie of its own, and the code's hash is
 * keyed to that token, so the code works only in the browser that asked, once, for 10 minutes, with
 * five wrong tries before it stops. The comparison is in constant time. It takes its database
 * handle, as the other operator services do.
 */
import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { and, asc, eq, gt, isNotNull, like, lte } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { session, verification } from "../schema/auth";
import { channelIdentities } from "../schema/messaging";
import type { AuditDatabase } from "./audit/ledger";

// These two stay here, not in config/settings.ts: db/ imports no config, by the layer law.
/** Long enough to switch to the chat, read the code and come back, and no longer. */
export const signInMinutes = 10;
/** Wrong codes before the attempt stops working and a new one has to be asked for. */
export const signInTries = 5;

/** What the browser's cookie holds: 32 random bytes, base64url. Anything else is turned away. */
const signInTokenPattern = /^[A-Za-z0-9_-]{43}$/u;

const identifierPrefix = "web-sign-in:";

/**
 * Which door an attempt is for: the person's own account, or a founder's sitting on the operator
 * console (the registry design's D1, step 2; decision PRG117). The two keep their attempts apart by
 * the identifier's prefix (both under `web-sign-in:`, so one purge takes both) and by what the
 * code's hash is keyed to, so a code sent for one door opens nothing at the other, and a console
 * code opens only the sitting that asked for it.
 */
export type SignInDoor =
  | { readonly kind: "account" }
  | { readonly kind: "console"; readonly sitting: string };

const accountDoor: SignInDoor = { kind: "account" };

const attemptSchema = z.strictObject({
  /** The number's keyed hash, never the number. */
  number: z.string().min(1),
  /** Whose account the code opens, or null for a number with none (still kept, never said). */
  userId: z.string().min(1).nullable(),
  /** The code's hash, keyed to the browser's token, which this table never holds. */
  code: z.string().regex(/^[0-9a-f]{64}$/u),
  misses: z.number().int().min(0),
  /**
   * What the code says yes to: signing in (an attempt kept before this field is one), or deleting
   * the account of a browser already signed in (ACW5). A code made for one never answers the other.
   */
  purpose: z.enum(["erase"]).optional(),
});

/** What an attempt's code is for: a sign-in, or the yes to delete a signed-in person's account. */
export type CodePurpose = "sign-in" | "erase";

/** A stored attempt read back, or nothing if it is not one. */
function attemptOf(text: string) {
  try {
    const parsed = attemptSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function identifierOf(token: string, door: SignInDoor = accountDoor) {
  const prefix =
    door.kind === "account" ? identifierPrefix : `${identifierPrefix}console:`;
  return `${prefix}${createHash("sha256").update(token).digest("hex")}`;
}

function codeHashOf(token: string, code: string, door: SignInDoor) {
  const keyedTo =
    door.kind === "account"
      ? "web-sign-in"
      : `console-sign-in\u0000${door.sitting}`;
  return createHash("sha256")
    .update(`${keyedTo}\u0000${token}\u0000${code}`)
    .digest("hex");
}

/**
 * A new attempt for a browser, and the code to send to the chat, if there is a chat to send it to.
 * A browser that asked before gives its old token, and that attempt goes, so a browser holds one.
 */
export async function openSignInAttempt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly numberHash: string;
    readonly userId: string | undefined;
    readonly now: number;
    readonly replacing?: string | undefined;
    readonly purpose?: CodePurpose;
    /** The person's account by default; a founder's console sitting otherwise (PRG117). */
    readonly door?: SignInDoor | undefined;
  }
) {
  const door = input.door ?? accountDoor;
  if (
    input.replacing !== undefined &&
    signInTokenPattern.test(input.replacing)
  ) {
    await database
      .delete(verification)
      .where(eq(verification.identifier, identifierOf(input.replacing, door)));
  }
  const token = randomBytes(32).toString("base64url");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const id = randomUUID();
  const attempt: z.infer<typeof attemptSchema> = {
    number: input.numberHash,
    userId: input.userId ?? null,
    code: codeHashOf(token, code, door),
    misses: 0,
  };
  // A sign-in attempt is kept as it always was; only a delete's carries its purpose (ACW5).
  if (input.purpose === "erase") attempt.purpose = "erase";
  await database.insert(verification).values({
    id,
    identifier: identifierOf(token, door),
    value: JSON.stringify(attemptSchema.parse(attempt)),
    expiresAt: new Date(input.now + signInMinutes * 60_000),
  });
  return { id, token, code, minutes: signInMinutes };
}

/** Whether a browser's attempt is still waiting for its code, to show the code page or not. */
export async function signInAttemptWaiting<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, now: Date) {
  if (!signInTokenPattern.test(token)) return false;
  const [row] = await database
    .select({ id: verification.id })
    .from(verification)
    .where(
      and(
        eq(verification.identifier, identifierOf(token)),
        gt(verification.expiresAt, now)
      )
    )
    .limit(1);
  return row !== undefined;
}

type SignInCheck =
  /** No attempt for this browser, or it ran out, or it was used. */
  | { readonly outcome: "gone" }
  | { readonly outcome: "wrong"; readonly left: number }
  /** The fifth wrong code: the attempt is gone. */
  | { readonly outcome: "locked" }
  /** The right code, now spent. A number with no account never gets here with a user. */
  | { readonly outcome: "right"; readonly userId: string | undefined };

/**
 * A code typed in the browser that holds `token`. Read and changed under one lock, so two tries at
 * once count as two and a right code opens once. The right code is deleted with its attempt.
 */
export async function checkSignInCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly code: string;
    readonly now: Date;
    readonly purpose?: CodePurpose;
    /** The person's account by default; a founder's console sitting otherwise (PRG117). */
    readonly door?: SignInDoor | undefined;
  }
): Promise<SignInCheck> {
  const door = input.door ?? accountDoor;
  if (!signInTokenPattern.test(input.token)) return { outcome: "gone" };
  const typed = /^\d{6}$/u.test(input.code) ? input.code : "";
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, identifierOf(input.token, door)),
          gt(verification.expiresAt, input.now)
        )
      )
      .limit(1)
      .for("update");
    if (!row) return { outcome: "gone" } as const;
    const attempt = attemptOf(row.value);
    if (attempt === undefined) {
      await tx.delete(verification).where(eq(verification.id, row.id));
      return { outcome: "gone" } as const;
    }
    // A code made for the other purpose answers nothing here, and is left as it was (ACW5).
    if ((attempt.purpose ?? "sign-in") !== (input.purpose ?? "sign-in")) {
      return { outcome: "gone" } as const;
    }
    // Both sides are 32 bytes of hash, so the comparison takes the same time whatever was typed.
    const right = timingSafeEqual(
      Buffer.from(codeHashOf(input.token, typed, door), "hex"),
      Buffer.from(attempt.code, "hex")
    );
    if (right && typed !== "") {
      await tx.delete(verification).where(eq(verification.id, row.id));
      return {
        outcome: "right",
        userId: attempt.userId ?? undefined,
      } as const;
    }
    const misses = attempt.misses + 1;
    if (misses >= signInTries) {
      await tx.delete(verification).where(eq(verification.id, row.id));
      return { outcome: "locked" } as const;
    }
    await tx
      .update(verification)
      .set({ value: JSON.stringify({ ...attempt, misses }) })
      .where(eq(verification.id, row.id));
    return { outcome: "wrong", left: signInTries - misses } as const;
  });
}

/** The attempt a browser gave up on, gone at once: signing out, or starting again. */
export async function dropSignInAttempt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  token: string,
  door: SignInDoor = accountDoor
) {
  if (!signInTokenPattern.test(token)) return;
  await database
    .delete(verification)
    .where(eq(verification.identifier, identifierOf(token, door)));
}

/**
 * Signing out: every web session of this person ends, on every browser, with the code rows that
 * confirmed them (they go with their session). The chat is not a session and is not touched.
 */
export async function endWebSessionsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const ended = await database
    .delete(session)
    .where(eq(session.userId, userId))
    .returning({ id: session.id });
  return ended.length;
}

/** Attempts past their time, for the retention job beside the links' own. */
export async function purgeEndedSignIns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        like(verification.identifier, `${identifierPrefix}%`),
        lte(verification.expiresAt, now)
      )
    )
    .returning({ id: verification.id });
  return rows.length;
}

/**
 * The ways of reaching someone whose number this is, proven by their own chat (a contact shared,
 * or the number the message came from), oldest first: a number can stand behind one account per
 * channel, and the sign-in takes the first whose person is through the door (FCO2).
 */
export async function provenIdentitiesOfNumber<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, e164: string) {
  return database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
      userId: channelIdentities.userId,
      market: channelIdentities.market,
      ageStatus: channelIdentities.ageStatus,
    })
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.phoneE164, e164),
        isNotNull(channelIdentities.phoneVerifiedAt)
      )
    )
    .orderBy(asc(channelIdentities.createdAt))
    .limit(8);
}

/** The person's first way of reaching them, for a signed-in browser to act as them. */
export async function firstIdentityOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
      userId: channelIdentities.userId,
      market: channelIdentities.market,
      ageStatus: channelIdentities.ageStatus,
      phoneE164: channelIdentities.phoneE164,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId))
    .orderBy(asc(channelIdentities.createdAt))
    .limit(1);
  return row;
}
