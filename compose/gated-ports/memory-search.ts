/**
 * Memory search's models and OCR, gated (MS items 1 and 7; decisions WMS4, WMS5). Every call is
 * decided on the market it is made in, so a kill (`pnpm ctl set adapters.local-llama-memory
 * .enabled false`) reaches the next embed, and a market that lists no adapter has none. The local
 * adapters only accept a loopback or private address (MX2); the hosted ones of round l12 reach
 * their vendors through the gate like any other. An adapter named in `memorySearchConfig
 * .rerankOff` hands a search no reranker (L11b, LM9), so nothing is sent for ordering.
 *
 * `models` hands back ports bound to one call's control: the core search takes ports with their
 * model's name known before any call, so the name is read from the adapter the market resolves,
 * which costs no request.
 */
import { memorySearchConfig } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import type {
  EmbedderPort,
  RerankerPort,
  SearchModels,
} from "@core/ports/memory-search";
import type { OcrPort } from "@core/ports/ocr";
import type { PortGate } from "../gate";

export interface GatedMemorySearch {
  /**
   * Both models for this call's control, or undefined where the market may use none. The reranker
   * is undefined where its adapter's ordering is switched off.
   */
  models(ctl: Ctl): Promise<SearchModels | undefined>;
}

export interface GatedOcr {
  /** A reader for this call's control, or undefined where the market may use none. */
  reader(ctl: Ctl): Promise<OcrPort | undefined>;
}

/** The call's control and the caller's own deadline, whichever ends first. */
function both(watched: AbortSignal, own: AbortSignal | undefined) {
  return own ? AbortSignal.any([watched, own]) : watched;
}

export function gatedMemorySearchPort(gate: PortGate): GatedMemorySearch {
  return {
    async models(ctl) {
      if (!(await gate.available("memory-search", ctl))) return undefined;
      const names = await gate.call(
        "memory-search",
        { span: "none" },
        ctl,
        (port, adapter) =>
          Promise.resolve({
            embed: port.embedder.model,
            rerank: memorySearchConfig.rerankOff.some((id) => id === adapter)
              ? undefined
              : port.reranker.model,
          })
      );
      const embedder: EmbedderPort = {
        model: names.embed,
        embed: (texts, role, call) =>
          gate.call(
            "memory-search",
            { span: "memory.search" },
            ctl,
            (port, _adapter, watched) =>
              port.embedder.embed(texts, role, {
                signal: both(watched.signal, call?.signal),
                // The gate's seam, so a hosted embedder's calls land priced on the ledger (LM3).
                account: watched.account,
                // The market and the turn the registry's words are read for (PRG190, PRG204).
                market: ctl.market,
                trace: watched.trace,
              })
          ),
        // No span: it carries nobody's words, and the adapter puts it on the ledger at $0 (BFC4).
        warm: (call) =>
          gate.call(
            "memory-search",
            { span: "none" },
            ctl,
            async (port, _adapter, watched) => {
              await port.embedder.warm?.({
                signal: both(watched.signal, call?.signal),
                account: watched.account,
                market: ctl.market,
                trace: watched.trace,
              });
            }
          ),
      };
      if (names.rerank === undefined) return { embedder, reranker: undefined };
      const reranker: RerankerPort = {
        model: names.rerank,
        rerank: (query, documents, call) =>
          gate.call(
            "memory-search",
            { span: "memory.search" },
            ctl,
            (port, _adapter, watched) =>
              port.reranker.rerank(query, documents, {
                signal: both(watched.signal, call?.signal),
                account: watched.account,
                market: ctl.market,
                trace: watched.trace,
              })
          ),
      };
      return { embedder, reranker };
    },
  };
}

export function gatedOcrPort(gate: PortGate): GatedOcr {
  return {
    async reader(ctl) {
      if (!(await gate.available("ocr", ctl))) return undefined;
      const model = await gate.call("ocr", { span: "none" }, ctl, (port) =>
        Promise.resolve(port.model)
      );
      return {
        model,
        read: (image, mode, call) =>
          gate.call("ocr", {}, ctl, (port, _adapter, watched) =>
            port.read(image, mode, {
              signal: both(watched.signal, call?.signal),
              // The gate's seam, so a reader billed per call lands priced on the ledger (LO4).
              account: watched.account,
              // The market, whose routes name the reader's models (ruling L12).
              market: ctl.market,
              // The turn whose pinned words the reader is told, for its population (PRG204).
              trace: watched.trace,
            })
          ),
      };
    },
  };
}
