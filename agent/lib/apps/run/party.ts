/**
 * Whether an id our own read issued may fill one argument of a change (the fresh-eyes check of
 * 2026-11-21, its second finding; decision CMX2). A key's name only pre-filters which arguments
 * may hold an issued id at all (`identifierArgKey` in the snapshot); it cannot tell an argument that
 * names the record a change acts on (`deal_id` in "add a note") from one that names who receives
 * something, joins, is assigned or gets access (`user_ids` in "invite to channel", `account_id` in
 * "assign issue"). So for every argument an issued id fills, a typed yes-or-no question goes to the
 * decision model, built from the action's code and argument keys alone: never the catalogue's prose
 * and never a value or a word of the person's. Only a clear no lets the id stand. A yes, a close
 * call, a refusal, a failed or a late call each refuse the value before any question is asked, so
 * it fails closed (ruling CMB3: never a recipient from a record).
 */
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import { chanceOfYes } from "@core/turn/chance";
import type { ArgumentLeaf } from "./arguments";

const partyCacheKey = "app-do-party-v1";

/** A key as an action names one: letters, digits and `_ . -` (as `arguments.ts` takes them). */
const plainKey = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/u;

const questionIdOf = (index: number) => `party_${String(index)}`;

/** The question's seed (decision PRG80). */
const partyArtifact = "question/apps.party-reaches";

/** The call's cache key: the code-era key while the seed serves, a set's own once a row does. */
export function partyCacheKeyOf(prompts: RegistryView) {
  return prompts.cacheKeyOf(partyCacheKey, [partyArtifact]);
}

/** The action's own argument a leaf sits under: `user_ids[0]` is `user_ids`. */
function argumentOf(path: string) {
  return path.replace(/\[\d+\]$/u, "");
}

/** Every argument an issued id fills, once each, in order. */
export function issuedArguments(leaves: readonly ArgumentLeaf[]) {
  return [
    ...new Set(
      leaves
        .filter((leaf) => leaf.source === "issued")
        .map((leaf) => argumentOf(leaf.path))
    ),
  ];
}

/** One question per argument, from the action's code and keys only. */
export function partyQuestions(
  prompts: RegistryView,
  input: {
    readonly action: string;
    readonly argumentKeys: readonly string[];
    readonly filled: readonly string[];
  }
): readonly DecideQuestion[] {
  // Plain keys only: a key that reads as anything else is the catalogue's text, which never goes in.
  const keys = input.argumentKeys
    .filter((key) => plainKey.test(key))
    .slice(0, 40)
    .join(", ");
  // The action's code, its keys and the argument are the catalogue's, framed by the seed (PRG82).
  return input.filled.map((argument, index) =>
    asDecideQuestion(
      prompts.question(partyArtifact, {
        action: input.action,
        keys,
        argument,
      }),
      { id: questionIdOf(index) }
    )
  );
}

/**
 * The arguments whose issued id may not stand: each one without a clear no, where a clear no is a
 * chance of yes below `noBelow`. Missing answers count as no clear no.
 */
export function partyRefusals(input: {
  readonly filled: readonly string[];
  readonly answers: readonly DecideAnswer[] | undefined;
  readonly noBelow: number;
}): readonly string[] {
  return input.filled.filter((_argument, index) => {
    const chance = chanceOfYes(
      input.answers?.find((answer) => answer.id === questionIdOf(index))
    );
    return chance === undefined || chance >= input.noBelow;
  });
}
