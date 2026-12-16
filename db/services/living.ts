/**
 * Living messages and live locations, on any replica (decisions LM5 to LM8). A living message is
 * changed by whoever holds its lease, so two timers or two replicas never edit one message at once,
 * and its words live on the outbound row it points at, so the transcript shows what the person sees.
 * A live location keeps its newest point only, and goes once its share has ended.
 */
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { liveLocations, livingMessages } from "../schema/living";
import type { livingKinds } from "../schema/living";
import { conversationMessages } from "../schema/messaging";
import { backgroundTasks, taskEvidence } from "../schema/tasks";
import type { MessagingDatabase } from "./messaging";

export type LivingRow = typeof livingMessages.$inferSelect;
export type LivingKind = (typeof livingKinds)[number];

interface LivingSubject {
  readonly conversationId: string;
  readonly kind: LivingKind;
  readonly subjectId: string;
}

function whereSubject(subject: LivingSubject) {
  return and(
    eq(livingMessages.conversationId, subject.conversationId),
    eq(livingMessages.kind, subject.kind),
    eq(livingMessages.subjectId, subject.subjectId)
  );
}

/** The row for this thing, made if there is none yet. Its message is not sent here. */
export async function ensureLiving<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: LivingSubject & { readonly channel: string }
) {
  await database
    .insert(livingMessages)
    .values({
      conversationId: input.conversationId,
      channel: input.channel,
      kind: input.kind,
      subjectId: input.subjectId,
    })
    .onConflictDoNothing();
}

export async function readLiving<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, subject: LivingSubject) {
  const [row] = await database
    .select()
    .from(livingMessages)
    .where(whereSubject(subject))
    .limit(1);
  return row;
}

/**
 * The row, held for a moment, if nobody else holds it and it is still live. Undefined means another
 * timer or replica is changing it now, or it has settled: either way there is nothing to do here.
 */
export async function claimLiving<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: LivingSubject & { readonly now: number; readonly leaseMs: number }
) {
  const now = new Date(input.now);
  const [row] = await database
    .update(livingMessages)
    .set({ leaseUntil: new Date(input.now + input.leaseMs) })
    .where(
      and(
        whereSubject(input),
        eq(livingMessages.status, "live"),
        or(
          isNull(livingMessages.leaseUntil),
          lt(livingMessages.leaseUntil, now)
        )
      )
    )
    .returning();
  return row;
}

/** What it shows now, after a send or an edit, and the lease let go. */
export async function saveLivingShown<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  id: string,
  input: {
    readonly now: number;
    readonly contentHash: string;
    readonly renderHash: string;
    /** It went as a new message: the first, a refused edit, or a move to the bottom. */
    readonly newMessage?:
      | {
          readonly providerMessageId: string;
          readonly outboundId?: bigint | undefined;
          readonly moved: boolean;
          readonly notice?: string | null | undefined;
        }
      | undefined;
    /** What it showed changed, beyond its clock. */
    readonly changed: boolean;
    readonly settled: boolean;
    /** Nothing was sent or edited: it settled before it ever went out. */
    readonly quiet?: boolean | undefined;
  }
) {
  const now = new Date(input.now);
  const fresh = input.newMessage;
  const update: PgUpdateSetSource<typeof livingMessages> = {
    contentHash: input.contentHash,
    renderHash: input.renderHash,
    status: input.settled ? "settled" : "live",
    leaseUntil: null,
    updatedAt: now,
  };
  if (input.changed) update.lastChangeAt = now;
  if (fresh !== undefined) {
    update.providerMessageId = fresh.providerMessageId;
    update.editsOnMessage = 0;
    update.sentAt = now;
    if (fresh.outboundId !== undefined) update.outboundId = fresh.outboundId;
    if (fresh.notice !== undefined) update.notice = fresh.notice;
    if (fresh.moved) {
      update.moves = sql`${livingMessages.moves} + 1`;
      update.lastMovedAt = now;
    }
  } else if (input.quiet !== true) {
    update.editCount = sql`${livingMessages.editCount} + 1`;
    update.editsOnMessage = sql`${livingMessages.editsOnMessage} + 1`;
    update.lastEditAt = now;
  }
  await database
    .update(livingMessages)
    .set(update)
    .where(eq(livingMessages.id, id));
}

/** Let go of it with nothing changed, so the next tick can try. */
export async function releaseLiving<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string, now: number) {
  await database
    .update(livingMessages)
    .set({ leaseUntil: null, updatedAt: new Date(now) })
    .where(eq(livingMessages.id, id));
}

/** It cannot be reached or changed again, and nothing tries. */
export async function markLivingGone<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string, now: number) {
  await database
    .update(livingMessages)
    .set({ status: "gone", leaseUntil: null, updatedAt: new Date(now) })
    .where(eq(livingMessages.id, id));
}

/**
 * The newest step the work named, in code's own words, for the card to show (LM5). The row is made
 * here when the card has not gone out yet, so the step is waiting for it when it does.
 */
export async function noteLivingStage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: LivingSubject & {
    readonly channel: string;
    readonly stage: string;
    readonly now: number;
  }
) {
  const now = new Date(input.now);
  await database
    .insert(livingMessages)
    .values({
      conversationId: input.conversationId,
      channel: input.channel,
      kind: input.kind,
      subjectId: input.subjectId,
      stage: input.stage,
      stageAt: now,
    })
    .onConflictDoUpdate({
      target: [
        livingMessages.conversationId,
        livingMessages.kind,
        livingMessages.subjectId,
      ],
      set: { stage: input.stage, stageAt: now, updatedAt: now },
    });
}

// The transcript ------------------------------------------------------------------------------

/** Our message under this key, with the ids the provider gave it. */
export async function outboundByKey<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly key: string }
) {
  const [row] = await database
    .select({
      id: conversationMessages.id,
      status: conversationMessages.status,
      providerMessageId: conversationMessages.providerMessageId,
      laterProviderMessageIds: conversationMessages.laterProviderMessageIds,
      carriedNotice: conversationMessages.carriedNotice,
      body: conversationMessages.body,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.idempotencyKey, input.key)
      )
    )
    .limit(1);
  return row;
}

/** The transcript says what the person sees now, so the next turn reads the same thing. */
export async function setOutboundBody<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint, body: string) {
  await database
    .update(conversationMessages)
    .set({ body })
    .where(
      and(
        eq(conversationMessages.id, id),
        eq(conversationMessages.direction, "out")
      )
    );
}

/**
 * A message a provider sent in place of a refused edit, on the record like any other, so a reaction
 * or a reply to it finds its way back here. Nothing is sent from here.
 */
export async function recordSentInstead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly channel: string;
    readonly key: string;
    readonly body: string;
    readonly providerMessageId: string;
  }
) {
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId: input.conversationId,
      channel: input.channel,
      direction: "out",
      body: input.body,
      idempotencyKey: input.key,
      status: "sent",
      providerMessageId: input.providerMessageId,
    })
    .onConflictDoNothing({
      target: [
        conversationMessages.conversationId,
        conversationMessages.idempotencyKey,
      ],
      where: sql`${conversationMessages.idempotencyKey} IS NOT NULL`,
    })
    .returning({ id: conversationMessages.id });
  return row?.id;
}

/**
 * How many messages, theirs and ours, have gone into the thread since this one: how far up the chat
 * it now sits. Only what reached a screen counts.
 */
export async function messagesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly afterId: bigint }
) {
  const [row] = await database
    .select({ value: count() })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        gt(conversationMessages.id, input.afterId),
        ne(conversationMessages.status, "failed"),
        ne(conversationMessages.status, "suppressed")
      )
    );
  return row?.value ?? 0;
}

// What a job has found so far -----------------------------------------------------------------

/**
 * What a job's card reads of its work so far, from what code wrote down as the tools ran and never
 * the worker's words: the newest options it kept, how many pages it read, and the site its
 * browser was on last.
 */
export async function jobProgress<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const tree = database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.rootId, rootId));
  const [options] = await database
    .select({ text: taskEvidence.text })
    .from(taskEvidence)
    .where(
      and(inArray(taskEvidence.taskId, tree), eq(taskEvidence.kind, "options"))
    )
    .orderBy(desc(taskEvidence.createdAt))
    .limit(1);
  const [pages] = await database
    .select({ value: sql<number>`count(distinct ${taskEvidence.url})::int` })
    .from(taskEvidence)
    .where(
      and(
        inArray(taskEvidence.taskId, tree),
        eq(taskEvidence.kind, "page"),
        sql`${taskEvidence.url} IS NOT NULL`
      )
    );
  const [reached] = await database
    .select({ url: taskEvidence.url })
    .from(taskEvidence)
    .where(
      and(
        inArray(taskEvidence.taskId, tree),
        eq(taskEvidence.kind, "page"),
        eq(taskEvidence.source, "browser_snapshot"),
        sql`${taskEvidence.url} IS NOT NULL`
      )
    )
    .orderBy(desc(taskEvidence.createdAt))
    .limit(1);
  // The prices stores' own pages showed, newest first, for what the job has found so far (SXSY3-7).
  const prices = await database
    .select({ url: taskEvidence.url, text: taskEvidence.text })
    .from(taskEvidence)
    .where(
      and(
        inArray(taskEvidence.taskId, tree),
        eq(taskEvidence.kind, "price"),
        sql`${taskEvidence.url} IS NOT NULL`
      )
    )
    .orderBy(desc(taskEvidence.createdAt))
    .limit(12);
  return {
    optionsText: options?.text,
    pagesRead: pages?.value ?? 0,
    reachedUrl: reached?.url ?? undefined,
    pricesSeen: prices.flatMap(({ url, text }) =>
      url === null ? [] : [{ url, text }]
    ),
  };
}

// Live locations ------------------------------------------------------------------------------

/**
 * The newest point of a live share, over the one before it, and nothing older (LM8). Shares of this
 * thread that have ended go at the same moment.
 */
export async function saveLiveLocation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly providerMessageId: string;
    readonly latitude: number;
    readonly longitude: number;
    readonly liveUntil: Date;
    readonly now: number;
  }
) {
  const now = new Date(input.now);
  await database
    .delete(liveLocations)
    .where(
      and(
        eq(liveLocations.conversationId, input.conversationId),
        lt(liveLocations.liveUntil, now)
      )
    );
  await database
    .insert(liveLocations)
    .values({
      conversationId: input.conversationId,
      providerMessageId: input.providerMessageId,
      latitude: input.latitude,
      longitude: input.longitude,
      liveUntil: input.liveUntil,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [liveLocations.conversationId, liveLocations.providerMessageId],
      set: {
        latitude: input.latitude,
        longitude: input.longitude,
        moves: sql`${liveLocations.moves} + 1`,
        updatedAt: now,
      },
    });
}

/** Every share that has ended, gone. */
export async function deleteEndedLocations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  await database
    .delete(liveLocations)
    .where(lt(liveLocations.liveUntil, new Date(now)));
}

// The rest of a reply that was cut (W11, ruling R14) ---------------------------------------------

/** The key of the row that keeps what did not fit of a reply, beside that reply's own key. */
export function restKeyOf(turnKey: string, partId: string) {
  return `${turnKey}:rest:${partId}`;
}

/**
 * What did not fit of our last reply, where a bare yes now asks for it (W11, ruling R14): the newest
 * line we sent before their message is a reply that was cut, sent since `since`, with no message of
 * theirs in between, and its rest is kept (`restKeyOf`, a row with status `suppressed` that no
 * transcript reader shows). Undefined otherwise, and the yes goes to a model as before.
 */
export async function storedRestBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly beforeId: bigint;
    readonly since: Date;
  }
) {
  const [last] = await database
    .select({
      id: conversationMessages.id,
      turnKey: conversationMessages.turnKey,
      idempotencyKey: conversationMessages.idempotencyKey,
      cutAt: conversationMessages.cutAt,
      createdAt: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        eq(conversationMessages.status, "sent"),
        lt(conversationMessages.id, input.beforeId)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  if (
    last?.turnKey === null ||
    last?.turnKey === undefined ||
    last.cutAt === null ||
    last.createdAt < input.since
  ) {
    return undefined;
  }
  const replyPrefix = `${last.turnKey}:reply:`;
  if (last.idempotencyKey?.startsWith(replyPrefix) !== true) return undefined;
  const [between] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        gt(conversationMessages.id, last.id),
        lt(conversationMessages.id, input.beforeId)
      )
    )
    .limit(1);
  if (between) return undefined;
  const [rest] = await database
    .select({ body: conversationMessages.body })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(
          conversationMessages.idempotencyKey,
          restKeyOf(last.turnKey, last.idempotencyKey.slice(replyPrefix.length))
        )
      )
    )
    .limit(1);
  return rest === undefined || rest.body.trim() === ""
    ? undefined
    : { rest: rest.body };
}
