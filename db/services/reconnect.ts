/**
 * The rows in `schema/reconnect.ts`: when a person last agreed at a provider, and whether a reply
 * of ours has told them the sign-in is about to end (decisions RH10, GPU14).
 */
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { db } from "@db";
import { connectorAccounts } from "@db/schema/connectors";
import { connectorConsents } from "@db/schema/reconnect";

/**
 * They agreed just now: a fresh window, and nothing said about it yet. `provider` is the account
 * row's own key, so each of several accounts at a provider has its own window (WA3).
 */
export async function noteConsent(input: {
  readonly userId: string;
  readonly provider: string;
  readonly at: Date;
}) {
  await db
    .insert(connectorConsents)
    .values({
      userId: input.userId,
      provider: input.provider,
      consentedAt: input.at,
      nudgedAt: null,
    })
    .onConflictDoUpdate({
      target: [connectorConsents.userId, connectorConsents.provider],
      set: { consentedAt: input.at, nudgedAt: null },
    });
}

/**
 * Their reply that needs this account carries the line that it runs out soon (GPU14): claimed once a
 * consent window, so two turns at once say it once. True only for the call that set it: the row's
 * account is active, at the provider under its name, agreed before `agreedBefore`, and not told yet.
 * A row with no consent (connected before RH10) is never claimed.
 */
export async function claimReplyTold(input: {
  readonly userId: string;
  readonly provider: string;
  /** Their own name for the account there (WA3). */
  readonly account: string;
  readonly agreedBefore: Date;
  readonly at: Date;
}) {
  const rows = await db
    .update(connectorConsents)
    .set({ nudgedAt: input.at })
    .from(connectorAccounts)
    .where(
      and(
        eq(connectorConsents.userId, input.userId),
        eq(connectorAccounts.userId, connectorConsents.userId),
        eq(connectorAccounts.provider, connectorConsents.provider),
        sql`(${connectorConsents.provider} = ${input.provider} OR ${connectorConsents.provider} LIKE ${`${input.provider}#%`})`,
        eq(connectorAccounts.account, input.account),
        eq(connectorAccounts.status, "active"),
        lte(connectorConsents.consentedAt, input.agreedBefore),
        isNull(connectorConsents.nudgedAt)
      )
    )
    .returning({ rowKey: connectorConsents.provider });
  return rows.length > 0;
}
