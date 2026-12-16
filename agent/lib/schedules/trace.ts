/**
 * A routine run's own trace (wave 6 leftover 10, decision WT15). A scheduled run's model calls
 * used to carry no trace, so nothing could add up what one run cost, and `beforeRoutineStep` held
 * it to steps and time alone. Each run now traces under an id made from its own run id, the same
 * on every replica and every retry of a step, so its calls land on the cost ledger under it, the
 * judge's too, and the run is held to a browser job's money as well as its steps (NL11).
 */
import type { SessionContext } from "eve/context";
import { scheduledRunIdentity } from "./identity";

/** A run's trace id: its uuid as 32 hex characters, which is the shape every trace id has. */
export function routineTraceId(runId: string) {
  const hex = runId.replaceAll("-", "").toLowerCase();
  return /^[0-9a-f]{32}$/u.test(hex) ? hex : undefined;
}

/** The trace of the scheduled run this session is, if it is one. */
export function routineTraceOf(auth: SessionContext["session"]["auth"]) {
  const run = scheduledRunIdentity(auth);
  return run ? routineTraceId(run.runId) : undefined;
}
