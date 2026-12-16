/**
 * What a work app is handed from what we made in a conversation (wave 9, 9E, decision WA1): the
 * documents made there that are still kept and not forgotten, newest first, so "make it a Google
 * Sheet" finds the workbook just sent. Rows only: the bytes stay in the blob store under the key
 * the row names.
 */
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db } from "@db";
import { madeFiles } from "@db/schema/files";

export async function madeDocumentsOf(conversationId: string, now: Date) {
  return db
    .select({
      id: madeFiles.id,
      title: madeFiles.title,
      name: madeFiles.name,
      format: madeFiles.format,
      mediaType: madeFiles.mediaType,
      bytes: madeFiles.bytes,
      blobKey: madeFiles.blobKey,
      market: madeFiles.market,
      createdAt: madeFiles.createdAt,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.conversationId, conversationId),
        eq(madeFiles.kind, "document"),
        isNull(madeFiles.forgottenAt),
        gt(madeFiles.expiresAt, now)
      )
    )
    .orderBy(desc(madeFiles.createdAt))
    .limit(20);
}
