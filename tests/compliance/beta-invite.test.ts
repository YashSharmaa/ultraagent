/** Beta invite rules, on the real config with made-up markets moved to beta. Decision LB2. */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { railsOpenIn } from "@core/control-plane/decide";
import {
  acceptRefusal,
  addsToAllowlist,
  allowlistMarketOf,
  grantAcceptRefusal,
  grantRefusal,
  inviteCapOf,
  inviteCodeIn,
  invitesEachOf,
  invitesLeft,
  isInviteCode,
  issueRefusal,
  testerIssuer,
  withoutTester,
  withTester,
} from "@core/beta/invite";
import type { InviteState } from "@core/beta/invite";

const now = Date.parse("2026-11-07T12:00:00Z");
const hour = 60 * 60 * 1000;

/** Australia at beta with nothing standing in its way, as it would be once signed off. */
function planeWith(status: "beta" | "waitlist" | "live" | "internal") {
  const au = controlPlane.markets.au;
  if (!au) throw new Error("no au market");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      au: { ...au, status, regimes: ["iso27001"] },
    },
  };
}
const world = (status: "beta" | "waitlist" | "live" | "internal" = "beta") => ({
  plane: planeWith(status),
  now,
});
const open = {
  market: "au",
  expiresAt: now + hour,
  acceptedAt: undefined,
  revokedAt: undefined,
};

describe("invite codes", () => {
  it("reads a code from a Telegram start, a bare code and a sentence, in any case", () => {
    expect(inviteCodeIn("/start inv-abcdefghjkmn")).toBe("inv-abcdefghjkmn");
    expect(inviteCodeIn("INV-ABCDEFGHJKMN")).toBe("inv-abcdefghjkmn");
    expect(inviteCodeIn("hi, my code is inv-abcdefghjkmn thanks")).toBe(
      "inv-abcdefghjkmn"
    );
  });

  it("takes nothing that is not exactly a code", () => {
    expect(inviteCodeIn("/start")).toBeUndefined();
    expect(inviteCodeIn("inv-abc")).toBeUndefined();
    // l, i, o, 0 and 1 are left out of codes, so one holding them is no code.
    expect(inviteCodeIn("inv-abcdefghjkml")).toBeUndefined();
    expect(inviteCodeIn("inv-abcdefghjkmnp")).toBeUndefined();
    expect(inviteCodeIn("xinv-abcdefghjkmn")).toBeUndefined();
    expect(isInviteCode("inv-abcdefghjkmn")).toBe(true);
  });
});

describe("making an invite", () => {
  it("is refused unless the market stands at beta", () => {
    for (const status of ["waitlist", "live", "internal"] as const) {
      expect(
        issueRefusal({
          world: world(status),
          market: "au",
          taken: 0,
          hours: 48,
        })
      ).toBe("beta.market_not_beta");
    }
    expect(
      issueRefusal({ world: world(), market: "au", taken: 0, hours: 48 })
    ).toBeUndefined();
  });

  it("is refused where obligations hold a market set to beta below it", () => {
    const au = controlPlane.markets.au;
    if (!au) throw new Error("no au market");
    const real = {
      now,
      plane: {
        ...controlPlane,
        markets: {
          ...controlPlane.markets,
          au: { ...au, status: "beta" as const },
        },
      },
    };
    expect(
      issueRefusal({ world: real, market: "au", taken: 0, hours: 48 })
    ).toBe("beta.market_not_beta");
  });

  it("is refused for real today in Australia and India, so nobody can be invited yet", () => {
    for (const market of ["au", "in"]) {
      expect(
        issueRefusal({
          world: { plane: controlPlane, now },
          market,
          taken: 0,
          hours: 48,
        })
      ).toBe("beta.market_not_beta");
    }
  });

  it("holds every market without its own cap to nought", () => {
    expect(inviteCapOf(controlPlane, "au")).toBe(25);
    expect(inviteCapOf(controlPlane, "in")).toBe(25);
    expect(inviteCapOf(controlPlane, "us")).toBe(0);
    expect(inviteCapOf(controlPlane, "nz")).toBe(0);
    expect(inviteCapOf(controlPlane, "nowhere")).toBe(0);
  });

  it("stops at the cap, counting open invites as well as testers", () => {
    expect(
      issueRefusal({ world: world(), market: "au", taken: 24, hours: 48 })
    ).toBeUndefined();
    expect(
      issueRefusal({ world: world(), market: "au", taken: 25, hours: 48 })
    ).toBe("beta.cap_reached");
  });

  it("keeps an invite short lived", () => {
    for (const hours of [0, -1, 1.5, 169]) {
      expect(
        issueRefusal({ world: world(), market: "au", taken: 0, hours })
      ).toBe("beta.hours_out_of_range");
    }
    expect(
      issueRefusal({ world: world(), market: "au", taken: 0, hours: 168 })
    ).toBeUndefined();
  });
});

describe("spending an invite", () => {
  it("lets in someone whose number is in its market, once", () => {
    expect(
      acceptRefusal({
        railsOn: false,
        world: world(),
        invite: open,
        market: "au",
        accepted: 0,
      })
    ).toBeUndefined();
    expect(
      acceptRefusal({
        railsOn: false,
        world: world(),
        invite: { ...open, acceptedAt: now - 1 },
        market: "au",
        accepted: 1,
      })
    ).toBe("beta.invite_used");
  });

  it("refuses one that is stale, revoked or for another market", () => {
    expect(
      acceptRefusal({
        railsOn: false,
        world: world(),
        invite: { ...open, expiresAt: now },
        market: "au",
        accepted: 0,
      })
    ).toBe("beta.invite_expired");
    expect(
      acceptRefusal({
        railsOn: false,
        world: world(),
        invite: { ...open, revokedAt: now - 1 },
        market: "au",
        accepted: 0,
      })
    ).toBe("beta.invite_revoked");
    expect(
      acceptRefusal({
        railsOn: false,
        world: world(),
        invite: open,
        market: "in",
        accepted: 0,
      })
    ).toBe("beta.invite_wrong_market");
  });

  it("refuses once the market has fallen below beta or filled since the link went out", () => {
    expect(
      acceptRefusal({
        railsOn: false,
        world: world("waitlist"),
        invite: open,
        market: "au",
        accepted: 0,
      })
    ).toBe("beta.market_not_beta");
    expect(
      acceptRefusal({
        railsOn: false,
        world: world(),
        invite: open,
        market: "au",
        accepted: 25,
      })
    ).toBe("beta.cap_reached");
  });

  it("is left unspent where a rail that moves money is on, so no code lists a tester there (CBT2, CBA14)", () => {
    const plane = planeWith("beta");
    const { au } = plane.markets;
    const railsOn = {
      ...plane,
      markets: {
        ...plane.markets,
        au: {
          ...au,
          features: { ...au.features, paymentRails: true },
          payments: { ...au.payments, railsAt: ["beta" as const] },
        },
      },
    };
    expect(
      acceptRefusal({
        railsOn: railsOpenIn(railsOn, "au"),
        world: { plane: railsOn, now },
        invite: open,
        market: "au",
        accepted: 0,
      })
    ).toBe("beta.rails_on");
  });
});

describe("the allowlist", () => {
  const someone = "a".repeat(64);
  const other = "b".repeat(64);

  it("adds once and takes away", () => {
    expect(withTester([someone], someone)).toEqual([someone]);
    expect(withTester([someone], other)).toEqual([someone, other]);
    expect(withoutTester([someone, other], someone)).toEqual([other]);
  });

  it("knows a stored change that adds someone from one that only takes people off", () => {
    expect(
      addsToAllowlist({
        path: "markets.au.beta.allowlist",
        value: [someone],
        current: [],
      })
    ).toBe(true);
    expect(
      addsToAllowlist({
        path: "markets.au.beta",
        value: { allowlist: [someone] },
        current: [],
      })
    ).toBe(true);
    expect(
      addsToAllowlist({
        path: "markets.au.beta.allowlist",
        value: [],
        current: [someone],
      })
    ).toBe(false);
    expect(
      addsToAllowlist({
        path: "markets.au.beta.allowlist",
        value: [someone],
        current: [someone, other],
      })
    ).toBe(false);
    expect(
      addsToAllowlist({ path: "markets.au.status", value: "beta", current: [] })
    ).toBe(false);
    expect(allowlistMarketOf("markets.in.beta.allowlist")).toBe("in");
    expect(allowlistMarketOf("markets.in.status")).toBeUndefined();
  });
});

describe("the invites a welcome counts (decision OB2)", () => {
  it("are none of a tester's own since the closed beta: the founders pick every tester (CBT11)", () => {
    expect(invitesEachOf(controlPlane, "au")).toBe(0);
    expect(invitesEachOf(controlPlane, "in")).toBe(0);
    expect(
      invitesLeft({
        world: world(),
        market: "au",
        taken: 0,
        takenByThem: 0,
        team: false,
      })
    ).toBe(0);
  });

  it("are a tester's own allowance, inside the room the cap has left, where a market gives one", () => {
    expect(inviteCapOf(controlPlane, "au")).toBe(25);
    const base = world();
    const au = base.plane.markets.au;
    const giving = {
      ...base,
      plane: {
        ...base.plane,
        markets: {
          ...base.plane.markets,
          au: { ...au, beta: { ...au.beta, invitesEach: 3 } },
        },
      },
    };
    const left = (taken: number, takenByThem: number, team = false) =>
      invitesLeft({ world: giving, market: "au", taken, takenByThem, team });
    expect(left(0, 0)).toBe(3);
    expect(left(5, 2)).toBe(1);
    expect(left(5, 3)).toBe(0);
    // The cap wins over what is left of their own.
    expect(left(24, 0)).toBe(1);
    expect(left(25, 0)).toBe(0);
    // The team's are what the cap has room for.
    expect(left(5, 0, true)).toBe(20);
  });

  it("are none where the market does not stand at beta, the founders' internal one included", () => {
    for (const status of ["waitlist", "live", "internal"] as const) {
      expect(
        invitesLeft({
          world: world(status),
          market: "au",
          taken: 0,
          takenByThem: 0,
          team: true,
        })
      ).toBe(0);
    }
  });

  it("are counted by who issued them, never by their whole hash", () => {
    expect(testerIssuer("a".repeat(64))).toBe(`tester:${"a".repeat(16)}`);
  });
});

describe("a place from the waitlist (the founders' answer (a), CBT3)", () => {
  it("is given where testers stand with the founders, at internal, or at beta, and nowhere else", () => {
    expect(
      grantRefusal({ world: world("internal"), market: "au", taken: 0 })
    ).toBeUndefined();
    expect(
      grantRefusal({ world: world("beta"), market: "au", taken: 0 })
    ).toBeUndefined();
    // Live serves everyone already, so a place there means nothing.
    for (const status of ["waitlist", "live"] as const) {
      expect(
        grantRefusal({ world: world(status), market: "au", taken: 0 })
      ).toBe("beta.market_closed_to_testers");
    }
  });

  it("counts against the market's cap as every invite does", () => {
    expect(
      grantRefusal({ world: world("internal"), market: "au", taken: 25 })
    ).toBe("beta.cap_reached");
  });

  it("is spent at internal by its own number's message, and not once taken back or out of date", () => {
    const spend = (
      invite: InviteState,
      status: "internal" | "waitlist" = "internal"
    ) =>
      grantAcceptRefusal({
        world: world(status),
        invite,
        market: "au",
        accepted: 0,
        railsOn: false,
      });
    expect(spend(open)).toBeUndefined();
    expect(spend({ ...open, revokedAt: now })).toBe("beta.invite_revoked");
    expect(spend({ ...open, expiresAt: now - 1 })).toBe("beta.invite_expired");
    expect(spend(open, "waitlist")).toBe("beta.market_closed_to_testers");
    expect(
      acceptRefusal({
        railsOn: false,
        world: world("internal"),
        invite: open,
        market: "au",
        accepted: 0,
      })
    ).toBe("beta.market_not_beta");
  });
});
