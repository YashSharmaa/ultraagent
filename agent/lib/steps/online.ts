/**
 * The online step check, wired into a tool's approval (VR item 3; decisions STC4, STC9, WVR1 to
 * WVR4). Before a costly step that would otherwise go without a question, Jev reads the step
 * against the person's words and what the turn has done so far, and the step goes only on a
 * positive reading with no flag from the code. Anything else asks the person: no reading in time,
 * a reading of unsure or wrong, a loop, a repeat of a call that just failed. It can only add a
 * question, never take one away, and it never refuses on its own.
 *
 * On at `internal` only (FD1): the check carries the turn's words and the tools' results to the
 * decision model, which policy lets read them above `internal` only once a zero-retention
 * agreement is recorded on its declaration. Counted by its decision and reason alone.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import controlPlane from "@config/control-plane";
import { stepCheckOnline, stepPolicy } from "@config/settings";
import { productionComposition } from "@compose/production";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import type { JsonValue } from "@core/control-plane/types";
import type { SavedReach } from "@core/safety/saved-text";
import { checkBeforeStep } from "@core/steps/check";
import type { StepCheck } from "@core/steps/check";
import type { Step, StepEffect } from "@core/steps/run";
import { stepsFromCalls } from "@core/steps/trail";
import type { ObservedCall } from "@core/steps/trail";
import type { TurnAttributes } from "../messaging/attributes";
import { logFailure, traceMetric } from "../messaging/trace";

/** A tool's effect from the tools table; a tool it does not list is read as one that commits. */
function effectOfTool(tool: string): StepEffect | undefined {
  return toolEntryOf(controlPlane, tool)?.effectClass;
}

/**
 * The calls each turn has made so far, by our own turn key, as the framework recorded them when
 * each settled (`agent/hooks/step-trail.ts`). The framework hands an approval no view of the
 * session, so the hook keeps it here, in this process. A turn that resumed on another replica
 * finds none, and the check then reads the step against the person's words alone: fewer flags,
 * never fewer questions than without the check (WVR2).
 */
const trails = new Map<string, readonly ObservedCall[]>();
const trailLimit = 500;

export function noteTurnCalls(turnKey: string, calls: readonly ObservedCall[]) {
  trails.delete(turnKey);
  trails.set(turnKey, calls.slice(-60));
  const oldest = trails.keys().next().value;
  if (trails.size > trailLimit && oldest !== undefined) trails.delete(oldest);
}

/** The steps this turn has taken before the call being judged. */
function turnSteps(turnKey: string, except?: string): Step[] {
  return stepsFromCalls(trails.get(turnKey) ?? [], effectOfTool, except);
}

/** Whether the check runs in this market: by its status, `internal` alone today (FD1). */
async function stepCheckOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.status === "internal"
    ? stepCheckOnline.byStatus.internal
    : stepCheckOnline.byStatus.otherwise;
}

/**
 * Which calls the check reads: a costly step (anything but a read) whose approval would not ask
 * anyway, and that reaches beyond them. One that always asks gets the person's yes whatever the
 * check says (STC4), so reading it would only cost a call and the wait; one that only comes back to
 * them, such as a plain reminder, sets with no question by decision Y1 and the founders' own rule.
 */
export function stepCheckApplies(
  tool: string,
  alwaysAsks: boolean,
  reach: SavedReach = "anywhere"
) {
  return !alwaysAsks && reach === "anywhere" && effectOfTool(tool) !== "read";
}

/** What the approval does with a check: only a positive reading lets the call go unasked. */
export function stepCheckAsks(check: StepCheck) {
  return check.decision !== "proceed";
}

/**
 * The check before one call, or undefined where it does not run. Never throws: a failure is a
 * reading that did not come back, which asks (fail closed).
 */
export async function checkTurnStep(input: {
  readonly turn: TurnAttributes;
  readonly tool: string;
  readonly toolInput: JsonValue;
  readonly callId: string | undefined;
  /** The person's own words this turn: the task the step is read against, read only when on. */
  readonly task: () => Promise<string>;
}): Promise<StepCheck | undefined> {
  const { turn } = input;
  try {
    if (!(await stepCheckOn(turn.market))) return undefined;
  } catch (cause) {
    logFailure("step check switch", cause);
    return undefined;
  }
  const task = await input.task().catch((cause: unknown) => {
    logFailure("step check words", cause);
    return "";
  });
  const next: Step = {
    kind: "tool",
    tool: input.tool,
    input: input.toolInput,
    effect: effectOfTool(input.tool),
  };
  // A registry this process cannot read is no reading, which asks the person first.
  const check = await Promise.resolve(turn)
    .then(turnPrompts)
    .then((prompts) =>
      checkBeforeStep({
        task: task.trim() === "" ? "(no words this turn)" : task.slice(0, 4000),
        history: turnSteps(turn.turnKey, input.callId),
        next,
        llm: productionComposition.stackFor(turn.market).llm,
        prompts,
        ctl: {
          market: turn.market,
          signal: AbortSignal.timeout(stepPolicy.deadlineMs + 500),
          correlationHash: turn.subjectHash,
          trace:
            turn.traceId === undefined
              ? undefined
              : { traceId: turn.traceId, artifactSet: prompts.set },
        },
        policy: stepPolicy,
      })
    )
    .catch((cause: unknown): StepCheck => {
      logFailure("step check", cause);
      return {
        decision: "ask",
        reason: "no_reading",
        asked: true,
        ms: 0,
        inputTokens: 0,
        outputTokens: 0,
      };
    });
  traceMetric("steps.check", 1, {
    market: turn.market,
    outcome: check.decision,
    kind: check.reason,
  });
  if (check.asked) {
    traceMetric("steps.check_ms", check.ms, {
      market: turn.market,
      outcome: check.decision,
    });
  }
  return check;
}
