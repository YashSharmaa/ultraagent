/**
 * The durable record of background work. Every step is one atomic statement or one short
 * transaction, so replicas can all run this, and anything a dead process left half done is found
 * again from its row. Every function takes its database handle.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  min,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { SpendConfig } from "@core/control-plane/types";
import { cutKeepingHold } from "@core/content-screen/screen";
import {
  mostPartsPerTask,
  taskKindSchema,
  workerKinds,
} from "@core/orchestration/kinds";
import {
  decideReservation,
  partsMoneyHolds,
  shareOfBudget,
} from "@core/orchestration/limits";
import type { TaskLimits } from "@core/orchestration/limits";
import type { SettledLead } from "@core/orchestration/pick";
import { secondLookPrefix } from "@core/orchestration/second-look";
import type {
  EvidenceItem,
  RailAction,
  WorkerClaim,
  WorkerReport,
} from "@core/orchestration/report";
import {
  evidenceKindSchema,
  railActionSchema,
  workerReportSchema,
} from "@core/orchestration/report";
import {
  isOpenTask,
  openTaskStatuses,
  statusesThatMayMoveTo,
} from "@core/orchestration/task";
import type { TaskStatus, TaskStopReason } from "@core/orchestration/task";
import { spendWindowStart } from "@core/telemetry/spend";
import { jsonMentionsTerms, mentionsTerms } from "@core/memory/edits";
import type { FramedWords } from "@core/control-plane/registry/framed";
import {
  askedKinds,
  keptCount,
  nothingKept,
  piecesOfKinds,
  piecesOfStored,
  storedOf,
  storedWithout,
  storedWordsSchema,
  writtenOf,
} from "@core/control-plane/registry/pieces";
import type {
  AskedKind,
  KeptWords,
  PieceWords,
  WrittenWords,
} from "@core/control-plane/registry/pieces";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { piecesText } from "@core/orchestration/job-words";
import type { ChangePiece } from "@core/orchestration/job-words";
import { costLedger, costSpendWindows } from "../schema/audit";
import { errands } from "../schema/errands";
import { conversations, conversationTurns } from "../schema/messaging";
import { backgroundTasks, taskEvidence } from "../schema/tasks";
import type { JudgedResult, PendingTaskQuestion } from "../schema/tasks";
import { taskSearchCap } from "@core/research/search-plan";
import { briefFields, briefOf } from "@core/orchestration/brief";
import type { StoredBrief } from "@core/orchestration/brief";
import { createJobErrandIn, restartErrandIn } from "./errands";
import type { JobPlan, JobPlanFacts, PlanWords } from "./errands";
import type { ErrandRow } from "./errands";
import type { MessagingDatabase } from "./messaging";

export type TaskRow = typeof backgroundTasks.$inferSelect;

const openStatuses = [...openTaskStatuses];

/** A root that is a second look, by its origin (SLK3): one SQL fragment every reader shares. */
export function isSecondLookRoot() {
  return sql`${backgroundTasks.originTurnKey} LIKE ${`${secondLookPrefix}%`}`;
}

/**
 * Not a second look: for the readers that show work to a person or count it as theirs (SLK11). A
 * look is work we started, so it never says a status line, never shows as under way and never
 * makes a job of theirs "too many".
 */
export function notSecondLook() {
  return sql`(${backgroundTasks.originTurnKey} IS NULL OR ${backgroundTasks.originTurnKey} NOT LIKE ${`${secondLookPrefix}%`})`;
}

/**
 * Not held by a pause of its errand (decision ER5): a paused job waits in the queue, takes no
 * place, says nothing and keeps its time until it is resumed.
 */
function notPaused() {
  return sql`NOT EXISTS (SELECT 1 FROM ${errands} WHERE ${errands.kind} = 'job' AND ${errands.sourceId} = ${backgroundTasks.rootId}::text AND ${errands.pausedAt} IS NOT NULL)`;
}

// Starting -------------------------------------------------------------------------------------

/** One part of a plan, as its kind runs it (`createTask`'s `partKinds`, SXS2-P3b-1). */
export interface PartKind {
  readonly kind: string;
  readonly label: string;
  readonly grantedTools: readonly string[];
  readonly readOnly: boolean;
  readonly stepLimit: number;
  readonly deadlineAt: Date;
  /** What its kind asks to have put aside, for its share of what the root was granted. */
  readonly askedMicros: number;
  /** Its kind's first call, for whether the money holds every part side by side. */
  readonly firstStepMicros: number;
}

/** Each part's share of a root's budget, in proportion to what its kind asked (SXS2-P3b-1). */
function sharesOf(budgetMicros: number, kinds: readonly PartKind[]) {
  const asked = kinds.reduce((sum, part) => sum + part.askedMicros, 0);
  return kinds.map((part) =>
    asked <= 0
      ? shareOfBudget(budgetMicros, kinds.length)
      : Math.floor((budgetMicros * part.askedMicros) / asked)
  );
}

export type NewTaskOutcome =
  | {
      readonly outcome: "created";
      readonly root: TaskRow;
      /** What actually runs: the root itself, or the parts when there are any. */
      readonly workers: readonly TaskRow[];
      /** The errand it is, with its #n (decision ER1). */
      readonly errand?: ErrandRow | undefined;
      /**
       * The leg of a chain this origin names was started already, by a look that overlapped this one
       * (OR-WATCH-LEASES, decision RW10): it is that leg, and nothing new was written or reserved.
       */
      readonly existing?: true | undefined;
    }
  | {
      readonly outcome: "refused";
      readonly reason: "ceiling" | "too_many";
      /**
       * Refused for its parts and not the money as a whole (OR-ADMISSION-WAIT (g)): the money left
       * holds this many parts side by side, each with three of its kind's first calls, so the job
       * can start again as that many (`partsMoneyHolds`). Only with `ceiling`.
       */
      readonly mostParts?: number | undefined;
    };

/**
 * A job's words as this store kept them, read back by their pieces (registry batch 7b, decision
 * PRG238): what they asked, what the job is told and each change, each framed piece made again of
 * the kind it was kept under, ours as its seed piece, and a row's words from before the cutover as
 * legacy words, which only the `*.legacy` seeds place. Undefined where the row holds no words to
 * work from (its job ended, and they went with it) or holds a piece of a kind no writer writes.
 */
export function taskWordsOf(row: Pick<TaskRow, "asked" | "told" | "changes">):
  | {
      readonly asked: PieceWords;
      readonly told: PieceWords;
      readonly changes: readonly ChangePiece[];
    }
  | undefined {
  const asked = piecesOfKinds(piecesOfStored(row.asked), askedKinds);
  const told = piecesOfKinds(piecesOfStored(row.told), askedKinds);
  if (asked === undefined || told === undefined) return undefined;
  const changes =
    keptCount(row.changes) === 0
      ? []
      : piecesOfKinds(piecesOfStored(row.changes), askedKinds);
  if (changes === undefined) return undefined;
  const each = changes.flatMap((piece): ChangePiece[] =>
    "seed" in piece ? [] : [{ ...piece, joined: undefined }]
  );
  return each.length === changes.length
    ? { asked, told, changes: each }
    : undefined;
}

/**
 * What a job was asked, as its row keeps it, read back as words a new job may carry (a follow-up
 * carries the job it follows up, PRG239): undefined where a piece is a legacy row's, which no row
 * written since the cutover may hold, or of a kind no writer of what a job is asked writes.
 */
export function writtenAskedOf(row: {
  readonly asked: KeptWords;
}): WrittenWords | undefined {
  return writtenOf(piecesOfKinds(piecesOfStored(row.asked), askedKinds));
}

/** A chain's leg, one task per origin: the partial unique index `createTask` inserts against. */
const chainLegWhere = sql`${backgroundTasks.originTurnKey} LIKE 'chain:%' AND ${backgroundTasks.id} = ${backgroundTasks.rootId}`;
/** A second look, one task per source: its own partial unique index (SLK3). */
const secondLookWhere = sql`${backgroundTasks.originTurnKey} LIKE 'second-look:%' AND ${backgroundTasks.id} = ${backgroundTasks.rootId}`;

/**
 * Starting work, with its money put aside in the same step. It takes a lock on this person, so
 * tasks starting at once see each other's budgets as gone. A worker is held to its own budget on
 * each step, so together they stay inside what was left. Chat is not held to this, and reads what
 * has been spent and not what is spoken for, so someone can still ask something while work runs.
 */
export async function createTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly market: string;
    readonly channel: string;
    readonly subjectHash: string;
    readonly originTurnKey?: string | undefined;
    readonly originMessageId?: string | undefined;
    /** Which of their messages it answers, by our ids, as `jobRecordOf` fixed them (SXS2-P1-1). */
    readonly ownMessageIds?: readonly string[] | undefined;
    /** What its request holds from before those, by our ids, as `jobRecordOf` read it (SXS2-P1-11). */
    readonly contextMessageIds?: readonly string[] | undefined;
    readonly kind: string;
    readonly label: string;
    /**
     * What they asked and what the job is told, by their pieces (registry batch 7b, decision
     * PRG238): a person's or a model's framed words of their kind, or a seed piece of ours, and
     * never a string or a legacy row's words. The row keeps them as pieces, and as plain text for
     * the judge, a status line and a log, worded from `prompts`.
     */
    readonly asked: WrittenWords;
    readonly vouchedHosts: readonly string[];
    readonly told: WrittenWords;
    /** Our reading of what they asked, never their words (OWN7), kept on the root and each part. */
    readonly derivedBrief?: StoredBrief | undefined;
    /** Parts to run side by side, each its own worker with its own share of the budget. */
    readonly parts?: readonly WrittenWords[] | undefined;
    /** The view the row's plain text is worded from: the caller's own. */
    readonly prompts: RegistryView;
    /**
     * Each part's own kind, in the parts' order, for one plan of parts of different kinds under one
     * root (decision SXS2-P3b-1): each part its kind's grant, step limit, deadline and label, and a
     * share of the budget in proportion to what its kind asks. Left out, every part is the root's
     * kind, as before. A list that is not one a part is refused whole, and nothing is written.
     */
    readonly partKinds?: readonly PartKind[] | undefined;
    readonly grantedTools: readonly string[];
    readonly readOnly: boolean;
    readonly tainted: boolean;
    readonly stepLimit: number;
    readonly deadlineAt: Date;
    readonly askedMicros: number;
    readonly ceiling: SpendConfig | undefined;
    readonly limits: TaskLimits;
    readonly traceIdFor: () => string;
    readonly now: number;
    /** It never asks the judge for a retry: a second look's one pass (SLK5). */
    readonly retryUsed?: boolean | undefined;
    /**
     * Money that must stay in the day's ceiling after this one's whole budget, or it is refused for
     * the ceiling: a second look keeps a full research job's room for their real work (SLK6).
     */
    readonly keepMicros?: number | undefined;
    /**
     * The errand it is (decision ER1), written in the same step: a new one with the next #n, or,
     * for "keep going" and "try again", the errand it starts again in, which keeps its #n.
     */
    readonly errand?:
      | {
          readonly label: string;
          /**
           * What a restart needs of it, but its words: those are the job's own (`asked`, `told`
           * and each part's), kept in the plan by their pieces and as text (`createJobErrandIn`).
           */
          readonly plan: JobPlanFacts;
          /** A label for each part, in order, for a job of several. */
          readonly partLabels?: readonly string[] | undefined;
          /**
           * "Keep going" and "try again" (ER8): the errand it starts again in, which keeps its #n,
           * and the words of the plan it starts from as its store made them again (`planWordsOf`),
           * which the plan keeps again, so a later restart starts from the same words (the cold
           * check on batch 7b's fixes, R1): never a row's plan whole, nor this job's own words,
           * which carry this try's additions.
           */
          readonly restart?:
            | {
                readonly errandId: string;
                readonly words: PlanWords;
                readonly code: "kept_going" | "restarted";
              }
            | undefined;
        }
      | undefined;
  }
): Promise<NewTaskOutcome> {
  const parts = (input.parts ?? []).slice(0, mostPartsPerTask);
  const request = piecesText(input.prompts, input.asked);
  const assignment = piecesText(input.prompts, input.told);
  const asked = storedOf(input.asked);
  // A plan's kinds are one a part, or the plan is not written at all: fail closed.
  const partKinds = input.partKinds;
  if (partKinds !== undefined && partKinds.length !== parts.length) {
    throw new Error("A plan's parts and their kinds do not match.");
  }
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`task-budget:${input.subjectHash}`}, 0))`
    );
    const [openNow] = await transaction
      .select({ n: count() })
      .from(backgroundTasks)
      .where(
        and(
          eq(backgroundTasks.subjectHash, input.subjectHash),
          inArray(backgroundTasks.status, openStatuses),
          sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
          // A second look is ours, and never makes a job of theirs one too many (SLK4).
          notSecondLook()
        )
      );
    if ((openNow?.n ?? 0) >= input.limits.openPerPerson) {
      return { outcome: "refused", reason: "too_many" } as const;
    }
    const windowStart = spendWindowStart(
      input.now,
      input.ceiling?.window ?? "day"
    );
    const [spent] = await transaction
      .select({
        knownMicros: costSpendWindows.knownMicros,
        unknownCalls: costSpendWindows.unknownCalls,
      })
      .from(costSpendWindows)
      .where(
        and(
          eq(costSpendWindows.subjectRef, input.subjectHash),
          eq(costSpendWindows.market, input.market),
          eq(costSpendWindows.windowStart, new Date(windowStart))
        )
      )
      .limit(1);
    const [spoken] = await transaction
      .select({
        micros: sql<string>`COALESCE(SUM(GREATEST(${backgroundTasks.budgetMicros} - ${backgroundTasks.spentMicros}, 0)), 0)`,
      })
      .from(backgroundTasks)
      .where(
        and(
          eq(backgroundTasks.subjectHash, input.subjectHash),
          inArray(backgroundTasks.status, openStatuses)
        )
      );
    const decision = decideReservation({
      askedMicros: input.askedMicros,
      ceiling: input.ceiling,
      spent: spent ?? { knownMicros: 0, unknownCalls: 0 },
      spokenForMicros: Number(spoken?.micros ?? 0),
      limits: input.limits,
    });
    if (decision.outcome === "refused") return decision;
    // Its whole budget and the room kept beside it, or nothing (SLK6).
    if (
      input.keepMicros !== undefined &&
      (decision.budgetMicros < input.askedMicros ||
        (decision.leftMicros !== undefined &&
          decision.leftMicros < input.askedMicros + input.keepMicros))
    ) {
      return { outcome: "refused", reason: "ceiling" } as const;
    }
    // No more parts at once than the money holds, three calls a part at the least (OR-ADMISSION-
    // WAIT (g)): refused with the number that fits, as `start_task`'s own problem says it.
    const kindRow = taskKindSchema.safeParse(input.kind);
    // A plan's parts are each their own kind: the dearest first call of them is what each must hold.
    const firstStepMicros =
      partKinds === undefined
        ? kindRow.success
          ? workerKinds[kindRow.data].firstStepMicros
          : undefined
        : Math.max(...partKinds.map((part) => part.firstStepMicros));
    const partsFit =
      parts.length < 2 ||
      firstStepMicros === undefined ||
      decision.leftMicros === undefined
        ? ({ outcome: "granted" } as const)
        : partsMoneyHolds({
            leftMicros: decision.leftMicros,
            parts: parts.length,
            firstStepMicros,
            stepMarginMicros: input.limits.stepMarginMicros,
          });
    if (partsFit.outcome === "refused") {
      return {
        outcome: "refused",
        reason: "ceiling",
        mostParts: partsFit.mostParts,
      } as const;
    }

    const rootId = randomUUID();
    const shared = {
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      subjectHash: input.subjectHash,
      originTurnKey: input.originTurnKey,
      originMessageId: input.originMessageId,
      ownMessageIds: [...(input.ownMessageIds ?? [])],
      contextMessageIds: [...(input.contextMessageIds ?? [])],
      rootId,
      kind: input.kind,
      request,
      asked,
      vouchedHosts: input.vouchedHosts,
      derivedBrief: input.derivedBrief ?? null,
      grantedTools: input.grantedTools,
      readOnly: input.readOnly,
      tainted: input.tainted,
      stepLimit: input.stepLimit,
      deadlineAt: input.deadlineAt,
      retryUsed: input.retryUsed === true,
    };
    // A chain's leg is one task whatever overlaps: a second look that found no leg and started it
    // anyway meets the first's row here and takes that one (RW10).
    // A second look is one task per source the same way (SLK3).
    const chainLeg =
      parts.length === 0 &&
      (input.originTurnKey?.startsWith("chain:") === true ||
        input.originTurnKey?.startsWith(secondLookPrefix) === true);
    const legWhere =
      input.originTurnKey?.startsWith(secondLookPrefix) === true
        ? secondLookWhere
        : chainLegWhere;
    const inserting = transaction.insert(backgroundTasks).values({
      ...shared,
      id: rootId,
      label: input.label,
      assignment,
      told: storedOf(input.told),
      // A root with parts holds nothing of its own, and it is running as soon as they are.
      status: parts.length > 0 ? "running" : "queued",
      startedAt: parts.length > 0 ? new Date(input.now) : undefined,
      budgetMicros: parts.length > 0 ? 0 : decision.budgetMicros,
      traceId: input.traceIdFor(),
    });
    const [root] = chainLeg
      ? await inserting
          .onConflictDoNothing({
            target: backgroundTasks.originTurnKey,
            where: legWhere,
          })
          .returning()
      : await inserting.returning();
    if (!root && chainLeg) {
      const [leg] = await transaction
        .select()
        .from(backgroundTasks)
        .where(
          and(eq(backgroundTasks.originTurnKey, input.originTurnKey), legWhere)
        )
        .limit(1);
      if (leg) {
        return {
          outcome: "created",
          root: leg,
          workers: [leg],
          existing: true,
        } as const;
      }
    }
    if (!root) throw new Error("A task was not written.");
    if (parts.length === 0) {
      const errand = await errandOf(transaction, input, root, []);
      return { outcome: "created", root, workers: [root], errand };
    }
    const partWords = parts.map((part) => ({
      assignment: piecesText(input.prompts, part),
      told: storedOf(part),
    }));
    const shares =
      partKinds === undefined
        ? undefined
        : sharesOf(decision.budgetMicros, partKinds);
    const workers = await transaction
      .insert(backgroundTasks)
      .values(
        // oxlint-disable-next-line oxc/no-map-spread -- Each part is a row of its own, written once.
        partWords.map((part, at) => {
          const row = {
            ...shared,
            parentId: rootId,
            label: input.label,
            assignment: part.assignment,
            told: part.told,
            budgetMicros: shareOfBudget(decision.budgetMicros, parts.length),
            traceId: input.traceIdFor(),
          };
          const own = partKinds?.[at];
          if (own === undefined) return row;
          // A plan's part runs as its own kind, under its own label (SXS2-P3b-1).
          return {
            ...row,
            kind: own.kind,
            label: own.label,
            grantedTools: own.grantedTools,
            readOnly: own.readOnly,
            stepLimit: own.stepLimit,
            deadlineAt: own.deadlineAt,
            budgetMicros: shares?.[at] ?? 0,
          };
        })
      )
      .returning();
    const errand = await errandOf(transaction, input, root, workers);
    return { outcome: "created", root, workers, errand };
  });
}

/** The errand a new task tree is, in the transaction that wrote it. */
async function errandOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: MessagingDatabase<TQuery, TSchema>,
  input: Parameters<typeof createTask>[1],
  root: TaskRow,
  workers: readonly TaskRow[]
) {
  const wanted = input.errand;
  if (!wanted) return undefined;
  const steps = workers.map((worker, index) => ({
    label: wanted.partLabels?.[index] ?? `part ${String(index + 1)}`,
    taskId: worker.id,
  }));
  // The plan's facts as the caller named them, and words it keeps by their pieces, its writer
  // checking each by class: no other field of what it was handed comes with them. A plan of parts
  // of different kinds keeps each part's kind, on its start and on a restart alike (SXS2-P3b-1):
  // with none kept, its answer, its parts' notes, its cards and a restart read no plan (PRG302).
  const facts = wanted.plan;
  const planOf = (words: PlanWords): JobPlan => ({
    kind: facts.kind,
    label: facts.label,
    vouchedHosts: facts.vouchedHosts,
    afterPress: facts.afterPress,
    partKinds: facts.partKinds,
    leftOut: facts.leftOut,
    asked: words.asked,
    told: words.told,
    parts: words.parts,
    prompts: input.prompts,
  });
  if (wanted.restart !== undefined) {
    return restartErrandIn(transaction, {
      errandId: wanted.restart.errandId,
      sourceId: root.id,
      plan: planOf(wanted.restart.words),
      steps,
      code: wanted.restart.code,
      now: input.now,
    });
  }
  return createJobErrandIn(transaction, {
    conversationId: input.conversationId,
    userId: input.userId,
    market: input.market,
    channel: input.channel,
    subjectHash: input.subjectHash,
    sourceId: root.id,
    label: wanted.label,
    originMessageId: input.originMessageId,
    plan: planOf({ asked: input.asked, told: input.told, parts: input.parts }),
    steps,
    now: input.now,
  });
}

/**
 * Each kind's own deadline in milliseconds, for the row's kind, in SQL: NULL for a kind this
 * version does not know, which leaves its row's deadline as it was. The kinds and their numbers
 * are this code's own (`workerKinds`), never anything a row or a person wrote.
 */
const kindDeadlineMs = sql`(CASE ${backgroundTasks.kind} ${sql.raw(
  Object.entries(workerKinds)
    .map(([kind, row]) => `WHEN '${kind}' THEN ${String(row.deadlineMs)}`)
    .join(" ")
)} END)`;

/**
 * Where a queued part's clock may run to before it has been claimed once (OR-ADMISSION-WAIT (d)):
 * its creation plus twice its kind's deadline, the bound the outage credit already keeps
 * (`creditedDeadline`). A kind this version does not know has no such room.
 */
const firstClaimCap = sql`(${backgroundTasks.createdAt} + 2 * COALESCE(${kindDeadlineMs}, 0) * interval '1 millisecond')`;

/**
 * This worker gets a place, if the person and the market have one free. It is one transaction per
 * worker under a lock on the market, because a count nobody holds is what let threads run past a
 * limit before. Starting over takes a new lease, so whoever had the old one has nothing left.
 *
 * Two things only bite at beta (OR-ADMISSION-WAIT (d) and (f)). A question past its own deadline
 * holds no place: four left unanswered overnight held all four of a person's places for up to a
 * day, so each new job queued and failed on its own deadline. And a part's clock starts at its
 * first claim: its deadline becomes the later of itself and now plus its kind's, never past its
 * creation plus twice that, so a deep backlog no longer fails parts on "deadline" they never ran
 * against (10 of 26 in a computed founder backlog).
 */
export async function claimTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly limits: TaskLimits;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    const [task] = await transaction
      .select({
        market: backgroundTasks.market,
        subjectHash: backgroundTasks.subjectHash,
        originTurnKey: backgroundTasks.originTurnKey,
      })
      .from(backgroundTasks)
      .where(
        and(
          eq(backgroundTasks.id, input.taskId),
          eq(backgroundTasks.status, "queued"),
          notPaused()
        )
      )
      .limit(1);
    if (!task) return undefined;
    // A second look never takes a place a real job could use (SLK18): a real job's places leave
    // running looks out, and a look's count every running worker and every real job still waiting.
    const isLook = task.originTurnKey?.startsWith(secondLookPrefix) === true;
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`task-claim:${task.market}`}, 0))`
    );
    const at = new Date(input.now);
    const [running] = await transaction
      .select({
        market: count(),
        person: sql<string>`COUNT(*) FILTER (WHERE ${backgroundTasks.subjectHash} = ${task.subjectHash})`,
      })
      .from(backgroundTasks)
      .where(
        and(
          eq(backgroundTasks.market, task.market),
          or(
            eq(backgroundTasks.status, "running"),
            // A question holds its place only while its own deadline is ahead (f).
            and(
              eq(backgroundTasks.status, "waiting_approval"),
              gt(backgroundTasks.deadlineAt, at)
            )
          ),
          // What only gathers what its parts find takes no place.
          ne(backgroundTasks.budgetMicros, 0),
          isLook ? undefined : notSecondLook()
        )
      );
    let marketTaken = running?.market ?? 0;
    let personTaken = Number(running?.person ?? 0);
    if (isLook) {
      const [waiting] = await transaction
        .select({
          market: count(),
          person: sql<string>`COUNT(*) FILTER (WHERE ${backgroundTasks.subjectHash} = ${task.subjectHash})`,
        })
        .from(backgroundTasks)
        .where(
          and(
            eq(backgroundTasks.market, task.market),
            eq(backgroundTasks.status, "queued"),
            ne(backgroundTasks.budgetMicros, 0),
            notPaused(),
            notSecondLook()
          )
        );
      marketTaken += waiting?.market ?? 0;
      personTaken += Number(waiting?.person ?? 0);
    }
    if (
      marketTaken >= input.limits.workersPerMarket ||
      personTaken >= input.limits.workersPerPerson
    ) {
      return undefined;
    }
    const [claimed] = await transaction
      .update(backgroundTasks)
      .set({
        status: "running",
        leaseToken: randomUUID(),
        attempts: sql`${backgroundTasks.attempts} + 1`,
        // Its clock starts here at its first claim, within its creation's cap (d). A later claim,
        // a dead worker's or a resumed pause's, keeps the deadline it was given.
        deadlineAt: sql`CASE WHEN ${backgroundTasks.attempts} = 0 THEN GREATEST(${backgroundTasks.deadlineAt}, LEAST(${at.toISOString()}::timestamptz + COALESCE(${kindDeadlineMs}, 0) * interval '1 millisecond', ${firstClaimCap})) ELSE ${backgroundTasks.deadlineAt} END`,
        startedAt: at,
        progressAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(backgroundTasks.id, input.taskId),
          eq(backgroundTasks.status, "queued")
        )
      )
      .returning();
    return claimed;
  });
}

/** What waits to start, oldest first, every real job ahead of any second look (SLK18). */
export async function listQueuedTasks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, limit: number) {
  return database
    .select({ id: backgroundTasks.id, market: backgroundTasks.market })
    .from(backgroundTasks)
    .where(and(eq(backgroundTasks.status, "queued"), notPaused()))
    .orderBy(
      asc(sql`(CASE WHEN ${isSecondLookRoot()} THEN 1 ELSE 0 END)`),
      asc(backgroundTasks.createdAt)
    )
    .limit(limit);
}

// Reading --------------------------------------------------------------------------------------

export async function readTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskId: string) {
  const [row] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, taskId))
    .limit(1);
  return row;
}

/**
 * The person's own words of what a job was asked, as plain text, read off its row here: its pieces
 * of the person's kind alone, never a model's framed words, nor a row's words from before the
 * cutover, whose kind nothing records (sb-fix-2, for `github-list`'s "their own words"). Undefined
 * where none.
 */
export async function personAskedOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskId: string) {
  const row = await readTask(database, taskId);
  return row === undefined ? undefined : personWordsOf(row);
}

/**
 * The person's own words of what a job was asked, read off a row in hand (`personAskedOf`): its
 * pieces of the person's kind alone, never a planner's step labels nor any model's words
 * (sb-fix-3, the fifth check's medium: an errand's leg is asked their words and the plan's own
 * "{plan}: {step}"). What the figure checks read as "their request". Undefined where none.
 */
export function personWordsOf(row: Pick<TaskRow, "asked">) {
  // The pieces as the row keeps them, read as data: no framed words are made of them here.
  const stored = storedWordsSchema.safeParse(row.asked);
  if (!stored.success) return undefined;
  const words = stored.data.flatMap((piece) =>
    "framed" in piece && piece.framed === "person" ? [piece.words] : []
  );
  return words.length === 0 ? undefined : words.join("\n");
}

/**
 * Whether a job answers a turn of the person's own (OLK5): its root's origin is a turn of its own
 * conversation, as a job start_task or the yes to an offer starts. An errand's legs, a second look
 * and a trip's workbook name no turn there, so they read as background work, as does a root that is
 * gone.
 */
export async function workAnswersTheirTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const [row] = await database
    .select({ turnKey: conversationTurns.turnKey })
    .from(backgroundTasks)
    .innerJoin(
      conversationTurns,
      and(
        eq(conversationTurns.turnKey, backgroundTasks.originTurnKey),
        eq(conversationTurns.conversationId, backgroundTasks.conversationId)
      )
    )
    .where(eq(backgroundTasks.id, rootId))
    .limit(1);
  return row !== undefined;
}

/**
 * Everything this conversation has under way. A worker of several parts answers as its root. With
 * `shown`, only what a person may see as theirs: never a second look (SLK11). Readers that stop work
 * (a pause, incognito, a connection) read it all.
 */
export async function openTasksOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  conversationId: string,
  options: { readonly shown?: true | undefined } = {}
) {
  return database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, conversationId),
        inArray(backgroundTasks.status, openStatuses),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        options.shown === true ? notSecondLook() : undefined
      )
    )
    .orderBy(desc(backgroundTasks.createdAt));
}

/** What a door knows this thread as, with nothing written if it is the first it has heard of it. */
export async function conversationIdFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly providerConversationId: string;
  }
) {
  const [row] = await database
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.channel, input.channel),
        eq(conversations.providerConversationId, input.providerConversationId)
      )
    )
    .limit(1);
  return row?.id;
}

/** The workers of one task, parts or itself. */
/**
 * The task trees one turn started, by their roots, open or ended: what a second `start_task` of the
 * same turn reads, so the same ask is never started twice (wave 7 leftover 1, decision CH12), and
 * what the burst ledger reads as work the turn set going on their messages (BLJ1).
 */
export async function rootsOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  return database
    .select({
      id: backgroundTasks.id,
      label: backgroundTasks.label,
      assignment: backgroundTasks.assignment,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.originTurnKey, turnKey),
        eq(backgroundTasks.id, backgroundTasks.rootId)
      )
    );
}

/**
 * What the judge kept of a hand-back made for a worker that stopped on a limit with nothing handed
 * back (OJ-3), kept on its row as a finished worker's is. Only once, and only on a worker that
 * ended failed with nothing judged, so a later sweep or a second delivery try never writes again.
 */
export async function keepJudgedOfStopped<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly judged: JudgedResult;
    readonly verdict: string;
  }
) {
  const [row] = await database
    .update(backgroundTasks)
    .set({ judged: input.judged, verdict: input.verdict })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        eq(backgroundTasks.status, "failed"),
        isNull(backgroundTasks.judged)
      )
    )
    .returning({ id: backgroundTasks.id });
  return row !== undefined;
}

/**
 * A planned comparison's one lead, kept on its rows (JN1): the carrier's judged result takes the
 * lead put together across the options, marked as the comparison's, and every other worker's own
 * lead is taken off, in one transaction. Only a row with a judged result is touched, and every other
 * field of it stays as the judge kept it, so whatever later reads the workers off the database (the
 * photo filter, a delivery tried again) reads the same pick the words said.
 */
export async function keepGridLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly rootId: string;
    readonly carrierId: string;
    /** The job's other workers, whose own leads the comparison's stands in for. */
    readonly otherIds: readonly string[];
    readonly lead: SettledLead | undefined;
  }
) {
  const lead = JSON.stringify(input.lead ?? null);
  const others = input.otherIds.filter((id) => id !== input.carrierId);
  await database.transaction(async (transaction) => {
    if (others.length > 0) {
      await transaction
        .update(backgroundTasks)
        .set({ judged: sql`${backgroundTasks.judged} - 'lead'` })
        .where(
          and(
            eq(backgroundTasks.rootId, input.rootId),
            inArray(backgroundTasks.id, others),
            isNotNull(backgroundTasks.judged)
          )
        );
    }
    const carried = await transaction
      .update(backgroundTasks)
      .set({
        judged:
          input.lead === undefined
            ? sql`(${backgroundTasks.judged} - 'lead') || '{"gridLed":true}'::jsonb`
            : sql`${backgroundTasks.judged} || jsonb_build_object('lead', ${lead}::jsonb, 'gridLed', true)`,
      })
      .where(
        and(
          eq(backgroundTasks.id, input.carrierId),
          eq(backgroundTasks.rootId, input.rootId),
          isNotNull(backgroundTasks.judged)
        )
      )
      .returning({ id: backgroundTasks.id });
    // A carrier with no judged result on its row would leave the other leads taken off and none
    // kept: nothing is written, and the caller says the workers as they came (JN1, fail closed).
    if (carried.length === 0) {
      throw new Error("The comparison's carrier has no judged result to keep.");
    }
  });
}

/**
 * The task trees one turn started that are still open, with what the answered-beside question
 * reads of each (OJ-1): its label, what they asked and the assignment, and when it began.
 */
export async function openRootsOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, turnKey: string) {
  return database
    .select({
      id: backgroundTasks.id,
      label: backgroundTasks.label,
      request: backgroundTasks.request,
      assignment: backgroundTasks.assignment,
      createdAt: backgroundTasks.createdAt,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.originTurnKey, turnKey),
        eq(backgroundTasks.id, backgroundTasks.rootId),
        inArray(backgroundTasks.status, openStatuses)
      )
    );
}

export async function workersOfTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const rows = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.rootId, rootId));
  const parts = rows.filter((row) => row.parentId !== null);
  return parts.length > 0 ? parts : rows;
}

/** A short id a model was given, on this conversation and nowhere else. */
export async function findOpenTaskByShortId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly shortId: string }
) {
  const open = await openTasksOfConversation(database, input.conversationId);
  return open.find((task) => task.id.startsWith(input.shortId));
}

// Moving ---------------------------------------------------------------------------------------

/** One move, if it is still a legal one. Under a race, whoever got there first decided. */
export async function moveTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly to: TaskStatus;
    readonly now: number;
    readonly stopReason?: TaskStopReason | undefined;
    readonly verdict?: string | undefined;
    readonly judged?: JudgedResult | undefined;
    readonly question?: PendingTaskQuestion | null | undefined;
    readonly deadlineAt?: Date | undefined;
  }
) {
  const ends = !isOpenTask(input.to);
  const [row] = await database
    .update(backgroundTasks)
    .set({
      status: input.to,
      stopReason: input.stopReason,
      verdict: input.verdict,
      judged: input.judged,
      question: input.question,
      deadlineAt: input.deadlineAt,
      updatedAt: new Date(input.now),
      progressAt: new Date(input.now),
      // The worker's working words go with it, and what they asked goes once they are told.
      finishedAt: ends ? new Date(input.now) : undefined,
      leaseToken: ends ? null : undefined,
      assignment: ends ? "" : undefined,
      // Our reading of what they asked stays as what they asked does, until they are told: the
      // answer's shape reads it at delivery, which clears it (OWN7; the step's cold check found a
      // job with no parts never kept its brief that long). Forget, erase and a stop clear it too.
      told: ends ? nothingKept() : undefined,
      changes: ends ? nothingKept() : undefined,
      readableAddresses: ends ? [] : undefined,
    })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        inArray(backgroundTasks.status, [...statusesThatMayMoveTo(input.to)])
      )
    )
    .returning();
  return row;
}

/**
 * A write from one try of a worker lands only while that try holds the task's lease (OR-RESUME-
 * RECORDS (e), fencing by the lease): the attempt its session was started as is still the row's,
 * and the row is out on a lease, running, waiting on them or being judged. Each claim raises the
 * attempt with a new lease, and a pause, a requeue or an end puts the row back in the queue or
 * ends it, letting the lease go, so a try superseded by any of them writes nothing: a late
 * `finish_task` from a dead try cannot replace the live try's report, before the next claim or
 * after it.
 */
function heldBy(attempt?: number) {
  return and(
    attempt === undefined ? undefined : eq(backgroundTasks.attempts, attempt),
    inArray(backgroundTasks.status, ["running", "waiting_approval", "judging"])
  );
}

/**
 * Whether a person's limit leaves room for one more call of this size beside what is spent and what
 * running work has been given (OX11): what `createTask` reads before it reserves, read once without
 * reserving, for a call that belongs to no new job, such as the hand-back of a job stopped on its
 * limit. No ceiling is room; a refusal is not.
 */
export async function roomForCall<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly subjectHash: string;
    readonly market: string;
    readonly askedMicros: number;
    readonly ceiling: SpendConfig | undefined;
    readonly limits: TaskLimits;
    readonly now: number;
  }
) {
  if (!input.ceiling) return true;
  const windowStart = spendWindowStart(input.now, input.ceiling.window);
  const [spent] = await database
    .select({
      knownMicros: costSpendWindows.knownMicros,
      unknownCalls: costSpendWindows.unknownCalls,
    })
    .from(costSpendWindows)
    .where(
      and(
        eq(costSpendWindows.subjectRef, input.subjectHash),
        eq(costSpendWindows.market, input.market),
        eq(costSpendWindows.windowStart, new Date(windowStart))
      )
    )
    .limit(1);
  const [spoken] = await database
    .select({
      micros: sql<string>`COALESCE(SUM(GREATEST(${backgroundTasks.budgetMicros} - ${backgroundTasks.spentMicros}, 0)), 0)`,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.subjectHash, input.subjectHash),
        inArray(backgroundTasks.status, openStatuses)
      )
    );
  const decision = decideReservation({
    askedMicros: input.askedMicros,
    ceiling: input.ceiling,
    spent: spent ?? { knownMicros: 0, unknownCalls: 0 },
    spokenForMicros: Number(spoken?.micros ?? 0),
    limits: input.limits,
  });
  return (
    decision.outcome === "granted" &&
    (decision.leftMicros === undefined ||
      decision.leftMicros >= input.askedMicros)
  );
}

/**
 * Whether this worker's turn may carry on: it counts the step and says where it stands. Given the
 * try's own attempt, a superseded try's step is not counted, and the row comes back as it stands,
 * for the caller to see it is no longer that try's (`fenced`).
 */
export async function beginWorkerStep<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly unknownCallMicros: number;
    readonly now: number;
    /** The try asking, from its session. Left out, the step is counted whoever asks. */
    readonly attempt?: number | undefined;
  }
) {
  // What it had spent before this step, so the last step's own cost is known (OJ-3).
  const [before] = await database
    .select({ spentMicros: backgroundTasks.spentMicros })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, input.taskId))
    .limit(1);
  // What it has spent is what the ledger says went on its own trace, children included.
  const [row] = await database
    .update(backgroundTasks)
    .set({
      stepsUsed: sql`${backgroundTasks.stepsUsed} + 1`,
      progressAt: new Date(input.now),
      updatedAt: new Date(input.now),
      spentMicros: sql`(
        SELECT COALESCE(SUM(${costLedger.costMicros}), 0)
          + COUNT(*) FILTER (WHERE ${costLedger.unknownReason} IS NOT NULL AND ${costLedger.unknownReason} <> 'no_response') * ${input.unknownCallMicros}
        FROM ${costLedger} WHERE ${costLedger.traceId} = ${backgroundTasks.traceId}
      )`,
    })
    .where(
      input.attempt === undefined
        ? eq(backgroundTasks.id, input.taskId)
        : and(eq(backgroundTasks.id, input.taskId), heldBy(input.attempt))
    )
    .returning();
  if (row) {
    return {
      ...row,
      // What the step before this one cost: what was spent since it began, its searches and all.
      lastStepMicros: Math.max(0, row.spentMicros - (before?.spentMicros ?? 0)),
    };
  }
  if (input.attempt === undefined) return row;
  // Not that try's any more: the row as it stands, its step not counted.
  return readTask(database, input.taskId);
}

/**
 * Every model call on a task's own trace, by route: the worker's, its browser child's and its
 * code agent's alike, as the money already is (OR-INSTRUMENTS, decision IN17). Counts only.
 */
export async function modelCallsOnTrace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, traceId: string) {
  return database
    .select({
      route: costLedger.route,
      calls: sql<number>`count(*)::int`,
    })
    .from(costLedger)
    .where(and(eq(costLedger.traceId, traceId), eq(costLedger.kind, "model")))
    .groupBy(costLedger.route);
}

export async function noteTaskProgress<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly now: number;
    readonly tainted?: boolean | undefined;
    readonly sourcesRead?: number | undefined;
  }
) {
  await database
    .update(backgroundTasks)
    .set({
      progressAt: new Date(input.now),
      tainted: input.tainted ? true : undefined,
      sourcesRead:
        input.sourcesRead === undefined
          ? undefined
          : sql`${backgroundTasks.sourcesRead} + ${input.sourcesRead}`,
    })
    .where(eq(backgroundTasks.id, input.taskId));
}

export async function setTaskSession<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly taskId: string; readonly sessionId: string }
) {
  await database
    .update(backgroundTasks)
    .set({ sessionId: input.sessionId, sessionRetired: false })
    .where(eq(backgroundTasks.id, input.taskId));
}

/**
 * A worker's hand-back, on its row, only while a try holds the task: never on a row a pause or a
 * requeue put back in the queue, or one that has ended. Given the try's own attempt, only while
 * that try holds it, so a superseded try's report is not written even after a later try has
 * claimed the task (OR-RESUME-RECORDS (e)). Says whether it was.
 */
export async function saveTaskReport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly report: WorkerReport;
    /** The try handing back, from its session. Left out, it is written whoever hands back. */
    readonly attempt?: number | undefined;
  }
) {
  const saved = await database
    .update(backgroundTasks)
    .set({ report: input.report })
    .where(and(eq(backgroundTasks.id, input.taskId), heldBy(input.attempt)))
    .returning({ id: backgroundTasks.id });
  return saved.length > 0;
}

/**
 * The claims the judge supported on a first pass, kept when it sends the job back once (ruling R8
 * of the acceptance fixes): beside the job's evidence, under a kind the evidence reader drops, so
 * no claim can cite it and nothing that reads evidence sees it, as the settled reply is kept.
 */
export const stoodClaimsKind = "stood_claims";

/**
 * What is kept: the claims, and the ids of the evidence the job had when they stood, so what its
 * retry reads after can be told apart exactly (decision SX12).
 */
const stoodSchema = z.object({
  claims: workerReportSchema.shape.claims,
  seen: z.array(z.string()).max(1000),
  /**
   * What the first pass wrote for them (decision RSA114), carried to the retry as its claims are:
   * a retry that hands back no written work of its own still delivers it.
   */
  written: workerReportSchema.shape.written,
});

/** Keep what stood on this job's first pass, for the judge to weigh again beside its retry. */
export async function keepStoodClaims<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly claims: readonly WorkerClaim[];
    /** The ids of the evidence the job had when they were judged. */
    readonly seen: readonly string[];
    /** What the first pass wrote for them (RSA114). */
    readonly written?: WorkerReport["written"];
  }
) {
  if (input.claims.length === 0 && input.written === undefined) return;
  await database.insert(taskEvidence).values({
    taskId: input.taskId,
    id: `stood-${randomUUID()}`,
    kind: stoodClaimsKind,
    source: "judge",
    text: JSON.stringify({
      claims: input.claims,
      seen: input.seen,
      written: input.written,
    }),
  });
}

/**
 * What stood on this job's first pass, as it was kept, and the evidence it was judged against, or
 * none. A row that does not read as both is none: a stood claim is never judged again without
 * knowing what came after it.
 */
export async function stoodClaimsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string
): Promise<{
  readonly claims: readonly WorkerClaim[];
  readonly seen: ReadonlySet<string>;
  /** What the first pass wrote for them, carried to the retry (RSA114). */
  readonly written?: WorkerReport["written"];
}> {
  const none = { claims: [], seen: new Set<string>() };
  const [row] = await database
    .select({ text: taskEvidence.text })
    .from(taskEvidence)
    .where(
      and(
        eq(taskEvidence.taskId, taskId),
        eq(taskEvidence.kind, stoodClaimsKind)
      )
    )
    .orderBy(desc(taskEvidence.createdAt))
    .limit(1);
  if (!row) return none;
  try {
    const kept = stoodSchema.safeParse(JSON.parse(row.text)).data;
    return kept
      ? { claims: kept.claims, seen: new Set(kept.seen), written: kept.written }
      : none;
  } catch {
    return none;
  }
}

/** Its one try at closing a gap. Whoever takes this took it, and nobody takes it twice. */
export async function takeRetry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly taskId: string; readonly now: number }
) {
  const [row] = await database
    .update(backgroundTasks)
    .set({
      retryUsed: true,
      status: "running",
      report: null,
      progressAt: new Date(input.now),
      // A lease of its own, so the retry's own conclusion is counted afresh by the sweep, as a
      // claim's is (`claimConclusion`, RSA21): a lease the sweep took from the first pass would
      // read as a conclusion already tried.
      leaseToken: randomUUID(),
    })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        eq(backgroundTasks.retryUsed, false),
        eq(backgroundTasks.status, "judging")
      )
    )
    .returning({ id: backgroundTasks.id });
  return row !== undefined;
}

/**
 * A dead worker goes back to the queue, on a new lease, once: read-only work, and a browser job
 * that pressed nothing that commits (decision NL2). It gets a fresh deadline when one is given,
 * because the time the dead try used was not time anyone could use.
 */
export async function requeueWorker<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly now: number;
    readonly deadlineAt?: Date | undefined;
  }
) {
  const [row] = await database
    .update(backgroundTasks)
    .set({
      status: "queued",
      leaseToken: null,
      report: null,
      progressAt: new Date(input.now),
      updatedAt: new Date(input.now),
      deadlineAt: input.deadlineAt,
    })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        eq(backgroundTasks.status, "running")
      )
    )
    .returning();
  return row;
}

/**
 * A change for a running job, kept so that a worker started over still has it. What the
 * coordinator wrote of it goes to the worker alone (`changes`): the request, which the judge reads,
 * takes their own words of the turn that brought it, and the job's record takes that turn's
 * messages by id, after its own (SXS2-P1-2). On the acceptance run (42) the coordinator's rewrite of
 * a change was appended to the request and printed on the page as what they asked.
 */
export async function addTaskChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    /** Their words or a model's, framed of their kind (registry batch 7b, PRG238): never a string. */
    readonly change: FramedWords<AskedKind>;
    /**
     * Their own words in the turn that brought it, as code read them off their messages, framed as
     * theirs where they were read (SXS2-P1-2; PRG238, PRG297).
     */
    readonly ownWords?: FramedWords<"person"> | undefined;
    /** That turn's messages, by our ids, for the job's record. */
    readonly ownMessageIds?: readonly string[] | undefined;
    /** Hosts they typed in the turn that brought the change. The change itself vouches for none. */
    readonly vouchedHosts?: readonly string[] | undefined;
    readonly now: number;
  }
) {
  // Each one piece, kept as `storedOf` keeps words (PRG255), joined on to what the row keeps. What
  // the coordinator wrote of the change goes to the worker alone (`changes`); what they asked, as
  // the judge and a worker started over read it, takes their own words of the turn that brought
  // it, after a new line (SXS2-P1-2), and nothing where there were none.
  const change = storedOf([{ framed: input.change }]);
  const own =
    input.ownWords === undefined || input.ownWords.words.trim() === ""
      ? undefined
      : input.ownWords;
  const ids = JSON.stringify([...new Set(input.ownMessageIds ?? [])]);
  const changed = {
    changes: sql`${backgroundTasks.changes} || ${JSON.stringify(change)}::jsonb`,
    // Each id once, in the order they came, after the ones it already holds.
    ownMessageIds: sql`${backgroundTasks.ownMessageIds} || (SELECT coalesce(jsonb_agg(added.value ORDER BY added.at), '[]'::jsonb) FROM jsonb_array_elements(${ids}::jsonb) WITH ORDINALITY AS added(value, at) WHERE NOT (${backgroundTasks.ownMessageIds} @> jsonb_build_array(added.value)))`,
    vouchedHosts: sql`${backgroundTasks.vouchedHosts} || ${JSON.stringify(input.vouchedHosts ?? [])}::jsonb`,
    updatedAt: new Date(input.now),
  };
  const [row] = await database
    .update(backgroundTasks)
    .set(
      own === undefined
        ? changed
        : {
            ...changed,
            asked: sql`${backgroundTasks.asked} || ${JSON.stringify(storedOf([{ framed: own, joined: "\n" }]))}::jsonb`,
            request: sql`${backgroundTasks.request} || ${`\n${own.words.trim()}`}`,
          }
    )
    .where(
      and(
        or(
          eq(backgroundTasks.id, input.taskId),
          eq(backgroundTasks.rootId, input.taskId)
        ),
        inArray(backgroundTasks.status, openStatuses)
      )
    )
    .returning({ id: backgroundTasks.id });
  return row !== undefined;
}

// Ending -----------------------------------------------------------------------------------------

/**
 * A task and everything under it ends here, in one statement, so a child cannot start in the gap.
 * What comes back is what had a session, for whoever goes on to stop those.
 */
export async function cancelTree<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly rootIds: readonly string[];
    readonly reason: TaskStopReason;
    readonly now: number;
  }
) {
  if (input.rootIds.length === 0) return [];
  return database
    .update(backgroundTasks)
    .set({
      status: "cancelled",
      stopReason: input.reason,
      finishedAt: new Date(input.now),
      updatedAt: new Date(input.now),
      leaseToken: null,
      question: null,
      assignment: "",
      derivedBrief: null,
      told: nothingKept(),
      changes: nothingKept(),
      readableAddresses: [],
      vouchedHosts: [],
    })
    .where(
      and(
        inArray(backgroundTasks.rootId, [...input.rootIds]),
        inArray(backgroundTasks.status, openStatuses)
      )
    )
    .returning();
}

/** Everything open in a conversation, for a stop, a crisis or a deletion. */
export async function cancelOpenTasksOfConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationIds: readonly string[];
    /** Everyone's work, whichever conversation it came from, for a stop that is about a person. */
    readonly userIds?: readonly string[] | undefined;
    readonly reason: TaskStopReason;
    readonly now: number;
  }
) {
  const userIds = input.userIds ?? [];
  if (input.conversationIds.length === 0 && userIds.length === 0) return [];
  return database
    .update(backgroundTasks)
    .set({
      status: "cancelled",
      stopReason: input.reason,
      finishedAt: new Date(input.now),
      updatedAt: new Date(input.now),
      leaseToken: null,
      question: null,
      assignment: "",
      derivedBrief: null,
      told: nothingKept(),
      changes: nothingKept(),
      readableAddresses: [],
      vouchedHosts: [],
    })
    .where(
      and(
        or(
          input.conversationIds.length > 0
            ? inArray(backgroundTasks.conversationId, [
                ...input.conversationIds,
              ])
            : undefined,
          userIds.length > 0
            ? inArray(backgroundTasks.userId, [...userIds])
            : undefined
        ),
        inArray(backgroundTasks.status, openStatuses)
      )
    )
    .returning();
}

/** The whole of a task has ended, so its result can be gathered. */
export async function isTreeFinished<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const [row] = await database
    .select({ n: count() })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.rootId, rootId),
        ne(backgroundTasks.id, rootId),
        inArray(backgroundTasks.status, openStatuses)
      )
    );
  return (row?.n ?? 0) === 0;
}

/**
 * Who tells them. One replica at a time, for a short while: a process that dies holding this leaves
 * it for the sweep, and the send itself has a key, so saying it twice is not what can go wrong.
 */
export async function claimTaskDelivery<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly rootId: string;
    readonly leaseMs: number;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(backgroundTasks)
    .set({ deliveryLeaseUntil: new Date(input.now + input.leaseMs) })
    .where(
      and(
        eq(backgroundTasks.id, input.rootId),
        isNull(backgroundTasks.deliveredAt),
        or(
          isNull(backgroundTasks.deliveryLeaseUntil),
          lt(backgroundTasks.deliveryLeaseUntil, new Date(input.now))
        )
      )
    )
    .returning();
  return row;
}

/** Not now: a person's quiet or a pause holds it until then, and the sweep looks again. */
export async function releaseTaskDelivery<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly rootId: string; readonly at: Date }
) {
  await database
    .update(backgroundTasks)
    .set({ deliveryLeaseUntil: input.at })
    .where(eq(backgroundTasks.id, input.rootId));
}

/**
 * When the first of a job's tasks ended, its parts or itself: what a result's tries are clocked from
 * (OR-RESULTS-ONCE, decision RW1), since each task's evidence goes an hour after its own end.
 */
export async function earliestEndOfTree<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const [row] = await database
    .select({ at: min(backgroundTasks.finishedAt) })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.rootId, rootId));
  return row?.at ?? undefined;
}

/** They have been told, or there is nobody to tell. What they asked has done its job. */
export async function markTaskDelivered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly rootId: string; readonly now: number }
) {
  await database
    .update(backgroundTasks)
    .set({
      deliveredAt: new Date(input.now),
      deliveryLeaseUntil: null,
      request: "",
      asked: nothingKept(),
      vouchedHosts: [],
      report: null,
      judged: null,
      assignment: "",
      derivedBrief: null,
      told: nothingKept(),
      question: null,
    })
    .where(eq(backgroundTasks.rootId, input.rootId));
  await database
    .delete(taskEvidence)
    .where(
      inArray(
        taskEvidence.taskId,
        database
          .select({ id: backgroundTasks.id })
          .from(backgroundTasks)
          .where(eq(backgroundTasks.rootId, input.rootId))
      )
    );
}

// Evidence -----------------------------------------------------------------------------------------

const mostEvidenceChars = 20_000;

export async function saveEvidence<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly items: readonly EvidenceItem[];
    /**
     * The try that read it, from its session: a superseded try's reading is not written (OR-RESUME-
     * RECORDS (e)). Left out, it is written whoever read it.
     */
    readonly attempt?: number | undefined;
  }
) {
  if (input.items.length === 0) return true;
  const rows = input.items.map((item) => ({
    taskId: input.taskId,
    id: item.id,
    kind: item.kind,
    source: item.source,
    url: item.url,
    // A held page's notice is never what the cut takes (TF25): the judge reads this copy.
    text: cutKeepingHold(item.text, mostEvidenceChars),
    action: item.action,
    listed: item.listed,
    // A read the screen's second reading let words of through counts as one whose words steer
    // (SRH25, L3), written with it, so no steering question can clear it after.
    steers: item.steers,
  }));
  if (input.attempt === undefined) {
    await database.insert(taskEvidence).values(rows).onConflictDoNothing();
    return true;
  }
  const attempt = input.attempt;
  // In one transaction under the row's own lock, so a claim, a pause or a requeue that lets the
  // lease go cannot land between the fence and the write.
  return database.transaction(async (transaction) => {
    const [holder] = await transaction
      .select({ id: backgroundTasks.id })
      .from(backgroundTasks)
      .where(and(eq(backgroundTasks.id, input.taskId), heldBy(attempt)))
      .for("update");
    if (!holder) return false;
    await transaction.insert(taskEvidence).values(rows).onConflictDoNothing();
    return true;
  });
}

export async function evidenceOfTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string
): Promise<readonly EvidenceItem[]> {
  const rows = await database
    .select()
    .from(taskEvidence)
    .where(eq(taskEvidence.taskId, taskId))
    // Rows one write kept share its time, so they come back in the order it wrote them: the
    // row's place in the table, never whatever order a plan reads them in. With `listed` added
    // (CBK21) the planner read ties by the primary key, which is the evidence id's order.
    .orderBy(asc(taskEvidence.createdAt), sql`ctid`);
  return rows.flatMap((row): readonly EvidenceItem[] => {
    const kind = evidenceKindSchema.safeParse(row.kind);
    if (!kind.success) return [];
    const action: RailAction | undefined = railActionSchema.safeParse(
      row.action
    ).data;
    return [
      {
        id: row.id,
        kind: kind.data,
        source: row.source,
        url: row.url ?? undefined,
        text: row.text,
        action,
        listed: listedSchema.safeParse(row.listed).data,
        steers: row.steers ?? undefined,
      },
    ];
  });
}

/**
 * Keeps the decision layer's steering chance on each read's own row (RSA85), so it is asked once:
 * on the rows of the job the task is in (its whole tree), by the read's id and its words exactly,
 * so a read of the same id with other words is never given another's verdict. A chance already
 * kept stays as it is. Returns how many rows took one.
 */
export async function keepSteering<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly reads: readonly {
      readonly id: string;
      readonly text: string;
      readonly chance: number;
    }[];
  }
) {
  if (input.reads.length === 0) return 0;
  const tree = database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(
      inArray(
        backgroundTasks.rootId,
        database
          .select({ rootId: backgroundTasks.rootId })
          .from(backgroundTasks)
          .where(eq(backgroundTasks.id, input.taskId))
      )
    );
  let kept = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One row each, a few dozen at most a job (RSA85's bound). */
  for (const read of input.reads) {
    const rows = await database
      .update(taskEvidence)
      .set({ steers: read.chance })
      .where(
        and(
          inArray(taskEvidence.taskId, tree),
          eq(taskEvidence.id, read.id),
          eq(taskEvidence.text, read.text),
          isNull(taskEvidence.steers)
        )
      )
      .returning({ id: taskEvidence.id });
    kept += rows.length;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return kept;
}

/** A search's listed addresses as kept (CBK21): anything else reads as none listed. */
const listedSchema = z.array(z.string());

// Addresses a worker may read -----------------------------------------------------------------------

export async function addReadableAddresses<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly taskId: string; readonly hashes: readonly string[] }
) {
  if (input.hashes.length === 0) return;
  await database
    .update(backgroundTasks)
    .set({
      readableAddresses: sql`${backgroundTasks.readableAddresses} || ${JSON.stringify(input.hashes)}::jsonb`,
    })
    .where(eq(backgroundTasks.id, input.taskId));
}

const servedSearchPrefix = "q:";

/**
 * Under the task's lock: the keys of the searches it was served are handed to `plan`, which says
 * which new ones go, and those are noted before the lock is let go, so steps side by side share
 * one cap. Kept beside its readable addresses, as keyed hashes and never a query's words, so they
 * end with the task. No task, nothing goes.
 */
export async function reserveTaskSearches<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  plan: (servedBefore: readonly string[], cap: number) => readonly string[]
): Promise<readonly string[] | undefined> {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({
        readableAddresses: backgroundTasks.readableAddresses,
        derivedBrief: backgroundTasks.derivedBrief,
        retryUsed: backgroundTasks.retryUsed,
      })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId))
      .for("update");
    if (!row) return undefined;
    const servedBefore = row.readableAddresses.flatMap((held) =>
      held.startsWith(servedSearchPrefix)
        ? [held.slice(servedSearchPrefix.length)]
        : []
    );
    // The job's own cap, from its row (OWN9): an analysis's, and more once it was sent back.
    const cap = taskSearchCap({
      analysis: briefOf(row.derivedBrief)?.depth === "analysis",
      retried: row.retryUsed,
    });
    const granted = plan(servedBefore, cap);
    if (granted.length > 0) {
      const held = granted.map((key) => `${servedSearchPrefix}${key}`);
      await transaction
        .update(backgroundTasks)
        .set({
          readableAddresses: sql`${backgroundTasks.readableAddresses} || ${JSON.stringify(held)}::jsonb`,
        })
        .where(eq(backgroundTasks.id, taskId));
    }
    return granted;
  });
}

/** A search a vendor failed on was not served, so it may be asked again. */
export async function releaseTaskSearches<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly taskId: string; readonly keys: readonly string[] }
) {
  if (input.keys.length === 0) return;
  const held = input.keys.map((key) => `${servedSearchPrefix}${key}`);
  await database
    .update(backgroundTasks)
    .set({
      readableAddresses: sql`${backgroundTasks.readableAddresses} - array[${sql.join(
        held.map((one) => sql`${one}`),
        sql`, `
      )}]::text[]`,
    })
    .where(eq(backgroundTasks.id, input.taskId));
}

/**
 * A job's brief as its worker is told it (OWN7, OWN37): the fields code holds alone, as data, read
 * from the job's own row, so only closed codes, days and code's own assumptions come out (OWN30).
 * Undefined where none is kept, or what is kept does not read.
 */
export async function briefWordsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string
): Promise<string | undefined> {
  const [row] = await database
    .select({ derivedBrief: backgroundTasks.derivedBrief })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, taskId))
    .limit(1);
  const brief = briefOf(row?.derivedBrief);
  return brief === undefined ? undefined : JSON.stringify(briefFields(brief));
}

/**
 * A records call's place on its job and the relayed calls it holds (OWN2), kept beside the job's
 * readable addresses. Settled: `r:<place>:<made>`. In flight (RLY23):
 * `r:<place>:<held>:<until>:<begun>:<input>:<call>`, the relayed calls it holds, the moment its hold
 * lapses, the relayed calls it has begun, and short digests of its input and its call id. A call
 * whose process died, once its step was taken back (RLY24): `r:<place>:<begun>:dead:<input>`.
 */
const recordsCallPrefix = "r:";

/** A short digest of a records call's input or call id: what a marker keeps of it, and no words. */
function recordsDigest(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

interface RecordsCall {
  readonly place: number;
  /** Held while it runs; made, once settled or dead. */
  readonly relayCalls: number;
  readonly held: string;
  readonly open?:
    | {
        readonly until: number;
        readonly begun: number;
        readonly input: string;
        readonly call: string;
      }
    | undefined;
  /** The input of a call whose process died while it ran (RLY24). */
  readonly dead?: string | undefined;
}

function recordsCallsOf(held: readonly string[]): RecordsCall[] {
  return held.flatMap((one): RecordsCall[] => {
    const settled = /^r:(\d+):(\d+)$/u.exec(one);
    if (settled !== null) {
      return [
        {
          place: Number(settled[1]),
          relayCalls: Number(settled[2]),
          held: one,
        },
      ];
    }
    const open =
      /^r:(\d+):(\d+):(\d+):(\d+):([0-9a-f]{16}):([0-9a-f]{16})$/u.exec(one);
    if (open !== null) {
      return [
        {
          place: Number(open[1]),
          relayCalls: Number(open[2]),
          held: one,
          open: {
            until: Number(open[3]),
            begun: Number(open[4]),
            input: open[5] ?? "",
            call: open[6] ?? "",
          },
        },
      ];
    }
    const dead = /^r:(\d+):(\d+):dead:([0-9a-f]{16})$/u.exec(one);
    return dead === null
      ? []
      : [
          {
            place: Number(dead[1]),
            relayCalls: Number(dead[2]),
            held: one,
            dead: dead[3],
          },
        ];
  });
}

/**
 * The relayed calls a records call counts against its job now: what it made once settled or dead,
 * what it holds while its hold lasts, and past that only what it began (RLY23), since a call past
 * its own deadline begins no more and one whose process died will never settle.
 */
function relayCountOf(call: RecordsCall, now: number) {
  if (call.open === undefined || now <= call.open.until) return call.relayCalls;
  return Math.min(call.relayCalls, call.open.begun);
}

const openMarker = (
  place: number,
  held: number,
  open: NonNullable<RecordsCall["open"]>
) =>
  `${recordsCallPrefix}${String(place)}:${String(held)}:${String(open.until)}:${String(open.begun)}:${open.input}:${open.call}`;

/** A call taken back as dead (RLY24): the relayed calls it began, and its input's digest. */
const deadMarker = (place: number, begun: number, input: string) =>
  `${recordsCallPrefix}${String(place)}:${String(begun)}:dead:${input}`;

/**
 * Under the task's lock (decision OWN2): a call of `records` takes its place on the job, and the
 * relayed calls it may make, so calls of one step side by side share the job's caps and never one
 * place, whose number every row id of that call carries. Kept beside its readable addresses, as a
 * search's key is, so they end with the task. Undefined where there is no task; refused where the
 * job's calls, or the relayed calls it needs at the least, are spent, and where the same call, by
 * its input, died twice in this job while it ran (RLY58): a read that took its process down again
 * on its second try is not made a third time. Its first death is forgiven, since a deploy, a crash
 * or another job's memory kill in the same container ends a call as surely as its own read does,
 * and the call is made again with `afterDeath`, so a source that can asks for less. A call of the
 * same input still in flight, or one whose settle was never written, refuses nothing: neither is a
 * death, and the job's caps still bound what both may read.
 */
export async function reserveRecordsCall<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  input: {
    /** The most calls one job makes. */
    readonly calls: number;
    /** The most relayed calls one job makes. */
    readonly relayMost: number;
    /** The relayed calls this one would make at most, and needs at the least. */
    readonly relayWanted: number;
    readonly relayLeast: number;
    /** When this call's hold on its relayed calls lapses, epoch ms (RLY23). */
    readonly until: number;
    /** This call's input, as one text, and its own id: kept as digests alone. */
    readonly input: string;
    readonly callId: string;
    readonly now: number;
  }
): Promise<
  | {
      readonly place: number;
      readonly relayCalls: number;
      /** The same call died once in this job already (RLY58): asked again, smaller where it can. */
      readonly afterDeath: boolean;
    }
  | { readonly refused: "calls" | "relay" | "rerun" }
  | undefined
> {
  const asked = recordsDigest(input.input);
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({ readableAddresses: backgroundTasks.readableAddresses })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId))
      .for("update");
    if (!row) return undefined;
    const made = recordsCallsOf(row.readableAddresses);
    const deaths = made.filter((call) => call.dead === asked).length;
    if (deaths >= recordsDeathsRefused) return { refused: "rerun" as const };
    if (made.length >= input.calls) return { refused: "calls" as const };
    const spent = made.reduce(
      (sum, call) => sum + relayCountOf(call, input.now),
      0
    );
    const relayCalls = Math.max(
      0,
      Math.min(input.relayWanted, input.relayMost - spent)
    );
    if (relayCalls < input.relayLeast) return { refused: "relay" as const };
    const place = Math.max(0, ...made.map((call) => call.place)) + 1;
    await transaction
      .update(backgroundTasks)
      .set({
        readableAddresses: sql`${backgroundTasks.readableAddresses} || ${JSON.stringify(
          [
            openMarker(place, relayCalls, {
              until: Math.round(input.until),
              begun: 0,
              input: asked,
              call: recordsDigest(input.callId),
            }),
          ]
        )}::jsonb`,
      })
      .where(eq(backgroundTasks.id, taskId));
    return { place, relayCalls, afterDeath: deaths > 0 };
  });
}

/**
 * The deaths of one records call, by its input, after which a job makes it no more (RLY58): the
 * second. One death is any process stopping (a deploy, a crash, another job's memory kill); two of
 * the same read in one job is the read itself taking its process down, a loop the guard stops.
 */
const recordsDeathsRefused = 2;

/** One records call's marker on its job, rewritten under the task's lock, or left as it is. */
async function rewriteRecordsCall<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  find: (call: RecordsCall) => boolean,
  next: (call: RecordsCall) => string | undefined
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({ readableAddresses: backgroundTasks.readableAddresses })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId))
      .for("update");
    if (!row) return false;
    const mine = recordsCallsOf(row.readableAddresses).find(find);
    const written = mine === undefined ? undefined : next(mine);
    if (mine === undefined || written === undefined || written === mine.held) {
      return false;
    }
    await transaction
      .update(backgroundTasks)
      .set({
        readableAddresses: row.readableAddresses.map((one) =>
          one === mine.held ? written : one
        ),
      })
      .where(eq(backgroundTasks.id, taskId));
    return true;
  });
}

/**
 * A relayed call a records call is about to make, on its marker before it is made (RLY23): a call
 * whose process dies then counts as having made it, and the rest of its hold goes back to the job.
 */
export async function noteRecordsRelayed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  input: { readonly place: number; readonly begun: number }
) {
  await rewriteRecordsCall(
    database,
    taskId,
    (call) => call.place === input.place,
    (call) => {
      // Taken back while its process still ran (the cold check): what it goes on to begin is
      // counted still, so the job's relayed calls never pass their cap.
      if (call.dead !== undefined) {
        return call.relayCalls >= input.begun
          ? undefined
          : deadMarker(call.place, input.begun, call.dead);
      }
      return call.open === undefined || call.open.begun >= input.begun
        ? undefined
        : openMarker(call.place, call.relayCalls, {
            ...call.open,
            begun: input.begun,
          });
    }
  );
}

/** A thread a worker read after a count of its mailbox, kept as `rt:<thread id>` (QCN35). */
const rowThreadPrefix = "rt:";

/**
 * One read of a listed row's own thread after a count (QCN35), under the task's lock as a records
 * call's place is taken: true where the thread was read before or the job still has one of its
 * `most`, false past them. Undefined where there is no task.
 */
export async function takeRowThreadRead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  input: { readonly thread: string; readonly most: number }
): Promise<boolean | undefined> {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({ readableAddresses: backgroundTasks.readableAddresses })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId))
      .for("update");
    if (!row) return undefined;
    const marker = `${rowThreadPrefix}${input.thread}`;
    if (row.readableAddresses.includes(marker)) return true;
    const read = row.readableAddresses.filter((one) =>
      one.startsWith(rowThreadPrefix)
    ).length;
    if (read >= input.most) return false;
    await transaction
      .update(backgroundTasks)
      .set({
        readableAddresses: sql`${backgroundTasks.readableAddresses} || ${JSON.stringify(
          [marker]
        )}::jsonb`,
      })
      .where(eq(backgroundTasks.id, taskId));
    return true;
  });
}

/**
 * The relayed calls a records call made, once it is done: fewer than it held gives the rest back
 * to the job (OWN2), and its marker is settled, so its input is held against no later call. Under
 * the task's lock, as the place was taken. A call already found dead stays so.
 */
export async function settleRecordsCall<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  input: { readonly place: number; readonly relayCalls: number }
) {
  await rewriteRecordsCall(
    database,
    taskId,
    (call) => call.place === input.place,
    (call) => {
      // Found dead first: it stays so, at the most it made (the cold check).
      if (call.dead !== undefined) {
        return call.relayCalls >= input.relayCalls
          ? undefined
          : deadMarker(call.place, input.relayCalls, call.dead);
      }
      return call.open === undefined && call.relayCalls <= input.relayCalls
        ? undefined
        : `${recordsCallPrefix}${String(input.place)}:${String(
            Math.min(call.relayCalls, input.relayCalls)
          )}`;
    }
  );
}

/**
 * A records call its step's recovery ended `abandoned` (RLY24): its process died while it ran. It
 * counts the relayed calls it began, gives the rest back to the job at once, and keeps its input,
 * so a second death of the same call in the job is seen and a third try refused
 * (`reserveRecordsCall`'s "rerun", RLY58). True where one was found in flight.
 */
export async function releaseRecordsCall<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  taskId: string,
  callId: string
) {
  const call = recordsDigest(callId);
  return rewriteRecordsCall(
    database,
    taskId,
    (one) => one.open?.call === call,
    (one) =>
      one.open === undefined
        ? undefined
        : deadMarker(
            one.place,
            Math.min(one.relayCalls, one.open.begun),
            one.open.input
          )
  );
}

// After an outage ---------------------------------------------------------------------------------

/**
 * Work that was open when the deployment went down, and has not moved since it came back: each
 * row once, because what this hands back is written now (decision NL1). Roots with parts come too,
 * so a conversation's line can name the job. "Moved" is a write to the row (`updatedAt`), never a
 * liveness beat: a worker's re-run step beats (`noteTaskProgress`) before it asks for its time
 * back, and a beat read as a move left its deadline where the outage passed it (OUT1).
 */
export async function listOpenAcrossOutage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly endedAt: Date; readonly limit: number }
) {
  return database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        inArray(backgroundTasks.status, openStatuses),
        lt(backgroundTasks.createdAt, input.endedAt),
        lt(backgroundTasks.updatedAt, input.endedAt)
      )
    )
    .orderBy(asc(backgroundTasks.createdAt))
    .limit(input.limit);
}

/**
 * The time an outage took, given back: a new deadline, and progress as of now, so the sweep gives
 * the framework's own recovery its chance before it calls a worker dead. Only if nothing wrote the
 * row since the process came back, so running this twice gives the time back once; a liveness
 * beat writes only `progressAt`, and is no such write (OUT1). True when it gave the time back.
 */
export async function creditTaskAfterOutage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly deadlineAt: Date;
    readonly endedAt: Date;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(backgroundTasks)
    .set({
      deadlineAt: input.deadlineAt,
      progressAt: new Date(input.now),
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        inArray(backgroundTasks.status, openStatuses),
        lt(backgroundTasks.updatedAt, input.endedAt)
      )
    )
    .returning({ id: backgroundTasks.id });
  return row !== undefined;
}

/**
 * A code job's next leg (XH2): its deadline moved on to `to`, only while it is open and only from
 * the deadline it was read with, so a step run again moves it once. The deadline it now has, or
 * undefined when it was not moved here.
 */
export async function extendTaskDeadline<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly from: Date;
    readonly to: Date;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(backgroundTasks)
    .set({
      deadlineAt: input.to,
      progressAt: new Date(input.now),
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        inArray(backgroundTasks.status, openStatuses),
        eq(backgroundTasks.deadlineAt, input.from)
      )
    )
    .returning({ deadlineAt: backgroundTasks.deadlineAt });
  return row?.deadlineAt.getTime();
}

/** The labels of whichever of these are still open, oldest first, each job once. */
export async function openTaskLabels<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskIds: readonly string[]) {
  if (taskIds.length === 0) return [];
  const rows = await database
    .select({
      rootId: backgroundTasks.rootId,
      label: backgroundTasks.label,
    })
    .from(backgroundTasks)
    .where(
      and(
        inArray(backgroundTasks.id, [...taskIds]),
        inArray(backgroundTasks.status, openStatuses)
      )
    )
    .orderBy(asc(backgroundTasks.createdAt));
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    if (seen.has(row.rootId)) return [];
    seen.add(row.rootId);
    return [row.label];
  });
}

// For the sweep --------------------------------------------------------------------------------------

/** Workers with no progress in this long, whose process is presumably gone. */
export async function listStaleWorkers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly before: Date; readonly limit: number }
) {
  return database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        inArray(backgroundTasks.status, ["running", "judging"]),
        ne(backgroundTasks.budgetMicros, 0),
        or(
          isNull(backgroundTasks.progressAt),
          lt(backgroundTasks.progressAt, input.before)
        )
      )
    )
    .orderBy(asc(backgroundTasks.progressAt))
    .limit(input.limit);
}

/**
 * The sweep's claim on a worker stuck in `judging`: one atomic move each, so two sweeps never both
 * act on it, and only while it is still stale by `staleBefore` (RSA20, RSA21). A job's conclusion
 * is tried at most twice, and each try is counted on its row BEFORE it starts, so a try that never
 * returns, or a process lost inside it, still counts:
 *
 * - `taken`: the worker's own conclusion (its first try) never ended. Its lease goes and its
 *   progress is set now, and the caller concludes it once more (the second try).
 * - `spent`: that second try was taken already (its lease is gone) and the row is stale again. Its
 *   progress is set now, so no other sweep takes it, and the caller ends it with an honest line.
 * - undefined: someone else moved it first, or it is no longer stale.
 *
 * Every judging row holds the lease its claim gave it (`claimTask`, `takeRetry`), so a lease that is
 * gone is the sweep's own mark that its one more try was spent. Before this a judging row was
 * concluded again on every tick with no bound: b6078b4d, about 126 passes in two hours.
 */
export async function claimConclusion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly now: number;
    readonly staleBefore: Date;
    /**
     * How long the sweep's own try must have shown nothing before it is spent, when that is longer
     * than `staleBefore` (cold check of RSA21): a try cut at its time limit runs on, and one still
     * running must not be ended under it. `staleBefore` when not given.
     */
    readonly spentBefore?: Date | undefined;
  }
): Promise<"taken" | "spent" | undefined> {
  const staleBy = (before: Date) =>
    and(
      eq(backgroundTasks.id, input.taskId),
      eq(backgroundTasks.status, "judging"),
      or(
        isNull(backgroundTasks.progressAt),
        lt(backgroundTasks.progressAt, before)
      )
    );
  const [taken] = await database
    .update(backgroundTasks)
    .set({ leaseToken: null, progressAt: new Date(input.now) })
    .where(
      and(staleBy(input.staleBefore), isNotNull(backgroundTasks.leaseToken))
    )
    .returning({ id: backgroundTasks.id });
  if (taken !== undefined) return "taken";
  const [spent] = await database
    .update(backgroundTasks)
    .set({ progressAt: new Date(input.now) })
    .where(
      and(
        staleBy(input.spentBefore ?? input.staleBefore),
        isNull(backgroundTasks.leaseToken)
      )
    )
    .returning({ id: backgroundTasks.id });
  return spent === undefined ? undefined : "spent";
}

export async function listPastDeadline<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly now: Date;
    readonly limit: number;
    /**
     * How long a job in `judging` must have shown no progress before it is listed (RSA22):
     * `taskRecovery.judgingQuietMs` in config/settings.ts, which the sweep passes.
     */
    readonly judgingQuietMs: number;
  }
) {
  return database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        inArray(backgroundTasks.status, [
          "queued",
          "running",
          "waiting_approval",
          "judging",
        ]),
        ne(backgroundTasks.budgetMicros, 0),
        lt(backgroundTasks.deadlineAt, input.now),
        // A job in `judging` is past its time only once nothing has concluded it for a while
        // (RSA22): one being concluded now finishes, and a stuck one ends whatever its status.
        or(
          ne(backgroundTasks.status, "judging"),
          isNull(backgroundTasks.progressAt),
          lt(
            backgroundTasks.progressAt,
            new Date(input.now.getTime() - input.judgingQuietMs)
          )
        ),
        // A part never claimed has its clock start at its first claim, so it is past its time
        // only once its creation's cap is (OR-ADMISSION-WAIT (d)).
        or(
          ne(backgroundTasks.status, "queued"),
          ne(backgroundTasks.attempts, 0),
          sql`${firstClaimCap} <= ${input.now.toISOString()}::timestamptz`
        ),
        notPaused()
      )
    )
    .orderBy(asc(backgroundTasks.deadlineAt))
    .limit(input.limit);
}

/** Open work nobody has told them anything about in this long. */
export async function listSilentTasks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly before: Date;
    readonly mostLines: number;
    readonly limit: number;
  }
) {
  return database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        inArray(backgroundTasks.status, ["queued", "running", "judging"]),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        notPaused(),
        // A second look says no status line: nobody asked for it (SLK11).
        notSecondLook(),
        lt(backgroundTasks.createdAt, input.before),
        lt(backgroundTasks.statusLines, input.mostLines),
        or(
          isNull(backgroundTasks.lastStatusAt),
          lt(backgroundTasks.lastStatusAt, input.before)
        )
      )
    )
    .orderBy(asc(backgroundTasks.createdAt))
    .limit(input.limit);
}

/**
 * One status line at a time, on any replica. Returns false if another just took this one. With
 * `personBefore`, a line of progress is also one a person (BD2): it is taken only if no other job
 * in their conversation said one since then, under a lock on that conversation, so two replicas
 * stepping two jobs at once never both say one.
 */
export async function claimStatusLine<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly before: Date;
    readonly now: number;
    readonly personBefore?: Date | undefined;
  }
) {
  const take = async (handle: MessagingDatabase<TQuery, TSchema>) => {
    const [row] = await handle
      .update(backgroundTasks)
      .set({
        statusLines: sql`${backgroundTasks.statusLines} + 1`,
        lastStatusAt: new Date(input.now),
      })
      .where(
        and(
          eq(backgroundTasks.id, input.taskId),
          or(
            isNull(backgroundTasks.lastStatusAt),
            lt(backgroundTasks.lastStatusAt, input.before)
          )
        )
      )
      .returning({ id: backgroundTasks.id });
    return row !== undefined;
  };
  const { personBefore } = input;
  if (personBefore === undefined) return take(database);
  return database.transaction(async (transaction) => {
    const [task] = await transaction
      .select({ conversationId: backgroundTasks.conversationId })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, input.taskId))
      .limit(1);
    if (!task) return false;
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`status-line:${task.conversationId}`}, 0))`
    );
    const last = await lastStatusLineIn(transaction, task.conversationId);
    if (last !== undefined && last >= personBefore) return false;
    return take(transaction);
  });
}

/** The labels of the jobs a turn started, in its conversation. */
export async function jobLabelsOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const rows = await database
    .select({ label: backgroundTasks.label })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, input.conversationId),
        eq(backgroundTasks.originTurnKey, input.turnKey),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`
      )
    );
  return rows.map(({ label }) => label);
}

/**
 * A job of theirs here is under way: queued, running, being judged or waiting on their answer. Its
 * result has not landed yet, so a question of ours would land in the middle of it.
 */
export async function jobUnderWay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, conversationId),
        isNull(backgroundTasks.finishedAt),
        notSecondLook()
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * When a job of theirs last said a line or showed a picture as a new message, in their conversation:
 * the person's last new progress message from a job, which the cadence holds to one every 2 minutes
 * across all their errands (BD2).
 */
export async function lastStatusLineIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({ at: max(backgroundTasks.lastStatusAt) })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, conversationId),
        isNotNull(backgroundTasks.lastStatusAt)
      )
    );
  return row?.at ?? undefined;
}

/** What has ended with nobody having told them yet, and has no replica on it. */
export async function listUndelivered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly limit: number }
) {
  return database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        isNull(backgroundTasks.deliveredAt),
        isNotNull(backgroundTasks.finishedAt),
        or(
          isNull(backgroundTasks.deliveryLeaseUntil),
          lt(backgroundTasks.deliveryLeaseUntil, input.now)
        )
      )
    )
    .orderBy(asc(backgroundTasks.finishedAt))
    .limit(input.limit);
}

/** Sessions of work that has ended and that nobody has told to go yet. */
export async function listSessionsToRetire<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, limit: number) {
  return database
    .select({ id: backgroundTasks.id, attempts: backgroundTasks.attempts })
    .from(backgroundTasks)
    .where(
      and(
        isNotNull(backgroundTasks.finishedAt),
        isNotNull(backgroundTasks.sessionId),
        eq(backgroundTasks.sessionRetired, false)
      )
    )
    .limit(limit);
}

export async function markSessionRetired<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskId: string) {
  await database
    .update(backgroundTasks)
    .set({ sessionRetired: true })
    .where(eq(backgroundTasks.id, taskId));
}

/** What the judge read goes as soon as nothing can need it, whatever else happened to its task. */
export async function deleteEvidenceOfEnded<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, before: Date) {
  await database.delete(taskEvidence).where(
    inArray(
      taskEvidence.taskId,
      database
        .select({ id: backgroundTasks.id })
        .from(backgroundTasks)
        .where(
          and(
            isNotNull(backgroundTasks.finishedAt),
            lt(backgroundTasks.finishedAt, before)
          )
        )
    )
  );
}

/**
 * Jobs a forget's file reached, emptied (SF24): anything a job did after it held the file may carry
 * it (a printed row, a fan-out's words, its report), and none of that can be told apart, so every
 * task of each tree loses all of its evidence and every word of its own: its label (a fixed "that"),
 * what they asked, what it was set, its changes, its report, the judge's reading and any question.
 * The rows stay as shells with their codes and times, ended jobs counted as delivered so nothing is
 * said from an emptied one. Says how many tasks it emptied.
 */
export async function eraseJobTrees<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly rootIds: readonly string[]; readonly now: number }
) {
  if (input.rootIds.length === 0) return 0;
  const tree = database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(inArray(backgroundTasks.rootId, [...input.rootIds]));
  await database.delete(taskEvidence).where(inArray(taskEvidence.taskId, tree));
  const at = new Date(input.now);
  const emptied = await database
    .update(backgroundTasks)
    .set({
      label: "that",
      request: "",
      assignment: "",
      derivedBrief: null,
      // Its words by their pieces go with the text, as a forget leaves them (PRG238, PRG297): what
      // they asked, what it was told and each change.
      asked: nothingKept(),
      told: nothingKept(),
      changes: nothingKept(),
      readableAddresses: [],
      vouchedHosts: [],
      report: null,
      judged: null,
      question: null,
      deliveredAt: sql`COALESCE(${backgroundTasks.deliveredAt}, ${at})`,
      updatedAt: at,
    })
    .where(inArray(backgroundTasks.rootId, [...input.rootIds]))
    .returning({ id: backgroundTasks.id });
  return emptied.length;
}

/**
 * Work that read something nobody here wrote has told them what it found, and this turn is the
 * first to hear about that, so its session holds those words from now on. Once, by whoever gets it.
 */
export async function takeTaintFromWork<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .update(backgroundTasks)
    .set({ taintTaken: true })
    .where(
      and(
        eq(backgroundTasks.conversationId, conversationId),
        eq(backgroundTasks.tainted, true),
        eq(backgroundTasks.taintTaken, false),
        isNotNull(backgroundTasks.deliveredAt)
      )
    )
    .returning({ id: backgroundTasks.id });
  return rows.length > 0;
}

// Errands: reading many, a part on its own, and a pause ----------------------------------------------

/** These tasks, by id, whatever their state. */
export async function readTasks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, taskIds: readonly string[]) {
  if (taskIds.length === 0) return [];
  return database
    .select()
    .from(backgroundTasks)
    .where(inArray(backgroundTasks.id, [...taskIds]));
}

/** The parts of these roots, each root's own row where it has none. */
export async function workersOfRoots<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootIds: readonly string[]) {
  if (rootIds.length === 0) return new Map<string, readonly TaskRow[]>();
  const rows = await database
    .select()
    .from(backgroundTasks)
    .where(inArray(backgroundTasks.rootId, [...rootIds]))
    .orderBy(asc(backgroundTasks.createdAt));
  const byRoot = new Map<string, TaskRow[]>();
  for (const row of rows) {
    const list = byRoot.get(row.rootId) ?? [];
    list.push(row);
    byRoot.set(row.rootId, list);
  }
  return new Map(
    [...byRoot].map(([rootId, list]) => {
      const parts = list.filter((row) => row.parentId !== null);
      return [rootId, parts.length > 0 ? parts : list] as const;
    })
  );
}

/**
 * One part of a job ends on its own ("drop the HDFC part"), with what it read and was asked, and
 * the rest go on. What comes back had a session, for whoever goes on to stop it.
 */
export async function cancelPart<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly taskId: string;
    readonly reason: TaskStopReason;
    readonly now: number;
  }
) {
  return database
    .update(backgroundTasks)
    .set({
      status: "cancelled",
      stopReason: input.reason,
      finishedAt: new Date(input.now),
      updatedAt: new Date(input.now),
      leaseToken: null,
      question: null,
      assignment: "",
      derivedBrief: null,
      told: nothingKept(),
      changes: nothingKept(),
      readableAddresses: [],
      vouchedHosts: [],
    })
    .where(
      and(
        eq(backgroundTasks.id, input.taskId),
        isNotNull(backgroundTasks.parentId),
        inArray(backgroundTasks.status, openStatuses)
      )
    )
    .returning();
}

/** How long a paused job keeps its place before it ends as out of time. */
const pauseHoldsMs = 7 * 24 * 60 * 60_000;

/**
 * A job held where it is (decision ER5): a worker under way goes back to the queue on its next
 * step, with its words, changes and what it read, and its deadline moves out to the pause's limit,
 * so the sweep leaves it alone. Says what it had left of its time, the least of its workers', and
 * which workers had a session to stop. A worker waiting on their answer keeps waiting.
 */
export async function pauseTaskTree<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly rootId: string; readonly now: number }
) {
  const open = await database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.rootId, input.rootId),
        inArray(backgroundTasks.status, ["queued", "running"]),
        ne(backgroundTasks.budgetMicros, 0)
      )
    );
  const leftMs = Math.max(
    60_000,
    Math.min(
      ...open.map((row) => row.deadlineAt.getTime() - input.now),
      Number.MAX_SAFE_INTEGER
    )
  );
  const at = new Date(input.now);
  const moved = await database
    .update(backgroundTasks)
    .set({
      status: "queued",
      leaseToken: null,
      // A claim the pause took back, so the try after the resume is no crash retry (OR-RESUME-
      // RECORDS (b)): the sweep counts tries as attempts less pauses.
      pauses: sql`${backgroundTasks.pauses} + CASE WHEN ${backgroundTasks.status} = 'running' THEN 1 ELSE 0 END`,
      progressAt: at,
      updatedAt: at,
      deadlineAt: new Date(input.now + pauseHoldsMs),
    })
    .where(
      and(
        eq(backgroundTasks.rootId, input.rootId),
        inArray(backgroundTasks.status, ["queued", "running"]),
        ne(backgroundTasks.budgetMicros, 0)
      )
    )
    .returning();
  const stopping = open.filter(
    (row) => row.status === "running" && row.sessionId !== null
  );
  return {
    leftMs: open.length > 0 ? leftMs : undefined,
    moved,
    stopping: stopping.map((row) => ({ id: row.id, attempts: row.attempts })),
  };
}

/** A paused job's time given back, from now, to every worker still to run. */
export async function resumeTaskTree<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly rootId: string;
    readonly leftMs: number;
    readonly now: number;
  }
) {
  return database
    .update(backgroundTasks)
    .set({
      deadlineAt: new Date(input.now + input.leftMs),
      progressAt: new Date(input.now),
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(backgroundTasks.rootId, input.rootId),
        inArray(backgroundTasks.status, [
          "queued",
          "running",
          "waiting_approval",
        ])
      )
    )
    .returning({ id: backgroundTasks.id });
}

/** A term as an ILIKE pattern, its own wildcards taken as themselves. */
export function like(term: string) {
  return `%${term.replaceAll(/[\\%_]/gu, (mark) => `\\${mark}`)}%`;
}

/**
 * Their open work that says any of these, by its root: its label, what they asked or what it was
 * set to do. For "forget X", which stops what is still running about X (wave 6 leftover 2).
 */
export async function openRootsMentioning<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return [];
  const rows = await database
    .selectDistinct({ rootId: backgroundTasks.rootId })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.userId, input.userId),
        inArray(backgroundTasks.status, openStatuses),
        or(
          ...input.terms.flatMap((term) => [
            sql`${backgroundTasks.label} ILIKE ${like(term)}`,
            sql`${backgroundTasks.request} ILIKE ${like(term)}`,
            sql`${backgroundTasks.assignment} ILIKE ${like(term)}`,
            sql`${backgroundTasks.changes}::text ILIKE ${like(term)}`,
            // Our reading of what they asked, as the assignment is (OWN7).
            sql`${backgroundTasks.derivedBrief}::text ILIKE ${like(term)}`,
          ])
        )
      )
    );
  return rows.map(({ rootId }) => rootId);
}

/**
 * "Forget X" in their work's own rows: a label, what they asked, what it was told and each change
 * that says it loses it, by text and by pieces, open or ended, as a message's words do, and our
 * reading of what they asked that says it goes whole (OWN7). Every field
 * kept by its pieces is read (the convergence cold check on registry 7b, item 4), so words an older
 * image's forget left in them, which knew only the text, go when they say it again. The task ids it
 * touched.
 */
export async function forgetInTaskWords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly terms: readonly string[];
    readonly without: (text: string) => string;
  }
) {
  if (input.terms.length === 0) return [];
  const rows = await database
    .select({
      id: backgroundTasks.id,
      label: backgroundTasks.label,
      request: backgroundTasks.request,
      briefSays: sql<boolean>`coalesce((${sql.join(
        input.terms.map(
          (term) =>
            sql`${backgroundTasks.derivedBrief}::text ILIKE ${like(term)}`
        ),
        sql` OR `
      )}), false)`,
      assignment: backgroundTasks.assignment,
      asked: backgroundTasks.asked,
      told: backgroundTasks.told,
      changes: backgroundTasks.changes,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.userId, input.userId),
        or(
          ...input.terms.flatMap((term) => [
            sql`${backgroundTasks.label} ILIKE ${like(term)}`,
            sql`${backgroundTasks.request} ILIKE ${like(term)}`,
            sql`${backgroundTasks.assignment} ILIKE ${like(term)}`,
            sql`${backgroundTasks.asked}::text ILIKE ${like(term)}`,
            sql`${backgroundTasks.told}::text ILIKE ${like(term)}`,
            sql`${backgroundTasks.changes}::text ILIKE ${like(term)}`,
            sql`${backgroundTasks.derivedBrief}::text ILIKE ${like(term)}`,
          ])
        )
      )
    );
  /* oxlint-disable eslint/no-await-in-loop -- Their few rows, one after another. */
  for (const row of rows) {
    const label = input.without(row.label).trim() || "that";
    // Our reading of what they asked goes whole where it says it, never rewritten (OWN7).
    const brief = row.briefSays ? { derivedBrief: null } : {};
    await database
      .update(backgroundTasks)
      .set({
        label,
        request: input.without(row.request),
        assignment: input.without(row.assignment),
        // What they asked, what it was told and each change, by their pieces, lose it too
        // (registry batch 7b, PRG238).
        asked: storedWithout(row.asked, input.without),
        told: storedWithout(row.told, input.without),
        changes: storedWithout(row.changes, input.without),
        ...brief,
      })
      .where(eq(backgroundTasks.id, row.id));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return rows.map(({ id }) => id);
}

/**
 * A stretch's forget ("since", "this conversation", "forget everything") and incognito's end in
 * their work's own rows (the convergence cold check on registry 7b, item 4): every job of theirs
 * whose words were written in the stretch, by `words_at` (0107: made in it, or a word written into
 * it in it, a change or a new start, whichever image wrote them; its end, its delivery, a cancel or
 * a forget writes none, PRG293), in the one conversation or every one of theirs, loses its words
 * whole: its label, what they asked and what it was told, by text and by pieces, and its changes,
 * our reading of what they asked (OWN7, OWN27), the question it waits on and what it read; with terms, only a job whose words say one. Under
 * counsel's hold (`held`) none is cleared and the running ones still stop. The roots of the rows that
 * lost words (one a forget already took every word of has none to lose, and is not counted again),
 * and the roots still open, for the caller to stop.
 */
export async function forgetTaskWordsWrittenSince<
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
    readonly held: boolean;
    readonly now: number;
  }
) {
  const written = await database
    .select({
      id: backgroundTasks.id,
      rootId: backgroundTasks.rootId,
      status: backgroundTasks.status,
      label: backgroundTasks.label,
      request: backgroundTasks.request,
      assignment: backgroundTasks.assignment,
      asked: backgroundTasks.asked,
      told: backgroundTasks.told,
      changes: backgroundTasks.changes,
      derivedBrief: backgroundTasks.derivedBrief,
    })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.userId, input.userId),
        input.conversationId === undefined
          ? undefined
          : eq(backgroundTasks.conversationId, input.conversationId),
        input.madeBefore === undefined
          ? undefined
          : lt(backgroundTasks.createdAt, input.madeBefore),
        gte(backgroundTasks.wordsAt, input.from),
        input.until === undefined
          ? undefined
          : lte(backgroundTasks.wordsAt, input.until)
      )
    );
  const rows =
    input.terms.length === 0
      ? written
      : written.filter(
          (row) =>
            mentionsTerms(
              `${row.label}\n${row.request}\n${row.assignment}`,
              input.terms
            ) ||
            jsonMentionsTerms(JSON.stringify(row.asked), input.terms) ||
            jsonMentionsTerms(JSON.stringify(row.told), input.terms) ||
            jsonMentionsTerms(JSON.stringify(row.changes), input.terms) ||
            // Our reading of what they asked, which goes as their words do (OWN7, OWN27).
            jsonMentionsTerms(JSON.stringify(row.derivedBrief), input.terms)
        );
  const openRoots = [
    ...new Set(
      rows.flatMap((row) => (isOpenTask(row.status) ? [row.rootId] : []))
    ),
  ];
  if (input.held || rows.length === 0) {
    return { roots: [], openRoots };
  }
  const ids = rows.map((row) => row.id);
  // A job a forget already took every word of has none to lose: it is not counted again.
  const lost = await database
    .update(backgroundTasks)
    .set({
      label: "that",
      request: "",
      assignment: "",
      asked: nothingKept(),
      told: nothingKept(),
      changes: nothingKept(),
      derivedBrief: null,
      question: null,
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        inArray(backgroundTasks.id, ids),
        or(
          ne(backgroundTasks.label, "that"),
          ne(backgroundTasks.request, ""),
          ne(backgroundTasks.assignment, ""),
          sql`${backgroundTasks.asked} <> '[]'::jsonb`,
          sql`${backgroundTasks.told} <> '[]'::jsonb`,
          sql`${backgroundTasks.changes} <> '[]'::jsonb`,
          isNotNull(backgroundTasks.derivedBrief),
          isNotNull(backgroundTasks.question)
        )
      )
    )
    .returning({ rootId: backgroundTasks.rootId });
  // What it read in the stretch goes with it, as a delivered job's does.
  await database.delete(taskEvidence).where(inArray(taskEvidence.taskId, ids));
  return { roots: [...new Set(lost.map((row) => row.rootId))], openRoots };
}

/** The fields a job keeps by their pieces, as a pass that clears some of them sets them. */
type TaskFieldsKept = Partial<Pick<TaskRow, "asked" | "told" | "changes">>;

/**
 * Whether a job's field keeps only words its text still holds: each piece's words, a legacy row's,
 * and the words a seed's slots keep, as the row stores them (read through the stored schema, which
 * makes no words again); a field in a shape this version does not read holds none.
 */
function keptByText(kept: KeptWords, text: string) {
  const raw: unknown = kept;
  if (JSON.stringify(raw) === "[]") return true;
  const read = storedWordsSchema.safeParse(raw);
  return (
    read.success &&
    read.data.every((piece) =>
      "words" in piece
        ? text.includes(piece.words)
        : "legacy" in piece
          ? text.includes(piece.legacy)
          : Object.values(piece.values).every(
              (value) =>
                !(value instanceof Object) || text.includes(value.words)
            )
    )
  );
}

/**
 * The second pass of a forget an older image ran on this schema, during a deploy or a rollback (the
 * convergence cold check on registry 7b, item 4): it scrubbed a job's text and left what the job
 * keeps by its pieces (`asked`, `told`, `changes`), which still held the words. Each job that words
 * went out of since `since` (`words_cut_at`, which the table stamps whoever writes: a forget writes
 * no words, so `words_at` never moves for one, PRG293) loses each field kept by its pieces that keeps
 * a word its text no longer holds: what they asked and each change against their request, what it
 * was told against its assignment. No mark is read first: an older image's forget of their files
 * (v0.33.19's `eraseJobTrees`, SF24) and its delivery empty a job's text and leave none, and an
 * emptied text keeps nothing, while a text that still holds every piece's words loses none (PRG306).
 * The retention schedule runs it (`clearKeptWordsTheirTextLeft`). How many fields it cleared.
 */
export async function clearTaskWordsTheirTextLeft<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    /** Whose rows counsel's hold keeps as they are. */
    readonly heldUsers: readonly string[];
  }
) {
  const rows = await database
    .select({
      id: backgroundTasks.id,
      request: backgroundTasks.request,
      assignment: backgroundTasks.assignment,
      asked: backgroundTasks.asked,
      told: backgroundTasks.told,
      changes: backgroundTasks.changes,
    })
    .from(backgroundTasks)
    .where(
      and(
        gte(backgroundTasks.wordsCutAt, input.since),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(backgroundTasks.userId, [...input.heldUsers])
      )
    );
  let cleared = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A day's few rows, one after another. */
  for (const row of rows) {
    const set: TaskFieldsKept = {};
    if (!keptByText(row.asked, row.request)) set.asked = nothingKept();
    if (!keptByText(row.changes, row.request)) set.changes = nothingKept();
    if (!keptByText(row.told, row.assignment)) set.told = nothingKept();
    const fields = Object.keys(set).length;
    if (fields === 0) continue;
    await database
      .update(backgroundTasks)
      .set(set)
      .where(eq(backgroundTasks.id, row.id));
    cleared += fields;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return cleared;
}

/**
 * The other jobs the same turn started, by their labels: two asks in one message are two errands
 * (decision ER7), and each answers only its own.
 */
export async function siblingRootsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  task: Pick<TaskRow, "conversationId" | "originTurnKey" | "rootId">
) {
  if (task.originTurnKey === null) return [];
  return database
    .select({ id: backgroundTasks.id, label: backgroundTasks.label })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, task.conversationId),
        eq(backgroundTasks.originTurnKey, task.originTurnKey),
        sql`${backgroundTasks.id} = ${backgroundTasks.rootId}`,
        ne(backgroundTasks.rootId, task.rootId)
      )
    );
}
