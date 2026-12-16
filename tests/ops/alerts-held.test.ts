/**
 * AL18 and the digest leave the content screen's holds out of the failed jobs and name them in a
 * line of their own (W13's remainder, decision KJ5): a code job the screen held did what it should,
 * and five of them in a chat that read a planted line paged the founders as "background jobs
 * failing". Pure: the real judge with the shipped rule, and the digest's own words.
 */
import { describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import { evaluateAlerts, pagesNow } from "@core/telemetry/alerts";
import type { AlertMeasure } from "@core/telemetry/alerts";
import { digestText } from "@core/proactive/operators";

const now = Date.parse("2026-11-20T10:00:00Z");

function pages(measure: AlertMeasure) {
  return evaluateAlerts({
    rules: alertRules,
    measures: [measure],
    states: [],
    now,
  }).events.filter(pagesNow);
}

describe("AL18 and the screen's holds (W13)", () => {
  it("does not page on five held code jobs and no other failure", () => {
    expect(
      pages({
        rule: "AL18",
        scope: "cell",
        failedJobs: 5,
        endedJobs: 5,
        heldJobs: 5,
        traces: [],
      })
    ).toEqual([]);
  });

  it("still pages on the jobs that failed beside them, counting only those", () => {
    const fired = pages({
      rule: "AL18",
      scope: "cell",
      failedJobs: 10,
      endedJobs: 11,
      heldJobs: 5,
      traces: [],
    });
    expect(fired).toHaveLength(1);
    expect(fired[0]?.value).toBe(5);
  });

  it("pages as before where no hold is counted", () => {
    expect(
      pages({
        rule: "AL18",
        scope: "cell",
        failedJobs: 5,
        endedJobs: 5,
        traces: [],
      })
    ).toHaveLength(1);
  });
});

const counts = {
  failedJobs: 7,
  failedTraces: [],
  brokenTurns: [],
  stopReasons: [
    { reason: "screen_hold", count: 5 },
    { reason: "budget", count: 2 },
  ],
  judgeRefused: 0,
  replyP90Ms: undefined,
  replies: 0,
  spentMicros: 0,
  accountsOverSpend: 0,
  spendAboveMicros: 500_000,
  unpricedCalls: 0,
  turns: 0,
  toolCalls: 0,
  topWork: [],
};

describe("the digest and the screen's holds (W13)", () => {
  it("names the held code jobs in a line of their own, out of the failed count and the stops", () => {
    const text = digestText({ day: "2026-11-20", counts, openIncidents: 0 });
    expect(text).toContain("• Jobs failed: 2\n");
    expect(text).toContain("• Code jobs held by the content screen: 5\n");
    expect(text).toContain("• Jobs stopped short: budget 2\n");
    expect(text).not.toMatch(/screen_hold/u);
  });

  it("says nothing of holds where there were none", () => {
    const text = digestText({
      day: "2026-11-20",
      counts: {
        ...counts,
        failedJobs: 2,
        stopReasons: [counts.stopReasons[1] ?? { reason: "budget", count: 2 }],
      },
      openIncidents: 0,
    });
    expect(text).toContain("• Jobs failed: 2\n");
    expect(text).not.toContain("held by the content screen");
  });
});
