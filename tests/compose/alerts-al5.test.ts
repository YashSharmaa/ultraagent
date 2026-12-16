/**
 * AL5 and AL13 through the alert job, on real SQL (PGlite with the tree's schema), as a cell with
 * more than 28 days of telemetry sees them (telemetry-privacy I1 step 1, decision GA5). Before the
 * fix, each week-back window AL5 compared with ran on to now and so held the errors it was compared
 * with: 50 errors in ten minutes made a baseline of at least 50, and nothing could ever page.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import {
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "@db/schema/alerts";
import { costLedger, telemetryPoints } from "@db/schema/audit";
import { alertQueries } from "@db/services/alerts";
import type { FoundersCounts } from "@db/services/founders";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { createAlertJobs } from "@compose/alerts";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const now = Date.parse("2026-11-10T12:00:00Z");
const minute = 60_000;
const day = 24 * 60 * minute;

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

function job() {
  return createAlertJobs({
    queries: {
      ...alertQueries(testDb),
      foundersCounts: () => Promise.resolve(quietCounts),
    },
    rules: alertRules,
    plane: () => Promise.resolve(controlPlane),
    budgets: {},
    onAccountFailure: () => undefined,
    mail: () => Promise.resolve(undefined),
    operatorAddresses: () => Promise.resolve([]),
    productName: "Agent",
    now: () => now,
    log: () => undefined,
  });
}

/** One failed call to a vendor, as the wire counts it: one point (decision XF8). */
const failure = (at: number) => ({
  name: "vendor.errors",
  value: 1,
  labels: { adapter: "openai", error_tag: "status_500" },
  at: new Date(at),
});

/** One billed try. */
const billed = (at: number) => ({
  at: new Date(at),
  market: "us",
  port: "llm",
  adapter: "openai",
  kind: "model",
  costMicros: 10,
});

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  await testDb.delete(opsAlertEvents);
  await testDb.delete(opsAlertStates);
  await testDb.delete(opsAlertRuns);
  await testDb.delete(telemetryPoints);
  await testDb.delete(costLedger);
});

describe("AL5 past a cell's 28th day", () => {
  it("pages on 50 errors in ten minutes when each week back had 0 to 2 in its window", async () => {
    // Thirty days of history: a stray error every day at 03:00, away from every window compared.
    const history = Array.from({ length: 30 }, (_, index) =>
      failure(now - (index + 1) * day - 9 * 60 * minute)
    );
    // The same ten minutes a week back, then two, three and four weeks back: 2, 0, 1 and 2.
    const weekBack = [2, 0, 1, 2].flatMap((count, index) =>
      Array.from({ length: count }, (_, at) =>
        failure(now - (index + 1) * 7 * day - (3 + at) * minute)
      )
    );
    // Now: 50 failed calls in the last ten minutes, beside 200 billed tries. One of the failures
    // was retried and then went through, so it is one point and two billed tries, never two.
    const recent = Array.from({ length: 50 }, (_, index) =>
      failure(now - (1 + (index % 9)) * minute)
    );
    const tries = Array.from({ length: 200 }, (_, index) =>
      billed(now - (1 + (index % 9)) * minute)
    );
    await testDb
      .insert(telemetryPoints)
      .values([...history, ...weekBack, ...recent]);
    await testDb.insert(costLedger).values(tries);
    expect(await job().tick()).toEqual(
      expect.objectContaining({ evaluated: true })
    );
    const pages = (await testDb.select().from(opsAlertEvents)).filter(
      (event) => event.rule === "AL5"
    );
    expect(pages.map((event) => event.severity)).toEqual(["page"]);
  });

  it("stays quiet when this hour a week back had as many errors as now", async () => {
    const history = Array.from({ length: 30 }, (_, index) =>
      failure(now - (index + 1) * day - 9 * 60 * minute)
    );
    const sameEachWeek = [1, 2, 3, 4].flatMap((weeks) =>
      Array.from({ length: 20 }, (_, index) =>
        failure(now - weeks * 7 * day - (1 + (index % 9)) * minute)
      )
    );
    const recent = Array.from({ length: 20 }, (_, index) =>
      failure(now - (1 + (index % 9)) * minute)
    );
    await testDb
      .insert(telemetryPoints)
      .values([...history, ...sameEachWeek, ...recent]);
    await job().tick();
    expect(
      (await testDb.select().from(opsAlertEvents)).filter(
        (event) => event.rule === "AL5"
      )
    ).toEqual([]);
  });
});

describe("AL13's drift", () => {
  it("reads all three drifts the nightly job writes, not only the newest", async () => {
    const drift = (type: string, value: number, minutesAgo: number) => ({
      name: "telemetry.rollup_drift",
      value,
      labels: { type },
      at: new Date(now - minutesAgo * minute),
    });
    // Spans drifted 2%, written a little before the clean cost figure.
    await testDb
      .insert(telemetryPoints)
      .values([
        drift("points", 0.001, 62),
        drift("spans", 0.02, 61),
        drift("cost", 0.001, 60),
      ]);
    await job().tick();
    expect(
      (await testDb.select().from(opsAlertEvents))
        .filter((event) => event.rule === "AL13")
        .map((event) => event.severity)
    ).toEqual(["ticket"]);
  });
});
