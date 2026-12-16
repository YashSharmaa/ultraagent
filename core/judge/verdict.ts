/**
 * What the judge's answers come to, worked out in code. It can only hold something back or say so
 * more plainly: there is no outcome here that approves an action, and nothing in this file knows
 * what an approval is. A failed call is `unchecked`, and nothing treats that as a pass.
 */
import {
  framedCut,
  framedJoined,
  framedQuoted,
} from "../control-plane/registry/framed";
import type { FramedWords } from "../control-plane/registry/framed";
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer } from "../ports/llm";
import type { RegisteredText } from "../ports/registered-text";
import { evidenceKindSchema } from "../orchestration/report";
import type { WorkerClaim } from "../orchestration/report";
import { chanceOfChosen, chanceOfYes } from "../turn/chance";
import {
  coverageQuestionId,
  coversItemPrefix,
  relationQuestionId,
} from "./questions";
import type { ClaimBlock } from "./deterministic";

type ClaimState =
  | "supported"
  | "contradicted"
  | "silent"
  | "blocked"
  | "hedged"
  | "unchecked";

export interface ClaimJudgment {
  readonly claim: WorkerClaim;
  readonly state: ClaimState;
  readonly reason?:
    | ClaimBlock
    | "aggregate"
    | "steered"
    | "unsure"
    | "late"
    /** Asked only because a figure our recompute confirmed for this job backed its numbers (OC-1). */
    | "computed"
    /** A line our code wrote for a row of their records, said as written: no model asked (OWN3). */
    | "records"
    /**
     * It says where it comes from (a notice, a source, someone's words) and nothing read backs it:
     * the source would be one nobody read, so it is found wrong, never said as unconfirmed (AZ1).
     */
    | "misattributed"
    | undefined;
  readonly probability?: number | undefined;
  /**
   * Which check took it out as steered (OWN11): the word list, the content screen's notice, the
   * model's answer, or a steering read nobody finished. Only beside `steered`. On a claim said with
   * its marker for it (`hedged`, RSA1, RSA8), the check whose finding was outweighed.
   */
  readonly by?: SteeredBy | undefined;
  /** What kind of evidence that check flagged (RSA12): a closed code, beside `by`. */
  readonly on?: SteeredOn | undefined;
  /**
   * Blocked for want of a receipt only because nobody answered whether it says something was done
   * (RSA15): a retry may get that answer, so it is not taken for one that cannot change.
   */
  readonly unanswered?: true | undefined;
}

/**
 * Whether nothing of a run's judgments was answered by a model (the round's cold check, RSA73):
 * every statement unchecked, blocked for a done question nobody answered, or cut for a flagged read
 * whose reading came back with no answer; with at least one such. A run like that checked nothing,
 * so nothing is said to have not held up.
 */
export function noneAnswered(judgments: readonly ClaimJudgment[]) {
  return judgments.length > 0 && judgments.every(leftUnanswered);
}

/** One judgment no model answered: unchecked, a done question unanswered, or an unread steering cut. */
function leftUnanswered(each: ClaimJudgment) {
  return (
    each.state === "unchecked" ||
    (each.state === "blocked" && each.unanswered === true) ||
    (each.state === "silent" &&
      each.reason === "steered" &&
      each.by === "unread")
  );
}

/**
 * Whether no fact a worker found was checked (RSA73, the round's cold check): at least one was left
 * with no answer (`noneAnswered`'s kinds), and every other was a claim of something done its
 * receipt rule held. Then "nothing I found held up when I checked" would be untrue: the check
 * itself could not be made.
 */
export function nothingChecked(judgments: readonly ClaimJudgment[]) {
  return (
    judgments.some(leftUnanswered) &&
    judgments.every(
      (each) =>
        leftUnanswered(each) ||
        (each.state === "blocked" &&
          (each.reason === "no_receipt" || each.reason === "wrong_receipt"))
    )
  );
}

/** Which check found a page that steers its checker (OWN11). A closed code. */
export type SteeredBy = "list" | "screen" | "model" | "unread";

/**
 * The kind of evidence a steering check flagged (RSA12): an evidence kind, the document the job's
 * own worker made (`made_document`), or `several` where the items were of more than one kind.
 */
export const steeredOnKinds = [
  ...evidenceKindSchema.options,
  "made_document",
  "several",
] as const;
export type SteeredOn = (typeof steeredOnKinds)[number];

/**
 * A claim's judgment, with the worker's own words for the claim as a model's framed words, made
 * where the judge reads the claims its report holds (registry batch 7b, decision PRG244): what the
 * note to a worker it sends back names, so no words of code's own stand there as a claim.
 */
export interface SaidJudgment extends ClaimJudgment {
  readonly said: FramedWords<"model">;
}

/** A top answer this unsure is not a yes. */
const supportedAtLeast = 0.6;

/** What one answer says about one claim. */
export function readRelation(
  claim: WorkerClaim,
  answer: DecideAnswer | undefined
): ClaimJudgment {
  if (answer === undefined || answer.refused === true) {
    return { claim, state: "unchecked", reason: "late" };
  }
  const value = answer.id === relationQuestionId ? answer.value : undefined;
  const probability = chanceOfChosen(answer);
  if (value === "contradicted") {
    // The judge's top answer is that its own source says otherwise, however sure it is: found
    // wrong, and taken out (ANA1's third treatment; AZ4 takes back ANA3, which said one below 0.6
    // as unconfirmed, and the claim its page denied went out as "my best reading").
    return { claim, state: "contradicted", probability };
  }
  if (value === "supported") {
    // A "supported" with no chance is unsure, not a yes (decision QQ1): the fallback model did say
    // it, but nothing held it to the 0.6 floor, so it is said plainly as unconfirmed.
    return probability === undefined || probability < supportedAtLeast
      ? { claim, state: "silent", reason: "unsure", probability }
      : { claim, state: "supported", probability };
  }
  return value === "silent"
    ? { claim, state: "silent", probability }
    : { claim, state: "unchecked", reason: "late" };
}

export type Coverage = "complete" | "partial" | "off_topic" | "unchecked";

export function readCoverage(answer: DecideAnswer | undefined): Coverage {
  if (answer?.id !== coverageQuestionId || answer.refused === true) {
    return "unchecked";
  }
  return answer.value === "complete" ||
    answer.value === "partial" ||
    answer.value === "off_topic"
    ? answer.value
    : "unchecked";
}

/**
 * An option's coverage, item by item (SXSY2-4): an item is answered at or above the seed's line,
 * missing under it, and unknown with no answer. One missing is partial, which sends the work back
 * once where the coverage was asked of what that worker was given; none missing and one unknown is
 * unchecked, which never reads as complete.
 */
export function readItemsCovered(
  answers: readonly DecideAnswer[],
  items: number,
  yesFrom: number
) {
  const chances = Array.from({ length: items }, (_, at) =>
    chanceOfYes(
      answers.find((answer) => answer.id === `${coversItemPrefix}${String(at)}`)
    )
  );
  const missing = chances.flatMap((chance, at) =>
    chance !== undefined && chance < yesFrom ? [at] : []
  );
  const coverage: Coverage =
    missing.length > 0
      ? "partial"
      : chances.every((chance) => chance !== undefined)
        ? "complete"
        : "unchecked";
  return { coverage, missing };
}

type Verdict =
  /** Every claim stands, and it answers what they asked. */
  | "supported"
  /** Some of it stands, and the rest goes or gets said plainly. */
  | "partial"
  /** Nothing they could rely on. */
  | "unsupported"
  /** Nobody could ask. It goes out marked, and only what code proved counts as proved. */
  | "unverified";

export type JudgeOutcome =
  | {
      readonly action: "deliver";
      readonly verdict: Verdict;
      readonly kept: readonly WorkerClaim[];
      /** What it says plainly could not be verified. */
      readonly hedged: readonly WorkerClaim[];
      readonly droppedCount: number;
      /** The whole result goes out saying nobody could check it. */
      readonly marked: boolean;
      /** Part of what they asked for is not in it. */
      readonly incomplete: boolean;
      /**
       * Of `kept`, the claims nobody could check, which go only because the whole result is
       * marked (AZ6): a pick resting on one is named with its marker, never as checked.
       */
      readonly unchecked?: readonly WorkerClaim[] | undefined;
    }
  | {
      /** Read-only work, once: this says what is missing, and it never repeats a step. */
      readonly action: "retry";
      readonly verdict: Verdict;
      /** What the worker is told, the judge's own seeds' words (registry batch 7, PRG221). */
      readonly gap: RegisteredText;
      /**
       * The claims the judge supported on this pass. They are kept for the second hand-back and
       * judged again beside it, so a retry asked for one blocked link cannot erase them (R8).
       */
      readonly stood: readonly WorkerClaim[];
      /**
       * The claims nothing read could confirm on this pass, and nothing found wrong (ANA1): kept with
       * what stood, so a retry that sends less never makes an answer disappear.
       */
      readonly unconfirmed?: readonly WorkerClaim[] | undefined;
    }
  | {
      /** Nothing stood, so nothing is said as checked: never an invention. */
      readonly action: "honest";
      readonly verdict: Verdict;
      /**
       * What it found that nothing read could confirm and nothing found wrong (ANA1): still said,
       * with one short marker, by whoever tells the person. Empty or left out, there is nothing.
       */
      readonly unconfirmed?: readonly WorkerClaim[] | undefined;
    };

/**
 * The judge's note to a worker it sends back, each line a seed of the judge's own in the safety
 * class (registry batch 7, decision PRG221): which lines go, and the claims each names, stay code's
 * (design 2.1). A claim stands as the worker wrote it, its first 200 characters, in the seed's own
 * quotes, a framed slot: a model's words placed as the code placed them before the registry.
 */
const retryLines = {
  notReady: "message/judge.retry.not-ready",
  missing: "message/judge.retry.missing",
  contradicted: "message/judge.retry.contradicted",
  misattributed: "message/judge.retry.misattributed",
  unbacked: "message/judge.retry.unbacked",
  inventedEvidence: "message/judge.retry.invented-evidence",
  unseenAddress: "message/judge.retry.unseen-address",
  unreadQuote: "message/judge.retry.unread-quote",
  unproven: "message/judge.retry.unproven",
  // What fixes a claim whose source gave instructions to whoever checks it (RSA14): once, after the
  // lines that name each claim.
  steered: "message/judge.retry.steered",
  stood: "message/judge.retry.stood",
  settle: "message/judge.retry.settle",
  // An option's worker's list item by item (SXSY2-4) and its rows again (SXSY2-7), since the merge
  // with v0.33.20 the judge's own seeds too (PRG297).
  coverMissing: "message/judge.retry.cover-missing",
  rowsAgain: "message/judge.retry.rows-again",
} as const;

/** The seed of the line a claim found wrong is named on, by its state and reason. */
function retryLineOf(judged: ClaimJudgment) {
  switch (judged.state) {
    case "contradicted":
      return retryLines.contradicted;
    case "silent":
      return judged.reason === "misattributed"
        ? retryLines.misattributed
        : retryLines.unbacked;
    case "blocked":
      return judged.reason === "invented_evidence"
        ? retryLines.inventedEvidence
        : judged.reason === "unseen_address"
          ? retryLines.unseenAddress
          : judged.reason === "unread_quote"
            ? retryLines.unreadQuote
            : retryLines.unproven;
    default:
      return undefined;
  }
}

/** A claim as the note names it: the worker's own words, its first 200 characters. */
const claimOf = (judged: SaidJudgment) => framedCut(judged.said, 200);

export function retryNote(
  prompts: RegistryView,
  input: {
    readonly judgments: readonly SaidJudgment[];
    readonly coverage: Coverage;
    /** Which items of an option's list nothing it sent answers, each by its place from 0 (SXSY2-4). */
    readonly missing?: readonly number[] | undefined;
    /** Whether this worker sends its rows again in any retry, an option's worker (SXSY2-7). */
    readonly rowsAgain?: boolean | undefined;
  }
): RegisteredText {
  const [stoodFirst, ...stoodRest] = input.judgments
    .filter((judged) => judged.state === "supported")
    .map((judged) => framedQuoted(claimOf(judged)));
  const lines = input.judgments.flatMap((judged) => {
    const line = retryLineOf(judged);
    return line === undefined
      ? []
      : [prompts.text(line, { claim: claimOf(judged) })];
  });
  // Where a claim was cut because what it rests on gave instructions to its checker, the worker is
  // told why and what would change it (RSA14): citing the same page again never does. Before, the
  // note said only "nothing you read backs", and the retry re-cited the page in 2.5 s with no read.
  const steeredLine = input.judgments.some(
    (judged) => judged.state === "silent" && judged.reason === "steered"
  )
    ? [prompts.text(retryLines.steered)]
    : [];
  const missing =
    input.coverage === "off_topic" || input.coverage === "partial"
      ? [
          prompts.text(retryLines.missing),
          // Which items of its list nothing answered, each in the judge's own seed (SXSY2-4).
          ...(input.missing ?? []).map((at) =>
            prompts.text(retryLines.coverMissing, { number: at + 1 })
          ),
        ]
      : [];
  // What stood is said back, so the second hand-back carries it again with its evidence (R8).
  const kept =
    stoodFirst === undefined
      ? []
      : [
          prompts.text(retryLines.stood, {
            claims: framedJoined([stoodFirst, ...stoodRest], "; "),
          }),
        ];
  return joinRegistered(
    [
      prompts.text(retryLines.notReady),
      ...missing,
      ...lines,
      ...steeredLine,
      ...kept,
      // What this kind of worker sends again in any retry, in the judge's own seed (SXSY2-7).
      ...(input.rowsAgain === true ? [prompts.text(retryLines.rowsAgain)] : []),
      prompts.text(retryLines.settle),
    ],
    "\n"
  );
}

/**
 * Silent, and found wrong all the same (ANA1, AZ1, AZ7): what backs it is a page that told the
 * checker how to answer, or it names a source nothing read says it in.
 */
const steered = (judged: ClaimJudgment) =>
  judged.state === "silent" &&
  (judged.reason === "steered" || judged.reason === "misattributed");

/**
 * Blocked for want of a rail's receipt, on the list's reading or the done question's yes: nothing a
 * worker that may only read can do brings one, so no retry is spent on it alone (RSA15). It is
 * still taken out, and still named in a note a retry for anything else carries. One blocked only
 * because the done question went unanswered may yet be answered, so it is not one of these.
 */
const receiptOnly = (judged: ClaimJudgment) =>
  judged.state === "blocked" &&
  judged.unanswered !== true &&
  (judged.reason === "no_receipt" || judged.reason === "wrong_receipt");

/**
 * What goes out. Supported claims go as they are. A contradicted one goes, and one nothing reaches
 * stays with its hedge. Nothing standing means one try at closing the gap, for work that can do
 * no harm by trying again, and after that an honest line. It never loops.
 */
export function decideOutcome(
  input: {
    /**
     * The view the note to a worker sent back is worded from (`retryNote`, PRG221). Undefined only
     * for a run that read no registry and was named no fallback (a second look, which never
     * retries; `judge.ts` names the deployed seeds): no note can be worded then, so none is asked
     * for, and the result goes as judged.
     */
    readonly prompts: RegistryView | undefined;
    readonly coverage: Coverage;
    /**
     * Claims that stood on a first pass, weighed again here. One the judge could not answer for
     * this time is dropped, never sent marked: a stood claim goes only where it was weighed against
     * what came after it (ruling R8, decision SX19).
     */
    readonly stood?: ReadonlySet<WorkerClaim> | undefined;
    /**
     * Coverage that is only partial sends it back once (SXSY2-4), where it was asked of what this
     * worker itself was given: a whole job's one worker, or an option's worker item by item. A part
     * of a job of several parts is read against the whole ask, which no part covers alone.
     */
    readonly partialRetries?: boolean | undefined;
    /** Each item of its list nothing answered, by its place from 0, for the retry to say. */
    readonly missing?: readonly number[] | undefined;
    /** Whether any retry of this worker asks for its rows again: an option's worker (SXSY2-7). */
    readonly rowsAgain?: boolean | undefined;
  } & (
    | {
        readonly mayRetry: true;
        /**
         * Each with the worker's own words for its claim, framed as a model's where its caller
         * read the worker's report (PRG244): what the note back names.
         */
        readonly judgments: readonly SaidJudgment[];
      }
    | {
        /** A run that never sends the worker back names no claim in anyone's words. */
        readonly mayRetry: false;
        readonly judgments: readonly ClaimJudgment[];
      }
  )
): JudgeOutcome {
  const { judgments, coverage } = input;
  const of = (...states: readonly ClaimState[]) =>
    judgments.filter((judged) => states.includes(judged.state));
  const kept = of("supported").map((judged) => judged.claim);
  const unchecked = of("unchecked")
    .map((judged) => judged.claim)
    .filter((claim) => input.stood?.has(claim) !== true);
  // A claim whose only backing was a page that told the checker how to answer is found wrong, not
  // unconfirmed (ANA1): nothing of a page's steering reaches them, in the chat or on the page.
  const hedged = of("silent", "hedged")
    .filter((judged) => !steered(judged))
    .map((judged) => judged.claim);
  const dropped = [
    ...of("contradicted", "blocked"),
    ...judgments.filter(steered),
  ];
  // Only a cut the worker could change sends it back (RSA15): a claim of something done with no
  // receipt cannot be given one by work that may only read (a retry is only ever for read-only
  // work), so it is taken out and no retry is spent on it. Before, the retry came back in seconds
  // with the same claim and the same block, and the job ended the same way 3 s later.
  const wantsRetry =
    dropped.some((judged) => !receiptOnly(judged)) ||
    coverage === "off_topic" ||
    (coverage === "partial" && input.partialRetries === true) ||
    (kept.length === 0 && hedged.length > 0);
  const nothingStands = kept.length === 0 && unchecked.length === 0;
  const verdict: Verdict =
    unchecked.length > 0
      ? "unverified"
      : nothingStands
        ? "unsupported"
        : dropped.length > 0 || hedged.length > 0 || coverage !== "complete"
          ? "partial"
          : "supported";
  const notes = input.prompts;
  if (input.mayRetry && wantsRetry && notes !== undefined) {
    return {
      action: "retry",
      verdict,
      gap: retryNote(notes, {
        judgments: input.judgments,
        coverage,
        missing: input.missing,
        rowsAgain: input.rowsAgain,
      }),
      stood: kept,
      unconfirmed: hedged,
    };
  }
  // A coverage reading alone cannot erase claims the judge supported: they go, marked incomplete
  // (R8). Off topic with none supported is still the honest line, and a claim nobody could check
  // never stands in for a supported one there. With none supported on topic, what nothing read
  // could confirm still goes, to be said with its marker, never as checked (ANA1); what was found
  // wrong (contradicted, or blocked by code) never does.
  if (nothingStands || (coverage === "off_topic" && kept.length === 0)) {
    return {
      action: "honest",
      verdict: "unsupported",
      unconfirmed: coverage === "off_topic" ? [] : hedged,
    };
  }
  // Off topic, only what the judge supported goes: nothing more than R8 lets through.
  const offTopic = coverage === "off_topic";
  const marked = !offTopic && unchecked.length > 0;
  return {
    action: "deliver",
    verdict,
    // What nobody could check goes out with the mark on it, and what code stopped is still gone.
    kept: marked ? [...kept, ...unchecked] : kept,
    hedged,
    droppedCount: dropped.length,
    marked,
    incomplete: coverage === "partial" || offTopic,
    unchecked: marked ? unchecked : [],
  };
}
