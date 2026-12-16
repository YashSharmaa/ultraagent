/**
 * A lane reads what reached a person's phone as they read it (SXR3I-62): a message's text, a
 * picture's or a file's caption, an album's first caption, and nothing for a call that puts no
 * message there. Since CBK3 and V333-5 a job's answer goes as the caption of its card, its photo or
 * its page, and e2e-memory's reader of sendMessage alone handed its judge the "On it" line where the
 * restaurant pick was.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { JsonObject } from "@core/control-plane/types";
import { floodReply, startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { wordsTo } from "../../scripts/lib/phone-words";

const token = "777001:phone-words-token-not-real";
const person = 7301;

let fake: FakeTelegram;

beforeAll(async () => {
  fake = await startFakeTelegram(token);
});

afterEach(() => {
  fake.reset();
});

afterAll(async () => {
  await fake.close();
});

const methodUrl = (method: string) =>
  `https://api.telegram.org/bot${token}/${method}`;

/** A Bot API call with a JSON body, as the adapter sends words. */
async function asJson(method: string, params: JsonObject) {
  const answer = await fake.fetch(methodUrl(method), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  await answer.body?.cancel();
}

/** A Bot API call with a multipart body, as the adapter sends a file and its caption. */
async function asForm(
  method: string,
  fields: Record<string, string>,
  files: Record<string, string>
) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  for (const [name, fileName] of Object.entries(files)) {
    body.set(
      name,
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2])], fileName, {
        type: "image/png",
      })
    );
  }
  const answer = await fake.fetch(methodUrl(method), { method: "POST", body });
  await answer.body?.cancel();
}

describe("what reached a person's phone", () => {
  it("reads a message's text, a picture's and a file's caption, and an album's first caption, a message each", async () => {
    await asJson("sendMessage", {
      chat_id: String(person),
      text: "Reading it now.",
    });
    await asForm(
      "sendPhoto",
      {
        chat_id: String(person),
        caption: "Basil Leaf, Koramangala\nAsk them about peanut oil.",
      },
      { photo: "options.png" }
    );
    await asForm(
      "sendDocument",
      { chat_id: String(person), caption: "Your page, with the pick." },
      { document: "page.html" }
    );
    await asForm(
      "sendMediaGroup",
      {
        chat_id: String(person),
        media: JSON.stringify([
          {
            type: "photo",
            media: "attach://one",
            caption: "Two to pick from.",
          },
          { type: "photo", media: "attach://two" },
        ]),
      },
      { one: "one.png", two: "two.png" }
    );
    expect(wordsTo(fake.calls, person)).toEqual([
      "Reading it now.",
      "Basil Leaf, Koramangala\nAsk them about peanut oil.",
      "Your page, with the pick.",
      "Two to pick from.",
    ]);
  });

  it("leaves out what puts no message there, another chat's messages, and a send Telegram refused", async () => {
    await asJson("sendChatAction", {
      chat_id: String(person),
      action: "typing",
    });
    await asJson("setMessageReaction", {
      chat_id: String(person),
      message_id: 101,
      reaction: [{ type: "emoji", emoji: "👀" }],
    });
    await asJson("sendMessage", { chat_id: "7302", text: "Someone else's." });
    fake.script("sendMessage", floodReply(1));
    await asJson("sendMessage", { chat_id: String(person), text: "Refused." });
    await asJson("sendMessage", { chat_id: String(person), text: "Sent." });
    expect(wordsTo(fake.calls, person)).toEqual(["Sent."]);
  });

  it("reads a file with no caption as a message with no words", async () => {
    await asForm(
      "sendPhoto",
      { chat_id: String(person) },
      { photo: "plain.png" }
    );
    expect(wordsTo(fake.calls, person)).toEqual([""]);
  });
});
