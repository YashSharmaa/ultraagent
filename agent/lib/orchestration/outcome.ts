/**
 * How a worker's run ends. Its report goes to the judge, and what is left goes on to whoever tells
 * the person. Each move is a legal one or it did not happen, so a race has one winner, and each
 * ending goes on the record once.
 */
import { db } from "@db";
import { settledReplyOf } from "@db/services/code-jobs";
import { errandOfSource } from "@db/services/errands";
import { readConversationForProactive } from "@db/services/proactive";
import { channelIdSchema } from "@core/control-plane/types";
import { unsentFilesOfTasks } from "@db/services/files";
import {
  checkedFiguresOf,
  checkedTablesOf,
  figuresDoubted,
  figuresSaidAfterHold,
  heldDerivedLine,
  heldNumberLine,
  heldNumberLineBefore,
  holdUnconfirmedFigures,
  stoodOnLatestChecks,
} from "@core/compute/figures";
import {
  noNetworkLine,
  stoppedLines,
} from "@agent/subagents/code-agent/lib/stopped";
import {
  evidenceOfTask,
  keepStoodClaims,
  moveTask,
  personWordsOf,
  readTask,
  saveEvidence,
  stoodClaimsOf,
  takeRetry,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import {
  lastStage,
  personFacingClaims,
  personFacingGaps,
  restsOnTheBrowser,
  stoppedOnStandIns,
} from "@core/orchestration/report";
import type { TaskStopReason } from "@core/orchestration/task";
import type { WorkerClaim, WorkerReport } from "@core/orchestration/report";
import { piecesBeyondClaims, stringsIn } from "@core/judge/exit";
import { nothingChecked } from "@core/judge/verdict";
import type { ClaimJudgment, JudgeOutcome } from "@core/judge/verdict";
import type { ConcludeStage } from "@core/telemetry/counters";
import { framedFromModel } from "@core/control-plane/registry/framed";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { promptsFor } from "@agent/lib/registry/call";
import { finePrintsOf, heldByFinePrint } from "@core/commerce/fine-print";
import { codeKind, connectorKind } from "@core/orchestration/kinds";
import {
  codeOwedNotes,
  codeRunStartedId,
  roomForRetry,
} from "@core/orchestration/hand-back";
import {
  doubtStatesWhatWasRead,
  gapsOfTheirAsk,
  gapsStated,
  questionStated,
  toReadOnTheDecisionLayer,
  statesARefusedFigure,
} from "@core/orchestration/fan-in";
import {
  aboutKey,
  cutSuggestions,
  factsToAskAbout,
  linesToAsk,
  namesWholeByCode,
  pickAsked,
  pickLineHeld,
  pickOnWhatWasRead,
  reasonsToAsk,
  settleLead,
  withoutFragments,
  writtenToAsk,
} from "@core/orchestration/pick";
import type { SettledLead } from "@core/orchestration/pick";
import { writtenLabelWords } from "@core/judge/lead-asks";
import {
  listedPrices,
  optionsWeighed,
  pricedBySearch,
  priceLines,
  withWeighed,
} from "@core/orchestration/priced";
import { productionComposition } from "@compose/production";
import { gridOfAssignment } from "@core/research/grid/plan";
import {
  gridFactsToAsk,
  gridReasonOf,
  settleGridRows,
} from "@core/research/grid/rows";
import { sessionScreenHolds } from "../messaging/screen";
import { logFailure, traceSpan, withTrace } from "../messaging/trace";
import { restartErrand } from "../errands/restart";
import { deliverIfFinished } from "./fan-in";
import { taskWorkerAuth } from "./identity";
import { exitResult } from "./exit";
import { judgeResult } from "./judge";
import { figuresReadAsClaimed, withRederived } from "./figure-readings";
import { keptFactsFor } from "./kept";
import { newScreenCache } from "./screen-cache";
import {
  aboutReading,
  adviceReading,
  chooseReading,
  gapsReading,
  lineReading,
  oneOptionReading,
  reasonReading,
  wholeReading,
  writtenLineReading,
  writtenReading,
} from "./lead-readings";
import { workerRoomNow } from "./room";
import { noteTaskEnded } from "./terminal";

/** It ended short of a result, and the person hears why, unless they are why. */
/** A claim as a person reads it, the words the lead is settled and lent by (OWN74). */
function saidOf(claim: WorkerClaim) {
  return personFacingClaims([claim])[0]?.text ?? "";
}

export async function stopWorker(
  task: Pick<TaskRow, "id" | "rootId">,
  to: "failed" | "cancelled",
  reason: TaskStopReason
) {
  const moved = await moveTask(db, {
    taskId: task.id,
    to,
    stopReason: reason,
    now: Date.now(),
  });
  if (!moved) return false;
  noteTaskEnded(moved);
  await deliverIfFinished(task.rootId);
  return true;
}

/**
 * Whether the code agent's reply our code kept on this job is the screen's hold (S18). Where that
 * reply cannot be read, the job's session is asked as `run_code` asks it, so a held job is not
 * judged into "something broke" and a try-again nothing carries out (JV2). A session read that
 * fails holds as unscreened, which refuses no code, and the job is judged as before.
 */
async function heldByScreen(task: TaskRow) {
  const settled = await settledReplyOf(db, task.id).then(
    (reply) => ({ reply }),
    (cause: unknown) => {
      logFailure("held code job", cause);
      return undefined;
    }
  );
  if (settled === undefined) {
    const holds = await sessionScreenHolds({
      current: taskWorkerAuth(task),
      initiator: null,
    });
    return holds.sandboxRefuses;
  }
  return (
    settled.reply?.could_not_check.includes(stoppedLines.screen_hold) ===
      true && settled.reply.claims.length === 0
  );
}

/** Whether the reply our code settled is its own mark for work that needed the network (PPR6). */
async function neededTheNetwork(task: TaskRow) {
  const reply = await settledReplyOf(db, task.id).catch((cause: unknown) => {
    logFailure("offline code job", cause);
    return undefined;
  });
  if (!reply) return false;
  return (
    reply.claims.length === 0 &&
    reply.could_not_check.length === 1 &&
    reply.could_not_check[0] === noNetworkLine
  );
}

/**
 * A code job of theirs whose work needed the web, started again once as a research job in its own
 * errand, saying nothing (ONP5): only a job they started (a root, with its errand's plan), on the
 * same turn. Whether it started; a start that fails is no start, and they hear the plain line.
 */
async function handedToTheWeb(task: TaskRow) {
  if (task.id !== task.rootId) return false;
  try {
    const errand = await errandOfSource(db, { kind: "job", sourceId: task.id });
    const row = await readConversationForProactive(db, task.conversationId);
    const channel = channelIdSchema.safeParse(row?.channel);
    if (errand === undefined || row === undefined || !channel.success) {
      return false;
    }
    const started = await restartErrand({
      errandId: errand.id,
      how: "restart",
      toTheWeb: true,
      conversation: {
        channel: channel.data,
        conversationId: row.providerConversationId,
        deliveryHint: row.deliveryHint ?? undefined,
      },
      stack: productionComposition.stackFor(task.market),
      ctl: {
        market: task.market,
        signal: AbortSignal.timeout(15_000),
        correlationHash: task.subjectHash,
      },
      turnKey: task.originTurnKey ?? undefined,
      key: `handed:${task.id}`,
    });
    return started.outcome === "started";
  } catch (cause) {
    logFailure("offline code job", cause);
    return false;
  }
}

/** A hand-back that holds nothing at all: no claim, no gap and no question (HX86). */
function holdsNothing(report: WorkerReport) {
  return (
    report.claims.length === 0 &&
    report.could_not_check.length === 0 &&
    report.question === undefined
  );
}

/**
 * What a code job's own records hold where its relay handed back nothing (MDF1): the reply our code
 * settled from the code agent's run, when it says anything, its figures held again to what the
 * record backs now; and whether a file it made passed its checks and is still to go. A job's made
 * spreadsheets were once left unsent where a retry's empty hand-back ended it "something broke". A
 * read that fails holds as nothing, so the job ends as it would have.
 */
async function keptWorkOf(task: TaskRow) {
  if (task.kind !== codeKind) return { files: false };
  // A job whose own figures our recompute rejected, or whose table did not add up, may have put
  // that figure in its file: no file of it is sent on its behalf (CZ6). Its words still go, with
  // what our check found wrong taken out (ANA1). A read that fails holds as nothing kept.
  const evidence = await evidenceOfTask(db, task.id).catch((cause: unknown) => {
    logFailure("made files", cause);
    return undefined;
  });
  if (evidence === undefined) return { files: false };
  const rejected = rejectedWork(evidence);
  const [settled, files] = await Promise.all([
    settledReplyOf(db, task.id).catch((cause: unknown) => {
      logFailure("settled reply", cause);
      return undefined;
    }),
    rejected
      ? false
      : unsentFilesOfTasks(db, [task.id]).then(
          (kept) => kept.length > 0,
          (cause: unknown) => {
            logFailure("made files", cause);
            return false;
          }
        ),
  ]);
  const report =
    settled === undefined || holdsNothing(settled)
      ? undefined
      : holdUnconfirmedFigures(settled, evidence).report;
  return { report, files };
}

/**
 * Whether the job's last check of one of its figures came out other than our recompute, or its last
 * check of a table broke: a figure it fixed and checked again stands on the later check (CZ6).
 */
function rejectedWork(evidence: Parameters<typeof checkedFiguresOf>[0]) {
  const figures = new Map(
    [...checkedFiguresOf(evidence).values()].map((checked) => [
      checked.figure.id,
      checked.check.verdict === "mismatch" ||
        (checked.tableChecks ?? []).some(({ verdict }) => verdict === "breaks"),
    ])
  );
  const tables = new Map(
    [...checkedTablesOf(evidence).values()].map(({ tableCheck, outcome }) => [
      JSON.stringify(tableCheck),
      outcome.verdict === "breaks",
    ])
  );
  return [...figures.values(), ...tables.values()].some(Boolean);
}

/**
 * A code job whose turn or session failed, or whose process died, ends on what our code kept of
 * its work where it kept any, and as failed only where it kept nothing (MDF1).
 */
export async function endFailedWorker(
  task: TaskRow,
  reason: "worker_failed" | "worker_died"
) {
  if (
    task.kind === codeKind &&
    (task.status === "running" || task.status === "judging")
  ) {
    const kept = await keptWorkOf(task);
    if (kept.report !== undefined || kept.files) {
      await concludeWorker(task.id, {
        canContinue: false,
        attempt: task.attempts,
      });
      return true;
    }
  }
  return stopWorker(task, "failed", reason);
}

/**
 * The retry's own claims, then what stood before, each once by its words, at most a hand-back's
 * worth. A stood claim the retry sent again is judged as the stood one, so it too is weighed
 * against what the retry read after it (decision SX19). Whatever goes out is still only what the
 * judge supports now.
 */
function withStood(
  claims: readonly WorkerClaim[],
  stood: readonly WorkerClaim[]
): readonly WorkerClaim[] {
  const stoodWords = new Set(stood.map(({ text }) => text.trim()));
  const fresh = claims.filter(({ text }) => !stoodWords.has(text.trim()));
  return [...fresh, ...stood].slice(0, mostClaimsJudged);
}

/** A claim's words as a person reads them, which a comparison's rows and reason are said in. */
function saidToThem(claim: WorkerClaim) {
  return personFacingClaims([claim])[0]?.text ?? "";
}

/** A hand-back holds at most this many claims (`workerReportSchema`'s 12), and so does a merged one. */
const mostClaimsJudged = 12;

/** The judge is shown at most this many pages for one claim (`evidenceShown`). */
const mostPagesShown = 6;

/** What a code job's own machine and our code write on its record: never a read from outside. */
const ownMachineKinds: ReadonlySet<string> = new Set([
  "execution",
  "file_readback",
  "tool_result",
]);

/**
 * A claim that stood, as the judge weighs it again: against what it cites and what the retry read
 * after it (decision SX12). Only the judge sees the wider list; what goes out keeps the claim's own
 * citations. One whose newer pages do not all fit in the judge's six beside its own cannot be
 * weighed, and is dropped here (ruling R8, decision SX19).
 */
function weighedAgainst(
  stood: readonly WorkerClaim[],
  since: readonly string[]
) {
  const asJudged = new Map<WorkerClaim, WorkerClaim>();
  const judged = stood.flatMap((claim) => {
    // One that cites nothing is already weighed against everything (`backingOf`).
    if (claim.evidence.length === 0) return [claim];
    const newer = since.filter((id) => !claim.evidence.includes(id));
    if (newer.length === 0) return [claim];
    if (claim.evidence.length + newer.length > mostPagesShown) return [];
    const wider = { ...claim, evidence: [...claim.evidence, ...newer] };
    asJudged.set(wider, claim);
    return [wider];
  });
  return {
    judged,
    asSaid: (claim: WorkerClaim) => asJudged.get(claim) ?? claim,
  };
}

/** What a worker that ended without reporting is told, once: a seed's words (registry batch 7, PRG221). */
export function noReportGapOf(prompts: RegistryView): RegisteredText {
  return prompts.text("message/task.no-report");
}

/**
 * Whether one more go of this worker could run and hand back: two calls of room in its steps and
 * its budget, by what the cost ledger says it has spent, its hand-back's own call included, and time
 * for a step before its deadline's wrap-up, all read by `workerRoomNow` as every send-back reads
 * them (decisions LQC1, JN4). Only a budget, a step limit or a deadline stops new work; what the
 * worker already handed back is judged in full either way.
 */
async function retryCanRun(task: TaskRow, now: number) {
  return roomForRetry(await workerRoomNow(task, now));
}

/**
 * A worker has stopped talking. What comes back is the one thing to tell it if it gets another go,
 * which is only ever once, and for work that can do no harm by being tried again. `retry` is whether
 * there is any way to tell it: the sweep picking this up from a dead process has none.
 */
export async function concludeWorker(
  taskId: string,
  options: {
    readonly canContinue: boolean;
    /** The try this comes from. An old session's end says nothing about the one running now. */
    readonly attempt?: number | undefined;
    /**
     * Told each stage as this reaches it (RSA23), so a sweep whose try at this never ends can say
     * where it stopped. It changes nothing of what is judged or said.
     */
    readonly reached?: ((stage: ConcludeStage) => void) | undefined;
  }
): Promise<{ readonly gap?: RegisteredText | undefined }> {
  const task = await readTask(db, taskId);
  if (task?.status !== "running" && task?.status !== "judging") return {};
  if (options.attempt !== undefined && options.attempt !== task.attempts) {
    return {};
  }
  // The last stage this conclusion reached, said once on its own span when it ends, however it
  // ends (RSA66): the sweep's points say it too, and a process lost inside leaves those alone.
  let last: ConcludeStage | undefined;
  const reached = (stage: ConcludeStage) => {
    last = stage;
    options.reached?.(stage);
  };
  const startedAt = Date.now();
  let spanSaid = false;
  const concludeSpan = (ended?: "failed") => {
    if (last === undefined || spanSaid) return;
    spanSaid = true;
    traceSpan("task.conclude", {
      startedAt,
      outcome: ended ?? "ok",
      attributes: { market: task.market, stage: last },
    });
  };
  const concluding = async (): Promise<{
    readonly gap?: RegisteredText | undefined;
  }> => {
    reached("begun");
    const now = Date.now();
    if (
      task.status === "running" &&
      !(await moveTask(db, { taskId, to: "judging", now }))
    ) {
      return {};
    }
    // A code job the content screen held, where a retry or a second go would be refused the same
    // way: it ends at once as its own stop, judged by nobody and never offered again (GU2, WGD6;
    // S18's five "something broke" loops). Read from the reply our code kept, which no model
    // writes; where that cannot be read, from the job's session, as `run_code` reads it (JV2). What
    // an earlier run in the job found is not said: it ran beside words the screen held (JV1).
    if (task.kind === codeKind && (await heldByScreen(task))) {
      await stopWorker(task, "failed", "screen_hold");
      return {};
    }
    // A code job whose work needed the network its machine never has, with nothing found or made
    // without it, ends as its own stop: no judge's retry meets another machine, and they read our
    // plain line, never the worker's words about its tools (PPR6).
    // Before that, a job of theirs is handed ONCE to a research job, which has the web, and they
    // hear its result in this one's place, never that this one could not fetch (ONP5). Only where
    // that cannot start do they hear the plain line.
    if (task.kind === codeKind && (await neededTheNetwork(task))) {
      await stopWorker(
        task,
        "failed",
        (await handedToTheWeb(task)) ? "handed_on" : "no_network"
      );
      return {};
    }
    // What stood on a first pass the judge sent back is judged again beside the retry's hand-back,
    // so a retry cannot erase it, and a retry that never handed back still has it (R8; S05, S19).
    const stood = task.retryUsed
      ? await stoodClaimsOf(db, task.id).catch((cause: unknown) => {
          logFailure("stood claims", cause);
          return undefined;
        })
      : undefined;
    let report =
      task.report ??
      ((stood?.claims.length ?? 0) > 0 || stood?.written !== undefined
        ? { claims: [], could_not_check: [] }
        : undefined);
    // What the first pass wrote for them is carried as its stood claims are (RSA114): a retry that
    // hands back no written work of its own still delivers it, and one that hands back its own
    // delivers that instead.
    if (
      report !== undefined &&
      report.written === undefined &&
      stood?.written
    ) {
      report = { ...report, written: stood.written };
    }
    // One that handed back nothing goes again only where that go can run, by the ledger as every
    // other send-back reads it (LQC1, LQC10): otherwise it ends as it is, said honestly, rather
    // than stopped at its next gate on a budget the go could not pay.
    if (
      !report &&
      options.canContinue &&
      (await retryCanRun(task, now)) &&
      (await takeRetry(db, { taskId, now }))
    ) {
      // The worker's own view, pinned by its task, or the deployed seeds where the registry
      // cannot be read (PRG47, PRG87).
      const prompts = await promptsFor({
        market: task.market,
        taskId: task.id,
      });
      // A code job's relay that ended its turn with words and no reply of `run_code`'s on record
      // owes that reply, as its hand-back does (RPL30): it is told so, not only that it handed back
      // nothing. The after run's S04 relay answered the plain note with words a second time.
      const owed =
        task.kind === codeKind &&
        (await settledReplyOf(db, task.id).catch(() => undefined)) === undefined
          ? (await evidenceOfTask(db, task.id)).some(
              ({ id }) => id === codeRunStartedId
            )
            ? codeOwedNotes.wait
            : codeOwedNotes.start
          : undefined;
      return {
        gap: owed === undefined ? noReportGapOf(prompts) : prompts.text(owed),
      };
    }
    // A code job's relay that handed back nothing, with nothing stood beside it, is not the job's
    // last word where our code kept the code agent's settled reply or a file it made (MDF1).
    const kept =
      task.kind === codeKind &&
      (report === undefined || holdsNothing(report)) &&
      (stood?.claims.length ?? 0) === 0
        ? await keptWorkOf(task)
        : undefined;
    if (kept?.report !== undefined) report = kept.report;
    if (!report) {
      if (!kept?.files) {
        await stopWorker(task, "failed", "no_report");
        return {};
      }
      report = { claims: [], could_not_check: [] };
    }
    const read = await evidenceOfTask(db, task.id);
    // Each is weighed against what the retry read after it as well as what it cites (SX12). A code
    // job's retry reads nothing new from outside: what it adds is its own machine's records, its
    // runs and our recompute's checks, which hold its figures by code (HX20, CZ6) and which no
    // judge weighs a claim's words against. Counted as newer reads, they dropped every stood claim
    // citing a few figures (SX19's limit of six): the lease's year lines, supported on the first
    // pass, went on the second (RPL35).
    // A code job's stood figures are held to their latest checks instead (CZ6): one its retry's own
    // run found wrong is cut, the rest kept as they stood (the cold check of RPL35).
    const weighed = weighedAgainst(
      task.kind === codeKind
        ? stoodOnLatestChecks(stood?.claims ?? [], read)
        : (stood?.claims ?? []),
      read
        .filter(
          ({ id, kind }) =>
            stood?.seen.has(id) === false &&
            !(task.kind === codeKind && ownMachineKinds.has(kind))
        )
        .map(({ id }) => id)
        .toReversed()
    );
    const claims = withStood(report.claims, weighed.judged);
    // Their own words of what the job asked, and nothing a planner or a model wrote beside them
    // (sb-fix-3, the fifth check's medium): what every figure check reads as "their request". An
    // errand's leg is asked their words and the plan's "{plan}: {step}"; a figure the planner
    // worked out in its head is stated by no request of theirs. With none, nothing is.
    const theirWords = personWordsOf(task) ?? "";
    // Each distinct text is screened once for every reading as this worker ends (sc-fix).
    const screens = newScreenCache();
    const readingFor = {
      taskId: task.id,
      market: task.market,
      channel: task.channel,
      subjectHash: task.subjectHash,
      traceId: task.traceId,
      request: theirWords,
      screens,
    };
    // A figure the worker worked out itself where `work-out` is offered, worked out again by our
    // code from the job's own figures and kept as a read of ours where the decision layer reads it
    // as the claim's (OWN89): said plainly once the judge reads it so. A claim that stood before is
    // weighed as it stood. Each claim keeps its words and its place; only its evidence may grow.
    const rederived =
      task.kind === "research" || task.kind === connectorKind
        ? await withRederived(
            readingFor,
            claims,
            read,
            new Set(weighed.judged),
            (items) => saveEvidence(db, { taskId: task.id, items })
          )
        : { claims, evidence: read };
    const { evidence } = rederived;
    // An option's worker of a planned comparison, by our own mark on its assignment (SXSY2-2): its
    // coverage is asked item by item of its option, and partial coverage sends it back once, as it
    // does a job's one worker, whose coverage is asked of what it was given (SXSY2-4).
    const grid =
      task.kind === "research" ? gridOfAssignment(task.assignment) : undefined;
    // A code job that hands back nothing at all, no claim, no gap and no question, did not finish:
    // its run failed or never reached its machine, and our own reply for that carries nothing a
    // person reads. It ends as failed, so they hear it did not finish and a chain it is a step of
    // stops with that said, instead of a quiet "done" (HX86). One that failed with something to
    // say, such as a locked file and the question that unlocks it, is judged as any other.
    // One that made a file that passed its checks did finish that much: it ends with nothing said
    // as found, and the file goes with our own words for what was left out (MDF1).
    const filesOnly =
      task.kind === codeKind && claims.length === 0 && holdsNothing(report);
    if (filesOnly && !kept?.files) {
      await stopWorker(task, "failed", "worker_failed");
      return {};
    }
    // Each claim's judgment, so an ending with nothing kept can tell a check nobody answered from
    // one that found nothing (RSA73).
    let judgments: readonly ClaimJudgment[] = [];
    // What the decision layer read surely as steering in this run, for the exit check (RSA81).
    let steeredSure: ReadonlySet<string> = new Set();
    let steeredKnown: ReadonlyMap<string, number> = new Map();
    const outcome: JudgeOutcome = filesOnly
      ? { action: "honest", verdict: "unsupported" }
      : await judgeResult({
          market: task.market,
          channel: task.channel,
          subject: task.subjectHash,
          traceId: task.traceId,
          taskId: task.id,
          request: task.request,
          claims: rederived.claims,
          evidence,
          // Each claim in the worker's own words, framed as the model's here, where its report is
          // read (its row's, a first pass's that stood, or a code job's settled reply): what the
          // judge's note back names it by (PRG244; the second cold check on batch 7b).
          said: claims.map((claim) => framedFromModel(claim.text)),
          // A go it has no room to finish is never asked for: the hand-back it made is its last
          // word, judged in full here and said as judged (LQC1).
          mayRetry:
            options.canContinue &&
            task.readOnly &&
            !task.retryUsed &&
            (await retryCanRun(task, Date.now())),
          stood: new Set(weighed.judged),
          grid,
          partialRetries:
            grid !== undefined ||
            (task.kind === "research" && task.parentId === null),
          onJudged: (each, steering) => {
            judgments = each;
            steeredSure = steering.sure;
            steeredKnown = steering.known;
          },
        });
    reached("judged");
    if (
      outcome.action === "retry" &&
      (await takeRetry(db, { taskId, now: Date.now() }))
    ) {
      // Kept by the one that took the retry. One that cannot be kept costs only that: the retry
      // note still names what stood, for the worker to send again.
      // What nothing read could confirm on this pass is kept beside it too, and judged again with
      // the retry, so a retry that sends less never makes an answer disappear (ANA1).
      await keepStoodClaims(db, {
        taskId,
        claims: [...outcome.stood, ...(outcome.unconfirmed ?? [])].map(
          weighed.asSaid
        ),
        seen: evidence.map(({ id }) => id),
        written: report.written,
      }).catch((cause: unknown) => {
        logFailure("stood claims", cause);
      });
      return { gap: outcome.gap };
    }
    // What a person may read is settled here, once, for the message and the file alike (VB2):
    // the judged claims with nothing about our tools, ids, stand-ins or stand-in links in them.
    const reported = report.could_not_check;
    const placeholders = stoppedOnStandIns(evidence);
    // Where a booking got to, as code read it off the browser's pages, said whatever was held back.
    const stage = lastStage(evidence);
    // What the stores' own policy pages say against the page they would buy from (FP1). A kept
    // claim on a topic it flagged, or a delivered total it cannot back, is said as unconfirmed.
    const finePrint = finePrintsOf(evidence);
    const held = (claim: WorkerClaim) =>
      heldByFinePrint(claim, finePrint, evidence);
    // A code job's claim whose number nothing worked out again is said with its marker, whatever
    // the judge read of the words around it (ANA1).
    const doubted =
      task.kind === codeKind ? figuresDoubted(evidence) : () => false;
    // The figure checks run on every claim before it is said, plain or marked (sb-fix-2, the
    // fourth check's medium): the judge alone never makes a figure plain. A claim stating a figure
    // our code refused is taken out; on a research job, one stating money or a per cent that no
    // request, cited read or cited working of ours states is said with its marker, never plainly;
    // on their own records, one whose figures fail the form check or the decision layer's reading
    // is cut, as a marked one is.
    const figured = task.kind === "research" || task.kind === connectorKind;
    const ownRecords = task.kind === connectorKind;
    const judged =
      outcome.action === "deliver"
        ? outcome.kept.map(weighed.asSaid).filter(
            (claim) =>
              !(figured && statesARefusedFigure(claim, evidence)) &&
              // Every claim of a job over their own records, whatever else it cites (sc-fix):
              // one citing a browser item is held to the records figure rule too.
              !(
                ownRecords &&
                !doubtStatesWhatWasRead(claim, evidence, theirWords)
              )
          )
        : [];
    // On a research job, by the every-token rule their own records use (sb-fix-3, the fifth
    // check's highs and mediums): a figure the worker worked out itself, in any form the reader
    // leaves unread too ("AUD 3.570", "A$3 570", in words, a range's end), one only an uncited read
    // or their own budget happens to write, or a working of ours said as something else, is said
    // with its marker unless the decision layer reads it clearly as stated
    // (`figuresReadAsClaimed`, research). Re-derivation stays the way back to plain. A question that
    // timed out or failed is no doubt: the judge's verdict stands there (SAF45); a clear no marks it.
    const plainRead =
      task.kind === "research"
        ? await figuresReadAsClaimed(readingFor, judged, evidence, "research")
        : undefined;
    const unworked = (claim: WorkerClaim) =>
      plainRead !== undefined && !plainRead.has(claim);
    const keptRead = ownRecords
      ? await figuresReadAsClaimed(readingFor, judged, evidence)
      : undefined;
    reached("figures");
    const keptSaid = judged.filter(
      (claim) =>
        !held(claim) &&
        !doubted(claim) &&
        !unworked(claim) &&
        (keptRead === undefined || keptRead.has(claim))
    );
    // What nothing read could confirm and nothing found wrong is still said, with its marker (ANA1):
    // the judge's hedged claims, a kept claim the fine print or the figures check doubts, and with
    // nothing supported, what it found that was not found wrong.
    const unsaid =
      outcome.action === "deliver"
        ? [
            ...outcome.hedged.map(weighed.asSaid),
            ...judged.filter(
              (claim) =>
                (held(claim) || doubted(claim) || unworked(claim)) &&
                (keptRead === undefined || keptRead.has(claim))
            ),
          ]
        : outcome.action === "honest"
          ? (outcome.unconfirmed ?? []).map(weighed.asSaid)
          : [];
    // On their own records, said with its marker only where every amount, per cent and clock time
    // in it is one a read of the job, their request or our code's working writes, by the one
    // reader's normal form (OWN78, OWN90): a time a worker inferred from their calendar, or a sum it
    // did in its head over their mail that our code could not work out again, is no reading of
    // theirs and is cut. Elsewhere ANA1's marker stands for an unconfirmed fact of the world.
    const byForm = unsaid.filter(
      (claim) =>
        !restsOnTheBrowser(claim, evidence) &&
        // A figure our code refused as not in the read named is found wrong (OWN84, OWN91).
        !statesARefusedFigure(claim, evidence) &&
        (task.kind !== connectorKind ||
          doubtStatesWhatWasRead(claim, evidence, theirWords))
    );
    // And each of their own amounts and times read on the decision layer as what the claim says
    // it is, in the read that writes it: "Sent 11:55 PM" is no free time (OWN90).
    const readAs =
      task.kind === connectorKind
        ? await figuresReadAsClaimed(
            readingFor,
            // A kept claim read already, before it went to the marker, is not asked again.
            byForm.filter((claim) => keptRead?.has(claim) !== true),
            evidence
          )
        : undefined;
    const unconfirmed = personFacingClaims(
      readAs === undefined
        ? byForm
        : byForm.filter(
            (claim) => readAs.has(claim) || keptRead?.has(claim) === true
          )
    );
    // Where our check or the judge took a code job's claim out as wrong, the figures its record
    // holds are said in its place (AZ5): the one our recompute worked out otherwise at the value it
    // came to, and a confirmed one nothing said, so a swapped pair comes out the right way round.
    // The line that a figure was left out then goes, since what was wrong is said right.
    const heldAsWrong = reported.some(
      (line) =>
        line === heldNumberLine ||
        line === heldNumberLineBefore ||
        line === heldDerivedLine
    );
    const corrected =
      task.kind === codeKind &&
      (heldAsWrong ||
        (outcome.action === "deliver" && outcome.droppedCount > 0))
        ? figuresSaidAfterHold(
            evidence,
            [...keptSaid, ...unconfirmed].map(({ text }) => text)
          )
        : [];
    const gaps =
      corrected.length === 0
        ? reported
        : reported.filter(
            (line) => line !== heldNumberLine && line !== heldNumberLineBefore
          );
    const answered =
      outcome.action === "deliver" ||
      unconfirmed.length > 0 ||
      corrected.length > 0;
    // Of what goes only because the whole result is marked, nothing is said as checked (AZ6): a
    // pick resting on it is named with its marker beside it.
    const uncheckedSaid = new Set(
      outcome.action === "deliver"
        ? (outcome.unchecked ?? []).map((claim) => weighed.asSaid(claim).text)
        : []
    );
    // The pick, the parts and the comparison stand on facts the judge supported, each on a source
    // that was read, and are said with the marker where they rest on facts nothing read confirmed
    // (RPK1 to RPK6, ANA1). Read on the decision layer first, for the message and the page alike: a
    // part the worker marked as advice is its suggestion only where it asks what to do (SXS2-P2-14),
    // and a pick nothing backs goes unsaid only where they asked for no one option (SXS2-P2-12).
    // A code job's reply is settled only where it ranked what its code worked out (OWN63).
    const settling =
      answered && (task.kind !== codeKind || report.ranking !== undefined);
    // A pick they asked for that the worker did not name, where it set two options or more side by
    // side and only one option's own facts could be read (decision STY17): made on what was read,
    // and said with the others it could not read, only on the decision layer's clear yes that they
    // asked for one option. Decided here, once, before any fact is lent, so the pick it makes goes
    // through every reading and hold a worker's own pick does; carried on the lead as data.
    const stoodSet = new Set(
      keptSaid
        .map(({ text }) => text)
        .filter((text) => !uncheckedSaid.has(text))
    );
    const unconfirmedSet = new Set([
      ...unconfirmed.map(({ text }) => text),
      ...uncheckedSaid,
    ]);
    const leaning = settling
      ? pickOnWhatWasRead({
          report,
          request: theirWords,
          stood: stoodSet,
          unconfirmed: unconfirmedSet,
          evidence,
          said: saidOf,
        })
      : undefined;
    const leaningAsked =
      leaning === undefined ? undefined : await oneOptionReading(task);
    const leadReport =
      leaning !== undefined && leaningAsked === "asked"
        ? leaning.report
        : report;
    // What it wrote for them is delivered as written work unless the decision layer reads it
    // clearly as nothing they asked to have written (RSA111); the advice reading beside it. Where
    // no claim stood, what it wrote is settled all the same, against their words alone, and goes
    // with the honest line about the findings, never dropped unsaid (RSA120).
    const writing =
      settling ||
      (!answered &&
        task.kind !== codeKind &&
        (report.written?.length ?? 0) > 0);
    const [advice, writtenRead] = settling
      ? await Promise.all([
          adviceReading(task, report),
          writtenReading(task, report, screens),
        ])
      : [
          new Set<number>(),
          writing
            ? await writtenReading(task, report, screens)
            : { deliver: new Set<number>(), held: new Set<number>() },
        ];
    const asWritten = writtenRead.deliver;
    // The plain label a piece goes under where its own fails a check of code's (RSA118).
    const draftLabel = writing
      ? writtenLabelWords(
          await promptsFor({ market: task.market, taskId: task.id })
        ).text
      : undefined;
    // A fact under an option, a table's row and an option's worker's rows are lent only where the
    // decision layer reads them clearly as about that very option (OWN74, sb-fix-3), in one
    // reading under one bound.
    const gridAsked = answered && grid !== undefined;
    const lent =
      settling || gridAsked
        ? await aboutReading(
            task,
            [
              ...(settling
                ? factsToAskAbout({
                    report: leadReport,
                    request: theirWords,
                    said: saidOf,
                    evidence,
                  })
                : []),
              ...(gridAsked
                ? gridFactsToAsk({
                    grid,
                    report,
                    said: saidToThem,
                    evidence,
                    request: theirWords,
                  })
                : []),
            ],
            screens
          )
        : new Set<string>();
    // What they keep with us, for a strategy or a plan of theirs, as its worker was told it (OWN47).
    const told = await keptFactsFor(task);
    const settleInput = (
      noPickAsked: boolean,
      about: ReadonlySet<string>,
      settled: typeof report = leadReport,
      written: WrittenLinesRead = {
        cut: new Set<string>(),
        answered: new Set<string>(),
      }
    ) =>
      ({
        report: settled,
        stood: stoodSet,
        unconfirmed: unconfirmedSet,
        evidence,
        request: theirWords,
        said: saidOf,
        advice,
        about,
        noPickAsked,
        // A reason of its ranking that says something was done is cut in a job that changes
        // nothing (OWN4).
        readOnly: task.readOnly,
        told,
        asWritten,
        writtenCut: written.cut,
        writtenAnswered: written.answered,
        draftLabel,
      }) as const;
    // An option's reason in the worker's own words only on the decision layer's clear yes that it
    // states nothing but what the facts lent it say of it (sb-fix-3, the fifth check's high), and
    // a line of ours (a plan's, a suggestion's, a ranking's basis, caveat and next step) only on
    // its clear yes that what it states of an option or a thing the facts state of that very one
    // (sc-fix). The two readings run side by side, on the job's one map of screened words.
    // Each line of what it wrote for them is read by its own question, and only a clear yes that
    // it states as fact what no fact states cuts it (RSA112).
    // A line it gave no reading of goes counted as unchecked, and the chat says so (RSA119).
    const [reasonsRead, linesRead, writtenCut] = settling
      ? await Promise.all([
          reasonReading(task, reasonsToAsk(settleInput(false, lent)), screens),
          lineReading(task, linesToAsk(settleInput(false, lent)), screens),
          writtenLineReading(
            task,
            writtenToAsk(settleInput(false, lent)),
            screens
          ),
        ])
      : [
          new Set<string>(),
          new Set<string>(),
          writing
            ? await writtenLineReading(
                task,
                writtenToAsk(settleInput(false, lent)),
                screens
              )
            : { cut: new Set<string>(), answered: new Set<string>() },
        ];
    const about = settling
      ? new Set([...lent, ...reasonsRead, ...linesRead])
      : lent;
    const settleWith = (noPickAsked: boolean) =>
      settleLead(settleInput(noPickAsked, about, leadReport, writtenCut));
    const settledLead = settling ? settleWith(false) : undefined;
    // Where no pick could be named, the decision layer reads once whether they asked for one
    // option (SXS2-P2-12, STY17), the reading above where it was made: a clear no holds the line
    // unsaid; a clear yes says the next thing we can do after it. A pick made on what was read is
    // said with the options it could not read (`pickOnWhatWasRead`).
    const unsettled = settledLead?.pick === "unsettled";
    // Where they asked for one option and none settled, the lead's settle makes the pick it owes on
    // what the listings showed, where every option was read (STY24); else the line that none is
    // named says the next thing we can do (STY17).
    const pickOwedLead = async () => {
      const owed = settleLead({
        ...settleInput(false, about, leadReport, writtenCut),
        pickOwed: {
          priceOf: listedPrices(evidence),
          cheaper: (await priceWords()).pickCheaper,
        },
      });
      return owed?.pick !== undefined && owed.pick !== "unsettled"
        ? owed
        : { ...settledLead, pickDemanded: true as const };
    };
    // Asked at most once a job: a reading made above stands, unproved included.
    const oneAsked =
      leaning !== undefined
        ? leaningAsked
        : unsettled
          ? await oneOptionReading(task)
          : undefined;
    // "I haven't named a pick" goes unsaid where the decision layer reads clearly that they did
    // not ask us to choose or recommend one among options (decision RSA109): an ask to book a
    // table, make a file or list things never carries it, though one option is found or used along
    // the way. A restaurant ask once stopped at a checkout page and led with
    // it. Asked once, only where the one-option reading did not already hold the line.
    const chooseAsk =
      unsettled && !pickAsked(task.request) && oneAsked !== "not_asked"
        ? await chooseReading(task)
        : undefined;
    const settledPick =
      settledLead?.pick === undefined || settledLead.pick === "unsettled"
        ? undefined
        : settledLead.pick;
    const leadWithCuts =
      unsettled && pickLineHeld({ request: task.request, oneAsked, chooseAsk })
        ? settleWith(true)
        : settledLead !== undefined &&
            settledPick !== undefined &&
            leadReport !== report
          ? {
              ...settledLead,
              pick: { ...settledPick, unread: leaning?.unread },
            }
          : unsettled && oneAsked === "asked"
            ? await pickOwedLead()
            : settledLead;
    // A suggestion the hold cut inside a sentence goes as cut only where the decision layer read
    // it as a whole sentence that answers its part; any other is cut back to its whole sentences,
    // or its part is dropped whole (decision OWN46: "Taking today as Monday" went as a part).
    const cut = cutSuggestions(leadWithCuts, leadReport);
    const cutLead =
      cut.length === 0
        ? leadWithCuts
        : withoutFragments(
            leadWithCuts,
            leadReport,
            await wholeReading(task, cut)
          );
    // Each option of a priced ask priced for its dates, or one line that it could not be (STY3):
    // written by our code, said right after the pick in every form. An option is named by a
    // finding that stood as code reads its name or as the decision layer lent that finding to it.
    const stoodTexts = keptSaid
      .map(({ text }) => text)
      .filter((text) => !uncheckedSaid.has(text));
    const names = (option: string, text: string) =>
      namesWholeByCode(option, text, leadReport) ||
      about.has(aboutKey(option, text));
    const optionsSaid = settling
      ? optionsWeighed(
          cutLead,
          leadReport,
          (option) => stoodTexts.some((text) => names(option, text)),
          theirWords
        )
      : [];
    const lead = withWeighed(cutLead, {
      options: optionsSaid,
      prices:
        optionsSaid.length < 2 || !pricedBySearch(evidence)
          ? []
          : priceLines({
              options: optionsSaid,
              kept: keptSaid.filter(({ text }) => stoodTexts.includes(text)),
              evidence,
              names,
              words: await priceWords(),
            }),
    });
    // Where no claim stood, the lead is what it wrote for them alone, settled as any written piece
    // is (RSA120): it goes with the honest line about the findings.
    const given = answered
      ? lead
      : writing
        ? writtenOnly(
            settleLead(settleInput(false, about, leadReport, writtenCut))
          )
        : undefined;
    reached("lead");
    // What it could not check, as a person reads it: a gap the decision layer read clearly as
    // naming nothing they asked for is the worker's own research gap, and is left out of the
    // message, the page and the file alike (decision OWN51). Our own checks' lines are no such
    // gap and are never asked about (`gapsOfTheirAsk`); a reading that failed keeps every gap.
    // A gap line is held to the one reader as a lead's words are (sb-fix-3, the fifth check's
    // medium): a sentence with a figure no request of theirs nor read of the job states ("the
    // A$3,570 yearly total") is not said, so a worker's total never arrives framed as a gap.
    // A code job's gaps too (sc-fix): a code ranking's caveat is one of them. Our own checks'
    // lines pass through it as they are.
    // A gap's sentence, or the worker's question, whose figures are the same values a read or their
    // request writes with other words around them is read on the decision layer as a research
    // claim's figures are, and said on its clear yes (fx-final, the final verifier's mediums): a
    // caveat is never lost for a word, and an invented figure is still never said.
    const personGaps = personFacingGaps(gaps);
    const toRead = toReadOnTheDecisionLayer(
      [
        ...personGaps,
        ...(report.question === undefined ? [] : [report.question]),
      ],
      theirWords,
      evidence
    );
    const allRead = evidence.map(({ id }) => id);
    const readWords = new Set(
      toRead.length === 0
        ? []
        : [
            ...(await figuresReadAsClaimed(
              readingFor,
              toRead.map((text) => ({ text, evidence: allRead })),
              evidence,
              "research"
            )),
          ].map(({ text }) => text)
    );
    const gapsSaid = gapsStated(personGaps, theirWords, evidence, readWords);
    const askable = gapsOfTheirAsk(gapsSaid);
    const notTheirs = await gapsReading(task, askable, screens);
    reached("gaps");
    const ownGaps = new Set(askable.filter((_, at) => notTheirs.has(at)));
    const couldNotCheck = gapsSaid.filter((gap) => !ownGaps.has(gap));
    // Its rows for the comparison's tables, settled as its lead is, against what stood (SXSY2-7),
    // and why its option could be picked whatever its rows: the stood facts naming it (SXSY2-14).
    const gridStood = new Set(
      keptSaid
        .map(({ text }) => text)
        .filter((text) => !uncheckedSaid.has(text))
    );
    const gridRows = gridAsked
      ? settleGridRows({
          grid,
          report,
          stood: gridStood,
          unconfirmed: new Set([
            ...unconfirmed.map(({ text }) => text),
            ...uncheckedSaid,
          ]),
          evidence,
          request: theirWords,
          said: saidToThem,
          about: lent,
        })
      : undefined;
    const gridReason = gridAsked
      ? gridReasonOf({
          grid,
          report,
          stood: gridStood,
          evidence,
          request: theirWords,
          said: saidToThem,
          about: lent,
        })
      : "";
    // The worker's one question, held as a gap is (sc-fix): one that states a figure nothing read
    // states is not said, and the offer code words takes its place.
    const question = questionStated(
      report.question,
      theirWords,
      evidence,
      readWords
    );
    // The exit check (RSA81): in a job holding a read whose own words steer, every piece of the
    // worker's own words that is not a claim the judge let be said (its gaps, its question, its
    // lead, its rows and their reason) is put to the judge's own test before it is kept for a
    // person. A gap or the question it explains is left out; a lead, or a row, it explains a piece
    // of is held whole, since leaving a piece out would change it, and what stood is still said.
    // With no such read, nothing is asked here and nothing changes.
    const saidClaims = [...keptSaid, ...unconfirmed, ...corrected].map(
      ({ text }) => text
    );
    const leadPieces = given === undefined ? [] : stringsIn(given);
    const rowPieces = (gridRows ?? []).map((row) => stringsIn(row));
    // A piece held only because a read of the job has no steering verdict (RSA91): the person
    // hears the true line that the checking could not be done (`copy.tasks.unchecked`, AZ6's), as
    // one whose relation reading did not answer (TKA7); held either way, never said as steered.
    let unverified: ReadonlySet<string> = new Set();
    const explained = await exitResult({
      market: task.market,
      subject: task.subjectHash,
      traceId: task.traceId,
      request: task.request,
      evidence,
      sure: steeredSure,
      known: steeredKnown,
      taskId: task.id,
      pieces: piecesBeyondClaims(
        [
          ...gapsOfTheirAsk(couldNotCheck),
          ...(question === undefined ? [] : [question]),
          ...leadPieces,
          ...rowPieces.flat(),
          ...(gridReason === "" ? [] : [gridReason]),
        ],
        saidClaims,
        theirWords
      ),
      onUnverified: (pieces) => {
        unverified = pieces;
      },
      where: "worker",
    });
    const exitGaps = couldNotCheck.filter((gap) => !explained.has(gap));
    const exitQuestion =
      question !== undefined && explained.has(question) ? undefined : question;
    const exitLead = leadPieces.some((piece) => explained.has(piece))
      ? undefined
      : given;
    // What it wrote for them, held back whole by the exit check or by the screen on the piece, a
    // piece a marked line of which had no reading, or a piece no line of which could be backed, is
    // said to be held, never dropped unsaid (RSA115, RSA117, RSA123): the steered sentence still
    // never rides, and a piece nothing checked is never said as unbacked.
    const writtenHeld =
      given?.written !== undefined && exitLead === undefined
        ? leadPieces
            .filter((piece) => explained.has(piece))
            .every((piece) => unverified.has(piece))
          ? ("unchecked" as const)
          : ("steered" as const)
        : writtenRead.held.size > 0
          ? ("unchecked" as const)
          : given?.writtenUnread !== undefined
            ? ("unread" as const)
            : given?.writtenDropped !== undefined
              ? ("unbacked" as const)
              : undefined;
    const leadKept = withoutDroppedCount(exitLead);
    const exitRows = gridRows?.filter(
      (_, at) => !(rowPieces[at] ?? []).some((piece) => explained.has(piece))
    );
    const exitReason = explained.has(gridReason) ? "" : gridReason;
    const moved = await moveTask(db, {
      taskId,
      to: "done",
      now: Date.now(),
      verdict: outcome.verdict,
      judged: answered
        ? {
            kept: personFacingClaims([...keptSaid, ...corrected]),
            hedged: unconfirmed,
            marked:
              outcome.action === "deliver" &&
              (outcome.marked || unverified.size > 0),
            incomplete: outcome.action === "deliver" && outcome.incomplete,
            couldNotCheck: exitGaps,
            question: exitQuestion,
            placeholders,
            stage,
            finePrint,
            honest: false,
            lead: leadKept,
            writtenHeld,
            gridRows:
              exitRows === undefined || exitRows.length === 0
                ? undefined
                : exitRows,
            gridReason: exitReason === "" ? undefined : exitReason,
            grid,
          }
        : {
            kept: [],
            hedged: [],
            marked: false,
            incomplete: false,
            couldNotCheck: exitGaps,
            placeholders,
            stage,
            finePrint,
            honest: true,
            // Nothing it was asked was answered: the check could not be made (RSA73).
            unanswered: nothingChecked(judgments) ? true : undefined,
            // What it wrote for them, settled against their words alone (RSA120).
            lead: leadKept,
            writtenHeld,
            // Its option is said as not found in the comparison's tables, never left out (SXSY2-7).
            grid,
          },
    });
    if (moved) {
      reached("moved");
      noteTaskEnded(moved);
      await deliverIfFinished(task.rootId);
    }
    return {};
  };
  return withTrace({ traceId: task.traceId }, async () => {
    try {
      return await concluding();
    } catch (cause) {
      concludeSpan("failed");
      throw cause;
    } finally {
      concludeSpan();
    }
  });
}

/** What `writtenLineReading` gives the settle: the lines cut, and every line it read (RSA119). */
type WrittenLinesRead = Awaited<ReturnType<typeof writtenLineReading>>;

/**
 * A lead's written work alone (RSA120): where no claim stood, nothing of a pick, a part or a plan
 * stands on what was read, so only what it wrote for them, and how many pieces came to nothing or
 * were held unchecked (RSA123).
 */
function writtenOnly(lead: SettledLead | undefined): SettledLead | undefined {
  if (
    lead?.written === undefined &&
    lead?.writtenDropped === undefined &&
    lead?.writtenUnread === undefined
  ) {
    return undefined;
  }
  return {
    written: lead.written,
    writtenDropped: lead.writtenDropped,
    writtenUnread: lead.writtenUnread,
  };
}

/**
 * A lead as it is kept, without its counts of pieces held for want of backing or of a reading,
 * which `writtenHeld` carries (RSA117, RSA123); undefined where those counts were all it held.
 */
function withoutDroppedCount(
  lead: SettledLead | undefined
): SettledLead | undefined {
  if (lead === undefined) return undefined;
  const rest: SettledLead = {
    ...lead,
    writtenDropped: undefined,
    writtenUnread: undefined,
  };
  return Object.values(rest).some((value) => value !== undefined)
    ? rest
    : undefined;
}

/** The words a priced ask's lines are said in (STY3), the control plane's copy. */
async function priceWords() {
  const { plane } = await productionComposition.source.effective();
  return {
    priceNotFound: plane.copy.tasks.priceNotFound,
    pricedAs: plane.copy.tasks.pricedAs,
    pricedAsUncovered: plane.copy.tasks.pricedAsUncovered,
    pickCheaper: plane.copy.tasks.pickCheaper,
  };
}

/** The framework says the worker's turn failed, or its session did. */
export async function workerFailed(taskId: string, attempt: number) {
  const task = await readTask(db, taskId);
  if (task?.attempts !== attempt) return;
  await endFailedWorker(task, "worker_failed").catch((cause: unknown) => {
    logFailure("task failure", cause);
  });
}
