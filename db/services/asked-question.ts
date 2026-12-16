/**
 * The message of ours an answer answers, stepping over asides (F32, decision CNV2). A turn whose
 * message answered no question of ours, by the typed reading kept on its row at triage time
 * (`answersNothingTag`), is stepped over, and so is our reply to it where that reply asked nothing:
 * "one sec, checking with my wife" and our "sure, no rush" leave "the 7:10 or the 9:05?" open, and
 * "the 9" answers it. Only these two are stepped over; anything else we said is the last word, as
 * it was. Codes and our own words only: no word of theirs is read here.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { lastMessageAsked } from "@core/turn/triage";
import { conversationMessages, conversationTurns } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** The tag a turn carries when its message answered nothing of ours. */
export const answersNothingTag = { answers: "nothing" } as const;

export async function askedOutbound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    /** Our messages read back, newest first (`askedQuestion.lookBackMessages`). */
    readonly lookBack: number;
  }
) {
  const rows = await database
    .select({
      body: conversationMessages.body,
      idempotencyKey: conversationMessages.idempotencyKey,
      tags: conversationTurns.tags,
    })
    .from(conversationMessages)
    .leftJoin(
      conversationTurns,
      eq(conversationTurns.turnKey, conversationMessages.turnKey)
    )
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        inArray(conversationMessages.status, ["sent", "sending", "deferred"])
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(input.lookBack);
  const latest = rows[0];
  if (!latest) return undefined;
  const asked = rows.find(
    (row) =>
      row.tags?.answers !== answersNothingTag.answers || lastMessageAsked(row)
  );
  const chosen = asked ?? latest;
  return { body: chosen.body, idempotencyKey: chosen.idempotencyKey };
}
