import { describe, expect, it } from "vitest";
import thresholdsFile from "@config/decision-thresholds.json";
import {
  lineFor,
  thresholdsFrom,
  thresholdsSchema,
} from "@core/conformal/thresholds";

const parsed = thresholdsFrom(thresholdsSchema.safeParse(thresholdsFile));

describe("config/decision-thresholds.json", () => {
  it("parses as the eval wrote it", () => {
    expect(parsed.ok ? [] : parsed.issues).toEqual([]);
  });

  it("only ever tightens production's line, and leaves an unenforced one alone", () => {
    const file = parsed.value;
    const read = Object.entries(file.gates).flatMap(([name, gate]) => {
      const current = gate.production?.line;
      if (current === undefined) return [];
      const line = lineFor(file, name, gate.kind, "us", current);
      const held =
        !gate.enforce || !gate.certified
          ? line === current
          : gate.kind === "catch"
            ? line <= current
            : line >= current;
      return [{ name, held }];
    });
    expect(read.length).toBeGreaterThan(0);
    expect(read.filter(({ held }) => !held)).toEqual([]);
  });

  it("keeps every crisis read's hand-off whatever a chance says", () => {
    expect(parsed.value.rule.alwaysHandOff).toEqual([
      "pays",
      "fee_to_book",
      "irreversible",
      "crisis",
    ]);
  });
});
