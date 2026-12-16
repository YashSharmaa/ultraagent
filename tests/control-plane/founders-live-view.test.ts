/**
 * The founders' live view against the real config (their rulings N6 and N7 of 2026-11-09, FD1
 * extended, decisions SW1 and SW2): at `internal` the browser is handed over for every reason, they
 * can watch it work and take it over, and their logged-in errands carry on signed in, in India and
 * Australia too, while keeping a sign-in for a later job stays off where the market's own block has
 * the agent not carry on signed in. At beta nothing of it changes, and a row that narrows any of it
 * at `internal` keeps it narrowed.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { handoffAllowed } from "@core/browser/handoff";
import { browserPurposeRefusal } from "@core/browser/live-policy";
import { accountAutomationRefusal } from "@core/compliance/blocks";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { everySignoff } from "@tests/helpers/compliance";

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);
const site = "https://shop.example.com/account";

/** The file with these markets at these statuses, as a deploy would set them. */
function fileAt(statuses: Readonly<Record<string, "internal" | "beta">>) {
  const markets = { ...controlPlane.markets };
  for (const [id, status] of Object.entries(statuses)) {
    const found = markets[id];
    if (!found) throw new Error(`no market ${id}`);
    markets[id] = { ...found, status };
  }
  return { ...controlPlane, markets };
}

function planeWith(
  entries: Readonly<Record<string, JsonValue>>,
  source: "db" | "env" = "db",
  file: ControlPlane = controlPlane
) {
  const effective = buildEffectiveControlPlane({
    file,
    declarations,
    layers: [
      {
        source,
        entries: Object.entries(entries).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return effective.plane;
}

const internalFile = fileAt({ us: "internal", in: "internal", au: "internal" });
const founders = planeWith({}, "db", internalFile);
const atBeta = planeWith(
  {},
  "db",
  fileAt({ us: "beta", in: "beta", au: "beta" })
);

function market(plane: ControlPlane, id: string) {
  const found = plane.markets[id];
  if (!found) throw new Error(`no market ${id}`);
  return found;
}

function watchRefusal(plane: ControlPlane, id: string) {
  return browserPurposeRefusal({ plane, now }, id, market(plane, id), {
    kind: "watch",
  })?.code;
}

describe("the founders' live view at internal (N6, N7)", () => {
  it.each(["in", "au", "us"])(
    "hands over for every reason and lets them watch in %s",
    (id) => {
      const live = market(founders, id).browser?.liveView;
      expect(live?.watchMode).toBe(true);
      expect(Object.values(live?.purposes ?? {})).toEqual(
        Array.from({ length: 6 }, () => true)
      );
      expect(live?.agentContinuesSignedIn).toBe(true);
      expect(watchRefusal(founders, id)).toBeUndefined();
      expect(
        handoffAllowed({ plane: founders, now }, id, site, "person_asked")
      ).toMatchObject({ kind: "live" });
    }
  );

  it.each(["in", "au"])(
    "carries their logged-in errands on signed in, and keeps no sign-in, in %s",
    (id) => {
      expect(
        handoffAllowed({ plane: founders, now }, id, site, "login")
      ).toEqual({ kind: "live", agentContinues: true, keepSignedIn: false });
      expect(market(founders, id).browser?.liveView?.keepSignedIn).toBe(false);
      expect(
        accountAutomationRefusal(
          { plane: founders, now, signoffs: [] },
          id,
          market(founders, id)
        )
      ).toBeUndefined();
    }
  );

  it("never keeps a sign-in in India, even when a deploy's layer turns keeping one on", () => {
    // A row may not loosen it at all; the environment is a deploy, and may.
    const plane = planeWith(
      { "markets.in.browser.liveView.keepSignedIn": true },
      "env",
      internalFile
    );
    expect(market(plane, "in").browser?.liveView?.keepSignedIn).toBe(false);
    expect(handoffAllowed({ plane, now }, "in", site, "login")).toMatchObject({
      keepSignedIn: false,
    });
  });

  it("keeps a part a row narrowed at internal narrowed", () => {
    const plane = planeWith(
      {
        "markets.in.browser.liveView.watchMode": false,
        "markets.au.browser.liveView.purposes.person_asked": false,
        "markets.au.features.loggedInErrands": false,
      },
      "db",
      internalFile
    );
    expect(watchRefusal(plane, "in")).toBe("toggle.watch_mode_off");
    expect(watchRefusal(plane, "au")).toBeUndefined();
    expect(
      handoffAllowed({ plane, now }, "au", site, "person_asked")
    ).toMatchObject({ kind: "off" });
    expect(
      accountAutomationRefusal(
        { plane, now, signoffs: [] },
        "au",
        market(plane, "au")
      )?.code
    ).toBe("toggle.account_automation_off");
  });
});

describe("the same markets at beta", () => {
  it.each(["in", "au", "us"])("has no watch mode in %s", (id) => {
    expect(watchRefusal(atBeta, id)).toBe("toggle.watch_mode_off");
  });

  it.each(["in", "au"])(
    "hands over for a check and their details only, and nothing signed in, in %s",
    (id) => {
      expect(
        handoffAllowed({ plane: atBeta, now }, id, site, "person_asked")
      ).toMatchObject({ kind: "off" });
      expect(
        handoffAllowed({ plane: atBeta, now }, id, site, "login")
      ).toMatchObject({ kind: "off" });
      expect(
        accountAutomationRefusal(
          { plane: atBeta, now, signoffs: everySignoff },
          id,
          market(atBeta, id)
        )
      ).toBeDefined();
    }
  );

  it("never opens logged-in errands at beta, even with the feature turned on", () => {
    const plane = planeWith(
      { "markets.au.features.loggedInErrands": true },
      "env",
      fileAt({ au: "beta" })
    );
    expect(
      accountAutomationRefusal(
        { plane, now, signoffs: [] },
        "au",
        market(plane, "au")
      )?.code
    ).toBe("toggle.account_automation_off");
  });
});
