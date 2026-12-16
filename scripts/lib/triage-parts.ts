/**
 * Triage's parts as each goes to Decisions, a request of its own, told apart by its questions
 * (SXR3I-86): the part a turn races and danger on its own (SP8, GNT1), the rest, the EQ read
 * (SPB2) and the fifth part, the read a message needs first and the ask to be shown what this can
 * do (SXS2-S2-1, SXS2-S2-9). Each part's questions are every one it may ask, read from the
 * product's own bundles with the registry's seeds, as a server with no rows serves them, so a
 * question added to a part moves a lane with it and no count is written out here. `e2e-decide`
 * finds the same five parts on Jev's wire (SXR40).
 */
import { z } from "zod";
import { promptSeeds } from "../../config/prompts/seeds.ts";
import { seedSnapshot } from "../../core/control-plane/registry/snapshot.ts";
import {
  eqReadQuestions,
  fifthPart,
  firstParts,
  firstReadKinds,
  restTriageQuestions,
} from "../../core/turn/questions.ts";
import type { FirstReadKind } from "../../core/turn/questions.ts";

const prompts = seedSnapshot(promptSeeds).view();
/** Every trial on, so each part holds every question it can ask. */
const everyTrial = { crisis: true, age: true, stop: true, eq: true } as const;
const first = firstParts(prompts, everyTrial);
const everyKind = Object.keys(firstReadKinds).filter(
  (kind): kind is FirstReadKind => Object.hasOwn(firstReadKinds, kind)
);
const idsOf = (questions: readonly { readonly id: string }[]) =>
  new Set(questions.map((question) => question.id));

/** Each part's questions on Decisions' wording, by the part's name. */
export const triageParts = {
  raced: idsOf(first.conversation.questions),
  danger: idsOf(first.danger.questions),
  rest: idsOf(restTriageQuestions(prompts)),
  eq: idsOf(eqReadQuestions(prompts, everyTrial, { followUpLast: true })),
  fifth: idsOf(fifthPart(prompts, everyKind).questions),
} as const satisfies Readonly<Record<string, ReadonlySet<string>>>;

type Part = keyof typeof triageParts;

const partNames = Object.keys(triageParts).filter((name): name is Part =>
  Object.hasOwn(triageParts, name)
);

const decisionsBody = z.looseObject({
  questions: z.array(z.looseObject({ name: z.string() })),
});

/**
 * The part of a message's triage one request to Decisions is, by the questions it asks: all of
 * them one part's. Undefined for anything else, a request that asks none, or one that mixes parts.
 */
export function partOfTriage(body: string): Part | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const request = decisionsBody.safeParse(parsed);
  if (!request.success || request.data.questions.length === 0) return undefined;
  const names = request.data.questions.map((question) => question.name);
  const found = partNames.filter((part) =>
    names.every((name) => triageParts[part].has(name))
  );
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Whether these requests to Decisions are one message's triage at most: each one of its parts, and
 * no part twice. Each request's part, or `other`, for a check's message.
 */
export function oneTriageAtMost(bodies: readonly string[]) {
  const parts = bodies.map(partOfTriage);
  const known = parts.filter((part) => part !== undefined);
  return {
    one: known.length === parts.length && new Set(known).size === known.length,
    parts: parts.map((part) => part ?? "other"),
  };
}
