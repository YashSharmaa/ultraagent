/**
 * Memory search on hosted models (ruling L1): OpenAI's embeddings endpoint for vectors and
 * OpenRouter's rerank endpoint for scores. What each request carries, what each answer is turned
 * into, what each call is counted as (L7), and how each one fails: the reranker is optional (L3),
 * so no key, a refusal, a provider outside the pin or a late answer is an error the search catches
 * and the embedder's order stands. A fake fetch stands in for both vendors; nothing leaves the test.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { dataHandlingSchema } from "@core/control-plane/types";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { CallUsage } from "@core/ports/common";
import { createMemorySearch } from "@core/memory-search/search";
import { createVectorIndexInMemory } from "@core/memory-search/vectors";
import { memoryEntries } from "@core/rights/memory";
import { hostedMemorySearchHandling } from "../handling";
import {
  createHostedEmbedder,
  createHostedReranker,
  embedModel,
  hostedMemoryPrice,
  rerankLimitMs,
  rerankModel,
} from "../port";

/** Test keys built at run time, never written whole. */
const keys = {
  OPENAI_API_KEY: ["sk", "test", "x".repeat(24)].join("-"),
  OPENROUTER_API_KEY: ["sk", "or", "test", "x".repeat(24)].join("-"),
};

const sentSchema = z.looseObject({
  model: z.string().optional(),
  input: z.array(z.string()).optional(),
  query: z.string().optional(),
  documents: z.array(z.string()).optional(),
  top_n: z.number().optional(),
  provider: z.unknown().optional(),
});
type Sent = z.infer<typeof sentSchema>;

interface Seen {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Sent;
}

function urlOf(input: string | URL | Request) {
  return input instanceof Request ? input.url : input.toString();
}

function recordingFetch(
  reply: (seen: Seen, signal: AbortSignal | undefined) => Promise<Response>
) {
  const calls: Seen[] = [];
  const fake: typeof fetch = (input, init) => {
    const seen = {
      url: urlOf(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: sentSchema.parse(JSON.parse(z.string().parse(init?.body))),
    };
    calls.push(seen);
    return reply(seen, init?.signal ?? undefined);
  };
  return { fetch: fake, calls };
}

function answering(reply: (seen: Seen) => object, status = 200) {
  return recordingFetch((seen) =>
    Promise.resolve(Response.json(reply(seen), { status }))
  );
}

function accounts() {
  const seen: CallUsage[] = [];
  return { seen, account: (usage: CallUsage) => seen.push(usage) };
}

describe("the embedder (OpenAI)", () => {
  it("asks OpenAI's newest large embedding model for the texts as they are, at its own size, and returns unit vectors in order", async () => {
    const { fetch, calls } = answering((seen) => ({
      data: (seen.body.input ?? []).map((_, index) => ({
        index: (seen.body.input?.length ?? 0) - 1 - index,
        embedding: index === 0 ? [0, 3, 4] : [2, 0, 0],
      })),
      usage: { prompt_tokens: 11, total_tokens: 11 },
    }));
    const embedder = createHostedEmbedder({ env: keys, fetch });
    expect(embedder.model).toBe("text-embedding-3-large");
    const { seen, account } = accounts();
    const vectors = await embedder.embed(
      ["where do I live", "मैं कहाँ रहता हूँ"],
      "query",
      { account }
    );
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/embeddings");
    // No instruction prefix: this model embeds a question and a fact the same way.
    expect(calls[0]?.body).toEqual({
      model: "text-embedding-3-large",
      input: ["where do I live", "मैं कहाँ रहता हूँ"],
      encoding_format: "float",
    });
    expect(calls[0]?.headers.authorization).toBe(
      `Bearer ${keys.OPENAI_API_KEY}`
    );
    expect(Object.keys(calls[0]?.headers ?? {}).toSorted()).toEqual([
      "authorization",
      "content-type",
    ]);
    // Index 1 came first in the answer, so it is the second text's vector.
    expect([...(vectors[0] ?? [])]).toEqual([1, 0, 0]);
    expect([...(vectors[1] ?? [])].map((x) => Number(x.toFixed(2)))).toEqual([
      0, 0.6, 0.8,
    ]);
    expect(seen).toEqual([
      expect.objectContaining({
        kind: "model",
        model: "text-embedding-3-large",
        inputTokens: 11,
        state: "finished",
      }),
    ]);
  });

  it("sends a fact exactly as a question, with no prefix carried over from the local model", async () => {
    const { fetch, calls } = answering(() => ({
      data: [{ index: 0, embedding: [1, 0] }],
      usage: { prompt_tokens: 3 },
    }));
    const embedder = createHostedEmbedder({ env: keys, fetch });
    await embedder.embed(["Lives in Pune"], "document");
    await embedder.embed(["Lives in Pune"], "query");
    expect(calls[0]?.body.input).toEqual(["Lives in Pune"]);
    expect(calls[1]?.body.input).toEqual(["Lives in Pune"]);
  });

  it("sends nothing with no key", async () => {
    const { fetch, calls } = answering(() => ({}));
    const embedder = createHostedEmbedder({ env: {}, fetch });
    await expect(embedder.embed(["a"], "document")).rejects.toBeInstanceOf(
      PortError
    );
    expect(calls).toEqual([]);
  });

  it("says a rate or a vendor fault as a vendor's status, after one more try", async () => {
    const { fetch, calls } = recordingFetch(() =>
      Promise.resolve(
        Response.json(
          { error: { code: "rate_limit_exceeded" } },
          { status: 429 }
        )
      )
    );
    const embedder = createHostedEmbedder({ env: keys, fetch });
    const failure = await embedder
      .embed(["a"], "document")
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(VendorStatusError);
    expect(failure).toMatchObject({ status: 429, retryable: true });
    expect(calls).toHaveLength(2);
  });

  // Until KG4 a call sent and then aborted, or answered with OpenAI's own fault, left nothing on
  // the ledger, where the guard and the page reader count it as an unknown.
  it("counts a call sent and never answered, and one OpenAI failed, as abandoned (KG4)", async () => {
    const stopped = new AbortController();
    const hung = recordingFetch(
      (_seen, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        })
    );
    const one = accounts();
    const embed = createHostedEmbedder({ env: keys, fetch: hung.fetch }).embed(
      ["a"],
      "query",
      { account: one.account, signal: stopped.signal }
    );
    stopped.abort();
    await expect(embed).rejects.toBeInstanceOf(PortError);
    expect(one.seen).toEqual([
      expect.objectContaining({ state: "abandoned", reason: "no_response" }),
    ]);
    const failing = answering(() => ({ error: { code: "server_error" } }), 500);
    const two = accounts();
    await expect(
      createHostedEmbedder({ env: keys, fetch: failing.fetch }).embed(
        ["a"],
        "document",
        { account: two.account }
      )
    ).rejects.toBeInstanceOf(VendorStatusError);
    expect(two.seen).toHaveLength(2);
    expect(two.seen.every((usage) => usage.state === "abandoned")).toBe(true);
  });

  it("refuses an answer without one vector a text, and still counts what it was billed", async () => {
    const { fetch } = answering(() => ({
      data: [{ index: 0, embedding: [1] }],
      usage: { prompt_tokens: 4 },
    }));
    const { seen, account } = accounts();
    const embedder = createHostedEmbedder({ env: keys, fetch });
    await expect(
      embedder.embed(["a", "b"], "document", { account })
    ).rejects.toBeInstanceOf(PortError);
    expect(seen).toEqual([expect.objectContaining({ inputTokens: 4 })]);
  });

  it("opens the way again after a pause with one free read that carries no words, and sends nothing where it was used lately (BFC4)", async () => {
    const sent: {
      url: string;
      method: string;
      headers: string[];
      body: unknown;
    }[] = [];
    let failNext = false;
    const fetch: typeof globalThis.fetch = (input, init) => {
      sent.push({
        url: urlOf(input),
        method: init?.method ?? "GET",
        headers: [...new Headers(init?.headers).keys()].toSorted(),
        body: init?.body,
      });
      if (failNext) {
        failNext = false;
        return Promise.reject(new TypeError("fetch failed"));
      }
      return Promise.resolve(
        urlOf(input).endsWith("/embeddings")
          ? Response.json({ data: [{ index: 0, embedding: [1, 0] }] })
          : Response.json({ id: embedModel, object: "model" })
      );
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-11T00:00:00Z"));
      const embedder = createHostedEmbedder({ env: keys, fetch });
      await embedder.warm?.();
      expect(sent).toEqual([
        {
          url: `https://api.openai.com/v1/models/${embedModel}`,
          method: "GET",
          headers: ["authorization"],
          body: undefined,
        },
      ]);
      // Just opened: nothing more.
      await embedder.warm?.();
      expect(sent).toHaveLength(1);
      // Five minutes idle and a little more: once more.
      vi.setSystemTime(new Date("2026-12-11T00:05:01Z"));
      await embedder.warm?.();
      expect(sent).toHaveLength(2);
      // An embed is use too, so a warm-up a minute later sends nothing.
      vi.setSystemTime(new Date("2026-12-11T00:20:00Z"));
      await embedder.embed(["Lives in Pune"], "query");
      vi.setSystemTime(new Date("2026-12-11T00:21:00Z"));
      await embedder.warm?.();
      expect(sent.map(({ url }) => url.split("/").at(-1))).toEqual([
        embedModel,
        embedModel,
        "embeddings",
      ]);
      // A warm-up that fails settles all the same.
      vi.setSystemTime(new Date("2026-12-11T01:00:00Z"));
      failNext = true;
      await expect(embedder.warm?.()).resolves.toBeUndefined();
      // With no key, nothing goes.
      const keyless = createHostedEmbedder({ env: {}, fetch });
      await keyless.warm?.();
      expect(sent).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** OpenRouter's answer to a rerank of two documents, from Bedrock, the second scored higher. */
function scored(seen: Seen) {
  return {
    model: "qwen/qwen3-reranker-8b",
    provider: "PrimeIntellect",
    results: [
      { index: 1, relevance_score: 0.9 },
      { index: 0, relevance_score: 0.1 },
    ],
    usage: { total_tokens: 901, cost: 0.0001802 },
    echo: seen.body.query,
  };
}

/** Each line gets an axis; a question about where they live points at line 1's. */
function axis(text: string) {
  return text.includes("Bangalore") || text === "where do I live"
    ? [0, 1, 0]
    : text.includes("Kavya")
      ? [0, 0, 1]
      : [1, 0, 0];
}

describe("the reranker (OpenRouter)", () => {
  it("asks the largest Qwen3 reranker on a zero-retention endpoint only, maps scores back by index, and counts what OpenRouter said it cost", async () => {
    const { fetch, calls } = answering(scored);
    const reranker = createHostedReranker({ env: keys, fetch });
    expect(reranker.model).toBe("qwen/qwen3-reranker-8b");
    const { seen, account } = accounts();
    expect(
      await reranker.rerank("kahan rehta hoon", ["Pune", "Sydney"], {
        account,
      })
    ).toEqual([0.1, 0.9]);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/rerank");
    expect(calls[0]?.body).toEqual({
      model: "qwen/qwen3-reranker-8b",
      query: "kahan rehta hoon",
      documents: ["Pune", "Sydney"],
      top_n: 2,
      provider: {
        zdr: true,
        data_collection: "deny",
        only: ["primeintellect", "fireworks"],
        allow_fallbacks: true,
      },
    });
    // The key and the body's type, and no header that names an app or asks for anything more.
    expect(Object.keys(calls[0]?.headers ?? {}).toSorted()).toEqual([
      "authorization",
      "content-type",
    ]);
    expect(seen).toEqual([
      expect.objectContaining({
        kind: "search",
        model: "qwen/qwen3-reranker-8b",
        calls: 1,
        inputTokens: 901,
        costMicros: 180,
        state: "finished",
      }),
    ]);
  });

  it("with no OpenRouter key, sends nothing and fails, so the search keeps the embedder's order", async () => {
    const { fetch, calls } = answering(scored);
    const reranker = createHostedReranker({
      env: { OPENAI_API_KEY: keys.OPENAI_API_KEY },
      fetch,
    });
    await expect(reranker.rerank("q", ["a", "b"])).rejects.toBeInstanceOf(
      PortError
    );
    expect(calls).toEqual([]);
  });

  it("fails when no endpoint will take it on these terms", async () => {
    const { fetch } = answering(
      () => ({
        error: {
          code: 404,
          message: "No endpoints found matching your data policy",
        },
      }),
      404
    );
    const reranker = createHostedReranker({ env: keys, fetch });
    await expect(reranker.rerank("q", ["a", "b"])).rejects.toBeInstanceOf(
      PortError
    );
  });

  it("fails on an answer from a provider outside the pin, counting what it cost", async () => {
    const { fetch } = answering((seen) => ({
      ...scored(seen),
      provider: "SomeOtherHost",
    }));
    const { seen, account } = accounts();
    const reranker = createHostedReranker({ env: keys, fetch });
    await expect(
      reranker.rerank("q", ["a", "b"], { account })
    ).rejects.toBeInstanceOf(PortError);
    expect(seen).toEqual([expect.objectContaining({ costMicros: 180 })]);
  });

  it("gives up at its own limit, well inside a turn's recall budget", async () => {
    const { fetch } = recordingFetch(
      (_seen, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new DOMException("The rerank was stopped.", "AbortError"));
          });
        })
    );
    const reranker = createHostedReranker({ env: keys, fetch });
    const started = performance.now();
    await expect(reranker.rerank("q", ["a", "b"])).rejects.toBeInstanceOf(
      PortError
    );
    expect(performance.now() - started).toBeLessThan(rerankLimitMs + 500);
    expect(rerankLimitMs).toBeLessThan(1500);
  });
});

describe("a search on the hosted pair (ruling L3)", () => {
  const document = [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
    "0: Prefers window seats on flights",
    "1: Lives in Indiranagar, Bangalore",
    "2: Kavya is my sister, she lives in Pune",
    "",
  ].join("\n");
  const entries = memoryEntries(document);

  function vendors(rerank: () => Promise<Response>) {
    return recordingFetch((seen) =>
      seen.url.endsWith("/v1/embeddings")
        ? Promise.resolve(
            Response.json({
              data: (seen.body.input ?? []).map((text, index) => ({
                index,
                embedding: axis(text),
              })),
              usage: { prompt_tokens: 5 },
            })
          )
        : rerank()
    );
  }

  function searchOn(fetch: typeof globalThis.fetch) {
    return createMemorySearch({
      embedder: createHostedEmbedder({ env: keys, fetch }),
      reranker: createHostedReranker({ env: keys, fetch }),
      index: createVectorIndexInMemory(),
      judge: undefined,
      isFixed: () => false,
      today: () => "2026-11-20",
      tuning: {
        fuseDepth: 20,
        rerankDepth: 10,
        rrfK: 60,
        supersedeFloor: 0.45,
        supersedeAsked: 3,
        embedBatch: 32,
      },
    });
  }

  it.each([
    [
      "a refusal",
      () => Promise.resolve(Response.json({ error: {} }, { status: 403 })),
    ],
    ["no answer", () => Promise.reject(new TypeError("fetch failed"))],
  ])(
    "keeps the embedder's order on %s, and the turn still gets its lines",
    async (_name, rerank) => {
      const { fetch } = vendors(rerank);
      const search = searchOn(fetch);
      await search.sync("subject", entries);
      const hits = await search.search("subject", "where do I live", entries, {
        asOf: "2026-11-20",
      });
      expect(hits[0]?.entryIndex).toBe(1);
    }
  );

  it("takes the reranker's order when it answers", async () => {
    const { fetch } = vendors(() =>
      Promise.resolve(
        Response.json({
          provider: "Fireworks",
          results: [{ index: 2, relevance_score: 0.99 }],
          usage: { cost: 0.0001802 },
        })
      )
    );
    const search = searchOn(fetch);
    await search.sync("subject", entries);
    const hits = await search.search("subject", "where do I live", entries, {
      asOf: "2026-11-20",
    });
    expect(hits[0]?.score).toBe(0.99);
  });
});

describe("its price list and declaration", () => {
  it("prices an embedding by its tokens at $0.13 a million, and a rerank by what OpenRouter said, else its tokens at $0.20 a million, else unknown", () => {
    expect(
      hostedMemoryPrice({
        kind: "model",
        model: embedModel,
        inputTokens: 1e6,
        state: "finished",
      })
    ).toBe(130_000);
    expect(
      hostedMemoryPrice({
        kind: "search",
        model: rerankModel,
        calls: 1,
        inputTokens: 901,
        state: "finished",
      })
    ).toBe(181);
    // Neither a stated cost nor its tokens: unknown, never nothing.
    expect(
      hostedMemoryPrice({
        kind: "search",
        model: rerankModel,
        calls: 1,
        state: "finished",
      })
    ).toBeUndefined();
    expect(
      hostedMemoryPrice({
        kind: "model",
        model: "another",
        inputTokens: 5,
        state: "finished",
      })
    ).toBeUndefined();
  });

  it("holds to the schema, third party, and says what each vendor keeps", () => {
    const parsed = dataHandlingSchema.parse(hostedMemorySearchHandling);
    expect(parsed.vendor.kind).toBe("third-party");
    // OpenAI's abuse logs keep embeddings inputs 30 days: the weaker of the two is the claim.
    expect(parsed.retention.defaultContentDays).toBe(30);
    expect(parsed.training.requiredParams).toEqual({
      provider: { zdr: true, data_collection: "deny" },
    });
  });
});
