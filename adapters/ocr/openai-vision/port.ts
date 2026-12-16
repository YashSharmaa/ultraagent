/**
 * The page reader on OpenAI vision (decisions LO1 to LO6; ruling L1 of round l12): a picture of a
 * page goes to `/v1/responses` with `store: false`, and comes back as its words, in reading order,
 * in the script they are written in, and a table as a Markdown table that `core/ocr/tables.ts`
 * turns into rows. It replaces the two local readers (PaddleOCR-VL for pages, GLM-OCR for tables,
 * MX15) by the founder's order of 2026-11-20.
 *
 * - The picture goes at its own size (`detail: "original"`), so small print is not lost to a
 *   2,048-pixel copy. Every picture the product reads is drawn at most 2,560 pixels a side
 *   (`core/media/limits.ts`), 6,400 patches of 32 pixels at most, far under the 30,000 the vendor
 *   accepts, so no page needs cutting into tiles.
 * - The models are the product's, never this adapter's (ruling L12): a page goes on the market's
 *   `vision` route and a table on its `deep` route, the strongest the product reaches for (ruling
 *   L13a), with that route's own fallbacks behind, so the next model change is one line in
 *   `config/models.ts`. A top model that fails, or has not answered in `handOverMs`, hands the
 *   picture to the one behind; a refused key or the caller's own stop ends the read.
 * - Reasoning at the least each model takes: `none` on Terra; 6.1 Sol starts at `low` and refuses
 *   `none` with a 400 (decision EQ77).
 * - A reading cut short, refused or unreadable is no reading, never half of one (MX19): the turn
 *   then goes on with the picture alone, as it does when the local reader fails.
 * - One more try after a vendor hiccup (429, 5xx, no answer), while the caller's time lasts. Never
 *   after an abort, a refused key or a refused request.
 * - Each try is accounted for through the gate's seam (`OcrCall.account`), priced from the
 *   vendor's own token counts.
 * - Nothing that names a person or the product goes: two headers, and a body of model, words and
 *   picture.
 * - What it is told and what it is asked of each page are the prompt registry's (`system/ocr.*`,
 *   registry batch 6, decision PRG193), read once a read from the words the composition hands it.
 */
import { z } from "zod";
import type { DataHandling, LlmRoute } from "@core/control-plane/types";
import {
  assertRequiredParams,
  noResponseReason,
  PortError,
  registryWordsFor,
  withRequiredParams,
} from "@core/ports/common";
import type { AdapterDeps, CallUsage } from "@core/ports/common";
import { registeredWords } from "@core/ports/registered-text";
import type { RegisteredText } from "@core/ports/registered-text";
import type { OcrCall, OcrImage, OcrMode, OcrPort } from "@core/ports/ocr";

const endpoint = "https://api.openai.com/v1/responses";

/**
 * The route each mode reads on (rulings L1, L12 and L13a): pages, Hindi included, on the main
 * model's `vision` route, and tables on the strongest route. In the acceptance run of 2026-11-20
 * (LO2), on one photographed page of each of the eleven statement layouts, 6.1 Sol read 197 of 197
 * rows right and Terra 130: a photo turned 3 degrees drops the right-hand columns about a row below
 * their dates, and Terra paired 61 amounts with the wrong row. So tables never go on Terra's route.
 */
const ocrRoutes = {
  text: "vision",
  table: "deep",
} as const satisfies Record<OcrMode, LlmRoute>;

/**
 * The least reasoning each model takes (`adapters/llm/openai/efforts.ts`, EQ77). A model not
 * listed gets `low`, which every current model takes; Sol and Astra refuse `none`.
 */
const leastEffort = {
  "gpt-6.1-terra": "none",
  "gpt-6-luna": "none",
} as const satisfies Readonly<Record<string, string>>;

/**
 * How long a model with another behind it has before the picture goes to the one behind. The
 * caller's read budget is 45 s (`localOcrConfig.readBudgetMs`), and the one behind keeps 15 s,
 * about twice 6.1 Sol's slowest statement page in the acceptance run (8.4 s at p95, LO2).
 */
const handOverMs = 30_000;

/**
 * Room for a dense statement page (about 2,500 tokens of table, MX15) several times over, and
 * for 6.1 Sol's own reasoning, which comes out of the same allowance.
 */
const maxOutputTokens = 12_000;
/** Past this the vendor is stuck. The caller's own budget (`localOcrConfig`) is far shorter. */
const readLimitMs = 120_000;
const retryWaitMs = 600;

/**
 * OpenAI's list prices in dollars a million tokens. Terra and 6.1 Sol from its pricing page, read
 * 2026-11-20 (the same figures as `adapters/llm/openai/prices.ts`, read 2026-11-10). 6.2 Sol and
 * 6.2 Astra (ruling L12) from the same page, read 2026-11-20 by the landing stage (LL5), the same
 * figures as `adapters/llm/openai/prices.ts`; the cache-write price is 1.25 times input as on
 * every other row. A picture is billed as input tokens. A dollar a
 * million tokens is a millionth of a dollar a token. A model not listed is priced unknown, never
 * zero.
 */
const listPrices = {
  "gpt-6.1-terra": { input: 1, cached: 0.05, cacheWrite: 1.25, output: 5 },
  "gpt-6.1-sol": { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6.2-sol": { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6.2-astra": { input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly input: number;
      readonly cached: number;
      readonly cacheWrite: number;
      readonly output: number;
    }
  >
>;

/** A model's entry in one of the tables above, where it has one. */
function listed<TValue>(
  table: Readonly<Record<string, TValue>>,
  key: string | undefined
) {
  return key !== undefined && Object.hasOwn(table, key)
    ? table[key]
    : undefined;
}

/** When the prices above were read (OV7). */
export const openaiOcrPriceBook = {
  readOn: "2026-11-20",
  validUntil: {},
} as const;

/** Rounded up, because a ledger that errs should not err low. Unknown is never zero. */
export function openaiOcrPrice(usage: CallUsage) {
  const price = listed(listPrices, usage.model);
  const { inputTokens, outputTokens } = usage;
  if (!price || inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const plain = Math.max(0, inputTokens - cached - written);
  return Math.ceil(
    Math.round(
      (plain * price.input +
        cached * price.cached +
        written * price.cacheWrite +
        outputTokens * price.output) *
        1e6
    ) / 1e6
  );
}

/** What is asked of each picture, by mode: the registry's seed for each. */
const askArtifacts = {
  text: "system/ocr.ask-text",
  table: "system/ocr.ask-table",
} as const satisfies Readonly<Record<OcrMode, string>>;

/**
 * What the reader is told for one read, the same for every page, and what it is asked of this one:
 * the registry's words, as registered text, so words of the code's own do not compile here and the
 * wire takes `registeredWords` of each (registry batch 6's cold check, PRG200).
 */
interface ReaderWords {
  readonly instructions: RegisteredText;
  readonly ask: RegisteredText;
}

const replySchema = z.looseObject({
  status: z.string().optional(),
  incomplete_details: z
    .looseObject({ reason: z.string().optional() })
    .nullish(),
  output: z.array(
    z.looseObject({
      type: z.string(),
      content: z
        .array(
          z.looseObject({
            type: z.string(),
            text: z.string().optional(),
            refusal: z.string().optional(),
          })
        )
        .optional(),
    })
  ),
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      input_tokens_details: z
        .looseObject({ cached_tokens: z.number().optional() })
        .optional(),
      output_tokens: z.number().optional(),
      output_tokens_details: z
        .looseObject({ reasoning_tokens: z.number().optional() })
        .optional(),
    })
    .optional(),
});

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x80_00));
  }
  return btoa(binary);
}

/**
 * `models` names one model a mode, for the eval that measures them (`evals/ocr/measure.ts`). The
 * product names none: it reads the market's routes per call.
 */
export function createOpenaiOcr(
  handling: DataHandling,
  deps: Pick<AdapterDeps, "env" | "fetch" | "now" | "routeFor" | "prompts">,
  models?: Readonly<Record<OcrMode, string>>
): OcrPort {
  /** The models to try in turn: the route's own, then its fallbacks. */
  const chainFor = (mode: OcrMode, call: OcrCall | undefined) => {
    if (models) return [models[mode]];
    if (call?.market === undefined) {
      throw new PortError(
        "ocr.no_market",
        "The page reader was called with no market, so no route names its model.",
        { retryable: false }
      );
    }
    const route = deps.routeFor(ocrRoutes[mode], call.market);
    return [...new Set([route.model, ...(route.fallbacks ?? [])])];
  };

  const send = async (
    model: string,
    body: string,
    key: string,
    call: OcrCall | undefined,
    startedAt: number,
    handOver: AbortSignal | undefined
  ) => {
    const signal = AbortSignal.any(
      [call?.signal, AbortSignal.timeout(readLimitMs), handOver].filter(
        (one) => one !== undefined
      )
    );
    const attempt = () =>
      deps.fetch(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body,
        signal,
      });
    const lost = (reason: string) => {
      call?.account?.({
        kind: "model",
        model,
        state: "abandoned",
        reason,
        startedAt,
        endedAt: deps.now(),
      });
    };
    const again = () => !signal.aborted;
    try {
      const first = await attempt();
      if ((first.status !== 429 && first.status < 500) || !again()) {
        return first;
      }
      lost("refused");
      await first.body?.cancel();
    } catch (cause) {
      lost(noResponseReason);
      if (!again()) {
        throw new PortError("ocr.unreachable", "OpenAI did not answer.", {
          retryable: true,
          cause,
        });
      }
    }
    await new Promise((resolve) => {
      setTimeout(resolve, retryWaitMs);
    });
    try {
      return await attempt();
    } catch (cause) {
      lost(noResponseReason);
      throw new PortError("ocr.unreachable", "OpenAI did not answer.", {
        retryable: true,
        cause,
      });
    }
  };

  const readOn = async (
    model: string,
    image: OcrImage,
    told: ReaderWords,
    key: string,
    call: OcrCall | undefined,
    handOver: AbortSignal | undefined
  ) => {
    const body = withRequiredParams(handling, {
      model,
      instructions: registeredWords(told.instructions),
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_image",
              image_url: `data:${image.mimeType};base64,${base64(image.bytes)}`,
              detail: "original",
            },
            { type: "input_text", text: registeredWords(told.ask) },
          ],
        },
      ],
      // A model not listed gets `low`, which every current model takes (EQ77).
      reasoning: { effort: listed(leastEffort, model) ?? "low" },
      max_output_tokens: maxOutputTokens,
      stream: false,
    });
    assertRequiredParams(handling, body);
    const startedAt = deps.now();
    const response = await send(
      model,
      JSON.stringify(body),
      key,
      call,
      startedAt,
      handOver
    );
    if (!response.ok) {
      // Turned down, it was still a request, and nothing says it was free.
      call?.account?.({
        kind: "model",
        model,
        state: "abandoned",
        reason: "refused",
        startedAt,
        endedAt: deps.now(),
      });
      await response.body?.cancel();
      const status = response.status;
      if (status === 401 || status === 403) {
        throw new PortError("ocr.auth", "OpenAI refused the key.", {
          retryable: false,
        });
      }
      if (status === 429 || status >= 500) {
        throw new PortError(
          "ocr.unavailable",
          `OpenAI answered ${String(status)}.`,
          { retryable: true }
        );
      }
      throw new PortError(
        "ocr.request_refused",
        `OpenAI refused the request with ${String(status)}.`,
        { retryable: false }
      );
    }
    const parsed = replySchema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!parsed.success) {
      call?.account?.({
        kind: "model",
        model,
        state: "abandoned",
        reason: "unreadable",
        startedAt,
        endedAt: deps.now(),
      });
      throw new PortError("ocr.malformed", "OpenAI's reply had no reading.", {
        retryable: false,
      });
    }
    const reply = parsed.data;
    const endedAt = deps.now();
    const used: CallUsage = {
      kind: "model",
      model,
      state: "finished",
      inputTokens: reply.usage?.input_tokens,
      cachedInputTokens: reply.usage?.input_tokens_details?.cached_tokens,
      outputTokens: reply.usage?.output_tokens,
      reasoningTokens: reply.usage?.output_tokens_details?.reasoning_tokens,
      startedAt,
      endedAt,
    };
    call?.account?.({ ...used, costMicros: openaiOcrPrice(used) });
    const parts = reply.output
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? []);
    if (parts.some((part) => part.type === "refusal")) {
      throw new PortError("ocr.refused", "OpenAI would not read the page.", {
        retryable: false,
      });
    }
    if (reply.status !== undefined && reply.status !== "completed") {
      // Half a statement is not a statement: a cut-off table would lose its last rows quietly.
      throw new PortError(
        "ocr.truncated",
        `OpenAI's reading ended early (${reply.incomplete_details?.reason ?? reply.status}).`,
        { retryable: false }
      );
    }
    return {
      text: parts
        .filter((part) => part.type === "output_text")
        .map((part) => part.text ?? "")
        .join("")
        .trim(),
      ms: endedAt - startedAt,
      model,
    };
  };

  return {
    model: models
      ? models.text === models.table
        ? models.text
        : `${models.text}+${models.table}`
      : `routes:${ocrRoutes.text}+${ocrRoutes.table}`,
    async read(image, mode, call) {
      const key = deps.env.OPENAI_API_KEY;
      if (!key) {
        throw new PortError("ocr.missing_key", "OPENAI_API_KEY is not set.", {
          retryable: true,
        });
      }
      const chain = chainFor(mode, call);
      // The registry's words, once for every model the read may go to, those the call's turn
      // pinned for its market and population (PRG190, PRG204); none in reach is no read.
      const words = await registryWordsFor(deps.prompts, {
        market: call?.market,
        trace: call?.trace,
      });
      const told: ReaderWords = {
        instructions: words.text("system/ocr.reader"),
        ask: words.text(askArtifacts[mode]),
      };
      for (const [at, model] of chain.entries()) {
        const last = at === chain.length - 1;
        const handOver = last ? undefined : new AbortController();
        const timer = handOver
          ? setTimeout(() => {
              handOver.abort();
            }, handOverMs)
          : undefined;
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- The one behind reads only if this one did not.
          return await readOn(model, image, told, key, call, handOver?.signal);
        } catch (cause) {
          // A refused key is refused on every model, and the caller's stop is the caller's.
          const ends =
            last ||
            call?.signal?.aborted === true ||
            (cause instanceof PortError && cause.code === "ocr.auth");
          if (ends) throw cause;
        } finally {
          clearTimeout(timer);
        }
      }
      // Unreachable: the chain always holds the route's own model, and its last try throws.
      throw new PortError("ocr.no_market", "No model to read with.", {
        retryable: false,
      });
    },
  };
}
