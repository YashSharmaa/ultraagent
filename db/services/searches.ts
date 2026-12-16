/**
 * How many searches a turn has sent, kept on the turn's own row as one tag for each query by a
 * keyed hash of it, never its words, so the cap holds across replicas and parallel calls: the
 * row is locked while what goes out is worked out. A turn's tags go with the turn.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { eq, sql } from "drizzle-orm";
import { conversationTurns } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

const searchTagPrefix = "search:";

/**
 * Under the turn's lock: what it has sent before, by hash, is handed to `plan`, which says which
 * of the new ones go, and those are noted before the lock is let go. No turn row, nothing noted.
 */
export async function reserveTurnSearches<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  turnKey: string,
  plan: (sentBefore: readonly string[]) => readonly string[]
): Promise<readonly string[]> {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({ tags: conversationTurns.tags })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, turnKey))
      .for("update");
    const sentBefore = Object.keys(row?.tags ?? {})
      .filter((key) => key.startsWith(searchTagPrefix))
      .map((key) => key.slice(searchTagPrefix.length));
    const granted = plan(sentBefore);
    if (row && granted.length > 0) {
      const tags = Object.fromEntries(
        granted.map((hash) => [`${searchTagPrefix}${hash}`, "1"])
      );
      await transaction
        .update(conversationTurns)
        .set({
          tags: sql`${conversationTurns.tags} || ${JSON.stringify(tags)}::jsonb`,
        })
        .where(eq(conversationTurns.turnKey, turnKey));
    }
    return granted;
  });
}
