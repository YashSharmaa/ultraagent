/**
 * Every F02 report counts its guard's errors (plan d4 section 3: "every report counts guard
 * errors"; decision BOC7). A failed screen holds a page and turns a press into a question, and C1's
 * live round saw 15 to 52 in 10 minutes with lanes side by side, which DLN3's silence of the
 * operators' lines now hides from the chat. So the run reads its own server's `vendor.errors`
 * points by adapter, and the report prints the guard's count, zero included, or says it was not
 * counted.
 */
import { describe, expect, it } from "vitest";
import { scoreTest2 } from "../acceptance-keys";
import type { Transcript } from "../acceptance-keys";
import { replayReport, vendorErrorsFrom } from "../acceptance-report";

const empty: Transcript = { askedAt: 0, bubbles: [], files: [], facts: {} };

const reportWith = (
  vendorErrors?: Parameters<typeof replayReport>[0]["vendorErrors"]
) =>
  replayReport({
    samples: [
      {
        test: "test2",
        run: 1,
        firstBubbleMs: 1,
        answerMs: 1,
        scored: scoreTest2(empty),
      },
    ],
    spentUsd: 0,
    scorers: new Map(),
    timedTests: new Set(),
    vendorErrors,
  });

const guardLine = (report: string) =>
  report.split("\n").find((line) => line.startsWith("Guard errors"));

describe("the guard's errors in every report (BOC7)", () => {
  it("reads the run's own server's vendor.errors rows by adapter", () => {
    expect(
      vendorErrorsFrom("qwen3guard-local|3\nopenai-transcribe|1\n\n")
    ).toEqual({ "qwen3guard-local": 3, "openai-transcribe": 1 });
    expect(vendorErrorsFrom("")).toEqual({});
    // A row it cannot read is not a zero.
    expect(() => vendorErrorsFrom("qwen3guard-local|many")).toThrow(/number/u);
  });

  it("prints the guard's count, and the other vendors' beside it", () => {
    const line = guardLine(
      reportWith({
        byAdapter: { "qwen3guard-local": 3, "openai-transcribe": 1 },
        files: 1,
        counted: 1,
      })
    );
    expect(line).toContain("Guard errors (qwen3guard-local): 3");
    expect(line).toContain("openai-transcribe 1");
  });

  it("prints a zero as a zero, so a reader sees it was counted", () => {
    expect(guardLine(reportWith({ byAdapter: {}, files: 1, counted: 1 }))).toBe(
      "Guard errors (qwen3guard-local): 0."
    );
  });

  it("says not counted for a run file from before, and how many of the files were", () => {
    expect(guardLine(reportWith())).toContain("not counted");
    expect(
      guardLine(
        reportWith({
          byAdapter: { "qwen3guard-local": 2 },
          files: 3,
          counted: 2,
        })
      )
    ).toContain("2 of 3 run files counted");
  });
});
