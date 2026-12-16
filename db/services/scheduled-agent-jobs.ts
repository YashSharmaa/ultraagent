import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Interaction } from "eve/events";
import { z } from "zod";
import type { AccessScope } from "@shared/identity/access-scope";
import {
  computeNextRun,
  computeLatestRun,
  scheduleTimingSchema,
  type ScheduleTiming,
} from "@shared/schedules/timing";
import {
  scheduledRunOutcomeSchema,
  type ScheduledRunOutcome,
} from "@shared/schedules/outcome";
import {
  routineEveryMinutes,
  routineLeaseMs,
  routinesPerPerson,
} from "@core/orchestration/routine";
import {
  piecesOfKinds,
  piecesOfStored,
  samePieces,
  storedOf,
} from "@core/control-plane/registry/pieces";
import type {
  KeptWords,
  Piece,
  WrittenPiece,
} from "@core/control-plane/registry/pieces";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { piecesText } from "@core/orchestration/job-words";
import { db, scheduledAgentJobs, scheduledAgentRuns } from "@db";
import { appHostOf } from "@core/orchestration/app-host";
import { clearWordsOfEndedJobs } from "./retention";

// eve exports the Interaction type without a runtime guard; check the fields
// the answer route and report prompt read before trusting a stored request.
const storedInteractionSchema = z.looseObject({
  interactionId: z.string().min(1),
  request: z.looseObject({
    kind: z.string().min(1),
    options: z
      .array(z.looseObject({ id: z.string(), label: z.string() }))
      .optional(),
    prompt: z.string(),
  }),
});
const pendingInputRequestsSchema = z
  .array(
    z.custom<Interaction>(
      (value) => storedInteractionSchema.safeParse(value).success
    )
  )
  .min(1);

/**
 * Whether a waiting run asks for an approval, which only the person's own answer may give
 * (LPX7). What cannot be read counts as one.
 */
function asksApproval(
  requests: (typeof scheduledAgentRuns.$inferSelect)["pendingInputRequests"]
) {
  const read = pendingInputRequestsSchema.safeParse(requests);
  return (
    !read.success ||
    read.data.some(({ request }) => request.kind === "approval")
  );
}

const exhaustedRunOutcome = {
  kind: "blocked",
  summary: "The scheduled task could not complete after three attempts.",
  userActionNeeded: "Try the task again or update the schedule.",
} satisfies ScheduledRunOutcome;

/** The kinds a routine's task is in: their words, a model's, or an app's an app handed over. */
type RoutineKind = "person" | "model" | "outside";
const routineKinds: readonly RoutineKind[] = ["person", "model", "outside"];

/**
 * A routine's task, one piece (registry batch 7b, decision PRG238): their words or a model's framed
 * of their kind, an app's words as outside words, or a seed of ours with its values; never a string.
 */
export type RoutineTask = WrittenPiece<RoutineKind>;

/** A routine's task as its row keeps it, read back: a written piece, or a routine's from before. */
export type KeptRoutineTask = Piece<RoutineKind>;

export interface CreateScheduledAgentJob {
  readonly conversationChannel: (typeof scheduledAgentJobs.$inferSelect)["conversationChannel"];
  readonly market?: string | undefined;
  readonly conversationId: string;
  readonly missedRunPolicy: "catch_up" | "run_latest";
  /** Its task, one piece, which the row keeps by its piece and as plain text. */
  readonly prompt: RoutineTask;
  /** The view the row's plain text is worded from: the caller's own. */
  readonly prompts: RegistryView;
  /** What to say at the time, word for word, with no work behind it. */
  readonly say?: string | undefined;
  readonly replyAnchorMessageId?: string;
  /** They said this time themselves, which is what lets it break into the night. */
  readonly timeNamed?: boolean | undefined;
  /**
   * It only looks something up and reports back (RV-2): its runs hold read tools only. Set only
   * here, at creation, and only on a routine with a worker; a change can never set or clear it.
   */
  readonly onlyReads?: boolean | undefined;
  /**
   * Its words came from outside a turn of theirs: an app connected to our MCP server handed it over
   * (AGB-p3-4), and this is that app's host. Kept on the routine, never in what a run keeps, so every
   * run of it reads as one that has read something nobody here wrote (FC3) from its first step, its
   * words vouch for no host or address (AGP4), and its run is told they are the app's. It only ever
   * looks things up (RV-2).
   */
  readonly fromApp?: string | undefined;
  readonly timing: ScheduleTiming;
  /**
   * For a once-reminder: whether an active one already set says the same (W17). With it, one set
   * in this conversation within the last two hours, due within half an hour of this one and the
   * same by this test, is not set twice: `DuplicateReminderError` names it. Checked under a lock on
   * the conversation, so two calls in one step cannot both set it.
   */
  readonly notTwice?:
    | ((existing: {
        readonly prompt: string;
        readonly say: string | null;
      }) => boolean)
    | undefined;
}

/** How near in time, and how recently set, a once-reminder has to be to be the same one (W17). */
const twiceWithinMs = 30 * 60_000;
const twiceSetWithinMs = 2 * 60 * 60_000;

/** A once-reminder that says what one already set says, at nearly the same time (W17). */
export class DuplicateReminderError extends Error {
  readonly job: ReturnType<typeof parseJob>;
  constructor(job: ReturnType<typeof parseJob>) {
    super(
      "A reminder that says the same is already set for nearly the same time."
    );
    this.name = "DuplicateReminderError";
    this.job = job;
  }
}

export interface UpdateScheduledAgentJob {
  readonly timeNamed?: boolean | undefined;
  /** A new task, one piece, worded as plain text from `prompts` (PRG238). */
  readonly prompt?:
    | { readonly task: RoutineTask; readonly prompts: RegistryView }
    | undefined;
  /**
   * A plain reminder's new words, sent as written at its time (RMV6). Only a job that already has
   * words of its own takes them: a routine is run by a model, so it keeps its task and is refused.
   */
  readonly say?: string | undefined;
  readonly status?: "active" | "deleted" | "paused";
  readonly timing?: ScheduleTiming;
}

/**
 * A routine's task as its row keeps it, read back by its one piece (registry batch 7b, decision
 * PRG238): their words, a model's or an app's, each made again of the kind it was kept under, ours
 * as its seed piece, or a routine's prompt from before the cutover as legacy words. Undefined where
 * the row holds none, or more than one, which no writer writes.
 */
export function routineTaskOf(job: {
  readonly task: KeptWords;
}): KeptRoutineTask | undefined {
  const pieces = piecesOfKinds(piecesOfStored(job.task), routineKinds);
  return pieces?.length === 1 ? pieces[0] : undefined;
}

/** Whether a routine's row keeps this very task, piece for piece (an order's one next look). */
export function keepsTask(
  job: { readonly task: KeptWords },
  task: RoutineTask
) {
  return samePieces(job.task, storedOf([task]));
}

function parseJob<T extends typeof scheduledAgentJobs.$inferSelect>(job: T) {
  return { ...job, timing: scheduleTimingSchema.parse(job.timing) };
}

function parseRun<T extends typeof scheduledAgentRuns.$inferSelect>(run: T) {
  return {
    ...run,
    pendingInputRequests: run.pendingInputRequests
      ? pendingInputRequestsSchema.parse(run.pendingInputRequests)
      : null,
    outcome: run.outcome ? scheduledRunOutcomeSchema.parse(run.outcome) : null,
  };
}

/** A person already holds as many routines with a worker as anyone may (decision NL11). */
export class RoutineLimitError extends Error {
  constructor() {
    super(
      `They already have ${String(routinesPerPerson)} routines that run work on a schedule.`
    );
    this.name = "RoutineLimitError";
  }
}

/**
 * The timing a schedule is kept with. A routine with a worker runs no more often than every 15
 * minutes (NL11): faster is set at 15, and the caller says so. A reminder in its own words is not
 * a worker and keeps whatever they asked.
 */
function routineTiming(timing: ScheduleTiming, say: string | undefined) {
  if (say !== undefined || timing.kind !== "interval") return timing;
  return { ...timing, everyMinutes: routineEveryMinutes(timing.everyMinutes) };
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Throws `DuplicateReminderError` where an active once-reminder in this conversation, set in the
 * last two hours and due within half an hour of this one, says the same (W17). Under a lock on the
 * conversation, inside the caller's transaction, so two calls at once see each other.
 */
async function notSetTwice(
  transaction: Transaction,
  input: CreateScheduledAgentJob,
  nextRunAt: Date,
  now: Date
) {
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`reminders:${input.conversationChannel}:${input.conversationId}`}))`
  );
  const near = await transaction
    .select()
    .from(scheduledAgentJobs)
    .where(
      and(
        eq(scheduledAgentJobs.conversationChannel, input.conversationChannel),
        eq(scheduledAgentJobs.conversationId, input.conversationId),
        eq(scheduledAgentJobs.status, "active"),
        gte(
          scheduledAgentJobs.createdAt,
          new Date(now.getTime() - twiceSetWithinMs)
        ),
        gte(
          scheduledAgentJobs.nextRunAt,
          new Date(nextRunAt.getTime() - twiceWithinMs)
        ),
        lte(
          scheduledAgentJobs.nextRunAt,
          new Date(nextRunAt.getTime() + twiceWithinMs)
        )
      )
    );
  const same = near.find(
    (row) =>
      scheduleTimingSchema.safeParse(row.timing).data?.kind === "once" &&
      input.notTwice?.({ prompt: row.prompt, say: row.say }) === true
  );
  if (same) throw new DuplicateReminderError(parseJob(same));
}

/**
 * Throws `RoutineLimitError` when they already hold as many active routines with a worker as anyone
 * may. Counted under a lock on the person, inside the caller's transaction, so two at once cannot
 * both take the last place, on a create or on a resume (NL11; finding 140).
 */
async function holdRoutinePlace(transaction: Transaction, scope: AccessScope) {
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`routines:${scope.workspaceId}:${scope.userId}`}))`
  );
  const [held] = await transaction
    .select({ n: count() })
    .from(scheduledAgentJobs)
    .where(
      and(
        eq(scheduledAgentJobs.workspaceId, scope.workspaceId),
        eq(scheduledAgentJobs.createdByUserId, scope.userId),
        eq(scheduledAgentJobs.status, "active"),
        isNull(scheduledAgentJobs.say),
        ne(scheduledAgentJobs.conversationChannel, "eve")
      )
    );
  if ((held?.n ?? 0) >= routinesPerPerson) throw new RoutineLimitError();
}

/** A routine that runs a worker, which the cap counts: no words of its own, and not eve's. */
const runsAWorker = (job: {
  readonly say?: string | null | undefined;
  readonly conversationChannel: string;
}) =>
  (job.say === undefined || job.say === null) &&
  job.conversationChannel !== "eve";

export async function createScheduledAgentJob(
  scope: AccessScope,
  input: CreateScheduledAgentJob,
  now = new Date()
) {
  // An app's words are never said word for word as a reminder of theirs (AGB-p3-4).
  if (input.fromApp !== undefined && !runsAWorker(input)) {
    throw new Error("An app's errand runs a worker that only looks things up.");
  }
  const timing = routineTiming(input.timing, input.say);
  const nextRunAt = computeNextRun(timing, now);
  if (!nextRunAt) throw new Error("That schedule has no future occurrence.");
  const [job] = await db.transaction(async (transaction) => {
    if (runsAWorker(input)) await holdRoutinePlace(transaction, scope);
    if (input.notTwice !== undefined && timing.kind === "once") {
      await notSetTwice(transaction, input, nextRunAt, now);
    }
    return transaction
      .insert(scheduledAgentJobs)
      .values({
        createdAt: now,
        createdByUserId: scope.userId,
        conversationChannel: input.conversationChannel,
        market: input.market,
        conversationId: input.conversationId,
        missedRunPolicy: input.missedRunPolicy,
        nextRunAt,
        prompt: piecesText(input.prompts, [input.prompt]),
        task: storedOf([input.prompt]),
        say: input.say,
        replyAnchorMessageId: input.replyAnchorMessageId,
        status: "active",
        timeNamed: input.timeNamed ?? false,
        // Only `true` marks it, and only a routine with a worker has runs to hold (RV-2). An app's
        // errand only ever looks things up, whatever it was asked with (AGB-p3-4).
        onlyReads:
          (input.onlyReads === true || input.fromApp !== undefined) &&
          runsAWorker(input),
        fromApp: input.fromApp,
        timing,
        updatedAt: now,
        workspaceId: scope.workspaceId,
      })
      .returning();
  });
  if (!job) throw new Error("The schedule could not be created.");
  return parseJob(job);
}

/**
 * One routine of theirs and its newest run, as an app that handed it over reads it (AGB-p3-4):
 * statuses and whether it was stopped, never its words or what it found.
 */
export async function routineStateOf(scope: AccessScope, jobId: string) {
  const job = await db.query.scheduledAgentJobs.findFirst({
    where: and(
      eq(scheduledAgentJobs.id, jobId),
      eq(scheduledAgentJobs.workspaceId, scope.workspaceId),
      eq(scheduledAgentJobs.createdByUserId, scope.userId)
    ),
    columns: { status: true },
    with: {
      runs: {
        limit: 1,
        orderBy: desc(scheduledAgentRuns.scheduledFor),
        columns: {
          id: true,
          status: true,
          reportStatus: true,
          lastError: true,
        },
      },
    },
  });
  if (!job) return undefined;
  const [run] = job.runs;
  return {
    jobStatus: job.status,
    run:
      run === undefined
        ? undefined
        : {
            id: run.id,
            status: run.status,
            reportStatus: run.reportStatus,
            stopped: run.lastError === "Stopped by them.",
          },
  };
}

/** A routine of theirs ended at their app's word: it goes no more, and a run under way stops. */
export async function endRoutineJob(
  scope: AccessScope,
  jobId: string,
  now = new Date()
) {
  const job = await db.query.scheduledAgentJobs.findFirst({
    where: and(
      eq(scheduledAgentJobs.id, jobId),
      eq(scheduledAgentJobs.workspaceId, scope.workspaceId),
      eq(scheduledAgentJobs.createdByUserId, scope.userId)
    ),
    columns: { conversationChannel: true, conversationId: true },
  });
  if (!job) return false;
  const state = await routineStateOf(scope, jobId);
  // A run still queued has no worker to see its lease go, so it is stopped here first.
  if (state?.run?.status === "queued") {
    await stopScheduledRun(state.run.id, now);
  }
  await updateScheduledAgentJob(scope, job, jobId, { status: "deleted" }, now);
  return true;
}

export async function listScheduledAgentJobs(
  scope: AccessScope,
  conversation: Pick<
    CreateScheduledAgentJob,
    "conversationChannel" | "conversationId"
  >
) {
  const jobs = await db.query.scheduledAgentJobs.findMany({
    orderBy: asc(scheduledAgentJobs.nextRunAt),
    where: and(
      eq(scheduledAgentJobs.workspaceId, scope.workspaceId),
      eq(scheduledAgentJobs.createdByUserId, scope.userId),
      eq(
        scheduledAgentJobs.conversationChannel,
        conversation.conversationChannel
      ),
      eq(scheduledAgentJobs.conversationId, conversation.conversationId),
      sql`${scheduledAgentJobs.status} <> 'deleted'`
    ),
    with: {
      runs: {
        limit: 1,
        orderBy: desc(scheduledAgentRuns.scheduledFor),
      },
    },
  });
  return jobs.map(({ runs, ...job }) => {
    const parsed = parseJob(job);
    parsed.lastError = runs[0]?.lastError ?? parsed.lastError;
    return Object.assign(parsed, {
      latestRun: runs[0] ? parseRun(runs[0]) : null,
    });
  });
}

/**
 * Where one of their jobs sends what it says, read before a change to it is judged (KAK1): a plain
 * reminder's own words (`say`) and a routine that only reads come back to them alone, with the
 * instructions it runs now as plain text (`prompt`), which new instructions are read beside (RTW1).
 * Undefined where it is not theirs, in this conversation, or is gone.
 */
export async function scheduledJobReach(
  scope: AccessScope,
  conversation: Pick<
    CreateScheduledAgentJob,
    "conversationChannel" | "conversationId"
  >,
  id: string
) {
  const [job] = await db
    .select({
      say: scheduledAgentJobs.say,
      onlyReads: scheduledAgentJobs.onlyReads,
      prompt: scheduledAgentJobs.prompt,
    })
    .from(scheduledAgentJobs)
    .where(
      and(
        eq(scheduledAgentJobs.id, id),
        eq(scheduledAgentJobs.workspaceId, scope.workspaceId),
        eq(scheduledAgentJobs.createdByUserId, scope.userId),
        eq(
          scheduledAgentJobs.conversationChannel,
          conversation.conversationChannel
        ),
        eq(scheduledAgentJobs.conversationId, conversation.conversationId),
        sql`${scheduledAgentJobs.status} <> 'deleted'`
      )
    )
    .limit(1);
  return job;
}

export async function updateScheduledAgentJob(
  scope: AccessScope,
  conversation: Pick<
    CreateScheduledAgentJob,
    "conversationChannel" | "conversationId"
  >,
  id: string,
  patch: UpdateScheduledAgentJob,
  now = new Date()
) {
  const current = await db.query.scheduledAgentJobs.findFirst({
    where: and(
      eq(scheduledAgentJobs.id, id),
      eq(scheduledAgentJobs.workspaceId, scope.workspaceId),
      eq(scheduledAgentJobs.createdByUserId, scope.userId),
      eq(
        scheduledAgentJobs.conversationChannel,
        conversation.conversationChannel
      ),
      eq(scheduledAgentJobs.conversationId, conversation.conversationId),
      sql`${scheduledAgentJobs.status} <> 'deleted'`
    ),
  });
  if (!current) return undefined;
  if (patch.say !== undefined && current.say === null) {
    throw new Error(
      "That one is a routine with no words of its own: change its instructions (prompt), not say."
    );
  }
  const timing = routineTiming(
    patch.timing ?? scheduleTimingSchema.parse(current.timing),
    current.say ?? undefined
  );
  const status = patch.status ?? current.status;
  const shouldRecompute =
    patch.timing !== undefined ||
    (patch.status === "active" && current.status !== "active");
  const nextRunAt =
    status !== "active"
      ? null
      : shouldRecompute
        ? computeNextRun(timing, now)
        : current.nextRunAt;
  if (status === "active" && !nextRunAt) {
    throw new Error("That schedule has no future occurrence.");
  }
  // A paused routine comes back only into a free place, counted as a new one is (finding 140).
  const resumesARoutine =
    status === "active" && current.status !== "active" && runsAWorker(current);
  const { prompt, ...rest } = patch;
  const words =
    prompt === undefined
      ? undefined
      : {
          prompt: piecesText(prompt.prompts, [prompt.task]),
          task: storedOf([prompt.task]),
        };
  const [job] = await db.transaction(async (transaction) => {
    if (resumesARoutine) await holdRoutinePlace(transaction, scope);
    return transaction
      .update(scheduledAgentJobs)
      .set({
        ...rest,
        ...words,
        nextRunAt,
        revision: sql`${scheduledAgentJobs.revision} + 1`,
        timing,
        updatedAt: now,
      })
      .where(eq(scheduledAgentJobs.id, current.id))
      .returning();
  });
  // Stopped or paused in words: a run under way stops too, at its worker's next step, since its
  // lease goes (decision NL11). It used to run on to the end and report.
  if (status === "deleted" || status === "paused") {
    const underWay = await db
      .select({ id: scheduledAgentRuns.id })
      .from(scheduledAgentRuns)
      .where(
        and(
          eq(scheduledAgentRuns.jobId, current.id),
          inArray(scheduledAgentRuns.status, ["running", "waiting_for_input"])
        )
      );
    for (const run of underWay) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One schedule's runs, each guarded.
      await stopScheduledRun(run.id, now);
    }
  }
  // Cancelled, so what was waiting to go will not, and what it would have said has no more use.
  if (status === "deleted") {
    await db
      .update(scheduledAgentRuns)
      .set({
        leaseExpiresAt: null,
        leaseToken: null,
        outcome: {
          kind: "nothing_to_report",
          reason: "Cancelled before it went.",
        },
        reportStatus: "not_needed",
        retryAt: null,
        status: "completed",
        updatedAt: now,
      })
      .where(
        and(
          eq(scheduledAgentRuns.jobId, current.id),
          eq(scheduledAgentRuns.status, "queued")
        )
      );
    await clearWordsOfEndedJobs(db, current.id);
  }
  return job ? parseJob(job) : undefined;
}

export async function materializeDueScheduledAgentRuns(options: {
  readonly limit: number;
  readonly now: Date;
}) {
  return db.transaction(async (transaction) => {
    const due = await transaction
      .select()
      .from(scheduledAgentJobs)
      .where(
        and(
          eq(scheduledAgentJobs.status, "active"),
          lte(scheduledAgentJobs.nextRunAt, options.now)
        )
      )
      .orderBy(asc(scheduledAgentJobs.nextRunAt))
      .limit(options.limit)
      .for("update", { skipLocked: true });
    const createdRunIds = await Promise.all(
      due.map(async (job) => {
        if (!job.nextRunAt) return undefined;
        const timing = scheduleTimingSchema.parse(job.timing);
        const scheduledFor =
          job.missedRunPolicy === "catch_up"
            ? job.nextRunAt
            : (computeLatestRun(timing, options.now) ?? job.nextRunAt);
        const next = computeNextRun(timing, scheduledFor);
        const [run] = await transaction
          .insert(scheduledAgentRuns)
          .values({
            createdAt: options.now,
            jobId: job.id,
            scheduledFor,
            updatedAt: options.now,
          })
          .onConflictDoNothing({
            target: [scheduledAgentRuns.jobId, scheduledAgentRuns.scheduledFor],
          })
          .returning({ id: scheduledAgentRuns.id });
        await transaction
          .update(scheduledAgentJobs)
          .set({
            lastRunAt: scheduledFor,
            nextRunAt: next,
            status: next ? "active" : "completed",
            updatedAt: options.now,
          })
          .where(eq(scheduledAgentJobs.id, job.id));
        return run?.id;
      })
    );
    return createdRunIds.filter((id) => id !== undefined);
  });
}

export async function claimReadyScheduledAgentRuns(options: {
  readonly leaseForMs: number;
  readonly limit: number;
  readonly now: Date;
}) {
  return db.transaction(async (transaction) => {
    const ready = await transaction
      .select({ job: scheduledAgentJobs, run: scheduledAgentRuns })
      .from(scheduledAgentRuns)
      .innerJoin(
        scheduledAgentJobs,
        eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
      )
      .where(
        and(
          // Cancelled or paused while waiting for its time, and it does not go. One that has had
          // all its tries has nothing left to send, and is only marked as what it is.
          or(
            notInArray(scheduledAgentJobs.status, ["deleted", "paused"]),
            gte(scheduledAgentRuns.attempts, 3)
          ),
          // A run whose lease ran out is taken back whether or not it had a session: a routine's
          // worker is held to its steps and its deadline, so one still holding a lease past them
          // has died, and the next try starts its session over (decision NL11).
          or(
            eq(scheduledAgentRuns.status, "queued"),
            and(
              eq(scheduledAgentRuns.status, "running"),
              lte(scheduledAgentRuns.leaseExpiresAt, options.now)
            )
          ),
          or(
            isNull(scheduledAgentRuns.retryAt),
            lte(scheduledAgentRuns.retryAt, options.now)
          )
        )
      )
      .orderBy(asc(scheduledAgentRuns.scheduledFor))
      .limit(options.limit)
      .for("update", { of: scheduledAgentRuns, skipLocked: true });
    if (ready.length === 0) return [];
    const exhausted = ready.filter(({ run }) => run.attempts >= 3);
    if (exhausted.length > 0) {
      await transaction
        .update(scheduledAgentRuns)
        .set({
          lastError: "Scheduled worker dispatch did not complete.",
          leaseExpiresAt: null,
          leaseToken: null,
          outcome: exhaustedRunOutcome,
          reportSequence: sql`${scheduledAgentRuns.reportSequence} + 1`,
          reportStatus: "pending",
          retryAt: null,
          status: "dead_letter",
          updatedAt: options.now,
        })
        .where(
          inArray(
            scheduledAgentRuns.id,
            exhausted.map(({ run }) => run.id)
          )
        );
    }
    const claimable = ready.filter(({ run }) => run.attempts < 3);
    if (claimable.length === 0) return [];
    const leaseToken = randomUUID();
    const leaseExpiresAt = new Date(options.now.getTime() + options.leaseForMs);
    const ids = claimable.map(({ run }) => run.id);
    await transaction
      .update(scheduledAgentRuns)
      .set({
        attempts: sql`${scheduledAgentRuns.attempts} + 1`,
        deferredCompletionTurnId: null,
        leaseExpiresAt,
        leaseToken,
        retryAt: null,
        startedAt: null,
        // Each try is held to its own steps (NL11).
        stepsUsed: 0,
        status: "running",
        updatedAt: options.now,
      })
      .where(inArray(scheduledAgentRuns.id, ids));
    return claimable.map(({ job, run }) => ({
      job: parseJob(job),
      run: parseRun({
        ...run,
        attempts: run.attempts + 1,
        leaseExpiresAt,
        leaseToken,
        retryAt: null,
        startedAt: null,
        status: "running",
      }),
    }));
  });
}

/**
 * Not yet: quiet hours, a cap or a pause says when to ask again. It was never tried, so it does
 * not count as an attempt, and the lease goes so nothing thinks it is running.
 */
/** What its job says right now, because a person can cancel or pause one between two ticks. */
export async function scheduledJobStatus(jobId: string) {
  const [row] = await db
    .select({ status: scheduledAgentJobs.status })
    .from(scheduledAgentJobs)
    .where(eq(scheduledAgentJobs.id, jobId))
    .limit(1);
  return row?.status;
}

export async function holdScheduledRun(
  runId: string,
  leaseToken: string,
  until: Date,
  now = new Date()
) {
  await db
    .update(scheduledAgentRuns)
    .set({
      attempts: sql`greatest(${scheduledAgentRuns.attempts} - 1, 0)`,
      leaseExpiresAt: null,
      leaseToken: null,
      retryAt: until,
      status: "queued",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    );
}

/** A task of theirs on this conversation that is waiting on an answer they have been asked. */
export async function waitingRunOfConversation(
  conversationChannel: string,
  conversationId: string
) {
  const [row] = await db
    .select({
      id: scheduledAgentRuns.id,
      pending: scheduledAgentRuns.pendingInputRequests,
    })
    .from(scheduledAgentRuns)
    .innerJoin(
      scheduledAgentJobs,
      eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
    )
    .where(
      and(
        eq(
          sql`${scheduledAgentJobs.conversationChannel}::text`,
          conversationChannel
        ),
        eq(scheduledAgentJobs.conversationId, conversationId),
        eq(scheduledAgentRuns.status, "waiting_for_input"),
        eq(scheduledAgentRuns.reportStatus, "delivered")
      )
    )
    .orderBy(desc(scheduledAgentRuns.updatedAt))
    .limit(1);
  const question = row?.pending?.[0]?.request.prompt;
  return row && question ? { runId: row.id, question } : undefined;
}

export async function setScheduledRunSession(
  runId: string,
  leaseToken: string,
  workerSessionId: string
) {
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({ workerSessionId, updatedAt: new Date() })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning({ id: scheduledAgentRuns.id });
  if (run) return true;
  const current = await db.query.scheduledAgentRuns.findFirst({
    columns: { workerSessionId: true },
    where: eq(scheduledAgentRuns.id, runId),
  });
  return current?.workerSessionId === workerSessionId;
}

export async function markScheduledAgentRunStarted(
  runId: string,
  leaseToken: string,
  workerSessionId: string,
  leaseForMs: number,
  now = new Date()
) {
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      leaseExpiresAt: new Date(now.getTime() + leaseForMs),
      startedAt: sql`coalesce(${scheduledAgentRuns.startedAt}, ${now})`,
      updatedAt: now,
      workerSessionId,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning({ id: scheduledAgentRuns.id });
  return run !== undefined;
}

export async function waitForScheduledAgentRunInput(
  runId: string,
  leaseToken: string,
  pendingInputRequests: readonly Interaction[],
  now = new Date()
) {
  const parsedRequests = pendingInputRequestsSchema.parse(pendingInputRequests);
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      pendingInputRequests: parsedRequests,
      leaseExpiresAt: null,
      reportSequence: sql`${scheduledAgentRuns.reportSequence} + 1`,
      reportStatus: "pending",
      status: "waiting_for_input",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning();
  return run ? parseRun(run) : undefined;
}

export async function getScheduledAgentRunInput(
  scope: AccessScope,
  conversation: Pick<
    CreateScheduledAgentJob,
    "conversationChannel" | "conversationId"
  >,
  runId: string
) {
  const pending = await db.query.scheduledAgentRuns.findFirst({
    where: and(
      eq(scheduledAgentRuns.id, runId),
      eq(scheduledAgentRuns.status, "waiting_for_input"),
      eq(scheduledAgentRuns.reportStatus, "delivered")
    ),
    with: { job: true },
  });
  if (
    !pending ||
    pending.job.workspaceId !== scope.workspaceId ||
    pending.job.createdByUserId !== scope.userId ||
    pending.job.conversationChannel !== conversation.conversationChannel ||
    pending.job.conversationId !== conversation.conversationId ||
    !pending.leaseToken ||
    !pending.pendingInputRequests ||
    !pending.workerSessionId
  ) {
    return undefined;
  }
  return {
    leaseToken: pending.leaseToken,
    runId: pending.id,
    asksApproval: asksApproval(pending.pendingInputRequests),
  };
}

export async function getScheduledAgentRunInputForReport(
  runId: string,
  reportLeaseToken: string
) {
  const pending = await db.query.scheduledAgentRuns.findFirst({
    where: and(
      eq(scheduledAgentRuns.id, runId),
      eq(scheduledAgentRuns.status, "waiting_for_input"),
      eq(scheduledAgentRuns.reportStatus, "queued"),
      eq(scheduledAgentRuns.reportLeaseToken, reportLeaseToken)
    ),
  });
  if (
    !pending?.leaseToken ||
    !pending.pendingInputRequests ||
    !pending.workerSessionId
  ) {
    return undefined;
  }
  return {
    leaseToken: pending.leaseToken,
    runId: pending.id,
    asksApproval: asksApproval(pending.pendingInputRequests),
  };
}

export async function claimScheduledAgentRunInput(
  runId: string,
  leaseToken: string,
  now = new Date()
) {
  const [claimed] = await db
    .update(scheduledAgentRuns)
    .set({
      leaseExpiresAt: new Date(now.getTime() + routineLeaseMs),
      // Time spent waiting on them is not time it used up (NL11), as for a job.
      startedAt: now,
      status: "running",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "waiting_for_input"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning();
  if (!claimed?.pendingInputRequests || !claimed.workerSessionId) {
    return undefined;
  }
  const claimedWithJob = await db.query.scheduledAgentRuns.findFirst({
    where: eq(scheduledAgentRuns.id, claimed.id),
    with: { job: true },
  });
  if (!claimedWithJob) return undefined;
  const { job, ...run } = claimedWithJob;
  return { job: parseJob(job), run: parseRun(run) };
}

export async function restoreScheduledAgentRunInput(
  runId: string,
  leaseToken: string,
  errorMessage: string,
  now = new Date()
) {
  await db
    .update(scheduledAgentRuns)
    .set({
      deferredCompletionTurnId: null,
      lastError: errorMessage.slice(0, 2_000),
      leaseExpiresAt: null,
      status: "waiting_for_input",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    );
}

export async function finishScheduledAgentRunInput(
  runId: string,
  leaseToken: string,
  now = new Date()
) {
  await db
    .update(scheduledAgentRuns)
    .set({
      deferredCompletionTurnId: null,
      pendingInputRequests: null,
      lastError: null,
      reportLeaseExpiresAt: null,
      reportLeaseToken: null,
      reportStatus: "not_ready",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    );
}

export async function completeScheduledAgentRun(
  runId: string,
  leaseToken: string,
  outcome: ScheduledRunOutcome,
  completedAt = new Date()
) {
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      completedAt,
      deferredCompletionTurnId: null,
      pendingInputRequests: null,
      lastError: null,
      leaseExpiresAt: null,
      leaseToken: null,
      outcome,
      reportSequence:
        outcome.kind === "nothing_to_report"
          ? scheduledAgentRuns.reportSequence
          : sql`${scheduledAgentRuns.reportSequence} + 1`,
      reportStatus:
        outcome.kind === "nothing_to_report" ? "not_needed" : "pending",
      status: "completed",
      updatedAt: completedAt,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning();
  if (run) await clearWordsOfEndedJobs(db, run.jobId);
  return run ? { run: parseRun(run) } : undefined;
}

export async function releaseScheduledAgentRun(
  runId: string,
  leaseToken: string,
  errorMessage: string,
  now = new Date()
) {
  const run = await db.query.scheduledAgentRuns.findFirst({
    where: and(
      eq(scheduledAgentRuns.id, runId),
      eq(scheduledAgentRuns.leaseToken, leaseToken)
    ),
  });
  if (!run) return undefined;
  const dead = run.attempts >= 3;
  const [released] = await db
    .update(scheduledAgentRuns)
    .set({
      deferredCompletionTurnId: null,
      lastError: errorMessage.slice(0, 2_000),
      leaseExpiresAt: null,
      leaseToken: null,
      outcome: dead ? exhaustedRunOutcome : run.outcome,
      reportSequence: dead
        ? sql`${scheduledAgentRuns.reportSequence} + 1`
        : scheduledAgentRuns.reportSequence,
      reportStatus: dead ? "pending" : run.reportStatus,
      retryAt: dead ? null : new Date(now.getTime() + 5 * 60_000),
      status: dead ? "dead_letter" : "queued",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, run.id),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning({ status: scheduledAgentRuns.status });
  return released?.status;
}

export async function claimScheduledReport(runId: string, now = new Date()) {
  const reportLeaseToken = randomUUID();
  const [claimed] = await db
    .update(scheduledAgentRuns)
    .set({
      reportLeaseExpiresAt: new Date(now.getTime() + 5 * 60_000),
      reportLeaseToken,
      reportStatus: "queued",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        inArray(scheduledAgentRuns.status, [
          "completed",
          "dead_letter",
          "waiting_for_input",
        ]),
        eq(scheduledAgentRuns.reportStatus, "pending")
      )
    )
    .returning();
  if (!claimed) return undefined;
  const claimedWithJob = await db.query.scheduledAgentRuns.findFirst({
    where: eq(scheduledAgentRuns.id, claimed.id),
    with: { job: true },
  });
  if (!claimedWithJob) return undefined;
  const { job, ...run } = claimedWithJob;
  return { job: parseJob(job), run: parseRun(run) };
}

export async function listRecoverableScheduledReports(
  now = new Date(),
  limit = 25
) {
  return db.transaction(async (transaction) => {
    const reports = await transaction
      .select({
        conversationChannel: scheduledAgentJobs.conversationChannel,
        run: scheduledAgentRuns,
      })
      .from(scheduledAgentRuns)
      .innerJoin(
        scheduledAgentJobs,
        eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
      )
      .where(
        and(
          inArray(scheduledAgentRuns.status, [
            "completed",
            "dead_letter",
            "waiting_for_input",
          ]),
          or(
            eq(scheduledAgentRuns.reportStatus, "pending"),
            and(
              eq(scheduledAgentRuns.reportStatus, "queued"),
              lte(scheduledAgentRuns.reportLeaseExpiresAt, now)
            )
          )
        )
      )
      .orderBy(asc(scheduledAgentRuns.updatedAt))
      .limit(limit)
      .for("update", { of: scheduledAgentRuns, skipLocked: true });
    const stale = reports
      .map(({ run }) => run)
      .filter((run) => run.reportStatus === "queued");
    if (stale.length > 0) {
      await transaction
        .update(scheduledAgentRuns)
        .set({
          reportLeaseExpiresAt: null,
          reportLeaseToken: null,
          reportStatus: "pending",
          updatedAt: now,
        })
        .where(
          and(
            inArray(
              scheduledAgentRuns.id,
              stale.map((run) => run.id)
            ),
            eq(scheduledAgentRuns.reportStatus, "queued"),
            lte(scheduledAgentRuns.reportLeaseExpiresAt, now)
          )
        );
    }
    return reports.map(({ conversationChannel, run }) => ({
      conversationChannel,
      runId: run.id,
    }));
  });
}

export async function releaseScheduledReport(
  runId: string,
  leaseToken: string,
  errorMessage: string
) {
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      lastError: errorMessage.slice(0, 2_000),
      reportLeaseExpiresAt: null,
      reportLeaseToken: null,
      reportStatus: "pending",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.reportLeaseToken, leaseToken)
      )
    )
    .returning({ id: scheduledAgentRuns.id });
  return run !== undefined;
}

export async function finalizeScheduledReport(
  runId: string,
  leaseToken: string,
  reportStatus: "delivered" | "suppressed"
) {
  const reportableRunStatus =
    reportStatus === "suppressed"
      ? inArray(scheduledAgentRuns.status, ["completed", "dead_letter"])
      : inArray(scheduledAgentRuns.status, [
          "completed",
          "dead_letter",
          "waiting_for_input",
        ]);
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      reportLeaseExpiresAt: null,
      reportLeaseToken: null,
      reportStatus,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.reportLeaseToken, leaseToken),
        eq(scheduledAgentRuns.reportStatus, "queued"),
        reportableRunStatus
      )
    )
    .returning({ id: scheduledAgentRuns.id, jobId: scheduledAgentRuns.jobId });
  if (run) await clearWordsOfEndedJobs(db, run.jobId);
  return run !== undefined;
}

// Routines (decisions NL10 and NL11) ----------------------------------------------------------------

/**
 * One more model call by a run's worker, counted under its lease. Nothing back: not its run now.
 * With it, whether its schedule only looks things up (RV-2), read in the same statement: `true`
 * only where the schedule says so, so a schedule that cannot be found reads as `false` and the run,
 * which then has no schedule to belong to, is held by the decision layer (`routineReadsOnly`).
 */
export async function beginScheduledRunStep(
  runId: string,
  leaseToken: string,
  now = new Date()
) {
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      stepsUsed: sql`${scheduledAgentRuns.stepsUsed} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        eq(scheduledAgentRuns.status, "running"),
        eq(scheduledAgentRuns.leaseToken, leaseToken)
      )
    )
    .returning({
      stepsUsed: scheduledAgentRuns.stepsUsed,
      startedAt: scheduledAgentRuns.startedAt,
      createdAt: scheduledAgentRuns.createdAt,
      onlyReads: sql<boolean>`coalesce((select ${scheduledAgentJobs.onlyReads} from ${scheduledAgentJobs} where ${scheduledAgentJobs.id} = ${scheduledAgentRuns.jobId}), false)`,
      // The conversation the door writes this run's messages under (PRG250, PRG261): the
      // routine's own chat, or none on the framework's own channel, whose id is its session's.
      ledgerConversation: sql<
        string | null
      >`(select case when ${scheduledAgentJobs.conversationChannel} = 'eve' then null else ${scheduledAgentJobs.conversationId} end from ${scheduledAgentJobs} where ${scheduledAgentJobs.id} = ${scheduledAgentRuns.jobId})`,
    });
  return run;
}

/** The schedule a run belongs to, as its worker's hooks need it. */
export async function jobOfRun(runId: string) {
  const run = await db.query.scheduledAgentRuns.findFirst({
    where: eq(scheduledAgentRuns.id, runId),
    with: { job: true },
  });
  return run ? parseJob(run.job) : undefined;
}

/**
 * The host an app's errand's own client record names, as the store keeps it on the job, and only
 * where it is a host (`appHostOf`): a read of the store for the trusted slot of a run's task line
 * (the registry release's fix, decision PRG214), so whatever the job's id, nothing but a host as
 * its row holds it comes out, never a word of code's own. Undefined for a job with no app, one
 * whose record names no host, or none.
 */
export async function appErrandHostOf(jobId: string) {
  const [row] = await db
    .select({ fromApp: scheduledAgentJobs.fromApp })
    .from(scheduledAgentJobs)
    .where(eq(scheduledAgentJobs.id, jobId))
    .limit(1);
  return row?.fromApp ? appHostOf(row.fromApp) : undefined;
}

/**
 * Routine runs under way in a conversation, newest first, for "status" and "cancel that": a run
 * with a worker, dispatched and not yet done or waiting on them.
 */
export async function runningRoutinesOf(
  conversationChannel: string,
  conversationId: string
) {
  return db
    .select({
      runId: scheduledAgentRuns.id,
      jobId: scheduledAgentJobs.id,
      prompt: scheduledAgentJobs.prompt,
      startedAt: scheduledAgentRuns.startedAt,
      status: scheduledAgentRuns.status,
    })
    .from(scheduledAgentRuns)
    .innerJoin(
      scheduledAgentJobs,
      eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
    )
    .where(
      and(
        eq(
          sql`${scheduledAgentJobs.conversationChannel}::text`,
          conversationChannel
        ),
        eq(scheduledAgentJobs.conversationId, conversationId),
        isNull(scheduledAgentJobs.say),
        inArray(scheduledAgentRuns.status, ["running", "waiting_for_input"])
      )
    )
    .orderBy(desc(scheduledAgentRuns.updatedAt));
}

/**
 * A run they stopped in words: it ends here with nothing to say, its lease goes so its worker stops
 * at its next step, and the schedule itself stays for its next time (NL11).
 */
export async function stopScheduledRun(runId: string, now = new Date()) {
  const [run] = await db
    .update(scheduledAgentRuns)
    .set({
      completedAt: now,
      lastError: "Stopped by them.",
      leaseExpiresAt: null,
      leaseToken: null,
      outcome: { kind: "nothing_to_report", reason: "Stopped by them." },
      pendingInputRequests: null,
      reportStatus: "not_needed",
      retryAt: null,
      status: "completed",
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledAgentRuns.id, runId),
        inArray(scheduledAgentRuns.status, [
          "queued",
          "running",
          "waiting_for_input",
        ])
      )
    )
    .returning({
      id: scheduledAgentRuns.id,
      jobId: scheduledAgentRuns.jobId,
      workerSessionId: scheduledAgentRuns.workerSessionId,
    });
  if (run) await clearWordsOfEndedJobs(db, run.jobId);
  return run;
}

/**
 * Reminders in their own words that came due while the deployment was down (decision NL1). Each
 * is taken here, once, under a lock, and said in the one offline line instead of on its own, so
 * no reminder is sent twice and none is lost. What comes back carries the words to say, which
 * stay only on that line until it goes.
 */
export async function foldMissedReminders(options: {
  readonly from: Date;
  readonly to: Date;
  readonly now: Date;
  readonly limit: number;
}) {
  const folded = await db.transaction(async (transaction) => {
    const due = await transaction
      .select({ job: scheduledAgentJobs, run: scheduledAgentRuns })
      .from(scheduledAgentRuns)
      .innerJoin(
        scheduledAgentJobs,
        eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
      )
      .where(
        and(
          eq(scheduledAgentRuns.status, "queued"),
          isNotNull(scheduledAgentJobs.say),
          ne(scheduledAgentJobs.conversationChannel, "eve"),
          notInArray(scheduledAgentJobs.status, ["deleted", "paused"]),
          gte(scheduledAgentRuns.scheduledFor, options.from),
          lte(scheduledAgentRuns.scheduledFor, options.to)
        )
      )
      .orderBy(asc(scheduledAgentRuns.scheduledFor))
      .limit(options.limit)
      .for("update", { of: scheduledAgentRuns, skipLocked: true });
    if (due.length === 0) return [];
    await transaction
      .update(scheduledAgentRuns)
      .set({
        completedAt: options.now,
        leaseExpiresAt: null,
        leaseToken: null,
        outcome: {
          kind: "nothing_to_report",
          reason: "Said in the offline line.",
        },
        reportStatus: "not_needed",
        retryAt: null,
        status: "completed",
        updatedAt: options.now,
      })
      .where(
        inArray(
          scheduledAgentRuns.id,
          due.map(({ run }) => run.id)
        )
      );
    return due.map(({ job, run }) => {
      const timing = scheduleTimingSchema.parse(job.timing);
      return {
        jobId: job.id,
        conversationId: job.conversationId,
        at: run.scheduledFor,
        say: job.say ?? "",
        timeNamed: job.timeNamed && timing.kind !== "interval",
      };
    });
  });
  // A one-off reminder has ended now, and its words go from its own row as they always would.
  for (const jobId of new Set(folded.map((item) => item.jobId))) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A few rows, each its own guarded update.
    await clearWordsOfEndedJobs(db, jobId);
  }
  return folded;
}

/** Routine runs a worker was on when the deployment went down, for the offline line. */
export async function routinesUnderWayAt(at: Date) {
  return db
    .select({
      jobId: scheduledAgentJobs.id,
      conversationId: scheduledAgentJobs.conversationId,
    })
    .from(scheduledAgentRuns)
    .innerJoin(
      scheduledAgentJobs,
      eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
    )
    .where(
      and(
        eq(scheduledAgentRuns.status, "running"),
        isNull(scheduledAgentJobs.say),
        ne(scheduledAgentJobs.conversationChannel, "eve"),
        lte(scheduledAgentRuns.createdAt, at)
      )
    );
}

/** The words a routine's line names it by: the start of what they asked it to do. */
export async function routineLabels(jobIds: readonly string[]) {
  if (jobIds.length === 0) return [];
  const rows = await db
    .select({ prompt: scheduledAgentJobs.prompt })
    .from(scheduledAgentJobs)
    .where(
      and(
        inArray(scheduledAgentJobs.id, [...jobIds]),
        eq(scheduledAgentJobs.status, "active")
      )
    );
  return rows.flatMap(({ prompt }) =>
    prompt.trim() === "" ? [] : [prompt.trim()]
  );
}

/**
 * Reminders in their own words due before this moment, for a timer at each one's exact time
 * (GAP-30, decision NL12). Only what is still to go.
 */
export async function listRemindersDueBefore(before: Date) {
  return db
    .select({
      id: scheduledAgentJobs.id,
      nextRunAt: scheduledAgentJobs.nextRunAt,
    })
    .from(scheduledAgentJobs)
    .where(
      and(
        eq(scheduledAgentJobs.status, "active"),
        isNotNull(scheduledAgentJobs.say),
        ne(scheduledAgentJobs.conversationChannel, "eve"),
        lte(scheduledAgentJobs.nextRunAt, before)
      )
    )
    .orderBy(asc(scheduledAgentJobs.nextRunAt))
    .limit(200);
}
