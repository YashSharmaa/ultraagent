/**
 * A file's words reach the fake Bot API as Telegram keeps them: a form body writes each line break
 * in a field as CRLF, and the Bot API drops every carriage return (TDLib's clean_input_string), so
 * a two-line caption is two lines with a plain newline. The fake kept the CRLF as written, and the
 * documents lane's check of a statement's duplicates, on the line under its head, never matched
 * (SXS2-P3-1).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ctl, direct, fakeBotApi, portOn } from "./harness";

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

const statement = {
  name: "statement.csv",
  mediaType: "text/csv",
  bytes: new TextEncoder().encode(
    "date,payee,amount\n2026-06-02,Canva,-12.99\n"
  ),
};

const picture = {
  name: "options.png",
  mediaType: "image/png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
};

describe("a multipart text field", () => {
  it("reaches the fake with a plain newline, as Telegram shows it", async () => {
    await portOn(fake).sendFile(
      direct,
      statement,
      { idempotencyKey: "crlf", caption: "Duplicates:\n- one" },
      ctl
    );
    const [call] = fake.callsTo("sendDocument");
    expect(call?.params.caption).toBe("Duplicates:\n- one");
    expect([...(call?.files.document?.bytes ?? [])]).toEqual([
      ...statement.bytes,
    ]);
  });

  it("keeps a picture's caption and its buttons' JSON as they were sent", async () => {
    await portOn(fake).sendFile(
      direct,
      picture,
      {
        idempotencyKey: "crlf-picture",
        caption: "1. Training Station 900\n\n2. Squat Station",
        links: [
          { label: "1 · Open on example.com", url: "https://example.com/1" },
        ],
      },
      ctl
    );
    const [call] = fake.callsTo("sendPhoto");
    expect(call?.params.caption).toBe(
      "1. Training Station 900\n\n2. Squat Station"
    );
    expect(
      JSON.parse(z.string().parse(call?.params.reply_markup))
    ).toMatchObject({
      inline_keyboard: [
        [{ text: "1 · Open on example.com", url: "https://example.com/1" }],
      ],
    });
  });
});
