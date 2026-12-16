import { createHash } from "node:crypto";
import controlPlane from "@config/control-plane";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { ArtifactKind } from "@core/control-plane/registry/types";
import { promptSeeds } from "@config/prompts/seeds";

/**
 * A deployed seed's words, as the registry's file layer holds them (registry batch 3): the same
 * bytes the role's `.md` files held before they moved, so the key a deploy starts from is the one
 * it had. A seed that is not deployed throws as the module loads: fail closed.
 */
function deployedWords(id: string) {
  const seed = promptSeeds.find((candidate) => candidate.id === id);
  if (seed === undefined)
    throw new Error(`The registry has no artifact "${id}".`);
  return seed.body;
}

/** What the prompt is made of, as deployed in the seeds and the config, before any registry row. */
function deployedPrompt() {
  return (
    createHash("sha256")
      .update(deployedWords("instruction/role.root"))
      .update(deployedWords("instruction/role.root-plain"))
      .update(deployedWords("instruction/role.character"))
      // root.md fills {{product.name}}, so a rename is a new prompt (seams-5).
      .update(controlPlane.product.name)
      .update(JSON.stringify(Object.keys(controlPlane.tools).toSorted()))
  );
}

/**
 * A key that stays the same for every session on one version of the prompt, so a new
 * conversation reads the cache instead of missing it. It changes when the prompt does: the
 * instructions and the tool list together, so a new tool list starts a new key instead of sharing
 * the old one's, and the product's name, which the instructions fill in (SP item 4, decisions SPD3 and WVR10; OpenAI's and Azure's guides ask for "a stable
 * mapping between each key and its shared prompt prefixes").
 */
export const promptCacheKey = `${controlPlane.cell.id}-${deployedPrompt()
  .digest("hex")
  .slice(0, 16)}`;

/** What makes up the root prompt's prefix, of what the prompt registry serves (design 4). */
const prefixKinds: ReadonlySet<ArtifactKind> = new Set([
  "instruction",
  "agent",
  "skill",
  "memory",
  "tool",
]);

/**
 * The key for a turn's view of the prompt registry (design 4): the deployed key while every
 * instruction, agent, skill, memory and tool artifact the view holds is at its seed, so nothing
 * moves on a deploy, and a key over their versions too once any is not, so a swapped wording starts
 * a prefix of its own rather than reading the old one's cache. With no view, the deployed key.
 */
export function promptCacheKeyFor(prompts: RegistryView | undefined) {
  const live = (prompts?.artifacts ?? []).filter(
    (artifact) => prefixKinds.has(artifact.kind) && artifact.status === "active"
  );
  if (live.length === 0) return promptCacheKey;
  const versions = live
    .map((artifact) => `${artifact.id}@${String(artifact.version)}`)
    .toSorted();
  return `${controlPlane.cell.id}-${deployedPrompt()
    .update(JSON.stringify(versions))
    .digest("hex")
    .slice(0, 16)}`;
}
