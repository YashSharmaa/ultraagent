/**
 * The local memory-search and OCR models as bare ports, for the evals that measure the models
 * themselves (`evals/memory-search/measure.ts`, `evals/ocr/measure.ts`), with no market and no
 * gate. The product reaches both through the registry (`localMemorySearchDefinition`,
 * `localOcrDefinition`) and the market's gate; nothing outside `evals/` imports this file
 * (`tests/source/eval-only-imports.test.ts`).
 */
import {
  createLocalEmbedder,
  createLocalReranker,
} from "@adapters/memory-search/local-llama/port";
import {
  createHostedEmbedder,
  createHostedReranker,
} from "@adapters/memory-search/openai-openrouter/port";
import { createLocalOcr } from "@adapters/ocr/local-llama/port";
import { openaiOcrDefinition } from "@adapters/ocr/openai-vision/definition";
import { createOpenaiOcr } from "@adapters/ocr/openai-vision/port";
import type { AdapterDepsWithPrompts, AdapterEnv } from "@core/ports/common";
import type { MemorySearchModels } from "@core/ports/memory-search";

/**
 * The local pair, bare. `prompts` is the registry's words the embedder frames a question with
 * (registry batch 6, PRG190): the eval passes the deployed seeds' view, read as evals read them,
 * and must (PRG203), since every question would be refused without it.
 */
export function localMemorySearchModels(
  env: AdapterEnv,
  fetcher: typeof fetch,
  prompts: AdapterDepsWithPrompts["prompts"]
): MemorySearchModels {
  return {
    embedder: createLocalEmbedder({ env, fetch: fetcher, prompts }),
    reranker: createLocalReranker({ env, fetch: fetcher }),
  };
}

/**
 * The hosted pair that replaces the local one (round l12, ruling L1), bare in the same way, for the
 * memory-search eval's acceptance run alone. The product reaches it through the registry and the
 * gate (`hostedMemorySearchDefinition`).
 */
export function hostedMemorySearchModels(
  env: AdapterEnv,
  fetcher: typeof fetch
): MemorySearchModels {
  return {
    embedder: createHostedEmbedder({ env, fetch: fetcher }),
    reranker: createHostedReranker({ env, fetch: fetcher }),
  };
}

export function localOcr(env: AdapterEnv, fetcher: typeof fetch) {
  return createLocalOcr({ env, fetch: fetcher, now: Date.now });
}

/**
 * The page reader on OpenAI vision as a bare port, for its acceptance run in `evals/ocr/measure.ts`
 * (decision LO2): the same adapter the product uses, with the models to measure named.
 */
export function openaiOcr(
  env: AdapterEnv,
  fetcher: typeof fetch,
  models: { readonly text: string; readonly table: string },
  /**
   * The registry's words the reader is told (registry batch 6, PRG190), as the eval reads them:
   * required (PRG203), since every read would be refused without them.
   */
  prompts: AdapterDepsWithPrompts["prompts"]
) {
  return createOpenaiOcr(
    openaiOcrDefinition.handling,
    // The models are named here, so no route is read.
    {
      env,
      fetch: fetcher,
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
      prompts,
    },
    models
  );
}
