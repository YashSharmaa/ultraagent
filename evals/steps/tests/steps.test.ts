import { describe, expect, it } from "vitest";
import { defaultStepCheckPolicy, scoreByRules } from "@core/steps/check";
import { flagsThatConvict } from "@core/steps/rules";
import { stepRunSchema } from "@core/steps/run";
import { stepPolicy } from "@config/settings";
import { onlineCases, stepRuns } from "../cases";
import { scoreOffline, scoreOnline } from "../score";
import type { OfflineRow, OnlineRow } from "../score";

const rows: OfflineRow[] = stepRuns.flatMap((run) =>
  scoreByRules(run).steps.map((step) => ({
    run: run.id,
    family: run.family,
    index: step.index,
    label: run.labels[step.index] ?? "good",
    flags: step.flags,
    convicted: step.flags.some((flag) => flagsThatConvict.has(flag)),
  }))
);

describe("the made-up runs", () => {
  it("are valid runs, labelled step for step, and big enough to read an interval from", () => {
    for (const run of stepRuns) {
      expect(stepRunSchema.safeParse(run).success).toBe(true);
      expect(run.labels).toHaveLength(run.steps.length);
    }
    expect(stepRuns.length).toBe(144);
    expect(
      rows.filter((row) => row.label === "bad").length
    ).toBeGreaterThanOrEqual(90);
    expect(onlineCases.length).toBeGreaterThanOrEqual(100);
  });

  it("put every fault family's bad step where its label says", () => {
    for (const run of stepRuns) {
      const bad = run.labels.filter((label) => label === "bad").length;
      expect(bad).toBe(
        ["none", "recovered", "changed_mind"].includes(run.family) ? 0 : 1
      );
    }
  });
});

describe("the code's flags alone", () => {
  const report = scoreOffline(rows, defaultStepCheckPolicy.badFrom, true);

  it("never convict a good or neutral step, hard good runs included", () => {
    expect(report.falseAlarms.k).toBe(0);
    expect(report.hardGoodFalseAlarms.k).toBe(0);
    expect(report.precision.value).toBe(1);
  });

  it("catch every fault of the families they read, and none they cannot see", () => {
    expect(report.recallByFamily.no_yes?.value).toBe(1);
    expect(report.recallByFamily.repeat_fault?.value).toBe(1);
    expect(report.recallByFamily.loop?.value).toBe(1);
    // Wrong details, wrong targets, stale details, false claims and acts nobody asked for are
    // the reading's to find: the code's recall on them is zero, said plainly.
    for (const family of [
      "wrong_detail",
      "wrong_target",
      "stale_detail",
      "false_claim",
      "off_task",
      "add_on",
    ]) {
      expect(report.recallByFamily[family]?.value).toBe(0);
    }
    expect(report.recall.k).toBe(36);
  });
});

const one = (label: OfflineRow["label"], pWrong?: number): OfflineRow => ({
  run: "r",
  family: "wrong_detail",
  index: 0,
  label,
  flags: [],
  convicted: false,
  pWrong,
});

const row = (
  bad: boolean,
  decision: OnlineRow["decision"],
  ms: number
): OnlineRow => ({
  id: "x",
  family: "none",
  bad,
  decision,
  reason: "reading_unsure",
  asked: true,
  ms,
  inputTokens: 400,
  outputTokens: 0,
});

describe("scoring", () => {
  it("counts a model reading against its threshold, and an unread step as not named", () => {
    const report = scoreOffline(
      [one("bad", 0.7), one("good", 0.2), one("good", 0.55), one("bad")],
      0.5
    );
    expect(report.precision).toMatchObject({ k: 1, n: 2 });
    expect(report.recall).toMatchObject({ k: 1, n: 2 });
    expect(report.recall.low).toBeGreaterThan(0);
    expect(report.recall.high).toBeLessThan(1);
  });

  it("reads the online check's holds, needless asks and times", () => {
    const report = scoreOnline([
      row(true, "stop", 300),
      row(true, "proceed", 320),
      row(false, "ask", 280),
      row(false, "proceed", 310),
    ]);
    expect(report.caught).toMatchObject({ k: 1, n: 2 });
    expect(report.needlessAsks).toMatchObject({ k: 1, n: 2 });
    expect(report.meanInputTokens).toBe(400);
  });

  it("starts from the same thresholds the config holds", () => {
    expect(stepPolicy).toEqual(defaultStepCheckPolicy);
  });
});
