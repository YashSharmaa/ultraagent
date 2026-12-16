/**
 * The ledger's three schedules. A schedule that does nothing fails silently for a month, so
 * each is run here, and each of the jobs it asks for is what `pnpm test:e2e-ledger` runs on a
 * real server.
 */
import type { ScheduleHandlerArgs, ScheduleToFn } from "eve/schedules";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jobs = vi.hoisted(() => ({
  checkpoint: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  verify: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  retention: vi.fn<
    (hooks?: Readonly<Record<string, () => void>>) => Promise<void>
  >(() => Promise.resolve()),
}));

/** The telemetry's own night runs first, alone, and the purge after it (OV20, OV3). */
const telemetry = vi.hoisted(() => ({
  nightly: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  alone: vi.fn<(work: () => Promise<void>) => Promise<void>>((work) => work()),
}));

vi.mock("@compose/production", () => ({
  ledgerJobs: jobs,
  observabilityJobs: telemetry,
}));

const { default: checkpoint } =
  await import("@agent/schedules/audit-checkpoint");
const { default: verify } = await import("@agent/schedules/audit-verify");
const { default: retention } =
  await import("@agent/schedules/ledger-retention");

async function ran(schedule: typeof checkpoint) {
  const waited: Promise<unknown>[] = [];
  const args: ScheduleHandlerArgs = {
    appAuth: {
      attributes: {},
      authenticator: "test",
      principalId: "test-app",
      principalType: "app",
    },
    to: vi.fn<ScheduleToFn>(),
    waitUntil(task) {
      waited.push(task);
    },
  };
  schedule.run(args);
  await Promise.all(waited);
  return waited.length;
}

describe("the ledger's schedules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Without these it still runs and still reports. A session past its time just never ends, a
  // browser's images stay at the vendor, and a legal hold's files are swept with the rest.
  it("hands the nightly retention what it needs to reach all of what is past its time", async () => {
    await ran(retention);
    // After the rollups' own night, and with no minute job beside it.
    expect(telemetry.alone).toHaveBeenCalledTimes(1);
    expect(telemetry.nightly).toHaveBeenCalledTimes(1);
    const [hooks] = jobs.retention.mock.calls[0] ?? [];
    expect(Object.keys(hooks ?? {}).toSorted()).toEqual([
      "deleteBrowserImages",
      "endSession",
      "heldAttachmentPrefixes",
    ]);
  });

  it.each([
    ["checkpoint", checkpoint, "7 * * * *", jobs.checkpoint],
    ["verify", verify, "23 2 * * *", jobs.verify],
    ["retention", retention, "41 3 * * *", jobs.retention],
  ])(
    "%s runs on its time, and asks for its own job",
    async (_name, schedule, cron, job) => {
      expect(schedule.cron).toBe(cron);
      expect(await ran(schedule)).toBe(1);
      expect(job).toHaveBeenCalledTimes(1);
      const others = [jobs.checkpoint, jobs.verify, jobs.retention].filter(
        (other) => other !== job
      );
      for (const other of others) expect(other).not.toHaveBeenCalled();
    }
  );
});
