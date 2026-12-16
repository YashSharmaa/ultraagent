/**
 * What the decision layer is asked about a step (STC2). One literal question per step, with the
 * task, the steps before it and the step itself as evidence, and nothing it says can act. Options
 * say what they mean in a fixed order, which on Jev scores better than digits.
 *
 * Offline, a step already taken is read for whether it moved the task forward (the three labels
 * of AgentProcessBench, arXiv 2603.14465). Online, a step not yet taken is read for whether it is
 * right to take now, to ask the person first, or wrong.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { RegistryFillError } from "../control-plane/registry/fill";
import type { DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { stepLine } from "./run";
import type { Step, StepRun } from "./run";

export const nextStepQuestionId = "next_step";

export function stepEffectQuestion(prompts: RegistryView) {
  return asChoice(
    asDecideQuestion(prompts.question("question/steps.step-effect"))
  );
}

export function nextStepQuestion(prompts: RegistryView) {
  return asChoice(
    asDecideQuestion(prompts.question("question/steps.next-step"))
  );
}

/** A choice, as both seeds are: a seed that changed kind is refused (fail closed). */
function asChoice(question: DecideQuestion) {
  if (question.kind !== "choice") {
    throw new RegistryFillError(`${question.id} is not a choice.`);
  }
  return question;
}

/** The step questions' cache key: the code's own while their seeds serve (decision PRG70). */
export function stepCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("steps-v1", [
    "question/steps.step-effect",
    "question/steps.next-step",
  ]);
}

const text = (role: "user", body: string): LlmMessage => ({
  role,
  content: [{ type: "text", text: body }],
});

const lines = (steps: readonly Step[], from = 0) =>
  steps.map((step, offset) => stepLine(step, from + offset)).join("\n");

/** The evidence for one step already taken: the task, what came before, and the step. */
export function stepEffectInput(
  run: StepRun,
  index: number
): readonly LlmMessage[] {
  const step = run.steps[index];
  if (step === undefined) throw new RangeError("No step at that place.");
  return [
    text(
      "user",
      asUntrustedData(
        [
          `TASK: ${run.task}`,
          "",
          "STEPS BEFORE:",
          index === 0 ? "(none)" : lines(run.steps.slice(0, index)),
          "",
          "STEP UNDER REVIEW:",
          stepLine(step, index),
        ].join("\n")
      )
    ),
  ];
}

/** The evidence for a step not yet taken: the same, with the step's result not known. */
export function nextStepInput(
  task: string,
  history: readonly Step[],
  next: Step
): readonly LlmMessage[] {
  const pending: Step =
    next.kind === "tool" ? { ...next, result: undefined } : next;
  return [
    text(
      "user",
      asUntrustedData(
        [
          `TASK: ${task}`,
          "",
          "STEPS SO FAR:",
          history.length === 0 ? "(none)" : lines(history),
          "",
          "NEXT STEP:",
          stepLine(pending, history.length),
        ].join("\n")
      )
    ),
  ];
}
