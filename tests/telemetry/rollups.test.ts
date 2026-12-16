/**
 * The minute job on real SQL (observability plan 3.2 to 3.7; OV2, OV3, OV19, OV20). Each test
 * says what must not happen: a row counted twice, a late row lost, a bad code kept, a legal
 * counter in a minute, a market of four standing alone past 35 days.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { quantile } from "@core/telemetry/histogram";
import type { ClosedLists } from "@core/telemetry/rollup";
import {
  costLedger,
  telemetryPoints,
  telemetryRollups,
} from "@db/schema/audit";
import {
  load15m,
  loadDaily,
  metricRollupsDay,
  metricRollupsMinute,
  rollupWatermarks,
  sloCountsHour,
  sloCountsMinute,
  spanRollupsDay,
  spanRollupsHour,
  spanRollupsMinute,
} from "@db/schema/telemetry";
import {
  mergeUpDays,
  purgeRollups,
  recordPurgeHorizon,
  rollUpTelemetry,
  rollupDrift,
} from "@db/services/rollups";
import {
  metricSample,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import { applyTreeSchema } from "../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** A fixed hour well inside every window, so a test never straddles a boundary by chance. */
const now = Math.floor(Date.now() / hour) * hour + 30 * minute;

const lists: ClosedLists = {
  label: (metric, label) => {
    if (label === "market") return new Set(["us", "in", "au", "deployment"]);
    if (metric === "ops.failure" && label === "type") {
      return new Set(["inbound", "other"]);
    }
    return undefined;
  },
  dimension: (dimension) => {
    if (dimension === "toolName") return new Set(["web_search", "run_code"]);
    if (dimension === "market") return new Set(["us", "in", "au"]);
    return undefined;
  },
  familyOf: (tool) =>
    tool === "web_search" ? "search" : tool === "run_code" ? "make" : undefined,
};

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(`
    TRUNCATE telemetry_points, telemetry_spans, telemetry_rollups, telemetry_rollups_minute,
      telemetry_rollups_day, span_rollups_minute, span_rollups_hour, span_rollups_day,
      slo_counts_minute, slo_counts_hour, slo_counts_day, load_15m, load_daily,
      rollup_watermarks, cost_ledger;
  `);
});

const point = (
  name: Parameters<typeof writeMetricPoints>[1][number]["name"],
  value: number,
  at: number,
  labels: Record<string, string> = { market: "us" }
) => ({ name, value, labels, at });

let spanCounter = 0;
const span = (
  name: Parameters<typeof writeSpans>[1][number]["name"],
  startedAt: number,
  durationMs: number,
  attributes: Record<string, string | number | boolean> = {},
  outcome: "ok" | "failed" = "ok"
) => {
  spanCounter += 1;
  return {
    traceId: "a".repeat(32),
    spanId: spanCounter.toString(16).padStart(16, "0"),
    name,
    startedAt,
    durationMs,
    outcome,
    attributes: { market: "us", ...attributes },
  };
};

describe("the minute job", () => {
  it("rolls points into minutes, hours and days, with real percentiles", async () => {
    const at = now - 10 * minute;
    await writeMetricPoints(database, [
      ...[100, 200, 300, 400].map((value) =>
        point("turn.delivered", value, at, { market: "us", kind: "tool_free" })
      ),
      point("turn.delivered", 900, at + minute, {
        market: "us",
        kind: "tool_free",
      }),
    ]);
    const report = await rollUpTelemetry(database, { now, lists });
    expect(report.points.minutes).toBe(2);
    const minutes = await database
      .select()
      .from(metricRollupsMinute)
      .orderBy(asc(metricRollupsMinute.bucket));
    expect(minutes.map((row) => row.count)).toEqual([4, 1]);
    expect(minutes[0]).toMatchObject({ sum: 1000, min: 100, max: 400 });
    const [hourRow] = await database.select().from(telemetryRollups);
    expect(hourRow).toMatchObject({ count: 5, sum: 1900, min: 100, max: 900 });
    expect(hourRow?.labels).toEqual({ market: "us", kind: "tool_free" });
    // p50 of 100..400 and 900 is 300, from the histogram, within a bucket's half width.
    expect(Math.abs((hourRow?.p50 ?? 0) - 300) / 300).toBeLessThan(0.045);
    const [dayRow] = await database.select().from(metricRollupsDay);
    expect(dayRow).toMatchObject({ count: 5, merged: false });
  });

  it("counts nothing twice, however often it runs", async () => {
    await writeMetricPoints(database, [
      point("task.wall_ms", 50, now - 5 * minute),
      point("task.wall_ms", 70, now - 5 * minute),
    ]);
    await rollUpTelemetry(database, { now, lists });
    await rollUpTelemetry(database, { now, lists });
    await rollUpTelemetry(database, { now, lists });
    const [row] = await database.select().from(metricRollupsMinute);
    expect(row?.count).toBe(2);
    const [hourRow] = await database.select().from(telemetryRollups);
    expect(hourRow?.count).toBe(2);
  });

  it("a point that arrives late for an old minute is added once, to that minute", async () => {
    const at = now - 20 * minute;
    await writeMetricPoints(database, [point("task.wall_ms", 10, at)]);
    await rollUpTelemetry(database, { now, lists });
    await writeMetricPoints(database, [point("task.wall_ms", 30, at + 5_000)]);
    await rollUpTelemetry(database, { now, lists });
    await rollUpTelemetry(database, { now, lists });
    const rows = await database.select().from(metricRollupsMinute);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ count: 2, sum: 40 });
  });

  it("an insert that committed behind the watermark is still counted", async () => {
    await writeMetricPoints(database, [point("task.wall_ms", 1, now - minute)]);
    await rollUpTelemetry(database, { now, lists });
    const [mark] = await database
      .select()
      .from(rollupWatermarks)
      .where(eq(rollupWatermarks.source, "points"));
    // Stamped two minutes before the watermark, as a slow transaction's row would be.
    await database.insert(telemetryPoints).values({
      name: "task.wall_ms",
      value: 2,
      labels: { market: "us" },
      at: new Date(now - minute),
      ingestedAt: new Date((mark?.watermark.getTime() ?? 0) - 2 * minute),
    });
    await rollUpTelemetry(database, { now, lists });
    const [row] = await database.select().from(metricRollupsMinute);
    expect(row).toMatchObject({ count: 2, sum: 3 });
  });

  it("drops a label that fails its closed list, and counts it once", async () => {
    await writeMetricPoints(database, [
      point("ops.failure", 1, now - minute, { type: "inbound" }),
      point("ops.failure", 1, now - minute, { type: "hello" }),
    ]);
    const first = await rollUpTelemetry(database, { now, lists });
    expect(first.points.suspect).toBe(1);
    const rows = await database.select().from(metricRollupsMinute);
    const labels = rows.map((row) => row.labels);
    expect(labels).toHaveLength(2);
    expect(labels).toContainEqual({});
    expect(labels).toContainEqual({ type: "inbound" });
    const again = await rollUpTelemetry(database, { now, lists });
    expect(again.points.suspect).toBe(0);
  });

  it("never puts a legal counter in a minute or a day, and keeps its hour", async () => {
    await writeMetricPoints(database, [
      point("crisis.referral", 1, now - minute, { state: "CA" }),
      point("abuse.guard", 1, now - minute, { kind: "flood" }),
    ]);
    await rollUpTelemetry(database, { now, lists });
    expect(await database.select().from(metricRollupsMinute)).toHaveLength(0);
    const hours = await database.select().from(telemetryRollups);
    expect(hours.map((row) => row.name).toSorted()).toEqual([
      "abuse.guard",
      "crisis.referral",
    ]);
    const days = await database.select().from(metricRollupsDay);
    expect(days.map((row) => row.name)).toEqual(["abuse.guard"]);
  });
});

describe("span rollups", () => {
  it("keep codes, durations, first tokens, tokens and money, and strip every id", async () => {
    const at = now - 3 * minute;
    await writeSpans(database, [
      span("model.call", at, 800, {
        adapter: "openai",
        model: "m1",
        route: "reply",
        ttft_ms: 300,
        input_tokens: 1000,
        cached_tokens: 0,
        output_tokens: 50,
        cost_micros: 1200,
        turn_key: "turn-abc",
        provider_response_id: "resp_1",
      }),
      span("model.call", at + 1000, 1200, {
        adapter: "openai",
        model: "m1",
        route: "reply",
        ttft_ms: 500,
        input_tokens: 1000,
        cached_tokens: 900,
        output_tokens: 70,
        cost_unknown: true,
      }),
      span("tool.execute", at, 50, { tool_name: "web_search" }),
      span("tool.execute", at, 60, { tool_name: "plantedword" }),
    ]);
    const report = await rollUpTelemetry(database, { now, lists });
    expect(report.spans.suspect).toBe(1);
    const rows = await database.select().from(spanRollupsMinute);
    const calls = rows.filter((row) => row.name === "model.call");
    expect(
      calls.map((row) => row.cache ?? "").toSorted((a, b) => a.localeCompare(b))
    ).toEqual(["cold", "warm"]);
    expect(calls.reduce((sum, row) => sum + row.costMicros, 0)).toBe(1200);
    expect(calls.reduce((sum, row) => sum + row.costUnknown, 0)).toBe(1);
    expect(calls.reduce((sum, row) => sum + row.ttftCount, 0)).toBe(2);
    const tools = rows.filter((row) => row.name === "tool.execute");
    const pairs = tools.map((row) => [row.toolName, row.family]);
    expect(pairs).toHaveLength(2);
    expect(pairs).toContainEqual(["web_search", "search"]);
    expect(pairs).toContainEqual([null, null]);
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain("turn-abc");
    expect(serialized).not.toContain("resp_1");
    expect(serialized).not.toContain("plantedword");
    const [hourRow] = await database
      .select()
      .from(spanRollupsHour)
      .where(eq(spanRollupsHour.cache, "cold"));
    expect(hourRow).toMatchObject({ count: 1, inputTokens: 1000 });
    // Two model calls (cold and warm) and two tool groups, the bad name's code dropped.
    expect(await database.select().from(spanRollupsDay)).toHaveLength(4);
  });
});

describe("exact counts per objective", () => {
  it("counts good and total for a latency target and for turn_ok", async () => {
    const at = now - 2 * minute;
    await writeMetricPoints(database, [
      point("turn.delivered", 1500, at, { market: "us", kind: "tool_free" }),
      point("turn.delivered", 2500, at, { market: "us", kind: "tool_free" }),
      point("turn.delivered", 1000, at, { market: "us", kind: "voice" }),
    ]);
    await writeSpans(database, [
      span("turn", at, 900),
      span("turn", at, 900),
      span("turn", at, 900, {}, "failed"),
    ]);
    await rollUpTelemetry(database, { now, lists });
    const rows = await database.select().from(sloCountsMinute);
    const byObjective = new Map(rows.map((row) => [row.objective, row]));
    expect(byObjective.get("tool_free_reply")).toMatchObject({
      good: 1,
      total: 2,
      market: "us",
    });
    expect(byObjective.get("voice_reply")).toMatchObject({ good: 1, total: 1 });
    expect(byObjective.get("turn_ok")).toMatchObject({ good: 2, total: 3 });
    const hours = await database.select().from(sloCountsHour);
    expect(hours.find((row) => row.objective === "turn_ok")).toMatchObject({
      good: 2,
      total: 3,
    });
  });
});

describe("load", () => {
  it("keeps each 15 minutes' peaks per market", async () => {
    const bucket =
      Math.floor((now - 20 * minute) / (15 * minute)) * 15 * minute;
    await writeMetricPoints(database, [
      point("turn.inbound", 1, bucket + minute, { market: "in", kind: "text" }),
      point("turn.inbound", 1, bucket + minute, {
        market: "in",
        kind: "voice",
      }),
      point("load.turns_in_flight", 3, bucket + 2 * minute, { market: "in" }),
      point("load.turns_in_flight", 5, bucket + 3 * minute, { market: "in" }),
      point("task.started", 1, bucket + 4 * minute, { market: "in" }),
    ]);
    await writeSpans(database, [
      span("turn", bucket + minute, 100, { market: "in" }),
      span("turn", bucket + minute + 1000, 100, { market: "in" }),
      span("turn", bucket + 5 * minute, 100, { market: "in" }),
    ]);
    await database.insert(costLedger).values({
      at: new Date(bucket + minute),
      market: "in",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: 10,
    });
    await rollUpTelemetry(database, { now, lists });
    const [row] = await database
      .select()
      .from(load15m)
      .where(eq(load15m.bucket, new Date(bucket)));
    expect(row).toMatchObject({
      market: "in",
      activeEvents: 2,
      modelCalls: 1,
      tasksStarted: 1,
      busiestMinuteTurns: 2,
      maxTurnsInFlight: 5,
    });
  });

  it("keeps each finished day's busiest 15 minutes, a small market as rest", async () => {
    const yesterday = Math.floor(now / day) * day - day;
    await database.insert(load15m).values([
      { bucket: new Date(yesterday + hour), market: "in", activeEvents: 3 },
      { bucket: new Date(yesterday + 2 * hour), market: "in", activeEvents: 9 },
      { bucket: new Date(yesterday + 2 * hour), market: "us", activeEvents: 4 },
    ]);
    await mergeUpDays(database, {
      now,
      lookups: {
        accountsOn: (_day, market) => (market === "us" ? 7 : 2),
        accountsForModel: () => undefined,
      },
    });
    const rows = await database.select().from(loadDaily);
    const byMarket = new Map(rows.map((row) => [row.market, row]));
    expect(byMarket.get("cell")).toMatchObject({ activeEvents: 13 });
    expect(byMarket.get("rest")).toMatchObject({ activeEvents: 9 });
    expect(byMarket.get("us")).toMatchObject({ activeEvents: 4 });
    expect(byMarket.has("in")).toBe(false);
  });
});

describe("past 35 days (R20)", () => {
  it("merges a day row upward: a small market to rest, founders apart, a thin model to its adapter, a tool to its family", async () => {
    const old = now - 40 * day;
    await writeMetricPoints(database, [
      point("model.tokens", 10, old, {
        market: "in",
        adapter: "openai",
        model: "m1",
        kind: "input",
      }),
      point("model.tokens", 20, old, {
        market: "au",
        adapter: "openai",
        model: "m1",
        kind: "input",
      }),
      point("model.tokens", 5, old, {
        market: "us",
        population: "founder",
        adapter: "openai",
        model: "m1",
        kind: "input",
      }),
    ]);
    await writeSpans(database, [
      span("tool.execute", old, 40, { market: "in", tool_name: "web_search" }),
      span("tool.execute", old, 60, { market: "au", tool_name: "web_search" }),
    ]);
    const lookups = {
      accountsOn: (_day: string, market: string) => (market === "us" ? 9 : 4),
      accountsForModel: () => 2,
    };
    // Never rolled before: straight from the raw rows, and merged at once.
    const report = await rollUpTelemetry(database, { now, lists, lookups });
    expect(report.points.tooOld).toBe(0);
    const days = await database.select().from(metricRollupsDay);
    expect(days.every((row) => row.merged)).toBe(true);
    const labels = days.map((row) => row.labels);
    expect(labels).toContainEqual({
      market: "rest",
      adapter: "openai",
      kind: "input",
    });
    expect(labels).toContainEqual({
      market: "cell",
      population: "founder",
      adapter: "openai",
      kind: "input",
    });
    const rest = days.find((row) => row.labels.market === "rest");
    expect(rest).toMatchObject({ count: 2, sum: 30 });
    const spans = await database.select().from(spanRollupsDay);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      market: "rest",
      toolName: null,
      family: "search",
      count: 2,
    });
  });

  it("merges a day rolled while young once it crosses the line, and only once", async () => {
    const young = now - 2 * day;
    await writeMetricPoints(database, [
      point("turn.delivered", 100, young, { market: "in", kind: "tool_free" }),
      point("turn.delivered", 300, young, { market: "us", kind: "tool_free" }),
    ]);
    await rollUpTelemetry(database, { now, lists });
    const later = now + 40 * day;
    const lookups = {
      accountsOn: (_day: string, market: string) => (market === "us" ? 5 : 1),
      accountsForModel: () => undefined,
    };
    const first = await mergeUpDays(database, { now: later, lookups });
    expect(first.metricDays).toBe(2);
    const days = await database.select().from(metricRollupsDay);
    expect(
      days
        .map((row) => row.labels.market ?? "")
        .toSorted((a, b) => a.localeCompare(b))
    ).toEqual(["rest", "us"]);
    const second = await mergeUpDays(database, { now: later, lookups });
    expect(second.metricDays).toBe(0);
  });

  it("counts a row too late for any tier, and never places it", async () => {
    const ancient = now - 50 * day;
    await recordPurgeHorizon(database, "points", new Date(now - 36 * day));
    await writeMetricPoints(database, [point("task.wall_ms", 5, ancient)]);
    const report = await rollUpTelemetry(database, { now, lists });
    expect(report.points.tooOld).toBe(1);
    expect(await database.select().from(metricRollupsDay)).toHaveLength(0);
  });
});

describe("purges and drift", () => {
  it("ends each tier at its own time, the legal hours and the clocked points included", async () => {
    await writeMetricPoints(database, [
      point("turn.delivered", 100, now - 2 * day),
      point("crisis.referral", 1, now - 2 * day, { state: "CA" }),
      point("resource.memory_bytes", 1e8, now - 2 * day, {
        class: "agent",
        instance: "agent-1",
      }),
    ]);
    await rollUpTelemetry(database, { now, lists });
    const purged = await purgeRollups(database, now + 4 * day);
    expect(purged.minuteRows).toBeGreaterThan(0);
    expect(purged.clockedPoints).toBe(1);
    expect(await database.select().from(metricRollupsMinute)).toHaveLength(0);
    // Inside 35 days the hours stay.
    expect(await database.select().from(telemetryRollups)).toHaveLength(3);
    await purgeRollups(database, now + 40 * day);
    const hours = await database.select().from(telemetryRollups);
    expect(hours.map((row) => row.name)).toEqual(["crisis.referral"]);
    // The day rows carry on past the hours.
    expect(
      (await database.select().from(metricRollupsDay)).length
    ).toBeGreaterThan(0);
  });

  it("finds the rollups adding up, and says when they don't", async () => {
    const yesterday = Math.floor(now / day) * day - day + hour;
    await writeMetricPoints(database, [
      point("turn.delivered", 1, yesterday),
      point("cost.spend_micros", 500, yesterday),
    ]);
    await database.insert(costLedger).values({
      at: new Date(yesterday),
      market: "us",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: 500,
    });
    await rollUpTelemetry(database, { now, lists });
    const clean = await rollupDrift(database, now);
    expect(clean).toMatchObject({ points: 0, cost: 0 });
    await database.insert(costLedger).values({
      at: new Date(yesterday),
      market: "us",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: 500,
    });
    const drifted = await rollupDrift(database, now);
    expect(drifted.cost).toBeCloseTo(0.5, 5);
  });

  it("reads one quantile from minute rows merged with hours", async () => {
    const values = Array.from({ length: 50 }, (_, i) => 100 + i * 10);
    await writeMetricPoints(
      database,
      values.map((value, i) =>
        point("judge.latency", value, now - (i % 5) * minute)
      )
    );
    await rollUpTelemetry(database, { now, lists });
    const [hourRow] = await database.select().from(telemetryRollups);
    expect(hourRow?.count).toBe(50);
    const h = {
      scale: hourRow?.hScale ?? 3,
      zero: hourRow?.hZero ?? 0,
      offset: hourRow?.hOffset ?? 0,
      counts: hourRow?.hCounts ?? [],
    };
    const p50 = quantile(h, 0.5, { min: hourRow?.min, max: hourRow?.max }) ?? 0;
    expect(Math.abs(p50 - 345) / 345).toBeLessThan(0.045);
  });
});

describe("metricSample (R6)", () => {
  it("answers a 60-day window from day rows, hours and raw points as one, n the sum of all", async () => {
    const labels = { kind: "tool_free" };
    const old = Array.from({ length: 30 }, (_, i) => 200 + i * 7);
    const middle = Array.from({ length: 40 }, (_, i) => 900 + i * 13);
    const fresh = Array.from({ length: 10 }, (_, i) => 3000 + i * 50);
    await writeMetricPoints(database, [
      ...old.map((value) =>
        point("turn.delivered", value, now - 40 * day, labels)
      ),
      ...middle.map((value) =>
        point("turn.delivered", value, now - 10 * day, labels)
      ),
    ]);
    await rollUpTelemetry(database, { now, lists });
    // The day 40 days back is merged once the nightly job sees it past the line.
    await mergeUpDays(database, { now });
    // Arrived after the job's last run: raw only.
    await writeMetricPoints(
      database,
      fresh.map((value) =>
        point("turn.delivered", value, Date.now() - 1000, labels)
      )
    );
    const sample = await metricSample(database, {
      name: "turn.delivered",
      labels,
      since: new Date(now - 60 * day),
    });
    expect(sample.count).toBe(80);
    expect(sample.estimated).toBe(false);
    const all = [...old, ...middle, ...fresh].toSorted((a, b) => a - b);
    const exact = (q: number) => {
      const rank = q * (all.length - 1);
      const below = Math.floor(rank);
      const low = all[below] ?? 0;
      const high = all[Math.min(all.length - 1, below + 1)] ?? low;
      return low + (rank - below) * (high - low);
    };
    for (const [q, value] of [
      [0.5, sample.p50],
      [0.9, sample.p90],
      [0.99, sample.p99],
    ] as const) {
      expect(Math.abs((value ?? 0) - exact(q)) / exact(q)).toBeLessThan(0.045);
    }
  });

  it("leaves synthetic accounts out unless asked, and says nothing for nothing", async () => {
    await writeMetricPoints(database, [
      point("turn.delivered", 100, Date.now() - 1000, {
        population: "founder",
      }),
      point("turn.delivered", 9000, Date.now() - 1000, {
        population: "synthetic",
      }),
    ]);
    const since = new Date(Date.now() - hour);
    const everyone = await metricSample(database, {
      name: "turn.delivered",
      labels: {},
      since,
    });
    expect(everyone.count).toBe(1);
    const synthetic = await metricSample(database, {
      name: "turn.delivered",
      labels: {},
      since,
      populations: ["synthetic"],
    });
    expect(synthetic.count).toBe(1);
    const none = await metricSample(database, {
      name: "judge.latency",
      labels: {},
      since,
    });
    expect(none).toMatchObject({ count: 0, p50: undefined, p99: undefined });
  });
});
