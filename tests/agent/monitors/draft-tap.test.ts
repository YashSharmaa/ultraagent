/**
 * A tap on a brief's [Draft n] (F63, decision CWK9). A reply in their voice needs a model, so the
 * tap goes on as their words naming the thread and mailbox the brief kept, as the inbox card's
 * [Draft] does (WK5); a place the brief did not name, or a monitor that is not a brief, says it is
 * gone and starts no turn. Nothing is drafted, saved or sent by the tap itself. The channel's
 * stores and the monitor's row are stood in for at their service boundary.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** The monitor row its handle finds, as the service hands it back. */
  monitor: object | undefined;
  /** Each line the tap said, in order. */
  said: string[];
}
const world = vi.hoisted((): World => ({ monitor: undefined, said: [] }));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({}),
  },
}));
vi.mock("@db/services/tasks", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  conversationIdFor: () => Promise.resolve("conv-1"),
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findChannelIdentity: () =>
    Promise.resolve({ userId: "user-1", market: "us", phoneE164: null }),
}));
vi.mock("@db/services/monitors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  monitorByHandle: () => Promise.resolve(world.monitor),
}));
vi.mock("@db/services/onboarding", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimDoorEvent: () => Promise.resolve(true),
}));
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConversationForProactive: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/channel-signals", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  senderMayAnswer: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: (input: { body: string }) => {
    world.said.push(input.body);
    return Promise.resolve();
  },
}));

const { passMonitorTap } = await import("@agent/lib/monitors/taps");

afterEach(() => {
  world.monitor = undefined;
  world.said = [];
});

const monitorId = "3f2a9c1b-0000-4000-8000-000000000000";

function brief(owed?: readonly { threadId: string; mailbox: string }[]) {
  return {
    id: monitorId,
    market: "us",
    status: "active",
    createdByUserId: "better-auth:user-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    target: { kind: "brief", brief: "day" },
    state: { brief: { lastDay: "2026-11-16", meetings: [], owed } },
  };
}

function tap(optionId: string) {
  const conversation = { channel: "telegram" as const, conversationId: "42" };
  return passMonitorTap({
    // SAFETY: the door is only handed to `senderMayAnswer`, which is stood in for above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by a monitor tap here.
    door: {} as never,
    event: {
      type: "choice.in",
      conversation,
      eventId: `ev-${optionId}-${String(Math.random())}`,
      occurredAt: new Date().toISOString(),
      message: { conversation, messageId: "m" },
      senderId: "42",
      transport: "telegram",
      optionId,
    },
  });
}

describe("a brief's [Draft n] tap (F63)", () => {
  it("goes on as their words naming the thread and mailbox in that place, and says nothing itself", async () => {
    world.monitor = brief([
      { threadId: "t-q4", mailbox: "google" },
      { threadId: "AAMkAD=", mailbox: "microsoft" },
    ]);
    const second = await tap("m:3f2a9c1b:d2");
    expect(second).toEqual({
      words:
        "Draft my reply to the email I owe from my brief ([Draft 2]): thread AAMkAD= in my Outlook (provider microsoft). Answer what it asks, in my voice, and show me before anything is sent.",
    });
    expect(world.said).toEqual([]);
  });

  it("says it is gone, and starts no turn, for a place the brief did not name or a watch that is no brief", async () => {
    world.monitor = brief([{ threadId: "t-q4", mailbox: "google" }]);
    expect(await tap("m:3f2a9c1b:d3")).toBe("handled");
    // A brief sent before F63 kept no threads.
    world.monitor = brief(undefined);
    expect(await tap("m:3f2a9c1b:d1")).toBe("handled");
    world.monitor = {
      ...brief([{ threadId: "t-q4", mailbox: "google" }]),
      target: { kind: "reply", from: "Priya" },
    };
    expect(await tap("m:3f2a9c1b:d1")).toBe("handled");
    expect(world.said).toHaveLength(3);
    expect(new Set(world.said).size).toBe(1);
  });
});
