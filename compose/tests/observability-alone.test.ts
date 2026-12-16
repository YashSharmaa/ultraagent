/**
 * Finding 264 (cold audit, 2026-11-18): `alone` set a flag and cleared it when its work ended, so
 * two runs that overlapped both went at once, and when the first ended the minute job ran beside
 * the second. Work run alone now goes one after another, and no minute runs while any is held.
 */
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rollups: 0 }));

vi.mock("@db/services/rollups", async (original) => ({
  ...(await original<object>()),
  rollUpTelemetry: async () => {
    state.rollups += 1;
    return {
      points: { suspect: 0, tooOld: 0 },
      spans: { suspect: 0, tooOld: 0 },
    };
  },
}));
vi.mock("@db/services/split-accounts", async (original) => ({
  ...(await original<object>()),
  foldSplitAccounts: async () => undefined,
}));

const { createObservabilityJobs } = await import("../observability");

describe("work run alone", () => {
  it("goes one at a time, and no minute job runs while any is held", async () => {
    const jobs = createObservabilityJobs({
      // SAFETY: the rollup and the fold that read these are mocked above; nothing else is reached.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- read only by the mocks.
      database: {} as never,
      telemetry: { metric: () => undefined },
      // SAFETY: as above, read only by the mocked rollup.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- read only by the mocks.
      lists: {} as never,
      now: () => Date.parse("2026-11-18T12:00:00Z"),
    });
    const order: string[] = [];
    const first = Promise.withResolvers<undefined>();
    const second = Promise.withResolvers<undefined>();
    const one = jobs.alone(async () => {
      order.push("first started");
      await first.promise;
      order.push("first ended");
    });
    const two = jobs.alone(async () => {
      order.push("second started");
      await second.promise;
      order.push("second ended");
    });
    await Promise.resolve();
    first.resolve(undefined);
    await one;
    await jobs.minute();
    second.resolve(undefined);
    await two;
    expect(order).toEqual([
      "first started",
      "first ended",
      "second started",
      "second ended",
    ]);
    expect(state.rollups).toBe(0);
  });
});
