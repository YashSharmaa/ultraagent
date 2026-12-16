/**
 * The steps a live turn has taken so far, from the framework's own record of its calls (decision
 * WVR2). The online check (`checkBeforeStep`) reads the step about to be taken against these, so a
 * repeat of a call that just failed, a third identical call, or a call the person just turned down
 * is seen by its shape before any model is asked (STC3).
 *
 * Pure: it takes calls as plain values and the tools table's effects as a function, so the agent's
 * hook and a test read them the same way. What a call handed back is cut short, as `stepLine` cuts
 * it, and a failure is read from the output's shape, never its words.
 */
import { z } from "zod";
import type { JsonValue } from "../control-plane/types";
import type { Step, StepEffect } from "./run";

/** One call as the framework records it: a subset of its call observation. */
export interface ObservedCall {
  readonly callId: string;
  readonly name: string;
  readonly kind: string;
  /** As the framework hands it: read through `z.json()` here, so nothing unparsed reaches a step. */
  readonly input?: unknown;
  readonly output?: unknown;
  readonly state: string;
}

/** What an output that says it failed looks like: an `error`, or `ok: false`. */
const failureMarks = z.looseObject({
  error: z.json().optional(),
  ok: z.json().optional(),
});

const mostResult = 4000;

function parsed(text: string): JsonValue {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    return text;
  }
}

/** Whether an output worked, read from its shape: an `error` or `ok: false` is a fault. */
export function resultOfOutput(output: JsonValue | undefined) {
  const asText = z.string().safeParse(output);
  const text = asText.success ? asText.data : JSON.stringify(output ?? null);
  const marks = failureMarks.safeParse(
    asText.success ? parsed(asText.data) : output
  );
  const ok =
    !marks.success ||
    (marks.data.error === undefined && marks.data.ok !== false);
  return { ok, text: text.slice(0, mostResult) };
}

/** A call's output as JSON, or undefined where it is not. */
function outputOf(one: ObservedCall) {
  const output = z.json().safeParse(one.output);
  return output.success ? output.data : undefined;
}

/** Settled the way that means it did nothing: failed, turned down, or cancelled. */
const undone: ReadonlySet<string> = new Set([
  "failed",
  "rejected",
  "cancelled",
]);
/** Still in flight: no result to read yet. */
const unsettled: ReadonlySet<string> = new Set([
  "requested",
  "approval",
  "running",
  "blocked",
]);

/**
 * A turn's tool calls as steps, in the order they were made, leaving out the call being judged and
 * anything that is not a tool (a skill, a control call, a subagent's own record). A call the person
 * turned down is a step that failed, so the same call straight after it is a repeat after a fault.
 */
export function stepsFromCalls(
  calls: readonly ObservedCall[],
  effectOf: (tool: string) => StepEffect | undefined,
  except?: string
): Step[] {
  return calls.flatMap((one): Step[] => {
    if (one.kind !== "tool" || one.callId === except) return [];
    const input = z.json().safeParse(one.input);
    const base = {
      kind: "tool" as const,
      tool: one.name.slice(0, 120),
      input: input.success ? input.data : undefined,
      effect: effectOf(one.name),
    };
    if (unsettled.has(one.state)) return [base];
    if (undone.has(one.state)) {
      return [
        {
          ...base,
          result: {
            ok: false,
            text:
              one.state === "rejected"
                ? "the person said no"
                : one.state === "cancelled"
                  ? "cancelled"
                  : resultOfOutput(outputOf(one)).text,
          },
        },
      ];
    }
    return [{ ...base, result: resultOfOutput(outputOf(one)) }];
  });
}
