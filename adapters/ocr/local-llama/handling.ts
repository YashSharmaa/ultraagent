/**
 * The data-handling declaration for local OCR (MX13), read 2026-11-14, and `definition.ts`'s
 * `handling`.
 *
 * - Processing: on this deployment's own machine, by `llama-server` (llama.cpp, MIT). The page is
 *   sent nowhere else.
 * - Retention: the server keeps no request after answering (`scripts/local-models/serve.ts --dir <models folder>` sets no slot
 *   save path and logs no prompt). The text goes back to the caller, as the person's own data.
 * - Training: none. Frozen open-weight models; nothing here fine-tunes them.
 * - Residency: wherever the deployment's cell is. Sub-processors: none.
 * - Licences: PaddleOCR-VL 1.6 GGUF (Apache-2.0, https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF),
 *   GLM-OCR (MIT, https://huggingface.co/zai-org/GLM-OCR; GGUF by ggml-org). Weights are fetched to
 *   the operator's machine and never committed.
 */
import type { DataHandlingInput } from "@core/control-plane/types";

export const localOcrHandling = {
  adapterId: "local-llama-ocr",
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
    note: "The model server keeps nothing after a call: the page goes back to the caller as text, kept as the person's own data with its retention.",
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
      claim: "llama.cpp, which serves the OCR models, is MIT licensed.",
      url: "https://github.com/ggml-org/llama.cpp/blob/master/LICENSE",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
    {
      claim:
        "PaddleOCR-VL 1.6, with its GGUF and vision projector, is Apache-2.0.",
      url: "https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
    {
      claim: "GLM-OCR is MIT licensed.",
      url: "https://huggingface.co/zai-org/GLM-OCR",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
  ],
  reviewBy: "2027-11-14",
} as const satisfies Omit<DataHandlingInput, "port">;
