/**
 * The sign-up page's code by text message, in the database (the founder, 2026-11-26; decisions SMS1
 * to SMS6, SMS11). Held, as the web sign-in's attempts are (FCO3), in Better Auth's own
 * `verification` table, so no new table: one attempt per page, named by the hash of the page's watch
 * token, with the keyed hash of the number it was sent to, the hash of the code keyed to that token
 * (which this table never holds), the wrong tries so far and where the number puts them. So a code
 * works only in the page that asked, for the number it was sent to, once, until it runs out or the
 * number is proved in another page, and stops after its last wrong try. The comparison is in
 * constant time. Beside them, by the number's
 * keyed hash, the vendor's reference for the latest code that number was sent, for as long as the
 * vendor may still hold it pending, so the next code to it, from any page, lets that one go first.
 *
 * The right code proves the number, and the chat link the page then shows carries that proof to
 * the chat that opens it: the number, sealed under this deployment's encryption secret on a key used
 * for nothing else, beside the link's start token's hash, until the link runs out or that chat's yes
 * under the words that name it takes it, once (`takeProvedNumber`). It takes its database handle, as
 * the other services do, and how long a code lasts and how many tries it takes come from its caller
 * (`signUpCode` in `config/settings.ts`), since db/ imports no config.
 */
import {
  createHash,
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { and, eq, gt, inArray, like, lte, or } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { afterWrongTry } from "@core/portal/code";
import type { CodeCheck } from "@core/portal/code";
import { verification } from "../schema/auth";
import { openDetail, sealDetail } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";

const codePrefix = "sign-up-code:";
const proofPrefix = "sign-up-proof:";
const sentPrefix = "sign-up-sent:";

/** The page's watch token: 24 random bytes, base64url, as `mintVisit` makes it. */
const watchPattern = /^[A-Za-z0-9_-]{32}$/u;

const attemptSchema = z.strictObject({
  /** The number's keyed hash, never the number. */
  number: z.string().min(1),
  /** The code's hash, keyed to the page's watch token, which this table never holds. */
  code: z.string().regex(/^[0-9a-f]{64}$/u),
  misses: z.number().int().min(0),
  market: z.string().min(1),
  country: z.string().regex(/^[A-Z]{2}$/u),
  /** The vendor's reference for the send, for its feedback once the code is right. */
  reference: z.string().max(64).optional(),
  /** When the code went, epoch ms, so the page's resend gap holds on the server too. */
  sentAt: z.number().int(),
});

function attemptOf(text: string) {
  try {
    const parsed = attemptSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The vendor's reference for the latest code a number was sent (SMS11). */
const sentSchema = z.strictObject({ reference: z.string().min(1).max(64) });

function sentIdentifierOf(numberHash: string) {
  return `${sentPrefix}${numberHash}`;
}

function codeIdentifierOf(watch: string) {
  return `${codePrefix}${createHash("sha256").update(watch).digest("hex")}`;
}

function proofIdentifierOf(startHash: string) {
  return `${proofPrefix}${startHash}`;
}

function codeHashOf(watch: string, numberHash: string, code: string) {
  return createHash("sha256")
    .update(`sign-up-code\u0000${watch}\u0000${numberHash}\u0000${code}`)
    .digest("hex");
}

/** Under this deployment's encryption secret, on a key used for nothing else. */
function proofKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("sign-up-proof-v1")
    .digest();
}

/** A page's attempt as it stands, or nothing: for the resend gap and the code page. */
export async function signUpCodeWaiting<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, watch: string, now: Date) {
  if (!watchPattern.test(watch)) return undefined;
  const [row] = await database
    .select({ value: verification.value })
    .from(verification)
    .where(
      and(
        eq(verification.identifier, codeIdentifierOf(watch)),
        gt(verification.expiresAt, now)
      )
    )
    .limit(1);
  const attempt = row === undefined ? undefined : attemptOf(row.value);
  return attempt === undefined ? undefined : { sentAt: attempt.sentAt };
}

/**
 * A new code for a page and a number, and the six digits to send. A page holds one: a code it
 * asked before goes, whatever number that one was for.
 */
export async function openSignUpCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly watch: string;
    readonly numberHash: string;
    readonly market: string;
    readonly country: string;
    readonly now: number;
    readonly minutes: number;
  }
) {
  if (!watchPattern.test(input.watch)) {
    throw new TypeError("A sign-up code needs the page's own watch token.");
  }
  const identifier = codeIdentifierOf(input.watch);
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await database.transaction(async (tx) => {
    await tx
      .delete(verification)
      .where(eq(verification.identifier, identifier));
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier,
      value: JSON.stringify(
        attemptSchema.parse({
          number: input.numberHash,
          code: codeHashOf(input.watch, input.numberHash, code),
          misses: 0,
          market: input.market,
          country: input.country,
          sentAt: input.now,
        })
      ),
      expiresAt: new Date(input.now + input.minutes * 60_000),
    });
  });
  return { code };
}

/**
 * The vendor's reference for the code a page was just sent: on the page's attempt, for its feedback
 * once the code is right, and by the number until `expiresAt`, the vendor's own window, so the next
 * code to that number from any page lets this one go first (SMS11). A page's attempt is replaced by
 * its next code, so the number's is the one a new code reads.
 */
export async function noteSignUpCodeReference<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly watch: string;
    readonly numberHash: string;
    readonly reference: string;
    readonly expiresAt: Date;
  }
) {
  if (!watchPattern.test(input.watch)) return;
  const sent = sentSchema.safeParse({ reference: input.reference });
  if (!sent.success) return;
  const identifier = codeIdentifierOf(input.watch);
  const byNumber = sentIdentifierOf(input.numberHash);
  await database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verification)
      .where(eq(verification.identifier, identifier))
      .limit(1)
      .for("update");
    const attempt = row === undefined ? undefined : attemptOf(row.value);
    if (row !== undefined && attempt !== undefined) {
      await tx
        .update(verification)
        .set({
          value: JSON.stringify(
            attemptSchema.parse({ ...attempt, reference: input.reference })
          ),
        })
        .where(eq(verification.id, row.id));
    }
    await tx.delete(verification).where(eq(verification.identifier, byNumber));
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: byNumber,
      value: JSON.stringify(sent.data),
      expiresAt: input.expiresAt,
    });
  });
}

/**
 * The vendor's reference for the latest code this number was sent, while the vendor may still hold
 * that code pending, or nothing (SMS11).
 */
export async function pendingSignUpCodeReference<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, numberHash: string, now: Date) {
  const [row] = await database
    .select({ value: verification.value })
    .from(verification)
    .where(
      and(
        eq(verification.identifier, sentIdentifierOf(numberHash)),
        gt(verification.expiresAt, now)
      )
    )
    .limit(1);
  if (row === undefined) return undefined;
  try {
    const sent = sentSchema.safeParse(JSON.parse(row.value));
    return sent.success ? sent.data.reference : undefined;
  } catch {
    return undefined;
  }
}

/** A code that never went, gone at once, so nothing waits for digits nobody was sent. */
export async function dropSignUpCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, watch: string) {
  if (!watchPattern.test(watch)) return;
  await database
    .delete(verification)
    .where(eq(verification.identifier, codeIdentifierOf(watch)));
}

/**
 * A code typed in the page that holds `watch`, for the number typed there. Read and changed under
 * one lock, so two tries at once count as two and a right code proves once. A number that is not
 * the one the code was sent to counts as a wrong try, said the same way. The right code goes with
 * its attempt, and so does every other page's code still waiting for the number it proved (a
 * reload's, a second tab's), so none of them can prove it again (SMS15); the last wrong one goes
 * with its own.
 */
export async function checkSignUpCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly watch: string;
    readonly numberHash: string;
    readonly code: string;
    readonly now: Date;
    readonly tries: number;
  }
): Promise<CodeCheck> {
  if (!watchPattern.test(input.watch)) return { outcome: "gone" };
  const typed = /^\d{6}$/u.test(input.code) ? input.code : "";
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verification)
      .where(
        and(
          eq(verification.identifier, codeIdentifierOf(input.watch)),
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
    // Both sides are 32 bytes of hash, so the comparison takes the same time whatever was typed,
    // and the typed number is in the hash, so the right code for another number is wrong here.
    const right = timingSafeEqual(
      Buffer.from(codeHashOf(input.watch, input.numberHash, typed), "hex"),
      Buffer.from(attempt.code, "hex")
    );
    if (right && typed !== "" && attempt.number === input.numberHash) {
      await tx.delete(verification).where(eq(verification.id, row.id));
      // The number is proved, so a code it was sent from another page proves nothing more: each
      // page's attempt names its number only inside its value, so they are read here, as many as
      // the code limits let live at once, and those for this number go with this one (SMS15).
      const waiting = await tx
        .select({ id: verification.id, value: verification.value })
        .from(verification)
        .where(like(verification.identifier, `${codePrefix}%`));
      const spent = waiting
        .filter((other) => attemptOf(other.value)?.number === input.numberHash)
        .map((other) => other.id);
      if (spent.length > 0) {
        await tx.delete(verification).where(inArray(verification.id, spent));
      }
      return {
        outcome: "right",
        market: attempt.market,
        country: attempt.country,
        reference: attempt.reference,
      } as const;
    }
    const after = afterWrongTry(attempt.misses, input.tries);
    if (after.outcome === "locked") {
      await tx.delete(verification).where(eq(verification.id, row.id));
      return after;
    }
    await tx
      .update(verification)
      .set({
        value: JSON.stringify({ ...attempt, misses: attempt.misses + 1 }),
      })
      .where(eq(verification.id, row.id));
    return after;
  });
}

/**
 * The proved number, sealed beside the chat link the page shows, until the link runs out. A link
 * given again for the same start replaces its proof.
 */
export async function keepProvedNumber<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly startHash: string;
    readonly e164: string;
    readonly secretEncryptionKey: string;
    readonly expiresAt: Date;
  }
) {
  const identifier = proofIdentifierOf(input.startHash);
  await database.transaction(async (tx) => {
    await tx
      .delete(verification)
      .where(eq(verification.identifier, identifier));
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier,
      value: sealDetail(
        proofKey(input.secretEncryptionKey),
        input.startHash,
        input.e164
      ),
      expiresAt: input.expiresAt,
    });
  });
}

/** A sealed proof opened under this deployment's key, or nothing that does not open as a number. */
function provedNumberIn(
  value: string,
  startHash: string,
  secretEncryptionKey: string
) {
  try {
    const e164 = openDetail(proofKey(secretEncryptionKey), startHash, value);
    return /^\+[1-9]\d{7,14}$/u.test(e164) ? e164 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The proved number behind a link's start, still waiting for its chat, read and not taken: for the
 * ask whose words name it, masked, and whose yes alone may take it (SMS10).
 */
export async function waitingProvedNumber<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly startHash: string;
    readonly secretEncryptionKey: string;
    readonly now: Date;
  }
) {
  const [row] = await database
    .select({ value: verification.value })
    .from(verification)
    .where(
      and(
        eq(verification.identifier, proofIdentifierOf(input.startHash)),
        gt(verification.expiresAt, input.now)
      )
    )
    .limit(1);
  return row === undefined
    ? undefined
    : provedNumberIn(row.value, input.startHash, input.secretEncryptionKey);
}

/**
 * The proved number behind a link's start, taken once: of two chats or two replicas only one gets
 * it, and it is gone from here as it is read. Nothing after it runs out, and nothing that does not
 * open under this deployment's key.
 */
export async function takeProvedNumber<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly startHash: string;
    readonly secretEncryptionKey: string;
    readonly now: Date;
  }
) {
  const [row] = await database
    .delete(verification)
    .where(
      and(
        eq(verification.identifier, proofIdentifierOf(input.startHash)),
        gt(verification.expiresAt, input.now)
      )
    )
    .returning({ value: verification.value });
  return row === undefined
    ? undefined
    : provedNumberIn(row.value, input.startHash, input.secretEncryptionKey);
}

/**
 * Codes, proofs and numbers' references past their time: every minute in the messaging sweep, so a
 * proof no chat took goes within a minute of its link running out, and in the retention job too.
 */
export async function purgeEndedSignUpCodes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(verification)
    .where(
      and(
        or(
          like(verification.identifier, `${codePrefix}%`),
          like(verification.identifier, `${proofPrefix}%`),
          like(verification.identifier, `${sentPrefix}%`)
        ),
        lte(verification.expiresAt, now)
      )
    )
    .returning({ id: verification.id });
  return rows.length;
}
