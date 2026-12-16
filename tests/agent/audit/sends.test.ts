/**
 * A send our own code makes on someone's yes (a chaser's [Send], a chain's email) says on the
 * ledger what happened and never what was meant to (wave 7 leftover 24; XA5 for the tools): its
 * intent first, `send.third_party` only once it went, and `send.blocked` when it did not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEventInput } from "@core/audit/events";

const written = vi.hoisted(() => ({
  required: new Array<AuditEventInput>(),
  recorded: new Array<AuditEventInput>(),
  refuse: false,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    ledger: {
      require: (event: AuditEventInput) => {
        if (written.refuse) return Promise.reject(new Error("ledger down"));
        written.required.push(event);
        return Promise.resolve();
      },
      record: (event: AuditEventInput) => {
        written.recorded.push(event);
        return Promise.resolve(true);
      },
    },
  },
}));

const { sendOnRecord } = await import("@agent/lib/audit/sends");

const where = {
  subject: "a".repeat(32),
  market: "us",
  channel: "telegram",
  target: { kind: "monitor", id: "monitor-1" },
  traceId: "trace-1",
  reasonCode: "chaser",
};

const types = () => [
  ...written.required.map((event) => event.type),
  ...written.recorded.map((event) => event.type),
];

beforeEach(() => {
  written.required.length = 0;
  written.recorded.length = 0;
  written.refuse = false;
});

describe("a send from code", () => {
  it("is meant first and sent once it went", async () => {
    const sent = await sendOnRecord({
      where,
      key: "chaser:monitor-1",
      send: () => Promise.resolve("message-1"),
    });
    expect(sent).toBe("message-1");
    expect(written.required.map((event) => event.type)).toEqual([
      "action.irreversible_intent",
    ]);
    expect(types()).toContain("send.third_party");
    expect(types()).not.toContain("send.blocked");
    const done = written.recorded.find(
      (event) => event.type === "action.irreversible_done"
    );
    expect(done?.decision).toBe("completed");
  });

  it("that did not go is a stopped send, never a send, and the failure is still theirs", async () => {
    await expect(
      sendOnRecord({
        where,
        key: "chaser:monitor-1",
        send: () => Promise.reject(new Error("mail.unavailable")),
      })
    ).rejects.toThrow("mail.unavailable");
    expect(types()).toContain("action.irreversible_intent");
    expect(types()).toContain("send.blocked");
    expect(types()).not.toContain("send.third_party");
    const blocked = written.recorded.find(
      (event) => event.type === "send.blocked"
    );
    expect(blocked?.reasonCode).toBe("failed");
    // Its intent ends stopped, as it was, and never done (OQ6).
    expect(types()).not.toContain("action.irreversible_done");
    expect(
      written.recorded.find(
        (event) => event.type === "action.irreversible_stopped"
      )?.decision
    ).toBe("failed");
  });

  it("sends nothing when its intent cannot go on the ledger", async () => {
    written.refuse = true;
    const send = vi.fn<() => Promise<string>>(() =>
      Promise.resolve("message-1")
    );
    await expect(
      sendOnRecord({ where, key: "chaser:monitor-1", send })
    ).rejects.toThrow("ledger down");
    expect(send).not.toHaveBeenCalled();
  });
});
