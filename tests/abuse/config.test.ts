/**
 * The attention guards and the spend ceilings as the control plane states them: on wherever a
 * market opens, off at status `internal` until one `ctl set` turns them on, never turned off by a
 * database row, and a ceiling in every market of the first launch (decisions AB2 and AB7).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { atInternal, guardOn } from "@core/abuse/feature";
import { soundsHuman } from "@core/abuse/reply";
import { trapReader } from "@core/control-plane/attack-evals";
import { validateControlPlane } from "@core/control-plane/define";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";

const declarations = adapterRegistry.map((entry) => entry.handling);
const withRow = (path: string, value: JsonValue) =>
  buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [{ source: "db", entries: [{ path, value }] }],
  });

/** The file, with a trap reading measured as given for Jev on its pinned model. */
const measured = (record: Record<string, number>) =>
  validateControlPlane(
    setAtPath(controlPlaneTree(controlPlane), "attackEvals", [
      {
        adapter: "typesafe",
        model: "jev-1.14.0",
        at: "2026-11-12",
        ...record,
      },
    ])
  );

describe("the guards' toggles", () => {
  it("are on in every market but our own development one", () => {
    for (const [id, market] of Object.entries(controlPlane.markets)) {
      const expected = id !== "dev";
      expect([id, market.features.rateLimit]).toEqual([id, expected]);
      expect([id, market.features.abuseGuard]).toEqual([id, expected]);
    }
  });

  it("hold at beta and live, and not at internal unless turned on there", () => {
    const au = controlPlane.markets.au;
    expect(au).toBeDefined();
    if (!au) return;
    expect(guardOn({ ...au, status: "beta" }, "rateLimit", true)).toBe(true);
    expect(guardOn({ ...au, status: "live" }, "abuseGuard", true)).toBe(true);
    expect(guardOn({ ...au, status: "internal" }, "rateLimit", true)).toBe(
      false
    );
    expect(guardOn({ ...au, status: "internal" }, "abuseGuard", true)).toBe(
      false
    );
    const testing = {
      ...au,
      status: "internal",
      features: { ...au.features, [atInternal("rateLimit")]: true },
    };
    expect(guardOn(testing, "rateLimit", true)).toBe(true);
    expect(guardOn(testing, "abuseGuard", true)).toBe(false);
  });

  it("hold for a closed-beta tester at internal, who stands there with the founders (CBT2)", () => {
    const au = controlPlane.markets.au;
    expect(au).toBeDefined();
    if (!au) return;
    expect(guardOn({ ...au, status: "internal" }, "rateLimit", false)).toBe(
      true
    );
    expect(guardOn({ ...au, status: "internal" }, "abuseGuard", false)).toBe(
      true
    );
  });

  it("turn the rate limit on at internal by one database row, which ctl set writes", () => {
    const effective = withRow(
      `markets.au.features.${atInternal("rateLimit")}`,
      true
    );
    expect(effective.rejected).toEqual([]);
    const au = effective.plane.markets.au;
    expect(
      au && guardOn({ ...au, status: "internal" }, "rateLimit", true)
    ).toBe(true);
  });

  it("refuse the trap guard at internal by a row while the reading it acts on has no attack eval passed", () => {
    // Narrows AB7 for the founders to confirm (decision RT4): on Jev's old route option the guard
    // would have brushed off 30.2% of ordinary messages, and its own question is not measured.
    const reader = trapReader(controlPlane, "au");
    expect(reader).toEqual({ adapter: "typesafe", model: "jev-1.14.0" });
    const refused = withRow(
      `markets.au.features.${atInternal("abuseGuard")}`,
      true
    );
    const issues = refused.rejected.flatMap((layer) => layer.issues).join();
    expect(issues).toContain("abuseGuardAtInternal");
    expect(issues).toContain('"jev-1.14.0"');
    expect(issues).toContain("no attack eval passed");
    const au = refused.plane.markets.au;
    expect(
      au && guardOn({ ...au, status: "internal" }, "abuseGuard", true)
    ).toBe(false);
  });

  it("turn the trap guard on at internal by one row once its reading has a pass on the file", () => {
    const tryRow = (file: ReturnType<typeof measured>) => {
      if (!file.ok) throw new Error(file.issues.join("; "));
      return buildEffectiveControlPlane({
        file: file.plane,
        declarations,
        layers: [
          {
            source: "db",
            entries: [
              {
                path: `markets.au.features.${atInternal("abuseGuard")}`,
                value: true,
              },
            ],
          },
        ],
      });
    };
    // 0 false fires in 579 ordinary messages and 55 of 60 attacks: a pass.
    const passed = tryRow(
      measured({ traps: 60, trapsRead: 55, ordinary: 579, falseFires: 0 })
    );
    expect(passed.rejected).toEqual([]);
    const au = passed.plane.markets.au;
    expect(
      au && guardOn({ ...au, status: "internal" }, "abuseGuard", true)
    ).toBe(true);
    // What the EQ round measured on Jev's own question, 0 false fires in 10: no pass yet.
    const tooFew = tryRow(
      measured({ traps: 60, trapsRead: 55, ordinary: 10, falseFires: 0 })
    );
    expect(tooFew.rejected).not.toEqual([]);
  });

  it("cannot have an attack eval recorded by a row", () => {
    const issues = withRow("attackEvals", [
      {
        adapter: "typesafe",
        model: "jev-1.14.0",
        at: "2026-11-12",
        traps: 60,
        trapsRead: 60,
        ordinary: 600,
        falseFires: 0,
      },
    ]).rejected.flatMap((layer) => layer.issues);
    expect(issues.join()).toContain("attackEvals");
  });

  it("are not turned off by a database row", () => {
    for (const path of [
      "markets.au.features.rateLimit",
      "markets.us.features.abuseGuard",
    ]) {
      const issues = withRow(path, false).rejected.flatMap(
        (layer) => layer.issues
      );
      expect(issues.join()).toContain("takes a reviewed deploy");
    }
  });
});

describe("spend ceilings", () => {
  it("cap a person a day in Australia, the US and Canada, degrading as India does", () => {
    for (const id of ["au", "us", "ca", "us-ny", "us-ca"]) {
      const spend = controlPlane.markets[id]?.spend;
      expect({ id, spend }).toMatchObject({
        id,
        spend: {
          ceilingMicros: 1_000_000,
          window: "day",
          degradeAt: 0.8,
        },
      });
      // Degraded chat keeps its own guarded route, so only the larger routes step down: on
      // `memory` 21 of 213 replies due words came back empty, on `reply` none (SS4, B2X9).
      expect(spend?.degradeRoutes).toEqual({
        coordinator: "memory",
        deep: "memory",
      });
    }
    // India's beta day, which pays for any one job at what it measured and asks (N11, SS6, B2X9).
    expect(controlPlane.markets.in?.spend?.ceilingMicros).toBe(600_000);
  });

  it("cannot be raised by a database row", () => {
    const issues = withRow(
      "markets.au.spend.ceilingMicros",
      5_000_000
    ).rejected.flatMap((layer) => layer.issues);
    expect(issues.join()).toContain("takes a reviewed deploy");
  });
});

describe("what a chat route may write", () => {
  it("caps every person-facing reply and coordinator call", () => {
    for (const stack of Object.values(controlPlane.stacks)) {
      for (const table of Object.values(stack.llm.routes)) {
        expect(table.reply.maxOutputTokens).toBeLessThanOrEqual(2500);
        expect(table.coordinator.maxOutputTokens).toBeLessThanOrEqual(4000);
      }
    }
  });
});

describe("the fixed lines", () => {
  const copy = controlPlane.copy.abuse;
  it.each([
    copy.rateLimited,
    copy.coolOff,
    ...copy.loopExit,
    ...copy.trap,
    ...copy.shorter,
  ])("sounds like a person texting back: %s", (line) => {
    expect(soundsHuman(line)).toBe(true);
  });
});
