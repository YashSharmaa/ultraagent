/**
 * A worker that is working says so while it works (decision NL6): every call in flight beats on
 * its task's row every 10 seconds, and stops when the call settles. A process that dies, or a
 * session the framework stopped moving, stops beating with it. Made-up tasks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { noteTaskProgress } from "@db/services/tasks";

const seen = vi.hoisted(() => ({
  beats: vi.fn<typeof noteTaskProgress>(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({ noteTaskProgress: seen.beats }));

import {
  beatEveryMs,
  flightKey,
  inFlightSettled,
  inFlightStarted,
} from "@agent/lib/orchestration/liveness";

const workerAuth = {
  current: null,
  initiator: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user" as const,
    attributes: {
      taskId: "00000000-0000-4000-8000-0000000000c1",
      rootId: "00000000-0000-4000-8000-0000000000c1",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "h",
      traceId: "0".repeat(32),
      grantedTools: "run_browser",
    },
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  seen.beats.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("a call in flight beats for its worker (NL6)", () => {
  it("beats at once, every 10 seconds while it runs, and once more as it ends", async () => {
    const key = flightKey("session-1", "call:1");
    expect(inFlightStarted(workerAuth, key)).toBe(true);
    expect(seen.beats).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(beatEveryMs * 3);
    expect(seen.beats).toHaveBeenCalledTimes(4);
    inFlightSettled(workerAuth, key);
    expect(seen.beats).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(beatEveryMs * 5);
    // Nothing in flight, nothing beats: a session that stops moving is found as dead.
    expect(seen.beats).toHaveBeenCalledTimes(5);
    expect(seen.beats.mock.calls[0]?.[1].taskId).toBe(
      "00000000-0000-4000-8000-0000000000c1"
    );
  });

  it("beats for nothing that is not a worker's", async () => {
    expect(
      inFlightStarted(
        { current: null, initiator: null },
        flightKey("session-2", "model:1")
      )
    ).toBe(false);
    await vi.advanceTimersByTimeAsync(beatEveryMs * 3);
    expect(seen.beats).not.toHaveBeenCalled();
  });

  it("stops on its own after 20 minutes if a settle never came", async () => {
    inFlightStarted(workerAuth, flightKey("session-3", "call:lost"));
    await vi.advanceTimersByTimeAsync(20 * 60_000 + beatEveryMs * 2);
    const count = seen.beats.mock.calls.length;
    await vi.advanceTimersByTimeAsync(beatEveryMs * 6);
    expect(seen.beats.mock.calls.length).toBe(count);
  });
});
