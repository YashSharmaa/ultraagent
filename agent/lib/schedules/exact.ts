/**
 * Reminders at their exact time (GAP-30, decision NL12). The dispatcher ticks once a minute, so
 * "remind me in 2 minutes" arrived at 3, and any reminder could be up to a minute late. Now each
 * one-off or recurring reminder due within the next tick gets a timer in this process for its very
 * moment, and the moment it fires the dispatcher runs as it would on its tick. Every claim there
 * is atomic, so the tick that comes after finds nothing left to send, and stays the backstop for a
 * timer this process did not live to fire. Only a process that runs the dispatcher's tick can arm
 * one: a reminder set on an agent replica is sent by the scheduler's next tick, up to a minute late.
 */
import type { ScheduleToFn } from "eve/schedules";
import { listRemindersDueBefore } from "@db/services/scheduled-agent-jobs";
import { logFailure } from "../messaging/trace";

/** A reminder due this soon is armed now. Past it, a later tick arms it. */
const armAheadMs = 70_000;

/** The handle the dispatcher last ran with in this process, which a timer runs it with again. */
let dispatcherTo: ScheduleToFn | undefined;
/** Timers set in this process, by schedule and moment, so each is set once. */
const armed = new Map<string, ReturnType<typeof setTimeout>>();

/** The dispatcher itself, handed in by it, so this module needs no import of it. */
type Dispatch = (
  to: ScheduleToFn
) => Promise<{ readonly runs: number; readonly reports: number }>;
let dispatchWith: Dispatch | undefined;

/** The dispatcher says it ran, with what, so a timer can run it the same way. */
export function noteDispatcher(to: ScheduleToFn, dispatch: Dispatch) {
  dispatcherTo = to;
  dispatchWith = dispatch;
}

/** A timer for this reminder's moment, unless one is set or it is not due within the next tick. */
export function armReminder(job: {
  readonly id: string;
  readonly nextRunAt: Date | null;
}) {
  if (!job.nextRunAt) return false;
  const at = job.nextRunAt.getTime();
  const delay = at - Date.now();
  if (delay > armAheadMs) return false;
  const key = `${job.id}:${String(at)}`;
  if (armed.has(key)) return true;
  const timer = setTimeout(
    () => {
      armed.delete(key);
      const to = dispatcherTo;
      const dispatch = dispatchWith;
      // Nothing has ticked in this process yet: the tick sends it, as it always did.
      if (!to || !dispatch) return;
      void dispatch(to).catch((cause: unknown) => {
        logFailure("reminder on time", cause);
      });
    },
    Math.max(0, delay)
  );
  // A timer never keeps a process up that is otherwise done.
  timer.unref();
  armed.set(key, timer);
  return true;
}

/** Each tick: a timer for every reminder due before the next one. */
export async function armRemindersDueSoon(now = Date.now()) {
  const due = await listRemindersDueBefore(new Date(now + armAheadMs)).catch(
    (cause: unknown) => {
      logFailure("reminder arm", cause);
      return [];
    }
  );
  for (const job of due) armReminder(job);
  return due.length;
}
