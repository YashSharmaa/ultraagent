/**
 * The wire format of `POST /v1/systemone`, read from TypeSafe's own OpenAPI spec on 2026-11-06.
 * Questions go in the order they are given, with the names they are given, because honest
 * names in a fixed order are what was measured.
 */
import { z } from "zod";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideResult,
  LlmContentPart,
  LlmMessage,
} from "@core/ports/llm";
import { questionWords } from "@core/ports/llm";

/** Long enough for any real message, and well inside the model's 64k tokens a request. */
const latestMessageChars = 24_000;
const earlierMessageChars = 4000;

const noulAnswerSchema = z.looseObject({
  type: z.literal("noul"),
  noul: z.number(),
});
const choiceAnswerSchema = z.looseObject({
  type: z.literal("choice"),
  choice: z.string(),
  confidence: z.number().optional(),
  probabilities: z.record(z.string(), z.number()).optional(),
});
const scoreAnswerSchema = z.looseObject({
  type: z.literal("score"),
  score: z.number(),
  confidence: z.number().optional(),
  probabilities: z.record(z.string(), z.number()).optional(),
});

export const systemOneResponseSchema = z.object({
  model: z.string(),
  answers: z.record(
    z.string(),
    z.union([
      noulAnswerSchema,
      choiceAnswerSchema,
      scoreAnswerSchema,
      z.looseObject({ type: z.string() }),
    ])
  ),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
  }),
});

function questionOnWire(asked: DecideQuestion) {
  // The registered texts' words, as the question carries them (decision PRG81).
  const question = questionWords(asked);
  switch (question.kind) {
    case "choice":
      return {
        type: "choice",
        instructions: question.prompt,
        criteria: Object.fromEntries(
          question.options.map((option) => [
            option.value,
            option.description ?? null,
          ])
        ),
      };
    case "score":
      return {
        type: "score",
        instructions: question.prompt,
        criteria: question.levels,
      };
    default:
      // Undefined fields are left out when this becomes JSON.
      return {
        type: "noul",
        instructions: question.prompt,
        criteria:
          question.whenTrue === undefined && question.whenFalse === undefined
            ? undefined
            : {
                true: question.whenTrue ?? null,
                false: question.whenFalse ?? null,
              },
      };
  }
}

function textOf(parts: readonly LlmContentPart[]) {
  return parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
}

function imageOf(message: LlmMessage | undefined) {
  return message?.content.find(
    (part): part is Extract<LlmContentPart, { type: "image" }> =>
      part.type === "image"
  );
}

/** The opaque name a picture goes by in `state`. It never leaves the request it is in. */
const pictureReference = "picture-1";
/** The multipart part holding it. */
const picturePart = "picture";

/**
 * What a person would look at, with named fields. Everything since we last spoke is the latest
 * message, because that is what the questions are scoped to and a burst is one thought. An empty
 * list can be read as a signal, so what there is none of is left out.
 */
function stateOf(input: readonly LlmMessage[]) {
  const said = input.filter(
    (message): message is Extract<LlmMessage, { role: "user" | "assistant" }> =>
      message.role === "user" || message.role === "assistant"
  );
  const lastOurs = said.findLastIndex(({ role }) => role === "assistant");
  const earlier = said.slice(0, lastOurs + 1).map((message) => ({
    from: message.role === "user" ? "user" : "assistant",
    text: textOf(message.content).slice(0, earlierMessageChars),
  }));
  const latest = said.slice(lastOurs + 1);
  const words = latest
    .map((message) => textOf(message.content))
    .filter((text) => text !== "")
    .join("\n")
    .slice(0, latestMessageChars);
  const history = earlier.length > 0 ? { earlier_messages: earlier } : {};
  if (!imageOf(latest.at(-1))) return { ...history, latest_message: words };
  // A note that a picture came with no words is not a caption.
  return /^\[[^\]]*\]$/u.test(words) || words === ""
    ? { ...history, picture: pictureReference }
    : { ...history, caption: words, picture: pictureReference };
}

export interface SystemOneRequest {
  readonly body: BodyInit;
  /** What it asks, as JSON text, for the last check before it leaves: with a picture, the form's
   * request part, so that check reads it too. */
  readonly text: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly carriesImage: boolean;
}

/**
 * A picture goes as a file part, which the docs recommend over base64: it is the file as it is,
 * and a third smaller. Anything but PNG or JPEG would be refused, so it fails here, for free.
 */
export async function systemOneRequest(input: {
  readonly model: string;
  readonly messages: readonly LlmMessage[];
  readonly questions: readonly DecideQuestion[];
}): Promise<SystemOneRequest> {
  const body = {
    model: input.model,
    state: stateOf(input.messages),
    questions: Object.fromEntries(
      input.questions.map((question) => [question.id, questionOnWire(question)])
    ),
  };
  const image = imageOf(input.messages.at(-1));
  if (!image) {
    const text = JSON.stringify(body);
    return {
      body: text,
      text,
      headers: { "content-type": "application/json" },
      carriesImage: false,
    };
  }
  const request = JSON.stringify({
    ...body,
    assets: { [pictureReference]: { type: "image", part: picturePart } },
  });
  const form = new FormData();
  form.append("request", new Blob([request], { type: "application/json" }));
  form.append(
    picturePart,
    new Blob([Uint8Array.from(image.bytes)], { type: image.mediaType }),
    "picture"
  );
  // As bytes, written before the request starts. Node 24's fetch (undici 7) writes a FormData body
  // from a task of its own, which throws where no caller can catch it when a stop or the attempt's
  // time limit closes the request first, and a server ends on that (decision CI3). The type
  // carries the boundary the bytes were written with.
  const encoded = new Response(form);
  return {
    body: new Uint8Array(await encoded.arrayBuffer()),
    text: request,
    headers: {
      "content-type": encoded.headers.get("content-type") ?? "",
      "typesafe-danger-zone-images": "true",
    },
    carriesImage: true,
  };
}

/** Only what the vendor answered, under the name it was asked by. A failed call is not a no. */
export function systemOneResult(
  parsed: z.infer<typeof systemOneResponseSchema>
): DecideResult {
  const answers = Object.entries(parsed.answers).flatMap(
    ([id, raw]): readonly DecideAnswer[] => {
      const noul = noulAnswerSchema.safeParse(raw);
      if (noul.success) {
        return [
          {
            id,
            value: noul.data.noul >= 0.5,
            probability: noul.data.noul,
          },
        ];
      }
      const choice = choiceAnswerSchema.safeParse(raw);
      if (choice.success) {
        return [
          {
            id,
            value: choice.data.choice,
            probability: choice.data.confidence,
            options: choice.data.probabilities,
          },
        ];
      }
      const score = scoreAnswerSchema.safeParse(raw);
      return score.success
        ? [
            {
              id,
              value: String(Math.round(score.data.score)),
              score: score.data.score,
              probability: score.data.confidence,
              options: score.data.probabilities,
            },
          ]
        : [];
    }
  );
  return {
    answers,
    model: parsed.model,
    asked: "one_judgment",
    usage: {
      inputTokens: parsed.usage.input_tokens,
      cachedInputTokens: 0,
      outputTokens: parsed.usage.output_tokens,
    },
  };
}

/**
 * Its words for an account with nothing left. We have never seen TypeSafe say this, so this is
 * what the other vendors say, and a rate limit reads as a rate limit until someone sees one.
 */
export function saysOutOfCredit(body: string) {
  return /\b(?:insufficient[ _](?:credit|quota|funds|balance)|out of credit|credit balance|billing (?:hard )?limit|payment required)\b/iu.test(
    body
  );
}

/** Who may be named in a request. Nothing about a person, or a call that looks like one. */
export const identityFields = [
  "user",
  "metadata",
  "safety_identifier",
] as const;
