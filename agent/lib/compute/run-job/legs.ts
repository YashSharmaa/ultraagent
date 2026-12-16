/**
 * A code job's legs (decision XH2). A worker runs one leg, 15 minutes, as every worker does. A long
 * job inside it that is still making progress when the leg ends goes on into the next: its task's
 * deadline is moved on by a leg, up to the ceiling its market's status sets from when the job began
 * (`codeJobCeilingMs`), so a 20-minute analysis is not stopped at 15. "Making progress" is the
 * job's own files: its output or its progress file written within the last leg. A job that has
 * written nothing for a whole leg is not carried on. Its machine's wall clock is sized from that
 * ceiling too (`capsFor` in `machine-sandbox.ts`), and past it the machine is replaced and the job
 * picked up from its last copy (HX165). Reached only from `run_job`'s steps.
 */
import { db } from "@db";
import { extendTaskDeadline } from "@db/services/tasks";
import { ownEntry } from "@core/control-plane/decide";
import { codeJobCeilingMs } from "@core/control-plane/compute-limits";
import { workerKinds } from "@core/orchestration/kinds";
import { productionComposition } from "@compose/production";

/** One leg: a code worker's own deadline. */
export const legMs = workerKinds.code.deadlineMs;

/** When a code job begun at `createdAt` in this market must end, whatever its legs: undefined where none runs. */
async function codeJobEndsBy(task: {
  readonly market: string;
  readonly createdAt: Date;
}) {
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, task.market);
  const ceilingMs =
    market === undefined ? undefined : codeJobCeilingMs(market.status);
  return ceilingMs === undefined
    ? undefined
    : task.createdAt.getTime() + ceilingMs;
}

/**
 * The next leg of a code job whose leg is over while its long job still makes progress: its new
 * deadline, or undefined when it has none left (the ceiling reached, the job quiet a whole leg, or
 * the task no longer open). A step run again finds the deadline already moved and moves it no more.
 */
export async function nextLegOf(
  task: {
    readonly id: string;
    readonly market: string;
    readonly kind: string;
    readonly createdAt: Date;
    readonly deadlineAt: Date;
  },
  input: { readonly now: number; readonly quietMs: number | undefined }
) {
  if (task.kind !== "code") return undefined;
  if (input.quietMs === undefined || input.quietMs >= legMs) return undefined;
  const endsBy = await codeJobEndsBy(task);
  if (endsBy === undefined) return undefined;
  const from = task.deadlineAt.getTime();
  const to = Math.min(endsBy, Math.max(from, input.now) + legMs);
  if (to <= from) return undefined;
  return await extendTaskDeadline(db, {
    taskId: task.id,
    from: task.deadlineAt,
    to: new Date(to),
    now: input.now,
  });
}
