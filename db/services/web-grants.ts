/**
 * Minting and spending the one-time links in `schema/web-grants.ts`. A link preview fetches every
 * link it sees, so nothing here runs on a GET: the page shows a button, and only that button's
 * POST spends the link. It takes its database handle, as the other operator services do.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lte } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { session } from "../schema/auth";
import { webGrants } from "../schema/web-grants";
import type { AuditDatabase } from "./audit/ledger";

/** Long enough to find the phone and tap, and no longer. */
const grantMinutes = 10;

/** What a token looks like, so a bad one is turned away with no query. */
const webGrantTokenPattern = /^[A-Za-z0-9_-]{43}$/u;

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The token goes to the person and nowhere else: its hash is what is kept. Whoever calls this
 * sends it to them directly, because a model that has read it could be talked into repeating it.
 */
export async function mintWebGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly target: string;
    readonly now: number;
  }
) {
  const token = randomBytes(32).toString("base64url");
  await database.insert(webGrants).values({
    tokenHash: tokenHash(token),
    userId: input.userId,
    target: input.target,
    expiresAt: new Date(input.now + grantMinutes * 60_000),
  });
  return { token, minutes: grantMinutes };
}

/**
 * Whose link this is and where it lands, without spending it, so the page can say whose chat it
 * opens and what it opens.
 */
export async function webGrantOwner<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, now: Date) {
  if (!webGrantTokenPattern.test(token)) return undefined;
  const [row] = await database
    .select({ userId: webGrants.userId, target: webGrants.target })
    .from(webGrants)
    .where(
      and(
        eq(webGrants.tokenHash, tokenHash(token)),
        isNull(webGrants.usedAt),
        gt(webGrants.expiresAt, now)
      )
    )
    .limit(1);
  return row;
}

/** Good once, inside its time. Of two taps, one gets in and the other is told it has gone. */
export async function claimWebGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, token: string, now: Date) {
  if (!webGrantTokenPattern.test(token)) return undefined;
  const [row] = await database
    .update(webGrants)
    .set({ usedAt: now })
    .where(
      and(
        eq(webGrants.tokenHash, tokenHash(token)),
        isNull(webGrants.usedAt),
        gt(webGrants.expiresAt, now)
      )
    )
    .returning({ userId: webGrants.userId, target: webGrants.target });
  return row;
}

/** Links past their time and the browser sessions they opened, for the retention job. */
export async function purgeEndedWebGrants<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const grants = await database
    .delete(webGrants)
    .where(lte(webGrants.expiresAt, now))
    .returning({ id: webGrants.tokenHash });
  const sessions = await database
    .delete(session)
    .where(lte(session.expiresAt, now))
    .returning({ id: session.id });
  return grants.length + sessions.length;
}
