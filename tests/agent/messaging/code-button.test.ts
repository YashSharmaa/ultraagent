/**
 * The code page's button (decisions RH11, CK12, SXSY4-3, SXSY4-6). Acceptance run 15
 * (2026-11-26): "Send the code in Telegram" was `https://t.me/<bot>?start=LINK-062530`, which made
 * their chat send "/start" as their message. Where the bot has its own app (BotFather's Main Mini
 * App) and the chat's market has the app on (`features.miniApp`, AP1), the button now opens it with
 * the code, and Telegram's signed opening finishes the connection there; a market with the app off,
 * a switch that cannot be read, a bot with none, or a door that fails to say, keeps the start link;
 * a chat that is not Telegram's has no button. Made-up codes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the door answers (the bot's own app link, where one is set, and the bot's link), how often
 * it was asked for the app's link, and whether the `in` market has the app on, or its switch is
 * unread.
 */
interface World {
  app: ((payload: string) => Promise<string | undefined>) | undefined;
  asked: number;
  appOn: boolean | "unread";
}
const world = vi.hoisted((): World => ({
  app: undefined,
  asked: 0,
  appOn: true,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  // The founders' overlay (FD1) has the Mini App on at `internal`; the file alone has it off.
  const plane = () => ({
    ...file,
    markets: {
      ...file.markets,
      in: {
        ...file.markets.in,
        features: { ...file.markets.in?.features, miniApp: world.appOn },
      },
    },
  });
  return {
    productionComposition: {
      source: {
        effective: () =>
          world.appOn === "unread"
            ? Promise.reject(new Error("the control plane did not answer"))
            : Promise.resolve({ plane: plane(), signoffs: [] }),
      },
    },
  };
});
vi.mock("@compose/door", () => ({
  openDoor: () => {
    const reach = {
      reachLink: () => Promise.resolve("https://t.me/assistant_test_bot"),
    };
    const { app } = world;
    // A bot with no app of its own has no such method at all, as its door has none.
    return Promise.resolve(
      app === undefined
        ? reach
        : {
            ...reach,
            appLink: (payload: string) => {
              world.asked += 1;
              return app(payload);
            },
          }
    );
  },
}));

const { sendCodeLink } = await import("@agent/lib/messaging/code-button");

const startLink = {
  href: "https://t.me/assistant_test_bot?start=LINK-062530",
  label: "Send the code in Telegram",
};

/** The bot's Main Mini App, as the adapter makes its link. */
const mainApp = (payload: string) =>
  Promise.resolve(
    `https://t.me/assistant_test_bot?startapp=${payload}&mode=compact`
  );

beforeEach(() => {
  world.app = undefined;
  world.asked = 0;
  world.appOn = true;
});

describe("the code page's button (SXSY4-3)", () => {
  it("opens the bot's own app with the code where the bot has one and the chat's market has the app on", async () => {
    world.app = mainApp;
    await expect(sendCodeLink("telegram", "062530", "in")).resolves.toEqual({
      href: "https://t.me/assistant_test_bot?startapp=LINK-062530&mode=compact",
      label: "Send the code in Telegram",
    });
  });

  it("keeps run 15's start link where the bot has no app of its own, or the door fails to say", async () => {
    await expect(sendCodeLink("telegram", "062530", "in")).resolves.toEqual(
      startLink
    );
    world.app = () => Promise.resolve(undefined);
    await expect(sendCodeLink("telegram", "062530", "in")).resolves.toEqual(
      startLink
    );
    world.app = () => Promise.reject(new Error("getMe timed out"));
    await expect(sendCodeLink("telegram", "062530", "in")).resolves.toEqual(
      startLink
    );
  });

  it("has no button for a chat that is not Telegram's", async () => {
    world.app = (payload) =>
      Promise.resolve(`https://t.me/assistant_test_bot?startapp=${payload}`);
    await expect(
      sendCodeLink("imessage", "062530", "in")
    ).resolves.toBeUndefined();
    await expect(
      sendCodeLink(undefined, "062530", undefined)
    ).resolves.toBeUndefined();
  });
});

describe("the button and the market's Mini App switch (SXSY4-6)", () => {
  it("keeps the start link in a market whose app is off, though the bot has one, and asks Telegram nothing about it", async () => {
    world.app = mainApp;
    world.appOn = false;
    await expect(sendCodeLink("telegram", "062530", "in")).resolves.toEqual(
      startLink
    );
    expect(world.asked).toBe(0);
  });

  it("keeps the start link where the switch cannot be read, or the chat names no market of ours", async () => {
    world.app = mainApp;
    world.appOn = "unread";
    await expect(sendCodeLink("telegram", "062530", "in")).resolves.toEqual(
      startLink
    );
    world.appOn = true;
    await expect(
      sendCodeLink("telegram", "062530", undefined)
    ).resolves.toEqual(startLink);
    await expect(
      sendCodeLink("telegram", "062530", "atlantis")
    ).resolves.toEqual(startLink);
    expect(world.asked).toBe(0);
  });
});
