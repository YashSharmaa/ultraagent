/**
 * The door for Gmail's push (decisions GPU3, GPU5): about the deployment, as the agent mail's is, and
 * deny by default. Closed with `mailPush` off everywhere, closed with the push's wiring missing,
 * open with both, closed for a market that serves only development in production, and on for the
 * founders at `internal` through their overlay (FD1) while off where a market opens.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { decideMailPushDoor } from "@core/control-plane/door";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";
import { pushEnv } from "@tests/helpers/pubsub-push";

const declarations = adapterRegistry.map((definition) => definition.handling);

function worldOf(
  plane: ControlPlane,
  env: Readonly<Record<string, string>>,
  production = true
): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now: Date.parse("2026-11-24T09:00:00Z"),
    production,
    signoffs: everySignoff,
    envFor: () => env,
  };
}

function planeWith(entries: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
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
  expect(effective.rejected).toEqual([]);
  return effective.plane;
}

/** What the composition root asks the adapter: whether its push is wired. */
const wired = (env: Readonly<Record<string, string>>) => () =>
  env.GMAIL_PUSH_TOPIC !== undefined &&
  env.GMAIL_PUSH_AUDIENCE !== undefined &&
  env.GMAIL_PUSH_SERVICE_ACCOUNT !== undefined;

describe("the mail push door (GPU3)", () => {
  it("is off in the file, in every market", () => {
    for (const config of Object.values(controlPlane.markets)) {
      expect(config.features.mailPush === true).toBe(false);
    }
    expect(
      decideMailPushDoor(worldOf(controlPlane, pushEnv), wired(pushEnv))
    ).toEqual({
      open: false,
      reason: "door.feature_off",
    });
  });

  it("is on for the founders at internal, and opens with the push wired", () => {
    const founders = planeWith({ "markets.us.status": "internal" });
    expect(founders.markets.us?.features.mailPush).toBe(true);
    expect(
      decideMailPushDoor(worldOf(founders, pushEnv), wired(pushEnv))
    ).toEqual({
      open: true,
      adapter: "google-mail",
    });
  });

  it("stays closed with the push's wiring missing", () => {
    const founders = planeWith({ "markets.us.status": "internal" });
    const unwired = {
      GOOGLE_OAUTH_CLIENT_ID: "c",
      GOOGLE_OAUTH_CLIENT_SECRET: "s",
    };
    expect(
      decideMailPushDoor(worldOf(founders, unwired), wired(unwired))
    ).toEqual({
      open: false,
      reason: "door.unavailable",
    });
  });

  it("stays closed where a row turned the switch off", () => {
    const off = planeWith({
      ...Object.fromEntries(
        Object.keys(controlPlane.markets).map((market) => [
          `markets.${market}.features.mailPush`,
          false,
        ])
      ),
      "markets.us.status": "internal",
    });
    expect(decideMailPushDoor(worldOf(off, pushEnv), wired(pushEnv)).open).toBe(
      false
    );
  });

  it("never opens for a development market in production", () => {
    const dev = Object.entries(controlPlane.markets).find(
      ([, config]) => config.devOnly
    );
    if (!dev) return;
    const [market, config] = dev;
    const devOnly: ControlPlane = {
      ...controlPlane,
      markets: {
        [market]: {
          ...config,
          features: { ...config.features, mailPush: true },
        },
      },
    };
    expect(
      decideMailPushDoor(worldOf(devOnly, pushEnv), wired(pushEnv))
    ).toEqual({
      open: false,
      reason: "door.feature_off",
    });
  });
});
