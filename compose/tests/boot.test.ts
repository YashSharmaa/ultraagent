import { describe, expect, it } from "vitest";
import { ControlPlaneBootError, checkControlPlaneAtBoot } from "@compose/boot";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { adapterRegistry } from "@compose/registry";
import { readEverySignoff } from "@tests/helpers/compliance";

const now = Date.parse("2026-11-10T12:00:00Z");

function composition(
  env: Readonly<Record<string, string>> = {},
  readSignoffs?: typeof readEverySignoff
) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => env[name],
    readSignoffs,
    production: true,
    now: () => now,
  });
}

describe("the boot check", () => {
  it("lets a server start while no market serves the public and adapters are unset", async () => {
    const lines: string[] = [];
    const diagnosis = await checkControlPlaneAtBoot(composition(), (line) =>
      lines.push(line)
    );
    expect(diagnosis.ok).toBe(true);
    expect(lines).toEqual([]);
  });

  it("stops a server when a live market cannot be served", async () => {
    const lines: string[] = [];
    const error = await checkControlPlaneAtBoot(
      composition(
        { CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}' },
        readEverySignoff
      ),
      (line) => lines.push(line)
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ControlPlaneBootError);
    expect(String(error)).toContain('cannot resolve required port "llm"');
    expect(lines.join("\n")).toContain("market.required_port_empty");
  });

  // A date passing must not take every other market down with it, and the gate holds this one.
  it("reports a market set above what its obligations allow, and does not stop for it", async () => {
    const lines: string[] = [];
    const diagnosis = await checkControlPlaneAtBoot(
      composition({ CONTROL_PLANE_OVERRIDES: '{"markets.us.status":"live"}' }),
      (line) => lines.push(line)
    );
    expect(diagnosis.ok).toBe(false);
    expect(lines.join("\n")).toContain("compliance.unmet_in_force");
    expect(
      diagnosis.markets.find((market) => market.market === "us")
    ).toMatchObject({ served: false, status: "waitlist" });
  });

  it("stops the server on an emergency override it cannot read", async () => {
    await expect(
      checkControlPlaneAtBoot(
        composition({ CONTROL_PLANE_OVERRIDES: "{broken" }),
        () => undefined
      )
    ).rejects.toThrow("control plane is unavailable");
  });

  it("stops the server when it cannot read the stored kill switches", async () => {
    const down = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: true,
      now: () => now,
      readDbOverrides: () => Promise.reject(new Error("connection refused")),
    });
    await expect(
      checkControlPlaneAtBoot(down, () => undefined)
    ).rejects.toThrow("control plane is unavailable");
  });

  it("stops the server on a stored row it cannot apply, and names the row", async () => {
    const lines: string[] = [];
    const stale = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: true,
      now: () => now,
      readDbOverrides: () =>
        Promise.resolve([
          { path: "adapters.kernel.enabled", value: false },
          { path: "rules.renamed-by-a-deploy.enabled", value: false },
        ]),
    });
    await expect(
      checkControlPlaneAtBoot(stale, (line) => lines.push(line))
    ).rejects.toThrow("cannot be served");
    expect(lines.join("\n")).toContain("rules.renamed-by-a-deploy.enabled");
  });

  it("stops a deployment missing something no config can state", async () => {
    await expect(
      checkControlPlaneAtBoot(composition({}), () => undefined, [
        "SUBJECT_HASH_KEY is not set.",
      ])
    ).rejects.toThrow("SUBJECT_HASH_KEY");
  });
});
