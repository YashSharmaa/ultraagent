/**
 * A second look's record (decisions SLK1 to SLK14): one typed state on the source job's own root,
 * written once, and moved on by conditional updates so two replicas never both start, decide or end
 * one. A queued look is only this state, never a task row, so it holds no place, reserves no money
 * and never waits in front of a real job. Every function takes its database handle.
 */
import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { secondLookStateSchema } from "@core/orchestration/second-look";
import type {
  SecondLookState,
  SecondLookStateCode,
  SecondLookStop,
} from "@core/orchestration/second-look";
import { openTaskStatuses } from "@core/orchestration/task";
import { backgroundTasks } from "../schema/tasks";
import type { MessagingDatabase } from "./messaging";
import { isSecondLookRoot, like, notSecondLook } from "./tasks";

const openStatuses = [...openTaskStatuses];

/** Where a look still holds words or may yet say something: what a stop reaches. */
const liveStates = [
  "queued",
  "running",
  "decided",
  "sending",
] as const satisfies readonly SecondLookStateCode[];

const stateOf = sql<string>`(${backgroundTasks.secondLook} ->> 'state')`;

/**
 * A state as stored, or undefined for one this version cannot read (which nothing acts on). Its
 * shape is checked by the schema, and the state handed back is the column's own read, so its ask
 * stays the kept words its row holds (PRG255): a parse would hand back plain JSON instead.
 */
export function readSecondLook(
  value: SecondLookState | null | undefined
): SecondLookState | undefined {
  return value !== null &&
    value !== undefined &&
    secondLookStateSchema.safeParse(value).success
    ? value
    : undefined;
}

/** Its words gone, its label too, codes kept: what an ended look leaves (SLK11). */
export function withoutWords(state: SecondLookState): SecondLookState {
  return {
    ...state,
    points: [],
    request: "",
    asked: undefined,
    label: "",
    message: undefined,
  };
}

/**
 * The one state of a source root, written only where it has none (SLK3): a retried delivery of the
 * same root writes nothing twice. True where this call wrote it.
 */
export async function queueSecondLookOn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly rootId: string; readonly state: SecondLookState }
) {
  const rows = await database
    .update(backgroundTasks)
    .set({ secondLook: input.state })
    .where(
      and(
        eq(backgroundTasks.id, input.rootId),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        isNull(backgroundTasks.secondLook)
      )
    )
    .returning({ id: backgroundTasks.id });
  return rows.length > 0;
}

/** Moves a look on, only from the states named, so whoever got there first wins. */
export async function moveSecondLook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly rootId: string;
    readonly from: readonly SecondLookStateCode[];
    readonly next: SecondLookState;
  }
) {
  const rows = await database
    .update(backgroundTasks)
    .set({ secondLook: input.next })
    .where(
      and(
        eq(backgroundTasks.id, input.rootId),
        inArray(stateOf, [...input.from])
      )
    )
    .returning({ id: backgroundTasks.id });
  return rows.length > 0;
}

const sourceColumns = {
  id: backgroundTasks.id,
  conversationId: backgroundTasks.conversationId,
  userId: backgroundTasks.userId,
  market: backgroundTasks.market,
  channel: backgroundTasks.channel,
  subjectHash: backgroundTasks.subjectHash,
  originMessageId: backgroundTasks.originMessageId,
  secondLook: backgroundTasks.secondLook,
};

const queuedAtOf = sql`(${backgroundTasks.secondLook} ->> 'queuedAt')`;

/**
 * Whether a look's only point is our call (SLK38), as `isCallOnly` reads it: false first, so a look
 * that may correct something we said is offered before a person's looks on our call alone.
 */
// A look holds at most one call point (`openPointsOf`), so its only point is one of kind `call`.
const callOnlyOf = sql`(coalesce(jsonb_array_length(${backgroundTasks.secondLook} -> 'points') = 1 AND ${backgroundTasks.secondLook} -> 'points' -> 0 ->> 'kind' = 'call', false))`;

/**
 * Each person's oldest queued look, and those oldest first across people, at most `limit` (SLK4,
 * SLK22): the query itself keeps one per person, so one person's backlog never fills the batch and
 * keeps everyone else's waiting. A person's look that may correct something comes before their
 * looks on our call alone, however much later it was queued (SLK38).
 */
export async function queuedSecondLooks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, limit: number) {
  const oldestPerPerson = database
    .selectDistinctOn([backgroundTasks.subjectHash], { id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(eq(stateOf, "queued"))
    .orderBy(
      asc(backgroundTasks.subjectHash),
      asc(callOnlyOf),
      asc(queuedAtOf),
      asc(backgroundTasks.id)
    );
  return database
    .select(sourceColumns)
    .from(backgroundTasks)
    .where(inArray(backgroundTasks.id, oldestPerPerson))
    .orderBy(asc(queuedAtOf), asc(backgroundTasks.id))
    .limit(limit);
}

/**
 * Source roots whose look still says `running` though it started before then (SLK17): for the
 * sweep, which ends each as failed.
 */
export async function runningSecondLooksStartedBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly before: Date; readonly limit: number }
) {
  return database
    .select(sourceColumns)
    .from(backgroundTasks)
    .where(
      and(
        eq(stateOf, "running"),
        sql`((${backgroundTasks.secondLook} ->> 'startedAt'))::timestamptz < ${input.before.toISOString()}::timestamptz`
      )
    )
    .orderBy(asc(sql`(${backgroundTasks.secondLook} ->> 'startedAt')`))
    .limit(input.limit);
}

/**
 * Source roots whose look was claimed for its send before then and never moved on (SLK26): for the
 * sweep, which ends each as failed, since the process that claimed it is gone.
 */
export async function sendingSecondLooksClaimedBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly before: Date; readonly limit: number }
) {
  return database
    .select(sourceColumns)
    .from(backgroundTasks)
    .where(
      and(
        eq(stateOf, "sending"),
        or(
          sql`(${backgroundTasks.secondLook} ->> 'sendingAt') IS NULL`,
          sql`((${backgroundTasks.secondLook} ->> 'sendingAt'))::timestamptz < ${input.before.toISOString()}::timestamptz`
        )
      )
    )
    .limit(input.limit);
}

/** Source roots whose look has decided to speak and whose message is due (SLK10). */
export async function dueSecondLookMessages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly limit: number }
) {
  return database
    .select(sourceColumns)
    .from(backgroundTasks)
    .where(
      and(
        eq(stateOf, "decided"),
        or(
          sql`(${backgroundTasks.secondLook} ->> 'deliverAt') IS NULL`,
          sql`((${backgroundTasks.secondLook} ->> 'deliverAt'))::timestamptz <= ${input.now.toISOString()}::timestamptz`
        )
      )
    )
    .limit(input.limit);
}

/** The source root's row of a second-look task, with its state. */
export async function sourceOfLook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const [row] = await database
    .select(sourceColumns)
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, rootId))
    .limit(1);
  return row;
}

/** Whether this person has open work they asked for: anything but a second look (SLK4). */
export async function hasRealWorkOpen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, subjectHash: string) {
  const [row] = await database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.subjectHash, subjectHash),
        inArray(backgroundTasks.status, openStatuses),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        notSecondLook()
      )
    )
    .limit(1);
  return row !== undefined;
}

/** Second looks running now, for a person or a market (SLK4). */
export async function secondLooksRunning<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly subjectHash?: string; readonly market?: string }
) {
  const [row] = await database
    .select({ n: count() })
    .from(backgroundTasks)
    .where(
      and(
        input.subjectHash === undefined
          ? undefined
          : eq(backgroundTasks.subjectHash, input.subjectHash),
        input.market === undefined
          ? undefined
          : eq(backgroundTasks.market, input.market),
        inArray(backgroundTasks.status, openStatuses),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        isSecondLookRoot()
      )
    );
  return row?.n ?? 0;
}

/** Second looks this person started since then, for the day's cap (SLK4). */
export async function secondLooksStartedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly subjectHash: string; readonly since: Date }
) {
  const [row] = await database
    .select({ n: count() })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.subjectHash, input.subjectHash),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        isSecondLookRoot(),
        gte(backgroundTasks.createdAt, input.since)
      )
    );
  return row?.n ?? 0;
}

/**
 * Whether a look of this chat is still live, queued, running, decided or sending (SLK20, SLK26):
 * what lets their "stop" reach one through the cancel tool when no job of theirs is open.
 */
export async function hasLiveSecondLook<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, conversationId),
        inArray(stateOf, [...liveStates])
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Stops every live look these reach, by a person's word or for them (SLK12, SLK26): ONE conditional
 * update from any live state (queued, running, decided, sending) to `stopped`, its words cleared in
 * the same write, so a start, an ending or a delivery that moves the look meanwhile can never make
 * the stop miss it: whichever live state the row holds when the write reaches it, it ends. Every
 * other move is conditional on the exact state it expects, so each fails once a look is stopped.
 * The task ids of every look it stopped come back for the caller to cancel through the task
 * machinery; one whose task already ended cancels nothing. `terms` reaches only looks whose words
 * hold one ("forget X"): a live look keeps their ask's words and its label in every live state, its
 * message's too once decided, until it ends (SLK29), so a term that only their ask held still
 * reaches one that has decided.
 */
export async function stopSecondLooks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userIds?: readonly string[] | undefined;
    readonly conversationIds?: readonly string[] | undefined;
    readonly rootIds?: readonly string[] | undefined;
    readonly terms?: readonly string[] | undefined;
    readonly by: SecondLookStop;
  }
) {
  const userIds = input.userIds ?? [];
  const conversationIds = input.conversationIds ?? [];
  const rootIds = input.rootIds ?? [];
  const none = { stopped: [], running: [] };
  if (
    userIds.length === 0 &&
    conversationIds.length === 0 &&
    rootIds.length === 0
  ) {
    return none;
  }
  const terms = input.terms;
  if (terms?.length === 0) return none;
  // What `withoutWords` leaves, written by the database on the row as it stands at the write.
  // Its words go with it, its ask by its pieces too (registry batch 7b, PRG238), as `withoutWords`.
  const ended = sql`((${backgroundTasks.secondLook} - 'message' - 'asked') || jsonb_build_object('state', 'stopped', 'outcome', ${input.by}::text, 'points', '[]'::jsonb, 'request', '', 'label', ''))`;
  const rows = await database
    .update(backgroundTasks)
    .set({ secondLook: ended })
    .where(
      and(
        or(
          userIds.length > 0
            ? inArray(backgroundTasks.userId, [...userIds])
            : undefined,
          conversationIds.length > 0
            ? inArray(backgroundTasks.conversationId, [...conversationIds])
            : undefined,
          rootIds.length > 0
            ? inArray(backgroundTasks.id, [...rootIds])
            : undefined
        ),
        inArray(stateOf, [...liveStates]),
        terms === undefined
          ? undefined
          : or(
              ...terms.map(
                (term) =>
                  sql`(${backgroundTasks.secondLook})::text ILIKE ${like(term)}`
              )
            )
      )
    )
    .returning({
      id: backgroundTasks.id,
      taskId: sql<string | null>`(${backgroundTasks.secondLook} ->> 'taskId')`,
    });
  return {
    stopped: rows.map(({ id }) => id),
    running: rows.flatMap(({ taskId }) => (taskId === null ? [] : [taskId])),
  };
}
