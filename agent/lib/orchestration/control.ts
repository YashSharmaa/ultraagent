/**
 * Starting and stopping workers. A session can only be reached through a channel, which takes a
 * handle a route, a schedule or a tool holds. A hook holds none, so what it needs done goes through
 * this server's own tick, and the sweep does the same within a minute if even that fails.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ScheduleToFn } from "eve/schedules";
import { SessionNotActiveError } from "eve/sessions";
import taskRunChannel from "@agent/channels/task-run";
import { postScheduledRunRoute } from "@agent/lib/schedules/request";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { joinRegistered } from "@core/control-plane/registry/join";
import {
  slotFromClock,
  slotFromControlPlane,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { HandoffSummary } from "@core/browser/handoff";
import type { PieceWords } from "@core/control-plane/registry/pieces";
import {
  askedWords,
  changeWords,
  toldWords,
} from "@core/orchestration/job-words";
import type { ChangePiece } from "@core/orchestration/job-words";
import { taskKindSchema, workerKinds } from "@core/orchestration/kinds";
import { budgetPlanLine, callsBudgetHolds } from "@core/orchestration/limits";
import {
  browserProgressOf,
  heldEvidenceNote,
  resumeNote,
} from "@core/orchestration/recovery";
import { PortError } from "@core/ports/common";
import type { RegisteredText } from "@core/ports/registered-text";
import { db } from "@db";
import {
  browserSessionsOfTask,
  forgetTaskBrowserSession,
} from "@db/services/browsers";
import {
  claimTask,
  evidenceOfTask,
  listQueuedTasks,
  markSessionRetired,
  readTask,
  setTaskSession,
  taskWordsOf,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import { standingNeedsOf } from "@core/memory/needs";
import type { StandingNeedLine } from "@core/memory/needs";
import { memoryEntries, memoryToday } from "@core/rights/memory";
import { keptFactsOf } from "@core/orchestration/kept-facts";
import { plannedJob } from "./kept";
import { nowLine, roughDate } from "@core/turn/timezone/clock";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { heldThroughTakeOver } from "../live/watch";
import { promptsFor } from "../registry/call";
import { leftoverTurn, sendThrough, workerTurn } from "../registry/eve-words";
import type { AnswerWords } from "../registry/eve-words";
import { logFailure, withTrace } from "../messaging/trace";
import { pageZoneOf } from "../pages/zone";
import { taskWorkerAuth } from "./identity";
import { noteTaskStarted } from "./terminal";
import { siblingsNoteOf } from "../errands/siblings";
import { accountsOf } from "@core/work/providers";
import { briefOf } from "@core/orchestration/brief";
import { lapsedAccountsOf, providersOf } from "../work/providers";
import { briefWordsOf } from "@db/services/tasks";
import { countryNameOf } from "@core/turn/place";

/**
 * What a worker is told of the person beyond its job, as it starts (SXS2-P1-5): their "Now" on
 * their own clock, as a turn's note gives it, and their standing needs as data, by the tag each was
 * saved with. On the acceptance run (58) a worker read "tomorrow" off the server's clock, a day out,
 * and a restaurant job never heard of the diet kept for them. Each part that cannot be read is left
 * out, and the worker is told as before. Every word is a seed's, from the worker's own view, their
 * clock as slot text made where it was read and their needs as our record's words (PRG297).
 */
async function workerContextOf(
  prompts: RegistryView,
  task: TaskRow,
  now = Date.now()
) {
  // Their memory is read while their zone is: each its own value, so the clock's slot is read back
  // to the zone's read alone (the registry release's second merge with v0.33.20, PRG311).
  const documentsRead = memoryOfWorkspace(
    db,
    accessScopeForUser(`better-auth:${task.userId}`).workspaceId
  ).catch((cause: unknown) => {
    logFailure("worker needs", cause);
    return [];
  });
  // Which of their accounts holds what is read beside them, each its own value (OWN8): never
  // throws, and undefined where it could not be read.
  const providersRead = providersOf(task.userId, task.market);
  // Each word a trusted slot of theirs takes, read where it is kept (OWN37): the accounts whose
  // sign-in lapsed from their rows, the brief from the job's row, the market from the plane.
  const lapsedRead = lapsedAccountsOf(task.userId);
  const briefRead = briefWordsOf(db, task.id);
  const planeRead = productionComposition.source.effective();
  const zone = await pageZoneOf(task.conversationId);
  const documents = await documentsRead;
  const providers = await providersRead;
  // Their clock as the clock's own rendering of it, slot text made where it is read.
  const clock =
    zone === undefined
      ? prompts.text("message/worker.clock-unknown", {
          day: slotFromClock(roughDate(now)),
        })
      : prompts.text("message/worker.clock", {
          now: slotFromClock(nowLine(now, zone)),
        });
  // Only their saved words framed, as our record's, where their memory is read (PRG307).
  const needs = standingNeedsOf(
    documents.flatMap((content) => memoryEntries(content)),
    memoryToday(now, zone)
  ).map((line) => ({ line, words: framedFromRecord(line.words) }));
  // Which of their accounts holds what, every one of each kind, so every offer and read follows
  // the one they use (OWN8); one held through the connection they made, and one whose sign-in
  // needs doing again, each said in a note of its own. Unread, nothing is said, as before. Each a
  // seed's words, one view's, joined by a space (OWN28).
  const held = providers === undefined ? undefined : accountsOf(providers);
  const lapsed = await lapsedRead;
  const { plane } = await planeRead;
  const country = countryNameOf(ownEntry(plane.markets, task.market));
  const accounts =
    held === undefined
      ? undefined
      : joinRegistered(
          [
            prompts.text("message/worker.accounts", {
              mail:
                mailNames.find((name) => name === held.mail) ?? noneConnected,
              calendar:
                calendarNames.find((name) => name === held.calendar) ??
                noneConnected,
              contacts:
                contactNames.find((name) => name === held.contacts) ??
                noneConnected,
              files:
                fileNames.find((name) => name === held.files) ?? noneConnected,
            }),
            ...(held.held
              ? [prompts.text("message/worker.accounts-held")]
              : []),
            ...(lapsed === undefined
              ? []
              : [
                  prompts.text("message/worker.accounts-lapsed", {
                    lapsed: slotFromStore(lapsed),
                  }),
                ]),
            // Their market as its one country, as the plane names it; none where it has several.
            ...(country === undefined
              ? []
              : [
                  prompts.text("message/worker.market", {
                    country: slotFromControlPlane(country),
                  }),
                ]),
          ],
          " "
        );
  // Our reading of what they asked, as data and never their words (OWN7); an analysis reads the
  // primary source behind each figure it ranks on (OWN9).
  const brief = briefOf(task.derivedBrief);
  const briefWords = await briefRead;
  // A strategy or a plan for them goes as a document, built first on what they told us (OWN46,
  // OWN47): its note, and what they keep with us about themselves and their work, each line framed
  // as our record's. Any other job is told neither, as before.
  const planned = plannedJob(task);
  const kept = planned
    ? keptWords(
        prompts,
        // Only their saved words framed, as our record's, where their memory is read (PRG307).
        keptFactsOf(
          documents.flatMap((content) => memoryEntries(content)),
          memoryToday(now, zone)
        ).map((line) => framedFromRecord(line))
      )
    : undefined;
  return {
    clock,
    needs: standingNeedsWords(prompts, needs),
    accounts,
    brief:
      briefWords === undefined
        ? undefined
        : prompts.text("message/worker.brief", {
            brief: slotFromStore(briefWords),
          }),
    analysis:
      brief?.depth === "analysis" && task.kind === "research"
        ? prompts.text("message/worker.analysis")
        : undefined,
    plan: planned ? prompts.text("message/worker.plan") : undefined,
    kept,
  };
}

/**
 * What they keep with us, as a plan's worker reads it (OWN47): each line a seed's with only their
 * saved words in it, framed as our record's, between the note and its end. None where none is kept.
 */
export function keptWords(
  prompts: RegistryView,
  lines: readonly FramedWords<"record">[]
): RegisteredText | undefined {
  return lines.length === 0
    ? undefined
    : joinRegistered(
        [
          prompts.text("message/worker.kept"),
          ...lines.map((words) =>
            prompts.text("message/worker.kept.fact", { words })
          ),
          prompts.text("message/worker.kept.end"),
        ],
        "\n"
      );
}

/**
 * Their standing needs as a worker reads them (SXS2-P1-5): each need a seed's line by the tag its
 * save gave it, with only their saved words in it, framed as our record's (the registry release's
 * fix round, PRG307: the tags were code's words, framed with theirs), between the needs' own words
 * and their end. None where none is kept.
 */
export function standingNeedsWords(
  prompts: RegistryView,
  needs: readonly {
    readonly line: StandingNeedLine;
    readonly words: FramedWords<"record">;
  }[]
): RegisteredText | undefined {
  const lines = needs.map(({ line, words }) => {
    switch (line.kind) {
      case "family_day":
        return prompts.text("message/worker.need.family-day", {
          day: line.day,
          words,
        });
      case "health":
        return prompts.text("message/worker.need.health", { words });
      default:
        return prompts.text("message/worker.need", { need: line.need, words });
    }
  });
  return lines.length === 0
    ? undefined
    : joinRegistered(
        [
          prompts.text("message/worker.needs"),
          ...lines,
          prompts.text("message/worker.needs.end"),
        ],
        "\n"
      );
}

/** The accounts note's choices, as its seed lists them (`message/worker.accounts`). */
const noneConnected = "nothing they connected";
const mailNames = ["Gmail", "Outlook", "Gmail and Outlook"] as const;
const calendarNames = [
  "Google Calendar",
  "Outlook calendar",
  "Google Calendar and Outlook calendar",
] as const;
const contactNames = ["Google Contacts"] as const;
const fileNames = [
  "Google Drive",
  "OneDrive",
  "Google Drive and OneDrive",
] as const;

/** What `workerContextOf` read, or nothing of it where it could not be read. */
async function workerContextOrNone(prompts: RegistryView, task: TaskRow) {
  try {
    return await workerContextOf(prompts, task);
  } catch (cause) {
    logFailure("worker context", cause);
    return undefined;
  }
}

/**
 * What a worker is told, which is all it knows. A change sent before it started goes with it, and a
 * small budget comes with a plan for its calls, so the card and the hand-back still fit (CC8). The
 * plan counts what is left: the money less what earlier tries spent, and the steps less those they
 * used (OR-RESUME-RECORDS (d)), so a retry with three calls left is told three, not twelve. A first
 * try has spent nothing, so it is told as before. Every line is a seed's (registry batch 7,
 * decision PRG221), one view's words a blank line apart; which lines go stays code's. What they
 * asked, the job's words and each change are worded from their pieces (registry batch 7b, decision
 * PRG238): their words or a model's framed of their kind, our own sentences as their seeds, worded
 * from this view, and a row's words from before the cutover through the `*.legacy` seeds alone.
 * Their clock and their standing needs follow the job's own words (SXS2-P1-5), each a seed's.
 */
export function workerMessage(
  prompts: RegistryView,
  task: Pick<
    TaskRow,
    "kind" | "budgetMicros" | "spentMicros" | "stepLimit" | "stepsUsed"
  > & {
    readonly asked: PieceWords;
    readonly told: PieceWords;
    readonly changes: readonly ChangePiece[];
  },
  stepMarginMicros: number,
  resumed?: RegisteredText,
  siblings?: RegisteredText,
  /**
   * Their clock and their standing needs, as `workerContextOf` read them (SXS2-P1-5), which of
   * their accounts holds what (OWN8), our reading of what they asked (OWN7) and an analysis's note
   * (OWN9): each a seed's words.
   */
  person?: {
    readonly clock?: RegisteredText | undefined;
    readonly needs?: RegisteredText | undefined;
    readonly accounts?: RegisteredText | undefined;
    readonly brief?: RegisteredText | undefined;
    readonly analysis?: RegisteredText | undefined;
    /** A strategy or a plan's note, and what they keep with us (OWN46, OWN47). */
    readonly plan?: RegisteredText | undefined;
    readonly kept?: RegisteredText | undefined;
  }
): RegisteredText {
  const changes = task.changes.map((change) => changeWords(prompts, change));
  const kind = taskKindSchema.safeParse(task.kind);
  const plan = kind.success
    ? budgetPlanLine(
        prompts,
        kind.data,
        Math.min(
          callsBudgetHolds({
            budgetMicros: Math.max(0, task.budgetMicros - task.spentMicros),
            firstStepMicros: workerKinds[kind.data].firstStepMicros,
            stepMarginMicros,
          }),
          Math.max(0, task.stepLimit - task.stepsUsed)
        )
      )
    : undefined;
  return joinRegistered(
    [
      askedWords(prompts, task.asked),
      toldWords(prompts, task.told),
      ...(person?.brief === undefined ? [] : [person.brief]),
      ...(person?.analysis === undefined ? [] : [person.analysis]),
      ...(person?.plan === undefined ? [] : [person.plan]),
      ...(person?.accounts === undefined ? [] : [person.accounts]),
      ...(siblings ? [siblings] : []),
      ...changes,
      ...(person?.clock === undefined ? [] : [person.clock]),
      ...(person?.needs === undefined ? [] : [person.needs]),
      ...(person?.kept === undefined ? [] : [person.kept]),
      ...(plan ? [plan] : []),
      ...(resumed ? [resumed] : []),
    ],
    "\n\n"
  );
}

/**
 * A job taken up again after its worker died or after a pause is told what the last try left, as
 * code recorded it (OR-RESUME-RECORDS (c)). A browser job hears how far it got on the browser's own
 * pages, a press that may have landed included, and that nothing that commits is pressed again on
 * a yes from before (decision NL2). Any other kind hears the readings it already holds, by evidence
 * id, title and host, to cite rather than read again. A first try, or one with nothing on record,
 * is told nothing more.
 */
async function resumedNoteOf(prompts: RegistryView, task: TaskRow) {
  if (task.attempts <= 1) return undefined;
  const evidence = await evidenceOfTask(db, task.id).catch(() => []);
  if (task.kind !== "browser" && task.kind !== "flight") {
    return heldEvidenceNote(prompts, evidence);
  }
  const progress = browserProgressOf(evidence);
  return progress.stage ||
    progress.lastPage ||
    progress.options ||
    progress.pressed
    ? resumeNote(prompts, progress)
    : undefined;
}

/** Whichever handle this process last saw. Good for any session, whoever it belongs to. */
let lastTo: ScheduleToFn | undefined;

export function noteTo(to: ScheduleToFn) {
  lastTo = to;
}

/**
 * A worker came free, so whoever is next starts now. In this process, with the handle it last saw,
 * when it has one: no secret and no round trip, so nothing can refuse it. Otherwise through this
 * server's own route, and a refusal is logged, which it never was: without the sweep's secret every
 * tick got a silent 401 and the next job waited up to a minute (GAP-54, decision NL8).
 */
export function tickSoon() {
  const to = lastTo;
  if (to) {
    void startQueued(to).catch((cause: unknown) => {
      // The sweep comes round within a minute.
      logFailure("task tick", cause);
    });
    return;
  }
  void tickThroughRoute().catch((cause: unknown) => {
    // The sweep comes round within a minute.
    logFailure("task tick", cause);
  });
}

async function tickThroughRoute() {
  const response = await postScheduledRunRoute("/internal/tasks/tick", {});
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`The tick was refused (${String(response.status)}).`);
  }
}

/** A worker gets its place and goes, or stays in the queue until one comes free. */
export async function startWorker(to: ScheduleToFn, task: TaskRow) {
  const { plane } = await productionComposition.source.effective();
  const limits = ownEntry(plane.markets, task.market)?.tasks;
  if (!limits) return undefined;
  const claimed = await claimTask(db, {
    taskId: task.id,
    limits,
    now: Date.now(),
  });
  if (!claimed) return undefined;
  return withTrace({ traceId: claimed.traceId }, async () => {
    // Whatever is left of an earlier try goes on its own, and nothing here waits on that.
    if (claimed.attempts > 1) {
      void retireSession(to, claimed.id, claimed.attempts - 1).catch(
        (cause: unknown) => {
          logFailure("task restart", cause);
        }
      );
    }
    // The worker's own view, pinned by its task, or the deployed seeds where the registry cannot
    // be read (PRG47, PRG87): every line of its first message is worded from it.
    const prompts = await promptsFor({
      market: claimed.market,
      taskId: claimed.id,
    });
    // Its words as the row keeps them, by their pieces: none to work from, and it does not start.
    const words = taskWordsOf(claimed);
    if (words === undefined) {
      throw new Error("A task holds no words to start its worker on.");
    }
    const delivery = await sendThrough(
      to,
      taskRunChannel,
      { taskId: claimed.id, attempt: claimed.attempts },
      // The registry's words, their digest on the ledger first: no person writes in a worker's
      // session (registry batch 7b, PRG233).
      await workerTurn(
        workerMessage(
          prompts,
          { ...claimed, ...words },
          limits.stepMarginMicros,
          await resumedNoteOf(prompts, claimed),
          await siblingsNoteOf(prompts, claimed),
          await workerContextOrNone(prompts, claimed)
        ),
        { conversationId: claimed.conversationId }
      ),
      {
        auth: taskWorkerAuth(claimed),
        // A title is always set, or the first message becomes one.
        title: `Task ${claimed.id.slice(0, 8)}`,
        idempotencyKey: `task:${claimed.id}:${String(claimed.attempts)}`,
      }
    );
    await setTaskSession(db, {
      taskId: claimed.id,
      sessionId: delivery.sessionId,
    });
    noteTaskStarted(claimed);
    return claimed;
  });
}

const queueBatch = 25;

/** Whoever is next, as far as the caps let them. A claim is atomic, so replicas can all do this. */
export async function startQueued(to: ScheduleToFn) {
  noteTo(to);
  const queued = await listQueuedTasks(db, queueBatch);
  const started = await Promise.all(
    queued.map((task) =>
      startWorkerById(to, task.id).catch((cause: unknown) => {
        logFailure("task start", cause);
        return undefined;
      })
    )
  );
  return started.filter(Boolean).length;
}

async function startWorkerById(to: ScheduleToFn, taskId: string) {
  const task = await readTask(db, taskId);
  return task ? startWorker(to, task) : undefined;
}

/**
 * A correction, which joins its turn at the next step and starts nothing over: the registry's
 * words, and only those, so a line written in code does not compile here (registry batch 7,
 * decision PRG221).
 */
export async function sendToWorker(
  to: ScheduleToFn,
  task: TaskRow,
  message: RegisteredText,
  idempotencyKey: string
) {
  await sendThrough(
    to,
    taskRunChannel,
    { taskId: task.id, attempt: task.attempts },
    await workerTurn(message, { conversationId: task.conversationId }),
    {
      auth: taskWorkerAuth(task),
      idempotencyKey,
      turnPolicy: "steer",
    }
  );
}

/**
 * How a take-over the worker never asked about ended, handed on as the take-over's own tool hands
 * it back (`handoffSummary`, a tool's result, PRG196): its JSON, cut to 400 characters as it always
 * was. The one session message of a worker's that is a tool's result, named in
 * `sessionMessagesLeft` (PRG221), a listed leftover's words with their digest on the ledger first,
 * for the conversation the worker works for (registry batch 7b, PRG233).
 */
export async function sendHandoffToWorker(
  to: ScheduleToFn,
  task: TaskRow,
  summary: HandoffSummary,
  idempotencyKey: string
) {
  await sendThrough(
    to,
    taskRunChannel,
    { taskId: task.id, attempt: task.attempts },
    await leftoverTurn("PRG196", JSON.stringify(summary).slice(0, 400), task),
    {
      auth: taskWorkerAuth(task),
      idempotencyKey,
      turnPolicy: "steer",
    }
  );
}

/**
 * A person's answer to what a worker was waiting on: its option, and the words a no or a question
 * carries, which only the registry's door makes (a seed's, or a listed leftover's: registry batch
 * 7b, PRG235). The words go to the worker's channel in its target, which eve hands that channel's
 * `receive` in this same call, so it takes them only as the door made them.
 */
export async function answerWorker(
  to: ScheduleToFn,
  task: TaskRow,
  answer: {
    readonly interactionId: string;
    readonly optionId: string;
    readonly words?: AnswerWords | undefined;
  },
  idempotencyKey: string
) {
  await sendThrough(
    to,
    taskRunChannel,
    { taskId: task.id, attempt: task.attempts, answer },
    undefined,
    { auth: taskWorkerAuth(task), idempotencyKey }
  );
}

/**
 * Stops whatever a worker is doing, in-flight model call and any child included, and lets its
 * session go with what it read. What is cancelled is cancelled in its row already, so a worker that
 * outlives this finds that at its next step.
 */
async function retireSession(
  to: ScheduleToFn,
  taskId: string,
  attempt: number
) {
  await sendThrough(
    to,
    taskRunChannel,
    { taskId, attempt, end: true },
    undefined,
    { auth: null }
  ).catch((cause: unknown) => {
    if (!SessionNotActiveError.is(cause)) throw cause;
  });
}

/** A browser that is gone, or an adapter that is no longer there to ask: nothing left to close. */
function nothingToClose(cause: unknown) {
  return (
    cause instanceof PortError &&
    (cause.code === "browser.gone" || cause.code === "adapter.not_registered")
  );
}

/**
 * Every browser the task's workers opened, closed and forgotten. A model that forgets to delete
 * one would otherwise hold it until the idle reaper, and a host runs only a few at once. Closing
 * reaches the adapter whatever the market allows now (`gate.release`), and a row is forgotten only
 * once its browser is closed or gone, so one that could not be closed is tried again by the sweep.
 * Says how many are still open.
 */
async function closeTaskBrowsers(taskId: string) {
  const open = await browserSessionsOfTask(taskId);
  const left = await Promise.all(
    open.map(async ({ sessionId, market }) => {
      // One they took over from a watch is theirs until they hand it back or their hold runs out,
      // so a job that ends meanwhile never closes it under their hands; the sweep closes it after
      // (decision FS6). A look that fails closes it as before.
      if (await heldThroughTakeOver(sessionId).catch(() => false)) return false;
      const closed = await productionComposition
        .stackFor(market)
        .browser.destroy(sessionId, {
          market,
          signal: AbortSignal.timeout(10_000),
        })
        .then(
          () => true,
          (cause: unknown) => {
            if (nothingToClose(cause)) return true;
            logFailure("task browser close", cause);
            return false;
          }
        );
      if (closed) await forgetTaskBrowserSession(taskId, sessionId);
      return closed;
    })
  );
  return left.filter((closed) => !closed).length;
}

/**
 * The task's browsers, closed now, ahead of its next try (decision NL2). Says how many would not
 * close, which the sweep closes on a later round.
 */
export function closeBrowsersOfTask(taskId: string) {
  return closeTaskBrowsers(taskId);
}

/** The session of the try that ended it, and its browsers. Nothing is left of it after this. */
export async function retireWorker(
  to: ScheduleToFn,
  task: Pick<TaskRow, "id" | "attempts">
) {
  let stillOpen: number | undefined;
  try {
    await retireSession(to, task.id, Math.max(1, task.attempts));
  } finally {
    // The task has ended whether or not its session could be told, so its browsers go either way.
    stillOpen = await closeTaskBrowsers(task.id).catch((cause: unknown) => {
      logFailure("task browser close", cause);
      return 1;
    });
  }
  // A browser that would not close keeps the task on the sweep's list, to be closed next time.
  if (stillOpen !== 0) return;
  await markSessionRetired(db, task.id);
}

/** The worker session whose own hook is running here, as its task and try. */
const insideSession = new AsyncLocalStorage<string>();

function sessionKey(taskId: string, attempt: number) {
  return `${taskId}:${String(attempt)}`;
}

/**
 * Runs a worker session's own hook with that session marked, so a retire it reaches is not waited
 * for in line (OPS3-3). Ending a session waits until the session lets go of its inbox, and a
 * session lets go only once its hook returns: a hook that waited on its own session's end waited
 * the framework's 30 seconds and failed with a bare `Error`, logged as "task stop failed" for a
 * task that had finished, and the sweep let the session go a minute later.
 */
export function asWorkerSession<T>(
  worker: { readonly taskId: string; readonly attempt: number },
  work: () => Promise<T>
) {
  return insideSession.run(sessionKey(worker.taskId, worker.attempt), work);
}

/** As many of these as it takes, with whatever handle there is. */
export async function retireWorkers(
  tasks: readonly Pick<TaskRow, "id" | "attempts">[],
  to: ScheduleToFn | undefined = lastTo
) {
  if (tasks.length === 0) return;
  if (!to) {
    tickSoon();
    return;
  }
  const own = insideSession.getStore();
  const retiring = tasks.map((task) => ({
    own: own === sessionKey(task.id, Math.max(1, task.attempts)),
    retired: retireWorker(to, task).catch((cause: unknown) => {
      logFailure("task stop", cause);
    }),
  }));
  // The hook's own session ends once the hook returns, so its end goes on unawaited. A real
  // failure still logs when it comes.
  await Promise.all(
    retiring.filter((each) => !each.own).map((each) => each.retired)
  );
}
