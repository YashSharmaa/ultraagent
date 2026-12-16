/**
 * The bot's own Main Mini App, opened in their chat with a code as its start parameter (decision
 * SXSY4-3), over the fake Bot API: the link is made only where `getMe` says BotFather has one set
 * (`has_main_web_app`), carries the payload in Telegram's own alphabet alone, and asks `getMe`
 * again for a bot that had none, a minute on, as the topics answer is (BD5).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ctl, fakeBotApi, portOn } from "./harness";

describe("the bot's Main Mini App link", () => {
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

  it("opens the bot's own app with the code, where BotFather has one set", async () => {
    fake.mainAppEnabled = true;
    await expect(portOn(fake).appLink?.("LINK-062530", ctl)).resolves.toBe(
      "https://t.me/fake_agent_bot?startapp=LINK-062530&mode=compact"
    );
  });

  it("makes none where the bot has no Main Mini App", async () => {
    await expect(
      portOn(fake).appLink?.("LINK-062530", ctl)
    ).resolves.toBeUndefined();
  });

  it("carries nothing outside a start parameter's own alphabet, and asks nothing for it", async () => {
    fake.mainAppEnabled = true;
    const port = portOn(fake);
    for (const payload of [
      "LINK 062 530",
      "",
      "LINK-062530&mode=full",
      "x".repeat(513),
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One payload at a time, each refused alone.
      await expect(port.appLink?.(payload, ctl)).resolves.toBeUndefined();
    }
    expect(fake.callsTo("getMe")).toHaveLength(0);
  });
});
