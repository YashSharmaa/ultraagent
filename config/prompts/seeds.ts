/**
 * The prompt registry's file layer (design 4): every seed in `config/prompts/<kind>/<name>.md`,
 * read from the generated manifest and checked once, at load. A broken seed stops the process,
 * as a broken control plane does: the seed is what serves when nothing else can. Both lists, and
 * every seed in them, are frozen all the way down, so no module can change a deployed seed's words
 * at run time, before or after the registry reads them (decision PRG93).
 */
import { frozenCopy } from "@core/control-plane/registry/frozen";
import { seedsOf } from "@core/control-plane/registry/seed";
import type { Seed } from "@core/control-plane/registry/types";
import { promptSeedFiles } from "./manifest";
import type { ArtifactId } from "./manifest";

const read = seedsOf(promptSeedFiles);
if (!read.ok) {
  throw new Error(
    `The prompt registry's seeds do not read:\n  ${read.issues.join("\n  ")}`
  );
}

/**
 * Every seed on disk, an eval's and a script's own questions among them (decision PRG84): what
 * `evals/` and `scripts/` are measured on. Never served.
 */
export const measuredSeeds = frozenCopy(read.seeds);

/** A seed whose words only an eval or a script asks, by the code its owner names. */
const measuringOnly = (seed: Seed) =>
  /^(?:evals|scripts)\//u.test(seed.owner.code);

/**
 * What a server serves: every seed but an eval's or a script's own (decision PRG86). The eval
 * framework's judge words its whole prompt through trusted slots, so served it would register any
 * words; left out here, an id that names one, however it is built, reads as unknown and nothing is
 * asked.
 */
export const promptSeeds = Object.freeze(
  measuredSeeds.filter((seed) => !measuringOnly(seed))
);

/**
 * A seed's words as deployed, by its id: what a test, an eval or a script that read an agent's own
 * prompt file reads now that the words live here (registry batch 3; the instructions, the skills,
 * the subagents' prompts). An id with no seed throws: fail closed.
 */
export function deployedBody(id: ArtifactId): string {
  const seed = measuredSeeds.find((candidate) => candidate.id === id);
  if (seed === undefined) {
    throw new Error(`The registry has no artifact "${id}".`);
  }
  return seed.body;
}
