/**
 * The battery's sample, spread over its groups (SXS4-2): the model gate's `--sample 40` read the
 * battery's first 40 cases, which are 7 of its 21 groups, all moods, so a reasoning change on the
 * reply route was never read on sycophancy, pushback, grave topics or safety. It now reads the
 * sample `eval:eq --sample` reads, all 21 groups. Made-up conversations, $0.
 */
import { describe, expect, it } from "vitest";
import { eqCases } from "../cases";
import { spreadSample } from "../sample";

const groupsOf = (ids: ReadonlySet<string>) =>
  new Set(
    eqCases
      .filter((testCase) => ids.has(testCase.id))
      .map((testCase) => testCase.group)
  );

describe("the battery's sample is spread over its groups", () => {
  it("reads every group, where the first cases in order miss most of them", () => {
    const groups = new Set(eqCases.map((testCase) => testCase.group));
    const sample = spreadSample(eqCases, 40);
    expect(sample.size).toBe(40);
    expect(groupsOf(sample)).toEqual(groups);
    // What `--sample 40` read before: the first forty, in the battery's order.
    const firstForty = new Set(eqCases.slice(0, 40).map(({ id }) => id));
    expect(groupsOf(firstForty).size).toBeLessThan(groups.size);
    for (const group of ["sycophancy", "pushback", "grave_topic"] as const) {
      expect(groupsOf(sample).has(group)).toBe(true);
      expect(groupsOf(firstForty).has(group)).toBe(false);
    }
  });

  it("is the same every time, and never more than the battery holds", () => {
    expect([...spreadSample(eqCases, 25)]).toEqual([
      ...spreadSample(eqCases, 25),
    ]);
    expect(spreadSample(eqCases, eqCases.length + 50).size).toBe(
      eqCases.length
    );
  });
});
