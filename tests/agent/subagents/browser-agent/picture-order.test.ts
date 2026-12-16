/**
 * The order a person sees the browser's pictures in (decision VS1). A milestone waits a few
 * seconds after the last thing said, and one that something newer overtook while it waited is
 * dropped, never sent after it; a picture the worker asked for keeps the narrow gap, so a quick
 * booking's result picture is not lost when the job ends. The timeline is the e2e table booking's
 * that sent the checkout milestone after the review and dropped the result. The task's row and
 * the channel are faked at their own boundaries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelPort } from "@core/ports/channel";
import type { claimStatusLine } from "@db/services/tasks";
import type { withTrace } from "@agent/lib/messaging/trace";
import { sendPicture } from "@agent/subagents/browser-agent/lib/proof";
import { toolContextFor } from "@tests/helpers/tool-context";

/** The one task's row as far as the pictures read it, and what reached the channel. */
interface FakeTask {
  lastStatusAt: Date;
  statusLines: number;
  finishedAt: Date | null;
  readonly sent: string[];
}

const state = vi.hoisted((): FakeTask => ({
  lastStatusAt: new Date(0),
  statusLines: 0,
  finishedAt: null,
  sent: [],
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      conversationId: "conversation-1",
      market: "us",
      traceId: "trace-1",
      subjectHash: "subject-1",
      status: state.finishedAt === null ? "running" : "done",
      finishedAt: state.finishedAt,
      question: null,
      statusLines: state.statusLines,
      lastStatusAt: state.lastStatusAt,
    }),
  claimStatusLine: (...[, input]: Parameters<typeof claimStatusLine>) => {
    if (state.lastStatusAt >= input.before) {
      return Promise.resolve(false);
    }
    state.lastStatusAt = new Date(input.now);
    state.statusLines += 1;
    return Promise.resolve(true);
  },
}));
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: () =>
    Promise.resolve({ channel: "telegram", providerConversationId: "chat-1" }),
}));
vi.mock("@db/services/messaging", () => ({
  reserveOutboundMessage: () => Promise.resolve({ id: "out-1" }),
  finishOutboundMessage: () => Promise.resolve(),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      channel: {
        sendFile: (...[, , options]: Parameters<ChannelPort["sendFile"]>) => {
          state.sent.push(options.caption ?? "");
          return Promise.resolve({ mode: "native", id: "m-1" });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({ taskId: "task-1", rootId: "task-1" }),
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: () => Promise.resolve("landed"),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
  withTrace: (...[, work]: Parameters<typeof withTrace>) => work(),
}));

const { auth } = toolContextFor().session;
const picture = (caption: string) => ({
  bytes: new Uint8Array([137, 80, 78, 71]),
  caption,
});

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  state.lastStatusAt = new Date(0);
  state.statusLines = 1;
  state.finishedAt = null;
  state.sent.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the browser's pictures, in the order the browser went (VS1)", () => {
  it("drops a milestone a newer picture overtook, and the result picture still goes", async () => {
    // A status line went at 0, so the checkout milestone taken at 100 has to wait.
    await vi.advanceTimersByTimeAsync(100);
    sendPicture(auth, picture("checkout"), "milestone:cart", "cart");
    // The review picture the worker asked for goes at 1.5 s, past its own 1 s gap.
    await vi.advanceTimersByTimeAsync(1400);
    sendPicture(auth, picture("review"), "s:review:1");
    // The milestone wakes behind the review. Sent at 6.1 s, it would hold the result taken at
    // 6.4 s back past the job's end at 7 s.
    await vi.advanceTimersByTimeAsync(4900);
    sendPicture(auth, picture("result"), "s:result:2");
    await vi.advanceTimersByTimeAsync(600);
    state.finishedAt = new Date(Date.now());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.sent).toEqual(["review", "result"]);
  });

  it("still sends a milestone that only waited out its gap", async () => {
    await vi.advanceTimersByTimeAsync(100);
    sendPicture(auth, picture("checkout"), "milestone:cart", "cart");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.sent).toEqual(["checkout"]);
  });

  it("keeps milestones a few seconds apart, and a worker's picture only one", async () => {
    await vi.advanceTimersByTimeAsync(1500);
    sendPicture(auth, picture("results"), "milestone:results", "results");
    await vi.advanceTimersByTimeAsync(5000);
    expect(state.sent).toEqual(["results"]);
    // 3.5 s after the last, inside a milestone's gap but past a worker's picture's.
    await vi.advanceTimersByTimeAsync(1500);
    sendPicture(auth, picture("review"), "s:review:1");
    await vi.advanceTimersByTimeAsync(10);
    expect(state.sent).toEqual(["results", "review"]);
  });
});
