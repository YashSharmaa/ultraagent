/**
 * What OpenRouter's chat completions can carry of a call, read before anything is sent (decision
 * ORF1). Chat completions takes a picture in a person's message, and nothing but text in a tool's
 * result: the SDK writes a picture a tool returned (a video's stills, a code machine's plot, a
 * browser's screenshot) into that text as JSON, so the model would read the picture's bytes as
 * words, at many thousands of tokens, and never see it. Any file but a picture would go to
 * OpenRouter's own file handling, which the declaration does not cover. Such a call is this model's
 * failure alone, before it is sent and unbilled: the route's next adapter answers it, OpenAI's
 * Responses, which carries both. A picture a person sent goes out at the detail its name asks for,
 * as on OpenAI (decision MVQ4).
 */
import { z } from "zod";
import { detailOfName, LlmUnavailableError } from "@core/ports/llm";

const partSchema = z.looseObject({ type: z.string() });
const contentParts = z.array(partSchema);
/** One part of a message's content, as the route layer hands it on. */
type Part = z.infer<typeof partSchema>;

const toolResult = z.looseObject({
  type: z.literal("tool-result"),
  output: z.looseObject({ type: z.string(), value: z.unknown() }),
});

const filePart = z.looseObject({
  type: z.literal("file"),
  mediaType: z.string(),
  filename: z.string().optional(),
  providerOptions: z
    .looseObject({ openai: z.looseObject({}).optional() })
    .optional(),
});

/** A tool's result that carries anything but text. */
function carriesNonText(part: Part) {
  const result = toolResult.safeParse(part);
  if (!result.success || result.data.output.type !== "content") return false;
  const items = contentParts.safeParse(result.data.output.value);
  return !items.success || items.data.some((item) => item.type !== "text");
}

/** A file other than a picture. */
function isOtherFile(part: Part) {
  const file = filePart.safeParse(part);
  return file.success && !file.data.mediaType.startsWith("image/");
}

/** Thrown in place of a call chat completions cannot carry. */
class UnsupportedInputError extends LlmUnavailableError {
  constructor() {
    super("unsupported_input", { modelOnly: true });
    this.name = "UnsupportedInputError";
    this.message =
      "This call carries a picture in a tool's result or a file other than a picture, which OpenRouter's chat completions cannot take, so it was not sent.";
  }
}

function partsOf(message: { readonly content: unknown }) {
  const parts = contentParts.safeParse(message.content);
  return parts.success ? parts.data : [];
}

/** Refuses a call this API cannot carry, before anything is sent. */
export function assertCarried(
  prompt: readonly { readonly content: unknown }[]
) {
  const refused = prompt.some((message) =>
    partsOf(message).some((part) => carriesNonText(part) || isOtherFile(part))
  );
  if (refused) throw new UnsupportedInputError();
}

/** A person's picture that names its detail, with that detail set for the SDK to send. */
function withDetail<T extends object>(part: T): T {
  const file = filePart.safeParse(part);
  if (!file.success) return part;
  const detail = detailOfName(file.data.filename);
  if (detail === undefined) return part;
  return Object.assign({}, part, {
    providerOptions: Object.assign({}, file.data.providerOptions, {
      openai: Object.assign({}, file.data.providerOptions?.openai, {
        imageDetail: detail,
      }),
    }),
  });
}

/** Every picture in a prompt that names its detail, marked for the SDK. */
export function withPictureDetail<M extends { readonly content: unknown }>(
  prompt: readonly M[]
): M[] {
  return prompt.map((message) => {
    const parts = contentParts.safeParse(message.content);
    return parts.success
      ? Object.assign({}, message, {
          content: parts.data.map((part) => withDetail(part)),
        })
      : message;
  });
}
