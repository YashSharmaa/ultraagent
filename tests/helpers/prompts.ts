/**
 * The prompt registry as deployed, its seeds alone: what a test, an eval or a script reads its
 * questions from, as a never-read process would (registry design, D4).
 */
import { openRegistrySource } from "@compose/registry-source";
import { artifactDigest } from "@core/control-plane/registry/digest";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import {
  buildSnapshot,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import { emptyRegistryRows } from "@core/control-plane/registry/types";
import { deployedBody, promptSeeds } from "@config/prompts/seeds";

export const seedPrompts = seedSnapshot(promptSeeds).view();

/**
 * The real cached registry on its deployed seeds, as a server with no rows reads it: for a test
 * that stands in for the composition, so a turn's questions are worded as production words them.
 */
export const seedRegistry = openRegistrySource({
  seeds: promptSeeds,
  readEnvOverrides: () => undefined,
  now: Date.now,
});

/**
 * The deployed seeds' view with one artifact served as an approved row's version 2 of the same
 * words, built by the registry as a server builds it from rows, since only the registry makes a
 * view (PRG93). The seed is taken as a behaviour one, since a safety seed takes no row's version:
 * for a test of what a served version changes beside the words, such as a cache key.
 */
export function seedPromptsWithVersion(id: string) {
  const deployed = promptSeeds.find((seed) => seed.id === id);
  if (!deployed) throw new Error(`${id} is not deployed.`);
  const seed = { ...deployed, class: "behaviour" as const };
  const words = {
    body: seed.body,
    slots: seed.slots,
    promise: seed.promise,
    question: seed.question,
  };
  return buildSnapshot({
    seeds: [...promptSeeds.filter((other) => other.id !== id), seed],
    rows: {
      ...emptyRegistryRows,
      versions: [
        {
          artifactId: id,
          version: 2,
          class: "behaviour",
          proposedBy: "yash",
          reason: "the same words",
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
          approvedBy: "dhruv",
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
          updatedBy: "dhruv",
          reason: "go",
          updatedAt: 3,
        },
      ],
    },
    kills: registryKillsOf(undefined),
  }).view();
}

/** The root agent's design skills by name (`agent/skills/<name>.ts`), all but `design` deferred. */
export type RootSkillName =
  | "design"
  | "design-charts"
  | "design-docs"
  | "design-images"
  | "design-pages"
  | "design-refine"
  | "design-sheets"
  | "design-slides";

/**
 * A root skill written out as its flat `skills/<name>.md` was before registry batch 3 moved its
 * description and content into seeds (`skill/<name>.description`, `skill/<name>`): the same bytes,
 * which eve lowers to the same description and content, and which the code agent's copy of each is
 * held to (`tests/agent/skills/design-skills.test.ts`).
 */
export function rootSkillFile(name: RootSkillName) {
  const description = deployedBody(`skill/${name}.description`);
  const deferred = name === "design" ? "" : "deferred: true\n";
  return `---\ndescription: ${JSON.stringify(description)}\n${deferred}---\n\n${deployedBody(`skill/${name}`)}`;
}
