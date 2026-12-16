import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/control-plane", () => ({
  listControlPlaneOverrides: () => Promise.resolve([]),
  insertControlPlaneDecisions: () => Promise.resolve(),
}));

/** Anything that could hand over a vendor's code: a definition, or a list of them. */
const adapterDefinition = z.looseObject({
  id: z.string(),
  port: z.string(),
  handling: z.looseObject({}),
});
const handsOverAnAdapter = z.union([
  adapterDefinition,
  z
    .array(z.unknown())
    .refine((items) =>
      items.some((item) => adapterDefinition.safeParse(item).success)
    ),
  z
    .record(z.string(), z.unknown())
    .refine((entries) =>
      Object.values(entries).some(
        (item) => adapterDefinition.safeParse(item).success
      )
    ),
]);

describe("what the composition root lets the agent have", () => {
  it.each([
    ["stack", () => import("@compose/stack")],
    ["door", () => import("@compose/door")],
    ["production", () => import("@compose/production")],
  ])("%s exports no adapter value", async (_name, load) => {
    const surface = Object.entries(await load());
    expect(surface.length).toBeGreaterThan(0);
    for (const [name, value] of surface) {
      expect(
        `${name}: ${String(handsOverAnAdapter.safeParse(value).success)}`
      ).toBe(`${name}: false`);
    }
  });

  it("would notice one", async () => {
    const { adapterRegistry } = await import("@compose/registry");
    expect(handsOverAnAdapter.safeParse(adapterRegistry).success).toBe(true);
  });

  it("hands out no raw channel adapter from a composition", async () => {
    const { productionComposition } = await import("@compose/production");
    expect(Object.keys(productionComposition)).not.toContain("channelAdapter");
    expect(Object.keys(productionComposition)).toContain("openDoor");
  });
});
