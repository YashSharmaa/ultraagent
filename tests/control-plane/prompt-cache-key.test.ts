/**
 * The prompt's cache key follows everything the prompt is made of. `root.md` fills
 * `{{product.name}}`, so a renamed product is a new prompt and must not share the old key
 * (the audit of 2026-11-18, seams-5).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { artifactDigest } from "@core/control-plane/registry/digest";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import { parseSeedFile } from "@core/control-plane/registry/seed";
import {
  buildSnapshot,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";

async function keyWithName(name: string) {
  vi.resetModules();
  vi.doMock("@config/control-plane", () => ({
    default: { ...controlPlane, product: { ...controlPlane.product, name } },
  }));
  const { promptCacheKey } =
    await import("@agent/lib/messaging/prompt-version");
  return promptCacheKey;
}

afterEach(() => {
  vi.doUnmock("@config/control-plane");
  vi.resetModules();
});

describe("the prompt's cache key", () => {
  it("changes with the product's name", async () => {
    const shipped = await keyWithName(controlPlane.product.name);
    const renamed = await keyWithName(`${controlPlane.product.name} Two`);
    expect(renamed).not.toBe(shipped);
  });

  it("stays the same for the same prompt", async () => {
    const name = controlPlane.product.name;
    await expect(keyWithName(name)).resolves.toBe(await keyWithName(name));
  });
});

describe("the prompt's cache key from the registry's view (batch 0, PRG10)", () => {
  const front = {
    id: "instruction/role",
    kind: "instruction",
    version: 1,
    class: "behaviour",
    owner: { code: "agent/instructions/20-role.ts", person: "founders" },
    budgetTokens: 50,
  };
  const parsed = parseSeedFile(
    `---\n${JSON.stringify(front)}\n---\nBe brief.\n`
  );
  if (!parsed.ok) throw new Error(parsed.issues.join(" "));
  const seed = parsed.seed;
  const words = { body: "Be brief and warm.", slots: {}, promise: [] };
  const rows = {
    versions: [
      {
        artifactId: seed.id,
        version: 2,
        class: "behaviour" as const,
        proposedBy: "yash",
        reason: "warmer",
        createdAt: 1,
        seedVersion: seed.version,
        seedDigest: seed.digest,
        ...words,
        digest: artifactDigest(words),
      },
    ],
    approvals: [
      {
        artifactId: seed.id,
        version: 2,
        approvedBy: "dhruv",
        solo: false,
        reason: "ok",
        at: 2,
      },
    ],
    active: [
      {
        artifactId: seed.id,
        scope: "all",
        mode: "version" as const,
        version: 2,
        killed: false,
        updatedBy: "dhruv",
        reason: "go",
        updatedAt: 3,
      },
    ],
  };

  it("is the deployed key, byte for byte, while every artifact is at its seed", async () => {
    const { promptCacheKey, promptCacheKeyFor } =
      await import("@agent/lib/messaging/prompt-version");
    expect(promptCacheKeyFor(undefined)).toBe(promptCacheKey);
    expect(promptCacheKeyFor(seedSnapshot([seed]).view())).toBe(promptCacheKey);
  });

  it("starts a key of its own once an instruction's version serves", async () => {
    const { promptCacheKey, promptCacheKeyFor } =
      await import("@agent/lib/messaging/prompt-version");
    const view = buildSnapshot({
      seeds: [seed],
      rows,
      kills: registryKillsOf(undefined),
    }).view();
    expect(view.artifact(seed.id).status).toBe("active");
    const swapped = promptCacheKeyFor(view);
    expect(swapped).not.toBe(promptCacheKey);
    expect(swapped.startsWith(`${controlPlane.cell.id}-`)).toBe(true);
  });
});
