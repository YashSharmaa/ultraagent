/**
 * Memory search (MS; research round 2026-11-14, item 8; decisions MX1 to MX12): an embedder that
 * turns a fact or a question into a vector, and a reranker that scores a question against a
 * handful of facts. The local adapter runs both beside the app on a loopback address; the hosted
 * one (round l12) sends lines and the question to an outside model. No vendor nouns live here.
 */

import type { CallUsage, Ctl } from "./common";

/** Whether a text is a question asked of memory or a fact kept in it. Some models read them apart. */
export type EmbedRole = "query" | "document";

/**
 * One call's controls. A model on this machine bills nothing; a hosted one says what each call used
 * through `account`, the gate's accounting seam, which the gated port passes on (ruling L7).
 */
export interface MemorySearchCall {
  readonly signal?: AbortSignal | undefined;
  readonly account?: ((usage: CallUsage) => void) | undefined;
  /**
   * Whose market the call is for and its trace, from the gate, so a model that reads the
   * registry's words (the local embedder's task line) takes those the call's turn pinned, for its
   * market and population, and its cost row names the words it sent (PRG190, PRG204).
   */
  readonly market?: Ctl["market"] | undefined;
  readonly trace?: Ctl["trace"];
}

export interface EmbedderPort {
  /** The model and its version, so a vector made by another one is never compared with this one's. */
  readonly model: string;
  /** One unit-length vector a text, in the order given. */
  embed(
    texts: readonly string[],
    role: EmbedRole,
    call?: MemorySearchCall
  ): Promise<readonly Float32Array[]>;
  /**
   * Opens the way to a hosted model again where it has been idle long enough to have closed, with
   * one request that carries nobody's words and costs nothing, so the next embed does not pay for a
   * new connection (BFC4). Settles whatever happens, and sends nothing where it was used lately. A
   * model on this machine has nothing to open.
   */
  warm?(call?: MemorySearchCall): Promise<void>;
}

export interface RerankerPort {
  readonly model: string;
  /** One score a document, in the order given: higher is a better answer to the query. */
  rerank(
    query: string,
    documents: readonly string[],
    call?: MemorySearchCall
  ): Promise<readonly number[]>;
}

/** What the `memory-search` port gives the composition: both models, from one adapter. */
export interface MemorySearchModels {
  readonly embedder: EmbedderPort;
  readonly reranker: RerankerPort;
}

/**
 * What the composition hands a search: the reranker is undefined where that adapter's ordering is
 * switched off (round l12, ruling L11b, decision LM9), and the search keeps its fused order then,
 * as it does when a reranker fails.
 */
export interface SearchModels {
  readonly embedder: EmbedderPort;
  readonly reranker: RerankerPort | undefined;
}
