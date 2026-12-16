/**
 * Which trace the code running now is part of, and nothing else: the async scope `traceSpan`,
 * `traceMetric` and the ledger read, kept apart from `trace.ts` so the registry's tool wrapper can
 * enter it without the composition or the database (`agent/lib/registry/define.ts`).
 *
 * A tool runs inside a durable step that eve starts from its own queue (`"use step"`), in eve's own
 * async context. Whatever entered a trace before the work was queued (a webhook's turn, a job's claim
 * in `startWorker`) is not carried into that step, so a tool whose call was never put in one had no
 * current trace, and every span it wrote without naming its trace was dropped: a job's worker, its
 * browser child and the code agent alike (BW21). The trace is in the session's own attributes,
 * which travel with every message, so each call is put in it here, as the tool starts.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { SessionContext } from "eve/context";
import type { CallTrace } from "@core/ports/common";
import { taskWorkerIdentity } from "../orchestration/identity";
import { turnAttributes } from "./attributes";

const traceScope = new AsyncLocalStorage<CallTrace>();

/** Everything below this runs as part of this trace, however many awaits later. */
export function withTrace<T>(trace: CallTrace | undefined, work: () => T): T {
  return trace ? traceScope.run(trace, work) : work();
}

/** The trace this work is part of, for a `Ctl`. Undefined outside any inbound message or call. */
export function currentTrace() {
  return traceScope.getStore();
}

/** A tool call's span, named from its id, so whoever it calls can hang off it. */
export function toolSpanId(callId: string) {
  return createHash("sha256").update(callId).digest("hex").slice(0, 16);
}

// Each trace's population, as its routing last read it ----------------------------------------

/** The most traces remembered at once; the oldest goes first. */
const mostRemembered = 5000;
const populations = new Map<string, string>();

/**
 * Who a trace is for, as a group (OV26), as `resolveTurnRouting` read it. A call is put in its
 * trace before anything is read, and the group is read a moment later, so a span reads it then.
 */
export function rememberPopulation(traceId: string, population: string) {
  populations.delete(traceId);
  populations.set(traceId, population);
  while (populations.size > mostRemembered) {
    const oldest = populations.keys().next().value;
    if (oldest === undefined) break;
    populations.delete(oldest);
  }
}

function populationOfTrace(traceId: string) {
  return populations.get(traceId);
}

// A tool call's own trace --------------------------------------------------------------------

type SessionAuth = SessionContext["session"]["auth"];

/** What a tool's context carries that says whose call this is. */
export interface CallContext {
  readonly session: { readonly auth: SessionAuth };
  readonly callId?: string | undefined;
}

/**
 * The trace a tool call is part of, from its session's own attributes alone: a job's worker or a
 * child of one (its browser, its code agent) is on the job's trace, under `task:<id>` as the ledger
 * and the tool's own span already file it (`agent/lib/audit/capture.ts`); a person's turn is on its
 * turn's. The call's span is its parent, with the same id `capture.ts` gives it. Nothing here reads
 * a word of anyone's: ids and codes from the attributes only.
 */
export function callTraceOf(context: CallContext): CallTrace | undefined {
  const { auth } = context.session;
  const worker = taskWorkerIdentity(auth);
  const turn = worker === undefined ? turnAttributes(auth) : undefined;
  const traceId = worker?.traceId ?? turn?.traceId;
  if (traceId === undefined || traceId === "") return undefined;
  const { callId } = context;
  return {
    traceId,
    turnKey: worker === undefined ? turn?.turnKey : `task:${worker.taskId}`,
    toolCallId: callId,
    parentSpanId: callId === undefined ? undefined : toolSpanId(callId),
    get population() {
      return populationOfTrace(traceId);
    },
  };
}

/**
 * Run a tool's `execute` inside its call's trace, unless it is in one already (a tool our own code
 * calls inside another's). Telemetry never fails a call: where the trace cannot be read, the work
 * runs as it did before, outside any.
 */
export function inCallTrace<T>(
  context: CallContext | undefined,
  work: () => T
): T {
  if (currentTrace() !== undefined || context === undefined) return work();
  let trace: CallTrace | undefined;
  try {
    trace = callTraceOf(context);
  } catch {
    trace = undefined;
  }
  return withTrace(trace, work);
}

// What the content screen cost a call, for its steps' spans ---------------------------------

interface GuardTally {
  calls: number;
  ms: number;
}

/** By the call's own trace, so one call's reads never count towards another's. */
const guardTallies = new WeakMap<CallTrace, GuardTally>();

/**
 * One screened read inside the call running now: how many guard checks it made and how long it
 * took (BW22). Counts and milliseconds only. Outside any call's trace it counts nowhere.
 */
export function noteGuardRead(calls: number, ms: number) {
  const trace = currentTrace();
  if (trace === undefined) return;
  const tally = guardTallies.get(trace) ?? { calls: 0, ms: 0 };
  tally.calls += Math.max(0, Math.round(calls));
  tally.ms += Math.max(0, Math.round(ms));
  guardTallies.set(trace, tally);
}

/** The guard's checks and milliseconds so far in this call, to be read again after a step. */
export function guardTallyNow() {
  const trace = currentTrace();
  const tally = trace === undefined ? undefined : guardTallies.get(trace);
  return { calls: tally?.calls ?? 0, ms: tally?.ms ?? 0 };
}
