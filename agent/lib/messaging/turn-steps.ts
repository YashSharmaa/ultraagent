/**
 * How many model calls a person-facing turn has made, so a loop of tool calls has an end. Eve
 * asks for the model before every call, and past `abuseLimits.chatTurn.modelCalls` the call goes
 * on the tool-free reply route, so the model has to answer in words (decision AB5). A worker has
 * its own step and money limits (`core/orchestration/limits.ts`) and is not counted here.
 *
 * Counted in this process only. A turn that moves to another replica midway starts its count
 * again there, so the cap is per process, which is a stated limit and not a hole: the route's
 * time budget and the person's spend ceiling still hold across replicas.
 */
import { abuseLimits } from "@core/abuse/limits";

/** Enough for every turn in flight on one process, and old ones fall off first. */
const remembered = 5000;
const calls = new Map<string, number>();

/** Counts this call, and says whether the turn is past its cap with it. */
export function pastChatTurnCap(turnKey: string) {
  const made = (calls.get(turnKey) ?? 0) + 1;
  calls.delete(turnKey);
  calls.set(turnKey, made);
  if (calls.size > remembered) {
    const [oldest] = calls.keys();
    if (oldest !== undefined) calls.delete(oldest);
  }
  return made > abuseLimits.chatTurn.modelCalls;
}

/**
 * Tools quick enough that the answer after them never waits on them: writing something down, the
 * clock, the guide (decision FI12). Anything else, a search, a page, a browser, a file, is a wait
 * worth "One sec." if it runs long.
 */
const quickTools =
  /^(?:schedules-(?:create|update|answer|list)|set_time_zone|voice_replies|time_at|what_i_can_do|read_parked|ask_question|[\w-]+__(?:save|correct|remove|forget|search|read|list)_memory|personal_info__(?:update|read))$/u;

/** A turn's tools that take time, by call, while they run. */
const slowCalls = new Map<string, Set<string>>();

/** A tool was asked for on this turn. Only a slow one is counted. */
export function noteToolRequested(
  turnKey: string,
  callId: string,
  name: string | undefined
) {
  if (name !== undefined && quickTools.test(name)) return;
  const running = slowCalls.get(turnKey) ?? new Set<string>();
  running.add(callId);
  slowCalls.delete(turnKey);
  slowCalls.set(turnKey, running);
  if (slowCalls.size > remembered) {
    const [oldest] = slowCalls.keys();
    if (oldest !== undefined) slowCalls.delete(oldest);
  }
}

/** It came back, however it ended. */
export function noteToolSettled(turnKey: string, callId: string) {
  const running = slowCalls.get(turnKey);
  running?.delete(callId);
  if (running?.size === 0) slowCalls.delete(turnKey);
}

/** Whether something slow is running on this turn now, so a reply really is waiting on it. */
export function slowToolRunning(turnKey: string) {
  return (slowCalls.get(turnKey)?.size ?? 0) > 0;
}

/** A turn that ended takes its count with it. */
export function forgetToolsOf(turnKey: string) {
  slowCalls.delete(turnKey);
}
