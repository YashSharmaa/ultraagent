/**
 * Co-browsing against the real config, past what `handoff-policy.test.ts` covers (decisions CB1
 * and CB2): an open handoff ends when the live view is switched off in its market or for its
 * reason, or when its site is stopped since; and a kept sign-in is never offered where the agent
 * may not carry on signed in, India above all, even with a layer that turns keeping one on.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { handoffAllowed, handoffWithdrawn } from "@core/browser/handoff";
import type { ControlPlane } from "@core/control-plane/types";

const now = Date.parse("2026-11-10T12:00:00Z");
const site = "https://shop.example.com/checkout";

/** The real config with one market's block changed, as a layer above the file would. */
function withMarket(
  id: string,
  change: (
    market: ControlPlane["markets"][string]
  ) => ControlPlane["markets"][string]
): ControlPlane {
  const market = controlPlane.markets[id];
  if (!market) throw new Error(`no market ${id}`);
  return {
    ...controlPlane,
    markets: { ...controlPlane.markets, [id]: change(market) },
  };
}

function keepingSignIns(id: string) {
  return withMarket(id, (market) => ({
    ...market,
    browser: {
      ...market.browser,
      liveView: {
        purposes: {
          captcha: true,
          two_factor: false,
          three_ds: false,
          login: false,
          details: true,
          person_asked: false,
          ...market.browser?.liveView?.purposes,
        },
        agentContinuesSignedIn:
          market.browser?.liveView?.agentContinuesSignedIn ?? false,
        linkMinutes: 10,
        sessionMinutes: 15,
        watchMode: false,
        keepSignedIn: true,
      },
    },
  }));
}

describe("keep me signed in", () => {
  it("is offered in the US once its block keeps sign-ins", () => {
    const plane = keepingSignIns("us");
    expect(handoffAllowed({ plane, now }, "us", site, "captcha")).toMatchObject(
      { kind: "live", keepSignedIn: true }
    );
    expect(handoffAllowed({ plane, now }, "us", site, "login")).toMatchObject({
      kind: "live",
      keepSignedIn: true,
    });
  });

  it("is never offered in India, even with a layer that turns keeping sign-ins on", () => {
    const plane = keepingSignIns("in");
    expect(plane.markets.in?.browser?.liveView?.keepSignedIn).toBe(true);
    for (const reason of ["captcha", "details"] as const) {
      expect(handoffAllowed({ plane, now }, "in", site, reason)).toEqual({
        kind: "live",
        agentContinues: true,
        keepSignedIn: false,
      });
    }
  });
});

describe("an open handoff, withdrawn", () => {
  it("goes on while the market and the site still allow it", () => {
    const world = { plane: controlPlane, now };
    expect(
      handoffWithdrawn(world, "us", "shop.example.com", "login")
    ).toBeUndefined();
    expect(handoffWithdrawn(world, "us", undefined, "captcha")).toBeUndefined();
  });

  it("ends when the live view is switched off in its market, with or without a site", () => {
    const plane = withMarket("us", (market) => ({
      ...market,
      features: { ...market.features, liveView: false },
    }));
    expect(
      handoffWithdrawn({ plane, now }, "us", "shop.example.com", "captcha")
    ).toBe("toggle.live_view_off");
    expect(handoffWithdrawn({ plane, now }, "us", undefined, "captcha")).toBe(
      "toggle.live_view_off"
    );
  });

  it("ends when its reason is switched off, and in a market that is gone", () => {
    const plane = withMarket("us", (market) => ({
      ...market,
      browser: {
        ...market.browser,
        liveView: {
          purposes: {
            captcha: true,
            two_factor: true,
            three_ds: true,
            login: false,
            details: true,
            person_asked: true,
          },
          agentContinuesSignedIn: true,
          keepSignedIn: false,
          linkMinutes: 10,
          sessionMinutes: 15,
          watchMode: false,
        },
      },
    }));
    expect(
      handoffWithdrawn({ plane, now }, "us", "shop.example.com", "login")
    ).toBe("toggle.live_view_purpose_off");
    expect(
      handoffWithdrawn({ plane, now }, "nowhere", "shop.example.com", "login")
    ).toBe("market.unknown");
  });

  it("ends when its site is stopped after it was offered", () => {
    const plane: ControlPlane = {
      ...controlPlane,
      browser: {
        ...controlPlane.browser,
        stops: [
          ...controlPlane.browser.stops,
          {
            domain: "shop.example.com",
            policy: "blocked",
            reason: "legal_notice",
            at: "2026-11-10T11:59:00.000Z",
          },
        ],
      },
    };
    expect(
      handoffWithdrawn({ plane, now }, "us", "shop.example.com", "captcha")
    ).toMatch(/^site\./u);
  });
});
