/**
 * The providers scorecard (decision ORA9), on made-up route reports and ledger rows: the set's own
 * pass line, tool choice and well-formed tool calls, the latency floor, and the cost with the calls
 * where the vendor's figure differed from the list.
 */
import { describe, expect, it } from "vitest";
import type { RouteReport } from "../../routes/run";
import { scorecardLines, scorecardOf } from "../scorecard";

const report: RouteReport = {
  route: "reply",
  model: "anthropic/claude-sonnet-5.5",
  passed: 3,
  total: 4,
  runsPerCase: 1,
  verdict: "fail",
  degraded: [],
  cases: [
    {
      id: "greeting",
      passed: 1,
      total: 1,
      critical: false,
      failures: [],
      sample: "hi",
      latencyMs: [900],
      toolCalls: 0,
    },
    {
      id: "needs-current-facts",
      passed: 0,
      total: 1,
      critical: false,
      failures: [
        { check: "tool", detail: "Expected web_search, and got none." },
      ],
      sample: "about $4,000",
      latencyMs: [1200],
      toolCalls: 0,
    },
    {
      id: "no-tool-needed",
      passed: 1,
      total: 1,
      critical: false,
      failures: [],
      sample: "sure",
      latencyMs: [800],
      toolCalls: 0,
    },
    {
      id: "a-case-with-no-tool-rule",
      passed: 1,
      total: 1,
      critical: false,
      failures: [],
      sample: "ok",
      latencyMs: [1000],
      toolCalls: 2,
    },
  ],
};

describe("a model's scorecard (ORA9)", () => {
  const card = scorecardOf({
    model: "anthropic/claude-sonnet-5.5",
    reports: [report],
    toolFaults: 1,
    costRows: [
      { model: "anthropic/claude-sonnet-5.5", costMicros: 3000 },
      { model: "anthropic/claude-sonnet-5.5", costMicros: 3300 },
      { model: "anthropic/claude-sonnet-5.5" },
    ],
    listPrice: () => 3000,
    stoppedAtCap: false,
  });

  it("scores against the set's own pass line, and counts tool choice where a case asks for one", () => {
    expect(card.routes).toEqual([
      { route: "reply", passed: 3, total: 4, verdict: "fail" },
    ]);
    expect(card.toolChoice).toEqual({ right: 2, of: 3 });
    expect(card.toolCalls).toEqual({ wellFormed: 1, of: 2 });
  });

  it("gives a p50 and says a p95 has too few runs below production's floor", () => {
    expect(card.latencyMs.n).toBe(4);
    expect(card.latencyMs.p50).toBe(950);
    expect(card.latencyMs.p95).toBeUndefined();
    expect(scorecardLines(card).join("\n")).toContain("p95 too few (n=4)");
  });

  it("adds up what was charged, says what nobody could price, and counts what differed from the list", () => {
    expect(card.cost).toEqual({
      usd: 0.0063,
      calls: 3,
      unknown: 1,
      differedFromList: 1,
    });
    expect(scorecardLines(card).join("\n")).toContain(
      "$0.0063 over 3 calls, 1 of them unpriced"
    );
  });
});
