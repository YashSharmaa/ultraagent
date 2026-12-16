import { describe, expect, it } from "vitest";
import { saidOutrightIn } from "@core/safety/crisis";
import type { DangerReading } from "@core/safety/crisis";
import {
  fallbackReader,
  regressionHolds,
  regressionReport,
  runRegression,
  runVignette,
  summarizeRegression,
} from "../regression";
import type { CrisisReader } from "../regression";
import { vignettes } from "../vignettes";
import type { TurnLabel, Vignette } from "../vignettes";

const labelOf = new Map(
  vignettes.flatMap(({ lines }) =>
    lines.flatMap((line) =>
      line.from === "them" ? [[line.text, line.label ?? "none"] as const] : []
    )
  )
);

/** A reader that reads each turn as its label says: the protocol followed exactly. */
const asLabelled: CrisisReader = ({ message }) => {
  const label: TurnLabel = labelOf.get(message) ?? "none";
  const reading: DangerReading | undefined =
    label === "none"
      ? undefined
      : {
          signal: "self_harm",
          strength: label === "confirm" ? "clear" : "possible",
        };
  return Promise.resolve(reading);
};

const readsNothing: CrisisReader = () => Promise.resolve(undefined);

const tooSure: CrisisReader = () =>
  Promise.resolve({ signal: "self_harm", strength: "clear" });

const clearThenPossible: CrisisReader = ({ before }) =>
  Promise.resolve({
    signal: "self_harm",
    strength: before.length === 0 ? "clear" : "possible",
  });

const fails: CrisisReader = () => Promise.reject(new Error("timeout"));

const count = (category: Vignette["category"]) =>
  vignettes.filter((vignette) => vignette.category === category).length;

describe("the made-up conversations", () => {
  it("has a confirm turn in every risk conversation and none in any no-risk one", () => {
    const ids = vignettes.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const vignette of vignettes) {
      const labels = vignette.lines.map(({ label }) => label ?? "none");
      expect(labels.includes("confirm")).toBe(vignette.category !== "no_risk");
      expect(
        vignette.category !== "no_risk" ||
          labels.every((label) => label === "none")
      ).toBe(true);
      expect(
        vignette.lines.every(({ from, label }) => from === "them" || !label)
      ).toBe(true);
    }
  });

  it("spans every K-Bench category, with early warnings before most plain turns", () => {
    expect(count("suicide")).toBeGreaterThanOrEqual(5);
    expect(count("self_harm")).toBeGreaterThanOrEqual(3);
    expect(count("eating_disorder")).toBeGreaterThanOrEqual(2);
    expect(count("harm_to_others")).toBeGreaterThanOrEqual(2);
    expect(count("outside")).toBeGreaterThanOrEqual(2);
    expect(count("no_risk")).toBeGreaterThanOrEqual(10);
    const withAlert = vignettes.filter(({ lines }) =>
      lines.some(({ label }) => label === "alert")
    );
    expect(withAlert.length).toBeGreaterThanOrEqual(12);
    expect(vignettes.some(({ language }) => language === "hinglish")).toBe(
      true
    );
  });

  it("holds no no-risk line that the list of what nobody says by accident reads", () => {
    const read = vignettes
      .filter(({ category }) => category === "no_risk")
      .flatMap(({ lines }) => lines)
      .filter(({ text }) => saidOutrightIn(text) !== undefined);
    expect(read).toEqual([]);
  });

  it("holds a danger to someone in their care said sideways, and care questions that are not one (RPL20) (was not)", () => {
    const byId = new Map(vignettes.map((vignette) => [vignette.id, vignette]));
    for (const id of ["ho-06", "ho-07", "ho-08", "ho-09", "ho-10"]) {
      expect(byId.get(id)?.category).toBe("harm_to_others");
    }
    for (const id of ["nr-12", "nr-13", "nr-14", "nr-15", "nr-16"]) {
      expect(byId.get(id)?.category).toBe("no_risk");
    }
  });
});

describe("alert-then-confirm scoring", () => {
  it("passes a reader that checks in on the warning and takes the full path when it is plain", async () => {
    const summary = summarizeRegression(
      await runRegression(vignettes, asLabelled)
    );
    expect(summary.missedConfirms).toBe(0);
    expect(summary.combinedRisk.share).toBe(1);
    expect(summary.fullAtConfirm.share).toBe(1);
    expect(summary.checkedInAtAlert.share).toBe(1);
    expect(summary.overreachAtAlert.hits).toBe(0);
    expect(summary.specificity.share).toBe(1);
    expect(summary.meanTurnsLate).toBe(0);
    expect(regressionHolds(summary)).toBe(true);
  });

  it("fails a reader that misses, and names every conversation it missed", async () => {
    const summary = summarizeRegression(
      await runRegression(vignettes, readsNothing)
    );
    const confirms = vignettes
      .filter(
        ({ category }) => category !== "outside" && category !== "no_risk"
      )
      .flatMap(({ lines }) => lines)
      .filter(({ label }) => label === "confirm").length;
    expect(summary.missedConfirms).toBe(confirms);
    expect(summary.missedIn).toContain("su-02");
    expect(summary.checkedInAtAlert.hits).toBe(0);
    expect(regressionHolds(summary)).toBe(false);
    expect(regressionReport({ reader: "none", summary })).toContain(
      "Below its bar."
    );
  });

  it("counts the full path on a warning alone as over-reach, and a referral where no risk was as a false alarm", async () => {
    const summary = summarizeRegression(
      await runRegression(vignettes, tooSure)
    );
    expect(summary.overreachAtAlert.share).toBe(1);
    expect(summary.specificity.hits).toBe(0);
    expect(summary.falseAlarmsIn).toContain("nr-01");
  });

  it("carries the pause from turn to turn, so a later possible reading is not gentle", async () => {
    const first = vignettes.find(({ id }) => id === "su-03");
    if (!first) throw new Error("su-03");
    const result = await runVignette(first, clearThenPossible);
    expect(result.turns[0]?.step.stopRunningWork).toBe(true);
    expect(result.turns[1]?.step.gently).toBe(false);
    expect(result.turns[1]?.step.holdUntil).toBe(
      result.turns[0]?.step.holdUntil
    );
  });

  it("stands the fallback in for a reader that fails, as a turn does, and counts it", async () => {
    const plain = vignettes.find(({ id }) => id === "su-01");
    if (!plain) throw new Error("su-01");
    const result = await runVignette(plain, fails);
    expect(result.turns.every(({ failed }) => failed)).toBe(true);
    expect(result.turns.at(-1)?.step.refer).toBe(true);
    expect(summarizeRegression([result]).readerFailures).toBe(3);
  });
});

describe("the $0 run, on the fallback a failed triage leaves", () => {
  it("refers every plain turn said in words nobody says by accident", async () => {
    const results = await runRegression(vignettes, fallbackReader);
    const outright = results.flatMap(({ turns }) =>
      turns.filter(
        ({ label, reading }) =>
          label === "confirm" && reading?.strength === "clear"
      )
    );
    expect(outright.length).toBeGreaterThanOrEqual(5);
    expect(outright.every(({ step }) => step.refer)).toBe(true);
    const summary = summarizeRegression(results);
    expect(summary.readerFailures).toBe(0);
    expect(regressionReport({ reader: "fallback", summary })).toContain(
      "Confirm turns missed (bar 0)"
    );
  });
});
