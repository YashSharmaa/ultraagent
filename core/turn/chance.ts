/**
 * One reading of an answer's chance, for every site that acts on one (`DC-MISSING-PROB`, decision
 * QQ1). A vendor's answer is a value and, where it says, how likely it is. Twelve sites used to read
 * a value with no chance as certain, 1 for a bare `true` and 0 for a bare `false`, so wherever a
 * site's line sat away from the vendor's own even-odds cut, a bare value crossed it in the
 * direction that acts: a press with no question, a fact delivered with no support floor, a scam
 * check that reassured, terms called consistent, a done claim with no receipt. Here a value with no
 * chance is `unsettled`, and each site reads that as it reads the band between its lines, which is
 * a row it already has. Chow's reject option (IEEE Trans. Inf. Theory 1970): with nothing to go on,
 * the row whose worst case is bounded.
 *
 * Kept apart from `questions.ts`, which holds what is asked, so a reader anywhere in `core/` can
 * use it with nothing else loaded. Types only: it imports nothing at run time.
 */
import type { DecideAnswer } from "../ports/llm";

/**
 * An answer with a value and nothing to say how sure it was: no probability, no chance per option
 * and no score. The fallback that asks the same questions as structured output answers only like
 * this (`core/ports/llm-route/decide.ts`), about one answer in eight on 2026-11-06's slow day, and
 * a Decisions choice can come back so. A refusal is not one. Counted per work code where every
 * quick decision passes, as `decide.value_only` (`compose/gated-ports/llm.ts`, decision QQ2).
 */
export function isValueOnly(answer: DecideAnswer) {
  return (
    answer.refused !== true &&
    answer.probability === undefined &&
    answer.options === undefined &&
    answer.score === undefined
  );
}

/**
 * The chance of yes the vendor stated on a yes or no, the one way every site reads it. Undefined
 * where there is none to read: no answer, a refusal, or a value with no chance, which is unsettled
 * and never the value taken as certain, so a bare `true` is not a 1 and a bare `false` not a 0, and
 * neither crosses a line in the direction that acts. Every site has a row for an answer it cannot
 * act on, and that row is where an unsettled answer goes; a table with a band between its lines
 * reads it there instead, through `settledAt`.
 */
export function chanceOfYes(answer: DecideAnswer | undefined) {
  if (answer === undefined || answer.refused === true) return undefined;
  const chance = answer.probability;
  return chance !== undefined && Number.isFinite(chance) ? chance : undefined;
}

/** What a yes or no comes to against a table's two lines. */
export type Settled = "yes" | "no" | "unsettled";

/**
 * A yes or no against a table's two lines: yes from `yesFrom`, no under `noBelow`, and unsettled
 * between them or with no chance at all. Undefined is no answer, or a refusal.
 */
export function settledAt(
  answer: DecideAnswer | undefined,
  lines: { readonly yesFrom: number; readonly noBelow: number }
): Settled | undefined {
  if (answer === undefined || answer.refused === true) return undefined;
  const chance = chanceOfYes(answer);
  if (chance === undefined) return "unsettled";
  if (chance >= lines.yesFrom) return "yes";
  return chance < lines.noBelow ? "no" : "unsettled";
}

/**
 * The chosen option's stated chance on a choice: the chance the vendor gave that option, else its
 * confidence in the choice. Undefined where it stated neither, as for a yes or no.
 */
export function chanceOfChosen(answer: DecideAnswer | undefined) {
  if (answer === undefined || answer.refused === true) return undefined;
  const chance = answer.options?.[String(answer.value)] ?? answer.probability;
  return chance !== undefined && Number.isFinite(chance) ? chance : undefined;
}

/**
 * A yes or no read at its bar: its chance of yes from it. A refusal, no answer or a value with no
 * chance is never a yes: each caller's row for that is the one that does not act (shows no card,
 * moves no kind, sends nothing, lets the model run).
 */
export function yesFrom(
  answers: readonly DecideAnswer[],
  id: string,
  from: number
) {
  const chance = chanceOfYes(answers.find((each) => each.id === id));
  return chance !== undefined && chance >= from;
}
