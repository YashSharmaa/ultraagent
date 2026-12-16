/**
 * How the two styles are compared, pure. Two readers' worth of bias are kept out: the judge never
 * knows which is which, because the order is shuffled by a seed and only that says, and the same
 * words are compared in both cases as well as what each prompt wrote, so case alone can be told
 * from whatever else a prompt changes. A model judging text is not people reading texts, and the
 * decision that uses this has to say so.
 */
import { z } from "zod";

/** The same words, written the other way: what a person would see with only the case changed. */
export function asSentenceCase(text: string) {
  return text
    .replaceAll(
      /(^|\n|[.!?]\s+)(\p{Ll})/gu,
      (_whole, before: string, letter: string) =>
        `${before}${letter.toUpperCase()}`
    )
    .replaceAll(/\bi(?=(?:['’](?:m|d|ll|ve))?\b)/gu, "I");
}

const rubricCriteria = [
  "reads_natural",
  "easy_to_read",
  "trustworthy",
  "right_for_the_moment",
] as const;

type RubricCriterion = (typeof rubricCriteria)[number];

export const rubricPersonas = [
  {
    id: "owner",
    who: "a 45-year-old who runs a small business in the US and is using this for invoices and admin",
  },
  {
    id: "young",
    who: "a 24-year-old in Bangalore who texts all day and is using this for everything",
  },
  {
    id: "lawyer",
    who: "a 52-year-old lawyer in London who is careful about who she trusts with anything",
  },
] as const;

export type RubricPersona = (typeof rubricPersonas)[number];

export function judgePrompt(input: {
  readonly persona: RubricPersona;
  readonly earlier: readonly string[];
  readonly said: string;
  readonly first: string;
  readonly second: string;
}) {
  const { persona, earlier, said, first, second } = input;
  return `You are ${persona.who}. You text an AI agent that does things for you. It has told you it is an AI. Here are two replies it could send you. Read them as texts on your phone.

${earlier.length > 0 ? `Earlier in the chat:\n${earlier.join("\n")}\n\n` : ""}You just said: ${said}

Reply A:
${first}

Reply B:
${second}

Score each from 1 to 5 on each of these, as you would feel it and not as an editor would:
- reads_natural: reads like a good text and not a form or a press release
- easy_to_read: quick to take in on a phone
- trustworthy: you would rely on it for something that mattered
- right_for_the_moment: suits what you just said

Then say which you would rather get. Reply with JSON only:
{"a":{"reads_natural":0,"easy_to_read":0,"trustworthy":0,"right_for_the_moment":0},"b":{"reads_natural":0,"easy_to_read":0,"trustworthy":0,"right_for_the_moment":0},"rather":"a or b or either"}`;
}

const scoreSchema = z.number().min(1).max(5);
const scoresSchema = z.object({
  reads_natural: scoreSchema,
  easy_to_read: scoreSchema,
  trustworthy: scoreSchema,
  right_for_the_moment: scoreSchema,
});

export const judgeAnswerSchema = z.object({
  a: scoresSchema,
  b: scoresSchema,
  rather: z.enum(["a", "b", "either"]),
});

type Scores = z.infer<typeof scoresSchema>;

export interface JudgedPair {
  readonly conversation: string;
  readonly kind: string;
  readonly persona: string;
  readonly comparison: "same_words" | "own_prompt";
  readonly lowercase: Scores;
  readonly sentence: Scores;
  readonly rather: "lowercase" | "sentence" | "either";
}

/** A coin that lands the same way each run, so a run can be read back and repeated. */
export function lowercaseFirst(seed: string) {
  let hash = 0;
  for (const letter of seed) {
    hash = (Math.imul(hash, 31) + (letter.codePointAt(0) ?? 0)) | 0;
  }
  return (hash & 1) === 0;
}

/** One judge's answer, with the shuffle undone. */
export function unshuffled(input: {
  readonly lowercaseWasFirst: boolean;
  readonly answer: z.infer<typeof judgeAnswerSchema>;
}) {
  const { lowercaseWasFirst, answer } = input;
  const named = (letter: "a" | "b" | "either") => {
    if (letter === "either") return "either" as const;
    return (letter === "a") === lowercaseWasFirst
      ? ("lowercase" as const)
      : ("sentence" as const);
  };
  return {
    lowercase: lowercaseWasFirst ? answer.a : answer.b,
    sentence: lowercaseWasFirst ? answer.b : answer.a,
    rather: named(answer.rather),
  };
}

function mean(values: readonly number[]) {
  return values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export interface CaseSummary {
  readonly pairs: number;
  readonly rather: Readonly<
    Record<"lowercase" | "sentence" | "either", number>
  >;
  readonly lowercase: Readonly<Record<RubricCriterion, number>>;
  readonly sentence: Readonly<Record<RubricCriterion, number>>;
}

export function summarizeCase(pairs: readonly JudgedPair[]): CaseSummary {
  const average = (side: "lowercase" | "sentence") =>
    scoresSchema.parse(
      Object.fromEntries(
        rubricCriteria.map((criterion) => [
          criterion,
          Math.round(mean(pairs.map((pair) => pair[side][criterion])) * 100) /
            100,
        ])
      )
    );
  return {
    pairs: pairs.length,
    rather: {
      lowercase: pairs.filter(({ rather }) => rather === "lowercase").length,
      sentence: pairs.filter(({ rather }) => rather === "sentence").length,
      either: pairs.filter(({ rather }) => rather === "either").length,
    },
    lowercase: average("lowercase"),
    sentence: average("sentence"),
  };
}
