/**
 * The three helper jobs on hosted models (round l12, rulings L1, L3 and L4; decision LL1): every
 * stack runs the guard, memory search and the page reader on OpenAI, with nothing of this machine
 * behind them. Since v0.33.18 a test lane's own server does too (LHG2, LHG3): it screens with the
 * hosted guard through its relay, and only a deployment that chooses the switch goes back to the
 * local hosts (LL2, now unused by any lane).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  localHelperOverrides,
  localHelperPorts,
  overridesWithLocalHelpers,
} from "@config/stacks";
import { chainCandidates } from "@core/control-plane/decide";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import { ownGuardEnv } from "../../scripts/lib/own-guard.ts";

const declarations = adapterRegistry.map((definition) => definition.handling);
const helperPorts = ["content-screen", "memory-search", "ocr"] as const;
const hosted = {
  "content-screen": ["openai-guard"],
  "memory-search": ["openai-openrouter-memory"],
  ocr: ["openai-ocr"],
};

function effective(overrides: string | undefined) {
  return buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [parseEnvOverrides(overrides)],
  });
}

describe("the helper jobs run on hosted models by default (LL1)", () => {
  it("leaves the environment's overrides as they are without the switch", () => {
    expect(overridesWithLocalHelpers(undefined, undefined)).toBeUndefined();
    expect(overridesWithLocalHelpers('{"a":1}', "")).toBe('{"a":1}');
    expect(overridesWithLocalHelpers('{"a":1}', "0")).toBe('{"a":1}');
  });

  it("lists the hosted adapter alone on every stack, with nothing of this machine behind it", () => {
    for (const [id, stack] of Object.entries(controlPlane.stacks)) {
      for (const port of helperPorts) {
        expect({ id, port, chain: stack[port] }).toEqual({
          id,
          port,
          chain: hosted[port],
        });
      }
    }
  });

  it("registers the local adapters still, and the Jev guard, which no stack lists (L4, LJ3)", () => {
    const ids = adapterRegistry.map(
      (definition) => definition.handling.adapterId
    );
    for (const id of [
      "qwen3guard-local",
      "local-llama-memory",
      "local-llama-ocr",
      "typesafe-jev",
      ...Object.values(hosted).flat(),
    ]) {
      expect(ids).toContain(id);
    }
    const listed = Object.values(controlPlane.stacks).flatMap((stack) =>
      helperPorts.flatMap((port) => stack[port])
    );
    expect(listed).not.toContain("typesafe-jev");
  });

  it("resolves the founders' markets at internal to the hosted chains", () => {
    const plane = effective(undefined).plane;
    for (const market of ["in", "au", "us"]) {
      for (const port of helperPorts) {
        expect(
          chainCandidates(plane, market, port).map((entry) => entry.adapter)
        ).toEqual(hosted[port]);
      }
    }
  });
});

describe("a test lane's own server has the hosted helpers as shipped (LHG2, LHG3)", () => {
  // What a lane's server reads: its own overrides, with no local switch under them.
  const laneOwn = JSON.stringify({ "markets.us.status": "internal" });

  it("names no local adapter on any stack, under the lane's own overrides", async () => {
    const relayed = await ownGuardEnv({
      OPENAI_API_KEY: "e2e-hosted-helpers-key-not-real",
    });
    const real = await ownGuardEnv({}, { vendor: "real" });
    for (const lane of [relayed, real]) {
      expect(lane).not.toHaveProperty("LOCAL_HELPER_MODELS");
      expect(lane).not.toHaveProperty("LOCAL_GUARD_URL");
    }
    const read = overridesWithLocalHelpers(laneOwn, undefined);
    expect(read).toBe(laneOwn);
    const built = effective(read);
    expect(built.rejected).toEqual([]);
    for (const [id, stack] of Object.entries(built.plane.stacks)) {
      for (const port of helperPorts) {
        expect({ id, port, chain: stack[port] }).toEqual({
          id,
          port,
          chain: hosted[port],
        });
      }
    }
    for (const market of ["dev", "in", "au", "us"]) {
      expect(
        chainCandidates(built.plane, market, "content-screen").map(
          (entry) => entry.adapter
        )
      ).toEqual(["openai-guard"]);
    }
  });
});

describe("the switch back still puts the local hosts on every stack, for a deployment that chooses it (LL2)", () => {
  it("names the local adapters under the environment's own overrides", () => {
    const read = overridesWithLocalHelpers(
      JSON.stringify({ "markets.us.status": "internal" }),
      "1"
    );
    expect(JSON.parse(read ?? "{}")).toEqual({
      ...localHelperOverrides(),
      "markets.us.status": "internal",
    });
    const built = effective(read);
    expect(built.rejected).toEqual([]);
    for (const [id, stack] of Object.entries(built.plane.stacks)) {
      for (const port of helperPorts) {
        expect({ id, port, chain: stack[port] }).toEqual({
          id,
          port,
          chain: localHelperPorts[port],
        });
      }
    }
  });
});

describe("the switch never hides an unreadable or stronger override", () => {
  it("hands an unreadable value on as it came, so it is still refused", () => {
    expect(overridesWithLocalHelpers("{not json", "1")).toBe("{not json");
    expect(overridesWithLocalHelpers("[1]", "1")).toBe("[1]");
    expect(
      effective(overridesWithLocalHelpers("{not json", "1")).rejected
    ).not.toEqual([]);
  });

  it("lets an entry the environment names itself win over the switch", () => {
    const read = overridesWithLocalHelpers(
      JSON.stringify({ "stacks.openai-direct.content-screen": [] }),
      "1"
    );
    expect(
      effective(read).plane.stacks["openai-direct"]?.["content-screen"]
    ).toEqual([]);
  });
});
