/**
 * Whether this browser job is look-only (field round 3, FRS3): the person's own words asked for no
 * booking, order or form, and no yes of theirs to our offer covers one (RR4). Then `browser_act`
 * and `fill_stand_ins` refuse any step into a booking flow, and the job ends at the page that
 * answers. Read from the job's own row and evidence, which code wrote, never from a model's words.
 * A job whose row cannot be read is treated as look-only: it fails closed.
 */
import type { SessionContext } from "eve/context";
import { asksToTransact } from "@core/browser/look-only";
import { offerPassIn } from "@core/browser/offer-pass";
import { ownSiteOf } from "@core/browser/domains";
import { db } from "@db";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";

export async function lookOnlyJob(
  context: Pick<SessionContext, "session">
): Promise<boolean> {
  const identity = taskWorkerIdentity(context.session.auth);
  // Not a job's worker (a routine's run, the coordinator's own look): its own gates hold.
  if (!identity) return false;
  try {
    const task = await readTask(db, identity.taskId);
    if (!task) return true;
    if (asksToTransact(task.request)) return false;
    const ids = [...new Set([identity.taskId, identity.rootId])];
    const evidence = await Promise.all(ids.map((id) => evidenceOfTask(db, id)));
    return evidence.every((items) => offerPassIn(items) === undefined);
  } catch (cause) {
    logFailure("look-only read", cause);
    return true;
  }
}

/**
 * The sites of the hosts the person typed in the messages this job answers, as the job's own row
 * keeps them (`vouchedHosts`, STY1, STY10): the browser may go to them as well as to its one site.
 * Never its request's words: those hold what a voice note said, an earlier job's words a follow-up
 * carries and a request our code or a model wrote, none of which vouches for a host (section 8).
 * Not a job's worker, or a row that cannot be read, gives none: the one-site rule holds as it was.
 */
export async function sitesOfTheirAsk(
  context: Pick<SessionContext, "session">
): Promise<readonly string[]> {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return [];
  try {
    const task = await readTask(db, identity.taskId);
    return task === undefined
      ? []
      : [...new Set(task.vouchedHosts.map((host) => ownSiteOf(host)))];
  } catch (cause) {
    logFailure("look-only read", cause);
    return [];
  }
}
