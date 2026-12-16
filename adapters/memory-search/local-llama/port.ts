/**
 * Memory search's two models on this machine, served by llama.cpp's `llama-server` (MIT): Qwen3
 * Embedding 0.6B (Apache-2.0, arXiv 2506.05176) for vectors and Qwen3 Reranker 0.6B (Apache-2.0)
 * for scores, each from the vendor's own GGUF. `scripts/local-models/serve.ts --dir <models folder>` starts both. The
 * addresses are the operator's, from `MEMORY_EMBED_URL` and `MEMORY_RERANK_URL`, and must be on
 * this machine or its private network: anything else is refused before a byte is sent (MX2),
 * because the point of this adapter is that a person's facts reach no vendor.
 */
import { z } from "zod";
import { PortError, registryWordsFor } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import { registeredWords } from "@core/ports/registered-text";
import type { RegisteredText } from "@core/ports/registered-text";
import type {
  EmbedderPort,
  MemorySearchCall,
  RerankerPort,
} from "@core/ports/memory-search";

const embedModel = "qwen3-embedding-0.6b-q8_0";
const rerankModel = "qwen3-reranker-0.6b-q8_0";

/** A vector for a whole document is quick on one machine; past this something is wrong. */
const callLimitMs = 15_000;

/**
 * The model card's query form: a one-line task, then the question. Facts go in as they are. The
 * task's words are the prompt registry's (`system/memory-search.query-task`, registry batch 6,
 * decision PRG193), written in English, as the card advises even for other languages; the
 * `Instruct:` and `Query:` frame is the card's format.
 */
const queryTask = "system/memory-search.query-task";

/**
 * A question in the card's query form: the task, registered text, so a task line of the code's own
 * does not compile here (registry batch 6's cold check, PRG200), then the question as it is.
 */
function queryForm(task: RegisteredText, question: string) {
  return `Instruct: ${registeredWords(task)}\nQuery: ${question}`;
}

/**
 * Loopback, or a private IPv4 address written out. Never a name other than `localhost`: a one-word
 * name is not proof of a private network, since DNS can answer it with a public address (`uz`
 * does), and then a person's words would leave this machine (decision R3BY3).
 */
export function isPrivateEndpoint(address: string) {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (host === "localhost" || host === "::1") return true;
  const four = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (four) {
    const [a, b] = [Number(four[1]), Number(four[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return false;
}

function endpoint(address: string | undefined, path: string) {
  if (address === undefined || !isPrivateEndpoint(address)) {
    throw new PortError(
      "memory_search.endpoint",
      "The local model address is missing or not on this machine.",
      { retryable: false }
    );
  }
  return new URL(path, address.endsWith("/") ? address : `${address}/`);
}

function signalFor(call: MemorySearchCall | undefined) {
  const limit = AbortSignal.timeout(callLimitMs);
  return call?.signal ? AbortSignal.any([call.signal, limit]) : limit;
}

const embeddingsSchema = z.object({
  data: z.array(
    z.object({ index: z.number().int(), embedding: z.array(z.number()) })
  ),
});

const rerankSchema = z.object({
  results: z.array(
    z.object({ index: z.number().int(), relevance_score: z.number() })
  ),
});

function unit(values: readonly number[]) {
  const length = Math.hypot(...values);
  const vector = new Float32Array(values.length);
  values.forEach((value, at) => {
    vector[at] = length === 0 ? 0 : value / length;
  });
  return vector;
}

/**
 * Once more on a connection the server had already closed. The composition keeps connections
 * open for minutes (`compose/egress.ts`, decision J9) and `llama-server` closes an idle one
 * sooner, so the first call after a quiet spell can meet a reset socket (found here, MX2). Both
 * calls only read, so a second try is safe; an abort or a timeout is never retried.
 */
async function fetchOnceMore(
  fetcher: typeof fetch,
  url: URL,
  init: RequestInit
) {
  try {
    return await fetcher(url, { ...init, redirect: "error" });
  } catch (error) {
    if (!(error instanceof TypeError) || init.signal?.aborted === true) {
      throw error;
    }
    return fetcher(url, { ...init, redirect: "error" });
  }
}

/** What the two endpoints take: OpenAI's embeddings shape, and llama.cpp's rerank shape. */
type ModelRequest =
  | { readonly input: readonly string[]; readonly encoding_format: "float" }
  | {
      readonly query: string;
      readonly documents: readonly string[];
      readonly top_n: number;
    };

async function postJson(
  deps: Pick<AdapterDeps, "fetch">,
  url: URL,
  body: ModelRequest,
  call: MemorySearchCall | undefined
) {
  const response = await fetchOnceMore(deps.fetch, url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signalFor(call),
  });
  if (!response.ok) {
    throw new PortError(
      "memory_search.unavailable",
      `The local model answered ${String(response.status)}.`,
      { retryable: true }
    );
  }
  const json: unknown = await response.json();
  return json;
}

export function createLocalEmbedder(
  deps: Pick<AdapterDeps, "env" | "fetch" | "prompts">
): EmbedderPort {
  return {
    model: embedModel,
    async embed(texts, role, call) {
      if (texts.length === 0) return [];
      const url = endpoint(deps.env.MEMORY_EMBED_URL, "v1/embeddings");
      // A question's task line is the registry's, those the call's turn pinned for its market and
      // population (PRG190, PRG204); a fact goes as it is, and needs none.
      const task =
        role === "query"
          ? (
              await registryWordsFor(deps.prompts, {
                market: call?.market,
                trace: call?.trace,
              })
            ).text(queryTask)
          : undefined;
      const input = texts.map((text) =>
        task === undefined ? text : queryForm(task, text)
      );
      const parsed = embeddingsSchema.safeParse(
        await postJson(deps, url, { input, encoding_format: "float" }, call)
      );
      if (!parsed.success || parsed.data.data.length !== texts.length) {
        throw new PortError(
          "memory_search.malformed",
          "The local embedder's reply did not have one vector a text.",
          { retryable: false }
        );
      }
      const byIndex = new Map(
        parsed.data.data.map((one) => [one.index, unit(one.embedding)])
      );
      return texts.map((_, at) => byIndex.get(at) ?? new Float32Array());
    },
  };
}

export function createLocalReranker(
  deps: Pick<AdapterDeps, "env" | "fetch">
): RerankerPort {
  return {
    model: rerankModel,
    async rerank(query, documents, call) {
      if (documents.length === 0) return [];
      const url = endpoint(deps.env.MEMORY_RERANK_URL, "v1/rerank");
      const parsed = rerankSchema.safeParse(
        await postJson(
          deps,
          url,
          { query, documents, top_n: documents.length },
          call
        )
      );
      if (!parsed.success) {
        throw new PortError(
          "memory_search.malformed",
          "The local reranker's reply had no scores.",
          { retryable: false }
        );
      }
      const scores = new Map(
        parsed.data.results.map((one) => [one.index, one.relevance_score])
      );
      return documents.map((_, at) => scores.get(at) ?? 0);
    },
  };
}
