/**
 * A worker that is working says so, on its own row, while it works (decision NL6). Progress used
 * to be written only when a step began or a call ended, so a model call or a page that took a
 * while looked like a dead process, and a browser job had to be given 10 minutes before anyone
 * could tell it had died. Here every model call and tool call a worker or its browser has in
 * flight beats every few seconds, from the process running it, and stops when the call settles.
 * A process that dies stops beating with it, and so does a session the framework has stopped
 * moving, which is the hang of wave 5: a dead browser job is now found within 90 seconds.
 */
import type { SessionContext } from "eve/context";
import { db } from "@db";
import { noteTaskProgress } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";
import { taskWorkerIdentity } from "./identity";

type SessionAuth = SessionContext["session"]["auth"];

/** How often something in flight says so. The sweep calls a worker dead after three missed. */
export const beatEveryMs = 10_000;
/** Nothing in flight lasts longer than a worker's own deadline, so a lost settle cannot beat on. */
const mostBeatMs = 20 * 60_000;

/** What is in flight in this process, by session and call, and the timer beating for each. */
const inFlight = new Map<
  string,
  { readonly timer: ReturnType<typeof setInterval>; readonly until: number }
>();

async function beat(taskId: string) {
  await noteTaskProgress(db, { taskId, now: Date.now() }).catch(
    (cause: unknown) => {
      logFailure("worker beat", cause);
    }
  );
}

/**
 * Something started that the worker will be waiting on: a model call or a tool call, its own or
 * its browser's. It beats now and every few seconds until `settled` says it ended. Outside a
 * worker it does nothing.
 */
export function inFlightStarted(auth: SessionAuth, key: string) {
  const worker = taskWorkerIdentity(auth);
  if (!worker) return false;
  const now = Date.now();
  const existing = inFlight.get(key);
  if (existing) clearInterval(existing.timer);
  const until = now + mostBeatMs;
  const timer = setInterval(() => {
    if (Date.now() > until) {
      settled(key);
      return;
    }
    void beat(worker.taskId);
  }, beatEveryMs);
  // A timer never keeps a process up that is otherwise done.
  timer.unref();
  inFlight.set(key, { timer, until });
  void beat(worker.taskId);
  return true;
}

/** It ended, one way or another: one last beat, and the timer goes. */
export function inFlightSettled(auth: SessionAuth, key: string) {
  settled(key);
  const worker = taskWorkerIdentity(auth);
  if (worker) void beat(worker.taskId);
}

function settled(key: string) {
  const held = inFlight.get(key);
  if (!held) return;
  clearInterval(held.timer);
  inFlight.delete(key);
}

/** The key one call or model run is known by, in one session. */
export function flightKey(sessionId: string, what: string) {
  return `${sessionId}:${what}`;
}
