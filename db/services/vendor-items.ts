/**
 * The record of what we made at a vendor that keeps it (round 3d, decisions DVC1 to DVC3): one row
 * per item as its adapter saw it come back, the items the clearing job is due to delete, what came
 * of each try, and what is still kept, for the report and the doctor. Ids, kinds and times only.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { ByHandKind, RecordedItem } from "@core/vendor-items/clearing";
import type {
  ForgetOutcome,
  MadeAtVendor,
  VendorItemKind,
} from "@core/ports/vendor-items";
import { forgetOutcomes, vendorItemKinds } from "@core/ports/vendor-items";
import { vendorItems } from "../schema/vendor-items";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

function kindOf(value: string): VendorItemKind {
  const kind = vendorItemKinds.find((one) => one === value);
  if (kind === undefined)
    throw new Error("A vendor item row has an unknown kind.");
  return kind;
}

function outcomeOf(value: string | null): ForgetOutcome | undefined {
  return forgetOutcomes.find((one) => one === value);
}

/**
 * One item made, as its adapter saw it come back. It is first tried once it is `settleMs` old (see
 * `dueVendorItems`). The same item recorded twice is kept once.
 */
async function recordVendorItem<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, item: MadeAtVendor) {
  await database
    .insert(vendorItems)
    .values({
      vendor: item.vendor,
      kind: item.kind,
      ref: item.ref ?? null,
      place: item.place,
      madeAt: new Date(item.madeAt),
      nextTryAt: new Date(item.madeAt),
    })
    .onConflictDoNothing();
}

/** One kept item the job may try now, with its row's id. */
export interface DueVendorItem extends RecordedItem {
  readonly id: string;
  readonly vendor: string;
  readonly place: string;
}

/**
 * The kept items with an id that are due now and were made before `madeBefore`, oldest first, at
 * most `limit`. An item with no id is never due: there is nothing to delete it by, so it stays kept
 * and counted.
 */
export async function dueVendorItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly madeBefore: number;
    readonly limit: number;
  }
): Promise<readonly DueVendorItem[]> {
  const rows = await database
    .select()
    .from(vendorItems)
    .where(
      and(
        isNull(vendorItems.clearedAt),
        isNotNull(vendorItems.ref),
        lte(vendorItems.nextTryAt, new Date(input.now)),
        lte(vendorItems.madeAt, new Date(input.madeBefore))
      )
    )
    .orderBy(asc(vendorItems.madeAt))
    .limit(input.limit);
  return rows.map((row) => ({
    id: row.id,
    vendor: row.vendor,
    kind: kindOf(row.kind),
    ref: row.ref ?? undefined,
    place: row.place,
    madeAt: row.madeAt.getTime(),
    attempts: row.attempts,
    lastOutcome: outcomeOf(row.lastOutcome),
  }));
}

/** What one try came to: cleared, or kept until `nextTryAt`. */
export async function noteVendorItemTry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly outcome: ForgetOutcome;
    readonly attempts: number;
    readonly clearedAt?: number | undefined;
    readonly nextTryAt?: number | undefined;
  }
) {
  const change: Partial<typeof vendorItems.$inferInsert> = {
    attempts: input.attempts,
    lastOutcome: input.outcome,
  };
  if (input.clearedAt !== undefined)
    change.clearedAt = new Date(input.clearedAt);
  if (input.nextTryAt !== undefined)
    change.nextTryAt = new Date(input.nextTryAt);
  await database
    .update(vendorItems)
    .set(change)
    .where(eq(vendorItems.id, input.id));
}

/** Every item still kept at one vendor, for the report. */
async function keptVendorItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  vendor: string
): Promise<readonly RecordedItem[]> {
  const rows = await database
    .select({
      kind: vendorItems.kind,
      ref: vendorItems.ref,
      madeAt: vendorItems.madeAt,
      attempts: vendorItems.attempts,
      lastOutcome: vendorItems.lastOutcome,
    })
    .from(vendorItems)
    .where(and(eq(vendorItems.vendor, vendor), isNull(vendorItems.clearedAt)));
  return rows.map((row) => ({
    kind: kindOf(row.kind),
    ref: row.ref ?? undefined,
    madeAt: row.madeAt.getTime(),
    attempts: row.attempts,
    lastOutcome: outcomeOf(row.lastOutcome),
  }));
}

/**
 * Someone cleared these by hand on the vendor's own website (the sound round, SNA5): every kept row
 * of one vendor of the given kinds, made before `before`, is marked cleared with the outcome
 * `by_hand`. Only kinds no job can delete may be named. It sends nothing to the vendor. How many.
 */
export async function markClearedByHand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly vendor: string;
    readonly kinds: readonly ByHandKind[];
    readonly before: number;
    readonly now: number;
  }
) {
  if (input.kinds.length === 0) return 0;
  const cleared = await database
    .update(vendorItems)
    .set({
      clearedAt: new Date(input.now),
      lastOutcome: "by_hand",
    })
    .where(
      and(
        eq(vendorItems.vendor, input.vendor),
        inArray(vendorItems.kind, [...input.kinds]),
        lt(vendorItems.madeAt, new Date(input.before)),
        isNull(vendorItems.clearedAt)
      )
    )
    .returning({ id: vendorItems.id });
  return cleared.length;
}

/** Cleared rows older than `before` go: what they named is gone from the vendor already. */
async function pruneClearedVendorItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, before: number) {
  const gone = await database
    .delete(vendorItems)
    .where(lt(vendorItems.clearedAt, new Date(before)))
    .returning({ id: vendorItems.id });
  return gone.length;
}

/** Every query above, bound to one database, as the clearing job takes them. */
export function vendorItemQueries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>) {
  return {
    record: (item: MadeAtVendor) => recordVendorItem(database, item),
    due: (input: Parameters<typeof dueVendorItems>[1]) =>
      dueVendorItems(database, input),
    noteTry: (input: Parameters<typeof noteVendorItemTry>[1]) =>
      noteVendorItemTry(database, input),
    kept: (vendor: string) => keptVendorItems(database, vendor),
    clearedByHand: (input: Parameters<typeof markClearedByHand>[1]) =>
      markClearedByHand(database, input),
    prune: (before: number) => pruneClearedVendorItems(database, before),
  };
}
