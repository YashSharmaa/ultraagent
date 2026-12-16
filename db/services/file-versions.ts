/**
 * Every file made for a conversation that is still kept, oldest first, for its versions (decision
 * HX17): what a code job hands back is a made file, so the versions of "budget.xlsx" are its made
 * files of that name. Read only, and only for one conversation the caller already holds.
 */
import { and, asc, eq, gt, isNull, ne } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { madeFiles } from "../schema/files";
import type { MessagingDatabase } from "./messaging";

export async function keptMadeFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  now: Date
) {
  return database
    .select({
      id: madeFiles.id,
      name: madeFiles.name,
      title: madeFiles.title,
      kind: madeFiles.kind,
      format: madeFiles.format,
      mediaType: madeFiles.mediaType,
      bytes: madeFiles.bytes,
      blobKey: madeFiles.blobKey,
      taskId: madeFiles.taskId,
      createdAt: madeFiles.createdAt,
      expiresAt: madeFiles.expiresAt,
      // Someone else sent it (A3): never one of theirs, so never mounted or restored as theirs.
      receivedFromUserId: madeFiles.receivedFromUserId,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.conversationId, conversationId),
        gt(madeFiles.expiresAt, now),
        // What they asked to forget is never handed back again, even under a hold (XA9).
        isNull(madeFiles.forgottenAt),
        // A hosted page is read where it lives, never brought into a machine.
        ne(madeFiles.kind, "page"),
        // A copy of what another person sent them is theirs to read, never to work on (A3).
        isNull(madeFiles.receivedFromUserId)
      )
    )
    .orderBy(asc(madeFiles.createdAt), asc(madeFiles.id));
}
