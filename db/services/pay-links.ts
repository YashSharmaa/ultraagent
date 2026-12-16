/**
 * The rows behind `/pay/<token>` (`schema/finishing.ts`, decision FN6): a UPI payment handed to a
 * person's own UPI app. The token goes to its owner once, in their chat, and only its hash stays.
 * Opening it shows the payee and the amount and opens their app; it moves no money, so it can be
 * opened again until it expires, a day after it was made.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, lte } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { payLinks } from "../schema/finishing";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;
const payLinkHours = 24;

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function mintPayLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: PgDatabase<TQuery, TSchema>,
  input: Omit<
    typeof payLinks.$inferInsert,
    "id" | "tokenHash" | "createdAt" | "expiresAt" | "openedAt"
  > & { readonly now: number }
) {
  const token = randomBytes(32).toString("base64url");
  const { now, ...row } = input;
  const [made] = await database
    .insert(payLinks)
    .values({
      ...row,
      tokenHash: tokenHash(token),
      createdAt: new Date(now),
      expiresAt: new Date(now + payLinkHours * 3_600_000),
    })
    .returning();
  if (!made) throw new Error("The payment link could not be kept.");
  return { token, row: made };
}

/** The payment behind a token, while it lasts. A token of the wrong shape asks nothing. */
export async function readPayLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: PgDatabase<TQuery, TSchema>, token: string, now: number) {
  if (!tokenPattern.test(token)) return undefined;
  const [row] = await database
    .select()
    .from(payLinks)
    .where(
      and(
        eq(payLinks.tokenHash, tokenHash(token)),
        gt(payLinks.expiresAt, new Date(now))
      )
    )
    .limit(1);
  return row;
}

export async function markPayLinkOpened<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: PgDatabase<TQuery, TSchema>, id: string, now: number) {
  await database
    .update(payLinks)
    .set({ openedAt: new Date(now) })
    .where(eq(payLinks.id, id));
}

/** Every payment link of theirs still kept, newest first, for their export. */
export async function payLinksOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: PgDatabase<TQuery, TSchema>, userId: string) {
  return database
    .select({
      payeeAddress: payLinks.payeeAddress,
      payeeName: payLinks.payeeName,
      amountMinor: payLinks.amountMinor,
      currency: payLinks.currency,
      note: payLinks.note,
      source: payLinks.source,
      site: payLinks.site,
      createdAt: payLinks.createdAt,
      expiresAt: payLinks.expiresAt,
      openedAt: payLinks.openedAt,
    })
    .from(payLinks)
    .where(eq(payLinks.userId, userId))
    .orderBy(desc(payLinks.createdAt));
}

/** The retention run: a payment link is kept a day, then it and its row go. */
export async function purgeExpiredPayLinks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: PgDatabase<TQuery, TSchema>, now: Date) {
  const gone = await database
    .delete(payLinks)
    .where(lte(payLinks.expiresAt, now))
    .returning({ id: payLinks.id });
  return gone.length;
}
