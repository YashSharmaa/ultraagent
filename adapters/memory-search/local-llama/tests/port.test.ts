/**
 * The local memory-search models' wire (MX2): only an address on this machine or its private
 * network is ever called, a question carries the model card's task line and a fact goes as it
 * is, vectors come back unit length in the order asked, and scores map back by index. A fake
 * fetch stands in for `llama-server`; nothing leaves the test.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { dataHandlingSchema } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import { localMemorySearchHandling } from "../handling";
import {
  createLocalEmbedder,
  createLocalReranker,
  isPrivateEndpoint,
} from "../port";

/** The deployed seeds' words (registry batch 6, PRG190), as a server with no rows hands them. */
const prompts = () => Promise.resolve(seedPrompts);

/** What the adapter sends either endpoint, read back as the server would. */
const sentSchema = z.looseObject({
  input: z.array(z.string()).optional(),
  query: z.string().optional(),
  documents: z.array(z.string()).optional(),
  top_n: z.number().optional(),
});
type Sent = z.infer<typeof sentSchema>;

function urlOf(input: string | URL | Request) {
  return input instanceof Request ? input.url : input.toString();
}

function recordingFetch(reply: (body: Sent) => object) {
  const calls: { url: string; body: Sent }[] = [];
  const fake: typeof fetch = (input, init) => {
    const body = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
    calls.push({ url: urlOf(input), body });
    return Promise.resolve(Response.json(reply(body)));
  };
  return { fetch: fake, calls };
}

describe("where it may send (MX2)", () => {
  it.each([
    ["http://127.0.0.1:61501", true],
    ["http://localhost:8080/", true],
    ["http://[::1]:61501", true],
    ["http://10.0.4.2:80", true],
    ["http://192.168.1.20", true],
    ["http://172.20.0.3:8080", true],
    // A bare name can resolve to a public address, so it is refused (R3BY3).
    ["http://memory-models:8080", false],
    ["http://uz", false],
    ["https://api.example.com", false],
    ["http://8.8.8.8", false],
    ["http://172.32.0.1", false],
    ["http://user:pw@127.0.0.1", false],
    ["file:///etc/passwd", false],
    ["not a url", false],
  ])("%s is private: %s", (address, expected) => {
    expect(isPrivateEndpoint(address)).toBe(expected);
  });

  it("refuses a public address before sending anything", async () => {
    const { fetch, calls } = recordingFetch(() => ({}));
    const embedder = createLocalEmbedder({
      env: { MEMORY_EMBED_URL: "https://api.example.com" },
      fetch,
    });
    await expect(
      embedder.embed(["I live in Sydney"], "document")
    ).rejects.toBeInstanceOf(PortError);
    expect(calls).toEqual([]);
  });

  it("is unavailable with no address at all", async () => {
    const { fetch } = recordingFetch(() => ({}));
    const reranker = createLocalReranker({ env: {}, fetch });
    await expect(reranker.rerank("q", ["a"])).rejects.toBeInstanceOf(PortError);
  });
});

describe("the embedder", () => {
  it("asks with the task line, sends facts as they are, and returns unit vectors in order", async () => {
    const { fetch, calls } = recordingFetch((body) =>
      body.input?.length === 2
        ? {
            data: [
              { index: 1, embedding: [0, 3, 4] },
              { index: 0, embedding: [2, 0, 0] },
            ],
          }
        : { data: [{ index: 0, embedding: [1, 1, 0] }] }
    );
    const embedder = createLocalEmbedder({
      env: { MEMORY_EMBED_URL: "http://127.0.0.1:61501" },
      fetch,
      prompts,
    });
    const vectors = await embedder.embed(
      ["where do I live", "second"],
      "query"
    );
    expect(calls[0]?.url).toBe("http://127.0.0.1:61501/v1/embeddings");
    expect(calls[0]?.body.input?.[0]).toMatch(
      /^Instruct: .+\nQuery: where do I live$/u
    );
    expect([...(vectors[0] ?? [])]).toEqual([1, 0, 0]);
    expect([...(vectors[1] ?? [])].map((x) => Number(x.toFixed(2)))).toEqual([
      0, 0.6, 0.8,
    ]);
    await embedder.embed(["I live in Sydney"], "document");
    expect(calls[1]?.body.input).toEqual(["I live in Sydney"]);
  });

  it("refuses a reply without one vector a text", async () => {
    const { fetch } = recordingFetch(() => ({
      data: [{ index: 0, embedding: [1] }],
    }));
    const embedder = createLocalEmbedder({
      env: { MEMORY_EMBED_URL: "http://127.0.0.1:61501" },
      fetch,
    });
    await expect(embedder.embed(["a", "b"], "document")).rejects.toBeInstanceOf(
      PortError
    );
  });
});

describe("a connection the server had closed", () => {
  it("is tried once more, and an abort never is", async () => {
    let calls = 0;
    const flaky: typeof fetch = () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new TypeError("fetch failed"))
        : Promise.resolve(
            Response.json({ results: [{ index: 0, relevance_score: 1 }] })
          );
    };
    const reranker = createLocalReranker({
      env: { MEMORY_RERANK_URL: "http://127.0.0.1:61502" },
      fetch: flaky,
    });
    expect(await reranker.rerank("q", ["a"])).toEqual([1]);
    expect(calls).toBe(2);
    const stopped = new AbortController();
    stopped.abort();
    calls = 0;
    await expect(
      reranker.rerank("q", ["a"], { signal: stopped.signal })
    ).rejects.toBeDefined();
    expect(calls).toBeLessThanOrEqual(1);
  });
});

describe("the reranker", () => {
  it("maps scores back by index", async () => {
    const { fetch, calls } = recordingFetch(() => ({
      results: [
        { index: 1, relevance_score: 0.9 },
        { index: 0, relevance_score: 0.1 },
      ],
    }));
    const reranker = createLocalReranker({
      env: { MEMORY_RERANK_URL: "http://127.0.0.1:61502/" },
      fetch,
    });
    expect(await reranker.rerank("q", ["a", "b"])).toEqual([0.1, 0.9]);
    expect(calls[0]?.url).toBe("http://127.0.0.1:61502/v1/rerank");
    expect(calls[0]?.body).toEqual({
      query: "q",
      documents: ["a", "b"],
      top_n: 2,
    });
  });
});

describe("its data-handling declaration", () => {
  it("holds to the schema, first-party, no training, nothing kept", () => {
    const parsed = dataHandlingSchema.parse({
      ...localMemorySearchHandling,
      port: "document",
    });
    expect(parsed.training.usesContentByDefault).toBe(false);
    expect(parsed.retention.defaultContentDays).toBe(0);
    expect(parsed.vendor.kind).toBe("first-party");
  });
});
