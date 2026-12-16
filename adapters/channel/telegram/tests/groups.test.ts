/**
 * What wave 8 adds to Telegram for groups (decisions GR7 to GR14), against the fake Bot API: a native
 * poll put to a group with its close, its hidden results and the owner's button, read back as counts
 * only; stopping one; a line only one person in the group sees, as the answer to their tap; a tap in
 * a group as the room's vote or claim, with its id; and people coming and going, never a bot, with
 * the group's name on what the room says.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import {
  freshUpdateId,
  membersUpdate,
  pollUpdate,
  tapUpdate,
  telegramMessage,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { parseUpdate, updateIdSchema } from "../inbound";
import { ctl, direct, fakeBotApi, group, portOn } from "./harness";

let fake: FakeTelegram;

beforeAll(async () => {
  fake = await fakeBotApi();
});

afterEach(() => {
  fake.reset();
});

afterAll(async () => {
  await fake.close();
});

/** An update as the route reads one: its envelope checked first. */
function read(update: JsonObject) {
  return parseUpdate(updateIdSchema.parse(update));
}

function jsonOf(value: JsonValue | undefined) {
  const written = z.string().safeParse(value);
  return written.success
    ? jsonValueSchema.parse(JSON.parse(written.data))
    : value;
}

describe("a native poll (GR8)", () => {
  it("goes to a group anonymous, closing on its own, results hidden, with the owner's button", async () => {
    const port = portOn(fake);
    expect((await port.capabilities(group, ctl)).group.polls).toBe("native");
    expect((await port.capabilities(direct, ctl)).group.polls).toBe("none");
    const closesAt = Date.now() + 3 * 60 * 60 * 1000;
    const sent = await port.askPoll?.(
      group,
      {
        question: "Saturday dinner?",
        options: ["Tavo", "Mossbury", "Bob's Bar"],
        anonymous: true,
        multiple: false,
        closesAt,
        hideResults: true,
        description: "Votes are anonymous.",
        buttons: [
          [{ kind: "callback", label: "End it now", value: "g:pabcdef12:e" }],
        ],
        idempotencyKey: "group-poll:1",
      },
      ctl
    );
    expect(sent?.outcome.mode).toBe("native");
    expect(sent?.pollId).toMatch(/^poll-/u);
    const [call] = fake.callsTo("sendPoll");
    expect(call?.params).toMatchObject({
      chat_id: "-100123",
      question: "Saturday dinner?",
      is_anonymous: true,
      allows_multiple_answers: false,
      close_date: Math.floor(closesAt / 1000),
      hide_results_until_closes: true,
      description: "Votes are anonymous.",
    });
    expect(jsonOf(call?.params.options)).toEqual([
      { text: "Tavo" },
      { text: "Mossbury" },
      { text: "Bob's Bar" },
    ]);
    expect(jsonOf(call?.params.reply_markup)).toEqual({
      inline_keyboard: [
        [{ text: "End it now", callback_data: "c:g:pabcdef12:e" }],
      ],
    });
    // A retried call does not put the same vote to the group twice.
    await port.askPoll?.(
      group,
      {
        question: "Saturday dinner?",
        options: ["Tavo", "Mossbury"],
        anonymous: true,
        multiple: false,
        idempotencyKey: "group-poll:1",
      },
      ctl
    );
    expect(fake.callsTo("sendPoll")).toHaveLength(1);
  });

  it("is read back as counts only, and stopped with its final counts once", async () => {
    const port = portOn(fake);
    const sent = await port.askPoll?.(
      group,
      {
        question: "Where?",
        options: ["A", "B"],
        anonymous: true,
        multiple: false,
        idempotencyKey: "group-poll:2",
      },
      ctl
    );
    const pollId = sent?.pollId ?? "";
    fake.vote(pollId, [3, 1], 4);
    expect(read(pollUpdate(fake, pollId)).events).toEqual([
      expect.objectContaining({
        type: "poll.update",
        pollId,
        counts: [3, 1],
        voters: 4,
        closed: false,
      }),
    ]);
    const message = {
      conversation: group,
      messageId: sent?.outcome.mode === "native" ? (sent.outcome.id ?? "") : "",
    };
    await expect(port.stopPoll?.(message, ctl)).resolves.toEqual({
      pollId,
      counts: [3, 1],
      voters: 4,
      closed: true,
    });
    // Closed already: the caller keeps what it had.
    await expect(port.stopPoll?.(message, ctl)).resolves.toBeUndefined();
  });

  it("is not put to a private chat", async () => {
    const port = portOn(fake);
    const sent = await port.askPoll?.(
      direct,
      {
        question: "q",
        options: ["a", "b"],
        anonymous: true,
        multiple: false,
        idempotencyKey: "group-poll:3",
      },
      ctl
    );
    expect(sent?.outcome.mode).toBe("skipped");
    expect(fake.callsTo("sendPoll")).toHaveLength(0);
  });
});

describe("a private word in the group (GR10)", () => {
  it("answers the owner's tap so only they see it, with its buttons", async () => {
    const port = portOn(fake);
    const shown = await port.sayPrivately?.(
      group,
      { senderId: "8810", tapId: "tap-77" },
      "Only you see this. Saturday dinner:",
      {
        idempotencyKey: "manage:1",
        buttons: [
          [{ kind: "callback", label: "Sam paid", value: "g:sabcdef12:c:1" }],
        ],
      },
      ctl
    );
    expect(shown?.mode).toBe("native");
    const [call] = fake.callsTo("sendMessage");
    expect(jsonOf(call?.params.ephemeral_message_parameters)).toEqual({
      receiver_user_id: 8810,
      callback_query_id: "tap-77",
    });
    expect(fake.ephemerals).toEqual([
      expect.objectContaining({ receiverId: "8810", tapId: "tap-77" }),
    ]);
    // Nobody else's chat holds it as a message.
    expect(fake.messagesIn(group.conversationId)).toEqual([]);
  });

  it("says it could not where there is no tap to answer and the bot is no admin", async () => {
    const port = portOn(fake);
    const shown = await port.sayPrivately?.(
      group,
      { senderId: "8810" },
      "Only you see this.",
      { idempotencyKey: "manage:2" },
      ctl
    );
    expect(shown?.mode).toBe("skipped");
    fake.adminIn.add(group.conversationId);
    const again = await port.sayPrivately?.(
      group,
      { senderId: "8810" },
      "Only you see this.",
      { idempotencyKey: "manage:3" },
      ctl
    );
    expect(again?.mode).toBe("native");
  });
});

describe("the room's taps and comings and goings (GR7, GR13, GR14)", () => {
  it("reads a tap in a group as the room's, with the tap's own id", () => {
    const update = tapUpdate("c:g:sabcdef12:p:2", {
      chatId: -100_123,
      fromId: 8811,
      tapId: "tap-9",
    });
    expect(read(update)).toMatchObject({
      tapId: "tap-9",
      events: [
        {
          type: "group.tap",
          conversation: { channel: "telegram", conversationId: "-100123" },
          senderId: "8811",
          senderName: "Test",
          optionId: "g:sabcdef12:p:2",
          tapId: "tap-9",
          transport: "telegram",
        },
      ],
    });
  });

  it("reads people joining and leaving by their keys, never a bot's", () => {
    // A bot among the new members is nobody here.
    const joined = {
      update_id: freshUpdateId(),
      message: telegramMessage({
        chatId: -100_123,
        fromId: 8812,
        fields: {
          new_chat_members: [
            { id: 8812, is_bot: false, first_name: "Priya" },
            { id: 999, is_bot: true, first_name: "SomeBot" },
          ],
        },
      }),
    };
    expect(read(joined).events).toEqual([
      expect.objectContaining({
        type: "group.members",
        joined: ["8812"],
        left: [],
      }),
    ]);
    expect(
      read(membersUpdate(-100_123, { left: { id: 8810, name: "Asha" } })).events
    ).toEqual([
      expect.objectContaining({
        type: "group.members",
        joined: [],
        left: ["8810"],
      }),
    ]);
  });

  it("carries the group's name and the owner's own files on what the room says", () => {
    const update = {
      update_id: freshUpdateId(),
      message: telegramMessage({
        chatId: -100_123,
        fromId: 8810,
        fields: {
          chat: { id: -100_123, type: "supergroup", title: "Saturday dinner" },
          caption: "@fake_agent_bot split this, Riya didn't drink",
          photo: [
            {
              file_id: "bill-photo",
              width: 1280,
              height: 960,
              file_size: 90_000,
            },
          ],
        },
      }),
    };
    expect(read(update).events).toEqual([
      expect.objectContaining({
        type: "group.message",
        title: "Saturday dinner",
        attachments: [
          expect.objectContaining({ kind: "image", reference: "bill-photo" }),
        ],
      }),
    ]);
  });
});
