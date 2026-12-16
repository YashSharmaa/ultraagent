/**
 * Search over a person's own messages (GAP-41, C-05; decision ID8): "what was that restaurant we
 * talked about last week?". It reads only the transcript the market still keeps, of their own
 * direct chats on every linked channel, never a group's, and only what reached them or came from
 * them: a send that never landed is not something they saw. Each hit brings the message after it
 * in the same chat, since an answer rarely repeats the words of its question.
 *
 * The words are sealed at rest (decision DAR3), so the database cannot match them: their messages
 * in the window are read a page at a time, newest first, and matched here as `ILIKE '%term%'`
 * matched them, a term in any case anywhere in the words, ranked the same way. One whose words no
 * key we hold opens is passed over, never shown, and never stops the search (DAR13).
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { groupChats } from "../schema/groups";
import { conversationMessages, conversations } from "../schema/messaging";
import { openedOrNot } from "../sealing/columns";
import type { MessagingDatabase } from "./messaging";

/** How many of their messages are read at a time. */
const searchPage = 500;

/** How many of the terms a message holds, as `ILIKE '%term%'` matched them. */
function termsHeld(body: string, terms: readonly string[]) {
  const folded = body.toLowerCase();
  return terms.filter((term) => folded.includes(term.toLowerCase())).length;
}

function newestFirst(
  one: { readonly matched: number; readonly at: Date; readonly id: bigint },
  other: { readonly matched: number; readonly at: Date; readonly id: bigint }
) {
  if (other.matched !== one.matched) return other.matched - one.matched;
  if (other.at.getTime() !== one.at.getTime()) {
    return other.at.getTime() - one.at.getTime();
  }
  if (other.id === one.id) return 0;
  return other.id > one.id ? 1 : -1;
}

export async function searchOwnMessages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    /** Lower-case words, at least one. A message holding more of them ranks first. */
    readonly terms: readonly string[];
    readonly since?: Date | undefined;
    readonly until?: Date | undefined;
    readonly limit: number;
  }
) {
  const terms = input.terms.filter((term) => term.length > 0).slice(0, 8);
  if (terms.length === 0 || input.limit <= 0) return [];
  /** One page of their messages in the window, older than the last page's oldest. */
  const pageBefore = (before: { at: Date; id: bigint } | undefined) =>
    database
      .select({
        id: conversationMessages.id,
        conversationId: conversationMessages.conversationId,
        channel: conversationMessages.channel,
        direction: conversationMessages.direction,
        body: openedOrNot(conversationMessages.body),
        at: conversationMessages.createdAt,
      })
      .from(conversationMessages)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationMessages.conversationId)
      )
      .where(
        and(
          eq(conversations.userId, input.userId),
          sql`NOT EXISTS (SELECT 1 FROM ${groupChats} WHERE ${groupChats.channel} = ${conversations.channel} AND ${groupChats.providerConversationId} = ${conversations.providerConversationId})`,
          or(
            eq(conversationMessages.status, "received"),
            eq(conversationMessages.status, "sent")
          ),
          input.since
            ? gte(conversationMessages.createdAt, input.since)
            : undefined,
          input.until
            ? lte(conversationMessages.createdAt, input.until)
            : undefined,
          before
            ? or(
                lt(conversationMessages.createdAt, before.at),
                and(
                  eq(conversationMessages.createdAt, before.at),
                  lt(conversationMessages.id, before.id)
                )
              )
            : undefined
        )
      )
      .orderBy(
        desc(conversationMessages.createdAt),
        desc(conversationMessages.id)
      )
      .limit(searchPage);
  const found: (Omit<Awaited<ReturnType<typeof pageBefore>>[number], "body"> & {
    body: string;
    matched: number;
  })[] = [];
  let before: { at: Date; id: bigint } | undefined;
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another, newest first.
    const page = await pageBefore(before);
    for (const row of page) {
      // One whose words no key we hold opens cannot match, and is never shown (DAR13).
      if (!row.body.opened) continue;
      const body = row.body.words;
      const matched = termsHeld(body, terms);
      if (matched > 0) found.push({ ...row, body, matched });
    }
    const last = page.at(-1);
    // Newest first, so once enough hold every term, nothing older can rank above them.
    const settled =
      found.filter((row) => row.matched === terms.length).length >= input.limit;
    if (!last || page.length < searchPage || settled) break;
    before = { at: last.at, id: last.id };
  }
  const hits = found.toSorted(newestFirst).slice(0, input.limit);
  if (hits.length === 0) return [];
  // The next thing said in each hit's chat, from either side, which is where an answer is.
  const next = await Promise.all(
    hits.map(async (hit) => {
      const [row] = await database
        .select({
          direction: conversationMessages.direction,
          body: openedOrNot(conversationMessages.body),
          at: conversationMessages.createdAt,
        })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, hit.conversationId),
            gt(conversationMessages.id, hit.id),
            inArray(conversationMessages.status, ["received", "sent"])
          )
        )
        .orderBy(asc(conversationMessages.id))
        .limit(1);
      // What came next, unless no key we hold opens its words (DAR13).
      return row?.body.opened === true
        ? { direction: row.direction, body: row.body.words, at: row.at }
        : undefined;
    })
  );
  return hits.map((hit, index) => Object.assign(hit, { next: next[index] }));
}
