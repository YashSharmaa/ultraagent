/**
 * BG4-A's alarms through the alert job on real SQL (PGlite with the tree's schema; decisions SQ1,
 * SQ2, SQ5, SQ6 and SQ7): what each new measure reads, and what the job does with it. India stands
 * at `beta` here, with its daily ceiling from the file. Everything is real but the P0 rule's own
 * counts, which read people's turns and jobs and are handed in, and the mail, which nobody gets.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import type { AlertRule } from "@core/control-plane/alerts";
import type { ControlPlane } from "@core/control-plane/types";
import { ceilingOvershootMicros, driftAnchor } from "@core/telemetry/alerts";
import type { AlertMeasure } from "@core/telemetry/alerts";
import { ewmaPace, paceHours } from "@core/telemetry/cusum";
import {
  opsAlertAcks,
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "@db/schema/alerts";
import {
  costLedger,
  costSpendWindows,
  telemetryPoints,
} from "@db/schema/audit";
import { followUpDaily } from "@db/schema/eq";
import { kpiDaily } from "@db/schema/kpis";
import { serviceInstances } from "@db/schema/telemetry";
import { alertQueries, giveAlertAck } from "@db/services/alerts";
import type { FoundersCounts } from "@db/services/founders";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { createAlertJobs } from "@compose/alerts";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
/** 02:00 UTC, so six hours on is the same spend day. */
const start = Date.parse("2026-11-16T02:00:00Z");

const quietCounts: FoundersCounts = {
  failedJobs: 0,
  failedTraces: [],
  brokenTurns: [],
  stopReasons: [],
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

const india = controlPlane.markets.in;
if (!india?.spend) throw new Error("India has no spend in the file.");
const indiaSpend = india.spend;
/** India at `beta`, as a market is when testers come in. */
const plane: ControlPlane = {
  ...controlPlane,
  markets: { ...controlPlane.markets, in: { ...india, status: "beta" } },
};

function ruleOf<T extends AlertRule["kind"]>(kind: T) {
  const rule = alertRules.find(
    (each): each is Extract<AlertRule, { kind: T }> => each.kind === kind
  );
  if (!rule) throw new Error(`No ${kind} rule.`);
  return rule;
}

function jobs(
  budgets: Readonly<Record<string, { budgetMicros: number }>> = {}
) {
  let now = start;
  const job = createAlertJobs({
    queries: {
      ...alertQueries(testDb),
      foundersCounts: () => Promise.resolve(quietCounts),
    },
    rules: alertRules,
    plane: () => Promise.resolve(plane),
    budgets,
    onAccountFailure: () => undefined,
    mail: () => Promise.resolve(undefined),
    operatorAddresses: () => Promise.resolve([]),
    productName: "Agent",
    now: () => now,
    log: () => undefined,
  });
  return {
    tick: (at: number) => {
      now = at;
      return job.tick();
    },
    measure: (at: number) => job.measure(at),
  };
}

function only<T extends AlertMeasure["rule"]>(
  measures: readonly AlertMeasure[],
  rule: T,
  scope: string
) {
  return measures.find(
    (measure): measure is Extract<AlertMeasure, { rule: T }> =>
      measure.rule === rule && measure.scope === scope
  );
}

async function events() {
  return testDb.select().from(opsAlertEvents);
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  await Promise.all(
    [
      opsAlertEvents,
      opsAlertStates,
      opsAlertRuns,
      opsAlertAcks,
      telemetryPoints,
      costLedger,
      costSpendWindows,
      followUpDaily,
      kpiDaily,
      serviceInstances,
    ].map((table) => testDb.delete(table))
  );
});

/** Thirty made-up accounts' spend today in India, each at `counted` with `unknown` calls in it. */
async function accountsAt(knownMicros: number, unknownCalls = 0, count = 30) {
  await testDb.insert(costSpendWindows).values(
    Array.from({ length: count }, (_, index) => ({
      subjectRef: `made-up-${String(index).padStart(3, "0")}`,
      market: "in",
      windowStart: new Date(Date.UTC(2026, 10, 16)),
      knownMicros,
      unknownCalls,
      population: "tester",
    }))
  );
}

describe("AL21: a ceiling broken (TP-AL1-EWMA's second arm, decision SQ2)", () => {
  const rule = ruleOf("ceiling_broken");
  const line =
    indiaSpend.ceilingMicros + ceilingOvershootMicros(rule, india.tasks);

  it("derives K from the market's own limits: one chat call and the danger reads, and a step a worker", () => {
    // 30,000 for the chat call and up to 100 danger readings, and 4 workers at 10,000 each.
    expect(ceilingOvershootMicros(rule, india.tasks)).toBe(70_000);
    expect(line).toBe(indiaSpend.ceilingMicros + 70_000);
  });

  it("pages within a minute for 30 accounts at the ceiling, K and a cent", async () => {
    await accountsAt(line + 10_000);
    await jobs().tick(start);
    const fired = (await events()).filter((event) => event.rule === "AL21");
    expect(fired).toMatchObject([
      { kind: "fired", severity: "page", scope: "market:in", value: 30 },
    ]);
    expect(fired[0]?.at.getTime()).toBe(start);
  });

  it("pages within a minute in each of 30 breaches, one account each, at a cent and up past the line", async () => {
    const minutes: number[] = [];
    for (let breach = 0; breach < 30; breach += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each breach on a clean slate, in turn.
      await Promise.all(
        [opsAlertEvents, opsAlertStates, opsAlertRuns, costSpendWindows].map(
          (table) => testDb.delete(table)
        )
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await accountsAt(line + 10_000 + breach * 997, 0, 1);
      const at = start + breach * minute;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await jobs().tick(at);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const paged = (await events()).find(
        (event) => event.rule === "AL21" && event.severity === "page"
      );
      minutes.push(
        paged === undefined
          ? Number.POSITIVE_INFINITY
          : (paged.at.getTime() - at) / minute
      );
    }
    expect(minutes).toHaveLength(30);
    expect(minutes.every((delay) => delay <= 1)).toBe(true);
  });

  it("stays quiet at the line itself, and counts a call nobody could price as the ceiling does", async () => {
    await accountsAt(line);
    expect(
      only(await jobs().measure(start), "AL21", "market:in")?.overCeiling
    ).toBe(0);
    await testDb.delete(costSpendWindows);
    // Under the line in known spend, past it once its unpriced calls count at the stand-in.
    await accountsAt(line - 20_000, 5, 1);
    expect(
      only(await jobs().measure(start), "AL21", "market:in")?.overCeiling
    ).toBe(1);
  });
});

describe("AL1's pace from the ledger (TP-AL1-EWMA, decision SQ1)", () => {
  it("reads 36 hours of spend into the smoothed pace, so one busy hour does not page", async () => {
    const budgetMicros = 150_000_000;
    // $0.20 an hour for 35 hours, then two jobs in the last hour: $0.50, past the line of $0.42.
    const hourly = Array.from({ length: paceHours }, (_, back) =>
      back === 0 ? 500_000 : 200_000
    );
    await testDb.insert(costLedger).values(
      hourly.map((micros, back) => ({
        market: "in",
        adapter: "openai",
        port: "llm",
        kind: "model",
        costMicros: micros,
        at: new Date(start - back * hour - 30 * minute),
      }))
    );
    const job = jobs({ in: { budgetMicros } });
    const al1 = only(await job.measure(start), "AL1", "market:in");
    expect(al1?.lastHourMicros).toBe(500_000);
    expect(al1?.paceMicrosPerHour).toBeCloseTo(
      ewmaPace(hourly, ruleOf("budget").paceHalfLifeHours),
      6
    );
    await job.tick(start);
    expect((await events()).filter((event) => event.rule === "AL1")).toEqual(
      []
    );
  });
});

describe("AL19: decisions drifting (DC-DRIFT-ALARM, decision SQ5)", () => {
  const rule = ruleOf("decision_drift");
  const now = Date.parse("2026-11-20T12:00:00Z");

  /** `turn.route` points as triage emits them, spread over a window. */
  async function routes(
    from: number,
    to: number,
    mix: Readonly<Record<string, number>>,
    kind = "jev"
  ) {
    const rows = Object.entries(mix).flatMap(([route, count]) =>
      Array.from({ length: count }, () => route)
    );
    await testDb.insert(telemetryPoints).values(
      rows.map((route, index) => ({
        name: "turn.route",
        value: 1,
        labels: { market: "in", kind, route, channel: "telegram" },
        at: new Date(from + ((to - from) * (index + 0.5)) / rows.length),
      }))
    );
  }

  it("tickets AB3's move against the week before the anchor, for the market and for Jev's reading", async () => {
    const anchor = driftAnchor(now, undefined, rule.anchorEveryDays);
    await routes(anchor - 7 * day, anchor, { chat: 210, tools: 90, work: 50 });
    await routes(anchor, now, { chat: 31, tools: 55, work: 14 });
    await jobs().tick(now);
    const fired = (await events()).filter((event) => event.rule === "AL19");
    expect(
      fired.map((event) => `${event.scope} ${event.severity}`).toSorted()
    ).toEqual(["adapter:typesafe ticket", "market:in ticket"]);
    expect(fired[0]?.value).toBeCloseTo(0.29, 2);
  });

  it("anchors on a deploy: the week before the agent's newest start is the reference", async () => {
    const deployed = now - 2 * day;
    await testDb.insert(serviceInstances).values({
      serviceClass: "agent",
      instance: "agent-1",
      startedAt: new Date(deployed),
      lastSeenAt: new Date(now),
      previousEnd: "clean",
    });
    expect(driftAnchor(now, deployed, rule.anchorEveryDays)).toBe(deployed);
    // The same mix before and after the deploy: nothing moved.
    await routes(deployed - 7 * day, deployed, {
      chat: 210,
      tools: 90,
      work: 50,
    });
    await routes(deployed, now, { chat: 60, tools: 26, work: 14 });
    const al19 = only(await jobs().measure(now), "AL19", "market:in");
    expect(al19?.shares.map((share) => share.reference.n)).toEqual([350, 350]);
    await jobs().tick(now);
    expect((await events()).filter((event) => event.rule === "AL19")).toEqual(
      []
    );
  });
});

describe("AL20: follow-ups stopped (EQ-STOP-CUSUM, decision SQ6)", () => {
  const now = Date.parse("2026-11-20T12:00:00Z");

  async function fold(stoppedADay: number, accounts: number) {
    await testDb.insert(followUpDaily).values(
      Array.from({ length: 14 }, (_, back) => ({
        day: new Date(now - (back + 1) * day).toISOString().slice(0, 10),
        market: "in",
        careSent: 30,
        checkinsStopped: stoppedADay,
      }))
    );
    await testDb.insert(kpiDaily).values({
      day: new Date(now - day).toISOString().slice(0, 10),
      market: "in",
      population: "tester",
      accountsWau: accounts,
    });
  }

  it("stays dark below 20 accounts, however many stop", async () => {
    await fold(6, 19);
    expect(
      only(await jobs().measure(now), "AL20", "market:in")
    ).toBeUndefined();
  });

  it("tickets once the chart is past its line, with the week's stop share", async () => {
    await fold(6, 20);
    await jobs().tick(now);
    expect(
      (await events()).filter((event) => event.rule === "AL20")
    ).toMatchObject([
      { kind: "fired", severity: "ticket", scope: "market:in" },
    ]);
    const al20 = only(await jobs().measure(now), "AL20", "market:in");
    expect(al20?.weekShare).toBeCloseTo(0.2, 6);
  });

  it("says nothing at a healthy 2%", async () => {
    await testDb.insert(followUpDaily).values(
      Array.from({ length: 14 }, (_, back) => ({
        day: new Date(now - (back + 1) * day).toISOString().slice(0, 10),
        market: "in",
        careSent: 50,
        checkinsStopped: 1,
      }))
    );
    await testDb.insert(kpiDaily).values({
      day: new Date(now - day).toISOString().slice(0, 10),
      market: "in",
      population: "tester",
      accountsWau: 200,
    });
    await jobs().tick(now);
    expect((await events()).filter((event) => event.rule === "AL20")).toEqual(
      []
    );
  });
});

describe("an acknowledgement, read by the job (decision SQ7)", () => {
  it("holds back the six-hour repeat of the firing it names, and only while it holds", async () => {
    const rule = ruleOf("ceiling_broken");
    await accountsAt(
      indiaSpend.ceilingMicros +
        ceilingOvershootMicros(rule, india.tasks) +
        10_000
    );
    const job = jobs();
    await job.tick(start);
    const state = (await testDb.select().from(opsAlertStates)).find(
      (row) => row.rule === "AL21"
    );
    expect(state).toMatchObject({ firing: "page", scope: "market:in" });
    await giveAlertAck(testDb, {
      rule: "AL21",
      scope: "market:in",
      firingSince: state?.since ?? new Date(start),
      reason: "known_test_spend",
      at: new Date(start + minute),
      until: new Date(start + 7 * hour),
    });
    for (
      let at = start + minute;
      at <= start + 6 * hour + minute;
      at += 5 * minute
    ) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One minute after another.
      await job.tick(at);
    }
    expect(
      (await events())
        .filter((event) => event.rule === "AL21")
        .map((event) => event.kind)
    ).toEqual(["fired"]);
    // Past its time, the page still owed goes at once.
    await job.tick(start + 7 * hour + minute);
    expect(
      (await events())
        .filter((event) => event.rule === "AL21")
        .map((event) => event.kind)
    ).toEqual(["fired", "repeated"]);
  });
});

// The tree's schema on PGlite takes a while on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
