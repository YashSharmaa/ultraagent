/**
 * A job's end, written on its errand as it happens (decision ER1): how it ended, and its plan gone
 * with it, their words, unless it stopped short in a way a "keep going" or "try again" can pick up,
 * which keeps the plan until the offer to do that is taken or runs out. Never throws.
 */
import type { TaskStopReason } from "@core/orchestration/task";
import { db } from "@db";
import {
  labelWithin,
  labelsMatch,
  sharedLabelWords,
} from "@core/errands/model";
import {
  errandOfSource,
  errandsOfConversation,
  markErrandEnded,
} from "@db/services/errands";
import type { ErrandRow } from "@db/services/errands";
import { madeFilesOfTreesSince } from "@db/services/files";
import { providerIdOfInbound, providerIdsOfTurn } from "@db/services/messaging";
import type { TaskRow } from "@db/services/tasks";
import { logFailure, recordTag } from "../messaging/trace";
import { sameAskAsJob } from "./same-ask";

/** What a person stopped, or what stopped for their safety, is never offered back. */
const notOfferedBack: ReadonlySet<TaskStopReason> = new Set([
  "asked",
  "stopped",
  "erased",
  "crisis",
  "age",
  // The content screen held its code: a try again would be refused the same way (S18).
  "screen_hold",
  // Its own turn answered what it was for (OJ-1): nothing to take up again, so its plan goes.
  "answered_in_turn",
  // Its work needed the network its machine never has: a try again meets the same (PPR6).
  "no_network",
  // Handed to a research job, which carries its errand on (ONP5).
  "handed_on",
]);

/**
 * The channel's ids for the messages a job was started from: the burst of the turn that started it,
 * the ones it answers by our ids (SXS2-P1-1) and the one its answer is threaded to. A read that
 * fails proves nothing, so nothing is closed by it.
 */
async function messagesOfJob(task: TaskRow): Promise<ReadonlySet<string>> {
  try {
    const [ofTurn, own] = await Promise.all([
      task.originTurnKey === null
        ? []
        : providerIdsOfTurn(db, task.originTurnKey),
      Promise.all(
        task.ownMessageIds
          .filter((id) => /^\d+$/u.test(id))
          .map((id) => providerIdOfInbound(db, BigInt(id)))
      ),
    ]);
    return new Set(
      [...ofTurn, ...own, task.originMessageId ?? undefined].filter(
        (id): id is string => id !== undefined && id !== ""
      )
    );
  } catch (cause) {
    logFailure("errand settle asked", cause);
    return new Set();
  }
}

/**
 * Which loose ends may be the job's own ask, to be read (OWN208, OWN234): on us, kept on the
 * message a job was started from, and sharing two of its words. Only a pre-filter: two shared words
 * are no proof ("Send Delhi flight receipt to accountant" beside "Delhi Friday flight"), so a loose
 * end it picks closes only on the decision layer's clear yes (`sameAskAsJob`).
 */
export function mayBeSameAsk(
  loop: Pick<ErrandRow, "label" | "waitingOn" | "originMessageId">,
  jobLabel: string,
  asked: ReadonlySet<string>
) {
  return (
    loop.waitingOn === "us" &&
    loop.originMessageId !== null &&
    asked.has(loop.originMessageId) &&
    sharedLabelWords(loop.label, jobLabel) >= 2
  );
}

export function settleErrandOfTask(task: TaskRow) {
  if (task.id !== task.rootId) return;
  void (async () => {
    const errand = await errandOfSource(db, { kind: "job", sourceId: task.id });
    if (errand?.endedAt !== null) return;
    const outcome =
      task.status === "done"
        ? "done"
        : task.status === "failed"
          ? "failed"
          : "cancelled";
    // A finished job that made a file keeps its plan too (SCP3): its check may hold a document it
    // made, and the offer to make it again without the page it rested on starts from this plan.
    // The sweep that clears a plan no open offer can restart takes it once none stands. A read
    // that fails keeps none, as before: no offer is made of a plan that is gone.
    const madeFile =
      outcome === "done" &&
      (
        await madeFilesOfTreesSince(db, [
          { rootId: task.id, since: task.createdAt },
        ]).catch(() => [])
      ).length > 0;
    const keepPlan =
      madeFile ||
      (outcome !== "done" &&
        !(task.stopReason !== null && notOfferedBack.has(task.stopReason)));
    const now = task.finishedAt?.getTime() ?? Date.now();
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome,
      keepPlan,
      now,
    });
    // A loose end the reading after a turn kept under this job's name is this job, and ends with
    // it, however it was worded (XB5): its words all in the job's, so the job is all of it. One
    // that holds more than the job ("Send Delhi flight receipts to accountant" beside the job
    // "Delhi flight") stays theirs, where the rule before closed it as done (ON-SAME-MATTER-A).
    const loops = (
      await errandsOfConversation(db, {
        conversationId: errand.conversationId,
        endedSince: new Date(now),
      })
    ).filter((loop) => loop.kind === "loop" && loop.endedAt === null);
    // One kept on us by the turn of the very message the job started from, sharing two of its
    // words, may be that ask too, however its words fell ("savings account rates" beside "SBI, HDFC
    // and ICICI savings rates", OWN208); it ends with the job only on the decision layer's clear
    // yes that it is the same ask (OWN234), since two words also join another promise about the
    // same matter ("Send Delhi flight receipt to accountant" beside "Delhi Friday flight",
    // ON-SAME-MATTER-A). Something they owe, or a loose end with no message of its own on record,
    // is not read this way.
    const asked = await messagesOfJob(task);
    const within = loops.filter((loop) =>
      labelWithin(loop.label, errand.label)
    );
    const candidates = loops.filter(
      (loop) =>
        !within.includes(loop) && mayBeSameAsk(loop, errand.label, asked)
    );
    const same = await sameAskAsJob({
      job: errand.label,
      looseEnds: candidates.map((loop) => ({
        label: loop.label,
        waitingOn: "us" as const,
      })),
      market: task.market,
      channel: task.channel,
      subjectHash: task.subjectHash,
      turnKey: task.originTurnKey ?? undefined,
      taskId: task.id,
    });
    const ending = [
      ...within,
      ...candidates.filter((_, at) => same[at] === true),
    ];
    // What the rule before would have closed and this keeps open, counted on the turn that
    // started the job, as a code: the price of the narrower close, which nobody has measured.
    const keptOpen = loops.filter(
      (loop) => !ending.includes(loop) && labelsMatch(loop.label, errand.label)
    ).length;
    if (keptOpen > 0 && task.originTurnKey !== null) {
      recordTag(
        task.originTurnKey,
        "loop_kept_open",
        keptOpen === 1 ? "1" : keptOpen <= 5 ? "2_5" : "gt_5"
      );
    }
    await Promise.all(
      ending.map((loop) =>
        markErrandEnded(db, { errandId: loop.id, outcome, now })
      )
    );
  })().catch((cause: unknown) => {
    logFailure("errand settle", cause);
  });
}
