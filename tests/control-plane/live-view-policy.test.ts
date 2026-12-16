/**
 * The live view against the real config (plan 3.15): off by default, on only where a market's
 * block turns it on and for its reasons, and a database row can only take it away. A challenge is
 * handed to the person: nothing answers one.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { browserPurposeRefusal } from "@core/browser/live-policy";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import type { Signoff } from "@core/compliance/ladder";
import { handoffReasons } from "@core/ports/browser-live";

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

function market(plane: ControlPlane, id: string) {
  const found = plane.markets[id];
  if (!found) throw new Error(`No market ${id}.`);
  return found;
}

function refusal(
  plane: ControlPlane,
  id: string,
  purpose: Parameters<typeof browserPurposeRefusal>[3],
  signoffs: readonly Signoff[] = []
) {
  return browserPurposeRefusal(
    { plane, now, signoffs },
    id,
    market(plane, id),
    purpose
  )?.code;
}

function rowsSay(entries: Readonly<Record<string, JsonValue>>) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(entries).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
}

describe("the live view, by market", () => {
  it("is off in the defaults, and every reason is off where a market says nothing", () => {
    for (const id of ["gb", "de", "jp", "br"]) {
      const plane = controlPlane;
      if (!plane.markets[id]) continue;
      expect(market(plane, id).features.liveView).not.toBe(true);
      for (const reason of handoffReasons) {
        expect(refusal(plane, id, { kind: "live_view", reason })).toBe(
          "toggle.live_view_off"
        );
      }
    }
  });

  it("hands over for every reason in the US and Canada, and only checks and details in India and Australia", () => {
    for (const id of ["us", "ca"]) {
      for (const reason of handoffReasons) {
        expect(
          refusal(controlPlane, id, { kind: "live_view", reason })
        ).toBeUndefined();
      }
    }
    for (const id of ["in", "au"]) {
      expect(
        refusal(controlPlane, id, { kind: "live_view", reason: "captcha" })
      ).toBeUndefined();
      expect(
        refusal(controlPlane, id, { kind: "live_view", reason: "details" })
      ).toBeUndefined();
      for (const reason of [
        "login",
        "two_factor",
        "three_ds",
        "person_asked",
      ] as const) {
        expect(refusal(controlPlane, id, { kind: "live_view", reason })).toBe(
          "toggle.live_view_purpose_off"
        );
      }
    }
  });

  it("keeps no sign-in anywhere yet, and never for a site held back", () => {
    for (const id of ["us", "ca", "in", "au"]) {
      expect(
        refusal(controlPlane, id, {
          kind: "keep_signed_in",
          origin: "https://shop.example",
        })
      ).toBeDefined();
    }
  });

  it("keeps no sign-in where the agent may not carry on signed in, even with keepSignedIn on (CB2)", () => {
    const signedIn = (
      plane: ControlPlane,
      id: string,
      agentContinuesSignedIn: boolean
    ): ControlPlane => {
      const was = market(plane, id);
      const live = was.browser?.liveView;
      if (!was.browser || !live) throw new Error(`No live view in ${id}.`);
      return {
        ...plane,
        markets: {
          ...plane.markets,
          [id]: {
            ...was,
            accountAutomation: "user_approved_per_site",
            features: { ...was.features, liveView: true },
            browser: {
              ...was.browser,
              liveView: { ...live, keepSignedIn: true, agentContinuesSignedIn },
            },
          },
        },
      };
    };
    const plane = signedIn(signedIn(controlPlane, "in", false), "us", true);
    const purpose = {
      kind: "keep_signed_in",
      origin: "https://shop.example",
    } as const;
    expect(refusal(plane, "in", purpose)).toBe("toggle.keep_signed_in_off");
    expect(refusal(plane, "us", purpose)).toBeUndefined();
  });

  it("can be turned off by a row, and never turned on or widened by one", () => {
    const off = rowsSay({ "markets.us.features.liveView": false });
    expect(off.rejected).toEqual([]);
    expect(
      refusal(off.plane, "us", { kind: "live_view", reason: "captcha" })
    ).toBe("toggle.live_view_off");
    expect(
      rowsSay({ "markets.in.browser.liveView.purposes.login": true }).rejected
        .length
    ).toBeGreaterThan(0);
    for (const [path, value] of Object.entries({
      "markets.gb.features.liveView": true,
      "markets.in.browser.liveView.purposes.login": true,
      "markets.us.browser.liveView.keepSignedIn": true,
      "markets.us.browser.liveView.sessionMinutes": 15,
      "markets.in.browser.liveView.agentContinuesSignedIn": true,
    } satisfies Record<string, JsonValue>)) {
      const result = rowsSay({ [path]: value });
      const changed =
        JSON.stringify(result.plane) !== JSON.stringify(controlPlane);
      // Either refused outright, or it changed nothing (a value the file already holds).
      expect({ path, held: result.rejected.length > 0 || !changed }).toEqual({
        path,
        held: true,
      });
    }
  });
});
