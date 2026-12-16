/**
 * The data-handling declaration for memory search's local models (MX2), read 2026-11-14, and
 * `definition.ts`'s `handling`.
 *
 * - Processing: on this deployment's own machine, by `llama-server` (llama.cpp, MIT,
 *   https://github.com/ggml-org/llama.cpp/blob/master/LICENSE). Nothing is sent anywhere else.
 * - Retention: the server keeps no request after answering it (no slot save path is set, and
 *   `scripts/local-models/serve.ts --dir <models folder>` starts it without `--slot-save-path` or a log of prompts).
 *   Vectors are kept by us, as the person's own data, and go when their line goes (MX7, MX8).
 * - Training: none. These are frozen open-weight models and nothing here fine-tunes them.
 * - Residency: wherever the deployment's cell is.
 * - Sub-processors: none.
 * - Licences: Qwen3-Embedding-0.6B-GGUF and Qwen3-Reranker-0.6B (GGUF by ggml-org) are Apache-2.0
 *   (https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF, https://huggingface.co/ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF).
 *   The weights are fetched to the operator's machine and never committed.
 */
import type { DataHandlingInput } from "@core/control-plane/types";

export const localMemorySearchHandling = {
  adapterId: "local-llama-memory",
  vendor: {
    kind: "first-party",
    name: "This deployment",
    legalEntity: "Operator",
    parentJurisdiction: "Cell",
  },
  processing: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
  atRest: {
    geo: "NONE",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "The model server keeps nothing after a call. The vectors we keep are the person's own data, removed with their line.",
  },
  metadata: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
  tlsTermination: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Loopback or the deployment's private network only; any other address is refused before sending.",
  },
  humanAccess: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
  training: { usesContentByDefault: false, disabledBy: "not-applicable" },
  retention: {
    defaultContentDays: 0,
    zdr: { available: true, activeForUs: true, carveOuts: [] },
    metadataDays: 0,
  },
  dpa: { url: null, signed: false, transferMechanisms: [] },
  subProcessors: {
    listUrl: null,
    noticeDays: null,
    lastReviewed: "2026-11-14",
  },
  namedExceptions: [],
  features: {},
  evidence: [
    {
      claim: "llama.cpp, which serves both models, is MIT licensed.",
      url: "https://github.com/ggml-org/llama.cpp/blob/master/LICENSE",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
    {
      claim:
        "Qwen3 Embedding 0.6B is Apache-2.0, multilingual (100+ languages), with an official GGUF.",
      url: "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
    {
      claim: "Qwen3 Reranker 0.6B in GGUF form is Apache-2.0.",
      url: "https://huggingface.co/ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
  ],
  reviewBy: "2027-11-14",
} as const satisfies Omit<DataHandlingInput, "port">;
