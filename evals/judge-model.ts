/**
 * The judge every eval grades with, on our own `judge` route. It is a decision model the framework
 * can drive, and every question it is handed goes through the dev market's port, so it reaches only
 * the vendors that market's chain names, with its own keys, and never a gateway. A question type the
 * port has no form for is refused, as the framework expects, and not answered some other way.
 */
import { slotFromEvalCase } from "@core/control-plane/registry/slot-text";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { measuredSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmPort } from "@core/ports/llm";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { fixturePrompts } from "@tests/helpers/registered-text";

const market = "dev";

/** The judge's words as deployed: an eval reads the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(measuredSeeds).view();

const inputSchema = z.union([z.string(), z.json()]);
const questionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("boolean"),
    instructions: inputSchema.nullish(),
    criteria: z
      .object({ true: inputSchema.nullish(), false: inputSchema.nullish() })
      .optional(),
  }),
  z.object({
    type: z.literal("choice"),
    instructions: inputSchema.nullish(),
    criteria: z.record(z.string(), inputSchema.nullable()),
  }),
  z.object({
    type: z.literal("score"),
    instructions: inputSchema.nullish(),
    criteria: z.array(inputSchema.nullable()),
  }),
]);
const optionsSchema = z.looseObject({
  state: z.array(
    z.union([
      z.looseObject({ type: z.literal("text"), text: z.string() }),
      z.looseObject({ type: z.literal("json"), value: z.json() }),
    ])
  ),
  questions: z.record(z.string(), questionSchema),
  abortSignal: z.instanceof(AbortSignal).optional(),
});

function asText(value: z.infer<typeof inputSchema> | null | undefined) {
  if (value === null || value === undefined) return undefined;
  return z.string().safeParse(value).data ?? JSON.stringify(value);
}

function asQuestion(
  id: string,
  question: z.infer<typeof questionSchema>
): DecideQuestion {
  // The eval files' own words, each kind one seed of their words alone (decision PRG84). Only a
  // yes or no is answered: a choice or a score has no seed, and is refused as the framework expects.
  if (question.type !== "boolean") {
    throw new Error(
      `The eval judge answers yes or no questions only, not ${question.type}.`
    );
  }
  const instructions = asText(question.instructions) ?? "Decide.";
  const whenTrue = asText(question.criteria?.true);
  const whenFalse = asText(question.criteria?.false);
  if (whenTrue === undefined && whenFalse === undefined) {
    const asked = seedPrompts.question("question/eval.framework.boolean", {
      instructions: slotFromEvalCase(instructions),
    });
    return { id, kind: "predicate", prompt: asked.prompt };
  }
  if (whenTrue === undefined || whenFalse === undefined) {
    throw new Error(
      "The eval judge reads a yes or no with both of its meanings, or neither."
    );
  }
  const asked = seedPrompts.question(
    "question/eval.framework.boolean-criteria",
    {
      instructions: slotFromEvalCase(instructions),
      when_true: slotFromEvalCase(whenTrue),
      when_false: slotFromEvalCase(whenFalse),
    }
  );
  return {
    id,
    kind: "predicate",
    prompt: asked.prompt,
    whenTrue: asked.whenTrue,
    whenFalse: asked.whenFalse,
  };
}

function asAnswer(question: DecideQuestion, answer: DecideAnswer | undefined) {
  if (!answer || answer.refused) return { type: "refusal" as const };
  switch (question.kind) {
    case "predicate":
      return {
        type: "boolean" as const,
        probability: answer.probability ?? (answer.value === true ? 1 : 0),
      };
    case "choice":
      return {
        type: "choice" as const,
        choice: String(answer.value),
        probabilities: answer.options,
      };
    default:
      return { type: "score" as const, score: answer.score ?? 0 };
  }
}

let port: LlmPort | undefined;
function judgePort() {
  port ??= createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
    // composition alone (PRG98).
    measuredPrompts: fixturePrompts,
  }).stackFor(market, { asDeployment: true }).llm;
  return port;
}

export function judgeModel() {
  return {
    specificationVersion: "v4" as const,
    provider: "route",
    modelId: "judge",
    supportedQuestionTypes: ["boolean"] as const,
    async doDecide(given: z.input<typeof optionsSchema>) {
      const options = optionsSchema.parse(given);
      const questions = Object.entries(options.questions).map(
        ([id, question]) => asQuestion(id, question)
      );
      const text = options.state
        .map((part) =>
          "text" in part ? part.text : JSON.stringify(part.value)
        )
        .join("\n");
      const result = await judgePort().decide(
        {
          route: "judge",
          family: "judge",
          input: [{ role: "user", content: [{ type: "text", text }] }],
          questions,
          oneJudgment: questions,
          // Made-up eval words only, never a person's.
          holdsNoPersonWords: true,
        },
        {
          market,
          signal: options.abortSignal ?? AbortSignal.timeout(30_000),
          correlationHash: "eval-judge",
        }
      );
      return {
        answers: Object.fromEntries(
          questions.map((question) => [
            question.id,
            asAnswer(
              question,
              result.answers.find(({ id }) => id === question.id)
            ),
          ])
        ),
        usage: {
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        },
        warnings: [],
      };
    },
  };
}
