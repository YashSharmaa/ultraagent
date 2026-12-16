import { describe, expect, it } from "vitest";
import {
  forgetToolsOf,
  noteToolRequested,
  noteToolSettled,
  slowToolRunning,
} from "@agent/lib/messaging/turn-steps";

describe("whether a reply really waits on something slow (GAP-31, decision FI12)", () => {
  it("counts a search or a browser while it runs, and nothing once it has come back", () => {
    noteToolRequested("turn-a", "call-1", "web_search");
    noteToolRequested("turn-a", "call-2", "start_task");
    expect(slowToolRunning("turn-a")).toBe(true);
    noteToolSettled("turn-a", "call-1");
    expect(slowToolRunning("turn-a")).toBe(true);
    noteToolSettled("turn-a", "call-2");
    expect(slowToolRunning("turn-a")).toBe(false);
  });

  it("never counts writing a reminder down, the clock or the guide", () => {
    for (const name of [
      "schedules-create",
      "set_time_zone",
      "time_at",
      "what_i_can_do",
      "memory__save_memory",
    ]) {
      noteToolRequested("turn-b", `call-${name}`, name);
    }
    expect(slowToolRunning("turn-b")).toBe(false);
  });

  it("forgets a turn that ended", () => {
    noteToolRequested("turn-c", "call-1", "web_fetch");
    forgetToolsOf("turn-c");
    expect(slowToolRunning("turn-c")).toBe(false);
  });
});
