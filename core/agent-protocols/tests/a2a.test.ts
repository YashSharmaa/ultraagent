/**
 * Our A2A server's pure half (agent protocols, P4; AGB-p4-p5-1, AGB-p4-p5-3): the binding's paths
 * under a person's address, a caller's message read (A2A 1.0 and 0.3, text only, one request per
 * task), and a task as each version spells it. Made-up origin and ids.
 */
import { describe, expect, it } from "vitest";
import {
  handlePattern,
  personAddressOf,
  personCallOf,
  readSendMessage,
  sendAnswer,
  taskView,
  versionOfHeader,
} from "@core/agent-protocols/a2a";
import type { JsonObject } from "@core/control-plane/types";

const taskId = "0f0e0d0c-0b0a-4908-8706-050403020100";
const at = new Date("2026-11-25T12:00:00Z");

describe("a person's address", () => {
  it("is the HTTP+JSON binding's base under our card's endpoint", () => {
    expect(personAddressOf("https://agent.example", "A".repeat(22))).toBe(
      `https://agent.example/a2a/v1/u/${"A".repeat(22)}`
    );
    expect(handlePattern.test("A".repeat(22))).toBe(true);
    expect(handlePattern.test("A".repeat(21))).toBe(false);
    expect(handlePattern.test(`${"A".repeat(21)}/`)).toBe(false);
  });

  it("serves message:send, a task's read and its cancel, and nothing else", () => {
    expect(personCallOf("POST", "message:send", undefined)).toEqual({
      kind: "send",
    });
    expect(personCallOf("GET", "tasks", taskId)).toEqual({
      kind: "get",
      taskId,
    });
    expect(personCallOf("POST", "tasks", `${taskId}:cancel`)).toEqual({
      kind: "cancel",
      taskId,
    });
    expect(personCallOf("GET", "message:send", undefined)).toBe(undefined);
    expect(personCallOf("POST", "message:stream", undefined)).toBe(undefined);
    expect(personCallOf("POST", "tasks", taskId)).toBe(undefined);
    expect(personCallOf("GET", "tasks", "not-an-id")).toBe(undefined);
    expect(personCallOf("POST", "tasks", "x:cancel")).toBe(undefined);
    expect(personCallOf("GET", "agents", taskId)).toBe(undefined);
  });

  it("speaks 1.0 where the caller says so and 0.3 where it says nothing", () => {
    expect(versionOfHeader(null)).toBe("0.3");
    expect(versionOfHeader("")).toBe("0.3");
    expect(versionOfHeader("1.0")).toBe("1.0");
    expect(versionOfHeader("0.3.0")).toBe("0.3");
    expect(versionOfHeader("2.0")).toBe(undefined);
  });
});

/** A 0.3 message from a caller, with these fields in place of its own. */
const message = (fields: JsonObject) => ({
  message: {
    messageId: "m",
    role: "user",
    parts: [{ text: "hi" }],
    ...fields,
  },
});

describe("a caller's message", () => {
  it("reads A2A 1.0's request, its skill named in metadata", () => {
    expect(
      readSendMessage(
        {
          message: {
            messageId: "m1",
            role: "ROLE_USER",
            parts: [{ text: "Could we meet Thursday?" }],
            metadata: { skillId: "request-meeting" },
          },
        },
        2000
      )
    ).toEqual({
      ok: true,
      request: {
        messageId: "m1",
        contextId: undefined,
        text: "Could we meet Thursday?",
        skill: "request-meeting",
      },
    });
  });

  it("reads A2A 0.3's, and a skill we do not offer is none", () => {
    const read = readSendMessage(
      {
        message: {
          kind: "message",
          messageId: "m2",
          contextId: "c1",
          role: "user",
          parts: [
            { kind: "text", text: "Quote attached" },
            { kind: "text", text: "for the repair" },
          ],
        },
        metadata: { skill: "buy-everything" },
      },
      2000
    );
    expect(read).toEqual({
      ok: true,
      request: {
        messageId: "m2",
        contextId: "c1",
        text: "Quote attached\nfor the repair",
        skill: undefined,
      },
    });
  });

  it("refuses a file or data part, an agent's own role, a continuation, no words and too many", () => {
    expect(
      readSendMessage(
        message({ parts: [{ file: { uri: "https://x.example/a" } }] }),
        2000
      )
    ).toMatchObject({ ok: false, code: "content_type" });
    expect(readSendMessage(message({ role: "agent" }), 2000)).toMatchObject({
      ok: false,
      code: "invalid",
    });
    expect(readSendMessage(message({ taskId }), 2000)).toMatchObject({
      ok: false,
      code: "invalid",
    });
    expect(
      readSendMessage(message({ parts: [{ text: "   " }] }), 2000)
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(
      readSendMessage(message({ parts: [{ text: "x".repeat(11) }] }), 10)
    ).toMatchObject({ ok: false, code: "too_long" });
    expect(readSendMessage("hello", 2000)).toMatchObject({ ok: false });
  });
});

const offerMessage = (
  parts: readonly JsonObject[],
  skillId = "send-offer"
) => ({
  message: {
    kind: "message",
    messageId: "m-offer",
    role: "user",
    parts: [{ kind: "text", text: "Our invoice for Tuesday's job." }, ...parts],
    metadata: { skillId },
  },
});

describe("an offer's money, as named slots (agents round 2, s2; AGR-s2-4)", () => {
  const offer = {
    amount_minor: 240_000,
    currency: "INR",
    payee: "Sharma Plumbing",
    purpose: "fixing the geyser",
  };

  it("reads one data part on send-offer as its amount, currency, payee and purpose, in 0.3 and 1.0", () => {
    const parts: readonly JsonObject[] = [
      { kind: "data", data: { offer } },
      { data: { offer }, mediaType: "application/json" },
    ];
    for (const part of parts) {
      expect(readSendMessage(offerMessage([part]), 2000)).toEqual({
        ok: true,
        request: {
          messageId: "m-offer",
          contextId: undefined,
          text: "Our invoice for Tuesday's job.",
          skill: "send-offer",
          offer,
        },
      });
    }
  });

  it("takes no data part on any other skill, and no offer that is not exactly its slots", () => {
    expect(
      readSendMessage(
        offerMessage([{ kind: "data", data: { offer } }], "request-meeting"),
        2000
      )
    ).toMatchObject({ ok: false, code: "content_type" });
    for (const bad of [
      { ...offer, amount_minor: -5 },
      { ...offer, amount_minor: 1.5 },
      { ...offer, currency: "rupees" },
      { ...offer, payee: "" },
      { ...offer, pay_to_card: "4111111111111111" },
    ]) {
      expect(
        readSendMessage(
          offerMessage([{ kind: "data", data: { offer: bad } }]),
          2000
        )
      ).toMatchObject({ ok: false, code: "invalid" });
    }
    // One offer to a message, and nothing beside it in its data.
    expect(
      readSendMessage(
        offerMessage([
          { kind: "data", data: { offer } },
          { kind: "data", data: { offer } },
        ]),
        2000
      )
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(
      readSendMessage(
        offerMessage([{ kind: "data", data: { offer, approved: true } }]),
        2000
      )
    ).toMatchObject({ ok: false, code: "invalid" });
  });
});

describe("a task", () => {
  const waiting = {
    taskId,
    contextId: "c1",
    state: "submitted" as const,
    updatedAt: at,
  };

  it("is 1.0's shape, wrapped in `task`, its state spelled as 1.0 spells it", () => {
    const answer = sendAnswer(waiting, "1.0");
    expect(answer).toMatchObject({
      task: {
        id: taskId,
        contextId: "c1",
        status: {
          state: "TASK_STATE_SUBMITTED",
          timestamp: at.toISOString(),
          message: { role: "ROLE_AGENT" },
        },
      },
    });
    expect(JSON.stringify(answer)).not.toContain('"kind"');
  });

  it("is 0.3's shape as it is, with its kind", () => {
    expect(sendAnswer(waiting, "0.3")).toMatchObject({
      kind: "task",
      id: taskId,
      status: {
        state: "submitted",
        message: { kind: "message", role: "agent" },
      },
    });
  });

  it("carries the person's answer only once they gave one", () => {
    expect(taskView(waiting, "0.3")).not.toHaveProperty("artifacts");
    expect(
      taskView(
        { ...waiting, state: "completed", reply: "Thursday at 3 works." },
        "1.0"
      )
    ).toMatchObject({
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [{ parts: [{ text: "Thursday at 3 works." }] }],
    });
    expect(
      taskView({ ...waiting, state: "rejected" }, "0.3")
    ).not.toHaveProperty("artifacts");
  });
});
