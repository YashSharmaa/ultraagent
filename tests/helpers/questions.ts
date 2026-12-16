/**
 * A quick question a test words for itself: a seed made in memory from its words and filled by a
 * snapshot of that seed alone, so what a port is handed is registered text, as production hands it
 * (decision PRG81). For a test of a port, an adapter or a fake, whose question is not a product's.
 * A product question is read from `seedPrompts` (`tests/helpers/prompts.ts`) instead.
 */
import { z } from "zod";
import { seedsOf } from "@core/control-plane/registry/seed";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { questionWords } from "@core/ports/llm";
import type { DecideQuestion, QuestionWords } from "@core/ports/llm";
import { isRegistered } from "@core/ports/registered-text";
import { keepFixture } from "./registered-text";

/** The seed's terms for these words. A field left undefined is left out of its JSON. */
function termsOf(words: QuestionWords) {
  if (words.kind === "predicate") {
    return {
      kind: "predicate",
      questionId: "test_question",
      whenTrue: words.whenTrue,
      whenFalse: words.whenFalse,
    };
  }
  if (words.kind === "choice") {
    return {
      kind: "choice",
      questionId: "test_question",
      options: words.options,
    };
  }
  return { kind: "score", questionId: "test_question", levels: words.levels };
}

/** One question with exactly these words and this id, as registered text. */
export function testQuestion(words: QuestionWords): DecideQuestion {
  const id = "question/test.asked";
  const front = {
    id,
    kind: "question",
    version: 1,
    class: "behaviour",
    owner: { code: "tests/helpers/questions.ts", person: "founders" },
    question: termsOf(words),
  };
  const read = seedsOf([
    {
      path: "question/test.asked.md",
      text: `---\n${JSON.stringify(front)}\n---\n${words.prompt}\n`,
    },
  ]);
  if (!read.ok) {
    throw new Error(`A test question does not read: ${read.issues.join("; ")}`);
  }
  for (const seed of read.seeds) keepFixture(seed);
  const asked = seedSnapshot(read.seeds).view().question(id);
  if (words.kind === "predicate") {
    return {
      id: words.id,
      kind: "predicate",
      prompt: asked.prompt,
      whenTrue: asked.whenTrue,
      whenFalse: asked.whenFalse,
    };
  }
  if (words.kind === "choice") {
    return {
      id: words.id,
      kind: "choice",
      prompt: asked.prompt,
      options: asked.options ?? [],
    };
  }
  return {
    id: words.id,
    kind: "score",
    prompt: asked.prompt,
    levels: asked.levels ?? [],
  };
}

/** What a golden test keeps as JSON: questions, lists of them, cache keys and lines. */
export type Recordable =
  | DecideQuestion
  | string
  | number
  | null
  | undefined
  | readonly Recordable[]
  | { readonly [key: string]: Recordable };

/** The same, each question put as its words on the wire. */
type Recorded =
  | QuestionWords
  | string
  | number
  | null
  | undefined
  | readonly Recorded[]
  | { readonly [key: string]: Recorded };

/** A quick question, as the registry's view makes one: a question's kind and a registered prompt. */
const askedQuestion = z.looseObject({
  kind: z.enum(["predicate", "choice", "score"]),
  prompt: z.custom((value) => isRegistered(value)),
});

function isQuestion(value: Recordable): value is DecideQuestion {
  return askedQuestion.safeParse(value).success;
}

function isList(value: Recordable): value is readonly Recordable[] {
  return Array.isArray(value);
}

function wordsIn(value: Recordable): Recorded {
  if (value === null || value === undefined) return value;
  if (isQuestion(value)) return questionWords(value);
  if (isList(value)) return value.map((item) => wordsIn(item));
  const plain = z.string().or(z.number()).safeParse(value);
  if (plain.success) return plain.data;
  // What is left is a record of the same, which the type says and the parse only reads.
  const fields = z
    .record(
      z.string(),
      z.custom<Recordable>(() => true)
    )
    .parse(value);
  return Object.fromEntries(
    Object.entries(fields).map(([key, item]) => [key, wordsIn(item)])
  );
}

/**
 * The JSON a golden test keeps, each question in it put as its words: registered text never
 * serialises itself (decision PRG81), so a record is written and read this way.
 */
export function recordedJson(value: Recordable): string {
  return JSON.stringify(wordsIn(value) ?? null);
}
