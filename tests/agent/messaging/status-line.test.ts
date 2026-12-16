import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdStatusLine,
  statusLineAnswered,
  statusLineToolStarted,
  statusLineTurnOver,
} from "@agent/lib/messaging/status-line";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("one confirmation per request (decision WV7)", () => {
  it("leaves the confirmation to the answer after a reminder is set", async () => {
    const held = holdStatusLine("t1");
    statusLineToolStarted("t1", "schedules-create");
    await vi.advanceTimersByTimeAsync(2000);
    statusLineAnswered("t1");
    await expect(held).resolves.toBe("drop");
  });

  it("says the line at once before research, which takes a while", async () => {
    const held = holdStatusLine("t2");
    statusLineToolStarted("t2", "start_task");
    await expect(held).resolves.toBe("say");
  });

  it("says it after all when no answer comes after a quick tool", async () => {
    const held = holdStatusLine("t3");
    statusLineToolStarted("t3", "agent__save_memory");
    await vi.advanceTimersByTimeAsync(8000);
    await expect(held).resolves.toBe("say");
  });

  it("says it when the turn ends with no answer", async () => {
    const held = holdStatusLine("t4");
    statusLineToolStarted("t4", "schedules-create");
    statusLineTurnOver("t4");
    await expect(held).resolves.toBe("say");
  });

  it("says it when no tool is seen, and when a tool has no name", async () => {
    const quiet = holdStatusLine("t5");
    await vi.advanceTimersByTimeAsync(800);
    await expect(quiet).resolves.toBe("say");
    const nameless = holdStatusLine("t6");
    statusLineToolStarted("t6", undefined);
    await expect(nameless).resolves.toBe("say");
  });

  it("lets a newer line on the same turn stand for an older one", async () => {
    const first = holdStatusLine("t7");
    statusLineToolStarted("t7", "schedules-create");
    const second = holdStatusLine("t7");
    await expect(first).resolves.toBe("drop");
    statusLineAnswered("t7");
    await expect(second).resolves.toBe("drop");
  });
});
