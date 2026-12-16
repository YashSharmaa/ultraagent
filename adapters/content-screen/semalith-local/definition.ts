/**
 * Semalith (arXiv 2607.22545, 184M parameters), declared and not built (decision GU5).
 *
 * Its weights (huggingface.co/Tejasvi-addagada/semalith-v1.5) are gated behind a manual access
 * request, and the card's licence field says "other" with the terms visible only after access is
 * granted (read 2026-11-14). Nothing here may ship a model whose licence nobody has read, so it
 * stays `planned` until access is granted and the terms are read: if they are MIT,
 * Apache-2.0 or BSD-like and allow commercial use, the adapter is the Qwen3Guard one with a
 * text-classification head in place of generation. The paper's numbers are single-author and
 * self-reported (7 of 7 injection tests won against Llama-Guard-3-8B, 0 of 208 false alarms), so
 * the same suite in `evals/injection-screen` decides, not the paper.
 */
import type { DataHandlingInput } from "@core/control-plane/types";
import { plannedAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";

const semalithLocalHandling = {
  adapterId: "semalith-local",
  port: "content-screen",
  vendor: {
    kind: "first-party",
    hostedIn: "self",
    name: "This deployment (Semalith weights, licence unread)",
    legalEntity: "Operator",
    parentJurisdiction: "Cell",
  },
  processing: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "On this machine only, once built: a classifier on a loopback address.",
  },
  atRest: {
    geo: "NONE",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Text is read in memory and not kept. The server's prompt cache lives in its memory and goes when it stops.",
  },
  metadata: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Timings and token counts only, in the server's own log on this machine.",
  },
  tlsTermination: {
    geo: "CELL",
    scope: "country",
    enforcement: "endpoint-bound",
    note: "Loopback, never leaves the machine.",
  },
  humanAccess: { geo: "CELL", scope: "country", enforcement: "endpoint-bound" },
  training: {
    usesContentByDefault: false,
    disabledBy: "impossible",
  },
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
      claim:
        "Semalith reports 7 of 7 injection tests won and no false alarms on 208 harmless prompts (self-reported).",
      url: "https://arxiv.org/abs/2607.22545",
      sourceType: "P",
      retrieved: "2026-11-14",
    },
    {
      claim:
        "The weights are gated (manual approval) and the licence is listed as 'other'.",
      url: "https://huggingface.co/api/models/Tejasvi-addagada/semalith-v1.5",
      sourceType: "FP",
      retrieved: "2026-11-14",
    },
  ],
  reviewBy: "2027-05-14",
} as const satisfies Omit<DataHandlingInput, "port"> & {
  readonly port: "content-screen";
};

/** Planned: it can never serve a call until its licence is read (GU5). */
export const semalithLocalDefinition: AdapterFor<"content-screen"> =
  plannedAdapter({ handling: semalithLocalHandling });
