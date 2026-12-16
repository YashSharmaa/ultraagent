import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterDepsWithPrompts } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { localMemorySearchHandling } from "./handling";
import { createLocalEmbedder, createLocalReranker } from "./port";

/**
 * Memory search's embedder and reranker on this machine (MX1, MX2). Both addresses must be on
 * loopback or the deployment's private network; anything else is refused before sending. A
 * question's vector is framed with the registry's task line, so it is built with the reader
 * (PRG203).
 */
export const localMemorySearchDefinition: AdapterFor<
  "memory-search",
  AdapterDepsWithPrompts
> = defineAdapter({
  family: "local-llama",
  create: (deps: AdapterDepsWithPrompts) => ({
    embedder: createLocalEmbedder(deps),
    reranker: createLocalReranker(deps),
  }),
  handling: { ...localMemorySearchHandling, port: "memory-search" },
  probe: noFreeProbe.local,
  requiredEnv: ["MEMORY_EMBED_URL", "MEMORY_RERANK_URL"],
});
