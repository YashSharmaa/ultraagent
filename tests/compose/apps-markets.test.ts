/**
 * Where the apps catalogue is offered, against the real config and declarations (the apps round's
 * landing, CML9): on for the founders at `internal` in every market when the connection service's
 * key is set, off by default everywhere else, and, with the key missing, served by nothing, with
 * the missing name said, never its value.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";

const now = Date.parse("2026-11-22T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);
const markets = ["us", "ca", "in", "au"] as const;
/** A key built at run time, never a literal. */
const madeUpKey = ["test", "composio", "x".repeat(16)].join("_");

function worldOf(
  plane: ControlPlane,
  env: Readonly<Record<string, string>>
): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: true,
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

const founders = planeWith(
  Object.fromEntries(
    markets.map((market) => [`markets.${market}.status`, "internal"])
  )
);
const atBeta = planeWith(
  Object.fromEntries(
    markets.map((market) => [`markets.${market}.status`, "beta"])
  )
);

function appDo(
  plane: ControlPlane,
  market: string,
  env: Readonly<Record<string, string>>
) {
  return decide(worldOf(plane, env), {
    market,
    tool: "app-do",
    effectClass: "irreversible",
    port: "apps",
    features: ["appCatalogue"],
    internalSubject: true,
    betaAllowlisted: true,
  });
}

describe("the apps catalogue by market status (CMB1a, CMB5)", () => {
  it.each(markets)(
    "reaches the connection service at internal in %s with its key",
    (market) => {
      const { chain } = resolveChain(
        worldOf(founders, { COMPOSIO_API_KEY: madeUpKey }),
        market,
        "apps",
        { internalSubject: true, features: ["appCatalogue"] }
      );
      expect(chain.map((entry) => entry.adapter)).toEqual(["composio"]);
      const codes = appDo(founders, market, {
        COMPOSIO_API_KEY: madeUpKey,
      }).reasons.map(({ code }) => code);
      expect(codes).not.toContain("toggle.feature_off");
    }
  );

  it.each(markets)(
    "is served by nothing at internal in %s with the key missing, and says which",
    (market) => {
      const world = worldOf(founders, {});
      const { chain, denied } = resolveChain(world, market, "apps", {
        internalSubject: true,
        features: ["appCatalogue"],
      });
      expect(chain).toEqual([]);
      const reasons = denied.flatMap(({ decision }) => decision.reasons);
      expect(reasons).toEqual([
        expect.objectContaining({
          code: "availability.missing_env",
          detail: 'Adapter "composio" is missing: COMPOSIO_API_KEY.',
        }),
      ]);
    }
  );

  it.each(markets)("is off at beta in %s, key or not", (market) => {
    const codes = appDo(atBeta, market, {
      COMPOSIO_API_KEY: madeUpKey,
    }).reasons.map(({ code }) => code);
    expect(codes).toContain("toggle.feature_off");
  });

  it.each(markets)(
    "waives the unstated storage region for the founders' testing only, never at beta, in %s (CML10)",
    (market) => {
      const asked = (plane: ControlPlane) =>
        decide(worldOf(plane, { COMPOSIO_API_KEY: madeUpKey }), {
          market,
          port: "apps",
          adapter: "composio",
          features: ["appCatalogue"],
          internalSubject: true,
          betaAllowlisted: true,
        });
      const atInternal = asked(founders);
      expect(atInternal.exceptions.map(({ id }) => id)).toEqual([
        "founders-test",
      ]);
      expect(atInternal.reasons.map(({ code }) => code)).not.toContain(
        "policy.at_rest_geo_not_allowed"
      );
      const beta = asked(atBeta);
      expect(beta.exceptions).toEqual([]);
      expect(beta.reasons.map(({ code }) => code)).toContain(
        "policy.at_rest_geo_not_allowed"
      );
    }
  );

  it("is off in every market's file features, so only the founders' overlay turns it on", () => {
    for (const [id, market] of Object.entries(controlPlane.markets)) {
      expect([id, market.features.appCatalogue]).toEqual([id, false]);
    }
  });
});
