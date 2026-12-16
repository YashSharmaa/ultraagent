/**
 * The code runner's disk measurement failing (cold audit 147): once the runner has measured its
 * machines' disk and then fails twice in a row, it refuses new machines (`disk_unmeasured`), and
 * the triage asked that this raise its alert. The runner's health now says so, the minute's
 * compute sampler writes it as `compute.disk_unmeasured`, and AL10 reads its newest point onto the
 * cell's measure and pages at once (B2V22). On real SQL for the job, with the tree's schema.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import { createAlertJobs } from "@compose/alerts";
import { createComputeSampler } from "@compose/gated-ports/compute";
import { createTelemetryHub } from "@compose/telemetry";
import type { ComputeHealth } from "@core/ports/compute";
import { evaluateAlerts, pagesNow } from "@core/telemetry/alerts";
import { telemetryPoints } from "@db/schema/audit";
import { alertQueries } from "@db/services/alerts";
import type { FoundersCounts } from "@db/services/founders";
import { applyTreeSchema } from "../helpers/living-world";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const now = Date.parse("2026-11-19T12:00:00Z");

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});
afterAll(async () => {
  await pglite.close();
});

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

function healthWith(diskUnmeasured: boolean | undefined): ComputeHealth {
  const health: ComputeHealth = {
    machines: { running: 1, paused: 0, stopped: 0 },
    slots: { total: 4, free: 3 },
    queued: 0,
    ended: {
      deadline: 0,
      idle: 0,
      orphan: 0,
      oom: 0,
      disk: 0,
      boundary: 0,
      destroyed: 0,
    },
  };
  // A runner older than B2V22 leaves the field out.
  if (diskUnmeasured === undefined) return health;
  return { ...health, diskUnmeasured };
}

function sampled(health: ComputeHealth) {
  const telemetry = createTelemetryHub({
    discard: true,
    now: Date.now,
    world: () => Promise.reject(new Error("no world in this test")),
    port: () => {
      throw new Error("no telemetry port in this test");
    },
  });
  const metric = vi.spyOn(telemetry, "metric");
  createComputeSampler(telemetry).record(health);
  return metric.mock.calls
    .filter(([name]) => name === "compute.disk_unmeasured")
    .map(([name, value]) => ({ name, value }));
}

describe("a runner that cannot measure its machines' disk (cold audit 147, B2V22)", () => {
  it("is written each minute from the runner's health, and not from a runner too old to say", () => {
    expect(
      sampled(healthWith(true)),
      "the runner refused machines for want of a disk measurement and nothing was written"
    ).toEqual([{ name: "compute.disk_unmeasured", value: 1 }]);
    expect(sampled(healthWith(false))).toEqual([
      { name: "compute.disk_unmeasured", value: 0 },
    ]);
    expect(sampled(healthWith(undefined))).toEqual([]);
  });

  it("is on AL10's cell measure, and pages at once", async () => {
    await testDb.insert(telemetryPoints).values({
      name: "compute.disk_unmeasured",
      value: 1,
      labels: {},
      at: new Date(now - 60_000),
    });
    const job = createAlertJobs({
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
    const measures = await job.measure(now);
    const cell = measures.find(
      (measure) => measure.rule === "AL10" && measure.scope === "cell"
    );
    expect(cell, "AL10 never saw the runner's unmeasured disk").toMatchObject({
      computeDiskUnmeasured: 1,
    });
    const { events } = evaluateAlerts({
      rules: alertRules,
      measures: cell ? [cell] : [],
      states: [],
      now,
    });
    expect(
      events.some((event) => event.rule === "AL10" && pagesNow(event)),
      "AL10 saw the runner refusing machines and did not page"
    ).toBe(true);
  });
});
