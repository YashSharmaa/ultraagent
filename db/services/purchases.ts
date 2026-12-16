/**
 * The record of what someone bought or booked, and the limits they set. "What did you buy" is
 * answered from here and never from a model's memory, and a row is only ever moved on by what a
 * rail or store said. It takes its database handle, as the other operator services do.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { SpendLimits } from "@core/commerce/rules";
import { payLedger } from "../schema/pay-mandates";
import { purchaseStatuses, purchases, spendLimits } from "../schema/purchases";
import type { PurchaseStatus } from "../schema/purchases";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

export type PurchaseRow = typeof purchases.$inferSelect;
type NewPurchase = typeof purchases.$inferInsert;

/**
 * What no longer counts against a limit: only a status that says no money moved or will move.
 * Everything else counts, including `starting` and any status added later, so a new status is
 * spent until someone says otherwise (known issue from FX31, decision BK10). A return asked for is
 * still spent until the store refunds it.
 */
const released: ReadonlySet<PurchaseStatus> = new Set([
  "failed",
  "denied",
  "expired",
  "cancelled",
]);
const spending = purchaseStatuses.filter((status) => !released.has(status));

/** One row per approved action. A second try at the same yes finds the first. */
export async function recordPurchase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, row: NewPurchase) {
  const [made] = await database
    .insert(purchases)
    .values(row)
    .onConflictDoNothing({
      target: [purchases.userId, purchases.approvalHash],
    })
    .returning();
  if (made) return made;
  const [found] = await database
    .select()
    .from(purchases)
    .where(
      and(
        eq(purchases.userId, row.userId),
        eq(purchases.approvalHash, row.approvalHash)
      )
    )
    .limit(1);
  if (!found) throw new Error("That approval could not be recorded.");
  return found;
}

/**
 * Take a purchase from approved to starting, in one conditional update, for the one call that
 * starts its rail. Two calls with the same yes at the same moment both find it approved, and only
 * the one this returns a row for goes on: the other starts nothing.
 */
export async function claimPurchaseStart<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, id: string) {
  const [row] = await database
    .update(purchases)
    .set({ status: "starting", updatedAt: new Date() })
    .where(
      and(
        eq(purchases.id, id),
        eq(purchases.userId, userId),
        eq(purchases.status, "approved")
      )
    )
    .returning();
  return row;
}

export async function updatePurchase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  userId: string,
  id: string,
  change: Partial<
    Pick<
      NewPurchase,
      | "status"
      | "railRef"
      | "orderId"
      | "reference"
      | "orderUrl"
      | "returnsUrl"
      | "payBy"
    >
  >
) {
  const [row] = await database
    .update(purchases)
    .set({ ...change, updatedAt: new Date() })
    .where(and(eq(purchases.id, id), eq(purchases.userId, userId)))
    .returning();
  return row;
}

/** Their newest order or booking on a site, placed and not yet cancelled, for a cancel (FN7). */
export async function latestOrderOn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, merchantName: string) {
  const [row] = await database
    .select()
    .from(purchases)
    .where(
      and(
        eq(purchases.userId, userId),
        eq(purchases.merchantName, merchantName),
        inArray(purchases.status, ["placed", "booked", "paid", "held"])
      )
    )
    .orderBy(desc(purchases.createdAt))
    .limit(1);
  return row;
}

export async function readPurchase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, id: string) {
  const [row] = await database
    .select()
    .from(purchases)
    .where(and(eq(purchases.id, id), eq(purchases.userId, userId)))
    .limit(1);
  return row;
}

/** Newest first. */
export function purchasesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, limit = 20) {
  return database
    .select()
    .from(purchases)
    .where(eq(purchases.userId, userId))
    .orderBy(desc(purchases.createdAt))
    .limit(limit);
}

/** Spent in one currency since a moment, on everything that counts against a limit. */
export async function spentSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  userId: string,
  currency: string,
  since: Date
) {
  const rows = await database
    .select({ amountMinor: purchases.amountMinor })
    .from(purchases)
    .where(
      and(
        eq(purchases.userId, userId),
        eq(purchases.currency, currency),
        gte(purchases.createdAt, since),
        inArray(purchases.status, [...spending])
      )
    );
  // A payment under a mandate lives on the pay ledger, and counts as one here, less what was
  // refunded of it; a refund's own row and a payment that failed do not (finding 37).
  const paid = await database
    .select({ body: payLedger.body })
    .from(payLedger)
    .where(
      and(
        eq(payLedger.userId, userId),
        isNull(payLedger.refundOf),
        gte(payLedger.createdAt, since),
        inArray(payLedger.state, [...paySpending])
      )
    );
  return (
    rows.reduce((sum, row) => sum + row.amountMinor, 0) +
    paid
      .filter((row) => row.body.amount.currency === currency)
      .reduce(
        (sum, row) =>
          sum +
          Math.max(0, row.body.amount.amountMinor - row.body.refundedMinor),
        0
      )
  );
}

/** A pay ledger row that is money gone or on its way: everything but failed and cancelled. */
const paySpending = [
  "claimed",
  "pending",
  "scheduled",
  "requires_action",
  "succeeded",
] as const;

/** Travel already booked or held, for the one-service-per-trip rule. */
export function travelBooked<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  return database
    .select({
      kind: purchases.travelKind,
      from: purchases.travelFrom,
      to: purchases.travelTo,
    })
    .from(purchases)
    .where(
      and(
        eq(purchases.userId, userId),
        isNotNull(purchases.travelKind),
        inArray(purchases.status, ["booked", "held", "paid"])
      )
    );
}

export async function readSpendLimits<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  userId: string
): Promise<SpendLimits | undefined> {
  const [row] = await database
    .select()
    .from(spendLimits)
    .where(eq(spendLimits.userId, userId))
    .limit(1);
  if (!row) return undefined;
  return {
    currency: row.currency,
    perPurchaseMinor: row.perPurchaseMinor ?? undefined,
    dailyMinor: row.dailyMinor ?? undefined,
    thirtyDayMinor: row.thirtyDayMinor ?? undefined,
  };
}

/**
 * A change to the limits: a field left out keeps what was saved, and only an explicit null clears
 * one (tools-5). A new currency carries no amount over, since rupees are not dollars, so a change
 * of currency that leaves out a limit already set is refused and what was saved stands.
 */
export interface SpendLimitsChange {
  readonly currency: string;
  readonly perPurchaseMinor?: number | null | undefined;
  readonly dailyMinor?: number | null | undefined;
  readonly thirtyDayMinor?: number | null | undefined;
}

const limitFields = [
  "perPurchaseMinor",
  "dailyMinor",
  "thirtyDayMinor",
] as const;

export async function saveSpendLimits<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  userId: string,
  change: SpendLimitsChange
): Promise<
  | { readonly saved: true }
  | { readonly saved: false; readonly reason: "currency_changed" }
> {
  return database.transaction(async (transaction) => {
    const [saved] = await transaction
      .select()
      .from(spendLimits)
      .where(eq(spendLimits.userId, userId))
      .for("update")
      .limit(1);
    const sameCurrency = saved?.currency === change.currency;
    if (
      saved &&
      !sameCurrency &&
      limitFields.some(
        (field) => change[field] === undefined && saved[field] !== null
      )
    ) {
      return { saved: false, reason: "currency_changed" } as const;
    }
    const kept = (field: (typeof limitFields)[number]) => {
      const asked = change[field];
      if (asked !== undefined) return asked;
      return sameCurrency ? saved[field] : null;
    };
    const values = {
      currency: change.currency,
      perPurchaseMinor: kept("perPurchaseMinor"),
      dailyMinor: kept("dailyMinor"),
      thirtyDayMinor: kept("thirtyDayMinor"),
      updatedAt: new Date(),
    };
    await transaction
      .insert(spendLimits)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: spendLimits.userId, set: values });
    return { saved: true } as const;
  });
}

/** For an export: every purchase and the limits, with no rail reference in them. */
export async function purchasesForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const rows = await purchasesOf(database, userId, 1000);
  return {
    purchases: rows.map((row) => ({
      at: row.createdAt.toISOString(),
      kind: row.kind,
      merchant: row.merchantName,
      merchantOrigin: row.merchantOrigin,
      items: row.items,
      amountMinor: row.amountMinor,
      currency: row.currency,
      status: row.status,
      reference: row.reference,
      orderUrl: row.orderUrl,
      // The order confirmation's own terms, as the yes covered them.
      fees: row.fees,
      refundTerms: row.refundTerms,
      cancelBy: row.cancelBy?.toISOString() ?? null,
      merchantContact: row.merchantContact,
      buyer: row.buyer,
    })),
    limits: (await readSpendLimits(database, userId)) ?? null,
  };
}

/** For an erasure. Everything about their purchases and limits goes. */
export async function erasePurchasesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string) {
  const gone = await database
    .delete(purchases)
    .where(eq(purchases.userId, userId))
    .returning({ id: purchases.id });
  await database.delete(spendLimits).where(eq(spendLimits.userId, userId));
  return gone.length;
}
