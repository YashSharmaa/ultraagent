/**
 * The act / ask / hand-off rule (the research round, section 4; decision SX5). Pure: it takes a
 * chance already recalibrated for the market (`recalibrate.ts`) and the line a conformal gate
 * certified for this field (`gate.ts`), and says what to do.
 *
 * 1. **Hand off** for anything that pays, books with a fee, cannot be undone, or is a crisis,
 *    whatever the chance: those always go to the person (and the commit gate still asks for a yes).
 * 2. **Ask** when the chance is below the field's certified line: the measured bound does not cover
 *    acting on it.
 * 3. Otherwise weigh it: asking is worth it when p·W > (1 − p)·A, so when the chance of being wrong
 *    p is above A / (A + W). With A = 1 and W = 20 that is 1 in 21, about 4.8%.
 * 4. **The question cap**: once the questions asked in this task reach the cap, the agent stops
 *    asking. It acts on its best guess and says so where that is safe to undo, and hands off where
 *    it is not, so it never nags and never loops.
 */
type Verdict = "act" | "ask" | "hand_off";

type HandOffReason = "pays" | "fee_to_book" | "irreversible" | "crisis";

interface RuleInput {
  /** The recalibrated chance the reading is right, which the costs are weighed on. */
  readonly chanceRight: number;
  /**
   * Jev's own chance, before any map, which the gate's line was fitted on (`gate.ts` fits lines on
   * the stated chance, so a map changed later never moves what a line certified). Left out, the
   * recalibrated chance stands in.
   */
  readonly statedChance?: number | undefined;
  /** The conformal gate's line for this field; above 1, nothing is certified. */
  readonly line: number;
  /** What a wrong act costs, and what one more question costs, in the same units. */
  readonly costOfWrong: number;
  readonly costOfAsking: number;
  readonly handOff?: readonly HandOffReason[] | undefined;
  readonly asked: number;
  readonly askCap: number;
}

interface RuleOutcome {
  readonly verdict: Verdict;
  readonly why:
    | HandOffReason
    | "below_line"
    | "worth_asking"
    | "cheap_to_be_wrong"
    | "cap_best_guess"
    | "cap_hand_off"
    | "not_a_chance";
  /** Acting on a best guess at the cap: the reply says what it assumed, so it can be put right. */
  readonly sayAssumption: boolean;
  /** The chance of being wrong above which a question is worth it. */
  readonly askAbove: number;
}

export function askAbove(costOfWrong: number, costOfAsking: number) {
  const total = costOfWrong + costOfAsking;
  return total <= 0 ? 0 : costOfAsking / total;
}

export function decide(input: RuleInput): RuleOutcome {
  const above = askAbove(input.costOfWrong, input.costOfAsking);
  const first = input.handOff?.[0];
  if (first !== undefined) {
    return {
      verdict: "hand_off",
      why: first,
      sayAssumption: false,
      askAbove: above,
    };
  }
  if (
    !Number.isFinite(input.chanceRight) ||
    input.chanceRight < 0 ||
    input.chanceRight > 1
  ) {
    // Fail closed: a chance that is not one is not a reason to act.
    return {
      verdict: "ask",
      why: "not_a_chance",
      sayAssumption: false,
      askAbove: above,
    };
  }
  const stated = input.statedChance ?? input.chanceRight;
  const belowLine = !(stated >= input.line);
  const wrong = 1 - input.chanceRight;
  const wantsAsking = belowLine || wrong > above;
  if (!wantsAsking) {
    return {
      verdict: "act",
      why: "cheap_to_be_wrong",
      sayAssumption: false,
      askAbove: above,
    };
  }
  if (input.asked >= input.askCap) {
    // At the cap, a best guess only where the line still certifies acting: else the person decides.
    return !belowLine && input.line <= 1
      ? {
          verdict: "act",
          why: "cap_best_guess",
          sayAssumption: true,
          askAbove: above,
        }
      : {
          verdict: "hand_off",
          why: "cap_hand_off",
          sayAssumption: false,
          askAbove: above,
        };
  }
  return {
    verdict: "ask",
    why: belowLine ? "below_line" : "worth_asking",
    sayAssumption: false,
    askAbove: above,
  };
}

/** A chain of steps each right with these chances: every one has to be (four at 0.97 is 0.885). */
export function chainChance(chances: readonly number[]) {
  return chances.reduce((product, chance) => product * chance, 1);
}
