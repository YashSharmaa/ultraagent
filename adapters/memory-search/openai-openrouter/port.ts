/**
 * Memory search on hosted models (ruling L1 of round l12): OpenAI's `text-embedding-3-large`, the
 * newest embedding model on OpenAI's own list for the deployment's key on 2026-11-20 (beside
 * `-3-small` and `ada-002`), for vectors; and OpenRouter's rerank endpoint with
 * `qwen/qwen3-reranker-8b`, the largest Qwen3 reranker OpenRouter serves, for scores. OpenAI has
 * no reranker. Cohere's rerankers are never used (ruling L11b); the 8B has two zero-retention
 * endpoints, PrimeIntellect and Fireworks (`/api/v1/endpoints/zdr`, read 2026-11-20). The
 * reranker is off by default (L11b): the composition hands a search none unless the setting
 * `memorySearchConfig.rerankOff` stops naming this adapter.
 *
 * - The embedder sends a question and a fact as they are: this model takes no instruction line,
 *   unlike the local Qwen3 model, and gives its own 3,072 numbers. The stored vectors' column has
 *   no fixed size, and each row names its model, so these are new rows beside the old (L5).
 * - The reranker is optional (L3). No OpenRouter key, a refusal, no endpoint on these terms, an
 *   answer from outside the pin or one later than `rerankLimitMs` throws, the gate counts it, and
 *   the search keeps the embedder's order. A turn never waits on it past that limit.
 * - Every answered call is counted through the gate's accounting seam (L7): an embedding by its
 *   tokens, a rerank by the cost OpenRouter states on it. No `user`, session, app name or referer
 *   goes to either vendor, and only the key and the body's type go as headers.
 */
import { z } from "zod";
import {
  noResponseReason,
  PortError,
  VendorStatusError,
} from "@core/ports/common";
import type { AdapterDeps, CallUsage } from "@core/ports/common";
import type {
  EmbedderPort,
  MemorySearchCall,
  RerankerPort,
} from "@core/ports/memory-search";
import { vendorFailureOf } from "@core/ports/pacing";

export const embedModel = "text-embedding-3-large";
export const rerankModel = "qwen/qwen3-reranker-8b";

const embeddingsUrl = "https://api.openai.com/v1/embeddings";
/** The embedding model's own entry in OpenAI's model list: a read that is free and takes no words. */
const modelEntryUrl = `https://api.openai.com/v1/models/${embedModel}`;
const rerankUrl = "https://openrouter.ai/api/v1/rerank";

/**
 * OpenRouter's provider preferences on every rerank (ORA2, as the LLM adapter sends them): only
 * zero-retention endpoints, only providers that collect nothing, and only the model's two hosts on
 * that list, with OpenRouter free to move a call between them and nowhere else (BM2).
 */
const rerankProvider = {
  zdr: true,
  data_collection: "deny",
  only: ["primeintellect", "fireworks"],
  allow_fallbacks: true,
} as const;
/** The provider names OpenRouter's answer gives for an endpoint inside that pin. */
const pinnedProviders: ReadonlySet<string> = new Set([
  "PrimeIntellect",
  "Fireworks",
]);

/**
 * An embedding call from a developer's machine took p50 462 ms and p95 770 ms on 2026-11-20 (n = 273); the
 * background sync gives its calls 30 s, and a turn's recall stops them at its own budget sooner.
 */
const embedLimitMs = 10_000;
/**
 * The reranker's own limit. The 8B answered from a developer's machine at p50 675 ms and p95 1,702 ms on
 * 2026-11-20 (n = 170, the stopped offload experiment). Past this the embedder's order stands, so
 * the turn's recall still returns inside `recallBudgetMs` after its query embed.
 */
export const rerankLimitMs = 1000;
/** One more try on a rate or a vendor fault, for an embedding only, after this wait. */
const retryWaitMs = 300;
/**
 * Idle this long, the way to OpenAI may have closed (the process holds it 350 s, the LLM adapter's
 * `keepsIdleConnection`), so a warm-up is sent. Measured from a developer's machine on 2026-12-11 (BFC4): the
 * first embed after 420 s idle opened a new connection every time and took a median of about 600 ms
 * against 430 ms, 3 of 30 past 1.3 s; after 60 s and 300 s idle, none opened a new one.
 */
const warmAfterIdleMs = 300_000;
/** A warm-up that has not answered by now is let go: it holds nothing up either way. */
const warmLimitMs = 5000;

/** $0.13 a million tokens (OpenAI's model page, 2026-11-20): millionths of a dollar a token. */
const embedMicrosPerToken = 0.13;
/**
 * $0.20 a million input tokens at both hosts (OpenRouter's provider page, 2026-11-20; 170 calls
 * that night were each billed exactly this on their tokens).
 */
const rerankMicrosPerToken = 0.2;

/** When both figures above were read (decision OV7), for the price review's countdown. */
export const hostedMemoryPriceBook = { readOn: "2026-11-20" } as const;

/**
 * What a call costs, in millionths of a dollar, where OpenRouter did not say. Undefined is an
 * unknown cost, never nothing.
 */
export function hostedMemoryPrice(usage: CallUsage) {
  if (usage.kind === "model" && usage.model === embedModel) {
    return usage.inputTokens === undefined
      ? undefined
      : Math.ceil(usage.inputTokens * embedMicrosPerToken);
  }
  if (usage.kind === "search" && usage.model === rerankModel) {
    return (
      usage.costMicros ??
      (usage.inputTokens === undefined
        ? undefined
        : Math.ceil(usage.inputTokens * rerankMicrosPerToken))
    );
  }
  return undefined;
}

const embeddingsSchema = z.looseObject({
  data: z.array(
    z.looseObject({ index: z.number().int(), embedding: z.array(z.number()) })
  ),
  usage: z.looseObject({ prompt_tokens: z.number() }).optional(),
});

const rerankSchema = z.looseObject({
  provider: z.string().optional(),
  results: z.array(
    z.looseObject({ index: z.number().int(), relevance_score: z.number() })
  ),
  usage: z
    .looseObject({
      cost: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
});

function unit(values: readonly number[]) {
  const length = Math.hypot(...values);
  const vector = new Float32Array(values.length);
  values.forEach((value, at) => {
    vector[at] = length === 0 ? 0 : value / length;
  });
  return vector;
}

function signalFor(call: MemorySearchCall | undefined, limitMs: number) {
  const limit = AbortSignal.timeout(limitMs);
  return call?.signal ? AbortSignal.any([call.signal, limit]) : limit;
}

function unreachable(vendor: string, cause: unknown) {
  return new PortError(
    "memory_search.unreachable",
    `${vendor} did not answer in time.`,
    { retryable: true, cause: cause instanceof Error ? cause : undefined }
  );
}

/** A failed answer as its status and a closed reason, never its words (GRL3). */
async function statusError(response: Response, vendor: string) {
  const failure = await vendorFailureOf(response, Date.now());
  return new VendorStatusError(
    "memory_search.status",
    `${vendor} answered ${String(failure.status)}.`,
    {
      status: failure.status,
      reason: failure.reason,
      retryAfterMs: failure.retryAfterMs,
      retryable: failure.status === 429 || failure.status >= 500,
    }
  );
}

/** What the two endpoints take: OpenAI's embeddings shape, and OpenRouter's rerank shape. */
type ModelRequest =
  | {
      readonly model: string;
      readonly input: readonly string[];
      readonly encoding_format: "float";
    }
  | {
      readonly model: string;
      readonly query: string;
      readonly documents: readonly string[];
      readonly top_n: number;
      readonly provider: typeof rerankProvider;
    };

function post(
  deps: Pick<AdapterDeps, "fetch">,
  url: string,
  key: string,
  body: ModelRequest,
  signal: AbortSignal
) {
  return deps.fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
    // A redirect would carry a person's words to an address nobody checked.
    redirect: "error",
  });
}

export function createHostedEmbedder(
  deps: Pick<AdapterDeps, "env" | "fetch">
): EmbedderPort {
  /** When this embedder last sent anything to OpenAI, in this process. */
  let lastSentAt = Number.NEGATIVE_INFINITY;
  return {
    model: embedModel,
    async warm(call) {
      const key = deps.env.OPENAI_API_KEY;
      const now = Date.now();
      if (!key || now - lastSentAt < warmAfterIdleMs) return;
      lastSentAt = now;
      const limit = AbortSignal.timeout(warmLimitMs);
      try {
        const response = await deps.fetch(modelEntryUrl, {
          headers: { authorization: `Bearer ${key}` },
          signal: call?.signal ? AbortSignal.any([call.signal, limit]) : limit,
          redirect: "error",
        });
        await response.body?.cancel();
        // On the ledger as what it was: a read of the model list, which OpenAI bills nothing for.
        call?.account?.({
          kind: "model",
          model: embedModel,
          inputTokens: 0,
          costMicros: 0,
          state: "finished",
        });
      } catch {
        // A warm-up that fails costs the next embed nothing it would not have paid anyway.
      }
    },
    async embed(texts, _role, call) {
      if (texts.length === 0) return [];
      lastSentAt = Date.now();
      const key = deps.env.OPENAI_API_KEY;
      if (!key) {
        throw new PortError(
          "memory_search.missing_key",
          "OPENAI_API_KEY is not set.",
          { retryable: false }
        );
      }
      const signal = signalFor(call, embedLimitMs);
      const body: ModelRequest = {
        model: embedModel,
        input: texts,
        encoding_format: "float",
      };
      // Sent and never answered, or answered with OpenAI's own fault: nothing here can say it was
      // not billed, so it goes on the ledger as an unknown, as the guard's and the reader's do
      // (KG4). A first recall past its budget aborts its embed, and that call was paid off the
      // books before.
      const lost = () =>
        call?.account?.({
          kind: "model",
          model: embedModel,
          state: "abandoned",
          reason: noResponseReason,
        });
      const once = () =>
        post(deps, embeddingsUrl, key, body, signal).catch((cause: unknown) => {
          lost();
          throw unreachable("OpenAI", cause);
        });
      let response = await once();
      if (
        (response.status === 429 || response.status >= 500) &&
        !signal.aborted
      ) {
        if (response.status >= 500) lost();
        await response.body?.cancel();
        await new Promise((resolve) => {
          setTimeout(resolve, retryWaitMs);
        });
        response = await once();
      }
      if (!response.ok) {
        if (response.status >= 500) lost();
        throw await statusError(response, "OpenAI");
      }
      const parsed = embeddingsSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      // Answered, so billed, whether or not the answer reads.
      call?.account?.({
        kind: "model",
        model: embedModel,
        inputTokens: parsed.success
          ? parsed.data.usage?.prompt_tokens
          : undefined,
        state: "finished",
      });
      if (!parsed.success || parsed.data.data.length !== texts.length) {
        throw new PortError(
          "memory_search.malformed",
          "The embedder's answer did not have one vector a text.",
          { retryable: false }
        );
      }
      const byIndex = new Map(
        parsed.data.data.map((one) => [one.index, unit(one.embedding)])
      );
      return texts.map((_, at) => byIndex.get(at) ?? new Float32Array());
    },
  };
}

export function createHostedReranker(
  deps: Pick<AdapterDeps, "env" | "fetch">
): RerankerPort {
  return {
    model: rerankModel,
    async rerank(query, documents, call) {
      if (documents.length === 0) return [];
      const key = deps.env.OPENROUTER_API_KEY;
      if (!key) {
        throw new PortError(
          "memory_search.no_reranker",
          "OPENROUTER_API_KEY is not set, so results keep the embedder's order.",
          { retryable: false }
        );
      }
      const response = await post(
        deps,
        rerankUrl,
        key,
        {
          model: rerankModel,
          query,
          documents,
          top_n: documents.length,
          provider: rerankProvider,
        },
        signalFor(call, rerankLimitMs)
      ).catch((cause: unknown) => {
        throw unreachable("OpenRouter", cause);
      });
      // A refusal, no endpoint on these terms, or OpenRouter's own fault: nothing was reranked.
      if (!response.ok) throw await statusError(response, "OpenRouter");
      const parsed = rerankSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      const usage = parsed.success ? parsed.data.usage : undefined;
      const stated = usage?.cost;
      call?.account?.({
        kind: "search",
        model: rerankModel,
        calls: 1,
        inputTokens: usage?.total_tokens,
        costMicros:
          stated === undefined ? undefined : Math.round(stated * 1_000_000),
        state: "finished",
      });
      if (!parsed.success) {
        throw new PortError(
          "memory_search.malformed",
          "The reranker's answer had no scores.",
          { retryable: false }
        );
      }
      const served = parsed.data.provider;
      if (served !== undefined && !pinnedProviders.has(served)) {
        throw new PortError(
          "memory_search.unpinned",
          "The reranker was served outside its pin, so its scores are not used.",
          { retryable: false }
        );
      }
      const scores = new Map(
        parsed.data.results.map((one) => [one.index, one.relevance_score])
      );
      return documents.map((_, at) => scores.get(at) ?? 0);
    },
  };
}
