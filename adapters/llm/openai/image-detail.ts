/**
 * A picture's detail on the wire (decision MVQ4). The core and the framework carry it in a file
 * name ("still.detail-high.jpg", `nameWithDetail`), because a tool's picture part has no field for
 * it; here it becomes the provider option the SDK sends as `detail` on `input_image`. A picture
 * whose name says nothing is left as it was, so the vendor decides as before.
 */
import { z } from "zod";
import { detailOfName } from "@core/ports/llm";

/** A picture part, in a message's content or in a tool's output, that names its detail. */
const namedPicture = z.looseObject({
  type: z.literal("file"),
  mediaType: z.string().startsWith("image/"),
  filename: z.string(),
  providerOptions: z
    .looseObject({ openai: z.looseObject({}).optional() })
    .optional(),
});

/** A tool's result whose output is a list of parts. */
const contentResult = z.looseObject({
  type: z.literal("tool-result"),
  output: z.looseObject({
    type: z.literal("content"),
    value: z.array(z.looseObject({ type: z.string() })),
  }),
});

function marked<T extends object>(part: T): T {
  const picture = namedPicture.safeParse(part);
  if (!picture.success) return part;
  const detail = detailOfName(picture.data.filename);
  if (detail === undefined) return part;
  return Object.assign({}, part, {
    providerOptions: Object.assign({}, picture.data.providerOptions, {
      openai: Object.assign({}, picture.data.providerOptions?.openai, {
        imageDetail: detail,
      }),
    }),
  });
}

function markedPart<T extends object>(part: T): T {
  const result = contentResult.safeParse(part);
  if (!result.success) return marked(part);
  return Object.assign({}, part, {
    output: Object.assign({}, result.data.output, {
      value: result.data.output.value.map((item) => marked(item)),
    }),
  });
}

const partsOf = z.array(z.looseObject({ type: z.string() }));

/** Every picture in a prompt that names its detail, with it set for the vendor. */
export function withImageDetail<M extends { readonly content: unknown }>(
  prompt: readonly M[]
): M[] {
  return prompt.map((message) => {
    const parts = partsOf.safeParse(message.content);
    return parts.success
      ? Object.assign({}, message, {
          content: parts.data.map((part) => markedPart(part)),
        })
      : message;
  });
}
