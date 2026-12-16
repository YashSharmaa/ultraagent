/**
 * The presence store (wave 8, 8F from 8E; decisions LOC1 to LOC5), on any replica. The newest point
 * of a person's live share is one row, written over by each move and deleted once the share ends.
 * History is kept only for someone who turned it on, and a parking pin for a day. Every write that
 * replicas can race on is one statement.
 */
import { and, desc, eq, gt, lt, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { keepsHistoryPoint, presenceLimits } from "@core/presence/latest";
import {
  presenceHistory,
  presencePoints,
  presenceSettings,
} from "../schema/presence";
import type { MessagingDatabase } from "./messaging";

/** A move of their live share: the newest point, over the one before, and kept in history if on. */
export async function savePresence<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly providerMessageId: string;
    readonly latitude: number;
    readonly longitude: number;
    readonly at: number;
    readonly until: number;
  }
) {
  const at = new Date(input.at);
  const until = new Date(input.until);
  // A move with nothing left of its share is the share ending: its point goes, and nothing is kept.
  if (input.until <= input.at) {
    await database
      .delete(presencePoints)
      .where(eq(presencePoints.userId, input.userId));
    return { kept: false } as const;
  }
  await database
    .insert(presencePoints)
    .values({
      userId: input.userId,
      conversationId: input.conversationId,
      providerMessageId: input.providerMessageId,
      latitude: input.latitude,
      longitude: input.longitude,
      at,
      until,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: presencePoints.userId,
      set: {
        conversationId: input.conversationId,
        providerMessageId: input.providerMessageId,
        latitude: input.latitude,
        longitude: input.longitude,
        at,
        until,
        // A move of the same share counts; a new share starts its count again.
        moves: sql`CASE WHEN ${presencePoints.providerMessageId} = excluded.provider_message_id THEN ${presencePoints.moves} + 1 ELSE 0 END`,
        updatedAt: at,
      },
    });
  const [settings] = await database
    .select({ history: presenceSettings.history })
    .from(presenceSettings)
    .where(eq(presenceSettings.userId, input.userId))
    .limit(1);
  if (settings?.history !== true) return { kept: false } as const;
  const [last] = await database
    .select({ at: presenceHistory.at })
    .from(presenceHistory)
    .where(
      and(
        eq(presenceHistory.userId, input.userId),
        eq(presenceHistory.kind, "move")
      )
    )
    .orderBy(desc(presenceHistory.at))
    .limit(1);
  if (!keepsHistoryPoint(last?.at.getTime(), input.at)) {
    return { kept: false } as const;
  }
  await database.insert(presenceHistory).values({
    userId: input.userId,
    kind: "move",
    latitude: input.latitude,
    longitude: input.longitude,
    at,
    expiresAt: new Date(input.at + presenceLimits.historyKeepsMs),
  });
  return { kept: true } as const;
}

/** Where they are now, while their share runs. */
export async function presenceOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: number }
) {
  const [row] = await database
    .select()
    .from(presencePoints)
    .where(
      and(
        eq(presencePoints.userId, input.userId),
        gt(presencePoints.until, new Date(input.now))
      )
    )
    .limit(1);
  return row;
}

/** A pin for where they parked, kept a day. Only the newest counts, so an older one goes. */
export async function saveParkedPin<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly latitude: number;
    readonly longitude: number;
    readonly at: number;
  }
) {
  await database
    .delete(presenceHistory)
    .where(
      and(
        eq(presenceHistory.userId, input.userId),
        eq(presenceHistory.kind, "parked")
      )
    );
  await database.insert(presenceHistory).values({
    userId: input.userId,
    kind: "parked",
    latitude: input.latitude,
    longitude: input.longitude,
    at: new Date(input.at),
    expiresAt: new Date(input.at + presenceLimits.parkedKeepsMs),
  });
  await database
    .update(presenceSettings)
    .set({ pinAwaitedUntil: null })
    .where(eq(presenceSettings.userId, input.userId));
}

/** The newest pin of this kind still kept. */
export async function newestKept<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly kind: "parked" | "move";
    readonly now: number;
  }
) {
  const [row] = await database
    .select()
    .from(presenceHistory)
    .where(
      and(
        eq(presenceHistory.userId, input.userId),
        eq(presenceHistory.kind, input.kind),
        gt(presenceHistory.expiresAt, new Date(input.now))
      )
    )
    .orderBy(desc(presenceHistory.at))
    .limit(1);
  return row;
}

/** "Remember where I parked", with no pin yet: their next location within a few minutes is it. */
export async function awaitParkingPin<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: number }
) {
  const until = new Date(input.now + presenceLimits.pinAwaitedMs);
  await database
    .insert(presenceSettings)
    .values({
      userId: input.userId,
      pinAwaitedUntil: until,
      changedAt: new Date(input.now),
    })
    .onConflictDoUpdate({
      target: presenceSettings.userId,
      set: { pinAwaitedUntil: until },
    });
}

/** Whether a location they just sent is the parking pin they were asked for, and takes the ask. */
export async function takeAwaitedPin<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: number }
) {
  const [row] = await database
    .update(presenceSettings)
    .set({ pinAwaitedUntil: null })
    .where(
      and(
        eq(presenceSettings.userId, input.userId),
        gt(presenceSettings.pinAwaitedUntil, new Date(input.now))
      )
    )
    .returning({ userId: presenceSettings.userId });
  return row !== undefined;
}

/** Their say on a day of history. Off deletes every point it kept. */
export async function setPresenceHistory<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly on: boolean; readonly now: number }
) {
  const now = new Date(input.now);
  await database
    .insert(presenceSettings)
    .values({ userId: input.userId, history: input.on, changedAt: now })
    .onConflictDoUpdate({
      target: presenceSettings.userId,
      set: { history: input.on, changedAt: now },
    });
  if (!input.on) {
    await database
      .delete(presenceHistory)
      .where(
        and(
          eq(presenceHistory.userId, input.userId),
          eq(presenceHistory.kind, "move")
        )
      );
  }
}

/** "Forget my location": the point, every pin and the history, and their choice stays as it was. */
export async function forgetPresence<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  await database
    .delete(presencePoints)
    .where(eq(presencePoints.userId, userId));
  await database
    .delete(presenceHistory)
    .where(eq(presenceHistory.userId, userId));
}

/** Every point whose share ended and every pin past its day, gone. */
export async function purgePresence<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  const at = new Date(now);
  await database.delete(presencePoints).where(lte(presencePoints.until, at));
  await database
    .delete(presenceHistory)
    .where(lte(presenceHistory.expiresAt, at));
  await database
    .update(presenceSettings)
    .set({ pinAwaitedUntil: null })
    .where(lt(presenceSettings.pinAwaitedUntil, at));
}

/** What an export carries: where they are now, the pins and the history, and their choice. */
export async function presenceForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [point, history, settings] = await Promise.all([
    database
      .select({
        latitude: presencePoints.latitude,
        longitude: presencePoints.longitude,
        at: presencePoints.at,
        sharedUntil: presencePoints.until,
      })
      .from(presencePoints)
      .where(eq(presencePoints.userId, userId)),
    database
      .select({
        kind: presenceHistory.kind,
        latitude: presenceHistory.latitude,
        longitude: presenceHistory.longitude,
        at: presenceHistory.at,
        goesAt: presenceHistory.expiresAt,
      })
      .from(presenceHistory)
      .where(eq(presenceHistory.userId, userId))
      .orderBy(presenceHistory.at),
    database
      .select({ history: presenceSettings.history })
      .from(presenceSettings)
      .where(eq(presenceSettings.userId, userId)),
  ]);
  return {
    now: point[0],
    kept: history,
    historyOn: settings[0]?.history === true,
  };
}
