/**
 * Jev on a scripted lane's front (decision RTD1). In production Jev is first on the message and
 * judge chains (`decideChains` in `config/models.ts`), and since ARM1 a question `armsCounted`
 * names counts an answer only from the arms its row lists, Jev for every row: the failover's answer
 * to it is no reading. A lane whose fakes answer only the OpenAI Decisions wire would read each of
 * those as Jev down. So a call that asks any question the table names is answered here as Jev, by
 * the lane's own scripted Decisions answers (its `decisions`, handed the call in that wire's shape),
 * each read back in Jev's wire, and every other call fails as Jev down, so the chain's next, the
 * lane's Decisions wire, answers it as it always has (e2e-gate's way, OA20). Nothing a scenario
 * asserts is touched: the answers are the lane's own.
 */
import { z } from "zod";
import { armsCounted } from "../../config/settings.ts";
import { promptSeeds } from "../../config/prompts/seeds.ts";

/** The wire name of each question `armsCounted` names; one ending `_` is numbered after it. */
const countedWireIds = promptSeeds.flatMap((seed) =>
  Object.hasOwn(armsCounted, seed.id) && seed.question !== undefined
    ? [seed.question.questionId]
    : []
);

/** Whether a question asked by this wire name is one `armsCounted` names. */
export function isCountedQuestion(asked: string) {
  return countedWireIds.some((id) =>
    id.endsWith("_")
      ? asked.startsWith(id) && /^\d+$/u.test(asked.slice(id.length))
      : asked === id
  );
}

const jevQuestionSchema = z.looseObject({
  type: z.string(),
  instructions: z.string().default(""),
  criteria: z.unknown().optional(),
});
const jevBodySchema = z.looseObject({
  model: z.string().catch("jev"),
  state: z
    .looseObject({
      earlier_messages: z
        .array(z.looseObject({ from: z.string(), text: z.string() }))
        .optional(),
      latest_message: z.string().optional(),
      caption: z.string().optional(),
    })
    .catch({}),
  questions: z.record(z.string(), jevQuestionSchema),
});
type JevBody = z.infer<typeof jevBodySchema>;

const decisionsAnswersSchema = z.looseObject({
  answers: z
    .array(
      z.looseObject({
        type: z.string(),
        name: z.string().optional(),
        choice: z.string().optional(),
        confidence: z.number().optional(),
        probability: z.number().optional(),
        probabilities: z
          .array(z.looseObject({ value: z.string(), probability: z.number() }))
          .optional(),
      })
    )
    .catch([]),
});

const yesNoSchema = z
  .looseObject({
    true: z.string().nullable().optional(),
    false: z.string().nullable().optional(),
  })
  .optional()
  .catch(undefined);
const optionsSchema = z.record(z.string(), z.string().nullable()).catch({});
const levelsSchema = z.array(z.string()).catch([]);

/** The request's JSON, a picture's form included (its `request` part). */
async function jevBodyOf(body: Uint8Array<ArrayBuffer>, contentType: string) {
  if (!contentType.startsWith("multipart/form-data")) {
    return jevBodySchema.parse(JSON.parse(new TextDecoder().decode(body)));
  }
  const form = await new Response(body, {
    headers: { "content-type": contentType },
  }).formData();
  const part = form.get("request");
  const text = part instanceof Blob ? await part.text() : String(part);
  return jevBodySchema.parse(JSON.parse(text));
}

/**
 * The call as the Decisions wire carries it (`decisionBody`, `adapters/llm/openai/decisions.ts`):
 * what was said before as messages, then the latest, and each question with its terms flattened as
 * that adapter flattens them, so a lane's scripted answers read the same words.
 */
function asDecisionsBody(jev: JevBody) {
  const input = [
    ...(jev.state.earlier_messages ?? []).map((message) =>
      message.from === "assistant"
        ? {
            role: "assistant",
            content: [{ type: "output_text", text: message.text }],
          }
        : {
            role: "user",
            content: [{ type: "input_text", text: message.text }],
          }
    ),
    {
      role: "user",
      content: [
        {
          type: "input_text",
          text: jev.state.latest_message ?? jev.state.caption ?? "",
        },
      ],
    },
  ];
  const questions = Object.entries(jev.questions).map(([name, question]) => {
    if (question.type === "choice") {
      return {
        type: "choice",
        name,
        instructions: question.instructions,
        choices: Object.entries(optionsSchema.parse(question.criteria)).map(
          ([value, description]) => ({
            value,
            description: description ?? undefined,
          })
        ),
      };
    }
    if (question.type === "score") {
      return {
        type: "choice",
        name,
        instructions: question.instructions,
        choices: levelsSchema
          .parse(question.criteria)
          .map((description, at) => ({ value: String(at), description })),
      };
    }
    const terms = yesNoSchema.parse(question.criteria);
    return {
      type: "predicate",
      name,
      instructions:
        terms?.true === undefined || terms.true === null
          ? question.instructions
          : `${question.instructions} True means: ${terms.true} False means: ${terms.false ?? "anything else."}`,
    };
  });
  return { model: jev.model, input, questions };
}

/** One answer as Jev's wire gives it (`systemOneResponseSchema`). */
type JevAnswer =
  | { readonly type: "noul"; readonly noul: number }
  | {
      readonly type: "choice";
      readonly choice: string;
      readonly confidence: number | undefined;
      readonly probabilities: Readonly<Record<string, number>> | undefined;
    }
  | {
      readonly type: "score";
      readonly score: number;
      readonly confidence: number | undefined;
      readonly probabilities: Readonly<Record<string, number>> | undefined;
    };

/** Jev down: the chain goes on to the next arm. */
const jevDown = () => Response.json({ detail: "down" }, { status: 503 });

/** The lane's Decisions answers in Jev's wire (`systemOneResponseSchema`), by question. */
function asJevAnswers(
  jev: JevBody,
  decisions: z.infer<typeof decisionsAnswersSchema>
) {
  const answers: Record<string, JevAnswer> = {};
  for (const answer of decisions.answers) {
    const asked =
      answer.name === undefined ? undefined : jev.questions[answer.name];
    if (asked === undefined || answer.name === undefined) continue;
    const probabilities =
      answer.probabilities === undefined
        ? undefined
        : Object.fromEntries(
            answer.probabilities.map(({ value, probability }) => [
              value,
              probability,
            ])
          );
    if (answer.type === "predicate" && answer.probability !== undefined) {
      answers[answer.name] = { type: "noul", noul: answer.probability };
    } else if (answer.type === "choice" && answer.choice !== undefined) {
      answers[answer.name] =
        asked.type === "score"
          ? {
              type: "score",
              score: Number(answer.choice),
              confidence: answer.confidence,
              probabilities,
            }
          : {
              type: "choice",
              choice: answer.choice,
              confidence: answer.confidence,
              probabilities,
            };
    }
  }
  return {
    model: jev.model,
    answers,
    usage: { input_tokens: 0, output_tokens: 0 },
  };
}

/**
 * Jev's answer to one call on a lane's front: a call asking a question `armsCounted` names is
 * answered by `decisions` (the lane's own Decisions wire, handed the call's body in that wire's
 * shape), and any other call, or one the lane's Decisions wire fails, is Jev down, so the chain
 * goes on to that wire as before.
 */
export async function laneJevAnswer(input: {
  readonly body: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
  readonly decisions: (text: string) => Promise<Response>;
}): Promise<Response> {
  const jev = await jevBodyOf(input.body, input.contentType).catch(
    () => undefined
  );
  if (
    jev === undefined ||
    !Object.keys(jev.questions).some(isCountedQuestion)
  ) {
    return jevDown();
  }
  const answered = await input.decisions(JSON.stringify(asDecisionsBody(jev)));
  if (!answered.ok) return jevDown();
  const parsed = decisionsAnswersSchema.safeParse(
    await answered.json().catch(() => undefined)
  );
  return parsed.success
    ? Response.json(asJevAnswers(jev, parsed.data))
    : jevDown();
}
