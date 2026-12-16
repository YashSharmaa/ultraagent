/**
 * A worker's next step priced as its context now is (OJ-3). On a model whose context grows, one step
 * can cost more than all the ones before it: the replay of 2026-11-21's research steps reached about
 * 100k each, and its jobs spent 434k to 616k against 320k with no hand-back. The next step is priced
 * at the larger of the average and the last step's cost, so the wrap-up comes a step earlier and
 * the hand-back fits. Made-up figures; three shapes of growth.
 */
import { describe, expect, it } from "vitest";
import { decideStep, stepCostMicros } from "../limits";
import type { StepFacts } from "../limits";

const base: StepFacts = {
  now: 0,
  stepsUsed: 0,
  stepLimit: 16,
  deadlineAt: 10 * 60_000,
  spentMicros: 0,
  budgetMicros: 320_000,
  stepMarginMicros: 10_000,
  wrapUpMs: 20_000,
  handBackCalls: 1,
  firstStepMicros: 26_000,
};

/** The facts before the step after these, as the worker's own record has them. */
function after(steps: readonly number[], budgetMicros = 320_000): StepFacts {
  return {
    ...base,
    budgetMicros,
    stepsUsed: steps.length,
    spentMicros: steps.reduce((sum, step) => sum + step, 0),
    lastStepMicros: steps.at(-1),
  };
}

describe("the next step's price (OJ-3)", () => {
  it("is the last step's cost where that is more than the average", () => {
    expect(
      stepCostMicros({
        ...after([10_000, 10_000, 100_000]),
        stepMarginMicros: 0,
      })
    ).toBe(100_000);
  });

  it("is the average where the last step cost less, as before", () => {
    expect(
      stepCostMicros({
        ...after([60_000, 60_000, 30_000]),
        stepMarginMicros: 0,
      })
    ).toBe(50_000);
  });

  it("wraps up five cheap steps and one long one, where the average let it run past", () => {
    const facts = after([10_000, 10_000, 10_000, 10_000, 10_000, 100_000]);
    expect(decideStep(facts).action).toBe("wrap_up");
    // Priced at the average alone (the rule before), it would have gone on.
    expect(decideStep({ ...facts, lastStepMicros: undefined }).action).toBe(
      "go"
    );
  });

  it("wraps up a context that doubles each step before the step that would pass the budget", () => {
    const facts = after([15_000, 30_000, 60_000], 220_000);
    expect(decideStep(facts).action).toBe("wrap_up");
    expect(decideStep({ ...facts, lastStepMicros: undefined }).action).toBe(
      "go"
    );
  });

  it("lets a flat run go as before", () => {
    expect(decideStep(after([20_000, 20_000, 20_000])).action).toBe("go");
  });
});
