/**
 * A new time for a stored reminder reaches only them where the stored job is a plain reminder or
 * only reads (KAK1). The stored job is read for that, and a read that fails is never "only them":
 * the change is read by the step check as one that may reach anywhere (fail closed; the first
 * verifier found this with no test holding it, decision KX18).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { messagingAuth } from "@agent/lib/messaging/attributes";

interface Read {
  fails: boolean;
  job: { readonly say: string | null; readonly onlyReads: boolean };
}
const read = vi.hoisted((): Read => ({
  fails: false,
  job: { say: "Water the plants.", onlyReads: false },
}));

vi.mock("@db/services/scheduled-agent-jobs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduledJobReach: async () => {
    if (read.fails) throw new Error("database down");
    return read.job;
  },
}));

const { storedUpdateReach } = await import("@agent/lib/schedules/tools");

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "in",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

const change = {
  id: "8b0e6a4e-6c1e-4c38-9a5e-2f7f3c1d9a11",
  timing: { kind: "once" as const, at: "2026-11-21T20:00:00+05:30" },
};

beforeEach(() => {
  read.fails = false;
  read.job = { say: "Water the plants.", onlyReads: false };
});

describe("a new time for a stored reminder (KAK1)", () => {
  it("reaches only them where the stored job is a plain reminder", async () => {
    expect(await storedUpdateReach(change, auth)).toBe("back_to_them");
  });

  it("reaches anywhere where the stored job runs tools", async () => {
    read.job = { say: null, onlyReads: false };
    expect(await storedUpdateReach(change, auth)).toBe("anywhere");
  });

  it("reaches anywhere where the read fails: never only them on a guess", async () => {
    read.fails = true;
    expect(await storedUpdateReach(change, auth)).toBe("anywhere");
  });
});
