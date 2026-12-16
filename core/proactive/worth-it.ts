/**
 * The help desk's quick question, read from the prompt registry (decision PRG70): whether a note
 * nobody asked for is worth sending now. Apart from `help.ts`, which the control plane's types
 * import, so the registry's view is never in a cycle with them. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion } from "../ports/llm";

const helpCacheKey = "help-worth-v1";
/** Its seed. */
const worthItArtifact = "question/help.worth-it";

/** The request's cache key: the code's own while the seed serves. */
export function helpKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(helpCacheKey, [worthItArtifact]);
}

export function worthItQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(worthItArtifact));
}
