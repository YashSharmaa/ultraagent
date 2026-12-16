/**
 * The travel hold sweep with the travel desk off (`travelPartners.enabled` false, as shipped): there
 * are no holds to lapse, but offers, asks and trips past their own lapse still leave the offer store
 * on time (cold audit 232).
 */
import { describe, expect, it, vi } from "vitest";
import type { ScheduleHandlerArgs, ScheduleToFn } from "eve/schedules";

const swept = vi.hoisted((): number[] => []);

vi.mock("@compose/production", () => ({
  travelDeskFor: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/travel/trips", () => ({
  tripStore: () =>
    Promise.resolve({
      sweep: (now: number) => {
        swept.push(now);
        return Promise.resolve(1);
      },
    }),
  sweepTravelHolds: () => Promise.resolve({ lapsed: 0, gone: 0 }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({ logFailure: () => undefined }));

const { default: schedule } = await import("@agent/schedules/travel-holds");

describe("the travel hold sweep with the desk off", () => {
  it("still deletes what has lapsed from the offer store", async () => {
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
    expect(swept).toHaveLength(1);
  });
});
