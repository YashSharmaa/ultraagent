import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { hostedMemorySearchDefinition } from "./definition";

describeAdapterContract("openai-openrouter-memory", {
  definition: hostedMemorySearchDefinition,
  env: {
    OPENAI_API_KEY: ["sk", "test", "x".repeat(24)].join("-"),
    OPENROUTER_API_KEY: ["sk", "or", "test", "x".repeat(24)].join("-"),
  },
  hosts: ["api.openai.com", "openrouter.ai"],
  respond: (request) =>
    Response.json(
      request.url.endsWith("/v1/embeddings")
        ? {
            data: [{ index: 0, embedding: [1, 0] }],
            usage: { prompt_tokens: 1 },
          }
        : {
            provider: "PrimeIntellect",
            results: [{ index: 0, relevance_score: 1 }],
            usage: { total_tokens: 2, cost: 0.0000004 },
          }
    ),
  requiredParamExemptions: [
    {
      path: "/v1/embeddings",
      reason:
        "OpenAI's own endpoint routes nowhere else and trains on no API data by default; OpenRouter's provider preferences are a rerank's, not an embedding's.",
    },
  ],
  requiredParamBeside: {
    provider: {
      keys: ["only", "allow_fallbacks"],
      reason:
        "The pin to the two zero-retention hosts of the Qwen3 reranker only narrows where a rerank may go, as the LLM adapter's pin does (LS6).",
    },
  },
  async exercise(port) {
    await port.embedder.embed(["x"], "document");
    await port.reranker.rerank("q", ["x"]);
  },
});
