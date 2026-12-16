/**
 * A founder's invite link (WD6), on the real config with made-up standings: a friend gets a place
 * only in a market standing exactly where the inviter's own does and taking testers there, inside
 * the market's cap, and is counted as the inviter's own; the link to connect is read from a chat
 * only as the whole message or a start link's payload (WD5).
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { closedBeta, webPlaces } from "@config/settings";
import { friendGrantRefusal, friendIssuer } from "@core/beta/invite";
import { connectCodeIn } from "@core/circles/words";

type Status = "internal" | "beta" | "waitlist" | "live";

const now = Date.parse("2026-11-26T12:00:00Z");

/** Australia and India at the given standings, with nothing in their way. */
function worldWith(au: Status, india: Status) {
  const markets = controlPlane.markets;
  const auMarket = markets.au;
  const inMarket = markets.in;
  if (!auMarket || !inMarket) throw new Error("no au or in market");
  return {
    plane: {
      ...controlPlane,
      markets: {
        ...markets,
        au: { ...auMarket, status: au, regimes: ["iso27001"] },
        in: { ...inMarket, status: india, regimes: ["iso27001"] },
      },
    },
    now,
  };
}

const refusal = (world: ReturnType<typeof worldWith>, taken = 0) =>
  friendGrantRefusal({ world, market: "au", inviterMarket: "in", taken });

describe("a friend placed through a founder's invite link", () => {
  it("gets a place where their market stands where the inviter's does, and takes testers", () => {
    expect(refusal(worldWith("internal", "internal"))).toBeUndefined();
    expect(refusal(worldWith("beta", "beta"))).toBeUndefined();
  });

  it("is refused in a market that may not serve them at the inviter's standing", () => {
    // The friend's market stands lower or higher than the inviter's, or takes no testers at all.
    for (const [au, india] of [
      ["waitlist", "internal"],
      ["beta", "internal"],
      ["live", "internal"],
      ["internal", "beta"],
      ["live", "live"],
      ["waitlist", "waitlist"],
    ] as const) {
      expect(refusal(worldWith(au, india))).toBe(
        "beta.market_closed_to_testers"
      );
    }
  });

  it("counts against the market's cap as every place does", () => {
    expect(refusal(worldWith("internal", "internal"), 25)).toBe(
      "beta.cap_reached"
    );
  });

  it("is counted as the inviter's own, apart from a tester's invites", () => {
    expect(friendIssuer("abcdef0123456789ffff")).toBe(
      "friends:abcdef0123456789"
    );
  });

  it("is a founder's alone while testers pass on none, ten each by default", () => {
    expect(closedBeta.testerInvitesEach).toBe(0);
    expect(webPlaces.invitesEach).toBe(10);
  });
});

describe("a link to connect, read from a chat", () => {
  it("is read as the whole message or a start link's payload", () => {
    expect(connectCodeIn("pc-abcdefghjkmn")).toBe("pc-abcdefghjkmn");
    expect(connectCodeIn("/start pc-abcdefghjkmn")).toBe("pc-abcdefghjkmn");
    expect(connectCodeIn("  PC-ABCDEFGHJKMN ")).toBe("pc-abcdefghjkmn");
  });

  it("is read from the link itself, pasted as the whole message in a chat app with no start links (WD16)", () => {
    // Someone who chats on iMessage or WhatsApp cannot open a Telegram link in their own chat, so
    // the link pasted there whole is its code arriving, as the code sent alone is.
    expect(
      connectCodeIn("https://t.me/ultra_agent_bot?start=pc-abcdefghjkmn")
    ).toBe("pc-abcdefghjkmn");
    expect(
      connectCodeIn(
        " t.me/a_very_long_bot_name_of_thirty_two_?start=pc-abcdefghjkmn "
      )
    ).toBe("pc-abcdefghjkmn");
    // Never from inside a sentence, another address, or a link with more after the code.
    expect(
      connectCodeIn(
        "join me https://t.me/ultra_agent_bot?start=pc-abcdefghjkmn"
      )
    ).toBeUndefined();
    expect(
      connectCodeIn("https://example.com/x?start=pc-abcdefghjkmn")
    ).toBeUndefined();
    expect(
      connectCodeIn("https://t.me/ultra_agent_bot?start=pc-abcdefghjkmn&x=1")
    ).toBeUndefined();
  });

  it("is never read inside a sentence, nor from a code that cannot be one", () => {
    expect(connectCodeIn("my link is pc-abcdefghjkmn")).toBeUndefined();
    expect(connectCodeIn("pc-abcdefghjkml")).toBeUndefined();
    expect(connectCodeIn("pc-abc")).toBeUndefined();
    expect(connectCodeIn("inv-abcdefghjkmn")).toBeUndefined();
  });
});
