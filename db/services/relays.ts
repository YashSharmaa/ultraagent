/**
 * People messaging's relays on any replica (PX3, PX4, PX10, PX12): a relay is reserved with the hard
 * caps counted in the same step, so two sends at once can't both take the last place; marked sent
 * once its line went; found again by its key, by its pair or by its receiver; and taken back, copies
 * and all, by a forget. Nothing here decides who may send what: the callers do.
 */
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { cautionKeyOf } from "@core/circles/caution";
import { overRelayCaps, relayRowKey } from "@core/circles/relay";
import type { RelayCaps } from "@core/circles/relay";
import { circleLines, circlePending } from "../schema/circles";
import { madeFiles } from "../schema/files";
import { conversationMessages } from "../schema/messaging";
import { circleMessages } from "../schema/relays";
import type { relayKinds, relayScreens } from "../schema/relays";
import type { MessagingDatabase } from "./messaging";

type Db<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

export type RelayRow = typeof circleMessages.$inferSelect;

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;

/** A list send's own part of the key, before the member's: `px:<send>:<member>`. */
const sendPartOf = sql`split_part(${circleMessages.messageKey}, ':', 2)`;

/**
 * One relay, reserved under its key with the caps counted in the same step (PX12): `already` for a
 * key reserved before (a retried call), `capped` past a cap, else the new row. The sender's lock
 * holds for the step, so every count it reads is the one it adds to.
 */
export async function reserveRelay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly senderUserId: string;
    readonly receiverUserId: string;
    readonly receiverConversationId: string;
    readonly listId?: string | undefined;
    readonly messageKey: string;
    readonly kind: (typeof relayKinds)[number];
    readonly thingKeys: readonly string[];
    readonly caps: RelayCaps;
    readonly now: number;
  }
): Promise<
  | { readonly outcome: "already"; readonly row: RelayRow }
  | { readonly outcome: "capped" }
  | { readonly outcome: "reserved"; readonly row: RelayRow }
> {
  return database.transaction(async (step) => {
    await step.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`relay:${input.senderUserId}`}))`
    );
    const [before] = await step
      .select()
      .from(circleMessages)
      .where(eq(circleMessages.messageKey, input.messageKey))
      .limit(1);
    if (before) return { outcome: "already" as const, row: before };
    const hourAgo = new Date(input.now - hourMs);
    const [pair] = await step
      .select({ count: sql<number>`count(*)::int` })
      .from(circleMessages)
      .where(
        and(
          eq(circleMessages.senderUserId, input.senderUserId),
          eq(circleMessages.receiverUserId, input.receiverUserId),
          gte(circleMessages.createdAt, hourAgo)
        )
      );
    const [day] = await step
      .select({ count: sql<number>`count(*)::int` })
      .from(circleMessages)
      .where(
        and(
          eq(circleMessages.senderUserId, input.senderUserId),
          gte(circleMessages.createdAt, new Date(input.now - dayMs))
        )
      );
    const sendPart = input.messageKey.split(":")[1] ?? "";
    const [list] =
      input.listId === undefined
        ? [undefined]
        : await step
            .select({ count: sql<number>`count(distinct ${sendPartOf})::int` })
            .from(circleMessages)
            .where(
              and(
                eq(circleMessages.senderUserId, input.senderUserId),
                eq(circleMessages.listId, input.listId),
                gte(circleMessages.createdAt, hourAgo),
                sql`${sendPartOf} <> ${sendPart}`
              )
            );
    if (
      overRelayCaps(
        {
          pairHour: pair?.count ?? 0,
          senderDay: day?.count ?? 0,
          listHour: list?.count,
        },
        input.caps
      )
    ) {
      return { outcome: "capped" as const };
    }
    const [row] = await step
      .insert(circleMessages)
      .values({
        senderUserId: input.senderUserId,
        receiverUserId: input.receiverUserId,
        receiverConversationId: input.receiverConversationId,
        listId: input.listId ?? null,
        messageKey: input.messageKey,
        thingKeys: [...input.thingKeys],
        kind: input.kind,
        createdAt: new Date(input.now),
      })
      .returning();
    if (!row) throw new Error("The relay was not saved.");
    return { outcome: "reserved" as const, row };
  });
}

export async function relayByKey<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, messageKey: string) {
  const [row] = await database
    .select()
    .from(circleMessages)
    .where(eq(circleMessages.messageKey, messageKey))
    .limit(1);
  return row;
}

/** The content screen's verdict, which the receiver's turn reads by key (G1, PXV4). */
export async function setRelayScreen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  messageKey: string,
  screen: (typeof relayScreens)[number]
) {
  await database
    .update(circleMessages)
    .set({ screen })
    .where(eq(circleMessages.messageKey, messageKey));
}

/** Jev read a sign in it: the caution line follows it, now or when it goes (PXS3). */
export async function setRelayCaution<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, messageKey: string) {
  await database
    .update(circleMessages)
    .set({ caution: true })
    .where(eq(circleMessages.messageKey, messageKey));
}

/**
 * When the first message of this turn that carried a file of theirs arrived (PXS2): a file they
 * sent us was kept at or after it only if it came with this turn's own message. Undefined when no
 * message of this turn carried one.
 */
export async function firstAttachedAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, turnKey: string) {
  const rows = await database
    .select({
      attachments: conversationMessages.attachments,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.claimKey, turnKey),
        eq(conversationMessages.direction, "in")
      )
    );
  const times = rows
    .filter((row) => row.attachments.length > 0)
    .map((row) => row.createdAt.getTime());
  return times.length === 0 ? undefined : Math.min(...times);
}

/**
 * Whether anything of a relayed line is in the receiver's chat already or on its way there: its
 * words' row (`proactive:<key>`, held to ride a turn or sent) or a thing's (`:t<n>`, sent). A row
 * only reserved is a send that threw, and nothing of it went. A line of which something went is never told to its sender as lost, and its row (the
 * screen's verdict, what a forget finds) never dropped (the cold check of PX22).
 */
export async function relayLineOut<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, conversationId: string, messageKey: string) {
  const own = relayRowKey(messageKey);
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        or(
          eq(conversationMessages.idempotencyKey, own),
          like(conversationMessages.idempotencyKey, `${own}:t%`)
        ),
        inArray(conversationMessages.status, ["sent", "deferred"])
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether a line not marked sent may have reached them on its first try (LAH7): its own row failed
 * after it left (the relay keeps its row only then, LAH1), or something it carried went. A retried
 * call tells it as that, never as held.
 */
export async function relayTriedUnclear<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, conversationId: string, messageKey: string) {
  const own = relayRowKey(messageKey);
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        or(
          and(
            eq(conversationMessages.idempotencyKey, own),
            eq(conversationMessages.status, "failed")
          ),
          and(
            like(conversationMessages.idempotencyKey, `${own}:t%`),
            eq(conversationMessages.status, "sent")
          )
        )
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * It went: from now a reply can be routed to it, and a forget finds it. True for the one call that
 * marked it, so what follows a line once (its caution, the ledger's row) follows it once, whichever
 * server or sweep saw it go (PX22).
 */
export async function markRelaySent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, messageKey: string, now: number) {
  const marked = await database
    .update(circleMessages)
    .set({ sentAt: new Date(now) })
    .where(
      and(
        eq(circleMessages.messageKey, messageKey),
        isNull(circleMessages.sentAt)
      )
    )
    .returning({ id: circleMessages.id });
  return marked.length > 0;
}

/** The receiver-side copies of its things, once each was kept in the receiver's store. */
export async function addRelayCopies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  messageKey: string,
  madeFileIds: readonly string[]
) {
  if (madeFileIds.length === 0) return;
  await database
    .update(circleMessages)
    .set({
      // A Postgres array literal of uuids, as one parameter.
      madeFileIds: sql`${circleMessages.madeFileIds} || ${`{${madeFileIds.join(",")}}`}::uuid[]`,
    })
    .where(eq(circleMessages.messageKey, messageKey));
}

/** Nothing of it went (a drop, a failure, an undo): its row goes, so no cap or forget counts it. */
export async function dropRelay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, messageKey: string) {
  await database
    .delete(circleMessages)
    .where(
      and(
        eq(circleMessages.messageKey, messageKey),
        isNull(circleMessages.sentAt)
      )
    );
}

/** A copy a person received from someone else, so it is never theirs to pass on (A3). */
export async function markReceivedCopy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, madeFileId: string, senderUserId: string) {
  await database
    .update(madeFiles)
    .set({ receivedFromUserId: senderUserId })
    .where(eq(madeFiles.id, madeFileId));
}

/**
 * Relays from one person, to one person or to anyone, since a time: what a forget takes. Each
 * comes with the receiver's chat, so its copies can be found and taken back.
 */
export async function relaysFrom<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly senderUserId: string;
    readonly receiverUserId?: string | undefined;
    readonly since?: Date | undefined;
  }
) {
  return database
    .select()
    .from(circleMessages)
    .where(
      and(
        eq(circleMessages.senderUserId, input.senderUserId),
        input.receiverUserId === undefined
          ? undefined
          : eq(circleMessages.receiverUserId, input.receiverUserId),
        input.since === undefined
          ? undefined
          : gte(circleMessages.createdAt, input.since)
      )
    );
}

/** Every relay a person received, from one sender or from anyone. */
export async function relaysTo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly receiverUserId: string;
    readonly senderUserId?: string | undefined;
  }
) {
  return database
    .select()
    .from(circleMessages)
    .where(
      and(
        eq(circleMessages.receiverUserId, input.receiverUserId),
        input.senderUserId === undefined
          ? undefined
          : eq(circleMessages.senderUserId, input.senderUserId)
      )
    );
}

/**
 * The newest line that went to this person within the window, on any chat of theirs (A10: the
 * window is per person, not per conversation), for a reply with no reply-to.
 */
export async function newestRelayTo<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly receiverUserId: string; readonly since: Date }
) {
  const [row] = await database
    .select()
    .from(circleMessages)
    .where(
      and(
        eq(circleMessages.receiverUserId, input.receiverUserId),
        isNotNull(circleMessages.sentAt),
        gte(circleMessages.sentAt, input.since)
      )
    )
    .orderBy(desc(circleMessages.sentAt))
    .limit(1);
  return row;
}

/** Copies of relays taken back from the receivers' chats: what the channel may still unsend. */
export interface TakenRelayCopy {
  readonly conversationId: string;
  readonly providerMessageIds: readonly string[];
  readonly createdAt: Date;
}

/** A deleted transcript row as a forget unsends it: its chat, its provider ids and its age. */
function copyOf(row: {
  readonly conversationId: string;
  readonly providerMessageId: string | null;
  readonly laterProviderMessageIds: readonly string[] | null;
  readonly createdAt: Date;
}): TakenRelayCopy {
  return {
    conversationId: row.conversationId,
    providerMessageIds: [
      ...(row.providerMessageId === null ? [] : [row.providerMessageId]),
      ...(row.laterProviderMessageIds ?? []),
    ],
    createdAt: row.createdAt,
  };
}

/**
 * The receiver's copies of these relays gone, in one step: the transcript rows, the `circle_lines`
 * rows that pointed at them, the `made_files` rows (their blobs are returned for the caller to
 * delete in the receiver's market store), the held lines still waiting, and the relay rows.
 */
export async function takeRelayCopies<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, rows: readonly RelayRow[]) {
  if (rows.length === 0) {
    const none: readonly TakenRelayCopy[] = [];
    return { messages: none, cautions: none, files: [], held: 0 };
  }
  return database.transaction(async (step) => {
    const rowKeyed = rows.map((row) =>
      and(
        eq(conversationMessages.conversationId, row.receiverConversationId),
        eq(conversationMessages.idempotencyKey, relayRowKey(row.messageKey))
      )
    );
    const messages = await step
      .delete(conversationMessages)
      .where(or(...rowKeyed))
      .returning({
        conversationId: conversationMessages.conversationId,
        providerMessageId: conversationMessages.providerMessageId,
        laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
        createdAt: conversationMessages.createdAt,
      });
    // The files' captions went as their own messages under `<key>:t<n>`, and go with them.
    const thingRows = await step
      .delete(conversationMessages)
      .where(
        or(
          ...rows.map((row) =>
            and(
              eq(
                conversationMessages.conversationId,
                row.receiverConversationId
              ),
              like(
                conversationMessages.idempotencyKey,
                `${relayRowKey(row.messageKey)}:%`
              )
            )
          )
        )
      )
      .returning({
        conversationId: conversationMessages.conversationId,
        providerMessageId: conversationMessages.providerMessageId,
        laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
        createdAt: conversationMessages.createdAt,
      });
    // The caution that followed a line (PXS3) goes with it: ours, so never counted as theirs.
    const cautions = await step
      .delete(conversationMessages)
      .where(
        or(
          ...rows.map((row) =>
            and(
              eq(
                conversationMessages.conversationId,
                row.receiverConversationId
              ),
              eq(
                conversationMessages.idempotencyKey,
                cautionKeyOf(row.messageKey)
              )
            )
          )
        )
      )
      .returning({
        conversationId: conversationMessages.conversationId,
        providerMessageId: conversationMessages.providerMessageId,
        laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
        createdAt: conversationMessages.createdAt,
      });
    await step
      .delete(circleLines)
      .where(
        or(
          ...rows.map((row) =>
            and(
              eq(circleLines.conversationId, row.receiverConversationId),
              eq(circleLines.messageKey, relayRowKey(row.messageKey))
            )
          )
        )
      );
    const fileIds = rows.flatMap((row) => row.madeFileIds);
    const files =
      fileIds.length === 0
        ? []
        : await step
            .delete(madeFiles)
            .where(inArray(madeFiles.id, fileIds))
            .returning({
              market: madeFiles.market,
              blobKey: madeFiles.blobKey,
            });
    const held = await step
      .delete(circlePending)
      .where(
        inArray(
          circlePending.key,
          rows.map((row) => row.messageKey)
        )
      )
      .returning({ key: circlePending.key });
    await step.delete(circleMessages).where(
      inArray(
        circleMessages.id,
        rows.map((row) => row.id)
      )
    );
    return {
      messages: [...messages, ...thingRows].map(copyOf),
      cautions: cautions.map(copyOf),
      files,
      held: held.length,
    };
  });
}

/**
 * Lines from `senderUserId` to `receiverUserId` still held for later, gone (A11): after "forget
 * what I sent dhruv" nothing held can still go. Only that direction, unlike a block's.
 */
export async function dropHeldRelays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly senderUserId: string; readonly receiverUserId: string }
) {
  const gone = await database
    .delete(circlePending)
    .where(
      and(
        eq(circlePending.userId, input.receiverUserId),
        eq(circlePending.aboutUserId, input.senderUserId),
        like(circlePending.key, "px:%")
      )
    )
    .returning({ key: circlePending.key });
  if (gone.length > 0) {
    await database.delete(circleMessages).where(
      and(
        inArray(
          circleMessages.messageKey,
          gone.map((row) => row.key)
        ),
        isNull(circleMessages.sentAt)
      )
    );
  }
  return gone.length;
}

/**
 * A muted sender's lines held for a receiver whose app can't be silent, due now: they wrote, so
 * what waited for their next message goes (plan 3.3, R9).
 */
export async function releaseMutedRelays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, receiverUserId: string, now: number) {
  const due = new Date(now);
  const rows = await database
    .update(circlePending)
    .set({ dueAt: due })
    .where(
      and(
        eq(circlePending.userId, receiverUserId),
        like(circlePending.key, "px:%"),
        eq(circlePending.quiet, true),
        ne(circlePending.dueAt, due)
      )
    )
    .returning({ key: circlePending.key });
  return rows.length;
}

/**
 * Relay rows whose line is gone from the receiver's transcript (a forget there, its retention), and
 * reservations that never went and wait on nothing: deleted by the circle sweep.
 */
export async function purgeRelays<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, now: number) {
  const gone = await database
    .delete(circleMessages)
    .where(
      or(
        and(
          isNotNull(circleMessages.sentAt),
          notExists(
            database
              .select({ one: sql`1` })
              .from(conversationMessages)
              .where(
                and(
                  eq(
                    conversationMessages.conversationId,
                    circleMessages.receiverConversationId
                  ),
                  eq(
                    conversationMessages.idempotencyKey,
                    sql`'proactive:' || ${circleMessages.messageKey}`
                  )
                )
              )
          )
        ),
        and(
          isNull(circleMessages.sentAt),
          lt(circleMessages.createdAt, new Date(now - dayMs)),
          notExists(
            database
              .select({ one: sql`1` })
              .from(circlePending)
              .where(eq(circlePending.key, circleMessages.messageKey))
          )
        )
      )
    )
    .returning({ id: circleMessages.id });
  return gone.length;
}

/**
 * The newest few keys we said in a chat, newest first, past people's relayed lines: what reads
 * whether a question, an undo or an offer of ours is still the last thing said there (A10).
 */
export async function newestOwnKeys<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, conversationId: string, most = 3) {
  const rows = await database
    .select({
      key: conversationMessages.idempotencyKey,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.direction, "out"),
        sql`coalesce(${conversationMessages.idempotencyKey}, '') not like 'proactive:px:%'`
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(most);
  return rows;
}

/** Whether a send already made any relay (a retried call), by its own key part or its one key. */
export async function sendAlreadyMade<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly keys: readonly string[]; readonly send: string }
) {
  const [row] = await database
    .select({
      key: circleMessages.messageKey,
      sentAt: circleMessages.sentAt,
      receiverConversationId: circleMessages.receiverConversationId,
    })
    .from(circleMessages)
    .where(
      or(
        input.keys.length === 0
          ? undefined
          : inArray(circleMessages.messageKey, [...input.keys]),
        like(circleMessages.messageKey, `px:${input.send}:%`)
      )
    )
    .limit(1);
  return row;
}

/** Relays that carried one of these made files of the sender's, and went (A19). */
export async function relaysCarrying<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: {
    readonly senderUserId: string;
    readonly madeFileIds: readonly string[];
  }
) {
  if (input.madeFileIds.length === 0) return [];
  return database
    .select()
    .from(circleMessages)
    .where(
      and(
        eq(circleMessages.senderUserId, input.senderUserId),
        isNotNull(circleMessages.sentAt),
        sql`${circleMessages.thingKeys} && ${`{${input.madeFileIds.map((id) => `m:${id}`).join(",")}}`}::text[]`
      )
    );
}

/**
 * Copies of what this person sent that sit in anyone's store, linked from a relay row or not:
 * the rows go, and where their bytes are comes back for the caller to delete (erasure, A3).
 */
export async function takeReceivedCopiesFrom<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, senderUserId: string) {
  return database
    .delete(madeFiles)
    .where(eq(madeFiles.receivedFromUserId, senderUserId))
    .returning({ market: madeFiles.market, blobKey: madeFiles.blobKey });
}

/** Made files of this person's own, newest first, that a send may name: kept, not forgotten. */
export async function ownMadeFiles<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Db<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: number }
) {
  return database
    .select({
      id: madeFiles.id,
      name: madeFiles.name,
      title: madeFiles.title,
      mediaType: madeFiles.mediaType,
      format: madeFiles.format,
      kind: madeFiles.kind,
      bytes: madeFiles.bytes,
      market: madeFiles.market,
      blobKey: madeFiles.blobKey,
      taskId: madeFiles.taskId,
      receivedFromUserId: madeFiles.receivedFromUserId,
      createdAt: madeFiles.createdAt,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.userId, input.userId),
        sql`${madeFiles.expiresAt} > ${new Date(input.now)}`,
        isNull(madeFiles.forgottenAt)
      )
    )
    .orderBy(desc(madeFiles.createdAt))
    .limit(200);
}

/** The words of a relayed line as the receiver's transcript holds them, for a reply's reading. */
export async function lineBodyOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Db<TQuery, TSchema>, conversationId: string, messageKey: string) {
  const [row] = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.idempotencyKey, relayRowKey(messageKey))
      )
    )
    .limit(1);
  return row?.body;
}
