/**
 * Whether a rule they set reaches a job it may not cover (MEM-RULE-SELECTIVITY's shadow; memory I2,
 * change 4). A job's worker recalls nothing, so a rule reaches it only through the assignment the
 * coordinator wrote: after XJ14 an accountant rule's name sat on a restaurant job's page in 2 of 3
 * runs. Code finds the rules whose exact details the assignment holds, a name, a number, an address,
 * from the rule or a line it leans on; only then is one typed question asked of each, whether its
 * condition holds for the job. In shadow only the answer's band is counted, never a word. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { chanceOfYes } from "../turn/chance";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import type { MemoryEntry } from "../rights/memory";

/** At most this many rules are asked about for one job. */
const mostRulesAsked = 3;

/** A name, a number, an address: the tidy's own reading of an exact detail (MA10). */
function exactDetailsIn(text: string) {
  return (
    text
      .normalize("NFKC")
      .match(
        /\p{Lu}[\p{L}\p{M}'’-]*|\p{N}[\p{N}.,:/-]*|[\w.+-]+@[\w.-]+|https?:\/\/\S+/gu
      ) ?? []
  )
    .map((detail) => detail.toLowerCase().replace(/[.,:/-]+$/u, ""))
    .filter((detail) => detail.length >= 2);
}

function holdsWhole(text: string, detail: string) {
  const escaped = detail.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`,
    "u"
  ).test(text);
}

/** A rule, with the lines it leans on, as a question reads it. */
export interface RuleInJob {
  readonly rule: MemoryEntry;
  readonly leansOn: readonly MemoryEntry[];
}

/**
 * The rules whose exact details an assignment holds, from the rule's own words or a line it leans
 * on ("my accountant first" leaning on "Meera is my accountant"). A capital at the start of a line
 * counts too: a question too many costs a hundredth of a cent, and a leak missed is the harm.
 */
export function rulesInAssignment(
  entries: readonly MemoryEntry[],
  assignment: string
): readonly RuleInJob[] {
  const job = assignment.normalize("NFKC").toLowerCase();
  const byIndex = new Map(entries.map((entry) => [entry.index, entry]));
  return entries
    .filter(({ kind }) => kind === "rule")
    .map((rule) => ({
      rule,
      leansOn: rule.reliesOn.flatMap((index) => byIndex.get(index) ?? []),
    }))
    .filter(({ rule, leansOn }) =>
      [rule, ...leansOn].some(({ text }) =>
        exactDetailsIn(text).some((detail) => holdsWhole(job, detail))
      )
    )
    .slice(0, mostRulesAsked);
}

/** The question's id, one per rule asked about. */
export const ruleAppliesId = "rule_applies";

/** The evidence for one rule: the rule, what it leans on, and the job, as data. */
export function ruleAppliesEvidence(found: RuleInJob, assignment: string) {
  return [
    `A rule they set: ${found.rule.text}`,
    ...found.leansOn.map(({ text }) => `It leans on: ${text}`),
    `The job: ${assignment}`,
  ].join("\n");
}

export function ruleAppliesQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question("question/memory-rule.applies"));
}

/** What a shadow reading came to: a band of the chance the rule applies, or no reading. */
export type RuleInJobBand = "applies" | "unsure" | "not" | "unread";

/**
 * The band of one answer: under the existing `no` line (0.3, `core/turn/questions.ts`) the rule
 * would be taken out of the assignment once this is enforced, which Elkan's θ = 0.25 at a 3:1 cost
 * of a rule stripped that applied approximates; from 0.7 it applies; between, unsure. A failure,
 * a refusal or a value with no chance is unread, and never read as no.
 */
export function ruleInJobBand(answer: DecideAnswer | undefined): RuleInJobBand {
  const chance = chanceOfYes(answer);
  if (chance === undefined) return "unread";
  if (chance < 0.3) return "not";
  if (chance >= 0.7) return "applies";
  return "unsure";
}
