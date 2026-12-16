/**
 * What the code machine adapters say they keep (finding 169 of the cold audit): a machine's
 * project is kept as a sealed copy in the cell's bucket for 7 days after its last use
 * (`machineProjectSchema` in core/ports/compute.ts, HX24), so neither may declare it keeps
 * nothing, or that zero retention is available and on.
 */
import { describe, expect, it } from "vitest";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import { computeRunnerDefinition } from "@adapters/compute/compute-runner/definition";

describe("the code machine adapters' declarations", () => {
  it.each([
    ["compute-pod", computePodDefinition],
    ["compute-runner", computeRunnerDefinition],
  ])(
    "%s declares the 7-day sealed project copy, and no zero retention",
    (_id, definition) => {
      const { retention } = definition.handling;
      expect(
        retention.defaultContentDays,
        "it declares nothing kept while a project copy stays 7 days"
      ).toBeGreaterThanOrEqual(7);
      expect(retention.zdr.available).toBe(false);
      expect(retention.zdr.activeForUs).toBe(false);
    }
  );
});
