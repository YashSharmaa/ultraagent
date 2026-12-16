/**
 * AL10's disk check (cold audit 82): the rule fires when the cell's disk has less than its share
 * free (`diskFreeUnder`), and nothing measured that share. The minute's sampler now writes the free
 * share beside the free bytes, and the alert job reads its newest point onto the cell's AL10
 * measure. On real SQL for the job, with the tree's schema.
 */
import { tmpdir } from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import { createAlertJobs } from "@compose/alerts";
import { startClusterSampler } from "@compose/resources";
import type { TelemetryFields } from "@core/ports/telemetry";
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

describe("the cell's free disk (cold audit 82)", () => {
  it("is written each minute as a share of the disk, beside its bytes", async () => {
    const points: { name: string; value: number; labels: TelemetryFields }[] =
      [];
    const sampler = startClusterSampler({
      timers: false,
      emit: (name, value, labels) => points.push({ name, value, labels }),
      slices: [],
      diskPath: tmpdir(),
      readings: {
        load: () => Promise.resolve({ turnsInFlight: {}, tasksRunning: [] }),
        database: () =>
          Promise.resolve({
            bytes: {},
            totalBytes: 0,
            connections: {},
            cacheHitRatio: undefined,
            deadlocks: 0,
          }),
        queue: () => Promise.resolve(undefined),
      },
    });
    await sampler.minute();
    const share = points.find((point) => point.name === "host.disk_free_share");
    expect(share, "no share of the disk was measured").toBeDefined();
    expect(share?.value).toBeGreaterThan(0);
    expect(share?.value).toBeLessThanOrEqual(1);
    sampler.stop();
  });

  it("is on AL10's cell measure, so a disk with a tenth free fires it", async () => {
    await testDb.insert(telemetryPoints).values({
      name: "host.disk_free_share",
      value: 0.1,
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
    expect(
      measures.find(
        (measure) => measure.rule === "AL10" && measure.scope === "cell"
      ),
      "AL10 never saw the disk's free share"
    ).toMatchObject({ diskFreeShare: 0.1 });
  });
});
