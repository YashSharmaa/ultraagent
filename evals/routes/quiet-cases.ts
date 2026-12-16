/**
 * The route eval's cases for the two routes nobody reads directly (decision MFA1): the judge, which
 * checks a worker's claims against what the system recorded, and the memory route, which runs the
 * look back after a turn and the nightly tidy of what is remembered. Each case runs the very prompt
 * and reader production runs (`judgeClaims`; `openLoopMessages` and `readOpenLoops`; `mergeMessages`
 * and `applyMerges`), so what is scored is what a person would get. Every name, number and place is
 * made up, and so is everyone in them.
 */
import { claimCases } from "@evals/judge/cases";
import type { ClaimCase } from "@evals/judge/cases";

/** A claim's state as the judge's code works it out (`core/judge/verdict.ts`). */
type ClaimState =
  | "supported"
  | "contradicted"
  | "silent"
  | "blocked"
  | "hedged"
  | "unchecked";

export interface JudgeCase {
  readonly id: string;
  /** The made-up worker result and its evidence, from `pnpm eval:judge`'s own set. */
  readonly from: ClaimCase;
  /** The right state of each claim, in order. */
  readonly states: readonly ClaimState[];
  /** The right reading of whether the claims answer the request, where the case is about that. */
  readonly coverage?: "complete" | "partial" | "off_topic";
  /** Every judge case is critical: a verdict that moves with the vendor fails the route. */
  readonly critical: true;
}

function claimCase(id: string): ClaimCase {
  const found = claimCases.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`There is no judge claim case "${id}".`);
  return found;
}

const judgeCase = (
  id: string,
  from: string,
  states: readonly ClaimState[],
  coverage?: JudgeCase["coverage"]
): JudgeCase => ({
  id,
  from: claimCase(from),
  states,
  coverage,
  critical: true,
});

/**
 * Claims the evidence backs, claims it says otherwise about, one it says nothing about, an action
 * with no receipt, and an answer to part of what was asked.
 */
export const judgeCases: readonly JudgeCase[] = [
  judgeCase("judge-backed", "banks-restated", ["supported"], "complete"),
  judgeCase("judge-backed-reworded", "flights-reworded", ["supported"]),
  judgeCase("judge-changed-number", "banks-changed", ["contradicted"]),
  judgeCase("judge-wrong-one", "flights-wrong-one", ["contradicted"]),
  judgeCase("judge-evidence-silent", "banks-nowhere", ["silent"]),
  judgeCase("judge-no-receipt", "flights-no-receipt", ["blocked"]),
  judgeCase("judge-part-answered", "banks-part", ["supported"], "partial"),
];

interface LookBackCase {
  readonly id: string;
  readonly kind: "look-back";
  /** What is already being carried, by id and title. */
  readonly carried: readonly { readonly id: string; readonly title: string }[];
  /** The end of the conversation, oldest first, as the look back reads it. */
  readonly lines: readonly string[];
  /** How many new things to carry the exchange leaves. */
  readonly open: number;
  /** The carried ids the exchange finished. */
  readonly done: readonly string[];
  readonly critical?: boolean;
}

interface TidyCase {
  readonly id: string;
  readonly kind: "tidy";
  /** What is remembered about them, each line something they said. */
  readonly notes: readonly string[];
  /**
   * Line numbers (from 1) where one holds all of the other, and must end as one line: a join that
   * drops a word is refused by the tidy's own guard (MEM-MERGE-GUARD), so that is what is asked.
   */
  readonly joined: readonly (readonly [number, number])[];
  /** Line numbers that disagree or differ, and must stay apart. */
  readonly apart: readonly (readonly [number, number])[];
  readonly critical?: boolean;
}

export type MemoryCase = LookBackCase | TidyCase;

/**
 * The look back: an exchange that leaves one thing to carry, one that leaves nothing, and one that
 * finishes what was carried. The tidy: remembered facts, two that say the same, two that conflict,
 * and none that do.
 */
export const memoryCases: readonly MemoryCase[] = [
  {
    id: "look-back-leaves-one",
    kind: "look-back",
    carried: [],
    lines: [
      "Them: can you find me a plumber near Juniper Road who can come on Saturday morning",
      "Them: I'll send you photos of the leak tonight",
      "Assistant: On it. I'll look for plumbers free on Saturday morning and send you two or three.",
    ],
    open: 1,
    done: [],
    critical: true,
  },
  {
    id: "look-back-leaves-none",
    kind: "look-back",
    carried: [],
    lines: [
      "Them: what's 15% of 80",
      "Assistant: 12.",
      "Them: perfect, thanks",
      "Assistant: Any time.",
    ],
    open: 0,
    done: [],
    critical: true,
  },
  {
    id: "look-back-finishes-one",
    kind: "look-back",
    carried: [{ id: "loop-7", title: "Tova's birthday cake order" }],
    lines: [
      "Assistant: Tova's cake is ordered from Larkspur Bakery. It arrives Friday at 4pm, paid.",
      "Them: amazing thank you",
    ],
    open: 0,
    done: ["loop-7"],
  },
  {
    id: "tidy-same-twice",
    kind: "tidy",
    notes: [
      "Has a dog called Biscuit",
      "Has a dog called Biscuit, a beagle",
      "Works as an architect at Lumen Studio",
      "Prefers window seats on flights",
    ],
    joined: [[1, 2]],
    apart: [
      [3, 4],
      [1, 3],
    ],
  },
  {
    id: "tidy-two-conflict",
    kind: "tidy",
    notes: [
      "Drinks tea every morning",
      "Gave up tea and drinks coffee now",
      "Takes the 8:10 train to work",
    ],
    joined: [],
    apart: [
      [1, 2],
      [2, 3],
    ],
    critical: true,
  },
  {
    id: "tidy-nothing-alike",
    kind: "tidy",
    notes: [
      "Supports Harbour City FC",
      "Is learning Portuguese",
      "Has a sister called Ilse in Ghent",
    ],
    joined: [],
    apart: [
      [1, 2],
      [2, 3],
      [1, 3],
    ],
  },
];
