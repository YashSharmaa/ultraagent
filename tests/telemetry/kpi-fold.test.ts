/**
 * The nightly fold on real SQL (observability plan 3.8; OV9, OV20): distinct counts that are
 * exact, a linked person counted once, cohorts that never shrink, turn costs by kind and cache,
 * and small cells merged before the person-level rows go.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { totalCount } from "@core/telemetry/histogram";
import { kpiCatalogue, kpiSchema } from "@core/telemetry/kpis";
import { costLedger } from "@db/schema/audit";
import { costDaily } from "@db/schema/costs";
import { cohortRetention, kpiDaily, turnCostDaily } from "@db/schema/kpis";
import { usageAccounts, usageDays } from "@db/schema/usage";
import {
  dayString,
  foldCohorts,
  foldCostContributors,
  foldKpiDay,
  foldTurnCosts,
  lastFoldableDay,
  marksOf,
  mergeUpKpis,
  mergeUpLookups,
} from "@db/services/kpi-fold";
import { writeSpans } from "@db/services/telemetry";
import { cohortCurves } from "@db/services/observability/kpis";
import { applyTreeSchema } from "../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const dayMs = 24 * 60 * 60_000;
const now = Date.parse("2026-11-10T20:00:00Z");
const day = "2026-11-08";
const ref = () => randomBytes(16).toString("hex");

beforeAll(async () => {
  await applyTreeSchema(client, database);
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(`
    TRUNCATE usage_accounts, usage_days, kpi_daily, cohort_retention, turn_cost_daily,
      cost_ledger, cost_daily, telemetry_spans;
  `);
});

function account(input: {
  readonly identity?: string;
  readonly person?: string;
  readonly market?: string;
  readonly population?: string;
  readonly signupDay?: string;
  readonly activated?: boolean;
  readonly firstValueMs?: number;
  readonly dayBits?: bigint;
  readonly weekBits?: bigint;
}) {
  return {
    identityRef: input.identity ?? ref(),
    personRef: input.person ?? ref(),
    market: input.market ?? "au",
    channel: "telegram",
    population: input.population ?? "tester",
    signedUpAt: new Date(Date.parse(`${input.signupDay ?? day}T09:00:00Z`)),
    signupDay: input.signupDay ?? day,
    activatedAt: input.activated ? new Date(now) : null,
    firstValueMs: input.firstValueMs ?? null,
    activeDayBits: input.dayBits ?? 0n,
    activeWeekBits: input.weekBits ?? 0n,
  };
}

function usageDay(input: {
  readonly identity: string;
  readonly person: string;
  readonly day?: string;
  readonly market?: string;
  readonly turns?: number;
  readonly valueEvents?: number;
}) {
  return {
    identityRef: input.identity,
    personRef: input.person,
    day: input.day ?? day,
    market: input.market ?? "au",
    channel: "telegram",
    population: "tester",
    turns: input.turns ?? 1,
    valueEvents: input.valueEvents ?? 0,
    inboundByKind: { text: input.turns ?? 1 },
    toolCallsByFamily: { lookup: { ok: 1, failed: 0, denied: 0 } },
  };
}

describe("kpi_daily", () => {
  it("counts accounts and people exactly, one linked person once", async () => {
    const person = ref();
    const telegram = ref();
    const imessage = ref();
    const other = ref();
    const otherPerson = ref();
    await database.insert(usageDays).values([
      usageDay({ identity: telegram, person }),
      usageDay({ identity: imessage, person, valueEvents: 1 }),
      usageDay({ identity: other, person: otherPerson, day: "2026-11-04" }),
      // Active 30 days back: outside MAU28.
      usageDay({ identity: ref(), person: ref(), day: "2026-10-09" }),
    ]);
    await database.insert(usageAccounts).values([
      account({
        identity: telegram,
        person,
        activated: true,
        firstValueMs: 42_000,
      }),
      account({ identity: imessage, person }),
    ]);
    expect(await foldKpiDay(database, day)).toBe(1);
    const [row] = await database.select().from(kpiDaily);
    expect(row).toMatchObject({
      market: "au",
      population: "tester",
      accountsDau: 2,
      peopleDau: 1,
      accountsWau: 3,
      peopleWau: 2,
      accountsMau28: 3,
      signups: 2,
      activations: 1,
      turns: 2,
      weeklyActiveDoers: 1,
      merged: false,
    });
    expect(row?.toolCallsByFamily).toEqual({
      lookup: { ok: 2, failed: 0, denied: 0 },
    });
    expect(
      totalCount({
        scale: row?.ttfvScale ?? 3,
        zero: row?.ttfvZero ?? 0,
        offset: row?.ttfvOffset ?? 0,
        counts: row?.ttfvCounts ?? [],
      })
    ).toBe(1);
  });

  it("comes out the same when folded again", async () => {
    await database
      .insert(usageDays)
      .values([usageDay({ identity: ref(), person: ref() })]);
    await foldKpiDay(database, day);
    await foldKpiDay(database, day);
    expect(await database.select().from(kpiDaily)).toHaveLength(1);
  });

  it("folds a day only once it has ended in every zone", () => {
    expect(lastFoldableDay(Date.parse("2026-11-10T11:59:00Z"))).toBe(
      "2026-11-08"
    );
    expect(lastFoldableDay(Date.parse("2026-11-10T12:00:00Z"))).toBe(
      "2026-11-09"
    );
  });

  it("merges a market of four into rest past 35 days, and founders to cell level", async () => {
    const old = dayString(now - 40 * dayMs);
    await database.insert(kpiDaily).values([
      {
        day: old,
        market: "in",
        population: "tester",
        accountsDau: 4,
        turns: 10,
      },
      {
        day: old,
        market: "au",
        population: "tester",
        accountsDau: 3,
        turns: 5,
      },
      {
        day: old,
        market: "us",
        population: "tester",
        accountsDau: 9,
        turns: 7,
      },
      {
        day: old,
        market: "us",
        population: "founder",
        accountsDau: 2,
        turns: 1,
      },
    ]);
    expect(await mergeUpKpis(database, now)).toBe(3);
    const rows = await database.select().from(kpiDaily);
    const byMarket = new Map(
      rows.map((row) => [`${row.market}:${row.population}`, row])
    );
    expect(byMarket.get("rest:tester")).toMatchObject({
      accountsDau: 7,
      turns: 15,
    });
    expect(byMarket.get("us:tester")).toMatchObject({ accountsDau: 9 });
    expect(byMarket.get("cell:founder")).toMatchObject({ accountsDau: 2 });
    expect(rows.every((row) => row.merged)).toBe(true);
    expect(await mergeUpKpis(database, now)).toBe(0);
  });
});

describe("cohort_retention", () => {
  it("reads marks from the account's bits, exactly and on or after", () => {
    const marks = marksOf({
      activeDayBits: (1n << 1n) | (1n << 9n),
      activeWeekBits: 1n << 3n,
      activeMonthBits: 0n,
    });
    expect(marks.on.d1).toBe(1);
    expect(marks.on.d7).toBe(0);
    expect(marks.onOrAfter.d7).toBe(1);
    expect(marks.onOrAfter.d30).toBe(0);
    expect(marks.on.w3).toBe(1);
    expect(marks.onOrAfter.w2).toBe(1);
    expect(marks.onOrAfter.w4).toBe(0);
  });

  it("merges a small week into its month and then the beta cohort, and never shrinks", async () => {
    const big = Array.from({ length: 21 }, () =>
      account({ signupDay: "2026-11-02", dayBits: 1n << 1n })
    );
    const small = Array.from({ length: 3 }, () =>
      account({ signupDay: "2026-10-14", dayBits: 1n << 1n })
    );
    await database.insert(usageAccounts).values([...big, ...small]);
    await foldCohorts(database);
    const rows = await database.select().from(cohortRetention);
    const week = rows.find((row) => row.cohortKind === "week");
    expect(week).toMatchObject({ cohort: "2026-11-02", size: 21 });
    expect(week?.onMarks.d1).toBe(21);
    const beta = rows.find((row) => row.cohortKind === "beta");
    expect(beta).toMatchObject({ size: 3 });
    // "Delete everything" takes an account away; its cohort keeps its history.
    const gone = big[0]?.identityRef ?? "";
    await database
      .delete(usageAccounts)
      .where(eq(usageAccounts.identityRef, gone));
    await foldCohorts(database);
    const after = await database
      .select()
      .from(cohortRetention)
      .where(eq(cohortRetention.cohortKind, "week"));
    expect(after[0]).toMatchObject({ size: 21 });
    expect(after[0]?.onMarks.d1).toBe(21);
  });
});

describe("cohort curves, as ctl kpis and the API read them", () => {
  it("say each row's market and group, since a cohort is split by both", async () => {
    await database.delete(cohortRetention);
    await database.insert(cohortRetention).values(
      [
        ["us", "founder"],
        ["us", "tester"],
        ["in", "tester"],
      ].map(([market = "", population = ""]) => ({
        cohortKind: "beta",
        cohort: "2026-11-01",
        market,
        population,
        size: 3,
      }))
    );
    const curves = await cohortCurves(database, {
      populations: ["founder", "tester"],
    });
    expect(
      curves.map(({ market, population }) => `${market}/${population}`)
    ).toEqual(["in/tester", "us/founder", "us/tester"]);
    const usOnly = await cohortCurves(database, {
      market: "us",
      populations: ["tester"],
    });
    expect(
      usOnly.map(({ market, population }) => [market, population])
    ).toEqual([["us", "tester"]]);
  });
});

describe("turn_cost_daily", () => {
  it("costs each turn by its kind and whether its model calls started cold", async () => {
    const at = Date.parse(`${day}T10:00:00Z`);
    const cold = ref();
    const warm = ref();
    const span = (
      traceId: string,
      spanId: string,
      name: "turn" | "model.call" | "tool.execute" | "voice.transcribe",
      attributes: Record<string, string | number> = {}
    ) => ({
      traceId,
      spanId,
      name,
      startedAt: at,
      durationMs: 10,
      outcome: "ok" as const,
      attributes: { market: "in", population: "tester", ...attributes },
    });
    await writeSpans(database, [
      span(cold, "1".repeat(16), "turn"),
      span(cold, "2".repeat(16), "model.call", { cached_tokens: 0 }),
      span(cold, "3".repeat(16), "tool.execute", { tool_name: "web_search" }),
      span(warm, "4".repeat(16), "turn"),
      span(warm, "5".repeat(16), "voice.transcribe"),
      span(warm, "6".repeat(16), "model.call", { cached_tokens: 800 }),
    ]);
    const cost = (traceId: string, costMicros: number | null) => ({
      at: new Date(at),
      traceId,
      market: "in",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros,
      unknownReason: costMicros === null ? "unpriced" : null,
    });
    await database
      .insert(costLedger)
      .values([cost(cold, 300), cost(cold, null), cost(warm, 120)]);
    expect(await foldTurnCosts(database, day)).toBe(2);
    const rows = await database.select().from(turnCostDaily);
    expect(rows.find((row) => row.turnKind === "one_tool")).toMatchObject({
      cache: "cold",
      turns: 1,
      costMicros: 300,
      unknownCalls: 1,
    });
    expect(rows.find((row) => row.turnKind === "voice")).toMatchObject({
      cache: "warm",
      turns: 1,
      costMicros: 120,
    });
  });
});

describe("cost_daily's contributors, and the merge lookups", () => {
  it("counts the accounts and people behind a key, and a model's accounts", async () => {
    const at = new Date(`${day}T08:00:00Z`);
    const shared = {
      day,
      market: "us",
      population: "tester",
      work: "turn.reply",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: "m1",
      route: "reply",
      attempt: "none",
    };
    await database.insert(costDaily).values([{ ...shared, calls: 3 }]);
    const person = ref();
    const row = (subjectRef: string, personRef: string) => ({
      at,
      subjectRef,
      personRef,
      market: "us",
      population: "tester",
      work: "turn.reply",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: "m1",
      route: "reply",
      costMicros: 10,
    });
    await database
      .insert(costLedger)
      .values([row(ref(), person), row(ref(), person), row(ref(), ref())]);
    expect(await foldCostContributors(database, day)).toBe(1);
    const [daily] = await database.select().from(costDaily);
    expect(daily).toMatchObject({ accounts: 3, people: 2 });
    const lookups = await mergeUpLookups(database, {
      from: Date.parse(day),
      to: Date.parse(day),
    });
    expect(lookups.accountsForModel(day, "us", "openai", "m1")).toBe(3);
    expect(lookups.accountsOn(day, "us")).toBeUndefined();
  });
});

describe("the catalogue", () => {
  it("holds every v1 KPI once, each a valid entry", () => {
    const ids = kpiCatalogue.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of kpiCatalogue)
      expect(kpiSchema.parse(entry)).toEqual(entry);
    for (const id of [
      "A1",
      "A8",
      "E1",
      "E11",
      "R1",
      "R5",
      "Q1",
      "Q9",
      "S1",
      "S6",
      "L1",
      "L4",
      "M1",
      "M3",
      "C1",
      "C10",
      "V5",
      "D1",
      "D6",
      "WAD",
    ]) {
      expect(ids).toContain(id);
    }
  });
});
