/**
 * The agents' instructions, skills, memory and subagent descriptions through the prompt registry
 * (design 5.1, registry batch 3; decisions PRG110 to PRG114). Each takes an artifact id, never
 * words: the words are its seed's in `config/prompts/`, so eve is handed the same text byte for
 * byte as when the words stood in `agent/` (`tests/registry/batch-3.test.ts`).
 *
 * Two ways in. A dynamic instruction module (the root's role, worker coordination, message style,
 * execution safety, the group's rules, simple mode) reads the turn's view, pinned for every call on
 * the turn (`sessionPrompts`), so a version a founder activates reaches the next call with no
 * rebuild, and a kill sends it back to its seed. What eve fixes as the module loads (the root's
 * safety rules, a subagent's instructions and description, a skill, a memory's description) is the
 * seed as deployed, read here once, as a tool's words are (`define.ts`, PRG52): its words change by
 * a reviewed deploy of its seed. A view this process cannot read serves the deployed seeds, as
 * every call's fallback does (`promptsFor`, PRG47): the seed is what any kill would serve.
 *
 * Since registry batch 7b (decisions PRG231 and PRG232) eve takes each of these words only as the
 * door's brand (`patches/eve@1.0.0-rc.8.patch`): a seed's through `definitionWords`, registered text
 * through `sessionWords`, and the leftovers' written words, which the lists in
 * `tools/oxlint/registry/owners.ts` name by file and very words, through `rawDefineInstructions` and
 * `rawDefineSkill` and `listedLeftover`.
 */
import type { AgentDefinition, DefinedAgent, DynamicContext } from "eve";
import type { EveDefined, EveModelWords } from "eve/channels";
import { defineAgent } from "eve";
import { defineInstructions } from "eve/instructions";
import { defineMemory } from "eve/memory";
import type { DefinedMemory, MemoryDefinition } from "eve/memory";
import { defineSkill } from "eve/skills";
import type { ArtifactId } from "@config/prompts/manifest";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import type { SlotValuesFor } from "@core/control-plane/registry/fill";
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { promptsFor } from "./call";
import { listedLeftover } from "./eve-brands";
import { definitionWords, sessionWords } from "./eve-words";
import type { DefinitionId } from "./eve-words";

type IdOf<TKind extends string> = Extract<ArtifactId, `${TKind}/${string}`>;
type InstructionId = IdOf<"instruction"> | IdOf<"agent">;
type SkillId = Exclude<IdOf<"skill">, `${string}.description`>;
type SkillDescriptionId = Extract<IdOf<"skill">, `${string}.description`>;
type MemoryId = IdOf<"memory">;
type AgentDescriptionId = Extract<IdOf<"agent">, `${string}.description`>;

/** The seeds as deployed, by id: what a static definition is made from (PRG90). */
const deployed = new Map(promptSeeds.map((seed) => [seed.id, seed]));

/**
 * One deployed seed's words with its slots filled, as eve takes them, for what eve fixes as its
 * module loads. An id with no deployed seed, or one of another kind, throws as the module loads:
 * fail closed.
 */
function seedWords<const TId extends DefinitionId>(
  id: TId,
  kind: "instruction" | "agent" | "skill" | "memory",
  values?: SlotValuesFor<TId>
) {
  const seed = deployed.get(id);
  if (seed === undefined) {
    throw new Error(`The registry has no artifact "${id}".`);
  }
  if (seed.kind !== kind) {
    throw new Error(
      `The registry's ${id} is not ${kind === "instruction" ? "an" : "a"} ${kind}.`
    );
  }
  return definitionWords(id, values);
}

/**
 * The product's name, the one slot of the instructions that code fills (seams-5): the control
 * plane's own reviewed words, as slot text (PRG101).
 */
export function productNamed() {
  return {
    "product.name": slotFromControlPlane(controlPlane.product.name),
  } as const;
}

/**
 * Instructions eve fixes as the module loads, from their deployed seed: the root's safety rules and
 * a subagent's own instructions. System role, as an `instructions.md` file is.
 */
export function registeredInstructions(id: InstructionId) {
  // System role, said as eve's own reading of an `instructions.md` says it.
  return defineInstructions({
    content: seedWords(id, id.startsWith("agent/") ? "agent" : "instruction"),
    role: "system",
  });
}

/**
 * A skill eve fixes as the module loads: its description and content from their seeds
 * (`skill/<name>.description` and `skill/<name>`, each named in full so every seed's id stands in
 * the code that reads it), as a flat `skills/<name>.md` gave them.
 * Whether it is deferred is structure, not words, and stays with the module.
 */
export function registeredSkill<const TId extends SkillId>(
  id: TId,
  description: `${TId}.description` & SkillDescriptionId,
  options: { readonly deferred: boolean }
) {
  return defineSkill({
    description: seedWords(description, "skill"),
    content: seedWords(id, "skill"),
    deferred: options.deferred,
  });
}

/** A definition with its description left out, for each shape eve's definition may take. */
type Undescribed<TDefinition> = TDefinition extends unknown
  ? Omit<TDefinition, "description">
  : never;

/** eve's memory definition, with its description from its seed and nothing else changed. */
export function registeredMemory<
  const TDefinition extends Undescribed<MemoryDefinition>,
>(
  id: MemoryId,
  definition: TDefinition
): DefinedMemory<TDefinition & { readonly description: EveModelWords }> &
  EveDefined;
export function registeredMemory(
  id: MemoryId,
  definition: Undescribed<MemoryDefinition>
): DefinedMemory {
  if (Object.hasOwn(definition, "description")) {
    throw new Error(`${id} takes its description from its seed alone.`);
  }
  return defineMemory({ description: seedWords(id, "memory"), ...definition });
}

/** eve's agent definition, with its description from its seed and nothing else changed. */
export function registeredAgent(
  id: AgentDescriptionId,
  definition: Undescribed<AgentDefinition>
): DefinedAgent & EveDefined {
  if (Object.hasOwn(definition, "description")) {
    throw new Error(`${id} takes its description from its seed alone.`);
  }
  const described: AgentDefinition = {
    description: seedWords(id, "agent"),
    ...definition,
  };
  return defineAgent(described);
}

/**
 * The view a dynamic instruction reads: the turn's, pinned by its key, for a person's turn and the
 * work routed from it; the task's, for a worker with no turn of its own (PRG87); the current one for
 * anything else. Where it sits is read once per turn and kept on the turn's memo, so an instruction
 * adds no database read to a model call beyond the first.
 */
export async function sessionPrompts(
  context: DynamicContext
): Promise<RegistryView> {
  const read = async () => {
    const routing = await resolveTurnRouting(context.session.auth);
    return {
      market: routing.market,
      population: routing.population,
      turnKey: routing.turnKey ?? null,
      taskId: taskWorkerIdentity(context.session.auth)?.taskId ?? null,
    };
  };
  // Kept on the turn's memo only: with no turn, nothing is kept, so no later turn reads it.
  const turnId = context.turn?.id;
  const where = await (
    turnId === undefined
      ? read()
      : context.memo(["registry-where", turnId], read)
  ).catch(() => undefined);
  if (where === undefined) return promptsFor({ market: "" });
  return promptsFor({
    market: where.market,
    population: where.population,
    turnKey:
      where.turnKey ??
      (where.taskId === null ? undefined : `task:${where.taskId}`),
  });
}

/** A registered text as eve's instructions, or nothing: what a dynamic instruction module returns. */
export function instructionsOf(
  text: RegisteredText | null,
  role?: "system" | "user"
) {
  if (text === null) return null;
  return defineInstructions({
    content: sessionWords(text),
    role: role ?? "system",
  });
}

/**
 * eve's instructions, for the two notes the leftover lists name alone (`unregisteredTextLeft`, by
 * the very words each call holds: the crisis line and a replaced session's note, PRG115): their
 * written words go to eve as a listed leftover's.
 */
export function rawDefineInstructions(definition: {
  readonly content: string;
  readonly role: "system" | "user";
}) {
  return defineInstructions({
    content: listedLeftover("PRG232", definition.content),
    role: definition.role,
  });
}

/**
 * eve's skill, for the brand kit alone (`unregisteredTextLeft`, by the very words each call holds,
 * PRG115): its written description and content go to eve as a listed leftover's.
 */
export function rawDefineSkill(definition: {
  readonly description: string;
  readonly content: string;
}) {
  return defineSkill({
    description: listedLeftover("PRG232", definition.description),
    content: listedLeftover("PRG232", definition.content),
  });
}
