/**
 * Memory search on the hosted pair, through the real composition and the market's gate, lands on
 * the cost ledger priced (ruling L7, decision LM3): the gate hands the embedder and the reranker
 * its accounting seam. The registry is the real one with this adapter beside it, as the landing
 * stage registers it; a recording `fetch` stands in for OpenAI and OpenRouter. The hosted reranker
 * is off by default (L11b, LM9), so this file turns it on, as the one setting would.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Settings from "@config/settings";
import plane from "@config/control-plane";
import { adapterRegistry } from "@compose/registry";
import type { CostLedgerRow } from "@compose/metering";
import { createComposition } from "@compose/stack";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { hostedMemorySearchDefinition } from "@adapters/memory-search/openai-openrouter/definition";

vi.mock("@config/settings", async (original) => {
  const settings = await original<typeof Settings>();
  return {
    ...settings,
    memorySearchConfig: { ...settings.memorySearchConfig, rerankOff: [] },
  };
});

describe("memory search through the gate", () => {
  it("accounts for each embedding and each rerank on the cost ledger, priced", async () => {
    const hosts: string[] = [];
    const recording: typeof fetch = (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      hosts.push(url.host);
      return Promise.resolve(
        Response.json(
          url.pathname.endsWith("/embeddings")
            ? {
                data: [{ index: 0, embedding: [1, 0] }],
                usage: { prompt_tokens: 1000 },
              }
            : {
                provider: "Fireworks",
                results: [
                  { index: 1, relevance_score: 0.9 },
                  { index: 0, relevance_score: 0.1 },
                ],
                usage: { total_tokens: 900, cost: 0.00018 },
              }
        )
      );
    };
    let tree = controlPlaneTree(plane);
    tree = setAtPath(tree, "markets.dev.overrides.memory-search", [
      hostedMemorySearchDefinition.id,
    ]);
    const file = validateControlPlane(tree);
    if (!file.ok) throw new Error(file.issues.join("\n"));
    const rows: CostLedgerRow[] = [];
    const keys = new Map([
      ["OPENAI_API_KEY", "test-key"],
      ["OPENROUTER_API_KEY", "test-key"],
    ]);
    const built = createComposition({
      file: file.plane,
      registry: [
        ...adapterRegistry.filter(
          (definition) => definition.id !== hostedMemorySearchDefinition.id
        ),
        hostedMemorySearchDefinition,
      ],
      readEnv: (name) => keys.get(name),
      production: false,
      fetch: recording,
      writeCost: (row) => {
        rows.push(row);
        return Promise.resolve();
      },
    });
    const stack = built.stackFor("dev", { asDeployment: true });
    const ctl = { market: "dev", signal: AbortSignal.timeout(10_000) };
    const models = await stack.memorySearch.models(ctl);
    expect(models?.embedder.model).toBe("text-embedding-3-large");
    await models?.embedder.embed(["Lives in Pune"], "document");
    expect(await models?.reranker?.rerank("q", ["a", "b"])).toEqual([0.1, 0.9]);
    expect(hosts).toEqual(["api.openai.com", "openrouter.ai"]);
    await built.flushObservability();
    expect(rows).toMatchObject([
      {
        port: "memory-search",
        adapter: "openai-openrouter-memory",
        kind: "model",
        model: "text-embedding-3-large",
        inputTokens: 1000,
        // 1,000 tokens at $0.13 a million.
        costMicros: 130,
      },
      {
        port: "memory-search",
        adapter: "openai-openrouter-memory",
        kind: "search",
        model: "qwen/qwen3-reranker-8b",
        calls: 1,
        inputTokens: 900,
        // What OpenRouter said the rerank cost.
        costMicros: 180,
      },
    ]);
    expect(rows.map((row) => row.unknownReason)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("opens the way to OpenAI with one free read through the gate, at $0 on the ledger, and not again while it is in use (BFC4)", async () => {
    const asked: string[] = [];
    const recording: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      asked.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}`);
      return Promise.resolve(
        Response.json(
          url.pathname.endsWith("/embeddings")
            ? {
                data: [{ index: 0, embedding: [1, 0] }],
                usage: { prompt_tokens: 3 },
              }
            : { id: "text-embedding-3-large", object: "model" }
        )
      );
    };
    let tree = controlPlaneTree(plane);
    tree = setAtPath(tree, "markets.dev.overrides.memory-search", [
      hostedMemorySearchDefinition.id,
    ]);
    const file = validateControlPlane(tree);
    if (!file.ok) throw new Error(file.issues.join("\n"));
    const rows: CostLedgerRow[] = [];
    const built = createComposition({
      file: file.plane,
      registry: [
        ...adapterRegistry.filter(
          (definition) => definition.id !== hostedMemorySearchDefinition.id
        ),
        hostedMemorySearchDefinition,
      ],
      readEnv: (name) => (name === "OPENAI_API_KEY" ? "test-key" : undefined),
      production: false,
      fetch: recording,
      writeCost: (row) => {
        rows.push(row);
        return Promise.resolve();
      },
    });
    const stack = built.stackFor("dev", { asDeployment: true });
    const ctl = { market: "dev", signal: AbortSignal.timeout(10_000) };
    const models = await stack.memorySearch.models(ctl);
    await models?.embedder.warm?.();
    await models?.embedder.warm?.();
    await models?.embedder.embed(["Lives in Pune"], "query");
    expect(asked).toEqual([
      "GET api.openai.com/v1/models/text-embedding-3-large",
      "POST api.openai.com/v1/embeddings",
    ]);
    await built.flushObservability();
    // The warm-up is on the ledger as what it was, a free read at $0, never as an unknown cost.
    expect(rows).toMatchObject([
      { model: "text-embedding-3-large", inputTokens: 0, costMicros: 0 },
      { model: "text-embedding-3-large", inputTokens: 3, costMicros: 1 },
    ]);
    expect(rows.map((row) => row.unknownReason)).toEqual([
      undefined,
      undefined,
    ]);
  });
});
