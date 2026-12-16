/**
 * Messages held to ride with a turn's next one, where a channel holds a turn to a number of sends
 * (decisions RBC1 to RBC9). A rider is an outbound row held back like any provider's wait
 * (`deferred`), marked with why: `turn`, a hand-back that arrived while a turn was open, which goes
 * on its own once `retryAt` passes if no answer took it; or `window`, a line we started while the
 * channel's service window was shut, which waits for the person's next message. The row keeps its
 * own key, and its words twice: as its line in the transcript, and sealed in `deferred` to send
 * them. A forget reaches both, as for any held send: one whose words say what it names is dropped,
 * never sent (SXR14).
 */
import type { ExtractTablesWithRelations } from "drizzle-orm";
import { and, asc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { conversationMessages } from "../schema/messaging";
import type { DeferredSend } from "../schema/messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = PgDatabase<TQuery, TSchema, ExtractTablesWithRelations<TSchema>>;

/** Why a message rides: a turn was open, or the channel's window was shut. */
const rideReasons = ["turn", "window"] as const;
export type RideReason = (typeof rideReasons)[number];

/**
 * A held send's record, with why it rides, and `place: "after"` for a footnote that follows the
 * answer it rides with (GPU17). Kept in the row's `deferred` column.
 */
export type RidingSend = DeferredSend & {
  readonly rides: RideReason;
  readonly place?: "after" | undefined;
  /**
   * The one fact this line says, such as an account connected (`connected:<account row>`), where a
   * newer line for the same fact says it better: held after it, the newer one replaces it, and it
   * is never sent (decision SXSY4-2).
   */
  readonly replaces?: string | undefined;
};

const ridesSchema = z.object({ rides: z.enum(rideReasons) });
const placeSchema = z.object({ place: z.literal("after") });

/** Why this held row rides, or undefined for a provider's ordinary wait. */
export function rideOf(deferred: DeferredSend | null | undefined) {
  const parsed = ridesSchema.safeParse(deferred);
  return parsed.success ? parsed.data.rides : undefined;
}

/** Hold a reserved row to ride with the next message. */
export async function holdToRide<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: bigint, riding: RidingSend) {
  // Only a row being sent rides (core-build, AE140): one a stop dropped stays dropped.
  await database
    .update(conversationMessages)
    .set({ status: "deferred", deferred: riding })
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.status, "sending")
      )
    );
}

/**
 * Lines still held in this conversation for the same fact as `newest`, and held before it: never
 * sent, so the newest alone says it (decision SXSY4-2; acceptance run 15 printed "Done,
 * your Google account is connected." twice, one line for each code of one account). Only rows
 * still held go: one already taken for a message is said as it was. How many went.
 */
export async function supersedeRiders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly replaces: string;
    readonly newest: bigint;
  }
) {
  const gone = await database
    .update(conversationMessages)
    .set({ status: "suppressed", deferred: null })
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.status, "deferred"),
        lt(conversationMessages.id, input.newest),
        sql`${conversationMessages.deferred}->>'replaces' = ${input.replaces}`
      )
    )
    .returning({ id: conversationMessages.id });
  return gone.length;
}

/** Every rider in a conversation, in the order held. */
export async function ridersOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .select({
      id: conversationMessages.id,
      idempotencyKey: conversationMessages.idempotencyKey,
      deferred: conversationMessages.deferred,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.status, "deferred"),
        isNotNull(sql`${conversationMessages.deferred}->>'rides'`)
      )
    )
    .orderBy(asc(conversationMessages.id));
  return rows.flatMap((row) => {
    const rides = rideOf(row.deferred);
    return row.deferred && rides && row.idempotencyKey !== null
      ? [
          {
            id: row.id,
            key: row.idempotencyKey,
            rides,
            after: placeSchema.safeParse(row.deferred).success,
            deferred: { ...row.deferred, rides },
          },
        ]
      : [];
  });
}

/** Take these riders for one message: only the ones still held, so two senders never both send one. */
export async function claimRiders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ids: readonly bigint[]) {
  if (ids.length === 0) return [];
  const claimed = await database
    .update(conversationMessages)
    .set({ status: "sending" })
    .where(
      and(
        inArray(conversationMessages.id, [...ids]),
        eq(conversationMessages.status, "deferred")
      )
    )
    .returning({ id: conversationMessages.id });
  return claimed.map(({ id }) => id);
}

/** How many separate messages this turn has sent or holds for a provider's wait. */
export async function sendsOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, turnKey: string) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.turnKey, turnKey),
        eq(conversationMessages.direction, "out"),
        inArray(conversationMessages.status, ["sent", "deferred", "sending"])
      )
    );
  return row?.count ?? 0;
}
