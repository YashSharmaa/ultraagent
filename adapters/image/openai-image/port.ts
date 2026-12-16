/**
 * Pictures from OpenAI's image endpoint, on its newest model at the time of writing. The prompt is
 * the only thing sent: no name, no file and nothing about who asked. One try and, on a vendor
 * hiccup with time left, one more.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import type { ImagePort, ImageAspect } from "@core/ports/image";

const endpoint = "https://api.openai.com/v1/images/generations";
const editEndpoint = "https://api.openai.com/v1/images/edits";
/** The edit endpoint's own limit on one picture, well over what a phone sends. */
const maxEditBytes = 25 * 1024 * 1024;

/**
 * The newest image model `/v1/models` listed on 2026-11-06, and the fast one of its pair. Pinned
 * here rather than routed in config, because a new image model is a new data path to read first.
 */
export const imageModel = "gpt-image-2.6-flare";

const callLimitMs = 120_000;
const retryWaitMs = 600;
const maxPromptChars = 4000;

const sizes: Readonly<
  Record<ImageAspect, { size: string; width: number; height: number }>
> = {
  square: { size: "1024x1024", width: 1024, height: 1024 },
  portrait: { size: "1024x1536", width: 1024, height: 1536 },
  landscape: { size: "1536x1024", width: 1536, height: 1024 },
};

const resultSchema = z.looseObject({
  data: z.array(z.looseObject({ b64_json: z.string().min(1) })).min(1),
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      input_tokens_details: z
        .looseObject({
          text_tokens: z.number().optional(),
          image_tokens: z.number().optional(),
        })
        .optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

const errorSchema = z.looseObject({
  error: z
    .looseObject({ code: z.string().nullish(), type: z.string().nullish() })
    .optional(),
});

/**
 * $5 per million text tokens in, $8 per million image tokens in and $30 per million image tokens
 * out, from OpenAI's pricing page, read 2026-11-06 and checked again 2026-11-10, in millionths of
 * a dollar. A call that reports no tokens has no price. A photo edit sends a picture, so its input
 * is priced as image input unless the vendor says how much of it was text: a ledger that errs
 * should not err low (observability plan 3.3.3).
 */
export const openaiImagePriceBook = {
  readOn: "2026-11-10",
  validUntil: {},
} as const;

export function openaiImagePrice(
  usage: CallUsage,
  input: { readonly imageInputTokens?: number | undefined } = {}
) {
  if (usage.kind !== "image" || usage.model !== imageModel) return undefined;
  if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return undefined;
  }
  const image = Math.min(input.imageInputTokens ?? 0, usage.inputTokens);
  const text = usage.inputTokens - image;
  return Math.ceil(text * 5 + image * 8 + usage.outputTokens * 30);
}

function requireKey(deps: AdapterDeps) {
  const key = deps.env.OPENAI_API_KEY;
  if (!key) {
    throw new PortError("image.missing_key", "OPENAI_API_KEY is not set.", {
      retryable: true,
    });
  }
  return key;
}

async function send(
  deps: AdapterDeps,
  ctl: Ctl,
  body:
    | { readonly kind: "json"; readonly text: string }
    | {
        readonly kind: "form";
        readonly bytes: Uint8Array<ArrayBuffer>;
        readonly contentType: string;
      },
  key: string,
  to: string = endpoint
) {
  const attempt = () =>
    deps.fetch(to, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type":
          body.kind === "json" ? "application/json" : body.contentType,
      },
      body: body.kind === "json" ? body.text : body.bytes,
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    });
  const canRetry = () =>
    !ctl.signal.aborted &&
    (ctl.deadlineAt === undefined ||
      deps.now() + retryWaitMs + 20_000 < ctl.deadlineAt);
  try {
    const first = await attempt();
    if ((first.status !== 429 && first.status < 500) || !canRetry())
      return first;
    await first.body?.cancel();
  } catch (cause) {
    if (!canRetry()) {
      throw new PortError(
        "image.unreachable",
        "The image vendor did not answer.",
        {
          retryable: true,
          cause,
        }
      );
    }
  }
  await new Promise((resolve) => {
    setTimeout(resolve, retryWaitMs);
  });
  try {
    return await attempt();
  } catch (cause) {
    throw new PortError(
      "image.unreachable",
      "The image vendor did not answer.",
      {
        retryable: true,
        cause,
      }
    );
  }
}

/** A PNG's own size, from its header, for an edit whose size the vendor picked. */
function pngSize(bytes: Uint8Array) {
  if (bytes.length < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * The form as multipart bytes, written in one piece before the request starts. The body is read
 * before the type: a built server's host puts its own `Response` on `globalThis` (Nitro's, since
 * Eve 1.0.0-rc.3), whose headers name the boundary only once the body exists (decision HX13).
 */
async function formBytes(form: FormData) {
  const encoded = new Response(form);
  const bytes = new Uint8Array(await encoded.arrayBuffer());
  return { contentType: encoded.headers.get("content-type") ?? "", bytes };
}

/** What came back, accounted for, as a picture, or the vendor's refusal as a code. */
async function pictureFrom(
  deps: AdapterDeps,
  ctl: Ctl,
  response: Response,
  startedAt: number,
  size: { readonly width: number; readonly height: number } | undefined,
  edit: boolean
) {
  if (!response.ok) {
    const error = errorSchema.safeParse(
      await response.json().catch(() => ({}))
    );
    const code = error.success
      ? (error.data.error?.code ?? error.data.error?.type)
      : undefined;
    // Turned down, it was still a request, and nothing says it was free.
    ctl.account?.({
      kind: "image",
      model: imageModel,
      state: "abandoned",
      reason: "refused",
      startedAt,
      endedAt: deps.now(),
    });
    if (code === "insufficient_quota" || code === "invalid_api_key") {
      throw new PortError(
        "image.billing",
        "The image vendor's account cannot take this.",
        { retryable: true }
      );
    }
    if (
      response.status === 400 &&
      (code === "moderation_blocked" || code === "content_policy_violation")
    ) {
      throw new PortError(
        "image.refused",
        "The image vendor would not draw this."
      );
    }
    throw new PortError(
      "image.status",
      `The image vendor answered ${String(response.status)}.`,
      {
        retryable: response.status === 429 || response.status >= 500,
      }
    );
  }
  const parsed = resultSchema.safeParse(await response.json());
  const usage = parsed.success ? parsed.data.usage : undefined;
  const used: CallUsage = {
    kind: "image",
    model: imageModel,
    images: 1,
    inputTokens: usage?.input_tokens,
    outputTokens: usage?.output_tokens,
    state: "finished",
    startedAt,
    endedAt: deps.now(),
  };
  ctl.account?.({
    ...used,
    costMicros: openaiImagePrice(used, {
      // An edit's input is the picture, unless the vendor says how much of it was text.
      imageInputTokens:
        usage?.input_tokens_details?.image_tokens ??
        (edit ? usage?.input_tokens : 0),
    }),
  });
  const encoded = parsed.success ? parsed.data.data[0]?.b64_json : undefined;
  if (encoded === undefined) {
    throw new PortError(
      "image.unreadable",
      "The image vendor answered something this cannot read.",
      {
        retryable: true,
      }
    );
  }
  const bytes = new Uint8Array(Buffer.from(encoded, "base64"));
  const shown = size ?? pngSize(bytes) ?? { width: 1024, height: 1024 };
  return {
    bytes,
    mediaType: "image/png" as const,
    width: shown.width,
    height: shown.height,
  };
}

const uploadNames = {
  "image/png": "photo.png",
  "image/jpeg": "photo.jpg",
  "image/webp": "photo.webp",
} as const;

export function createOpenaiImagePort(deps: AdapterDeps): ImagePort {
  return {
    async generate(request, ctl) {
      const key = requireKey(deps);
      const prompt = request.prompt.trim().slice(0, maxPromptChars);
      if (prompt === "") {
        throw new PortError("image.empty_prompt", "There is nothing to draw.");
      }
      const size = sizes[request.aspect];
      const startedAt = deps.now();
      const response = await send(
        deps,
        ctl,
        {
          kind: "json",
          text: JSON.stringify({
            model: imageModel,
            prompt,
            n: 1,
            size: size.size,
            quality: request.quality === "draft" ? "low" : "medium",
            output_format: "png",
          }),
        },
        key
      );
      return pictureFrom(deps, ctl, response, startedAt, size, false);
    },

    // Their photo and the words, as one upload, named for its format and nothing else (FI9).
    async edit(request, ctl) {
      const key = requireKey(deps);
      const prompt = request.prompt.trim().slice(0, maxPromptChars);
      if (prompt === "") {
        throw new PortError(
          "image.empty_prompt",
          "There is nothing to change."
        );
      }
      if (request.image.bytes.length > maxEditBytes) {
        throw new PortError(
          "image.too_large",
          "This photo is over the image vendor's limit."
        );
      }
      const form = new FormData();
      form.set("model", imageModel);
      form.set("prompt", prompt);
      form.set("n", "1");
      form.set("size", "auto");
      form.set("quality", request.quality === "draft" ? "low" : "medium");
      form.set("output_format", "png");
      form.set(
        "image",
        new Blob([Buffer.from(request.image.bytes)], {
          type: request.image.mediaType,
        }),
        uploadNames[request.image.mediaType]
      );
      const startedAt = deps.now();
      const response = await send(
        deps,
        ctl,
        { kind: "form", ...(await formBytes(form)) },
        key,
        editEndpoint
      );
      return pictureFrom(deps, ctl, response, startedAt, undefined, true);
    },
  };
}
