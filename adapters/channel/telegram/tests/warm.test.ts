/**
 * A warm channel (change 5 of the beta-one handover, fix-list F14; decision BOB11). After an idle
 * gap the process's kept connection to the Bot API has closed (held 50 s, decision S1), so the
 * first call of a turn after a pause opens a new one from India. A message that arrives after such
 * a gap has the connection opened at the door, while the burst window runs, with `getMe`: the
 * bot's own profile, which carries no person's data and puts nothing in any chat.
 *
 * The real port on the fake Bot API. Made up. No network beyond the fake on this machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { JsonObject } from "@core/control-plane/types";
import { refusal, textUpdate } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { ctl, direct, fakeBotApi, portOn, secret } from "./harness";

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

function webhook(update: JsonObject, given = secret) {
  return {
    method: "POST",
    url: "https://agent.example.com/webhooks/telegram",
    headers: { "x-telegram-bot-api-secret-token": given },
    body: new TextEncoder().encode(JSON.stringify(update)),
  };
}

/** A clock the test moves. */
function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    pass(ms: number) {
      now += ms;
    },
  };
}

/** The warm request is sent without waiting on it, so give it a moment to reach the fake. */
async function settled() {
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
}

describe("the Bot API connection, warmed at the door after a gap", () => {
  it("a message after a minute with no Bot API call opens the connection with getMe, and nothing else", async () => {
    const time = clock();
    const port = portOn(fake, { now: time.now });
    time.pass(60_000);
    const receipt = await port.receiveWebhook(webhook(textUpdate("hi")), ctl);
    expect(receipt.outcome).toBe("accepted");
    await settled();
    expect(fake.calls.map(({ method }) => method)).toEqual(["getMe"]);
    // About nobody: no chat, no person, no words.
    expect(fake.calls[0]?.params).toEqual({});
  });

  it("a message soon after the last Bot API call warms nothing, since the connection is still open", async () => {
    const time = clock();
    const port = portOn(fake, { now: time.now });
    await port.showWorking(direct, "typing", ctl);
    time.pass(10_000);
    await port.receiveWebhook(webhook(textUpdate("and also")), ctl);
    await settled();
    expect(fake.callsTo("getMe")).toEqual([]);
  });

  it("a burst after a gap warms once", async () => {
    const time = clock();
    const port = portOn(fake, { now: time.now });
    time.pass(10 * 60_000);
    await Promise.all([
      port.receiveWebhook(webhook(textUpdate("one")), ctl),
      port.receiveWebhook(webhook(textUpdate("two")), ctl),
    ]);
    await settled();
    expect(fake.callsTo("getMe")).toHaveLength(1);
  });

  it("guard: a webhook without the secret warms nothing, so nobody without the key can make the bot call out", async () => {
    const time = clock();
    const port = portOn(fake, { now: time.now });
    time.pass(60 * 60_000);
    const receipt = await port.receiveWebhook(
      webhook(textUpdate("hi"), "not the secret"),
      ctl
    );
    expect(receipt.outcome).toBe("rejected");
    await settled();
    expect(fake.calls).toEqual([]);
  });

  it("guard: a warm request that fails changes nothing about the webhook", async () => {
    const time = clock();
    const port = portOn(fake, { now: time.now });
    fake.script("getMe", refusal(500, "Internal Server Error"));
    time.pass(60_000);
    const receipt = await port.receiveWebhook(webhook(textUpdate("hi")), ctl);
    expect(receipt.outcome).toBe("accepted");
    await settled();
    expect(fake.callsTo("getMe")).toHaveLength(1);
  });
});
