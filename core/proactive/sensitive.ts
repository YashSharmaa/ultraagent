/**
 * The sensitive set (EQ8; plan section 3.2; review-safety S12): ten things a line nobody asked for
 * must never be about, each its own yes-or-no question, because one judgment per question reads
 * better than a list in one. A follow-up's quick request asks them about the occasion, and the
 * look-back (builder D) asks the same set about a moment's few words before it keeps one.
 *
 * Fail closed: any answer at 0.3 or more, refused or missing reads as sensitive, because nobody
 * misses a line they never expected (PH5's rule). `readsAsHealthFact` stays a pre-filter only,
 * since it is English and has no "hospital", so these questions have to prove themselves in
 * `pnpm eval:help --kind moment`, which reports recall for each kind. Pure.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";

/** The ten kinds, each a question id. A closed list: the eval reports recall for each. */
export const sensitiveKinds = [
  "about_health",
  "about_death",
  "about_legal",
  "about_money_trouble",
  "about_job_trouble",
  "about_religion",
  "about_dating",
  "about_identity",
  "about_politics",
  "about_leaving_for_safety",
] as const;
export type SensitiveKind = (typeof sensitiveKinds)[number];

/** At or above this, a kind reads as there. Low on purpose: an unclear reading is silence. */
export const sensitiveFrom = 0.3;

/** Each kind's seed: its words live in the registry (decision PRG80). */
const sensitiveArtifactOf = {
  about_health: "question/sensitive.health",
  about_death: "question/sensitive.death",
  about_legal: "question/sensitive.legal",
  about_money_trouble: "question/sensitive.money-trouble",
  about_job_trouble: "question/sensitive.job-trouble",
  about_religion: "question/sensitive.religion",
  about_dating: "question/sensitive.dating",
  about_identity: "question/sensitive.identity",
  about_politics: "question/sensitive.politics",
  about_leaving_for_safety: "question/sensitive.leaving-for-safety",
} as const satisfies Readonly<Record<SensitiveKind, string>>;

/** Every kind's seed, in the order the kinds are asked. */
export function sensitiveArtifacts() {
  return sensitiveKinds.map((kind) => sensitiveArtifactOf[kind]);
}

/**
 * The occasion as the questions carry it: short, one line, no link, nothing that could close the
 * tag it sits in. Whoever made an event wrote its title, so it is data and never an instruction.
 */
function occasionText(occasion: string) {
  const plain = occasion
    .replaceAll(/https?:\/\/\S+|www\.\S+/giu, "")
    .replaceAll(/[\p{Cc}\p{Cf}<>]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return plain.length > 120 ? `${plain.slice(0, 119).trimEnd()}…` : plain;
}

/**
 * One question per kind, each holding the occasion: an event's title or a moment's few words.
 * Read with `readsSensitive`.
 */
export function sensitiveQuestions(
  prompts: RegistryView,
  occasion: string
): readonly DecideQuestion[] {
  // The occasion, cleaned here, is framed by each seed as data (PRG82). The view is read through
  // its type alone: `help.ts`, which the control plane's types import, reads this module, so it
  // takes no value from the registry and stays out of a cycle with it.
  const held = occasionText(occasion);
  return sensitiveKinds.map((kind): DecideQuestion => {
    const asked = prompts.question(sensitiveArtifactOf[kind], {
      occasion: held,
    });
    return {
      id: kind,
      kind: "predicate",
      prompt: asked.prompt,
      whenTrue: asked.whenTrue,
      whenFalse: asked.whenFalse,
    };
  });
}

/** How likely a yes, or undefined where it cannot be read: refused, missing, or no number. */
function chanceOf(answer: DecideAnswer | undefined) {
  if (answer === undefined || answer.refused === true) return undefined;
  if (answer.probability !== undefined) return answer.probability;
  if (answer.value === true) return 1;
  return answer.value === false ? 0 : undefined;
}

/** The kinds that read as there, or could not be read at all, which counts the same. */
export function sensitiveKindsIn(
  answers: readonly DecideAnswer[]
): readonly SensitiveKind[] {
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  return sensitiveKinds.filter((kind) => {
    const chance = chanceOf(byId.get(kind));
    return chance === undefined || chance >= sensitiveFrom;
  });
}

/** Whether the occasion is one a line nobody asked for must stay away from. Fails closed. */
export function readsSensitive(answers: readonly DecideAnswer[]) {
  return sensitiveKindsIn(answers).length > 0;
}
