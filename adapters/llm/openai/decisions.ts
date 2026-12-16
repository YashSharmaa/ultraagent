/**
 * The wire format of `POST /v1/decisions`, which the AI SDK does not cover. The one line of our own
 * it writes into the evidence, where a file stood, is the prompt registry's
 * (`wire-note/file-attached`, registry batch 6's cold check, decision PRG201), read only for a call
 * whose evidence holds a file.
 */
import { z } from "zod";
import { PortError, registryWordsMissing } from "@core/ports/common";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideRequest,
  DecideResult,
  LlmContentPart,
  LlmMessage,
} from "@core/ports/llm";
import { registeredWords } from "@core/ports/registered-text";
import type {
  RegisteredText,
  RegistryWords,
} from "@core/ports/registered-text";

const usageSchema = z.object({
  input_tokens: z.number().default(0),
  input_tokens_details: z
    .object({
      cached_tokens: z.number().default(0),
      // Billed at Luna's cache-write rate when Decisions reports it (observability plan 3.3.3).
      cache_write_tokens: z.number().optional(),
    })
    .optional(),
  output_tokens: z.number().default(0),
});

export const decisionResponseSchema = z.object({
  answers: z.array(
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
  ),
  usage: usageSchema.optional(),
  /** The model that answered, where the response names one. */
  model: z.string().optional(),
});

function imageUrl(part: Extract<LlmContentPart, { type: "image" }>) {
  const base64 = Buffer.from(part.bytes).toString("base64");
  return `data:${part.mediaType};base64,${base64}`;
}

/**
 * Whether a decision's evidence holds a file, whose line is the registry's: only such a call reads
 * the registry's words, so every other call goes as it always did.
 */
export function decisionNeedsWords(request: DecideRequest) {
  return request.input.some(
    (message) =>
      message.role === "user" &&
      message.content.some((part) => part.type === "file")
  );
}

/**
 * The line where a file stood: Decisions takes no files, so it says one was attached, and its type,
 * so the model does not assume it saw one. The registry's words, the file part's own media type in
 * the seed's `port-read` slot, as this port read it off the request (decision PRG214); a type the
 * slot cannot hold (a line break, a sentence, past its cap) fails the fill, and nothing is sent.
 */
function fileLine(words: RegistryWords | undefined, mediaType: string) {
  if (words === undefined) {
    throw new PortError(
      registryWordsMissing,
      "The line where a file stood is not in reach of this call, so it does not go.",
      { retryable: false }
    );
  }
  return registeredWords(
    words.text("wire-note/file-attached", { media: mediaType })
  );
}

function userContent(
  parts: readonly LlmContentPart[],
  words: RegistryWords | undefined
) {
  return parts.map((part) => {
    if (part.type === "text") return { type: "input_text", text: part.text };
    if (part.type === "image") {
      // How closely to look, where the caller said (MVQ4); left out, the API decides.
      return {
        type: "input_image",
        image_url: imageUrl(part),
        detail: part.detail,
      };
    }
    return { type: "input_text", text: fileLine(words, part.mediaType) };
  });
}

function textOf(parts: readonly LlmContentPart[]) {
  return parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
}

/** Evidence in the shape Decisions takes. Tool messages have no call here, so they go. */
function decisionInput(
  messages: readonly LlmMessage[],
  words: RegistryWords | undefined
) {
  return messages.flatMap((message) => {
    switch (message.role) {
      case "user":
        return [{ role: "user", content: userContent(message.content, words) }];
      case "assistant":
        return [
          {
            role: "assistant",
            content: textOf(message.content).map((text) => ({
              type: "output_text",
              text,
            })),
          },
        ];
      case "system":
        return [
          {
            role: "developer",
            // Registered text (PRG40): its words, as the registry filled them; a part that is not
            // registered text is refused, never sent empty (PRG40).
            content: message.content.map((part) => ({
              type: "input_text",
              text: registeredWords(part.text),
            })),
          },
        ];
      default:
        return [];
    }
  });
}

/**
 * A predicate's terms as Decisions reads them, in its one instruction: the question, then what a
 * yes and a no mean, "anything else." where a yes has words and a no has none. The same flattening
 * as the route's schema (`spokenPrompt`), the vendor's shape of words registered already (PRG81,
 * PRG191), so it takes them as registered text and writes none of its own but the labels.
 */
function predicateInstructions(
  prompt: RegisteredText,
  whenTrue: RegisteredText | undefined,
  whenFalse: RegisteredText | undefined
) {
  const asked = registeredWords(prompt);
  if (whenTrue === undefined) return asked;
  const no = whenFalse === undefined ? undefined : registeredWords(whenFalse);
  return `${asked} True means: ${registeredWords(whenTrue)} False means: ${no ?? "anything else."}`;
}

/**
 * A question as Decisions takes it: the registered texts' words, as the question carries them, in
 * the fields `questionWords` would give them (decision PRG81), and a predicate's terms flattened.
 */
function decisionQuestion(asked: DecideQuestion) {
  switch (asked.kind) {
    case "choice":
      return {
        type: "choice",
        name: asked.id,
        instructions: asked.prompt.text,
        choices: asked.options.map((option) => ({
          value: option.value,
          description: option.description?.text,
        })),
      };
    // Decisions has no scale, so each level is a choice, and the chance of each comes back.
    case "score":
      return {
        type: "choice",
        name: asked.id,
        instructions: asked.prompt.text,
        choices: asked.levels.map((level, index) => ({
          value: String(index),
          description: level.text,
        })),
      };
    default:
      return {
        type: "predicate",
        name: asked.id,
        instructions: predicateInstructions(
          asked.prompt,
          asked.whenTrue,
          asked.whenFalse
        ),
      };
  }
}

/**
 * Which `prompt_cache_key` a call carries decides how fast it comes back. Measured 2026-11-05
 * from one laptop: about 90 ms of server time on some keys and about 300 ms on others, the same
 * on the same key for half an hour at a time, on the same question and with no key at all
 * landing on the slow ones. Which keys are fast moves over hours. Decisions' shared input is
 * under the 1,024 tokens that caching needs, so a key buys nothing else, and moving costs
 * nothing. So a key that has been slow twice running is left for the next.
 */
const slowProcessingMs = 220;
const slowRunsBeforeMoving = 2;
const keysToMoveThrough = 12;

export class DecisionKeys {
  readonly #standing = new Map<string, { offset: number; slowRuns: number }>();

  /** The key to send now, for the key a caller named. */
  keyFor(named: string) {
    const offset = this.#standing.get(named)?.offset ?? 0;
    return offset === 0 ? named : `${named}-${String(offset)}`;
  }

  /** How long the server says it took. A slow network says nothing about a key. */
  note(named: string, processingMs: number) {
    if (!Number.isFinite(processingMs)) return;
    const standing = this.#standing.get(named) ?? { offset: 0, slowRuns: 0 };
    standing.slowRuns =
      processingMs > slowProcessingMs ? standing.slowRuns + 1 : 0;
    if (standing.slowRuns >= slowRunsBeforeMoving) {
      standing.offset = (standing.offset + 1) % keysToMoveThrough;
      standing.slowRuns = 0;
    }
    this.#standing.set(named, standing);
  }
}

/**
 * The request's body. `words` are the registry's for this call, which only evidence with a file in
 * it needs (`decisionNeedsWords`); a file with none in reach is no call.
 */
export function decisionBody(
  request: DecideRequest,
  model: string,
  words?: RegistryWords
) {
  // Undefined fields are left out when this becomes JSON.
  return {
    model,
    input: decisionInput(request.input, words),
    questions: request.questions.map(decisionQuestion),
    prompt_cache_key: request.promptCacheKey,
  };
}

/**
 * The answers as the port reads them, and which model gave them: the one the response names, or the
 * one asked for, so a judge's verdict can say which model reached it (ES-PRODUCT-JUDGE). A predicate
 * is true at even odds. A refused question has no value, and says it was refused.
 */
export function decisionResult(
  parsed: z.infer<typeof decisionResponseSchema>,
  askedModel?: string
): DecideResult {
  const answers = parsed.answers.flatMap((answer): readonly DecideAnswer[] => {
    if (!answer.name) return [];
    if (answer.type === "refusal") {
      return [{ id: answer.name, value: "", refused: true }];
    }
    if (answer.type === "choice" && answer.choice !== undefined) {
      return [
        {
          id: answer.name,
          value: answer.choice,
          probability: answer.confidence,
          options: answer.probabilities
            ? Object.fromEntries(
                answer.probabilities.map(({ value, probability }) => [
                  value,
                  probability,
                ])
              )
            : undefined,
        },
      ];
    }
    if (answer.type === "predicate" && answer.probability !== undefined) {
      return [
        {
          id: answer.name,
          value: answer.probability >= 0.5,
          probability: answer.probability,
        },
      ];
    }
    return [];
  });
  return {
    answers,
    usage: {
      inputTokens: parsed.usage?.input_tokens ?? 0,
      cachedInputTokens: parsed.usage?.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: parsed.usage?.output_tokens ?? 0,
    },
    model: parsed.model ?? askedModel,
  };
}
