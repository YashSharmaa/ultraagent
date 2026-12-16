/**
 * Followed orders (field round 2, C3; PU-8; decisions AST3 and AST8): one person's book of the
 * orders they follow from chat, the looks that are due across everyone, and the trust rule's
 * deletions: "forget" about an order or a store takes its row, forgetting everything takes them
 * all, and disconnecting a mailbox takes every order followed from it. Rows hold an order's facts
 * only (`db/schema/after-sale.ts`).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type {
  FollowedOrder,
  FollowedOrdersBook,
} from "@core/commerce/after-sale/desk";
import { mentionsTerms } from "@core/memory/edits";
import { storeById } from "@core/commerce/after-sale/stores";
import { followedOrders } from "../schema/after-sale";
import type { FollowedOrderRow } from "../schema/after-sale";
import type { MessagingDatabase } from "./messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

/** A row's id, from whose order it is: stable, so a second follow updates the same row. */
const rowId = (userId: string, store: string, orderId: string) =>
  `fo_${createHash("sha256").update(`${userId}\n${store}\n${orderId}`).digest("hex").slice(0, 32)}`;

const dayOrNull = (day: string | undefined) => day?.slice(0, 10) ?? null;

function followedOf(row: FollowedOrderRow): FollowedOrder {
  return {
    record: { ...row.record, chases: row.chases, mailIds: row.mailIds },
    parcelStage: row.parcelStage ?? undefined,
    estimate: row.estimate ?? undefined,
    nextLookAt: row.nextLookAt?.toISOString(),
    lookFor: row.lookFor ?? undefined,
    warrantyUntil: row.warrantyUntil ?? undefined,
    unclear: row.unclearAct ?? undefined,
  };
}

/** One person's followed orders, as the after-sale desk reads and writes them. */
export function followedOrdersBook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  owner: {
    readonly userId: string;
    readonly market: string;
    readonly conversationId?: string | undefined;
    readonly mailProvider?: "google" | "microsoft" | undefined;
  }
): FollowedOrdersBook {
  return {
    async find(store, orderId) {
      const [row] = await database
        .select()
        .from(followedOrders)
        .where(
          and(
            eq(followedOrders.userId, owner.userId),
            eq(followedOrders.store, store),
            eq(followedOrders.orderId, orderId)
          )
        )
        .limit(1);
      return row ? followedOf(row) : undefined;
    },
    async due(at, most) {
      const rows = await database
        .select()
        .from(followedOrders)
        .where(
          and(
            eq(followedOrders.userId, owner.userId),
            isNotNull(followedOrders.nextLookAt),
            lte(followedOrders.nextLookAt, new Date(at))
          )
        )
        .orderBy(asc(followedOrders.nextLookAt))
        .limit(most);
      return rows.map(followedOf);
    },
    async claim(store, orderId, act) {
      const claimed = await database
        .update(followedOrders)
        .set({ unclearAct: act, updatedAt: new Date() })
        .where(
          and(
            eq(followedOrders.userId, owner.userId),
            eq(followedOrders.store, store),
            eq(followedOrders.orderId, orderId),
            isNull(followedOrders.unclearAct)
          )
        )
        .returning({ id: followedOrders.id });
      return claimed.length === 1;
    },
    async save(order) {
      const { record } = order;
      const values = {
        market: owner.market,
        // Kept as it was when a look with nobody's turn saves it.
        conversationId: owner.conversationId,
        store: record.store,
        country: record.country,
        orderId: record.orderId,
        stage: record.stage,
        record,
        mailIds: record.mailIds,
        chases: record.chases,
        parcelStage: order.parcelStage ?? null,
        estimate: dayOrNull(order.estimate),
        lookFor:
          order.nextLookAt === undefined ? null : (order.lookFor ?? null),
        nextLookAt:
          order.nextLookAt === undefined || order.lookFor === undefined
            ? null
            : new Date(order.nextLookAt),
        warrantyUntil: dayOrNull(order.warrantyUntil),
        unclearAct: order.unclear ?? null,
        updatedAt: new Date(),
      };
      await database
        .insert(followedOrders)
        .values({
          id: rowId(owner.userId, record.store, record.orderId),
          userId: owner.userId,
          mailProvider: owner.mailProvider ?? null,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            followedOrders.userId,
            followedOrders.store,
            followedOrders.orderId,
          ],
          set: values,
        });
    },
  };
}

/** Everyone whose looks are due, so one run of the schedule can look for each of them. */
export async function peopleWithLooksDue<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly at: Date; readonly most: number }
) {
  const rows = await database
    .selectDistinct({
      userId: followedOrders.userId,
      market: followedOrders.market,
      conversationId: followedOrders.conversationId,
    })
    .from(followedOrders)
    .where(
      and(
        isNotNull(followedOrders.nextLookAt),
        lte(followedOrders.nextLookAt, input.at)
      )
    )
    .limit(input.most);
  return rows;
}

/**
 * Their looks that are due wait until then: their quiet hours, or a stop, hold every look of theirs
 * (field round 2's verify, F2Y3), so nothing is read or lost and the next run reaches others first.
 */
export async function postponeLooks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly until: Date }
) {
  const moved = await database
    .update(followedOrders)
    .set({ nextLookAt: input.until, updatedAt: new Date() })
    .where(
      and(
        eq(followedOrders.userId, input.userId),
        isNotNull(followedOrders.nextLookAt),
        lte(followedOrders.nextLookAt, input.until)
      )
    )
    .returning({ id: followedOrders.id });
  return moved.length;
}

/**
 * Their followed orders that wait on a look, by id and store, so a mailbox's push reads nothing for
 * someone with nothing waiting (GPU8) and brings forward only the orders its mail concerns (round 7,
 * R7-2). No mail id and no word.
 */
export async function ordersAheadOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly userId: string }) {
  return database
    .select({ id: followedOrders.id, store: followedOrders.store })
    .from(followedOrders)
    .where(
      and(
        eq(followedOrders.userId, input.userId),
        isNotNull(followedOrders.nextLookAt)
      )
    );
}

/**
 * A mail from these orders' store just reached their mailbox (GPU8, R7-2): each of their looks set
 * for later comes forward to now, so the next sweep takes it, and none set sooner moves. Returns how
 * many moved.
 */
export async function bringOrdersForward<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly ids: readonly string[];
    readonly at: Date;
  }
) {
  if (input.ids.length === 0) return 0;
  const moved = await database
    .update(followedOrders)
    .set({ nextLookAt: input.at, updatedAt: input.at })
    .where(
      and(
        eq(followedOrders.userId, input.userId),
        inArray(followedOrders.id, [...input.ids]),
        isNotNull(followedOrders.nextLookAt),
        gt(followedOrders.nextLookAt, input.at)
      )
    )
    .returning({ id: followedOrders.id });
  return moved.length;
}

/** Their followed orders, newest first, for "what am I following" and their export. */
export async function followedOrdersOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly userId: string }) {
  const rows = await database
    .select()
    .from(followedOrders)
    .where(eq(followedOrders.userId, input.userId))
    .orderBy(asc(followedOrders.createdAt));
  return rows.map(followedOf);
}

/** Every word of a row a "forget X" could name: the store, its name, the order id and the items. */
function wordsOf(row: FollowedOrderRow) {
  return [
    row.store,
    storeById(row.store)?.name ?? "",
    row.orderId,
    ...(row.record.items ?? []),
    row.record.trackingNumber ?? "",
  ].join("\n");
}

/**
 * "Forget X": every followed order X names (its store, the order id, an item, the tracking
 * number) goes whole, and its looks with it. With no terms, nothing goes. Says how many went.
 */
export async function forgetInFollowedOrders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return { removed: 0 };
  const rows = await database
    .select()
    .from(followedOrders)
    .where(eq(followedOrders.userId, input.userId));
  const named = rows.filter((row) => mentionsTerms(wordsOf(row), input.terms));
  /* oxlint-disable eslint/no-await-in-loop -- Few rows per person, each by its own id. */
  for (const row of named) {
    await database.delete(followedOrders).where(eq(followedOrders.id, row.id));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { removed: named.length };
}

/**
 * Forget everything, or disconnect one mailbox: every followed order of theirs goes, or every one
 * followed from that mailbox (and any whose mailbox was not recorded, which fails toward deleting).
 */
export async function forgetFollowedOrders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly mailProvider?: "google" | "microsoft" | undefined;
  }
) {
  const rows = await database
    .select({
      id: followedOrders.id,
      mailProvider: followedOrders.mailProvider,
    })
    .from(followedOrders)
    .where(eq(followedOrders.userId, input.userId));
  const going = rows.filter(
    (row) =>
      input.mailProvider === undefined ||
      row.mailProvider === null ||
      row.mailProvider === input.mailProvider
  );
  /* oxlint-disable eslint/no-await-in-loop -- Few rows per person, each by its own id. */
  for (const row of going) {
    await database.delete(followedOrders).where(eq(followedOrders.id, row.id));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { removed: going.length };
}
