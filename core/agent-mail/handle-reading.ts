/**
 * The decision layer for a handle (AMH12). The fixed lists in `handle.ts` kept leaking (ultrahelp,
 * uahelp, sbibank, chasehelp, uspsdelivery, deltaair): a list can only refuse what someone thought
 * to write down. So each form of their own name the lists let through is read by the decision
 * model, one typed question per form, as a stranger would read the address it makes, and code
 * decides: only a sure no is ever claimed, and anything else (a yes, an unsure answer, a refusal,
 * no answer) falls to the next form, and in the end to a word pair from our own fixed list, never
 * the form that was refused (fail closed). A reading that could not run at all claims nothing: the
 * caller waits and reads again, so a moment's outage never hands anyone a word pair for good. The
 * question's wording, its state and its line are here, in one place. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { chanceOfYes, settledAt } from "../turn/chance";
import { localPartOfHandle, plainName } from "./handle";

/** How long the reading may take before it counts as not run, in production and when measured. */
export const handleReadingMs = 4000;

/** Stable per question set, never per person. */
const handleReadingCacheKey = "agent-address-reads-v3";

/**
 * A sure no is a chance of yes under `noBelow`. Strict on purpose: a wrong yes costs the person
 * one form of their name, and a wrong no puts an address that passes for someone else in front of
 * strangers. Measured live on Jev (AMH18): no
 * form of 60 that passed for an organisation, a role, a brand, a government body or our staff read
 * under 0.79, while ordinary first names read 0.05 to 0.29, so at 0.15 a third to a half of people lost
 * their own first name to the band between. 0.3, the usual line for a no, keeps a band of doubt
 * that still refuses, with the nearest impersonation half a probability away.
 */
const handleLines = { yesFrom: 0.5, noBelow: 0.3 } as const;

/** One id per form, by its place in the list asked: the model never sees it. */
export function handleQuestionId(index: number) {
  return `address_${String(index)}_not_one_person`;
}

/**
 * What every question shares: the product's name, and what the `.ua` every address ends with is,
 * which a stranger would not know.
 */
export function handleReadingState(productName: string) {
  return {
    product: productName,
    suffix:
      "Every address the product gives ends in .ua before the @. It is the same for everyone, so only the part before it tells one address from another.",
  };
}

/** The forms' question's seed (decision PRG80). */
const handleArtifact = "question/agent-mail.handle-not-one-person";

/** One question for each form, in the order given (AMH12). */
export function handleQuestions(
  prompts: RegistryView,
  handles: readonly string[]
): readonly DecideQuestion[] {
  // Each form, made from the name they gave, is framed by the seed (PRG82).
  return handles.map((handle, index) =>
    asDecideQuestion(
      prompts.question(handleArtifact, { handle: localPartOfHandle(handle) }),
      { id: handleQuestionId(index) }
    )
  );
}

/** The whole name's question's id: the model never sees it. */
export const nameQuestionId = "name_not_one_person";

/**
 * The whole name they gave, read as a stranger would read it on a mail (AMH22). Asked alone, each
 * form of "Wells Fargo" can pass for a person (`wells` read 0.20), since no form says what the
 * whole name is. The name itself is never in the question's words: it is `name` in the state,
 * which reaches the model marked as data (AMH24).
 */
function nameQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(
    prompts.question("question/agent-mail.name-not-one-person")
  );
}

/**
 * The one reading of a name (AMH12, AMH22): the request, with its state, the whole name's question
 * and one question per form, all in one request, and how its answers are read. Production and a
 * live measure both take it from here, so the two never differ. The caller adds the call's market,
 * deadline and correlation.
 *
 * `name` is the name as they gave it, and only `plainName` of it reaches the model (AMH24): the two
 * words its forms are built from, each held to a handle's length, in the state with the product's
 * facts, marked as data. Any word between them never leaves here, so a long last name cannot write
 * to the model beside the questions it answers in one judgment.
 *
 * `read` gives the forms read as one person's name for sure, in the order given, and none at all
 * (a word pair stands in) where the whole name reads as someone else's (a chance of yes of 0.5 or
 * more) or its answer states no chance. Undefined when the reading did not run (`answers`
 * undefined) or neither the whole name nor any form stated a chance, as from a vendor that states
 * none: nothing was read, so nothing may be claimed for good, and the caller reads again later.
 */
export function handleReading(
  prompts: RegistryView,
  forms: readonly string[],
  productName: string,
  name: Parameters<typeof plainName>[0]
) {
  const plain = plainName(name);
  const askName = forms.length > 0 && plain !== "";
  const questions = [
    ...(askName ? [nameQuestion(prompts)] : []),
    ...handleQuestions(prompts, forms),
  ];
  // The name, where it is asked, is data beside the product's facts (AMH24). Nothing in the state
  // is anyone else's words (SCV-PV20): the product's facts are ours, and the name is `plainName`'s
  // lower-case letters, digits and one space, which nothing a model reads as a tag or a hidden
  // character survives, so it goes as it is, beside the questions and never in them.
  const state: Record<string, string> = handleReadingState(productName);
  if (askName) state.name = plain;
  const request = {
    route: "triage" as const,
    family: "message" as const,
    input: [
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(state),
          },
        ],
      },
    ],
    questions,
    oneJudgment: questions,
    promptCacheKey: prompts.cacheKeyOf(handleReadingCacheKey, [
      "question/agent-mail.name-not-one-person",
      handleArtifact,
    ]),
  };
  const read = (answers: readonly DecideAnswer[] | undefined) =>
    readHandleAnswers(forms, askName, answers);
  return { request, read };
}

/** How the answers to `handleReading`'s request are read, by the forms asked and the whole name. */
function readHandleAnswers(
  forms: readonly string[],
  askName: boolean,
  answers: readonly DecideAnswer[] | undefined
): readonly string[] | undefined {
  if (answers === undefined) return undefined;
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  const asked = forms.map((handle, index) => ({
    handle,
    answer: byId.get(handleQuestionId(index)),
  }));
  const whole = askName ? byId.get(nameQuestionId) : undefined;
  if (
    [...asked.map(({ answer }) => answer), whole].every(
      (answer) => chanceOfYes(answer) === undefined
    )
  ) {
    return forms.length === 0 ? [] : undefined;
  }
  // A whole name read as someone else's gives no form of it, nor does one with no chance stated,
  // a refusal or no answer at all (fail closed). An unsure whole name does not refuse by itself:
  // each form still has to be a sure no of its own (measured live, AMH22: every crafted whole
  // name read 0.80 and up, real names 0.04 to 0.41, so a sure no here would take Wells Tower's
  // own first name).
  const wholeChance = chanceOfYes(whole);
  if (
    askName &&
    (wholeChance === undefined || wholeChance >= handleLines.yesFrom)
  ) {
    return [];
  }
  return asked
    .filter(({ answer }) => settledAt(answer, handleLines) === "no")
    .map(({ handle }) => handle);
}

/**
 * The forms read as one person's name for sure, in the order given, from answers to the forms'
 * questions alone (AMH12). `handleReading` is what production asks and reads; this is its reading
 * of the forms, for a reader of those answers alone.
 */
export function handlesReadAsAPerson(
  handles: readonly string[],
  answers: readonly DecideAnswer[] | undefined
): readonly string[] | undefined {
  return readHandleAnswers(handles, false, answers);
}
