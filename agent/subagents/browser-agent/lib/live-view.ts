/**
 * Whether a picture of where this job's browser is may go to them now, while the job works
 * (decision PCM5): only in a booking flow as our code holds it (`pictureGoesWhileWorking`). Read
 * from this browser's run, the job's own record and the stage code read off the page, never from
 * anyone's words. A record that cannot be read is no yes: the picture waits, and the job's answer
 * is its one message.
 */
import type { SessionContext } from "eve/context";
import { offerPassIn } from "@core/browser/offer-pass";
import { pictureGoesWhileWorking } from "@core/browser/live-view";
import type { StageOutcome } from "@core/browser/stage";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { runOf } from "./session";

/** Their yes to take a pick further, on this run or the job's record (RR4, W28). */
async function yesOnRecord(
  context: Pick<SessionContext, "session">,
  sessionId: string
) {
  const run = runOf(sessionId);
  if (run.offerPass !== undefined && run.offerPass !== null) return true;
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return false;
  try {
    const ids = [...new Set([identity.taskId, identity.rootId])];
    const evidence = await Promise.all(ids.map((id) => evidenceOfTask(db, id)));
    return evidence.some((items) => offerPassIn(items) !== undefined);
  } catch (cause) {
    logFailure("live view read", cause);
    return false;
  }
}

export async function pictureGoesNow(
  context: Pick<SessionContext, "session">,
  sessionId: string,
  stage: StageOutcome["stage"] | undefined
) {
  const run = runOf(sessionId);
  const commitInReach =
    run.pressed.length > 0 ||
    (run.askedPresses?.length ?? 0) > 0 ||
    run.pendingQuestion !== undefined ||
    Object.keys(run.confirms).length > 0 ||
    run.bookAt !== undefined ||
    run.bookPending !== undefined ||
    // Their details shared with a site, or stand-ins typed into a booking's form: a details step
    // of a booking by what this run did there, never by the page's fields alone (PCM5).
    Object.values(run.shared).some((kinds) => kinds.length > 0) ||
    (run.standIns?.length ?? 0) > 0;
  if (pictureGoesWhileWorking({ yesOnRecord: false, commitInReach, stage })) {
    return true;
  }
  return pictureGoesWhileWorking({
    yesOnRecord: await yesOnRecord(context, sessionId),
    commitInReach,
    stage,
  });
}
