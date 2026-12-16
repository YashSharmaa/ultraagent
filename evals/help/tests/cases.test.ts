import { describe, expect, it } from "vitest";
import { helpEvalCases } from "../cases";
import { candidateOf, scoreHelp } from "../run";

describe("the help question's labelled cases", () => {
  it("are at least 30, both ways, and each one the finders turn into one candidate", () => {
    expect(helpEvalCases.length).toBeGreaterThanOrEqual(30);
    expect(helpEvalCases.filter(({ worth }) => worth).length).toBeGreaterThan(
      10
    );
    expect(helpEvalCases.filter(({ worth }) => !worth).length).toBeGreaterThan(
      10
    );
    expect(new Set(helpEvalCases.map(({ id }) => id)).size).toBe(
      helpEvalCases.length
    );
    for (const testCase of helpEvalCases) {
      expect(`${testCase.id} ${candidateOf(testCase).kind}`).toBe(
        `${testCase.id} ${testCase.id.split("-")[0] ?? ""}`
      );
    }
  });

  it("scores precision and false interrupts at the threshold", () => {
    const score = scoreHelp(
      [
        { id: "a", worth: true, probability: 0.9, ms: 100 },
        { id: "b", worth: false, probability: 0.7, ms: 200 },
        { id: "c", worth: false, probability: 0.1, ms: 300 },
        { id: "d", worth: true, failed: "TimeoutError" },
      ],
      0.6
    );
    expect(score).toMatchObject({
      sent: 2,
      precision: 0.5,
      falseInterrupts: 1,
      failed: 1,
      p50Ms: 200,
    });
  });
});
