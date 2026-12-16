import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { hostedMemorySearchHandling } from "./handling";
import {
  createHostedEmbedder,
  createHostedReranker,
  embedModel,
  hostedMemoryPrice,
  rerankModel,
} from "./port";

/**
 * Memory search's embedder on OpenAI and its reranker on OpenRouter (ruling L1 of round l12). The
 * reranker is off by default (L11b): `memorySearchConfig.rerankOff` names this adapter, so the gate
 * hands a search none. Where it is on, the OpenRouter key is optional: without it the reranker fails
 * each call and the search keeps the embedder's order (L3).
 */
export const hostedMemorySearchDefinition: AdapterFor<"memory-search"> =
  defineAdapter({
    family: "openai-openrouter",
    create: (deps) => ({
      embedder: createHostedEmbedder(deps),
      reranker: createHostedReranker(deps),
    }),
    handling: hostedMemorySearchHandling,
    probe: { kind: "same-as", adapter: "openai" },
    requiredEnv: ["OPENAI_API_KEY"],
    optionalEnv: ["OPENROUTER_API_KEY"],
    pricing: hostedMemoryPrice,
    // Both models are this adapter's own; no route in the plane names them.
    usageModels: [embedModel, rerankModel],
  });
