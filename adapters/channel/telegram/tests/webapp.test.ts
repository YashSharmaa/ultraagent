/**
 * The live view's Telegram side (decision BW12): a Mini App opening signed by this bot for this
 * person passes, and a tampered hash, another person, an old or a future `auth_date`, or another
 * bot's signature fails. The link goes on a `web_app` button, then a plain link button where
 * Telegram refuses that, then in words where it refuses both, over the fake Bot API.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { refusal, textOf } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { initDataHash, verifyInitData } from "../webapp";
import { ctl, direct, fakeBotApi, portOn, token } from "./harness";

const now = Date.parse("2026-11-10T12:00:00Z");

/** initData as Telegram would sign it for this bot. */
function signed(
  fields: Readonly<Record<string, string>>,
  botToken = token
): string {
  const params = new URLSearchParams(fields);
  params.set("hash", initDataHash(params, botToken));
  return params.toString();
}

const person = JSON.stringify({ id: 4242, first_name: "A" });
const good = () =>
  signed({
    auth_date: String(Math.floor(now / 1000) - 30),
    query_id: "AAH",
    user: person,
  });

const check = (initData: string, expectedUserId = "4242", at = now) =>
  verifyInitData(
    { channel: "telegram", initData, expectedUserId, now: at },
    token
  );

describe("a Mini App opening", () => {
  it("passes when this bot signed it for this person, just now", () => {
    expect(check(good())).toEqual({ ok: true });
  });

  it("fails on a tampered hash or a tampered field", () => {
    const params = new URLSearchParams(good());
    const hash = params.get("hash") ?? "";
    params.set("hash", `${hash.slice(0, -1)}${hash.endsWith("0") ? "1" : "0"}`);
    expect(check(params.toString())).toEqual({
      ok: false,
      code: "bad_signature",
    });
    const swapped = new URLSearchParams(good());
    swapped.set("user", JSON.stringify({ id: 4242, first_name: "B" }));
    expect(check(swapped.toString())).toEqual({
      ok: false,
      code: "bad_signature",
    });
  });

  it("fails for another person, as a forwarded button opened by them would", () => {
    expect(check(good(), "9999")).toEqual({ ok: false, code: "wrong_user" });
  });

  it("fails when old, or from the future", () => {
    expect(check(good(), "4242", now + 11 * 60_000)).toEqual({
      ok: false,
      code: "stale",
    });
    expect(check(good(), "4242", now - 5 * 60_000)).toEqual({
      ok: false,
      code: "stale",
    });
  });

  it("fails when another bot signed it, or nothing did", () => {
    const other = signed(
      { auth_date: String(Math.floor(now / 1000)), user: person },
      "999:another-bot"
    );
    expect(check(other)).toEqual({ ok: false, code: "bad_signature" });
    expect(check("user=x")).toEqual({ ok: false, code: "malformed" });
    expect(check("")).toEqual({ ok: false, code: "malformed" });
  });

  it("is what the port answers, and the port says Telegram Web frames it", async () => {
    const fake = await fakeBotApi();
    const port = portOn(fake);
    await expect(
      port.verifyAppOpen?.(
        {
          channel: "telegram",
          initData: signed({
            auth_date: String(Math.floor(Date.now() / 1000)),
            user: person,
          }),
          expectedUserId: "4242",
          now: Date.now(),
        },
        ctl
      )
    ).resolves.toEqual({ ok: true });
    await expect(port.appFrameOrigins?.("telegram", ctl)).resolves.toEqual([
      "https://web.telegram.org",
    ]);
    await fake.close();
  });
});

describe("the live link's button", () => {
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
  const words = {
    prompt: "this needs you for a moment.",
    button: "Open browser",
  };
  const url = "https://agent.example.com/live/abc";

  it("opens inside Telegram on a web_app button, with the caller's words", async () => {
    await expect(
      portOn(fake).handoff(direct, "browser", url, "k", ctl, words)
    ).resolves.toEqual({ mode: "native", id: "101" });
    const sent = fake.callsTo("sendMessage")[0];
    expect(textOf(sent)).toBe(words.prompt);
    expect(sent?.params).toMatchObject({
      reply_markup: {
        inline_keyboard: [[{ text: "Open browser", web_app: { url } }]],
      },
    });
  });

  it("falls back to a link button, then to the link in words", async () => {
    fake.script(
      "sendMessage",
      refusal(400, "Bad Request: BUTTON_TYPE_INVALID")
    );
    await expect(
      portOn(fake).handoff(direct, "browser", url, "k1", ctl, words)
    ).resolves.toMatchObject({ mode: "degraded", as: "link" });
    expect(fake.callsTo("sendMessage")[1]?.params).toMatchObject({
      reply_markup: { inline_keyboard: [[{ text: "Open browser", url }]] },
    });
    fake.reset();
    fake.script(
      "sendMessage",
      refusal(400, "Bad Request: BUTTON_TYPE_INVALID"),
      refusal(400, "Bad Request: BUTTON_URL_INVALID")
    );
    await expect(
      portOn(fake).handoff(direct, "browser", url, "k2", ctl, words)
    ).resolves.toMatchObject({ mode: "degraded", as: "link" });
    expect(textOf(fake.callsTo("sendMessage")[2])).toContain(url);
  }, 15_000);

  it("never puts a plain-http live link on a web_app button", async () => {
    await portOn(fake).handoff(
      direct,
      "browser",
      "http://127.0.0.1:4999/live/abc",
      "k3",
      ctl,
      words
    );
    expect(
      JSON.stringify(fake.callsTo("sendMessage")[0]?.params)
    ).not.toContain("web_app");
  });
});
