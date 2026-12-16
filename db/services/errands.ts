/**
 * The durable record of errands (wave 7, 7A; decisions ER1 to ER12): their handles, pauses, ends
 * and plans, their steps, what happened to them as codes, the result sets finished jobs kept, and
 * the messages that belong to them. The rows that hold each errand's work (`background_tasks`,
 * `monitors`, `scheduled_agent_jobs`, `workstreams`) stay the truth of where it is; this adds what
 * they lack. Every function takes its database handle, and each step is one statement or one short
 * transaction, so replicas can all run it.
 */
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Column } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  errandPlanSchema,
  planPartKept,
  resultPickSchema,
} from "@core/errands/model";
import type {
  ErrandKind,
  ErrandOutcome,
  ErrandPlan,
  ResultPick,
} from "@core/errands/model";
import {
  jsonMentionsTerms,
  mentionsTerms,
  withoutTerms,
} from "@core/memory/edits";
import {
  askedKinds,
  piecesOfKinds,
  piecesOfStored,
  storedOf,
  writtenOf,
} from "@core/control-plane/registry/pieces";
import type { WrittenWords } from "@core/control-plane/registry/pieces";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { piecesText } from "@core/orchestration/job-words";
import { mostPartsPerTask } from "@core/orchestration/kinds";
import {
  errandEvents,
  errandMessages,
  errandSteps,
  errands,
  offers,
  resultSets,
} from "../schema/errands";
import { auditLegalHolds } from "../schema/audit";
import { conversationMessages } from "../schema/messaging";
import { monitors } from "../schema/monitors";
import { scheduledAgentJobs } from "../schema/schedules";
import type { MessagingDatabase } from "./messaging";

/** One field of a plan's words, read back as words a new job may carry. */
function written(field: ErrandPlan["asked"]) {
  return writtenOf(piecesOfKinds(piecesOfStored(field), askedKinds));
}

/** A plan's words as a new job may carry them: what they asked, what it is told, each part's. */
export interface PlanWords {
  readonly asked: WrittenWords;
  readonly told: WrittenWords;
  readonly parts?: readonly WrittenWords[] | undefined;
}

/**
 * A plan's words as this store kept them, read back by their pieces (registry batch 7b, decision
 * PRG238) for a restart to start its new job with: what they asked, what the job is told and each
 * part's words. Undefined where any piece is a legacy row's, a plan kept before the cutover, whose
 * words no new job may carry (the tables' own triggers), or of a kind no writer writes.
 */
export function planWordsOf(plan: ErrandPlan): PlanWords | undefined {
  const asked = written(plan.asked);
  const told = written(plan.told);
  if (asked === undefined || told === undefined) return undefined;
  const parts = plan.partsTold?.map(written);
  if (parts?.some((part) => part === undefined) === true) return undefined;
  return {
    asked,
    told,
    parts: parts?.flatMap((part) => (part === undefined ? [] : [part])),
  };
}

export type ErrandRow = typeof errands.$inferSelect;
type ErrandEventCode = (typeof errandEvents.$inferInsert)["code"];

// Starting ----------------------------------------------------------------------------------------

export interface NewErrand {
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly channel: string;
  readonly subjectHash: string;
  readonly kind: ErrandKind;
  readonly sourceId: string;
  readonly label: string;
  readonly originMessageId?: string | undefined;
  /** A loose end's next move. */
  readonly waitingOn?: "them" | "us" | undefined;
  /** A loose end's due day on their clock, as YYYY-MM-DD, read by code (ON-DUE-OWED). */
  readonly dueOn?: string | undefined;
  /** Their words for when it is due. */
  readonly dueSaid?: string | undefined;
  /** Who is owed it, in their words. */
  readonly owedTo?: string | undefined;
  /** A job's parts, each with the worker that runs it. */
  readonly steps?:
    | readonly {
        readonly label: string;
        readonly taskId?: string | undefined;
      }[]
    | undefined;
  readonly now: number;
}

/**
 * A job's plan as its one writer takes it (the cold check on batch 7b's fixes, R1): what a restart
 * needs beside its words, and its words by their pieces, a person's or a model's framed words or a
 * seed's, each checked by class as it is kept (`storedOf`), so neither a row's plan nor a string
 * passes for them; and the view the plan's text is worded from. A plan is never handed in whole:
 * `z.custom<ErrandPlan>()` forges one, kept words and all, with no cast.
 */
export interface JobPlan extends JobPlanFacts, PlanWords {
  readonly prompts: RegistryView;
}

/** What a restart needs of a job beside its words, which the job's own words make up (PRG238). */
export interface JobPlanFacts {
  readonly kind: ErrandPlan["kind"];
  readonly label: string;
  readonly vouchedHosts: readonly string[];
  /** A press that commits them was made on the job it starts again from (TF25), kept on. */
  readonly afterPress?: true | undefined;
  /**
   * Each part's own kind, in the parts' order, for one plan of parts of different kinds (decision
   * SXS2-P3b-1): a plan starts again as its parts' kinds, never as the root's.
   */
  readonly partKinds?: readonly string[] | undefined;
  /** The sites a held document's remake leaves out (SCP3), kept on a later restart. */
  readonly leftOut?: readonly string[] | undefined;
}

/**
 * Words cut to a length the plan keeps them at, the half of an emoji a cut leaves kept as the
 * U+FFFD a text column stores for it, as a piece keeps its words (PRG262): Postgres's jsonb refuses
 * a lone half outright, which failed the write of the whole job. Well-formed words stay as they are.
 */
function cutWords(words: string, most: number) {
  return words.slice(0, most).toWellFormed();
}

/**
 * A job's plan as its row keeps it: its words by their pieces, kept here and nowhere else, and as
 * text for a card and a log, each text held to the plan's own lengths, as every caller once cut it.
 */
function keptPlanOf(plan: JobPlan): ErrandPlan {
  const parts = (plan.parts ?? []).slice(0, mostPartsPerTask);
  const asked = storedOf(plan.asked);
  const told = storedOf(plan.told);
  const partsTold = parts.map((part) => storedOf(part));
  return {
    kind: plan.kind,
    label: cutWords(plan.label, 60),
    request: cutWords(piecesText(plan.prompts, plan.asked), 4000),
    assignment: cutWords(piecesText(plan.prompts, plan.told), 8000),
    // A plan's parts are kept whole, a flight part's own plan of how its search goes included, so a
    // card or a log reads all of it (SXS2-P3b-7); parts of one kind are a part each, as before.
    parts:
      parts.length === 0
        ? undefined
        : parts.map((part) =>
            cutWords(
              piecesText(plan.prompts, part),
              plan.partKinds === undefined ? 1000 : planPartKept
            )
          ),
    // A plan of parts of different kinds keeps each part's kind, in the parts' order (SXS2-P3b-1).
    partKinds: plan.partKinds?.slice(0, mostPartsPerTask),
    vouchedHosts: plan.vouchedHosts.slice(0, 40),
    afterPress: plan.afterPress,
    leftOut: plan.leftOut?.slice(0, 10),
    asked,
    told,
    partsTold: parts.length === 0 ? undefined : partsTold,
  };
}

/**
 * One errand, with the next handle this person has, under a lock on them so two starting at once
 * never share one. Run inside the transaction that writes what holds its work, where there is one.
 * A source that has an errand already keeps it, and gets it back. It keeps no plan: only a job's
 * own writer does (`createJobErrandIn`).
 */
export async function createErrandIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: MessagingDatabase<TQuery, TSchema>,
  input: NewErrand
): Promise<ErrandRow> {
  return insertErrand(transaction, input, undefined);
}

/**
 * A job's errand and the plan a restart needs of it (decision ER8), in the transaction that writes
 * the job (`createTask`, owner-listed in `wordsWriterOwners`): its words kept by their pieces here,
 * from words checked by class.
 */
export async function createJobErrandIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: MessagingDatabase<TQuery, TSchema>,
  input: Omit<NewErrand, "kind"> & { readonly plan: JobPlan }
): Promise<ErrandRow> {
  const plan = keptPlanOf(input.plan);
  return insertErrand(transaction, { ...input, kind: "job" }, plan);
}

async function insertErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: MessagingDatabase<TQuery, TSchema>,
  input: NewErrand,
  plan: ErrandPlan | undefined
): Promise<ErrandRow> {
  await transaction.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`errand-handle:${input.userId}`}, 0))`
  );
  const [existing] = await transaction
    .select()
    .from(errands)
    .where(
      and(eq(errands.kind, input.kind), eq(errands.sourceId, input.sourceId))
    )
    .limit(1);
  if (existing) return existing;
  const [top] = await transaction
    .select({ handle: sql<number>`COALESCE(MAX(${errands.handle}), 0)` })
    .from(errands)
    .where(eq(errands.userId, input.userId));
  const at = new Date(input.now);
  const [row] = await transaction
    .insert(errands)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      subjectHash: input.subjectHash,
      handle: (top?.handle ?? 0) + 1,
      kind: input.kind,
      sourceId: input.sourceId,
      label: labelOf(input.label),
      originMessageId: input.originMessageId,
      plan,
      waitingOn: input.waitingOn,
      dueOn: input.dueOn,
      dueSaid: input.dueSaid,
      owedTo: input.owedTo,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  if (!row) throw new Error("An errand was not written.");
  const steps = input.steps ?? [];
  if (steps.length > 1) {
    await transaction.insert(errandSteps).values(
      steps.map((step, index) => ({
        errandId: row.id,
        place: index + 1,
        label: labelOf(step.label),
        taskId: step.taskId,
        createdAt: at,
      }))
    );
  }
  await transaction.insert(errandEvents).values({
    conversationId: input.conversationId,
    errandId: row.id,
    code: "begun",
    at,
  });
  return row;
}

/** One errand, in a transaction of its own. */
export async function createErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, input: NewErrand) {
  return database.transaction((transaction) =>
    createErrandIn(transaction, input)
  );
}

function labelOf(label: string) {
  const line = label.replaceAll(/\s+/gu, " ").trim();
  return (line === "" ? "that" : line).slice(0, 120);
}

/**
 * A job started again in the same errand ("keep going", "try again"): it takes the new task tree
 * as its source, its new parts as its steps, and is open again, so its #n stays theirs. Its plan's
 * words are the ones its store made again from the plan it starts from (`planWordsOf`), kept again
 * by their pieces here, so a later restart starts from the same words; never a row's plan whole.
 */
export async function restartErrandIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly errandId: string;
    readonly sourceId: string;
    readonly plan: JobPlan;
    readonly steps?:
      | readonly {
          readonly label: string;
          readonly taskId?: string | undefined;
        }[]
      | undefined;
    readonly code: "kept_going" | "restarted";
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const plan = keptPlanOf(input.plan);
  const [row] = await transaction
    .update(errands)
    .set({
      sourceId: input.sourceId,
      plan,
      endedAt: null,
      outcome: null,
      pausedAt: null,
      pausedLeftMs: null,
      updatedAt: at,
    })
    .where(eq(errands.id, input.errandId))
    .returning();
  if (!row) return undefined;
  await transaction.delete(errandSteps).where(eq(errandSteps.errandId, row.id));
  const steps = input.steps ?? [];
  if (steps.length > 1) {
    await transaction.insert(errandSteps).values(
      steps.map((step, index) => ({
        errandId: row.id,
        place: index + 1,
        label: labelOf(step.label),
        taskId: step.taskId,
        createdAt: at,
      }))
    );
  }
  await transaction.insert(errandEvents).values({
    conversationId: row.conversationId,
    errandId: row.id,
    code: input.code,
    at,
  });
  return row;
}

// Reading ------------------------------------------------------------------------------------------

/** A conversation's errands that are open, or ended since this, newest first. */
export async function errandsOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly endedSince: Date }
) {
  return database
    .select()
    .from(errands)
    .where(
      and(
        eq(errands.conversationId, input.conversationId),
        or(isNull(errands.endedAt), gte(errands.endedAt, input.endedSince))
      )
    )
    .orderBy(desc(errands.createdAt));
}

export async function errandOfSource<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly kind: ErrandKind; readonly sourceId: string }
) {
  const [row] = await database
    .select()
    .from(errands)
    .where(
      and(eq(errands.kind, input.kind), eq(errands.sourceId, input.sourceId))
    )
    .limit(1);
  return row;
}

/**
 * The kinds of one plan's parts (decision SXS2-P3b-1), from the errand a job's root is, in the parts'
 * order: undefined for every other job. The errand keeps it once the root has ended and its words
 * are gone, so a plan is still one plan when its answer is put together, and on a retry.
 */
export async function planKindsOfJob<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const row = await errandOfSource(database, { kind: "job", sourceId: rootId });
  const kept = errandPlanSchema.safeParse(row?.plan);
  const kinds = kept.success ? kept.data.partKinds : undefined;
  return kinds !== undefined && kinds.length >= 2 ? kinds : undefined;
}

/**
 * A job's errand marked as one a press that commits them was made on (TF25), on the plan it keeps
 * for their own "keep going", so the note a chat model is handed never invites a restart once the
 * job's evidence is gone. Nothing where no plan is kept.
 */
export async function markErrandAfterPress<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, sourceId: string) {
  await database
    .update(errands)
    .set({ plan: sql`${errands.plan} || '{"afterPress":true}'::jsonb` })
    .where(
      and(
        eq(errands.kind, "job"),
        eq(errands.sourceId, sourceId),
        isNotNull(errands.plan)
      )
    );
}

export async function readErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, errandId: string) {
  const [row] = await database
    .select()
    .from(errands)
    .where(eq(errands.id, errandId))
    .limit(1);
  return row;
}

/** The errand a person's handle names. */
export async function errandByHandle<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly handle: number }
) {
  const [row] = await database
    .select()
    .from(errands)
    .where(
      and(eq(errands.userId, input.userId), eq(errands.handle, input.handle))
    )
    .limit(1);
  return row;
}

/** Which of these sources already have errands, so the rest can be adopted. */
export async function errandSourcesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly kind: ErrandKind; readonly sourceIds: readonly string[] }
) {
  if (input.sourceIds.length === 0) return new Set<string>();
  const rows = await database
    .select({ sourceId: errands.sourceId })
    .from(errands)
    .where(
      and(
        eq(errands.kind, input.kind),
        inArray(errands.sourceId, [...input.sourceIds])
      )
    );
  return new Set(rows.map(({ sourceId }) => sourceId));
}

export async function stepsOfErrands<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, errandIds: readonly string[]) {
  if (errandIds.length === 0) return [];
  return database
    .select()
    .from(errandSteps)
    .where(inArray(errandSteps.errandId, [...errandIds]))
    .orderBy(errandSteps.errandId, errandSteps.place);
}

// Moving -------------------------------------------------------------------------------------------

export async function markErrandPaused<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly errandId: string;
    readonly leftMs?: number | undefined;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .update(errands)
    .set({ pausedAt: at, pausedLeftMs: input.leftMs ?? null, updatedAt: at })
    .where(
      and(
        eq(errands.id, input.errandId),
        isNull(errands.pausedAt),
        isNull(errands.endedAt)
      )
    )
    .returning();
  if (row) {
    await database.insert(errandEvents).values({
      conversationId: row.conversationId,
      errandId: row.id,
      code: "paused",
      at,
    });
  }
  return row;
}

/** A pause, written before the tree moved, keeps how long the job had left, for its resume. */
export async function keepPausedLeft<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly errandId: string; readonly leftMs: number }
) {
  await database
    .update(errands)
    .set({
      pausedLeftMs: Math.min(
        Math.max(0, Math.round(input.leftMs)),
        2_000_000_000
      ),
    })
    .where(and(eq(errands.id, input.errandId), isNotNull(errands.pausedAt)));
}

/** What it had left of its time when paused, for a job: undefined when it was not paused. */
export async function markErrandResumed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly errandId: string; readonly now: number }
) {
  const at = new Date(input.now);
  const [before] = await database
    .select({ leftMs: errands.pausedLeftMs })
    .from(errands)
    .where(and(eq(errands.id, input.errandId), isNotNull(errands.pausedAt)))
    .limit(1);
  const [row] = await database
    .update(errands)
    .set({ pausedAt: null, pausedLeftMs: null, updatedAt: at })
    .where(and(eq(errands.id, input.errandId), isNotNull(errands.pausedAt)))
    .returning();
  if (!row) return undefined;
  await database.insert(errandEvents).values({
    conversationId: row.conversationId,
    errandId: row.id,
    code: "resumed",
    at,
  });
  return { row, leftMs: before?.leftMs ?? undefined };
}

/**
 * It ended, as the rows that held its work say. Its plan goes with it, their words, unless an offer
 * to pick it up again keeps it (`keepPlan`), until that offer is taken or runs out.
 */
export async function markErrandEnded<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly errandId: string;
    readonly outcome: ErrandOutcome;
    readonly keepPlan?: boolean | undefined;
    /** The line of our own words it closed with (er-r56), where it was resolved. */
    readonly resolution?: string | undefined;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const [row] = await database
    .update(errands)
    .set({
      endedAt: at,
      outcome: input.outcome,
      resolution: input.resolution?.slice(0, 200),
      pausedAt: null,
      pausedLeftMs: null,
      plan: input.keepPlan === true ? undefined : null,
      updatedAt: at,
    })
    .where(and(eq(errands.id, input.errandId), isNull(errands.endedAt)))
    .returning();
  if (row) {
    await database.insert(errandEvents).values({
      conversationId: row.conversationId,
      errandId: row.id,
      code: "ended",
      at,
    });
  }
  return row;
}

export async function noteErrandEvent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly errandId?: string | undefined;
    readonly code: ErrandEventCode;
    readonly now: number;
  }
) {
  const [row] = await database
    .insert(errandEvents)
    .values({
      conversationId: input.conversationId,
      errandId: input.errandId,
      code: input.code,
      at: new Date(input.now),
    })
    .returning({ id: errandEvents.id });
  return row?.id;
}

// A status asked beside a change (GAP-57) ---------------------------------------------------------

/** They asked how their work is going. Whoever claims it answers it: the door, or a turn. */
export async function askedForStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly now: number }
) {
  return noteErrandEvent(database, { ...input, code: "status_asked" });
}

/**
 * Takes the status they asked for, if nobody has: one row, one answerer. A turn takes the newest
 * one asked within the window before it; the door takes its own by id.
 */
export async function claimStatusAsk<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly by: string;
    /** The door's own ask. */
    readonly id?: bigint | undefined;
    /** A turn takes one asked at most this long ago. */
    readonly withinMs?: number | undefined;
    readonly now: number;
  }
) {
  const candidate =
    input.id ??
    (
      await database
        .select({ id: errandEvents.id })
        .from(errandEvents)
        .where(
          and(
            eq(errandEvents.conversationId, input.conversationId),
            eq(errandEvents.code, "status_asked"),
            isNull(errandEvents.claimedBy),
            gt(errandEvents.at, new Date(input.now - (input.withinMs ?? 0)))
          )
        )
        .orderBy(desc(errandEvents.id))
        .limit(1)
    )[0]?.id;
  if (candidate === undefined) return false;
  const [row] = await database
    .update(errandEvents)
    .set({ claimedBy: input.by.slice(0, 200) })
    .where(and(eq(errandEvents.id, candidate), isNull(errandEvents.claimedBy)))
    .returning({ id: errandEvents.id });
  return row !== undefined;
}

export async function statusAskTaken<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: bigint) {
  const [row] = await database
    .select({ claimedBy: errandEvents.claimedBy })
    .from(errandEvents)
    .where(eq(errandEvents.id, id))
    .limit(1);
  return row?.claimedBy !== null && row?.claimedBy !== undefined;
}

// Result sets ----------------------------------------------------------------------------------

/** What a finished job's card kept, until the market's messages go. */
export async function keepResultSet<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly errandId?: string | undefined;
    readonly userId: string;
    readonly market: string;
    readonly action: "checkout" | "flight";
    readonly label: string;
    readonly picks: readonly ResultPick[];
    readonly pick: number;
    readonly messageKey?: string | undefined;
    readonly keepForMs: number;
    readonly now: number;
  }
) {
  // Only picks that read as picks: a page each, as the card showed it.
  const picks = input.picks.filter(
    (pick) => resultPickSchema.safeParse(pick).success
  );
  if (picks.length === 0) return undefined;
  const [row] = await database
    .insert(resultSets)
    .values({
      conversationId: input.conversationId,
      errandId: input.errandId,
      userId: input.userId,
      market: input.market,
      action: input.action,
      label: labelOf(input.label),
      picks,
      pick: input.pick,
      messageKey: input.messageKey,
      createdAt: new Date(input.now),
      expiresAt: new Date(input.now + input.keepForMs),
    })
    .returning();
  return row;
}

/** What this conversation's finished jobs kept and still keep, newest first. */
export async function resultSetsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: number;
    readonly limit?: number | undefined;
  }
) {
  return database
    .select()
    .from(resultSets)
    .where(
      and(
        eq(resultSets.conversationId, input.conversationId),
        gt(resultSets.expiresAt, new Date(input.now))
      )
    )
    .orderBy(desc(resultSets.createdAt))
    .limit(input.limit ?? 20);
}

// Messages ------------------------------------------------------------------------------------------

/** A message that belongs to an errand or answers an offer, by the channel's own key. */
export async function linkMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly ref: string;
    readonly errandId?: string | undefined;
    readonly offerId?: string | undefined;
    readonly role: "reply" | "tap" | "topic";
    readonly now: number;
  }
) {
  if (input.errandId === undefined && input.offerId === undefined) return;
  await database
    .insert(errandMessages)
    .values({
      conversationId: input.conversationId,
      ref: input.ref.slice(0, 300),
      errandId: input.errandId,
      offerId: input.offerId,
      role: input.role,
      createdAt: new Date(input.now),
    })
    .onConflictDoNothing();
}

export async function linksOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly refs: readonly string[] }
) {
  if (input.refs.length === 0) return [];
  return database
    .select()
    .from(errandMessages)
    .where(
      and(
        eq(errandMessages.conversationId, input.conversationId),
        inArray(errandMessages.ref, [...input.refs])
      )
    );
}

/** The inbound rows of a burst, by the channel's keys, from the first being answered on. */
export async function inboundRefsFrom<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly fromId: bigint }
) {
  const rows = await database
    .select({ eventId: conversationMessages.providerEventId })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "in"),
        gte(conversationMessages.id, input.fromId)
      )
    )
    .orderBy(conversationMessages.id)
    .limit(12);
  return rows.flatMap(({ eventId }) => (eventId ? [`in:${eventId}`] : []));
}

/** An outbound message's key, by the id the channel gave it, for a reply or a tap on it. */
export async function outboundKeyOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly providerMessageId: string }
) {
  const [row] = await database
    .select({
      key: conversationMessages.idempotencyKey,
      turnKey: conversationMessages.turnKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.direction, "out"),
        or(
          eq(conversationMessages.providerMessageId, input.providerMessageId),
          sql`${input.providerMessageId} = ANY(${conversationMessages.laterProviderMessageIds})`
        )
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(1);
  return row;
}

// Rights ---------------------------------------------------------------------------------------------

/** What they can read back about their errands: each by its handle, what it kept, what it offered. */
export async function errandsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationIds: readonly string[]
) {
  if (conversationIds.length === 0)
    return { errands: [], resultSets: [], offers: [] };
  const ids = [...conversationIds];
  const [errandRows, setRows, offerRows] = await Promise.all([
    database.select().from(errands).where(inArray(errands.conversationId, ids)),
    database
      .select()
      .from(resultSets)
      .where(inArray(resultSets.conversationId, ids)),
    database.select().from(offers).where(inArray(offers.conversationId, ids)),
  ]);
  return {
    errands: errandRows.map((row) => ({
      handle: row.handle,
      kind: row.kind,
      label: row.label,
      startedAt: row.createdAt,
      pausedAt: row.pausedAt,
      endedAt: row.endedAt,
      outcome: row.outcome,
      resolution: row.resolution,
      plan: row.plan,
      dueOn: row.dueOn,
      dueSaid: row.dueSaid,
      owedTo: row.owedTo,
    })),
    resultSets: setRows.map((row) => ({
      label: row.label,
      picks: row.picks,
      keptUntil: row.expiresAt,
    })),
    offers: offerRows.map((row) => ({
      source: row.source,
      said: row.line,
      about: row.label,
      state: row.state,
      until: row.expiresAt,
    })),
  };
}

/**
 * "Forget X" in what errands hold (wave 6 leftover 2). Labels and plans that say it lose it; a
 * result set or an offer that holds it goes whole, since a yes to one missing a word runs nothing.
 * The open errands it named come back, for the caller to stop what is still running about it.
 */
export async function forgetInErrandRows<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  const { terms } = input;
  if (terms.length === 0) return { named: [], removed: 0 };
  return database.transaction(async (transaction) => {
    const holds = (text: string) => withoutTerms(text, terms) !== text;
    const rows = await transaction
      .select()
      .from(errands)
      .where(
        and(
          eq(errands.userId, input.userId),
          or(
            ...terms.map((term) => sql`${errands.label} ILIKE ${likeOf(term)}`),
            ...terms.map(
              (term) => sql`${errands.plan}::text ILIKE ${likeOf(term)}`
            ),
            ...terms.map(
              (term) => sql`${errands.owedTo} ILIKE ${likeOf(term)}`
            ),
            ...terms.map(
              (term) => sql`${errands.dueSaid} ILIKE ${likeOf(term)}`
            ),
            ...terms.map(
              (term) => sql`${errands.resolution} ILIKE ${likeOf(term)}`
            )
          )
        )
      );
    const named: ErrandRow[] = [];
    let removed = 0;
    /** Their words in a loose end's own fields go whole, as a plan does: none is left half said. */
    const kept = (text: string | null) =>
      text !== null && holds(text) ? null : text;
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, one row after another. */
    for (const row of rows) {
      const label = withoutTerms(row.label, terms);
      // The plan's own words, its pieces among them, read past each escape (H6).
      const plan =
        row.plan && jsonMentionsTerms(JSON.stringify(row.plan), terms)
          ? null
          : row.plan;
      const owedTo = kept(row.owedTo);
      const dueSaid = kept(row.dueSaid);
      // The line it closed with holds their question: it goes whole too (er-r56).
      const resolution = kept(row.resolution);
      if (
        holds(row.label) ||
        plan !== row.plan ||
        owedTo !== row.owedTo ||
        dueSaid !== row.dueSaid ||
        resolution !== row.resolution
      ) {
        await transaction
          .update(errands)
          .set({
            label: label.trim() === "" ? "that" : label,
            plan,
            owedTo,
            dueSaid,
            resolution,
            // A day read from words that went goes with them.
            dueOn: dueSaid === null ? null : row.dueOn,
          })
          .where(eq(errands.id, row.id));
        named.push(row);
        removed += 1;
      }
    }
    await transaction
      .update(errandSteps)
      .set({ label: sql`'…'` })
      .where(
        and(
          inArray(
            errandSteps.errandId,
            transaction
              .select({ id: errands.id })
              .from(errands)
              .where(eq(errands.userId, input.userId))
          ),
          or(
            ...terms.map(
              (term) => sql`${errandSteps.label} ILIKE ${likeOf(term)}`
            )
          )
        )
      );
    /* oxlint-enable eslint/no-await-in-loop */
    const sets = await transaction
      .delete(resultSets)
      .where(
        and(
          eq(resultSets.userId, input.userId),
          or(
            ...terms.map(
              (term) => sql`${resultSets.label} ILIKE ${likeOf(term)}`
            ),
            ...terms.map(
              (term) => sql`${resultSets.picks}::text ILIKE ${likeOf(term)}`
            )
          )
        )
      )
      .returning({ id: resultSets.id });
    const offered = await transaction
      .delete(offers)
      .where(
        and(
          eq(offers.userId, input.userId),
          or(
            ...terms.map((term) => sql`${offers.label} ILIKE ${likeOf(term)}`),
            ...terms.map((term) => sql`${offers.line} ILIKE ${likeOf(term)}`),
            ...terms.map(
              (term) => sql`${offers.slots}::text ILIKE ${likeOf(term)}`
            ),
            ...terms.map(
              (term) => sql`${offers.picks}::text ILIKE ${likeOf(term)}`
            )
          )
        )
      )
      .returning({ id: offers.id });
    return { named, removed: removed + sets.length + offered.length };
  });
}

/**
 * A stretch's forget ("since", "this conversation", "forget everything") and incognito's end in
 * what errands hold (the convergence cold check on registry 7b, item 4): every errand of theirs of
 * the kinds it is given whose words were written in the stretch, by `words_at` (0107: made in it, or
 * a word written into its label, plan, loose end or closing line in it; an end, a press's flag or a
 * forget writes none, PRG293), in the one conversation or every one of theirs, loses them whole, its
 * plan with every piece it keeps among them, and its steps their labels; with terms, only one whose
 * words say one. A stretch's forget gives the kinds whose work it stops (`kindsAStretchStops`): a
 * standing thing set up then stays, words and all, theirs to stop by name (B4, PRG294); incognito's
 * end, which takes every row made in its window, gives every kind. For a stretch, a result set or an
 * offer made in it goes whole too, as one that holds X goes, since a yes to one missing its words
 * runs nothing (incognito's end takes those with every row made in its window). The errands that
 * lost words, with their kinds (one a forget already took every word of has none to lose, and is
 * not counted again), and how many rows went.
 */
export async function forgetErrandWordsWrittenSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly conversationId?: string | undefined;
    readonly from: Date;
    /** Where a held incognito window ended: nothing written after it goes (finding 120). */
    readonly until?: Date | undefined;
    /** Only rows made before this: incognito's end takes the rows made in its window whole. */
    readonly madeBefore?: Date | undefined;
    readonly terms: readonly string[];
    /** The kinds it reaches: a stretch's forget, the work it stops; incognito's end, every kind. */
    readonly kinds: readonly ErrandKind[];
  }
) {
  const { terms } = input;
  const inChat = (column: Column) =>
    input.conversationId === undefined
      ? undefined
      : eq(column, input.conversationId);
  const worded = await database
    .select({
      id: errands.id,
      kind: errands.kind,
      label: errands.label,
      plan: errands.plan,
      owedTo: errands.owedTo,
      dueSaid: errands.dueSaid,
      resolution: errands.resolution,
    })
    .from(errands)
    .where(
      and(
        eq(errands.userId, input.userId),
        inChat(errands.conversationId),
        inArray(errands.kind, [...input.kinds]),
        input.madeBefore === undefined
          ? undefined
          : lt(errands.createdAt, input.madeBefore),
        gte(errands.wordsAt, input.from),
        input.until === undefined
          ? undefined
          : lte(errands.wordsAt, input.until)
      )
    );
  const cleared =
    terms.length === 0
      ? worded
      : worded.filter(
          (row) =>
            mentionsTerms(
              [row.label, row.owedTo, row.dueSaid, row.resolution]
                .filter((text) => text !== null)
                .join("\n"),
              terms
            ) || jsonMentionsTerms(JSON.stringify(row.plan), terms)
        );
  const ids = cleared.map((row) => row.id);
  // An errand a forget already took every word of has none to lose: it is not counted again.
  const lost =
    ids.length === 0
      ? []
      : await database
          .update(errands)
          .set({
            label: "that",
            plan: null,
            owedTo: null,
            dueSaid: null,
            dueOn: null,
            resolution: null,
          })
          .where(
            and(
              inArray(errands.id, ids),
              or(
                ne(errands.label, "that"),
                isNotNull(errands.plan),
                isNotNull(errands.owedTo),
                isNotNull(errands.dueSaid),
                isNotNull(errands.resolution)
              )
            )
          )
          .returning({ id: errands.id, kind: errands.kind });
  if (ids.length > 0) {
    await database
      .update(errandSteps)
      .set({ label: sql`'…'` })
      .where(inArray(errandSteps.errandId, ids));
  }
  let removed = 0;
  if (input.madeBefore === undefined) {
    const madeIn = (column: Column) =>
      and(
        gte(column, input.from),
        input.until === undefined ? undefined : lte(column, input.until)
      );
    const sets = await database
      .select({
        id: resultSets.id,
        label: resultSets.label,
        picks: resultSets.picks,
      })
      .from(resultSets)
      .where(
        and(
          eq(resultSets.userId, input.userId),
          inChat(resultSets.conversationId),
          madeIn(resultSets.createdAt)
        )
      );
    const offered = await database
      .select({
        id: offers.id,
        label: offers.label,
        line: offers.line,
        slots: offers.slots,
        picks: offers.picks,
      })
      .from(offers)
      .where(
        and(
          eq(offers.userId, input.userId),
          inChat(offers.conversationId),
          madeIn(offers.createdAt)
        )
      );
    const setsGo = sets.flatMap((row) =>
      terms.length === 0 ||
      mentionsTerms(row.label, terms) ||
      jsonMentionsTerms(JSON.stringify(row.picks), terms)
        ? [row.id]
        : []
    );
    const offersGo = offered.flatMap((row) =>
      terms.length === 0 ||
      mentionsTerms(`${row.label}\n${row.line}`, terms) ||
      jsonMentionsTerms(JSON.stringify(row.slots), terms) ||
      jsonMentionsTerms(JSON.stringify(row.picks), terms)
        ? [row.id]
        : []
    );
    if (setsGo.length > 0) {
      await database.delete(resultSets).where(inArray(resultSets.id, setsGo));
    }
    if (offersGo.length > 0) {
      await database.delete(offers).where(inArray(offers.id, offersGo));
    }
    removed = setsGo.length + offersGo.length;
  }
  return {
    cleared: lost,
    removed: removed + lost.length,
  };
}

function likeOf(term: string) {
  return `%${term.replaceAll(/[\\%_]/gu, (mark) => `\\${mark}`)}%`;
}

// Retention -------------------------------------------------------------------------------------------

/**
 * What a market's message retention takes: errands that ended before this (their steps, events,
 * links and result sets go with them), result sets past their time, and offers that ended or ran
 * out. A legal hold on someone keeps theirs.
 */
export async function purgeEndedErrands<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly market: string | undefined;
    readonly before: Date;
    readonly heldUsers: readonly string[];
    readonly now: Date;
  }
) {
  // A hold on everything keeps everything; one on a person keeps theirs (`heldUsers`).
  const [everything] = await database
    .select({ id: auditLegalHolds.id })
    .from(auditLegalHolds)
    .where(
      and(isNull(auditLegalHolds.subjectId), isNull(auditLegalHolds.releasedAt))
    )
    .limit(1);
  if (everything) return 0;
  const notHeld = (
    column:
      | typeof errands.userId
      | typeof offers.userId
      | typeof resultSets.userId
  ) =>
    input.heldUsers.length === 0
      ? undefined
      : notInArray(column, [...input.heldUsers]);
  // A plan nothing can restart any more goes now: no offer to pick its errand up still stands.
  await database
    .update(errands)
    .set({ plan: null })
    .where(
      and(
        isNotNull(errands.endedAt),
        isNotNull(errands.plan),
        sql`NOT EXISTS (SELECT 1 FROM ${offers} WHERE ${offers.errandId} = ${errands.id} AND ${offers.state} = 'open' AND ${offers.expiresAt} > ${input.now})`,
        notHeld(errands.userId)
      )
    );
  const ended = await database
    .delete(errands)
    .where(
      and(
        isNotNull(errands.endedAt),
        lt(errands.endedAt, input.before),
        input.market === undefined
          ? undefined
          : eq(errands.market, input.market),
        notHeld(errands.userId)
      )
    )
    .returning({ id: errands.id });
  const sets = await database
    .delete(resultSets)
    .where(
      and(
        lt(resultSets.expiresAt, input.now),
        input.market === undefined
          ? undefined
          : eq(resultSets.market, input.market),
        notHeld(resultSets.userId)
      )
    )
    .returning({ id: resultSets.id });
  // An offer's words have no use once it has run out or been answered, and a day on, a tap on its
  // button is told it has closed without it.
  const aDayAgo = new Date(input.now.getTime() - 24 * 60 * 60_000);
  const offered = await database
    .delete(offers)
    .where(
      and(
        or(
          lt(offers.expiresAt, aDayAgo),
          and(
            notInArray(offers.state, ["open"]),
            lt(
              sql`COALESCE(${offers.answeredAt}, ${offers.createdAt})`,
              aDayAgo
            )
          )
        ),
        input.market === undefined
          ? undefined
          : eq(offers.market, input.market),
        notHeld(offers.userId)
      )
    )
    .returning({ id: offers.id });
  return ended.length + sets.length + offered.length;
}

// What holds the work of errands that are not jobs --------------------------------------------------

/**
 * A conversation's watches that still stand (a chaser waiting on their [Send] included, WT6) or
 * have ended lately, for adopting and reading them.
 */
export async function watchesOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly conversationId: string;
    readonly ids?: readonly string[] | undefined;
  }
) {
  return database
    .select({
      id: monitors.id,
      label: monitors.label,
      kind: monitors.kind,
      status: monitors.status,
      state: monitors.state,
      workspaceId: monitors.workspaceId,
      createdByUserId: monitors.createdByUserId,
      nextCheckAt: monitors.nextCheckAt,
      createdAt: monitors.createdAt,
      updatedAt: monitors.updatedAt,
    })
    .from(monitors)
    .where(
      and(
        eq(monitors.conversationChannel, input.channel),
        eq(monitors.conversationId, input.conversationId),
        input.ids === undefined
          ? inArray(monitors.status, ["active", "paused", "waiting"])
          : or(
              inArray(monitors.status, ["active", "paused", "waiting"]),
              input.ids.length > 0
                ? inArray(monitors.id, [...input.ids])
                : undefined
            )
      )
    );
}

/** A conversation's schedules that still stand, or the ones named, whatever their state. */
export async function schedulesOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly conversationId: string;
    readonly ids?: readonly string[] | undefined;
  }
) {
  return database
    .select({
      id: scheduledAgentJobs.id,
      prompt: scheduledAgentJobs.prompt,
      say: scheduledAgentJobs.say,
      status: scheduledAgentJobs.status,
      nextRunAt: scheduledAgentJobs.nextRunAt,
      workspaceId: scheduledAgentJobs.workspaceId,
      createdByUserId: scheduledAgentJobs.createdByUserId,
      createdAt: scheduledAgentJobs.createdAt,
      updatedAt: scheduledAgentJobs.updatedAt,
    })
    .from(scheduledAgentJobs)
    .where(
      and(
        eq(sql`${scheduledAgentJobs.conversationChannel}::text`, input.channel),
        eq(scheduledAgentJobs.conversationId, input.conversationId),
        input.ids === undefined
          ? inArray(scheduledAgentJobs.status, ["active", "paused"])
          : or(
              inArray(scheduledAgentJobs.status, ["active", "paused"]),
              input.ids.length > 0
                ? inArray(scheduledAgentJobs.id, [...input.ids])
                : undefined
            )
      )
    );
}
