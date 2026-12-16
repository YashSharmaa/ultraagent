/**
 * A job that ends while they hold its browser through a take-over from a watch (decision FS6,
 * wave 6 leftover 16): a worker that gives up after its 20 seconds, or any other ending, never
 * closes the browser under their hands. That one is counted as still open, so the task stays on the
 * sweep's list, and it closes on a later round once they hand it back; every other browser of the
 * task closes at once, as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const recorded = vi.hoisted(() => {
  const held = new Set<string>();
  const destroyed: string[] = [];
  const forgotten: string[] = [];
  return { held, destroyed, forgotten };
});

vi.mock("@db/services/browsers", () => ({
  browserSessionsOfTask: () =>
    Promise.resolve([
      { sessionId: "local-chromium~theirs", market: "in" },
      { sessionId: "local-chromium~other", market: "in" },
    ]),
  forgetTaskBrowserSession: (_taskId: string, sessionId: string) => {
    recorded.forgotten.push(sessionId);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/live/watch", () => ({
  heldThroughTakeOver: (sessionId: string) =>
    Promise.resolve(recorded.held.has(sessionId)),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      browser: {
        destroy: (sessionId: string) => {
          recorded.destroyed.push(sessionId);
          return Promise.resolve();
        },
      },
    }),
  },
}));

const { closeBrowsersOfTask } =
  await import("@agent/lib/orchestration/control");

beforeEach(() => {
  recorded.held.clear();
  recorded.destroyed.length = 0;
  recorded.forgotten.length = 0;
});

describe("a job that ends while they hold its browser (FS6)", () => {
  it("leaves the one they took over open, and closes the rest", async () => {
    recorded.held.add("local-chromium~theirs");
    await expect(closeBrowsersOfTask("task-1")).resolves.toBe(1);
    expect(recorded.destroyed).toEqual(["local-chromium~other"]);
    expect(recorded.forgotten).toEqual(["local-chromium~other"]);
  });

  it("closes it on the sweep's next round once they have handed it back", async () => {
    await expect(closeBrowsersOfTask("task-1")).resolves.toBe(0);
    expect(recorded.destroyed).toEqual([
      "local-chromium~theirs",
      "local-chromium~other",
    ]);
  });
});
