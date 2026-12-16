/**
 * The EQ round's counts (plan 7.4; EQ17, EQ62, EQ63). What we did is a point, closed by lists at
 * the hub, at the rollups and in the operator API, so a mode or a reason someone gave can never
 * ride on one; what comes from someone's words is a day count, which never reaches
 * `telemetry_points`; a read covering fewer than 20 accounts shows nothing; and E12's guardrail
 * trips past 5% stopped over 20 or more follow-ups. Made-up values only, on real SQL (PGlite).
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  checkCode,
  servedMetrics,
  unweighedMetrics,
} from "@app/ops/api/v1/answers/codes";
import { closedListsFor } from "@compose/observability";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { metricNames } from "@core/ports/telemetry";
import type { MetricPoint } from "@core/ports/telemetry";
import {
  closeEqLabels,
  eqDayCountNames,
  eqLabelList,
  eqPointNames,
  followUpShares,
  isEqDayCount,
  shownEqCounts,
} from "@core/telemetry/eq";
import { telemetryPoints } from "@db/schema/audit";
import { eqDayCounts } from "@db/schema/eq";
import { kpiDaily } from "@db/schema/kpis";
import { countEqDay, readEqDayCounts } from "@db/services/eq-counts";
import { applyTreeSchema } from "@tests/helpers/living-world";

const planted = "my dog died";

function capturing() {
  const points: MetricPoint[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: () => Promise.reject(new Error("no host")),
    readEnv: () => undefined,
    onObservabilityError: () => undefined,
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  return { composition, points };
}

const counted = (points: readonly MetricPoint[], name: string) =>
  points
    .filter((point) => point.name === name)
    .reduce((sum, point) => sum + point.value, 0);

describe("the points' lists (EQ62)", () => {
  it("keep a trim's kind and a follow-up's outcome, and nothing else", () => {
    expect(
      closeEqLabels("eq.trim", {
        market: "in",
        population: "founder",
        outcome: "opener",
      })
    ).toEqual({
      clean: { market: "in", population: "founder", outcome: "opener" },
      notAllowed: 0,
      offList: 0,
    });
    expect(
      closeEqLabels("eq.followup", {
        market: "us",
        kind: "chat",
        outcome: "held_quiet",
      }).clean
    ).toEqual({ market: "us", kind: "chat", outcome: "held_quiet" });
  });

  it("drop a mode on a point, a subject, and a word, and count each", () => {
    // A swap's mode is a day count: on a timestamped point it would tell what someone said.
    expect(
      closeEqLabels("eq.guard_swap", { market: "in", outcome: "heard" })
    ).toEqual({ clean: { market: "in" }, notAllowed: 1, offList: 0 });
    expect(
      closeEqLabels("eq.trim", { market: "in", outcome: planted, id: "u-1" })
    ).toEqual({ clean: { market: "in" }, notAllowed: 1, offList: 1 });
  });

  it("let an eq name that is not a point keep nothing at all", () => {
    expect(closeEqLabels("eq.mode", { market: "in", outcome: "care" })).toEqual(
      { clean: {}, notAllowed: 2, offList: 0 }
    );
    expect(eqLabelList("eq.mode", "outcome")).toEqual([]);
  });

  it("leave a name outside the family as it was", () => {
    expect(closeEqLabels("ops.failure", { type: "x" }).clean).toEqual({
      type: "x",
    });
  });

  it("are on the port, served by the operator API, and every code is on its list", () => {
    for (const name of eqPointNames) {
      expect(metricNames).toContain(name);
      expect(servedMetrics).toContain(name);
    }
    expect(unweighedMetrics()).toEqual([]);
    expect(checkCode("outcome", "feelings_question")).toEqual({
      shown: "feelings_question",
    });
    expect(checkCode("outcome", "heard")).toMatchObject({ hidden: true });
    // A day count's name is never a point.
    expect(metricNames).not.toContain("eq.mode");
    expect(metricNames).not.toContain("eq.ties");
  });

  it("are the rollups' lists too", () => {
    const lists = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
    });
    expect(lists.label("eq.trim", "outcome")?.has("hook")).toBe(true);
    expect(lists.label("eq.trim", "outcome")?.has("heard")).toBe(false);
    expect(lists.label("eq.followup", "kind")?.has("calendar")).toBe(true);
    expect(lists.label("eq.followup", "kind")?.has("before")).toBe(true);
    expect(lists.label("eq.guard_swap", "outcome")?.has("celebrate")).toBe(
      false
    );
    expect(lists.label("eq.trim", "market")?.has("in")).toBe(true);
  });
});

describe("the hub (EQ62)", () => {
  it("drops a word or a mode under an eq label, and counts it on the canary", async () => {
    const { composition, points } = capturing();
    composition.telemetry.metric("eq.trim", 1, {
      market: "in",
      outcome: planted,
    });
    composition.telemetry.metric("eq.guard_swap", 1, {
      market: "in",
      outcome: "care",
    });
    composition.telemetry.metric("eq.moment", 1, {
      market: "in",
      outcome: "done",
    });
    await composition.flushObservability();
    expect(JSON.stringify(points)).not.toContain(planted);
    expect(
      points.find((point) => point.name === "eq.guard_swap")?.labels
    ).toEqual({ market: "in" });
    expect(counted(points, "telemetry.content_canary")).toBe(1);
    expect(counted(points, "telemetry.unknown_attribute")).toBe(1);
    expect(points.find((point) => point.name === "eq.moment")?.labels).toEqual({
      market: "in",
      outcome: "done",
    });
  });
});

describe("the day counts' lists (EQ17)", () => {
  it("hold every mode but held, and a reason from its own list", () => {
    expect(isEqDayCount("eq.mode", "care")).toBe(true);
    expect(isEqDayCount("eq.mode", "late")).toBe(true);
    expect(isEqDayCount("eq.mode", "held")).toBe(false);
    expect(isEqDayCount("eq.followup", "sensitive")).toBe(true);
    expect(isEqDayCount("eq.followup", planted)).toBe(false);
    expect(isEqDayCount("eq.guard_swap", "late")).toBe(false);
    expect(isEqDayCount("eq.nothing", "added")).toBe(false);
    expect(eqDayCountNames).toContain("eq.ties");
  });

  it("show nothing for a read covering fewer than 20 accounts", () => {
    const rows = [
      { name: "eq.mode", code: "heard", count: 3 },
      { name: "eq.mode", code: "heard", count: 2 },
      { name: "eq.mode", code: planted, count: 9 },
    ];
    const read = (accountsCovered: number | undefined) =>
      shownEqCounts({
        market: "in",
        from: "2026-11-01",
        to: "2026-11-07",
        accountsCovered,
        rows,
      });
    expect(read(19)).toMatchObject({ suppressed: true, counts: [] });
    expect(read(undefined)).toMatchObject({ suppressed: true, counts: [] });
    expect(read(20)).toMatchObject({
      suppressed: false,
      counts: [{ name: "eq.mode", code: "heard", count: 5 }],
    });
  });
});

describe("E12's guardrail (plan 7.4)", () => {
  const week = {
    sent: 20,
    answered: 12,
    reacted: 4,
    stopped: 2,
    offered: 20,
    taken: 5,
    activeAccounts: 40,
  };

  // E12's guardrail is the stop chart since EQ-STOP-CUSUM (decision SQ6): the rule before it,
  // more than 5% of 20 or more in seven days, fired within 28 days on 19% to 43% of healthy markets.
  it("trips when the stop chart crosses its line, and not on one thin day (EQ-STOP-CUSUM, SQ6)", () => {
    const tenPercent = Array.from({ length: 7 }, () => ({
      sent: 20,
      stopped: 2,
    }));
    expect(followUpShares({ ...week, days: tenPercent })).toEqual({
      perActiveAccount: 0.5,
      answered: 0.6,
      reacted: 0.2,
      stopped: 0.1,
      taken: 0.25,
      guardrailTripped: true,
    });
    // The old rule's case, 2 of 20 on their own, is not enough for the chart to call it.
    expect(
      followUpShares({ ...week, days: [{ sent: 20, stopped: 2 }] })
        .guardrailTripped
    ).toBe(false);
    // A healthy 2% stays down however long it runs.
    expect(
      followUpShares({
        ...week,
        days: Array.from({ length: 60 }, () => ({ sent: 50, stopped: 1 })),
      }).guardrailTripped
    ).toBe(false);
    expect(followUpShares(week).guardrailTripped).toBe(false);
  });

  it("says nothing with fewer than 20 behind a share, and never trips on them", () => {
    const few = followUpShares({ ...week, sent: 19, stopped: 5, offered: 3 });
    expect(few).toMatchObject({
      answered: null,
      stopped: null,
      taken: null,
      guardrailTripped: false,
    });
    expect(
      followUpShares({ ...week, activeAccounts: 2 }).perActiveAccount
    ).toBeNull();
    // Below 20 accounts the chart is dark, however loud its days (EQ17).
    expect(
      followUpShares({
        ...week,
        activeAccounts: 19,
        days: Array.from({ length: 7 }, () => ({ sent: 20, stopped: 5 })),
      }).guardrailTripped
    ).toBe(false);
  });
});

describe("the day-count writer, on real SQL (EQ17)", () => {
  const client = new PGlite();
  const database = drizzle(client);

  beforeAll(async () => {
    await applyTreeSchema(client, database);
  }, 120_000);

  afterAll(async () => {
    await client.close();
  });

  it("adds to a day, a market and a code, and never writes a point", async () => {
    const at = Date.parse("2026-11-10T18:30:00Z");
    await countEqDay(database, {
      name: "eq.mode",
      code: "heard",
      market: "in",
      at,
    });
    await countEqDay(database, {
      name: "eq.mode",
      code: "heard",
      market: "in",
      at,
    });
    await countEqDay(database, {
      name: "eq.ties",
      code: "added",
      market: "in",
      at,
    });
    expect(
      (await database.select().from(eqDayCounts)).toSorted((a, b) =>
        a.name.localeCompare(b.name)
      )
    ).toEqual([
      {
        day: "2026-11-10",
        market: "in",
        name: "eq.mode",
        code: "heard",
        count: 2,
      },
      {
        day: "2026-11-10",
        market: "in",
        name: "eq.ties",
        code: "added",
        count: 1,
      },
    ]);
    expect(await database.select().from(telemetryPoints)).toEqual([]);
  });

  it("refuses a code off its list before anything is written", async () => {
    await expect(
      countEqDay(database, {
        name: "eq.mode",
        // SAFETY: a word where a code goes, which the type would refuse at compile time.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The point of the test.
        code: planted as "heard",
        market: "in",
        at: Date.now(),
      })
    ).rejects.toThrow("has no day count");
    expect(
      JSON.stringify(await database.select().from(eqDayCounts))
    ).not.toContain(planted);
  });

  it("reads back nothing until 20 accounts stand behind the days read", async () => {
    const read = () =>
      readEqDayCounts(database, {
        from: "2026-11-10",
        to: "2026-11-10",
        market: "in",
      });
    expect(await read()).toMatchObject({ suppressed: true, counts: [] });
    await database.insert(kpiDaily).values({
      day: "2026-11-10",
      market: "in",
      population: "tester",
      accountsDau: 20,
    });
    expect(await read()).toMatchObject({
      suppressed: false,
      counts: [
        { name: "eq.mode", code: "heard", count: 2 },
        { name: "eq.ties", code: "added", count: 1 },
      ],
    });
  });
});
