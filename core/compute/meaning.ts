/**
 * Positive proof of what a figure is (decision OWN87). Our code can hold a figure's form, its
 * currency and its arithmetic, but not what the figure is of: a rival's price, last year's number
 * and a per-seat price taken as a total all read as the same "A$12.50". No pattern can tell them
 * apart, so the decision layer is asked, by typed questions from the prompt registry, with the
 * read's own words screened and framed as data:
 *
 * - whether the read states each figure as what the worker says it is (whose, of what, for which
 *   period). Only a clear yes for every input lets `work-out` work; a no, an unsure, a refusal or a
 *   failure refuses the calculation.
 * - whether a working takes each figure as what its read states it to be and comes to a figure as
 *   what its claim says that figure is: a worker's own figure our code found a working for, or a
 *   `work-out` result as its worker says what it is. Only a clear yes keeps the working.
 *
 * - whether a claim of their own records states, in digits or in words, any amount, count, date,
 *   day or time its sources do not state as such (sb-fix-2): only a clear yes that it states none
 *   lets it be said.
 *
 * One decide call (`figuresConfirmed`), every input and working a numbered question of its own. Pure
 * apart from the port it is handed; a failed call throws for its caller, which fails closed.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { modelWords } from "../content-screen/outside";
import type { Screened } from "../content-screen/outside";
import type { ChannelId } from "../control-plane/types";
import type { Ctl } from "../ports/common";
import type { LlmMessage, LlmPort } from "../ports/llm";
import { countedReading } from "../control-plane/arms-counted";
import type { ArmsCounted } from "../control-plane/arms-counted";
import { chanceOfYes } from "../turn/chance";

const statedArtifact = "question/work-out.input-stated";
const statedId = "input_stated_";
const holdsArtifact = "question/work-out.working-holds";
const holdsId = "working_holds_";
const claimArtifact = "question/own-records.claim-stated";
const claimId = "claim_stated_";

const user = (text: string): LlmMessage => ({
  role: "user",
  content: [{ type: "text", text }],
});

/** One input as the question reads it: the figure our code read, and the words around it. */
export interface InputAsked {
  /** The figure as our code writes it: "A$12.50". */
  readonly figure: string;
  /**
   * The figure as our code holds it, in full plain digits with its currency as code holds it
   * (`exactlyOf`: "exactly 1.2 INR", "exactly 20 $, which dollar not settled"), so the decision
   * layer reads a scale or a currency the reader did not (sb-fix-2).
   */
  readonly exactly?: string | undefined;
  /** What the worker says it is, as the screen handed it on. */
  readonly is: Screened;
  /** The period the worker says it is for, one of our names, where any. */
  readonly per?: string | undefined;
  /** The read's words around it, as the screen handed them on. */
  readonly passage: Screened;
  /** Whether the passage is their own request rather than a read. */
  readonly request: boolean;
}

/** What `inputsStated` is handed: each input numbered from 1. */
function inputsInput(inputs: readonly InputAsked[]): readonly LlmMessage[] {
  return [
    user(
      `<inputs>\n${inputs
        .map(
          (each, at) =>
            `${String(at + 1)}. <figure>${each.figure}</figure>${
              each.exactly === undefined
                ? ""
                : ` <exactly>${each.exactly}</exactly>`
            } <is>${modelWords(each.is)}</is>${
              each.per === undefined ? "" : ` <per>${each.per}</per>`
            } <${each.request ? "request" : "passage"}>${modelWords(each.passage)}</${
              each.request ? "request" : "passage"
            }>`
        )
        .join("\n")}\n</inputs>`
    ),
  ];
}

/** One working as the question reads it, with the claim whose figure it comes to. */
export interface WorkingAsked {
  /** The worker's claim, as the screen handed it on. */
  readonly claim: Screened;
  /** The claim's figure the working comes to, as our code writes it. */
  readonly target: string;
  /** Our code's working, step by step: "A$12.50 × 25 = A$312.50; A$312.50 a month × 12 ...". */
  readonly working: string;
  /** Each figure it takes, as our code writes it, with the words around it in its read. */
  readonly figures: readonly {
    readonly figure: string;
    /** As `InputAsked.exactly`. */
    readonly exactly?: string | undefined;
    readonly passage: Screened;
    readonly request: boolean;
  }[];
}

/**
 * One claim of their own records read whole (sb-fix-2, the fourth check's high): whether every
 * amount, count, date, day and time it states, in digits or in words, is stated as such in the
 * words of its sources. No token found is never a pass: a claim that states none is asked too.
 */
export interface ClaimAsked {
  readonly claim: Screened;
  /** The words of the sources that may state its figures: reads, their request, our workings. */
  readonly sources: readonly {
    readonly passage: Screened;
    readonly request: boolean;
  }[];
}

/** What `workingsHold` is handed: their own words once, and each working with its claim. */
function workingsInput(
  workings: readonly WorkingAsked[],
  asked: Screened | undefined
): readonly LlmMessage[] {
  return [
    user(
      [
        ...(asked === undefined
          ? []
          : [`<person_asked>${modelWords(asked)}</person_asked>`]),
        `<workings>\n${workings
          .map(
            (each, at) =>
              `${String(at + 1)}. <claim>${modelWords(each.claim)}</claim> <claim_figure>${each.target}</claim_figure>\n   <working>${each.working}</working>\n${each.figures
                .map(
                  ({ figure, exactly, passage, request }) =>
                    `   <figure>${figure}</figure>${
                      exactly === undefined
                        ? ""
                        : ` <exactly>${exactly}</exactly>`
                    } <${request ? "request" : "passage"}>${modelWords(passage)}</${
                      request ? "request" : "passage"
                    }>`
                )
                .join("\n")}`
          )
          .join("\n")}\n</workings>`,
      ].join("\n")
    ),
  ];
}

/** What `claimsStated` is handed: each claim with its sources' words, numbered from 1. */
function claimsInput(claims: readonly ClaimAsked[]): readonly LlmMessage[] {
  return [
    user(
      `<claims>\n${claims
        .map(
          (each, at) =>
            `${String(at + 1)}. <claim>${modelWords(each.claim)}</claim>\n${each.sources
              .map(
                ({ passage, request }) =>
                  `   <${request ? "request" : "source"}>${modelWords(passage)}</${
                    request ? "request" : "source"
                  }>`
              )
              .join("\n")}`
        )
        .join("\n")}\n</claims>`
    ),
  ];
}

/**
 * The places of the inputs read clearly as stated as the worker says, of the workings read clearly
 * as their claim's own figure, and of the claims of their own records read clearly as stating no
 * figure their sources do not, in one decide call: each a numbered question of its own. A
 * refused, missing or unsure answer is no yes, and so is an answer from an arm `armsCounted` does
 * not list for its question (ARM2): `workingsCounted` says the workings' answers were no reading,
 * so a caller that tells a no from no reading can.
 */
export async function figuresConfirmed(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly channel?: ChannelId | undefined;
    readonly inputs: readonly InputAsked[];
    readonly workings: readonly WorkingAsked[];
    /** Their own request, screened: what a working's result must be the figure for (sb-fix-2). */
    readonly asked?: Screened | undefined;
    readonly claims?: readonly ClaimAsked[] | undefined;
    /** Which arms' answers count, by question (`armsCounted` in `config/settings.ts`, ARM1). */
    readonly armsCounted: ArmsCounted;
  }
): Promise<{
  readonly inputs: ReadonlySet<number>;
  readonly workings: ReadonlySet<number>;
  readonly claims: ReadonlySet<number>;
  /** False where the workings' answers came from an arm that does not count for them: no reading. */
  readonly workingsCounted: boolean;
}> {
  const claims = input.claims ?? [];
  const none = {
    inputs: new Set<number>(),
    workings: new Set<number>(),
    claims: new Set<number>(),
    workingsCounted: true,
  };
  if (
    input.inputs.length === 0 &&
    input.workings.length === 0 &&
    claims.length === 0
  ) {
    return none;
  }
  const inputId = (place: number) => `${statedId}${String(place + 1)}`;
  const workingId = (place: number) => `${holdsId}${String(place + 1)}`;
  const claimQuestionId = (place: number) => `${claimId}${String(place + 1)}`;
  const questions = [
    ...input.inputs.map((_, place) =>
      asDecideQuestion(
        prompts.question(statedArtifact, { number: place + 1 }),
        {
          id: inputId(place),
        }
      )
    ),
    ...input.workings.map((_, place) =>
      asDecideQuestion(prompts.question(holdsArtifact, { number: place + 1 }), {
        id: workingId(place),
      })
    ),
    ...claims.map((_, place) =>
      asDecideQuestion(prompts.question(claimArtifact, { number: place + 1 }), {
        id: claimQuestionId(place),
      })
    ),
  ];
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: [
        ...(input.inputs.length === 0 ? [] : inputsInput(input.inputs)),
        ...(input.workings.length === 0
          ? []
          : workingsInput(input.workings, input.asked)),
        ...(claims.length === 0 ? [] : claimsInput(claims)),
      ],
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("work-out-figures-v2", [
        statedArtifact,
        holdsArtifact,
        claimArtifact,
      ]),
      alreadyPaidFor: true,
    },
    ctl
  );
  // Each question's answer counts only from an arm the table lists for it (ARM1).
  const counted = (artifact: string) =>
    countedReading(input.armsCounted, prompts, artifact, result.answeredBy);
  const yes = (id: string, artifact: string, line: string) => {
    const reading = counted(artifact);
    const chance = chanceOfYes(
      result.answers.find((answer) => answer.id === id)
    );
    return (
      reading !== undefined &&
      chance !== undefined &&
      chance >= reading.line(line)
    );
  };
  return {
    inputs: new Set(
      input.inputs.flatMap((_, place) =>
        yes(inputId(place), statedArtifact, "statedFrom") ? [place] : []
      )
    ),
    workings: new Set(
      input.workings.flatMap((_, place) =>
        yes(workingId(place), holdsArtifact, "holdsFrom") ? [place] : []
      )
    ),
    claims: new Set(
      claims.flatMap((_, place) =>
        yes(claimQuestionId(place), claimArtifact, "statedFrom") ? [place] : []
      )
    ),
    workingsCounted: counted(holdsArtifact) !== undefined,
  };
}
