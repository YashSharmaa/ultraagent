/**
 * The code agent's budget, held inside its own run (decision HX44, AD10). A job's money and its
 * steps are checked before the worker's own model calls, never a child's, so a code agent that
 * looped on its machine would have spent on until the person's day ceiling stopped it. So before
 * each of its own calls it is asked where the job stands: what the ledger says went on the job's
 * trace against the job's budget, and the job's deadline. Near either it keeps only what hands
 * back what it has; past either it stops, and leaves the relay room to say so.
 *
 * Tokens are held by eve's `limits.sessionUsage` on top (`codeAgentTokenLimit`), as a backstop that
 * fails the run rather than asking anyone: nobody is in a code job's session to ask.
 */

/** What a call of the code agent may hold: everything, only the hand-back, or nothing at all. */
export type CodeCallDecision =
  | { readonly action: "go" }
  | { readonly action: "wrap_up"; readonly reason: "budget" | "deadline" }
  | { readonly action: "stop"; readonly reason: CodeStopReason };

export type CodeStopReason =
  | "budget"
  | "deadline"
  | "not_running"
  | "superseded"
  | "gone"
  // The session read something that gave an assistant orders, so no code runs for it (GU2, WGD6).
  | "screen_hold";

/** The share of the job's money past which only the hand-back is left. */
const wrapUpShare = 0.8;
/** The time before the job's deadline past which only the hand-back is left. */
const wrapUpBeforeDeadlineMs = 90_000;
/**
 * What the relay keeps for itself: the call that reads the code agent's reply and the one that
 * hands it back, each about a first step's price (`workerKinds.code.firstStepMicros`).
 */
export const relayReserveMicros = 16_000;

export function decideCodeCall(input: {
  readonly now: number;
  readonly status: string;
  readonly attempt: number;
  readonly attempts: number;
  readonly spentMicros: number;
  readonly budgetMicros: number;
  readonly deadlineAt: number;
}): CodeCallDecision {
  if (input.status !== "running")
    return { action: "stop", reason: "not_running" };
  // A later try of the same job holds it now. Nothing goes on on the strength of an old session.
  if (input.attempts !== input.attempt) {
    return { action: "stop", reason: "superseded" };
  }
  const usable = Math.max(0, input.budgetMicros - relayReserveMicros);
  if (input.spentMicros >= usable) return { action: "stop", reason: "budget" };
  if (input.now >= input.deadlineAt)
    return { action: "stop", reason: "deadline" };
  if (input.spentMicros >= usable * wrapUpShare) {
    return { action: "wrap_up", reason: "budget" };
  }
  if (input.now >= input.deadlineAt - wrapUpBeforeDeadlineMs) {
    return { action: "wrap_up", reason: "deadline" };
  }
  return { action: "go" };
}

/**
 * The code agent's tokens, as eve counts them: new input and output in the session's window. A
 * job's money is the real limit; this only stops a run nothing else would.
 */
const codeAgentTokenLimit = {
  newInputTokens: 3_000_000,
  outputTokens: 200_000,
} as const;

export function pastCodeTokenLimit(window: {
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
}) {
  return (
    window.inputTokens - window.cacheReadTokens >=
      codeAgentTokenLimit.newInputTokens ||
    window.outputTokens >= codeAgentTokenLimit.outputTokens
  );
}
