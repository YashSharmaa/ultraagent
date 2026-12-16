/**
 * Who gets handed the browser, for which reason, against the real config (plan 3.15): the US
 * for every reason, with the agent carrying on; India for a check or details only, and never
 * a keep-me-signed-in; Japan and markets that say nothing, off; and a site held back to a link
 * gets the link in every market, whatever the reason.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { handoffAllowed } from "@core/browser/handoff";
import { handoffReasons } from "@core/ports/browser-live";

const now = Date.parse("2026-11-10T12:00:00Z");
const world = { plane: controlPlane, now, signoffs: [] };
const site = "https://shop.example.com/checkout";

describe("the market matrix", () => {
  it("hands the US every reason, and the agent may carry on after a login", () => {
    for (const reason of handoffReasons) {
      expect(handoffAllowed(world, "us", site, reason).kind).toBe("live");
    }
    expect(handoffAllowed(world, "us", site, "login")).toMatchObject({
      kind: "live",
      agentContinues: true,
    });
  });

  it("hands India a check or details only, and never offers to keep a sign-in", () => {
    const verdicts = Object.fromEntries(
      handoffReasons.map((reason) => [
        reason,
        handoffAllowed(world, "in", site, reason),
      ])
    );
    expect(verdicts).toEqual({
      captcha: { kind: "live", agentContinues: true, keepSignedIn: false },
      details: { kind: "live", agentContinues: true, keepSignedIn: false },
      two_factor: { kind: "off", code: "toggle.live_view_purpose_off" },
      three_ds: { kind: "off", code: "toggle.live_view_purpose_off" },
      login: { kind: "off", code: "toggle.live_view_purpose_off" },
      person_asked: { kind: "off", code: "toggle.live_view_purpose_off" },
    });
  });

  it("is off in Japan, in a market that says nothing, and in one that does not exist", () => {
    const kinds = ["jp", "gb", "nowhere"].flatMap((id) =>
      handoffReasons.map(
        (reason) => handoffAllowed(world, id, site, reason).kind
      )
    );
    expect(new Set(kinds)).toEqual(new Set(["off"]));
  });

  it("gives a site held back to a link the link, in every market and for every reason", () => {
    for (const id of ["us", "in", "jp"]) {
      for (const reason of handoffReasons) {
        expect(
          handoffAllowed(world, id, "https://www.resy.com/cities/ny", reason)
        ).toEqual({ kind: "link", code: "site.deep_link_only" });
      }
    }
  });
});
