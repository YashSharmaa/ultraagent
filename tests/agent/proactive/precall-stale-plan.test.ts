/**
 * The plan for the nudge before a call is replaced on every sweep, so a call cancelled since gets
 * nothing (PCN3). A sweep whose calendar and mail reads both failed used to stop before planning,
 * so the plan kept a call that may have been cancelled meanwhile, and the dispatcher, which never
 * reads the calendar, nudged it (FDY5). Now a failed read plans nothing: one nudge may be lost to
 * an outage, and none goes for a call that is no longer on. Made-up people and no vendor call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Help from "@core/proactive/help";

interface Planned {
  readonly userId: string;
  readonly events: readonly unknown[];
}

const seen = vi.hoisted(() => {
  const planned: Planned[] = [];
  const failures: string[] = [];
  return { planned, readsFail: true, failures };
});

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({ available: async () => true }),
    },
  };
});
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: async () => undefined,
}));
vi.mock("@db/services/proactive-help", () => ({
  helpSaidTo: async () => new Set<string>(),
  latestConversationOf: async () => undefined,
  latestDirectConversationOf: async () => "conversation-made-up",
  takeConnectedForHelp: async () => [{ userId: "made-up-user", market: "in" }],
  listNudgeCandidates: async () => [],
  listWithMoments: async () => [],
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  googleProvider: "google",
  onGoogleAccount: async () => {
    if (seen.readsFail) throw new Error("made-up outage");
    return [];
  },
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayOfferHelp: async () => ({
    decision: { action: "send" },
    market: "in",
    zone: "Asia/Kolkata",
    saidToday: new Set(),
    subject: "made-up-subject",
  }),
  reachPerson: async () => ({ action: "drop", reason: "test" }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: (where: string, cause: unknown) => {
    seen.failures.push(`${where}: ${String(cause)}`);
  },
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/monitors/inbox", () => ({
  fileFromInbox: async () => undefined,
}));
vi.mock("@agent/lib/proactive/busy", () => ({ inMeetingNow: () => false }));
vi.mock("@agent/lib/proactive/follow-ups", () => ({
  followUpOne: async () => "none",
}));
vi.mock("@agent/lib/proactive/prep", () => ({
  prepBriefFor: async () => undefined,
}));
vi.mock("@agent/lib/proactive/switch", () => ({
  helpIsOn: () => true,
  nudgeIsOn: () => false,
}));
vi.mock("@agent/lib/proactive/precall", () => ({
  planPrecall: async (input: {
    person: { userId: string };
    events: readonly unknown[];
  }) => {
    seen.planned.push({ userId: input.person.userId, events: input.events });
  },
  precallReadsThroughHold: () => false,
}));
vi.mock("@core/proactive/help", async (importOriginal) => {
  const actual = await importOriginal<typeof Help>();
  return {
    ...actual,
    findClashes: () => [],
    findBills: () => [],
    findPrep: () => [],
  };
});

const { offerHelp } = await import("@agent/lib/proactive/help");

beforeEach(() => {
  seen.planned.length = 0;
});

describe("a sweep whose reads failed (FDY5)", () => {
  it("plans no call, so a call cancelled since is never nudged", async () => {
    seen.readsFail = true;
    const tally = await offerHelp();
    expect(tally.unread).toBe(1);
    expect(seen.planned).toEqual([{ userId: "made-up-user", events: [] }]);
  });

  it("still plans from a read that worked", async () => {
    seen.readsFail = false;
    await offerHelp();
    expect(seen.failures).toEqual([]);
    expect(seen.planned).toEqual([{ userId: "made-up-user", events: [] }]);
  });
});
