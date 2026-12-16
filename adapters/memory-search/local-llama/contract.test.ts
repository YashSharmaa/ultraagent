import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { localMemorySearchDefinition } from "./definition";

describeAdapterContract("local-llama-memory", {
  definition: localMemorySearchDefinition,
  env: {
    MEMORY_EMBED_URL: "http://127.0.0.1:61501",
    MEMORY_RERANK_URL: "http://127.0.0.1:61501",
  },
  expectedHost: "127.0.0.1:61501",
  respond: (request) =>
    Response.json(
      request.url.endsWith("/v1/embeddings")
        ? { data: [{ index: 0, embedding: [1, 0] }] }
        : { results: [{ index: 0, relevance_score: 1 }] }
    ),
  async exercise(port) {
    await port.embedder.embed(["x"], "document");
    await port.reranker.rerank("q", ["x"]);
  },
});
