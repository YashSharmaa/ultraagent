/**
 * A hosted page's share link (wave 4, A; decision HP6). The owner's own link stays theirs; a share
 * link is a second token, of which only a hash is kept, that opens a copy without their name until
 * the page expires or they stop it. One at a time: a new one replaces the last, so stopping is one
 * act. Also the pages a conversation still has, for `share_page` to find one by name, and the pages
 * background work read for it, which a page may take pictures from.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  like,
  notLike,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { madeFiles } from "../schema/files";
import { backgroundTasks, taskEvidence } from "../schema/tasks";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

/**
 * A share token is 33 random bytes, 44 characters, where an owner's is 32 and 43, so one route
 * tells them apart by length alone and a bad one is turned away with no query.
 */
const shareTokenPattern = /^[A-Za-z0-9_-]{44}$/u;
const ownerTokenPattern = /^[A-Za-z0-9_-]{43}$/u;

export function isShareToken(token: string) {
  return shareTokenPattern.test(token);
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Makes the page's share link, replacing any before it. The token comes back once and is never
 * kept. Undefined when the owner's link is no good any more, or the row is not a page.
 */
export async function shareMadePage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ownerToken: string, now: Date) {
  if (!ownerTokenPattern.test(ownerToken)) return undefined;
  const token = randomBytes(33).toString("base64url");
  const [row] = await database
    .update(madeFiles)
    .set({
      shareTokenHash: tokenHash(token),
      shareExpiresAt: sql`${madeFiles.expiresAt}`,
      sharedAt: now,
    })
    .where(
      and(
        eq(madeFiles.linkTokenHash, tokenHash(ownerToken)),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.linkExpiresAt, now),
        gt(madeFiles.expiresAt, now),
        // Forgotten under a legal hold: kept, and never shared again (XA9).
        isNull(madeFiles.forgottenAt)
      )
    )
    .returning();
  return row ? { row, token } : undefined;
}

/** The same, from chat, for a page found by its id in the person's own conversation. */
export async function shareMadePageById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly conversationId: string },
  now: Date
) {
  const token = randomBytes(33).toString("base64url");
  const [row] = await database
    .update(madeFiles)
    .set({
      shareTokenHash: tokenHash(token),
      shareExpiresAt: sql`${madeFiles.expiresAt}`,
      sharedAt: now,
    })
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.conversationId, input.conversationId),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.expiresAt, now),
        isNull(madeFiles.forgottenAt),
        // A copy of their memory page is never shareable (finding 76).
        notLike(madeFiles.name, "memory-%")
      )
    )
    .returning();
  return row ? { row, token } : undefined;
}

/** Stops the share link, by the owner's link. Whether there was a page to stop it on. */
export async function unshareMadePage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ownerToken: string, now: Date) {
  if (!ownerTokenPattern.test(ownerToken)) return undefined;
  const [row] = await database
    .update(madeFiles)
    .set({ shareTokenHash: null, shareExpiresAt: null })
    .where(
      and(
        eq(madeFiles.linkTokenHash, tokenHash(ownerToken)),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.linkExpiresAt, now),
        gt(madeFiles.expiresAt, now)
      )
    )
    .returning();
  return row;
}

/** Stops the share link from chat. Whether one was out. */
export async function unshareMadePageById<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly conversationId: string }
) {
  const [row] = await database
    .update(madeFiles)
    .set({ shareTokenHash: null, shareExpiresAt: null })
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.conversationId, input.conversationId),
        isNotNull(madeFiles.shareTokenHash)
      )
    )
    .returning();
  return row;
}

/** The page behind a share link that still opens. Undefined for anything else. */
export async function readSharedPage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, token: string, now: Date) {
  if (!shareTokenPattern.test(token)) return undefined;
  const [row] = await database
    .select()
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.shareTokenHash, tokenHash(token)),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.shareExpiresAt, now),
        gt(madeFiles.expiresAt, now),
        isNull(madeFiles.forgottenAt),
        // Nor ever served shared, whatever link it carries (finding 76).
        notLike(madeFiles.name, "memory-%")
      )
    )
    .limit(1);
  return row;
}

/** A conversation's pages that have not expired, newest first. */
export async function livePagesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string, now: Date) {
  return database
    .select({
      id: madeFiles.id,
      title: madeFiles.title,
      createdAt: madeFiles.createdAt,
      expiresAt: madeFiles.expiresAt,
      shared: sql<boolean>`${madeFiles.shareTokenHash} is not null`,
      taskId: madeFiles.taskId,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.conversationId, conversationId),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.expiresAt, now),
        // What they asked to forget is not one of their pages any more, even under a hold (XA9).
        isNull(madeFiles.forgottenAt),
        // A copy of their memory page is not one to list, share or stop (finding 76).
        notLike(madeFiles.name, "memory-%")
      )
    )
    .orderBy(desc(madeFiles.createdAt))
    .limit(20);
}

/**
 * A conversation's pages whose share link is out, newest first, every one of them: what a stop
 * reaches and how many stay shared are said of all of them, not of the 20 newest pages `livePagesOf`
 * lists to choose from (SAF50, the cold check of SAF9).
 */
export async function sharedPagesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string, now: Date) {
  return database
    .select({
      id: madeFiles.id,
      title: madeFiles.title,
      createdAt: madeFiles.createdAt,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.conversationId, conversationId),
        eq(madeFiles.kind, "page"),
        isNotNull(madeFiles.shareTokenHash),
        gt(madeFiles.expiresAt, now),
        isNull(madeFiles.forgottenAt),
        notLike(madeFiles.name, "memory-%")
      )
    )
    .orderBy(desc(madeFiles.createdAt));
}

/**
 * The page a title names, for sharing: only one called exactly that (finding 247), since the yes
 * they gave was to that title. Otherwise the pages whose titles hold those words, to ask again.
 */
export function pageTitledExactly<TPage extends { readonly title: string }>(
  pages: readonly TPage[],
  title: string
): { readonly found: TPage } | { readonly near: readonly string[] } {
  const wanted = title.trim().toLowerCase();
  const found = pages.find((page) => page.title.toLowerCase() === wanted);
  if (found) return { found };
  return {
    near: pages
      .filter(
        (page) =>
          page.title.toLowerCase().includes(wanted) ||
          wanted.includes(page.title.toLowerCase())
      )
      .map((page) => page.title),
  };
}

/**
 * A code job's page drawn again in place (F94, R23): "update the dashboard" with a new job keeps
 * the page's row, so its share link and its place in their chat stay, with the new bytes, title
 * and day. It becomes the new job's, unsent, so it goes to them with that job's result as a made
 * page does. Only a live page a job made, and none they asked to forget. The bytes it held, for
 * the caller to delete, or undefined when there is no such page.
 */
export async function replaceJobPage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly pageId: string;
    readonly conversationId: string;
    readonly taskId: string;
    readonly blobKey: string;
    readonly bytes: number;
    readonly title: string;
    readonly checkedAt: number;
    readonly now: Date;
  }
) {
  return database.transaction(async (tx) => {
    const [before] = await tx
      .select({ blobKey: madeFiles.blobKey })
      .from(madeFiles)
      .where(
        and(
          eq(madeFiles.id, input.pageId),
          eq(madeFiles.conversationId, input.conversationId),
          eq(madeFiles.kind, "page"),
          isNotNull(madeFiles.taskId),
          isNull(madeFiles.forgottenAt),
          gt(madeFiles.expiresAt, input.now)
        )
      )
      .for("update")
      .limit(1);
    if (!before) return undefined;
    await tx
      .update(madeFiles)
      .set({
        blobKey: input.blobKey,
        bytes: input.bytes,
        title: input.title,
        page: { checkedAt: input.checkedAt, sources: [] },
        taskId: input.taskId,
        sentAt: null,
      })
      .where(eq(madeFiles.id, input.pageId));
    return { replaced: before.blobKey };
  });
}

/** Where one of this conversation's live pages is kept, to draw it again (decision LK2). */
export async function livePageBlobOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly conversationId: string },
  now: Date
) {
  const [row] = await database
    .select({ blobKey: madeFiles.blobKey, format: madeFiles.format })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.conversationId, input.conversationId),
        eq(madeFiles.kind, "page"),
        gt(madeFiles.expiresAt, now),
        isNull(madeFiles.forgottenAt)
      )
    )
    .limit(1);
  return row;
}

/**
 * The exact addresses background work for this conversation read and the system recorded, while
 * that record lasts. A page may take a picture from these as from a page read in the turn itself:
 * a worker reads only what its gate let it.
 */
export async function addressesWorkRead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .select({ url: taskEvidence.url })
    .from(taskEvidence)
    .innerJoin(backgroundTasks, eq(taskEvidence.taskId, backgroundTasks.id))
    .where(
      and(
        eq(backgroundTasks.conversationId, conversationId),
        isNotNull(taskEvidence.url)
      )
    )
    .limit(500);
  return new Set(rows.flatMap((row) => (row.url === null ? [] : [row.url])));
}

/**
 * Every copy of a person's memory page still open: the hour-long hosted page `request_memory_page`
 * keeps where the web app's own page cannot open (LK3), by the name it is kept under. "Forget X"
 * draws each again (decision PR10).
 */
export async function liveMemoryCopiesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, userId: string, now: Date) {
  return database
    .select({
      id: madeFiles.id,
      market: madeFiles.market,
      blobKey: madeFiles.blobKey,
      expiresAt: madeFiles.expiresAt,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.userId, userId),
        eq(madeFiles.kind, "page"),
        like(madeFiles.name, "memory-%"),
        gt(madeFiles.expiresAt, now)
      )
    )
    .limit(20);
}

/** A made file that stops opening now: every link to it is gone, and retention takes its bytes. */
export async function endMadeFile<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, now: Date) {
  await database
    .update(madeFiles)
    .set({
      expiresAt: now,
      linkExpiresAt: now,
      shareTokenHash: null,
      shareExpiresAt: null,
    })
    .where(eq(madeFiles.id, id));
}
