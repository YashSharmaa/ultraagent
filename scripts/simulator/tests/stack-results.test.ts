/**
 * A live row that `--skip-live` left out is not run: it is neither a pass nor a fail, and the
 * run's summary says how many were not run, as `pnpm ci:local` does (cold audit 352).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { notRunOnRequest, resultTally, runStackScenarios } from "../stack";

describe("a row --skip-live left out", () => {
  it("is marked not run, never passed", () => {
    const rows = notRunOnRequest([
      { name: "a live scenario", needs: ["x"] },
      { name: "another", needs: ["y"] },
    ]);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.passed).toBe(false);
      expect(row.skipped).toBe(true);
      expect(row.ours).toBe("not run");
    }
  });

  it("is counted apart in the summary, neither passed nor failed", () => {
    const tally = resultTally([
      { passed: true },
      { passed: false },
      { passed: false, skipped: true },
      { passed: false, skipped: true },
    ]);
    expect(tally).toEqual({ passed: 1, failed: 1, notRun: 2 });
    expect(tally.passed + tally.failed).toBe(2);
  });
});

describe("the whole run with --skip-live (cold audit 352, B2V16)", () => {
  it("marks every live row not run, and passes none it did not run", () => {
    // A root with no scripts and no tsx: every row that is not live fails at once, and nothing
    // real starts. A live row is never started at all.
    const root = mkdtempSync(join(tmpdir(), "stack-skip-live-"));
    try {
      const results = runStackScenarios({
        root,
        scratch: root,
        environment: { NODE_ENV: "test" },
        skipLive: true,
        budgetUsd: 0,
      });
      expect(
        results.filter((row) => row.passed).map((row) => row.name),
        "a run with --skip-live counted rows it never ran as passed"
      ).toEqual([]);
      const notRun = results.filter((row) => row.skipped === true);
      expect(notRun.length).toBeGreaterThan(0);
      for (const row of notRun) expect(row.ours).toBe("not run");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
