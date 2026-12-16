/**
 * The hosted reranker is off by default (ruling L11b of round l12, decision LM9): on our memory
 * eval OpenAI's embedder put the right line first as often without it, and a reranker on top lost
 * lines from the top three. So the gate hands a search no reranker for that adapter, OpenRouter is
 * sent nothing, and the search keeps its own fused order. The local pair the test lanes select
 * (L4) keeps its reranker as before. Real composition and gate; a recording `fetch` for vendors.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import plane from "@config/control-plane";
import { memorySearchConfig } from "@config/settings";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { createMemorySearch } from "@core/memory-search/search";
import { createVectorIndexInMemory } from "@core/memory-search/vectors";
import { memoryEntries } from "@core/rights/memory";
import { hostedMemorySearchDefinition } from "@adapters/memory-search/openai-openrouter/definition";
import { localMemorySearchDefinition } from "@adapters/memory-search/local-llama/definition";

const sentSchema = z.looseObject({ input: z.array(z.string()).optional() });

function compositionOn(adapter: string, keys: ReadonlyMap<string, string>) {
  const hosts: string[] = [];
  const recording: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.host);
    if (url.pathname.endsWith("/rerank")) {
      return Promise.resolve(
        Response.json({ results: [{ index: 0, relevance_score: 1 }] })
      );
    }
    const texts =
      sentSchema.parse(JSON.parse(z.string().parse(init?.body))).input ?? [];
    return Promise.resolve(
      Response.json({
        // Both local and hosted embedders read `data[].embedding` by index.
        data: texts.map((text, index) => ({
          index,
          embedding:
            text.includes("live") || text.includes("Pune") ? [0, 1] : [1, 0],
        })),
        usage: { prompt_tokens: texts.length },
      })
    );
  };
  let tree = controlPlaneTree(plane);
  tree = setAtPath(tree, "markets.dev.overrides.memory-search", [adapter]);
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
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
    writeCost: () => Promise.resolve(),
  });
  return { stack: built.stackFor("dev", { asDeployment: true }), hosts };
}

const ctl = () => ({ market: "dev", signal: AbortSignal.timeout(10_000) });

describe("the hosted reranker, off by default", () => {
  it("is listed off in the settings, by the adapter's id", () => {
    expect(memorySearchConfig.rerankOff).toEqual([
      hostedMemorySearchDefinition.id,
    ]);
  });

  it("hands a search no reranker on the hosted pair, so OpenRouter is sent nothing and the fused order stands", async () => {
    const { stack, hosts } = compositionOn(
      hostedMemorySearchDefinition.id,
      new Map([
        ["OPENAI_API_KEY", "test-key"],
        ["OPENROUTER_API_KEY", "test-key"],
      ])
    );
    const models = await stack.memorySearch.models(ctl());
    expect(models?.embedder.model).toBe("text-embedding-3-large");
    expect(models?.reranker).toBeUndefined();
    const entries = memoryEntries(
      [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
        "0: Prefers window seats on flights",
        "1: Lives in Pune",
        "",
      ].join("\n")
    );
    if (!models) throw new Error("no models");
    const search = createMemorySearch({
      embedder: models.embedder,
      reranker: models.reranker,
      index: createVectorIndexInMemory(),
      judge: undefined,
      isFixed: () => false,
      today: () => "2026-11-20",
      tuning: memorySearchConfig.tuning,
    });
    await search.sync("subject", entries);
    const hits = await search.search("subject", "where do I live", entries, {
      limit: memorySearchConfig.limit,
    });
    expect(hits[0]?.entryIndex).toBe(1);
    expect(hosts.every((host) => host === "api.openai.com")).toBe(true);
    expect(hosts.length).toBeGreaterThan(0);
  });

  it("keeps the local pair's reranker, which the lanes select (L4)", async () => {
    const loopback = "http://127.0.0.1:47391";
    const { stack } = compositionOn(
      localMemorySearchDefinition.id,
      new Map([
        ["MEMORY_EMBED_URL", loopback],
        ["MEMORY_RERANK_URL", loopback],
      ])
    );
    const models = await stack.memorySearch.models(ctl());
    expect(models?.reranker?.model).toMatch(/rerank/iu);
  });
});
