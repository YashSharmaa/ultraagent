/**
 * A vote put to a group (decision GR8). Its question and answers are the owner's, or what a model
 * made of their ask, held to what a native poll can carry; it closes at a time in their own zone,
 * never sooner than a couple of minutes or later than a week; and what comes back is counts, never
 * who voted for what. The result is read in code: the most votes wins, and a tie says so. Pure.
 */

export const pollLimits = {
  questionChars: 300,
  optionChars: 100,
  minOptions: 2,
  maxOptions: 10,
  /** A poll that closes sooner than this gives nobody time to vote. */
  minOpenMs: 2 * 60_000,
  /** A poll is a decision for this week. Past it, the room has moved on. */
  maxOpenMs: 7 * 24 * 60 * 60_000,
  /** Where nobody said when, a day. */
  defaultOpenMs: 24 * 60 * 60_000,
} as const;

const oneLine = (text: string, most: number) =>
  text.replaceAll(/\s+/gu, " ").trim().slice(0, most);

export type CleanPoll =
  | {
      readonly ok: true;
      readonly question: string;
      readonly options: readonly string[];
      readonly closesAt: number;
    }
  | {
      readonly ok: false;
      readonly reason: "no_question" | "too_few" | "too_many" | "repeats";
    };

/** A poll's words held to what a native poll carries, and a closing time held to its bounds. */
export function cleanPoll(input: {
  readonly question: string;
  readonly options: readonly string[];
  readonly closesAt?: number | undefined;
  readonly now: number;
}): CleanPoll {
  const question = oneLine(input.question, pollLimits.questionChars);
  if (question === "") return { ok: false, reason: "no_question" };
  const options = input.options
    .map((option) => oneLine(option, pollLimits.optionChars))
    .filter((option) => option !== "");
  if (options.length < pollLimits.minOptions) {
    return { ok: false, reason: "too_few" };
  }
  if (options.length > pollLimits.maxOptions) {
    return { ok: false, reason: "too_many" };
  }
  if (
    new Set(options.map((option) => option.toLowerCase())).size !==
    options.length
  ) {
    return { ok: false, reason: "repeats" };
  }
  const asked = input.closesAt ?? input.now + pollLimits.defaultOpenMs;
  const closesAt = Math.min(
    Math.max(asked, input.now + pollLimits.minOpenMs),
    input.now + pollLimits.maxOpenMs
  );
  return { ok: true, question, options, closesAt };
}

export type PollResult =
  | {
      readonly kind: "winner";
      readonly option: number;
      readonly votes: number;
      readonly voters: number;
    }
  | {
      readonly kind: "tie";
      readonly options: readonly number[];
      readonly votes: number;
      readonly voters: number;
    }
  | { readonly kind: "none" };

/** How a poll came out, from its counts alone. */
export function pollResult(
  counts: readonly number[],
  voters: number
): PollResult {
  const most = Math.max(0, ...counts);
  if (most === 0) return { kind: "none" };
  const top = counts.flatMap((count, index) => (count === most ? [index] : []));
  const [first] = top;
  if (top.length === 1 && first !== undefined) {
    return { kind: "winner", option: first, votes: most, voters };
  }
  return { kind: "tie", options: top, votes: most, voters };
}

/** Counts as a channel reports them, held to the poll's own answers and never below zero. */
export function countsFor(
  options: number,
  counts: readonly number[]
): readonly number[] {
  return Array.from({ length: options }, (_, index) =>
    Math.max(0, Math.trunc(counts[index] ?? 0))
  );
}
