import { describe, expect, it } from "vitest";
import { appPolicyFor } from "@compose/gated-ports/apps";
import { appCatalogue } from "@config/settings";

describe("the apps port's policy by market status (CMB1a)", () => {
  it("runs without the proof only at internal, and needs it everywhere else", () => {
    expect(appPolicyFor("internal").retention).toBe("founders-test");
    for (const status of ["beta", "live", "waitlist", "off", "", undefined]) {
      expect(appPolicyFor(status).retention).toBe("proof-required");
    }
  });

  it("keeps the hooks off and carries the settings' proof timings", () => {
    expect(appPolicyFor("internal").injectionCheckOnResults).toBe(false);
    expect(appPolicyFor("live").proof).toEqual(appCatalogue.proof);
  });

  it("never lists a Google app among the offered or the founders' own", () => {
    const named = [
      ...appCatalogue.offered,
      ...appCatalogue.offeredAtInternal,
      ...Object.keys(appCatalogue.ownAppsAtInternal),
    ];
    expect(
      named.filter((app) => app.startsWith("google") || app === "gmail")
    ).toEqual([]);
    expect(appCatalogue.never).toEqual(
      expect.arrayContaining(["gmail", "googlesuper"])
    );
  });
});
