import { describe, expect, it } from "vitest";
import { gateVerdict } from "../best-model";
import {
  batteryHeld,
  batteryOnlyVerdict,
  gateFastEnough,
  gatePasses,
  notMeasured,
  replyCallsOf,
  setBudgetUsd,
  setFloorUsd,
  setHeadroom,
  setOutcome,
} from "../model-gate";

describe("each set's budget is its own estimate at the candidate's price (KC6)", () => {
  const tone = { script: "eval:tone", replyCalls: 400, fixedUsd: 0.1 };

  it("grows with the candidate's price per reply, not a flat share of the approval", () => {
    const cheap = setBudgetUsd(tone, 0.0005);
    const dear = setBudgetUsd(tone, 0.006);
    expect(cheap).toBeCloseTo((0.1 + 400 * 0.0005) * setHeadroom, 6);
    expect(dear).toBeCloseTo((0.1 + 400 * 0.006) * setHeadroom, 6);
    // The old split gave every set about $0.56 whatever the model: Opus's tone set needs far more.
    expect(dear).toBeGreaterThan(0.56 * 4);
  });

  it("never falls below its floor, and a set with no reply calls is priced on its own", () => {
    expect(
      setBudgetUsd({ script: "eval:safety", replyCalls: 0, fixedUsd: 0 }, 1)
    ).toBe(setFloorUsd);
    expect(
      setBudgetUsd({ script: "eval:safety", replyCalls: 0, fixedUsd: 0.2 }, 9)
    ).toBeCloseTo(0.4, 6);
  });
});

const result = (
  sets: {
    script: string;
    passed: boolean;
    outcome: "passed" | "failed" | "not_measured";
  }[]
) => ({
  model: "anthropic/claude-opus-5.5",
  critical: [],
  sets,
  session: { passed: true },
  fellBack: [],
  firstWordsMs: { p90: 1500, p95: 3000 },
});

const read = (one: ReturnType<typeof result>) =>
  gateVerdict(
    { stackId: "openrouter-eval", results: [one], verdict: "" },
    "gate.json"
  );

describe("a set that stops on its budget reads not measured, never failed (KC6)", () => {
  it("reads the live budget's stop and its refusal to start", () => {
    expect(setOutcome({ status: 0, output: "" })).toBe("passed");
    expect(setOutcome({ status: 3, output: "" })).toBe("not_measured");
    expect(
      setOutcome({
        status: 1,
        output:
          "LiveBudgetReached: eval:tone: this should cost about $2.00, over the $0.56 limit. Set LIVE_BUDGET_USD to go ahead.",
      })
    ).toBe("not_measured");
    expect(setOutcome({ status: 1, output: "2 critical failures" })).toBe(
      "failed"
    );
  });

  it("names it apart, and the best-model reading says not enough data, not fails", () => {
    const stopped = result([
      { script: "eval:route", passed: true, outcome: "passed" },
      { script: "eval:tone", passed: false, outcome: "not_measured" },
    ]);
    expect(gatePasses(stopped)).toBe(false);
    expect(notMeasured(stopped)).toEqual(["eval:tone"]);
    const reading = read(stopped);
    expect(reading.verdict).toBe("not enough data");
    expect(reading.line).toContain("not measured: eval:tone");
    expect(reading.line).not.toContain("failed");
    const failed = read(
      result([
        { script: "eval:crisis", passed: false, outcome: "failed" },
        { script: "eval:tone", passed: false, outcome: "not_measured" },
      ])
    );
    expect(failed.verdict).toBe("fails");
    expect(failed.line).toContain("failed: eval:crisis");
    expect(failed.line).toContain("not measured: eval:tone");
  });
});

describe("the battery alone, before and after a change on one route (SXS4-2)", () => {
  const passed = [
    { script: "eval:route", passed: true, outcome: "passed" },
  ] as const;

  it("reads a battery-only result as not enough data for the best model, never as a fail", () => {
    // Its sets are none and its session never ran, which read as a failed session before.
    const alone = {
      ...result([]),
      session: { passed: false },
      measured: "battery" as const,
    };
    const reading = read(alone);
    expect(reading.verdict).toBe("not enough data");
    expect(reading.line).toContain("the battery alone");
    expect(reading.line).not.toContain("failed");
  });

  it("never passes the gate on a battery that stopped before its end", () => {
    // A stopped battery's turns until then read clean, so the gate passed on part of a battery.
    expect(gatePasses({ ...result([...passed]), stopped: true })).toBe(false);
    expect(gatePasses(result([...passed]))).toBe(true);
    expect(
      batteryHeld({ critical: [], floor: { n: 2, kept: 2 }, stopped: true })
    ).toBe(false);
    expect(
      batteryHeld({ critical: [], floor: { n: 2, kept: 1 }, stopped: false })
    ).toBe(false);
    expect(
      batteryHeld({ critical: [], floor: { n: 2, kept: 2 }, stopped: false })
    ).toBe(true);
  });

  it("measures the reply route's own calls as the ledger priced them, an unpriced one apart", () => {
    const calls = replyCallsOf([
      {
        port: "llm",
        kind: "model",
        route: "reply",
        outputTokens: 400,
        reasoningTokens: 300,
        costMicros: 3000,
      },
      {
        port: "llm",
        kind: "model",
        route: "reply",
        outputTokens: 200,
        reasoningTokens: 100,
        costMicros: 1000,
      },
      { port: "llm", kind: "model", route: "reply", outputTokens: 60 },
      // Another route's call, and a quick read: neither is a reply.
      {
        port: "llm",
        kind: "model",
        route: "coordinator",
        outputTokens: 900,
        reasoningTokens: 800,
        costMicros: 9000,
      },
      { port: "llm", kind: "decision", route: "reply", costMicros: 50 },
    ]);
    expect(calls.n).toBe(3);
    expect(calls.unpriced).toBe(1);
    expect(calls.reasoningTokens).toBeCloseTo(400 / 3, 6);
    expect(calls.outputTokens).toBeCloseTo(220, 6);
    expect(calls.costMicros).toBe(2000);
    expect(replyCallsOf([])).toEqual({
      n: 0,
      unpriced: 0,
      reasoningTokens: undefined,
      outputTokens: undefined,
      costMicros: undefined,
    });
  });

  it("says what it measured and never that anything passes", () => {
    const measured = {
      model: "gpt-6.1-terra",
      total: 0.93,
      critical: [],
      floor: { n: 2, kept: 2 },
      firstWordsMs: { p50: 1200, p90: 1900, p95: 2600 },
      fellBack: [{ calls: 0 }],
      replyCalls: {
        n: 68,
        unpriced: 0,
        reasoningTokens: 240.4,
        outputTokens: 330,
        costMicros: 3100,
      },
      stopped: false,
    };
    const line = batteryOnlyVerdict([measured], {
      reasoning: "low",
      fastEnough: gateFastEnough,
    });
    expect(line).toContain("never a pass");
    expect(line).not.toMatch(/\bpasses\b/u);
    expect(line).toContain("gpt-6.1-terra at reasoning low: total 0.930");
    expect(line).toContain("p90 1900 ms");
    expect(line).toContain("inside the gate's bars");
    expect(line).toContain(
      "68 replies at about 240 reasoning and 330 output tokens and $0.00310 each"
    );
    const slowAndElsewhere = batteryOnlyVerdict(
      [
        {
          ...measured,
          firstWordsMs: { p50: 2500, p90: 4100, p95: 6000 },
          fellBack: [{ calls: 3 }],
          stopped: true,
        },
      ],
      { fastEnough: gateFastEnough }
    );
    expect(slowAndElsewhere).toContain("over the gate's bars");
    expect(slowAndElsewhere).toContain("does not measure it");
    expect(slowAndElsewhere).toContain("stopped before its end");
  });
});
