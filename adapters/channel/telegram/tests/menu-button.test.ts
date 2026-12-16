/**
 * Each private chat's own menu button (9D, AP2), over the fake Bot API: it opens our app at an https
 * address with its words, goes back to Telegram's own when asked, and is never set on a group or on
 * an address a Mini App cannot open.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ctl, direct, fakeBotApi, group, portOn } from "./harness";

describe("a chat's menu button", () => {
  let fake: FakeTelegram;
  beforeAll(async () => {
    fake = await fakeBotApi();
  });
  afterEach(() => {
    fake.reset();
    fake.menuButtons.clear();
  });
  afterAll(async () => {
    await fake.close();
  });

  it("opens the app inside Telegram, in that chat alone", async () => {
    const url = "https://agent.example.com/app";
    await expect(
      portOn(fake).setMenuButton?.(direct, { label: "App", url }, ctl)
    ).resolves.toEqual({ mode: "native", id: "4242" });
    expect(fake.callsTo("setChatMenuButton")[0]?.params).toEqual({
      chat_id: "4242",
      menu_button: { type: "web_app", text: "App", web_app: { url } },
    });
    expect(fake.menuButtons.get("4242")).toEqual({
      type: "web_app",
      text: "App",
      url,
    });
  });

  it("goes back to Telegram's own button", async () => {
    await portOn(fake).setMenuButton?.(direct, undefined, ctl);
    expect(fake.callsTo("setChatMenuButton")[0]?.params).toEqual({
      chat_id: "4242",
      menu_button: { type: "default" },
    });
  });

  it("is never set in a group, nor to an address a Mini App cannot open", async () => {
    const port = portOn(fake);
    await expect(
      port.setMenuButton?.(
        group,
        { label: "App", url: "https://agent.example.com/app" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "skipped" });
    await expect(
      port.setMenuButton?.(
        direct,
        { label: "App", url: "http://localhost:3000/app" },
        ctl
      )
    ).resolves.toEqual({ mode: "blocked", reason: "policy" });
    expect(fake.callsTo("setChatMenuButton")).toHaveLength(0);
  });

  it("says Telegram refused it rather than throw", async () => {
    fake.script("setChatMenuButton", {
      status: 400,
      body: {
        ok: false,
        error_code: 400,
        description: "Bad Request: BUTTON_URL_INVALID",
      },
    });
    await expect(
      portOn(fake).setMenuButton?.(
        direct,
        { label: "App", url: "https://agent.example.com/app" },
        ctl
      )
    ).resolves.toMatchObject({ mode: "skipped" });
  });
});
