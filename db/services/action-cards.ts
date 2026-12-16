/**
 * The rows behind a card of next steps and a voice note's checklist (`schema/action-cards.ts`,
 * decisions AC5 to AC9). A tap reads its card here by the tag the button carries, the card changes
 * in place, and the sweep reads the ones whose rows are still running to tick them when their jobs
 * end. Each goes with its conversation, at its expiry, with "forget X", and is in the export.
 */
import { and, asc, eq, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Checklist } from "@core/living/checklist";
import { withoutTerms } from "@core/memory/edits";
import { actionCards } from "../schema/action-cards";
import type { actionCardSources } from "../schema/action-cards";
import type { MessagingDatabase } from "./messaging";

export type ActionCardRow = typeof actionCards.$inferSelect;
type Source = (typeof actionCardSources)[number];

/** A card a day; a voice note's list, whose jobs can take longer, a week. */
const keptHours: Readonly<Record<Source, number>> = {
  forward: 24,
  photo: 24,
  share: 24,
  voice: 24 * 7,
};

export async function keepActionCard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly market: string;
    readonly channel: string;
    readonly subjectHash: string;
    readonly source: Source;
    readonly kind: string;
    readonly card: Checklist;
    readonly now: number;
  }
) {
  const [row] = await database
    .insert(actionCards)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      subjectHash: input.subjectHash,
      tag: input.card.tag,
      source: input.source,
      kind: input.kind,
      card: input.card,
      createdAt: new Date(input.now),
      updatedAt: new Date(input.now),
      expiresAt: new Date(input.now + keptHours[input.source] * 3_600_000),
    })
    .returning();
  if (!row) throw new Error("The card could not be kept.");
  return row;
}

export async function readActionCard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly tag: string }
) {
  const [row] = await database
    .select()
    .from(actionCards)
    .where(
      and(
        eq(actionCards.conversationId, input.conversationId),
        eq(actionCards.tag, input.tag)
      )
    )
    .limit(1);
  return row;
}

export async function readActionCardById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(actionCards)
    .where(eq(actionCards.id, id))
    .limit(1);
  return row;
}

/**
 * Its card as it now stands. `expect` is the card as the caller read it, so of two taps at once only
 * the first changes it, and the second reads it again.
 */
export async function saveActionCard<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly card: Checklist;
    readonly settled: boolean;
    readonly expect?: Checklist | undefined;
    readonly now: number;
  }
) {
  const changed = await database
    .update(actionCards)
    .set({
      card: input.card,
      state: input.settled ? "settled" : "open",
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(actionCards.id, input.id),
        input.expect === undefined
          ? undefined
          : sql`${actionCards.card} = ${JSON.stringify(input.expect)}::jsonb`
      )
    )
    .returning({ id: actionCards.id });
  return changed.length > 0;
}

/** Cards still open with a row whose job may have moved, for the sweep to tick, oldest first. */
export async function openActionCards<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly limit: number }
) {
  return database
    .select()
    .from(actionCards)
    .where(
      and(
        eq(actionCards.state, "open"),
        sql`${actionCards.card}::text LIKE '%"taskId"%'`
      )
    )
    .orderBy(asc(actionCards.updatedAt))
    .limit(input.limit);
}

/** Cards past their time and still open, which settle where they are with no buttons. */
export async function expiringActionCards<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly limit: number }
) {
  return database
    .select()
    .from(actionCards)
    .where(
      and(
        eq(actionCards.state, "open"),
        lt(actionCards.expiresAt, new Date(input.now))
      )
    )
    .limit(input.limit);
}

function likeOf(term: string) {
  return `%${term.replaceAll(/[\\%_]/gu, (mark) => `\\${mark}`)}%`;
}

/**
 * "Forget X": every card of theirs whose words hold X goes whole, since what it shows came from
 * someone else's message about X. A pattern finds what might, and the exact check decides.
 */
/**
 * A forget of a stretch in their cards of next steps and voice notes' lists (FGT7): each made from
 * `from` on, in this chat (`conversationId`) or in every chat of theirs, goes whole; with words
 * given, only one that names one of them, as "forget X" reads a card. Before this a stretch reached
 * none, so a voice note's list from a forgotten hour stayed its day or its week. The number gone.
 */
export async function forgetActionCardsSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    readonly conversationId?: string | undefined;
    readonly terms: readonly string[];
  }
) {
  const rows = await database
    .select({ id: actionCards.id, card: actionCards.card })
    .from(actionCards)
    .where(
      and(
        eq(actionCards.userId, input.userId),
        sql`${actionCards.createdAt} >= ${input.from}`,
        input.conversationId === undefined
          ? undefined
          : eq(actionCards.conversationId, input.conversationId)
      )
    );
  const doomed = rows
    .filter((row) => {
      if (input.terms.length === 0) return true;
      const text = JSON.stringify(row.card);
      return withoutTerms(text, input.terms) !== text;
    })
    .map(({ id }) => id);
  if (doomed.length === 0) return 0;
  await database.delete(actionCards).where(inArray(actionCards.id, doomed));
  return doomed.length;
}

export async function forgetInActionCards<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return 0;
  const rows = await database
    .select({ id: actionCards.id, card: actionCards.card })
    .from(actionCards)
    .where(
      and(
        eq(actionCards.userId, input.userId),
        or(
          ...input.terms.map(
            (term) => sql`${actionCards.card}::text ILIKE ${likeOf(term)}`
          )
        )
      )
    );
  const holding = rows
    .filter((row) => {
      const text = JSON.stringify(row.card);
      return withoutTerms(text, input.terms) !== text;
    })
    .map(({ id }) => id);
  if (holding.length === 0) return 0;
  await database.delete(actionCards).where(inArray(actionCards.id, holding));
  return holding.length;
}

/** Every card of theirs still kept, for their export: what it showed, never a tag to tap. */
export async function actionCardsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const rows = await database
    .select({
      source: actionCards.source,
      kind: actionCards.kind,
      card: actionCards.card,
      state: actionCards.state,
      createdAt: actionCards.createdAt,
      expiresAt: actionCards.expiresAt,
    })
    .from(actionCards)
    .where(eq(actionCards.userId, userId))
    .orderBy(asc(actionCards.createdAt));
  return rows.map((row) => ({
    source: row.source,
    kind: row.kind,
    heading: row.card.heading,
    notes: row.card.notes,
    rows: row.card.rows.map(({ text, state, tick }) => ({ text, state, tick })),
    state: row.state,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }));
}

/** Cards a day past their time, whatever they hold, except where a legal hold keeps them. */
export async function purgeExpiredActionCards<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly heldUsers: readonly string[] }
) {
  const gone = await database
    .delete(actionCards)
    .where(
      and(
        lt(actionCards.expiresAt, new Date(input.now.getTime() - 86_400_000)),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(actionCards.userId, [...input.heldUsers])
      )
    )
    .returning({ id: actionCards.id });
  return gone.length;
}
