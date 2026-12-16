/**
 * Fast classification through ordinary structured output, for any vendor. It is slower
 * than a dedicated endpoint, and a slow answer can still put a reaction on a message.
 */
import { z } from "zod";
import { PortError } from "../common";
import type { DecideAnswer, DecideQuestion } from "../llm";
import { questionWords } from "../llm";
import { registeredWords } from "../registered-text";
import type { RegistryWords } from "../registered-text";
import type { RouteCall } from "./model";
import { decisionFrame } from "./notes";

function optionsOf(question: Exclude<DecideQuestion, { kind: "predicate" }>) {
  return question.kind === "choice"
    ? question.options.map((option) => option.value)
    : question.levels.map((_level, index) => String(index));
}

/** A scale's levels and what a yes means, for a vendor that only reads the question. */
function spokenPrompt(asked: DecideQuestion) {
  // The registered texts' words, as the question carries them (decision PRG81).
  const question = questionWords(asked);
  if (question.kind === "score") {
    const levels = question.levels.map(
      (level, index) => `${String(index)}: ${level}`
    );
    return `${question.prompt} ${levels.join(" ")}`;
  }
  if (question.kind === "predicate" && question.whenTrue) {
    return `${question.prompt} True means: ${question.whenTrue} False means: ${question.whenFalse ?? "anything else."}`;
  }
  return question.prompt;
}

/** The questions as a schema. */
export function decisionSchema(questions: readonly DecideQuestion[]) {
  return {
    type: "object" as const,
    additionalProperties: false,
    required: questions.map((question) => question.id),
    properties: Object.fromEntries(
      questions.map((question) => [
        question.id,
        question.kind === "predicate"
          ? { type: "boolean" as const, description: spokenPrompt(question) }
          : {
              type: "string" as const,
              enum: optionsOf(question),
              description: spokenPrompt(question),
            },
      ])
    ),
  };
}

/**
 * The conversation as the provider takes it, behind the route's own framing line. The line goes on
 * the provider's prompt and never on a port message, so it is no system part a caller hands in
 * (registry batch 2, PRG42); its words are the registry's (`wire-note/decision-frame`, registry
 * batch 6, PRG191), read from the words this call was handed, and a call with none does not go.
 * How a question's terms are spoken in its schema (`spokenPrompt`'s labels, and "anything else."
 * where a yes has words and a no has none) is this port's wire format, as the field names are.
 */
export function decisionPrompt(
  prompt: RouteCall["prompt"],
  words: RegistryWords | undefined
): RouteCall["prompt"] {
  return [
    { role: "system", content: registeredWords(decisionFrame(words)) },
    ...prompt,
  ];
}

const answersSchema = z.record(z.string(), z.union([z.string(), z.boolean()]));

function fits(question: DecideQuestion, value: string | boolean) {
  return question.kind === "predicate"
    ? value === true || value === false
    : optionsOf(question).some((option) => option === value);
}

function parsed(text: string) {
  try {
    return answersSchema.parse(JSON.parse(text));
  } catch {
    // Never the parser's own message: it quotes what the model wrote.
    throw new PortError(
      "llm.unreadable_decision",
      "The model did not answer in the schema it was given.",
      { retryable: true }
    );
  }
}

/** What fits the question. Anything else simply has no answer. */
export function decisionAnswers(
  text: string,
  questions: readonly DecideQuestion[]
): readonly DecideAnswer[] {
  const answers = parsed(text);
  return questions.flatMap((question): readonly DecideAnswer[] => {
    const value = answers[question.id];
    return value !== undefined && fits(question, value)
      ? [{ id: question.id, value }]
      : [];
  });
}
