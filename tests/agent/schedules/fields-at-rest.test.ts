/**
 * The scheduler's pass over what was kept before sealing began (decision DAR6): it waits ten minutes
 * from the process's start, so a rollout has replaced every replica of the release before (which
 * reads no sealed value) before rows it reads are sealed; then it runs with the deployment's keys and
 * a time of its own; a value no key opens is counted as a failure by place, never by its words; and
 * a pass that throws never throws out of the schedule.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScheduleHandlerArgs, ScheduleToFn } from "eve/schedules";
import type * as FieldsAtRest from "@db/services/fields-at-rest";

const passes = vi.hoisted(
  (): { readonly until: number | undefined; readonly current: string }[] => []
);
const failures = vi.hoisted((): string[] => []);
const answer = vi.hoisted(() => ({ unreadable: 0, fail: false }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/fields-at-rest", () => {
  const sealFieldsAtRest: typeof FieldsAtRest.sealFieldsAtRest = (
    _database,
    input
  ) => {
    passes.push({ until: input.until, current: input.keys.current });
    if (answer.fail) return Promise.reject(new Error("unreachable"));
    return Promise.resolve([
      {
        field: "conversation_messages.body",
        sealed: 3,
        resealed: 0,
        unreadable: answer.unreadable,
        raced: 0,
        finished: true,
      },
    ]);
  };
  return { sealFieldsAtRest };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: (where: string) => {
    failures.push(where);
  },
}));

vi.useFakeTimers({ now: Date.parse("2026-11-27T10:00:00Z") });
const { default: schedule } = await import("@agent/schedules/fields-at-rest");

async function tick() {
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
}

afterEach(() => {
  passes.length = 0;
  failures.length = 0;
  answer.unreadable = 0;
  answer.fail = false;
});

describe("the pass over fields kept at rest (DAR6)", () => {
  it("waits ten minutes from the start, then runs with the deployment's key and a time of its own", async () => {
    vi.setSystemTime(Date.parse("2026-11-27T10:09:00Z"));
    await tick();
    expect(passes).toEqual([]);
    vi.setSystemTime(Date.parse("2026-11-27T10:10:01Z"));
    await tick();
    expect(passes).toEqual([
      {
        until: Date.parse("2026-11-27T10:15:01Z"),
        current: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      },
    ]);
    expect(failures).toEqual([]);
  });

  it("counts a value no key opens as a failure of its place, and a pass that throws never throws out", async () => {
    vi.setSystemTime(Date.parse("2026-11-27T10:20:00Z"));
    answer.unreadable = 2;
    await tick();
    expect(failures).toEqual(["fields at rest"]);
    answer.unreadable = 0;
    answer.fail = true;
    await expect(tick()).resolves.toBeUndefined();
    expect(failures).toEqual(["fields at rest", "fields at rest"]);
  });
});
