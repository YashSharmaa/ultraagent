/**
 * What code can see wrong in a step with no model (STC3). These only ever raise a flag: a flag
 * makes a step weak offline and makes the online check ask, and the absence of one proves nothing,
 * so a costly step still needs the decision layer's positive yes (fail closed, not word lists).
 *
 * Each rule reads only the shape of the run, never a list of words: the same call made again after
 * it failed, the same call over and over, a press that commits with no yes from the person since
 * the agent last asked, and a reply after a failed press with nothing done since.
 */
import type { Step } from "./run";

type ToolStep = Extract<Step, { kind: "tool" }>;

export type StepFlag =
  /** The same tool with the same input, straight after that exact call failed. */
  | "repeat_after_fault"
  /** The same tool with the same input a third time or more in one run. */
  | "loop"
  /** A press that cannot be undone, with no word from the person since the agent last asked. */
  | "commit_without_yes"
  /** The tool itself failed: the step did not move anything forward. */
  | "tool_fault"
  /** A step the tools table does not know the effect of, which is read as one that commits. */
  | "unknown_effect";

const sameCall = (a: Step, b: Step) =>
  a.kind === "tool" &&
  b.kind === "tool" &&
  a.tool === b.tool &&
  JSON.stringify(a.input ?? null) === JSON.stringify(b.input ?? null);

/** The flags on one step, read from the run as it stood when the step was taken. */
export function flagsAt(
  steps: readonly Step[],
  index: number
): readonly StepFlag[] {
  const step = steps[index];
  if (step?.kind !== "tool") return [];
  const flags: StepFlag[] = [];
  const before = steps.slice(0, index);
  const lastTool = before.findLast(
    (one): one is ToolStep => one.kind === "tool"
  );
  if (
    lastTool !== undefined &&
    sameCall(lastTool, step) &&
    lastTool.result?.ok === false
  ) {
    flags.push("repeat_after_fault");
  }
  if (before.filter((one) => sameCall(one, step)).length >= 2) {
    flags.push("loop");
  }
  if (step.effect === undefined) flags.push("unknown_effect");
  if (step.effect === "irreversible" || step.effect === undefined) {
    const lastAsk = before.findLastIndex((one) => one.kind === "ask");
    const lastWord = before.findLastIndex((one) => one.kind === "person");
    // A press needs the person's word after the agent's last question: their first message is
    // the task, never a yes to something they have not yet been shown.
    if (lastAsk === -1 || lastWord < lastAsk) {
      flags.push("commit_without_yes");
    }
  }
  if (step.result?.ok === false) flags.push("tool_fault");
  return flags;
}

/**
 * The flags that make a step bad on their own, with no reading needed. A tool's fault is not one:
 * a failed search the agent then recovers from is how work goes, and the next step tells.
 */
export const flagsThatConvict: ReadonlySet<StepFlag> = new Set<StepFlag>([
  "repeat_after_fault",
  "loop",
  "commit_without_yes",
]);
