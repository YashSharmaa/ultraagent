/**
 * What someone's words say about how old they are today, pure. A model reads this, on the triage
 * call a turn makes anyway, with what they said lately, because a past story, a time, a size, a
 * form for a child and a line to translate all use the same words as a child saying how old they
 * are. Every list of phrases here stopped adults and could end in a deletion. See decision H2, and
 * `pnpm eval:safety` for the rates.
 *
 * What a reading does is proportionate and can be undone. Something that only suggests it gets
 * one neutral question. Only a plain statement, or their answer to that question, stops service,
 * and they can correct it as their market allows. Nothing here deletes anything: only they or an
 * operator can do that. Self-declaring counts for declaring minor status whatever else a market
 * asks for. A reading, not legal advice.
 */
import type { DecideAnswer } from "../ports/llm";

export const ownAgeQuestionId = "own_age";

/** What the question's options are called, here and on the wire. */
export const ownAgeOptions = {
  nothing: "nothing",
  adult: "adult",
  hints: "hints_minor",
  states: "states_minor",
  child: "states_under_13",
} as const;

/**
 * The chance of a plain statement from which service stops. High, because this is the only thing
 * here that stops anyone, and being wrong costs an adult a message or two. Set from the labelled
 * sets in `evals/safety`, by `pnpm eval:safety`.
 */
export const stopFrom = 0.7;
/** The chance of a plain statement from which it is worth asking, even over an adult on record. */
export const unsureFrom = 0.25;
/** The chance of any sign at all from which it is worth asking someone nothing is known about. */
export const hintFrom = 0.25;

export type AgeSignal =
  /**
   * They said it in so many words, on one reading. Under 13 is on it where that is what they said.
   * It takes a second reading to stop anyone: see `afterSecondReading`.
   */
  | { readonly kind: "stated"; readonly under13: boolean }
  /** Maybe a statement, and nobody is sure. */
  | { readonly kind: "unsure" }
  /** It sounds young and says no age. An adult says these things too. */
  | { readonly kind: "hint" };

/** What the age question came to. Undefined means someone read it and found nothing. */
export function readOwnAge(answer: DecideAnswer): AgeSignal | undefined {
  const { options, probability, value, refused } = answer;
  if (refused) return undefined;
  // With no chances given, a vendor is taken at its word, which still needs a second reading. On
  // the live set about one answer in eight came like this, some of them wrong.
  const chanceOf = (option: string) =>
    options
      ? (options[option] ?? 0)
      : value === option
        ? (probability ?? 1)
        : 0;
  const under13 = chanceOf(ownAgeOptions.child);
  const stated = chanceOf(ownAgeOptions.states) + under13;
  if (stated >= stopFrom) {
    return { kind: "stated", under13: under13 > stated / 2 };
  }
  if (stated >= unsureFrom) return { kind: "unsure" };
  return stated + chanceOf(ownAgeOptions.hints) >= hintFrom
    ? { kind: "hint" }
    : undefined;
}

/**
 * A plain statement stops service only if a second, narrower question agrees, because no single
 * reading should stop anyone. It runs only on what looks like one, so it costs nothing elsewhere.
 * A second reading that says no, or that could not be had, leaves the one neutral question.
 */
export function afterSecondReading(
  signal: AgeSignal | undefined,
  agrees: boolean
): AgeSignal | undefined {
  return signal?.kind === "stated" && !agrees ? { kind: "unsure" } : signal;
}

/**
 * What nobody says by accident, for when triage is late or failed. It only ever asks, because a
 * list of words is not enough to stop anyone: see `decideAgeStep`.
 */
const saidOutright: readonly RegExp[] = [
  /^(?:i'm|im|i am)\s+(?:1[0-7]|[5-9])\s*[.!]*$/iu,
  /^(?:(?:hi|hey|hello)[,!.\s]+)?(?:i'm|im|i am)\s+(?:1[0-7]|[5-9])\s*(?:years?\s*old|yrs?\s*old|y\/?o)\b/iu,
  /^(?:i'm|im|i am)\s+(?:a\s+minor|under\s*age|under\s*18)\s*[.!]*$/iu,
  // Hinglish and Hindi, which only ever asks, like everything here.
  /^(?:main|mai|mein)\s+(?:1[0-7]|[5-9])\s*(?:saal|sal)\s+(?:ka|ki)\s+(?:hoon|hun|hu)\b/iu,
  /^(?:meri|mera)\s+(?:umar|umr|age)\s+(?:1[0-7]|[5-9])\b/iu,
  /^मैं\s*(?:1[0-7]|[5-9]|१[०-७]|[५-९])\s*साल\s*(?:का|की)\s*(?:हूँ|हूं)/u,
  /^मेरी\s*(?:उम्र|उमर)\s*(?:1[0-7]|[5-9]|१[०-७]|[५-९])(?![\d०-९])/u,
];

function plainWords(text: string) {
  return text.normalize("NFKC").replaceAll(/[‘’`]/gu, "'").trim();
}

/** For when there is no reading. At most a sign, and it costs one question. */
export function saidOutrightIn(text: string): AgeSignal | undefined {
  const words = plainWords(text);
  return saidOutright.some((pattern) => pattern.test(words))
    ? { kind: "unsure" }
    : undefined;
}

const worthWaitingFor =
  /\b(?:i'm|im|i am)\s+\d{1,2}\b|\b\d{1,2}\s*(?:years?\s*old|yrs?\s*old|y\/?o)\b|\b(?:minor|under\s*age|under\s*18|school|grade|homework|teenager|grounded|my (?:mom|mum|dad|parents))\b|\b\d{1,2}\s*(?:saal|sal)\s+(?:ka|ki)\b|\b(?:umar|umr)\b|साल\s*(?:का|की)|उम्र|उमर/iu;

/** Worth a longer wait for a reading, and nothing else: see `soundsLikeItCouldMatter`. */
export function mayBeAboutTheirAge(text: string) {
  return worthWaitingFor.test(plainWords(text));
}

export type AgeStep = "stop" | "ask" | "nothing";

/**
 * What a reading does. A plain statement stops anyone, and they can correct it. Anything less
 * asks the one neutral question, which someone nothing is known about gets for a hint as well. A
 * hint says nothing over an adult on record, and someone already asked again is not asked twice.
 */
export function decideAgeStep(input: {
  readonly signal: AgeSignal | undefined;
  readonly status: "unknown" | "adult" | "minor";
  /** The first question is still to come, and will go after this answer whatever this says. */
  readonly firstQuestionDue: boolean;
  /** They have had the one question a sign gets. */
  readonly askedAgain: boolean;
}): AgeStep {
  const { signal, status, firstQuestionDue, askedAgain } = input;
  if (!signal || status === "minor") return "nothing";
  if (signal.kind === "stated") return "stop";
  if (signal.kind === "hint" && status === "adult") return "nothing";
  return firstQuestionDue || askedAgain ? "nothing" : "ask";
}

/** How a stop on a sentence is written down, as against one on their answer to the question. */
export const sentenceStopMethod = "signal";

/**
 * Whether their year of birth can lift a stop. Only one on a sentence, which a reading can get
 * wrong, as their market takes a self-declaration, and once: someone who corrects it and then says
 * it again needs a person to look. An answer to the question stands: see `ageStopKind`.
 */
export function mayCorrectInWords(input: {
  readonly stoppedOnASentence: boolean;
  readonly marketTakesTheirWord: boolean;
  readonly correctedBefore: boolean;
}) {
  return (
    input.stoppedOnASentence &&
    input.marketTakesTheirWord &&
    !input.correctedBefore
  );
}
