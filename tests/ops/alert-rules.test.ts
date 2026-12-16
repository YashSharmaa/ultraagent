/**
 * Every alert rule on a fake clock (requirement R17, decision OV13): each of the twenty-two fires on
 * its fixture, stays quiet on a near miss, clears after its own quiet minutes, and repeats at its
 * own hours if it pages (six for all but AL22, whose founders' line waits a day; decision BM4). Plus
 * the edges the plan names: no history yet for AL5 and AL11, the ceiling rule for AL12, a rule
 * that must hold for minutes before it fires, one cause paging once (AL6 over the P0 rule), AL18
 * on the failed share (AA3), and a rule's precision from verdicts (AA2). Inhibition across scopes
 * is `alert-inhibition.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import { alertRuleIds, defineAlertRules } from "@core/control-plane/alerts";
import type { AlertRuleId } from "@core/control-plane/alerts";
import { alertLine, p0 } from "@core/proactive/operators";
import {
  alertPrecision,
  burnRate,
  chanceOfAtLeast,
  evaluateAlerts,
  isAlertScope,
  pagesNow,
} from "@core/telemetry/alerts";
import { wilsonInterval } from "@evals/stats/binomial";
import type {
  AlertEvent,
  AlertMeasure,
  AlertState,
} from "@core/telemetry/alerts";

const minute = 60_000;
const hour = 60 * minute;
const start = Date.parse("2026-11-10T00:00:00Z");

/** Walk the evaluator minute by minute, feeding each minute's measures, and keep everything. */
function walk(
  minutes: number,
  measuresAt: (at: number, index: number) => readonly AlertMeasure[],
  from = start,
  states: readonly AlertState[] = []
) {
  let current = states;
  const events: AlertEvent[] = [];
  for (let index = 0; index < minutes; index += 1) {
    const at = from + index * minute;
    const result = evaluateAlerts({
      rules: alertRules,
      measures: measuresAt(at, index),
      states: current,
      now: at,
    });
    current = result.states;
    events.push(...result.events);
  }
  return { states: current, events };
}

const month = 30 * 24 * hour;
const windows = (good: number, bad: number) =>
  [5, 30, 60, 360, 4320].map((minutes) => ({
    minutes,
    good,
    total: good + bad,
  }));

/**
 * A route moved to the next adapter for want of credit (AL22, BM4). The founders' replies now move
 * from OpenAI to OpenRouter behind it (ORV11); this code is a fixture.
 */
const replyMovedForCredit = "route:reply.openrouter.openai.out_of_credit";

/** A rule's own numbers, from the file. */
function ruleNumbers(id: AlertRuleId) {
  const rule = alertRules.find((each) => each.id === id);
  if (!rule) throw new Error(`No rule ${id}.`);
  return {
    clearAfter: rule.clearAfterMinutes,
    repeatHours: rule.repeatPageHours,
  };
}

/** For each rule: a measure that fires it, one just short of it, and one that is clear. */
const fixtures: Readonly<
  Record<
    AlertRuleId,
    {
      readonly fires: AlertMeasure;
      readonly nearMiss: AlertMeasure;
      readonly clear: AlertMeasure;
      readonly severity: "page" | "ticket";
      /** How many minutes the condition must hold before it fires. */
      readonly holds?: number;
    }
  >
> = {
  AL1: {
    severity: "page",
    fires: {
      rule: "AL1",
      scope: "market:us",
      budgetMicros: 100_000_000,
      monthToDateMicros: 91_000_000,
      lastHourMicros: 0,
      monthElapsedMs: month / 2,
      monthLengthMs: month,
    },
    nearMiss: {
      rule: "AL1",
      scope: "market:us",
      budgetMicros: 100_000_000,
      monthToDateMicros: 40_000_000,
      lastHourMicros: 10_000,
      monthElapsedMs: month / 2,
      monthLengthMs: month,
    },
    clear: {
      rule: "AL1",
      scope: "market:us",
      budgetMicros: 100_000_000,
      monthToDateMicros: 10_000_000,
      lastHourMicros: 0,
      monthElapsedMs: month / 2,
      monthLengthMs: month,
    },
  },
  AL2: {
    severity: "ticket",
    fires: {
      rule: "AL2",
      scope: "market:in",
      activeAccounts: 20,
      atDegradeOrCeiling: 3,
    },
    nearMiss: {
      rule: "AL2",
      scope: "market:in",
      activeAccounts: 20,
      atDegradeOrCeiling: 2,
    },
    clear: {
      rule: "AL2",
      scope: "market:in",
      activeAccounts: 20,
      atDegradeOrCeiling: 0,
    },
  },
  AL3: {
    severity: "ticket",
    fires: { rule: "AL3", scope: "cell", calls: 100, unpriced: 3 },
    nearMiss: { rule: "AL3", scope: "cell", calls: 19, unpriced: 19 },
    clear: { rule: "AL3", scope: "cell", calls: 100, unpriced: 0 },
  },
  AL4: {
    severity: "page",
    // 20% of turns failing: a burn of 20x against 99%, over every window.
    fires: {
      rule: "AL4",
      scope: "cell",
      objective: 0.99,
      windows: windows(80, 20),
      brokenReplies: 0,
      traces: [],
    },
    // Fifty failed in 9,050 is a burn of about 0.55x: under even the ticket's 1x over three days.
    nearMiss: {
      rule: "AL4",
      scope: "cell",
      objective: 0.99,
      windows: windows(9000, 50),
      brokenReplies: 0,
      traces: [],
    },
    clear: {
      rule: "AL4",
      scope: "cell",
      objective: 0.99,
      windows: windows(1000, 0),
      brokenReplies: 0,
      traces: [],
    },
  },
  AL5: {
    severity: "page",
    fires: {
      rule: "AL5",
      scope: "adapter:openai",
      errors: 9,
      calls: 30,
      baseline: 1,
      historyDays: 30,
    },
    nearMiss: {
      rule: "AL5",
      scope: "adapter:openai",
      errors: 9,
      calls: 30,
      baseline: 4,
      historyDays: 30,
    },
    clear: {
      rule: "AL5",
      scope: "adapter:openai",
      errors: 0,
      calls: 30,
      baseline: 1,
      historyDays: 30,
    },
  },
  AL6: {
    severity: "page",
    fires: {
      rule: "AL6",
      scope: "adapter:openai",
      incidentOpen: true,
      unauthorized: 0,
    },
    nearMiss: {
      rule: "AL6",
      scope: "adapter:google-gmail",
      incidentOpen: false,
      unauthorized: 2,
    },
    clear: {
      rule: "AL6",
      scope: "adapter:openai",
      incidentOpen: false,
      unauthorized: 0,
    },
  },
  AL7: {
    severity: "ticket",
    holds: 15,
    fires: {
      rule: "AL7",
      scope: "target:tool_free_reply",
      targetMs: 2000,
      p50: 2500,
      p95: 4000,
      samples: 40,
    },
    nearMiss: {
      rule: "AL7",
      scope: "target:tool_free_reply",
      targetMs: 2000,
      p50: 2500,
      p95: 4000,
      samples: 19,
    },
    clear: {
      rule: "AL7",
      scope: "target:tool_free_reply",
      targetMs: 2000,
      p50: 1200,
      p95: 2600,
      samples: 40,
    },
  },
  AL8: {
    severity: "page",
    fires: { rule: "AL8", scope: "metric:telemetry.content_canary", count: 1 },
    nearMiss: {
      rule: "AL8",
      scope: "metric:telemetry.content_canary",
      count: 0,
    },
    clear: { rule: "AL8", scope: "metric:telemetry.content_canary", count: 0 },
  },
  AL9: {
    severity: "page",
    fires: {
      rule: "AL9",
      scope: "metric:audit.checkpoint_age_seconds",
      writeFailures: 0,
      gaps: 0,
      checkpointAgeSeconds: 7201,
    },
    nearMiss: {
      rule: "AL9",
      scope: "metric:audit.checkpoint_age_seconds",
      writeFailures: 0,
      gaps: 0,
      checkpointAgeSeconds: 7199,
    },
    clear: {
      rule: "AL9",
      scope: "metric:audit.checkpoint_age_seconds",
      writeFailures: 0,
      gaps: 0,
      checkpointAgeSeconds: 60,
    },
  },
  AL10: {
    severity: "page",
    holds: 10,
    fires: {
      rule: "AL10",
      scope: "class:agent",
      memoryShare: 0.95,
      oomKills: 0,
      crashes: 0,
    },
    nearMiss: {
      rule: "AL10",
      scope: "class:agent",
      memoryShare: 0.89,
      oomKills: 0,
      crashes: 1,
    },
    clear: {
      rule: "AL10",
      scope: "class:agent",
      memoryShare: 0.5,
      oomKills: 0,
      crashes: 0,
    },
  },
  AL11: {
    severity: "ticket",
    fires: {
      rule: "AL11",
      scope: "market:au",
      minutesSinceLastTurn: 200,
      longestGapMinutes: 90,
      historyDays: 30,
      activeRecently: true,
      activeAccounts: 5,
    },
    nearMiss: {
      rule: "AL11",
      scope: "market:au",
      minutesSinceLastTurn: 170,
      longestGapMinutes: 90,
      historyDays: 30,
      activeRecently: true,
      activeAccounts: 5,
    },
    clear: {
      rule: "AL11",
      scope: "market:au",
      minutesSinceLastTurn: 2,
      longestGapMinutes: 90,
      historyDays: 30,
      activeRecently: true,
      activeAccounts: 5,
    },
  },
  AL12: {
    severity: "ticket",
    fires: { rule: "AL12", scope: "market:us", accountsNearCeiling: 1 },
    nearMiss: { rule: "AL12", scope: "market:us", accountsNearCeiling: 0 },
    clear: { rule: "AL12", scope: "market:us", accountsNearCeiling: 0 },
  },
  AL13: {
    severity: "ticket",
    fires: { rule: "AL13", scope: "cell", watermarkLagMinutes: 6, drift: 0 },
    nearMiss: {
      rule: "AL13",
      scope: "cell",
      watermarkLagMinutes: 4,
      drift: 0.004,
    },
    clear: { rule: "AL13", scope: "cell", watermarkLagMinutes: 1, drift: 0 },
  },
  AL14: {
    severity: "page",
    fires: { rule: "AL14", scope: "cell", dropped: 1, exportFailed: 0 },
    nearMiss: { rule: "AL14", scope: "cell", dropped: 0, exportFailed: 0 },
    clear: { rule: "AL14", scope: "cell", dropped: 0, exportFailed: 0 },
  },
  AL15: {
    severity: "ticket",
    fires: { rule: "AL15", scope: "adapter:openai", reviewDaysLeft: 0 },
    nearMiss: { rule: "AL15", scope: "adapter:openai", reviewDaysLeft: 1 },
    clear: { rule: "AL15", scope: "adapter:openai", reviewDaysLeft: 20 },
  },
  AL16: {
    severity: "ticket",
    fires: { rule: "AL16", scope: "adapter:openai", errors: 6, calls: 100 },
    nearMiss: { rule: "AL16", scope: "adapter:openai", errors: 4, calls: 10 },
    clear: { rule: "AL16", scope: "adapter:openai", errors: 0, calls: 100 },
  },
  AL17: {
    severity: "page",
    fires: {
      rule: "AL17",
      scope: "place:telemetry_rollups",
      perMinute: [1, 2, 1, 1, 3],
    },
    nearMiss: {
      rule: "AL17",
      scope: "place:telemetry_rollups",
      perMinute: [1, 2, 0, 1, 3],
    },
    clear: {
      rule: "AL17",
      scope: "place:telemetry_rollups",
      perMinute: [0, 0, 0, 0, 0],
    },
  },
  AL18: {
    severity: "page",
    // Three of three finished jobs failing: a chance of 0.001 at the usual one in ten.
    fires: {
      rule: "AL18",
      scope: "cell",
      failedJobs: 3,
      endedJobs: 3,
      traces: ["a".repeat(32)],
    },
    // Three of six: 1.6% by chance, so not yet unlikely enough to page (AA3).
    nearMiss: {
      rule: "AL18",
      scope: "cell",
      failedJobs: 3,
      endedJobs: 6,
      traces: [],
    },
    clear: {
      rule: "AL18",
      scope: "cell",
      failedJobs: 0,
      endedJobs: 20,
      traces: [],
    },
  },
  // BG4-A's sequential alarms (decisions SQ2, SQ5, SQ6).
  AL19: {
    severity: "ticket",
    // AB3's move: chat from 60% of a reference week to 31% of the 100 turns since.
    fires: {
      rule: "AL19",
      scope: "market:in",
      shares: [
        {
          family: "route",
          name: "chat",
          reference: { n: 350, k: 210 },
          watch: { n: 100, k: 31 },
        },
      ],
    },
    // Ten points down at 100 turns is inside the bound.
    nearMiss: {
      rule: "AL19",
      scope: "market:in",
      shares: [
        {
          family: "route",
          name: "chat",
          reference: { n: 350, k: 210 },
          watch: { n: 100, k: 50 },
        },
      ],
    },
    clear: {
      rule: "AL19",
      scope: "market:in",
      shares: [
        {
          family: "route",
          name: "chat",
          reference: { n: 350, k: 210 },
          watch: { n: 100, k: 60 },
        },
      ],
    },
  },
  AL20: {
    severity: "ticket",
    fires: {
      rule: "AL20",
      scope: "market:in",
      statistic: 4.25,
      line: 4.25,
      weekShare: 0.07,
    },
    nearMiss: {
      rule: "AL20",
      scope: "market:in",
      statistic: 4.2,
      line: 4.25,
      weekShare: 0.05,
    },
    clear: {
      rule: "AL20",
      scope: "market:in",
      statistic: 0,
      line: 4.25,
      weekShare: 0.02,
    },
  },
  AL21: {
    severity: "page",
    fires: { rule: "AL21", scope: "market:in", overCeiling: 1 },
    nearMiss: { rule: "AL21", scope: "market:in", overCeiling: 0 },
    clear: { rule: "AL21", scope: "market:in", overCeiling: 0 },
  },
  AL22: {
    severity: "page",
    fires: { rule: "AL22", scope: replyMovedForCredit, moved: 1 },
    nearMiss: { rule: "AL22", scope: replyMovedForCredit, moved: 0 },
    clear: { rule: "AL22", scope: replyMovedForCredit, moved: 0 },
  },
};

/** AL7's line for the founders' chat, with what the event kept about its value. */
function al7Line(quoted: string | undefined, value: number) {
  return alertLine({
    rule: "AL7",
    name: "slow replies",
    severity: "page",
    kind: "fired",
    scope: "target:tool_free_reply",
    value,
    valueKind: "ms",
    quoted,
  });
}

describe("the alert rules as data (OV13)", () => {
  it("holds every rule once, AL1 to AL22, and the P0 numbers where they were", () => {
    expect(alertRules.map((rule) => rule.id)).toEqual([...alertRuleIds]);
    const al4 = alertRules.find((rule) => rule.kind === "burn_rate");
    const al18 = alertRules.find((rule) => rule.kind === "failed_jobs");
    expect(al4?.kind === "burn_rate" && al4.brokenReplies).toBe(p0.brokenTurns);
    expect(al4?.kind === "burn_rate" && al4.brokenWindowMinutes).toBe(
      p0.windowMs / minute
    );
    expect(al18?.kind === "failed_jobs" && al18.failed).toBe(p0.failedJobs);
    // A vendor refusing the account inhibits both halves of the P0 rule, so it pages once.
    expect(al4?.inhibitedBy).toContain("AL6");
    expect(al18?.inhibitedBy).toContain("AL6");
  });

  it("refuses a rule set with one missing, one twice, or one inhibiting itself", () => {
    const [first, ...rest] = alertRules;
    expect(() => defineAlertRules(rest)).toThrow(/No rule AL1/u);
    expect(() =>
      defineAlertRules([...alertRules, ...(first ? [first] : [])])
    ).toThrow(/repeats/u);
    const selfInhibited = alertRules.map((rule) =>
      Object.assign({}, rule, {
        inhibitedBy: rule.id === "AL8" ? ["AL8"] : rule.inhibitedBy,
      })
    );
    expect(() => defineAlertRules(selfInhibited)).toThrow(/inhibits itself/u);
  });

  it("takes scopes that are codes, and never a person", () => {
    expect(isAlertScope("market:us")).toBe(true);
    expect(isAlertScope("adapter:openai")).toBe(true);
    expect(isAlertScope("cell")).toBe(true);
    expect(isAlertScope(replyMovedForCredit)).toBe(true);
    expect(isAlertScope("person:61400000042")).toBe(false);
    expect(isAlertScope("market:somebody wrote this")).toBe(false);
  });
});

describe("every rule on a fake clock (R17)", () => {
  for (const id of alertRuleIds) {
    const fixture = fixtures[id];
    it(`${id} fires on its fixture, as a ${fixture.severity}, after ${String(fixture.holds ?? 0)} minutes`, () => {
      const holds = fixture.holds ?? 0;
      const { events } = walk(holds + 1, () => [fixture.fires]);
      const fired = events.filter((event) => event.kind === "fired");
      expect(fired).toHaveLength(1);
      expect(fired[0]?.severity).toBe(fixture.severity);
      expect(fired[0]?.at).toBe(start + holds * minute);
      // Not a minute sooner.
      expect(walk(holds, () => [fixture.fires]).events).toEqual([]);
    });

    it(`${id} stays quiet on a near miss`, () => {
      const { events, states } = walk(30, () => [fixture.nearMiss]);
      expect(events).toEqual([]);
      expect(states.filter((state) => state.firing !== undefined)).toEqual([]);
    });

    it(`${id} clears after its own minutes clear, and not before`, () => {
      const holds = fixture.holds ?? 0;
      const { clearAfter } = ruleNumbers(id);
      const fired = walk(holds + 1, () => [fixture.fires]);
      const from = start + (holds + 1) * minute;
      const early = walk(clearAfter, () => [fixture.clear], from, fired.states);
      expect(early.events.filter((event) => event.kind === "cleared")).toEqual(
        []
      );
      const late = walk(
        clearAfter + 1,
        () => [fixture.clear],
        from,
        fired.states
      );
      const cleared = late.events.filter((event) => event.kind === "cleared");
      expect(cleared).toHaveLength(1);
      expect(cleared[0]?.at).toBe(from + clearAfter * minute);
      expect(late.states).toEqual([]);
    });

    it.runIf(fixture.severity === "page")(
      `${id} pages again at its own hours while it fires, and only then`,
      () => {
        const holds = fixture.holds ?? 0;
        const { repeatHours } = ruleNumbers(id);
        const { events } = walk((2 * repeatHours + 1) * 60 + holds, () => [
          fixture.fires,
        ]);
        const pages = events.filter(pagesNow);
        expect(pages.map((event) => event.kind)).toEqual([
          "fired",
          "repeated",
          "repeated",
        ]);
        expect((pages[1]?.at ?? 0) - (pages[0]?.at ?? 0)).toBe(
          repeatHours * hour
        );
      }
    );
  }
});

describe("the edges", () => {
  it("AL4 pages at 14.4x over an hour and five minutes, and the P0 rule stands in at low volume", () => {
    const burning = windows(855, 145);
    expect(
      burnRate(
        burning.find((window) => window.minutes === 60),
        0.99
      )
    ).toBeCloseTo(14.5, 1);
    const fired = walk(1, () => [
      {
        rule: "AL4",
        scope: "cell",
        objective: 0.99,
        windows: burning,
        brokenReplies: 0,
        traces: [],
      },
    ]);
    expect(fired.events.map((event) => event.kind)).toEqual(["fired"]);
    // Fewer than 20 turns in three days: a rate means nothing, so three broken replies page once.
    const quiet = [5, 30, 60, 360, 4320].map((minutes) => ({
      minutes,
      good: 2,
      total: 5,
    }));
    const low = walk(30, () => [
      {
        rule: "AL4",
        scope: "cell",
        objective: 0.99,
        windows: quiet,
        brokenReplies: 3,
        traces: [],
      },
    ]);
    expect(low.events.filter(pagesNow)).toHaveLength(1);
    const two = walk(30, () => [
      {
        rule: "AL4",
        scope: "cell",
        objective: 0.99,
        windows: quiet,
        brokenReplies: 2,
        traces: [],
      },
    ]);
    expect(two.events).toEqual([]);
  });

  it("AL5 with no history yet: five errors are a page only past 20% of that adapter's calls", () => {
    const young = (calls: number) =>
      walk(1, () => [
        {
          rule: "AL5",
          scope: "adapter:brave",
          errors: 5,
          calls,
          baseline: undefined,
          historyDays: 3,
        },
      ]).events;
    expect(young(20).filter(pagesNow)).toHaveLength(1);
    expect(young(100)).toEqual([]);
  });

  it("AL11 with no history yet: six quiet hours where someone was active in the last two days", () => {
    const young = (minutesSinceLastTurn: number, activeRecently: boolean) =>
      walk(1, () => [
        {
          rule: "AL11",
          scope: "market:au",
          minutesSinceLastTurn,
          longestGapMinutes: undefined,
          historyDays: 3,
          activeRecently,
          activeAccounts: 5,
        },
      ]).events;
    expect(young(361, true)).toHaveLength(1);
    expect(young(359, true)).toEqual([]);
    expect(young(600, false)).toEqual([]);
  });

  // 2026-11-30: market:in's two founders went quiet for 2,255 minutes, and AL11 raised it 19 times
  // in 30 days, with no outage behind any. A quiet spell means something only with people enough.
  it("AL11 never raises a market with fewer active accounts than its floor, baseline or none", () => {
    const quiet = (activeAccounts: number, baseline: boolean) =>
      walk(1, () => [
        {
          rule: "AL11",
          scope: "market:in",
          minutesSinceLastTurn: 2255,
          longestGapMinutes: baseline ? 90 : undefined,
          historyDays: baseline ? 30 : 3,
          activeRecently: true,
          activeAccounts,
        },
      ]).events;
    for (const baseline of [true, false]) {
      expect(quiet(0, baseline)).toEqual([]);
      expect(quiet(2, baseline)).toEqual([]);
      expect(quiet(4, baseline)).toEqual([]);
      expect(quiet(5, baseline)).toHaveLength(1);
    }
  });

  // Wave 9's leftover (9F, EQ69): the line had quoted the median when the tail was what fired.
  it("AL7 quotes the 95th percentile when that is what paged, and the median otherwise", () => {
    const tail: AlertMeasure = {
      rule: "AL7",
      scope: "target:tool_free_reply",
      targetMs: 2000,
      p50: 1500,
      p95: 6500,
      samples: 40,
    };
    const paged = walk(1, () => [tail]).events;
    expect(
      paged.map((event) => `${event.severity}:${String(event.value)}`)
    ).toEqual(["page:6500"]);
    const median: AlertMeasure = { ...tail, p50: 3500, p95: 4000 };
    expect(walk(1, () => [median]).events.map((event) => event.value)).toEqual([
      3500,
    ]);
  });

  // F22's tail (OPS3-6): the event keeps which percentile its value is, and the line says it.
  it("AL7 keeps which percentile it quotes on the event, and its line names it", () => {
    const tail: AlertMeasure = {
      rule: "AL7",
      scope: "target:tool_free_reply",
      targetMs: 2000,
      p50: 1500,
      p95: 6500,
      samples: 40,
    };
    const [paged] = walk(1, () => [tail]).events;
    expect(paged?.quoted).toBe("p95");
    const [median] = walk(1, () => [{ ...tail, p50: 3500, p95: 4000 }]).events;
    expect(median?.quoted).toBe("p50");
    expect(al7Line(paged?.quoted, 6500)).toContain(
      "tool_free_reply is slower than its target: the 95th percentile is 6500 ms"
    );
    expect(al7Line(median?.quoted, 3500)).toContain(
      "slower than its target: the median is 3500 ms"
    );
    // An older event with nothing kept, or anything not on the list, says the bare number.
    expect(al7Line(undefined, 3500)).toContain(
      "slower than its target: 3500 ms"
    );
    expect(al7Line("p99 PLANTED", 3500)).toContain(
      "slower than its target: 3500 ms"
    );
    expect(al7Line("p99 PLANTED", 3500)).not.toContain("PLANTED");
  });

  it("AL12 counts an account at the ceiling's share three days running, and names no one", () => {
    const { events } = walk(1, () => [
      { rule: "AL12", scope: "market:us", accountsNearCeiling: 2 },
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]?.scope).toBe("market:us");
    expect(events[0]?.value).toBe(2);
  });

  it("rises from a ticket to a page when the page's condition comes", () => {
    const ticket: AlertMeasure = {
      rule: "AL7",
      scope: "target:voice_reply",
      targetMs: 3500,
      p50: 4000,
      p95: 6000,
      samples: 50,
    };
    const page: AlertMeasure = { ...ticket, p50: 6000 };
    const { events } = walk(20, (_at, index) => [index < 16 ? ticket : page]);
    expect(events.map((event) => `${event.kind}:${event.severity}`)).toEqual([
      "fired:ticket",
      "escalated:page",
    ]);
  });

  it("pages once for one cause: AL6 firing holds back the P0 rule's pages", () => {
    const { events } = walk(3, () => [
      {
        rule: "AL6",
        scope: "adapter:openai",
        incidentOpen: true,
        unauthorized: 0,
      },
      fixtures.AL18.fires,
      {
        rule: "AL4",
        scope: "cell",
        objective: 0.99,
        windows: windows(1, 4),
        brokenReplies: 4,
        traces: [],
      },
    ]);
    const pages = events.filter(pagesNow);
    expect(pages.map((event) => event.rule)).toEqual(["AL6"]);
    // They still fired, and the history says so.
    expect(
      events
        .filter((event) => event.inhibited)
        .map((event) => event.rule)
        .toSorted()
    ).toEqual(["AL18", "AL4"]);
  });

  it("clears a scope that has stopped being measured, so a vendor nobody calls does not page for ever", () => {
    const fired = walk(1, () => [fixtures.AL5.fires]);
    const { events, states } = walk(6, () => [], start + minute, fired.states);
    expect(events.map((event) => event.kind)).toEqual(["cleared"]);
    expect(states).toEqual([]);
  });

  it("leaves a state alone when there is nothing to judge on", () => {
    const fired = walk(1, () => [fixtures.AL13.fires]);
    const { events, states } = walk(
      10,
      () => [
        {
          rule: "AL13",
          scope: "cell",
          watermarkLagMinutes: undefined,
          drift: undefined,
        },
      ],
      start + minute,
      fired.states
    );
    expect(events).toEqual([]);
    expect(states[0]?.firing).toBe("ticket");
  });

  it("AL18 needs three failures, and three unlikely at the usual share of finished jobs (AA3)", () => {
    const al18 = (failedJobs: number, endedJobs: number) =>
      walk(1, () => [
        { rule: "AL18", scope: "cell", failedJobs, endedJobs, traces: [] },
      ]).events.filter(pagesNow);
    // Below the floor, never, even when they were every job.
    expect(al18(2, 2)).toEqual([]);
    // The P0 rule's jobs half at a founder's volume.
    expect(al18(3, 5)).toHaveLength(1);
    // Ordinary at a busy cell: 3 of 30 is what one in ten gives.
    expect(al18(3, 30)).toEqual([]);
    // Unlikely there: 8 of 21 is a chance of 0.07%.
    expect(chanceOfAtLeast(8, 21, 0.1)).toBeLessThan(0.001);
    expect(al18(8, 21)).toHaveLength(1);
  });

  it("reads a rule's precision with the evals' own Wilson interval, and nothing under 10 verdicts", () => {
    for (const [real, falseAlarm] of [
      [10, 0],
      [9, 1],
      [7, 3],
      [40, 13],
      [0, 10],
    ] as const) {
      const read = alertPrecision({ real, falseAlarm });
      const owner = wilsonInterval(real, real + falseAlarm);
      expect(read?.low).toBeCloseTo(owner.low, 12);
      expect(read?.high).toBeCloseTo(owner.high, 12);
    }
    expect(alertPrecision({ real: 10, falseAlarm: 0 })?.low).toBeCloseTo(
      0.7225,
      4
    );
    expect(alertPrecision({ real: 9, falseAlarm: 0 })).toBeUndefined();
  });

  it("ignores a measure whose scope is not a code", () => {
    const { events } = walk(1, () => [
      { rule: "AL8", scope: "metric:telemetry content canary", count: 4 },
    ]);
    expect(events).toEqual([]);
  });
});
