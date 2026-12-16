/**
 * The rows behind files made for someone (`schema/files.ts`). A link's token goes to its owner and
 * only its hash stays here, as with a one-time link, though this one opens as often as they like
 * until it runs out.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  notInArray,
  or,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { madeFileCopies, madeFiles } from "../schema/files";
import { conversationMessages, conversations } from "../schema/messaging";
import { backgroundTasks } from "../schema/tasks";
import type { MadePageFacts } from "../schema/files";
import { openedOrNot } from "../sealing/columns";
import type { AuditDatabase } from "./audit/ledger";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = AuditDatabase<TQuery, TSchema>;

/** What a link's token looks like, so a bad one is turned away with no query. */
const madeFileTokenPattern = /^[A-Za-z0-9_-]{43}$/u;

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export type MadeFileRow = typeof madeFiles.$inferSelect;

/**
 * A job that "forget X" stopped (its root ended as `erased`) makes nothing afterwards (F47): the
 * row is refused, and the caller's store write goes with it, as any failed keep does.
 */
export class MadeAfterForgetError extends Error {
  constructor() {
    super("The job this file was made for was stopped by a forget.");
    this.name = "MadeAfterForgetError";
  }
}

/** One made file to keep, with an optional link minted with it. */
interface MadeFileInput {
  readonly id: string;
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly taskId?: string | undefined;
  readonly kind: MadeFileRow["kind"];
  readonly format: string;
  readonly title: string;
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly blobKey: string;
  readonly page?: MadePageFacts | undefined;
  readonly expiresAt: Date;
  /** Mint a link now, good until this. Its token comes back once and is never kept. */
  readonly linkUntil?: Date | undefined;
}

export async function createMadeFile<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: MadeFileInput) {
  const token = input.linkUntil
    ? randomBytes(32).toString("base64url")
    : undefined;
  const { taskId } = input;
  if (taskId !== undefined) {
    // The job's root row, read under a share lock: a forget's stop waits for this write to land,
    // so its sweep sees the file, and a write after the stop is refused (F47).
    return database.transaction(async (transaction) => {
      const [task] = await transaction
        .select({ stopReason: backgroundTasks.stopReason })
        .from(backgroundTasks)
        .where(eq(backgroundTasks.id, taskId))
        .for("share");
      if (task?.stopReason === "erased") throw new MadeAfterForgetError();
      return insertMadeFile(transaction, input, token);
    });
  }
  return insertMadeFile(database, input, token);
}

async function insertMadeFile<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: MadeFileInput,
  token: string | undefined
) {
  const [row] = await database
    .insert(madeFiles)
    .values({
      id: input.id,
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      taskId: input.taskId,
      kind: input.kind,
      format: input.format,
      title: input.title,
      name: input.name,
      mediaType: input.mediaType,
      bytes: input.bytes,
      blobKey: input.blobKey,
      page: input.page,
      expiresAt: input.expiresAt,
      linkTokenHash: token === undefined ? undefined : tokenHash(token),
      linkExpiresAt: input.linkUntil,
    })
    .returning();
  if (!row) throw new Error("The file's row was not written.");
  return { row, token };
}

/** A file behind a link that is still good. Undefined for anything else, and nothing says which. */
export async function readMadeFileByToken<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, token: string, now: Date) {
  if (!madeFileTokenPattern.test(token)) return undefined;
  const [row] = await database
    .select()
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.linkTokenHash, tokenHash(token)),
        gt(madeFiles.linkExpiresAt, now),
        gt(madeFiles.expiresAt, now),
        // Forgotten under a legal hold: kept, and never opened again (XA9).
        isNull(madeFiles.forgottenAt)
      )
    )
    .limit(1);
  return row;
}

/**
 * One file they made, by its id and only theirs, while it is still kept and not forgotten: the
 * invoice a chaser carries (F93, CWK8). Undefined for anything else, and nothing says which.
 */
export async function madeFileOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly id: string; readonly userId: string; readonly now: Date }
) {
  const [row] = await database
    .select()
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.id, input.id),
        eq(madeFiles.userId, input.userId),
        gt(madeFiles.expiresAt, input.now),
        isNull(madeFiles.forgottenAt)
      )
    )
    .limit(1);
  return row;
}

/**
 * Pictures made for them in this conversation by these names, newest first: still kept, not
 * forgotten, and none someone else sent them (W18). What `send_picture` and `edit_image` pick from,
 * so a picture from another chat, or another person's, is never one of them.
 */
export async function madePicturesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly names: readonly string[];
    readonly now: Date;
  }
) {
  if (input.names.length === 0) return [];
  return database
    .select()
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.conversationId, input.conversationId),
        eq(madeFiles.userId, input.userId),
        eq(madeFiles.kind, "image"),
        inArray(madeFiles.name, [...input.names]),
        gt(madeFiles.expiresAt, input.now),
        isNull(madeFiles.forgottenAt),
        isNull(madeFiles.receivedFromUserId)
      )
    )
    .orderBy(desc(madeFiles.createdAt), desc(madeFiles.id))
    .limit(20);
}

/** What background work made and has not handed over yet. */
export async function unsentFilesOfTasks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskIds: readonly string[]) {
  if (taskIds.length === 0) return [];
  return (
    database
      .select()
      .from(madeFiles)
      .where(
        and(
          inArray(madeFiles.taskId, [...taskIds]),
          isNull(madeFiles.sentAt),
          // What they asked to forget is never handed over after, even under a hold (XA9).
          isNull(madeFiles.forgottenAt)
        )
      )
      // In the order they were made: a shopping job's card, then its photos (decision SC4).
      .orderBy(asc(madeFiles.createdAt), asc(madeFiles.id))
  );
}

/**
 * Every file one job made, sent or not, in the order made, by its kind and name alone: which of
 * them a later file of the same name replaced (MY11).
 */
export async function madeNamesOfTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, taskId: string) {
  return database
    .select({ id: madeFiles.id, kind: madeFiles.kind, name: madeFiles.name })
    .from(madeFiles)
    .where(eq(madeFiles.taskId, taskId))
    .orderBy(asc(madeFiles.createdAt), asc(madeFiles.id));
}

export async function markMadeFileSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, now: Date) {
  await database
    .update(madeFiles)
    .set({ sentAt: now })
    .where(eq(madeFiles.id, id));
}

/** One copy of a made thing outside our store (FGT8): a chat message, or their store's file. */
export type MadeFileCopy =
  | { readonly kind: "message"; readonly ref: string }
  | {
      readonly kind: "store";
      readonly ref: string;
      readonly provider: "google" | "microsoft";
      readonly url: string;
    };

/**
 * One send of made things (FGT13): what it carries, the conversation it goes to, and our own key
 * for it, the idempotency key it goes under.
 */
export interface MadeFileSend {
  readonly madeFileIds: readonly string[];
  readonly conversationId: string;
  readonly key: string;
}

/**
 * A send of made things, noted on each thing it carries before anything of it goes (FGT13), by our
 * own key for it, and open until what it put out is noted: so a forget that ends one while the send
 * is under way, or after a send whose copies could not be noted, never says it is gone. The same
 * key sent again opens it again. Throws where it cannot be written, and then the send does not go:
 * a copy that leaves with no note of it could never be followed (fail closed).
 */
export async function beginMadeFileSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, send: MadeFileSend) {
  if (send.madeFileIds.length === 0) return;
  await database
    .insert(madeFileCopies)
    .values(
      send.madeFileIds.map((madeFileId) => ({
        madeFileId,
        conversationId: send.conversationId,
        kind: "send" as const,
        ref: send.key,
      }))
    )
    .onConflictDoUpdate({
      target: [
        madeFileCopies.madeFileId,
        madeFileCopies.kind,
        madeFileCopies.ref,
      ],
      set: { settledAt: null },
    });
}

/**
 * What one send put out, noted on each thing it carried by its holder's own ids (FGT8), and the
 * send settled (FGT13), in one transaction: no copies settles a send that put out nothing. One
 * already noted is not noted twice. `at` is when its messages went, where that was earlier; `open`
 * notes them and leaves the send open, where it put out something more that has no id.
 */
export async function settleMadeFileSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  send: MadeFileSend,
  copies: readonly MadeFileCopy[],
  options: { readonly at?: Date | undefined; readonly open?: boolean } = {}
) {
  if (send.madeFileIds.length === 0) return;
  const noted = copies.filter(({ ref }) => ref !== "");
  const { at } = options;
  await database.transaction(async (transaction) => {
    if (noted.length > 0) {
      await transaction
        .insert(madeFileCopies)
        .values(
          send.madeFileIds.flatMap((madeFileId) =>
            noted.map((copy) => ({
              madeFileId,
              conversationId: send.conversationId,
              kind: copy.kind,
              ref: copy.ref,
              provider: copy.kind === "store" ? copy.provider : null,
              url: copy.kind === "store" ? copy.url : null,
              createdAt: at,
            }))
          )
        )
        .onConflictDoNothing();
    }
    if (options.open === true) return;
    await transaction
      .update(madeFileCopies)
      .set({ settledAt: new Date() })
      .where(
        and(
          inArray(madeFileCopies.madeFileId, [...send.madeFileIds]),
          eq(madeFileCopies.kind, "send"),
          eq(madeFileCopies.ref, send.key)
        )
      );
  });
}

/** What a held send keeps in the clear beside its sealed words (DAR2): the ids of what landed. */
const landedInTheClear = z.object({
  landedIds: z.array(z.string()).optional(),
});

/**
 * Sends of made things still open (FGT13), settled where the transcript keeps an owed message by
 * their key: one that went, by every id it went as and at the time it went; one dropped before it
 * went, as nothing. With `dropHeld`, one still held to go later is dropped now, so it never goes,
 * and what of it landed before it was held is noted. One in hand, gone from the transcript, with no
 * id, or never owed (a file, an album, a store's file: those settle as they land) stays open, since
 * nothing proves where it went. By person, as a forget begins and before it takes a row of the
 * transcript, or by the things a forget ends. How many it settled.
 */
export async function settleOpenSends<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input:
    | { readonly userId: string }
    | { readonly madeFileIds: readonly string[] },
  options: { readonly dropHeld: boolean }
) {
  if ("madeFileIds" in input && input.madeFileIds.length === 0) return 0;
  const open = await database
    .select({
      madeFileId: madeFileCopies.madeFileId,
      conversationId: madeFileCopies.conversationId,
      key: madeFileCopies.ref,
      messageRowId: conversationMessages.id,
      status: conversationMessages.status,
      providerMessageId: conversationMessages.providerMessageId,
      laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
      at: conversationMessages.createdAt,
    })
    .from(madeFileCopies)
    .innerJoin(madeFiles, eq(madeFiles.id, madeFileCopies.madeFileId))
    .innerJoin(
      conversationMessages,
      and(
        eq(conversationMessages.conversationId, madeFileCopies.conversationId),
        eq(conversationMessages.idempotencyKey, madeFileCopies.ref)
      )
    )
    .where(
      and(
        eq(madeFileCopies.kind, "send"),
        isNull(madeFileCopies.settledAt),
        "userId" in input
          ? eq(madeFiles.userId, input.userId)
          : inArray(madeFileCopies.madeFileId, [...input.madeFileIds])
      )
    );
  let settled = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One send at a time, and there are few. */
  for (const row of open) {
    const send: MadeFileSend = {
      madeFileIds: [row.madeFileId],
      conversationId: row.conversationId,
      key: row.key,
    };
    if (row.status === "sent") {
      const ids = [
        row.providerMessageId ?? "",
        ...(row.laterProviderMessageIds ?? []),
      ].filter((id) => id !== "");
      if (ids.length === 0) continue;
      await settleMadeFileSend(
        database,
        send,
        ids.map((ref) => ({ kind: "message", ref })),
        { at: row.at }
      );
      settled += 1;
      continue;
    }
    if (row.status === "suppressed") {
      await settleMadeFileSend(database, send, []);
      settled += 1;
      continue;
    }
    if (row.status !== "deferred" || !options.dropHeld) continue;
    // Dropped only while it is still held: a sweep that has it in hand already keeps it open.
    const [dropped] = await database
      .update(conversationMessages)
      .set({ status: "suppressed" })
      .where(
        and(
          eq(conversationMessages.id, row.messageRowId),
          eq(conversationMessages.status, "deferred")
        )
      )
      // Row by row (DAR13): a held send whose words no key we hold opens is still dropped and
      // settled by the ids it keeps in the clear, and never stops the rest (SXR6).
      .returning({ deferred: openedOrNot(conversationMessages.deferred) });
    if (dropped === undefined) continue;
    const landed =
      dropped.deferred === null
        ? []
        : dropped.deferred.opened
          ? dropped.deferred.words.landedIds
          : (landedInTheClear.safeParse(dropped.deferred.stored).data
              ?.landedIds ?? []);
    await settleMadeFileSend(
      database,
      send,
      landed.map((ref) => ({ kind: "message", ref })),
      { at: row.at }
    );
    settled += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return settled;
}

/**
 * Every copy of these made things noted (FGT8), those a forget already ended with their time, and
 * each send of them with whether it settled (FGT13): a thing with none at all, or with a send still
 * open, may have a copy out whose id is not known.
 */
export async function copiesOfMadeFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, madeFileIds: readonly string[]) {
  if (madeFileIds.length === 0) return [];
  return database
    .select({
      id: madeFileCopies.id,
      madeFileId: madeFileCopies.madeFileId,
      conversationId: madeFileCopies.conversationId,
      kind: madeFileCopies.kind,
      ref: madeFileCopies.ref,
      provider: madeFileCopies.provider,
      url: madeFileCopies.url,
      createdAt: madeFileCopies.createdAt,
      endedAt: madeFileCopies.endedAt,
      settledAt: madeFileCopies.settledAt,
    })
    .from(madeFileCopies)
    .where(inArray(madeFileCopies.madeFileId, [...madeFileIds]))
    .orderBy(asc(madeFileCopies.createdAt));
}

/** These copies are gone from where they were: taken back from the chat, or in their store's bin. */
export async function endMadeFileCopies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ids: readonly string[], at: Date) {
  if (ids.length === 0) return;
  await database
    .update(madeFileCopies)
    .set({ endedAt: at })
    .where(inArray(madeFileCopies.id, [...ids]));
}

/** A fresh link to a file, for sending it later than it was made. Its token comes back once. */
export async function renewMadeFileLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string, until: Date) {
  const token = randomBytes(32).toString("base64url");
  await database
    .update(madeFiles)
    .set({ linkTokenHash: tokenHash(token), linkExpiresAt: until })
    .where(and(eq(madeFiles.id, id), isNull(madeFiles.forgottenAt)));
  return token;
}

/** Everything made in these conversations, for an export. Words and facts, never bytes. */
export async function madeFilesOfConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  return database
    .select({
      kind: madeFiles.kind,
      format: madeFiles.format,
      title: madeFiles.title,
      name: madeFiles.name,
      bytes: madeFiles.bytes,
      page: madeFiles.page,
      createdAt: madeFiles.createdAt,
      expiresAt: madeFiles.expiresAt,
      // Forgotten under a legal hold: an export still shows it, marked (finding 322).
      forgottenAt: madeFiles.forgottenAt,
    })
    .from(madeFiles)
    .where(inArray(madeFiles.conversationId, [...conversationIds]));
}

/** These made files by their ids, forgotten or not, for a forget to end (SF24). */
export async function madeFilesByIds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return database
    .select({
      id: madeFiles.id,
      kind: madeFiles.kind,
      blobKey: madeFiles.blobKey,
    })
    .from(madeFiles)
    .where(inArray(madeFiles.id, [...ids]));
}

/**
 * What these jobs made from when each first held a file a forget took (SF24): every made file of a
 * task of each tree, made at or after that moment, forgotten or not, for the forget to end.
 */
export async function madeFilesOfTreesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  trees: readonly { readonly rootId: string; readonly since: Date }[]
) {
  if (trees.length === 0) return [];
  return database
    .select({
      id: madeFiles.id,
      kind: madeFiles.kind,
      blobKey: madeFiles.blobKey,
    })
    .from(madeFiles)
    .innerJoin(backgroundTasks, eq(backgroundTasks.id, madeFiles.taskId))
    .where(
      or(
        ...trees.map((tree) =>
          and(
            eq(backgroundTasks.rootId, tree.rootId),
            gte(madeFiles.createdAt, tree.since)
          )
        )
      )
    );
}

/** These rows, whose bytes have gone: an incognito window's made files (finding 66). */
export async function deleteMadeFileRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, ids: readonly string[]) {
  if (ids.length === 0) return 0;
  const gone = await database
    .delete(madeFiles)
    .where(inArray(madeFiles.id, [...ids]))
    .returning({ id: madeFiles.id });
  return gone.length;
}

/**
 * Rows past their time, gone, with where their bytes were so those can go too. A person a legal
 * hold covers keeps theirs (finding 87).
 */
export async function purgeExpiredMadeFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  now: Date,
  heldUsers: readonly string[] = []
) {
  return database
    .delete(madeFiles)
    .where(
      and(
        lte(madeFiles.expiresAt, now),
        heldUsers.length === 0
          ? undefined
          : notInArray(madeFiles.userId, [...heldUsers])
      )
    )
    .returning({ market: madeFiles.market, blobKey: madeFiles.blobKey });
}

/** Whose conversation this is, for a row that has to say. */
export async function conversationUserId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ userId: conversations.userId })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row?.userId;
}
