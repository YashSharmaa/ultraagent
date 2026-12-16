/**
 * Field round 2's verify (F2Y3): a look at a followed order is paced by us, not at a time the
 * person named, so what it finds keeps their quiet hours. A refund chased at 09:00 UTC is the
 * middle of the night in the US; a courier scan lands at any hour. While they are quiet nothing
 * is read and nothing is said, and their looks wait until their quiet hours end, so nothing found
 * is lost and the next run reaches everyone else first.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { db as Database } from "@db";
import type * as ProactiveRows from "@db/services/proactive";

type Decision =
  | { readonly action: "send" }
  | { readonly action: "hold"; readonly until: number; readonly reason: string }
  | { readonly action: "drop"; readonly reason: string };

interface Calls {
  looked: string[];
  reached: { text: string; askedForThisTime: boolean }[];
  postponed: { userId: string; until: Date }[];
  may: Decision;
}

const calls = vi.hoisted((): Calls => ({
  looked: [],
  reached: [],
  postponed: [],
  may: { action: "send" },
}));

// The pause gate every background claim reads first (SAF42), at its own boundary: never paused
// here. It is read on real SQL, paused and unreadable, in tests/rights/pause.test.ts.
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: () => Promise.resolve({ runs: true }),
  mayRunIn: () => Promise.resolve({ runs: true }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/after-sale", () => ({
  peopleWithLooksDue: async () => [
    { userId: "user-quiet", market: "us", conversationId: "conversation-1" },
  ],
  postponeLooks: async (
    _db: typeof Database,
    input: { userId: string; until: Date }
  ) => {
    calls.postponed.push(input);
    return 1;
  },
}));
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<typeof ProactiveRows>()),
  readConversationForProactive: async () => ({
    channel: "simulator",
    externalId: "person-1",
  }),
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayLookFor: async () => calls.may,
  reachPerson: async (request: { text: string; askedForThisTime: boolean }) => {
    calls.reached.push(request);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/commerce/after-sale", () => ({
  onAfterSaleDesk: async (owner: { userId: string }) => {
    calls.looked.push(owner.userId);
    return {
      looked: 1,
      say: ["The refund for your Amazon order 123 was due by 13 Nov."],
    };
  },
}));

const { sweepFollowedOrders } =
  await import("@agent/lib/commerce/after-sale-looks");

beforeEach(() => {
  calls.looked = [];
  calls.reached = [];
  calls.postponed = [];
  calls.may = { action: "send" };
});

describe("a followed order's look keeps the person's quiet hours (F2Y3)", () => {
  it("reads nothing, says nothing and waits until their quiet hours end", async () => {
    const until = Date.parse("2026-11-16T13:00:00Z");
    calls.may = { action: "hold", until, reason: "quiet_hours" };
    const run = await sweepFollowedOrders(Date.parse("2026-11-16T09:00:00Z"));
    expect(run.sent).toBe(0);
    expect(calls.looked).toEqual([]);
    expect(calls.reached).toEqual([]);
    expect(calls.postponed).toEqual([
      { userId: "user-quiet", until: new Date(until) },
    ]);
  });

  it("looks and says the line once they are not quiet", async () => {
    const run = await sweepFollowedOrders(Date.parse("2026-11-16T15:00:00Z"));
    expect(calls.looked).toEqual(["user-quiet"]);
    expect(calls.reached).toHaveLength(1);
    expect(run.sent).toBe(1);
    expect(calls.postponed).toEqual([]);
  });

  it("looks at nothing for someone nothing may reach, and leaves them for days, not minutes", async () => {
    const now = Date.parse("2026-11-16T15:00:00Z");
    calls.may = { action: "drop", reason: "proactive_stopped" };
    await sweepFollowedOrders(now);
    expect(calls.looked).toEqual([]);
    expect(calls.reached).toEqual([]);
    expect(calls.postponed).toHaveLength(1);
    expect(calls.postponed[0]?.until.getTime()).toBeGreaterThan(
      now + 24 * 3_600_000
    );
  });
});
