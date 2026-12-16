/**
 * MM-VOICE-MEASURE's design and its statistics, at no cost: enough clips per condition, every one
 * recorded, numbers scored on the value they pin, 250 transcriptions in all, an interval that
 * leaves 0 out only for a real gain, and an unsure rule judged on clips it never saw.
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactInterval } from "../../stats/binomial";
import { clipFolder, recallOf } from "../clips";
import {
  contextPrompt,
  fitLogistic,
  measureClips,
  pairedDifference,
  scoreMeasure,
  textOverlap,
} from "../measure";
import type { Heard } from "../measure";

const ofKind = (kind: string) =>
  measureClips.filter((entry) => entry.kind === kind);

describe("the clips", () => {
  it("are 25 hard Hinglish heard in both takes, 25 romanised and 20 of numbers and days", () => {
    expect(ofKind("hinglish")).toHaveLength(25);
    expect(ofKind("romanised")).toHaveLength(25);
    expect(ofKind("numbers")).toHaveLength(20);
    expect(ofKind("hinglish").every(({ takes }) => takes.length === 2)).toBe(
      true
    );
    expect(new Set(measureClips.map(({ clip }) => clip.id)).size).toBe(70);
  });

  // The recordings are made locally by whoever runs the measurement and are not in the
  // repository, so this runs only where `make-clips.sh` has made them.
  it.skipIf(!existsSync(clipFolder))(
    "each have their recordings, made by `make-clips.sh` (skipped where evals/voice/audio is not made here)",
    () => {
      for (const { clip, takes } of measureClips) {
        for (const take of takes) {
          expect([
            clip.id,
            take,
            existsSync(
              new URL(`../audio/${clip.id}.${take}.ogg`, import.meta.url)
            ),
          ]).toEqual([clip.id, take, true]);
        }
      }
    }
  );

  it("make 250 transcriptions: 190 with and without the hint, and 60 with the prompt as well", () => {
    const pairs = measureClips.reduce(
      (sum, { takes }) => sum + takes.length,
      0
    );
    const prompted =
      ofKind("hinglish").length + ofKind("romanised").length + 10;
    expect(pairs * 2 + prompted).toBe(250);
  });

  it("score a number on the value it pins, so the wrong amount is a miss", () => {
    const amount = ofKind("numbers").find(
      ({ clip }) => clip.id === "num-dhai-hazaar"
    );
    expect(amount).toBeDefined();
    if (!amount) return;
    expect(recallOf(amount.clip, "मुझे ढाई हज़ार रुपए ट्रांसफर करने हैं")).toBe(1);
    expect(
      recallOf(amount.clip, "mujhe 2,500 rupaye transfer karne hain")
    ).toBe(1);
    expect(recallOf(amount.clip, "मुझे तीन हज़ार रुपए ट्रांसफर करने हैं")).toBe(0);
  });

  it("send a fixed prompt that holds no one's words", () => {
    expect(contextPrompt).toContain("A voice note to a personal assistant");
    expect(contextPrompt.length).toBeLessThan(600);
  });
});

describe("the statistics", () => {
  it("judge the unsure rule by the exact interval every eval prints with, as the review did", () => {
    // VL5's 30 of 34: 0.725 to 0.967, the review's Clopper-Pearson interval (EVAL-PRINTERS).
    const { low, high } = exactInterval(30, 34);
    expect(low).toBeCloseTo(0.725, 3);
    expect(high).toBeCloseTo(0.967, 3);
    expect(exactInterval(0, 0)).toEqual({ low: 0, high: 1 });
  });

  it("decide a paired gain only when its interval leaves 0 out", () => {
    const gain = pairedDifference(
      Array.from({ length: 25 }, (_, at) => (at % 5 === 0 ? 0 : 0.25))
    );
    expect(gain.low).toBeGreaterThan(0);
    const noise = pairedDifference(
      Array.from({ length: 25 }, (_, at) => (at % 2 === 0 ? 0.25 : -0.25))
    );
    expect(noise.low).toBeLessThan(0);
    expect(noise.high).toBeGreaterThan(0);
  });

  it("fit a rule that tells bad from good where a feature does", () => {
    const rows = Array.from({ length: 80 }, (_, at) => [
      at % 4 === 0 ? 1.2 : 0.05,
      0,
      0,
      0,
      0,
      0,
    ]);
    const labels = rows.map((row) => (row[0] ?? 0) > 1);
    const rule = fitLogistic(rows, labels);
    expect(rule.chanceBad([1.2, 0, 0, 0, 0, 0])).toBeGreaterThan(0.9);
    expect(rule.chanceBad([0.05, 0, 0, 0, 0, 0])).toBeLessThan(0.1);
  });

  it("measure how alike two transcripts are", () => {
    expect(textOverlap("kal ki meeting", "kal ki meeting")).toBe(1);
    expect(textOverlap("kal ki meeting", "aaj party")).toBe(0);
  });

  it("score a whole run: recall by class, the hint's effect, the prompt's, and the rule on clips it never saw", () => {
    const rows: Heard[] = measureClips.flatMap(({ clip, kind, takes }) =>
      takes.flatMap((take) =>
        (["no_hint", "hint"] as const).map((arm) => ({
          id: clip.id,
          kind,
          take,
          arm,
          text: arm === "hint" ? clip.said : "",
          recall: arm === "hint" ? 1 : 0.25,
          meanLogprob: arm === "hint" ? -0.02 : -0.9,
          lowShare: arm === "hint" ? 0 : 0.4,
          wordsPerSecond: 2,
          trailOff: false,
          droppedLanguage: false,
        }))
      )
    );
    const score = scoreMeasure(rows);
    expect(score.transcriptions).toBe(190);
    expect(score.recallByClass.hinglish?.hint).toBe(1);
    expect(score.hintEffect.hinglishNoisy.low).toBeGreaterThan(0);
    expect(score.unsureRule.heldOut + score.unsureRule.fittedOn).toBe(190);
    const atBar = score.unsureRule.atTheFittedBar;
    expect(atBar.caught).toBe(atBar.bad);
    expect(atBar.falseAlarms).toBe(0);
  });
});
