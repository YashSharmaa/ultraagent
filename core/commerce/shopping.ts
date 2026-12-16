/**
 * A product search, from what someone asked to the shape of its answer (decision SC5). "I want a
 * baby cot", "find me a laptop sleeve": these are answered with one card of picks across stores,
 * the stores' own photos of the top one or two, and a few words on why each.
 *
 * The coordinator names the job's kind, and where it names plain research for what is a product
 * search, one typed question to the decision layer moves it to a shopping job, asked with the
 * flight and site-search questions in one request (`core/orchestration/job-kind.ts`). A word list never
 * decides it (the founders' rule: patterns only pre-filter). A late, failed or unsure answer keeps
 * the coordinator's kind, because a research answer is still an answer. Pure.
 */
import type { FramedWords } from "../control-plane/registry/framed";
import { seedPiece } from "../control-plane/registry/pieces";
import type {
  WrittenPiece,
  WrittenWords,
} from "../control-plane/registry/pieces";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { yesFrom } from "../turn/chance";

export const shoppingQuestionId = "is_product_search";
/** Sure enough that it is a product search to send it down the card's way. */
const shoppingThresholds = { yesFrom: 0.7 } as const;

/** Built per call, as every bundle is. */
export function shoppingQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [
    asDecideQuestion(prompts.question("question/shopping.product-search")),
  ];
}

/** What the question is asked over: their words, and what the coordinator made of them. */
export function shoppingState(input: {
  readonly asked: string;
  readonly label: string;
  readonly assignment: string;
}) {
  return {
    person_asked: input.asked.slice(0, 2000),
    job: `${input.label}\n${input.assignment}`.slice(0, 3000),
  };
}

/**
 * Yes only on a clear yes. Missing, refused or unsure keeps the coordinator's kind, and a value with
 * no chance is unsure (decision QQ1).
 */
export function readsAsShopping(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, shoppingQuestionId, shoppingThresholds.yesFrom);
}

/**
 * A shopping job is one worker, so one card holds every store's picks (SC5). Parts the
 * coordinator split out go into what it is told as what to cover, none lost: the model's own
 * assignment first, then a seed's lead line and each part as a model's words in a seed's line
 * (registry batch 7b, decision PRG239), a line apart, as the code once joined them.
 */
export function foldedTold(
  assignment: FramedWords<"model">,
  parts: readonly FramedWords<"model">[] | undefined
): WrittenWords<"model"> {
  const own: WrittenPiece<"model"> = { framed: assignment, read: "start_task" };
  if (parts === undefined || parts.length === 0) return [own];
  return [
    own,
    { seed: seedPiece("message/job.shopping.cover"), joined: "\n" },
    ...parts.map((part) => ({
      seed: seedPiece("message/job.shopping.part", { part }),
      joined: "\n" as const,
    })),
  ];
}
