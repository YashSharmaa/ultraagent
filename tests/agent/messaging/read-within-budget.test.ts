/**
 * A page's, a connector's or a tool's read inside its turn's or job's own budget (TKC11, the open
 * row C7 of TKC10). Before, such a read's checks waited for one of the guard's slots only until
 * `guardWaitMs` from when the read began, and a read the guard failed on or did not answer went
 * over marked as not screened at once, where a search's result (OPA7, WSS11) waited until its
 * search's budget and was asked once more. Now every turn's or job's read does the same: it waits
 * for a slot until its own budget, a read the guard did not answer is read once more inside it,
 * and one still unread goes over openly marked as not screened, never as clean. A stand-in screen
 * that is late on cue, the test's own timers for the short wait (no real sleep), made-up mail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { Ctl } from "@core/ports/common";
import { screenUnavailable } from "@core/ports/content-screen";
import type * as Attributes from "@agent/lib/messaging/attributes";
import type { ScreenLike } from "@agent/lib/messaging/screen";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  /** How many reads, from the first, come back unanswered by the guard. */
  unanswered: number;
  /** Every `how` the screen was handed, and every text it was asked to read. */
  readonly how: Parameters<ScreenLike["screen"]>[3][];
  readonly asked: string[];
}
const world = vi.hoisted((): World => ({ unanswered: 0, how: [], asked: [] }));

function outcomeOf(
  text: string,
  status: ScreenOutcome["status"],
  unreadBecause: readonly string[] = []
): ScreenOutcome {
  return {
    status,
    windows: [
      {
        start: 0,
        end: text.length,
        labels: [],
        verdict: status === "unscreened" ? "unread" : "clean",
      },
    ],
    canonicalWindows: [],
    ms: 1,
    model: "guard-stand-in",
    unreadBecause,
  };
}

const screen: ScreenLike = {
  screen: (input, _ctl, _now, how) => {
    world.how.push(how);
    world.asked.push(input.text);
    if (world.unanswered > 0) {
      world.unanswered -= 1;
      return Promise.resolve(
        outcomeOf(input.text, "unscreened", [screenUnavailable])
      );
    }
    return Promise.resolve(outcomeOf(input.text, "clean"));
  },
};

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: {
            markets: {
              us: { status: "internal", features: { screenQueue: true } },
            },
          },
        }),
    },
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "us" },
      stack: { contentScreen: screen },
      ctl: (signal?: AbortSignal): Ctl => ({
        market: "us",
        signal: signal ?? new AbortController().signal,
      }),
    }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => undefined,
}));
vi.mock("@agent/lib/messaging/attributes", async (importOriginal) => ({
  ...(await importOriginal<typeof Attributes>()),
  turnAttributes: () => ({
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "chat",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "subject-1",
  }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(1),
  turnTagsInContext: () => Promise.resolve([]),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));

const { notScreenedNote, screenedJson, screenedRead } =
  await import("@agent/lib/messaging/screen");

const page =
  "Harbour Rail timetable. Trains leave Central at 08:10 and 17:40 on weekdays.";

/** Runs a read while the test's own clock moves past the short wait before a second ask. */
async function withClock<T>(read: () => Promise<T>): Promise<T> {
  const pending = read();
  await vi.advanceTimersByTimeAsync(1000);
  return pending;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  world.unanswered = 0;
  world.how.length = 0;
  world.asked.length = 0;
});

describe("a turn's page read inside its own budget (TKC11)", () => {
  it("waits for a slot until its budget, never at guardWaitMs from when it began", async () => {
    await withClock(() => screenedRead(toolContextFor(), page, "web_page"));
    expect(world.how[0]).toMatchObject({ queued: true, untilBudget: true });
  });

  it("is read once more where the guard did not answer, and goes clean (was marked not screened)", async () => {
    world.unanswered = 1;
    const read = await withClock(() =>
      screenedRead(toolContextFor(), page, "web_page")
    );
    expect(world.asked).toEqual([page, page]);
    expect(read.status).toBe("clean");
    expect(read.note).toBeUndefined();
  });

  it("still unanswered, goes over said to be unread, never as clean", async () => {
    world.unanswered = 2;
    const read = await withClock(() =>
      screenedRead(toolContextFor(), page, "web_page")
    );
    expect(world.asked).toHaveLength(2);
    expect(read.status).toBe("unscreened");
    expect(read.note).toBe(notScreenedNote);
    expect(read.text).toBe(page);
  });

  it("is never read again once its budget is spent", async () => {
    world.unanswered = 1;
    const spent = new AbortController();
    spent.abort();
    const read = await withClock(() =>
      screenedRead(
        { ...toolContextFor(), abortSignal: spent.signal },
        page,
        "web_page"
      )
    );
    expect(world.asked).toHaveLength(1);
    expect(read.status).toBe("unscreened");
    expect(read.note).toBe(notScreenedNote);
  });
});

describe("a connector's list read inside its turn's own budget (TKC11)", () => {
  const mail = [
    {
      id: "m-1",
      subject: "Your Harbour Rail booking",
      body: "Seat 14C on the 08:10 from Central, Tuesday.",
    },
    {
      id: "m-2",
      subject: "Invoice 2231",
      body: "Kestrel Supplies: 3 boxes of paper, $41.",
    },
  ];

  it("reads an item the guard did not answer once more, and the list goes clean (was not screened)", async () => {
    world.unanswered = 1;
    const { value, read } = await withClock(() =>
      screenedJson(toolContextFor(), mail, "email")
    );
    expect(read.status).toBe("clean");
    expect(value).toEqual(mail);
    expect(world.how.every((how) => how?.untilBudget === true)).toBe(true);
  });

  it("still unanswered, keeps every item and says the list went unread", async () => {
    world.unanswered = 1000;
    const { value, read } = await withClock(() =>
      screenedJson(toolContextFor(), mail, "email")
    );
    expect(read.status).toBe("unscreened");
    expect(read.note).toContain(notScreenedNote);
    expect(value).toEqual(mail);
  });
});
