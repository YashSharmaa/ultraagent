/**
 * `/ops/prompts` shows the env's registry kills exactly as production applies them (decision
 * PRG24): an unreadable `CONTROL_PLANE_OVERRIDES` holds every artifact at its seed in
 * `compose/registry-source.ts`, so the console shows every artifact killed by the env, and says
 * why, rather than showing its rows as if nothing were held. Both read the kills through
 * `registryKillsOf`, which reads an unreadable value as a kill of all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { artifactDigest } from "@core/control-plane/registry/digest";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { RegistryRows } from "@core/control-plane/registry/types";
import { promptSeeds } from "@config/prompts/seeds";

const id = "question/signs-as-them";
const seed = promptSeeds.find((entry) => entry.id === id);
if (!seed) throw new Error("The seed is missing.");
const words = {
  body: "Will the person in `person_asked` sign `draft` themselves?",
  slots: seed.slots,
  promise: seed.promise,
  question: seed.question,
};
const live: RegistryRows = {
  versions: [
    {
      artifactId: id,
      version: 2,
      class: "tunable",
      proposedBy: "yash",
      reason: "clearer",
      createdAt: 1,
      seedVersion: seed.version,
      seedDigest: seed.digest,
      ...words,
      digest: artifactDigest(words),
    },
  ],
  approvals: [
    {
      artifactId: id,
      version: 2,
      approvedBy: "yash",
      solo: false,
      reason: "ok",
      at: 2,
    },
  ],
  active: [
    {
      artifactId: id,
      scope: "all",
      mode: "version",
      version: 2,
      killed: false,
      updatedBy: "yash",
      reason: "go",
      updatedAt: 3,
    },
  ],
};

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/registry-read", () => ({
  readRegistryRows: () => Promise.resolve(live),
}));

const { readRunningRegistry } = await import("../_lib/running");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/ops/prompts and the env's kills", () => {
  it("shows every artifact killed when CONTROL_PLANE_OVERRIDES cannot be read, as production holds it", async () => {
    vi.stubEnv("CONTROL_PLANE_OVERRIDES", "{not json");
    const shown = await readRunningRegistry();
    for (const each of promptSeeds) {
      expect(shown.killedByEnv(each.id)).toBe(true);
      expect(shown.view().artifact(each.id).status).toBe("killed");
    }
    // Every artifact at its seed, the active row's version 2 included, as the composition's
    // source serves it (`compose/tests/registry-source.test.ts` holds that side).
    expect(shown.view().set).toBe(seedSnapshot(promptSeeds).view().set);
    expect(shown.issues.join(" ")).toContain("CONTROL_PLANE_OVERRIDES");
  });

  it("shows the active version where the env holds nothing", async () => {
    vi.stubEnv("CONTROL_PLANE_OVERRIDES", JSON.stringify({}));
    const shown = await readRunningRegistry();
    expect(shown.killedByEnv(id)).toBe(false);
    expect(shown.view().artifact(id).version).toBe(2);
  });
});
