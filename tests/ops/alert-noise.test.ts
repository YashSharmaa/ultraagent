/**
 * Two of the founders' standing alerts were noise by construction (2026-11-30), on real SQL
 * (PGlite with the tree's schema):
 *
 * - AL13's lag read the oldest row of `rollup_watermarks`, which also holds the purge horizons,
 *   about 35 days back by design, so it read 50,637 minutes with every rollup fresh. It reads the
 *   points' and the spans' own watermarks now, and a stale one still reads stale.
 * - AL11 counts the accounts active in each market, so a market of two founders is never raised.
 *
 * Made-up references only.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { costSpendWindows, telemetrySpans } from "@db/schema/audit";
import { rollupWatermarks } from "@db/schema/telemetry";
import { alertQueries } from "@db/services/alerts";
import { applyTreeSchema } from "@tests/helpers/living-world";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const now = Date.parse("2026-11-30T04:00:00Z");
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

describe("AL13 reads what has arrived, never the purge horizons", () => {
  it("is three minutes behind with fresh rollups and horizons 35 days back", async () => {
    await testDb.insert(rollupWatermarks).values([
      { source: "points", watermark: new Date(now - 3 * minuteMs) },
      { source: "spans", watermark: new Date(now - 2 * minuteMs) },
      { source: "purged.hours", watermark: new Date(now - 35 * dayMs) },
      { source: "purged.points", watermark: new Date(now - 35 * dayMs) },
      { source: "purged.spans", watermark: new Date(now - 35 * dayMs) },
    ]);
    const lag = await alertQueries(testDb).rollupLagMinutes(now);
    expect(lag).toBeCloseTo(3, 5);
  });

  it("still reads a stale rollup as stale", async () => {
    await testDb
      .update(rollupWatermarks)
      .set({ watermark: new Date(now - 90 * minuteMs) })
      .where(eq(rollupWatermarks.source, "spans"));
    const lag = await alertQueries(testDb).rollupLagMinutes(now);
    expect(lag).toBeCloseTo(90, 5);
  });
});

describe("AL11's count of who is active", () => {
  it("counts each market's accounts with a billed day since then, once each", async () => {
    const day = (back: number) => new Date(now - back * dayMs);
    await testDb.insert(costSpendWindows).values([
      { subjectRef: "ref-a", market: "in", windowStart: day(1) },
      { subjectRef: "ref-a", market: "in", windowStart: day(0) },
      { subjectRef: "ref-b", market: "au", windowStart: day(1) },
      { subjectRef: "ref-c", market: "au", windowStart: day(9) },
    ]);
    const counts = await alertQueries(testDb).activeAccountsByMarket(
      new Date(now - 2 * dayMs)
    );
    expect(Object.fromEntries(counts)).toEqual({ in: 1, au: 1 });
  });
});

describe("AL11 reads a person's own turns", () => {
  it("never takes a reach we started for someone messaging", async () => {
    const span = (
      spanId: string,
      minutesBack: number,
      attributes: Record<string, string>
    ) => ({
      traceId: spanId.padEnd(32, "0"),
      spanId,
      name: "turn",
      startedAt: new Date(now - minutesBack * minuteMs),
      durationMs: 10,
      outcome: "ok",
      attributes,
    });
    await testDb.insert(telemetrySpans).values([
      span("a1", 600, { market: "in", channel: "telegram" }),
      span("a2", 5, {
        market: "in",
        trigger: "proactive",
        channel: "telegram",
      }),
    ]);
    const last = await alertQueries(testDb).lastTurnByMarket(
      new Date(now - 2 * dayMs)
    );
    expect(last.get("in")).toBe(now - 600 * minuteMs);
  });
});
